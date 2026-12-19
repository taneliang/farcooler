//! A waiting step starts within a minute, and anything holding it is named (ov-1592).
//!
//! The runner owns this: no Mac app is connected to these runtimes, and the clock is the one each sweep is handed.
use super::{Effect, Runtime, Running, places};
use std::time::Duration;
use super::coding_tests::configured;
use super::concurrency_tests::{enqueue_item, hold_builds, watch};

async fn launch(runtime: &mut Runtime, now_ms: i64) -> Vec<Running> {
    let (mut running, mut futures, mut count) = (Vec::new(), Vec::new(), 0);
    runtime.launch_ready(&["w".into()], now_ms, &mut running, &mut futures, &mut count).await.unwrap();
    running
}

fn effect_of(runtime: &Runtime, item: &str) -> Effect {
    runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.active && s.effect.item == item).unwrap().effect
}

#[tokio::test]
async fn a_waiting_step_with_a_free_slot_starts_within_sixty_seconds_with_no_app() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition);
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].stage, 0, "the first step has not run yet");
    // The service scans once a second. Nothing here connects an app, and no place is held.
    let mut started_at = None;
    for second in 1..=60 {
        runtime.pump(second * 1000).await.unwrap();
        if runtime.state("w").unwrap().unwrap().items["one"].stage > 0 { started_at = Some(second); break; }
    }
    assert!(started_at.is_some_and(|second| second <= 60), "the step started within sixty seconds: {started_at:?}");
}

#[tokio::test]
async fn a_full_pool_is_named_with_how_long_the_step_has_waited() {
    let (dir, mut runtime) = configured(false, "pass").await;
    let (hold, go) = hold_builds(dir.path());
    runtime.set_effect_cap(1);
    let definition = runtime.configured_definition().unwrap();
    for item in ["one", "two"] { enqueue_item(&mut runtime, "w", item, definition.clone()); }
    runtime.pump(2).await.unwrap();
    std::fs::write(&hold, "x").unwrap();
    let places = runtime.places.clone();
    let watcher = watch(&runtime, go, move |_| {
        let view = places.lock().unwrap().view("w");
        let rows = view["waiting"].as_array().unwrap();
        rows.len() == 1 && rows[0]["free_place"] == false && rows[0]["since_ms"].as_i64().is_some()
            && rows[0]["hold"] == "Every agent place is in use (1 of 1)."
    });
    runtime.pump(3).await.unwrap();
    assert!(watcher.await.unwrap(), "workflow get names the full pool while a step waits for it");
}

#[tokio::test]
async fn a_paced_restart_is_named_and_the_plan_says_the_same() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    for item in ["one", "two"] { enqueue_item(&mut runtime, "w", item, definition.clone()); }
    runtime.retain_interrupted_runs().unwrap();
    // One interrupted run has started, so the other waits its turn although every place is free.
    let first = effect_of(&runtime, "one");
    runtime.restart_pacing.started("w", &first, 1);
    let running = launch(&mut runtime, 10_000).await;
    assert!(running.iter().all(|job| job.effect.item != "two"), "the paced run did not start");
    let read = runtime.read_get("w").unwrap();
    assert_eq!(read["places"]["held"]["two"]["why"], places::PACED_RESTART, "{read}");
    assert!(read["places"]["held"]["two"]["since_ms"].as_i64().is_some());
    let row = read["places"]["waiting"].as_array().unwrap().iter().find(|row| row["item"] == "two").unwrap().clone();
    assert_eq!((row["free_place"].clone(), row["hold"].clone()), (true.into(), places::PACED_RESTART.into()), "{read}");
    assert_eq!(read["state"]["items"]["two"]["execution"]["text"], places::PACED_RESTART);
    let plan = runtime.read_plan_get("w").unwrap();
    assert_eq!(plan["state"]["items"]["two"]["execution"]["text"], places::PACED_RESTART, "{plan}");
}

#[tokio::test]
async fn a_busy_worktree_is_named() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition);
    let effect = effect_of(&runtime, "one");
    let lock = runtime.tree_lock(&runtime.effect_tree("w", &effect));
    let _cleanup = lock.write().await;
    let running = launch(&mut runtime, 10_000).await;
    assert!(running.is_empty(), "a step cannot start in a worktree that is in use");
    let read = runtime.read_get("w").unwrap();
    assert_eq!(read["places"]["held"]["one"]["why"], places::TREE_BUSY, "{read}");
    assert_eq!(read["state"]["items"]["one"]["execution"]["text"], places::TREE_BUSY);
    assert_eq!(runtime.read_plan_get("w").unwrap()["state"]["items"]["one"]["execution"]["text"], places::TREE_BUSY);
}

#[tokio::test]
async fn a_hold_is_still_named_after_the_sweep_ends_with_nothing_running() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    for item in ["one", "two"] { enqueue_item(&mut runtime, "w", item, definition.clone()); }
    runtime.retain_interrupted_runs().unwrap();
    let first = effect_of(&runtime, "one");
    runtime.restart_pacing.started("w", &first, 1);
    // A whole sweep: it ends with nothing running, as an idle runner's does.
    runtime.pump(10_000).await.unwrap();
    let read = runtime.read_get("w").unwrap();
    assert_eq!(read["places"]["held"]["two"]["why"], places::PACED_RESTART, "{read}");
    assert_eq!(read["state"]["items"]["two"]["execution"]["text"], places::PACED_RESTART, "{read}");
    assert_eq!(runtime.read_plan_get("w").unwrap()["state"]["items"]["two"]["execution"]["text"], places::PACED_RESTART);
    let row = read["places"]["waiting"].as_array().unwrap().iter().find(|row| row["item"] == "two").unwrap_or_else(|| panic!("the held step has a waiting row: {read}"));
    assert_eq!(row["hold"], places::PACED_RESTART, "{read}");
}

