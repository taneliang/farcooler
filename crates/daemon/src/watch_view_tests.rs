use super::*;

fn payload(json: &str) -> farcooler_protocol::v1::WorkflowCommand {
    farcooler_protocol::v1::WorkflowCommand { schema: 1, json: json.into() }
}

#[test]
fn the_item_is_all_a_watch_can_name() {
    assert_eq!(item_of(&payload(r#"{"item":"ov-9"}"#)).as_deref(), Some("ov-9"));
    // Nothing else rides along: no keys, no size, no terminal id.
    assert_eq!(item_of(&payload(r#"{"item":"ov-9","keys":"rm -rf /\n"}"#)), None);
    assert_eq!(item_of(&payload(r#"{"item":"ov-9","columns":10}"#)), None);
}

#[test]
fn this_module_has_no_way_to_type_or_resize() {
    // The door in hands out a Runtime; what it is used for here is `attach`, which only reads.
    // If anyone wires an input verb into the watch path, this goes red.
    let source = include_str!("watch_view.rs");
    let rpc = include_str!("rpc/dispatch_workspace.rs");
    let start = rpc.find("\"workflow.watch\" =>").unwrap();
    let end = rpc[start..].find("\"workflow.cutover\" =>").unwrap();
    // The dispatch arm, and the handler it calls (R-111 moved it out of `rpc.rs`).
    let handler = format!("{}\n{}", &rpc[start..start + end], include_str!("rpc/watch.rs"));
    let code = source.split("#[cfg(test)]").next().unwrap();
    let strip = |text: &str| text.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    let (code, handler) = (strip(code), strip(&handler));
    for verb in ["send_keys", "send_literal", "send_bytes_hex", "send_bytes", "resize", "set_pane_size", "input_from", "mark_input", "paste", "send_input", "input_channel", ".tell(", "interrupt", "send-keys", "resize_terminal", ".tmux"] {
        assert!(!code.contains(verb) && !handler.contains(verb), "the watch path mentions {verb}");
    }
    assert!(code.contains(".attach("));
}

// ---- a real pane: a watcher sees it and cannot touch it ----

use std::sync::{Arc, Mutex};
use std::time::Duration;
use uuid::Uuid;

/// Collects what `attach` would send a phone or the Mac.
struct Collect(Arc<Mutex<Vec<u8>>>);
impl crate::resync::AttachSink for Collect {
    fn open(&mut self, picture: Vec<u8>) -> bool { self.0.lock().unwrap().extend(picture); true }
    fn output(&mut self, bytes: Vec<u8>) -> crate::resync::Taken { self.0.lock().unwrap().extend(bytes); crate::resync::Taken::Sent }
    async fn caught_up(&self) -> bool { true }
    fn resync(&mut self, picture: Vec<u8>) -> bool { self.0.lock().unwrap().extend(picture); true }
}

async fn until(what: &str, mut ok: impl FnMut() -> bool) {
    for _ in 0..600 {
        if ok() { return; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never saw {what}");
}

/// The pane's program records every line it is typed and its size, so a test can tell exactly what reached it.
const PROGRAM: &str = "stty size > size.txt; echo ready; while read -r line; do echo \"$line\" >> typed.txt; echo \"got $line\"; done";

#[tokio::test]
async fn a_watcher_sees_the_agent_and_nothing_it_does_reaches_the_pane() {
    if crate::runtime::fanout_binary().is_none() {
        assert!(std::env::var_os("CI").is_none(), "no farcoolerd beside the test binary");
        eprintln!("SKIP: no farcoolerd beside the test binary (run `cargo test -p farcooler-daemon`)");
        return;
    }
    let dir = farcooler_core::scratch::dir("watch-view");
    let server = farcooler_tmux::TmuxServer::in_dir(&format!("test-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    let terminal = Uuid::now_v7();
    let window = server.create_terminal_window(Uuid::now_v7(), terminal, "t", dir.to_str().unwrap(), &format!("sh -c '{PROGRAM}'")).await.unwrap();
    let pane = server.list_tagged_panes().await.unwrap().into_iter().find(|p| p.pane_id == window.pane_id).unwrap();
    let (columns, rows) = (pane.columns, pane.rows);
    let _listed = publish("ws", "ov-1", server.clone(), pane);

    // Watch it, the way `workflow.watch` does.
    let (runtime, pane) = lookup("ws", "ov-1").expect("listed while it runs");
    let seen = Arc::new(Mutex::new(Vec::new()));
    let task = tokio::spawn({ let seen = seen.clone(); async move { let _ = runtime.attach(pane, Collect(seen)).await; } });
    let text = |seen: &Arc<Mutex<Vec<u8>>>| String::from_utf8_lossy(&seen.lock().unwrap()).into_owned();
    until("the opening picture", || text(&seen).contains("ready")).await;

    // The control: the engine's own input reaches the pane and the watcher sees the result, so the
    // checks below cannot pass merely because nothing moves.
    // Sent until the live pipe is up: the opening picture comes first and the pipe a moment later.
    for _ in 0..200 {
        server.send_keys(&window.pane_id, "engine\n").await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        if text(&seen).contains("got engine") { break; }
    }
    assert!(text(&seen).contains("got engine"), "the live stream never carried the engine's line: {:?}", text(&seen));

    // What the daemon's own terminal verbs can do with this terminal's id: it is in no inventory they read.
    // Opened for real: a failure to open is a failure of the test, not a skipped check.
    let daemons = crate::runtime::Runtime::open_in(&dir.join("daemon")).await.expect("a daemon runtime of its own");
    assert!(daemons.send_input(terminal, "typed by a viewer\n").await.is_err());
    assert!(daemons.resolve_terminal(&terminal.simple().to_string()).is_err());
    // And a watcher has no verb of its own: the only thing the handle is used for is `attach`.
    tokio::time::sleep(Duration::from_millis(500)).await;

    let typed = std::fs::read_to_string(dir.join("typed.txt")).unwrap();
    assert!(typed.lines().all(|l| l == "engine"), "something besides the engine reached the pane: {typed:?}");
    let (now_columns, now_rows) = server.window_size(&window.window_id).await.unwrap();
    assert_eq!((now_columns, now_rows), (columns, rows), "watching resized the pane");
    assert!(std::fs::read_to_string(dir.join("size.txt")).unwrap().trim().ends_with(&columns.to_string()));

    // Gone with the run: unlisted, and the stream ends.
    drop(_listed);
    assert!(lookup("ws", "ov-1").is_none());
    task.abort();
    farcooler_tmux::reap_server(server.socket());
}

// ---- who may watch, and what a failed attach tells the watcher (ov-976 review) ----

/// ov-1000: a member watches a run's agent as the owner does, through the same read-only path
/// (`a_watcher_sees_the_agent_and_nothing_it_does_reaches_the_pane`); a released device does not.
#[tokio::test]
async fn a_member_watches_a_run_and_a_released_device_does_not() {
    use crate::people::Person;
    let (push, mut rx) = farcooler_transport::push_queue(64);
    let workspace = Uuid::now_v7();
    let ask = payload(r#"{"item":"ov-9"}"#);
    let released = start(push.clone(), Person::Released, workspace, &ask, || true);
    assert!(matches!(released, Err(farcooler_core::DomainError::ScopeDenied { needed: "owner" })), "a released device got past the check");
    // Let through the check: with nothing running for the item the answer is "not found", not a refusal.
    for person in [Person::Owner, Person::Member("alice".into())] {
        assert!(matches!(start(push.clone(), person.clone(), workspace, &ask, || true), Err(farcooler_core::DomainError::NotFound)), "{person:?}");
    }
    let dir = farcooler_core::scratch::dir("watch-member");
    let server = farcooler_tmux::TmuxServer::in_dir(&format!("test-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    let window = server.create_terminal_window(Uuid::now_v7(), Uuid::now_v7(), "t", dir.to_str().unwrap(), "sh -c 'echo member can see this; sleep 30'").await.unwrap();
    let pane = server.list_tagged_panes().await.unwrap().into_iter().find(|p| p.pane_id == window.pane_id).unwrap();
    let terminal = pane.terminal_id;
    let _listed = publish(&workspace.to_string(), "ov-9", server.clone(), pane);
    let (task, _reply) = start(push, Person::Member("alice".into()), workspace, &ask, || true).expect("a member watches");
    let mut seen = String::new();
    while !seen.contains("member can see this") {
        let event = tokio::time::timeout(Duration::from_secs(20), rx.recv()).await.expect("a frame in time").expect("a frame");
        if let Some(farcooler_protocol::v1::event::Payload::TerminalFrame(frame)) = event.payload
            && let Some(farcooler_protocol::v1::terminal_frame::Kind::Output(output)) = frame.kind
        {
            assert_eq!(frame.terminal_id.as_ref(), terminal.as_bytes().as_slice(), "the run's pane, and no other");
            seen.push_str(&String::from_utf8_lossy(&output.payload));
        }
    }
    task.abort();
    farcooler_tmux::reap_server(server.socket());
}

#[tokio::test]
async fn a_failed_attach_while_the_agent_runs_says_so() {
    let (push, mut rx) = farcooler_transport::push_queue(8);
    crate::resync::TerminalSink::new(push, Uuid::now_v7(), 0).watch_failed();
    let event = rx.recv().await.expect("a frame");
    let Some(farcooler_protocol::v1::event::Payload::TerminalFrame(frame)) = event.payload else { panic!("not a terminal frame") };
    let Some(farcooler_protocol::v1::terminal_frame::Kind::Gap(gap)) = frame.kind else { panic!("not a gap") };
    assert_eq!(gap.reason, farcooler_protocol::v1::GapReason::Unspecified as i32);
    // And the watch task sends it: the attach's end is not silence while the pane lives.
    let source = include_str!("watch_view.rs").split("#[cfg(test)]").next().unwrap();
    assert!(source.contains("ending.watch_failed()"), "a failed attach is never reported");
}

/// R-111, L2: a running watch ends once its watcher may no longer watch (removed, or their device released),
/// while the agent still runs, and the watcher is told it ended.
#[tokio::test]
async fn a_watch_ends_when_its_watcher_is_turned_away() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let (push, mut rx) = farcooler_transport::push_queue(64);
    let workspace = Uuid::now_v7();
    let dir = farcooler_core::scratch::dir("watch-ends");
    let server = farcooler_tmux::TmuxServer::in_dir(&format!("test-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    let window = server.create_terminal_window(Uuid::now_v7(), Uuid::now_v7(), "t", dir.to_str().unwrap(), "sh -c 'echo watched; sleep 60'").await.unwrap();
    let pane = server.list_tagged_panes().await.unwrap().into_iter().find(|p| p.pane_id == window.pane_id).unwrap();
    let _listed = publish(&workspace.to_string(), "ov-9", server.clone(), pane);
    let allowed = Arc::new(AtomicBool::new(true));
    let still = { let allowed = allowed.clone(); move || allowed.load(Ordering::SeqCst) };
    let (task, _reply) = start(push, crate::people::Person::Member("alice".into()), workspace, &payload(r#"{"item":"ov-9"}"#), still)
        .expect("a member watches");
    let mut seen = String::new();
    while !seen.contains("watched") {
        let event = tokio::time::timeout(Duration::from_secs(20), rx.recv()).await.expect("a frame in time").expect("a frame");
        if let Some(farcooler_protocol::v1::event::Payload::TerminalFrame(frame)) = event.payload
            && let Some(farcooler_protocol::v1::terminal_frame::Kind::Output(output)) = frame.kind
        {
            seen.push_str(&String::from_utf8_lossy(&output.payload));
        }
    }
    assert!(!task.is_finished(), "watching while allowed");
    allowed.store(false, Ordering::SeqCst);
    tokio::time::timeout(RECHECK * 5, task).await.expect("the watch ends once its watcher is turned away").unwrap();
    let mut told = false;
    while let Ok(Some(event)) = tokio::time::timeout(Duration::from_millis(200), rx.recv()).await {
        if let Some(farcooler_protocol::v1::event::Payload::TerminalFrame(frame)) = event.payload
            && matches!(frame.kind, Some(farcooler_protocol::v1::terminal_frame::Kind::Gap(_)))
        { told = true; }
    }
    assert!(told, "the watcher is told the watch ended");
    farcooler_tmux::reap_server(server.socket());
}

/// `terminal read` and `terminal screen` on the id `agent list` prints (ov-1580): the daemon's own tmux never lists an
/// engine pane, so `terminal.screen` finds it here.
#[tokio::test]
async fn an_engine_agents_terminal_id_reads_its_screen() {
    let dir = farcooler_core::scratch::dir("watch-view-screen");
    let server = farcooler_tmux::TmuxServer::in_dir(&format!("test-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    struct Reap(String);
    impl Drop for Reap { fn drop(&mut self) { farcooler_tmux::reap_server(&self.0); } }
    let _reap = Reap(server.socket().to_owned());
    let terminal = Uuid::now_v7();
    let window = server.create_terminal_window(Uuid::now_v7(), terminal, "t", dir.to_str().unwrap(),
        "sh -c 'echo engine-pane-says-hello; sleep 600'").await.unwrap();
    let pane = server.list_tagged_panes().await.unwrap().into_iter().find(|p| p.pane_id == window.pane_id).unwrap();
    assert!(by_terminal(terminal).await.is_none(), "unlisted until it runs");
    let listed = publish("ws", "ov-2", server.clone(), pane);
    let runtime = by_terminal(terminal).await.expect("found by its terminal id");
    let mut screen = String::new();
    for _ in 0..100 {
        screen = runtime.screen(terminal).await.unwrap().0;
        if screen.contains("engine-pane-says-hello") { break; }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(screen.contains("engine-pane-says-hello"), "{screen:?}");
    // Read as `workflow.watch` shows it: the owner or a member, never a released device.
    use crate::people::Person;
    for person in [Person::Owner, Person::Member("alice".into())] {
        assert!(readable(terminal, || Ok(person)).await.unwrap().is_some());
    }
    assert!(matches!(readable(terminal, || Ok(Person::Released)).await, Err(farcooler_core::DomainError::ScopeDenied { .. })));
    assert!(readable(Uuid::now_v7(), || panic!("a daemon terminal asks no one here")).await.unwrap().is_none());
    assert!(by_terminal(Uuid::now_v7()).await.is_none(), "another id is no engine pane");
    drop(listed);
    assert!(by_terminal(terminal).await.is_none(), "unlisted with its run");
    let _ = std::fs::remove_dir_all(dir);
}
