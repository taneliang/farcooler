use super::*;
use super::super::{coding_tests::{configured, admitted}, tests::{enqueue, finish},
    coding_verbs_tests::{lander, lander_process, batched_push, at_join, command, until, phase_of}, concurrency_tests::enqueue_item};

use super::super::scripted_adapter::{step, Adapter};

/// Today's floor, which a workflow that sets none keeps: a landing check's 61 GB and a 10 GB margin (ov-1662).
const LANDING_NEED: u64 = 61 << 30;
const MIN_FREE: u64 = 71 << 30;
/// The cap these tests set, and what a build then starts at: the floor and the most its folder may reach (ov-1776).
const CAP: u64 = 10 << 30;
const STARTS_AT: u64 = MIN_FREE + CAP + CAP / 4;

fn adapter(dir: &Path, transform: impl FnOnce(String) -> String) {
    let path = dir.join("adapter.py");
    std::fs::write(&path, transform(std::fs::read_to_string(&path).unwrap())).unwrap();
}
fn ignore_target(runtime: &Runtime) {
    std::fs::write(runtime.repository().join(".git/info/exclude"), "target/\n").unwrap();
}
/// Each build first leaves output in its tree's `target`. `cancel` runs `adapter.py`, so there the script does it.
fn local_output(dir: &Path) {
    let Some(scripted) = Adapter::find(dir) else {
        return adapter(dir, |s| s.replace("if stage == 'build':\n", "if stage == 'build':\n    pathlib.Path('target').mkdir(exist_ok=True)\n    pathlib.Path('target/built').write_text('local output')\n"));
    };
    scripted.before("build", step(|call| {
        std::fs::create_dir_all(call.path("target")).unwrap();
        std::fs::write(call.path("target/built"), "local output").unwrap();
        async { None }
    }));
}
/// Each build first writes `launched` to `STARTED`.
fn launched(dir: &Path) {
    Adapter::of(dir).before("build", step(|call| {
        std::fs::write(call.var("STARTED").unwrap(), "launched").unwrap();
        async { None }
    }));
}

#[tokio::test]
async fn a_running_builder_is_paused_while_a_landing_gate_runs_and_resumes_after() {
    // The builder is an owned process the gate sees stopped (SIGSTOP) and that yields by niceness: `adapter.py`.
    let (dir, mut runtime) = lander_process("pass").await;
    // The gate and the builder start together, and the builder is stopped for as long as the gate runs: on a loaded host the
    // default 5 s limit can expire before the gate has seen it (the limit runs while the builder is stopped, too).
    let coding = runtime.coding.as_mut().unwrap();
    for check in &mut coding.checks { check.timeout_ms = 120_000; }
    if let CodingHarness::Command(build) = &mut coding.harness { build.timeout_ms = 120_000; }
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "first", &definition).await;
    let shared = dir.path().to_string_lossy().into_owned();
    adapter(dir.path(), |s| {
        let setup = format!("import time, pathlib, subprocess\nshared = pathlib.Path({shared:?})\ndef wait(name):\n    deadline = time.monotonic() + 60\n    while not (shared / name).exists():\n        assert time.monotonic() < deadline, name\n        time.sleep(0.02)\n");
        // The builder only waits. It cannot report that it was stopped, and under load it may be stopped before it has run a line.
        let build = "if stage == 'build':\n    wait('gate-saw-it-stopped')\n    (shared / 'resumed').write_text(str(os.getpriority(os.PRIO_PROCESS, 0)))\n";
        // The gate finds this test's own builder by its command line (the full adapter path, so no other test's builder can match), and polls its real process state until the OS reports it stopped
        // (SIGSTOP shows as 'T'). The signal is asynchronous and the builder may start after the gate, so a single look can miss it.
        let gate = "elif stage == 'gate':\n    (shared / 'gate-nice').write_text(str(os.getpriority(os.PRIO_PROCESS, 0)))\n    deadline = time.monotonic() + 60\n    while True:\n        rows = subprocess.run(['ps', '-axww', '-o', 'stat=,command='], capture_output=True, text=True).stdout.splitlines()\n        if any(r.split(None, 1)[0].startswith('T') and r.rstrip().endswith(str(shared / 'adapter.py') + ' build') for r in rows if r.strip()): break\n        assert time.monotonic() < deadline, 'builder was never paused'\n        time.sleep(0.05)\n    (shared / 'gate-saw-it-stopped').write_text('yes')\n    time.sleep(0.3)\n";
        setup + &s.replace("if stage == 'build':\n", build).replace("elif stage == 'gate':\n", gate)
    });
    command(&runtime, Command::Queue { item: "first".into() });
    enqueue_item(&mut runtime, "w", "second", definition);
    runtime.continuous = true;
    runtime.pump(20).await.unwrap();
    assert!(dir.path().join("gate-saw-it-stopped").exists(), "the gate saw the builder paused");
    // It was paused, not killed: it ran on after the gate, and it still yields by niceness.
    let resumed: i32 = std::fs::read_to_string(dir.path().join("resumed")).expect("the builder resumed after the gate").parse().unwrap();
    let gate: i32 = std::fs::read_to_string(dir.path().join("gate-nice")).unwrap().parse().unwrap();
    assert!(resumed > gate, "builder={resumed}, gate={gate}");
    assert!(!runtime.exec.yielding.paused(), "no gate runs now");
}

