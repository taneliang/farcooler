//! Routes, labeled results and retry. Every fixture is private to this file.
use farcooler_workflow::*;
use std::collections::BTreeSet;

fn input(state: &State, command: Command, grant: Grant) -> Input {
    Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1, id: format!("command-{}", state.revision + 1),
        workspace: state.workspace.clone(), expected_revision: state.revision, epoch: state.epoch,
        source: "fixture".into(), source_sequence: state.revision + 1, now_ms: 1000, grant, command }
}
fn enqueue(state: &State, definition: Definition, item: &str, resource: &str) -> Input {
    input(state, Command::Enqueue { item: item.into(), definition, policy_pin: "policy-1".into(),
        resource: resource.into(), dependencies: BTreeSet::new(), initial_candidate: None }, Grant::Controller)
}
fn evidence(item: &Item) -> Evidence {
    Evidence { candidate: item.candidate.clone().unwrap_or("candidate-a".into()),
        manifest: "sha256:manifest".into(), receipt: "operation-receipt".into(), policy_pin: item.policy_pin.clone() }
}
fn observe(state: &State, outcome: Outcome) -> Input {
    let item = &state.items["item"];
    let effect = item.pending.clone().unwrap();
    input(state, Command::Observe { item: "item".into(), effect: effect.clone(), run: item.run.clone(),
        fence: item.fence, outcome }, Grant::Operation { effect, run: item.run.clone(), fence: item.fence })
}
fn pass(state: &State) -> Input { observe(state, Outcome::Passed(evidence(&state.items["item"]))) }
fn reject(state: &State) -> Input { observe(state, Outcome::Rejected(evidence(&state.items["item"]))) }
fn label(state: &State, name: &str) -> Input {
    observe(state, Outcome::Labeled(name.into(), evidence(&state.items["item"])))
}
fn start(definition: Definition) -> State {
    let state = State::empty("workspace".into(), 1);
    step(&state, &enqueue(&state, definition, "item", "repo/branch")).unwrap().state
}
fn go(state: State, command: Input) -> State { step(&state, &command).unwrap().state }
fn stage(state: &State) -> String {
    let item = &state.items["item"];
    item.definition.stages[item.stage].id.clone()
}
/// provision, build, check, review, land, ci: the coding sequence on schema 2.
fn routed() -> Definition {
    let mut d = Definition::coding();
    d.schema = 2; d.max_reworks = 0; d.rework_target = None;
    d.stages[2].routes.insert("rejected".into(), Target::Step("stage-1".into()));
    d.stages[2].routes.insert("skip-review".into(), Target::Step("stage-4".into()));
    d.stages[2].limit = 2;
    d.stages[3].routes.insert("rejected".into(), Target::Step("stage-1".into()));
    d.stages[3].limit = 2;
    d
}
fn bad(edit: impl FnOnce(&mut Definition)) -> Result<(), Refusal> {
    let mut d = routed(); edit(&mut d); d.validate()
}
/// Drive provision and build to the check.
fn to_check(mut state: State) -> State {
    while stage(&state) != "stage-2" { state = go(state.clone(), pass(&state)); }
    state
}

