use super::*;
use crate::clock::TestClock;
use std::process::{Command, Stdio};
use std::os::unix::process::CommandExt;
use tokio::io::{AsyncBufReadExt, BufReader};

/// A builder's shell, killed with its group when dropped, so a failed test leaves nothing stopped behind.
pub(super) struct Build(pub(super) std::process::Child);
impl std::ops::Deref for Build {
    type Target = std::process::Child;
    fn deref(&self) -> &std::process::Child { &self.0 }
}
impl Drop for Build {
    fn drop(&mut self) { unsafe { libc::killpg(self.0.id() as i32, libc::SIGKILL); } let _ = self.0.wait(); }
}
/// A builder: a shell with a compiler-like child, in a group of its own.
fn builder() -> Build {
    let child = Command::new("/bin/sh").args(["-c", "sleep 60 & sleep 60"]).stdout(Stdio::null()).process_group(0).spawn().unwrap();
    // Until the shell has forked both sleeps, a stop could miss them.
    let child = Build(child);
    wait_for(|| states(&child).len() >= 3);
    child
}
/// A hang guard around something a real process does in its own time. It says nothing about how long that may take.
pub(super) fn wait_for(mut done: impl FnMut() -> bool) {
    for _ in 0..2000 {
        if done() { return; }
        std::thread::sleep(Duration::from_millis(5));
    }
    panic!("the processes never got there");
}
pub(super) fn group(child: &std::process::Child) -> Target {
    Target::Group { pid: child.id(), started: crate::effect_runner::Owner::started_at(child.id()).unwrap() }
}
/// The state letters of every process in the group.
pub(super) fn states(child: &std::process::Child) -> Vec<String> {
    let out = Command::new("/bin/ps").args(["-axo", "pgid=,stat="]).output().unwrap();
    String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| {
        let (g, s) = l.trim().split_once(char::is_whitespace)?;
        (g.trim() == child.id().to_string()).then(|| s.trim().to_string())
    }).collect()
}
fn stopped(child: &std::process::Child) -> bool { let s = states(child); s.len() >= 3 && s.iter().all(|s| s.starts_with('T')) }
fn running(child: &std::process::Child) -> bool { let s = states(child); s.len() >= 3 && s.iter().all(|s| !s.starts_with('T')) }
fn end(mut child: std::process::Child) { unsafe { libc::killpg(child.id() as i32, libc::SIGKILL); } let _ = child.wait(); }

/// ov-1732: the builder that holds the lock is paused with the rest, and the landing gate takes the lock from it.
#[tokio::test]
async fn a_builder_holding_the_heavy_lock_is_paused_and_the_landing_gate_passes_it() {
    let dir = tempfile::tempdir().unwrap();
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts");
    let driver = r#"
import pathlib, sys
sys.path.insert(0, sys.argv[1])
import heavy_lock as hl
root = pathlib.Path(sys.argv[2])
discover = hl.legacy_queues
hl.legacy_queues = lambda queue: [q for q in discover(queue) if root.resolve() in q.parents]
landing = sys.argv[3] == 'landing'
with hl.machine_lock(str(root), sys.argv[3], path=root / 'test-gate.lock', poll=0.02, landing=landing):
    (root / sys.argv[3]).touch()
    while not landing and not (root / 'release').exists():
        hl.time.sleep(0.02)
"#;
    let command = |role: &str| {
        let mut cmd = Command::new("python3");
        cmd.args(["-c", driver]).arg(&scripts).arg(dir.path()).arg(role)
            .env_remove("CI").env_remove("HEAVY_LOCK_HELD").process_group(0);
        cmd
    };
    // A hang guard.
    let appears = |name: &str| (0..3000).any(|_| {
        std::thread::sleep(Duration::from_millis(10));
        dir.path().join(name).exists()
    });
    let holder = command("builder").spawn().unwrap();
    if !appears("builder") { end(holder); panic!("the builder did not acquire the lock"); }
    // The lock's queue is the one the engine reads.
    let y = Yielding::new(None, dir.path().join(heavy_queue::NAME), None);
    let _builder = y.builder(group(&holder));
    let gate = y.admit_gate().await;
    let paused = crate::proc_table::process_state(holder.id() as i32) == crate::proc_table::ProcessState::Stopped;
    let landing = command("landing").spawn().unwrap();
    let landed = appears("landing");
    let admitted = gate.is_ok();
    drop(gate);
    std::fs::write(dir.path().join("release"), "").unwrap();
    end(landing);
    end(holder);
    assert!(admitted && paused, "admitted {admitted}, the holder paused {paused}");
    assert!(landed, "the landing gate never passed the paused holder");
}

