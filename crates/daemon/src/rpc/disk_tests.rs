use uuid::Uuid;

#[tokio::test]
async fn a_disk_hold_says_why_in_execution_plan_and_needs_you() {
    let workspace = Uuid::now_v7();
    let (_dir, store, mut state, view) = crate::workflow_runtime::disk_held_build(&workspace.to_string()).await;
    store.workflow_project_disk_waits(&mut state).unwrap();
    let plan = crate::plan_run::run_of(&state, "one").unwrap();
    let mut inputs = crate::needs_you::Inputs::default();
    inputs.workspaces.insert(workspace, "Overnight".into());
    inputs.engine_stuck = crate::engine_stuck::persisted_blocks(&store);
    let needs = crate::needs_you::assemble(&inputs, std::time::SystemTime::now());
    let reasons = [
        view["state"]["items"]["one"]["execution"]["text"].as_str(),
        plan.reason.as_deref(),
        needs.first().map(|item| item.question.as_str()),
    ];
    assert!(reasons.iter().all(|reason| reason.is_some_and(|text|
        text.starts_with("Waiting for disk space") && text.contains("63 GB") && text.contains("71 GB"))), "{reasons:?}");

    // The next retry is admitted while the old failure is still in the committed item.
    let ws = workspace.to_string();
    let effect = state.items["one"].pending.as_deref().unwrap();
    let claim = store.workflow_claim_effect(&ws, effect, "test", state.revision, state.epoch, 70_000, 100_000)
        .unwrap().unwrap();
    assert!(store.workflow_admit_effect(&claim, 70_000).unwrap());
    assert!(crate::engine_stuck::persisted_blocks(&store).is_empty());
    store.workflow_project_disk_waits(&mut state).unwrap();
    assert!(crate::plan_run::run_of(&state, "one").unwrap().reason.is_none());
}