#[tokio::test]
async fn a_build_waits_on_its_ticket_while_disk_is_short_and_starts_once_there_is_room() {
    let (dir, mut runtime) = configured(false, "pass").await;
    runtime.seams.build_free_bytes = Some(MIN_FREE - 1);
    runtime.seams.target_cap_bytes = Some(CAP);
    launched(dir.path());
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    for time in 2..10 { runtime.pump(time).await.unwrap(); }
    let held = runtime.state("w").unwrap().unwrap().items["one"].failure.clone();
    assert_eq!(held, Some(low_disk(MIN_FREE - 1, DiskFloor::default(), most(CAP), 0)));
    let root = runtime.root.clone();
    drop(runtime);
    // The runner restarts with the build still short of space: it holds, spends no attempt, and says why on the ticket.
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.seams.build_free_bytes = Some(MIN_FREE - 1);
    runtime.seams.target_cap_bytes = Some(CAP);
    for time in 200..210 { runtime.pump(time).await.unwrap(); }
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    assert_eq!((&item.phase, item.attempt), (&Phase::Running, 1));
    let reason = item.failure.as_deref().unwrap();
    assert!(item.start_wait().is_some() && reason.contains("70 GB is free") && reason.contains("71 GB")
        && reason.contains("61 GB"), "{reason}");
    assert!(!dir.path().join("started").exists(), "a held build never launches");
    let view = runtime.wire_command("w", "owner", farcooler_protocol::workflow_commands::Action::Get).unwrap().to_string();
    assert!(view.contains("Waiting for disk space") && view.contains("WaitingSlot"), "{view}");
    // A byte short of the floor and what this build may grow to, it still waits.
    runtime.seams.build_free_bytes = Some(STARTS_AT - 1);
    for time in 70_000..70_008 { runtime.pump(time).await.unwrap(); }
    assert!(!dir.path().join("started").exists(), "the new build's own growth is counted");
    // Space frees: the next look, a minute on, starts the build and the hold's words leave the ticket.
    runtime.seams.build_free_bytes = Some(STARTS_AT);
    let state = finish_after(&mut runtime, 140_000).await;
    assert!(dir.path().join("started").exists());
    assert_eq!(state.items["one"].phase, Phase::Done);
    assert!(state.items["one"].failure.is_none());
}

