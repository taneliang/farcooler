//! The orchestrator settles a build left Uncertain once its process is gone, and a cancel of one ends (ov-1301).
//! On the Canary, ov-1296 was Uncertain after a restart and neither resolve nor send-back settled it; cancelling
//! ov-1241 and ov-1255 left them Uncertain while stopping, which only an owner's resolve-cancellation cleared.
use super::*;
use super::super::{coding_tests::{admitted, configured}, tests::enqueue};

/// A command build admitted by a daemon that died before it started: Uncertain, with no receipt to recover from.
async fn uncertain_build() -> (tempfile::TempDir, Runtime) {
    let (dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    admitted(&runtime).await;
    let root = runtime.root.clone();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(1_000).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    (dir, runtime)
}
fn log_of(runtime: &Runtime) -> PathBuf {
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    let outbox = runtime.store.workflow_outbox("w").unwrap();
    let mut stored = outbox.iter().find(|s| Some(&s.effect.id) == item.pending.as_ref()).unwrap();
    if let EffectKind::Stop { operation } = &stored.effect.kind { stored = outbox.iter().find(|s| &s.effect.id == operation).unwrap(); }
    runtime.root.join("receipts").join(format!("{}.output", digest(&stored.effect)))
}

#[tokio::test]
async fn the_orchestrator_resolves_an_uncertain_build_once_nothing_of_it_runs() {
    let (_dir, mut runtime) = uncertain_build().await;
    let controller = runtime.controller();
    // A command build that wrote its log may still be running: the runner can't prove it ended, so it won't say so.
    std::fs::write(log_of(&runtime), b"").unwrap();
    let error = runtime.resolve_provision(&controller, "w", "one").await.expect_err("an unproved process is refused");
    assert!(error.to_string().contains("can't be resolved yet"), "{error}");
    std::fs::remove_file(log_of(&runtime)).unwrap();
    runtime.resolve_provision(&controller, "w", "one").await.unwrap();
    let error = runtime.resolve_provision(&controller, "w", "one").await.expect_err("resolved once");
    assert!(error.to_string().contains("already resolved"), "{error}");
    // The next sweep fails the step with why, so the orchestrator can retry or send it back.
    runtime.recovery.wake();
    runtime.pump(2_000).await.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_ne!(item.phase, Phase::Uncertain);
    assert!(item.failure.as_deref().is_some_and(|f| f.contains("the orchestrator resolved it")), "{item:?}");
}

#[tokio::test]
async fn a_cancelled_uncertain_build_ends_once_resolved_with_no_owner_step() {
    let (_dir, mut runtime) = uncertain_build().await;
    runtime.internal("w", Command::Cancel { item: "one".into(), reason: None }, Grant::Controller, 1_100).unwrap();
    runtime.pump(1_200).await.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!((item.phase.clone(), item.stopping.is_some()), (Phase::Uncertain, true), "the stop can't prove the build ended");
    runtime.resolve_provision(&runtime.controller(), "w", "one").await.unwrap();
    runtime.recovery.wake();
    runtime.pump(1_300).await.unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    let phase = state.items.get("one").map(|i| i.phase.clone()).or_else(|| state.archive.get("one").map(|a| a.phase.clone()));
    assert_eq!(phase, Some(Phase::Cancelled));
}

/// A native build whose daemon died mid-turn: its pane went with the daemon's tmux server, and its log is gone too.
async fn vanished_native_build() -> (tempfile::TempDir, Runtime, super::super::coding_native::tests::Fake) {
    let (dir, mut runtime, fake) = super::super::coding_native::tests::native("cancel").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let mut run = Box::pin(runtime.execute_coding("w", &binding, cancelled));
    let started = dir.path().join("started");
    tokio::select! {
        result = run.as_mut() => panic!("the build ended before its agent started: {result:?}"),
        _ = async { while !started.exists() { tokio::time::sleep(Duration::from_millis(10)).await; } } => {}
    }
    drop(run); // The daemon dies: its private tmux server is reaped with it.
    let pid = super::super::coding_native::tests::started_pid(&dir);
    assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(3), Duration::from_millis(10),
        || fake.gone(pid)).await, "the agent outlived its pane");
    // The output capture outlives the build's future and writes the log once more as the pane closes.
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    let _ = std::fs::remove_file(log_of(&runtime));
    let root = runtime.root.clone();
    drop(runtime);
    (dir, Runtime::open(&root).unwrap(), fake)
}

#[tokio::test]
async fn cancelling_a_native_build_whose_pane_and_log_are_gone_reaches_cancelled() {
    let (_dir, mut runtime, _fake) = vanished_native_build().await;
    assert!(!log_of(&runtime).exists(), "the log is gone");
    runtime.internal("w", Command::Cancel { item: "one".into(), reason: None }, Grant::Controller, 1_100).unwrap();
    for time in 0..5 { runtime.pump(1_200 + time * 10_000).await.unwrap(); }
    let state = runtime.state("w").unwrap().unwrap();
    let phase = state.items.get("one").map(|i| i.phase.clone()).or_else(|| state.archive.get("one").map(|a| a.phase.clone()));
    assert_eq!(phase, Some(Phase::Cancelled), "{:?}", state.items.get("one"));
}

