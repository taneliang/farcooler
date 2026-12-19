//! A review pauses while a landing gate runs, as a build does (ov-1829). With three slots on Dec 12 the gates of
//! ov-1805 and ov-1784 shared carson with compiling reviews, at load 20 to 34: one took 35 minutes and wrongly
//! refused its ticket. The reviewer and its child are the fake's; the pause reaches them over the hold's real socket. The
//! contract suite says that a real hold stops and continues a real group the same way.
use super::*;
use super::super::{execution::{ACTIVITY, Activity}, gate_tests::{held_review, three_gates}};
use super::super::scripted_agent::{step, Agent};
use crate::pane_runner::ProcessState;
use std::sync::Arc;

/// What the reviewer does before the fixture's own steps: it starts a child that ticks, as a compiler would work, and
/// ticks itself until it is told to finish.
async fn work(agent: Agent) -> Option<i32> {
    use crate::pane_runner::fake::{Event, Os};
    let tick = Duration::from_millis(20);
    let (finish, ticks) = (agent.shared("finish"), agent.shared("child-ticks"));
    let worker = agent.spawn("sh worker", Box::new(move |event, os: &mut Os<'_>| {
        if matches!(event, Event::Timer) { grow(&ticks); }
        if finish.exists() { os.exit(0); } else { os.after(tick); }
    })).await;
    std::fs::write(agent.shared("child"), worker.to_string()).unwrap();
    std::fs::write(agent.shared("reviewer"), agent.pid().await.to_string()).unwrap();
    while !agent.shared("finish").exists() {
        grow(&agent.shared("ticks"));
        agent.sleep(tick).await;
    }
    None
}
fn grow(file: &Path) {
    use std::io::Write;
    std::fs::File::options().create(true).append(true).open(file).unwrap().write_all(b"x").unwrap();
}
/// Only a hang guard: the waits below end as soon as what they wait for happens.
const HANG: Duration = Duration::from_secs(60);

/// `limit` is the step's time limit, or the fixture's own.
async fn working_review(limit: Option<Duration>) -> (tempfile::TempDir, Runtime, super::tests::Fake, Binding) {
    let (dir, mut runtime, fake) = three_gates("subdir").await;
    fake.agents().before("review", step(work));
    if let (Some(limit), CodingHarness::Native { process, .. }) = (limit, &mut runtime.coding.as_mut().unwrap().harness) {
        process.timeout_ms = limit.as_millis() as u64;
    }
    let binding = held_review(&mut runtime).await;
    (dir, runtime, fake, binding)
}
fn size(dir: &Path, file: &str) -> u64 { std::fs::metadata(dir.join(file)).map_or(0, |m| m.len()) }
fn ticks(dir: &Path) -> (u64, u64) { (size(dir, "ticks"), size(dir, "child-ticks")) }
fn both_stopped(fake: &super::tests::Fake, dir: &Path) -> bool {
    ["reviewer", "child"].iter().all(|who| fake.agents().state(std::fs::read_to_string(dir.join(who)).unwrap().parse().unwrap())
        == ProcessState::Stopped)
}
async fn until(what: &str, done: impl FnMut() -> bool) {
    assert!(wait_until(tokio::time::Instant::now() + HANG, Duration::from_millis(10), done).await, "never happened: {what}");
}
/// The reviewer and its child both work on from `before`.
async fn works_on(dir: &Path, before: (u64, u64)) {
    until("the reviewer and its child work on", || { let now = ticks(dir); now.0 > before.0 && now.1 > before.1 }).await;
}

/// Run the review beside `steps`, which all happen while it runs, then to its end.
async fn reviewed(run: impl std::future::Future<Output = Result<Outcome>>, steps: impl std::future::Future<Output = ()>) {
    tokio::pin!(run);
    tokio::select! {
        outcome = run.as_mut() => panic!("the review ended early: {outcome:?}"),
        () = steps => {}
    }
    let outcome = tokio::time::timeout(HANG, run).await.expect("the review ends").unwrap();
    assert!(matches!(outcome, Outcome::Passed(_)), "{outcome:?}");
}

