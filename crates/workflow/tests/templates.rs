//! The four landing templates: each validates, has the shape its name promises, and is walked through
//! the reducer end to end with stubbed outcomes. Private fixtures only.
use farcooler_workflow::templates::*;
use farcooler_workflow::*;
use std::collections::{BTreeMap, BTreeSet};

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
fn plan(t: Template) -> Plan { Plan::new(t, vec![Gate::Command(0)]) }
fn make(plan: &Plan) -> Definition { build(plan, &Fixture).unwrap() }
fn ids(d: &Definition) -> Vec<&str> { d.stages.iter().map(|s| s.id.as_str()).collect() }
fn kinds(steps: &[Stage]) -> Vec<&StageKind> { steps.iter().map(|s| &s.kind).collect() }

#[test]
fn every_template_validates_and_a_name_finds_it() {
    for t in Template::ALL {
        let d = make(&plan(t));
        assert_eq!(d.validate(), Ok(()), "{}", t.name());
        assert_eq!(Template::parse(t.name()), Some(t));
        assert!(!t.about().is_empty());
    }
    assert_eq!(Template::parse("shipping"), None);
}
#[test]
fn batched_and_per_ticket_push_differ_by_one_number() {
    let (mut batched, mut single) = (make(&plan(Template::BatchedPush)), make(&plan(Template::TicketPush)));
    assert_eq!((batched.groups["landing"].limit, single.groups["landing"].limit), (None, Some(1)));
    batched.groups.get_mut("landing").unwrap().limit = Some(1);
    batched.source = single.source.clone();
    single.source = batched.source.clone();
    assert_eq!(batched, single);
}
#[test]
fn an_uncapped_batch_holds_every_ticket_ready_and_its_splits_take_no_limit() {
    // ov-1071: no batch is no cap. A split halves the group, so the fold and gate need no back-edge limit for it.
    let mut p = plan(Template::BatchedPush); p.batch = None;
    let d = make(&p);
    let group = &d.groups["landing"];
    assert_eq!(group.limit, None);
    assert!(group.has_room(10_000));
    let limits: Vec<(&str, u8)> = group.steps.iter().filter(|s| matches!(s.kind, StageKind::Fold | StageKind::Run))
        .map(|s| (s.id.as_str(), s.limit)).collect();
    assert_eq!(limits, vec![("fold", 0), ("gate-0", 0)]);
}
#[test]
fn a_push_template_lands_through_base_fold_candidate_gate_ci_push() {
    let d = make(&plan(Template::BatchedPush));
    assert_eq!(ids(&d), ["provision", "build", "join"]);
    let g = &d.groups["landing"];
    // ov-1269: CI runs on the candidate's branch while the gate runs, and the push waits for it.
    assert_eq!(kinds(&g.steps), [&StageKind::AwaitBase, &StageKind::Fold, &StageKind::PushCandidate, &StageKind::Run,
        &StageKind::AwaitCi, &StageKind::Push]);
    assert_eq!(g.exclusive, "ref:origin:main");
    let mut p = plan(Template::BatchedPush); p.ci = false; p.green_base = false;
    let d = make(&p);
    assert_eq!(kinds(&d.groups["landing"].steps), [&StageKind::AwaitBase, &StageKind::Fold, &StageKind::Run, &StageKind::Push]);
    assert_eq!(d.groups["landing"].steps[0].operation.arguments[1], "any");
}
#[test]
fn a_push_with_no_command_gate_is_not_built() {
    for gates in [vec![], vec![Gate::Reviewer { argument: "reviewer".into() }], vec![Gate::Person { principal: "owner".into() }]] {
        assert_eq!(build(&Plan::new(Template::BatchedPush, gates), &Fixture), Err(Refusal::Definition));
    }
}
#[test]
fn an_agent_and_the_orchestrator_can_each_decide_a_gate() {
    let gates = vec![Gate::Command(0), Gate::Agent, Gate::Orchestrator { principal: "orchestrator".into() }, Gate::Person { principal: "owner".into() }];
    let d = make(&Plan::new(Template::TicketPush, gates));
    let reviews: Vec<_> = d.stages.iter().filter(|s| matches!(s.kind, StageKind::Review(_)))
        .map(|s| (s.kind.clone(), s.operation.arguments[1].as_str())).collect();
    assert_eq!(reviews, [(StageKind::Review(Reviewer::Agent), "agent"),
        (StageKind::Review(Reviewer::Orchestrator("orchestrator".into())), "orchestrator:orchestrator"),
        (StageKind::Review(Reviewer::Person("owner".into())), "person:owner")]);
}
#[test]
fn each_gate_can_be_a_command_an_agent_or_a_person_and_keeps_its_order() {
    let gates = vec![Gate::Command(0), Gate::Reviewer { argument: "reviewer".into() }, Gate::Person { principal: "owner".into() }, Gate::Command(1)];
    let d = make(&Plan::new(Template::BatchedPush, gates.clone()));
    assert_eq!(ids(&d), ["provision", "build", "gate-0", "gate-1", "join"]);
    assert_eq!(d.stages[2].kind, StageKind::Review(Reviewer::Dispatch));
    assert_eq!(d.stages[3].kind, StageKind::Review(Reviewer::Person("owner".into())));
    let group: Vec<_> = d.groups["landing"].steps.iter().filter(|s| s.kind == StageKind::Run).map(|s| s.operation.arguments[1].as_str()).collect();
    assert_eq!(group, ["0", "1"], "command gates run on the folded result, in order");
    // Without a fold the command gate judges the ticket itself.
    let d = make(&Plan::new(Template::TicketPr, gates));
    assert_eq!(ids(&d)[..6], ["provision", "build", "gate-0", "gate-1", "gate-2", "gate-3"]);
    assert_eq!(kinds(&d.stages)[2..6], [&StageKind::Check, &StageKind::Review(Reviewer::Dispatch), &StageKind::Review(Reviewer::Person("owner".into())), &StageKind::Check]);
}

