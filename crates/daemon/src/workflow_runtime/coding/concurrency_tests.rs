//! Two items in one repository run at once, under a cap (ov-952).
use super::*;
use super::coding_tests::configured;
use super::scripted_adapter::{step, Adapter};

pub(in crate::workflow_runtime) fn enqueue_item(runtime: &mut Runtime, workspace: &str, item: &str, definition: Definition) {
    let controller = runtime.controller();
    let state = runtime.state(workspace).unwrap();
    let revision = state.as_ref().map_or(0, |s| s.revision);
    let sequence = state.and_then(|s| s.source_sequences.get("controller").copied()).unwrap_or(0) + 1;
    let request = Request { id: format!("enqueue-{item}"), workspace: workspace.into(), expected_revision: revision,
        sequence, command: Command::Enqueue { item: item.into(), definition, policy_pin: "policy/v1".into(),
            resource: Exec::item_resource(workspace, item), dependencies: BTreeSet::new(), initial_candidate: None } };
    assert!(runtime.submit_now(&controller, request, 1).unwrap().result.is_ok());
}

/// The build stage of each item waits until both builds have started,
/// so it can only pass when the two builds really overlap.
async fn barrier(mode: &str, wait_seconds: u64) -> (tempfile::TempDir, Runtime) {
    let (dir, runtime) = configured(false, mode).await;
    let barrier = dir.path().join("barrier");
    Adapter::of(dir.path()).before("build", step(move |call| {
        let barrier = barrier.clone();
        async move {
            std::fs::create_dir_all(&barrier).unwrap();
            std::fs::write(barrier.join(call.var("FARCOOLER_WORKFLOW_RUN").unwrap()), "x").unwrap();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(wait_seconds);
            while std::fs::read_dir(&barrier).unwrap().count() < 2 {
                if tokio::time::Instant::now() > deadline { return Some(9); }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            None
        }
    }));
    (dir, runtime)
}

#[tokio::test]
async fn workflow_two_items_in_one_repository_build_at_once() {
    let (_dir, mut runtime) = barrier("barrier", 4).await;
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition.clone());
    enqueue_item(&mut runtime, "w", "two", definition);
    let state = runtime.state("w").unwrap().unwrap();
    assert!(state.items.values().all(|i| i.phase == Phase::Running), "both start at once: {state:?}");
    assert_ne!(state.items["one"].resource, state.items["two"].resource, "each item holds its own resource");
    for time in 2..4 { runtime.pump(time).await.unwrap(); }
    let state = runtime.state("w").unwrap().unwrap();
    for id in ["one", "two"] {
        assert_eq!(state.items[id].stage, 2, "{id} passed its build only if both builds overlapped: {state:?}");
        assert!(state.items[id].candidate.is_some());
    }
    assert_ne!(state.items["one"].candidate, state.items["two"].candidate);
}

#[tokio::test]
async fn workflow_effect_cap_holds_builds_back() {
    let (_dir, mut runtime) = barrier("barrier", 4).await;
    runtime.set_effect_cap(1);
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition.clone());
    enqueue_item(&mut runtime, "w", "two", definition);
    runtime.pump(2).await.unwrap();
    // With a cap of one the first build can never see the second, so it fails its wait.
    runtime.pump(3).await.unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    assert!(state.items.values().any(|i| i.stage < 2), "a cap of one must serialize the builds: {state:?}");
}