#[test]
fn a_rejected_check_routes_back_to_the_build_and_forgets_the_candidate() {
    let state = to_check(start(routed()));
    assert!(state.items["item"].candidate.is_some());
    let state = go(state.clone(), reject(&state));
    assert_eq!(stage(&state), "stage-1");
    assert_eq!(state.items["item"].candidate, None);
    assert_eq!(state.items["item"].phase, Phase::Running);
    assert_eq!(state.items["item"].back_edges["stage-2"], 1);
}
#[test]
fn a_back_edge_stops_at_its_limit_and_the_run_fails() {
    let mut state = to_check(start(routed()));
    for round in 1..=2 {
        state = go(state.clone(), reject(&state));
        assert_eq!(stage(&state), "stage-1", "round {round}");
        state = to_check(state);
    }
    state = go(state.clone(), reject(&state));
    assert_eq!(state.items["item"].phase, Phase::Failed);
    assert_eq!(stage(&state), "stage-2");
}
#[test]
fn a_labeled_result_follows_its_route_and_skips_steps() {
    let state = to_check(start(routed()));
    let state = go(state.clone(), label(&state, "skip-review"));
    assert_eq!(stage(&state), "stage-4");
    assert_eq!(state.items["item"].phase, Phase::Running);
}
#[test]
fn a_label_the_step_never_declared_is_refused() {
    let state = to_check(start(routed()));
    assert_eq!(step(&state, &label(&state, "mystery")), Err(Refusal::Evidence));
}
#[test]
fn a_label_is_refused_on_a_schema_1_definition() {
    let mut state = start(Definition::coding());
    state = go(state.clone(), pass(&state));
    assert_eq!(step(&state, &label(&state, "passed")), Err(Refusal::Invalid));
}
#[test]
fn a_done_route_finishes_the_run_early() {
    let mut d = routed();
    d.stages[2].routes.insert("shipped".into(), Target::Done);
    let state = to_check(start(d));
    let state = go(state.clone(), label(&state, "shipped"));
    assert_eq!(state.items["item"].phase, Phase::Done);
}
#[test]
fn an_unrouted_rejection_fails_and_an_unrouted_pass_falls_through() {
    let mut d = routed();
    d.stages[3].routes.clear(); d.stages[3].limit = 0;
    let state = to_check(start(d));
    let passed = go(state.clone(), pass(&state));
    assert_eq!(stage(&passed), "stage-3");
    let failed = go(passed.clone(), reject(&passed));
    assert_eq!(failed.items["item"].phase, Phase::Failed);
}
#[test]
fn a_review_reason_follows_a_back_edge_and_is_kept() {
    let mut d = routed();
    d.stages[3].kind = StageKind::Review(Reviewer::Person("owner".into()));
    let mut state = to_check(start(d));
    state = go(state.clone(), pass(&state));
    assert_eq!(state.items["item"].phase, Phase::WaitingReview);
    let item = &state.items["item"];
    let review = input(&state, Command::Review { item: "item".into(), run: item.run.clone(),
        evidence: evidence(item), passed: false, reason: Some("Handle the empty case.".into()) },
        Grant::Decision { principal: "owner".into() });
    let state = go(state.clone(), review);
    assert_eq!(stage(&state), "stage-1");
    assert_eq!(state.items["item"].rework_history.len(), 1);
    assert_eq!(state.items["item"].iteration, 1);
}
#[test]
fn routed_runs_replay_to_the_same_state() {
    let mut state = State::empty("workspace".into(), 1);
    let mut log = vec![enqueue(&state, routed(), "item", "repo/branch")];
    state = step(&state, &log[0]).unwrap().state;
    let mut rejected = 0;
    while state.items["item"].phase != Phase::Done {
        let event = if stage(&state) == "stage-2" && rejected < 2 { rejected += 1; reject(&state) }
            else if stage(&state) == "stage-2" { label(&state, "skip-review") } else { pass(&state) };
        let transition = step(&state, &event).unwrap();
        assert_eq!(step(&state, &event).unwrap(), transition);
        state = transition.state; log.push(event);
    }
    let mut replay = State::empty("workspace".into(), 1);
    for event in log { replay = step(&replay, &event).unwrap().state; }
    assert_eq!(digest(&state), digest(&replay));
}
#[test]
fn schema_1_definitions_serialize_and_pin_exactly_as_before() {
    let text = serde_json::to_string(&Definition::coding()).unwrap();
    for key in ["routes", "limit", "back_edges", "retries"] { assert!(!text.contains(key), "{key}"); }
    assert_eq!(Definition::coding().pin(), "wf1:25734e5f86665b36583002c68160dd4969a40cf29a6d5aa3fbc6f08feba2ffa4");
}

