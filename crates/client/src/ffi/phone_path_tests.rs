//! A phone's calls, the whole way it sends them: `dispatch` with the JSON an
//! app passes, a `Session`, and the daemon's own `RpcFactory` at the scope the
//! phone was enrolled with.
//!
//! In process, with the daemon as a library. Every hop is the shipped code
//! except two: SSH, which is a byte pipe under the session, and the C strings
//! around `farcooler_client_call`, which carry this JSON unchanged.
//!
//! It exists because each hop had its own list of methods and they disagreed.
//! The daemon once refused calls a phone made as methods it did not know, and
//! the FFI had no arm for others. Every unit test was green.

use std::sync::Arc;

use farcooler_daemon::{rpc::RpcFactory, service::Service, watch::Watcher};
use farcooler_protocol::method::Method;
use farcooler_protocol::v1::{ErrorCode, Scope, TerminalIntent};
use farcooler_transport::{HandshakeConfig, Peer, UnixListenerServer};
use serde_json::json;

use super::{dispatch, route::route};
use crate::session::{Session, SessionError};

/// A runner whose every connection is at one scope, with one agent pane.
pub(crate) struct Runner {
    _dir: farcooler_core::scratch::Scratch,
    pub(crate) socket: std::path::PathBuf,
    pub(crate) service: Arc<Service>,
    /// The runner's own `authorized_keys`, in its scratch home.
    pub(crate) authorized_keys: std::path::PathBuf,
}

/// Take down any tmux server the service started, as the daemon's own
/// harnesses do and for their reason: nothing else ever will.
///
/// A rep started here runs a real `claude` whose command line names the scratch
/// directory (`CLAUDE_CONFIG_DIR=<dir>`). The tmux server going does not end it
/// at once, and a straggler writes its config back after the directory and the
/// process-wide root are gone, which the leak check reports (ov-1562). So the
/// processes that name the directory, and what they started, are ended too.
impl Drop for Runner {
    fn drop(&mut self) {
        let stragglers = processes_naming(self._dir.path());
        farcooler_tmux::reap_server(self.service.tmux.socket());
        end_processes(&stragglers);
    }
}

/// The ids of the processes whose command line names `dir`, and of everything under them.
fn processes_naming(dir: &std::path::Path) -> Vec<i32> {
    fn lines(args: &[&str]) -> Vec<i32> {
        let out = std::process::Command::new("pgrep").args(args).output();
        out.map(|out| String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.trim().parse().ok()).collect()).unwrap_or_default()
    }
    let mut found = lines(&["-f", "--", &dir.to_string_lossy()]);
    let mut next = 0;
    while next < found.len() {
        let children = lines(&["-P", &found[next].to_string()]);
        for pid in children {
            if !found.contains(&pid) { found.push(pid); }
        }
        next += 1;
    }
    found
}

