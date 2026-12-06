//! ov-1501: a build or a test waits, saying why on its ticket, while the runner's user is near its process
//! limit; a step that can't be held refuses the hold.
use farcooler_workflow::*;
use std::collections::{BTreeMap, BTreeSet};

fn input(state: &State, command: Command, grant: Grant) -> Input {
    Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: format!("command-{}", state.revision + 1), workspace: state.workspace.clone(),
        expected_revision: state.revision, epoch: state.epoch, source: "fixture".into(),
        source_sequence: state.revision + 1, now_ms: 1000, grant, command }
}
fn stage(id: &str, kind: StageKind) -> Stage {
    Stage { id: id.into(), kind, progression: Progression::Automatic, max_attempts: 2, routes: BTreeMap::new(), limit: 0,
        operation: OperationSpec { adapter_version: "fixture/v1".into(), arguments: vec![id.into()], environment: BTreeMap::new() } }
}
fn definition() -> Definition {
    Definition { machine: None, schema: 1, source: "process-hold/v1".into(), max_reworks: 0, rework_target: None, groups: BTreeMap::new(),
        models: BTreeMap::from([("agent-review".into(), vec!["claude:opus".into()])]), fallbacks: Default::default(), send_backs: None,
        build_folders: None, script_policies: Default::default(), start_policy: None, limits: None, policies: Default::default(),
        stages: vec![stage("provision", StageKind::Provision), stage("build", StageKind::Build), stage("test", StageKind::Check),
            stage("agent-review", StageKind::Review(Reviewer::Agent)), stage("land", StageKind::Land)] }
}
fn evidence(item: &Item) -> Evidence {
    Evidence { candidate: item.candidate.clone().unwrap_or("candidate-a".into()),
        manifest: "sha256:manifest".into(), receipt: "operation-receipt".into(), policy_pin: item.policy_pin.clone() }
}
fn observe(state: &State, outcome: Outcome) -> Input {
    let item = &state.items["item"];
    let effect = item.pending.clone().unwrap();
    input(state, Command::Observe { item: "item".into(), effect: effect.clone(), run: item.run.clone(), fence: item.fence, outcome },
        Grant::Operation { effect, run: item.run.clone(), fence: item.fence })
}
fn at(state: &State) -> &str { let item = &state.items["item"]; &item.definition.stages[item.stage].id }
fn held() -> String {
    format!("resource hold: {PROCESS_LIMIT_WAIT} This user runs 3200 of the 4000 processes macOS allows it.")
}

/// Holding a step leaves it on its stage, running, with a new effect to offer again, and the reason on the ticket.
fn holds(state: State, step_id: &str) -> State {
    let (before, attempt) = (state.items["item"].pending.clone(), state.items["item"].attempt);
    let state = step(&state, &observe(&state, Outcome::ResourceHold(held()))).unwrap().state;
    let item = &state.items["item"];
    assert_eq!((at(&state), &item.phase), (step_id, &Phase::Running));
    assert_ne!(item.pending, before, "the held step is offered again as a new effect");
    assert_eq!(item.attempt, attempt, "a hold spends no attempt");
    assert!(item.start_wait().is_some_and(|why| why.starts_with(PROCESS_LIMIT_WAIT)), "{:?}", item.failure);
    state
}

#[test]
fn a_build_and_a_test_wait_for_room_under_the_process_limit() {
    let definition = definition();
    definition.validate().unwrap();
    let state = State::empty("workspace".into(), 1);
    let enqueue = input(&state, Command::Enqueue { item: "item".into(), definition, policy_pin: "policy-1".into(),
        resource: "repo/branch".into(), dependencies: BTreeSet::new(), initial_candidate: None }, Grant::Controller);
    let mut state = step(&state, &enqueue).unwrap().state;
    state = step(&state, &observe(&state, Outcome::Passed(evidence(&state.items["item"])))).unwrap().state;

    assert_eq!(at(&state), "build");
    state = holds(state, "build");
    state = step(&state, &observe(&state, Outcome::Passed(evidence(&state.items["item"])))).unwrap().state;

    assert_eq!(at(&state), "test");
    state = holds(state, "test");
    // Twice is still a wait, not a spent attempt: the step's two attempts are both still there.
    state = holds(state, "test");
    // A disk hold is a build's alone; on a test it isn't a reason the ticket shows.
    let disk = format!("resource hold: {BUILD_DISK_WAIT} 70 GB is free.");
    let on_disk = step(&state, &observe(&state, Outcome::ResourceHold(disk))).unwrap().state;
    assert_eq!(on_disk.items["item"].start_wait(), None);
    state = step(&state, &observe(&state, Outcome::Passed(evidence(&state.items["item"])))).unwrap().state;
    assert!(state.items["item"].start_wait().is_none(), "the hold's words leave once the step has run");

    // A review isn't held: the hold is refused rather than read as some other outcome.
    assert_eq!(at(&state), "agent-review");
    assert_eq!(step(&state, &observe(&state, Outcome::ResourceHold(held()))).map(|_| ()), Err(Refusal::Invalid));
}