struct Walk { state: State, now: i64, visited: Vec<(String, String)> }
impl Walk {
    fn new() -> Self { Self { state: State::empty("workspace".into(), 1), now: 1000, visited: vec![] } }
    fn input(&self, command: Command, grant: Grant) -> Input {
        let s = &self.state;
        Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: format!("command-{}", s.revision + 1), workspace: s.workspace.clone(),
            expected_revision: s.revision, epoch: s.epoch, source: "fixture".into(), source_sequence: s.revision + 1,
            now_ms: self.now, grant, command }
    }
    fn run(&mut self, command: Command, grant: Grant) -> Result<(), Refusal> {
        let input = self.input(command, grant);
        self.state = step(&self.state, &input)?.state;
        Ok(())
    }
    fn enqueue(&mut self, item: &str, definition: Definition) {
        self.run(Command::Enqueue { item: item.into(), definition, policy_pin: "policy".into(), resource: format!("res-{item}"),
            dependencies: BTreeSet::new(), initial_candidate: None }, Grant::Controller).unwrap();
    }
    fn evidence(&self, item: &str) -> Evidence {
        let i = &self.state.items[item];
        Evidence { candidate: i.candidate.clone().unwrap_or(format!("cand-{item}")), manifest: "m".into(), receipt: "r".into(), policy_pin: i.policy_pin.clone() }
    }
    fn at(&self, item: &str) -> String { let i = &self.state.items[item]; i.definition.stages[i.stage].id.clone() }
    fn outcome(&mut self, item: &str, make: impl Fn(Evidence) -> Outcome) {
        let i = &self.state.items[item];
        self.visited.push((item.into(), self.at(item)));
        let (effect, run, fence) = (i.pending.clone().unwrap(), i.run.clone(), i.fence);
        let outcome = make(self.evidence(item));
        self.run(Command::Observe { item: item.into(), effect: effect.clone(), run: run.clone(), fence, outcome }, Grant::Operation { effect, run, fence }).unwrap();
    }
    fn pass(&mut self, item: &str) { self.outcome(item, Outcome::Passed) }
    fn label(&mut self, item: &str, label: &str) { self.outcome(item, |e| Outcome::Labeled(label.into(), e)) }
    /// Advance every item that can move, answering waits the way their step says: the orchestrator queues,
    /// the named person reviews or approves. Returns false once nothing can move.
    fn tick(&mut self) -> bool {
        let ids: Vec<String> = self.state.items.keys().cloned().collect();
        for id in ids {
            let Some(item) = self.state.items.get(&id) else { continue };
            let stage = &item.definition.stages[item.stage.min(item.definition.stages.len() - 1)];
            match item.phase {
                Phase::WaitingJoin => { self.run(Command::Queue { item: id.clone() }, Grant::Controller).unwrap(); return true; }
                Phase::WaitingReview => {
                    let (run, evidence) = (item.run.clone(), self.evidence(&id));
                    let StageKind::Review(Reviewer::Person(p)) = &stage.kind else { panic!("only a person review waits") };
                    let grant = Grant::Decision { principal: p.clone() };
                    self.visited.push((id.clone(), self.at(&id)));
                    self.run(Command::Review { item: id, run, evidence, passed: true, reason: None }, grant).unwrap();
                    return true;
                }
                Phase::WaitingApproval => {
                    let (run, pin, candidate) = (item.run.clone(), item.pin.clone(), item.candidate.clone());
                    let Progression::AwaitApproval { principal } = &stage.progression else { panic!() };
                    let grant = Grant::Decision { principal: principal.clone() };
                    self.run(Command::Approve { item: id, run, pin, candidate }, grant).unwrap();
                    return true;
                }
                _ if item.pending.is_some() => { self.pass(&id); return true; }
                _ => {}
            }
        }
        false
    }
    fn finish(&mut self) { while self.tick() {} }
}
fn passed_through(w: &Walk, item: &str) -> Vec<String> {
    let mut seen: Vec<String> = vec![];
    for (i, s) in &w.visited { if i == item && seen.last() != Some(s) { seen.push(s.clone()); } }
    seen
}
fn done(w: &Walk, item: &str) -> bool {
    w.state.items.get(item).map(|i| &i.phase).or_else(|| w.state.archive.get(item).map(|a| &a.phase)) == Some(&Phase::Done)
}