/// Tonight's shape: four occupied slots and three additional runs, observed through workflow.get.
/// Poll real adapter futures: merely admitting them must still say Starting.
#[tokio::test]
async fn workflow_execution_phases_follow_claims_and_slots() {
    use std::future::Future;
    let (_dir, mut runtime) = configured(false, "pass").await;
    runtime.set_effect_cap(4);
    // These first effects provision trees, so their capacity belongs to the work pool.
    runtime.places().work = 4;
    let definition = runtime.configured_definition().unwrap();
    for n in 0..7 { enqueue_item(&mut runtime, "w", &format!("item-{n}"), definition.clone()); }
    let read = |runtime: &Runtime| runtime.wire_command("w", "owner",
        farcooler_protocol::workflow_commands::Action::Get).unwrap();
    assert!(read(&runtime)["state"]["items"].as_object().unwrap().values().all(|i| i["phase"] == "WaitingSlot"));
    let mut running = Vec::new();
    let mut futures = Vec::new();
    let mut count = 0;
    runtime.launch_ready(&["w".into()], 2, &mut running, &mut futures, &mut count).await.unwrap();
    let first = read(&runtime);
    let items = first["state"]["items"].as_object().unwrap();
    assert_eq!(items.values().filter(|i| i["phase"] == "Starting").count(), 4);
    let queued: Vec<_> = items.values().filter(|i| i["phase"] == "WaitingSlot").collect();
    assert_eq!(queued.len(), 3);
    for (n, item) in queued.iter().enumerate() {
        assert_eq!(item["execution"]["position"], n + 1);
        assert_eq!(item["execution"]["holders"].as_array().unwrap().len(), 4);
    }
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(Box::pin(next_finished(&mut futures)).as_mut().poll(&mut context).is_pending());
    assert_eq!(read(&runtime)["state"]["items"].as_object().unwrap().values().filter(|i| i["phase"] == "Running").count(), 4);
    // Keep follow-on builds in their own pool queued while this loop drains provisions.
    runtime.places().agent = 0;
    // Each freed work place takes the next queued provision, in the reported order.
    for n in 4..7 {
        let (index, outcome) = next_finished(&mut futures).await;
        let job = running.remove(index);
        futures.remove(index);
        runtime.activities.lock().unwrap().remove(&(job.workspace.clone(), job.effect.id.clone()));
        runtime.observe("w", &job.effect, outcome.unwrap(), false, 3).unwrap();
        runtime.launch_ready(&["w".into()], 3, &mut running, &mut futures, &mut count).await.unwrap();
        assert_eq!(read(&runtime)["state"]["items"][format!("item-{n}")]["phase"], "Starting");
        // Start the newly admitted session while retaining all unfinished futures.
        let mut context = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(futures.last_mut().unwrap().as_mut().unwrap().as_mut().poll(&mut context).is_pending());
        assert_eq!(read(&runtime)["state"]["items"][format!("item-{n}")]["phase"], "Running");
    }
    // Drain every admitted adapter; the test must not leave processes behind.
    while !running.is_empty() {
        let (index, _) = next_finished(&mut futures).await;
        running.remove(index); futures.remove(index);
    }
}

#[tokio::test]
async fn workflow_work_enqueued_during_a_sweep_starts_without_waiting() {
    let (dir, mut runtime) = barrier("sweep-barrier", 20).await;
    runtime.continuous = true;
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition.clone());
    // Item two arrives while item one's build is running. Its build only passes if it starts
    // while one is still running, rather than after one's build ends.
    let started = dir.path().join("barrier");
    let controller = runtime.controller();
    let handle = runtime.command_handle(&controller).unwrap();
    let late = tokio::spawn(tokio::time::timeout(Duration::from_secs(40), async move {
        assert!(wait_until_async!(tokio::time::Instant::now() + Duration::from_secs(30),
            Duration::from_millis(10), async || { started.is_dir() }), "item one never reached the build barrier");
        let state = handle.state("w").await.unwrap().unwrap();
        let sequence = state.source_sequences.get("controller").copied().unwrap_or(0) + 1;
        let request = Request { id: "enqueue-two".into(), workspace: "w".into(), expected_revision: state.revision, sequence,
            command: Command::Enqueue { item: "two".into(), definition, policy_pin: "policy/v1".into(),
                resource: Exec::item_resource("w", "two"), dependencies: BTreeSet::new(), initial_candidate: None } };
        handle.submit(&controller, request, 1).await.unwrap()
    }));
    runtime.pump(2).await.unwrap();
    late.await.unwrap().expect("enqueue reply before the deadline").result.expect("enqueue during the sweep");
    let state = runtime.state("w").unwrap().unwrap();
    for id in ["one", "two"] {
        // One build can finish and be archived while the other is still advancing.
        let candidate = state.items.get(id).and_then(|item| item.candidate.as_ref())
            .or_else(|| state.archive.get(id).and_then(|item| item.candidate.as_ref()));
        assert!(candidate.is_some(), "{id} must overlap the other build: {state:?}");
    }
}

