//! The landing templates pinned to a configured runner, and run against a real git repository with a
//! local bare repository standing in for the remote. No network push is ever made (ov-959).
use super::*;
use super::concurrency_tests::enqueue_item;
use super::coding_verbs_tests::{at_join, command, lander, outbox, phase_of, remote_head, until};
use crate::landing_templates::{self as lt, Extra, Host};
use farcooler_workflow::templates::{self, Gate, Plan, Template};

fn plan(t: Template, gates: Vec<Gate>) -> Plan {
    let mut p = Plan::new(t, gates);
    (p.green_base, p.every_ms, p.base_patience_ms, p.ci_patience_ms) = (false, 20, 5000, 5000);
    p
}
fn built(runtime: &Runtime, p: &Plan) -> Definition { templates::build(p, &Host(runtime.coding.as_ref().unwrap())).unwrap() }

#[tokio::test]
async fn a_batched_push_template_sends_tickets_that_queue_together_in_one_push() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1)]));
    runtime.coding.as_ref().unwrap().validate_definition(&definition).unwrap();
    let first = remote_head(&runtime).await;
    for item in ["x", "a", "b"] { at_join(&mut runtime, item, &definition).await; }
    // `x` takes the target; `a` and `b` queue behind it and travel together.
    for item in ["x", "a", "b"] { assert!(command(&runtime, Command::Queue { item: item.into() }).result.is_ok()); }
    for item in ["x", "a", "b"] { until(&mut runtime, |s| phase_of(s, item) == Some(Phase::Done)).await; }
    let landing = runtime.coding.as_ref().unwrap().landing.clone().unwrap();
    assert_eq!(adapters::git(&landing.repository, &["rev-list", "--count", &format!("{first}..{}", landing.target)]).await.unwrap(), "3", "each ticket's commit landed");
    assert_eq!(outbox(&runtime, StageKind::Push), 2, "three tickets, two pushes: the pair went together");
    assert_eq!(outbox(&runtime, StageKind::Run), 2, "and one gate judged the pair");
}

/// Git ends a commit, and `receive-pack` a push, by starting `git maintenance run --auto --detach`, which can
/// still be making `objects/maintenance.lock` while the test removes its folder. The removal then fails with
/// "Directory not empty", `TempDir` ignores that, and the leak check fails the whole job (ov-1529).
#[tokio::test]
async fn the_lander_fixtures_repositories_start_no_background_git() {
    let (dir, runtime) = lander("pass").await;
    let (repo, bare) = (runtime.repository(), dir.path().join("private-remote.git"));
    let trace = dir.path().join("trace.jsonl");
    for args in [&["-c", "user.name=T", "-c", "user.email=t@localhost", "commit", "--quiet", "--allow-empty", "-m", "more"][..],
        &["-c", "core.hooksPath=/dev/null", "push", "--quiet", bare.to_str().unwrap(), "HEAD:refs/heads/traced"]] {
        let status = std::process::Command::new("/usr/bin/git").current_dir(&repo).env("GIT_TRACE2_EVENT", &trace).args(args).status().unwrap();
        assert!(status.success());
    }
    // The runner's fetch from the remote, which runs in its private landing repository.
    let url = bare.to_str().unwrap();
    let (program, mut environment) = runtime.exec.landing_environment(url).await.unwrap();
    environment.insert("GIT_TRACE2_EVENT".into(), trace.to_string_lossy().into_owned());
    let status = std::process::Command::new(program).current_dir(runtime.exec.landing_repository().await.unwrap()).env_clear().envs(environment)
        .args(["-c", "protocol.file.allow=always", "fetch", "--quiet", url, "+refs/heads/main:refs/farcooler/read/traced"]).status().unwrap();
    assert!(status.success());
    let started = std::fs::read_to_string(&trace).unwrap();
    assert!(started.contains("refs/farcooler/read/traced"), "the trace must cover the runner's fetch");
    assert!(started.contains("receive-pack"), "the trace must cover the push into the bare repository");
    let background: Vec<_> = started.lines().filter(|l| l.contains(r#""event":"child_start""#) && l.contains(r#""maintenance""#)).collect();
    assert!(background.is_empty(), "{background:#?}");
}

#[tokio::test]
async fn ov_1548_a_held_candidate_cannot_join_a_landing_group_until_resumed() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1)]));
    let first = remote_head(&runtime).await;
    at_join(&mut runtime, "one", &definition).await;
    let before = runtime.state("w").unwrap().unwrap();
    assert!(command(&runtime, Command::Hold { item: "one".into() }).result.is_ok());
    let held = runtime.state("w").unwrap().unwrap();
    let item = &held.items["one"];
    let queue = farcooler_protocol::workflow_commands::Action::Queue {
        mutation: farcooler_protocol::workflow_commands::Mutation {
            id: "queue-held-candidate".into(), revision: held.revision, epoch: held.epoch, sequence: 1,
        },
        item: "one".into(), run: item.run.clone(), pin: item.pin.clone(),
    };
    let refused = runtime.wire_command("w", "orchestrator", queue).unwrap();
    assert_eq!(refused["receipt"]["result"]["Err"], "Phase");
    runtime.pump(20).await.unwrap();
    let held = runtime.state("w").unwrap().unwrap();
    assert_eq!(held.items["one"].phase, Phase::Held);
    assert_eq!(held.items["one"].candidate, before.items["one"].candidate);
    assert_eq!(remote_head(&runtime).await, first);
    assert_eq!(outbox(&runtime, StageKind::Push), 0);

    assert!(command(&runtime, Command::ResumeTicket { item: "one".into() }).result.is_ok());
    assert_eq!(phase_of(&runtime.state("w").unwrap().unwrap(), "one"), Some(Phase::WaitingJoin));
    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert_ne!(remote_head(&runtime).await, first);
}