#[test]
fn a_batched_push_walks_from_a_ticket_to_a_landed_group_and_every_ticket_is_done() {
    let mut w = Walk::new();
    let d = make(&plan(Template::BatchedPush));
    w.enqueue("one", d.clone());
    w.finish();
    assert!(done(&w, "one"));
    let group = w.visited.iter().find(|(i, _)| i != "one").map(|(i, _)| i.clone()).expect("a group item ran");
    assert_eq!(passed_through(&w, &group), ["base", "fold", "candidate", "gate-0", "ci", "push"]);
    assert_eq!(passed_through(&w, "one"), ["provision", "build"]);
}
#[test]
fn a_per_ticket_pull_request_walks_branch_pr_merge_and_ci_with_a_person_gate() {
    let mut w = Walk::new();
    let mut p = Plan::new(Template::TicketPr, vec![Gate::Command(0), Gate::Person { principal: "owner".into() }]);
    p.ci = true;
    w.enqueue("one", make(&p));
    w.finish();
    assert!(done(&w, "one"));
    assert_eq!(passed_through(&w, "one"), ["provision", "build", "gate-0", "gate-1", "branch", "pr", "merged", "ci"]);
}
#[test]
fn a_pull_request_that_asks_for_changes_goes_back_to_build_and_a_closed_one_fails() {
    let mut w = Walk::new();
    w.enqueue("one", make(&plan(Template::TicketPr)));
    while w.at("one") != "merged" { w.tick(); }
    w.label("one", "changes_requested");
    assert_eq!(w.at("one"), "build");
    while w.at("one") != "merged" { w.tick(); }
    w.label("one", "changes_requested");
    while w.at("one") != "merged" { w.tick(); }
    // The third request is over the template's limit of two: it fails rather than looping.
    let (effect, run, fence) = { let i = &w.state.items["one"]; (i.pending.clone().unwrap(), i.run.clone(), i.fence) };
    let evidence = w.evidence("one");
    let input = w.input(Command::Observe { item: "one".into(), effect: effect.clone(), run: run.clone(), fence, outcome: Outcome::Labeled("changes_requested".into(), evidence) }, Grant::Operation { effect, run, fence });
    let after = step(&w.state, &input).map(|t| t.state.items["one"].phase.clone());
    assert_eq!(after, Ok(Phase::Failed));
    let mut w = Walk::new();
    w.enqueue("two", make(&plan(Template::TicketPr)));
    while w.at("two") != "merged" { w.tick(); }
    w.label("two", "closed");
    assert_eq!(w.state.items["two"].phase, Phase::Failed);
}
#[test]
fn a_batched_pull_request_rehearses_together_and_a_person_merges_afterwards() {
    let mut w = Walk::new();
    let d = make(&plan(Template::BatchedPr));
    w.enqueue("one", d.clone());
    w.enqueue("two", d);
    w.finish();
    assert!(done(&w, "one") && done(&w, "two"));
    let group = w.visited.iter().find(|(i, _)| i != "one" && i != "two").map(|(i, _)| i.clone()).expect("a rehearsal group ran");
    assert_eq!(passed_through(&w, &group), ["base", "fold", "gate-0"], "a rehearsal never pushes");
    assert_eq!(passed_through(&w, "one"), ["provision", "build", "branch", "pr", "ready", "merged"]);
}
#[test]
fn a_gate_that_rejects_sends_a_ticket_back_to_build_on_every_template() {
    for t in Template::ALL {
        let mut w = Walk::new();
        let gates = vec![Gate::Command(0), Gate::Reviewer { argument: "reviewer".into() }];
        let d = build(&Plan::new(t, gates), &Fixture).unwrap();
        w.enqueue("one", d);
        while !w.at("one").starts_with("gate-") { w.tick(); }
        let name = w.at("one");
        w.outcome("one", Outcome::Rejected);
        assert_eq!(w.at("one"), "build", "{} {name}", t.name());
    }
}