#[tokio::test]
async fn a_builder_holding_a_legacy_tmpdir_ticket_stays_runnable_during_landing() {
    landing_after_heavy_builder(HeavyBuilder::Legacy).await;
}

#[tokio::test]
async fn a_legacy_wrapper_launched_after_the_pause_snapshot_does_not_block_landing() {
    landing_after_heavy_builder(HeavyBuilder::LateLegacy).await;
}

enum HeavyBuilder { Legacy, LateLegacy }

async fn landing_after_heavy_builder(builder: HeavyBuilder) {
    const HANG_GUARD: Duration = Duration::from_secs(30);

    // The drivers' lock paths and the engine's queue are one queue.
    assert_eq!(heavy_queue::NAME, "test-gate.lock.queue");
    let late = matches!(builder, HeavyBuilder::LateLegacy);
    let dir = tempfile::tempdir().unwrap();
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts");
    let old_tmp = dir.path().join("old temp");
    std::fs::create_dir(&old_tmp).unwrap();
    let lock = dir.path().join("test-gate.lock");
    let driver = r#"
import pathlib, runpy, sys
sys.path.insert(0, sys.argv.pop(1))
import heavy_lock as hl
lock = pathlib.Path(sys.argv.pop(1))
legacy = sys.argv.pop(1) == 'legacy'
if legacy:
    machine_lock = hl.machine_lock
    hl.machine_lock = lambda *a, **kw: machine_lock(*a, path=lock, **kw)
else:
    hl.MACHINE_LOCK_PATH = lock
    discover = hl.legacy_queues
    hl.legacy_queues = lambda queue: [q for q in discover(queue) if lock.parent.resolve() in q.parents]
runpy.run_path(sys.argv.pop(1), run_name='__main__')
"#;
    let command = |old, delayed| {
        let mut cmd = if delayed {
            let mut shell = Command::new("/bin/sh");
            shell.args(["-c", "read -r line && { TMPDIR=\"$1\"; shift; TMPDIR=\"$TMPDIR\" \"$@\"; exit $?; }", "sh"])
                .arg(&old_tmp).arg("python3");
            shell.stdin(Stdio::piped());
            shell
        } else { Command::new("python3") };
        cmd.args(["-c", driver]).arg(&scripts).arg(if old { old_tmp.join("test-gate.lock") } else { lock.clone() })
            .arg(if old { "legacy" } else { "current" }).arg(scripts.join("heavy"));
        // A person's wrapper, not a step's: inside a step scripts/heavy leaves the lock alone (ov-1845).
        cmd.env_remove("CI").env_remove("HEAVY_LOCK_HELD").env_remove("FARCOOLER_OPERATION_BINDING")
            .env_remove("FARCOOLER_WORKFLOW_RUN").env_remove("FARCOOLER_NATIVE_HOLD_SOCKETS")
            .env("TMPDIR", if old && !delayed { &old_tmp } else { dir.path() }).env("HEAVY_LOAD_LIMIT", "100000").env("HEAVY_POLL", "0.02")
            .current_dir(dir.path()).process_group(0);
        cmd
    };
    let mut holder = command(true, late).args(["--", "/bin/sh", "-c", "touch ready; while [ ! -f release ]; do sleep 0.02; done"])
        .spawn().unwrap();
    let wait_ready = || {
        let deadline = std::time::Instant::now() + HANG_GUARD;
        while !dir.path().join("ready").exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        dir.path().join("ready").exists()
    };
    if !late && !wait_ready() { end(holder); panic!("the builder did not acquire the lock"); }
    let y = Yielding::new(None, dir.path().join(heavy_queue::NAME), None);
    let _builder = y.builder(group(&holder));
    if late {
        let mut state = y.0.state.lock().unwrap();
        let mut ready = false;
        stop_builders_with_snapshot(&mut state, &y.0, || {
            let raw = crate::proc_table::snapshot()?;
            // Release the shell only after discovery has its process list.
            std::io::Write::write_all(&mut holder.stdin.take().unwrap(), b"start\n").unwrap();
            ready = wait_ready();
            Some(raw)
        });
        let held = state.builders.values().any(|builder| builder.held_since.is_some());
        drop(state);
        if !ready || held {
            end(holder);
            assert!(ready, "the late wrapper did not publish its ticket");
            panic!("the pause sweep left the late ticket holder paused");
        }
    }
    // The forced sweep can resume the late holder while leaving the queue
    // latch held. Normal gate admission settles the pause and releases it.
    let gate = match y.admit_gate().await {
        Ok(gate) => gate,
        Err(error) => {
            end(holder);
            panic!("could not admit the landing gate: {error}");
        }
    };
    let mut landing_command = command(false, false);
    landing_command.env("FARCOOLER_OPERATION_BINDING", "landing")
        .stderr(Stdio::piped()).args(["--", "touch", "landed"]);
    let mut landing = tokio::process::Command::from(landing_command).spawn().unwrap();
    let mut stderr = BufReader::new(landing.stderr.take().unwrap()).lines();
    let mut notes = Vec::new();
    let mut observed_wait = None;
    let landed = dir.path().join("landed");
    let result = tokio::time::timeout(HANG_GUARD, async {
        while let Some(line) = stderr.next_line().await? {
            let waiting_on_holder = line.contains("held by") && line.contains("touch ready");
            notes.push(line);
            // The wrapper flushes this message from inside the lock wait.
            if waiting_on_holder && observed_wait.is_none() {
                let was_waiting = !landed.exists()
                    && !crate::proc_table::stopped_or_gone(holder.id() as i32);
                observed_wait = Some((was_waiting, states(&holder)));
                std::fs::write(dir.path().join("release"), "")?;
            }
        }
        landing.wait().await
    }).await;
    if let Some(pid) = landing.id() {
        let _ = crate::effect_runner::Group::new(pid).kill();
        let _ = landing.wait().await;
    }
    let (was_waiting, holder_state) = observed_wait.unwrap_or_else(|| (false, states(&holder)));
    drop(gate);
    end(holder);
    assert!(was_waiting && matches!(result, Ok(Ok(status)) if status.success()) && landed.exists(),
        "landing must wait on a runnable builder and finish after release.\nBuilder states {holder_state:?}\nLanding result {result:?}\n{}",
        notes.join("\n"));
}