/// The workflow's disk floor and margin are the ones a build waits on (ov-1662): raised, a build that today's
/// floor would start waits, and the ticket names the workflow's numbers; lowered, one today's floor holds starts.
#[tokio::test]
async fn a_build_waits_on_the_disk_floor_its_workflow_sets() {
    use farcooler_workflow::machine::Machine;
    for (floor, margin, free, held) in [(100, 10, MIN_FREE, true), (20, 0, 33 << 30, false)] {
        let (dir, mut runtime) = configured(false, "pass").await;
        runtime.seams.build_free_bytes = Some(free);
        runtime.seams.target_cap_bytes = Some(CAP);
        launched(dir.path());
        let mut definition = runtime.configured_definition().unwrap();
        definition.machine = Some(Machine { disk_floor_gib: Some(floor), disk_margin_gib: Some(margin), ..Default::default() });
        enqueue(&mut runtime, "w", "one", definition);
        for time in 2..10 { runtime.pump(time).await.unwrap(); }
        let state = runtime.state("w").unwrap().unwrap();
        let reason = state.items.get("one").and_then(|i| i.failure.clone()).unwrap_or_default();
        assert_eq!(dir.path().join("started").exists(), !held, "floor {floor}: {reason}");
        if held {
            assert!(reason.contains("71 GB is free") && reason.contains("110 GB") && reason.contains("100 GB"), "{reason}");
        }
    }
}

/// A build of the board `ws` held for disk space, in `store` or one of its own.
pub(in crate::workflow_runtime) async fn hold_a_build_for_disk(ws: &str, store: Option<std::sync::Arc<Store>>) -> (tempfile::TempDir, Runtime) {
    let (dir, mut runtime) = configured(false, "pass").await;
    if let Some(store) = store { runtime.exec.store = store; }
    runtime.seams.build_free_bytes = Some(63 << 30);
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, ws, "one", definition);
    for time in 2..10 { runtime.pump(time).await.unwrap(); }
    (dir, runtime)
}

pub(crate) async fn disk_held_build(ws: &str) -> (tempfile::TempDir, std::sync::Arc<Store>, State, serde_json::Value) {
    let (dir, runtime) = hold_a_build_for_disk(ws, None).await;
    let view = runtime.wire_command(ws, "owner", farcooler_protocol::workflow_commands::Action::Get).unwrap();
    let state = runtime.state(ws).unwrap().unwrap();
    (dir, runtime.store.clone(), state, view)
}

