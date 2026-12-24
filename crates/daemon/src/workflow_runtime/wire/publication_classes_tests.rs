//! Which runs each kind of workflow change reaches (ov-1906): docs/publication-changes.md, row by row.
use super::*;
use super::super::coding_verbs_tests::{batched_push, lander};
use super::publication_moves_tests::{board_of, mutation, Board};
use farcooler_protocol::workflow_config::AdapterConfiguration;
use farcooler_protocol::workflow_commands::Action;
use farcooler_store::workflow_publication::Configuration;

/// provision, build, check, the owner's review, join; then the group's base, fold, gate, push and ci.
async fn landing_board() -> Board {
    let (dir, fixture) = lander("pass").await;
    let mut definition = batched_push(&fixture, "any", 5000);
    let review = fixture.coding.as_ref().unwrap()
        .stage("review", StageKind::Review(Reviewer::Person("owner".into())), "coding-review/v1", "person:owner");
    definition.stages.insert(3, review);
    board_of(dir, fixture, definition).await
}

impl Board {
    fn state(&self) -> State { self.runtime.state(&self.workspace).unwrap().unwrap() }
    fn step(&self, id: &str) -> String { let i = &self.state().items[id]; i.definition.stages[i.stage].id.clone() }
    fn published(&self) -> String { self.runtime.store.workflow_configuration(&self.workspace).unwrap().unwrap().pin }
    async fn pump_until(&mut self, what: impl Fn(&State) -> bool) {
        for time in 2..40 {
            if what(&self.state()) { return; }
            self.runtime.pump(time).await.unwrap();
        }
        assert!(what(&self.state()), "{:?}", self.state().items.values().map(|i| (&i.phase, i.stage, &i.failure)).collect::<Vec<_>>());
    }
    /// Put the step `id` waits to start in flight, as the runner does before it runs one.
    fn admit(&self, id: &str) -> Effect {
        let state = self.state();
        let effect = state.items[id].pending.clone().unwrap();
        let claim = self.runtime.store.workflow_claim_effect(&self.workspace, &effect, "busy", state.revision, state.epoch, 10, 100).unwrap().unwrap();
        assert!(self.runtime.store.workflow_admit_effect(&claim, 10).unwrap());
        self.runtime.store.workflow_outbox(&self.workspace).unwrap().into_iter().find(|s| s.effect.id == effect).unwrap().effect
    }
    /// The step in flight ends well.
    fn pass(&self, effect: &Effect) {
        let evidence = Evidence { candidate: effect.candidate.clone().unwrap_or_else(|| self.config.base.clone()),
            manifest: "m".into(), receipt: "r".into(), policy_pin: effect.policy_pin.clone() };
        assert!(self.runtime.observe(&self.workspace, effect, Outcome::Passed(evidence), false, 11).unwrap());
    }
    fn review(&self, id: &str) {
        let state = self.state();
        let item = &state.items[id];
        let reply = self.runtime.wire_command(&self.workspace, "owner", Action::Review { mutation: mutation(&format!("review-{id}"), state.revision, 50),
            item: id.into(), run: item.run.clone(), pin: item.pin.clone(), evidence: item.last_evidence.clone().unwrap(),
            passed: true, reason: None }).unwrap();
        assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    }
    /// Publish `change` over what is published now.
    fn republish(&self, id: &str, change: impl FnOnce(&mut CodingConfig), shape: impl FnOnce(&mut Definition)) {
        let (mut definition, config) = self.changed(change);
        shape(&mut definition);
        self.publish(id, Some(self.published()), definition, config);
    }
    fn adopt(&self) -> bool { self.runtime.adopt_publication(&self.workspace, 12).unwrap() }
}
fn phase(state: &State, id: &str, phase: Phase) -> bool { state.items.get(id).is_some_and(|i| i.phase == phase) }

