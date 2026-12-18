//! An owner's pass stays a pass (ov-1678). On Dec 5 the owner passed ov-1538's `approve` step for bd12a340b,
//! the ticket joined its landing group, the group failed, and the join's `rejected` route took the ticket back
//! to build. The rebuild made the same commit, and the ticket walked forward to `approve` and asked again, with
//! nothing on the card to say why. Private fixtures only.
use farcooler_workflow::templates::*;
use farcooler_workflow::*;
use std::collections::{BTreeMap, BTreeSet};

const SAME: &str = "bd12a340b0000000000000000000000000000000";
const OTHER: &str = "c0ffee0000000000000000000000000000000000";

struct Fixture;
impl Pins for Fixture {
    fn operation(&self, version: &str, argument: &str) -> OperationSpec {
        OperationSpec { adapter_version: version.into(), arguments: vec!["pin".into(), argument.into()], environment: BTreeMap::new() }
    }
    fn wait(&self, version: &str, argument: &str, every: u64, patience: u64) -> OperationSpec {
        OperationSpec { adapter_version: version.into(), environment: BTreeMap::new(),
            arguments: vec!["pin".into(), argument.into(), every.to_string(), patience.to_string()] }
    }
    fn landing_resource(&self) -> String { "ref:origin:main".into() }
    fn landing_target(&self) -> String { "refs/heads/main".into() }
    fn ci_subject(&self) -> String { "owner/repo".into() }
}

/// The overnight workflow's shape: provision, build, an agent review, the path route, the owner's `approve`,
/// and the batched push's `join` (stages 0 to 5, as ov-1538's card showed them).
fn overnight() -> Definition {
    let mut plan = Plan::new(Template::BatchedPush, vec![Gate::Agent, Gate::Command(0)]);
    plan.paths = Some(PathRoutes { argument: "rules".into(), approver: Some("owner".into()) });
    build(&plan, &Fixture).unwrap()
}

struct Log { state: State, inputs: Vec<Input> }
impl Log {
    fn new() -> Self { Self { state: State::empty("workspace".into(), 1), inputs: vec![] } }
    fn input(&self, command: Command, grant: Grant) -> Input {
        let s = &self.state;
        Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: format!("command-{}", s.revision + 1),
            workspace: s.workspace.clone(), expected_revision: s.revision, epoch: s.epoch,
            source: "fixture".into(), source_sequence: s.revision + 1, now_ms: 1000, grant, command }
    }
    fn try_run(&mut self, command: Command, grant: Grant) -> Result<Transition, Refusal> {
        let input = self.input(command, grant);
        let transition = step(&self.state, &input)?;
        assert_eq!(step(&self.state, &input).unwrap(), transition, "a step is a pure function");
        self.state = transition.state.clone(); self.inputs.push(input);
        Ok(transition)
    }
    fn run(&mut self, command: Command, grant: Grant) { self.try_run(command, grant).unwrap(); }
    fn item(&self, id: &str) -> &Item { &self.state.items[id] }
    fn step_id(&self, id: &str) -> String { let i = self.item(id); i.definition.stages[i.stage].id.clone() }
    fn evidence(&self, id: &str, candidate: &str) -> Evidence {
        Evidence { candidate: candidate.into(), manifest: "manifest".into(), receipt: format!("receipt-{}", self.state.revision),
            policy_pin: self.item(id).policy_pin.clone() }
    }
    fn outcome(&mut self, id: &str, outcome: Outcome) {
        let i = self.item(id);
        let (effect, run, fence) = (i.pending.clone().expect("an effect in flight"), i.run.clone(), i.fence);
        self.run(Command::Observe { item: id.into(), effect: effect.clone(), run: run.clone(), fence, outcome },
            Grant::Operation { effect, run, fence });
    }
    /// Build `candidate`, pass the agent review, and let the route ask the owner.
    fn build_to_approve(&mut self, id: &str, candidate: &str) {
        assert_eq!(self.step_id(id), "build");
        let e = self.evidence(id, candidate); self.outcome(id, Outcome::Passed(e));
        let e = self.evidence(id, candidate); self.outcome(id, Outcome::Passed(e));
        assert_eq!(self.step_id(id), "route");
        let e = self.evidence(id, candidate); self.outcome(id, Outcome::Labeled("ask".into(), e));
    }
    fn owner_passes(&mut self, id: &str) {
        let i = self.item(id);
        let (run, candidate) = (i.run.clone(), i.candidate.clone().unwrap());
        let evidence = self.evidence(id, &candidate);
        self.run(Command::Review { item: id.into(), run, evidence, passed: true, reason: None },
            Grant::Decision { principal: "owner".into() });
    }
    /// Queue the ticket, and fail its landing group at the base wait, as a group fails for no fault of the ticket.
    fn join_and_fail_the_group(&mut self, id: &str) -> String {
        assert_eq!(self.item(id).phase, Phase::WaitingJoin);
        self.run(Command::Queue { item: id.into() }, Grant::Controller);
        assert_eq!(self.item(id).phase, Phase::Joined);
        let group = self.item(id).grouped_in.clone().unwrap();
        assert_eq!(self.step_id(&group), "base");
        let e = self.evidence(&group, SAME);
        self.outcome(&group, Outcome::Labeled("timeout".into(), e));
        group
    }
    fn replay_digest(&self) -> String {
        let mut state = State::empty("workspace".into(), 1);
        for input in &self.inputs { state = step(&state, input).unwrap().state; }
        digest(&state)
    }
}

