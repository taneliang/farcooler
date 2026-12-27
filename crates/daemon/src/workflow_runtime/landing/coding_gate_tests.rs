//! Gate attribution against real Git candidates and retained lane-gate output (ov-1222).
use super::*;
use super::coding_verbs_tests::{lander, batched_push, at_join, command, until, phase_of, outbox};

#[tokio::test]
async fn a_landing_timeout_retries_as_infrastructure_and_reaches_the_ticket() {
    let (_dir, mut runtime) = lander("gate-timeout").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    let state = until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Failed)).await;
    let reason = state.items["one"].failed_reason().unwrap();
    assert!(reason.contains("Landing check timed out.") && reason.contains("git fetch stalled"), "{reason}");
    assert_eq!(outbox(&runtime, StageKind::Run), 3, "use the normal infrastructure retry budget");
    assert_eq!(outbox(&runtime, StageKind::Push), 0);
}

#[tokio::test]
async fn nov14_gate_output_ejects_the_planted_breaker_and_lands_the_healthy_batch() {
    let (dir, runtime) = lander("named-breaker").await;
    let fixture = dir.path().join("nov14.output");
    std::fs::write(&fixture, include_bytes!("../../../../../test/fixtures/landing-gate/nov14-group1781.output")).unwrap();
    let mut config = runtime.coding.clone().unwrap();
    config.checks[1].environment.insert("FAILURE_FIXTURE".into(), fixture.to_string_lossy().into_owned());
    std::fs::write(runtime.root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    let definition = batched_push(&runtime, "any", 5000);
    for name in ["ahead", "good-a", "breaker", "good-b"] { at_join(&mut runtime, name, &definition).await; }
    for name in ["ahead", "good-a", "breaker", "good-b"] { command(&runtime, Command::Queue { item: name.into() }); }
    let before = runtime.state("w").unwrap().unwrap();
    let group = before.items["breaker"].grouped_in.clone().unwrap();
    let state = until(&mut runtime, |s| s.items["breaker"].brief.is_some()).await;
    let brief = state.items["breaker"].brief.as_ref().unwrap();
    assert!(brief.contains("ratchet: services/web/src/client/saved-copies.ts"), "{brief}");
    assert!(brief.contains("scripts/shared-core-lint.py"), "the brief names the failing check");
    assert!(state.items["breaker"].grouped_in.is_none());
    let stored = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.effect.item == group
        && s.effect.kind == EffectKind::Execute(StageKind::Run)).unwrap();
    let binding = Binding::new("w", &stored.effect, stored.resource_generation.unwrap(), 0,
        &runtime.item_base("w", &stored.effect).unwrap());
    let recovered = runtime.reconcile_coding(&binding).await.unwrap();
    assert!(matches!(recovered, Outcome::GateRejected { members, brief: recovered_brief, .. }
        if members == ["breaker"] && recovered_brief == *brief), "recovery retains the same attribution and brief");
    assert_eq!(state.items[&group].members.iter().map(|m| m.item.as_str()).collect::<Vec<_>>(), ["good-a", "good-b"]);
    for name in ["good-a", "good-b"] { until(&mut runtime, |s| phase_of(s, name) == Some(Phase::Done)).await; }
    assert_eq!(outbox(&runtime, StageKind::Run), 3, "ahead, failed batch, then the healthy batch together");
    assert_eq!(outbox(&runtime, StageKind::Push), 2);
    assert!(!runtime.state("w").unwrap().unwrap().items["breaker"].back_edges.contains_key("join"));
}

/// ov-1683: the selection line comes first and names files called `error`; the failure comes far later.
#[tokio::test]
async fn dec6_gate_output_fails_with_the_step_and_its_log_not_the_selection() {
    let (dir, runtime) = lander("named-breaker").await;
    let fixture = dir.path().join("dec6.output");
    std::fs::write(&fixture, include_bytes!("../../../../../test/fixtures/landing-gate/dec6-group11635.output")).unwrap();
    let mut config = runtime.coding.clone().unwrap();
    config.checks[1].environment.insert("FAILURE_FIXTURE".into(), fixture.to_string_lossy().into_owned());
    std::fs::write(runtime.root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "breaker", &definition).await;
    command(&runtime, Command::Queue { item: "breaker".into() });
    let group = runtime.state("w").unwrap().unwrap().items["breaker"].grouped_in.clone().unwrap();
    let state = until(&mut runtime, |s| s.items.get(&group).is_some_and(|g| g.group_failure.is_some())).await;
    let group = &state.items[&group];
    let log = "/tmp/lane-gate-logs-d6/rust-41234567.log"; // tmp-exempt: recorded in the fixture
    let said = &format!("rust step `cargo nextest run --profile ci --workspace` failed, log {log} (FAIL (exit 100))");
    assert_eq!(group.group_failure.as_ref().unwrap().first_line, *said);
    let reason = group.reason.as_deref().unwrap();
    assert!(reason.contains(said.as_str()) && !reason.contains("Rust selection") && !reason.contains("Cargo.lock"), "{reason}");
}