/// The acceptance case: R-155's build_slots, with a new landing gate and a new route, while three tickets are at
/// build, review and WaitingJoin.
#[tokio::test]
async fn a_publish_restarts_none_of_three_runs_at_build_review_and_waiting_join() {
    let mut board = landing_board().await;
    board.enqueue("ov-3", 1);
    board.pump_until(|s| phase(s, "ov-3", Phase::WaitingReview)).await;
    board.review("ov-3");
    board.enqueue("ov-2", 51);
    board.pump_until(|s| phase(s, "ov-2", Phase::WaitingReview)).await;
    board.enqueue("ov-1", 52);
    board.pump_until(|s| s.items["ov-1"].stage == 1).await;
    let build = board.admit("ov-1");
    let before = board.state();
    assert!(phase(&before, "ov-3", Phase::WaitingJoin));

    board.republish("slots", |c| c.checks[1].argv.push("another argument".into()), |d| {
        d.machine = Some(farcooler_workflow::machine::Machine { build_slots: Some(5), build_jobs: Some(7), ..Default::default() });
        d.stages[2].limit = 1;
        d.stages[2].routes.insert("rejected".into(), Target::Step("build".into()));
    });
    assert_eq!(machine_limits::build_slots(&board.runtime.store, &[board.workspace.clone()]), Some(5), "the next admission sees it");
    assert!(board.adopt());
    let (state, published) = (board.state(), board.published());
    for id in ["ov-2", "ov-3"] {
        let (was, now) = (&before.items[id], &state.items[id]);
        assert_eq!((&now.phase, now.stage, &now.run, &now.candidate), (&was.phase, was.stage, &was.run, &was.candidate), "{id}");
        assert_eq!(now.policy_pin, published);
    }
    assert_eq!(state.items["ov-1"], before.items["ov-1"], "a step in flight keeps the definition it started with");

    board.pass(&build);
    assert!(board.adopt());
    let state = board.state();
    assert_eq!(board.step("ov-1"), "check");
    assert!(state.items.values().all(|i| i.history.is_empty()), "nothing restarted");
    assert!(state.items["ov-1"].definition.stages[2].routes.contains_key("rejected"), "the new route applies from here");
    // Which definition each step ran under stays on record.
    let outbox = board.runtime.store.workflow_outbox(&board.workspace).unwrap();
    let ran: Vec<_> = outbox.iter().filter(|s| s.effect.item == "ov-1" && s.dispatch_state != "suppressed")
        .map(|s| (s.effect.kind.clone(), s.effect.policy_pin.clone())).collect();
    assert_eq!(ran, [(EffectKind::Execute(StageKind::Provision), board.pin.clone()), (EffectKind::Execute(StageKind::Build), board.pin.clone()),
        (EffectKind::Execute(StageKind::Check), published)]);
    let check = outbox.iter().rfind(|s| s.active && s.effect.item == "ov-1").unwrap();
    assert_eq!((build.machine_env.get("CARGO_BUILD_JOBS"), check.effect.machine_env["CARGO_BUILD_JOBS"].as_str()), (None, "7"));
}

