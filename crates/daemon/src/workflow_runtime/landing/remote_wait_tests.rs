//! A step waits out a short outage of the landing remote instead of failing its ticket (ov-2329). The stand-in ssh drops
//! its calls as a lost connection does, and the clock moves only as the waits sleep.
use super::*;

const RESET: &str = "kex_exchange_identification: Connection reset by peer";
/// How long a step waits for the remote, and the most a test's clock may run past it.
const PATIENCE: Duration = Duration::from_secs(15 * 60);
const SLACK: Duration = Duration::from_secs(120);

/// `remote`, on a clock that moves `PATIENCE`'s longest wait at a time.
async fn on_clock() -> (Remote, crate::clock::TestClock) {
    let mut r = remote("pass").await;
    let clock = crate::clock::TestClock::new();
    r.runtime.on_clock(&clock);
    r.runtime.drive_by(Duration::from_secs(60));
    (r, clock)
}
/// Make the stand-in ssh fail the calls `when` (a shell test of `$last`) holds for, while `drops` counts above zero.
fn dropping(r: &Remote, when: &str) {
    let (ssh, left) = (r._dir.path().join("home/.ssh/ssh"), r._dir.path().join("drops"));
    std::fs::write(&left, "0").unwrap();
    let script = std::fs::read_to_string(&ssh).unwrap().replace("exec /usr/bin/env", &format!(
        "left=$(cat '{0}')\nif [ \"$left\" -gt 0 ] && {when}; then echo $((left - 1)) > '{0}'; echo '{RESET}' >&2; exit 255; fi\nexec /usr/bin/env",
        left.display()));
    std::fs::write(&ssh, script).unwrap();
}
fn drop_calls(r: &Remote, times: u32) { std::fs::write(r._dir.path().join("drops"), times.to_string()).unwrap(); }
const ANY: &str = "true";
const AWAY: u32 = 1_000_000;

