use std::path::Path;
use crate::workflow_runtime::{CodingReviewer, Command, Grant, Phase, Reviewer, StageKind};
use crate::workflow_runtime::coding_verbs_tests::{at_join, batched_push, command, lander, phase_of, until};

fn available(path: &Path) -> u64 {
    let stat = rustix::fs::statvfs(path).unwrap();
    stat.f_bavail * stat.f_frsize
}

#[tokio::test]
#[ignore = "requires real Codex login, scratch credentials and a built farcooler CLI"]
async fn native_codex_build_review_and_landing_release_owned_output() {
    use crate::workflow_runtime::{AGENT_REVIEWER, CodingConfigExt, CodingHarness, Progression, Stage, adapters};
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};

    assert_eq!(std::env::var("FARCOOLER_LIVE_AGENTS").as_deref(), Ok("1"));
    let auth = std::env::var_os("OV1422_CODEX_AUTH").expect("path to scratch Codex auth.json");
    let rustup = std::env::var("OV1422_RUSTUP_HOME").expect("path to installed Rust toolchains");
    let cargo = farcooler_core::programs::find("cargo").unwrap();
    let tool_path = format!("{}:/opt/homebrew/bin:/usr/bin:/bin", cargo.parent().unwrap().display());
    let codex = farcooler_core::programs::find("codex").unwrap();
    let (dir, mut runtime) = lander("pass").await;
    let repo = runtime.repository();
    std::fs::create_dir(repo.join("src")).unwrap();
    std::fs::write(repo.join("Cargo.toml"), "[package]\nname = \"disk-probe\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
    std::fs::write(repo.join("src/main.rs"), "fn main() { println!(\"before\"); }\n#[test]\nfn smoke() { main(); }\n").unwrap();
    std::fs::write(repo.join(".gitignore"), "/target/\n/Cargo.lock\n").unwrap();
    adapters::git(&repo, &["add", "Cargo.toml", "src/main.rs", ".gitignore"]).await.unwrap();
    adapters::git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-qm", "Rust project"]).await.unwrap();
    let config = runtime.coding.as_mut().unwrap();
    config.base = adapters::git(&repo, &["rev-parse", "HEAD"]).await.unwrap();
    adapters::git(&repo, &["update-ref", &config.landing_ref, &config.base]).await.unwrap();
    let remote = &config.landing.as_ref().unwrap().repository;
    let pushed = tokio::process::Command::new("/usr/bin/git").current_dir(&repo)
        .args(["-c", "core.hooksPath=/dev/null", "push", remote.to_str().unwrap(), "HEAD:refs/heads/main"])
        .status().await.unwrap();
    assert!(pushed.success());

    let (dir, mut runtime, fake) = super::super::coding_native::tests::native_in(dir, runtime, "pass", "codex-engine").await;
    drop(fake);
    // Codex's workspace-write sandbox reaches /tmp, where the runner puts scratch.
    runtime.seams.scratch_base = Some(Path::new("/tmp").canonicalize().unwrap()); // tmp-exempt: the probe needs a folder Codex's sandbox may write
    // The build folder is on the main disk, outside what Codex's sandbox writes by default; the engine adds it (ov-1768).
    runtime.seams.build_base = Some(std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join(".cache/farcooler-builds-probe"));
    eprintln!("Native Codex probe in {}", dir.path().display());
    let home = dir.path().join("codex-home");
    std::fs::DirBuilder::new().mode(0o700).create(&home).unwrap();
    let credentials = home.join("auth.json");
    std::fs::copy(auth, &credentials).unwrap();
    std::fs::set_permissions(&credentials, std::fs::Permissions::from_mode(0o600)).unwrap();
    std::fs::write(home.join("config.toml"), format!(
        "sandbox_mode = \"workspace-write\"\napproval_policy = \"never\"\nmodel_reasoning_effort = \"low\"\n[projects.{}]\ntrust_level = \"trusted\"\n",
        serde_json::to_string(&repo).unwrap())).unwrap();
    let exe = std::env::current_exe().unwrap();
    let profile = farcooler_core::scratch::cargo_profile(&exe).unwrap();
    let cli = profile.join("farcooler");
    assert!(cli.is_file(), "build the hook and verdict CLI with cargo build -p farcooler-cli");
    let bin = dir.path().join("hook-bin");
    std::fs::create_dir(&bin).unwrap();
    std::os::unix::fs::symlink(&cli, bin.join(farcooler_protocol::CHANNEL.cli_binary_name())).unwrap();
    let launch = dir.path().join("launch-codex");
    let quote = crate::service::shell_quote;
    std::fs::write(&launch, format!("#!/bin/sh\nshift\nexec {} --no-daemon --no-alt-screen --dangerously-bypass-hook-trust \"$@\"\n",
        quote(codex.to_str().unwrap()))).unwrap();
    std::fs::set_permissions(&launch, std::fs::Permissions::from_mode(0o700)).unwrap();
    let _launch = crate::service::test_agent::stand_in(&launch);

    let config = runtime.coding.as_mut().unwrap();
    let CodingHarness::Native { preset, prompt, process, .. } = &mut config.harness else { unreachable!() };
    *preset = "codex:gpt-6.2-sol".into();
    *prompt = concat!(
        "This is a disposable Rust repository for a disk cleanup probe. Change only the word before to after in src/main.rs. ",
        "Run cargo build --offline. Confirm the compiled binary under $CARGO_TARGET_DIR prints after. ",
        "Then run touch \"$FARCOOLER_SCRATCH/build-ready\" and wait for \"$FARCOOLER_SCRATCH/committed\" before ending your turn. ",
        "The fixture will commit src/main.rs on your behalf. Do not access credentials, other projects, or external tools."
    ).into();
    process.timeout_ms = 120_000;
    process.environment.extend([
        ("CODEX_HOME".into(), home.to_str().unwrap().into()),
        ("HOME".into(), dir.path().to_str().unwrap().into()),
        ("PATH".into(), format!("{}:{tool_path}", bin.display())),
        ("RUSTUP_HOME".into(), rustup.clone()),
    ]);
    for check in &mut config.checks {
        check.argv = vec!["/bin/sh".into(), "-ec".into(), format!(
            "grep -Fq 'println!(\"after\");' src/main.rs\n{} test --offline\nif [ -n \"${{FARCOOLER_LANE_GATE_LOG_DIR:-}}\" ]; then printf passed > \"$FARCOOLER_LANE_GATE_LOG_DIR/rust.log\"; fi",
            quote(cargo.to_str().unwrap()))];
        check.environment.extend([("HOME".into(), dir.path().to_str().unwrap().into()),
            ("RUSTUP_HOME".into(), rustup.clone()), ("PATH".into(), tool_path.clone())]);
        check.timeout_ms = 30_000;
    }
    let mut definition = batched_push(&runtime, "any", 5000);
    let kind = StageKind::Review(Reviewer::Agent);
    let mut operation = runtime.coding.as_ref().unwrap().operation("coding-review/v1", AGENT_REVIEWER);
    operation.arguments.push(crate::review_agent::ReviewOptions {
        prompt: Some(format!("Verify only src/main.rs changed, replacing before with after. Run cargo test --offline, then record your verdict with {} workflow verdict and the key your brief gives (--passed true, or --passed false and a summary of any findings). Do not access credentials, other projects, or external tools.", quote(cli.to_str().unwrap()))),
        ..Default::default()
    }.argument());
    definition.stages.insert(3, Stage { id: "agent-review".into(), kind, progression: Progression::Automatic,
        max_attempts: 1, operation, routes: Default::default(), limit: 0 });

    let before = available(&runtime.root);
    super::super::concurrency_tests::enqueue_item(&mut runtime, "w", "one", definition);
    let store = runtime.store.clone();
    let tree = runtime.item_tree("w", "one");
    // Codex protects the linked worktree's Git metadata even when the source
    // tree is writable. Commit the builder's checked change from the fixture.
    let commit = async {
        let scratch = tokio::time::timeout(std::time::Duration::from_secs(90), async {
            loop {
                for record in store.workflow_cleanups("w").unwrap() {
                    if let Some(directory) = record.effect.directory {
                        let path = std::path::PathBuf::from(directory.path);
                        if path.join("build-ready").is_file() { return path; }
                    }
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
        }).await.expect("Codex wrote the marker after compiling in scratch");
        let target = std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join(".cache/farcooler-builds-probe");
        assert!(std::fs::read_dir(&target).unwrap().flatten().any(|build| build.path().join("target/debug/disk-probe").is_file()),
            "Codex compiled into the build folder outside its default sandbox");
        adapters::git(&tree, &["add", "--", "src/main.rs"]).await.unwrap();
        adapters::git(&tree, &["-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-qm", "Probe candidate"]).await.unwrap();
        std::fs::write(scratch.join("committed"), "").unwrap();
    };
    let (state, ()) = tokio::join!(
        until(&mut runtime, |state| matches!(phase_of(state, "one"), Some(Phase::WaitingJoin | Phase::Failed | Phase::Uncertain))),
        commit,
    );
    if phase_of(&state, "one") != Some(Phase::WaitingJoin) {
        for entry in std::fs::read_dir(runtime.root.join("receipts")).unwrap().flatten() {
            if entry.path().extension().is_some_and(|ext| ext == "output") {
                eprintln!("{}", String::from_utf8_lossy(&std::fs::read(entry.path()).unwrap()));
            }
        }
        panic!("native Codex did not pass build and review: {:?}", phase_of(&state, "one"));
    }
    let records = runtime.store.workflow_cleanups("w").unwrap();
    let scratch: Vec<_> = records.iter().filter(|record| record.effect.directory.is_some()).collect();
    assert_eq!(scratch.len(), 2);
    for record in scratch {
        let directory = record.effect.directory.as_ref().unwrap();
        let bytes = record.result.as_ref().unwrap().bytes_freed;
        assert!(bytes > 100_000, "expected compiled output, found {bytes} bytes");
        assert!(!Path::new(&directory.path).exists());
        eprintln!("Codex scratch removed: {} ({bytes} bytes)", directory.path);
    }
    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    until(&mut runtime, |state| phase_of(state, "one") == Some(Phase::Done)).await;
    let after = available(&runtime.root);
    let records = runtime.store.workflow_cleanups("w").unwrap();
    let total: u64 = records.iter().filter_map(|r| r.result.as_ref()).map(|r| r.bytes_freed).sum();
    assert!(total > 300_000);
    let landed = super::super::coding_verbs_tests::remote_head(&runtime).await;
    assert_eq!(adapters::git(&repo, &["show", &format!("{landed}:src/main.rs")]).await.unwrap().lines().next(),
        Some("fn main() { println!(\"after\"); }"));
    eprintln!("ov-1422 native Codex disk bytes available before={before} after={after}; cleanup reported={total}; landed={landed}");
}

#[tokio::test]
async fn build_review_send_back_and_landing_release_owned_output() {
    let (dir, mut runtime) = lander("pass").await;
    let repo = runtime.repository();
    std::fs::write(repo.join(".git/info/exclude"), "target/\n/apps/android/app/build/\n").unwrap();
    use crate::workflow_runtime::scripted_adapter::{step, Adapter};
    let adapter = Adapter::of(dir.path());
    /// The step's scratch folder, which it is given empty.
    fn scratch(call: &crate::workflow_runtime::command_runner::scripted::Call) -> std::path::PathBuf {
        let scratch = std::path::PathBuf::from(call.var("FARCOOLER_SCRATCH").unwrap());
        assert!(scratch.is_dir() && std::fs::read_dir(&scratch).unwrap().next().is_none());
        scratch
    }
    adapter.before("build", step(|call| async move {
        std::fs::write(scratch(&call).join("objects"), vec![b'b'; 32 << 20]).unwrap();
        assert!(!call.path("target/bin").exists());
        std::fs::create_dir_all(call.path("target")).unwrap();
        std::fs::write(call.path("target/bin"), vec![b't'; 8 << 20]).unwrap();
        None
    }));
    adapter.before("check", step(|call| async move {
        assert_eq!(std::fs::metadata(call.path("target/bin")).unwrap().len(), 8 << 20);
        None
    }));
    adapter.before("review", step(|call| async move {
        std::fs::write(scratch(&call).join("review"), vec![b'r'; 16 << 20]).unwrap();
        None
    }));
    // Every review passes.
    adapter.after("review", step(|call| async move {
        let path = call.var("FARCOOLER_RECEIPT").unwrap();
        let mut receipt: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        receipt["passed"] = true.into();
        std::fs::write(&path, receipt.to_string()).unwrap();
        None
    }));
    adapter.before("gate", step(|call| async move {
        let logs = std::path::PathBuf::from(call.var("FARCOOLER_LANE_GATE_LOG_DIR").unwrap());
        assert!(logs.is_dir());
        std::fs::write(logs.join("gate.log"), b"log").unwrap();
        let output = call.path("apps/android/app/build/outputs/apk/debug/app-debug.apk");
        std::fs::create_dir_all(output.parent().unwrap()).unwrap();
        let mut apk = b"PK\x03\x04".to_vec();
        apk.resize(32 << 20, b'l');
        std::fs::write(&output, apk).unwrap();
        std::fs::write(output.with_file_name("output-metadata.json"), serde_json::json!({
            "version": 3, "artifactType": {"type": "APK", "kind": "Directory"},
            "applicationId": "com.example.cleanup", "variantName": "debug",
            "elements": [{"type": "SINGLE", "filters": [], "outputFile": "app-debug.apk"}],
        }).to_string()).unwrap();
        None
    }));

    let config = runtime.coding.as_mut().unwrap();
    let mut review = config.checks[0].clone();
    review.argv[2] = "review".into();
    config.reviewer = Some(CodingReviewer { identity: "reviewer".into(), command: review });
    let mut definition = batched_push(&runtime, "any", 5000);
    let mut review = runtime.configured_definition().unwrap().stages.into_iter()
        .find(|stage| stage.kind == StageKind::Review(Reviewer::Dispatch)).unwrap();
    review.progression = farcooler_workflow::Progression::Automatic;
    definition.stages.insert(3, review);

    let before = available(&runtime.root);
    at_join(&mut runtime, "one", &definition).await;
    let after_first = runtime.store.workflow_cleanups("w").unwrap();
    let scratch: Vec<_> = after_first.iter().filter(|record| record.result.as_ref().is_some_and(|result|
        matches!(result.bytes_freed, 33_554_432 | 16_777_216))).collect();
    assert_eq!(scratch.len(), 2);
    for record in scratch {
        assert!(!Path::new(&record.effect.directory.as_ref().unwrap().path).exists());
        assert_eq!(Path::new(&record.effect.directory.as_ref().unwrap().path).parent(), runtime.root.parent(),
            "test scratch stays inside the test's own directory");
    }
    let tree = runtime.item_tree("w", "one");
    assert!(!tree.join("target").exists());

    let sent_back = runtime.internal("w", Command::SendBack {
        item: "one".into(), reason: "Exercise a cold build".into(),
    }, Grant::Controller, 2).unwrap();
    assert!(sent_back.result.is_ok(), "{sent_back:?}");
    until(&mut runtime, |state| phase_of(state, "one") == Some(Phase::WaitingJoin)).await;
    assert!(!tree.join("target").exists(), "the rebuilt candidate passed its check and released target again");
    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    let state = until(&mut runtime, |state| phase_of(state, "one") == Some(Phase::Done)).await;
    let group = state.items.iter().find(|(_, item)| item.group_of.is_some()).map(|(id, _)| id)
        .or_else(|| state.archive.iter().find(|(_, item)| item.group.is_some()).map(|(id, _)| id)).unwrap();
    assert_eq!(phase_of(&state, group), Some(Phase::Done));
    let group_tree = runtime.item_tree("w", group);
    assert!(!group_tree.exists(), "the landing checkout and its build output are released together");
    let after = available(&runtime.root);
    let records = runtime.store.workflow_cleanups("w").unwrap();
    let gate_logs = records.iter().filter(|r| r.effect.item == *group)
        .find_map(|r| r.effect.directory.as_ref()).unwrap();
    assert_eq!(std::fs::read(Path::new(&gate_logs.path).join("gate.log")).unwrap(), b"log");
    let total: u64 = records.iter().filter_map(|r| r.result.as_ref()).map(|r| r.bytes_freed).sum();
    assert!(total >= (128 << 20), "build, review and landing cleanup reported {total} bytes");
    eprintln!("ov-1422 disk bytes available before={before} after={after}; cleanup reported={total}");

    let unknown = runtime.root.join("lane-gate-logs-unrecorded");
    std::fs::create_dir(&unknown).unwrap();
    runtime.release_builds_at(&["w".into()], gate_logs.retain_until_ms - 1, || Ok(())).await.unwrap();
    assert!(Path::new(&gate_logs.path).exists());
    runtime.release_builds_at(&["w".into()], gate_logs.retain_until_ms, || Ok(())).await.unwrap();
    assert!(!Path::new(&gate_logs.path).exists());
    assert!(unknown.exists());
    let board = runtime.wire_command("w", "owner", farcooler_protocol::workflow_commands::Action::Get).unwrap();
    assert!(board["build_cleanup"].as_array().unwrap().iter().any(|row|
        row["effect"]["item"] == *group && row["result"]["bytes_freed"] == 3));
}

/// A build admitted by a runner that died before it reported, with scratch output on disk:
/// its owner effect stays uncertain for good, as ov-1435's hold did (ov-1516).
async fn uncertain_build_with_scratch() -> (tempfile::TempDir, crate::workflow_runtime::Runtime, std::path::PathBuf) {
    use crate::workflow_runtime::{Runtime, coding_tests::{admitted, configured}, owned_directories::SCRATCH_ENV, tests::enqueue};
    let (dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let mut command = runtime.coding_command(&binding).unwrap();
    runtime.attach_owned_directory(&binding, &binding.effect.id, &mut command).unwrap();
    let scratch = std::path::PathBuf::from(&command.environment[SCRATCH_ENV]);
    assert!(scratch.starts_with(dir.path().canonicalize().unwrap()), "test scratch stays inside the test's directory");
    std::fs::create_dir(scratch.join("target")).unwrap();
    std::fs::write(scratch.join("target/lib.rlib"), vec![b'r'; 1 << 20]).unwrap();
    let root = runtime.root.clone();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    runtime.pump(1_000).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    assert!(scratch.join("target/lib.rlib").exists(), "an uncertain run that may still build keeps its scratch");
    (dir, runtime, scratch)
}

fn scratch_record(runtime: &crate::workflow_runtime::Runtime, scratch: &Path) -> farcooler_store::workflow_cleanup::CleanupRecord {
    runtime.store.workflow_cleanups("w").unwrap().into_iter()
        .find(|r| r.effect.directory.as_ref().is_some_and(|d| Path::new(&d.path) == scratch)).unwrap()
}

#[tokio::test]
async fn a_cancelled_build_releases_its_scratch_though_its_hold_never_reports() {
    let (_dir, mut runtime, scratch) = uncertain_build_with_scratch().await;
    runtime.internal("w", Command::Cancel { item: "one".into(), reason: None }, Grant::Controller, 1_100).unwrap();
    runtime.pump(1_200).await.unwrap();
    let item = &runtime.state("w").unwrap().unwrap().items["one"];
    assert_eq!((item.phase.clone(), item.stopping.is_some()), (Phase::Uncertain, true), "the stop can't prove the build ended");
    assert!(!scratch.exists(), "the cancelled run's scratch is released at the next cleanup round");
    let result = scratch_record(&runtime, &scratch).result.unwrap();
    assert!(result.bytes_freed >= 1 << 20 && result.skipped.is_empty(), "{result:?}");
}

#[tokio::test]
async fn an_uncertain_build_is_an_orphan_a_day_after_its_scratch_was_recorded() {
    use crate::workflow_runtime::owned_directories::ORPHAN_AGE_MS;
    let (_dir, runtime, scratch) = uncertain_build_with_scratch().await;
    let recorded = scratch_record(&runtime, &scratch).effect.directory.unwrap().retain_until_ms;
    runtime.release_builds_at(&["w".into()], recorded + ORPHAN_AGE_MS - 1, || Ok(())).await.unwrap();
    assert!(scratch.exists(), "under a day old, a live uncertain run keeps its scratch");
    runtime.release_builds_at(&["w".into()], recorded + ORPHAN_AGE_MS, || Ok(())).await.unwrap();
    assert!(!scratch.exists(), "a day old, its scratch is an orphan: {:?}", scratch_record(&runtime, &scratch).result);
}

#[tokio::test]
async fn an_open_file_keeps_an_ended_runs_scratch_until_it_closes() {
    use crate::workflow_runtime::owned_directories::ORPHAN_AGE_MS;
    let (_dir, runtime, scratch) = uncertain_build_with_scratch().await;
    let recorded = scratch_record(&runtime, &scratch).effect.directory.unwrap().retain_until_ms;
    let reader = std::fs::File::open(scratch.join("target/lib.rlib")).unwrap();
    runtime.release_builds_at(&["w".into()], recorded + ORPHAN_AGE_MS, || Ok(())).await.unwrap();
    assert!(scratch.join("target/lib.rlib").exists(), "a process with a file open in scratch holds it");
    assert!(scratch_record(&runtime, &scratch).result.is_some_and(|r| r.retry));
    drop(reader);
    runtime.release_builds_at(&["w".into()], recorded + ORPHAN_AGE_MS, || Ok(())).await.unwrap();
    assert!(!scratch.exists());
}

/// ov-1604 shortened scratch names. A record made before keeps its long one, and is still released.
#[tokio::test]
async fn scratch_recorded_under_the_older_long_name_is_still_released() {
    use crate::workflow_runtime::{coding_tests::{admitted, configured}, digest, tests::enqueue};
    use farcooler_workflow::cleanup::{CleanupEffect, OwnedDirectory};
    use std::os::unix::fs::MetadataExt;
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let id = "long-named".to_string();
    let name = digest(&(&runtime.root, &id)).replace(':', "-");
    let path = runtime.scratch_base().unwrap().join(format!("farcooler-scratch-{name}"));
    std::fs::create_dir(&path).unwrap();
    std::fs::write(path.join("lib.rlib"), "r").unwrap();
    let metadata = path.symlink_metadata().unwrap();
    runtime.store.workflow_cleanup_enqueue(&CleanupEffect { id, workspace: "w".into(), revision: 0,
        item: binding.effect.item.clone(), run: binding.effect.run.clone(), restart: None, tree: None,
        folders: Vec::new(), uncertain: false, directory: Some(OwnedDirectory {
            path: path.to_string_lossy().into_owned(), device: metadata.dev(), inode: metadata.ino(),
            owner_effect: binding.effect.id.clone(), retain_until_ms: 0 }) }).unwrap();
    runtime.internal("w", crate::workflow_runtime::Command::Cancel { item: "one".into(), reason: None },
        crate::workflow_runtime::Grant::Controller, 1_100).unwrap();
    runtime.release_builds_at(&["w".into()], crate::workflow_runtime::owned_directories::ORPHAN_AGE_MS * 2, || Ok(())).await.unwrap();
    assert!(!path.exists());
}

/// ov-1768: a builder's Rust output goes to its own folder, not the scratch in /tmp, and that folder is recorded
/// so the engine releases it when the step ends.
#[tokio::test]
async fn a_builds_cargo_target_is_a_recorded_folder_apart_from_its_scratch() {
    use crate::workflow_runtime::{coding_tests::{admitted, configured}, owned_directories::{BUILD_ENV, SCRATCH_ENV}, tests::enqueue};
    let (_dir, mut runtime) = configured(false, "pass").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let binding = admitted(&runtime).await;
    let mut command = runtime.coding_command(&binding).unwrap();
    runtime.attach_owned_directory(&binding, &binding.effect.id, &mut command).unwrap();
    let (scratch, build) = (Path::new(&command.environment[SCRATCH_ENV]), Path::new(&command.environment[BUILD_ENV]));
    assert_ne!(scratch, build);
    assert_eq!(Path::new(&command.environment["CARGO_TARGET_DIR"]), build.join("target"));
    assert_eq!(build, runtime.step_build_dir(&binding).unwrap());
    assert!(build.is_dir());
    for folder in [scratch, build] { assert_eq!(scratch_record(&runtime, folder).effect.directory.unwrap().path, folder.to_string_lossy()); }
}

/// ov-1768: two Rust builders compile into their own build folders, off /tmp, and a landing gate's /tmp admission
/// (`scripts/gate_disk.py`, which needs 4 GB free there) passes while both folders hold their output.
#[tokio::test]
async fn a_landing_gates_tmp_check_passes_while_two_rust_builders_compile() {
    use crate::workflow_runtime::{coding_tests::{admitted, configured}, owned_directories::BUILD_ENV, tests::enqueue};
    let (dir, mut runtime) = configured(false, "pass").await;
    let cache = std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join(".cache").join(format!("farcooler-ov1768-{}", std::process::id()));
    runtime.seams.build_base = Some(cache.clone());
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    let first = admitted(&runtime).await;
    let mut second = first.clone();
    second.effect.id = format!("{}-second", first.effect.id);
    let mut commands = Vec::new();
    for binding in [&first, &second] {
        let mut command = runtime.coding_command(binding).unwrap();
        runtime.attach_owned_directory(binding, &binding.effect.id, &mut command).unwrap();
        commands.push(command.environment);
    }
    // A stand-in for /tmp: a 16 GB RAM-backed disk whose free space is what the folder has not used.
    // The host's own /tmp is not read, so the test does not depend on what else is there.
    let tmp = dir.path().join("standin-tmp");
    std::fs::create_dir(&tmp).unwrap();
    let crates = dir.path().join("crates");
    let builders: Vec<_> = commands.iter().enumerate().map(|(n, environment)| {
        let project = crates.join(format!("builder-{n}"));
        std::fs::create_dir_all(project.join("src")).unwrap();
        std::fs::write(project.join("Cargo.toml"), format!("[package]\nname = \"builder-{n}\"\nversion = \"0.1.0\"\nedition = \"2021\"\n")).unwrap();
        std::fs::write(project.join("src/main.rs"), "fn main() { println!(\"built\"); }\n").unwrap();
        // Slow enough that the gate check runs while both are still compiling.
        std::fs::write(project.join("build.rs"), "fn main() { std::thread::sleep(std::time::Duration::from_secs(2)); }\n").unwrap();
        let target = std::path::PathBuf::from(&environment["CARGO_TARGET_DIR"]);
        let child = std::process::Command::new("cargo").args(["build", "--offline"]).current_dir(&project)
            .env("CARGO_TARGET_DIR", &target).env("TMPDIR", &tmp).spawn().unwrap();
        (n, target, child)
    }).collect();
    let gate_disk = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/gate_disk.py");
    let scripts = gate_disk.parent().unwrap().to_path_buf();
    let admit = |tmp: &Path| {
        let program = "import gate_disk, os, shutil, sys, collections\n\
            tmp = sys.argv[1]\n\
            used = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(tmp) for f in fs)\n\
            Usage = collections.namedtuple('Usage', 'total used free')\n\
            shutil.disk_usage = lambda path: Usage(16 << 30, used, (16 << 30) - used)\n\
            gate_disk.quota_left = lambda path: None\n\
            gate_disk.TMP = tmp\n\
            gate_disk.admit_tmp()\n";
        std::process::Command::new("python3").current_dir(&scripts).args(["-c", program]).arg(tmp).output().unwrap()
    };
    // The gate passes again and again while both builders compile, and they add nothing to /tmp.
    let mut builders = builders;
    let mut during = 0;
    while builders.iter_mut().all(|(_, _, child)| child.try_wait().unwrap().is_none()) {
        let admission = admit(&tmp);
        assert!(admission.status.success(), "{}{}", String::from_utf8_lossy(&admission.stdout), String::from_utf8_lossy(&admission.stderr));
        assert!(String::from_utf8_lossy(&admission.stdout).contains("has 16.00 GB free"));
        if builders.iter_mut().all(|(_, _, child)| child.try_wait().unwrap().is_none()) { during += 1; }
    }
    assert!(during > 0, "no admission ran while both builders were compiling");
    let mut targets = Vec::new();
    for (n, target, mut child) in builders {
        assert!(child.wait().unwrap().success());
        let binary = target.join("debug").join(format!("builder-{n}"));
        assert!(binary.is_file(), "{}", binary.display());
        // On the main disk's cache, under the folder the engine recorded, and not under /tmp.
        assert!(binary.starts_with(&cache) && !binary.starts_with("/tmp"), "{}", binary.display()); // tmp-exempt: asserts the output is not there
        targets.push(binary);
    }
    assert_ne!(targets[0], targets[1]);
    assert_eq!(std::fs::read_dir(&tmp).unwrap().count(), 0, "the builders left something in /tmp's stand-in"); // tmp-exempt: only names /tmp in a message
    let _ = std::fs::remove_dir_all(&cache);
    let _ = BUILD_ENV;
}
