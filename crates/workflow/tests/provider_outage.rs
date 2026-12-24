//! A provider outage ends an agent's turn without saying anything of the work (ov-1686): the step waits and runs
//! again, spending no attempt, and a retry then is always allowed.
use farcooler_workflow::*;
use std::collections::{BTreeMap, BTreeSet};

const DOWN: &str = "The agent's turn failed: the provider was overloaded or down (API Error: The response stopped arriving). \
    Its work stays in the worktree for the step's next attempt, a retry or a send-back.";
const MINUTE: i64 = 60_000;

struct Log { state: State, effects: Vec<Effect>, now_ms: i64 }
impl Log {
    fn run(&mut self, command: Command, grant: Grant) -> Result<(), Refusal> {
        let s = &self.state;
        let input = Input { landing_holds: Default::default(), busy_resources: BTreeSet::new(), schema: 1,
            id: format!("command-{}", s.revision + 1), workspace: s.workspace.clone(), expected_revision: s.revision,
            epoch: s.epoch, source: "fixture".into(), source_sequence: s.revision + 1, now_ms: self.now_ms, grant, command };
        let transition = step(s, &input)?;
        // The state is stored as JSON between steps.
        self.state = serde_json::from_str(&serde_json::to_string(&transition.state).unwrap()).unwrap();
        self.effects = transition.effects;
        Ok(())
    }
    fn control(&mut self, command: Command) -> Result<(), Refusal> { self.run(command, Grant::Controller) }
    fn started(max_attempts: u8, retries: u8) -> Self { Self::started_with(max_attempts, retries, Progression::Automatic) }
    fn started_with(max_attempts: u8, retries: u8, build: Progression) -> Self {
        let op = OperationSpec { adapter_version: "coding/v1".into(), arguments: vec![], environment: Default::default() };
        let stage = |id: &str, kind| Stage { id: id.into(), kind, progression: Progression::Automatic, max_attempts,
            operation: op.clone(), routes: Default::default(), limit: 0 };
        let mut definition = Definition { machine: None, schema: 1, source: "coding/v1".into(), max_reworks: 0, rework_target: None,
            groups: Default::default(), fallbacks: Default::default(), send_backs: None, build_folders: None,
            models: BTreeMap::from([("build".into(), vec!["claude:opus".into(), "codex:sol".into()])]),
            script_policies: Default::default(), start_policy: None, policies: Default::default(),
            limits: Some(scheduling::Limits { retries, ..Default::default() }),
            stages: vec![stage("build", StageKind::Build), stage("check", StageKind::Check)] };
        definition.stages[0].progression = build;
        let mut log = Log { state: State::empty("workspace".into(), 1), effects: Vec::new(), now_ms: 1000 };
        log.control(Command::Enqueue { item: "ov-1".into(), definition, policy_pin: "policy".into(), resource: "res".into(),
            dependencies: BTreeSet::new(), initial_candidate: None }).unwrap();
        log
    }
    fn answer(&mut self, outcome: Outcome) {
        let e = self.effects[0].clone();
        self.run(Command::Observe { item: e.item.clone(), effect: e.id.clone(), run: e.run.clone(), fence: e.fence, outcome },
            Grant::Operation { effect: e.id, run: e.run, fence: e.fence }).unwrap();
    }
    fn down(&mut self) { self.answer(Outcome::ProviderOutage(DOWN.into())); }
    fn crash(&mut self) { self.answer(Outcome::SafeFailureBecause("The agent exited with code 3.".into())); }
    /// Let the wait pass, with nothing starting a moment before it is over. How long it was.
    fn wait_out(&mut self) -> i64 {
        let outage = self.item().outage_wait().expect("waiting on the provider").clone();
        self.now_ms = outage.retry_ms - 1;
        self.control(Command::Advance).unwrap();
        assert!(self.effects.is_empty() && self.item().phase == Phase::Blocked);
        self.now_ms = outage.retry_ms;
        self.control(Command::Advance).unwrap();
        assert_eq!((&self.item().phase, self.effects.len()), (&Phase::Running, 1));
        outage.retry_ms - outage.since_ms
    }
    fn item(&self) -> &Item { &self.state.items["ov-1"] }
}

#[test]
fn an_outage_waits_longer_each_time_and_spends_no_attempt() {
    let mut log = Log::started(2, 0);
    let mut waits = Vec::new();
    for time in 1..=6 {
        log.down();
        let reason = log.item().failed_reason().unwrap();
        assert!(reason.starts_with("build: Waiting on the provider: the provider was overloaded or down"), "{reason}");
        assert_eq!(reason.contains("times in a row"), time > 1, "{reason}");
        assert_eq!((log.item().attempt, &log.item().failure), (1, &None));
        waits.push(log.wait_out() / MINUTE);
        assert_eq!(log.item().reason, None, "a step at work again doesn't say it waits");
    }
    assert_eq!(waits, [1, 2, 4, 8, 15, 15]);
    log.answer(Outcome::Passed(Evidence { candidate: "c".into(), manifest: "m".into(), receipt: "r".into(), policy_pin: "policy".into() }));
    assert_eq!((log.item().stage, &log.item().outage, log.item().retries), (1, &None, 0));
}