#[test]
fn the_validator_accepts_the_routed_fixture() { assert_eq!(bad(|_| {}), Ok(())); }
#[test]
fn a_back_edge_may_be_taken_up_to_five_times() {
    // ov-1071: reviews have needed four rounds of fixes.
    assert_eq!(bad(|d| { d.stages[2].limit = MAX_BACK_EDGE_LIMIT; }), Ok(()));
    assert_eq!(MAX_BACK_EDGE_LIMIT, 5);
}
#[test]
fn the_validator_rejects_bad_routes() {
    type Break = Box<dyn FnOnce(&mut Definition)>;
    let cases: Vec<(&str, Break)> = vec![
        ("route to a missing step", Box::new(|d| { d.stages[2].routes.insert("skip-review".into(), Target::Step("nope".into())); })),
        ("back edge with no limit", Box::new(|d| { d.stages[2].limit = 0; })),
        ("limit with no back edge", Box::new(|d| { d.stages[0].limit = 1; })),
        ("limit above five", Box::new(|d| { d.stages[2].limit = 6; })),
        ("custom label on a build", Box::new(|d| { d.stages[1].routes.insert("odd".into(), Target::Done); })),
        ("bad label text", Box::new(|d| { d.stages[2].routes.insert("has space".into(), Target::Done); })),
        ("unreachable steps", Box::new(|d| { d.stages[0].routes.insert("passed".into(), Target::Done); })),
        ("done is unreachable", Box::new(|d| { d.stages[5].routes.insert("passed".into(), Target::Fail); })),
        ("routes with a rework target", Box::new(|d| { d.max_reworks = 1; d.rework_target = Some("stage-1".into()); })),
        ("rework target without schema 1", Box::new(|d| { d.rework_target = Some("stage-1".into()); })),
        ("routes on schema 1", Box::new(|d| { d.schema = 1; d.max_reworks = 2; d.rework_target = Some("stage-1".into()); })),
        ("unknown schema", Box::new(|d| { d.schema = 3; })),
    ];
    for (name, edit) in cases { assert_eq!(bad(edit), Err(Refusal::Definition), "{name}"); }
}
#[test]
fn no_route_goes_back_across_a_landing() {
    // A landing moves the base; going back through it would land on a stale base.
    for (name, from, to) in [("ci back to the build", 5, "stage-1"), ("ci back to the landing", 5, "stage-4"),
                             ("landing to itself", 4, "stage-4"), ("landing back to the check", 4, "stage-2")] {
        let result = bad(|d| { d.stages[from].routes.insert("rejected".into(), Target::Step(to.into())); d.stages[from].limit = 1; });
        assert_eq!(result, Err(Refusal::Definition), "{name}");
    }
    // A back edge that stays after the landing is fine.
    let mut d = routed();
    d.stages[5].routes.insert("rejected".into(), Target::Step("stage-5".into())); d.stages[5].limit = 1;
    assert_eq!(d.validate(), Ok(()));
}
#[test]
fn a_route_cannot_reach_a_step_that_needs_a_candidate_before_one_exists() {
    // The provision step jumps straight to the check: no build has made a candidate.
    // The build stays reachable through the check's own back edge, so only the candidate rule objects.
    let result = bad(|d| { d.stages[0].routes.insert("passed".into(), Target::Step("stage-2".into())); });
    assert_eq!(result, Err(Refusal::Definition));
}
#[test]
fn a_back_edge_to_a_build_needs_no_candidate_but_one_to_a_check_keeps_it() {
    let mut d = routed();
    d.stages[3].routes.insert("rejected".into(), Target::Step("stage-2".into()));
    assert_eq!(d.validate(), Ok(()));
    let mut state = to_check(start(d));
    state = go(state.clone(), pass(&state));
    let candidate = state.items["item"].candidate.clone();
    state = go(state.clone(), reject(&state));
    assert_eq!(stage(&state), "stage-2");
    assert_eq!(state.items["item"].candidate, candidate);
}
#[test]
fn a_publication_can_lower_a_limit_below_what_a_run_has_already_spent() {
    let mut state = to_check(start(routed()));
    for _ in 0..2 { state = to_check(go(state.clone(), reject(&state))); }
    let mut definition = state.items["item"].definition.clone();
    definition.stages[2].limit = 1;
    let change = input(&state, Command::AdoptPublication { policy_pin: definition.pin(), definition,
        items: [("item".into(), false)].into(), why: Default::default() }, Grant::Controller);
    let state = go(state, change);
    assert_eq!(state.items["item"].back_edges["stage-2"], 2);
    let state = go(state.clone(), reject(&state));
    assert_eq!(state.items["item"].phase, Phase::Failed);
    assert_eq!(state.items["item"].back_edges["stage-2"], 2);
}

