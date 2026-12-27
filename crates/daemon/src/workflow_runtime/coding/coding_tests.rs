use super::*;
use super::tests::{enqueue, finish};
pub(in crate::workflow_runtime) use super::template_repo::table;
use super::template_repo::{fast_checks, seed, template, copy_tree};
use super::coding_config::{coding_config, ADAPTER_PY};

pub(in crate::workflow_runtime) fn main_workflow_draft() -> (Definition, CodingConfig) {
    let bundle: serde_json::Value = serde_json::from_str(include_str!("../fixtures/workflow-main-draft.json")).unwrap();
    (serde_json::from_value(bundle["definition"].clone()).unwrap(),
        serde_json::from_value(bundle["adapter"]["config"].clone()).unwrap())
}

/// Stops git from starting `git maintenance run --auto --detach` after a commit, a fetch or a push into `repo`. The
/// detached child can lock `objects/` while the test removes its folder, which then stays in TMPDIR (ov-1529). It is
/// the repository's own config because git drops `GIT_CONFIG_COUNT` for the receiving side of a local push, and the
/// fixtures run their adapters with a cleared environment.
pub(in crate::workflow_runtime) async fn no_background_git(repo: &Path) {
    for (key, value) in [("maintenance.auto", "false"), ("gc.auto", "0"), ("receive.autogc", "false")] {
        adapters::git(repo, &["config", key, value]).await.unwrap();
    }
}

/// Modes whose rows test the owned process itself (`effect_runner::owned`): its deadline, its kill on cancel, the
/// tail of its output, a restart that finds it still running, and a receipt it leaves as a FIFO. These run
/// `adapter.py` as a process; every other mode runs the same stages in-process (`scripted_adapter`, ov-1860).
pub(in crate::workflow_runtime) const PROCESS_MODES: &[&str] = &["build-timeout", "cancel", "build-crash", "build-wide", "build-restart",
    "review-restart", "review-fifo", "ci-fifo"];

/// A configured runtime on the template repository. Its stages run the scripted adapter in-process, unless `mode`
/// is one of `PROCESS_MODES`.
pub(in crate::workflow_runtime) async fn configured(review: bool, mode: &str) -> (tempfile::TempDir, Runtime) {
    configured_as(review, mode, PROCESS_MODES.contains(&mode)).await
}

/// A configured runtime whose stages run `adapter.py` as owned processes, for a row that tests the process.
pub(in crate::workflow_runtime) async fn configured_process(review: bool, mode: &str) -> (tempfile::TempDir, Runtime) {
    configured_as(review, mode, true).await
}

async fn configured_as(review: bool, mode: &str, process: bool) -> (tempfile::TempDir, Runtime) {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("selected");
    copy_tree(template(seed(mode)).await, &repo);
    let fast_checks = (mode == "fast-checks").then(fast_checks);
    let base = adapters::git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
    let argv = |stage: &str| -> Vec<String> {
        if process {
            vec!["/usr/bin/python3".into(), dir.path().join("adapter.py").to_string_lossy().into_owned(), stage.into()]
        } else {
            // The same shape as python3's: the stage is argv[2], so a test that edits argv edits the same slots.
            vec![super::scripted_adapter::executable(dir.path()).to_string_lossy().into_owned(), "adapter".into(), stage.into()]
        }
    };
    if process { std::fs::write(dir.path().join("adapter.py"), ADAPTER_PY).unwrap(); }
    else { super::scripted_adapter::Adapter::install(dir.path()); }
    let mut config = coding_config(dir.path(), &repo, base, mode, review, &argv);
    if process {
        // A real process, in a real view, can take more than the fixture's 5 seconds on a busy machine (ov-2140).
        if let CodingHarness::Command(build) = &mut config.harness { build.timeout_ms = 30_000; }
        for check in &mut config.checks { check.timeout_ms = 30_000; }
        if let Some(reviewer) = &mut config.reviewer { reviewer.command.timeout_ms = 30_000; }
    }
    if let CodingHarness::Command(build) = &mut config.harness {
        if mode == "build-timeout" { build.timeout_ms = 150; }
        if mode == "sweep-barrier" { build.timeout_ms = 30_000; }
    }
    if let Some(reviewer) = config.reviewer.as_mut().filter(|_| mode == "review-restart") {
        reviewer.command.environment.insert("STARTED".into(), dir.path().join("review-started").to_string_lossy().into_owned());
    }
    if let Some(checks) = fast_checks { config.checks = checks; }
    let runtime = Runtime::create_configured(&dir.path().join("runtime"), config).await.unwrap();
    (dir, runtime)
}

#[tokio::test]
async fn review_limit_keeps_the_finding_refuses_a_retry_and_rescopes_engine_work() {
    check_review_limit_rescope(Reviewer::Dispatch, false).await;
}

#[tokio::test]
async fn review_limit_keeps_the_finding_refuses_a_retry_and_rescopes_adopted_work() {
    check_review_limit_rescope(Reviewer::Dispatch, true).await;
}

#[tokio::test]
async fn review_limit_keeps_the_persons_finding_refuses_a_retry_and_rescopes_engine_work() {
    check_review_limit_rescope(Reviewer::Person("owner".into()), false).await;
}

#[tokio::test]
async fn review_limit_keeps_the_orchestrators_finding_refuses_a_retry_and_rescopes_adopted_work() {
    check_review_limit_rescope(Reviewer::Orchestrator("orchestrator".into()), true).await;
}

async fn check_review_limit_rescope(reviewer: Reviewer, adopted: bool) {
    use farcooler_protocol::workflow_commands::{Action, Mutation};
    use farcooler_store::models::{Actor, NoteKind};

    // One send-back at the gate: its second rejection reaches the limit, which stops it for a re-scope (ov-2029). A
    // retry is refused there; a rescope restarts it.
    const LIMIT: u8 = 1;

    /// Reject the reviews `rounds` numbers, in a row; a dispatch reviewer rejects on its own until the run stops.
    async fn reject(runtime: &mut Runtime, workspace: &str, key: &str, principal: Option<&str>, rounds: std::ops::Range<u8>) -> State {
        let Some(principal) = principal else {
            return finish(runtime, workspace).await;
        };
        let last = rounds.end - 1;
        for round in rounds.clone() {
            let start = 2 + i64::from(round) * 10;
            for now in start..start + 10 {
                runtime.pump(now).await.unwrap();
                if runtime.state(workspace).unwrap().unwrap().items[key].phase == Phase::WaitingReview {
                    break;
                }
            }
            let state = runtime.state(workspace).unwrap().unwrap();
            let item = &state.items[key];
            assert_eq!(item.phase, Phase::WaitingReview, "{:?}", item.failed_reason());
            assert_eq!(item.iteration, round - rounds.start);
            let rejection = Action::Review {
                mutation: Mutation {
                    id: format!("reject-{}-{round}", item.run),
                    revision: state.revision,
                    epoch: state.epoch,
                    sequence: state.revision + 1,
                },
                item: key.into(),
                run: item.run.clone(),
                pin: item.pin.clone(),
                evidence: item.last_evidence.clone().unwrap(),
                passed: false,
                reason: Some(format!("Finding at review round {round}")),
            };
            let reply = runtime.wire_command(workspace, principal, rejection.clone()).unwrap();
            assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
            if round == last {
                assert_eq!(runtime.wire_command(workspace, principal, rejection).unwrap(), reply);
            }
        }
        runtime.state(workspace).unwrap().unwrap()
    }

    let (dir, mut runtime) = configured(true, "review-limit").await;
    let host = Uuid::now_v7();
    let repo = runtime.repository();
    let root = runtime.store.create_repository_root(host, repo.to_str().unwrap(), 0).unwrap();
    let repository = runtime.store.create_repository(host, root.id, "Review limit", repo.join(".git").to_str().unwrap(), "").unwrap();
    let board = runtime.store.ensure_main_workspace(repository.id).unwrap();
    let workspace = board.id.to_string();
    let card = runtime.store.create_task(board.id, "Fix the review finding", Actor::User).unwrap();
    let key = &card.key;
    let mut definition = runtime.configured_definition().unwrap();
    definition.schema = 2;
    definition.max_reworks = 0;
    definition.rework_target = None;
    let build = definition.stages[1].id.clone();
    let gate = definition.stages.iter_mut().find(|s| matches!(s.kind, StageKind::Review(_))).unwrap();
    gate.routes.insert("rejected".into(), Target::Step(build));
    gate.limit = LIMIT;
    let principal = match &reviewer {
        Reviewer::Person(principal) => {
            gate.operation.arguments[1] = format!("person:{principal}");
            Some(principal.as_str())
        }
        Reviewer::Orchestrator(principal) => {
            gate.operation.arguments[1] = format!("orchestrator:{principal}");
            Some(principal.as_str())
        }
        _ => None,
    };
    gate.kind = StageKind::Review(reviewer.clone());
    let gate = gate.id.clone();

    if adopted {
        let base = runtime.base.clone();
        let mut tree = rerun_tree(dir.path(), "adopted-work", &base);
        tree.adopted = true;
        adapters::git(&repo, &["branch", &tree.branch, &base]).await.unwrap();
        runtime.host = Some(WorktreeHost { dir: dir.path().join("trees"), install_id: "test".into(), locks: Default::default() });
        let resource = Exec::item_resource(&workspace, key);
        let tracker = Definition::ticket();
        rerun_command(&runtime, &workspace, Command::Enqueue {
            item: key.clone(), initial_candidate: Some(tracker.pin()), definition: tracker,
            policy_pin: "policy/v1".into(), resource: resource.clone(), dependencies: BTreeSet::new(),
        });
        rerun_command(&runtime, &workspace, Command::Start { never_land: false,
            item: key.clone(), definition, tree: Some(Box::new(tree)), resource,
            policy_pin: "policy/v1".into(), initial_candidate: None, dependencies: BTreeSet::new(),
            models: Default::default(), with: vec![], start_load: None,
        });
    } else {
        enqueue(&mut runtime, &workspace, key, definition);
    }

    let failed = reject(&mut runtime, &workspace, key, principal, 0..LIMIT + 1).await;
    let item = &failed.items[key];
    assert_eq!(item.phase, Phase::Failed);
    assert_eq!(item.back_edges[&gate], LIMIT);
    let get = runtime.wire_command(&workspace, "owner", Action::Get).unwrap();
    let reason = get["state"]["items"][key]["reason"].as_str().unwrap();
    assert!(reason.starts_with(&format!("{gate}:")) && reason.contains("send-back limit of 1"), "{reason}");
    assert_eq!(item.failed_reason().as_deref(), Some(reason));
    assert!(item.failure.is_some(), "{item:?}");
    let notes = runtime.store.notes_for(card.id, Some(NoteKind::Finding)).unwrap();
    // Every rejection's finding is on the ticket, a person's as a dispatch reviewer's: each is a review round.
    assert_eq!(notes.len(), 2, "{notes:?}");
    let finding = "Finding at review round 1";
    assert!(notes.iter().any(|note| note.body == finding && note.extra["run"] == item.run
        && (principal.is_none() || note.extra["receipt"] == item.last_evidence.as_ref().unwrap().receipt)), "{notes:?}");
    // The limit stops it for a re-scope (ov-2029), its line naming the open item, as the third round would.
    let open = notes.last().unwrap().body.clone();
    assert!(reason.starts_with(&format!("{gate}: Waiting for a re-scope:")) && reason.contains(&format!("Open items: (1) {open}.")), "{reason}");
    assert!(item.rescope_wait().is_some() && item.rescope_due(), "{item:?}");
    let decisions = runtime.store.notes_for(card.id, Some(NoteKind::Decision)).unwrap();
    assert!(decisions.iter().any(|note| note.body.starts_with(farcooler_workflow::RESCOPE_WAIT)
        && note.body.contains("send-back limit of 1")), "{decisions:?}");
    // The card asks the owner with the only verbs that restart it, not a retry it would refuse.
    let asked = runtime.store.notes_for(card.id, Some(NoteKind::Question)).unwrap();
    let asked = asked.last().expect("the stop asks on the card");
    assert!(asked.body.contains(farcooler_workflow::RESCOPE_WAIT) && asked.body.contains(&open), "{}", asked.body);
    assert_eq!(asked.extra["options"], serde_json::json!(["Re-scope", "Split", "Decline"]), "{:?}", asked.extra);

    let outbox = || runtime.store.workflow_outbox(&workspace).unwrap();
    let effects = outbox();
    assert!(effects.iter().all(|stored| !stored.active));
    let last_effect = effects.into_iter().rfind(|stored| &stored.effect.item == key).unwrap().effect;
    let checkout = runtime.effect_tree(&workspace, &last_effect);
    let head = adapters::git(&checkout, &["rev-parse", "HEAD"]).await.unwrap();
    assert_eq!(item.candidate.as_deref(), Some(head.as_str()));

    // A plain retry would send it round the same loop again (ov-1760's, after its design limit): refused, with the way
    // out, and nothing changes.
    let mutation = |id: &str, state: &State| Mutation { id: id.into(), revision: state.revision, epoch: state.epoch, sequence: state.revision + 1 };
    let again = runtime.wire_command(&workspace, "owner", Action::Retry { mutation: mutation("retry-review-limit", &failed),
        item: key.clone(), run: item.run.clone(), pin: item.pin.clone() }).unwrap();
    assert_eq!(again.pointer("/receipt/result/Err/TicketControl").and_then(|w| w.as_str()),
        Some(farcooler_workflow::RESCOPE_NOT_RETRY), "{again}");
    let state = runtime.state(&workspace).unwrap().unwrap();
    assert_eq!((&state.items[key].run, &state.items[key].phase), (&item.run, &Phase::Failed));

    // A rescope the engine refuses, here for its source sequence, leaves the ticket's card as it was.
    let before = runtime.store.get_task(card.id).unwrap().acceptance;
    let notes = runtime.store.notes_for(card.id, None).unwrap().len();
    let invalid = Mutation { sequence: 0, ..mutation("rescope-refused", &state) };
    let refused = runtime.wire_command(&workspace, "owner", Action::Rescope { mutation: invalid,
        item: key.clone(), run: item.run.clone(), pin: item.pin.clone(), split: true }).unwrap();
    assert_eq!(refused.pointer("/receipt/result/Err"), Some(&serde_json::json!("Invalid")), "{refused}");
    assert_eq!(runtime.store.get_task(card.id).unwrap().acceptance, before);
    assert_eq!(runtime.store.notes_for(card.id, None).unwrap().len(), notes);

    // The rescope restarts its build in the same tree, with a fresh agent told the open item, now in the ticket's
    // acceptance, and its rounds from none.
    let rescope = runtime.wire_command(&workspace, "owner", Action::Rescope { mutation: mutation("rescope", &state),
        item: key.clone(), run: item.run.clone(), pin: item.pin.clone(), split: false }).unwrap();
    assert!(rescope.pointer("/receipt/result/Ok").is_some(), "{rescope}");
    let acceptance = runtime.store.get_task(card.id).unwrap().acceptance;
    assert!(acceptance.iter().any(|line| line.text == open && !line.met), "{acceptance:?}");
    let state = runtime.state(&workspace).unwrap().unwrap();
    let restarted = &state.items[key];
    assert_eq!(restarted.review_rounds, 0);
    assert!(!restarted.back_edges.contains_key(&gate));
    let effect = outbox().into_iter().find(|stored| stored.active).unwrap().effect;
    assert_eq!(effect.kind, EffectKind::Execute(StageKind::Build));
    assert_eq!(runtime.effect_tree(&workspace, &effect), checkout);
    let brief = Exec::briefed("", &effect, restarted.iteration);
    assert!(brief.contains("fresh agent") && brief.contains(&format!("- {open}")), "{brief}");
}