/// The steps of `batched_push`, with an `arch` route before the join, as ov-2327's had.
fn routed(r: &Remote) -> Definition {
    let config = r.runtime.coding.as_ref().unwrap();
    let mut definition = batched_push(&r.runtime, "any", 5000);
    let join = definition.stages.iter().position(|s| matches!(s.kind, StageKind::Join { .. })).unwrap();
    let to = Target::Step(definition.stages[join].id.clone());
    let mut arch = config.stage("arch", StageKind::Route, "coding-route/v1", r#"{"default":"push","rules":[]}"#);
    arch.max_attempts = 2;
    arch.routes = std::collections::BTreeMap::from([("push".into(), to)]);
    definition.stages.insert(join, arch);
    definition
}
async fn until_route(r: &mut Remote) {
    let definition = routed(r);
    super::super::tests::enqueue(&mut r.runtime, "w", "one", definition);
    until(&mut r.runtime, |s| s.items["one"].definition.stages[s.items["one"].stage].kind == StageKind::Route).await;
}
/// Queue a ticket and pump until its group's next step is of `kind`, not yet started.
async fn until_group(r: &mut Remote, definition: &Definition, kind: StageKind) -> String {
    at_join(&mut r.runtime, "one", definition).await;
    command(&r.runtime, Command::Queue { item: "one".into() });
    let at = |s: &State| s.items.iter().find(|(_, i)| i.group_of.is_some()
        && i.definition.stages.get(i.stage).is_some_and(|stage| stage.kind == kind)).map(|(id, _)| id.clone());
    let state = until(&mut r.runtime, |s| at(s).is_some()).await;
    at(&state).unwrap()
}
fn with_candidate(r: &Remote) -> Definition {
    let mut definition = batched_push(&r.runtime, "any", 5000);
    let step = r.runtime.coding.as_ref().unwrap().stage("candidate", StageKind::PushCandidate, "coding-push-candidate/v1", "");
    let steps = &mut definition.groups.get_mut("landing").unwrap().steps;
    let ci = steps.pop().unwrap();
    let push = steps.pop().unwrap();
    steps.insert(2, step);
    steps.extend([ci, push]);
    definition
}
fn sends(r: &Remote) -> usize { calls(r).matches("git-receive-pack").count() }
fn elapsed(clock: &crate::clock::TestClock, from: tokio::time::Instant) -> Duration { crate::clock::Clock::now(clock).duration_since(from) }
/// What every stop after the wait must say, and must not.
fn names_the_remote(reason: &str) {
    assert!(reason.contains("The landing remote hasn’t answered since ") && reason.contains(RESET), "{reason}");
    assert!(!reason.contains("failed before completing") && !reason.contains("Attempts exhausted"), "{reason}");
}

#[tokio::test]
async fn a_route_waits_out_a_remote_that_comes_back() {
    let (mut r, _clock) = on_clock().await;
    dropping(&r, ANY);
    until_route(&mut r).await;
    drop_calls(&r, 4);
    let state = until(&mut r.runtime, |s| matches!(s.items["one"].phase, Phase::WaitingJoin | Phase::Failed)).await;
    let item = &state.items["one"];
    assert_eq!((item.phase.clone(), item.failed_reason()), (Phase::WaitingJoin, None));
    assert_eq!(outbox(&r.runtime, StageKind::Route), 1, "one step, with no attempt spent");
}

#[tokio::test]
async fn a_route_whose_remote_stays_away_says_it_waits_then_stops_after_fifteen_minutes_naming_the_remote() {
    let (mut r, clock) = on_clock().await;
    dropping(&r, ANY);
    until_route(&mut r).await;
    drop_calls(&r, AWAY);
    let (started, reader) = (crate::clock::Clock::now(&clock), r.runtime.exec.clone());
    let mut lines = Vec::new();
    let state = {
        let run = until(&mut r.runtime, |s| s.items["one"].phase == Phase::Failed);
        tokio::pin!(run);
        loop {
            tokio::select! {
                state = &mut run => break state,
                _ = tokio::time::sleep(Duration::from_millis(5)) => {
                    let state = reader.execution_state("w").unwrap().unwrap();
                    if let Some(view) = &state.items["one"].execution { lines.push((view.phase.clone(), view.text.clone())); }
                }
            }
        }
    };
    let waited = elapsed(&clock, started);
    assert!(waited >= PATIENCE && waited <= PATIENCE + SLACK, "{waited:?}");
    let (phase, line) = lines.iter().find(|(_, line)| line.contains("landing remote")).unwrap_or_else(|| panic!("no line: {lines:?}"));
    assert_eq!(*phase, Phase::Running);
    assert!(line.starts_with("Waiting for the landing remote, which hasn’t answered since "), "{line}");
    assert_eq!(outbox(&r.runtime, StageKind::Route), 1, "the wait is one, not one for each attempt");
    names_the_remote(&state.items["one"].failed_reason().unwrap());
    assert!(state.items["one"].retry_is_free());
}

#[tokio::test]
async fn a_refusal_that_waiting_cant_mend_stops_a_route_at_once() {
    for said in ["git@farcooler-test: Permission denied (publickey).", "ERROR: Repository not found.",
        "ERROR: Permission to o/r.git denied to deploy key"] {
        let (mut r, _clock) = on_clock().await;
        until_route(&mut r).await;
        // Shorter than the first wait for the remote: a step that waited would never go on.
        r.runtime.drive_by(Duration::from_secs(1));
        let ssh = r._dir.path().join("home/.ssh/ssh");
        let script = std::fs::read_to_string(&ssh).unwrap().replace("exec /usr/bin/env", &format!("echo '{said}' >&2; exit 255\nexec /usr/bin/env"));
        std::fs::write(&ssh, script).unwrap();
        let asked = calls(&r).lines().count();
        let state = until(&mut r.runtime, |s| s.items["one"].phase == Phase::Failed).await;
        assert_eq!(calls(&r).lines().count() - asked, 1, "{said}: asked once");
        let reason = state.items["one"].failed_reason().unwrap();
        assert!(reason.contains("The landing remote turned this runner down") && reason.contains(said), "{reason}");
        assert!(!reason.contains("failed before completing"), "{reason}");
    }
}

/// A runner that stops during the wait, cleanly or not, goes on with it: no attempt is spent.
#[tokio::test]
async fn a_route_stopped_while_it_waits_for_the_remote_is_interrupted_and_starts_again() {
    let (mut r, clock) = on_clock().await;
    dropping(&r, ANY);
    until_route(&mut r).await;
    let binding = admitted(&r.runtime).await;
    drop_calls(&r, AWAY);
    let (stop, cancel) = tokio::sync::watch::channel(false);
    let run = super::super::execution::WAIT_CLOCK.scope(std::sync::Arc::new(clock.clone()), r.runtime.execute_coding("w", &binding, cancel));
    let (outcome, ()) = tokio::join!(run, async { clock.asleep(Duration::from_secs(2)).await; stop.send_replace(true); });
    assert_eq!(outcome.unwrap(), Outcome::Interrupted);
    drop_calls(&r, 0);
    let state = until(&mut r.runtime, |s| matches!(s.items["one"].phase, Phase::WaitingJoin | Phase::Failed | Phase::Uncertain)).await;
    assert_eq!((state.items["one"].phase.clone(), outbox(&r.runtime, StageKind::Route)), (Phase::WaitingJoin, 2));
}

#[tokio::test]
async fn a_push_waits_out_a_remote_that_comes_back_before_it_and_again_after_it_and_sends_once() {
    let (mut r, _clock) = on_clock().await;
    dropping(&r, "case \"$last\" in git-upload-pack*) true;; *) false;; esac");
    let first = head(&r.bare).await;
    let definition = batched_push(&r.runtime, "any", 5000);
    until_group(&mut r, &definition, StageKind::Push).await;
    drop_calls(&r, 3);
    // The push's arrival takes the remote away again, until three reads of it have failed.
    let hook = r.bare.join("hooks/post-receive");
    std::fs::write(&hook, format!("#!/bin/sh\necho 3 > '{}'\n", r._dir.path().join("drops").display())).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    until(&mut r.runtime, |s| matches!(phase_of(s, "one"), Some(Phase::Done | Phase::Failed))
        || s.items.values().any(|i| matches!(i.phase, Phase::Failed | Phase::Uncertain))).await;
    assert_eq!(phase_of(&r.runtime.state("w").unwrap().unwrap(), "one"), Some(Phase::Done));
    assert_ne!(head(&r.bare).await, first);
    assert_eq!((outbox(&r.runtime, StageKind::Push), sends(&r)), (1, 1), "one step, one push");
}

#[tokio::test]
async fn a_push_whose_remote_stays_away_sends_nothing_and_stops_naming_the_remote() {
    let (mut r, clock) = on_clock().await;
    dropping(&r, ANY);
    let first = head(&r.bare).await;
    let definition = batched_push(&r.runtime, "any", 5000);
    let group = until_group(&mut r, &definition, StageKind::Push).await;
    drop_calls(&r, AWAY);
    let (started, reader) = (crate::clock::Clock::now(&clock), r.runtime.exec.clone());
    let mut checks = Vec::new();
    let state = {
        let run = until(&mut r.runtime, |s| s.items[&group].phase == Phase::Failed);
        tokio::pin!(run);
        loop {
            tokio::select! {
                state = &mut run => break state,
                _ = tokio::time::sleep(Duration::from_millis(5)) => {
                    let state = reader.execution_state("w").unwrap().unwrap();
                    checks.extend(state.items[&group].execution.as_ref().and_then(|view| view.landing_check.clone()));
                }
            }
        }
    };
    assert!(elapsed(&clock, started) >= PATIENCE);
    assert_eq!(checks.first().map(|check| check.label.as_str()), Some("Waiting for the landing remote"), "the landing's row says so");
    assert_eq!((outbox(&r.runtime, StageKind::Push), sends(&r)), (1, 0));
    assert_eq!(head(&r.bare).await, first);
    names_the_remote(&state.items[&group].failed_reason().unwrap());
}

/// The branch push arrived and its answer was lost, with the reads after it: it is read, never sent again.
#[tokio::test]
async fn a_candidate_branch_that_arrived_is_not_pushed_again_when_the_remote_comes_back() {
    let (mut r, _clock) = on_clock().await;
    let definition = with_candidate(&r);
    until_group(&mut r, &definition, StageKind::PushCandidate).await;
    let hook = r.bare.join("hooks/post-receive");
    std::fs::write(&hook, format!("#!/bin/sh\necho 3 > '{}'\n", r._dir.path().join("drops").display())).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    dropping(&r, ANY);
    until(&mut r.runtime, |s| s.items.values().any(|i| i.group_of.is_some()
        && (i.phase == Phase::Failed || i.definition.stages[i.stage].kind != StageKind::PushCandidate))).await;
    assert_eq!(sends(&r), 1);
    assert_eq!(fact(&r.runtime, StageKind::PushCandidate)["label"], "passed");
    assert_eq!(outbox(&r.runtime, StageKind::PushCandidate), 1);
}

/// A branch push that never reached the remote goes again, once a read says the branch isn't there.
#[tokio::test]
async fn a_candidate_branch_push_that_never_arrived_is_sent_again_only_after_a_read_says_so() {
    let (mut r, _clock) = on_clock().await;
    let definition = with_candidate(&r);
    until_group(&mut r, &definition, StageKind::PushCandidate).await;
    dropping(&r, "case \"$last\" in git-receive-pack*) true;; *) false;; esac");
    drop_calls(&r, 2);
    let before = calls(&r).lines().count();
    until(&mut r.runtime, |s| s.items.values().any(|i| i.group_of.is_some()
        && (i.phase == Phase::Failed || i.definition.stages[i.stage].kind != StageKind::PushCandidate))).await;
    assert_eq!(fact(&r.runtime, StageKind::PushCandidate)["label"], "passed");
    assert_eq!(outbox(&r.runtime, StageKind::PushCandidate), 1, "no attempt is spent");
    let calls = calls(&r);
    let calls: Vec<bool> = calls.lines().skip(before).map(|c| c.starts_with("git-receive-pack")).collect();
    assert_eq!(calls.iter().filter(|push| **push).count(), 3);
    assert!(!calls.windows(2).any(|pair| pair[0] && pair[1]) && !calls[0], "each push follows a read: {calls:?}");
}

#[tokio::test]
async fn a_base_wait_that_ends_with_the_remote_away_names_the_remote() {
    let (mut r, _clock) = on_clock().await;
    dropping(&r, ANY);
    let mut definition = batched_push(&r.runtime, "any", 20 * 60_000);
    definition.groups.get_mut("landing").unwrap().steps[0].max_attempts = 1;
    at_join(&mut r.runtime, "one", &definition).await;
    drop_calls(&r, AWAY);
    let asked = calls(&r).lines().count();
    command(&r.runtime, Command::Queue { item: "one".into() });
    let failed = |s: &State| s.items.iter().find(|(_, i)| i.group_of.is_some() && i.phase == Phase::Failed).map(|(id, _)| id.clone());
    let state = until(&mut r.runtime, |s| failed(s).is_some()).await;
    let group = failed(&state).unwrap();
    names_the_remote(&state.items[&group].failed_reason().unwrap());
    let asked = calls(&r).lines().count() - asked;
    assert!(asked < 60, "its waits grow: {asked} reads in 20 minutes");
}
