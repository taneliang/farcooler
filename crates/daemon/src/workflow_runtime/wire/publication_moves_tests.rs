//! A publication never stops every run until the last busy one is quiet (ov-1552).
//!
//! Nov 29: the workflow was republished at 09:55 with a dependency seed. That changed the adapter, so every run had
//! to restart, and the runner held all twelve restarts until no run's step was in flight. Runs on the old publication
//! start nothing, so from 10:15 nothing started, with free slots, until ov-1497's build ended at 11:22:28 and the
//! publication was adopted in that same second (workflow events 8861 and 8862).
use super::*;
use super::super::coding_tests::configured;
use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::AdapterConfiguration};
use farcooler_store::workflow_publication::configuration_pin;

pub(super) struct Board { pub _dir: tempfile::TempDir, pub runtime: Runtime, pub workspace: String, pub config: CodingConfig,
    pub definition: farcooler_workflow::Definition, pub pin: String }

async fn board() -> Board {
    let (dir, fixture) = configured(false, "pass").await;
    let definition = fixture.configured_definition().unwrap();
    board_of(dir, fixture, definition).await
}

pub(super) async fn board_of(dir: tempfile::TempDir, fixture: Runtime, definition: farcooler_workflow::Definition) -> Board {
    let service = crate::service::Service::open_in(dir.path().join("state")).await.unwrap();
    let repository_root = service.store.create_repository_root(service.host_id, dir.path().to_str().unwrap(), 0).unwrap();
    let config = fixture.coding.clone().unwrap();
    let repository = service.store.create_repository(service.host_id, repository_root.id, "private",
        config.repository.join(".git").to_str().unwrap(), "").unwrap();
    let workspace = service.store.ensure_main_workspace(repository.id).unwrap().id.to_string();
    drop(fixture);
    let runtime = Runtime::open_service(&service.root_dir().join("workflow"), service.store.clone()).unwrap();
    let pin = configuration_pin(&definition, Some(&AdapterConfiguration::Coding(config.clone())));
    let board = Board { _dir: dir, runtime, workspace, config, definition, pin };
    board.publish("original", None, board.definition.clone(), board.config.clone());
    board
}

pub(super) fn mutation(id: &str, revision: u64, sequence: u64) -> Mutation { Mutation { id: id.into(), revision, epoch: 1, sequence } }

impl Board {
    pub(super) fn publication(&self, id: &str, expected: Option<String>, definition: farcooler_workflow::Definition, adapter: CodingConfig) -> Action {
        let revision = self.runtime.state(&self.workspace).unwrap().map_or(0, |s| s.revision);
        Action::Publish { reason: None, notifications: None, mutation: mutation(id, revision, 1), expected_pin: expected,
            definition, adapter: Some(Box::new(AdapterConfiguration::Coding(adapter))) }
    }
    pub(super) fn publish(&self, id: &str, expected: Option<String>, definition: farcooler_workflow::Definition, adapter: CodingConfig) {
        let reply = self.runtime.wire_command(&self.workspace, "owner", self.publication(id, expected, definition, adapter)).unwrap();
        assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    }
    pub(super) fn enqueue(&self, key: &str, sequence: u64) {
        let revision = self.runtime.state(&self.workspace).unwrap().map_or(0, |s| s.revision);
        let reply = self.runtime.wire_command(&self.workspace, "owner", Action::Enqueue {
            mutation: mutation(key, revision, sequence), item: key.into(), pin: self.pin.clone() }).unwrap();
        assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    }
    /// The configuration with `change` made, and the definition re-pinned to it.
    pub(super) fn changed(&self, change: impl FnOnce(&mut CodingConfig)) -> (farcooler_workflow::Definition, CodingConfig) {
        let mut next = self.config.clone();
        change(&mut next);
        (crate::workflow_starter::repin_definition(&self.definition, &self.config, &next).unwrap(), next)
    }
}

fn seed(config: &mut CodingConfig) {
    // Any command the runner can read will do: the fixture's own check is one.
    config.dependency_seed = Some(config.checks[0].clone());
}

