use super::Ledger;
use crate::beneath::Folder;
use std::ffi::OsStr;
use crate::workflow_runtime::{Command, CodingCommand, Phase, Runtime, adapters};
use crate::workflow_runtime::coding_verbs_tests::{at_join, batched_push, command, lander_with, phase_of, until};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

const UNIT: &str = "target/debug/deps/libthird-0123456789abcdef.rlib";

/// A seed command that writes one third-party unit holding the commit it was built from, or fails.
fn seed_command(dir: &Path, fails: bool) -> CodingCommand {
    let script = dir.join(if fails { "seed-fails.sh" } else { "seed.sh" });
    let body = if fails { "echo 'seed fixture failed' >&2\nexit 3".to_string() } else { format!(
        "mkdir -p \"$FARCOOLER_SEED/{parent}\"\n/usr/bin/git rev-parse HEAD > \"$FARCOOLER_SEED/{UNIT}\"",
        parent = Path::new(UNIT).parent().unwrap().display()) };
    std::fs::write(&script, format!("#!/bin/sh\nset -e\n{body}\n")).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
    CodingCommand { argv: vec![script.to_string_lossy().into_owned()],
        environment: [("PATH".to_string(), "/usr/bin:/bin".to_string())].into(), timeout_ms: 60_000 }
}

async fn seeded(fails: bool) -> (tempfile::TempDir, Runtime) {
    let (dir, runtime) = lander_with("pass", |_| {}).await;
    let root = runtime.root.clone();
    let mut config = runtime.coding.clone().unwrap();
    config.dependency_seed = Some(seed_command(&dir.path().canonicalize().unwrap(), fails));
    std::fs::write(root.join("coding.json"), serde_json::to_vec(&config).unwrap()).unwrap();
    drop(runtime);
    let mut runtime = Runtime::open(&root).unwrap();
    // A Mac's APFS or a Linux btrfs clones for real. Linux CI's ext4 can't (ov-1524), so there the seed's files
    // are copied instead, and everything around the clone still runs; `a_disk_that_cant_clone_gets_no_seed`
    // is what the engine itself does on such a disk.
    if !runtime.seeds_clone() { runtime.seams.seed_clone = Some(copy_tree); }
    (dir, runtime)
}

fn copy_tree(from: &Folder, name: &OsStr, to: &Folder) -> std::io::Result<()> {
    super::walk_tree(from, name, to, super::DEEPEST, &|mut from, mut to| std::io::copy(&mut from, &mut to).map(drop))
}

async fn head(runtime: &Runtime) -> String {
    adapters::git(&runtime.repository(), &["rev-parse", runtime.landing_ref()]).await.unwrap()
}

