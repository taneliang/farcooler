use crate::workflow_runtime::{Runtime, build_cleanup::CleanupTestProbe, coding_tests::configured};
use std::collections::BTreeSet;
use std::os::unix::{fs::PermissionsExt, process::CommandExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const IDLE: Duration = Duration::from_secs(30 * 60);

/// A runtime whose scratch base is a folder of its own, so a sweep sees only what a test made.
async fn sweeper() -> (tempfile::TempDir, Runtime, PathBuf) {
    let (dir, mut runtime) = configured(false, "pass").await;
    let base = dir.path().canonicalize().unwrap().join("scratch-base");
    std::fs::create_dir(&base).unwrap();
    runtime.seams.scratch_base = Some(base.clone());
    (dir, runtime, base)
}

fn scratch_name(fill: char) -> String { format!("farcooler-scratch-{}", String::from(fill).repeat(16)) }

fn folder(base: &Path, name: &str) -> PathBuf {
    let path = base.join(name);
    std::fs::create_dir(&path).unwrap();
    path
}

fn age(path: &Path, modified: SystemTime) {
    std::fs::File::open(path).unwrap().set_modified(modified).unwrap();
}

/// A time at which everything made so far has been idle long enough.
fn later() -> SystemTime { SystemTime::now() + IDLE + Duration::from_secs(60) }

#[tokio::test]
async fn an_engine_scratch_folder_goes_at_half_an_hour_idle_and_not_before() {
    let (_dir, runtime, base) = sweeper().await;
    let (old, young) = (folder(&base, &scratch_name('a')), folder(&base, &scratch_name('b')));
    let at = SystemTime::now();
    age(&old, at - IDLE);
    age(&young, at - IDLE + Duration::from_secs(1));
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), at).await.unwrap(), 1);
    assert!(!old.exists(), "idle for half an hour");
    assert!(young.exists(), "a second short of it");
}

#[tokio::test]
async fn only_folders_with_the_engines_own_scratch_name_are_swept() {
    let (_dir, runtime, base) = sweeper().await;
    let hex = "a".repeat(64);
    let others: Vec<_> = [
        "build".to_string(), "farcooler-scratch-".into(), format!("farcooler-scratch-{hex}"),
        format!("farcooler-scratch-wf1-{}", &hex[1..]), format!("farcooler-scratch-wf1-{hex}a"),
        format!("farcooler-scratch-wf1-{}", "A".repeat(64)), format!("farcooler-scratch-wf1-{}", "g".repeat(64)),
        format!("farcooler-scratch-wf1-{hex}-copy"), format!("old-farcooler-scratch-wf1-{hex}"),
        format!("farcooler-scratch-{}", &hex[..15]), format!("farcooler-scratch-{}", &hex[..17]),
        format!("farcooler-scratch-{}", "A".repeat(16)),
        format!("output-wf1-{hex}"),
    ].iter().map(|name| folder(&base, name)).collect();
    let file = base.join(scratch_name('d'));
    std::fs::write(&file, "").unwrap();
    let target = folder(&base, "linked-to");
    let link = base.join(scratch_name('e'));
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let swept = folder(&base, &scratch_name('f'));
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 1);
    assert!(!swept.exists());
    for kept in others.iter().chain([&file, &target]) {
        assert!(kept.exists(), "{kept:?}");
    }
    assert!(link.symlink_metadata().is_ok(), "a link with a scratch name stays");
}

/// The ov-1738 orphan: build output in a folder that no record names.
#[tokio::test]
async fn a_full_folder_no_run_owns_is_removed_and_its_links_are_not_followed() {
    let (_dir, runtime, base) = sweeper().await;
    let orphan = folder(&base, &scratch_name('a'));
    std::fs::create_dir_all(orphan.join("target/debug")).unwrap();
    std::fs::write(orphan.join("target/debug/farcoolerd"), "output").unwrap();
    let outside = folder(&base, "outside");
    std::fs::write(outside.join("kept"), "").unwrap();
    std::os::unix::fs::symlink(&outside, orphan.join("link")).unwrap();
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 1);
    assert!(!orphan.exists());
    assert!(outside.join("kept").exists());
}

#[tokio::test]
async fn a_folder_with_anything_changed_in_the_last_half_hour_stays() {
    let (_dir, runtime, base) = sweeper().await;
    let busy = folder(&base, &scratch_name('a'));
    std::fs::create_dir(busy.join("logs")).unwrap();
    let log = busy.join("logs/stress.log");
    std::fs::write(&log, "line").unwrap();
    let at = SystemTime::now();
    for path in [&busy, &busy.join("logs")] { age(path, at - IDLE * 2); }
    age(&log, at - Duration::from_secs(60));
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), at).await.unwrap(), 0);
    assert!(log.exists(), "written a minute ago, deep in an old folder");
}

