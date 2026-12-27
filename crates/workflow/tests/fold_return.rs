//! A ticket returned by a fold conflict lands first and spends no send-back (ov-1542). Private fixtures only.
use farcooler_workflow::*;
use farcooler_workflow::templates::{Gate, Pins, Plan, Template, build};
use std::collections::{BTreeMap, BTreeSet};


struct Log { state: State, inputs: Vec<Input>, now: i64 }
impl Log {
    fn new() -> Self { Self { state: State::empty("workspace".into(), 1), inputs: vec![], now: 1000 } }
    fn input(&self, command: Command, grant: Grant) -> Input {
        let s = &self.state;
        Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: format!("command-{}", s.revision + 1),
            workspace: s.workspace.clone(), expected_revision: s.revision, epoch: s.epoch,
            source: "fixture".into(), source_sequence: s.revision + 1, now_ms: self.now, grant, command }
    }
    fn try_run(&mut self, command: Command, grant: Grant) -> Result<Transition, Refusal> {
        let input = self.input(command, grant);
        let transition = step(&self.state, &input)?;
        assert_eq!(step(&self.state, &input).unwrap(), transition, "a step is a pure function");
        self.state = transition.state.clone(); self.inputs.push(input);
        Ok(transition)
    }
    fn run(&mut self, command: Command, grant: Grant) -> Transition { self.try_run(command, grant).unwrap() }
    fn enqueue(&mut self, item: &str, definition: Definition) {
        self.run(Command::Enqueue { item: item.into(), definition, policy_pin: "policy-1".into(),
            resource: format!("res-{item}"), dependencies: BTreeSet::new(), initial_candidate: None }, Grant::Controller);
    }
    fn evidence(&self, item: &str) -> Evidence {
        let i = &self.state.items[item];
        Evidence { candidate: i.candidate.clone().unwrap_or(format!("cand-{item}")), manifest: "m".into(),
            receipt: "r".into(), policy_pin: i.policy_pin.clone() }
    }
    fn outcome(&mut self, item: &str, outcome: Outcome) -> Transition { self.try_outcome(item, outcome).unwrap() }
    fn try_outcome(&mut self, item: &str, outcome: Outcome) -> Result<Transition, Refusal> {
        let i = &self.state.items[item];
        let (effect, run, fence) = (i.pending.clone().unwrap(), i.run.clone(), i.fence);
        self.try_run(Command::Observe { item: item.into(), effect: effect.clone(), run: run.clone(), fence, outcome },
            Grant::Operation { effect, run, fence })
    }
    fn pass(&mut self, item: &str) -> Transition { let e = self.evidence(item); self.outcome(item, Outcome::Passed(e)) }
    fn reject(&mut self, item: &str) -> Transition { let e = self.evidence(item); self.outcome(item, Outcome::Rejected(e)) }
    fn queue(&mut self, item: &str) -> Transition { self.run(Command::Queue { item: item.into() }, Grant::Controller) }
    fn stage(&self, item: &str) -> String {
        let i = &self.state.items[item]; i.definition.stages[i.stage].id.clone()
    }
    fn group_of(&self, member: &str) -> String { self.state.items[member].grouped_in.clone().unwrap() }
    fn replay_digest(&self) -> String {
        let mut state = State::empty("workspace".into(), 1);
        for input in &self.inputs { state = step(&state, input).unwrap().state; }
        digest(&state)
    }
}
fn action(id: &str) -> Stage {
    Stage { id: id.into(), kind: StageKind::Action(id.into()), progression: Progression::Automatic, max_attempts: 1,
        operation: OperationSpec { adapter_version: "fixture/v1".into(), arguments: vec![id.into()], environment: BTreeMap::new() },
        routes: BTreeMap::new(), limit: 0 }
}
/// provision, build, check, join(landing), tidy. The landing group folds and gates what it holds.
fn ticket() -> Definition {
    let mut d = Definition::coding();
    d.schema = 2; d.max_reworks = 0; d.rework_target = None;
    d.stages.truncate(3);
    d.stages[2].routes.insert("rejected".into(), Target::Step("stage-1".into()));
    d.stages[2].limit = 2;
    let mut join = action("join"); join.kind = StageKind::Join { group: "landing".into(), adopt: true };
    join.routes.insert("rejected".into(), Target::Step("stage-1".into())); join.limit = 1;
    let mut tidy = action("tidy"); tidy.kind = StageKind::Ci;
    d.stages.push(join); d.stages.push(tidy);
    let base = action("base");
    let mut fold = action("fold");
    fold.routes.insert("conflict".into(), Target::Split { step: "base".into(), otherwise: Box::new(Target::Fail) });
    let mut gate = action("gate"); gate.kind = StageKind::Check;
    gate.routes.insert("rejected".into(), Target::Split { step: "base".into(), otherwise: Box::new(Target::Fail) });
    d.groups.insert("landing".into(), GroupDef { limit: Some(2), exclusive: "ref:origin:main".into(), steps: vec![base, fold, gate] });
    d
}
fn verb(id: &str, kind: StageKind) -> Stage { let mut s = action(id); s.kind = kind; s }
/// The batched push as a group of verbs with no routes at all: every label but `passed` falls to `Fail`.
fn verb_ticket() -> Definition {
    let mut d = ticket();
    let g = d.groups.get_mut("landing").unwrap();
    g.steps = vec![verb("base", StageKind::AwaitBase), verb("fold", StageKind::Fold), verb("gate", StageKind::Run),
        verb("push", StageKind::Push), verb("ci", StageKind::AwaitCi)];
    d
}
fn verb_group(log: &mut Log, definition: Definition) -> String {
    log.enqueue("a", definition);
    while log.state.items["a"].phase != Phase::WaitingJoin { log.pass("a"); }
    log.queue("a");
    log.group_of("a")
}
/// Walk the group to the named step, passing every step before it.
fn walk_to(log: &mut Log, group: &str, step: &str) {
    while log.stage(group) != step {
        let e = Evidence { candidate: "f".repeat(40), ..log.evidence(group) };
        let kind = log.state.items[group].definition.stages[log.state.items[group].stage].kind.clone();
        let e = if matches!(kind, StageKind::AwaitBase | StageKind::Fold) { e } else { log.evidence(group) };
        log.outcome(group, Outcome::Passed(e));
    }
}