#[test]
fn real_failures_around_an_outage_still_count_and_stop_at_the_limit() {
    let mut log = Log::started(2, 0);
    log.crash();
    assert_eq!((&log.item().phase, log.item().attempt), (&Phase::Running, 2));
    log.down();
    log.wait_out();
    assert_eq!(log.item().attempt, 2, "the wait gave no attempt back");
    // Starting it by hand gives none back either.
    log.down();
    log.control(Command::Retry { item: "ov-1".into() }).unwrap();
    assert_eq!((&log.item().phase, log.item().attempt), (&Phase::Running, 2));
    log.crash();
    assert_eq!(log.item().phase, Phase::Failed);
    assert!(log.item().reason.as_deref().unwrap().contains("exited with code 3. Attempts exhausted."));
    assert_eq!(log.control(Command::Retry { item: "ov-1".into() }), Err(Refusal::Limit));
}

#[test]
fn a_retry_or_a_new_model_starts_a_waiting_step_now_with_everything_spent() {
    for command in [Command::Retry { item: "ov-1".into() },
        Command::SetModel { item: "ov-1".into(), model: "codex:sol".into(), step: None }] {
        let mut log = Log::started(1, 0);
        log.down();
        log.control(command).unwrap();
        assert_eq!((&log.item().phase, log.effects.len(), log.item().retries), (&Phase::Running, 1, 0));
    }
}

/// ov-1656, Dec 6: an engine from before this counted the outage as the last attempt, and every way on said `Limit`.
#[test]
fn a_run_an_earlier_engine_failed_on_an_outage_can_be_retried_past_its_limit() {
    for command in [Command::Retry { item: "ov-1".into() },
        Command::SetModel { item: "ov-1".into(), model: "codex:sol".into(), step: None }] {
        let mut log = Log::started(1, 1);
        log.crash();
        log.control(Command::Retry { item: "ov-1".into() }).unwrap();
        log.answer(Outcome::SafeFailureBecause(DOWN.into()));
        assert_eq!((&log.item().phase, log.item().retries), (&Phase::Failed, 1), "every retry is spent");
        log.control(command).unwrap();
        assert_eq!((&log.item().phase, log.item().retries), (&Phase::Running, 1));
    }
}

/// An approval names the agent it was given for, so it goes on through the wait only with that agent.
#[test]
fn an_approved_step_keeps_its_approval_through_the_wait_unless_its_model_changes() {
    let approve = |log: &mut Log| {
        assert_eq!((&log.item().phase, log.effects.len()), (&Phase::WaitingApproval, 0));
        let (run, pin, candidate) = (log.item().run.clone(), log.item().pin.clone(), log.item().candidate.clone());
        log.run(Command::Approve { item: "ov-1".into(), run, pin, candidate }, Grant::Decision { principal: "owner".into() }).unwrap();
        assert_eq!((&log.item().phase, log.effects.len()), (&Phase::Running, 1));
    };
    let mut log = Log::started_with(1, 0, Progression::AwaitApproval { principal: "owner".into() });
    approve(&mut log);
    log.down();
    log.wait_out();
    let pick = |model: &str| Command::SetModel { item: "ov-1".into(), model: model.into(), step: None };
    log.down();
    log.control(pick("claude:opus")).unwrap();
    assert_eq!((&log.item().phase, log.effects.len()), (&Phase::Running, 1), "the agent that was approved");
    log.down();
    log.control(pick("codex:sol")).unwrap();
    assert_eq!((&log.item().outage, &log.item().reason, log.item().attempt), (&None, &None, 1));
    approve(&mut log);
    assert_eq!(log.effects[0].model.as_deref(), Some("codex:sol"));
}

#[test]
fn a_waiting_run_can_be_held_resumed_and_cancelled() {
    let mut log = Log::started(1, 0);
    log.down();
    log.control(Command::Hold { item: "ov-1".into() }).unwrap();
    assert_eq!(log.item().phase, Phase::Held);
    log.now_ms += 60 * MINUTE;
    log.control(Command::Advance).unwrap();
    assert_eq!(log.item().phase, Phase::Held, "a hold outlasts the wait");
    log.control(Command::ResumeTicket { item: "ov-1".into() }).unwrap();
    assert_eq!(log.item().phase, Phase::Running);
    log.down();
    log.control(Command::Cancel { item: "ov-1".into(), reason: None }).unwrap();
    assert_eq!((&log.item().phase, &log.item().outage), (&Phase::Cancelled, &None));
}

#[test]
fn only_a_provider_outage_reads_as_one() {
    for not in ["The agent's turn failed: the agent isn't signed in, or its key was refused.", "The agent exited with code 3.",
        "Tests say the provider was overloaded or down."] { assert_eq!(provider_outage(not), None, "{not}"); }
    assert!(provider_outage("The agent's turn failed: the provider could not be reached (ECONNRESET).").is_some());
}
