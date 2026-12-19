//! ov-968: the orchestrator sends a run back with a reason. The build starts again in the same tree, on top of
//! what it built, and the agent's brief says why.
use super::*;
use super::coding_tests::{admitted, configured};
use super::tests::finish;
use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::AdapterConfiguration};

fn m(id: &str, revision: u64, sequence: u64) -> Mutation { Mutation { id: id.into(), revision, epoch: 1, sequence } }
fn ok(value: &serde_json::Value) { assert!(value.pointer("/receipt/result/Ok").is_some(), "{value}"); }

/// Publish the configured coding workflow, track `ov-7`, and start it in its private tree.
async fn started(runtime: &mut Runtime) {
    let definition = runtime.coding.clone().unwrap().definition().unwrap();
    started_with(runtime, definition).await;
}

async fn started_with(runtime: &mut Runtime, definition: farcooler_workflow::Definition) {
    let published = runtime.coding.clone().unwrap();
    let adapter = Some(Box::new(AdapterConfiguration::Coding(published)));
    let pin = farcooler_store::workflow_publication::configuration_pin(&definition, adapter.as_deref());
    ok(&runtime.wire_command("w", "owner", Action::Publish { reason:None, notifications: None, adapter, mutation: m("publish", 0, 1), expected_pin: None, definition }).unwrap());
    assert_eq!(runtime.track_tickets(&[("w".into(), "ov-7".into(), "todo".into())]).unwrap(), 1);
    let state = runtime.state("w").unwrap().unwrap(); let item = &state.items["ov-7"];
    ok(&runtime.wire_command("w", "orchestrator", Action::Start { mutation: m("start", state.revision, 2), item: "ov-7".into(),
        run: item.run.clone(), pin: item.pin.clone(), start_pin: pin, models: Default::default(), worktree: None, with: vec![] }).unwrap());
}

/// ov-1515: the command as a client sends it. A stale run and an unlisted model are refused; a failed ticket runs
/// again on the new model, in the tree it already has.
#[tokio::test]
async fn ov_1515_set_model_over_the_wire_runs_a_failed_ticket_again_on_the_new_model() {
    let (_dir, mut runtime) = configured(false, "prose").await;
    let mut definition = runtime.coding.clone().unwrap().definition().unwrap();
    definition.models.insert("build".into(), vec!["codex:sol".into(), "claude:sonnet".into()]);
    started_with(&mut runtime, definition).await;
    let state = finish(&mut runtime, "w").await;
    let item = &state.items["ov-7"];
    assert_eq!(item.phase, Phase::Failed, "the build committed nothing: {item:?}");
    let send = |runtime: &mut Runtime, id: &str, sequence: u64, run: Option<&str>, model: &str| {
        let state = runtime.state("w").unwrap().unwrap(); let item = &state.items["ov-7"];
        runtime.wire_command("w", "orchestrator", Action::SetModel { mutation: m(id, state.revision, sequence), item: "ov-7".into(),
            run: run.unwrap_or(&item.run).into(), pin: item.pin.clone(), model: model.into(), step: None }).unwrap()
    };
    let stale = send(&mut runtime, "stale", 3, Some("another-run"), "claude:sonnet");
    assert_eq!(stale.pointer("/receipt/result/Err").and_then(|e| e.as_str()), Some("Stale"), "only the run that was looked at");
    let unlisted = send(&mut runtime, "unlisted", 4, None, "claude:haiku");
    assert!(unlisted.pointer("/receipt/result/Err/ModelRefused").is_some(), "{unlisted}");
    ok(&send(&mut runtime, "move", 5, None, "claude:sonnet"));
    let binding = admitted(&runtime).await;
    assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Build));
    assert_eq!((binding.effect.model.as_deref(), binding.effect.model_chosen), (Some("claude:sonnet"), true));
    // The same tree, with what the first build left uncommitted still in it.
    let left = std::fs::read_to_string(runtime.tree(&binding).join("result.txt")).unwrap();
    assert!(left.starts_with("candidate iteration 0"), "{left}");
}