#[tokio::test]
async fn a_native_build_whose_pane_went_with_the_daemon_resumes_with_why() {
    let (_dir, mut runtime, _fake) = vanished_native_build().await;
    runtime.pump(1_200).await.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!(item.phase, Phase::Running, "{item:?}");
    assert_eq!(item.attempt, 1);
    assert!(item.reason.as_deref().is_some_and(|f| f.contains("interrupted") && f.contains("resumed")), "{item:?}");
}

#[tokio::test]
async fn ov1427_restart_reaps_a_native_owner_that_survived_the_runner() {
    let (dir, mut runtime, fake) = super::super::coding_native::tests::native("cancel").await;
    // So that settling on anything less than the hold's word is caught: closing the pane ends the agent too, but later.
    fake.agents().end_after(Duration::from_millis(500));
    let mut definition = runtime.configured_definition().unwrap();
    for stage in &mut definition.stages { stage.max_attempts = 1; }
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let (_stop, signal) = tokio::sync::watch::channel(false);
    let mut abandoned = Box::pin(runtime.execute_coding("w", &binding, signal));
    let started = dir.path().join("started");
    tokio::select! {
        result = abandoned.as_mut() => panic!("native build ended early: {result:?}"),
        _ = async { while !started.exists() { tokio::time::sleep(Duration::from_millis(10)).await; } } => {}
    }
    let pid = super::super::coding_native::tests::started_pid(&dir);
    assert!(!fake.gone(pid));
    // Keep the old future alive and unpolled: unlike dropping it, this does not reap its private server.
    assert_eq!(runtime.reconcile_coding(&binding).await.unwrap(), Outcome::Interrupted);
    assert!(fake.gone(pid));
    drop(abandoned);
}

#[tokio::test]
async fn an_uncertain_native_build_resumes_from_its_intact_turn_and_commit() {
    let (_dir, mut runtime, _fake) = super::super::coding_native::tests::native("pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let Outcome::Passed(evidence) = runtime.execute_coding("w", &binding, cancelled).await.unwrap()
        else { panic!("the recorded native turn should pass") };
    let fact = runtime.root.join("receipts").join(format!("{}.process.json", digest(&binding.effect)));
    std::fs::remove_file(fact).unwrap();
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 30).unwrap();

    runtime.pump(1_000).await.unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    assert_eq!(state.items["one"].stage, 2);
    assert_eq!(state.items["one"].candidate.as_deref(), Some(evidence.candidate.as_str()));
}

/// ov-1872: ov-1739's build had ended, with its process fact written and its checkout there, but the runner couldn't
/// take its result. Resolve answered Ok and changed nothing, twice, and retry and hold were refused.
#[tokio::test]
async fn ov_1872_resolve_settles_an_ended_build_whose_result_the_runner_cannot_take() {
    let (_dir, mut runtime, _fake) = super::super::coding_native::tests::native("pass").await;
    let mut definition = runtime.configured_definition().unwrap();
    for stage in &mut definition.stages { stage.max_attempts = 1; }
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    assert!(matches!(runtime.execute_coding("w", &binding, cancelled).await.unwrap(), Outcome::Passed(_)));
    // The checkout is there, but off its branch, so every look at it fails the same way.
    let tree = runtime.tree(&binding);
    adapters::git(&tree, &["checkout", "--quiet", "--detach"]).await.unwrap();
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 30).unwrap();
    runtime.pump(1_000).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);

    runtime.resolve_provision(&runtime.controller(), "w", "one").await.unwrap();
    runtime.pump(2_000).await.unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    assert_eq!(item.phase, Phase::Failed, "{item:?}");
    let why = item.failure.as_deref().unwrap();
    assert!(why.contains("git refused") && why.contains("the orchestrator resolved it"), "{why}");
    assert!(tree.join("result.txt").exists(), "the work stays in the checkout");

    runtime.internal("w", Command::Retry { item: "one".into() }, Grant::Controller, 2_100).unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Running);
}

/// Resolve never throws away a result the runner can take by now.
#[tokio::test]
async fn ov_1872_resolve_keeps_the_result_of_an_ended_build_that_reads_again() {
    let (_dir, mut runtime, _fake) = super::super::coding_native::tests::native("pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let Outcome::Passed(evidence) = runtime.execute_coding("w", &binding, cancelled).await.unwrap()
        else { panic!("the build should pass") };
    runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 30).unwrap();
    runtime.resolve_provision(&runtime.controller(), "w", "one").await.unwrap();
    runtime.pump(1_000).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].candidate.as_deref(), Some(evidence.candidate.as_str()));
}