#[tokio::test]
async fn a_change_to_the_step_in_flight_restarts_the_run_when_it_ends_and_says_why() {
    for put_back in [false, true] {
        let mut board = landing_board().await;
        board.enqueue("ov-1", 1);
        board.pump_until(|s| s.items["ov-1"].stage == 2).await;
        let check = board.admit("ov-1");
        board.republish("check", |c| c.checks[0].argv.push("another argument".into()), |_| {});
        assert!(!board.adopt());
        assert_eq!(board.state().items["ov-1"].changed_step.as_deref(), Some("check"));
        let read = board.runtime.read_get(&board.workspace).unwrap();
        assert!(read["places"]["moving"]["ov-1"].as_str().unwrap().contains("Step check changed"), "{read}");
        if put_back {
            board.republish("back", |_| {}, |d| d.send_backs = Some(1));
            assert!(!board.adopt());
            assert_eq!(board.state().items["ov-1"].changed_step, None);
        }
        // What changed is on the run, so a runner that restarts still knows it.
        let root = board.runtime.root.clone();
        let store = board.runtime.store.clone();
        board.pass(&check);
        board.runtime = { drop(board.runtime); Runtime::open_service(&root, store).unwrap() };
        assert!(board.adopt());
        let state = board.state();
        let item = &state.items["ov-1"];
        assert_eq!((item.policy_pin.clone(), item.changed_step.clone()), (board.published(), None));
        if put_back {
            assert_eq!((board.step("ov-1").as_str(), item.history.len()), ("review", 0));
        } else {
            assert_eq!((item.stage, item.history.len()), (0, 1));
            let why = item.history[0].reason.as_deref().unwrap();
            assert!(why.contains("Step check changed while this run was in it."), "{why}");
            let events = board.runtime.store.workflow_events(&board.workspace).unwrap();
            assert!(events.iter().any(|e| matches!(&e.command, Command::AdoptPublication { why, .. } if why["ov-1"].contains("Step check"))));
        }
    }
}

#[tokio::test]
async fn a_changed_gate_starts_only_its_landing_group_over_and_the_ticket_still_lands() {
    let mut board = landing_board().await;
    board.enqueue("ov-1", 1);
    board.pump_until(|s| phase(s, "ov-1", Phase::WaitingReview)).await;
    board.review("ov-1");
    let state = board.state();
    let reply = board.runtime.wire_command(&board.workspace, "owner", Action::Queue { mutation: mutation("queue", state.revision, 51),
        item: "ov-1".into(), run: state.items["ov-1"].run.clone(), pin: state.items["ov-1"].pin.clone() }).unwrap();
    assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    let group = board.state().items["ov-1"].grouped_in.clone().unwrap();
    board.pump_until(|s| s.items[&group].stage == 2 && s.items[&group].pending.is_some()).await;
    let gate = board.admit(&group);
    board.republish("gate", |c| c.checks[1].argv.push("another argument".into()), |_| {});
    assert!(board.adopt(), "the ticket moves while its group's gate runs");
    let published = board.published();
    assert_eq!(board.state().items["ov-1"].policy_pin, published);
    assert_eq!(board.state().items[&group].policy_pin, board.pin);

    board.pass(&gate);
    assert_eq!(board.step(&group), "push");
    assert!(board.adopt());
    let state = board.state();
    assert_eq!((state.items[&group].stage, &state.items[&group].policy_pin), (0, &published), "the old gate's word pushes nothing");
    assert!(state.items[&group].reason.as_deref().unwrap().contains("Step gate changed"), "{:?}", state.items[&group].reason);
    assert!(phase(&state, "ov-1", Phase::Joined) && state.items["ov-1"].history.is_empty());
    board.pump_until(|s| phase(s, "ov-1", Phase::Done)).await;
}

/// provision, build, then the code, design and security reviews, each an agent's that sends a rejection to build.
async fn reviewed_board() -> Board {
    let (dir, mut fixture, _fake) = super::super::gate_tests::three_gates("subdir").await;
    let config = fixture.coding.as_mut().unwrap();
    // The hooks must report to the runner `board_of` opens.
    let CodingHarness::Native { preset, settings, .. } = &mut config.harness else { unreachable!() };
    let socket = dir.path().canonicalize().unwrap().join("state/workflow/h.sock");
    let file = dir.path().canonicalize().unwrap().join("board-hooks.json");
    let text = crate::hook_install::claude_settings(&socket).to_string();
    std::fs::write(&file, &text).unwrap();
    *preset = "claude".into();
    *settings = Some(farcooler_protocol::workflow_config::LaunchFile { path: file, digest: farcooler_workflow::digest(&text.into_bytes()) });
    let mut definition = config.definition().unwrap();
    definition.schema = 2; definition.max_reworks = 0; definition.rework_target = None;
    definition.stages.truncate(2);
    for id in ["code", "design", "security"] {
        let mut review = config.stage(id, StageKind::Review(Reviewer::Agent), "coding-review/v1", "agent");
        review.routes.insert("rejected".into(), Target::Step("build".into()));
        review.limit = 4;
        definition.stages.push(review);
    }
    board_of(dir, fixture, definition).await
}