#[tokio::test]
async fn workflow_send_back_builds_again_in_the_same_tree_and_the_agent_is_told_why() {
    let (dir, mut runtime) = configured(false, "check-fail").await;
    started(&mut runtime).await;
    let state = finish(&mut runtime, "w").await;
    let item = &state.items["ov-7"];
    let view = runtime.wire_command("w", "orchestrator", Action::Get).unwrap();
    assert_eq!(view.pointer("/back_edge_budgets/ov-7/build/used"), Some(&serde_json::json!(0)));
    assert_eq!(view.pointer("/back_edge_budgets/ov-7/build/limit"), Some(&serde_json::json!(0)));
    assert_eq!(item.phase, Phase::Failed, "the check failed");
    let built = item.last_evidence.clone().unwrap().candidate;
    let reason = "The check fails: result.txt must say what changed. Don't 'fix' it with $(rm -rf ~); 修复它.";
    let stale = runtime.wire_command("w", "orchestrator", Action::SendBack { mutation: m("stale", state.revision, 3), item: "ov-7".into(),
        run: "another-run".into(), pin: item.pin.clone(), reason: reason.into() }).unwrap();
    assert_eq!(stale.pointer("/receipt/result/Err").and_then(|e| e.as_str()), Some("Stale"), "only the run that was looked at");
    let state = runtime.state("w").unwrap().unwrap(); let item = &state.items["ov-7"];
    ok(&runtime.wire_command("w", "orchestrator", Action::SendBack { mutation: m("back", state.revision, 4), item: "ov-7".into(),
        run: item.run.clone(), pin: item.pin.clone(), reason: reason.into() }).unwrap());
    let binding = admitted(&runtime).await;
    assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Build));
    assert_eq!(binding.effect.brief.as_deref(), Some(reason));
    // The same tree, with what the first build made still in it.
    assert_eq!(adapters::git(&runtime.tree(&binding), &["rev-parse", "HEAD"]).await.unwrap(), built);
    // A native agent is told why in its prompt, and a recovery rebuilds the same command.
    let settings = dir.path().join("existing-settings.json");
    std::fs::write(&settings, b"{\"hooks\":{}}").unwrap();
    let mut config = runtime.coding.clone().unwrap();
    config.harness = CodingHarness::Native { preset: "claude:opus".into(),
        settings: Some(LaunchFile { path: settings.canonicalize().unwrap(), digest: digest(&std::fs::read(&settings).unwrap()) }),
        project_hooks: None, codex_hooks: None, plugin_dir: None, prompt: "implement the selected task".into(),
        process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 5000 } };
    runtime.coding = Some(config);
    let command = runtime.coding_command(&binding).unwrap();
    let brief = Exec::briefed("implement the selected task", &binding.effect, binding.iteration);
    assert!(brief.contains("sent back to you") && brief.contains(reason), "{brief}");
    // The launch reads the brief from a file, never from its command line (ov-1512).
    let launch = command.argv.last().unwrap();
    assert!(launch.contains(".launch-brief") && !launch.contains("sent back to you"), "{launch}");
    let delivered = std::fs::read_to_string(runtime.root.join("receipts").join(format!("{}.launch-brief", digest(&binding.effect)))).unwrap();
    assert!(delivered.contains("This ticket was sent back to you.") && delivered.contains("result.txt must say what changed")
        && delivered.contains("修复它."), "the launch carries the brief: {delivered}");
    assert_eq!(runtime.coding_command(&binding).unwrap(), command);
    let item = &runtime.state("w").unwrap().unwrap().items["ov-7"];
    assert_eq!((item.sent_back.len(), item.sent_back[0].from.as_str(), item.sent_back[0].to.as_str()), (1, "check-0", "build"));
}

#[test]
fn workflow_send_back_brief_cuts_a_long_reason_on_a_character_and_names_an_adopted_branch() {
    let mut effect: Effect = serde_json::from_value(serde_json::json!({ "id": "e", "item": "ov-7", "run": "r", "epoch": 1, "fence": 1,
        "resource": "x", "definition_pin": "d", "policy_pin": "p", "candidate": null, "kind": { "Execute": "Build" },
        "operation": { "adapter_version": "a", "arguments": [], "environment": {} }, "created_ms": 0 })).unwrap();
    assert!(!Exec::briefed("go", &effect, 0).contains("sent back"), "nothing to say, nothing said");
    // One byte and then three a character, so the cut at 1,500 falls inside one unless it looks for the boundary.
    let long = format!("a{}", "修".repeat(MAX_REWORK_REASON_BYTES / 3 - 1));
    effect.brief = Some(long.clone());
    let brief = Exec::briefed("go", &effect, 0);
    let kept = brief.split("The reason it was sent back:\n\n").nth(1).unwrap().split('…').next().unwrap();
    assert!(kept.len() <= super::coding_execute::MAX_BRIEF_REASON_BYTES && long.starts_with(kept) && !kept.is_empty(), "{}", kept.len());
    assert!(brief.contains("cut short") && brief.contains("farcooler workflow get"));
    // The longest brief still fits in one launch command.
    assert!(crate::service::shell_quote(&brief.replace('修', "'")).len() < crate::service::MAX_INLINE_LAUNCH_BYTES);
    effect.tree = Some(RunTree { name: "n".into(), branch: "e-liang/earlier".into(), path: "/t".into(), base: "a".repeat(40), adopted: true });
    assert!(Exec::briefed("go", &effect, 0).contains("on the branch e-liang/earlier, which already has work on it"));
    // Every brief that asks for the branch on a base says rebase, not merge (ov-2010).
    assert!(Exec::briefed("go", &effect, 0).contains(farcooler_workflow::REBASE_NOT_MERGE));
    // A run a new publication restarted keeps its branch under a newer base, and is told to bring it there (ov-1872).
    let onto = "bring the branch onto $FARCOOLER_BASE";
    effect.reuse_checkout = true;
    assert_eq!(Exec::briefed("go", &effect, 0).matches(onto).count(), 1, "an adopted branch is told once");
    effect.tree = None;
    let restarted = Exec::briefed("go", &effect, 0);
    assert!(restarted.contains(&format!("Rebase to {onto}")) && restarted.contains(farcooler_workflow::REBASE_NOT_MERGE)
        && !restarted.to_lowercase().contains("merge or rebase"), "{restarted}");
    effect.reuse_checkout = false;
    assert!(!Exec::briefed("go", &effect, 0).contains(onto));
    // One run on several tickets names them all (ov-970).
    effect.with = vec!["ov-8".into(), "ov-9".into()];
    assert!(Exec::briefed("go", &effect, 0).starts_with("You are working on tickets ov-7, ov-8 and ov-9, together, in this one worktree and branch."));
}

