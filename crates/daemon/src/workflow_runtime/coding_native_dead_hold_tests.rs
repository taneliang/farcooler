//! ov-1734: ov-1707 sat Uncertain with no process of its run or its hold left, and neither Resolve nor Cancel could
//! close it. Here a real hold is killed. With nothing left the run is resolved or cancelled; with something left the
//! refusal names the hold and what it waits for.
use super::*;
use super::super::{coding_tests::admitted, gate_tests::{three_gates, held_review}, tests::enqueue};

/// Whether `pid` still has a place in the table. Whoever adopts a killed hold's orphans reaps them.
fn alive(pid: i32) -> bool { unsafe { libc::kill(pid, 0) == 0 } }

/// Ends a process the test's agent started, which nothing else will once its hold is dead.
struct Reap(i32);
impl Drop for Reap { fn drop(&mut self) { unsafe { libc::kill(self.0, libc::SIGKILL); } } }

/// How long a wait may go before it fails. Every wait here is for an event, so this only bounds a failure, and it is
/// set for a host at load 40 (ov-1747).
const PATIENCE: Duration = Duration::from_secs(30);

async fn until(what: &str, done: impl FnMut() -> bool) {
    assert!(crate::workflow_runtime::wait_until(tokio::time::Instant::now() + PATIENCE, Duration::from_millis(10), done)
        .await, "{what}");
}

async fn pid_in(dir: &Path, name: &str) -> i32 {
    let path = dir.join(name);
    let read = || std::fs::read_to_string(&path).ok().and_then(|text| text.trim().parse().ok());
    until(name, || read().is_some()).await;
    read().unwrap()
}

/// `binding`'s agent as `run_native` leaves it, running `script` under a real hold. Returns the hold's pid.
async fn running_agent(dir: &Path, runtime: &Runtime, binding: &Binding, script: &str) -> (TestHost, i32) {
    let host = TestHost(server(&runtime.root, binding));
    let id = terminal(binding);
    let held = runtime.held(binding, &format!("echo $PPID > hold; {script}")).unwrap();
    let window = host.0.create_terminal_window(id, id, "dead hold fixture", dir.to_str().unwrap(), &held).await.unwrap();
    assert!(runtime.hold_ready(binding).await);
    let pane = host.0.list_tagged_panes().await.unwrap().into_iter().find(|p| p.pane_id == window.pane_id).unwrap();
    let owner = NativeOwner { binding: binding.clone(), terminal: id, pane: pane.pane_id, tty: pane.tty, hold: true, supervisor: None };
    durable(&runtime.native_path(binding, "owner"), &serde_json::to_vec(&owner).unwrap()).unwrap();
    durable(&runtime.process_log(binding), b"").unwrap();
    let hold = pid_in(dir, "hold").await;
    (host, hold)
}

/// `pid`'s state and parent from `/proc`, and the parent's, for a failure message.
fn described(pid: i32) -> String {
    let stat = |pid: i32| -> Option<(String, String, i32)> {
        let text = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        let (head, rest) = text.rsplit_once(')')?;
        let name = head.split_once('(')?.1.to_owned();
        let mut fields = rest.split_whitespace();
        Some((name, fields.next()?.to_owned(), fields.next()?.parse().ok()?))
    };
    match stat(pid) {
        None => format!("PID {pid}: no /proc entry"),
        Some((name, state, parent)) => {
            let above = stat(parent).map_or("unknown".into(), |(name, state, _)| format!("{name}, state {state}"));
            format!("PID {pid} ({name}) state {state}, parent {parent} ({above})")
        }
    }
}

async fn kill(pid: i32) {
    unsafe { libc::kill(pid, libc::SIGKILL); }
    // ov-1748: on CI this wait sometimes runs out; say what is left of the process and who should reap it.
    let died = crate::workflow_runtime::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
        Duration::from_millis(10), || !alive(pid)).await;
    assert!(died, "the process died: {}", described(pid));
}

/// Kills the hold and waits until its tmux server has reaped it: until then its pane reads as live, and resolve says
/// the agent is still running. tmux 3.4, CI's, can lose the wakeup for a pane process's exit and leave it a zombie,
/// which `alive` still finds, until some other child of the server exits (`nudge_reap`). Waiting alone ran out of
/// 10 s on main CI (ov-1747), so the wait makes that exit happen, as the runner's own stop does.
async fn kill_hold(host: &TestHost, pid: i32) {
    unsafe { libc::kill(pid, libc::SIGKILL); }
    let deadline = tokio::time::Instant::now() + PATIENCE;
    while alive(pid) {
        assert!(tokio::time::Instant::now() < deadline, "the hold was reaped");
        tokio::time::sleep(Duration::from_millis(50)).await;
        host.0.nudge_reap().await;
    }
}