#[test]
fn a_failing_step_is_named_however_lane_gate_said_it() {
    use super::gate_failure::failing_step;
    let gate = std::path::Path::new("/receipts/gate.output");
    let nov14 = include_str!("../../../../../test/fixtures/landing-gate/nov14-group1781.output");
    let said = failing_step(nov14, gate).unwrap();
    // tmp-exempt: recorded in the fixture
    assert!(said.starts_with("wire step `") && said.contains("log /tmp/lane-gate-logs-xmgr7ajq/wire-20908377.log"), "{said}");
    assert!(said.ends_with("more failed"), "{said}");
    let quick = "  run  ./scripts/a.py\n  FAILED, log /l/wire-1.log\n    error: no\n";
    assert_eq!(failing_step(quick, gate).unwrap(), "step `./scripts/a.py` failed, log /l/wire-1.log");
    let unstarted = "## lane-gate summary\n\n| lane-gate | (the gate itself) | FAIL: OSError: gone |  |  |\n";
    assert_eq!(failing_step(unstarted, gate).unwrap(),
        "lane-gate step `(the gate itself)` failed, log /receipts/gate.output (FAIL: OSError: gone)");
    assert_eq!(failing_step("starting gate\nerror: first gate failure\n", gate), None);
}

#[test]
fn recorded_gate_diagnostics_exclude_the_changed_file_header_and_match_whole_paths() {
    let raw = include_str!("../../../../../test/fixtures/landing-gate/nov14-group1781.output");
    let diagnostics = super::coding_execute::gate_diagnostics(raw);
    assert!(super::coding_execute::diagnostic_names(&diagnostics, "services/web/src/client/saved-copies.ts"));
    assert!(!super::coding_execute::diagnostic_names(&diagnostics, ".github/workflows/ci.yml"));
    assert!(!super::coding_execute::diagnostic_names(&diagnostics, "client/saved-copies.ts"));
    assert!(super::coding_execute::diagnostic_names(&diagnostics, "scripts/lane-gate.py"), "absolute traceback paths match too");
    assert!(super::coding_execute::diagnostic_names(&diagnostics, "scripts/shared-core-lint.py"));
    let brief = super::coding_execute::bounded_gate_brief("check", &"é".repeat(5000));
    assert!(farcooler_workflow::valid_rework_reason(&brief));
}

/// ov-1305: a refold moves the group base while the runner's original binding stays fixed.
#[tokio::test]
async fn group_gate_context_uses_each_fold_base_and_refuses_missing_or_foreign_records() {
    let (_dir, mut runtime) = lander("move-base").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    let gates: Vec<_> = runtime.store.workflow_outbox("w").unwrap().into_iter()
        .filter(|s| s.effect.kind == EffectKind::Execute(StageKind::Run)).collect();
    assert_eq!(gates.len(), 2);
    let mut bases = Vec::new();
    for stored in gates {
        let binding = Binding::new("w", &stored.effect, stored.resource_generation.unwrap(), 0,
            &runtime.item_base("w", &stored.effect).unwrap());
        let candidate = stored.effect.candidate.as_deref().unwrap();
        let path = runtime.fold_index(&binding, candidate);
        let raw = std::fs::read(&path).unwrap();
        let fold: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        let fact: serde_json::Value = serde_json::from_slice(&std::fs::read(runtime.root.join("receipts")
            .join(format!("{}.process.json", digest(&stored.effect)))).unwrap()).unwrap();
        assert_eq!(fact["environment"]["FARCOOLER_BASE"], fold["base"]);
        assert_eq!(runtime.process_base(&binding, candidate).unwrap(), fold["base"].as_str().unwrap());
        bases.push(fold["base"].clone());
        std::fs::remove_file(&path).unwrap();
        assert!(runtime.process_base(&binding, candidate).is_err(), "no startup-base fallback");
        let mut foreign = fold.clone(); foreign["item"] = serde_json::json!("another-group");
        std::fs::write(&path, serde_json::to_vec(&foreign).unwrap()).unwrap();
        assert!(runtime.process_base(&binding, candidate).is_err());
        std::fs::write(&path, raw).unwrap();
    }
    assert_ne!(bases[0], bases[1], "the refold must change the gate's diff base");
}

#[tokio::test]
async fn disk_refusal_holds_group_without_spending_back_edge_and_retries() {
    let (dir, mut runtime) = lander("resource-hold").await;
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    command(&runtime, Command::Queue { item: "one".into() });
    let state = until(&mut runtime, |s| s.items.values().any(|i| i.group_of.is_some() && i.phase == Phase::Running && i.failure.is_some())).await;
    let group = state.items.values().find(|i| i.group_of.is_some()).unwrap();
    assert!(group.failure.as_deref().unwrap().contains("insufficient disk"));
    assert_eq!(group.attempt, 1);
    assert!(state.items["one"].back_edges.is_empty());
    let view = runtime.wire_command("w", "owner", farcooler_protocol::workflow_commands::Action::Get).unwrap().to_string();
    assert!(view.contains("insufficient disk") && view.contains("WaitingSlot"), "{view}");
    std::fs::write(dir.path().join("marker"), "free").unwrap();
    runtime.pump(i64::MAX - 100_000).await.unwrap();
    let state = until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert!(state.items["one"].back_edges.is_empty());
}