#[tokio::test]
async fn disk_warning_uses_the_build_admission_threshold() {
    use super::super::admission_tests::{factory, receipt, request};
    use farcooler_protocol::{accepts::WORKFLOW_PLAN, v1::{Plan, Scope}};
    use farcooler_transport::{Handler, Peer};
    let (_service_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let (_dir, mut runtime) = configured(false, "pass").await;
    runtime.seams.target_cap_bytes = Some(CAP);
    for free in [STARTS_AT - 1, STARTS_AT] {
        runtime.seams.build_free_bytes = Some(free);
        let rpc = factory(&svc, &runtime, Peer { client_id: None, scope: Scope::Control }, None);
        let mut req = request(workspace, &farcooler_protocol::workflow_commands::Action::Get);
        req.accepts.push(WORKFLOW_PLAN.into());
        let raw = receipt(&rpc.handle(req).await);
        let plan = farcooler_client::plan_json::with_workflow_state(&Plan::default(), workspace,
            Some(async { Ok(raw) })).await.unwrap();
        let disk = &plan["build_disk"];
        assert_eq!(disk["min_free_bytes"].as_u64(), Some(MIN_FREE));
        assert_eq!(disk["free_bytes"].as_u64(), Some(free));
        assert_eq!(disk["build_bytes"].as_u64(), Some(STARTS_AT - MIN_FREE));
        if free < STARTS_AT {
            assert!(disk["warning"].as_str().is_some_and(|text| text.contains("83.5 GB") && text.contains("71 GB floor")), "{disk}");
        } else {
            assert!(disk["warning"].is_null(), "{disk}");
        }
    }
}

/// The hold is the landing check's 61 GB need plus a 10 GB margin, on the fuller volume.
#[test]
fn a_build_needs_the_landing_checks_space_and_a_margin() {
    let floor = DiskFloor::default();
    assert_eq!((floor.need, floor.min_free()), (LANDING_NEED, MIN_FREE));
    assert!(low_disk(MIN_FREE - 1, DiskFloor::default(), most(40 << 30), most(40 << 30)).len() < 300);
}

/// A build waits, saying so on its ticket, while this user's processes leave less than the margin under the
/// limit; it spends no attempt, and starts on the next look once processes end (ov-1501).
#[tokio::test]
async fn a_build_waits_on_its_ticket_while_the_user_is_near_its_process_limit() {
    use farcooler_core::process_limit::Headroom;
    let (dir, mut runtime) = configured(false, "pass").await;
    let crowded = Headroom { used: 4000 - PROCESS_MARGIN + 1, limit: 4000 };
    runtime.seams.process_headroom = Some(crowded);
    launched(dir.path());
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    for time in 2..10 { runtime.pump(time).await.unwrap(); }
    let state = runtime.state("w").unwrap().unwrap();
    let item = &state.items["one"];
    assert_eq!((&item.phase, item.attempt), (&Phase::Running, 1));
    assert_eq!(item.failure.as_deref(), Some(few_processes(crowded).as_str()));
    let reason = item.start_wait().unwrap();
    assert!(reason.starts_with(PROCESS_LIMIT_WAIT) && reason.contains("3001 of the 4000"), "{reason}");
    assert!(!dir.path().join("started").exists(), "a held build never launches");
    let view = runtime.wire_command("w", "owner", farcooler_protocol::workflow_commands::Action::Get).unwrap().to_string();
    assert!(view.contains("Waiting for room under the process limit") && view.contains("WaitingSlot"), "{view}");
    // Exactly the margin left is room: the next look, a minute on, starts it and the hold's words leave the ticket.
    runtime.seams.process_headroom = Some(Headroom { used: 4000 - PROCESS_MARGIN, limit: 4000 });
    let state = finish_after(&mut runtime, 70_000).await;
    assert!(dir.path().join("started").exists());
    assert_eq!(state.items["one"].phase, Phase::Done);
    assert!(state.items["one"].failure.is_none());
}

async fn finish_after(runtime: &mut Runtime, from: i64) -> farcooler_workflow::State {
    for time in from..from + 40 {
        runtime.pump(time).await.unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        if state.items.values().all(|i| matches!(i.phase, Phase::Done | Phase::Failed | Phase::Cancelled)) { return state; }
    }
    panic!("runtime failed to settle: {:?}", runtime.state("w").unwrap());
}

#[tokio::test]
async fn waiting_join_releases_the_runs_target_and_keeps_source() {
    let (dir, mut runtime) = lander("pass").await;
    ignore_target(&runtime);
    local_output(dir.path());
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    let tree = runtime.item_tree("w", "one");
    assert!(!tree.join("target").exists());
    assert!(tree.join(".git").exists());
}

#[tokio::test]
async fn failed_run_releases_target_but_keeps_uncommitted_work() {
    let (dir, mut runtime) = configured(false, "prose").await;
    ignore_target(&runtime);
    local_output(dir.path());
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Failed);
    let tree = runtime.item_tree("w", "one");
    assert!(!tree.join("target").exists());
    assert!(tree.join("result.txt").exists());
}

#[tokio::test]
async fn cancelled_run_releases_target_only_after_its_writer_ends() {
    let (dir, mut runtime) = configured(false, "cancel").await;
    ignore_target(&runtime);
    local_output(dir.path());
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let tree = runtime.item_tree("w", "one");
    let controller = runtime.controller();
    let handle = runtime.command_handle(&controller).unwrap();
    let started = dir.path().join("started");
    let during = tree.clone();
    let stop = tokio::spawn(async move {
        assert!(super::super::wait_until(tokio::time::Instant::now() + Duration::from_secs(60),
            Duration::from_millis(10), || started.exists()).await, "builder never started");
        assert!(during.join("target/built").exists(), "live output stays");
        let state = handle.state("w").await.unwrap().unwrap();
        handle.submit(&controller, Request { id: "cancel".into(), workspace: "w".into(),
            expected_revision: state.revision, sequence: state.source_sequences["controller"] + 1,
            command: Command::Cancel { item: "one".into(), reason: None } }, 20).await.unwrap()
    });
    runtime.pump(3).await.unwrap();
    assert!(stop.await.unwrap().result.is_ok());
    until(&mut runtime, |s| phase_of(s, "one") == Some(Phase::Cancelled)).await;
    assert!(!tree.join("target").exists());
    assert!(tree.join("result.txt").exists());
}