#[tokio::test]
async fn ov_1567_the_red_main_landing_passes_waiting_groups() {
    let (_dir, mut runtime) = lander("pass").await;
    let mut definition = built(&runtime, &plan(Template::TicketPush, vec![Gate::Command(1)]));
    definition.groups.get_mut("landing").unwrap().steps[2].progression =
        Progression::AwaitApproval { principal: "owner".into() };
    for item in ["active", "older", "fix"] { at_join(&mut runtime, item, &definition).await; }
    assert!(command(&runtime, Command::Queue { item: "active".into() }).result.is_ok());
    let state = until(&mut runtime, |s| s.items.values().any(|i| i.phase == Phase::WaitingApproval)).await;
    let active = state.items["active"].grouped_in.clone().unwrap();

    for item in ["older", "fix"] {
        assert!(command(&runtime, Command::Queue { item: item.into() }).result.is_ok());
    }
    let queued = runtime.state("w").unwrap().unwrap();
    let marked = runtime.wire_command("w", "orchestrator", farcooler_protocol::workflow_commands::Action::SetRedMainFix {
        mutation: farcooler_protocol::workflow_commands::Mutation {
            id: "mark-fix".into(), revision: queued.revision, epoch: queued.epoch, sequence: 1,
        },
        item: "fix".into(), enabled: true,
    }).unwrap();
    assert!(marked.pointer("/receipt/result/Ok").is_some(), "{marked}");
    let state = runtime.state("w").unwrap().unwrap();
    let older = state.items["older"].grouped_in.clone().unwrap();
    let fix = state.items["fix"].grouped_in.clone().unwrap();
    assert!(older < fix);
    assert_eq!(phase_of(&state, &active), Some(Phase::WaitingApproval));
    assert_eq!(phase_of(&state, &older), Some(Phase::Blocked));
    assert_eq!(phase_of(&state, &fix), Some(Phase::Blocked));

    let approve = |runtime: &Runtime, group: &str| {
        let state = runtime.state("w").unwrap().unwrap();
        let item = &state.items[group];
        let session = runtime.decision_session(&runtime.controller(), "owner").unwrap();
        let sequence = state.source_sequences.get("decision:owner").copied().unwrap_or(0) + 1;
        let receipt = runtime.decide(&session, Request { id: format!("approve-{group}"), workspace: "w".into(),
            expected_revision: state.revision, sequence, command: Command::Approve { item: group.into(),
                run: item.run.clone(), pin: item.pin.clone(), candidate: item.candidate.clone() } }, 100).unwrap();
        assert!(receipt.result.is_ok(), "{receipt:?}");
    };
    approve(&runtime, &active);
    let state = until(&mut runtime, |s| [&older, &fix].iter().any(|id|
        phase_of(s, id) == Some(Phase::WaitingApproval))).await;
    assert_eq!(phase_of(&state, &fix), Some(Phase::WaitingApproval), "the red-main landing must check next");
    assert_eq!(phase_of(&state, &older), Some(Phase::Blocked));
    approve(&runtime, &fix);
    let state = until(&mut runtime, |s| phase_of(s, "fix") == Some(Phase::Done)).await;
    assert_eq!(state.red_main_fix, None);
    until(&mut runtime, |s| phase_of(s, &older) == Some(Phase::WaitingApproval)).await;
    approve(&runtime, &older);
    until(&mut runtime, |s| phase_of(s, "older") == Some(Phase::Done)).await;
}

/// An ended group's branch deletion runs off the dispatch loop, so `until` waits for it: a test that ended under a
/// live `git push` into the fixture's remote could not remove its directory, and the leak check failed the shard
/// (ov-1539). A held `packed-refs.lock` keeps the deletion running through git's one-second retry.
#[tokio::test]
async fn until_returns_only_once_an_ended_groups_branch_deletion_has_finished() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1)]));
    let landing = runtime.coding.as_ref().unwrap().landing.clone().unwrap();
    let lock = landing.repository.join("packed-refs.lock");
    std::fs::write(&lock, b"").unwrap();
    at_join(&mut runtime, "one", &definition).await;
    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    assert!(!runtime.exec.candidate_deletion_running(), "a deletion was still pushing into the remote");
    assert_eq!(runtime.exec.ended_candidate_branches().unwrap().len(), 1, "the held lock made the deletion fail, so it ran");
    std::fs::remove_file(&lock).unwrap();
}

#[tokio::test]
async fn a_per_ticket_push_template_lands_each_ticket_on_its_own() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = built(&runtime, &plan(Template::TicketPush, vec![Gate::Command(1)]));
    runtime.coding.as_ref().unwrap().validate_definition(&definition).unwrap();
    for item in ["x", "a", "b"] { at_join(&mut runtime, item, &definition).await; }
    for item in ["x", "a", "b"] { assert!(command(&runtime, Command::Queue { item: item.into() }).result.is_ok()); }
    for item in ["x", "a", "b"] { until(&mut runtime, |s| phase_of(s, item) == Some(Phase::Done)).await; }
    assert_eq!(outbox(&runtime, StageKind::Push), 3, "a push for each ticket");
    assert_eq!(outbox(&runtime, StageKind::Run), 3, "and a gate for each");
}

