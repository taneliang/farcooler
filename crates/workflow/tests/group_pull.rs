//! ov-1600: a ticket can be held or pulled from a landing group that has left but not pushed. Private fixtures only.
use farcooler_workflow::*;
use std::collections::{BTreeMap, BTreeSet};

struct Log { state: State, inputs: Vec<Input>, holds: BTreeMap<String, String> }
impl Log {
    fn new() -> Self { Self { state: State::empty("workspace".into(), 1), inputs: vec![], holds: BTreeMap::new() } }
    fn try_run(&mut self, command: Command, grant: Grant) -> Result<Transition, Refusal> {
        let s = &self.state;
        let input = Input { landing_holds: self.holds.clone(), busy_resources: BTreeSet::new(), schema: 1,
            id: format!("command-{}", s.revision + 1), workspace: s.workspace.clone(), expected_revision: s.revision,
            epoch: s.epoch, source: "fixture".into(), source_sequence: s.revision + 1, now_ms: 1000, grant, command };
        let transition = step(&self.state, &input)?;
        self.state = transition.state.clone(); self.inputs.push(input);
        Ok(transition)
    }
    fn run(&mut self, command: Command) -> Transition { self.try_run(command, Grant::Controller).unwrap() }
    fn evidence(&self, item: &str) -> Evidence {
        let i = &self.state.items[item];
        Evidence { candidate: i.candidate.clone().unwrap_or(format!("cand-{item}")), manifest: "m".into(),
            receipt: "r".into(), policy_pin: i.policy_pin.clone() }
    }
    fn outcome(&mut self, item: &str, outcome: Outcome) -> Transition {
        let i = &self.state.items[item];
        let (effect, run, fence) = (i.pending.clone().unwrap(), i.run.clone(), i.fence);
        self.try_run(Command::Observe { item: item.into(), effect: effect.clone(), run: run.clone(), fence, outcome },
            Grant::Operation { effect, run, fence }).unwrap()
    }
    fn pass(&mut self, item: &str) -> Transition { let e = self.evidence(item); self.outcome(item, Outcome::Passed(e)) }
    fn stopped(&mut self, item: &str) -> Transition {
        let operation = self.state.items[item].stopping.clone().unwrap();
        self.outcome(item, Outcome::Stopped { operation, receipt: "quiet".into() })
    }
    fn join(&mut self, item: &str) {
        self.run(Command::Enqueue { item: item.into(), definition: ticket(), policy_pin: "policy-1".into(),
            resource: format!("res-{item}"), dependencies: BTreeSet::new(), initial_candidate: None });
        while self.state.items[item].phase != Phase::WaitingJoin { self.pass(item); }
    }
    /// One group holding all of `items`, departed and at its landing check.
    fn departed(&mut self, items: &[&str]) -> String {
        self.join("ahead");
        self.run(Command::Queue { item: "ahead".into() });
        for item in items { self.join(item); self.run(Command::Queue { item: (*item).into() }); }
        let ahead = self.state.items["ahead"].grouped_in.clone().unwrap();
        for _ in 0..4 { self.pass(&ahead); }
        let group = self.state.items[items[0]].grouped_in.clone().unwrap();
        self.pass(&group); self.pass(&group);
        assert_eq!((self.stage(&group), self.phase(&group)), ("gate".into(), Phase::Running));
        group
    }
    fn stage(&self, item: &str) -> String { let i = &self.state.items[item]; i.definition.stages[i.stage].id.clone() }
    fn phase(&self, item: &str) -> Phase { self.state.items[item].phase.clone() }
    fn members(&self, group: &str) -> Vec<&str> { self.state.items[group].members.iter().map(|m| m.item.as_str()).collect() }
    fn open_groups(&self) -> usize {
        self.state.items.values().filter(|i| i.group_of.is_some() && !matches!(i.phase, Phase::Done | Phase::Cancelled)).count()
    }
    fn replays(&self) {
        let mut state = State::empty("workspace".into(), 1);
        for input in &self.inputs { state = step(&state, input).unwrap().state; }
        assert_eq!(digest(&state), digest(&self.state));
    }
}
fn stage(id: &str, kind: StageKind) -> Stage {
    Stage { id: id.into(), kind, progression: Progression::Automatic, max_attempts: 1,
        operation: OperationSpec { adapter_version: "fixture/v1".into(), arguments: vec![id.into()], environment: BTreeMap::new() },
        routes: BTreeMap::new(), limit: 0 }
}
/// provision, build, check, join(landing); the group takes the base, folds, gates and pushes.
fn ticket() -> Definition {
    let mut d = Definition::coding();
    d.schema = 2; d.max_reworks = 0; d.rework_target = None;
    d.stages.truncate(3);
    d.stages.push(stage("join", StageKind::Join { group: "landing".into(), adopt: true }));
    let steps = vec![stage("base", StageKind::AwaitBase), stage("fold", StageKind::Fold),
        stage("gate", StageKind::Check), stage("push", StageKind::Push)];
    d.groups.insert("landing".into(), GroupDef { limit: Some(4), exclusive: "ref:origin:main".into(), steps });
    assert_eq!(d.validate(), Ok(()));
    d
}

