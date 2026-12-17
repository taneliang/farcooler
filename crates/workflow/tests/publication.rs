//! ov-1906: what the reducer does with a publication: runs carry by step id, and a landing group starts over in place.
use farcooler_workflow::*;
use std::collections::{BTreeMap, BTreeSet};

struct Log { state: State, inputs: Vec<Input> }
impl Log {
    fn new() -> Self { Self { state: State::empty("workspace".into(), 1), inputs: vec![] } }
    fn run_as(&mut self, command: Command, grant: Grant) -> Result<Transition, Refusal> {
        let revision = self.state.revision;
        let input = Input { landing_holds: BTreeMap::new(), busy_resources: BTreeSet::new(), schema: 1, id: format!("command-{revision}"),
            workspace: "workspace".into(), expected_revision: revision, epoch: 1, source: "fixture".into(),
            source_sequence: revision + 1, now_ms: 1000, grant, command };
        let transition = step(&self.state, &input)?;
        self.state = transition.state.clone();
        self.inputs.push(input);
        Ok(transition)
    }
    fn run(&mut self, command: Command) -> Transition { self.run_as(command, Grant::Controller).unwrap() }
    fn pass(&mut self, id: &str) {
        let i = self.state.items[id].clone();
        let (effect, run, fence) = (i.pending.unwrap(), i.run, i.fence);
        let outcome = Outcome::Passed(Evidence { candidate: i.candidate.unwrap_or(format!("cand-{id}")), manifest: "m".into(),
            receipt: "r".into(), policy_pin: i.policy_pin });
        self.run_as(Command::Observe { item: id.into(), effect: effect.clone(), run: run.clone(), fence, outcome },
            Grant::Operation { effect, run, fence }).unwrap();
    }
    /// Two tickets in one landing group that waits to start its gate.
    fn at_gate() -> (Self, String) {
        let mut log = Self::new();
        for item in ["a", "b", "c"] {
            log.run(Command::Enqueue { item: item.into(), definition: ticket(), policy_pin: "policy-1".into(),
                resource: format!("res-{item}"), dependencies: BTreeSet::new(), initial_candidate: None });
            while log.state.items[item].phase != Phase::WaitingJoin { log.pass(item); }
            log.run(Command::Queue { item: item.into() });
        }
        let ahead = log.state.items["a"].grouped_in.clone().unwrap();
        for _ in 0..4 { log.pass(&ahead); }
        let group = log.state.items["b"].grouped_in.clone().unwrap();
        log.pass(&group); log.pass(&group);
        assert_eq!((log.step(&group), log.state.items[&group].members.len()), ("gate", 2));
        (log, group)
    }
    fn step(&self, id: &str) -> &str { let i = &self.state.items[id]; &i.definition.stages[i.stage].id }
    fn adopt(&mut self, definition: Definition, items: &[(&str, bool)]) -> Result<Transition, Refusal> {
        let why = items.iter().filter(|(_, restart)| *restart).map(|(id, _)| (id.to_string(), "Step gate changed.".to_string())).collect();
        self.run_as(Command::AdoptPublication { definition, policy_pin: "policy-2".into(), why,
            items: items.iter().map(|(id, restart)| (id.to_string(), *restart)).collect() }, Grant::Controller)
    }
    fn replays(&self) {
        let state = self.inputs.iter().fold(State::empty("workspace".into(), 1), |state, input| step(&state, input).unwrap().state);
        assert_eq!(state, self.state);
    }
}
fn stage(id: &str, kind: StageKind) -> Stage {
    Stage { id: id.into(), kind, progression: Progression::Automatic, max_attempts: 1, routes: BTreeMap::new(), limit: 0,
        operation: OperationSpec { adapter_version: "fixture/v1".into(), arguments: vec![id.into()], environment: BTreeMap::new() } }
}
/// provision, build, check, join(landing); the group takes the base, folds, gates and pushes.
fn ticket() -> Definition {
    let mut d = Definition::coding();
    d.schema = 2; d.max_reworks = 0; d.rework_target = None;
    d.stages.truncate(3);
    d.stages.push(stage("join", StageKind::Join { group: "landing".into(), adopt: true }));
    let steps = vec![stage("base", StageKind::AwaitBase), stage("fold", StageKind::Fold), stage("gate", StageKind::Check), stage("push", StageKind::Push)];
    d.groups.insert("landing".into(), GroupDef { limit: Some(4), exclusive: "ref:origin:main".into(), steps });
    d
}

#[test]
fn a_run_stays_at_its_step_when_steps_are_added_around_it() {
    let mut log = Log::new();
    log.run(Command::Enqueue { item: "a".into(), definition: ticket(), policy_pin: "policy-1".into(), resource: "r".into(),
        dependencies: BTreeSet::new(), initial_candidate: None });
    log.pass("a"); log.pass("a");
    let (at, pending) = (log.step("a").to_string(), log.state.items["a"].pending.clone());
    let mut next = ticket();
    next.stages.insert(2, stage("lint", StageKind::Check));
    next.stages.insert(4, stage("audit", StageKind::Check));
    let moved = log.adopt(next, &[("a", false)]).unwrap();
    assert_eq!((log.step("a"), log.state.items["a"].stage), (at.as_str(), 3));
    assert_ne!(log.state.items["a"].pending, pending, "the step that had not started is asked for again");
    assert_eq!(moved.effects.len(), 1);
    assert_eq!(moved.effects[0].policy_pin, "policy-2");
    log.pass("a");
    assert_eq!(log.step("a"), "audit");
    log.replays();
}

#[test]
fn a_landing_group_starts_over_with_its_tickets_and_only_restarting_tickets_leave_it() {
    let mut next = ticket();
    next.groups.get_mut("landing").unwrap().steps[2].operation.arguments = vec!["stricter".into()];
    let (mut log, group) = Log::at_gate();
    log.adopt(next.clone(), &[(&group, true), ("b", false), ("c", false)]).unwrap();
    assert_eq!((log.step(&group), log.state.items[&group].members.len()), ("base", 2));
    assert!(log.state.items[&group].candidate.is_none() && log.state.items[&group].reason.as_deref().unwrap().contains("Step gate changed."));
    assert!(["b", "c"].iter().all(|t| log.state.items[*t].phase == Phase::Joined && log.state.items[*t].history.is_empty()));
    for _ in 0..4 { log.pass(&group); }
    log.run(Command::Advance);
    assert_eq!(log.state.archive["b"].phase, Phase::Done);
    log.replays();

    let (mut log, group) = Log::at_gate();
    assert_eq!(log.adopt(next.clone(), &[("b", true)]).unwrap_err(), Refusal::Phase, "a ticket can't restart inside its group");
    log.adopt(next, &[(&group, true), ("b", true), ("c", false)]).unwrap();
    assert_eq!(log.state.items[&group].phase, Phase::Cancelled);
    let (b, c) = (&log.state.items["b"], &log.state.items["c"]);
    assert_eq!((b.stage, b.history.len()), (0, 1));
    assert!(b.history[0].reason.as_deref().unwrap().contains("Step gate changed."));
    assert_eq!((&c.phase, c.history.len()), (&Phase::WaitingJoin, 0), "its own work stands");
    log.replays();
}