#[tokio::test]
async fn a_failing_command_gate_keeps_the_batch_from_ever_pushing() {
    let (_dir, mut runtime) = lander("gate-fail").await;
    let definition = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1)]));
    let first = remote_head(&runtime).await;
    at_join(&mut runtime, "one", &definition).await;
    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    // The group fails at the gate; its ticket goes back to be reworked and waits to be queued again.
    until(&mut runtime, |s| s.items.iter().any(|(_, i)| i.group_of.is_some() && i.phase == Phase::Failed)).await;
    assert_eq!(remote_head(&runtime).await, first);
    assert_eq!(outbox(&runtime, StageKind::Push), 0);
}

#[tokio::test]
async fn an_update_waits_for_a_started_landing_check_to_record_its_result() {
    use crate::landing_update::{announce_update, try_update};
    use farcooler_store::workflow_effects::legacy_landing_active;

    let (dir, mut runtime) = lander("update-wait").await;
    let mut landing = plan(Template::BatchedPush, vec![Gate::Command(1)]);
    landing.ci = false;
    let definition = built(&runtime, &landing);
    at_join(&mut runtime, "one", &definition).await;
    at_join(&mut runtime, "two", &definition).await;
    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    until(&mut runtime, |state| state.items.values().any(|item| {
        item.group_of.is_some() && item.definition.stages[item.stage].kind == StageKind::Run
    })).await;

    let home = runtime.root.clone();
    let marker = dir.path().join("marker");
    let announce = async {
        tokio::time::timeout(Duration::from_secs(10), async {
            while !marker.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let waiting = announce_update(&home).unwrap();
            assert!(try_update(&home).unwrap().is_none(), "the started check holds off the update");
            let database = home.join("workflow.sqlite");
            assert!(legacy_landing_active(&database).unwrap(), "old runners expose the check through admission");
            assert!(!farcooler_store::workflow_effects::try_legacy_landing_fence(&database).unwrap());
            std::fs::write(marker.with_extension("release"), b"").unwrap();
            waiting
        }).await.unwrap()
    };
    let (result, waiting) = tokio::join!(runtime.pump(3), announce);
    result.unwrap();
    assert_eq!(outbox(&runtime, StageKind::Push), 1, "the passing check queued a push");
    assert!(command(&runtime, Command::Queue { item: "two".into() }).result.is_ok());
    let first = remote_head(&runtime).await;
    // Let the runtime scan before the waiter next tries the effect lock.
    runtime.pump(4).await.unwrap();
    assert_eq!(remote_head(&runtime).await, first, "a waiting update keeps the next push queued");
    let update_hold = try_update(&home).unwrap().expect("admitted effects have drained");
    drop(waiting);
    let gate = runtime.store.workflow_outbox("w").unwrap().into_iter()
        .find(|entry| entry.effect.kind == EffectKind::Execute(StageKind::Run)).unwrap();
    assert_eq!(gate.dispatch_state, "settled");
    assert!(runtime.store.workflow_events("w").unwrap().iter().any(|event| {
        matches!(&event.command, Command::Observe { effect, outcome: Outcome::Passed(_), .. }
            if effect == &gate.effect.id)
    }), "the started check's passing result was recorded before the update got in");
    runtime.pump(5).await.unwrap();
    assert_eq!(outbox(&runtime, StageKind::Run), 1, "the second landing has not started its check");
    assert_eq!(remote_head(&runtime).await, first, "no push can start during replacement");
    drop(update_hold);
    until(&mut runtime, |state| {
        phase_of(state, "one") == Some(Phase::Done) && phase_of(state, "two") == Some(Phase::Done)
    }).await;
    assert_eq!(outbox(&runtime, StageKind::Run), 2);
    assert_ne!(remote_head(&runtime).await, first);
}

#[tokio::test]
async fn a_person_gate_needs_no_configured_reviewer_and_an_agent_gate_does() {
    let (_dir, runtime) = lander("pass").await;
    assert!(runtime.coding.as_ref().unwrap().reviewer.is_none());
    let person = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1), Gate::Person { principal: "owner".into() }]));
    runtime.coding.as_ref().unwrap().validate_definition(&person).expect("a person decides; nothing runs");
    let agent = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1), Gate::Reviewer { argument: "reviewer".into() }]));
    assert!(runtime.coding.as_ref().unwrap().validate_definition(&agent).is_err(), "no reviewer is configured to run");
}

#[tokio::test]
async fn an_orchestrator_gate_needs_no_configured_reviewer_and_an_engine_agent_gate_needs_a_native_harness() {
    let (_dir, runtime) = lander("pass").await;
    let config = runtime.coding.as_ref().unwrap();
    let orchestrator = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1), Gate::Orchestrator { principal: "orchestrator".into() }]));
    config.validate_definition(&orchestrator).expect("the orchestrator decides; nothing runs");
    let agent = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1), Gate::Agent]));
    assert!(config.validate_definition(&agent).is_err(), "a command harness can't start an agent");
    // A draft's agent gate on that runner is refused, since it has no reviewer to fall back on either.
    assert_eq!(lt::template("ticket-push", config, &["make check".into()], &[Extra::Agent], &lt::Options::default()).unwrap_err(), lt::Error::NoReviewer);
    let drafted = lt::template("ticket-push", config, &["make check".into()], &[Extra::Orchestrator], &lt::Options::default()).unwrap();
    assert!(drafted.definition.stages.iter().any(|s| s.kind == StageKind::Review(Reviewer::Orchestrator("orchestrator".into()))));
}