/// A person's review with no route back to a build is sent back by hand. Its third rejection waits for a re-scope, and
/// the rescope is taken (ov-2029). A person's "no" there leaves no open items, so a split, which would empty the
/// ticket's acceptance, is refused with the card as it was.
#[tokio::test]
async fn a_review_with_no_route_back_is_rescoped_and_a_split_with_no_open_items_keeps_the_acceptance() {
    use farcooler_protocol::workflow_commands::{Action, Mutation};
    use farcooler_store::models::{AcceptanceItem, Actor, TaskUpdate};

    let (_dir, mut runtime) = configured(true, "no-route").await;
    let host = Uuid::now_v7();
    let repo = runtime.repository();
    let root = runtime.store.create_repository_root(host, repo.to_str().unwrap(), 0).unwrap();
    let repository = runtime.store.create_repository(host, root.id, "No route", repo.join(".git").to_str().unwrap(), "").unwrap();
    let board = runtime.store.ensure_main_workspace(repository.id).unwrap();
    let workspace = board.id.to_string();
    let card = runtime.store.create_task(board.id, "Sent back by hand", Actor::User).unwrap();
    let line = AcceptanceItem { id: Uuid::now_v7(), text: "The line it had".into(), met: false };
    runtime.store.update_task(card.id, card.resource_version, &TaskUpdate { title: card.title.clone(), intent: card.intent.clone(),
        acceptance: vec![line.clone()], constraints: vec![], labels: vec![], worktree_id: None }).unwrap();
    let key = &card.key;
    let mut definition = runtime.configured_definition().unwrap();
    definition.schema = 2;
    definition.max_reworks = 0;
    definition.rework_target = None;
    let gate = definition.stages.iter_mut().find(|s| matches!(s.kind, StageKind::Review(_))).unwrap();
    gate.operation.arguments[1] = "person:owner".into();
    gate.kind = StageKind::Review(Reviewer::Person("owner".into()));
    enqueue(&mut runtime, &workspace, key, definition);

    let mutation = |id: String, state: &State| Mutation { id, revision: state.revision, epoch: state.epoch, sequence: state.revision + 1 };
    for round in 1..=3 {
        for now in round * 10..round * 10 + 10 {
            runtime.pump(now).await.unwrap();
            if runtime.state(&workspace).unwrap().unwrap().items[key].phase == Phase::WaitingReview { break; }
        }
        let state = runtime.state(&workspace).unwrap().unwrap();
        let item = &state.items[key];
        let reply = runtime.wire_command(&workspace, "owner", Action::Review { mutation: mutation(format!("reject-{round}"), &state),
            item: key.clone(), run: item.run.clone(), pin: item.pin.clone(), evidence: item.last_evidence.clone().unwrap(),
            passed: false, reason: None }).unwrap();
        assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
        if round == 3 { break; }
        let state = runtime.state(&workspace).unwrap().unwrap();
        let item = &state.items[key];
        let reply = runtime.wire_command(&workspace, "owner", Action::SendBack { mutation: mutation(format!("back-{round}"), &state),
            item: key.clone(), run: item.run.clone(), pin: item.pin.clone(), reason: "Once more.".into() }).unwrap();
        assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    }

    let state = runtime.state(&workspace).unwrap().unwrap();
    let item = &state.items[key];
    assert!(item.rescope_due() && item.open_items().is_empty(), "{item:?}");
    let rescope = |id: &str, split| runtime.wire_command(&workspace, "owner", Action::Rescope { mutation: mutation(id.into(), &state),
        item: key.clone(), run: item.run.clone(), pin: item.pin.clone(), split }).unwrap();
    let split = rescope("split", true);
    assert!(split.pointer("/receipt/result/Err/TicketControl").and_then(|w| w.as_str()).is_some_and(|w| w.contains("no open items")), "{split}");
    assert_eq!(runtime.store.get_task(card.id).unwrap().acceptance, std::slice::from_ref(&line));

    let rebrief = rescope("rebrief", false);
    assert!(rebrief.pointer("/receipt/result/Ok").is_some(), "{rebrief}");
    assert_eq!(runtime.store.get_task(card.id).unwrap().acceptance, [line]);
    let restarted = runtime.state(&workspace).unwrap().unwrap().items[key].clone();
    let step = &restarted.definition.stages[restarted.stage];
    assert_eq!((&step.kind, restarted.review_rounds), (&StageKind::Build, 0));
}

#[tokio::test]
async fn workflow_coding_fast_checks_return_forbidden_daemon_edge_before_review() {
    let (_dir, mut runtime) = configured(true, "fast-checks").await;
    let mut definition = runtime.configured_definition().unwrap();
    definition.schema = 2;
    definition.max_reworks = 0;
    definition.rework_target = None;
    let (draft, _) = main_workflow_draft();
    for (test, published) in definition.stages[2..4].iter_mut().zip(&draft.stages[2..4]) {
        test.id = published.id.clone();
        test.routes = published.routes.clone();
        test.limit = published.limit;
        test.max_attempts = published.max_attempts;
    }
    enqueue(&mut runtime, "w", "one", definition);
    for now in 2..=4 { runtime.pump(now).await.unwrap(); }

    let effects = runtime.store.workflow_outbox("w").unwrap();
    assert!(!effects.iter().any(|s| matches!(s.effect.kind, EffectKind::Execute(StageKind::Review(_)))));
    let rebuild = effects.iter().find(|s| s.active && matches!(s.effect.kind, EffectKind::Execute(StageKind::Build)))
        .expect("the failed check returned the work to the builder");
    let brief = Exec::briefed("", &rebuild.effect, 1);
    assert!(brief.contains("scripts/daemon-layers.py") && brief.contains("forbidden edge: engine may not use composition")
        && brief.contains("crates/daemon/src/workflow_runtime.rs"), "{brief}");

    assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Done);
    let effects = runtime.store.workflow_outbox("w").unwrap();
    let stages: Vec<_> = effects.into_iter().map(|s| s.effect.kind).collect();
    assert_eq!(stages[2..7], [StageKind::Check, StageKind::Build, StageKind::Check, StageKind::Check, StageKind::Review(Reviewer::Dispatch)]
        .map(EffectKind::Execute));
}

#[tokio::test]
async fn workflow_coding_real_git_commands_rework_multiple_checks_and_repeated_base() {
    let (_dir, mut runtime) = configured(true, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition.clone());
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Done);
    assert_eq!(state.items["one"].iteration, 1);
    let first = state.items["one"].candidate.clone().unwrap();
    assert_eq!(adapters::git(&runtime.repository(), &["rev-parse", runtime.landing_ref()]).await.unwrap(), first);
    enqueue(&mut runtime, "w", "two", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["two"].phase, Phase::Done);
    let provision = runtime.store.workflow_outbox("w").unwrap().into_iter()
        .find(|s| s.effect.item == "two" && matches!(s.effect.kind, EffectKind::Execute(StageKind::Provision))).unwrap();
    assert_eq!(runtime.item_base("w", &provision.effect).unwrap(), first);
    assert_ne!(state.items["two"].candidate, Some(first));
    let pin = runtime.coding.as_ref().unwrap().pin();
    assert!(runtime.store.workflow_outbox("w").unwrap().iter().all(|s| s.effect.operation.arguments[0] == pin));
}

/// A stage that exits 0 without a real result is Uncertain, and stays so; one that says it failed is Failed. A build
/// that says it's done and commits nothing has answered: no candidate, so Failed (ov-1090).
#[test]
fn workflow_coding_exit_prose_dirty_checks_and_ci_provenance_are_not_success() {
    let rows = [("prose", Phase::Failed), ("mutate", Phase::Uncertain), ("ci-wrong", Phase::Uncertain),
        ("ci-missing", Phase::Uncertain), ("check-fail", Phase::Failed), ("ci-fail", Phase::Failed)];
    table(rows.map(|(mode, phase)| (mode.to_owned(), (mode, phase))), |(mode, phase)| async move {
        let (_dir, mut runtime) = configured(false, mode).await;
        let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
        if phase == Phase::Failed {
            assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Failed);
            return;
        }
        for time in 2..15 { runtime.pump(time).await.unwrap(); }
        let state = runtime.state("w").unwrap().unwrap();
        assert_eq!(state.items["one"].phase, Phase::Uncertain, "{state:?}");
        let before = state.clone();
        assert_eq!(runtime.pump(100).await.unwrap(), 0);
        assert_eq!(runtime.state("w").unwrap().unwrap(), before);
    });
}