/// Kill what is still alive of `pids` and wait, for no more than three seconds, for them to go.
fn end_processes(pids: &[i32]) {
    let alive = |pid: i32| unsafe { libc::kill(pid, 0) == 0 };
    for &pid in pids {
        // SAFETY: a signal to a process this runner started.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while pids.iter().any(|&pid| alive(pid)) && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

pub(crate) async fn a_runner(scope: Scope) -> Runner {
    a_runner_for(scope, None).await
}

/// `a_runner`, with the connection made as the enrolled device `client_id`
/// (a member's, once the store binds it to one), not the owner's.
pub(crate) async fn a_runner_for(scope: Scope, client_id: Option<&str>) -> Runner {
    a_runner_with(scope, client_id, |service, _| service).await
}

/// `a_runner_for`, with `shape` applied to the service before it is shared. It
/// is given the runner's scratch directory, which goes with the runner.
pub(crate) async fn a_runner_with(scope: Scope, client_id: Option<&str>, shape: impl FnOnce(Service, &std::path::Path) -> Service) -> Runner {
    let client_id = client_id.map(str::to_string);
    // A rep started here runs the stub, never the claude on this machine, which
    // also leaves folders of its own in TMPDIR.
    farcooler_daemon::service::stub_agents_in_this_process();
    // Short, because the agent socket lives in it and macOS caps a socket path
    // at 104 bytes. The system temporary directory alone is most of that.
    let dir = farcooler_core::scratch::temp("p");
    let socket = dir.path().join("d.sock");
    let home = dir.path().join("home");
    std::fs::create_dir(&home).unwrap();
    // The runner's Claude account, in the scratch home, never the real one (ov-508).
    std::fs::write(home.join(".claude.json"), r#"{"oauthAccount":{"emailAddress":"owner@example.com"}}"#).unwrap();
    let service = Arc::new(shape(
        Service::open_in(dir.path().to_path_buf())
            .await
            .expect("service")
            .enrolling_into(home.join(".ssh").join("authorized_keys"))
            .reading_claude_account_from(home.join(".claude.json"))
            // A member's launch meets the claude floor on a claimed version,
            // never by asking the claude on this machine (ov-583).
            .claiming_claude_version(Some(farcooler_daemon::claude_logins::MIN_MEMBER_CLAUDE)),
        dir.path(),
    ));

    // A repository, its checkout and a claude pane, made in the store: nothing
    // here needs git or tmux, only a pane id the daemon can find.
    let store = &service.store;
    let host = uuid::Uuid::now_v7();
    let root = store.create_repository_root(host, "/repos/phone", 1_000).unwrap();
    let repo = store.create_repository(host, root.id, "repo", "/repos/phone/.git", "").unwrap();
    let main = store.ensure_main_workspace(repo.id).unwrap();
    let worktree = store.create_worktree(repo.id, "main", "/repos/phone", true).unwrap();
    store.assign_worktree(worktree.id, main.id).unwrap();
    store.create_terminal_for_task(worktree.id, "pane", "claude", TerminalIntent::Running, 80, 24, None).unwrap();

    let server = UnixListenerServer::bind(&socket).expect("bind");
    let (svc, watcher) = (service.clone(), Watcher::new(service.clone()));
    tokio::spawn(async move {
        let _ = server
            .serve(move |_| {
                Some((
                    HandshakeConfig { daemon_version: "test".into() },
                    RpcFactory::new(
                        svc.clone(),
                        watcher.clone(),
                        Arc::new(tokio::sync::Notify::new()),
                        Peer { client_id: client_id.clone(), scope },
                    ),
                ))
            })
            .await;
    });
    tokio::task::yield_now().await;
    Runner { _dir: dir, socket, service, authorized_keys: home.join(".ssh").join("authorized_keys") }
}

/// A runner that refuses every request it is sent, as `not_found`.
///
/// For asking whether `dispatch` has an arm for a name, and nothing else: an
/// arm that reaches the runner comes back refused, an arm that checks its
/// arguments first comes back with its own complaint, and only a name with no
/// arm at all comes back as `unknown method`.
async fn a_runner_that_refuses_everything(socket: &std::path::Path) {
    use farcooler_protocol::v1::{self as pb, response, wire_envelope};
    use farcooler_transport::codec::{FrameReader, FrameWriter};
    let envelope = |body| pb::WireEnvelope {
        protocol_version: farcooler_protocol::PROTOCOL_VERSION,
        message_id: farcooler_protocol::ids::new_id(),
        body: Some(body),
    };
    let listener = tokio::net::UnixListener::bind(socket).expect("bind");
    tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else { return };
        let (read, write) = stream.into_split();
        let mut reader = FrameReader::new(read);
        let mut writer = FrameWriter::new(write);
        let Ok(Some(_hello)) = reader.read_frame().await else { return };
        let hello = envelope(wire_envelope::Body::ServerHello(pb::ServerHello {
            selected_protocol_version: farcooler_protocol::PROTOCOL_VERSION,
            daemon_version: "a runner that refuses everything".into(),
            max_control_envelope_bytes: farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES as u32,
            max_terminal_payload_bytes: farcooler_protocol::MAX_TERMINAL_PAYLOAD_BYTES as u32,
            capabilities: farcooler_protocol::capability::ALL.iter().map(|c| c.to_string()).collect(),
            ..Default::default()
        }));
        if writer.write_frame(&hello).await.is_err() {
            return;
        }
        while let Ok(Some(frame)) = reader.read_frame().await {
            let Some(wire_envelope::Body::Request(req)) = frame.body else { continue };
            let reply = envelope(wire_envelope::Body::Response(pb::Response {
                request_id: req.request_id,
                outcome: Some(response::Outcome::Error(pb::Error {
                    code: ErrorCode::NotFound as i32,
                    message: "refused".into(),
                    ..Default::default()
                })),
            }));
            if writer.write_frame(&reply).await.is_err() {
                return;
            }
        }
    });
}

/// Whether `dispatch` has an arm for `name`, asked of a runner that refuses
/// everything, with no arguments. A routed name with no arm falls to the
/// last arm's "routed but not handled", which is the miss this looks for
/// (ov-373: it used to look only for "unknown method", which a routed name
/// never answers, so a removed arm passed).
async fn is_routed(session: &mut Session, name: &str) -> bool {
    let answer = tokio::time::timeout(std::time::Duration::from_secs(5), dispatch(session, name, &json!({})))
        .await
        .unwrap_or_else(|_| panic!("{name} never answered"));
    !matches!(answer, Err(SessionError::Protocol(m))
        if m == format!("unknown method: {name}") || m == format!("method routed but not handled: {name}"))
}

/// Every route `route` declares has an arm in `dispatch`, called the way an
/// app calls it, against a runner that refuses everything.
#[tokio::test]
async fn every_route_has_an_arm() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("r.sock");
    a_runner_that_refuses_everything(&socket).await;
    let mut session = Session::connect_local(&socket).await.expect("connect");

    let mut missing = Vec::new();
    for &method in Method::ALL {
        if let Some(name) = route(method)
            && !is_routed(&mut session, name).await
        {
            missing.push(format!("{method:?} as {name}"));
        }
    }
    assert!(missing.is_empty(), "declared routes `dispatch` has no arm for: {missing:#?}");
}