#[tokio::test]
async fn a_gate_may_run_for_three_hours() {
    let (_dir, runtime) = lander("pass").await;
    let mut config = runtime.coding.clone().unwrap();
    config.checks[1].timeout_ms = 3 * 3_600_000;
    config.validate().expect("the landing job allowed three hours");
    config.checks[1].timeout_ms = 3 * 3_600_000 + 1;
    assert!(config.validate().is_err());
}

async fn config_for_import() -> (tempfile::TempDir, CodingConfig) {
    let (dir, runtime) = lander("pass").await;
    let mut config = runtime.coding.clone().unwrap();
    config.landing_ref = "refs/heads/main".into();
    (dir, config)
}

#[tokio::test]
async fn a_template_draft_takes_path_routes_from_flags() {
    let (_dir, config) = config_for_import().await;
    let options = lt::Options { routes: vec!["site/**=ask".into()], ..Default::default() };
    let bundle = lt::template("ticket-push", &config, &["make check".into()], &[], &options).unwrap();
    let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(adapted) = &bundle.adapter;
    adapted.validate_definition(&bundle.definition).unwrap();
    assert!(bundle.definition.stages.iter().any(|s| s.kind == StageKind::Route));
    for bad in ["site/**", "=ask", "site/**=maybe", "site/**=pull_request", "/site/**=ask"] {
        let options = lt::Options { routes: vec![bad.into()], ..Default::default() };
        assert!(matches!(lt::template("ticket-push", &config, &["x".into()], &[], &options).unwrap_err(), lt::Error::BadRoute(_)), "{bad}");
    }
}

#[tokio::test]
async fn a_route_step_with_rules_nobody_can_read_does_not_pin() {
    let (_dir, runtime) = lander("pass").await;
    let config = runtime.coding.clone().unwrap();
    let mut plan = plan(Template::TicketPush, vec![Gate::Command(1)]);
    plan.paths = Some(templates::PathRoutes { argument: "not rules".into(), approver: None });
    let definition = templates::build(&plan, &Host(&config)).unwrap();
    assert!(config.validate_definition(&definition).is_err());
}

fn routed_definition(runtime: &Runtime, rules: &[(&str, &str)], default: &str, approver: bool) -> Definition {
    let rules = crate::path_routes::PathRules { default: default.into(), rules: rules.iter().map(|(g, r)| (g.to_string(), r.to_string())).collect() };
    let mut p = plan(Template::TicketPush, vec![Gate::Command(1)]);
    p.paths = Some(templates::PathRoutes { argument: rules.argument(), approver: approver.then(|| "owner".into()) });
    let definition = built(runtime, &p);
    runtime.coding.as_ref().unwrap().validate_definition(&definition).unwrap();
    definition
}

#[tokio::test]
async fn a_ticket_whose_paths_earn_push_lands_without_a_person() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = routed_definition(&runtime, &[("site/**", "ask")], "push", true);
    let first = remote_head(&runtime).await;
    // The build writes result-*.txt at the top, which no rule asks about.
    at_join(&mut runtime, "quiet", &definition).await;
    assert!(command(&runtime, Command::Queue { item: "quiet".into() }).result.is_ok());
    until(&mut runtime, |s| phase_of(s, "quiet") == Some(Phase::Done)).await;
    assert_ne!(remote_head(&runtime).await, first);
    assert_eq!(outbox(&runtime, StageKind::Route), 1);
}

#[tokio::test]
async fn a_ticket_whose_paths_earn_ask_waits_for_the_owner_and_pushes_nothing_until_then() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = routed_definition(&runtime, &[("result-*.txt", "ask")], "push", true);
    let first = remote_head(&runtime).await;
    enqueue_item(&mut runtime, "w", "loud", definition.clone());
    until(&mut runtime, |s| phase_of(s, "loud") == Some(Phase::WaitingReview)).await;
    assert_eq!(remote_head(&runtime).await, first, "nothing is pushed while the owner hasn't said");
    assert_eq!(outbox(&runtime, StageKind::Push), 0);
}

/// The target gains `site/other.html` from someone else after the run's base, and the ticket's build takes the
/// target into its branch before it commits. Returns the target's new head.
async fn target_gains_a_path_the_ticket_takes_in(dir: &tempfile::TempDir, runtime: &Runtime) -> String {
    let bare = dir.path().join("private-remote.git");
    let other = dir.path().join("someone-else");
    let git = async |at: &std::path::Path, args: &[&str]| {
        let status = tokio::process::Command::new("/usr/bin/git").current_dir(at)
            .args(["-c", "core.hooksPath=/dev/null", "-c", "maintenance.auto=false", "-c", "gc.auto=0",
                "-c", "user.name=Other", "-c", "user.email=other@localhost"])
            .args(args).status().await.unwrap();
        assert!(status.success(), "{args:?}");
    };
    git(dir.path(), &["clone", "--quiet", "--branch", "main", bare.to_str().unwrap(), other.to_str().unwrap()]).await;
    std::fs::create_dir(other.join("site")).unwrap();
    std::fs::write(other.join("site/other.html"), "another ticket's page\n").unwrap();
    git(&other, &["add", "--", "site/other.html"]).await;
    git(&other, &["commit", "--quiet", "-m", "another ticket lands"]).await;
    git(&other, &["push", "--quiet", "origin", "HEAD:refs/heads/main"]).await;
    let script = dir.path().join("adapter.py");
    let text = std::fs::read_to_string(&script).unwrap();
    let write = "    pathlib.Path(name).write_text('candidate iteration";
    assert!(text.contains(write));
    let take = format!("    subprocess.check_call(['/usr/bin/git', 'fetch', '--quiet', {0:?}, 'main'])\n    subprocess.check_call(['/usr/bin/git', 'merge', '--quiet', '--ff-only', 'FETCH_HEAD'])\n{write}",
        bare.to_str().unwrap());
    std::fs::write(&script, text.replacen(write, &take, 1)).unwrap();
    remote_head(runtime).await
}

