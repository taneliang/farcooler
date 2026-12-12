//! ov-1816: real holds, matched to the runs of a real store. No runner message reaches them: nothing here tells a hold
//! anything but the reconcile.
use super::*;
use super::super::{Runtime, coding_tests::{admitted, configured}, tests::enqueue};
use crate::native_hold::{FLAG, WAITS};
use farcooler_workflow::{Effect, Outcome};
use std::os::unix::process::CommandExt;

/// How long a settled run's hold may live (ov-1816).
const GONE_WITHIN: Duration = Duration::from_secs(70);

struct Hold { child: std::process::Child, socket: PathBuf, left: i32 }
impl Hold {
    fn exited(&mut self) -> bool { self.child.try_wait().unwrap().is_some() }
}
impl Drop for Hold {
    fn drop(&mut self) {
        // SAFETY: no pointers; each is this test's own process, and one that is gone is only an error.
        unsafe { libc::kill(self.left, libc::SIGKILL); }
        if !self.exited() {
            crate::native_hold::ask_blocking(&self.socket, "end", Duration::from_secs(5));
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

/// A process that is there and not a zombie.
fn working(pid: i32) -> bool {
    !matches!(crate::proc_table::process_state(pid), crate::proc_table::ProcessState::Gone)
}

async fn until(what: &str, mut done: impl FnMut() -> bool) {
    assert!(crate::workflow_runtime::wait_until(tokio::time::Instant::now() + Duration::from_secs(30), Duration::from_millis(20), &mut done).await, "{what}");
}

/// A hold of `runtime`'s engine started for `run` by release `release`, whose agent left the group a process that ends
/// for nothing but `SIGKILL`. The agent itself exits if `exits`.
async fn hold(runtime: &Runtime, release: &str, name: &str, run: Option<&str>, exits: bool) -> Hold {
    let folder = runtime.root.parent().unwrap().join("releases").join(release);
    std::fs::create_dir_all(&folder).unwrap();
    let program = folder.join("farcoolerd");
    if !program.exists() { std::os::unix::fs::symlink(crate::test_binary::daemon_binary().unwrap(), &program).unwrap(); }
    let socket = runtime.root.join(format!("h-{name}.sock"));
    let left = runtime.root.join(format!("{name}.left"));
    let names = run.map(|run| format!(": 'FARCOOLER_WORKFLOW_ITEM=one' 'FARCOOLER_WORKFLOW_RUN={run}'; ")).unwrap_or_default();
    let script = format!("{names}perl -MPOSIX -e 'setsid; $SIG{{TERM}} = \"IGNORE\"; open(F, \">\", $ARGV[0]); print F $$; close F; sleep 600' '{}' & \
        while [ ! -s '{}' ]; do sleep 0.02; done; {}", left.display(), left.display(), if exits { "exit 0" } else { "sleep 600" });
    let mut command = std::process::Command::new(&program);
    command.arg0(&program).args([FLAG, socket.to_str().unwrap(), "--", "/bin/sh", "-c", &script]).stdin(std::process::Stdio::null());
    if exits { command.env(WAITS, "1"); }
    let child = command.spawn().unwrap();
    until("the agent left a process", || std::fs::read_to_string(&left).is_ok_and(|text| !text.is_empty())).await;
    let left = std::fs::read_to_string(&left).unwrap().parse().unwrap();
    until("the hold answers", || socket.exists()).await;
    Hold { child, socket, left }
}

/// A runtime with a run of "one" under way, and that run's effect.
async fn running() -> (tempfile::TempDir, Runtime, Effect) {
    let (dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let binding = admitted(&runtime).await;
    (dir, runtime, binding.effect)
}

fn settle(runtime: &Runtime, effect: &Effect) {
    runtime.observe("w", effect, Outcome::LaunchRefused("over".into()), false, 20).unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Failed);
}

fn summary(runtime: &Runtime) -> Summary { runtime.holds_summary().expect("a look") }

/// The release message is lost (none is ever sent here), the agent still runs, and the hold is gone by the minute's
/// next look. Until the run settles, looks leave it alone.
#[tokio::test]
async fn ov_1816_a_settled_runs_hold_is_gone_within_70_seconds_though_nothing_told_it() {
    let (_dir, runtime, effect) = running().await;
    let mut hold = hold(&runtime, "7000-abc", "settled", Some(&effect.run), false).await;
    let _reconciling = runtime.reconcile_holds();
    until("the first look", || runtime.holds_summary().is_some()).await;
    assert!(!hold.exited() && working(hold.left), "a live run's hold was stopped");
    assert_eq!((summary(&runtime).count, summary(&runtime).orphans), (1, 0));
    settle(&runtime, &effect);
    // The minute passes at once; the stopping then takes real time.
    tokio::time::pause();
    tokio::time::advance(EVERY).await;
    tokio::time::resume();
    let asked = Instant::now();
    until("the hold exits", || hold.exited()).await;
    assert!(EVERY + asked.elapsed() < GONE_WITHIN, "{:?} after its run settled", EVERY + asked.elapsed());
    assert!(!working(hold.left), "what its agent had left outlived it");
    assert!(!hold.socket.exists());
    until("the summary", || summary(&runtime).count == 0).await;
    assert_eq!(summary(&runtime).orphans, 0);
}

/// A release that waits for ever on what its agent left: after an update the new runner stops its hold at start, and
/// leaves the same release's hold of a live run, an unknown engine's, and one that names no run.
#[tokio::test]
async fn ov_1816_an_older_releases_hold_is_reaped_after_an_update_and_a_live_runs_is_not() {
    let (_dir, runtime, effect) = running().await;
    let (_other_dir, other, _) = running().await;
    let mut old = hold(&runtime, "6897-9ea71e4f5", "old", Some("wf1:0a1b2c"), true).await;
    let mut live = hold(&runtime, "6897-9ea71e4f5", "live", Some(&effect.run), true).await;
    let mut unnamed = hold(&runtime, "6725-0aa11bb", "unnamed", None, true).await;
    let mut elsewhere = hold(&other, "6897-9ea71e4f5", "elsewhere", Some("wf1:0a1b2c"), true).await;
    // It is past what a hold of this release would wait.
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(!old.exited(), "the fixture isn't an older release's hold");
    let _reconciling = runtime.reconcile_holds();
    until("the old hold exits", || old.exited()).await;
    assert!(!working(old.left) && !old.socket.exists());
    until("the look ends", || summary(&runtime).count == 2).await;
    assert_eq!(summary(&runtime).orphans, 1, "the one that names no run is for a person to look at");
    for (what, kept) in [("a live run's", &mut live), ("an unnamed", &mut unnamed), ("another engine's", &mut elsewhere)] {
        assert!(!kept.exited() && working(kept.left), "{what} hold was stopped");
    }
    #[cfg(target_os = "linux")]
    assert_eq!(summary(&runtime).zombies, Some(2), "each waiting hold's agent has exited and is not reaped");
}

/// A run is live in every phase but the three it ends in, and while it is being stopped.
#[tokio::test]
async fn ov_1816_a_run_is_live_until_it_is_done_failed_or_cancelled() {
    let (_dir, runtime, effect) = running().await;
    let mut state = runtime.state("w").unwrap().unwrap();
    let mut live = |phase: Phase| {
        state.items.get_mut("one").unwrap().phase = phase;
        live_runs(&state).any(|run| run == effect.run)
    };
    for phase in [Phase::Blocked, Phase::WaitingApproval, Phase::WaitingReview, Phase::Running, Phase::WaitingSlot, Phase::Starting,
        Phase::Uncertain, Phase::Cancelling, Phase::WaitingJoin, Phase::Joined, Phase::Stalled, Phase::WaitingQuestion, Phase::Held] {
        assert!(live(phase.clone()), "{phase:?}");
    }
    for phase in [Phase::Done, Phase::Failed, Phase::Cancelled] { assert!(!live(phase.clone()), "{phase:?}"); }
    let item = state.items.get_mut("one").unwrap();
    item.phase = Phase::Cancelling;
    item.stopped_from = Some(std::mem::replace(&mut item.run, "cancel:1".into()));
    assert!(live_runs(&state).any(|run| run == effect.run), "the hold of a run being stopped is the stop's to end");
}

/// An effect this runner is still working on keeps its hold, whatever the item says.
#[tokio::test]
async fn ov_1816_an_effect_at_work_keeps_its_hold() {
    let (_dir, runtime, effect) = running().await;
    settle(&runtime, &effect);
    assert!(!runtime.live_hold_runs().unwrap().contains(&effect.run));
    runtime.activities.lock().unwrap().insert(("w".into(), effect.id.clone()), Default::default());
    assert!(runtime.live_hold_runs().unwrap().contains(&effect.run));
}