pub(in crate::workflow_runtime) async fn admitted(runtime: &Runtime) -> Binding {
    admitted_in(runtime, "w").await
}

pub(in crate::workflow_runtime) async fn admitted_in(runtime: &Runtime, workspace: &str) -> Binding {
    let state = runtime.state(workspace).unwrap().unwrap();
    let stored = runtime.store.workflow_outbox(workspace).unwrap().into_iter().find(|s| s.active).unwrap();
    let claim = runtime.store.workflow_claim_effect(workspace, &stored.effect.id, "crash-test", state.revision, state.epoch, 10, 100).unwrap().unwrap();
    let base = runtime.pin_base(workspace, &stored.effect).await.unwrap();
    runtime.prepare_provision_lock(&stored.effect).unwrap();
    runtime.prepare_push_lock(&stored.effect).unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, 10).unwrap());
    Binding::new(workspace, &stored.effect, claim.resource_generation, state.items[&stored.effect.item].iteration, &base)
}

/// A crash after a stage settled outside, before its journal: the restart reconciles the fact and never runs the
/// stage again. A row per stage, and the review stage's.
#[test]
fn workflow_coding_crash_each_stage_reconciles_facts_without_reexecution() {
    let rows = [(0, false), (1, false), (2, false), (3, false), (4, false), (5, false), (4, true)];
    table(rows.map(|(index, review)| (format!("stage {index}{}", if review { " with review" } else { "" }), (index, review))),
        |(index, review): (i64, bool)| async move {
        let (_dir, mut runtime) = configured(review, "pass").await;
        let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
        for time in 0..index { runtime.pump(time + 2).await.unwrap(); }
        let binding = admitted(&runtime).await;
        let (_cancel, cancelled) = tokio::sync::watch::channel(false);
        let outcome = runtime.execute_coding("w", &binding, cancelled).await.unwrap();
        let root = runtime.root.clone();
        let log = runtime.root.join("receipts").join(format!("{}.output", digest(&binding.effect)));
        let before = std::fs::read(&log).ok();
        // Crash after external settlement, before durable journal/Observe.
        drop(runtime);
        let mut runtime = Runtime::open(&root).unwrap();
        runtime.pump(200).await.unwrap();
        assert_eq!(std::fs::read(&log).ok(), before);
        let state = runtime.state("w").unwrap().unwrap();
        assert_ne!(state.items["one"].phase, Phase::Uncertain, "{outcome:?}");
    });
}

#[tokio::test]
async fn workflow_coding_admitted_unknown_never_launches_and_cancel_stays_uncertain() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap(); // provision
    let binding = admitted(&runtime).await;
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(200).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    assert!(!runtime.root.join("receipts").join(format!("{}.output", digest(&binding.effect))).exists());
    let state = runtime.state("w").unwrap().unwrap();
    runtime.submit_now(&runtime.controller(), Request { id: "cancel".into(), workspace: "w".into(), expected_revision: state.revision,
        sequence: 2, command: Command::Cancel { item: "one".into() , reason: None } }, 201).unwrap();
    runtime.pump(202).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
}

#[tokio::test]
async fn workflow_coding_cancel_running_owned_process_settles_original_then_stop() {
    let (dir, mut runtime) = configured(false, "cancel").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let controller = runtime.controller(); let handle = runtime.command_handle(&controller).unwrap();
    let started = dir.path().join("started");
    let (shutdown, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move { runtime.run(receiver).await.unwrap(); runtime });
    assert!(super::wait_until(tokio::time::Instant::now() + Duration::from_secs(60),
        Duration::from_millis(10), || started.exists()).await, "process never started");
    let state = handle.state("w").await.unwrap().unwrap();
    let result = handle.submit(&controller, Request { id: "cancel".into(), workspace: "w".into(),
        expected_revision: state.revision, sequence: 2, command: Command::Cancel { item: "one".into() , reason: None } }, 200).await.unwrap();
    assert!(result.result.is_ok());
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if handle.state("w").await.unwrap().unwrap().items["one"].phase == Phase::Cancelled { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    let pid: i32 = std::fs::read_to_string(started).unwrap().parse().unwrap();
    assert_ne!(unsafe { libc::kill(pid, 0) }, 0);
    shutdown.send(true).unwrap(); let runtime = task.await.unwrap();
    let outbox = runtime.store.workflow_outbox("w").unwrap();
    let build = outbox.iter().find(|s| matches!(s.effect.kind, EffectKind::Execute(StageKind::Build))).unwrap();
    let journal = runtime.read_journal(&Binding::new("w", &build.effect, build.resource_generation.unwrap(), 0,
        &runtime.item_base("w", &build.effect).unwrap())).unwrap().unwrap();
    assert_eq!(journal.outcome, Outcome::SafeFailure);
}

#[tokio::test]
async fn workflow_coding_pins_policy_and_rejects_wrong_config_and_duplicate_writer() {
    let (dir, runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    let mut approved = definition.clone();
    approved.stages[1].progression = Progression::AwaitApproval { principal: "owner".into() };
    assert!(runtime.validate_definition(&approved).is_ok());
    let mut changed = definition; changed.stages[2].operation.arguments[0] = "foreign".into();
    assert!(runtime.validate_definition(&changed).is_err());
    assert!(runtime.validate_definition(&coding_definition(false)).is_err());
    assert!(Runtime::create_configured(&dir.path().join("other"), runtime.coding.clone().unwrap()).await.is_err());
}

#[tokio::test]
async fn workflow_coding_pending_ci_wakes_from_explicit_observation_without_relaunch() {
    let (_dir, mut runtime) = configured(false, "ci-pending").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    for time in 2..15 { runtime.pump(time).await.unwrap(); }
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    let stored = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.active).unwrap();
    let path = runtime.root.join("receipts").join(format!("{}.provider.json", digest(&stored.effect)));
    let mut raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    raw["run"]["status"] = "completed".into(); std::fs::write(path, serde_json::to_vec(&raw).unwrap()).unwrap();
    let controller = runtime.controller(); let handle = runtime.command_handle(&controller).unwrap();
    let (stop, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move { runtime.run(receiver).await.unwrap(); runtime });
    handle.reconcile().await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if handle.state("w").await.unwrap().unwrap().items["one"].phase == Phase::Done { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    stop.send(true).unwrap(); task.await.unwrap();
}

#[tokio::test]
async fn workflow_coding_foreign_provider_binding_cannot_settle_success() {
    for (review, mode) in [(false, "ci-foreign"), (true, "review-foreign")] {
        let (_dir, mut runtime) = configured(review, mode).await;
        let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
        for time in 2..18 { runtime.pump(time).await.unwrap(); }
        assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain, "{mode}");
    }
}

#[tokio::test]
async fn workflow_coding_landing_cas_refuses_changed_base_and_retains_uncertainty() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    for time in 2..6 { runtime.pump(time).await.unwrap(); }
    let tree = runtime.item_tree("w", "one");
    let candidate = adapters::git(&tree, &["rev-parse", "HEAD"]).await.unwrap();
    // An unrelated actor has already moved the target; no CAS acceptance belongs
    // to this operation, even when the current target happens to equal candidate.
    adapters::git(&runtime.repository(), &["update-ref", runtime.landing_ref(), &candidate]).await.unwrap();
    runtime.pump(6).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    assert_eq!(runtime.pump(7).await.unwrap(), 0);
}

#[tokio::test]
async fn workflow_coding_approval_is_exact_and_configuration_cannot_change_admitted_work() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let mut definition = runtime.configured_definition().unwrap();
    definition.stages[4].progression = Progression::AwaitApproval { principal: "owner".into() };
    enqueue(&mut runtime, "w", "one", definition);
    for time in 2..8 { runtime.pump(time).await.unwrap(); }
    let state = runtime.state("w").unwrap().unwrap(); let item = &state.items["one"];
    assert_eq!(item.phase, Phase::WaitingApproval);
    let session = runtime.decision_session(&runtime.controller(), "owner").unwrap();
    let request = Request { id: "approve".into(), workspace: "w".into(), expected_revision: state.revision,
        sequence: 1, command: Command::Approve { item: "one".into(), run: item.run.clone(), pin: item.pin.clone(), candidate: item.candidate.clone() } };
    assert!(runtime.decide(&session, request, 100).unwrap().result.is_ok());
    assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Done);
    let mut config = runtime.coding.clone().unwrap(); config.checks[0].argv.push("changed".into());
    let root = runtime.root.clone(); drop(runtime);
    std::fs::write(root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
    let runtime = Runtime::open(&root).unwrap();
    assert!(runtime.validate_definition(&state.items["one"].definition).is_err());
}

#[tokio::test]
async fn workflow_coding_native_launch_pins_existing_hooks_without_installing_or_launching() {
    let (dir, mut runtime) = configured(false, "pass").await;
    let settings = dir.path().join("existing-settings.json");
    std::fs::write(&settings, b"{\"hooks\":{}}").unwrap();
    let mut config = runtime.coding.clone().unwrap();
    config.harness = CodingHarness::Native { preset: "claude:opus".into(),
        settings: Some(LaunchFile { path: settings.canonicalize().unwrap(), digest: digest(&std::fs::read(&settings).unwrap()) }),
        project_hooks: None, codex_hooks: None, plugin_dir: None, prompt: "implement the selected task".into(),
        process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 5000 } };
    config.definition().unwrap();
    runtime.coding = Some(config.clone());
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap(); // Only provision; never launch a real provider.
    let binding = admitted(&runtime).await;
    let command = runtime.coding_command(&binding).unwrap();
    assert_eq!(&command.argv[..5], ["/usr/bin/nice", "-n", "10", "/bin/sh", "-c"]);
    let launch = command.argv.last().unwrap();
    assert!(launch.contains("--settings"));
    assert!(launch.contains("--model opus"));
    // The prompt is read from a file, never carried on the tmux command line (ov-1512).
    assert!(launch.contains(".launch-brief") && !launch.contains("implement the selected task"), "{launch}");
    let brief = runtime.root.join("receipts").join(format!("{}.launch-brief", digest(&binding.effect)));
    assert!(std::fs::read_to_string(brief).unwrap().contains("implement the selected task"));
    std::fs::write(&settings, b"changed hook settings").unwrap();
    assert!(config.definition().is_err());
    assert!(!runtime.root.join("repo").exists());
}

#[tokio::test]
async fn workflow_coding_visible_git_without_process_settlement_remains_uncertain() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let binding = admitted(&runtime).await;
    let branch = format!("wf-{}", &digest(&("w", "one"))[4..]);
    crate::git::create_worktree_with(&runtime.repository(), &branch, &binding.base, &runtime.tree(&binding), true).await.unwrap();
    // Simulate loss after Git accepted, before the owner recorded quiescence.
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap(); runtime.pump(200).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    assert_eq!(runtime.pump(201).await.unwrap(), 0);
}

#[tokio::test]
async fn workflow_coding_reviewer_rejection_has_bounded_rework() {
    let (_dir, mut runtime) = configured(true, "review-reject").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Failed);
    assert_eq!(state.items["one"].iteration, 2);
    assert_eq!(adapters::git(&runtime.repository(), &["rev-parse", runtime.landing_ref()]).await.unwrap(), runtime.base);
}

#[tokio::test]
async fn workflow_coding_cancel_unknown_provider_completes_when_its_process_has_settled() {
    let (_dir, mut runtime) = configured(false, "ci-pending").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    for time in 2..15 { runtime.pump(time).await.unwrap(); }
    let original = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.active).unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    runtime.submit_now(&runtime.controller(), Request { id: "cancel".into(), workspace: "w".into(), expected_revision: state.revision,
        sequence: 2, command: Command::Cancel { item: "one".into() , reason: None } }, 100).unwrap();
    runtime.pump(101).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Cancelled);
    let path = runtime.root.join("receipts").join(format!("{}.provider.json", digest(&original.effect)));
    let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(raw["run"]["status"], "in_progress", "cancellation does not claim the provider succeeded");
    let stored = runtime.store.workflow_outbox("w").unwrap();
    assert_eq!(stored.iter().find(|s| s.effect.id == original.effect.id).unwrap().dispatch_state, "settled");
}

