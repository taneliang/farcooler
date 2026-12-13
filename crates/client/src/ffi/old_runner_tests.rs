//! What an old runner is asked: a call it can't serve is refused here, before
//! a request is sent, with the code the runner itself would have used, so the
//! app falls back rather than waiting on an answer that won't come (ov-1801).
//!
//! Each row goes through `dispatch`, as an app's call does. The peer says
//! hello as a runner offering exactly the row's capabilities and records what
//! it is sent. A row whose call such a runner serves names the request it must
//! send, so a check widened to it goes red too. Every failing row is reported,
//! not the first.

use std::sync::{Arc, Mutex};

use farcooler_protocol::capability as cap;
use farcooler_protocol::v1::{self as pb, ServerHello, WireEnvelope, response, result, wire_envelope};
use farcooler_transport::codec::{FrameReader, FrameWriter};
use serde_json::{Value, json};

use super::dispatch;
use crate::session::{Session, SessionError};

/// A runner offering `capabilities`, and the method of every request it reads.
async fn an_old_runner(socket: &std::path::Path, capabilities: Vec<String>) -> Arc<Mutex<Vec<String>>> {
    let envelope = |body| WireEnvelope {
        protocol_version: farcooler_protocol::PROTOCOL_VERSION,
        message_id: farcooler_protocol::ids::new_id(),
        body: Some(body),
    };
    let sent = Arc::new(Mutex::new(Vec::new()));
    let recorded = sent.clone();
    let listener = tokio::net::UnixListener::bind(socket).expect("bind");
    tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else { return };
        let (read, write) = stream.into_split();
        let mut reader = FrameReader::new(read);
        let mut writer = FrameWriter::new(write);
        let Ok(Some(_hello)) = reader.read_frame().await else { return };
        let hello = envelope(wire_envelope::Body::ServerHello(ServerHello {
            selected_protocol_version: farcooler_protocol::PROTOCOL_VERSION,
            daemon_version: "an old runner".into(),
            max_control_envelope_bytes: farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES as u32,
            max_terminal_payload_bytes: farcooler_protocol::MAX_TERMINAL_PAYLOAD_BYTES as u32,
            capabilities,
            ..Default::default()
        }));
        if writer.write_frame(&hello).await.is_err() {
            return;
        }
        while let Ok(Some(frame)) = reader.read_frame().await {
            let Some(wire_envelope::Body::Request(request)) = frame.body else { continue };
            recorded.lock().unwrap().push(request.method);
            let reply = envelope(wire_envelope::Body::Response(pb::Response {
                request_id: request.request_id,
                outcome: Some(response::Outcome::Result(pb::Result { value: Some(result::Value::Empty(pb::Empty {})) })),
            }));
            if writer.write_frame(&reply).await.is_err() {
                return;
            }
        }
    });
    sent
}

enum Then {
    /// Refused as unsupported, not retryable, with nothing sent.
    Refused,
    /// Not refused: this request is sent.
    Sends(&'static str),
}

/// `(what the runner offers, the app's call, its arguments, what happens)`.
fn rows() -> Vec<(Vec<String>, &'static str, Value, Then)> {
    use Then::{Refused, Sends};
    let id = uuid::Uuid::now_v7().to_string();
    let offers = |names: &[&str]| names.iter().map(|c| c.to_string()).collect::<Vec<_>>();
    // A runner from before the board: the two floor capabilities.
    let floor = offers(&[cap::WORKTREES, cap::TERMINALS]);
    let all_but = |gone: &str| offers(&cap::ALL.iter().copied().filter(|c| *c != gone).collect::<Vec<_>>());
    let board = json!({ "repository": id });
    let task = json!({ "task": id });
    let note = json!({ "task": id, "kind": "answer", "body": "Postgres" });
    let start = json!({ "workspace": id, "harness": "claude" });
    let read = json!({ "workspace": id, "floor": 1 });
    let folder = json!({ "folder": "logs" });
    let tree = json!({ "worktree": id });
    vec![
        (floor.clone(), "task.list", board.clone(), Refused),
        (offers(&[]), "task.list", board.clone(), Refused),
        (offers(&[cap::TASKS]), "task.list", board, Sends("task.list")),
        (floor.clone(), "task.get", task.clone(), Refused),
        (floor.clone(), "needs_you", json!({}), Refused),
        (floor.clone(), "task.note", note, Refused),
        (floor, "workspace.start_orchestrator", start, Refused),
        (offers(&["workspaces", "tasks", "workstreams"]), "workspace.mark_read", read.clone(), Refused),
        (offers(&["workstreams", cap::BOARD_READS]), "workspace.mark_read", read, Sends("workspace.mark_read")),
        (offers(&[cap::WORKTREE_FILES]), "worktree.list_dir", folder, Refused),
        (offers(&[cap::WORKTREE_FILES]), "worktree.list_dir", tree.clone(), Sends("worktree.list_dir")),
        (offers(&["tasks"]), "worktree.list_dir", tree, Refused),
        (all_but(cap::BRING_DRAFT), "terminal.bring_draft", json!({ "terminal": id }), Refused),
        (offers(&["agent_rows"]), "agent.rows", json!({ "terminal": id, "agent": "a1" }), Refused),
    ]
}

#[tokio::test]
async fn an_old_runner_is_refused_before_anything_is_sent() {
    let unsupported = pb::ErrorCode::CapabilityUnsupported as i32;
    let mut wrong = Vec::new();
    for (offered, method, args, then) in rows() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("r.sock");
        let sent = an_old_runner(&socket, offered.clone()).await;
        let session = Session::connect_local(&socket).await.expect("connect");
        // Bounded: a call that went out waits on an answer it can't read.
        let asked = tokio::time::timeout(std::time::Duration::from_secs(5), dispatch(&session, method, &args))
            .await
            .unwrap_or_else(|_| panic!("{method} never answered"));
        let sent = sent.lock().unwrap().clone();
        let problem = match then {
            Then::Sends(request) => (!sent.iter().any(|m| m == request))
                .then(|| format!("meant to send {request}, sent {sent:?}, got {asked:?}")),
            Then::Refused => match asked {
                Err(SessionError::Refused { code, retryable, .. }) if code == unsupported && !retryable => {
                    (!sent.is_empty()).then(|| format!("sent {sent:?}"))
                }
                other => Some(format!("not refused as unsupported: {other:?}")),
            },
        };
        if let Some(problem) = problem {
            wrong.push(format!("`{method}` {args} with {offered:?}: {problem}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