fn routed_plan() -> Plan {
    let mut p = plan(Template::BatchedPush);
    p.paths = Some(PathRoutes { argument: r#"{"default":"push","rules":[["site/**","ask"]]}"#.into(), approver: Some("owner".into()) });
    p
}
#[test]
fn a_path_route_step_is_one_generic_step_between_the_ticket_gates_and_the_join() {
    let d = make(&routed_plan());
    assert_eq!(ids(&d), ["provision", "build", "route", "approve", "join"]);
    let route = &d.stages[2];
    assert_eq!(route.kind, StageKind::Route);
    assert_eq!(route.routes["push"], Target::Step("join".into()));
    assert_eq!(route.routes["ask"], Target::Step("approve".into()));
    assert!(!route.routes.contains_key("pull_request"), "a label nobody routes ends the run");
    assert_eq!(route.operation.arguments[1], routed_plan().paths.unwrap().argument);
    // Without an approver there is nowhere for `ask` to go, so the plan is not built.
    let mut p = routed_plan(); p.paths.as_mut().unwrap().approver = None;
    let d = make(&p);
    assert_eq!(ids(&d), ["provision", "build", "route", "join"]);
    assert!(!d.stages[2].routes.contains_key("ask"));
}
#[test]
fn a_ticket_on_the_push_route_skips_the_approval_and_one_on_the_ask_route_waits_for_it() {
    let mut w = Walk::new();
    let d = make(&routed_plan());
    w.enqueue("quiet", d.clone());
    w.enqueue("loud", d);
    for _ in 0..40 {
        let ids: Vec<String> = w.state.items.keys().cloned().collect();
        let mut moved = false;
        for id in &ids {
            let item = &w.state.items[id];
            if item.pending.is_some() && item.definition.stages[item.stage].kind == StageKind::Route {
                w.label(id, if id == "loud" { "ask" } else { "push" }); moved = true; break;
            }
        }
        if !moved && !w.tick() { break; }
    }
    assert!(done(&w, "quiet") && done(&w, "loud"));
    assert_eq!(passed_through(&w, "quiet"), ["provision", "build", "route"]);
    assert_eq!(passed_through(&w, "loud"), ["provision", "build", "route", "approve"]);
}
#[test]
fn a_route_that_answers_rejected_fails_the_ticket_and_lands_nothing() {
    let mut w = Walk::new();
    w.enqueue("odd", make(&routed_plan()));
    while w.state.items["odd"].definition.stages[w.state.items["odd"].stage].kind != StageKind::Route || w.state.items["odd"].pending.is_none() { assert!(w.tick()); }
    w.outcome("odd", Outcome::Rejected);
    assert_eq!(w.state.items.get("odd").map(|i| i.phase.clone()).or_else(|| w.state.archive.get("odd").map(|a| a.phase.clone())), Some(Phase::Failed));
    assert!(!w.visited.iter().any(|(_, s)| s == "approve" || s == "join"));
}
#[test]
fn a_route_step_is_refused_in_a_group_and_in_an_unrouted_definition() {
    let mut d = make(&routed_plan());
    d.schema = 1; d.groups.clear();
    assert!(d.validate().is_err());
    let mut d = make(&routed_plan());
    let route = d.stages.remove(2);
    d.groups.get_mut("landing").unwrap().steps.insert(0, route);
    assert!(d.validate().is_err());
}

/// Walk one ticket's group up to its CI wait on the candidate's branch (ov-1269).
fn at_candidate_ci() -> (Walk, String) {
    let mut w = Walk::new();
    w.enqueue("one", make(&plan(Template::BatchedPush)));
    loop {
        let group = w.state.items.keys().find(|i| *i != "one").cloned();
        if let Some(group) = group.filter(|g| w.at(g) == "ci") { return (w, group); }
        assert!(w.tick(), "the group never reached its CI wait");
    }
}
fn ci(w: &mut Walk, group: &str, label: &str, failure: Option<GroupFailure>) {
    w.outcome(group, |evidence| Outcome::CiResult { landing_ci: None, label: label.into(), evidence, run: None, failure: failure.clone() });
}
#[test]
fn a_green_candidate_ci_lets_the_push_move_the_target_to_that_commit() {
    let (mut w, group) = at_candidate_ci();
    let candidate = w.state.items[&group].candidate.clone();
    assert_eq!(w.state.items[&group].pushed, None, "nothing has moved the target yet");
    ci(&mut w, &group, "passed", None);
    assert_eq!(w.at(&group), "push");
    w.pass(&group);
    let landed = w.state.items.get(&group).and_then(|g| g.pushed.clone())
        .or_else(|| w.state.archive.get(&group).and_then(|a| a.group.as_ref()).and_then(|g| g.pushed.clone()));
    assert_eq!(landed, candidate, "the target moves to the commit CI passed, and no second CI wait follows");
    assert!(done(&w, "one"));
}
#[test]
fn a_red_candidate_ci_fails_the_group_naming_the_job_and_never_pushes() {
    let (mut w, group) = at_candidate_ci();
    let failure = GroupFailure { job: "Rust tests (Linux, shard 2)".into(), first_line: "assertion failed".into(), split: false };
    ci(&mut w, &group, "rejected", Some(failure.clone()));
    let g = &w.state.items[&group];
    assert_eq!(g.phase, Phase::Failed);
    assert_eq!(g.pushed, None, "main is untouched");
    assert_eq!(g.group_failure.as_ref().map(|f| f.job.as_str()), Some("Rust tests (Linux, shard 2)"));
    assert!(!w.visited.iter().any(|(i, s)| i == &group && s == "push"));
    // The ticket hears `rejected`, not `landed`, and goes back to its build.
    assert_eq!(w.at("one"), "build");
}
#[test]
fn a_cancelled_candidate_ci_fails_the_group_and_never_pushes() {
    let (mut w, group) = at_candidate_ci();
    ci(&mut w, &group, "cancelled", None);
    let g = &w.state.items[&group];
    assert_eq!((&g.phase, &g.pushed), (&Phase::Failed, &None));
    assert_eq!(w.at("one"), "build");
}
#[test]
fn a_group_that_branches_its_candidate_pushes_only_what_ci_passed() {
    let d = make(&plan(Template::BatchedPush));
    let group = |edit: &dyn Fn(&mut Vec<Stage>)| {
        let mut d = d.clone();
        edit(&mut d.groups.get_mut("landing").unwrap().steps);
        d.validate()
    };
    assert_eq!(group(&|_| {}), Ok(()));
    // The push before the CI wait: the target would move to a commit CI hasn't passed.
    assert_eq!(group(&|s| { let push = s.pop().unwrap(); s.insert(4, push); }), Err(Refusal::Definition));
    // No CI wait at all after the branch push.
    assert_eq!(group(&|s| { s.remove(4); }), Err(Refusal::Definition));
    // A CI wait before any push, with no branch push to look at.
    assert_eq!(group(&|s| { s.remove(2); }), Err(Refusal::Definition));
    // A ticket's own steps never branch a candidate: that is the group's.
    let mut ticket = d.clone();
    ticket.stages.insert(2, d.groups["landing"].steps[2].clone());
    assert_eq!(ticket.validate(), Err(Refusal::Definition));
}