#[tokio::test]
async fn a_running_gate_stops_a_builder_and_its_children_and_the_end_of_it_resumes_them() {
    let y = Yielding::default();
    let child = builder();
    let _guard = y.builder(group(&child));
    assert!(running(&child), "no gate: the builder runs: {:?}", states(&child));
    let gate = y.gate();
    assert!(y.paused() && stopped(&child), "a gate runs: builder and children stop: {:?}", states(&child));
    drop(gate);
    wait_for(|| running(&child));
    assert!(!y.paused(), "the gate ended");
}

#[tokio::test]
async fn builders_resume_only_when_the_last_of_several_gates_ends() {
    let y = Yielding::default();
    let child = builder();
    let _guard = y.builder(group(&child));
    let (first, second) = (y.gate(), y.gate());
    drop(first);
    assert!(stopped(&child), "one gate still runs");
    drop(second);
    wait_for(|| running(&child));
}

#[tokio::test]
async fn a_builder_that_starts_during_a_gate_is_stopped_at_once() {
    let y = Yielding::default();
    let gate = y.gate();
    let child = builder();
    let _guard = y.builder(group(&child));
    assert!(stopped(&child), "{:?}", states(&child));
    drop(gate);
    wait_for(|| running(&child));
}

#[tokio::test]
async fn a_builder_that_ends_is_continued_and_never_signalled_again() {
    let y = Yielding::default();
    let child = builder();
    let gate = y.gate();
    let guard = y.builder(group(&child));
    assert!(stopped(&child));
    drop(guard); // as when a cancelled build is killed: continued, then forgotten
    wait_for(|| running(&child));
    drop(gate);
}

#[tokio::test]
async fn a_daemon_that_died_during_a_gate_continues_what_it_stopped_when_it_starts_again() {
    let dir = tempfile::tempdir().unwrap();
    let child = builder();
    let y = Yielding::at(dir.path(), None);
    let guard = y.builder(group(&child));
    let gate = y.gate();
    assert!(stopped(&child));
    assert!(dir.path().join("yielding.json").exists(), "the pause is written down");
    // The daemon dies: nothing runs its drops.
    std::mem::forget(guard); std::mem::forget(gate);
    let _again = Yielding::at(dir.path(), None);
    wait_for(|| running(&child));
    assert!(!dir.path().join("yielding.json").exists());
}