#[test]
fn the_state_validator_refuses_forged_back_edge_counts() {
    let state = to_check(start(routed()));
    // A count above the step's limit, even with a matching iteration.
    let mut over = state.clone();
    let item = over.items.get_mut("item").unwrap();
    item.back_edges.insert("stage-2".into(), 3); item.iteration = 3;
    assert_eq!(step(&over, &pass(&over)), Err(Refusal::Invalid));
    // A count that disagrees with the iteration.
    let mut off = state.clone();
    off.items.get_mut("item").unwrap().back_edges.insert("stage-2".into(), 1);
    assert_eq!(step(&off, &pass(&off)), Err(Refusal::Invalid));
    // A count for a step that does not exist.
    let mut ghost = state.clone();
    let item = ghost.items.get_mut("item").unwrap();
    item.back_edges.insert("nowhere".into(), 1); item.iteration = 1;
    assert_eq!(step(&ghost, &pass(&ghost)), Err(Refusal::Invalid));
}

fn failed() -> State {
    let mut state = start(Definition::coding());
    // Two attempts at the provision step, both unsafe: the run fails there.
    for _ in 0..2 { state = go(state.clone(), observe(&state, Outcome::SafeFailure)); }
    assert_eq!(state.items["item"].phase, Phase::Failed);
    state
}
fn retry(state: &State) -> Input { input(state, Command::Retry { item: "item".into() }, Grant::Controller) }
#[test]
fn a_controller_can_retry_a_failed_run_and_it_runs_the_same_step_again() {
    let state = failed();
    let old_run = state.items["item"].run.clone();
    let transition = step(&state, &retry(&state)).unwrap();
    assert_eq!(transition.effects.len(), 1);
    let item = &transition.state.items["item"];
    assert_eq!((item.phase.clone(), item.stage, item.attempt, item.retries), (Phase::Running, 0, 1, 1));
    assert_ne!(item.run, old_run);
    assert_eq!(step(&state, &retry(&state)).unwrap(), transition);
}
#[test]
fn only_a_controller_can_retry_and_only_a_failed_run() {
    let state = failed();
    let mut other = retry(&state); other.grant = Grant::Decision { principal: "owner".into() };
    assert_eq!(step(&state, &other), Err(Refusal::Unauthorized));
    let running = start(Definition::coding());
    assert_eq!(step(&running, &retry(&running)), Err(Refusal::Phase));
    let cancelled = go(state.clone(), input(&state, Command::Cancel { item: "item".into() , reason: None }, Grant::Controller));
    assert_eq!(step(&cancelled, &retry(&cancelled)), Err(Refusal::Phase));
}
#[test]
fn retries_are_bounded() {
    let mut state = failed();
    for _ in 0..MAX_RETRIES {
        state = go(state.clone(), retry(&state));
        for _ in 0..2 { state = go(state.clone(), observe(&state, Outcome::SafeFailure)); }
        assert_eq!(state.items["item"].phase, Phase::Failed);
    }
    assert_eq!(step(&state, &retry(&state)), Err(Refusal::Limit));
}
#[test]
fn a_rescope_renews_an_exhausted_step_retry_allowance() {
    let definition = routed();
    let build_attempts = definition.stages[1].max_attempts;
    let review_limit = definition.stages[3].limit;
    let retry_limit = definition.execution_limits().retries;
    let mut state = start(definition);
    state = go(state.clone(), pass(&state));

    for _ in 0..2 {
        assert_eq!(stage(&state), "stage-1");
        for _ in 0..retry_limit {
            for _ in 0..build_attempts {
                state = go(state.clone(), observe(&state, Outcome::SafeFailure));
            }
            state = go(state.clone(), retry(&state));
        }
        for _ in 0..=review_limit {
            state = to_check(state);
            state = go(state.clone(), pass(&state));
            assert_eq!(stage(&state), "stage-3");
            state = go(state.clone(), reject(&state));
        }
        // The gate's third rejection is the run's third review round: it stops for a re-scope (ov-1978), which
        // renews the step retries as the restart at the review limit did.
        let failed = &state.items["item"];
        assert_eq!(failed.phase, Phase::Failed);
        assert_eq!(failed.retries, retry_limit);
        assert!(failed.rescope_wait().is_some());
        assert_eq!(step(&state, &retry(&state)), Err(Refusal::TicketControl(RESCOPE_NOT_RETRY.into())));

        let restart = input(&state, Command::Rescope { item: "item".into(), brief: "Re-scoped.".into() }, Grant::Controller);
        state = go(state.clone(), restart);
        let restarted = &state.items["item"];
        assert_eq!(restarted.phase, Phase::Running);
        assert_eq!(restarted.retries, 0);
        assert!(!restarted.back_edges.contains_key("stage-3"));
    }
}
#[test]
fn a_retry_waits_when_another_run_holds_the_resource() {
    let mut state = failed();
    state = go(state.clone(), enqueue(&state, Definition::coding(), "other", "repo/branch"));
    assert_eq!(state.items["other"].phase, Phase::Running);
    let state = go(state.clone(), retry(&state));
    assert_eq!(state.items["item"].phase, Phase::Blocked);
}