#[tokio::test]
async fn cleanup_preserves_tracked_output_and_never_follows_target_symlinks() {
    let (_dir, mut runtime) = lander("pass").await;
    ignore_target(&runtime);
    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    let tree = runtime.item_tree("w", "one");
    std::fs::create_dir(tree.join("target")).unwrap();
    std::fs::write(tree.join("target/source"), "tracked source").unwrap();
    adapters::git(&tree, &["add", "-f", "--", "target/source"]).await.unwrap();
    runtime.recover_trees(&["w".into()]);
    runtime.release_builds(&["w".into()]).await.unwrap();
    assert!(tree.join("target/source").exists(), "ignored directories can still contain tracked source");

    at_join(&mut runtime, "two", &definition).await;
    let tree = runtime.item_tree("w", "two");
    let foreign = tempfile::tempdir().unwrap();
    std::fs::write(foreign.path().join("keep"), "not build output").unwrap();
    std::os::unix::fs::symlink(foreign.path(), tree.join("target")).unwrap();
    runtime.recover_trees(&["w".into()]);
    runtime.release_builds(&["w".into()]).await.unwrap();
    assert!(foreign.path().join("keep").exists(), "cleanup must never traverse a symlink");
}

#[tokio::test]
async fn pre_policy_process_receipts_still_reconcile_after_upgrade() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let (_send, cancel) = tokio::sync::watch::channel(false);
    runtime.execute_coding("w", &binding, cancel).await.unwrap();
    let path = runtime.root.join("receipts").join(format!("{}.process.json", digest(&binding.effect)));
    let mut fact: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    fact.as_object_mut().unwrap().remove("managed_build");
    fact["argv"].as_array_mut().unwrap().drain(..3);
    std::fs::write(&path, serde_json::to_vec(&fact).unwrap()).unwrap();
    assert!(matches!(runtime.reconcile_coding(&binding).await.unwrap(), Outcome::Passed(_)));
}

#[test]
fn disk_space_probe_reads_available_bytes() {
    let dir = tempfile::tempdir().unwrap();
    assert!(free_bytes(dir.path()).unwrap() > 0);
    assert!(free_bytes(&dir.path().join("missing")).is_err());
}

async fn adopted(wait_for_review: bool) -> (tempfile::TempDir, Runtime, PathBuf, String) {
    let (dir, mut runtime) = configured(wait_for_review, if wait_for_review { "pass" } else { "prose" }).await;
    let host = Uuid::now_v7();
    let repo = runtime.repository();
    let root = runtime.store.create_repository_root(host, repo.to_str().unwrap(), 0).unwrap();
    let repository = runtime.store.create_repository(host, root.id, "adopted", repo.join(".git").to_str().unwrap(), "").unwrap();
    let workspace = runtime.store.create_workspace(repository.id, "Adopted", "ad").unwrap().id.to_string();
    runtime.host = Some(WorktreeHost { dir: dir.path().join("trees"), install_id: "test".into(), locks: Default::default() });
    std::fs::write(repo.join(".git/info/exclude"), "/target/\n/apps/android/app/build/\n").unwrap();
    // Canonical, as a person's worktree path is: on macOS the temp dir sits behind the /var -> /private/var link, and
    // the build cleanup skips a non-canonical tree, so without this the test passed there and failed on Linux (ov-1263).
    let tree = dir.path().canonicalize().unwrap().join("adopted");
    adapters::git(&runtime.repository(), &["worktree", "add", "-b", "adopted", tree.to_str().unwrap(), "HEAD"]).await.unwrap();
    let receipt = runtime.apply(Request { id: "track".into(), workspace: workspace.clone(), expected_revision: 0, sequence: 1,
        command: Command::Enqueue { item: "one".into(), definition: Definition::ticket(), policy_pin: "p".into(),
            resource: Exec::item_resource(&workspace, "one"), dependencies: BTreeSet::new(), initial_candidate: Some("one".into()) } },
        "controller", Grant::Controller, 1).unwrap();
    assert!(receipt.result.is_ok(), "{receipt:?}");
    runtime.store.create_worktree(repository.id, "adopted", tree.to_str().unwrap(), false).unwrap();
    let named = RunTree { name: "adopted".into(), branch: "adopted".into(), path: tree.to_str().unwrap().into(),
        base: runtime.base.clone(), adopted: true };
    let mut definition = runtime.configured_definition().unwrap();
    if wait_for_review {
        definition.source = "adapted-local-policy/v1".into();
        let review = definition.stages.iter_mut().find(|stage| matches!(stage.kind, StageKind::Review(_))).unwrap();
        review.kind = StageKind::Review(Reviewer::Person("owner".into()));
    }
    let state = runtime.state(&workspace).unwrap().unwrap();
    let receipt = runtime.apply(Request { id: "start".into(), workspace: workspace.clone(), expected_revision: state.revision, sequence: 2,
        command: Command::Start { never_land: false, start_load: None, item: "one".into(), definition,
        policy_pin: "p".into(), resource: Exec::item_resource(&workspace, "one"), dependencies: BTreeSet::new(),
        initial_candidate: None, models: Default::default(), tree: Some(Box::new(named)), with: vec![] } }, "controller", Grant::Controller, 1).unwrap();
    assert!(receipt.result.is_ok(), "{receipt:?}");
    (dir, runtime, tree, workspace)
}