/// A conflict at the fold of `group`, in the named files.
fn conflict(log: &mut Log, group: &str, files: &[&str]) {
    walk_to(log, group, "fold");
    let e = log.evidence(group);
    log.outcome(group, Outcome::FoldConflict { members: None, evidence: e, files: files.iter().map(|f| f.to_string()).collect() });
}
fn rebuild_and_queue(log: &mut Log, item: &str) {
    while log.state.items[item].phase != Phase::WaitingJoin { log.pass(item); }
    log.queue(item);
}

#[test]
fn a_ticket_returned_by_a_fold_conflict_lands_ahead_of_groups_queued_later() {
    let mut log = Log::new();
    let first = verb_group(&mut log, verb_ticket());
    // Another ticket takes the landing target while "a" rebuilds, and two more queue behind it.
    conflict(&mut log, &first, &["state.rs"]);
    assert!(log.state.items["a"].goes_first());
    for name in ["x", "b", "c"] {
        log.enqueue(name, verb_ticket());
        while log.state.items[name].phase != Phase::WaitingJoin { log.pass(name); }
        log.queue(name);
    }
    let running = log.group_of("x");
    assert_eq!(log.state.items[&running].phase, Phase::Running);
    let waiting = log.group_of("b");
    assert_eq!(log.group_of("c"), waiting, "the second group is full");
    // "a" is rebuilt and re-reviewed after them, so its group is the newest.
    rebuild_and_queue(&mut log, "a");
    let returned = log.group_of("a");
    assert!(returned > waiting, "{returned} opened after {waiting}");
    assert_eq!(log.state.items[&returned].phase, Phase::Blocked);
    assert_eq!(log.state.items["a"].fold_return_note(&log.state), Some("Waiting to land again after a conflict with main. It goes first in the landing queue."));
    // The target frees: the returned ticket's group takes it, not the older one.
    conflict(&mut log, &running, &["lib.rs"]);
    assert_eq!(log.state.items[&returned].phase, Phase::Running, "the conflicted ticket lands first");
    assert_eq!(log.state.items[&waiting].phase, Phase::Blocked, "the ticket that queued earlier waits");
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn a_group_without_a_returned_ticket_still_goes_oldest_first() {
    let mut log = Log::new();
    let first = verb_group(&mut log, verb_ticket());
    for name in ["b", "c", "d"] {
        log.enqueue(name, verb_ticket());
        while log.state.items[name].phase != Phase::WaitingJoin { log.pass(name); }
        log.queue(name);
    }
    let (older, newer) = (log.group_of("c"), log.group_of("d"));
    assert!(older < newer);
    conflict(&mut log, &first, &["lib.rs"]);
    // "a" returned and is rebuilding; of the two waiting groups the older goes.
    let _ = (&older, &newer);
    let phases = (log.state.items[&older].phase.clone(), log.state.items[&newer].phase.clone());
    assert_eq!(phases.0, Phase::Running);
    assert_eq!(phases.1, Phase::Blocked);
}

#[test]
fn fold_conflicts_spend_no_send_back_and_fail_only_past_their_own_limit_naming_the_files() {
    let mut log = Log::new();
    let mut definition = verb_ticket();
    definition.stages[3].limit = 0; definition.stages[3].routes.clear();
    let mut group = verb_group(&mut log, definition);
    for round in 1..=MAX_FOLD_RETURNS {
        conflict(&mut log, &group, &["coding_native.rs", "state.rs"]);
        let ticket = &log.state.items["a"];
        assert_eq!(ticket.phase, Phase::Running, "round {round}: back to build, not failed");
        assert_eq!(ticket.counted_send_backs(), 0);
        rebuild_and_queue(&mut log, "a");
        group = log.group_of("a");
    }
    conflict(&mut log, &group, &["coding_native.rs", "state.rs"]);
    let ticket = &log.state.items["a"];
    assert_eq!(ticket.phase, Phase::Failed);
    let reason = ticket.failed_reason().unwrap();
    assert!(reason.contains("coding_native.rs") && reason.contains("state.rs"), "{reason}");
    assert!(reason.contains(&format!("{MAX_FOLD_RETURNS} times")), "{reason}");
    // The orchestrator restarts it by hand: that one send-back answers the conflict, so it spends none of the limit.
    log.run(Command::SendBack { item: "a".into(), reason: "Rebase onto main again.".into() }, Grant::Controller);
    let ticket = &log.state.items["a"];
    assert_eq!((ticket.sent_back.len(), ticket.counted_send_backs()), (1, 0));
    assert!(ticket.goes_first(), "it still lands first once rebuilt");
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn an_earlier_conflict_does_not_lift_the_send_back_limit_or_the_front_place() {
    let mut log = Log::new();
    let mut definition = verb_ticket();
    definition.stages[3].limit = 0; definition.stages[3].routes.clear();
    let group = verb_group(&mut log, definition);
    conflict(&mut log, &group, &["state.rs"]);
    assert!(log.state.items["a"].goes_first());
    rebuild_and_queue(&mut log, "a");
    // The gate rejects it: another reason, so the conflict no longer counts.
    let group = log.group_of("a");
    walk_to(&mut log, &group, "gate");
    log.reject(&group);
    let ticket = &log.state.items["a"];
    assert_eq!(ticket.phase, Phase::Failed);
    assert!(!ticket.goes_first());
    assert_eq!(ticket.fold_return_note(&log.state), None);
    let limit = ticket.definition.send_back_limit();
    for _ in 0..limit {
        log.run(Command::SendBack { item: "a".into(), reason: "Fix the gate.".into() }, Grant::Controller);
        assert!(!log.state.items["a"].goes_first());
        while log.state.items["a"].phase != Phase::WaitingJoin { log.pass("a"); }
        log.queue("a");
        let group = log.group_of("a");
        walk_to(&mut log, &group, "gate");
        log.reject(&group);
    }
    let refused = log.try_run(Command::SendBack { item: "a".into(), reason: "Fix it.".into() }, Grant::Controller);
    assert!(matches!(refused, Err(Refusal::SendBackRefused(_))), "{refused:?}");
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn a_send_back_that_no_conflict_caused_still_counts() {
    let mut log = Log::new();
    let mut definition = verb_ticket();
    definition.stages[3].limit = 0; definition.stages[3].routes.clear();
    log.enqueue("a", definition);
    while log.state.items["a"].phase != Phase::WaitingJoin { log.pass("a"); }
    let limit = log.state.items["a"].definition.send_back_limit();
    for _ in 0..limit {
        log.run(Command::SendBack { item: "a".into(), reason: "Fix it.".into() }, Grant::Controller);
        while log.state.items["a"].phase != Phase::WaitingJoin { log.pass("a"); }
    }
    let refused = log.try_run(Command::SendBack { item: "a".into(), reason: "Fix it.".into() }, Grant::Controller);
    assert!(matches!(refused, Err(Refusal::SendBackRefused(_))), "{refused:?}");
}

/// The coding template's shape: the fold's conflict route splits the group back to its base.
fn split_ticket() -> Definition {
    let mut d = verb_ticket();
    d.stages[3].limit = 0; d.stages[3].routes.clear();
    let g = d.groups.get_mut("landing").unwrap();
    g.steps[1].routes.insert("conflict".into(), Target::Split { step: "base".into(), otherwise: Box::new(Target::Fail) });
    d
}
fn conflict_in(log: &mut Log, group: &str, members: &[&str], files: &[&str]) {
    walk_to(log, group, "fold");
    let e = log.evidence(group);
    log.outcome(group, Outcome::FoldConflict { members: Some(members.iter().map(|m| m.to_string()).collect()),
        evidence: e, files: files.iter().map(|f| f.to_string()).collect() });
}

#[test]
fn a_lone_member_named_in_a_conflict_goes_first_and_spends_no_send_back() {
    let mut log = Log::new();
    log.enqueue("a", split_ticket());
    while log.state.items["a"].phase != Phase::WaitingJoin { log.pass("a"); }
    log.queue("a");
    let group = log.group_of("a");
    conflict_in(&mut log, &group, &["a"], &["state.rs"]);
    let ticket = &log.state.items["a"];
    assert!(ticket.goes_first());
    assert_eq!(ticket.counted_send_backs(), 0);
    rebuild_and_queue(&mut log, "a");
    assert!(log.state.items["a"].goes_first());
    // Its group took the free target at once, so the ticket is landing, not waiting.
    let group = log.group_of("a");
    assert_eq!(log.state.items[&group].phase, Phase::Running);
    assert_eq!(log.state.items["a"].fold_return_note(&log.state), None);
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn only_the_conflicting_member_of_a_mixed_batch_goes_first() {
    let mut log = Log::new();
    // "x" holds the landing target, so "a" and "b" queue into one waiting group.
    for name in ["x", "a", "b"] {
        log.enqueue(name, split_ticket());
        while log.state.items[name].phase != Phase::WaitingJoin { log.pass(name); }
        log.queue(name);
    }
    let group = log.group_of("a");
    assert_eq!(log.group_of("b"), group);
    let running = log.group_of("x");
    conflict_in(&mut log, &running, &["x"], &["lib.rs"]);
    assert_eq!(log.state.items[&group].phase, Phase::Running);
    conflict_in(&mut log, &group, &["a"], &["state.rs"]);
    assert!(log.state.items["a"].goes_first());
    assert!(!log.state.items["b"].goes_first());
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn a_ticket_that_conflicts_every_time_fails_past_its_own_limit_naming_the_files() {
    let mut log = Log::new();
    log.enqueue("a", split_ticket());
    while log.state.items["a"].phase != Phase::WaitingJoin { log.pass("a"); }
    log.queue("a");
    let mut group = log.group_of("a");
    for _ in 1..=MAX_FOLD_RETURNS {
        conflict_in(&mut log, &group, &["a"], &["coding_native.rs", "state.rs"]);
        assert_eq!(log.state.items["a"].phase, Phase::Running);
        assert_eq!(log.state.items["a"].counted_send_backs(), 0);
        rebuild_and_queue(&mut log, "a");
        group = log.group_of("a");
    }
    conflict_in(&mut log, &group, &["a"], &["coding_native.rs", "state.rs"]);
    let ticket = &log.state.items["a"];
    assert_eq!(ticket.phase, Phase::Failed);
    let reason = ticket.failed_reason().unwrap();
    assert!(reason.contains("coding_native.rs") && reason.contains("state.rs"), "{reason}");
    assert_eq!(digest(&log.state), log.replay_digest());
}

/// Stubbed pins, so the shipped template builds without a host.
struct Fixture;
impl Pins for Fixture {
    fn operation(&self, version: &str, argument: &str) -> OperationSpec {
        OperationSpec { adapter_version: version.into(), arguments: vec![argument.into()], environment: BTreeMap::new() }
    }
    fn wait(&self, version: &str, argument: &str, _: u64, _: u64) -> OperationSpec { self.operation(version, argument) }
    fn landing_resource(&self) -> String { "ref:origin:main".into() }
    fn landing_target(&self) -> String { "refs/heads/main".into() }
    fn ci_subject(&self) -> String { "owner/repo".into() }
}
/// The batched push as it ships, its fold publishing `limit` back edges (0 as built).
fn shipped(limit: u8) -> Definition {
    let mut d = build(&Plan::new(Template::BatchedPush, vec![Gate::Command(0)]), &Fixture).unwrap();
    let fold = d.groups.get_mut("landing").unwrap().steps.iter_mut().find(|s| s.kind == StageKind::Fold).unwrap();
    assert_eq!(fold.limit, 0, "the template publishes no back edge for the fold");
    fold.limit = limit;
    d
}
/// The named tickets waiting in one group that has just taken the landing target.
fn batch(log: &mut Log, definition: &Definition, names: &[&str]) -> String {
    for name in std::iter::once(&"holder").chain(names) {
        log.enqueue(name, definition.clone());
        while log.state.items[*name].phase != Phase::WaitingJoin { log.pass(name); }
        log.queue(name);
    }
    let group = log.group_of(names[0]);
    let holder = log.group_of("holder");
    sort(log, &holder, &["holder"]);
    assert_eq!(log.state.items[&group].phase, Phase::Running);
    group
}
fn sort(log: &mut Log, group: &str, returned: &[&str]) {
    walk_to(log, group, "fold");
    let e = log.evidence(group);
    let returns = returned.iter().map(|m| FoldReturn { item: m.to_string(), files: vec![format!("{m}.rs")], with: vec![] }).collect();
    log.outcome(group, Outcome::FoldSorted { evidence: e, returns, landed: vec![] });
}
/// The group goes on with `healthy` from its base, having spent nothing of theirs or its own.
fn goes_on(log: &Log, group: &str, healthy: &[&str]) {
    let item = &log.state.items[group];
    assert_eq!(item.phase, Phase::Running, "{:?}", item.reason);
    assert_eq!(log.stage(group), "base");
    assert_eq!(item.members.iter().map(|m| m.item.as_str()).collect::<Vec<_>>(), healthy);
    assert!(item.back_edges.is_empty(), "{:?}", item.back_edges);
    for name in healthy {
        let ticket = &log.state.items[*name];
        assert_eq!((ticket.phase.clone(), ticket.grouped_in.as_deref()), (Phase::Joined, Some(group)));
        assert!(ticket.back_edges.is_empty(), "{name}: {:?}", ticket.back_edges);
    }
}
fn sent_back(log: &Log, name: &str) {
    let ticket = &log.state.items[name];
    assert_eq!((log.stage(name), ticket.grouped_in.clone()), ("build".into(), None));
    assert!(ticket.brief.as_deref().unwrap().contains(&format!("{name}.rs")), "{:?}", ticket.brief);
}

#[test]
fn the_shipped_template_lands_the_two_that_apply_and_sends_back_the_two_that_do_not() {
    let mut log = Log::new();
    let group = batch(&mut log, &shipped(0), &["first", "on-main", "pair", "clean"]);
    sort(&mut log, &group, &["on-main", "pair"]);
    goes_on(&log, &group, &["first", "clean"]);
    sent_back(&log, "on-main");
    sent_back(&log, "pair");
    while log.state.items.get(&group).is_some_and(|g| g.phase == Phase::Running) {
        let e = Evidence { candidate: "f".repeat(40), ..log.evidence(&group) };
        log.outcome(&group, Outcome::Passed(e));
    }
    for name in ["first", "clean"] {
        let phase = log.state.items.get(name).map(|i| i.phase.clone()).unwrap_or_else(|| log.state.archive[name].phase.clone());
        assert_eq!(phase, Phase::Done, "{name}");
    }
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn a_fold_that_returns_more_often_than_its_limit_still_goes_on() {
    for limit in [0, 1] {
        let mut log = Log::new();
        let group = batch(&mut log, &shipped(limit), &["a", "b", "c", "d"]);
        for (returned, healthy) in [("a", &["b", "c", "d"][..]), ("b", &["c", "d"]), ("c", &["d"])] {
            sort(&mut log, &group, &[returned]);
            goes_on(&log, &group, healthy);
            sent_back(&log, returned);
        }
        assert_eq!(digest(&log.state), log.replay_digest());
    }
}

#[test]
fn a_named_conflict_restarts_the_others_without_a_back_edge() {
    // The older fold report, which names its members but gives them one list of files.
    let mut log = Log::new();
    let group = batch(&mut log, &shipped(0), &["a", "b", "c"]);
    for (returned, healthy) in [("a", &["b", "c"][..]), ("b", &["c"])] {
        conflict_in(&mut log, &group, &[returned], &[&format!("{returned}.rs")]);
        goes_on(&log, &group, healthy);
        sent_back(&log, returned);
    }
    assert_eq!(digest(&log.state), log.replay_digest());
}