#[tokio::test]
async fn a_dependency_seed_publication_restarts_no_run() {
    let board = board().await;
    board.enqueue("ov-1", 1);
    board.enqueue("ov-2", 2);
    let (definition, next) = board.changed(seed);
    let publication = board.publication("seed", Some(board.pin.clone()), definition.clone(), next.clone());
    assert_eq!(board.runtime.publication_preview(&board.workspace, "owner", &publication).unwrap().len(), 0,
        "the seed only warms a builder's cache, so no run starts over");
    // A check these runs have yet to reach waits for them there (ov-1906). Another landing target doesn't.
    let (checked, checks) = board.changed(|c| c.checks[0].argv.push("another argument".into()));
    let ahead = board.publication("check", Some(board.pin.clone()), checked, checks);
    assert_eq!(board.runtime.publication_preview(&board.workspace, "owner", &ahead).unwrap().len(), 0);
    let (elsewhere, target) = board.changed(|c| c.landing_ref = "refs/heads/elsewhere".into());
    let restarting = board.publication("target", Some(board.pin.clone()), elsewhere, target);
    let why = board.runtime.publication_preview(&board.workspace, "owner", &restarting).unwrap();
    assert_eq!(why.len(), 2, "{why:?}");
    assert!(why["ov-1"].contains("landing target"), "{why:?}");

    board.publish("seed", Some(board.pin.clone()), definition.clone(), next.clone());
    assert!(board.runtime.adopt_publication(&board.workspace, 3).unwrap());
    let state = board.runtime.state(&board.workspace).unwrap().unwrap();
    let published = board.runtime.store.workflow_configuration(&board.workspace).unwrap().unwrap().pin;
    for key in ["ov-1", "ov-2"] {
        assert_eq!(state.items[key].policy_pin, published, "{key} carried onto the seeded publication");
        assert!(state.items[key].history.is_empty(), "{key} kept its run");
    }
}

#[tokio::test]
async fn a_publication_moves_quiet_runs_while_another_run_is_busy() {
    let board = board().await;
    board.enqueue("ov-1", 1);
    // ov-1's step is in flight: what ov-1497's build was on Nov 29.
    let state = board.runtime.state(&board.workspace).unwrap().unwrap();
    let step = board.runtime.store.workflow_outbox(&board.workspace).unwrap().into_iter().find(|s| s.active).unwrap();
    let claim = board.runtime.store.workflow_claim_effect(&board.workspace, &step.effect.id, "busy", state.revision,
        state.epoch, 10, 100).unwrap().unwrap();
    assert!(board.runtime.store.workflow_admit_effect(&claim, 10).unwrap());
    board.enqueue("ov-2", 2);
    let (definition, next) = board.changed(|c| c.checks[0].argv.push("another argument".into()));
    board.publish("check", Some(board.pin.clone()), definition, next);
    let published = board.runtime.store.workflow_configuration(&board.workspace).unwrap().unwrap().pin;

    // Before ov-1552 nothing moved here, and nothing moved until ov-1's step ended.
    assert!(board.runtime.adopt_publication(&board.workspace, 3).unwrap(), "the quiet run moves at once");
    let state = board.runtime.state(&board.workspace).unwrap().unwrap();
    assert_eq!(state.items["ov-2"].policy_pin, published);
    assert_eq!(state.items["ov-1"].policy_pin, board.pin, "the busy run moves when its step ends");
    let moved = board.runtime.store.workflow_outbox(&board.workspace).unwrap().into_iter()
        .find(|s| s.active && s.effect.item == "ov-2").unwrap();
    assert!(!places::waits_to_move(&moved.effect, &state.items["ov-2"], Some(&published)),
        "ov-2's next step may take a free slot");

    // `workflow get` says what holds the busy run, and never lists it as waiting for a slot.
    let read = board.runtime.read_get(&board.workspace).unwrap();
    let moving = &read["places"]["moving"];
    assert!(moving["ov-1"].as_str().unwrap().contains("when its current step ends"), "{moving}");
    assert!(moving.get("ov-2").is_none(), "{moving}");
    assert!(read["places"]["waiting"].as_array().unwrap().iter().all(|row| row["item"] != "ov-1"), "{read}");

    // The plan reads the stored run, so it says the same in its own words instead of a place in line.
    let mut stored = board.runtime.store.workflow_state(&board.workspace).unwrap().unwrap();
    let held = stored.items.get_mut("ov-2").unwrap();
    held.phase = Phase::WaitingSlot;
    assert!(!places::project_move_wait(Some(&published), held), "a moved run waits only for its slot");
    held.policy_pin = board.pin.clone();
    assert!(places::project_move_wait(Some(&published), held));
    // The plan's run reason falls back to this text (`plan_run::run_of`).
    assert_eq!(held.execution.as_ref().map(|view| view.text.as_str()), Some(places::PLAN_WAITS_TO_MOVE));
}

