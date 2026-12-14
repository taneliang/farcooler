//! ov-1287, ov-1330: a native owner is ended through its hold, whichever of its own exit and the runner's end comes
//! first, and nothing the runner finds by tty is ever signalled.
use super::*;
use super::super::{coding_tests::{configured, admitted}, tests::enqueue};
/// An owner over a pane running `script` under its hold, recorded as run_native records one.
async fn owned_pane(script: &str, ready: bool) -> (tempfile::TempDir, Runtime, TestHost, NativeOwner) {
    let (dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let host = TestHost(server(&runtime.root, &binding)); let id = terminal(&binding);
    let held = runtime.held(&binding, script).unwrap();
    let window = host.0.create_terminal_window(id, id, "quiesce fixture", dir.path().to_str().unwrap(), &held).await.unwrap();
    if ready { assert!(runtime.hold_ready(&binding).await); }
    let pane = host.0.list_tagged_panes().await.unwrap().into_iter().find(|p| p.pane_id == window.pane_id).unwrap();
    let owner = NativeOwner { binding, terminal: id, pane: pane.pane_id.clone(), tty: pane.tty.clone(), hold: true, supervisor: None };
    (dir, runtime, host, owner)
}
fn on_tty(tty: &str) -> Vec<i32> {
    crate::foreground::parse(&crate::proc_table::topology().unwrap()).under_tty(tty.trim_start_matches("/dev/"))
}
fn alive(pid: i32) -> bool { unsafe { libc::kill(pid, 0) == 0 } }
async fn closed(host: &TestHost, owner: &NativeOwner) -> bool {
    let probe = || host.0.pane_life(&owner.pane, owner.terminal);
    let life = match probe().await {
        Err(farcooler_core::DomainError::TmuxUnavailable) => {
            // The last pane just closed. Give tmux's exiting server time to leave an absent socket.
            tokio::time::sleep(Duration::from_millis(20)).await;
            probe().await
        }
        result => result,
    };
    life.unwrap() == farcooler_tmux::PaneLife::Gone
}
async fn wait_not_live(host: &TestHost, owner: &NativeOwner) {
    for _ in 0..500 {
        if host.0.pane_life(&owner.pane, owner.terminal).await.unwrap() != farcooler_tmux::PaneLife::Live { return; }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the owner's pane stayed live");
}
/// A pid of the agent's own, written by the script into `name` under the fixture dir.
async fn written_pid(dir: &tempfile::TempDir, name: &str) -> i32 {
    let path = dir.path().join(name);
    for _ in 0..500 {
        if let Ok(text) = std::fs::read_to_string(&path) && let Ok(pid) = text.trim().parse() { return pid; }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the fixture never wrote {name}");
}

#[tokio::test]
async fn the_runner_stopping_a_live_owner_first_ends_its_whole_group_and_closes_it() {
    // A background job in the agent's group, and the agent itself; the barrier holds both until released.
    let (dir, runtime, host, owner) = owned_pane("read -r go; /bin/sleep 30 & echo $! > job; exec /bin/sleep 30", true).await;
    host.0.send_keys(&owner.pane, "\n").await.unwrap();
    let job = written_pid(&dir, "job").await;
    assert!(alive(job));
    runtime.quiesce_native(&owner).await.unwrap();
    assert!(!alive(job), "the agent's background job ended with it");
    assert!(!runtime.native_hold_socket(&owner.binding).exists(), "the hold removes its socket once its group is empty");
    assert!(closed(&host, &owner).await);
}

#[tokio::test]
async fn an_owner_that_exited_before_quiescence_looked_is_quiescent() {
    let (_dir, runtime, host, owner) = owned_pane("exec /usr/bin/true", false).await;
    wait_not_live(&host, &owner).await;
    runtime.quiesce_native(&owner).await.unwrap();
    assert!(closed(&host, &owner).await);
}

#[tokio::test]
async fn an_owner_that_exits_while_the_runner_ends_it_is_quiescent() {
    for delay in [0, 50, 150] {
        let (dir, runtime, host, owner) = owned_pane(
            "while [ ! -f go ]; do sleep 0.01; done; exec /bin/sleep 0.1", true).await;
        std::fs::write(dir.path().join("go"), "").unwrap();
        tokio::time::sleep(Duration::from_millis(delay)).await;
        runtime.quiesce_native(&owner).await.unwrap();
        assert!(closed(&host, &owner).await, "after {delay} ms");
    }
}

/// `end` gives the agent a second to end its own work, then kills what ignores it.
#[tokio::test]
async fn an_agent_that_ignores_sigterm_is_killed_after_its_grace() {
    let (dir, runtime, host, owner) = owned_pane("trap '' TERM; /bin/sleep 30 & echo $! > job; wait", true).await;
    let job = written_pid(&dir, "job").await;
    let started = std::time::Instant::now();
    runtime.quiesce_native(&owner).await.unwrap();
    assert!(started.elapsed() >= Duration::from_secs(1), "SIGTERM was ignored, so only the kill after the grace ends it");
    assert!(!alive(job));
    assert!(closed(&host, &owner).await);
}

/// The six findings of ov-1319 and ov-1325 were all one shape: the owner's tty (or a pid on it) came to belong to
/// someone else, and the runner signalled whatever it found there. Here the retained owner names a tty a foreign
/// session holds, after the owner itself has ended. Quiescence neither signals the foreign process nor mistakes it
/// for the owner.
#[tokio::test]
async fn a_tty_reused_by_a_foreign_session_is_never_signalled() {
    let (_dir, runtime, host, mut owner) = owned_pane("exec /usr/bin/true", false).await;
    wait_not_live(&host, &owner).await;
    let foreign = TmuxServer::in_dir("ov-1330-foreign", Uuid::now_v7(), &farcooler_core::scratch::dir("ov-1330-foreign"));
    let other = Uuid::now_v7();
    let window = foreign.create_terminal_window(other, other, "foreign", "/", "exec /bin/sleep 30").await.unwrap();
    let pane = foreign.list_tagged_panes().await.unwrap().into_iter().find(|p| p.pane_id == window.pane_id).unwrap();
    let mut victims = Vec::new();
    for _ in 0..500 { victims = on_tty(&pane.tty); if !victims.is_empty() { break; } tokio::time::sleep(Duration::from_millis(10)).await; }
    assert!(!victims.is_empty());
    owner.tty = pane.tty.clone();
    runtime.quiesce_native(&owner).await.unwrap();
    // A hold that was killed leaves its socket behind and answers nothing: the runner refuses. It still signals nothing.
    let stale = std::os::unix::net::UnixListener::bind(runtime.native_hold_socket(&owner.binding)).unwrap();
    drop(stale);
    assert!(runtime.quiesce_native(&owner).await.is_err());
    std::fs::remove_file(runtime.native_hold_socket(&owner.binding)).unwrap();
    assert!(victims.iter().all(|&pid| alive(pid)), "the foreign session was signalled");
    assert_eq!(foreign.pane_life(&pane.pane_id, other).await.unwrap(), farcooler_tmux::PaneLife::Live);
    farcooler_tmux::reap_server(foreign.socket());
}

/// ov-1330 review (fix round 2): a hold killed while its agent's command, in a session of its own, keeps writing. The
/// pane is gone and the command holds no tty, so nothing the runner can observe shows it working; only the hold could
/// have proved it ended, and it cannot answer. Settlement is refused while the command writes.
#[tokio::test]
async fn a_killed_hold_refuses_settlement_while_a_detached_command_writes() {
    let (dir, runtime, host, owner) = owned_pane(
        "echo $PPID > hold; echo $$ > agent; perl -MPOSIX -e 'setsid; open(STDIN, q(</dev/null)); open(STDOUT, q(>/dev/null)); \
         open(STDERR, q(>/dev/null)); while (1) { open(F, q(>>work)); print F 1; close F; select(undef, undef, undef, 0.02) }' & \
         echo $! > writer; exec /bin/sleep 30", true).await;
    let (held, writer) = (written_pid(&dir, "hold").await, written_pid(&dir, "writer").await);
    struct Reap(i32);
    impl Drop for Reap { fn drop(&mut self) { unsafe { libc::kill(self.0, libc::SIGKILL); } } }
    let (_writer, _agent) = (Reap(writer), Reap(written_pid(&dir, "agent").await));
    let size = || std::fs::metadata(dir.path().join("work")).map_or(0, |m| m.len());
    // The writer's pid is reported at fork, while it is still in the agent's group on the pane's terminal. The pane
    // hangs that group up once the hold dies, so kill only after a write, which follows `setsid` (ov-1624).
    assert!(crate::workflow_runtime::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
        Duration::from_millis(10), || size() > 0).await, "the detached command never wrote");
    // The test kills the hold (a pid its own agent reported); the runner never does.
    unsafe { libc::kill(held, libc::SIGKILL); }
    for _ in 0..500 { if !alive(held) { break; } tokio::time::sleep(Duration::from_millis(10)).await; }
    let at = size();
    assert!(runtime.quiesce_native(&owner).await.is_err(), "a hold that cannot answer proves nothing ended");
    // Waits on the write, not 200 ms of a loaded runner's clock (ov-1539).
    assert!(crate::workflow_runtime::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
        Duration::from_millis(10), || size() > at).await, "and the detached command was still writing");
    assert!(runtime.native_hold_socket(&owner.binding).exists(), "the killed hold's socket is still there");
    assert!(alive(writer), "the runner signalled nothing");
    farcooler_tmux::reap_server(host.0.socket());
}

/// A pane that hasn't settled is looked at every 10 ms, and tmux is nudged on every tenth look, from the tenth.
#[test]
fn every_tenth_look_nudges_tmux() {
    let nudged: Vec<u32> = (0..100).filter(|&round| super::quiesce::nudge_due(round)).collect();
    assert_eq!(nudged, [9, 19, 29, 39, 49, 59, 69, 79, 89, 99]);
}

/// An owner an earlier engine launched without a hold can only be watched (ov-1287): its pane is closed once it is
/// dead and nothing is on its tty, left as it is while something is, and a vanished pane with something on its tty is
/// refused at once.
#[tokio::test]
async fn an_owner_without_a_hold_is_closed_only_once_its_pane_is_dead_and_its_tty_empty() {
    use crate::pane_runner::fake::{Event, FakeRunner, Os};
    use crate::pane_runner::{Open, PaneRunner};
    use farcooler_tmux::PaneLife;
    let (dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let id = terminal(&binding);
    // Something on a tty: a real pane's sleep.
    let host = TestHost(server(&runtime.root, &binding));
    let window = host.0.create_terminal_window(id, id, "busy tty", dir.path().to_str().unwrap(), "/bin/sleep 30").await.unwrap();
    let busy = host.0.list_tagged_panes().await.unwrap().into_iter().find(|p| p.pane_id == window.pane_id).unwrap().tty;
    // Nothing on a tty: one reserved here, which nothing else can take while it is held.
    use std::os::fd::FromRawFd;
    let (mut master, mut slave) = (-1, -1);
    let mut name = [0 as libc::c_char; 128];
    assert_eq!(unsafe { libc::openpty(&mut master, &mut slave, name.as_mut_ptr(), std::ptr::null_mut(), std::ptr::null_mut()) }, 0);
    let _pty = unsafe { (std::fs::File::from_raw_fd(master), std::fs::File::from_raw_fd(slave)) };
    let empty = unsafe { std::ffi::CStr::from_ptr(name.as_ptr()) }.to_str().unwrap().to_owned();

    // Each case on a runner of its own, whose one pane is the owner's.
    async fn case(runtime: &mut Runtime, binding: &Binding, dir: &std::path::Path, ends: bool, tty: &str)
        -> (std::sync::Arc<FakeRunner>, crate::pane_runner::Pane, NativeOwner) {
        let fake = std::sync::Arc::new(FakeRunner::new());
        fake.program("agent", move || Box::new(move |event, os: &mut Os<'_>| if ends && matches!(event, Event::Start) { os.exit(0); }));
        runtime.pane_runner = Some(fake.clone());
        let id = terminal(binding);
        let pane = fake.open(Open { worktree: id, terminal: id, title: "legacy", dir, command: "agent", held: false }).await.unwrap();
        let owner = NativeOwner { binding: binding.clone(), terminal: id, pane: pane.id.clone(), tty: tty.to_owned(), hold: false, supervisor: None };
        (fake, pane, owner)
    }

    let (fake, pane, owner) = case(&mut runtime, &binding, dir.path(), false, &busy).await;
    assert!(fake.close(&pane).await.unwrap());
    let refused = runtime.quiesce_native(&owner).await.unwrap_err();
    assert!(matches!(refused, Error::Refused("native vanished pane still has processes")), "{refused:?}");

    let (fake, pane, owner) = case(&mut runtime, &binding, dir.path(), true, &busy).await;
    assert_eq!(fake.life(&pane).await.unwrap(), PaneLife::Dead);
    let refused = runtime.quiesce_native(&owner).await.unwrap_err();
    assert!(matches!(refused, Error::Refused("native owner has no hold to end it")), "{refused:?}");
    assert_eq!(fake.life(&pane).await.unwrap(), PaneLife::Dead, "a pane with something on its tty is left");

    let (fake, pane, owner) = case(&mut runtime, &binding, dir.path(), true, &empty).await;
    runtime.quiesce_native(&owner).await.unwrap();
    assert_eq!(fake.life(&pane).await.unwrap(), PaneLife::Gone, "a dead pane with nothing on its tty is closed");
}