/// Another engine's live step: this one has no record of it, and no file of it need be open.
#[tokio::test]
async fn a_folder_a_process_names_stays_until_the_process_ends() {
    let (_dir, runtime, base) = sweeper().await;
    let [environment, argument] = ['a', 'b'].map(|fill| folder(&base, &scratch_name(fill)));
    std::fs::write(environment.join("output"), "").unwrap();
    let holders = (
        // This test program, not `/bin/sleep`: macOS hides the environment of its own programs.
        Holder(std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "workflow_runtime::build::scratch_sweep::tests::hold_for_the_sweep"])
            .env(HOLD, "1").env("FARCOOLER_SCRATCH", &environment)
            .stdout(std::process::Stdio::null()).spawn().unwrap()),
        Holder(std::process::Command::new("/bin/sh").args(["-c", "sleep 600; :"]).arg(&argument)
            .process_group(0).spawn().unwrap()),
    );
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 0);
    assert!(environment.exists() && argument.exists());
    drop(holders);
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 2);
}

const HOLD: &str = "FARCOOLER_SWEEP_TEST_HOLD";

/// The process the test above starts. In an ordinary run it returns at once.
#[test]
fn hold_for_the_sweep() {
    if std::env::var_os(HOLD).is_some() { std::thread::sleep(Duration::from_secs(600)); }
}

#[tokio::test]
async fn a_full_folder_a_process_has_a_file_open_in_stays() {
    let (_dir, runtime, base) = sweeper().await;
    let held = folder(&base, &scratch_name('a'));
    std::fs::write(held.join("log"), "").unwrap();
    let handle = std::fs::File::open(held.join("log")).unwrap();
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 0);
    assert!(held.join("log").exists());
    drop(handle);
}

/// Killed on drop, so a failed assertion leaves no process behind.
struct Holder(std::process::Child);
impl Drop for Holder {
    fn drop(&mut self) {
        if let Some(group) = rustix::process::Pid::from_raw(self.0.id() as i32) {
            let _ = rustix::process::kill_process_group(group, rustix::process::Signal::KILL);
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test]
async fn a_folder_a_process_works_in_or_has_open_stays_until_it_lets_go() {
    let (_dir, runtime, base) = sweeper().await;
    let [working, open, free] = ['a', 'b', 'c'].map(|fill| folder(&base, &scratch_name(fill)));
    let holder = Holder(std::process::Command::new("/bin/sleep").arg("600").current_dir(&working).spawn().unwrap());
    let handle = std::fs::File::open(&open).unwrap();
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 1);
    assert!(!free.exists(), "a held neighbor doesn't keep a free folder");
    assert!(working.exists(), "a process's working directory");
    assert!(open.exists(), "a folder a process has open");
    drop((holder, handle));
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 2);
    assert!(!working.exists() && !open.exists());
}

#[tokio::test]
async fn a_folder_a_pending_record_names_is_left_to_the_record() {
    let (_dir, runtime, base) = sweeper().await;
    let recorded = folder(&base, &scratch_name('a'));
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::from([recorded.clone()]), later()).await.unwrap(), 0);
    assert!(recorded.exists());
}

#[tokio::test]
async fn nothing_goes_when_the_open_file_check_cannot_answer() {
    for script in [
        "exit 2",
        "echo 'lsof: cannot read the process table' >&2; exit 1",
        // A holder reported under a name the sweep didn't ask about.
        "printf 'p1\\nfcwd\\nn/elsewhere\\n'; exit 1",
        // Success means every name was found open, so no names can't be read as none held.
        "exit 0",
    ] {
        let (dir, mut runtime, base) = sweeper().await;
        let swept = folder(&base, &scratch_name('a'));
        let program = dir.path().join("lsof");
        std::fs::write(&program, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        runtime.seams.cleanup_test_probe = Some(CleanupTestProbe { program, walking: Default::default() });
        assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 0, "{script}");
        assert!(swept.exists(), "{script}");
    }
}