#[tokio::test]
async fn workflow_coding_adapted_person_review_and_optional_archetype() {
    let (_dir,runtime)=configured(true,"pass").await;
    let config=runtime.coding.as_ref().unwrap();let mut definition=config.definition().unwrap();
    definition.source="adapted-local-policy/v1".into();
    for stage in &mut definition.stages {
        stage.id=format!("adapted-{}",stage.id);
        if matches!(stage.kind,StageKind::Review(_)) {stage.kind=StageKind::Review(Reviewer::Person("owner".into()));}
    }
    definition.rework_target=Some("adapted-build".into());
    assert!(config.validate_definition(&definition).is_ok());
    let preflight=definition.stages.remove(2);
    definition.stages.insert(1,preflight);
    assert!(config.validate_definition(&definition).is_err(),"approved pure engine requires a built candidate before Check");
    definition.stages[0].kind=StageKind::Land;
    assert!(config.validate_definition(&definition).is_err(),"landing without candidate prerequisites accepted");
}

/// ov-962 B2: a ticket started through the engine reaches its agent by name, in the prompt and in the
/// environment, because the published prompt is one text for every ticket on the board.
#[tokio::test]
async fn workflow_coding_a_started_ticket_tells_its_agent_which_ticket_it_is() {
    use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::AdapterConfiguration};
    let (dir, mut runtime) = configured(false, "pass").await;
    let settings = dir.path().join("existing-settings.json");
    std::fs::write(&settings, b"{\"hooks\":{}}").unwrap();
    let published = runtime.coding.clone().unwrap();
    let mut config = published.clone();
    config.harness = CodingHarness::Native { preset: "claude:opus".into(),
        settings: Some(LaunchFile { path: settings.canonicalize().unwrap(), digest: digest(&std::fs::read(&settings).unwrap()) }),
        project_hooks: None, codex_hooks: None, plugin_dir: None, prompt: "implement the selected task".into(),
        process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 5000 } };
    let definition = published.definition().unwrap();
    let m = |id: &str, revision, sequence| Mutation { id: id.into(), revision, epoch: 1, sequence };
    let wire = |runtime: &Runtime, principal, action| runtime.wire_command("w", principal, action).unwrap();
    let ok = |value: &serde_json::Value| assert!(value.pointer("/receipt/result/Ok").is_some(), "{value}");
    let adapter = Some(Box::new(AdapterConfiguration::Coding(published.clone())));
    let pin = farcooler_store::workflow_publication::configuration_pin(&definition, adapter.as_deref());
    ok(&wire(&runtime, "owner", Action::Publish { reason:None, notifications: None, adapter, mutation: m("publish", 0, 1), expected_pin: None, definition }));
    // What the daemon's tracking does for a card: the ticket template, no run.
    assert_eq!(runtime.track_tickets(&[("w".into(), "ov-7".into(), "backlog".into())]).unwrap(), 1);
    let state = runtime.state("w").unwrap().unwrap(); let item = &state.items["ov-7"];
    ok(&wire(&runtime, "orchestrator", Action::Start { never_land: false, mutation: m("start", state.revision, 2), item: "ov-7".into(),
        run: item.run.clone(), pin: item.pin.clone(), start_pin: pin, models: Default::default(), worktree: None, with: vec![] }));
    runtime.pump(2).await.unwrap(); // Only provision; never launch a real provider.
    let binding = admitted(&runtime).await;
    // A command harness is told by the environment alone.
    let command = runtime.coding_command(&binding).unwrap();
    assert_eq!(command.environment["FARCOOLER_WORKFLOW_ITEM"], "ov-7");
    // A native one is told in its prompt as well. (A native publication needs live hooks; the launch is
    // built from the same item, so the harness is swapped after Start.)
    runtime.coding = Some(config);
    let command = runtime.coding_command(&binding).unwrap();
    let launch = command.argv.last().unwrap();
    assert!(launch.contains(".launch-brief") && !launch.contains("ticket ov-7"), "the prompt is read from a file: {launch}");
    let brief = runtime.root.join("receipts").join(format!("{}.launch-brief", digest(&binding.effect)));
    let brief = std::fs::read_to_string(brief).unwrap();
    assert!(brief.contains("ticket ov-7"), "the prompt names the ticket: {brief}");
    assert!(brief.contains("implement the selected task"), "and keeps the published prompt");
    assert_eq!(command.environment["FARCOOLER_WORKFLOW_ITEM"], "ov-7");
    assert_eq!(command.environment["FARCOOLER_WORKSPACE"], "w");
    // A recovery rebuilds the same command.
    assert_eq!(runtime.coding_command(&binding).unwrap(), command);
}

/// ov-966: the orchestrator starts two tickets on one workflow with different models. Each run records its
/// model, and each build launches with it: a command harness is told in its environment, a native one runs
/// that harness with `--model`, so Claude and Codex runs mix on one board.
#[tokio::test]
async fn workflow_coding_two_tickets_start_with_different_models_and_each_build_launches_its_own() {
    use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::AdapterConfiguration};
    // One pump must provision both runs. A git past the daemon's ten seconds on a loaded runner left a run's
    // provision unfinished and the test failed at "both builds are ready" (ov-1252, ov-1539): wait like a person.
    crate::git::TIMEOUT.with(|t| t.set(Some(std::time::Duration::from_secs(60))));
    let (dir, runtime) = configured(false, "pass").await;
    let published = runtime.coding.clone().unwrap();
    let mut definition = published.definition().unwrap();
    // Start from Main's pre-ov-1356 publication, not an already upgraded draft.
    let bundle: serde_json::Value = serde_json::from_str(include_str!("../../../../../.claude/agent/reports/ov-1071/workflow-main.json")).unwrap();
    definition.models.insert("build".into(), serde_json::from_value(bundle["definition"]["models"]["build"].clone()).unwrap());
    definition.models.get_mut("build").unwrap().retain(|m| m != "codex:gpt-6.2-sol");
    let m = |id: &str, revision, sequence| Mutation { id: id.into(), revision, epoch: 1, sequence };
    let wire = |runtime: &Runtime, principal, action| runtime.wire_command("w", principal, action).unwrap();
    let ok = |value: &serde_json::Value| assert!(value.pointer("/receipt/result/Ok").is_some(), "{value}");
    let adapter = Some(Box::new(AdapterConfiguration::Coding(published.clone())));
    let old_pin = farcooler_store::workflow_publication::configuration_pin(&definition, adapter.as_deref());
    ok(&wire(&runtime, "owner", Action::Publish { reason:None, notifications: None, adapter, mutation: m("publish", 0, 1), expected_pin: None, definition }));
    assert_eq!(runtime.track_tickets(&[("w".into(), "ov-7".into(), "backlog".into()), ("w".into(), "ov-8".into(), "backlog".into())]).unwrap(), 2);
    let state = runtime.state("w").unwrap().unwrap();
    let waiting = &state.items["ov-7"];
    let refused = wire(&runtime, "orchestrator", Action::Start { never_land: false, mutation: m("before-upgrade-sol", state.revision, 1), item: "ov-7".into(),
        run: waiting.run.clone(), pin: waiting.pin.clone(), start_pin: old_pin.clone(),
        models: [("build".into(), "codex:gpt-6.2-sol".into())].into(), worktree: None, with: vec![] });
    assert!(refused.pointer("/receipt/result/Err/ModelRefused").is_some(), "the previously published choices reproduce the refusal: {refused}");
    let held = &state.items["ov-8"];
    ok(&wire(&runtime, "owner", Action::Start { never_land: false, mutation: m("before-upgrade", state.revision, 1), item: "ov-8".into(),
        run: held.run.clone(), pin: held.pin.clone(), start_pin: old_pin.clone(), models: Default::default(), worktree: None, with: vec![] }));
    let old_state = runtime.state("w").unwrap();
    let store = runtime.store.clone();
    drop(runtime);
    // Exercise the real production bootstrap, then reopen the fixture to check launches without providers.
    drop(Runtime::open_service(&dir.path().join("service"), store).unwrap());
    let mut runtime = Runtime::open(&dir.path().join("runtime")).unwrap();
    let configuration = runtime.store.workflow_configuration("w").unwrap().unwrap();
    let pin = configuration.pin;
    assert_ne!(pin, old_pin, "changing choices must publish a new pin");
    assert_eq!(runtime.state("w").unwrap(), old_state, "existing runs and ticket pins are untouched");
    assert!(!runtime.store.workflow_bundle(&old_pin).unwrap().unwrap().definition.models["build"].contains(&"codex:gpt-6.2-sol".into()));
    let held = &old_state.as_ref().unwrap().items["ov-7"];
    let stale = wire(&runtime, "orchestrator", Action::Start { never_land: false, mutation: m("old-publication", old_state.as_ref().unwrap().revision, 1), item: "ov-7".into(),
        run: held.run.clone(), pin: held.pin.clone(), start_pin: old_pin, models: Default::default(), worktree: None, with: vec![] });
    assert_eq!(stale.pointer("/receipt/result/Err").and_then(|e| e.as_str()), Some("Stale"));
    let start = |runtime: &Runtime, item: &str, models: &[(&str, &str)], sequence| {
        let state = runtime.state("w").unwrap().unwrap(); let held = &state.items[item];
        wire(runtime, "orchestrator", Action::Start { never_land: false, mutation: m(&format!("start-{item}-{sequence}"), state.revision, sequence), item: item.into(),
            run: held.run.clone(), pin: held.pin.clone(), start_pin: pin.clone(),
            models: models.iter().map(|(s, m)| (s.to_string(), m.to_string())).collect(), worktree: None, with: vec![] })
    };
    let before = runtime.state("w").unwrap().unwrap();
    let refused = start(&runtime, "ov-7", &[("build", "codex:gpt-4")], 2);
    assert_eq!(refused.pointer("/receipt/result/Err/ModelRefused").and_then(|e| e.as_str()), Some("Model codex:gpt-4 is not listed for step build."), "{refused}");
    assert_eq!(runtime.state("w").unwrap().unwrap(), before, "a refused pick leaves the ticket ready to start");
    assert_eq!(start(&runtime, "ov-7", &[("build", "codex:gpt-4")], 2), refused,
        "replaying the command keeps the receipt naming the refused model");
    ok(&start(&runtime, "ov-7", &[("build", "codex:gpt-6.2-sol")], 3));
    let state = runtime.state("w").unwrap().unwrap();
    assert_eq!(state.items["ov-8"].pin, old_state.as_ref().unwrap().items["ov-8"].pin, "a running build keeps its original bundle");
    assert_eq!(state.items["ov-7"].models["build"], "codex:gpt-6.2-sol");
    assert_eq!(state.items["ov-8"].models["build"], "claude:sonnet", "no pick, the step's default");
    runtime.pump(2).await.unwrap(); // Only provision; never launch a real provider.
    let mut builds = std::collections::BTreeMap::new();
    for stored in runtime.store.workflow_outbox("w").unwrap().into_iter().filter(|s| s.active) {
        let state = runtime.state("w").unwrap().unwrap();
        let claim = runtime.store.workflow_claim_effect("w", &stored.effect.id, "test", state.revision, state.epoch, 10, 100).unwrap().unwrap_or_else(|| panic!(
            "the build effect for {} could not be claimed. It is {:?}; the run is {:?}; the outbox is {:?}",
            stored.effect.item, stored.effect.kind, state.items[&stored.effect.item].phase, runtime.store.workflow_outbox("w").unwrap()
                .iter().map(|o| (o.effect.item.clone(), o.dispatch_state.clone(), o.active)).collect::<Vec<_>>()));
        let base = runtime.pin_base("w", &stored.effect).await.unwrap();
        assert!(runtime.store.workflow_admit_effect(&claim, 10).unwrap());
        builds.insert(stored.effect.item.clone(), Binding::new("w", &stored.effect, claim.resource_generation, 0, &base));
    }
    assert_eq!(builds.len(), 2, "both builds are ready");
    assert_eq!(builds["ov-7"].effect.model.as_deref(), Some("codex:gpt-6.2-sol"));
    assert_eq!(runtime.coding_command(&builds["ov-7"]).unwrap().environment["FARCOOLER_WORKFLOW_MODEL"], "codex:gpt-6.2-sol");
    assert_eq!(runtime.coding_command(&builds["ov-8"]).unwrap().environment["FARCOOLER_WORKFLOW_MODEL"], "claude:sonnet");
    // A native harness with Claude's settings and Codex's project hooks both pinned runs either. (A native
    // publication needs live hooks; the launch is built from the same effect, so the harness is swapped after Start.)
    let pinned = |path: &Path| { std::fs::write(path, b"{\"hooks\":{}}").unwrap();
        LaunchFile { path: path.canonicalize().unwrap(), digest: digest(&std::fs::read(path).unwrap()) } };
    std::fs::create_dir(published.repository.join(".codex")).unwrap();
    let hooks = pinned(&published.repository.join(".codex/hooks.json"));
    std::fs::create_dir(runtime.tree(&builds["ov-7"]).join(".codex")).unwrap();
    std::fs::write(runtime.tree(&builds["ov-7"]).join(".codex/hooks.json"), b"{\"hooks\":{}}").unwrap();
    let mut native = published.clone();
    native.harness = CodingHarness::Native { preset: "claude:sonnet".into(), settings: Some(pinned(&dir.path().join("settings.json"))),
        project_hooks: Some(hooks), codex_hooks: None, plugin_dir: None, prompt: "implement the selected task".into(),
        process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 5000 } };
    runtime.coding = Some(native);
    let codex = runtime.coding_command(&builds["ov-7"]).unwrap().argv.last().unwrap().clone();
    let claude = runtime.coding_command(&builds["ov-8"]).unwrap().argv.last().unwrap().clone();
    assert!(codex.contains("codex") && codex.contains("--model gpt-6.2-sol") && !codex.contains("sonnet"), "{codex}");
    assert!(claude.contains("claude") && claude.contains("--model sonnet") && !claude.contains("gpt-6.2-sol"), "{claude}");
    assert_eq!(runtime.native_agent(&builds["ov-7"]).unwrap(), farcooler_agent_hooks::Agent::Codex, "its turn is read from Codex's hooks");
}