async fn resolve(runtime: &Runtime) -> serde_json::Value {
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    runtime.resolve_wire("w", "one", &item.run, &item.pin, state.epoch).await.unwrap()["receipt"]["result"].clone()
}

async fn uncertain_build() -> (tempfile::TempDir, Runtime, super::tests::Fake, Binding) {
    let (dir, mut runtime, fake) = super::tests::native("pass").await;
    fake.on_tmux();
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    (dir, runtime, fake, binding)
}

#[tokio::test]
async fn resolve_closes_a_build_whose_hold_was_killed_and_left_nothing() {
    let (dir, mut runtime, _fake, binding) = uncertain_build().await;
    let (host, hold) = running_agent(dir.path(), &runtime, &binding, "echo $$ > agent; exec /bin/sleep 600").await;
    let agent = pid_in(dir.path(), "agent").await;
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 3).unwrap();
    kill_hold(&host, hold).await;
    // The pane hangs up the group on its terminal; this is for the case where it doesn't.
    unsafe { libc::kill(agent, libc::SIGKILL); }
    until("the agent died", || !alive(agent)).await;
    let socket = runtime.native_hold_socket(&binding);
    assert!(socket.exists(), "a killed hold leaves its socket");
    assert_eq!(resolve(&runtime).await, serde_json::json!({"Ok": null}));
    assert!(!socket.exists());
    runtime.pump(4).await.unwrap();
    assert_ne!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
}

/// What the agent started outside its group outlives the hold. Resolve waits for it and names both, then closes the
/// run once it has gone.
#[tokio::test]
async fn resolve_names_the_hold_and_waits_for_what_it_left() {
    let (dir, runtime, _fake, binding) = uncertain_build().await;
    let (host, hold) = running_agent(dir.path(), &runtime, &binding,
        "perl -MPOSIX -e 'setsid; open(STDIN, q(</dev/null)); open(STDOUT, q(>/dev/null)); open(STDERR, q(>/dev/null)); \
         open(F, q(>left)); print F $$; close F; sleep 600' & exec /bin/sleep 600").await;
    let left = pid_in(dir.path(), "left").await;
    let _reap = Reap(left);
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 3).unwrap();
    kill_hold(&host, hold).await;
    let socket = runtime.native_hold_socket(&binding);
    let mut why = String::new();
    // The agent's own group takes a moment to hang up; what stays named is the process that left it.
    for _ in 0..200 {
        why = resolve(&runtime).await["Err"].as_str().expect("something is still running").to_owned();
        if why.matches("(PID ").count() == 2 { break; }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(why.contains("can't be resolved yet"), "{why}");
    assert!(why.contains(&format!("its hold (PID {hold}, socket {})", socket.display())), "{why}");
    assert!(why.contains(&format!("(PID {left})")), "{why}");
    assert!(alive(left), "the runner signalled nothing");
    assert!(socket.exists());
    kill(left).await;
    assert_eq!(resolve(&runtime).await, serde_json::json!({"Ok": null}));
    assert!(!socket.exists());
}

#[tokio::test]
async fn a_cancel_ends_a_run_whose_hold_was_killed() {
    let (dir, mut runtime, fake) = three_gates("never").await;
    let binding = held_review(&mut runtime).await;
    fake.on_tmux();
    let (host, hold) = running_agent(dir.path(), &runtime, &binding, "echo $$ > agent; exec /bin/sleep 600").await;
    let agent = pid_in(dir.path(), "agent").await;
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 200).unwrap();
    kill_hold(&host, hold).await;
    unsafe { libc::kill(agent, libc::SIGKILL); }
    until("the agent died", || !alive(agent)).await;
    let state = runtime.state("w").unwrap().unwrap();
    assert!(runtime.submit_now(&runtime.controller(), Request { id: "cancel".into(), workspace: "w".into(),
        expected_revision: state.revision, sequence: 2,
        command: Command::Cancel { item: "one".into(), reason: None } }, 200).unwrap().result.is_ok());
    runtime.pump(201).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Cancelled);
}