/// The paths the route step wrote down as the ticket's.
fn routed_paths(runtime: &Runtime) -> Vec<String> {
    std::fs::read_dir(runtime.root.join("receipts")).unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.to_string_lossy().ends_with(".verb.json"))
        .find_map(|path| {
            let fact: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            serde_json::from_value(fact["detail"]["paths"].clone()).ok()
        })
        .expect("a route fact")
}

#[tokio::test]
async fn a_routed_path_the_target_gained_during_the_run_is_not_the_tickets_and_it_pushes() {
    let (dir, mut runtime) = lander("pass").await;
    let definition = routed_definition(&runtime, &[("site/**", "ask")], "push", true);
    let moved = target_gains_a_path_the_ticket_takes_in(&dir, &runtime).await;
    at_join(&mut runtime, "quiet", &definition).await;
    let paths = routed_paths(&runtime);
    assert!(paths.len() == 1 && paths[0].starts_with("result-"), "{paths:?}");
    assert!(command(&runtime, Command::Queue { item: "quiet".into() }).result.is_ok());
    until(&mut runtime, |s| phase_of(s, "quiet") == Some(Phase::Done)).await;
    assert_ne!(remote_head(&runtime).await, moved);
}

#[tokio::test]
async fn a_ticket_that_touches_a_routed_path_still_asks_after_the_target_moved() {
    let (dir, mut runtime) = lander("pass").await;
    let definition = routed_definition(&runtime, &[("result-*.txt", "ask")], "push", true);
    let moved = target_gains_a_path_the_ticket_takes_in(&dir, &runtime).await;
    enqueue_item(&mut runtime, "w", "loud", definition);
    until(&mut runtime, |s| phase_of(s, "loud") == Some(Phase::WaitingReview)).await;
    let paths = routed_paths(&runtime);
    assert!(paths.len() == 1 && paths[0].starts_with("result-"), "{paths:?}");
    assert_eq!(remote_head(&runtime).await, moved, "nothing is pushed while the owner hasn't said");
    assert_eq!(outbox(&runtime, StageKind::Push), 0);
}

#[tokio::test]
async fn a_route_the_definition_cannot_take_ends_the_run_and_pushes_nothing() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = routed_definition(&runtime, &[("result-*.txt", "pull_request")], "push", false);
    let first = remote_head(&runtime).await;
    enqueue_item(&mut runtime, "w", "odd", definition);
    until(&mut runtime, |s| phase_of(s, "odd") == Some(Phase::Failed)).await;
    assert_eq!(remote_head(&runtime).await, first);
    assert_eq!(outbox(&runtime, StageKind::Push), 0);
}

#[tokio::test]
async fn a_person_gate_can_be_added_by_hand() {
    let (_dir, config) = config_for_import().await;
    let bundle = lt::template("ticket-push", &config, &["scripts/g.sh".into()], &[Extra::Person("owner".into())], &lt::Options::default()).unwrap();
    assert_eq!(bundle.definition.groups["landing"].limit, Some(1));
    assert_eq!(lt::template("shipping", &config, &[], &[], &lt::Options::default()).unwrap_err(), lt::Error::NoSuchTemplate("shipping".into()));
    assert_eq!(lt::template("batched-push", &config, &[], &[], &lt::Options::default()).unwrap_err(), lt::Error::Unsound, "a push needs a command gate");
}

#[tokio::test]
async fn a_bundle_drafted_from_the_runners_adapter_still_publishes_after_a_ticket_has_landed() {
    let (_dir, mut runtime) = lander("pass").await;
    let definition = built(&runtime, &plan(Template::TicketPush, vec![Gate::Command(1)]));
    at_join(&mut runtime, "one", &definition).await;
    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Done)).await;
    // The target has moved on from the base the adapter was set up at.
    let config = runtime.coding.clone().unwrap();
    assert_ne!(remote_head(&runtime).await, config.base);
    let draft = lt::template("batched-push", &config, &["make check".into()], &[], &lt::Options::default()).unwrap();
    let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(drafted) = &draft.adapter;
    drafted.validate_definition(&draft.definition).unwrap();
    super::service_owner::publication_base_current(drafted).await.expect("a moved target does not refuse a draft");
}

#[tokio::test]
async fn a_base_the_target_does_not_contain_still_refuses_a_publication() {
    let (_dir, runtime) = lander("pass").await;
    let mut config = runtime.coding.clone().unwrap();
    let tree = format!("{}^{{tree}}", config.base);
    let unrelated = adapters::git(&runtime.repository(), &["-c", "user.name=Test", "-c", "user.email=test@localhost", "commit-tree", "-m", "unrelated", &tree]).await.unwrap();
    config.base = unrelated;
    assert!(super::service_owner::publication_base_current(&config).await.is_err());
}