/// ov-2054: a publication while a commit's reviews are still reporting never loses what they found. A review that
/// changed in flight doesn't restart a run going back anyway. Where the run can't go on, it starts over with the
/// findings, and the round counts.
#[tokio::test]
async fn a_publish_during_a_review_round_keeps_the_findings_and_the_round() {
    let harness = |c: &mut CodingConfig| match &mut c.harness {
        CodingHarness::Native { prompt, .. } => prompt.push_str(" Publish."),
        CodingHarness::Command(h) => h.argv.push("publish".into()),
    };
    // The review in flight at the publication, whether it then rejects, the step the publication removes, and whether
    // the run starts over.
    let rows = [("code", true, None, false), ("code", false, None, true), ("design", true, None, false), ("design", false, None, false),
        ("security", true, None, false), ("code", true, Some("code"), true), ("design", true, Some("code"), true),
        ("design", false, Some("design"), false), ("design", false, Some("security"), true)];
    for (flying, rejects, removed, restarts) in rows {
        let row = format!("{flying} rejects={rejects} removed={removed:?}");
        let mut board = reviewed_board().await;
        board.enqueue("ov-1", 1);
        board.pump_until(|s| s.items["ov-1"].stage == 1).await;
        board.pass(&board.admit("ov-1"));
        let reject = |board: &Board, effect: &Effect| {
            let step = board.step("ov-1");
            let evidence = Evidence { candidate: effect.candidate.clone().unwrap(), manifest: "m".into(), receipt: "r".into(), policy_pin: effect.policy_pin.clone() };
            let outcome = Outcome::ReviewRejected { evidence, summary: format!("- {step} finding"), receipt: "r.json".into(), broken: Some(false) };
            assert!(board.runtime.observe(&board.workspace, effect, outcome, false, 11).unwrap());
        };
        let mut found = vec![];
        while board.step("ov-1") != flying { found.push(board.step("ov-1")); reject(&board, &board.admit("ov-1")); }
        let effect = board.admit("ov-1");
        board.republish("harness", harness, |d| d.stages.retain(|s| Some(s.id.as_str()) != removed));
        assert!(!board.adopt(), "{row}: the review in flight finishes as it started");
        if rejects { found.push(flying.into()); reject(&board, &effect); } else { board.pass(&effect); }
        assert!(board.adopt(), "{row}");
        let item = board.state().items["ov-1"].clone();
        assert_eq!((&item.policy_pin, item.history.len()), (&board.published(), usize::from(restarts)), "{row}");
        if restarts { assert_eq!(board.step("ov-1"), "provision", "{row}"); }
        // The reviews left report on the commit under the new workflow, then the run goes back.
        while !["provision", "build"].contains(&board.step("ov-1").as_str()) { board.pass(&board.admit("ov-1")); }
        let item = board.state().items["ov-1"].clone();
        let brief = item.brief.clone().unwrap();
        assert_eq!((item.review_rounds, item.rejections.len()), (u8::from(!found.is_empty()), 0), "{row}: {brief}");
        for step in ["code", "design", "security"] {
            assert_eq!(brief.contains(&format!("- {step} finding")), found.iter().any(|f| f == step), "{row}: {brief}");
        }
        assert_eq!(brief.starts_with("The workflow changed. Continue from the work already on this branch."), restarts, "{row}: {brief}");
        assert_eq!(item.back_edges.get("code").copied(), (!restarts).then_some(1), "{row}");
        // A run that starts over keeps them past its first step, for the build.
        if restarts { board.pass(&board.admit("ov-1")); }
        assert_eq!((board.step("ov-1").as_str(), board.state().items["ov-1"].brief.as_ref()), ("build", Some(&brief)), "{row}");
        let told = board.runtime.store.workflow_outbox(&board.workspace).unwrap().into_iter().rfind(|s| s.active && s.effect.item == "ov-1").unwrap();
        assert_eq!(told.effect.brief.as_ref(), Some(&brief), "{row}");
    }
}

