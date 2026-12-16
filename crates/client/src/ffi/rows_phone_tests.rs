//! A terminal's agent rows the way an app reads them (ov-366): `dispatch`
//! with the JSON an app passes, a `Session`, and the runner's `Service` served
//! in this process (`test/in_process_daemon.rs`, ov-1801), with no projector
//! flag (ov-830). The daemon's own tests cover the
//! socket, the relayed stdio and a killed `farcoolerd`
//! (`tests/it/agent_rows_over_every_transport.rs`); this is the FFI's JSON on top,
//! which iOS, Android and the Mac decode. One test spawns the binary.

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

#[path = "../../../../test/in_process_daemon.rs"]
mod in_process;

/// A spawned `farcoolerd`, killed with its tmux server when the test ends.
struct RealDaemon {
    process: std::process::Child,
    dir: PathBuf,
}

impl Drop for RealDaemon {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
        if let Ok(install) = std::fs::read_to_string(self.dir.join("install-id")) {
            farcooler_tmux::reap_server(&format!("farcooler-{}", install.trim()));
        }
    }
}

/// A daemon run as a runner is. Its config.toml is the test's own, never this
/// Mac's.
async fn real_daemon(dir: &Path) -> RealDaemon {
    let process = std::process::Command::new(daemon_binary())
        .env("FARCOOLER_HOME", dir)
        .env("FARCOOLER_CONFIG", dir.join("config.toml"))
        .env("FARCOOLER_TEST_STUB_AGENTS", "1")
        .env("CLAUDE_CONFIG_DIR", dir.join("claude"))
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn farcoolerd");
    let daemon = RealDaemon { process, dir: dir.to_path_buf() };
    // Up to a minute, and said if not: ten seconds went by on a loaded gate
    // and the test failed later, on a socket that wasn't there (ov-1801).
    let started = std::time::Instant::now();
    while tokio::net::UnixStream::connect(dir.join("farcoolerd.sock")).await.is_err() {
        assert!(started.elapsed() < Duration::from_secs(60), "the daemon never listened");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    daemon
}

/// A worktree and a claude pane in it, made over the socket, and the path
/// claude would write the pane's transcript to.
async fn a_claude_pane(socket: &Path, dir: &Path) -> (String, PathBuf) {
    let mut client = Client::connect(socket, "test", "0.0.0").await.expect("socket");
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
async fn an_app_pages_follows_and_is_told_to_page_again() {
    let dir = farcooler_core::scratch::temp("r");
    let runner = in_process::serve(dir.path()).await;
    let (terminal, path) = a_claude_pane(&runner.socket, dir.path()).await;
    append(&path, prompt("p1", "Tidy the parser."));
    append(&path, json!({"type":"assistant","uuid":"a1","timestamp":"2026-10-06T10:00:01Z","message":{"content":[{"type":"text","text":"Tidied."}],"stop_reason":"end_turn"}}));

    let session = Session::connect_local(&runner.socket).await.expect("connect");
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
    // What a follower from before a restart holds is an epoch this runner
    // doesn't: told to page again. The restart itself is the daemon's to
    // prove, against a killed `farcoolerd` (`agent_rows_over_every_
    // transport.rs`): a runner's projectors outlive an in-process `Service`.
    let now = dispatch(&session, "agent.rows", &json!({ "terminal": terminal })).await.unwrap();
    let stale = json!({ "terminal": terminal, "epoch": now["epoch"].as_u64().unwrap() - 1, "afterRev": now["rev"], "waitMs": 0 });
    let stale = dispatch(&session, "agent.rows_follow", &stale).await.unwrap();
    assert_eq!(stale["reset"], true, "a follower from before the restart pages again: {stale}");
    assert_eq!(stale["epoch"], now["epoch"], "and is told which epoch to page: {stale}");
    assert!(matches!(dispatch(&session, "agent.rows", &json!({})).await, Err(crate::session::SessionError::Protocol(_))), "no terminal, no call");
}

/// No setting (ov-830): with nothing in its config.toml a runner's hello
/// offers `agent_rows`, and `host` says its projector is on, which an app
/// from before reads as its switch. Goes red with the setting's gate back.
/// **This binary's one test against a spawned `farcoolerd`** (ov-1801).
#[tokio::test]
async fn a_runner_offers_rows_with_no_setting() {
    let dir = farcooler_core::scratch::temp("p");
    let _daemon = real_daemon(dir.path()).await;
    let socket = dir.path().join("farcoolerd.sock");
    let session = Session::connect_local(&socket).await.expect("connect");
    let host = dispatch(&session, "host", &json!({})).await.expect("host");
    assert_eq!(host["projector"], true, "{host}");
    assert!(host["capabilities"].as_array().unwrap().iter().any(|c| c == "agent_rows"), "{host}");
}