/// A build a later step turned back starts as a fresh agent (ov-1071): it's told it's a fix round and where the review's
/// reasons are. A send-back already says why, so it isn't told twice.
#[test]
fn a_fix_round_is_told_it_is_one_and_where_the_reasons_are() {
    let mut effect: Effect = serde_json::from_value(serde_json::json!({ "id": "e", "item": "ov-7", "run": "r", "epoch": 1, "fence": 1,
        "resource": "x", "definition_pin": "d", "policy_pin": "p", "candidate": null, "kind": { "Execute": "Build" },
        "operation": { "adapter_version": "a", "arguments": [], "environment": {} }, "created_ms": 0 })).unwrap();
    assert!(!Exec::briefed("go", &effect, 0).contains("fix round"), "a first build is no fix round");
    let round = Exec::briefed("go", &effect, 2);
    assert!(round.contains("This is fix round 2.") && round.contains("fresh agent") && round.contains("`farcooler task show ov-7`"), "{round}");
    assert!(round.ends_with("\n\ngo"), "the workflow's prompt still closes it: {round}");
    effect.brief = Some("the copy is wrong".into());
    let sent = Exec::briefed("go", &effect, 2);
    assert!(sent.contains("sent back to you") && !sent.contains("fix round"), "{sent}");
}

/// A build left Uncertain is sent back once its agent has ended, never before (ov-1090): ov-1076's and ov-1084's
/// builds sat there with their edits uncommitted, and neither retry nor send-back would take them.
#[tokio::test]
async fn workflow_send_back_recovers_an_uncertain_build_once_its_process_has_ended() {
    let (_dir, mut runtime) = configured(false, "prose").await;
    started(&mut runtime).await;
    runtime.pump(2).await.unwrap(); // provision
    let binding = admitted(&runtime).await;
    assert_eq!(binding.effect.kind, EffectKind::Execute(StageKind::Build));
    // The daemon went away with the build admitted: nothing says it ended.
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(3).await.unwrap();
    let send_back = |runtime: &Runtime, id: &str, sequence: u64| {
        let state = runtime.state("w").unwrap().unwrap(); let item = &state.items["ov-7"];
        runtime.wire_command("w", "orchestrator", Action::SendBack { mutation: m(id, state.revision, sequence), item: "ov-7".into(),
            run: item.run.clone(), pin: item.pin.clone(), reason: "Your turn ended before you committed. Carry on from the worktree.".into() }).unwrap()
    };
    assert_eq!(runtime.state("w").unwrap().unwrap().items["ov-7"].phase, Phase::Uncertain);
    let early = send_back(&runtime, "early", 3);
    assert_eq!(early.pointer("/receipt/result/Err").and_then(|e| e.as_str()), Some("Phase"), "its agent may still be at work: {early}");
    // The build's process ends, leaving its edits uncommitted, as ov-1076's did.
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    runtime.execute_coding("w", &binding, cancelled).await.unwrap();
    ok(&send_back(&runtime, "back", 4));
    let rebuilt = admitted(&runtime).await;
    assert_eq!(rebuilt.effect.kind, EffectKind::Execute(StageKind::Build));
    assert_ne!(rebuilt.effect.id, binding.effect.id);
    assert_eq!(rebuilt.effect.brief.as_deref(), Some("Your turn ended before you committed. Carry on from the worktree."));
    assert_eq!(std::fs::read_to_string(runtime.tree(&rebuilt).join("result.txt")).unwrap().split(" run ").next(),
        Some("candidate iteration 0"), "the edits are still in the tree");
}