#[tokio::test]
async fn a_pid_that_started_at_another_time_is_not_stopped() {
    let y = Yielding::default();
    let child = builder();
    let _guard = y.builder(Target::Group { pid: child.id(), started: "Mon Jan  1 00:00:00 2001".into() });
    let _gate = y.gate();
    assert!(running(&child), "someone else's process is left alone");
}

fn read_only(dir: &Path, on: bool) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(if on { 0o555 } else { 0o755 })).unwrap();
}

#[tokio::test]
async fn a_first_pause_that_cannot_be_recorded_stops_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let y = Yielding::at(dir.path(), None);
    let child = builder();
    let _guard = y.builder(group(&child));
    read_only(dir.path(), true);
    assert!(y.admit_gate().await.is_err(), "a gate cannot start without a durable pause");
    assert!(running(&child), "no record, no stop: {:?}", states(&child));
    assert!(!y.paused());
    read_only(dir.path(), false);
}

#[tokio::test]
async fn an_update_that_cannot_be_recorded_continues_what_was_stopped_and_keeps_the_old_record() {
    let dir = tempfile::tempdir().unwrap();
    let y = Yielding::at(dir.path(), None);
    let (first, second) = (builder(), builder());
    let g1 = y.builder(group(&first));
    let gate = y.gate();
    assert!(stopped(&first));
    let old = std::fs::read(dir.path().join("yielding.json")).unwrap();
    read_only(dir.path(), true);
    let g2 = y.builder(group(&second)); // the update cannot be written
    wait_for(|| running(&first) && running(&second));
    assert_eq!(std::fs::read(dir.path().join("yielding.json")).unwrap(), old, "the valid record is retained");
    read_only(dir.path(), false);
    drop((g1, g2, gate));
}

#[tokio::test]
async fn a_restart_after_an_update_resumes_every_stopped_builder() {
    let dir = tempfile::tempdir().unwrap();
    let y = Yielding::at(dir.path(), None);
    let (first, second) = (builder(), builder());
    let g1 = y.builder(group(&first));
    let gate = y.gate();
    latch_free(&y);
    let g2 = y.builder(group(&second));
    assert!(stopped(&first) && stopped(&second));
    // A half-written update that died before its rename is left beside the record.
    std::fs::write(dir.path().join("yielding.json.tmp"), b"[{\"Gro").unwrap();
    std::mem::forget((g1, g2, gate));
    let _again = Yielding::at(dir.path(), None);
    wait_for(|| running(&first) && running(&second));
}

#[tokio::test]
async fn an_unreadable_record_is_kept_not_deleted() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("yielding.json"), b"[{\"Gro").unwrap();
    let _y = Yielding::at(dir.path(), None);
    assert!(dir.path().join("yielding.json").exists());
}

/// Stopped by hand, as a native pause does, then recorded.
fn pause_by_hand(guard: &BuilderGuard, child: &std::process::Child) {
    guard.manual(true);
    unsafe { libc::killpg(child.id() as i32, libc::SIGSTOP); }
    wait_for(|| stopped(child));
}

#[tokio::test]
async fn a_manually_paused_builder_stays_paused_when_a_gate_ends() {
    let y = Yielding::default();
    let child = builder();
    let guard = y.builder(group(&child));
    let gate = y.gate();
    pause_by_hand(&guard, &child);
    drop(gate);
    assert!(stopped(&child), "the orchestrator still holds it: {:?}", states(&child));
    guard.manual(false);
    wait_for(|| running(&child));
}

#[tokio::test]
async fn a_builder_paused_by_gate_and_hand_resumes_only_after_both_are_lifted_in_either_order() {
    let y = Yielding::default();
    let child = builder();
    let guard = y.builder(group(&child));
    // The gate ends first.
    let gate = y.gate();
    pause_by_hand(&guard, &child);
    drop(gate);
    assert!(stopped(&child), "the hand still holds it: {:?}", states(&child));
    guard.manual(false);
    wait_for(|| running(&child));
    // The hand resume comes first.
    let gate = y.gate();
    pause_by_hand(&guard, &child);
    guard.manual(false);
    assert!(stopped(&child), "the gate still holds it: {:?}", states(&child));
    drop(gate);
    wait_for(|| running(&child));
}