#[test]
fn holding_the_only_ticket_of_a_departed_group_cancels_the_group_and_keeps_the_ticket_out() {
    let mut log = Log::new();
    let group = log.departed(&["a"]);
    let t = log.run(Command::Hold { item: "a".into() });
    assert_eq!((log.phase("a"), log.state.items["a"].grouped_in.clone()), (Phase::Held, None));
    assert_eq!(log.phase(&group), Phase::Cancelling, "its check is still running");
    assert!(t.effects.iter().any(|e| e.item == group && matches!(e.kind, EffectKind::Stop { .. })));
    // The regroup race: nothing may take the ticket back, before the stop lands or after.
    assert!(log.try_run(Command::Queue { item: "a".into() }, Grant::Controller).is_err());
    log.stopped(&group);
    assert_eq!(log.phase(&group), Phase::Cancelled);
    assert_eq!(log.phase("a"), Phase::Held);
    assert!(log.try_run(Command::Queue { item: "a".into() }, Grant::Controller).is_err());
    assert_eq!(log.open_groups(), 0);
    log.run(Command::ResumeTicket { item: "a".into() });
    assert_eq!(log.phase("a"), Phase::WaitingJoin);
    log.run(Command::Queue { item: "a".into() });
    assert_eq!(log.phase("a"), Phase::Joined);
    log.replays();
}

#[test]
fn holding_one_of_two_restarts_the_group_without_it() {
    let mut log = Log::new();
    let group = log.departed(&["a", "b"]);
    let old = log.state.items[&group].clone();
    log.run(Command::Hold { item: "a".into() });
    assert_eq!(log.members(&group), ["b"]);
    assert_eq!(log.phase(&group), Phase::Cancelling, "the check of the old candidate is stopped first");
    assert_eq!(log.phase("b"), Phase::Joined);
    let t = log.stopped(&group);
    let now = &log.state.items[&group];
    assert_eq!((log.stage(&group), now.phase.clone(), now.candidate.clone()), ("base".into(), Phase::Running, None));
    assert!(now.fence > old.fence && now.run != old.run);
    let effect = t.effects.iter().find(|e| e.item == group).unwrap();
    assert_eq!(effect.members.iter().map(|m| m.item.as_str()).collect::<Vec<_>>(), ["b"]);
    assert_eq!(log.phase("a"), Phase::Held);
    log.replays();
}

#[test]
fn a_member_leaves_a_group_during_its_landing_check() {
    let mut log = Log::new();
    let group = log.departed(&["a", "b"]);
    log.run(Command::Leave { item: "a".into() });
    assert_eq!((log.phase("a"), log.state.items["a"].grouped_in.clone()), (Phase::WaitingJoin, None));
    assert_eq!(log.members(&group), ["b"]);
    // A second pull while the group is still stopping empties it: it ends rather than restarting.
    log.run(Command::Leave { item: "b".into() });
    log.stopped(&group);
    assert_eq!(log.phase(&group), Phase::Cancelled);
    assert_eq!((log.phase("a"), log.phase("b")), (Phase::WaitingJoin, Phase::WaitingJoin));
    log.replays();
}

#[test]
fn a_member_can_be_pulled_from_a_group_that_is_already_being_cancelled() {
    let mut log = Log::new();
    let group = log.departed(&["a", "b"]);
    log.run(Command::Cancel { item: group.clone(), reason: None });
    log.run(Command::Hold { item: "a".into() });
    log.stopped(&group);
    assert_eq!((log.phase(&group), log.phase("a"), log.phase("b")), (Phase::Cancelled, Phase::Held, Phase::WaitingJoin));
    log.replays();
}

#[test]
fn a_group_whose_push_waits_for_the_target_is_rebuilt_without_the_pulled_ticket() {
    let mut log = Log::new();
    let group = log.departed(&["a", "b"]);
    log.pass(&group);
    assert_eq!(log.stage(&group), "push");
    // The push was never sent: the target is held, so the group waits at it.
    log.holds.insert("ref:origin:main".into(), "The target's CI is red.".into());
    log.outcome(&group, Outcome::LandingHeld);
    assert_eq!((log.stage(&group), log.phase(&group)), ("push".into(), Phase::Blocked));
    log.run(Command::Leave { item: "a".into() });
    let now = &log.state.items[&group];
    assert_eq!((log.stage(&group), now.candidate.clone()), ("base".into(), None), "the folded candidate held a's commits");
    assert_eq!(log.members(&group), ["b"]);
    log.holds.clear();
    log.run(Command::Advance);
    assert_eq!(log.phase(&group), Phase::Running);
    log.replays();
}

#[test]
fn nothing_is_pulled_while_the_push_may_be_in_flight_or_has_landed() {
    let mut log = Log::new();
    let group = log.departed(&["a"]);
    log.pass(&group);
    assert_eq!((log.stage(&group), log.phase(&group)), ("push".into(), Phase::Running));
    for command in [Command::Hold { item: "a".into() }, Command::Leave { item: "a".into() }] {
        let refused = log.try_run(command, Grant::Controller).unwrap_err();
        assert!(matches!(&refused, Refusal::TicketControl(why) if why.contains("push")), "{refused:?}");
    }
    assert_eq!(log.members(&group), ["a"]);
}