#[tokio::test]
async fn redrafting_lists_every_gate_so_none_is_lost_and_the_cap_is_never_reached_by_repeating() {
    let (_dir, runtime) = lander("pass").await;
    let mut config = runtime.coding.clone().unwrap();
    for round in 0..4 {
        let gates = ["a", "b", "c"].map(String::from);
        let bundle = lt::template("batched-push", &config, &gates, &[], &lt::Options::default()).unwrap();
        let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(drafted) = bundle.adapter;
        assert_eq!(drafted.checks.len(), 3, "round {round}");
        assert_eq!(bundle.definition.groups["landing"].steps.iter().filter(|s| s.kind == StageKind::Run).count(), 3, "round {round}");
        config = drafted;
    }
    // Dropping a gate is saying the shorter list.
    let bundle = lt::template("batched-push", &config, &["a".into()], &[], &lt::Options::default()).unwrap();
    let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(drafted) = bundle.adapter;
    assert_eq!(drafted.checks.len(), 1);
}

#[tokio::test]
async fn a_gate_gets_home_and_whatever_environment_the_draft_names() {
    let (_dir, runtime) = lander("pass").await;
    let config = runtime.coding.clone().unwrap();
    let env = ["CARGO_HOME=/opt/cargo".to_string(), "PATH=/opt/bin:/usr/bin".to_string()];
    let bundle = lt::template("ticket-push", &config, &["cargo test".into()], &[], &lt::Options { environment: env.to_vec(), ..Default::default() }).unwrap();
    let farcooler_protocol::workflow_config::AdapterConfiguration::Coding(drafted) = &bundle.adapter;
    let got = &drafted.checks[0].environment;
    assert_eq!(got.get("CARGO_HOME").map(String::as_str), Some("/opt/cargo"));
    assert_eq!(got.get("PATH").map(String::as_str), Some("/opt/bin:/usr/bin"), "a named PATH wins over the default");
    assert!(got.contains_key("HOME"), "HOME is there by default");
    assert!(matches!(lt::template("ticket-push", &config, &["x".into()], &[], &lt::Options { environment: vec!["nonsense".into()], ..Default::default() }).unwrap_err(), lt::Error::BadEnvironment(_)));
}

#[tokio::test]
async fn a_draft_refuses_what_it_cannot_publish_or_what_nobody_can_decide() {
    let (_dir, runtime) = lander("pass").await;
    let config = runtime.coding.clone().unwrap();
    let gates = ["make check".to_string()];
    for who in ["alice", "orchestrator", "member:", "member:Alice Smith", "role:admin", "role:"] {
        assert_eq!(lt::template("ticket-push", &config, &gates, &[Extra::Person(who.into())], &lt::Options::default()).unwrap_err(), lt::Error::NotADecider(who.into()));
    }
    // A member or a role by its shape (ov-1002); whether the member exists is asked when it's drafted or published.
    for who in ["owner", "member:alice", "role:maintainer"] {
        assert!(lt::template("ticket-push", &config, &gates, &[Extra::Person(who.into())], &lt::Options::default()).is_ok(), "{who}");
    }
    // ov-1071: no batch is too large, as a split halves any group; zero is no cap at all.
    let limit = |batch| lt::template("batched-push", &config, &gates, &[], &lt::Options { batch, ..Default::default() }).unwrap().definition.groups["landing"].limit;
    assert_eq!((limit(Some(100)), limit(Some(0)), limit(None)), (Some(100), None, None));
}

/// Pump a routed ticket until its route step is the active effect, then admit it: the state a daemon dies in.
async fn at_admitted_route(runtime: &mut Runtime, item: &str) -> Binding {
    let definition = routed_definition(runtime, &[("site/**", "ask")], "push", true);
    enqueue_item(runtime, "w", item, definition);
    for time in 2..200 {
        runtime.pump(time).await.unwrap();
        let active = runtime.store.workflow_outbox("w").unwrap().into_iter().any(|s| s.active && s.effect.kind == EffectKind::Execute(StageKind::Route));
        if active { return super::coding_tests::admitted(runtime).await; }
    }
    panic!("the route step never became active");
}

#[tokio::test]
async fn a_restart_with_the_route_admitted_reads_the_paths_again_instead_of_sticking() {
    let (_dir, mut runtime) = lander("pass").await;
    at_admitted_route(&mut runtime, "r").await;
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    let state = until(&mut runtime, |s| matches!(phase_of(s, "r"), Some(Phase::WaitingJoin | Phase::Failed | Phase::Uncertain))).await;
    assert_eq!(phase_of(&state, "r"), Some(Phase::WaitingJoin), "the route read again and the ticket moved on");
}

#[tokio::test]
async fn a_route_that_cannot_read_its_diff_fails_the_ticket_where_a_person_can_see_it() {
    let (_dir, mut runtime) = lander("pass").await;
    let binding = at_admitted_route(&mut runtime, "r").await;
    std::fs::write(runtime.tree(&binding).join("stray.txt"), "dirty").unwrap();
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    let state = until(&mut runtime, |s| matches!(phase_of(s, "r"), Some(Phase::WaitingJoin | Phase::Failed | Phase::Uncertain))).await;
    assert_eq!(phase_of(&state, "r"), Some(Phase::Failed), "failed with attempts spent, not stuck uncertain");
}

#[tokio::test]
async fn the_default_gate_path_reaches_cargo_under_the_home_directory() {
    let env = lt::gate_environment(&[]).unwrap();
    let home = env.get("HOME").expect("HOME is set in tests");
    assert!(env["PATH"].split(':').any(|p| p == format!("{home}/.cargo/bin")), "{}", env["PATH"]);
    assert!(env["PATH"].split(':').any(|p| p == "/opt/homebrew/bin"));
}

