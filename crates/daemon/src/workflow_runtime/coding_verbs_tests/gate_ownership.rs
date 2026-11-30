//! Recovering a landing gate whose process ownership can't be proved (ov-1164).
use super::*;

/// ov-1164: an I/O error after launch is not permission to run another writer.
#[tokio::test]
async fn an_unproved_gate_settlement_refuses_retry_until_ownership_is_settled() {
    let (_dir, mut runtime) = lander("gate-slow").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    for time in 2..4 { runtime.pump(time).await.unwrap(); }
    let binding = admitted(&runtime).await;
    assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Run));
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let (result, mut child) = crate::effect_runner::TEST_UNSETTLED.scope(std::cell::RefCell::new(None), async {
        let result = runtime.execute_coding("w", &binding, cancelled).await;
        let child = crate::effect_runner::TEST_UNSETTLED.with(|held| held.borrow_mut().take().unwrap());
        (result, child)
    }).await;
    let pid = child.id().unwrap();
    let alive = !crate::effect_runner::Group::gone(pid).unwrap();
    // Make preparation fail deterministically if it is reached before checking the
    // existing launch. The old gate is still alive, so even this failure is unsafe.
    let git_link = runtime.tree(&binding).join(".git");
    let original = std::fs::read(&git_link).unwrap();
    std::fs::write(&git_link, "gitdir: missing-gate-git-dir\n").unwrap();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let repeated = runtime.execute_coding("w", &binding, cancelled).await;
    std::fs::write(&git_link, original).unwrap();
    // Keep the leader reaped as ownership reconciliation stops the old group.
    let reaped = tokio::spawn(async move { child.wait().await.unwrap() });
    let outcome = result.unwrap_or(Outcome::Uncertain);
    runtime.observe("w", &binding.effect, outcome.clone(), false, 20).unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    let phase = state.items[&binding.effect.item].phase.clone();
    let runs = outbox(&runtime, StageKind::Run);
    let settled = runtime.reconcile_coding(&binding).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), reaped).await.unwrap().unwrap();
    assert!(alive, "fault must leave a real gate alive");
    assert_eq!(repeated.unwrap_or(Outcome::Uncertain), Outcome::Uncertain,
        "existing launch evidence also requires reconciliation, never a safe retry");
    assert_eq!(outcome, Outcome::Uncertain, "unproved settlement must not authorize a retry");
    assert_eq!(phase, Phase::Uncertain);
    assert_eq!(runs, 1, "no second gate may be queued while the old gate lives");
    assert_eq!(settled, Outcome::SafeFailure, "retry is safe only after ownership reconciliation");
    assert!(crate::effect_runner::Group::gone(pid).unwrap());
    runtime.observe("w", &binding.effect, settled, true, 21).unwrap();
    assert_eq!(outbox(&runtime, StageKind::Run), 2, "settlement permits the retry");
}

#[tokio::test]
async fn a_gate_owner_write_failure_keeps_recovery_uncertain() {
    let (_dir, mut runtime) = lander("gate-slow").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    for time in 2..4 { runtime.pump(time).await.unwrap(); }
    let binding = admitted(&runtime).await;
    assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Run));
    // The child exists before the atomic owner write fails. No durable PID remains.
    std::fs::create_dir(runtime.owner_path(&binding).with_extension("tmp")).unwrap();
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let result = runtime.execute_coding("w", &binding, cancelled).await;
    assert_eq!(result.unwrap_or(Outcome::Uncertain), Outcome::Uncertain);
    assert!(runtime.reconcile_coding(&binding).await.is_err(),
        "a missing owner record after a possible launch is not proof that writers stopped");
}

/// ov-1164: neither an empty saved identity nor a failed identity lookup proves quiescence.
#[tokio::test]
async fn a_gate_with_missing_start_identity_refuses_retry_until_its_group_is_gone() {
    gate_with_missing_start_identity(true).await;
}

#[tokio::test]
async fn a_gate_with_unreadable_start_identity_refuses_retry_until_its_group_is_gone() {
    gate_with_missing_start_identity(false).await;
}

async fn gate_with_missing_start_identity(empty_record: bool) {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    for time in 2..4 { runtime.pump(time).await.unwrap(); }
    let binding = admitted(&runtime).await;
    assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Run));
    let mut gate = tokio::process::Command::new("/bin/sleep").arg("600")
        .process_group(0).kill_on_drop(true).spawn().unwrap();
    let pid = gate.id().unwrap();
    let path = runtime.owner_path(&binding);
    crate::effect_runner::Owner::write(&path, pid).unwrap();
    if empty_record {
        std::fs::write(&path, serde_json::to_vec(&crate::effect_runner::Owner {
            pid, started: String::new(),
        }).unwrap()).unwrap();
    }
    let root = runtime.root.clone();
    drop(runtime);
    let runtime = Runtime::open(&root).unwrap();
    let recovered = if empty_record {
        runtime.reconcile_coding(&binding).await
    } else {
        crate::effect_runner::TEST_START_UNAVAILABLE.scope((), runtime.reconcile_coding(&binding)).await
    };
    let alive = !crate::effect_runner::Group::gone(pid).unwrap();
    let outcome = recovered.unwrap_or(Outcome::Uncertain);
    runtime.observe("w", &binding.effect, outcome.clone(), false, 20).unwrap();
    let phase = runtime.state("w").unwrap().unwrap().items[&binding.effect.item].phase.clone();
    let runs = outbox(&runtime, StageKind::Run);
    // Clean up before assertions, including when run against the unsafe implementation.
    gate.kill().await.unwrap();
    assert!(crate::effect_runner::Group::gone(pid).unwrap());
    assert!(alive, "unknown identity must leave the live process alone");
    assert_eq!(outcome, Outcome::Uncertain, "missing identity cannot authorize a gate retry");
    assert_eq!(phase, Phase::Uncertain);
    assert_eq!(runs, 1, "no retry while ownership is uncertain");
    // Group disappearance is independent proof, even with the identity still unavailable.
    let settled = crate::effect_runner::TEST_START_UNAVAILABLE.scope((), runtime.reconcile_coding(&binding)).await.unwrap();
    assert_eq!(settled, Outcome::SafeFailure);
    runtime.observe("w", &binding.effect, settled, true, 21).unwrap();
    assert_eq!(outbox(&runtime, StageKind::Run), 2, "proven quiescence permits the retry");
}

#[tokio::test]
async fn a_gate_owner_write_requires_a_readable_start_identity() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("owner.json");
    let mut gate = tokio::process::Command::new("/bin/sleep").arg("600")
        .process_group(0).kill_on_drop(true).spawn().unwrap();
    let result = crate::effect_runner::TEST_START_UNAVAILABLE.scope((), async {
        crate::effect_runner::Owner::write(&path, gate.id().unwrap())
    }).await;
    gate.kill().await.unwrap();
    assert!(result.is_err(), "unreadable identity must fail the post-launch owner write");
    assert!(!path.exists(), "never persist an owner receipt with an empty identity");
}