/// An approval is for the step's work and its agent as they were. It holds while the step waits out a provider outage
/// (ov-1686), so a publication that changes either starts the run over rather than run what nobody approved.
#[tokio::test]
async fn a_change_to_an_approved_step_waiting_out_an_outage_restarts_the_run() {
    let harness = |c: &mut CodingConfig| match &mut c.harness {
        CodingHarness::Native { prompt, .. } => prompt.push_str(" Publish."),
        CodingHarness::Command(h) => h.argv.push("publish".into()),
    };
    for (change, approval, restarts) in [("harness", true, true), ("model", true, true), ("limits", true, false),
        ("harness", false, false), ("model", false, false)] {
        let row = format!("{change} approval={approval}");
        let mut board = reviewed_board().await;
        let models = |list: &[&str]| list.iter().map(|m| m.to_string()).collect::<Vec<_>>();
        board.republish("first", |_| {}, |d| {
            if approval { d.stages[1].progression = Progression::AwaitApproval { principal: "owner".into() }; }
            d.models.insert("build".into(), models(&["claude:opus", "claude:sonnet"]));
        });
        // What `republish` changes from here on is the workflow the run starts on.
        let first = board.runtime.store.workflow_configuration(&board.workspace).unwrap().unwrap();
        (board.pin, board.definition) = (first.pin, first.definition);
        board.enqueue("ov-1", 1);
        board.pump_until(|s| s.items["ov-1"].stage == 1).await;
        if approval {
            let state = board.state();
            let item = &state.items["ov-1"];
            assert_eq!(item.phase, Phase::WaitingApproval, "{row}");
            let reply = board.runtime.wire_command(&board.workspace, "owner", Action::Approve { mutation: mutation("approve", state.revision, 50),
                item: "ov-1".into(), run: item.run.clone(), pin: item.pin.clone(), candidate: item.candidate.clone() }).unwrap();
            assert!(reply.pointer("/receipt/result/Ok").is_some(), "{row}: {reply}");
        }
        let build = board.admit("ov-1");
        let down = format!("{}{} (API Error: overloaded).", farcooler_workflow::TURN_FAILED, farcooler_workflow::PROVIDER_DOWN);
        assert!(board.runtime.observe(&board.workspace, &build, Outcome::ProviderOutage(down), false, 11).unwrap());
        let before = board.state().items["ov-1"].clone();
        assert!(before.outage_wait().is_some(), "{row}");
        board.republish("change", |c| if change == "harness" { harness(c) }, |d| match change {
            "model" => { d.models.insert("build".into(), models(&["claude:sonnet"])); }
            "limits" => d.send_backs = Some(1),
            _ => {}
        });
        assert!(board.adopt(), "{row}");
        let item = board.state().items["ov-1"].clone();
        assert_eq!((&item.policy_pin, item.history.len()), (&board.published(), usize::from(restarts)), "{row}");
        if restarts {
            let why = item.history[0].reason.as_deref().unwrap();
            assert!(why.contains("Step build changed while this run was in it."), "{row}: {why}");
            assert_eq!((item.stage, &item.outage), (0, &None), "{row}");
        } else {
            assert_eq!((item.stage, &item.outage), (before.stage, &before.outage), "{row}: it waits on");
        }
    }
}

type Change<'a> = &'a dyn Fn(&mut CodingConfig, &mut Definition);