#[test]
fn send_back_refuses_an_exhausted_gate_and_restarts_one_under_budget() {
    let mut state = to_check(start(routed()));
    for _ in 0..2 { state = go(state.clone(), reject(&state)); state = to_check(state); }
    state = go(state.clone(), reject(&state));
    let before = state.clone();
    let command = input(&state, Command::SendBack { item: "item".into(), reason: "Fix it".into() }, Grant::Controller);
    assert_eq!(step(&state, &command), Err(Refusal::SendBackRefused(
        "stage-2: The back-edge limit of 2 has been reached.".into())));
    assert_eq!(state, before);
    assert_eq!(back_edge_budgets(&state.items["item"])["stage-2"], BackEdgeBudget { used: 2, limit: 2 });
    assert_eq!(back_edge_budgets(&state.items["item"])["stage-1"], BackEdgeBudget { used: 0, limit: 0 });

    let mut d = routed();
    d.stages[2].routes.remove("rejected");
    // Keep a back edge on another result, so rejection fails with budget remaining.
    d.stages[2].routes.insert("retry".into(), Target::Step("stage-1".into()));
    let state = to_check(start(d));
    let state = go(state.clone(), reject(&state));
    let command = input(&state, Command::SendBack { item: "item".into(), reason: "Fix it".into() }, Grant::Controller);
    let mut busy = command.clone();
    busy.busy_resources.insert("repo/branch".into());
    assert_eq!(step(&state, &busy), Err(Refusal::SendBackRefused(
        "stage-1: The build could not start because its resource is unavailable.".into())));
    assert_eq!(state.items["item"].sent_back.len(), 0);
    let transition = step(&state, &command).unwrap();
    assert_eq!(transition.state.items["item"].phase, Phase::Running);
    assert_eq!(stage(&transition.state), "stage-1");
    assert_eq!(transition.effects[0].kind, EffectKind::Execute(StageKind::Build));
}

#[test]
fn published_limits_override_retries_back_edges_and_model_counts() {
    let mut d = routed();
    d.stages[2].limit = 6;
    d.models.insert("stage-1".into(), (0..12).map(|n| format!("codex:model-{n}")).collect());
    assert_eq!(d.validate(), Err(Refusal::Definition));
    d.limits = Some(scheduling::Limits { retries: 6, back_edges: 6, models: 12, ..Default::default() });
    d.validate().unwrap();
    let mut state = start(d);
    // Exhaust the stage's two attempts, six retries, then refuse the seventh.
    for attempt in 0..=6 {
        for _ in 0..2 { state = go(state.clone(), observe(&state, Outcome::SafeFailure)); }
        assert_eq!(state.items["item"].phase, Phase::Failed);
        if attempt < 6 { state = go(state.clone(), retry(&state)); }
    }
    assert_eq!(step(&state, &retry(&state)), Err(Refusal::Limit));
}

fn changes(state: &State) -> Input {
    let item = &state.items["item"];
    observe(state, Outcome::ReviewRejected { evidence: evidence(item),
        summary: "Changes needed:\n- Bound the retry loop\n2. Add a test for the third round".into(), receipt: "review-receipt".into(), broken: Some(false) })
}