#[tokio::test]
async fn a_landing_gate_stops_a_review_and_its_children_until_the_last_gate_ends() {
    let (dir, runtime, fake, binding) = working_review(None).await;
    let dir = dir.path();
    let yielding = runtime.exec.yielding.clone();
    let activity = Arc::new(Activity::default());
    runtime.activities.lock().unwrap().insert(("w".into(), binding.effect.id.clone()), activity.clone());
    let text = || runtime.execution_state("w").unwrap().unwrap().items["one"].execution.as_ref().unwrap().text.clone();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let steps = async {
        works_on(dir, (0, 0)).await;
        let first = yielding.admit_gate().await.unwrap();
        let second = yielding.admit_gate().await.unwrap();
        assert!(both_stopped(&fake, dir), "the gate stops the reviewer and its child");
        let at = ticks(dir);
        until("the run says it is paused", || text() == crate::yielding::PAUSED_FOR_LANDING).await;
        drop(first);
        // Past a sweep of the gate, and longer than either waits between ticks.
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert!(both_stopped(&fake, dir), "one gate still runs");
        assert_eq!(ticks(dir), at, "nothing of the review ran under the gates");
        drop(second);
        works_on(dir, at).await;
        until("the run no longer says it is paused", || text() != crate::yielding::PAUSED_FOR_LANDING).await;
        std::fs::write(dir.join("finish"), "").unwrap();
    };
    reviewed(ACTIVITY.scope(activity, runtime.execute_coding("w", &binding, cancelled)), steps).await;
}

/// The gate outlasts the review's whole time limit, which must count none of it.
#[tokio::test]
async fn a_review_that_starts_during_a_gate_waits_for_its_end_and_keeps_its_whole_time() {
    const LIMIT: Duration = Duration::from_secs(10);
    let (dir, runtime, _fake, binding) = working_review(Some(LIMIT)).await;
    let dir = dir.path();
    let yielding = runtime.exec.yielding.clone();
    let activity = Arc::new(Activity::default());
    runtime.activities.lock().unwrap().insert(("w".into(), binding.effect.id.clone()), activity.clone());
    let gate = yielding.admit_gate().await.unwrap();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let steps = async {
        until("the run says it is paused", || runtime.execution_state("w").unwrap().unwrap().items["one"].execution
            .as_ref().is_some_and(|view| view.text == crate::yielding::PAUSED_FOR_LANDING)).await;
        tokio::time::sleep(LIMIT + Duration::from_secs(1)).await;
        assert!(!dir.join("reviewer").exists(), "the review ran during the gate");
        std::fs::write(dir.join("finish"), "").unwrap();
        drop(gate);
    };
    reviewed(ACTIVITY.scope(activity, runtime.execute_coding("w", &binding, cancelled)), steps).await;
}

/// The reviewer gives its verdict and is stopped before its turn ends. The verdict stands once the gate is over.
#[tokio::test]
async fn a_verdict_sent_just_before_a_pause_settles_the_review_after_it() {
    let (_dir, mut runtime, _fake) = three_gates("nostop").await;
    VERDICT_QUIET_FOR.set(Duration::from_secs(1));
    let binding = held_review(&mut runtime).await;
    let receipt = runtime.provider_path(&binding);
    let yielding = runtime.exec.yielding.clone();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let run = runtime.execute_coding("w", &binding, cancelled);
    tokio::pin!(run);
    tokio::select! {
        outcome = run.as_mut() => panic!("settled before the verdict: {outcome:?}"),
        _ = until("the verdict", || receipt.exists()) => {}
    }
    let gate = yielding.admit_gate().await.unwrap();
    // Three times the quiet that ends a decided review: paused time is none of it.
    tokio::select! {
        outcome = run.as_mut() => panic!("the pause was taken for the reviewer's quiet: {outcome:?}"),
        _ = tokio::time::sleep(Duration::from_secs(3)) => {}
    }
    drop(gate);
    let outcome = tokio::time::timeout(HANG, run).await.expect("the verdict ends the review").unwrap();
    assert!(matches!(outcome, Outcome::Passed(_)), "{outcome:?}");
}

