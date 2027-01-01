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
/// Make the stand-in ssh fail the calls `when` (a shell test of `$last`) holds for, while `drops` counts above zero and
/// once `skips` has counted down to it.
fn dropping(r: &Remote, when: &str) {
    let dir = r._dir.path();
    std::fs::write(dir.join("drops"), "0").unwrap();
    std::fs::write(dir.join("skips"), "0").unwrap();
    scripted(r, &format!("left=$(cat '{0}/drops'); skip=$(cat '{0}/skips')\n\
        if [ \"$left\" -gt 0 ] && {when}; then\n\
        if [ \"$skip\" -gt 0 ]; then echo $((skip - 1)) > '{0}/skips'; else echo $((left - 1)) > '{0}/drops'; echo '{RESET}' >&2; exit 255; fi; fi",
        dir.display()));
}
/// Put `lines` in the stand-in ssh, before it runs the remote's command.
fn scripted(r: &Remote, lines: &str) {
    let ssh = r._dir.path().join("home/.ssh/ssh");
    let script = std::fs::read_to_string(&ssh).unwrap().replace("exec /usr/bin/env", &format!("{lines}\nexec /usr/bin/env"));
    std::fs::write(&ssh, script).unwrap();
}
/// Run `lines` on the remote's end as soon as a push has landed there.
fn on_arrival(r: &Remote, lines: &str) {
    let hook = r.bare.join("hooks/post-receive");
    std::fs::write(&hook, format!("#!/bin/sh\n{lines}\n")).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
}
/// On arrival, answer `skips` more calls and then drop `drops`.
fn drop_on_arrival(r: &Remote, skips: u32, drops: u32) {
    on_arrival(r, &format!("echo {skips} > '{0}/skips'; echo {drops} > '{0}/drops'", r._dir.path().display()));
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

/// A push the remote refuses for good isn't an outage, even while its reads answer (ov-2329 review).
#[tokio::test]
async fn a_candidate_branch_push_a_read_only_key_is_refused_stops_at_once() {
    for said in ["ERROR: The key you are authenticating with has been marked as read only.", "ERROR: Write access to repository not granted."] {
        let (mut r, _clock) = on_clock().await;
        let definition = with_candidate(&r);
        let group = until_group(&mut r, &definition, StageKind::PushCandidate).await;
        scripted(&r, &format!("case \"$last\" in git-receive-pack*) echo '{said}' >&2; exit 1;; esac"));
        let state = until(&mut r.runtime, |s| s.items[&group].phase == Phase::Failed).await;
        assert_eq!((sends(&r), outbox(&r.runtime, StageKind::PushCandidate)), (1, 1), "{said}: pushed once");
        let reason = state.items[&group].failed_reason().unwrap();
        assert!(reason.contains("The landing remote turned this runner down") && reason.contains(said), "{reason}");
    }
}

#[tokio::test]
async fn a_candidate_branch_push_refused_in_words_unknown_fails_its_attempts_without_a_wait_and_says_what_git_said() {
    let (mut r, _clock) = on_clock().await;
    let definition = with_candidate(&r);
    let group = until_group(&mut r, &definition, StageKind::PushCandidate).await;
    scripted(&r, "case \"$last\" in git-receive-pack*) echo 'ERROR: This repository takes no pushes today.' >&2; exit 1;; esac");
    let state = until(&mut r.runtime, |s| s.items[&group].phase == Phase::Failed).await;
    assert_eq!((sends(&r), outbox(&r.runtime, StageKind::PushCandidate)), (3, 3), "one push an attempt");
    let reason = state.items[&group].failed_reason().unwrap();
    assert!(reason.contains("takes no pushes today") && !reason.contains("hasn’t answered"), "{reason}");
}

#[test]
fn only_a_lost_connection_is_an_outage() {
    use super::super::coding_verbs::connection_lost;
    for lost in [RESET, "ssh: connect to host github.com port 22: Connection refused", "ssh: Could not resolve hostname github.com: Temporary failure in name resolution",
        "fatal: unable to access 'https://h/r/': Could not resolve host: h", "fatal: the remote end hung up unexpectedly",
        "fatal: unable to access 'https://h/r/': The requested URL returned error: 503", "client_loop: send disconnect: Broken pipe"] {
        assert!(connection_lost(lost), "{lost}");
    }
    for refused in ["ERROR: The key you are authenticating with has been marked as read only.\nfatal: Could not read from remote repository.",
        "fatal: unable to access 'https://h/r/': The requested URL returned error: 403", "Permission denied (publickey).\nConnection closed by 1.2.3.4", ""] {
        assert!(!connection_lost(refused), "{refused}");
    }
}

/// A ticket that lands by itself, with no group, pumped until its next step is of `kind`, not yet started.
async fn until_direct(r: &mut Remote, kind: StageKind) {
    let definition = r.runtime.coding.as_ref().unwrap().definition().unwrap();
    super::super::concurrency_tests::enqueue_item(&mut r.runtime, "w", "one", definition);
    until(&mut r.runtime, |s| at(s, &kind)).await;
}
fn at(s: &State, kind: &StageKind) -> bool { s.items["one"].definition.stages.get(s.items["one"].stage).is_some_and(|stage| stage.kind == *kind) }
/// Sweep as the runner does while an uncertain step is looked at again, `minutes` on from the start.
async fn sweep(r: &mut Remote, minutes: std::ops::Range<i64>) {
    for minute in minutes { r.runtime.pump(minute * 60_000).await.unwrap(); }
}

#[tokio::test]
async fn a_direct_land_waits_out_a_remote_that_drops_its_reads_at_every_point() {
    // Before the push; the read after it; and the read that confirms the landing once it was read back.
    for (before, skips) in [(3, 0), (0, 0), (0, 1)] {
        let (mut r, _clock) = on_clock().await;
        dropping(&r, "case \"$last\" in git-upload-pack*) true;; *) false;; esac");
        until_direct(&mut r, StageKind::Land).await;
        let first = head(&r.bare).await;
        drop_calls(&r, before);
        drop_on_arrival(&r, skips, 2);
        let state = until(&mut r.runtime, |s| at(s, &StageKind::Ci) || matches!(s.items["one"].phase, Phase::Done | Phase::Failed | Phase::Uncertain)).await;
        let item = &state.items["one"];
        assert!(!matches!(item.phase, Phase::Failed | Phase::Uncertain), "{before} {skips}: {:?}", item.failure);
        assert_ne!(head(&r.bare).await, first);
        assert_eq!((outbox(&r.runtime, StageKind::Land), sends(&r)), (1, 1));
        until(&mut r.runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    }
}

#[tokio::test]
async fn a_ci_step_waits_for_the_remote_that_holds_the_landing_and_names_it_when_it_stays_away() {
    for drops in [2, AWAY] {
        let (mut r, _clock) = on_clock().await;
        dropping(&r, ANY);
        until_direct(&mut r, StageKind::Ci).await;
        drop_calls(&r, drops);
        let state = until(&mut r.runtime, |s| matches!(s.items["one"].phase, Phase::Done | Phase::Failed | Phase::Uncertain)).await;
        let item = &state.items["one"];
        assert_eq!(outbox(&r.runtime, StageKind::Ci), 1);
        if drops == AWAY {
            assert_eq!(item.phase, Phase::Failed);
            names_the_remote(&item.failed_reason().unwrap());
        } else { assert_eq!(item.phase, Phase::Done, "{:?}", item.failure); }
    }
}

/// What a step whose push was sent says while it's uncertain.
fn says_sent_and_away(said: &str) {
    names_the_remote(said);
    assert!(said.contains("The push was sent, and whether it landed isn’t known yet; it won’t be sent again."), "{said}");
}

/// The push arrived, and the remote then stayed away past the wait: the line names it and since when, a later look keeps
/// that line, and the remote's return settles the step with no second push.
#[tokio::test]
async fn a_sent_push_whose_remote_stays_away_says_so_and_settles_by_itself_once_it_answers() {
    for kind in [StageKind::Push, StageKind::Land] {
        let (mut r, _clock) = on_clock().await;
        dropping(&r, ANY);
        let item = if kind == StageKind::Push {
            let definition = batched_push(&r.runtime, "any", 5000);
            until_group(&mut r, &definition, StageKind::Push).await
        } else { until_direct(&mut r, StageKind::Land).await; "one".into() };
        drop_on_arrival(&r, 0, AWAY);
        let state = until(&mut r.runtime, |s| matches!(s.items[&item].phase, Phase::Uncertain | Phase::Failed | Phase::Done)).await;
        assert_eq!(state.items[&item].phase, Phase::Uncertain);
        let said = state.items[&item].failure.clone().unwrap();
        says_sent_and_away(&said);
        sweep(&mut r, 30..40).await;
        assert_eq!(r.runtime.state("w").unwrap().unwrap().items[&item].failure.as_ref(), Some(&said), "a look that finds it still away changes nothing");
        drop_calls(&r, 0);
        sweep(&mut r, 60..90).await;
        assert_eq!(phase_of(&r.runtime.state("w").unwrap().unwrap(), "one"), Some(Phase::Done), "{kind:?}");
        assert_eq!((outbox(&r.runtime, kind.clone()), sends(&r)), (1, 1), "{kind:?}: one push");
    }
}

/// A runner that stops while the push is read back must still hear the answer: it was killed, and the landed ticket stayed
/// uncertain for good (ov-2329 review).
#[tokio::test]
async fn a_runner_stopped_during_the_read_after_a_push_still_takes_its_answer() {
    for kind in [StageKind::Push, StageKind::Land] {
        let (mut r, _clock) = on_clock().await;
        if kind == StageKind::Push {
            let definition = batched_push(&r.runtime, "any", 5000);
            until_group(&mut r, &definition, StageKind::Push).await;
        } else { until_direct(&mut r, StageKind::Land).await; }
        let binding = admitted(&r.runtime).await;
        let first = head(&r.bare).await;
        let dir = r._dir.path().to_path_buf();
        // The first read after the arrival says it has begun, and answers once the test lets it.
        scripted(&r, &format!("case \"$last\" in git-upload-pack*) if [ -e '{0}/arrived' ]; then : > '{0}/reading'; \
            while [ ! -e '{0}/answer' ]; do sleep 0.02; done; fi;; esac", dir.display()));
        on_arrival(&r, &format!(": > '{}/arrived'", dir.display()));
        let (stop, cancel) = tokio::sync::watch::channel(false);
        let (outcome, ()) = tokio::join!(r.runtime.execute_coding("w", &binding, cancel), async {
            assert!(crate::workflow_runtime::wait_until(tokio::time::Instant::now() + Duration::from_secs(60), Duration::from_millis(10),
                || dir.join("reading").exists()).await, "the read after the push never began");
            stop.send_replace(true);
            // Long enough for a stop that reaches the read to end it.
            tokio::time::sleep(Duration::from_millis(500)).await;
            std::fs::write(dir.join("answer"), b"").unwrap();
        });
        assert!(matches!(outcome, Ok(Outcome::Passed(_))), "{kind:?}: {outcome:?}");
        assert_ne!(head(&r.bare).await, first);
        assert_eq!(sends(&r), 1);
    }
}

/// Stopped between two reads instead, the step is uncertain, and the next look settles it.
#[tokio::test]
async fn a_land_stopped_between_reads_after_its_push_is_settled_by_a_later_look() {
    let (mut r, clock) = on_clock().await;
    dropping(&r, ANY);
    until_direct(&mut r, StageKind::Land).await;
    let binding = admitted(&r.runtime).await;
    drop_on_arrival(&r, 0, AWAY);
    let (stop, cancel) = tokio::sync::watch::channel(false);
    let run = super::super::execution::WAIT_CLOCK.scope(std::sync::Arc::new(clock.clone()), r.runtime.execute_coding("w", &binding, cancel));
    let (outcome, ()) = tokio::join!(run, async { clock.asleep(Duration::from_secs(2)).await; stop.send_replace(true); });
    let said = outcome.unwrap_err().to_string();
    assert!(said.contains("The push was sent") && said.contains("The runner stopped before the landing remote answered."), "{said}");
    drop_calls(&r, 0);
    sweep(&mut r, 1..30).await;
    assert_eq!(phase_of(&r.runtime.state("w").unwrap().unwrap(), "one"), Some(Phase::Done));
    assert_eq!(sends(&r), 1);
}

/// Cancel `item` as its person does, then sweep until the stop has had time to settle.
async fn cancelled(r: &mut Remote, item: &str) -> Phase {
    command(&r.runtime, Command::Cancel { item: item.into(), reason: None });
    sweep(r, 1..30).await;
    phase_of(&r.runtime.state("w").unwrap().unwrap(), item).unwrap()
}
/// A Land or CI step begun by hand, and dropped or stopped once it waits for a remote that doesn't answer.
async fn waiting_step(kind: &StageKind, killed: bool) -> (Remote, Binding) {
    let (mut r, clock) = on_clock().await;
    dropping(&r, ANY);
    until_direct(&mut r, kind.clone()).await;
    let binding = admitted(&r.runtime).await;
    drop_calls(&r, AWAY);
    let (stop, cancel) = tokio::sync::watch::channel(false);
    let run = super::super::execution::WAIT_CLOCK.scope(std::sync::Arc::new(clock.clone()), r.runtime.execute_coding("w", &binding, cancel));
    if killed {
        tokio::select! {
            outcome = run => panic!("{kind:?} didn't wait: {outcome:?}"),
            () = clock.asleep(Duration::from_secs(2)) => {}
        }
    } else {
        let (outcome, ()) = tokio::join!(run, async { clock.asleep(Duration::from_secs(2)).await; stop.send_replace(true); });
        assert_eq!(outcome.unwrap(), Outcome::Interrupted, "{kind:?}");
    }
    (r, binding)
}

/// Nothing had begun, so the stop needs no answer from the remote, nor the remote itself (ov-2329 review).
#[tokio::test]
async fn a_land_or_ci_step_cancelled_while_it_waits_for_the_remote_ends_cancelled() {
    for kind in [StageKind::Land, StageKind::Ci] {
        for killed in [false, true] {
            let (mut r, _) = waiting_step(&kind, killed).await;
            let pushed = sends(&r);
            assert_eq!(cancelled(&mut r, "one").await, Phase::Cancelled, "{kind:?}, killed: {killed}");
            assert_eq!(sends(&r), pushed);
        }
    }
}

#[tokio::test]
async fn a_land_or_ci_step_whose_runner_was_killed_while_it_waited_for_the_remote_starts_again() {
    for kind in [StageKind::Land, StageKind::Ci] {
        let (mut r, _) = waiting_step(&kind, true).await;
        drop_calls(&r, 0);
        let state = until(&mut r.runtime, |s| matches!(s.items["one"].phase, Phase::Done | Phase::Failed | Phase::Uncertain)).await;
        assert_eq!(state.items["one"].phase, Phase::Done, "{kind:?}: {:?}", state.items["one"].failure);
        assert_eq!((outbox(&r.runtime, kind.clone()), sends(&r)), (2, 1), "{kind:?}: one push");
    }
}

/// Killed as its push arrived, a Land may have landed: it is neither sent again nor called stopped.
#[tokio::test]
async fn a_land_killed_after_its_push_was_sent_is_never_started_again_or_called_stopped() {
    let (mut r, clock) = on_clock().await;
    dropping(&r, ANY);
    until_direct(&mut r, StageKind::Land).await;
    let binding = admitted(&r.runtime).await;
    drop_on_arrival(&r, 0, AWAY);
    {
        let (_stop, cancel) = tokio::sync::watch::channel(false);
        let run = super::super::execution::WAIT_CLOCK.scope(std::sync::Arc::new(clock.clone()), r.runtime.execute_coding("w", &binding, cancel));
        tokio::select! {
            outcome = run => panic!("the read after the push didn't wait: {outcome:?}"),
            () = clock.asleep(Duration::from_secs(2)) => {}
        }
    }
    // As if it was killed before the push's own receipt was written.
    std::fs::remove_file(r.runtime.root.join("receipts").join(format!("{}.push-process.json", digest(&binding.effect)))).unwrap();
    assert_eq!(sends(&r), 1);
    sweep(&mut r, 1..30).await;
    assert_eq!(r.runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    assert_ne!(cancelled(&mut r, "one").await, Phase::Cancelled);
    assert_eq!((outbox(&r.runtime, StageKind::Land), sends(&r)), (1, 1));
}

/// A refusal met once the remote had answered isn't met again and again by starting the step anew, and can be cancelled.
#[tokio::test]
async fn a_land_or_ci_step_refused_before_it_began_is_not_started_again_and_can_be_cancelled() {
    for kind in [StageKind::Land, StageKind::Ci] {
        let (mut r, _clock) = on_clock().await;
        until_direct(&mut r, kind.clone()).await;
        // The target moves to a commit that doesn't hold the candidate.
        let tree = adapters::git(&r.bare, &["rev-parse", "main^{tree}"]).await.unwrap();
        let other = adapters::git(&r.bare, &["-c", "user.name=t", "-c", "user.email=t@t", "commit-tree", "-m", "other", &tree]).await.unwrap();
        adapters::git(&r.bare, &["update-ref", "refs/heads/main", &other]).await.unwrap();
        let pushed = sends(&r);
        until(&mut r.runtime, |s| matches!(s.items["one"].phase, Phase::Done | Phase::Failed | Phase::Uncertain)).await;
        sweep(&mut r, 1..30).await;
        assert_eq!(r.runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain, "{kind:?}");
        assert_eq!((outbox(&r.runtime, kind.clone()), sends(&r)), (1, pushed), "{kind:?}");
        assert_eq!(cancelled(&mut r, "one").await, Phase::Cancelled, "{kind:?}");
    }
}

#[tokio::test]
async fn a_local_git_that_refuses_is_asked_again() {
    let r = remote("pass").await;
    let unread = super::super::coding_landing::git_said(&r.runtime.repository(), &["rev-parse", "--verify", "refs/heads/none"], "refused").await.err().unwrap();
    assert!(unread.again && !unread.remote, "{}", unread.why);
}