#[tokio::test]
async fn the_runner_sweeps_at_start_and_again_every_ten_minutes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let store = std::sync::Arc::new(farcooler_store::Store::open(root.join("farcooler.db")).unwrap());
    let mut runtime = Runtime::open_service(&root.join("engine"), store).unwrap();
    let base = root.join("scratch-base");
    std::fs::create_dir(&base).unwrap();
    runtime.seams.scratch_base = Some(base.clone());
    let long_ago = SystemTime::now() - IDLE - Duration::from_secs(60);
    let make = |fill| { let path = folder(&base, &scratch_name(fill)); age(&path, long_ago); path };

    // A pending record keeps its folder: its owner isn't known to have ended.
    let recorded = make('a');
    runtime.store.workflow_cleanup_enqueue(&farcooler_workflow::cleanup::CleanupEffect {
        id: "recorded".into(), workspace: "w".into(), revision: 0, item: "one".into(), run: "run".into(),
        restart: None, tree: None, folders: Vec::new(), uncertain: false,
        directory: Some(farcooler_workflow::cleanup::OwnedDirectory { path: recorded.to_string_lossy().into_owned(),
            device: 0, inode: 0, owner_effect: "missing".into(), retain_until_ms: 0 }),
    }).unwrap();

    let at_start = make('b');
    runtime.pump(1).await.unwrap();
    assert!(!at_start.exists(), "swept at runner start");
    assert!(recorded.exists());

    let later = make('c');
    runtime.pump(2).await.unwrap();
    assert!(later.exists(), "not on every cleanup round");
    let due = runtime.next_scratch_sweep.unwrap();
    let wait = due.saturating_duration_since(tokio::time::Instant::now());
    assert!(wait <= Duration::from_secs(600) && wait > Duration::from_secs(500), "every ten minutes: {wait:?}");
    assert!(IDLE + Duration::from_secs(600) < Duration::from_secs(3600), "gone within the hour");
    runtime.next_scratch_sweep = Some(tokio::time::Instant::now());
    runtime.pump(3).await.unwrap();
    assert!(!later.exists(), "swept again once it is due");
}

/// One sweep of a real scratch base, with the folders to keep listed one per line in
/// `FARCOOLER_SWEEP_KEEP` (a runner's pending recorded paths).
#[tokio::test]
#[ignore = "deletes from the base named by FARCOOLER_SWEEP_BASE"]
async fn one_sweep_of_a_named_scratch_base() {
    let base = PathBuf::from(std::env::var_os("FARCOOLER_SWEEP_BASE").expect("scratch base")).canonicalize().unwrap();
    let keep: BTreeSet<_> = std::fs::read_to_string(std::env::var_os("FARCOOLER_SWEEP_KEEP").expect("keep list"))
        .unwrap().lines().filter(|line| !line.is_empty()).map(PathBuf::from).collect();
    let count = || std::fs::read_dir(&base).unwrap().filter_map(std::result::Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().starts_with("farcooler-scratch-")).count();
    let (_dir, mut runtime, _) = sweeper().await;
    runtime.seams.scratch_base = Some(base.clone());
    let before = count();
    let started = std::time::Instant::now();
    let removed = runtime.sweep_unowned_scratch(&keep, SystemTime::now()).await.unwrap();
    eprintln!("scratch folders before={before} removed={removed} after={} kept-by-record={} took={:?}",
        count(), keep.len(), started.elapsed());
}

/// Folders made before ov-1604 shortened the name still go.
#[tokio::test]
async fn a_folder_with_the_older_long_scratch_name_is_still_swept() {
    let (_dir, runtime, base) = sweeper().await;
    let old = folder(&base, &format!("farcooler-scratch-wf1-{}", "a".repeat(64)));
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 1);
    assert!(!old.exists());
}

#[tokio::test]
async fn an_idle_build_folder_on_the_main_disk_goes_too() {
    let (dir, mut runtime, _base) = sweeper().await;
    let build_base = dir.path().canonicalize().unwrap().join("builds-base");
    runtime.seams.build_base = Some(build_base.clone());
    // Not made yet: nothing to sweep, and no error.
    assert_eq!(runtime.sweep_unowned_scratch(&BTreeSet::new(), later()).await.unwrap(), 0);
    std::fs::create_dir(&build_base).unwrap();
    let (old, kept, other) = (folder(&build_base, "farcooler-build-aaaaaaaaaaaaaaaa"),
        folder(&build_base, "farcooler-build-bbbbbbbbbbbbbbbb"), folder(&build_base, "farcooler-build-short"));
    std::fs::write(old.join("target"), vec![0u8; 1024]).unwrap();
    let keep = BTreeSet::from([kept.clone()]);
    assert_eq!(runtime.sweep_unowned_scratch(&keep, later()).await.unwrap(), 1);
    assert!(!old.exists() && kept.exists() && other.exists());
}
