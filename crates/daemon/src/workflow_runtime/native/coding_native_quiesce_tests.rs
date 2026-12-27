//! ov-1287, ov-1330: a native owner is ended through its hold, whichever of its own exit and the runner's end comes
//! first, and nothing the runner finds by tty is ever signalled.
use super::*;
use super::super::{coding_tests::{configured, admitted}, tests::enqueue};
use super::tests::{Fake, kill_hold, leaves_a_stray, on_a_tty, owned_by};
use crate::pane_runner::{Pane, PaneRunner};
use crate::pane_runner::fake::{Event, FakeRunner, Program};
use farcooler_tmux::PaneLife;
use std::sync::atomic::{AtomicI32, Ordering};
/// An owner over a pane of the fake's running `program` under its hold, recorded as run_native records one.
async fn owned_pane(program: impl Fn() -> Program + Send + 'static)
    -> (tempfile::TempDir, Runtime, Fake, std::sync::Arc<FakeRunner>, Pane, NativeOwner)
{
    let (dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let fake = Fake::for_steps_at(&runtime.root);
    let (runner, pane, owner) = owned_by(&runtime, &fake, &binding, true, program).await;
    (dir, runtime, fake, runner, pane, owner)
}
async fn closed(runner: &FakeRunner, pane: &Pane) -> bool { runner.life(pane).await.unwrap() == PaneLife::Gone }
async fn wait_not_live(runner: &FakeRunner, pane: &Pane) {
    for _ in 0..500 {
        if runner.life(pane).await.unwrap() != PaneLife::Live { return; }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the owner's pane stayed live");
}
fn exits() -> Program { Box::new(|_, os| os.exit(0)) }
/// An agent with a command in its group, both deaf to `SIGTERM` when `deaf`. The command's pid goes to `said`.
fn with_a_job(said: std::sync::Arc<AtomicI32>, deaf: bool) -> impl Fn() -> Program + Send + 'static {
    move || {
        let said = said.clone();
        Box::new(move |event, os| if let Event::Start = event {
            if deaf { os.ignore(libc::SIGTERM); }
            said.store(os.spawn("/bin/sleep 30", Box::new(move |event, os| {
                if deaf && matches!(event, Event::Start) { os.ignore(libc::SIGTERM); }
            })), Ordering::SeqCst);
        })
    }
}

#[tokio::test]
async fn the_runner_stopping_a_live_owner_first_ends_its_whole_group_and_closes_it() {
    let job = std::sync::Arc::new(AtomicI32::new(0));
    let (_dir, runtime, fake, runner, pane, owner) = owned_pane(with_a_job(job.clone(), false)).await;
    let job = job.load(Ordering::SeqCst);
    assert!(!fake.gone(job));
    runtime.quiesce_native(&owner).await.unwrap();
    assert!(fake.gone(job), "the agent's background job ended with it");
    assert!(!runtime.native_hold_socket(&owner.binding).exists(), "the hold removes its socket once its group is empty");
    assert!(closed(&runner, &pane).await);
}

#[tokio::test]
async fn an_owner_that_exited_before_quiescence_looked_is_quiescent() {
    let (_dir, runtime, _fake, runner, pane, owner) = owned_pane(exits).await;
    wait_not_live(&runner, &pane).await;
    runtime.quiesce_native(&owner).await.unwrap();
    assert!(closed(&runner, &pane).await);
}

#[tokio::test]
async fn an_owner_that_exits_while_the_runner_ends_it_is_quiescent() {
    for delay in [0, 50, 150] {
        let (_dir, runtime, _fake, runner, pane, owner) = owned_pane(|| Box::new(|event, os| match event {
            Event::Start => os.after(Duration::from_millis(100)),
            _ => os.exit(0),
        })).await;
        tokio::time::sleep(Duration::from_millis(delay)).await;
        runtime.quiesce_native(&owner).await.unwrap();
        assert!(closed(&runner, &pane).await, "after {delay} ms");
    }
}

/// `end` gives the agent a second to end its own work, then kills what ignores it.
#[tokio::test]
async fn an_agent_that_ignores_sigterm_is_killed_after_its_grace() {
    let job = std::sync::Arc::new(AtomicI32::new(0));
    let (_dir, runtime, fake, runner, pane, owner) = owned_pane(with_a_job(job.clone(), true)).await;
    let job = job.load(Ordering::SeqCst);
    let started = std::time::Instant::now();
    runtime.quiesce_native(&owner).await.unwrap();
    assert!(started.elapsed() >= Duration::from_secs(1), "SIGTERM was ignored, so only the kill after the grace ends it");
    assert!(fake.gone(job));
    assert!(closed(&runner, &pane).await);
}

/// The six findings of ov-1319 and ov-1325 were all one shape: the owner's tty (or a pid on it) came to belong to
/// someone else, and the runner signalled whatever it found there. Here the retained owner names a tty a foreign
/// session holds, after the owner itself has ended. Quiescence neither signals the foreign process nor mistakes it
/// for the owner.
#[tokio::test]
async fn a_tty_reused_by_a_foreign_session_is_never_signalled() {
    let (_dir, runtime, _fake, runner, pane, mut owner) = owned_pane(exits).await;
    wait_not_live(&runner, &pane).await;
    let foreign = on_a_tty();
    owner.tty = foreign.tty.clone();
    let on_tty = || crate::foreground::parse(&crate::proc_table::topology().unwrap()).under_tty(foreign.tty.trim_start_matches("/dev/"));
    let victims = on_tty();
    assert!(!victims.is_empty());
    runtime.quiesce_native(&owner).await.unwrap();
    // A hold that was killed leaves its socket behind and answers nothing: the runner refuses. It still signals nothing.
    let stale = std::os::unix::net::UnixListener::bind(runtime.native_hold_socket(&owner.binding)).unwrap();
    drop(stale);
    assert!(runtime.quiesce_native(&owner).await.is_err());
    std::fs::remove_file(runtime.native_hold_socket(&owner.binding)).unwrap();
    assert_eq!(on_tty(), victims, "the foreign session was signalled");
}

/// ov-1330 review (fix round 2): a hold killed while its agent's command, in a session of its own, keeps writing. The
/// pane is gone and the command holds no tty, so nothing the runner can observe shows it working; only the hold could
/// have proved it ended, and it cannot answer. Settlement is refused while the command writes.
#[tokio::test]
async fn a_killed_hold_refuses_settlement_while_a_detached_command_writes() {
    let (writer, writes) = (std::sync::Arc::new(AtomicI32::new(0)), std::sync::Arc::new(AtomicI32::new(0)));
    let wrote = writes.clone();
    let (_dir, runtime, fake, runner, pane, owner) = owned_pane(leaves_a_stray(writer.clone(), move || {
        let wrote = wrote.clone();
        Box::new(move |event, os| if matches!(event, Event::Start | Event::Timer) {
            wrote.fetch_add(1, Ordering::SeqCst);
            os.after(Duration::from_millis(20));
        })
    })).await;
    let writer = writer.load(Ordering::SeqCst);
    // Only then kill (ov-1479, ov-1624): the dying hold's pane hangs up its foreground group, which would take a
    // command still in it. A second write shows its loop is running.
    let table = runner.processes().await.unwrap();
    let detached = table.iter().find(|p| p.pid == writer).expect("the command is running");
    assert_eq!((detached.group, detached.tty.as_str()), (writer, "??"), "a group of its own, and no terminal");
    assert!(crate::workflow_runtime::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
        Duration::from_millis(10), || !fake.gone(writer) && writes.load(Ordering::SeqCst) > 1).await,
        "the detached command never wrote");
    kill_hold(&runner, &pane).await;
    let at = writes.load(Ordering::SeqCst);
    assert!(runtime.quiesce_native(&owner).await.is_err(), "a hold that cannot answer proves nothing ended");
    // A plain look plays the fake's world: the hold that played it is gone.
    assert!(crate::workflow_runtime::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
        Duration::from_millis(10), || !fake.gone(writer) && writes.load(Ordering::SeqCst) > at).await,
        "and the detached command was still writing");
    assert!(runtime.native_hold_socket(&owner.binding).exists(), "the killed hold's socket is still there");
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
    use crate::pane_runner::fake::Os;
    use crate::pane_runner::Open;
    let (dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    // Something on a tty: a real process's.
    let on = on_a_tty();
    let busy = on.tty.clone();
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
        runtime.seams.pane_runner = Some(fake.clone());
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