/// Old waiting trains are upgraded before effects are admitted, including the first scan after restart.
#[tokio::test]
async fn published_unlimited_batch_merges_old_waiters_on_restart_and_lands_once() {
    use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::AdapterConfiguration};
    let (_dir, mut runtime) = lander("pass").await;
    let mut p = plan(Template::BatchedPush, vec![Gate::Command(1)]); p.batch = Some(1);
    let definition = built(&runtime, &p);
    for item in ["a", "b", "c", "d"] { at_join(&mut runtime, item, &definition).await; }
    for item in ["a", "b", "c", "d"] { assert!(command(&runtime, Command::Queue { item: item.into() }).result.is_ok()); }
    let before = runtime.state("w").unwrap().unwrap();
    assert_eq!(before.items.values().filter(|g| g.group_of.is_some() && g.phase == Phase::Blocked).count(), 3);
    p.batch = None;
    let published = built(&runtime, &p);
    let reply = runtime.wire_command("w", "owner", Action::Publish { reason: None,
        mutation: Mutation { id: "unlimited-publication".into(), revision: before.revision, epoch: before.epoch, sequence: 1 },
        expected_pin: None, definition: published.clone(),
        adapter: Some(Box::new(AdapterConfiguration::Coding(runtime.coding.clone().unwrap()))), notifications: None,
    }).unwrap();
    assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    let root = runtime.root.clone(); drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    until(&mut runtime, |s| ["a", "b", "c", "d"].iter().all(|t| phase_of(s, t) == Some(Phase::Done))).await;
    assert_eq!(outbox(&runtime, StageKind::Fold), 2, "one active landing, then one merged landing");
    assert_eq!(outbox(&runtime, StageKind::Run), 2, "one gate per landing");
    assert_eq!(outbox(&runtime, StageKind::AwaitCi), 2, "one CI watch per landing");
    assert_eq!(outbox(&runtime, StageKind::Push), 2);
    let state = runtime.state("w").unwrap().unwrap();
    assert_eq!(state.grouping.as_ref().unwrap().definition, published);
    let mut replay = State::empty("w".into(), 1);
    for event in runtime.events("w").unwrap() { replay = step(&replay, &event).unwrap().state; }
    assert_eq!(state, replay);
}

#[tokio::test]
async fn publishing_without_groups_replaces_the_previous_grouping() {
    use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::AdapterConfiguration};
    let (_dir, mut runtime) = lander("pass").await;
    let batched = built(&runtime, &plan(Template::BatchedPush, vec![Gate::Command(1)]));
    at_join(&mut runtime, "a", &batched).await;
    let state = runtime.state("w").unwrap().unwrap();
    let publish = |id: &str, revision, sequence, expected_pin, definition| Action::Publish { reason: None,
        mutation: Mutation { id: id.into(), revision, epoch: state.epoch, sequence },
        expected_pin, definition,
        adapter: Some(Box::new(AdapterConfiguration::Coding(runtime.coding.clone().unwrap()))), notifications: None,
    };
    let mut ticket = batched.clone();
    ticket.stages.pop(); // Remove the join along with its group.
    ticket.groups.clear();
    let reply = runtime.wire_command("w", "owner", publish("batch", state.revision, 1, None, batched)).unwrap();
    assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    runtime.refresh_groups("w", 100).unwrap();
    let pin = runtime.store.workflow_configuration("w").unwrap().unwrap().pin;
    let state = runtime.state("w").unwrap().unwrap();
    let reply = runtime.wire_command("w", "owner", Action::Publish { reason: None,
        mutation: Mutation { id: "ticket".into(), revision: state.revision, epoch: state.epoch, sequence: 2 },
        expected_pin: Some(pin), definition: ticket.clone(),
        adapter: Some(Box::new(AdapterConfiguration::Coding(runtime.coding.clone().unwrap()))), notifications: None,
    }).unwrap();
    assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    runtime.refresh_groups("w", 101).unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().grouping.unwrap().definition, ticket);
}

#[tokio::test]
async fn a_template_accepts_published_large_and_unlimited_batch_sizes() {
    let (_dir, runtime) = lander("pass").await;
    for batch in [0, 40] {
        let bundle = lt::template("batched-push", runtime.coding.as_ref().unwrap(), &["make check".into()], &[],
            &lt::Options { batch: Some(batch), ..Default::default() }).unwrap();
        assert_eq!(bundle.definition.groups["landing"].limit, if batch == 0 { None } else { Some(batch) });
    }
}