/// ov-966: a workflow can't list a model the runtime can't launch: an unknown harness, or one whose hooks
/// aren't pinned, never reaches a run.
#[tokio::test]
async fn workflow_coding_publish_refuses_a_model_whose_harness_is_not_set_up() {
    let (dir, runtime) = configured(false, "pass").await;
    let mut config = runtime.coding.clone().unwrap();
    let listing = |config: &CodingConfig, models: &[&str]| {
        let mut definition = config.definition().unwrap();
        definition.models.insert("build".into(), models.iter().map(|m| m.to_string()).collect());
        config.validate_definition(&definition)
    };
    assert!(listing(&config, &["claude:opus", "codex:gpt-5.5"]).is_ok(), "a command harness takes the model as a variable");
    assert!(listing(&config, &["gemini:pro"]).is_err(), "a harness Far Cooler can't launch");
    let settings = dir.path().join("settings.json"); std::fs::write(&settings, b"{\"hooks\":{}}").unwrap();
    config.harness = CodingHarness::Native { preset: "claude:sonnet".into(),
        settings: Some(LaunchFile { path: settings.canonicalize().unwrap(), digest: digest(&std::fs::read(&settings).unwrap()) }),
        project_hooks: None, codex_hooks: None, plugin_dir: None, prompt: "p".into(),
        process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 5000 } };
    assert!(listing(&config, &["claude:opus", "claude"]).is_ok());
    assert!(listing(&config, &["claude:opus", "codex:gpt-5.5"]).is_err(), "Codex's hooks aren't pinned");
    assert!(listing(&config, &["cursor"]).is_err(), "nor Cursor's");
}

/// ov-1088: Codex's hooks can be the runner's own file, outside the repository, as Claude's settings are. A
/// definition listing Codex models publishes on it with no `.codex/hooks.json` in the repository; the engine copies it
/// into the build's worktree before Codex starts, and puts it back if it changed. It never writes over a hooks file the
/// repository commits, and refuses a copy kept inside the repository, one beside a committed one, or one that reports
/// anywhere but this host.
#[tokio::test]
async fn workflow_coding_codex_runs_on_the_runners_hooks_file_with_none_in_the_repository() {
    let (dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap(); // Only provision; never launch a real provider.
    let binding = admitted(&runtime).await;
    let tree = runtime.tree(&binding);
    let pinned = |path: &Path, text: &str| { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, text).unwrap();
        LaunchFile { path: path.canonicalize().unwrap(), digest: digest(&text.as_bytes().to_vec()) } };
    let text = serde_json::to_string_pretty(&crate::hook_install::native_codex_hooks(&runtime.root.join("h.sock"))).unwrap();
    let hooks = pinned(&dir.path().join("engine-codex-hooks.json"), &text);
    let mut config = runtime.coding.clone().unwrap();
    let native = |project_hooks: Option<LaunchFile>, codex_hooks: Option<LaunchFile>| CodingHarness::Native { preset: "codex".into(),
        settings: None, project_hooks, codex_hooks, plugin_dir: None, prompt: "p".into(),
        process: CodingCommand { argv: vec![], environment: Default::default(), timeout_ms: 5000 } };
    config.harness = native(None, Some(hooks.clone()));
    let mut definition = config.definition().unwrap();
    definition.models.insert("build".into(), vec!["codex:gpt-6.1-sol".into(), "codex".into()]);
    config.validate_definition(&definition).expect("Codex models publish on the runner's hooks");
    runtime.validate_native_configuration(&config).expect("which report to this host");
    assert!(!config.repository.join(".codex").exists() && !tree.join(".codex").exists(), "no hooks file in the repository");

    // Before Codex starts, the engine writes the copy; the launch checks it and runs Codex.
    runtime.coding = Some(config.clone());
    assert!(runtime.coding_command(&binding).is_err(), "no copy yet, no launch");
    runtime.install_codex_hooks(&binding, &tree).await.unwrap();
    assert_eq!(std::fs::read_to_string(tree.join(".codex/hooks.json")).unwrap(), text);
    let command = runtime.coding_command(&binding).unwrap();
    assert!(command.argv.last().unwrap().contains("codex") && !command.argv.last().unwrap().contains("--settings"), "{}", command.argv.last().unwrap());
    let hook_override = runtime.codex_hook_override(&binding).unwrap().unwrap();
    let launch_hooks = runtime.root.join("receipts").join(format!("{}.launch-hooks", digest(&binding.effect)));
    assert_eq!(std::fs::read_to_string(&launch_hooks).unwrap(), hook_override);
    let parsed: toml::Value = toml::from_str(&hook_override).unwrap();
    let pinned_value: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(serde_json::to_value(&parsed["hooks"]).unwrap(), pinned_value["hooks"]);
    assert!(command.argv.last().unwrap().contains("--config") && command.argv.last().unwrap().contains("launch-hooks"), "the native launch supplies pinned hooks without relying on project discovery");
    assert!(runtime.tree_changes(&binding, &tree).await.unwrap().is_empty(), "the copy isn't the candidate's change");
    std::fs::write(tree.join(".codex/hooks.json"), "{}").unwrap();
    assert!(runtime.coding_command(&binding).is_err(), "a changed copy doesn't launch");
    runtime.install_codex_hooks(&binding, &tree).await.unwrap();
    assert_eq!(std::fs::read_to_string(tree.join(".codex/hooks.json")).unwrap(), text, "and is put back");

    // Kept in the repository, or beside the repository's own, it is refused; so is one reporting to another host.
    let committed = pinned(&config.repository.join(".codex/hooks.json"), &text);
    let refused = |harness| { let mut c = config.clone(); c.harness = harness; c.validate().unwrap_err() };
    assert!(matches!(refused(native(None, Some(committed.clone()))), Error::Refused("codex hooks inside the repository")));
    assert!(matches!(refused(native(Some(committed), Some(hooks.clone()))), Error::Refused("two codex hooks files")));
    let elsewhere = pinned(&dir.path().join("elsewhere.json"), &serde_json::to_string_pretty(&crate::hook_install::native_codex_hooks(Path::new("/fixture/other.sock"))).unwrap());
    let mut foreign = config.clone(); foreign.harness = native(None, Some(elsewhere));
    assert!(runtime.validate_native_configuration(&foreign).is_err(), "hooks that report elsewhere");

    // A worktree whose branch commits its own `.codex/hooks.json` is the repository's choice, and isn't written over.
    std::fs::write(tree.join(".codex/hooks.json"), "{\"hooks\":{}}").unwrap();
    adapters::git(&tree, &["add", "-f", "--", ".codex/hooks.json"]).await.unwrap();
    adapters::git(&tree, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false",
        "commit", "--quiet", "-m", "its own hooks"]).await.unwrap();
    assert!(matches!(runtime.install_codex_hooks(&binding, &tree).await, Err(Error::Refused("the repository commits its own codex hooks"))));
    assert_eq!(std::fs::read_to_string(tree.join(".codex/hooks.json")).unwrap(), "{\"hooks\":{}}");
}

/// ov-1074 review L1: a tree made by Provision that someone changes before the step is read back again fails with the
/// sentence. The tree was made, so what happened is known, and a retry stops at the branch that exists.
#[tokio::test]
async fn workflow_coding_a_provisioned_tree_changed_before_its_reconcile_fails_the_step_with_the_sentence() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap(); enqueue(&mut runtime, "w", "one", definition);
    let mut found = None;
    for time in 2..12 {
        runtime.pump(time).await.unwrap();
        let provision = runtime.store.workflow_outbox("w").unwrap().into_iter()
            .find(|s| s.effect.kind == EffectKind::Execute(StageKind::Provision));
        if let Some(stored) = provision {
            let binding = Binding::new("w", &stored.effect, stored.resource_generation.unwrap(), 0, &runtime.item_base("w", &stored.effect).unwrap());
            if runtime.git_settlement(&binding).exists() { found = Some(binding); break; }
        }
    }
    let binding = found.expect("Provision made its tree");
    std::fs::write(runtime.tree(&binding).join("mine.txt"), "someone's work").unwrap();
    let Outcome::SafeFailureBecause(said) = runtime.reconcile_coding(&binding).await.unwrap() else { panic!("not a sentence") };
    assert!(said.contains("mine.txt") && said.contains("Commit them"), "{said}");
}