/// Wait until the queue's latch can be taken again. A test running beside this one may have forked while this
/// instance held it: the child keeps the lock until it execs, so the next stop would miss. A stop that has not settled
/// yet keeps the latch for its retry, and then there is nothing to wait for.
pub(super) fn latch_free(y: &Yielding) {
    wait_for(|| y.0.state.lock().unwrap().queue_latch.is_some() || heavy_queue::try_enter(&y.0.queue).is_ok());
}

/// Until the running gate holds the builder. A stop can miss on its first look (another test's fork holding the latch,
/// a slow process read), and the next sweep makes it. Time passes only while nothing holds it, so none is counted.
async fn took_hold(clock: &TestClock, guard: &BuilderGuard) {
    // A hang guard: 100 sweeps.
    for _ in 0..100 {
        if guard.held().1 { return; }
        clock.asleep(Duration::from_millis(500)).await;
        if !guard.held().1 {
            latch_free(&guard.0);
            clock.advance(Duration::from_millis(500));
        }
    }
    panic!("the gate never held the builder");
}

/// A gate's hold is counted per builder, so its step's limit and quiet periods can leave it out (ov-1301); time it
/// is also paused by hand is not counted twice, since a hand pause stops those clocks itself.
#[tokio::test]
async fn a_builder_counts_the_time_a_gate_held_it_and_not_its_hand_pause() {
    const HOLD: Duration = Duration::from_millis(300);
    let clock = TestClock::new();
    let y = Yielding::default().on_clock(&clock);
    let child = builder();
    let guard = y.builder(group(&child));
    clock.advance(HOLD);
    assert_eq!(guard.held(), (Duration::ZERO, false), "no gate yet");
    let gate = y.gate();
    took_hold(&clock, &guard).await;
    clock.advance(HOLD);
    assert_eq!(guard.held(), (HOLD, true), "a gate holds it");
    pause_by_hand(&guard, &child);
    clock.advance(HOLD);
    assert_eq!(guard.held(), (HOLD, false), "a hand pause's time is the hand's");
    guard.manual(false);
    drop(gate);
    clock.advance(HOLD);
    assert_eq!(guard.held(), (HOLD, false), "nothing holds it");
    assert_eq!(guard.held_clock().held(), HOLD, "the clock's handle reads the same");
    // A later gate adds to it, and so does a gate that still holds it after a hand pause.
    let gate = y.gate();
    took_hold(&clock, &guard).await;
    clock.advance(Duration::from_millis(100));
    pause_by_hand(&guard, &child);
    guard.manual(false);
    took_hold(&clock, &guard).await;
    clock.advance(Duration::from_millis(20));
    assert_eq!(guard.held(), (Duration::from_millis(420), true));
    drop(gate);
    assert_eq!(guard.held(), (Duration::from_millis(420), false));
}

/// One turn of a running gate's sweep, done when it has gone back to sleep.
pub(super) async fn sweep(clock: &TestClock) {
    clock.asleep(Duration::from_millis(500)).await;
    clock.advance(Duration::from_millis(500));
    clock.asleep(Duration::from_millis(500)).await;
}

/// A native agent can fork past the first stop, so a running gate stops again every half second.
#[tokio::test]
async fn a_running_gate_stops_again_what_has_run_on_half_a_second_later() {
    let clock = TestClock::new();
    let y = Yielding::default().on_clock(&clock);
    let child = builder();
    let _guard = y.builder(group(&child));
    let gate = y.gate();
    unsafe { libc::killpg(child.id() as i32, libc::SIGCONT); }
    clock.asleep(Duration::from_millis(500)).await;
    clock.advance(Duration::from_millis(499));
    tokio::task::yield_now().await;
    assert!(running(&child), "not due yet: {:?}", states(&child));
    latch_free(&y);
    clock.advance(Duration::from_millis(1));
    clock.asleep(Duration::from_millis(500)).await;
    assert!(stopped(&child), "the sweep stopped it: {:?}", states(&child));
    drop(gate);
    wait_for(|| running(&child));
}