#[tokio::test]
async fn workflow_a_failed_write_ends_siblings_before_the_sweep_returns() {
    let (_dir, mut runtime) = barrier("barrier", 4).await;
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition.clone());
    enqueue_item(&mut runtime, "w", "two", definition);
    runtime.fail_observe.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(runtime.pump(2).await.is_err());
    assert_eq!(runtime.drained, 1, "the sibling effect must be stopped and joined, not dropped");
}

#[tokio::test]
async fn workflow_a_later_landing_on_top_does_not_strand_an_earlier_item_in_ci() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue_item(&mut runtime, "w", "one", definition);
    // Step until the item has landed and CI is its next stage.
    let mut time = 2;
    while runtime.state("w").unwrap().unwrap().items["one"].stage < 5 {
        runtime.pump(time).await.unwrap(); time += 1;
        assert!(time < 30, "item never reached CI");
    }
    // Another item lands on top of it, a clean fast-forward.
    let repo = runtime.repository();
    let candidate = adapters::git(&repo, &["rev-parse", "refs/heads/workflow-target"]).await.unwrap();
    let on_top = adapters::git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "commit-tree",
        &format!("{candidate}^{{tree}}"), "-p", &candidate, "-m", "later"]).await.unwrap();
    adapters::git(&repo, &["update-ref", "refs/heads/workflow-target", &on_top]).await.unwrap();
    assert!(wait_until_async!(tokio::time::Instant::now() + Duration::from_secs(60),
        Duration::from_millis(10), async || {
            runtime.pump(time).await.unwrap(); time += 1;
            runtime.state("w").unwrap().unwrap().items["one"].phase == Phase::Done
        }), "item never completed CI");
    let state = runtime.state("w").unwrap().unwrap();
    assert_eq!(state.items["one"].phase, Phase::Done, "{state:?}");
}