fn seeds(runtime: &Runtime) -> Vec<String> {
    let mut names: Vec<_> = std::fs::read_dir(runtime.root.join(super::SEEDS)).unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

async fn seed_now(runtime: &Runtime, commit: &str) {
    runtime.refresh_seed(commit).expect("a seed starts").await.unwrap();
}

#[tokio::test]
async fn a_landing_seeds_the_next_builds_scratch_and_retires_the_old_seed() {
    let (dir, mut runtime) = seeded(false).await;
    let base = head(&runtime).await;
    seed_now(&runtime, &base).await;
    assert_eq!(runtime.seed_ledger().unwrap(), Ledger { current: Some(base.clone()), ..Ledger::default() });
    assert_eq!(seeds(&runtime), [base.clone(), format!("{base}.log"), "ledger.json".into()]);
    assert!(runtime.refresh_seed(&base).is_none(), "a commit with a seed is not built again");

    // The build stage records what its build folder held when the agent started.
    let seen = dir.path().join("seen");
    let noted = seen.clone();
    use crate::workflow_runtime::scripted_adapter::{step, Adapter};
    Adapter::of(dir.path()).before("build", step(move |call| {
        let unit = PathBuf::from(call.var("FARCOOLER_BUILD_DIR").unwrap()).join(UNIT);
        let held = std::fs::read_to_string(&unit).unwrap_or_else(|_| "cold\n".into());
        use std::io::Write;
        std::fs::OpenOptions::new().append(true).create(true).open(&noted).unwrap().write_all(held.as_bytes()).unwrap();
        if unit.exists() { std::fs::write(&unit, "written by the builder").unwrap(); }
        async { None }
    }));

    let definition = batched_push(&runtime, "any", 5000);
    at_join(&mut runtime, "one", &definition).await;
    assert_eq!(std::fs::read_to_string(&seen).unwrap(), format!("{base}\n"));
    assert_eq!(std::fs::read_to_string(runtime.root.join(super::SEEDS).join(&base).join(UNIT)).unwrap(), format!("{base}\n"),
        "a builder writes to its own clone, never to the seed");

    assert!(command(&runtime, Command::Queue { item: "one".into() }).result.is_ok());
    until(&mut runtime, |state| phase_of(state, "one") == Some(Phase::Done)).await;
    let landed = crate::workflow_runtime::coding_verbs_tests::remote_head(&runtime).await;
    assert_ne!(landed, base);
    // The seed records itself as current before it removes the retired seeds, so wait for both.
    for _ in 0..400 {
        let ledger = runtime.seed_ledger().unwrap();
        if ledger.current.as_deref() == Some(landed.as_str()) && ledger.retired.is_empty() { break; }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    let ledger = runtime.seed_ledger().unwrap();
    assert_eq!(ledger.current.as_deref(), Some(landed.as_str()), "the landing started a seed of the landed commit");
    assert!(ledger.retired.is_empty(), "{ledger:?}");
    assert!(!runtime.root.join(super::SEEDS).join(&base).exists(), "the previous seed went once the new one was ready");
    assert!(!runtime.root.join(super::SEEDS).join(format!("{landed}.checkout")).exists());

    at_join(&mut runtime, "two", &definition).await;
    assert_eq!(std::fs::read_to_string(&seen).unwrap(), format!("{base}\n{landed}\n"));
}

#[tokio::test]
async fn a_failed_seed_leaves_builders_cold_and_is_not_rebuilt_for_the_same_commit() {
    use super::super::admission_tests::{factory, receipt, request};
    use farcooler_protocol::{accepts::WORKFLOW_PLAN, v1::{Plan, Scope}, workflow_commands::Action};
    use farcooler_transport::{Handler, Peer};

    let (_dir, runtime) = seeded(true).await;
    let base = head(&runtime).await;
    seed_now(&runtime, &base).await;
    let ledger = runtime.seed_ledger().unwrap();
    assert_eq!(ledger.current, None);
    assert!(ledger.retired.is_empty(), "{ledger:?}");
    assert_eq!(seeds(&runtime), [format!("{base}.log"), "ledger.json".into()], "failed build output was removed");
    assert!(runtime.refresh_seed(&base).is_none(), "the same commit isn't tried again");

    let scratch = runtime.root.parent().unwrap().join("scratch");
    std::fs::create_dir(&scratch).unwrap();
    runtime.seed_scratch(&scratch, &base).await;
    assert_eq!(std::fs::read_dir(&scratch).unwrap().count(), 0, "with no seed the build starts cold");

    let (_service_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    // Read through a fresh runtime so the reason still reaches the Plan after a restart.
    let root = runtime.root.clone();
    drop(runtime);
    let reopened = Runtime::open(&root).unwrap();
    let rpc = factory(&svc, &reopened, Peer { client_id: None, scope: Scope::Control }, None);
    let mut req = request(workspace, &Action::Get);
    req.accepts.push(WORKFLOW_PLAN.into());
    let raw = receipt(&rpc.handle(req).await);
    let plan = farcooler_client::plan_json::with_workflow_state(&Plan::default(), workspace,
        Some(async { Ok(raw) })).await.unwrap();
    let warning = plan["dependency_seed_warning"].as_str().expect("seed failure in Plan");
    assert!(warning.contains("Dependency seed failed") && warning.contains("status 3: seed fixture failed")
        && warning.contains("Builders start cold."), "{warning}");
}

#[tokio::test]
async fn a_seed_waits_until_a_landing_check_keeps_its_need_beside_a_full_seed() {
    use super::super::{builder_resources::SEED_PEAK, machine_limits::DiskFloor};
    // A full seed and the margin still leave a landing check its 61 GB.
    let floor = DiskFloor::default();
    let (min_free, seed_min_free) = (floor.min_free(), floor.seed_min_free());
    assert_eq!((floor.need, SEED_PEAK, floor.margin, seed_min_free), (61 << 30, 14 << 30, 10 << 30, 85 << 30));
    let (_dir, mut runtime) = seeded(false).await;
    let base = head(&runtime).await;
    // Room for a builder is not room for a seed, nor is a byte short of the seed's own need.
    for free in [min_free, seed_min_free - 1] {
        runtime.seams.build_free_bytes = Some(free);
        seed_now(&runtime, &base).await;
        assert_eq!(runtime.seed_ledger().unwrap(), Ledger::default(), "a seed started with {free} bytes free");
        assert!(seeds(&runtime).is_empty(), "nothing was made: {:?}", seeds(&runtime));
        assert!(runtime.seed_warning().unwrap().contains("waiting for disk space"));
    }
    runtime.seams.build_free_bytes = Some(seed_min_free);
    seed_now(&runtime, &base).await;
    assert_eq!(runtime.seed_ledger().unwrap().current, Some(base));
    assert!(runtime.seed_warning().is_none());
}

/// Make the seed command record the limits it received, and give how to read them.
fn record_limits(dir: &Path) -> impl Fn() -> String {
    let script = dir.canonicalize().unwrap().join("seed.sh");
    let seen = dir.join("seed-limits");
    let text = std::fs::read_to_string(&script).unwrap() + &format!(
        "echo \"${{CARGO_BUILD_JOBS:--}} ${{HEAVY_LOAD_LIMIT:--}}\" > '{}'\n", seen.display());
    std::fs::write(&script, text).unwrap();
    move || std::fs::read_to_string(&seen).map(|s| s.trim().to_string()).unwrap_or_default()
}

/// The seed builds with the jobs a step's build would get (ov-1843): the workflow's, else the command's own,
/// else the machine's default. Before this it got none, and cargo used every core.
#[tokio::test]
async fn ov_1843_the_seed_command_runs_with_the_machines_build_jobs() {
    use farcooler_workflow::machine::{Machine, MachineSize};
    for (workflow, command, expected) in [
        (None, None, "3 -"),
        (None, Some("5"), "5 -"),
        (Some(Machine { build_jobs: Some(2), load_limit: Some(30), ..Default::default() }), Some("5"), "2 30"),
    ] {
        let (dir, mut runtime) = seeded(false).await;
        let seen = record_limits(dir.path());
        runtime.machine_size = MachineSize { cores: 8, memory_gib: 64, disk_gib: 926 };
        runtime.machine = workflow;
        if let Some(jobs) = command {
            let seed = runtime.coding.as_mut().unwrap().dependency_seed.as_mut().unwrap();
            seed.environment.insert("CARGO_BUILD_JOBS".into(), jobs.into());
        }
        let base = head(&runtime).await;
        seed_now(&runtime, &base).await;
        assert_eq!(seen(), expected);
        assert_eq!(runtime.seed_ledger().unwrap().current, Some(base));
    }
}

/// At or over the load limit the seed neither checks out nor runs; it starts at the first reading under it.
#[tokio::test]
async fn ov_1843_the_seed_waits_while_the_load_is_over_the_limit() {
    use farcooler_workflow::machine::Machine;
    use std::sync::{Arc, Mutex};
    let (dir, mut runtime) = seeded(false).await;
    let seen = record_limits(dir.path());
    runtime.machine = Some(Machine { load_limit: Some(24), ..Default::default() });
    let base = head(&runtime).await;
    let folder = runtime.root.join(super::SEEDS);
    let (checkout, ran) = (folder.join(format!("{base}.checkout")), dir.path().join("seed-limits"));
    // What each reading found already started.
    let readings = Arc::new(Mutex::new(Vec::new()));
    let log = readings.clone();
    runtime.seams.seed_load = Some(Arc::new(move || {
        let mut log = log.lock().unwrap();
        log.push(checkout.exists() || ran.exists());
        Some([30.0, 24.0, 27.5, 23.9][(log.len() - 1).min(3)])
    }));
    seed_now(&runtime, &base).await;
    assert_eq!(*readings.lock().unwrap(), [false; 4], "it looked until the load fell, with nothing started meanwhile");
    assert!(!seen().is_empty(), "then the command ran");
    assert_eq!(runtime.seed_ledger().unwrap().current, Some(base));
}

#[tokio::test]
async fn only_folders_the_ledger_names_are_removed_and_never_while_open() {
    let (_dir, runtime) = seeded(false).await;
    let base = head(&runtime).await;
    seed_now(&runtime, &base).await;
    let folder = runtime.root.join(super::SEEDS);
    let unrecorded = folder.join("not-ours");
    std::fs::create_dir(&unrecorded).unwrap();
    let outside: PathBuf = runtime.root.join("outside-the-seed-folder");
    std::fs::create_dir(&outside).unwrap();
    let open = folder.join("open.partial");
    std::fs::create_dir(&open).unwrap();
    let held = std::fs::File::create(open.join("held")).unwrap();
    let text = |p: &Path| p.to_string_lossy().into_owned();
    runtime.write_seed_ledger(&Ledger {
        current: Some(base.clone()), retired: vec![text(&outside), text(&open)], ..Ledger::default()
    }).unwrap();

    runtime.remove_retired_seeds().await;
    assert!(outside.exists(), "a ledger entry outside the seed folder is left alone");
    assert!(unrecorded.exists(), "a folder the ledger never named is left alone");
    assert!(open.exists(), "an open file keeps a retired folder");
    assert_eq!(runtime.seed_ledger().unwrap().retired, [text(&open)], "the entry outside is dropped from the ledger, the open one kept");

    drop(held);
    runtime.remove_retired_seeds().await;
    assert!(!open.exists());
    assert_eq!(runtime.seed_ledger().unwrap(), Ledger { current: Some(base.clone()), ..Ledger::default() });
    assert!(folder.join(&base).exists(), "the current seed stays");
}

/// Ending the seed command ends its process group, not a process in a session of its own, which can still write the
/// folder it was given. What it puts there later reaches no builder, and leads the engine nowhere (ov-2140).
#[tokio::test]
async fn a_process_the_seed_command_left_cannot_change_the_seed() {
    let (dir, mut runtime) = seeded(false).await;
    let base = dir.path().canonicalize().unwrap();
    let (go, done, end, owners) = (base.join("go"), base.join("done"), base.join("end"), base.join("owners"));
    std::fs::create_dir_all(owners.join("debug")).unwrap();
    std::fs::write(owners.join("debug/login"), "the owner's").unwrap();
    // At most a minute each, so that a failed test leaves nothing running.
    let wait = |path: &Path| format!("i=0; while [ ! -e '{}' ] && [ $i -lt 1200 ]; do sleep 0.05; i=$((i+1)); done", path.display());
    let (left, script) = (base.join("left.sh"), base.join("seed.sh"));
    std::fs::write(&left, format!("cd \"$FARCOOLER_SEED\"\n{}\nrm -r target\nln -s '{}' target\n: > '{}'\n{}\n",
        wait(&go), owners.display(), done.display(), wait(&end))).unwrap();
    let python = "import os,sys; os.fork() and os._exit(0); os.setsid(); os.execv('/bin/sh', ['sh', sys.argv[1]])";
    let text = std::fs::read_to_string(&script).unwrap() + &format!(
        "/usr/bin/python3 -c \"{python}\" '{}' </dev/null >/dev/null 2>&1\n", left.display());
    std::fs::write(&script, text).unwrap();
    runtime.coding.as_mut().unwrap().dependency_seed.as_mut().unwrap().timeout_ms = 60_000;

    let commit = head(&runtime).await;
    seed_now(&runtime, &commit).await;
    let partial = runtime.seed_partial(&commit).to_string_lossy().into_owned();
    let ledger = runtime.seed_ledger().unwrap();
    assert_eq!(ledger, Ledger { current: Some(commit.clone()), retired: vec![partial.clone()], ..Ledger::default() },
        "the folder a process still has open is kept, and isn't the seed");
    std::fs::write(&go, "").unwrap();
    for _ in 0..1200 { if done.exists() { break; } tokio::time::sleep(std::time::Duration::from_millis(50)).await; }
    assert!(done.exists() && Path::new(&partial).join("target").is_symlink(), "the process put its link there");

    let scratch = runtime.root.parent().unwrap().join("scratch");
    std::fs::create_dir(&scratch).unwrap();
    runtime.seed_scratch(&scratch, &commit).await;
    assert_eq!(std::fs::read_to_string(scratch.join(UNIT)).unwrap(), format!("{commit}\n"));
    assert!(!scratch.join("target").is_symlink() && !scratch.join("target/debug/login").exists());

    std::fs::write(&end, "").unwrap();
    for _ in 0..200 {
        runtime.remove_retired_seeds().await;
        if runtime.seed_ledger().unwrap().retired.is_empty() { break; }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(!Path::new(&partial).exists(), "it goes once nothing has it open");
    assert!(owners.join("debug/login").exists(), "and nothing its link led to");
}

/// A clone follows no link, in what it reads or on the way to where it writes, and doesn't go down without end.
#[test]
fn a_clone_follows_no_link_and_has_a_depth() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().canonicalize().unwrap();
    for folder in ["from", "to", "owners"] { std::fs::create_dir(base.join(folder)).unwrap(); }
    std::fs::write(base.join("owners/login"), "the owner's").unwrap();
    for (link, to) in [("from/folder", "owners"), ("from/file", "owners/login"), ("led", "to")] { symlink(base.join(to), base.join(link)).unwrap(); }
    let (from, to) = (Folder::at(&base.join("from")).unwrap(), Folder::at(&base.join("to")).unwrap());
    for name in ["folder", "file"] {
        copy_tree(&from, OsStr::new(name), &to).unwrap();
        assert!(base.join("to").join(name).is_symlink(), "{name} is still a link");
        assert!(copy_tree(&from, OsStr::new(name), &to).is_err(), "{name} is there already");
    }
    assert!(Folder::at(&base.join("led")).is_err());
    let deep = |folders: usize| (0..folders).fold(PathBuf::from("from"), |path, _| path.join("d"));
    std::fs::create_dir_all(base.join(deep(super::DEEPEST + 1))).unwrap();
    assert!(copy_tree(&from, OsStr::new("d"), &to).unwrap_err().to_string().contains("too deep"));
}

#[tokio::test]
async fn a_disk_that_cant_clone_gets_no_seed() {
    let (_dir, mut runtime) = seeded(false).await;
    runtime.seams.seed_clone = Some(|_, _, _| Err(std::io::Error::from_raw_os_error(libc::EOPNOTSUPP)));
    let base = head(&runtime).await;
    assert!(runtime.refresh_seed(&base).is_none(), "no seed starts where builders couldn't clone it");
    assert!(runtime.seed_warning().unwrap().contains("disk that can clone files"));
    assert_eq!(runtime.seed_ledger().unwrap(), Ledger::default());
    assert!(seeds(&runtime).is_empty(), "nothing was built and the probe left nothing: {:?}", seeds(&runtime));

    let scratch = runtime.root.parent().unwrap().join("scratch");
    std::fs::create_dir(&scratch).unwrap();
    runtime.seed_scratch(&scratch, &base).await;
    assert_eq!(std::fs::read_dir(&scratch).unwrap().count(), 0, "the build starts cold");
    assert!(seeds(&runtime).is_empty(), "a build start doesn't start a seed either");
}

#[test]
fn a_seed_tree_keeps_its_folders_links_files_and_times() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().canonicalize().unwrap();
    let from = base.join("from");
    std::fs::create_dir_all(from.join("target/debug/deps")).unwrap();
    std::fs::write(from.join("target/debug/deps/unit.rlib"), "unit").unwrap();
    std::os::unix::fs::symlink("deps/unit.rlib", from.join("target/debug/link")).unwrap();
    std::fs::set_permissions(from.join("target/debug"), std::fs::Permissions::from_mode(0o750)).unwrap();
    let then = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
    let timed = ["target/debug/deps/unit.rlib", "target/debug/deps", "target/debug"];
    for path in timed {
        std::fs::File::open(from.join(path)).unwrap().set_times(std::fs::FileTimes::new().set_modified(then)).unwrap();
    }
    let to = base.join("to");
    std::fs::create_dir(&to).unwrap();
    copy_tree(&Folder::at(&from).unwrap(), OsStr::new("target"), &Folder::at(&to).unwrap()).unwrap();
    assert_eq!(std::fs::read_to_string(to.join("target/debug/deps/unit.rlib")).unwrap(), "unit");
    assert_eq!(std::fs::read_link(to.join("target/debug/link")).unwrap(), Path::new("deps/unit.rlib"));
    assert_eq!(std::fs::metadata(to.join("target/debug")).unwrap().permissions().mode() & 0o777, 0o750);
    // Cargo judges a cloned unit by these (ov-1817).
    for path in timed {
        assert_eq!(std::fs::metadata(to.join(path)).unwrap().modified().unwrap(), then, "{path}");
    }
}