/// A sweep releases only the builders that no longer yield. One it keeps held is never continued in between, where it
/// would run for a moment twice a second. The hold here is a socket that notes what it is asked, so no timing decides.
#[tokio::test]
async fn a_running_gate_never_continues_a_builder_it_keeps_held() {
    let dir = tempfile::tempdir().unwrap();
    let hold = dir.path().join("noting.hold.sock");
    let listener = std::os::unix::net::UnixListener::bind(&hold).unwrap();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let notes = asked.clone();
    // One request at a time, in the order they were made.
    std::thread::spawn(move || for mut stream in listener.incoming().flatten() {
        let mut line = String::new();
        if std::io::BufRead::read_line(&mut std::io::BufReader::new(&stream), &mut line).is_err() { continue; }
        notes.lock().unwrap().push(line.trim().to_string());
        let answer: &[u8] = if line == "group\n" { b"999999999\n" } else { b"stopped\n" };
        let _ = std::io::Write::write_all(&mut stream, answer);
    });
    let clock = TestClock::new();
    let y = Yielding::default().on_clock(&clock);
    let _guard = y.builder(Target::Hold(hold));
    let gate = admitted(&y, &clock).await.unwrap();
    latch_free(&y);
    sweep(&clock).await;
    let so_far = asked.lock().unwrap().clone();
    assert!(so_far.iter().filter(|op| *op == "stop").count() >= 2, "the sweep stopped it again: {so_far:?}");
    assert!(!so_far.iter().any(|op| op == "cont"), "held throughout: {so_far:?}");
    drop(gate);
}

/// Move the clock to an admission's next retry, after as long in real time as production waits there. With no real time
/// between them, all two seconds of retries pass in a few milliseconds, sooner than a busy hold or latch comes free.
async fn next_retry(clock: &TestClock) {
    clock.asleep(Duration::from_millis(10)).await;
    tokio::time::sleep(Duration::from_millis(10)).await;
    clock.advance(Duration::from_millis(10));
}

/// Admission, with the clock moved along its retries. A stop that has not taken effect at the first look (a slow hold,
/// a busy latch) is looked at again only when the clock moves.
pub(super) async fn admitted(y: &Yielding, clock: &TestClock) -> std::io::Result<GateGuard> {
    let admission = y.admit_gate();
    tokio::pin!(admission);
    loop {
        tokio::select! {
            biased;
            result = &mut admission => return result,
            _ = next_retry(clock) => {}
        }
    }
}

/// No process is needed: a hold whose socket is there but never answers never settles.
#[tokio::test]
async fn a_gate_gives_up_on_a_stop_that_has_not_settled_after_two_seconds() {
    let dir = tempfile::tempdir().unwrap();
    let hold = dir.path().join("silent.hold.sock");
    std::fs::write(&hold, "").unwrap();
    gives_up_after_two_seconds(dir.path(), hold).await;
}

#[tokio::test]
async fn a_gate_gives_up_on_a_hold_that_never_confirms_its_stop() {
    let dir = tempfile::tempdir().unwrap();
    let hold = dir.path().join("deaf.hold.sock");
    let listener = std::os::unix::net::UnixListener::bind(&hold).unwrap();
    // It names its group and hangs up on everything else.
    std::thread::spawn(move || for mut stream in listener.incoming().flatten() {
        let mut line = String::new();
        let read = std::io::BufRead::read_line(&mut std::io::BufReader::new(&stream), &mut line);
        if read.is_ok() && line == "group\n" { let _ = std::io::Write::write_all(&mut stream, b"999999999\n"); }
    });
    gives_up_after_two_seconds(dir.path(), hold).await;
}

async fn gives_up_after_two_seconds(root: &Path, hold: std::path::PathBuf) {
    let clock = TestClock::new();
    let y = Yielding::at(root, None).on_clock(&clock);
    let _guard = y.builder(Target::Hold(hold));
    let admission = y.admit_gate();
    tokio::pin!(admission);
    // Just short of the limit it still waits; the sweep's sleep is longer than the retry's 10 ms.
    for passed in [0, 1990] {
        clock.advance(Duration::from_millis(passed));
        tokio::select! {
            biased;
            result = &mut admission => panic!("gave up early: {}", result.is_ok()),
            _ = clock.asleep(Duration::from_millis(10)) => {}
        }
    }
    clock.advance(Duration::from_millis(10));
    let Err(error) = admission.await else { panic!("admitted a gate over a builder that may still run") };
    assert_eq!(error.to_string(), "builder pauses did not settle before the landing gate");
}