/// ov-1872: ov-1739's run restarted on a new publication after main had moved. Its build kept the branch it had, made
/// before the run's new base, and ended well; "the base isn't in this branch" then read as a failed git command, so the
/// step was Uncertain at every look.
#[tokio::test]
async fn ov_1872_a_restarted_build_whose_branch_is_behind_its_new_base_fails_and_runs_again() {
    let mut board = board().await;
    board.enqueue("ov-1", 1);
    let tree = board.runtime.item_tree(&board.workspace, "ov-1");
    let git = |dir: PathBuf, args: &[&str]| {
        let mut all = vec!["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false"];
        all.extend(args);
        let done = std::process::Command::new("git").arg("-C").arg(&dir).args(all).output().unwrap();
        assert!(done.status.success(), "{args:?}: {done:?}");
        String::from_utf8(done.stdout).unwrap().trim().to_owned()
    };
    // Only the worktree is made before the workflow changes.
    let adapter = super::super::scripted_adapter::Adapter::of(board._dir.path());
    board.runtime.pump(2).await.unwrap();
    let outbox = board.runtime.store.workflow_outbox(&board.workspace).unwrap();
    let step = outbox.iter().find(|s| s.active).unwrap();
    assert_eq!(step.effect.kind, EffectKind::Execute(StageKind::Build));
    assert!(tree.exists());

    // Main moves, then the workflow changes: the new run's base is the moved main, and its checkout is the old one.
    let repo = board.config.repository.clone();
    let old = git(repo.clone(), &["rev-parse", &board.config.landing_ref]);
    let moved = git(repo.clone(), &["commit-tree", &format!("{old}^{{tree}}"), "-p", &old, "-m", "main moved"]);
    git(repo, &["update-ref", &board.config.landing_ref, &moved]);
    let (mut definition, next) = board.changed(|c| c.checks[0].argv.push("another argument".into()));
    // Another schema restarts a run wherever it is.
    definition.schema = 2;
    board.publish("check", Some(board.pin.clone()), definition, next);
    assert!(board.runtime.adopt_publication(&board.workspace, 3).unwrap());

    // The first build leaves the branch where it was; the second brings it onto the base, as its brief asks.
    let builds = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let (counted, base) = (builds.clone(), moved.clone());
    adapter.before("build", super::super::scripted_adapter::step(move |call| {
        let (counted, base) = (counted.clone(), base.clone());
        async move {
            if counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 { return None; }
            assert_eq!(call.var("FARCOOLER_BASE").as_deref(), Some(base.as_str()));
            git(call.path("."), &["merge", "--quiet", "-m", "onto the base", &base]);
            Some(0)
        }
    }));
    // This fixture's build has one attempt, so it waits for the orchestrator's retry once it fails.
    let mut said = None;
    for time in 4..40 {
        board.runtime.pump(time).await.unwrap();
        let state = board.runtime.state(&board.workspace).unwrap().unwrap();
        let item = &state.items["ov-1"];
        assert_ne!(item.phase, Phase::Uncertain, "{:?}", item.failure);
        if item.candidate.is_some() { break; }
        if item.phase == Phase::Failed {
            assert!(said.is_none(), "{:?}", item.failure);
            said = item.failure.clone();
            board.runtime.internal(&board.workspace, Command::Retry { item: "ov-1".into() }, Grant::Controller, time).unwrap();
        }
    }
    let state = board.runtime.state(&board.workspace).unwrap().unwrap();
    let item = &state.items["ov-1"];
    assert!(item.candidate.is_some(), "the second build passes: {item:?}");
    assert_eq!(builds.load(std::sync::atomic::Ordering::SeqCst), 2);
    git(tree, &["merge-base", "--is-ancestor", &moved, item.candidate.as_deref().unwrap()]);
    let said = said.expect("the first build's failure is on the ticket");
    assert!(said.contains(&moved) && said.contains("isn't in the build's branch"), "{said}");
}