/// Retry, RestartReview, a send-back and a new run in its place are each refused with the way out (ov-2029).
fn refuses_every_plain_restart(state: &State) {
    let refused = Err(Refusal::TicketControl(RESCOPE_NOT_RETRY.into()));
    let definition = state.items["item"].definition.clone();
    for command in [
        Command::Retry { item: "item".into() },
        Command::RestartReview { item: "item".into() },
        Command::Start { never_land: false, start_load: None, item: "item".into(), definition, policy_pin: "policy-2".into(), resource: "run".into(),
            dependencies: Default::default(), initial_candidate: None, models: Default::default(), tree: None, with: Vec::new() },
    ] {
        assert_eq!(step(state, &input(state, command.clone(), Grant::Controller)), refused, "{command:?}");
    }
    // A send-back's refusal is kept on the item, so it is one of its own.
    let back = Command::SendBack { item: "item".into(), reason: "Once more.".into() };
    assert_eq!(step(state, &input(state, back, Grant::Controller)),
        Err(Refusal::SendBackRefused(format!("stage-3: {RESCOPE_NOT_RETRY}"))));
}

/// ov-1978: the third "changes requested" stops the run at its review, its line listing the open items, instead of
/// sending it back again. Retry is refused there; a rescope restarts its build in the same tree with a fresh brief,
/// and its rounds count from none.
#[test]
fn the_third_changes_requested_stops_for_a_rescope_and_a_rescope_restarts_the_build() {
    let mut definition = routed();
    definition.stages[3].limit = 5;
    let mut state = to_check(start(definition));
    // Rounds 1 and 2 go back to the build; the third stops it, whatever allowance the gate has left.
    for round in 1..=2 {
        state = go(state.clone(), pass(&state));
        assert_eq!(stage(&state), "stage-3");
        state = go(state.clone(), changes(&state));
        assert_eq!((stage(&state), state.items["item"].review_rounds), ("stage-1".into(), round));
        state = to_check(state);
    }
    state = go(state.clone(), pass(&state));
    state = go(state.clone(), changes(&state));

    let stopped = &state.items["item"];
    assert_eq!((stopped.phase.clone(), stage(&state), stopped.review_rounds), (Phase::Failed, "stage-3".into(), 3));
    let wait = stopped.rescope_wait().expect("waiting for a re-scope");
    assert!(wait.starts_with(RESCOPE_WAIT), "{wait}");
    assert!(wait.contains("Open items: (1) Bound the retry loop (2) Add a test for the third round."), "{wait}");
    assert!(stopped.failed_reason().unwrap().starts_with("stage-3: Waiting for a re-scope:"), "{:?}", stopped.reason);
    assert_eq!(stopped.open_items(), ["Bound the retry loop", "Add a test for the third round"]);

    // The loop is over: no plain restart is taken, though the gate has send-backs left.
    refuses_every_plain_restart(&state);

    let brief = rescope_brief(3, &stopped.open_items(), false);
    assert!(brief.contains("fresh agent") && brief.contains("- Bound the retry loop"), "{brief}");
    let rescope = input(&state, Command::Rescope { item: "item".into(), brief: brief.clone() }, Grant::Controller);
    let mut other = rescope.clone(); other.grant = Grant::Decision { principal: "owner".into() };
    assert_eq!(step(&state, &other), Err(Refusal::Unauthorized));
    let transition = step(&state, &rescope).unwrap();
    let restarted = &transition.state.items["item"];
    assert_eq!((restarted.phase.clone(), stage(&transition.state)), (Phase::Running, "stage-1".into()));
    assert_eq!((restarted.review_rounds, restarted.retries, restarted.back_edges.get("stage-3")), (0, 0, None));
    assert_eq!(restarted.brief.as_deref(), Some(brief.as_str()));
    assert_eq!(transition.effects.iter().map(|e| e.brief.as_deref()).collect::<Vec<_>>(), [Some(brief.as_str())]);
    // A run that isn't waiting for one takes no rescope.
    assert_eq!(step(&transition.state, &input(&transition.state, Command::Rescope { item: "item".into(), brief }, Grant::Controller)),
        Err(Refusal::Phase));
}

#[test]
fn open_items_are_the_findings_lines_without_bullets_and_fit_a_reason() {
    assert_eq!(open_items_of("One paragraph that\nwraps."), ["One paragraph that", "wraps."]);
    assert_eq!(open_items_of("Fix these:\n* a\n3) b\n\n- c"), ["a", "b", "c"]);
    assert_eq!(open_items_of("Fix the race."), ["Fix the race."]);
    let long: Vec<String> = (0..MAX_OPEN_ITEMS).map(|n| format!("{n} {}", "x".repeat(390))).collect();
    let brief = rescope_brief(3, &long, true);
    assert!(valid_rework_reason(&brief) && brief.contains("more on the ticket)"), "{}", brief.len());
}