/// Wait until a running pane has ticked a few more times: long enough to see that a stopped one has not.
async fn goes_on(ticks: &Path, from: usize) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while std::fs::read(ticks).unwrap().len() < from + 3 * "tick\n".len() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }).await.expect("the other pane stopped ticking");
}

/// Confirm that gate admission waits for the hold and that its signals only affect the builder.
#[tokio::test]
async fn a_native_gate_pauses_only_the_builder_and_preserves_a_manual_pause() {
    let dir = farcooler_core::scratch::dir("native-gate-identity");
    let id = uuid::Uuid::now_v7();
    let tmux = farcooler_tmux::TmuxServer::in_dir(&format!("gate-identity-{id}"), id, &dir);
    struct Reap<'a>(&'a farcooler_tmux::TmuxServer);
    impl Drop for Reap<'_> { fn drop(&mut self) { farcooler_tmux::reap_server(self.0.socket()); } }
    let _reap = Reap(&tmux);
    let mut panes = Vec::new();
    let binary = crate::test_binary::daemon_binary().unwrap();
    let socket = dir.join("first.sock");
    for file in ["first", "other"] {
        let terminal = uuid::Uuid::now_v7();
        // Open the ticker file once so a closing pane cannot recreate it during scratch cleanup.
        let command = crate::native_hold::pane_command(&binary, &dir.join(format!("{file}.sock")),
            &format!("while :; do echo tick; sleep 0.02; done >> {file}"));
        let window = tmux.create_terminal_window(terminal, terminal, "gate identity", dir.to_str().unwrap(), &command).await.unwrap();
        panes.push((window.pane_id, terminal));
    }
    tokio::time::timeout(Duration::from_secs(5), async {
        while !dir.join("first").exists() || !dir.join("other").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    let clock = TestClock::new();
    let y = Yielding::at(&dir, None).on_clock(&clock);
    // The hold answers within 100 ms or not at all, which a busy host can miss.
    let mut group = None;
    wait_for(|| { group = crate::native_hold::group(&socket).ok().flatten(); group.is_some() });
    let group = group.unwrap();
    std::fs::create_dir_all(&y.0.queue).unwrap();
    let ticket = y.0.queue.join(format!("1-{group}.ticket"));
    std::fs::write(&ticket, "").unwrap();
    let target = Target::Hold(socket.clone());
    let builder = y.builder(target.clone());
    assert!(manual_pause_latch(Some(&builder), &socket).is_err(), "a hand pause would strand the heavy lock");
    let gate = admitted(&y, &clock).await.unwrap();
    assert!(matches!(crate::proc_table::process_state(group), crate::proc_table::ProcessState::Stopped),
        "a gate pauses a builder that holds a heavy ticket (ov-1732)");
    drop(gate);
    std::fs::remove_file(ticket).unwrap();

    let blocker = std::os::unix::net::UnixStream::connect(&socket).unwrap();
    let admission = y.admit_gate();
    tokio::pin!(admission);
    tokio::select! {
        biased;
        result = &mut admission => panic!("gate decided before the hold could answer: {}", result.is_ok()),
        _ = clock.asleep(Duration::from_millis(10)) => {}
    }
    drop(blocker);
    let gate = loop {
        tokio::select! {
            biased;
            result = &mut admission => break result.unwrap(),
            _ = next_retry(&clock) => {}
        }
    };
    let recorded: Vec<Target> = serde_json::from_slice(&std::fs::read(dir.join("yielding.json")).unwrap()).unwrap();
    assert_eq!(recorded, vec![target]);
    let paused = std::fs::read(dir.join("first")).unwrap();
    let other = std::fs::read(dir.join("other")).unwrap();
    sweep(&clock).await;
    goes_on(&dir.join("other"), other.len()).await;
    assert_eq!(std::fs::read(dir.join("first")).unwrap(), paused);
    for (pane, terminal) in &panes {
        assert_eq!(tmux.pane_life(pane, *terminal).await.unwrap(), farcooler_tmux::PaneLife::Live);
    }
    builder.manual(true);
    let other = std::fs::read(dir.join("other")).unwrap();
    drop(gate);
    goes_on(&dir.join("other"), other.len()).await;
    assert_eq!(std::fs::read(dir.join("first")).unwrap(), paused, "a hand pause survives the gate");
    builder.manual(false);
    tokio::time::timeout(Duration::from_secs(5), async {
        while std::fs::read(dir.join("first")).unwrap() == paused {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
}