#[tokio::test]
async fn adopted_preexisting_output_is_preserved_through_build_and_cleanup() {
    for symlink in [false, true] {
        let (dir, mut runtime, tree, workspace) = adopted(false).await;
        let output = if symlink { dir.path().join("personal-output") } else { tree.join("target") };
        std::fs::create_dir(&output).unwrap();
        std::fs::write(output.join("keep"), "personal output").unwrap();
        if symlink { std::os::unix::fs::symlink(&output, tree.join("target")).unwrap(); }
        runtime.pump(2).await.unwrap();
        runtime.pump(3).await.unwrap();
        assert_eq!(std::fs::read_to_string(tree.join("target/keep")).unwrap(), "personal output");
        assert_eq!(finish(&mut runtime, &workspace).await.items["one"].phase, Phase::Failed);
        assert_eq!(std::fs::read_to_string(tree.join("target/keep")).unwrap(), "personal output");
    }
}

#[tokio::test]
async fn a_low_disk_hold_never_touches_adopted_output() {
    let (_dir, mut runtime, tree, workspace) = adopted(false).await;
    std::fs::create_dir(tree.join("target")).unwrap();
    std::fs::write(tree.join("target/keep"), "personal output").unwrap();
    runtime.seams.build_free_bytes = Some(MIN_FREE - 1);
    for time in 2..20 { runtime.pump(time).await.unwrap(); }
    let state = runtime.state(&workspace).unwrap().unwrap();
    assert!(state.items["one"].start_wait().is_some(), "{:?}", state.items["one"]);
    assert_eq!(std::fs::read_to_string(tree.join("target/keep")).unwrap(), "personal output");
}

async fn wait_for_adopted_review(runtime: &mut Runtime, workspace: &str) {
    for time in 2..20 {
        runtime.pump(time).await.unwrap();
        let state = runtime.state(workspace).unwrap().unwrap();
        if state.items["one"].phase == Phase::WaitingReview { return; }
        assert_eq!(state.items["one"].phase, Phase::Running, "{:?}", state.items["one"].failure);
    }
    panic!("adopted run did not reach review");
}