/// ov-2029: a gate's send-back limit stops the run for a re-scope as the third round does, so a plain retry can't send
/// it round again (ov-1760 was retried past its design limit by hand and drew two more findings). Retry, RestartReview
/// and a model move are refused with the way out; only a re-brief or a split restarts it.
#[test]
fn a_gates_send_back_limit_offers_only_a_rebrief_or_a_split_and_refuses_a_plain_retry() {
    let mut definition = routed();
    definition.stages[3].limit = 1;
    definition.models.insert("stage-1".into(), vec!["claude:opus".into(), "claude:sonnet".into()]);
    let mut state = to_check(start(definition));
    // Round 1 spends the gate's one send-back; round 2 reaches its limit, before the third round would.
    state = go(state.clone(), pass(&state));
    state = go(state.clone(), changes(&state));
    state = to_check(state);
    state = go(state.clone(), pass(&state));
    state = go(state.clone(), changes(&state));

    let stopped = &state.items["item"];
    assert_eq!((stopped.phase.clone(), stage(&state), stopped.review_rounds), (Phase::Failed, "stage-3".into(), 2));
    assert!(stopped.rescope_due());
    let wait = stopped.rescope_wait().expect("waiting for a re-scope at the limit");
    assert!(wait.starts_with(RESCOPE_WAIT) && wait.contains("send-back limit of 1") && wait.contains("--split")
        && wait.contains("Open items: (1) Bound the retry loop (2) Add a test for the third round.")
        && !wait.contains("workflow model"), "{wait}");

    assert!(RESCOPE_NOT_RETRY.contains("re-brief") && RESCOPE_NOT_RETRY.contains("--split"), "{RESCOPE_NOT_RETRY}");
    refuses_every_plain_restart(&state);
    let model = Command::SetModel { item: "item".into(), model: "claude:sonnet".into(), step: Some("stage-1".into()) };
    assert_eq!(step(&state, &input(&state, model, Grant::Controller)), Err(Refusal::TicketControl(RESCOPE_NOT_RETRY.into())));

    for split in [false, true] {
        let brief = rescope_brief(stopped.review_rounds, &stopped.open_items(), split);
        let transition = step(&state, &input(&state, Command::Rescope { item: "item".into(), brief: brief.clone() }, Grant::Controller)).unwrap();
        let restarted = &transition.state.items["item"];
        assert_eq!((restarted.phase.clone(), stage(&transition.state)), (Phase::Running, "stage-1".into()));
        assert_eq!((restarted.review_rounds, restarted.back_edges.get("stage-3")), (0, None));
        assert_eq!(restarted.brief.as_deref(), Some(brief.as_str()));
    }
}

/// A run an earlier engine stopped at a gate's limit, with the old line, is held to the same rule (ov-2029): no plain
/// retry, and a rescope restarts it.
#[test]
fn a_run_stopped_at_its_limit_by_an_earlier_engine_refuses_a_retry_and_takes_a_rescope() {
    let mut definition = routed();
    definition.stages[3].limit = 1;
    let mut state = to_check(start(definition));
    state = go(state.clone(), pass(&state));
    state = go(state.clone(), changes(&state));
    state = to_check(state);
    state = go(state.clone(), pass(&state));
    state = go(state.clone(), changes(&state));
    // As an earlier engine left it: the plain limit failure, and rounds it never counted.
    let item = state.items.get_mut("item").unwrap();
    let cause = "The review rejected the candidate after reaching its send-back limit of 1.";
    item.failure = Some(cause.into());
    item.reason = Some(format!("stage-3: {cause}"));
    item.review_rounds = 0;
    assert!(item.rescope_wait().is_none() && item.review_limit_failure().is_some() && item.rescope_due());

    assert_eq!(step(&state, &retry(&state)), Err(Refusal::TicketControl(RESCOPE_NOT_RETRY.into())));
    let transition = step(&state, &input(&state, Command::Rescope { item: "item".into(), brief: "Re-scoped.".into() }, Grant::Controller)).unwrap();
    assert_eq!((transition.state.items["item"].phase.clone(), stage(&transition.state)), (Phase::Running, "stage-1".into()));
}
