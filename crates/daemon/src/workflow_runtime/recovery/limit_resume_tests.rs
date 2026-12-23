//! ov-2052: a run stopped at a usage limit goes on by itself once it lifts. The clock is each sweep's `now_ms`.
use std::sync::{Arc, atomic::{AtomicUsize, Ordering::SeqCst}};
use super::*;
use super::gate_tests::three_gates;
use super::scripted_agent::{Agent, step};
use super::tests::enqueue;

/// Dec 19, 2026, 10:45 in Los Angeles, and what the limit met then said.
const STOPPED: i64 = 1_797_705_900_000;
const UNTIL: &str = "Dec 22, 4am (America/Los_Angeles)";
/// Dec 22, 4am there, and 9am.
const LIFTS: i64 = 1_797_940_800_000;
const LATER: i64 = LIFTS + 5 * 3_600_000;
const MINUTE: i64 = 60_000;

/// Claude ends its turn at its limit, as its hook says it, and sits at its prompt.
async fn meets_the_limit(agent: &Agent, said: &str) -> Option<i32> {
    agent.hook("StopFailure", serde_json::json!({ "error": "rate_limit", "last_assistant_message": said })).await;
    agent.sleep(Duration::from_secs(30)).await;
    Some(0)
}
fn weekly(until: &str) -> String { format!("You've hit your weekly limit \u{b7} resets {until}") }

/// Sweep from `from` every second until no run is on its way, and say when that was.
async fn settle(runtime: &mut Runtime, from: i64) -> i64 {
    for second in 0..40 {
        let now = from + second * 1_000;
        runtime.pump(now).await.unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        if state.items.values().all(|i| !matches!(i.phase, Phase::Running | Phase::Blocked)) { return now; }
    }
    panic!("never settled: {:?}", runtime.state("w").unwrap());
}
/// Sweep every ten seconds from a minute before `lifts` until `item` leaves its stop, and say when that was.
async fn starts_again(runtime: &mut Runtime, item: &str, lifts: i64) -> i64 {
    for look in 0..60 {
        let now = lifts - MINUTE + look * 10_000;
        runtime.pump(now).await.unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        let run = &state.items[item];
        if run.phase != Phase::Failed || run.limit_stop.as_ref().is_some_and(|s| s.since_ms >= lifts) { return now; }
    }
    panic!("never started again: {:?}", runtime.state("w").unwrap().unwrap().items[item]);
}

#[tokio::test]
async fn a_review_stopped_at_the_limit_starts_again_when_it_lifts_and_keeps_the_reviews_before_it() {
    let (dir, mut runtime, fake) = three_gates("pass").await;
    let mut definition = super::gate_tests::definition(&runtime);
    let first = definition.stages.iter().position(|s| s.id == "agent-review").unwrap();
    let mut second = definition.stages[first].clone();
    second.id = "second-review".into();
    definition.stages.insert(first + 1, second);
    definition.models.insert("second-review".into(), vec!["claude:sonnet".into()]);
    let (builds, reviews) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let (built, reviewed) = (builds.clone(), reviews.clone());
    fake.agents().before("build", step(move |_| { built.fetch_add(1, SeqCst); async { None } }));
    fake.agents().before("review", step(move |agent| {
        let nth = reviewed.fetch_add(1, SeqCst);
        // The scripted agent's first review gives no verdict, so the first gate takes two of them.
        async move { if nth == 2 { meets_the_limit(&agent, &weekly(UNTIL)).await } else { None } }
    }));
    enqueue(&mut runtime, "w", "one", definition);
    settle(&mut runtime, STOPPED).await;
    let stopped = runtime.state("w").unwrap().unwrap().items["one"].clone();
    assert_eq!((stopped.definition.stages[stopped.stage].id.as_str(), &stopped.phase), ("second-review", &Phase::Failed), "{:?}", stopped.reason);
    assert_eq!(stopped.limit_stop.as_ref().unwrap().lifts_ms, Some(LIFTS));
    let card = stopped.reason.as_deref().unwrap();
    assert!(card.contains(UNTIL) && card.contains("starts again by itself"), "{card}");

    // Nothing for the three days between.
    for day in 1..3 { runtime.pump(STOPPED + day * 24 * 60 * MINUTE).await.unwrap(); }
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Failed);
    let at = starts_again(&mut runtime, "one", LIFTS).await;
    assert!((LIFTS..=LIFTS + 5 * MINUTE).contains(&at), "{} s after it lifts", (at - LIFTS) / 1000);
    settle(&mut runtime, at + 1_000).await;
    let item = runtime.state("w").unwrap().unwrap().items["one"].clone();
    assert_eq!((item.definition.stages[item.stage].id.as_str(), &item.phase), ("orchestrator-review", &Phase::WaitingReview), "{:?}", item.reason);
    // One build, the first gate's two reviews, and the second gate's twice: on the same commit, in the same tree.
    assert_eq!((builds.load(SeqCst), reviews.load(SeqCst)), (1, 4));
    assert_eq!((item.candidate, item.retries, item.iteration), (stopped.candidate, 0, 0));
    assert_eq!(std::fs::read_to_string(dir.path().join("reviews")).unwrap().lines().count(), 3, "the first gate wasn't reviewed again");
}