/// One run at each place, and one change at a time.
#[tokio::test]
async fn each_kind_of_change_restarts_only_the_runs_it_reaches() {
    let board = landing_board().await;
    let reason = |at: &str, phase: Phase, busy: bool, adjust: &dyn Fn(&mut Item), change: Change| {
        let previous = Configuration { pin: board.pin.clone(), definition: board.definition.clone(),
            adapter: Some(AdapterConfiguration::Coding(board.config.clone())), notifications: None };
        let mut config = board.config.clone();
        change(&mut config, &mut board.definition.clone());
        let mut definition = crate::workflow_starter::repin_definition(&board.definition, &board.config, &config).unwrap_or_else(|| board.definition.clone());
        change(&mut board.config.clone(), &mut definition);
        let current = Configuration { pin: "new".into(), definition, adapter: Some(AdapterConfiguration::Coding(config)), notifications: None };
        let mut item = board.state().items["ov-1"].clone();
        if let Some(step) = at.strip_prefix("landing/") {
            item.definition = board.definition.group_definition("landing").unwrap();
            item.group_of = Some(GroupOf { name: "landing".into(), pin: board.definition.pin() });
            item.stage = item.definition.stages.iter().position(|s| s.id == step).unwrap();
        } else { item.stage = item.definition.stages.iter().position(|s| s.id == at).unwrap(); }
        item.phase = phase;
        adjust(&mut item);
        restart_reason(&previous, &current, &item, busy)
    };
    board.enqueue("ov-1", 1);
    let same = |_: &mut Item| {};
    // Nothing here is any step's work, so a run in flight at every step carries on.
    let harmless: [(&str, Change); 14] = [
        ("machine", &|_, d| d.machine = Some(farcooler_workflow::machine::Machine { build_jobs: Some(1), load_limit: Some(2),
            disk_floor_gib: Some(3), disk_margin_gib: Some(4), target_cap_gb: Some(5), build_slots: Some(6) })),
        ("start_policy", &|_, d| d.start_policy = serde_json::from_value(serde_json::json!({"columns": ["todo"], "budget": "Unlimited"})).unwrap()),
        ("limits and send_backs", &|_, d| { d.limits = Some(d.execution_limits()); d.send_backs = Some(1); }),
        ("source", &|_, d| d.source = "other/v1".into()),
        ("build_folders", &|_, d| d.build_folders = Some(vec!["out".into()])),
        ("models", &|_, d| { d.models.insert("build".into(), vec!["claude:opus".into()]); }),
        ("fallbacks", &|_, d| { d.fallbacks.insert("build".into(), "claude:opus".into()); }),
        ("routes", &|_, d| d.stages.iter_mut().chain(&mut d.groups.get_mut("landing").unwrap().steps).for_each(|s| { s.routes.insert("rejected".into(), Target::Fail); })),
        ("attempts and limits", &|_, d| d.stages.iter_mut().for_each(|s| { s.max_attempts = 4; s.limit = 4; })),
        ("group limit", &|_, d| d.groups.get_mut("landing").unwrap().limit = None),
        ("base", &|c, _| c.base = "b".repeat(40)),
        ("security reviews", &|c, _| c.security_reviews = vec![farcooler_protocol::workflow_config::SecurityReview { step: "full".into(), models: vec![], options: None }]),
        ("dependency seed", &|c, _| c.dependency_seed = Some(c.checks[0].clone())),
        ("policies", &|_, d| { d.policies.insert("rerun".into(), serde_json::from_value(serde_json::json!({"point": "ci.result", "step": "ci",
            "rule": {"rerun_failed": {"jobs": ["build"], "times": 1}}})).unwrap()); }),
    ];
    for (what, change) in harmless {
        for at in ["provision", "build", "check", "review", "join", "landing/base", "landing/fold", "landing/gate", "landing/push", "landing/ci"] {
            assert_eq!(reason(at, Phase::Running, true, &same, change), None, "{what} at {at}");
        }
    }
    // A step's own work restarts a run inside that step, and no other.
    let ci = |c: &mut CodingConfig, _: &mut Definition| c.ci.workflow = "Other".into();
    let build = |c: &mut CodingConfig, _: &mut Definition| if let CodingHarness::Command(h) = &mut c.harness { h.argv.push("x".into()) };
    let check = |c: &mut CodingConfig, _: &mut Definition| { c.checks[0].environment.insert("A".into(), "b".into()); };
    let gate = |c: &mut CodingConfig, _: &mut Definition| c.checks[1].timeout_ms += 1;
    let steps: [(&[&str], Change); 4] = [(&["build"], &build), (&["check"], &check),
        (&["landing/gate"], &gate), (&["landing/base", "landing/ci"], &ci)];
    for (reached, change) in steps {
        for at in ["provision", "build", "check", "review", "join", "landing/base", "landing/fold", "landing/gate", "landing/push", "landing/ci"] {
            assert_eq!(reason(at, Phase::Running, true, &same, change).is_some(), reached.contains(&at), "{reached:?} at {at}");
            assert_eq!(reason(at, Phase::Running, false, &same, change), None, "{reached:?} waits to start at {at}");
        }
    }
    // A run sent back by the step that changed meets the new step by itself; one that went on past it doesn't.
    let passed = |item: &mut Item| item.changed_step = Some("check".into());
    assert_eq!(reason("build", Phase::Running, false, &passed, &check), None);
    assert!(reason("review", Phase::WaitingReview, false, &passed, &check).unwrap().contains("Step check changed"));
    // Places a run can't go on from.
    let reviewer = |_: &mut CodingConfig, d: &mut Definition| d.stages[3].kind = StageKind::Review(Reviewer::Person("lead".into()));
    let approval = |_: &mut CodingConfig, d: &mut Definition| d.stages[1].progression = Progression::AwaitApproval { principal: "owner".into() };
    let removed = |_: &mut CodingConfig, d: &mut Definition| { d.stages.remove(2); };
    let reordered = |_: &mut CodingConfig, d: &mut Definition| d.stages.swap(2, 3);
    let schema = |_: &mut CodingConfig, d: &mut Definition| d.schema = 1;
    let ungrouped = |_: &mut CodingConfig, d: &mut Definition| d.groups.clear();
    let target = |c: &mut CodingConfig, _: &mut Definition| c.landing.as_mut().unwrap().target = "refs/heads/other".into();
    let sent_back = |item: &mut Item| { item.back_edges.insert("check".into(), 1); };
    assert!(reason("review", Phase::WaitingReview, false, &same, &reviewer).unwrap().contains("Step review changed"));
    assert_eq!(reason("join", Phase::WaitingJoin, false, &same, &reviewer), None);
    assert!(reason("build", Phase::Running, false, &same, &approval).unwrap().contains("Step build changed"));
    assert_eq!(reason("check", Phase::Running, true, &same, &approval), None);
    assert!(reason("check", Phase::Running, false, &same, &removed).unwrap().contains("no longer in the workflow"));
    assert_eq!(reason("build", Phase::Running, true, &same, &removed), None);
    assert!(reason("build", Phase::Running, false, &sent_back, &removed).unwrap().contains("sent back by step check"));
    assert!(reason("check", Phase::Running, false, &same, &reordered).unwrap().contains("would miss it"));
    assert_eq!(reason("build", Phase::Running, false, &same, &reordered), None);
    assert!(reason("join", Phase::WaitingJoin, false, &same, &schema).unwrap().contains("schema"));
    assert!(reason("landing/base", Phase::Blocked, false, &same, &ungrouped).unwrap().contains("landing group"));
    assert!(reason("join", Phase::WaitingJoin, false, &same, &target).unwrap().contains("landing target"));
}