#[tokio::test]
async fn waiting_adopted_worktree_releases_build_output_and_reclaims_older_output_on_startup() {
    let (dir, mut runtime, tree, workspace) = adopted(true).await;
    let personal = [
        ("target/debug/deps/libpersonal-0123456789abcdef.a", b"!<arch>\npersonal".as_slice()),
        ("target/debug/deps/personal-0123456789abcdef", b"\x7fELFpersonal".as_slice()),
    ];
    for (path, contents) in personal {
        let path = tree.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }
    let package = dir.path().join("cargo-fixture");
    let current_caches = super::super::build_cleanup_tests::cargo_build_output(&package, &tree.join("target"));
    let (android, android_personal) = super::super::build_cleanup_tests::android_build_output(&tree);
    wait_for_adopted_review(&mut runtime, &workspace).await;
    for path in current_caches {
        if path.ends_with("CACHEDIR.TAG") || personal.iter().any(|(name, _)| path == tree.join(name)) {
            continue;
        }
        assert!(!path.exists(), "retained {}", path.display());
    }
    assert!(android.iter().all(|path| !path.exists()));
    assert!(android_personal.iter().all(|path| path.is_file()));
    assert!(!tree.join("target/debug/libcleanup_fixture.rlib").exists());
    for (path, contents) in personal {
        assert_eq!(std::fs::read(tree.join(path)).unwrap(), contents);
    }
    let records = runtime.store.workflow_cleanups(&workspace).unwrap();
    assert!(tree.join("result.txt").is_file());
    assert!(records.iter().any(|record| record.result.as_ref().is_some_and(|r| r.bytes_freed > 12)));
    let (old_android, old_android_personal) = super::super::build_cleanup_tests::android_build_output(&tree);
    let mut previous = records.iter().find(|record| record.effect.tree.is_some()).unwrap().effect.clone();
    let state = runtime.state(&workspace).unwrap().unwrap();
    let item = &state.items[&previous.item];
    previous.id = digest(&("idle-adopted-build-release/v2", &workspace, &previous.item, &item.run, item.fence));
    runtime.store.workflow_cleanup_enqueue(&previous).unwrap();
    assert!(runtime.store.workflow_cleanup_begin(&previous, None).unwrap());
    runtime.store.workflow_cleanup_result(&previous, &farcooler_workflow::cleanup::CleanupResult {
        skipped: vec!["apps/android/app/build: no verified build artifacts".into()],
        ..Default::default()
    }).unwrap();
    // Exercise Cargo's actual cache tag and dep-info, including when the
    // target directory is selected only through CARGO_TARGET_DIR.
    let target = tree.join(".artifacts");
    let old_artifacts = super::super::build_cleanup_tests::cargo_build_output(&package, &target);
    let rlib = old_artifacts.iter().find(|path| path.file_name().and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with("libcleanup_fixture-") && name.ends_with(".rlib"))).unwrap().clone();
    // Cargo writes one top-level .d file for the two crate types. Replace
    // the export it names, then rewrite the other type's hashed archive.
    let exports = target.join("debug/libcleanup_fixture");
    let export_info = std::fs::read_to_string(exports.with_extension("d")).unwrap();
    let exported = ["rlib", "a"].into_iter().map(|ext| exports.with_extension(ext))
        .find(|archive| export_info.starts_with(&archive.to_str().unwrap().replace(' ', "\\ "))).unwrap();
    let linked = if exported.extension().unwrap() == "a" { rlib.clone() } else { rlib.with_extension("a") };
    let personal_archive = std::fs::read(&rlib).unwrap();
    let stem = linked.file_stem().unwrap().to_str().unwrap().strip_prefix("lib").unwrap();
    let deps_info = std::fs::read_to_string(linked.with_file_name(format!("{stem}.d"))).unwrap();
    assert!(deps_info.contains(&linked.to_str().unwrap().replace(' ', "\\ ")));
    let temporary = dir.path().join("personal-prebuilt.a");
    let mtime = exported.metadata().unwrap().modified().unwrap();
    std::fs::write(&temporary, &personal_archive).unwrap();
    std::fs::rename(&temporary, &exported).unwrap();
    std::fs::File::open(&exported).unwrap().set_modified(mtime).unwrap();
    let mtime = linked.metadata().unwrap().modified().unwrap();
    std::fs::write(&linked, &personal_archive).unwrap();
    std::fs::File::open(&linked).unwrap().set_modified(mtime).unwrap();
    let unrelated_archive = zstd::stream::encode_all(b"personal archive".as_slice(), 1).unwrap();
    std::fs::write(tree.join("target/rust-tests.tar.zst"), &unrelated_archive).unwrap();
    runtime.refresh_disk_usage().unwrap().await.unwrap();
    let allocated: u64 = old_artifacts.iter().map(|path| path.metadata().unwrap().blocks() * 512).sum();
    assert!(runtime.read_get(&workspace).unwrap()["disk_usage"]["waiting_build_bytes"].as_u64().unwrap() >= allocated);
    for path in ["target/local-source.rs", "target/debug/deps/personal-notes", "target/debug/deps/local-source.rs"] {
        std::fs::write(tree.join(path), b"person's work").unwrap();
    }
    let ignored = crate::git::git(&tree, &["check-ignore", "target/local-source.rs"]).await.unwrap();
    assert!(ignored.ok);
    std::fs::write(tree.join("uncommitted.txt"), b"person's work").unwrap();
    let root = runtime.root.clone();
    let host = runtime.host.clone();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.host = host;
    runtime.pump(100).await.unwrap();
    // Both archive pairs lost their original provenance when we replaced
    // one side. The unchanged pair members may still be independently verified.
    let uncertain = [rlib.with_extension("a"), rlib, exports.with_extension("a"),
        exports.with_extension("rlib"), exports.with_extension("d")];
    for artifact in old_artifacts {
        if artifact.ends_with("CACHEDIR.TAG") || uncertain.contains(&artifact) { continue; }
        assert!(!artifact.exists(), "retained {}", artifact.display());
    }
    assert!(old_android.iter().all(|path| !path.exists()));
    assert!(old_android_personal.iter().all(|path| path.is_file()));
    for path in [linked, exported] {
        assert_eq!(std::fs::read(path).unwrap(), personal_archive);
    }
    assert_eq!(std::fs::read(tree.join("target/rust-tests.tar.zst")).unwrap(), unrelated_archive);
    for (path, contents) in personal {
        assert_eq!(std::fs::read(tree.join(path)).unwrap(), contents);
    }
    for path in ["target/local-source.rs", "target/debug/deps/personal-notes", "target/debug/deps/local-source.rs"] {
        assert_eq!(std::fs::read(tree.join(path)).unwrap(), b"person's work");
    }
    assert_eq!(std::fs::read(tree.join("uncommitted.txt")).unwrap(), b"person's work");
}