#[tokio::test]
async fn restarts_take_turns_at_the_build_slots_and_one_that_meets_the_limit_again_waits_for_the_new_time() {
    let (_dir, mut runtime, fake) = three_gates("pass").await;
    runtime.set_effect_cap(1);
    let definition = runtime.configured_definition().unwrap();
    let (launches, building, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let (launched, now_building, seen) = (launches.clone(), building.clone(), most.clone());
    fake.agents().before("build", step(move |agent| {
        let (nth, building, most) = (launched.fetch_add(1, SeqCst), now_building.clone(), seen.clone());
        async move {
            match nth {
                // Both stop; then the first to start again is stopped again, until 9am.
                0 | 1 => meets_the_limit(&agent, &weekly(UNTIL)).await,
                2 => meets_the_limit(&agent, "You've hit your session limit \u{b7} resets 9am (America/Los_Angeles)").await,
                _ => {
                    most.fetch_max(building.fetch_add(1, SeqCst) + 1, SeqCst);
                    agent.sleep(Duration::from_millis(200)).await;
                    building.fetch_sub(1, SeqCst);
                    None
                }
            }
        }
    }));
    for item in ["one", "two"] {
        let mut definition = definition.clone();
        definition.stages.truncate(definition.stages.iter().position(|s| s.kind == StageKind::Build).unwrap() + 1);
        enqueue_on_its_own(&mut runtime, item, definition);
    }
    settle(&mut runtime, STOPPED).await;
    assert_eq!(launches.load(SeqCst), 2);
    let at = starts_again(&mut runtime, "one", LIFTS).await;
    assert!(at <= LIFTS + 5 * MINUTE);
    settle(&mut runtime, at + 1_000).await;
    let state = runtime.state("w").unwrap().unwrap();
    let again: Vec<_> = state.items.values().filter(|i| i.phase == Phase::Failed).collect();
    let [again] = again[..] else { panic!("one of the two stopped again: {state:?}") };
    assert_eq!((again.limit_stop.as_ref().unwrap().lifts_ms, again.retries), (Some(LATER), 0));
    let item = state.items.iter().find(|(_, i)| i.phase == Phase::Failed).unwrap().0.clone();
    assert_eq!(launches.load(SeqCst), 4, "the other took the slot after it");

    let at = starts_again(&mut runtime, &item, LATER).await;
    assert!((LATER..=LATER + 5 * MINUTE).contains(&at));
    settle(&mut runtime, at + 1_000).await;
    let state = runtime.state("w").unwrap().unwrap();
    assert!(state.items.values().all(|i| i.phase == Phase::Done), "{state:?}");
    assert_eq!((launches.load(SeqCst), most.load(SeqCst)), (5, 1));
}

/// `item` on a resource of its own, as a ticket's run is, so only the slots keep two apart.
fn enqueue_on_its_own(runtime: &mut Runtime, item: &str, definition: Definition) {
    let state = runtime.state("w").unwrap();
    let request = Request { id: format!("enqueue-{item}"), workspace: "w".into(), expected_revision: state.as_ref().map_or(0, |s| s.revision),
        sequence: state.as_ref().and_then(|s| s.source_sequences.get("controller")).copied().unwrap_or(0) + 1,
        command: Command::Enqueue { item: item.into(), definition, policy_pin: "policy/v1".into(),
            resource: Exec::item_resource("w", item), dependencies: Default::default(), initial_candidate: None } };
    let controller = runtime.controller();
    assert!(runtime.submit_now(&controller, request, 1).unwrap().result.is_ok());
}

#[tokio::test]
async fn a_run_whose_time_cannot_be_read_stays_stopped_and_its_card_says_so() {
    let (_dir, mut runtime, fake) = three_gates("pass").await;
    fake.agents().before("build", step(|agent| async move { meets_the_limit(&agent, "API Error: Rate limited").await }));
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    settle(&mut runtime, STOPPED).await;
    for day in 0..40 { runtime.pump(STOPPED + day * 24 * 60 * MINUTE).await.unwrap(); }
    let item = runtime.state("w").unwrap().unwrap().items["one"].clone();
    assert_eq!(item.phase, Phase::Failed);
    assert!(item.reason.as_deref().unwrap().contains("couldn't read when the limit lifts, so the run stays stopped"), "{:?}", item.reason);
    let mut stuck = Vec::new();
    crate::engine_stuck::include_limits(&runtime.store, &mut stuck);
    assert!(stuck[0].question.contains("nothing starts again by itself") && stuck[0].since_ms >= STOPPED, "{stuck:?}");
}

/// Settle `item`'s pending effect with `outcome` at `now`, as its operation would.
fn answer(runtime: &Runtime, item: &str, outcome: Outcome, now: i64) {
    let state = runtime.state("w").unwrap().unwrap();
    let pending = state.items[item].pending.clone().unwrap();
    let effect = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|row| row.effect.id == pending).unwrap().effect;
    let claim = runtime.store.workflow_claim_effect("w", &effect.id, "fixture", state.revision, state.epoch, now, now + 1_000).unwrap().unwrap();
    assert!(runtime.store.workflow_admit_effect(&claim, now).unwrap());
    assert!(runtime.observe("w", &effect, outcome, false, now).unwrap());
}
fn passed(runtime: &Runtime, item: &str, now: i64) {
    let evidence = { let state = runtime.state("w").unwrap().unwrap(); let i = &state.items[item];
        Evidence { candidate: i.candidate.clone().unwrap_or("c".repeat(40)), manifest: "m".into(), receipt: "r".into(), policy_pin: i.policy_pin.clone() } };
    answer(runtime, item, Outcome::Passed(evidence), now);
}
fn claude_limit() -> Outcome {
    Outcome::UsageLimit { harness: "claude".into(), reason: format!("usage limit until {UNTIL} (Claude)"), lifts_ms: Some(LIFTS) }
}
/// The one Needs You entry for the limit names `item`.
fn asks_for(runtime: &Runtime, item: &str) {
    let mut stuck = Vec::new();
    crate::engine_stuck::include_limits(&runtime.store, &mut stuck);
    assert!(stuck.len() == 1 && stuck[0].question.contains(item) && stuck[0].question.contains("starts again by itself"), "{stuck:?}");
}