/// The ticket at `approve` for `SAME`, built once: provision, build, review, route.
fn at_approve() -> Log {
    let mut log = Log::new();
    let definition = overnight();
    assert_eq!(definition.stages.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
        ["provision", "build", "gate-0", "route", "approve", "join"]);
    log.run(Command::Enqueue { item: "ov-1538".into(), definition, policy_pin: "policy-1".into(),
        resource: "res-ov-1538".into(), dependencies: BTreeSet::new(), initial_candidate: None }, Grant::Controller);
    let e = log.evidence("ov-1538", SAME); log.outcome("ov-1538", Outcome::Passed(e));
    log.build_to_approve("ov-1538", SAME);
    assert_eq!((log.item("ov-1538").phase.clone(), log.item("ov-1538").stage), (Phase::WaitingReview, 4));
    log
}

#[test]
fn the_dec_5_sequence_never_asks_the_owner_twice_for_the_same_candidate() {
    let mut log = at_approve();
    log.owner_passes("ov-1538");
    assert_eq!((log.item("ov-1538").phase.clone(), log.item("ov-1538").stage), (Phase::WaitingJoin, 5));
    let group = log.join_and_fail_the_group("ov-1538");

    // The join's `rejected` route takes the ticket back to build, and the card says why.
    let ticket = log.item("ov-1538");
    assert_eq!((ticket.phase.clone(), log.step_id("ov-1538")), (Phase::Running, "build".into()));
    assert_eq!(ticket.back_edges.get("join"), Some(&1));
    let reason = ticket.reason.clone().expect("a ticket sent back from its join says why");
    assert!(reason.starts_with("join: ") && reason.contains(&group) && reason.contains("base"), "{reason}");

    // The rebuild makes the same commit. The owner's pass carries forward: the ticket goes straight to its join.
    log.build_to_approve("ov-1538", SAME);
    let ticket = log.item("ov-1538");
    assert_eq!((ticket.phase.clone(), ticket.stage), (Phase::WaitingJoin, 5),
        "the owner already passed {SAME} at approve: {:?}", ticket.reason);
    assert_eq!(ticket.back_edges.get("approve"), None, "a carried pass spends no back edge");
    let reason = ticket.reason.clone().unwrap();
    assert!(reason.starts_with("approve: ") && reason.contains("owner") && reason.contains(SAME)
        && reason.contains("carries forward") && reason.contains(&group), "{reason}");
    assert_eq!(ticket.last_evidence.as_ref().map(|e| e.candidate.as_str()), Some(SAME));
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn a_changed_candidate_is_asked_again_and_the_card_says_why() {
    let mut log = at_approve();
    log.owner_passes("ov-1538");
    let group = log.join_and_fail_the_group("ov-1538");
    log.build_to_approve("ov-1538", OTHER);
    let ticket = log.item("ov-1538");
    assert_eq!((ticket.phase.clone(), ticket.stage), (Phase::WaitingReview, 4), "a new commit needs the owner's word");
    let reason = ticket.reason.clone().expect("asking again says why");
    assert!(reason.starts_with("approve: ") && reason.contains(SAME) && reason.contains(OTHER) && reason.contains(&group), "{reason}");
    // The owner passes the new commit, and that pass is the one kept.
    log.owner_passes("ov-1538");
    assert_eq!(log.item("ov-1538").phase, Phase::WaitingJoin);
    assert_eq!(log.item("ov-1538").reason, None, "answered, the ask no longer reads as pending");
    assert_eq!(log.item("ov-1538").passes["approve"].evidence.candidate, OTHER);
}

#[test]
fn a_rejection_takes_back_the_pass() {
    let mut log = at_approve();
    log.owner_passes("ov-1538");
    assert!(log.item("ov-1538").passes.contains_key("approve"));
    // Back to approve on the same commit, which the carried pass skips. A rejection of a new one forgets it.
    log.join_and_fail_the_group("ov-1538");
    log.build_to_approve("ov-1538", OTHER);
    let i = log.item("ov-1538");
    let (run, evidence) = (i.run.clone(), log.evidence("ov-1538", OTHER));
    log.run(Command::Review { item: "ov-1538".into(), run, evidence, passed: false, reason: None },
        Grant::Decision { principal: "owner".into() });
    assert!(!log.state.items.get("ov-1538").is_some_and(|i| i.passes.contains_key("approve")),
        "a rejected step keeps no pass");
}

#[test]
fn only_the_named_person_passes_and_the_orchestrator_cannot() {
    let mut log = at_approve();
    let i = log.item("ov-1538");
    let (run, evidence) = (i.run.clone(), log.evidence("ov-1538", SAME));
    for grant in [Grant::Controller, Grant::Decision { principal: "orchestrator".into() }] {
        assert_eq!(log.try_run(Command::Review { item: "ov-1538".into(), run: run.clone(), evidence: evidence.clone(),
            passed: true, reason: None }, grant), Err(Refusal::Unauthorized));
    }
    assert!(log.item("ov-1538").passes.is_empty());
}

// ov-1687: a rebase keeps the owner's pass. On Dec 6 the owner passed ov-1538 at ceba6369e; the landing sent it back
// to rebase onto main (conflicts in .github), and the rebuilt commit asked again. The commit is new, so the pass
// cannot carry on the candidate alone: the runtime compares the two changes against their own bases and records
// what it saw (`Command::CarryPass`), and the pure reducer carries the pass only on an unchanged verdict.

const RANGE_DIFF: &str = "1:  ceba636 ! 1:  d974d9e ov-1538: Delete Tailcat and Go\n    @@ .github/workflows/ci.yml\n";

impl Log {
    /// Queue the ticket and have its landing group's fold conflict with main, which sends the ticket back to rebase.
    fn join_and_conflict(&mut self, id: &str) -> String {
        self.run(Command::Queue { item: id.into() }, Grant::Controller);
        let group = self.item(id).grouped_in.clone().unwrap();
        while self.step_id(&group) != "fold" {
            let e = self.evidence(&group, SAME); self.outcome(&group, Outcome::Passed(e));
        }
        let e = self.evidence(&group, SAME);
        self.outcome(&group, Outcome::FoldConflict { evidence: e, files: vec![".github/workflows/ci.yml".into()], members: None });
        assert_eq!(self.step_id(id), "build", "a fold conflict sends the ticket back to rebuild");
        group
    }
    fn carry(&mut self, id: &str, unchanged: bool) -> Result<Transition, Refusal> {
        let checks = self.state.pass_checks();
        assert_eq!(checks.len(), 1, "the runtime is asked to compare the passed change with the rebuilt one: {checks:?}");
        let c = checks[0].clone();
        assert_eq!((c.item.as_str(), c.step.as_str(), c.approved.as_str(), c.candidate.as_str()), (id, "approve", SAME, OTHER));
        self.try_run(Command::CarryPass { item: c.item, run: c.run, step: c.step, approved: c.approved, candidate: c.candidate,
            unchanged, range_diff: RANGE_DIFF.into(), bases: None, changed: vec![] }, Grant::Controller)
    }
}

#[test]
fn a_rebase_only_send_back_lands_on_the_owners_one_pass() {
    let mut log = at_approve();
    log.owner_passes("ov-1538");
    let reviews = |log: &Log| log.inputs.iter().filter(|i| matches!(i.command, Command::Review { .. })).count();
    assert_eq!(reviews(&log), 1);
    log.join_and_conflict("ov-1538");
    // The rebuild rebases onto main: a new commit, the same change.
    log.build_to_approve("ov-1538", OTHER);
    assert_eq!(log.item("ov-1538").phase, Phase::WaitingReview, "the reducer cannot see git; it waits for the runtime's look");
    // Only the runtime's look carries it: the owner's own grant is a review, and a person cannot submit a carry.
    let check = log.state.pass_checks()[0].clone();
    assert_eq!(log.try_run(Command::CarryPass { item: check.item.clone(), run: check.run.clone(), step: check.step.clone(),
        approved: check.approved.clone(), candidate: check.candidate.clone(), unchanged: true, range_diff: RANGE_DIFF.into(), bases: None, changed: vec![] },
        Grant::Decision { principal: "orchestrator".into() }), Err(Refusal::Unauthorized));
    log.carry("ov-1538", true).unwrap();
    let ticket = log.item("ov-1538");
    assert_eq!((ticket.phase.clone(), log.step_id("ov-1538")), (Phase::WaitingJoin, "join".into()),
        "the owner's pass carried over: {:?}", ticket.reason);
    let reason = ticket.reason.clone().unwrap();
    assert!(reason.starts_with("approve: ") && reason.contains("carries over") && reason.contains(SAME) && reason.contains(OTHER)
        && reason.contains(RANGE_DIFF.trim_end()), "the card says the pass carried over and shows the range-diff: {reason}");
    assert!(log.state.pass_checks().is_empty());

    // The ticket lands with no second pass.
    log.run(Command::Queue { item: "ov-1538".into() }, Grant::Controller);
    let group = log.item("ov-1538").grouped_in.clone().unwrap();
    let landed = |log: &Log| log.state.items.get("ov-1538").is_none_or(|i| i.phase == Phase::Done);
    while !landed(&log) {
        let e = log.evidence(&group, OTHER); log.outcome(&group, Outcome::Passed(e));
    }
    assert!(log.state.items.get(&group).is_none_or(|g| g.pushed.as_deref() == Some(OTHER) || g.phase == Phase::Done),
        "the group pushed the rebuilt commit");
    assert_eq!(reviews(&log), 1, "the owner passed once");
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn a_rebase_that_changed_the_work_asks_again_with_only_the_range_diff() {
    let mut log = at_approve();
    log.owner_passes("ov-1538");
    log.join_and_conflict("ov-1538");
    log.build_to_approve("ov-1538", OTHER);
    log.carry("ov-1538", false).unwrap();
    let ticket = log.item("ov-1538");
    assert_eq!((ticket.phase.clone(), ticket.stage), (Phase::WaitingReview, 4), "a changed work needs a fresh pass");
    let reason = ticket.reason.clone().unwrap();
    assert!(reason.starts_with("approve: Asked again:") && reason.contains("beyond") && reason.contains(RANGE_DIFF.trim_end()),
        "{reason}");
    assert!(log.state.pass_checks().is_empty(), "the runtime looks once per candidate");
    log.owner_passes("ov-1538");
    assert_eq!(log.item("ov-1538").phase, Phase::WaitingJoin);
    assert_eq!(log.item("ov-1538").reason, None);
}

#[test]
fn a_carry_for_a_pass_that_never_went_back_is_stale() {
    let mut log = at_approve();
    let i = log.item("ov-1538");
    assert!(log.state.pass_checks().is_empty());
    assert_eq!(log.try_run(Command::CarryPass { item: "ov-1538".into(), run: i.run.clone(), step: "approve".into(),
        approved: SAME.into(), candidate: OTHER.into(), unchanged: true, range_diff: String::new(), bases: None, changed: vec![] }, Grant::Controller),
        Err(Refusal::Stale));
}

// ov-1954: on Dec 17 the owner passed ov-1942 three times and ov-1899 twice, each time for a change a rebase left the
// same. The runtime now compares the change to the paths routed to the owner, and says where both changes start.

const APPROVED_BASE: &str = "a11ba5e000000000000000000000000000000000";
const REBUILT_BASE: &str = "b22ba5e000000000000000000000000000000000";

impl Log {
    fn carry_routed(&mut self, id: &str, changed: Vec<String>) -> Result<Transition, Refusal> {
        let c = self.state.pass_checks().pop().expect("a comparison is owed");
        assert_eq!(c.item, id);
        self.try_run(Command::CarryPass { item: c.item, run: c.run, step: c.step, approved: c.approved, candidate: c.candidate,
            unchanged: changed.is_empty(), range_diff: RANGE_DIFF.into(),
            bases: Some(CarryBases { approved: APPROVED_BASE.into(), candidate: REBUILT_BASE.into() }), changed }, Grant::Controller)
    }
}

#[test]
fn the_same_routed_change_carries_over_and_history_names_both_bases() {
    let mut log = at_approve();
    log.owner_passes("ov-1538");
    log.join_and_conflict("ov-1538");
    log.build_to_approve("ov-1538", OTHER);
    log.carry_routed("ov-1538", vec![]).unwrap();
    let ticket = log.item("ov-1538");
    assert_eq!(ticket.phase, Phase::WaitingJoin, "the owner's original pass passes the gate: {:?}", ticket.reason);
    let reason = ticket.reason.clone().unwrap();
    assert!(reason.starts_with("approve: owner passed") && reason.contains("carries over") && reason.contains(SAME)
        && reason.contains(OTHER) && reason.contains(APPROVED_BASE) && reason.contains(REBUILT_BASE), "{reason}");
    assert_eq!(ticket.passes["approve"].passed.as_deref(), Some(SAME), "the pass remembers the commit the owner saw");
    // The accepted event, which history replays, keeps both bases.
    assert!(log.inputs.iter().any(|i| matches!(&i.command, Command::CarryPass { unchanged: true, bases: Some(b), .. }
        if b.approved == APPROVED_BASE && b.candidate == REBUILT_BASE)));
    let reviews = log.inputs.iter().filter(|i| matches!(i.command, Command::Review { .. })).count();
    assert_eq!(reviews, 1, "the owner passed once");
    assert_eq!(digest(&log.state), log.replay_digest());
}

#[test]
fn a_changed_routed_path_asks_again_and_says_what_changed() {
    let mut log = at_approve();
    log.owner_passes("ov-1538");
    log.join_and_conflict("ov-1538");
    log.build_to_approve("ov-1538", OTHER);
    log.carry_routed("ov-1538", vec!["site/page.txt".into()]).unwrap();
    let ticket = log.item("ov-1538");
    assert_eq!((ticket.phase.clone(), ticket.stage), (Phase::WaitingReview, 4));
    let reason = ticket.reason.clone().unwrap();
    assert!(reason.starts_with("approve: Asked again:") && reason.contains("Changed since that pass: site/page.txt.")
        && reason.contains(APPROVED_BASE) && reason.contains(REBUILT_BASE) && reason.contains(RANGE_DIFF.trim_end()), "{reason}");
    assert!(log.state.pass_checks().is_empty(), "the runtime looks once per candidate");
}

#[test]
fn an_unchanged_verdict_that_names_a_changed_file_is_refused() {
    let mut log = at_approve();
    log.owner_passes("ov-1538");
    log.join_and_conflict("ov-1538");
    log.build_to_approve("ov-1538", OTHER);
    let c = log.state.pass_checks().pop().unwrap();
    let carry = |unchanged: bool, changed: Vec<String>, base: &str| Command::CarryPass { item: c.item.clone(), run: c.run.clone(),
        step: c.step.clone(), approved: c.approved.clone(), candidate: c.candidate.clone(), unchanged, range_diff: String::new(),
        bases: Some(CarryBases { approved: base.into(), candidate: REBUILT_BASE.into() }), changed };
    assert_eq!(log.try_run(carry(true, vec!["site/page.txt".into()], APPROVED_BASE), Grant::Controller), Err(Refusal::Invalid),
        "no pass carries over a change the owner didn't see");
    assert_eq!(log.try_run(carry(true, vec![], "not a base!"), Grant::Controller), Err(Refusal::Invalid));
    let many = (0..=MAX_CARRY_CHANGED_PATHS).map(|i| format!("site/{i}")).collect();
    assert_eq!(log.try_run(carry(false, many, APPROVED_BASE), Grant::Controller), Err(Refusal::Invalid));
    assert_eq!(log.item("ov-1538").phase, Phase::WaitingReview);
}