/// The task writes the orchestrator owns (ov-184). The CLI makes them; a
/// phone, through this library, never can.
const PHONES_NEVER_WRITE_A_TASK: [Method; 5] =
    [Method::TaskCreate, Method::TaskUpdate, Method::TaskSetStatus, Method::TaskMove, Method::TaskBlock];

/// **No phone can create, edit, re-status, move or block a task** (ov-184).
///
/// Check the route declaration and the dispatch arm for each forbidden write.
/// Answering stays, through
/// `task.note`, which `task_note_of` holds to answers.
#[tokio::test]
async fn the_c_boundary_cannot_write_a_task() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("r.sock");
    a_runner_that_refuses_everything(&socket).await;
    let mut session = Session::connect_local(&socket).await.expect("connect");

    for method in PHONES_NEVER_WRITE_A_TASK {
        assert_eq!(route(method), None, "{} has a phone route", method.name());
        assert!(!is_routed(&mut session, method.name()).await, "`dispatch` has an arm for {}", method.name());
    }
    // The answer path is still routed, so the check above is not passing on
    // a session that refuses every name.
    assert!(is_routed(&mut session, "task.note").await, "answering lost its arm");
}

/// **A phone's answer still goes out; nothing else on a task does** (ov-184).
///
/// Through `dispatch`, as an app calls it: an `answer` reaches the runner
/// (this one refuses everything, so reaching it is a refusal, not a protocol
/// error), as the user, which is what wakes the agent waiting on it
/// (`Store::add_note_waking`). Every other kind stops here, before the wire.
#[tokio::test]
async fn a_phone_answer_reaches_the_runner_and_no_other_note_does() {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("r.sock");
    a_runner_that_refuses_everything(&socket).await;
    let session = Session::connect_local(&socket).await.expect("connect");
    let task = uuid::Uuid::now_v7().to_string();

    let answer = dispatch(&session, "task.note", &json!({ "task": task, "kind": "answer", "body": "Postgres" }))
        .await;
    assert!(matches!(answer, Err(SessionError::Refused { .. })), "the answer never reached the runner: {answer:?}");

    for kind in ["comment", "progress", "finding", "question", "decision", "status_change", "created"] {
        let note = dispatch(&session, "task.note", &json!({ "task": task, "kind": kind, "body": "x" })).await;
        assert!(matches!(note, Err(SessionError::Protocol(_))), "a {kind} note went out: {note:?}");
    }
}

#[tokio::test]
async fn a_phone_reorders_the_runner_board_for_other_sessions() {
    let runner = a_runner(Scope::Control).await;
    let store = &runner.service.store;
    let host = uuid::Uuid::now_v7();
    let root = store.create_repository_root(host, "/repos/phone-order", 1_000).unwrap();
    let repository = store.create_repository(host, root.id, "ordered", "/repos/phone-order/.git", "").unwrap().id;
    let workspace = store.ensure_main_workspace(repository).unwrap().id;
    let first = store.create_task(workspace, "First", farcooler_store::models::Actor::User).unwrap();
    let second = store.create_task(workspace, "Second", farcooler_store::models::Actor::User).unwrap();
    let writer = Session::connect_local(&runner.socket).await.expect("connect");
    let reader = Session::connect_local(&runner.socket).await.expect("connect");
    dispatch(&writer, "task.reorder", &json!({
        "task": second.id.to_string(), "anchor": first.id.to_string(), "after": false
    })).await.unwrap();
    let board = reader.tasks(repository, Some(workspace)).await.unwrap();
    assert_eq!(board["tasks"][0]["key"], second.key);
    assert_eq!(board["tasks"][1]["key"], first.key);
}