#[tokio::test]
async fn a_landing_step_held_by_the_landing_lock_is_named() {
    let (_dir, mut runtime) = configured(false, "fast-checks").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition);
    // A step of a landing group takes the landing lock to start; its earlier stages do not.
    let mut state = runtime.state("w").unwrap().unwrap();
    let item = state.items.get_mut("one").unwrap();
    item.group_of = Some(farcooler_workflow::GroupOf { name: "main".into(), pin: item.pin.clone() });
    runtime.store.workflow_state_for_tests(&state).unwrap();
    // A runner update holds the landing lock, so the run goes as far as its first landing step and waits there.
    let _update = crate::landing_update::try_update(&runtime.root.clone()).unwrap().expect("the lock is free");
    for second in 1..=60 { runtime.pump(second * 1000).await.unwrap(); }
    let read = runtime.read_get("w").unwrap();
    assert_eq!(read["places"]["held"]["one"]["why"], places::LANDING_BUSY, "{read}");
    assert_eq!(read["state"]["items"]["one"]["execution"]["text"], places::LANDING_BUSY, "{read}");
    assert_eq!(runtime.read_plan_get("w").unwrap()["state"]["items"]["one"]["execution"]["text"], places::LANDING_BUSY);
    let row = read["places"]["waiting"].as_array().unwrap().iter().find(|row| row["item"] == "one").unwrap_or_else(|| panic!("the held step has a waiting row: {read}"));
    assert_eq!(row["hold"], places::LANDING_BUSY, "{read}");
}

/// What starts a waiting step when nothing else happens is the runner's own idle scan: no app, no message, no
/// finished step. A hold lifts silently (the landing lock is released) and only that scan can notice.
#[tokio::test]
async fn an_idle_runner_starts_a_step_whose_hold_lifted_within_five_seconds() {
    let (_dir, mut runtime) = configured(false, "fast-checks").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition);
    let mut state = runtime.state("w").unwrap().unwrap();
    let item = state.items.get_mut("one").unwrap();
    item.group_of = Some(farcooler_workflow::GroupOf { name: "main".into(), pin: item.pin.clone() });
    runtime.store.workflow_state_for_tests(&state).unwrap();
    let first = crate::landing_update::try_update(&runtime.root.clone()).unwrap().expect("the lock is free");
    for second in 1..=60 { runtime.pump(second * 1000).await.unwrap(); }
    let held = runtime.read_get("w").unwrap();
    assert_eq!(held["places"]["held"]["one"]["why"], places::LANDING_BUSY, "{held}");
    let places = runtime.places.clone();
    let shown = places.clone();
    let places_view = move || shown.lock().unwrap().view("w");
    let held = move || places.lock().unwrap().view("w")["held"].get("one").is_some_and(|hold| hold["why"] == places::LANDING_BUSY);
    assert!(held(), "the step is held before the runner runs by itself");
    // From here the runner runs by itself, as the service does, and is sent nothing. The service looks for the
    // landing lock one folder above its root, so a runner update holds that one now.
    drop(first);
    let home = runtime.root.parent().unwrap().to_path_buf();
    let update = crate::landing_update::try_update(&home).unwrap().expect("the lock is free");
    runtime.exec.service_mode = true;
    let (stop, shutdown) = tokio::sync::watch::channel(false);
    let runner = tokio::spawn(async move { let result = runtime.run(shutdown).await; (runtime, result) });
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(held(), "the lock is still held, so the step has not started: {:?}", places_view());
    drop(update);
    let lifted = tokio::time::Instant::now();
    let mut started = false;
    while lifted.elapsed() < Duration::from_secs(5) {
        if !held() { started = true; break; }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    eprintln!("hold lifted after {:?}", lifted.elapsed());
    stop.send(true).unwrap();
    let (_runtime, result) = runner.await.unwrap();
    result.unwrap();
    assert!(started, "the idle runner started the step within five seconds of the hold lifting (the idle scan is one second; the other wakes are over ten)");
}

#[tokio::test]
async fn a_held_step_reads_the_same_on_every_page_while_time_moves() {
    // A paged `workflow get` re-reads the whole reply per page and compares digests, so the places view
    // must not carry a read-time clock.
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    for item in ["one", "two"] { enqueue_item(&mut runtime, "w", item, definition.clone()); }
    runtime.retain_interrupted_runs().unwrap();
    let first = effect_of(&runtime, "one");
    runtime.restart_pacing.started("w", &first, 1);
    launch(&mut runtime, 10_000).await;
    let before = runtime.read_get("w").unwrap();
    assert!(before["places"]["held"]["two"]["since_ms"].as_i64().is_some(), "{before}");
    std::thread::sleep(Duration::from_millis(30));
    let after = runtime.read_get("w").unwrap();
    assert_eq!(before["places"], after["places"], "the places view is the same on every page");
}