#[tokio::test]
async fn waiting_adopted_worktree_checks_source_readers_and_external_processes() {
    for hold_source_file in [true, false] {
        let (dir, mut runtime, tree, workspace) = adopted(true).await;
        super::super::build_cleanup_tests::cargo_build_output(&dir.path().join("cargo-fixture"), &tree.join("target"));
        let reader = hold_source_file.then(|| File::open(tree.join(".git")).unwrap());
        let shell = (!hold_source_file).then(|| tokio::process::Command::new("/bin/sleep")
            .arg("120").current_dir(&tree).kill_on_drop(true).spawn().unwrap());
        // A held tree must be refused before reaching the post-inventory check.
        runtime.seams.cleanup_check = Some(std::sync::Arc::new((Default::default(), Default::default())));
        tokio::time::timeout(Duration::from_secs(60), wait_for_adopted_review(&mut runtime, &workspace)).await.unwrap();
        runtime.seams.cleanup_check = None;
        let output = tree.join("target/debug/libcleanup_fixture.rlib");
        assert!(output.exists());
        assert!(runtime.next_cleanup.unwrap() > tokio::time::Instant::now() + Duration::from_secs(60));
        let pending = runtime.store.workflow_pending_cleanups(&workspace).unwrap();
        let deferred = pending.iter().find_map(|record| record.result.as_ref()
            .filter(|result| result.skipped.iter().any(|note| note.contains("open files under folder")))
            .and_then(|result| result.retry_at_ms)).expect("held checkout has a deferred retry");

        drop(reader);
        if let Some(mut shell) = shell { shell.kill().await.unwrap(); }
        let workspace = std::slice::from_ref(&workspace);
        runtime.release_builds_at(workspace, deferred - 1, || Ok(())).await.unwrap();
        assert!(output.exists(), "another cleanup pass must respect the backoff");
        assert!(runtime.release_builds_at(workspace, deferred, || Ok(())).await.unwrap().is_none());
        assert!(!output.exists(), "the deferred pass reclaims a released checkout");
    }
}