/// Makes every build wait, while a `hold` file sits in the test directory, until a `go` file appears beside it. A
/// build that waits seventy seconds fails. Returns the two paths (ov-1198).
pub(in crate::workflow_runtime) fn hold_builds(dir: &Path) -> (PathBuf, PathBuf) {
    let (hold, go) = (dir.join("hold"), dir.join("go"));
    let (held, released) = (hold.clone(), go.clone());
    Adapter::of(dir).before("build", step(move |_| {
        let (hold, go) = (held.clone(), released.clone());
        async move {
            if !hold.exists() { return None; }
            let deadline = tokio::time::Instant::now() + Duration::from_secs(70);
            while !go.exists() {
                if tokio::time::Instant::now() > deadline { return Some(9); }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            None
        }
    }));
    (hold, go)
}

/// Asks the sweeping runtime for `w` through its inbox until `what` holds, for up to sixty seconds, then writes `go`
/// so held builds end. Answers whether `what` held while they were held.
pub(in crate::workflow_runtime) fn watch(runtime: &Runtime, go: PathBuf, what: impl Fn(&State) -> bool + Send + Sync + 'static) -> tokio::task::JoinHandle<bool> {
    let send = runtime.send.clone();
    tokio::spawn(async move {
        let seen = wait_until_async!(tokio::time::Instant::now() + Duration::from_secs(60),
            Duration::from_millis(50), async || {
                let (reply, state) = oneshot::channel();
                send.send(Inbox::State("w".into(), reply)).await.ok().unwrap();
                state.await.unwrap().unwrap().is_some_and(|s| what(&s))
            });
        std::fs::write(go, "x").unwrap();
        seen
    })
}

#[tokio::test]
async fn workflow_a_provision_starts_while_four_builds_hold_every_agent_place() {
    let (dir, mut runtime) = configured(false, "pass").await;
    let (hold, go) = hold_builds(dir.path());
    // Room for all four provisions at once, whatever the default work places are.
    runtime.places.lock().unwrap().work = 4;
    let definition = runtime.configured_definition().unwrap();
    for item in ["one", "two", "three", "four"] { enqueue_item(&mut runtime, "w", item, definition.clone()); }
    runtime.pump(2).await.unwrap();
    let state = runtime.state("w").unwrap().unwrap();
    assert!(state.items.values().all(|i| i.stage == 1), "four builds are next: {state:?}");
    std::fs::write(&hold, "x").unwrap();
    enqueue_item(&mut runtime, "w", "five", definition);
    // One sweep: four builds take every agent place, and the fifth ticket's provision still runs beside them.
    // `workflow get`'s view shows the four builds holding every agent place while it runs.
    let places = runtime.places.clone();
    let watcher = watch(&runtime, go, move |s| {
        let view = places.lock().unwrap().view("w");
        s.items["five"].stage >= 1 && view["agent"]["used"] == 4 && view["agent"]["holding"].as_array().is_some_and(|h| h.len() == 4)
    });
    runtime.pump(3).await.unwrap();
    assert!(watcher.await.unwrap(), "the provision must not wait for a build to end");
    let state = runtime.state("w").unwrap().unwrap();
    for id in ["one", "two", "three", "four"] { assert_eq!(state.items[id].stage, 2, "{id} built: {state:?}"); }
}

#[tokio::test]
async fn workflow_get_shows_an_effect_waiting_for_a_place() {
    let (dir, mut runtime) = configured(false, "pass").await;
    let (hold, go) = hold_builds(dir.path());
    runtime.set_effect_cap(1);
    let definition = runtime.configured_definition().unwrap();
    for item in ["one", "two"] { enqueue_item(&mut runtime, "w", item, definition.clone()); }
    runtime.pump(2).await.unwrap();
    std::fs::write(&hold, "x").unwrap();
    // One sweep: the one agent place is held by a build, and the other ticket's build waits for it. The view is read
    // while the build is held, when the effect is actually waiting.
    let places = runtime.places.clone();
    let watcher = watch(&runtime, go, move |_| {
        let view = places.lock().unwrap().view("w");
        let waiting = view["waiting"].as_array().unwrap();
        view["agent"]["cap"] == 1 && view["agent"]["used"] == 1 && waiting.len() == 1
            && waiting[0]["pool"] == "agent" && waiting[0]["position"] == 1
            && ["one", "two"].contains(&waiting[0]["item"].as_str().unwrap())
    });
    runtime.pump(3).await.unwrap();
    assert!(watcher.await.unwrap(), "the second build waited for the agent place while the first held it");
    let view = runtime.places.lock().unwrap().view("w");
    assert!(view["waiting"].as_array().unwrap().is_empty(), "nothing waits once the sweep has ended: {view}");
}

/// ov-1375: the sweep loop polls its effects only while it waits in `select!`. Its other work (a round of
/// `lsof +D` over every engine tree in `release_builds` took about 20 seconds on a busy runner) left an
/// effect's git unpolled past its deadline: git finished in milliseconds, nobody looked, and when the loop
/// came back the next git of the same call started with no time left and was killed. An effect runs on its
/// own, so a loop busy elsewhere costs it nothing.
#[tokio::test]
async fn workflow_an_effect_s_git_finishes_while_the_loop_is_busy_elsewhere() {
    let dir = tempfile::tempdir().unwrap();
    std::process::Command::new("git").args(["init", "-q"]).current_dir(dir.path()).status().unwrap();
    let timeout = Duration::from_millis(500);
    crate::git::TIMEOUT.with(|t| t.set(Some(timeout)));
    let tree = dir.path().to_path_buf();
    let mut futures = vec![effect_slot(async move {
        crate::git::git(&tree, &["check-ignore", "--quiet", "--no-index", "target/"]).await
            .map(|_| Outcome::SafeFailure).map_err(|_| Error::Refused("git failed"))
    })];
    // The loop polls once, which starts the git, then goes off to other work for longer than git may take.
    assert!(tokio::time::timeout(Duration::ZERO, next_finished(&mut futures)).await.is_err());
    tokio::time::sleep(timeout * 3).await;
    let (_, outcome) = next_finished(&mut futures).await;
    crate::git::TIMEOUT.with(|t| t.set(None));
    assert!(outcome.is_ok(), "the git was killed for time the loop spent elsewhere: {outcome:?}");
}