/// ov-1087, on ov-1088's adapter shape: checks the Codex-models bundle the owner publishes, read from the file named by
/// `FARCOOLER_OV1087_BUNDLE` (`.claude/agent/reports/ov-1087/workflow-codex.json`). Run it by hand:
/// `FARCOOLER_OV1087_BUNDLE=<workflow-codex.json> cargo test -p farcooler-daemon --lib workflow_codex_bundle -- --ignored`.
/// First the file itself: it reads as `workspace set-workflow --file` reads it, every operation pins its configuration,
/// Claude's pinned hooks are the file on disk, and Codex's are the runner's own file beside them, with exactly the bytes
/// a daemon with ov-1088 writes there (checked against the file itself once it exists). No project hooks are pinned,
/// and nothing in the repository. Then the same models in a scratch runtime, whose host differs from the live one (so
/// its hooks report to its own socket): with no Codex hooks, as in the live adapter today, the definition is refused;
/// with the runner's Codex hooks file it publishes, a model the step doesn't list is refused, `build=codex:gpt-6.1-sol`
/// starts, and its build launches Codex with that model once the engine has copied the hooks into its worktree.
#[tokio::test]
#[ignore = "checks a draft file the owner has yet to publish; set FARCOOLER_OV1087_BUNDLE"]
async fn workflow_codex_bundle_publishes_and_starts_a_codex_build() {
    use crate::workflow_runtime::coding::FileValidation;
    use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::{AdapterConfiguration, CodingHarness, LaunchFile}};
    let (value, bundle) = ov1087_bundle();
    let models = bundle.definition.models.clone();
    assert_eq!(models["build"], ["claude:sonnet", "claude:opus", "claude:haiku", "codex:gpt-6.1-sol", "codex:gpt-6.1-terra", "codex:gpt-6.1-luna"]);
    assert_eq!(models["gate-0"], ["claude:opus", "claude:sonnet", "codex:gpt-6.1-sol", "codex:gpt-6.1-terra", "codex:gpt-6.1-luna"]);
    let AdapterConfiguration::Coding(live) = bundle.adapter.unwrap();
    let CodingHarness::Native { settings: Some(settings), project_hooks: None, codex_hooks: Some(codex), .. } = &live.harness
    else { panic!("native, with Claude's settings and Codex's hooks pinned, and no project hooks: {value}") };
    // Every operation, in stages and groups, pins this configuration, and Claude's hooks are the file on disk.
    let operations = bundle.definition.stages.iter().map(|s| &s.operation)
        .chain(bundle.definition.groups.values().flat_map(|g| g.steps.iter().map(|s| &s.operation)));
    assert!(operations.clone().count() > 5 && operations.into_iter().all(|o| o.arguments[0] == live.pin()), "operations pin the configuration");
    settings.verify().unwrap();
    // Codex's hooks are the runner's file beside Claude's, outside the repository, as the daemon writes it.
    assert_eq!(codex.path, settings.path.with_file_name("workflow-codex-hooks.json"));
    assert!(!codex.path.starts_with(&live.repository));
    assert_eq!(codex.digest, digest(&live_codex_hooks(&settings.path).into_bytes()), "the bytes a daemon with ov-1088 writes");
    if codex.path.exists() { codex.verify().unwrap(); }

    let (dir, mut runtime) = configured(false, "pass").await;
    let host = runtime.root.join("h.sock");
    let pinned = |path: std::path::PathBuf, text: String| { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(&path, &text).unwrap();
        LaunchFile { path: path.canonicalize().unwrap(), digest: farcooler_workflow::digest(&text.into_bytes()) } };
    let mut config = runtime.coding.clone().unwrap();
    config.harness = CodingHarness::Native { preset: "claude".into(), plugin_dir: None, prompt: "p".into(), process: live_process(&live),
        settings: Some(pinned(dir.path().join("native-settings.json"), serde_json::to_string(&crate::hook_install::claude_settings(&host)).unwrap())),
        project_hooks: None, codex_hooks: Some(pinned(dir.path().join("workflow-codex-hooks.json"), serde_json::to_string_pretty(&crate::hook_install::native_codex_hooks(&host)).unwrap())) };
    runtime.coding = Some(config.clone());
    let mut definition = runtime.configured_definition().unwrap();
    definition.models = models.into_iter().filter(|(step, _)| step == "build").collect(); // The scratch definition has no gate-0.
    let m = |id: &str, revision, sequence| Mutation { id: id.into(), revision, epoch: 1, sequence };
    let ok = |value: &serde_json::Value| assert!(value.pointer("/receipt/result/Ok").is_some(), "{value}");
    // As the live adapter stands, with no Codex hooks pinned, the runtime can't launch a Codex model, and refuses the definition.
    let mut bare = config.clone();
    if let CodingHarness::Native { codex_hooks, .. } = &mut bare.harness { *codex_hooks = None; }
    runtime.coding = Some(bare.clone());
    let mut bare_definition = runtime.configured_definition().unwrap();
    bare_definition.models = definition.models.clone();
    let refusal = runtime.wire_command("w", "owner", Action::Publish { reason:None, notifications: None, adapter: Some(Box::new(AdapterConfiguration::Coding(bare))),
        mutation: m("publish-bare", 0, 1), expected_pin: None, definition: bare_definition });
    assert!(matches!(refusal, Err(Error::Refused("a listed model's harness isn't set up on this runtime"))), "{refusal:?}");
    runtime.coding = Some(config.clone());
    let adapter = Some(Box::new(AdapterConfiguration::Coding(config.clone())));
    let pin = farcooler_store::workflow_publication::configuration_pin(&definition, adapter.as_deref());
    ok(&runtime.wire_command("w", "owner", Action::Publish { reason:None, notifications: None, adapter, mutation: m("publish", 0, 1), expected_pin: None, definition }).unwrap());
    assert!(!config.repository.join(".codex").exists(), "published with no hooks file in the repository");
    assert_eq!(runtime.track_tickets(&[("w".into(), "ov-7".into(), "backlog".into())]).unwrap(), 1);
    let state = runtime.state("w").unwrap().unwrap(); let held = &state.items["ov-7"];
    let start = |model: &str, sequence| runtime.wire_command("w", "orchestrator", Action::Start { never_land: false, mutation: m(&format!("start-{sequence}"), state.revision, sequence), item: "ov-7".into(),
        run: held.run.clone(), pin: held.pin.clone(), start_pin: pin.clone(), models: [("build".to_string(), model.to_string())].into(), worktree: None, with: vec![] }).unwrap();
    let refused = start("codex:gpt-4", 2);
    assert_eq!(refused.pointer("/receipt/result/Err/ModelRefused").and_then(|e| e.as_str()), Some("Model codex:gpt-4 is not listed for step build."), "{refused}");
    ok(&start("codex:gpt-6.1-sol", 3));
    assert_eq!(runtime.state("w").unwrap().unwrap().items["ov-7"].models["build"], "codex:gpt-6.1-sol");
    // Provision, then the build: the engine copies the hooks into the worktree, and Codex launches with the model.
    runtime.pump(2).await.unwrap(); // Only provision; never launch a real provider.
    let binding = admitted(&runtime).await;
    assert_eq!(binding.effect.model.as_deref(), Some("codex:gpt-6.1-sol"));
    let tree = runtime.tree(&binding);
    runtime.install_codex_hooks(&binding, &tree).await.unwrap();
    assert_eq!(std::fs::read_to_string(tree.join(".codex/hooks.json")).unwrap(), serde_json::to_string_pretty(&crate::hook_install::native_codex_hooks(&host)).unwrap());
    let launch = runtime.coding_command(&binding).unwrap().argv.last().unwrap().clone();
    assert!(launch.contains("codex") && launch.contains("--model gpt-6.1-sol"), "{launch}");
}
/// The bundle at `FARCOOLER_OV1087_BUNDLE`, read as `workspace set-workflow --file` reads it, with its JSON.
fn ov1087_bundle() -> (serde_json::Value, Ov1087Bundle) {
    let path = std::env::var("FARCOOLER_OV1087_BUNDLE").expect("FARCOOLER_OV1087_BUNDLE names the bundle file");
    let value: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let bundle: Ov1087Bundle = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(&bundle).unwrap(), value, "the CLI refuses a bundle that doesn't round-trip");
    (value, bundle)
}
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Ov1087Bundle { definition: farcooler_protocol::workflow_commands::Definition, adapter: Option<farcooler_protocol::workflow_config::AdapterConfiguration> }
/// What a daemon with ov-1088 writes as `workflow-codex-hooks.json` beside Claude's engine settings at `claude`
/// (`workflow_starter::engine_codex_hooks`): Codex's hooks reporting to the engine's socket, run by the same
/// `farcooler` Claude's are. This test's own binary stands in for it, so its path is swapped for that one.
fn live_codex_hooks(claude: &Path) -> String {
    let binary = |text: &str| { let at = text.find(" hook --agent ").unwrap(); let start = text[..at].rfind("\"command\": \"").unwrap() + 12; text[start..at].to_string() };
    let ours = serde_json::to_string_pretty(&crate::hook_install::native_codex_hooks(&claude.parent().unwrap().join("workflow/h.sock"))).unwrap();
    let theirs = serde_json::to_string_pretty(&serde_json::from_slice::<serde_json::Value>(&std::fs::read(claude).unwrap()).unwrap()).unwrap();
    ours.replace(&binary(&ours), &binary(&theirs))
}
fn live_process(live: &farcooler_protocol::workflow_config::CodingConfig) -> farcooler_protocol::workflow_config::CodingCommand {
    match &live.harness { farcooler_protocol::workflow_config::CodingHarness::Native { process, .. } => process.clone(), _ => unreachable!() }
}

// ov-1122: use the same ticket through cancel/reopen/start, as the app does.
pub(in crate::workflow_runtime) fn rerun_command(runtime: &Runtime, workspace: &str, command: Command) {
    let state = runtime.state(workspace).unwrap();
    let sequence = state.as_ref().and_then(|s| s.source_sequences.get("controller").copied()).unwrap_or(0) + 1;
    let receipt = runtime.apply(Request { id: format!("rerun-{sequence}"), workspace: workspace.into(),
        expected_revision: state.map_or(0, |s| s.revision), sequence, command }, "controller", Grant::Controller, 1).unwrap();
    assert!(receipt.result.is_ok(), "{:?}", receipt.result);
}
async fn rerun_fixture() -> (tempfile::TempDir, Runtime, String) {
    let (dir, mut runtime) = configured(false, "pass").await;
    let host = Uuid::now_v7();
    let repo = runtime.repository();
    let root = runtime.store.create_repository_root(host, repo.to_str().unwrap(), 0).unwrap();
    let repository = runtime.store.create_repository(host, root.id, "rerun", repo.join(".git").to_str().unwrap(), "").unwrap();
    let workspace = runtime.store.create_workspace(repository.id, "Rerun", "rr").unwrap().id.to_string();
    runtime.host = Some(WorktreeHost { dir: dir.path().join("trees"), install_id: "test".into(), locks: Default::default() });
    rerun_command(&runtime, &workspace, Command::Enqueue { item: "ticket".into(), definition: Definition::ticket(),
        policy_pin: "p".into(), resource: Exec::item_resource(&workspace, "ticket"), dependencies: BTreeSet::new(),
        initial_candidate: Some("ticket".into()) });
    (dir, runtime, workspace)
}
fn rerun_start(runtime: &Runtime, workspace: &str, tree: RunTree) {
    rerun_command(runtime, workspace, Command::Start { never_land: false, start_load: None, item: "ticket".into(), definition: runtime.configured_definition().unwrap(),
        policy_pin: "p".into(), resource: Exec::item_resource(workspace, "ticket"), dependencies: BTreeSet::new(),
        initial_candidate: None, models: Default::default(), tree: Some(Box::new(tree)), with: vec![] });
}
pub(in crate::workflow_runtime) fn rerun_tree(dir: &Path, name: &str, base: &str) -> RunTree {
    RunTree { name: name.into(), branch: name.into(), path: dir.join(name).to_string_lossy().into_owned(), base: base.into(), adopted: false }
}
#[tokio::test]
async fn workflow_coding_second_run_of_ticket_provisions_its_own_base() {
    let (dir, mut runtime, workspace) = rerun_fixture().await;
    let base = runtime.base.clone();
    rerun_start(&runtime, &workspace, rerun_tree(dir.path(), "first", &base));
    runtime.pump(2).await.unwrap();
    assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].stage, 1);
    rerun_command(&runtime, &workspace, Command::Cancel { item: "ticket".into(), reason: None });
    runtime.pump(3).await.unwrap();
    assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].phase, Phase::Cancelled);
    rerun_command(&runtime, &workspace, Command::Reopen { item: "ticket".into(), definition: Definition::ticket(),
        policy_pin: "p".into(), resource: Exec::item_resource(&workspace, "ticket") });
    adapters::git(&runtime.repository(), &["-c", "user.name=Test", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false",
        "commit", "--allow-empty", "-m", "new main"]).await.unwrap();
    let base = adapters::git(&runtime.repository(), &["rev-parse", "HEAD"]).await.unwrap();
    rerun_start(&runtime, &workspace, rerun_tree(dir.path(), "second", &base));
    runtime.pump(4).await.unwrap();
    let state = runtime.state(&workspace).unwrap().unwrap();
    assert_eq!(state.items["ticket"].stage, 1, "second Provision: {:?}", state.items["ticket"]);
    assert_eq!(adapters::git(&dir.path().join("second"), &["rev-parse", "HEAD"]).await.unwrap(), base);
}

