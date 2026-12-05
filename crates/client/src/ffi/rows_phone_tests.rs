//! A terminal's agent rows the way an app reads them (ov-366): `dispatch`
//! with the JSON an app passes, a `Session`, and a real `farcoolerd` run as a
//! runner is, with no projector flag (ov-830), killed and started again. The daemon's own tests
//! cover the socket and the relayed stdio (`tests/agent_rows_over_every_
//! transport.rs`); this is the FFI's JSON on top, which iOS, Android and the
//! Mac decode.

use std::path::{Path, PathBuf};
use std::time::Duration;

use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_transport::{Client, request as named};
use serde_json::{Value, json};

use super::dispatch;
use crate::session::Session;

#[path = "../../../../test/daemon_binary.rs"]
mod test_binary;

fn daemon_binary() -> PathBuf {
    test_binary::daemon_binary().expect("no farcoolerd above the test binary: run `cargo build -p farcooler-daemon` first")
}

struct Daemon {
    process: std::process::Child,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

/// Reaps the tmux server of the runtime directory when the test ends,
/// however many daemons it ran there.
struct Reaper(PathBuf);

impl Drop for Reaper {
    fn drop(&mut self) {
        if let Ok(install) = std::fs::read_to_string(self.0.join("install-id")) {
            farcooler_tmux::reap_server(&format!("farcooler-{}", install.trim()));
        }
    }
}

/// A daemon whose projectors open as a viewer asks, as a runner's do. Its
/// config.toml is the test's own, never this Mac's.
async fn daemon(dir: &Path) -> Daemon {
    let process = std::process::Command::new(daemon_binary())
        .env("FARCOOLER_HOME", dir)
        .env("FARCOOLER_CONFIG", dir.join("config.toml"))
        .env("FARCOOLER_TEST_STUB_AGENTS", "1")
        .env("CLAUDE_CONFIG_DIR", dir.join("claude"))
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn farcoolerd");
    for _ in 0..200 {
        if tokio::net::UnixStream::connect(dir.join("farcoolerd.sock")).await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Daemon { process }
}

/// Kills `daemon` as a crash would, and returns once the next one can start in
/// `dir` (ov-1638). SIGKILL closes the daemon's own descriptors, but a child it
/// was forking (git, tmux) holds copies of them until it execs, close-on-exec
/// or not. Through such a copy the old listener still accepts on the socket
/// left behind, so `daemon`'s probe was answered by nobody and its connection
/// reset at the exec; and the old lock is still held, so a daemon started then
/// takes another to be running and exits.
///
/// Both ends are waited for, not timed: the lock is free once every copy is
/// closed, and with the old socket removed only the next daemon can answer.
fn kill_and_release(daemon: Daemon, dir: &Path) {
    use std::os::fd::AsRawFd;
    drop(daemon);
    let lock = std::fs::File::open(dir.join("farcoolerd.lock")).expect("the daemon's lock file");
    // SAFETY: `lock` owns the descriptor for the whole call.
    let taken = unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) };
    assert_eq!(taken, 0, "flock: {}", std::io::Error::last_os_error());
    std::fs::remove_file(dir.join("farcoolerd.sock")).expect("the killed daemon's socket");
}