/// A rule that times out twice, or answers illegally, once wrote its own failure over the limit's, and the run was lost.
#[tokio::test]
async fn a_stop_whose_failure_rule_never_answers_still_starts_again() {
    for (body, timeout_ms) in [("/bin/sleep 2", 200), ("printf 'broken' > \"$FARCOOLER_RECEIPT\"", 60_000)] {
        let dir = farcooler_core::scratch::short("t");
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut definition = coding_definition(false);
        definition.stages.truncate(2);
        definition.script_policies.insert("triage".into(), super::script_hooks_tests::script(dir.path(), body, timeout_ms));
        enqueue(&mut runtime, "w", "one", definition);
        while runtime.state("w").unwrap().unwrap().items["one"].stage == 0 { passed(&runtime, "one", STOPPED); }
        answer(&runtime, "one", claude_limit(), STOPPED);
        assert!(runtime.state("w").unwrap().unwrap().items["one"].deciding.is_some());
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        while runtime.state("w").unwrap().unwrap().items["one"].deciding.is_some() {
            assert!(std::time::Instant::now() < deadline, "the rule never settled");
            runtime.pump(STOPPED + 1_000).await.unwrap();
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let stopped = runtime.state("w").unwrap().unwrap().items["one"].clone();
        assert!(stopped.phase == Phase::Failed && stopped.hook_refused.is_some(), "{stopped:?}");
        asks_for(&runtime, "one");
        assert_eq!(runtime.resume_lifted(LIFTS).unwrap(), 0, "not before its time");
        assert_eq!(runtime.resume_lifted(LIFTS + 5 * MINUTE).unwrap(), 1);
        let item = runtime.state("w").unwrap().unwrap().items["one"].clone();
        assert_eq!((&item.phase, item.stage, item.retries), (&Phase::Running, stopped.stage, 0));
    }
}

/// The recorded stop finds a run, not the words of its last failure, which something else may write over.
#[tokio::test]
async fn a_stop_is_found_whatever_its_failure_says() {
    let dir = farcooler_core::scratch::short("t");
    let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
    let mut definition = coding_definition(false);
    definition.stages.truncate(2);
    enqueue(&mut runtime, "w", "one", definition);
    while runtime.state("w").unwrap().unwrap().items["one"].stage == 0 { passed(&runtime, "one", STOPPED); }
    answer(&runtime, "one", claude_limit(), STOPPED);
    assert_eq!(runtime.store.workflow_limit_stops("some other words").unwrap().len(), 1);
    assert!(runtime.store.workflow_failures_with_prefix("some other words").unwrap().is_empty());
}

#[tokio::test]
async fn a_landing_group_stopped_at_the_limit_goes_on_with_its_ticket_when_it_lifts() {
    let dir = farcooler_core::scratch::short("t");
    let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
    let mut definition = coding_definition(false);
    definition.schema = 2; definition.max_reworks = 0; definition.rework_target = None;
    definition.stages.truncate(definition.stages.iter().position(|s| s.kind == StageKind::Check).unwrap() + 1);
    let like = |id: &str, kind| Stage { id: id.into(), kind, routes: Default::default(), limit: 0, ..definition.stages[0].clone() };
    let join = like("join", StageKind::Join { group: "landing".into(), adopt: true });
    let steps = vec![like("base", StageKind::AwaitBase), like("fold", StageKind::Fold), like("review", StageKind::Review(Reviewer::Agent))];
    definition.stages.push(join);
    definition.groups.insert("landing".into(), GroupDef { limit: Some(4), exclusive: "ref:origin:main".into(), steps });
    definition.validate_detailed().unwrap();
    // The engine takes a group with an agent's review, though neither adapter here publishes one yet: so past them.
    enqueue(&mut runtime, "w", "first", coding_definition(false));
    let request = Command::Enqueue { item: "one".into(), definition, policy_pin: "policy/v1".into(), resource: "res-one".into(),
        dependencies: Default::default(), initial_candidate: None };
    assert!(runtime.internal("w", request, Grant::Controller, STOPPED).unwrap().result.is_ok());
    while runtime.state("w").unwrap().unwrap().items["one"].phase == Phase::Running { passed(&runtime, "one", STOPPED); }
    assert!(runtime.internal("w", Command::Queue { item: "one".into() }, Grant::Controller, STOPPED).unwrap().result.is_ok());
    let group = runtime.state("w").unwrap().unwrap().items["one"].grouped_in.clone().unwrap();
    for _ in 0..2 { passed(&runtime, &group, STOPPED); }
    answer(&runtime, &group, claude_limit(), STOPPED);
    let stopped = runtime.state("w").unwrap().unwrap();
    assert!(stopped.items[&group].at_limit() && stopped.items["one"].phase == Phase::Joined, "{stopped:?}");
    asks_for(&runtime, &group);
    assert_eq!(runtime.resume_lifted(LIFTS).unwrap(), 0, "not before its time");
    assert_eq!(runtime.resume_lifted(LIFTS + 5 * MINUTE).unwrap(), 1);
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items[&group];
    assert_eq!((&item.phase, item.stage, &item.candidate, item.retries), (&Phase::Running, 2, &stopped.items[&group].candidate, 0));
    assert_eq!(state.items["one"].phase, Phase::Joined);
}