/// A git that hangs on `worktree add` and is every other git, as one busy enough to hit its timeout there is.
fn hung_worktree_add(dir: &Path) -> std::ffi::OsString {
    let git = crate::git::absolute_git().unwrap();
    let script = dir.join("hung-worktree-add");
    std::fs::write(&script, format!("#!/bin/sh\nprev=\nfor a in \"$@\"; do\n  if [ \"$prev\" = worktree ] && [ \"$a\" = add ]; then exec sleep 30; fi\n  \
        prev=$a\ndone\nexec '{}' \"$@\"\n", git.to_string_lossy())).unwrap();
    std::fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    script.into_os_string()
}
/// ov-1220: on a busy runner git timed out making a run's named tree and was killed (ov-1228, ov-1232, ov-1234).
/// Nothing had been made, yet the step went Uncertain and stayed there. A look after the failure, under the
/// repository's lock, finds nothing at the path, no worktree and no branch, so the step fails with a sentence and runs
/// again; once git answers, a retry makes the tree.
#[tokio::test]
async fn workflow_coding_a_named_tree_git_never_made_fails_the_step_with_a_sentence() {
    let (dir, mut runtime, workspace) = rerun_fixture().await;
    let base = runtime.base.clone();
    rerun_start(&runtime, &workspace, rerun_tree(dir.path(), "slow", &base));
    let hung = hung_worktree_add(dir.path());
    crate::git::TIMEOUT.with(|t| t.set(Some(std::time::Duration::from_secs(2))));
    crate::git::PROGRAM.with(|p| *p.borrow_mut() = Some(hung));
    // Two attempts, each killed at the timeout.
    for time in 2..4 { runtime.pump(time).await.unwrap(); }
    crate::git::PROGRAM.with(|p| *p.borrow_mut() = None);
    crate::git::TIMEOUT.with(|t| t.set(None));
    let item = runtime.state(&workspace).unwrap().unwrap().items["ticket"].clone();
    assert_eq!((item.phase.clone(), item.stage), (Phase::Failed, 0), "{item:?}");
    assert!(item.failure.as_deref().is_some_and(|f| f.contains("nothing was made")), "{:?}", item.failure);
    assert!(!dir.path().join("slow").exists());
    rerun_command(&runtime, &workspace, Command::Retry { item: "ticket".into() });
    runtime.pump(5).await.unwrap();
    assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].stage, 1, "a retry makes the tree");
    assert_eq!(adapters::git(&dir.path().join("slow"), &["rev-parse", "HEAD"]).await.unwrap(), base);
}

/// ov-1220: provisions left Uncertain before the runner looked for itself, with no receipt (ov-1228, ov-1232,
/// ov-1234), and the cancel of one (ov-1221), had no way out. `resolve` looks first: anything of the tree there is
/// named and nothing is settled; with nothing there the step fails, a retry makes the tree, and a cancel ends.
#[tokio::test]
async fn workflow_coding_resolve_settles_an_uncertain_provision_that_made_nothing() {
    for (cancelled, adopted) in [(false, false), (true, false), (false, true)] {
        let (dir, mut runtime, workspace) = rerun_fixture().await;
        let base = runtime.base.clone();
        // An adopted branch is there before the run, so only its tree is looked for.
        if adopted { adapters::git(&runtime.repository(), &["branch", "stuck"]).await.unwrap(); }
        rerun_start(&runtime, &workspace, RunTree { adopted, ..rerun_tree(dir.path(), "stuck", &base) });
        let state = runtime.state(&workspace).unwrap().unwrap();
        let stored = runtime.store.workflow_outbox(&workspace).unwrap().into_iter().find(|s| s.active).unwrap();
        let claim = runtime.store.workflow_claim_effect(&workspace, &stored.effect.id, "old-daemon", state.revision, state.epoch, 2, 10).unwrap().unwrap();
        assert!(runtime.store.workflow_admit_effect(&claim, 2).unwrap());
        runtime.observe(&workspace, &stored.effect, Outcome::Uncertain, false, 3).unwrap();
        if cancelled {
            rerun_command(&runtime, &workspace, Command::Cancel { item: "ticket".into(), reason: None });
            runtime.pump(4).await.unwrap();
        }
        runtime.pump(5).await.unwrap();
        assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].phase, Phase::Uncertain, "stuck, as on the board");
        std::fs::create_dir_all(dir.path().join("stuck/partly")).unwrap();
        let held = runtime.resolve_provision(&runtime.controller(), &workspace, "ticket").await;
        assert!(matches!(&held, Err(Error::Domain(why)) if why.to_string().contains("there is a directory at")), "{held:?}");
        runtime.pump(6).await.unwrap();
        assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].phase, Phase::Uncertain, "a refused word settles nothing");
        // An empty one is what a runner that ended before git started leaves (ov-2188): nothing was made.
        std::fs::remove_dir(dir.path().join("stuck/partly")).unwrap();
        runtime.resolve_provision(&runtime.controller(), &workspace, "ticket").await.unwrap();
        runtime.pump(7).await.unwrap();
        let item = runtime.state(&workspace).unwrap().unwrap().items["ticket"].clone();
        if cancelled {
            assert_eq!(item.phase, Phase::Cancelled, "{item:?}");
            continue;
        }
        assert_eq!(item.phase, Phase::Failed, "{item:?}");
        assert!(item.failure.as_deref().is_some_and(|f| f.contains("the orchestrator resolved it")), "{:?}", item.failure);
        rerun_command(&runtime, &workspace, Command::Retry { item: "ticket".into() });
        runtime.pump(8).await.unwrap();
        assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].stage, 1, "a retry makes the tree");
    }
}

/// ov-1220 review: resolve runs inside the runtime's loop, which is also what polls a Provision holding the
/// repository's lock. Waiting there for that lock would wait for good: no command answered, no effect finished, not
/// even git's timeout. With one ticket's Provision stuck in git, a resolve for another, uncertain one in the same
/// repository is refused at once, the loop keeps answering, the Provision ends, and the resolve then goes through.
#[tokio::test]
async fn workflow_coding_resolve_never_waits_on_a_provision_in_the_loop() {
    let (dir, mut runtime, workspace) = rerun_fixture().await;
    let base = runtime.base.clone();
    rerun_start(&runtime, &workspace, rerun_tree(dir.path(), "stuck", &base));
    let state = runtime.state(&workspace).unwrap().unwrap();
    let stored = runtime.store.workflow_outbox(&workspace).unwrap().into_iter().find(|s| s.active).unwrap();
    let claim = runtime.store.workflow_claim_effect(&workspace, &stored.effect.id, "old-daemon", state.revision, state.epoch, 2, 10).unwrap().unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, 2).unwrap());
    runtime.observe(&workspace, &stored.effect, Outcome::Uncertain, false, 3).unwrap();
    rerun_command(&runtime, &workspace, Command::Enqueue { item: "other".into(), definition: Definition::ticket(),
        policy_pin: "p".into(), resource: Exec::item_resource(&workspace, "other"), dependencies: BTreeSet::new(),
        initial_candidate: Some("other".into()) });
    rerun_command(&runtime, &workspace, Command::Start { never_land: false, start_load: None, item: "other".into(), definition: runtime.configured_definition().unwrap(),
        policy_pin: "p".into(), resource: Exec::item_resource(&workspace, "other"), dependencies: BTreeSet::new(),
        initial_candidate: None, models: Default::default(), tree: Some(Box::new(rerun_tree(dir.path(), "slow", &base))), with: vec![] });
    let hung = hung_worktree_add(dir.path());
    crate::git::TIMEOUT.with(|t| t.set(Some(Duration::from_secs(3))));
    crate::git::PROGRAM.with(|p| *p.borrow_mut() = Some(hung));
    let send = runtime.send.clone();
    let (ws, locks) = (workspace.clone(), runtime.host.as_ref().unwrap().locks.clone());
    let asker = tokio::spawn(async move {
        // Ask only once the Provision holds the repository's lock.
        let held = || locks.lock().unwrap().values().any(|l| l.try_lock().is_err());
        while !held() { tokio::time::sleep(Duration::from_millis(20)).await; }
        let asked = std::time::Instant::now();
        let (reply, answer) = oneshot::channel();
        send.send(Inbox::Resolve(ws.clone(), "ticket".into(), reply)).await.ok().unwrap();
        let resolved = answer.await.unwrap();
        let (reply, state) = oneshot::channel();
        send.send(Inbox::State(ws, reply)).await.ok().unwrap();
        let state = state.await.unwrap().unwrap().unwrap();
        (resolved, asked.elapsed(), state)
    });
    let swept = tokio::time::timeout(Duration::from_secs(20), runtime.pump(4)).await;
    crate::git::PROGRAM.with(|p| *p.borrow_mut() = None);
    crate::git::TIMEOUT.with(|t| t.set(None));
    swept.expect("the loop kept polling the Provision, so it ended").unwrap();
    let (resolved, waited, seen) = tokio::time::timeout(Duration::from_secs(5), asker).await.expect("the loop answered").unwrap();
    assert!(matches!(&resolved, Err(Error::Domain(why)) if why.to_string().contains("making another run's worktree")), "{resolved:?}");
    assert!(waited < Duration::from_secs(3), "refused at once, not after the Provision's git: {waited:?}");
    assert_eq!(seen.items["ticket"].phase, Phase::Uncertain, "the refused resolve settled nothing");
    let other = runtime.state(&workspace).unwrap().unwrap().items["other"].clone();
    assert_ne!(other.phase, Phase::Running, "the Provision ended: {other:?}");
    runtime.resolve_provision(&runtime.controller(), &workspace, "ticket").await.unwrap();
    runtime.pump(5).await.unwrap();
    let item = runtime.state(&workspace).unwrap().unwrap().items["ticket"].clone();
    assert_eq!(item.phase, Phase::Failed, "with the lock free it resolves: {item:?}");
}