/// A worktree and a claude pane in it, made over the socket, and the path
/// claude would write the pane's transcript to.
async fn a_claude_pane(dir: &Path) -> (String, PathBuf) {
    let mut client = Client::connect(dir.join("farcoolerd.sock"), "test", "0.0.0").await.expect("socket");
    let repo = dir.join("repos/demo");
    std::fs::create_dir_all(&repo).unwrap();
    for args in [
        vec!["init", "-q", "."],
        vec!["config", "user.email", "t@example.com"],
        vec!["config", "user.name", "t"],
        vec!["config", "commit.gpgsign", "false"],
        vec!["commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        assert!(std::process::Command::new("git").args(&args).current_dir(&repo).status().unwrap().success());
    }
    let call = |method: &str, target: Option<bytes::Bytes>, payload: request::Payload| {
        let mut req = named(method);
        req.target_resource_id = target;
        req.payload = Some(payload);
        req
    };
    let add = call("repository_root.add", None, request::Payload::RepositoryRootAdd(pb::RepositoryRootAdd {
        absolute_path: dir.join("repos").to_string_lossy().into_owned(),
        typed_confirmation: String::new(),
    }));
    client.call(add).await.expect("add root");
    let register = call("repository.register", None, request::Payload::RepositoryRegister(pb::RepositoryRegister { relative_path: repo.to_string_lossy().into_owned() }));
    let Some(result::Value::Repository(repository)) = client.call(register).await.expect("register").value else { panic!("register") };
    let create = call(
        "worktree.create",
        Some(repository.id.clone()),
        request::Payload::WorktreeCreate(pb::WorktreeCreate { task_name: "rows".into(), branch: "feat/rows".into(), base_revision: "HEAD".into(), ..Default::default() }),
    );
    let Some(result::Value::Worktree(worktree)) = client.call(create).await.expect("worktree.create").value else { panic!("worktree") };
    let pane = call(
        "terminal.create",
        Some(worktree.id.clone()),
        request::Payload::TerminalCreate(pb::TerminalCreate { title: "claude".into(), command_preset: "claude".into(), ..Default::default() }),
    );
    let Some(result::Value::Terminal(terminal)) = client.call(pane).await.expect("terminal.create").value else { panic!("terminal") };
    let path = std::fs::canonicalize(worktree.worktree_path.as_deref().unwrap()).unwrap();
    let project = dir.join("home/.claude/projects").join(farcooler_core::session_log::claude_slug(&path.to_string_lossy()));
    std::fs::create_dir_all(&project).unwrap();
    let id = uuid::Uuid::from_slice(&terminal.id).unwrap().to_string();
    (id, project.join(format!("{}.jsonl", terminal.agent_session_id.unwrap())))
}

fn append(path: &Path, line: Value) {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
    writeln!(file, "{line}").unwrap();
}

fn prompt(id: &str, text: &str) -> Value {
    json!({"type":"user","promptId":id,"promptSource":"typed","uuid":format!("u-{id}"),"timestamp":"2026-10-06T10:00:00Z","message":{"content":text}})
}

fn ids(page: &Value) -> Vec<String> {
    page["rows"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn an_app_pages_follows_and_pages_again_after_a_restart() {
    let dir = farcooler_core::scratch::temp("r");
    let _reaper = Reaper(dir.path().to_path_buf());
    let first = daemon(dir.path()).await;
    let (terminal, path) = a_claude_pane(dir.path()).await;
    append(&path, prompt("p1", "Tidy the parser."));
    append(&path, json!({"type":"assistant","uuid":"a1","timestamp":"2026-10-06T10:00:01Z","message":{"content":[{"type":"text","text":"Tidied."}],"stop_reason":"end_turn"}}));

    let session = Session::connect_local(&dir.path().join("farcoolerd.sock")).await.expect("connect");
    let page = dispatch(&session, "agent.rows", &json!({ "terminal": terminal, "limit": 1 })).await.expect("agent.rows");
    assert_eq!(ids(&page), ["prose:a1:0"], "{page}");
    assert_eq!(page["moreBefore"], true);
    assert_eq!(page["rows"][0]["kind"]["Prose"]["text"], "Tidied.", "each row an object the app decodes: {page}");
    let older = dispatch(&session, "agent.rows", &json!({ "terminal": terminal, "before": page["rows"][0]["ord"] })).await.unwrap();
    assert_eq!(ids(&older), ["turn:p1"]);
    assert_eq!(older["moreBefore"], false);

    let writer = {
        let path = path.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            append(&path, prompt("p2", "And the lexer."));
        })
    };
    let ask = json!({ "terminal": terminal, "epoch": page["epoch"], "afterRev": page["rev"], "waitMs": 10_000 });
    let changes = dispatch(&session, "agent.rows_follow", &ask).await.expect("agent.rows_follow");
    writer.await.unwrap();
    assert_eq!(changes["reset"], false, "{changes}");
    let insert = changes["changes"].as_array().unwrap().iter().find(|c| c["id"] == "turn:p2").unwrap_or_else(|| panic!("{changes}"));
    assert_eq!(insert["kind"], "insert");
    assert_eq!(insert["row"]["kind"]["Turn"]["prompt"], "And the lexer.");
    let before = dispatch(&session, "agent.rows", &json!({ "terminal": terminal })).await.unwrap();
    drop(session);
    kill_and_release(first, dir.path());

    let _second = daemon(dir.path()).await;
    let session = Session::connect_local(&dir.path().join("farcoolerd.sock")).await.expect("reconnect");
    let stale = json!({ "terminal": terminal, "epoch": before["epoch"], "afterRev": before["rev"], "waitMs": 0 });
    let stale = dispatch(&session, "agent.rows_follow", &stale).await.unwrap();
    assert_eq!(stale["reset"], true, "a follower from before the restart pages again: {stale}");
    let after = dispatch(&session, "agent.rows", &json!({ "terminal": terminal })).await.unwrap();
    assert_eq!(ids(&after), ids(&before), "the same rows by id, rebuilt from the file");
    assert_ne!(after["epoch"], before["epoch"]);
    assert!(matches!(dispatch(&session, "agent.rows", &json!({})).await, Err(crate::session::SessionError::Protocol(_))), "no terminal, no call");
}

/// No setting (ov-830): with nothing in its config.toml a runner's hello
/// offers `agent_rows`, and `host` says its projector is on, which an app
/// from before reads as its switch. Goes red with the setting's gate back.
#[tokio::test]
async fn a_runner_offers_rows_with_no_setting() {
    let dir = farcooler_core::scratch::temp("p");
    let _reaper = Reaper(dir.path().to_path_buf());
    let _daemon = daemon(dir.path()).await;
    let socket = dir.path().join("farcoolerd.sock");
    let session = Session::connect_local(&socket).await.expect("connect");
    let host = dispatch(&session, "host", &json!({})).await.expect("host");
    assert_eq!(host["projector"], true, "{host}");
    assert!(host["capabilities"].as_array().unwrap().iter().any(|c| c == "agent_rows"), "{host}");
}
