//! Replay the Nov 16 failure while a successor is still in its landing check.
use std::time::Duration;
use farcooler_workflow::{Command, EffectKind, Phase, StageKind, State};
use super::adapters;
use super::scripted_adapter::{ci_order, ci_receipt, step, Adapter};
use super::coding_verbs_tests::{lander, batched_push, at_join, command, until, phase_of, outbox, remote_head};

const FIXTURE: &str = include_str!("../../../../../test/fixtures/landing/nov16-group2924.json");
const PREVIOUS: [&str; 2] = ["ov-1266", "ov-1210"];
const GATED: [&str; 3] = ["ov-1199", "ov-1267", "ov-1277"];

#[tokio::test]
async fn a_real_red_holds_a_gated_group_and_the_marked_fix_passes_it() {
    let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
    let names = |key: &str| -> Vec<String> { fixture[key]["members"].as_array().unwrap().iter().map(|m| m.as_str().unwrap().to_owned()).collect() };
    assert_eq!((names("previous"), names("gated")), (PREVIOUS.map(String::from).to_vec(), GATED.map(String::from).to_vec()));
    let old = &fixture["old_engine"][0];
    assert_eq!((old["step"].as_str(), old["label"].as_str(), &old["back_edges"]["push"]), (Some("push"), Some("base_moved"), &1.into()),
        "the fixture records what the old engine did");
    // Group 2895's CI as the provider reported it: still running while 2924 gates, then the red conclusion.
    let polls = fixture["previous"]["ci_polls"].as_array().unwrap();
    let (running, red) = (&polls[polls.len() - 2]["run"], &polls[polls.len() - 1]["run"]);
    assert_eq!((running["status"].as_str(), red["conclusion"].as_str()), (Some("in_progress"), Some("failure")));

    let (dir, mut runtime) = lander("pass").await;
    std::fs::write(dir.path().join("running.json"), running.to_string()).unwrap();
    std::fs::write(dir.path().join("red.json"), red.to_string()).unwrap();
    let adapter = Adapter::of(dir.path());
    // 2895's pushed candidate (the second one CI sees) answers from the fixture; every other candidate's CI passes.
    let control = dir.path().to_owned();
    adapter.before("ci", step(move |call| {
        let order = ci_order(&call, &control);
        let candidate = call.var("FARCOOLER_CANDIDATE").unwrap();
        let file = if control.join("release-ci").exists() { "red.json" } else { "running.json" };
        let run = std::fs::read_to_string(control.join(file)).unwrap();
        async move {
            if order.get(1) != Some(&candidate) { return None; }
            let mut run: serde_json::Value = serde_json::from_str(&run).unwrap();
            let link = format!("fixture://ci/{}", run["id"]);
            run.as_object_mut().unwrap().extend([("name".into(), "configured-check".into()),
                ("head_sha".into(), candidate.into()), ("html_url".into(), link.into())]);
            ci_receipt(&call, run, serde_json::Value::Null);
            Some(0)
        }
    }));
    // The third gate says it is held, and waits for `release-gate`.
    let control = dir.path().to_owned();
    adapter.before("gate", step(move |_| {
        let control = control.clone();
        async move {
            let count = control.join("gate-count");
            let n = std::fs::read_to_string(&count).map_or(1, |n| n.trim().parse::<u32>().unwrap() + 1);
            std::fs::write(&count, n.to_string()).unwrap();
            if n != 3 { return None; }
            std::fs::write(control.join("gate-held"), "").unwrap();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
            while !control.join("release-gate").exists() {
                if tokio::time::Instant::now() >= deadline { return Some(5); }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            None
        }
    }));
    let definition = batched_push(&runtime, "green", 30_000);
    // A group leaves as soon as the landing is free, so a landing ahead of 2895 holds it while 2895's two members
    // queue into one group, and 2895 holds it while 2924's three do.
    for item in ["ahead", "fix"].iter().chain(&PREVIOUS).chain(&GATED) { at_join(&mut runtime, item, &definition).await; }
    for item in ["ahead"].into_iter().chain(PREVIOUS) { command(&runtime, Command::Queue { item: item.into() }); }
    let state = runtime.state("w").unwrap().unwrap();
    let previous = state.items[PREVIOUS[0]].grouped_in.clone().unwrap();
    assert_eq!(state.items[PREVIOUS[1]].grouped_in.as_ref(), Some(&previous), "2895's two members share one group");
    let holding = |s: &State| s.items.get(&previous).is_some_and(|g| g.group_of.is_some()
        && matches!(g.definition.stages[g.stage].kind, StageKind::Fold | StageKind::Run));
    until(&mut runtime, holding).await;
    for item in GATED { command(&runtime, Command::Queue { item: item.into() }); }
    let state = runtime.state("w").unwrap().unwrap();
    let gated = state.items[GATED[0]].grouped_in.clone().unwrap();
    assert!(GATED.iter().all(|m| state.items[*m].grouped_in.as_ref() == Some(&gated)) && gated != previous, "2924 is one group of three");

    let store = runtime.store.clone();
    let control = dir.path().to_owned();
    let observer = tokio::spawn(async move {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        while !control.join("gate-held").exists() {
            assert!(tokio::time::Instant::now() < deadline, "the second group entered its gate");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        std::fs::write(control.join("release-ci"), "red").unwrap();
        while phase_of(&store.workflow_state("w").unwrap().unwrap(), PREVIOUS[0]) != Some(Phase::Failed) {
            assert!(tokio::time::Instant::now() < deadline, "the first CI settled red");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        std::fs::write(control.join("release-gate"), "go").unwrap();
    });
    runtime.continuous = true;
    let state = until(&mut runtime, |s| s.items.get(&gated).is_some_and(|g| g.landing_hold().is_some())).await;
    observer.await.unwrap();
    assert_eq!(state.items[&gated].definition.stages[state.items[&gated].stage].kind, StageKind::Push);
    let broken = remote_head(&runtime).await;
    assert_eq!(state.items[&previous].pushed.as_deref(), Some(broken.as_str()));
    assert_eq!(state.items[&previous].handed, PREVIOUS);
    assert!(PREVIOUS.iter().all(|m| phase_of(&state, m) == Some(Phase::Failed)));
    assert!(GATED.iter().all(|m| phase_of(&state, m) == Some(Phase::Joined)));

    let plan_state: State = serde_json::from_value(runtime.read_plan_get("w").unwrap()["state"].clone()).unwrap();
    use farcooler_client::workflow_presentation::{Capabilities, Style, project};
    let plan = project(&plan_state, &Capabilities { workspace: "w".into(), epoch: plan_state.epoch,
        inspect: true, controller: true, decision_principal: None }, Style::Material).unwrap();
    let group = plan.landing_groups.iter().find(|g| g.id == gated).unwrap();
    assert!(group.step.contains(&format!("Main CI is red at {}", &broken[..12])), "{}", group.step);
    assert!(group.step.contains("marked red-main fix"));
    assert_eq!(plan.landing_groups.iter().find(|g| g.id == previous).unwrap().members, PREVIOUS);

    assert!(super::coding_verbs_tests::set_red_main_fix(&runtime, "fix", true));
    assert!(command(&runtime, Command::Queue { item: "fix".into() }).result.is_ok());
    let state = until(&mut runtime, |s| GATED.iter().all(|m| phase_of(s, m) == Some(Phase::Done))).await;
    assert_eq!(phase_of(&state, "fix"), Some(Phase::Done));
    assert!(state.red_main_fix.is_none());
    let fix_sha = super::coding_verbs_tests::candidate_of(&state, "fix").unwrap();
    let remote = &runtime.coding.as_ref().unwrap().landing.as_ref().unwrap().repository;
    let latest = remote_head(&runtime).await;
    assert_ne!(latest, fix_sha);
    adapters::git(remote, &["merge-base", "--is-ancestor", fix_sha, &latest]).await.unwrap();
    let gates = runtime.store.workflow_outbox("w").unwrap().into_iter().filter(|s|
        s.effect.item == gated && s.effect.kind == EffectKind::Execute(StageKind::Run)).count();
    assert_eq!(gates, 2, "the fix moved main, so the held group rechecked on the new base");
    assert_eq!(outbox(&runtime, StageKind::Build), 2 + PREVIOUS.len() + GATED.len());
}

/// Dec 3, group 10294: its CI run failed on attempts 1 to 4 (a job that never got a runner) and passed on
/// attempt 5, and the next group still waited for a green run (ov-1618).
#[tokio::test]
async fn a_later_attempt_of_the_red_run_turning_green_releases_the_held_group() {
    let (dir, mut runtime) = lander("pass").await;
    // The first candidate pushed answers with the attempt and conclusion in `attempt`, and notes each look.
    let control = dir.path().to_owned();
    Adapter::of(dir.path()).before("ci", step(move |call| {
        let candidate = call.var("FARCOOLER_CANDIDATE").unwrap();
        if ci_order(&call, &control).first() != Some(&candidate) { return std::future::ready(None); }
        let text = std::fs::read_to_string(control.join("attempt")).unwrap();
        let (attempt, conclusion) = text.split_once(' ').unwrap();
        use std::io::Write;
        writeln!(std::fs::OpenOptions::new().append(true).create(true).open(control.join("looks")).unwrap(), "{attempt}").unwrap();
        ci_receipt(&call, serde_json::json!({"id": 73, "run_attempt": attempt.parse::<u32>().unwrap(), "name": "configured-check",
            "head_sha": candidate, "status": "completed", "conclusion": conclusion.trim(), "html_url": "fixture://ci/73",
            "created_at": "2026-01-01T00:00:00Z", "event": "push"}), serde_json::Value::Null);
        std::future::ready(Some(0))
    }));
    std::fs::write(dir.path().join("attempt"), "1 failure").unwrap();
    let definition = batched_push(&runtime, "any", 30_000);
    for item in ["broke", "waiting"] { at_join(&mut runtime, item, &definition).await; }
    assert!(command(&runtime, Command::Queue { item: "broke".into() }).result.is_ok());
    let state = until(&mut runtime, |s| phase_of(s, "broke") == Some(Phase::Failed)).await;
    let broken = remote_head(&runtime).await;
    let red = state.items.iter().find(|(_, i)| i.pushed.as_deref() == Some(broken.as_str()) && i.group_of.is_some())
        .map(|(id, _)| id.clone()).unwrap();
    assert!(command(&runtime, Command::Queue { item: "waiting".into() }).result.is_ok());
    until(&mut runtime, |s| s.items.values().any(|g| g.landing_hold().is_some())).await;

    // Another failed attempt changes nothing, and looking again and again keeps no receipts.
    std::fs::write(dir.path().join("attempt"), "3 failure").unwrap();
    let receipts = runtime.root.join("receipts");
    let kept = || std::fs::read_dir(&receipts).unwrap().count();
    for time in 200..205 { runtime.pump(time).await.unwrap(); }
    let before = kept();
    for time in 205..210 { runtime.pump(time).await.unwrap(); }
    assert_eq!(kept(), before);
    let state = runtime.state("w").unwrap().unwrap();
    assert!(state.items.values().any(|g| g.landing_hold().is_some()), "still red on attempt 3");
    assert!(std::fs::read_to_string(dir.path().join("looks")).unwrap().lines().any(|a| a == "3"), "the engine looked again");
    assert_eq!(remote_head(&runtime).await, broken);

    std::fs::write(dir.path().join("attempt"), "5 success").unwrap();
    let state = until(&mut runtime, |s| phase_of(s, "waiting") == Some(Phase::Done)).await;
    assert!(state.red_main_fix.is_none(), "nobody marked a fix");
    assert_ne!(remote_head(&runtime).await, broken);
    assert!(matches!(state.items[&red].landing_ci, Some(farcooler_workflow::LandingCi::Green { .. })));
    assert!(runtime.store.workflow_landing_holds().unwrap().is_empty());
}