async fn mismatched_provision() -> (tempfile::TempDir, Runtime, String, Binding) {
    let (dir, runtime, workspace) = rerun_fixture().await;
    let old = runtime.base.clone();
    adapters::git(&runtime.repository(), &["-c", "user.name=Test", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false",
        "commit", "--allow-empty", "-m", "new base"]).await.unwrap();
    let base = adapters::git(&runtime.repository(), &["rev-parse", "HEAD"]).await.unwrap();
    rerun_start(&runtime, &workspace, rerun_tree(dir.path(), "mismatch", &base));
    // Exactly the pre-update state: a legacy item pin, and an admitted Provision of the next run.
    durable(&runtime.root.join(format!("base-{}.json", digest(&(&workspace, "ticket")))), &serde_json::to_vec(&old).unwrap()).unwrap();
    let state = runtime.state(&workspace).unwrap().unwrap();
    let stored = runtime.store.workflow_outbox(&workspace).unwrap().into_iter().find(|s| s.active).unwrap();
    let claim = runtime.store.workflow_claim_effect(&workspace, &stored.effect.id, "old-daemon", state.revision, state.epoch, 2, 10).unwrap().unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, 2).unwrap());
    let binding = Binding::new(&workspace, &stored.effect, claim.resource_generation, 0, &old);
    (dir, runtime, workspace, binding)
}
#[tokio::test]
async fn workflow_coding_base_mismatch_writes_unstarted_and_fails_safely() {
    let (dir, runtime, workspace, binding) = mismatched_provision().await;
    runtime.prepare_provision_lock(&binding.effect).unwrap();
    let (_, cancel) = tokio::sync::watch::channel(false);
    let outcome = runtime.execute_coding(&workspace, &binding, cancel).await.unwrap();
    assert!(matches!(outcome, Outcome::SafeFailureBecause(_)), "{outcome:?}");
    assert_eq!(runtime.reconcile_coding(&binding).await.unwrap(), outcome);
    let path = runtime.root.join("receipts").join(format!("{}.provision-unstarted.json", digest(&binding.effect)));
    assert!(path.exists(), "durable Unstarted receipt");
    assert!(!dir.path().join("mismatch").exists());
}
#[tokio::test]
async fn workflow_coding_legacy_uncertain_provision_recovers_without_execution() {
    let (dir, runtime, workspace, binding) = mismatched_provision().await;
    runtime.observe(&workspace, &binding.effect, Outcome::Uncertain, false, 3).unwrap();
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(4).await.unwrap();
    assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].phase, Phase::Failed);
    assert!(!dir.path().join("mismatch").exists());
    rerun_command(&runtime, &workspace, Command::Cancel { item: "ticket".into(), reason: None });
    assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].phase, Phase::Cancelled);
    rerun_command(&runtime, &workspace, Command::Reopen { item: "ticket".into(), definition: Definition::ticket(),
        policy_pin: "p".into(), resource: Exec::item_resource(&workspace, "ticket") });
    assert!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].definition.is_ticket());
}
#[tokio::test]
async fn workflow_coding_legacy_uncertain_stop_recovers_to_cancelled() {
    let (dir, runtime, workspace, binding) = mismatched_provision().await;
    runtime.observe(&workspace, &binding.effect, Outcome::Uncertain, false, 3).unwrap();
    rerun_command(&runtime, &workspace, Command::Cancel { item: "ticket".into(), reason: None });
    let state = runtime.state(&workspace).unwrap().unwrap();
    let stop = runtime.store.workflow_outbox(&workspace).unwrap().into_iter().find(|s| s.active).unwrap();
    let claim = runtime.store.workflow_claim_effect(&workspace, &stop.effect.id, "old-stop", state.revision, state.epoch, 4, 10).unwrap().unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, 4).unwrap());
    runtime.observe(&workspace, &stop.effect, Outcome::Uncertain, false, 5).unwrap();
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(6).await.unwrap();
    assert_eq!(runtime.state(&workspace).unwrap().unwrap().items["ticket"].phase, Phase::Cancelled);
    assert!(!dir.path().join("mismatch").exists());
}

#[tokio::test]
async fn workflow_coding_stop_uncertain_answer_with_settled_process_completes() {
    let (_dir, mut runtime) = configured(false, "ci-wrong").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    for time in 2..15 { runtime.pump(time).await.unwrap(); }
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    rerun_command(&runtime, "w", Command::Cancel { item: "one".into(), reason: None });
    runtime.pump(20).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Cancelled);
}

#[tokio::test]
async fn workflow_coding_legacy_admitted_base_and_receipts_keep_working() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let provision = runtime.store.workflow_outbox("w").unwrap().into_iter()
        .find(|s| matches!(s.effect.kind, EffectKind::Execute(StageKind::Provision))).unwrap().effect;
    let legacy = runtime.root.join(format!("base-{}.json", digest(&("w", &provision.item))));
    std::fs::rename(runtime.base_path("w", &provision).unwrap(), &legacy).unwrap();
    let bytes = std::fs::read(&legacy).unwrap();
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Done);
    assert_eq!(std::fs::read(legacy).unwrap(), bytes);
    assert!(!runtime.base_path("w", &provision).unwrap().exists(), "never rebind an admitted legacy run");
}

/// ov-1074: cancelling a completed Provision needs proof that its Git operation ended, not a tree
/// that still passes the candidate checks. A branch moved after provisioning must not trap Cancel.
#[tokio::test]
async fn workflow_coding_cancel_uncertain_provision_uses_quiescence_not_candidate_validity() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let binding = admitted(&runtime).await;
    let (_, cancel) = tokio::sync::watch::channel(false);
    assert!(matches!(runtime.execute_coding("w", &binding, cancel).await.unwrap(), Outcome::Passed(_)));
    let tree = runtime.tree(&binding);
    adapters::git(&tree, &["checkout", "-q", "-b", "moved-by-person"]).await.unwrap();
    std::fs::write(runtime.repository().join(".git/info/exclude"), "mine.txt\n").unwrap();
    std::fs::write(tree.join("mine.txt"), "keep my work").unwrap();
    assert!(runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 20).unwrap());
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    assert!(runtime.submit_now(&runtime.controller(), Request { id: "cancel-provision".into(), workspace: "w".into(),
        expected_revision: state.revision, sequence: 2,
        command: Command::Cancel { item: "one".into(), reason: None } }, 21).unwrap().result.is_ok());
    runtime.pump(22).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Cancelled);
    assert_eq!(std::fs::read_to_string(tree.join("mine.txt")).unwrap(), "keep my work");
    assert_eq!(adapters::git(&tree, &["symbolic-ref", "--short", "HEAD"]).await.unwrap(), "moved-by-person");
    uncertain_provision_without_quiescence_stays_uncertain().await;
}

/// Missing or mismatched settlement means no proof the old Provision stopped. Preserve uncertainty.
async fn uncertain_provision_without_quiescence_stays_uncertain() {
    for foreign in [false, true] {
        let (_dir, mut runtime) = configured(false, "pass").await;
        let definition = runtime.configured_definition().unwrap();
        enqueue(&mut runtime, "w", "one", definition);
        let binding = admitted(&runtime).await;
        if foreign {
            let mut other = binding.clone(); other.generation += 1;
            durable(&runtime.git_settlement(&binding), &serde_json::to_vec(&serde_json::json!({ "binding": other })).unwrap()).unwrap();
        }
        assert!(runtime.observe("w", &binding.effect, Outcome::Uncertain, false, 20).unwrap());
        let state = runtime.state("w").unwrap().unwrap();
        assert!(runtime.submit_now(&runtime.controller(), Request { id: "cancel-provision".into(), workspace: "w".into(),
            expected_revision: state.revision, sequence: 2,
            command: Command::Cancel { item: "one".into(), reason: None } }, 21).unwrap().result.is_ok());
        runtime.pump(22).await.unwrap();
        assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
        assert!(!runtime.tree(&binding).exists(), "recovery must never run Provision again");
    }
}

/// A pinned lifecycle-only Claude file used to be accepted even though it could not receive
/// direction until Stop. Exercise the same persisted native configuration Runtime::open reads.
#[tokio::test]
async fn workflow_native_claude_requires_an_active_steering_hook() {
    let (_dir, runtime, _fake) = super::coding_native::tests::native("pass").await;
    let root = runtime.root.clone();
    let original = runtime.coding.clone().unwrap();
    let CodingHarness::Native { settings: Some(file), .. } = &original.harness else { unreachable!() };
    let path = file.path.clone();
    let settings: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    drop(runtime);
    for fault in ["missing", "not-gating", "foreign-socket", "narrow-matcher", "async", "disabled", "short-timeout"] {
        let mut value = settings.clone();
        match fault {
            "missing" => { value["hooks"].as_object_mut().unwrap().remove("PreToolUse"); }
            "not-gating" => {
                let command = value["hooks"]["PreToolUse"][0]["hooks"][0]["command"].as_str().unwrap().replace(" --gating", "");
                value["hooks"]["PreToolUse"][0]["hooks"][0]["command"] = command.into();
            }
            "foreign-socket" => {
                let command = value["hooks"]["PreToolUse"][0]["hooks"][0]["command"].as_str().unwrap()
                    .replace(root.join("h.sock").to_str().unwrap(), "/fixture/foreign.sock");
                value["hooks"]["PreToolUse"][0]["hooks"][0]["command"] = command.into();
            }
            "narrow-matcher" => value["hooks"]["PreToolUse"][0]["matcher"] = "Read".into(),
            "async" => value["hooks"]["PreToolUse"][0]["hooks"][0]["async"] = true.into(),
            "disabled" => value["disableAllHooks"] = true.into(),
            _ => value["hooks"]["PreToolUse"][0]["hooks"][0]["timeout"] = 0.into(),
        }
        let bytes = serde_json::to_vec(&value).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let mut config = original.clone();
        let CodingHarness::Native { settings: Some(file), .. } = &mut config.harness else { unreachable!() };
        file.digest = digest(&bytes); // Valid pin: refusal must be about registration, not changed bytes.
        std::fs::write(root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(Runtime::open(&root).is_err(), "accepted Claude configuration without active steering: {fault}");
    }
    std::fs::write(path, serde_json::to_vec(&settings).unwrap()).unwrap();
    std::fs::write(root.join("coding.json"), serde_json::to_vec(&original).unwrap()).unwrap();
    Runtime::open(&root).expect("the installed gating hook is accepted");
}

#[tokio::test]
async fn command_build_resumes_after_shutdown_on_its_last_attempt() {
    let (dir, mut runtime) = configured(false, "build-restart").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let before = runtime.state("w").unwrap().unwrap().items["one"].clone();
    assert_eq!(before.definition.stages[before.stage].max_attempts, before.attempt);
    let (stop, signal) = tokio::sync::watch::channel(false);
    let shutdown = async {
        assert!(super::wait_until(tokio::time::Instant::now() + Duration::from_secs(30),
            Duration::from_millis(10), || dir.path().join("started").exists()).await);
        stop.send_replace(true);
    };
    let (result, ()) = tokio::join!(runtime.run(signal), shutdown);
    result.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!(item.phase, Phase::Running);
    assert_eq!((item.stage, item.attempt, &item.run), (before.stage, before.attempt, &before.run));
    assert!(runtime.read_get("w").unwrap()["state"]["items"]["one"]["reason"].as_str()
        .is_some_and(|s| s.contains("interrupted by an app update") && s.contains("resumed")));

    let root = runtime.root.clone();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(100).await.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!(item.phase, Phase::Running);
    assert_eq!(item.stage, before.stage + 1, "the resumed build handed on its existing commit");
}

#[tokio::test]
async fn command_review_resumes_after_restart_on_its_last_attempt() {
    let (dir, mut runtime) = configured(true, "review-restart").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    for time in 2..=5 { runtime.pump(time).await.unwrap(); }
    let before = runtime.state("w").unwrap().unwrap().items["one"].clone();
    let stage = &before.definition.stages[before.stage];
    assert_eq!(stage.kind, StageKind::Review(Reviewer::Dispatch));
    assert_eq!(stage.max_attempts, before.attempt);
    let binding = admitted(&runtime).await;
    let (_cancel, cancelled) = tokio::sync::watch::channel(false);
    let mut run = Box::pin(runtime.execute_coding("w", &binding, cancelled));
    tokio::select! {
        result = run.as_mut() => panic!("review ended before restart: {result:?}"),
        started = super::wait_until(tokio::time::Instant::now() + Duration::from_secs(10),
            Duration::from_millis(10), || dir.path().join("review-started").exists()) => assert!(started),
    }
    assert!(runtime.owner_path(&binding).exists());
    drop(run);
    let root = runtime.root.clone();
    drop(runtime);

    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(100).await.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!(item.phase, Phase::Running);
    assert_eq!((item.stage, item.attempt, &item.run, &item.candidate),
        (before.stage, before.attempt, &before.run, &before.candidate));
    assert_ne!(item.pending, before.pending);
    assert!(item.reason.as_deref().is_some_and(|s| s.contains("review step was interrupted") && s.contains("resumed")));

    runtime.pump(101).await.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!((item.stage, &item.phase), (before.stage + 1, &Phase::Running));
}

#[tokio::test]
async fn command_build_timeout_on_its_last_attempt_fails_without_shutdown() {
    let (_dir, mut runtime) = configured(false, "build-timeout").await;
    let definition = runtime.configured_definition().unwrap();
    assert_eq!(definition.stages[1].max_attempts, 1);
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    runtime.pump(3).await.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!((item.stage, item.attempt, &item.phase), (1, 1, &Phase::Failed));
    assert!(runtime.store.workflow_outbox("w").unwrap().iter()
        .filter(|s| matches!(s.effect.kind, EffectKind::Execute(StageKind::Build)))
        .map(|s| s.dispatch_state.as_str()).eq(["settled"]));
}