#[tokio::test]
async fn the_red_main_fix_keeps_running_through_a_gate_in_its_review() {
    use farcooler_protocol::workflow_commands::{Action, Mutation};
    let (dir, runtime, fake, binding) = working_review(None).await;
    let dir = dir.path();
    let mark = |enabled, sequence| {
        let state = runtime.state("w").unwrap().unwrap();
        let reply = runtime.wire_command("w", "orchestrator", Action::SetRedMainFix {
            mutation: Mutation { id: format!("red-main-{sequence}"), revision: state.revision, epoch: state.epoch, sequence },
            item: "one".into(), enabled,
        }).unwrap();
        assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    };
    mark(true, 1);
    let yielding = runtime.exec.yielding.clone();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let steps = async {
        works_on(dir, (0, 0)).await;
        let gate = yielding.admit_gate().await.unwrap();
        works_on(dir, ticks(dir)).await;
        // Past a sweep of the gate.
        tokio::time::sleep(Duration::from_millis(700)).await;
        works_on(dir, ticks(dir)).await;
        mark(false, 2);
        until("an unmarked review is paused", || both_stopped(&fake, dir)).await;
        drop(gate);
        std::fs::write(dir.join("finish"), "").unwrap();
    };
    reviewed(runtime.execute_coding("w", &binding, cancelled), steps).await;
}

/// The daemon dies mid-gate, running none of its drops. The next one continues the review from the pause record.
#[test]
fn a_daemon_restarted_during_a_gate_continues_the_review_it_had_paused() {
    let tokio = || tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let daemon = tokio();
    let (dir, root, hold, fake) = daemon.block_on(async {
        let (dir, runtime, fake, binding) = working_review(None).await;
        let root = runtime.root.clone();
        let runtime: &'static Runtime = Box::leak(Box::new(runtime));
        let binding: &'static Binding = Box::leak(Box::new(binding));
        let hold = runtime.native_hold_socket(binding);
        let (cancel, cancelled) = tokio::sync::watch::channel(false);
        std::mem::forget(cancel);
        let mut run = Box::pin(runtime.execute_coding("w", binding, cancelled));
        tokio::select! {
            outcome = run.as_mut() => panic!("the review ended early: {outcome:?}"),
            _ = works_on(dir.path(), (0, 0)) => {}
        }
        std::mem::forget(runtime.exec.yielding.admit_gate().await.unwrap());
        std::mem::forget(run);
        (dir, root, hold, fake)
    });
    // The dead daemon's sweeps end with it.
    daemon.shutdown_background();
    let folder = dir;
    let dir = folder.path();
    assert!(both_stopped(&fake, dir), "the gate paused the review");
    assert!(root.join("yielding.json").exists(), "the pause is written down");
    let at = ticks(dir);
    tokio().block_on(async {
        let _again = crate::yielding::Yielding::at(&root, None);
        works_on(dir, at).await;
    });
    assert!(!root.join("yielding.json").exists());
    // The forgotten run keeps the fake's machine, so its hold's thread would play the reviewer and its child past this
    // test's end, and a tick written while the folder is being removed leaves it behind (ov-1871). The hold answers
    // once both have ended.
    use crate::native_hold::{Answer, ask_blocking};
    assert_eq!(ask_blocking(&hold, "end", HANG), Answer::Said("ended".into()));
    assert_eq!(fake.agents().alive(), 0, "the reviewer, its child and their hold have ended");
    folder.close().expect("nothing writes in the folder any more");
}