/// Hold A at its gate while B's members finish separate builds, including a publication between
/// arrivals. A waiting ticket's old pin must not open another train under the new batch limit.
#[tokio::test]
async fn staggered_ready_tickets_join_one_waiter_while_an_active_landing_keeps_its_pin() {
    use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::AdapterConfiguration};
    let (_dir, mut runtime) = lander("pass").await;
    let mut p = plan(Template::BatchedPush, vec![Gate::Command(1)]); p.batch = Some(1);
    let mut definition = built(&runtime, &p);
    definition.groups.get_mut("landing").unwrap().steps[2].progression =
        Progression::AwaitApproval { principal: "owner".into() };
    at_join(&mut runtime, "a", &definition).await;
    assert!(command(&runtime, Command::Queue { item: "a".into() }).result.is_ok());
    let state = until(&mut runtime, |s| s.items.values().any(|i| i.phase == Phase::WaitingApproval)).await;
    let active = state.items["a"].grouped_in.clone().unwrap();
    let pinned = state.items[&active].clone();
    at_join(&mut runtime, "b", &definition).await;
    assert!(command(&runtime, Command::Queue { item: "b".into() }).result.is_ok());
    let state = runtime.state("w").unwrap().unwrap();
    let waiting = state.items["b"].grouped_in.clone().unwrap();
    let mut published = definition.clone(); published.groups.get_mut("landing").unwrap().limit = None;
    let reply = runtime.wire_command("w", "owner", Action::Publish { reason: None,
        mutation: Mutation { id: "staggered-publication".into(), revision: state.revision, epoch: state.epoch, sequence: 1 },
        expected_pin: None, definition: published.clone(),
        adapter: Some(Box::new(AdapterConfiguration::Coding(runtime.coding.clone().unwrap()))), notifications: None,
    }).unwrap();
    assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    for (index, item) in ["c", "d"].into_iter().enumerate() {
        at_join(&mut runtime, item, &definition).await;
        assert!(command(&runtime, Command::Queue { item: item.into() }).result.is_ok());
        let state = runtime.state("w").unwrap().unwrap();
        assert_eq!(state.items[item].grouped_in.as_deref(), Some(waiting.as_str()));
        assert_eq!(state.items[&waiting].members.len(), index + 2);
        assert_eq!(state.items.values().filter(|i| i.group_of.is_some() && i.phase == Phase::Blocked).count(), 1);
        assert_eq!(state.items[&active], pinned, "publication leaves the active gate alone");
    }
    for group in [&active, &waiting] {
        let state = until(&mut runtime, |s| phase_of(s, group) == Some(Phase::WaitingApproval)).await;
        let item = &state.items[group];
        let session = runtime.decision_session(&runtime.controller(), "owner").unwrap();
        let sequence = state.source_sequences.get("decision:owner").copied().unwrap_or(0) + 1;
        let receipt = runtime.decide(&session, Request { id: format!("approve-{group}"), workspace: "w".into(),
            expected_revision: state.revision, sequence, command: Command::Approve { item: group.clone(),
                run: item.run.clone(), pin: item.pin.clone(), candidate: item.candidate.clone() } }, 100).unwrap();
        assert!(receipt.result.is_ok(), "{receipt:?}");
    }
    let state = until(&mut runtime, |s| ["a", "b", "c", "d"].iter().all(|t| phase_of(s, t) == Some(Phase::Done))).await;
    for kind in [StageKind::Fold, StageKind::Run, StageKind::AwaitCi, StageKind::Push] {
        assert_eq!(outbox(&runtime, kind.clone()), 2, "one {kind:?} for A, one for all of B");
    }
    let mut replay = State::empty("w".into(), 1);
    for event in runtime.events("w").unwrap() { replay = step(&replay, &event).unwrap().state; }
    assert_eq!(state, replay);
}

#[tokio::test]
async fn an_ungrouped_publication_does_not_create_a_grouping_revision() {
    use farcooler_protocol::{workflow_commands::{Action, Mutation}, workflow_config::AdapterConfiguration};
    let (_dir, runtime) = lander("pass").await;
    let mut definition = runtime.configured_definition().unwrap();
    definition.stages[0].progression = Progression::AwaitApproval { principal: "owner".into() };
    let adapter = Some(AdapterConfiguration::Coding(runtime.coding.clone().unwrap()));
    let pin = farcooler_store::workflow_publication::configuration_pin(&definition, adapter.as_ref());
    let mutation = |id: &str| Mutation { id: id.into(), revision: 0, epoch: 1, sequence: 1 };
    let reply = runtime.wire_command("w", "owner", Action::Publish { reason: None, mutation: mutation("p"),
        expected_pin: None, definition, adapter: adapter.map(Box::new), notifications: None }).unwrap();
    assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    let reply = runtime.wire_command("w", "owner", Action::Enqueue { mutation: mutation("e"),
        item: "manual".into(), pin }).unwrap();
    assert!(reply.pointer("/receipt/result/Ok").is_some(), "{reply}");
    let before = runtime.state("w").unwrap().unwrap();
    assert!(before.grouping.is_none());
    runtime.refresh_groups("w", 10).unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap(), before);
}

/// The standalone runner is a launchd job outside the login session, with no `SSH_AUTH_SOCK` of its own. Its git over
/// ssh signs in with the session's agent all the same, as the app's runner did (ov-1633).
#[tokio::test]
async fn ov_1633_a_runner_without_an_agent_of_its_own_signs_in_with_the_sessions() {
    let (_dir, runtime) = lander("pass").await;
    let url = "ssh://git@example.invalid/repo.git";
    crate::session_agent::fake_for_test(None, Some("/private/session/agent.sock"));
    let (_, environment) = runtime.exec.landing_environment(url).await.unwrap();
    assert_eq!(environment.get("SSH_AUTH_SOCK").map(String::as_str), Some("/private/session/agent.sock"),
        "the push would sign in without the session's keys");
    // A runner started with an agent keeps its own, and one with neither signs in with none.
    crate::session_agent::fake_for_test(Some("/private/own.sock"), Some("/private/session/agent.sock"));
    let (_, environment) = runtime.exec.landing_environment(url).await.unwrap();
    assert_eq!(environment.get("SSH_AUTH_SOCK").map(String::as_str), Some("/private/own.sock"));
    crate::session_agent::fake_for_test(None, None);
    let (_, environment) = runtime.exec.landing_environment(url).await.unwrap();
    assert_eq!(environment.get("SSH_AUTH_SOCK"), None, "no session, no agent");
}
