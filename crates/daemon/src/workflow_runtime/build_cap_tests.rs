//! A build folder is held to target_cap_gb, and the space running builds may still take is set aside (ov-1776).
use super::*;
use super::super::builder_resources::low_disk;
use super::super::coding_tests::configured;
use super::super::machine_limits::DiskFloor;
use super::super::tests::{enqueue, finish};
use farcooler_workflow::Phase;

const MB: u64 = 1024 * 1024;

fn write(path: &Path, bytes: u64) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, vec![b'x'; bytes as usize]).unwrap();
}

/// A target with a finished incremental session, a running one and its compiled output.
fn target(dir: &Path, session: u64, output: u64) -> PathBuf {
    let target = dir.join("target");
    write(&target.join("debug/incremental/serde-1a/s-h1-abc-def/query-cache.bin"), session);
    write(&target.join("debug/incremental/serde-1a/s-h2-xyz-working/query-cache.bin"), MB);
    write(&target.join("debug/deps/libserde.rlib"), output);
    write(&target.join("debug/.cargo-lock"), 0);
    target
}

#[test]
fn a_folder_under_its_trim_line_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, MB);
    assert!(matches!(look(dir.path(), 100 * MB), Some(Look::Fine(_))));
    assert!(target.join("debug/incremental/serde-1a/s-h1-abc-def").exists());
}

/// Near the cap, the finished incremental sessions go and the running one stays: a compiler working in it carries on.
#[test]
fn near_the_cap_finished_incremental_sessions_go_and_the_build_carries_on() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), 6 * MB, MB);
    let Some(Look::Trimmed(from, to)) = look(dir.path(), 9 * MB) else { panic!("trimmed") };
    assert!(from > 8 * MB && to < 3 * MB, "{from} {to}");
    assert!(!target.join("debug/incremental/serde-1a/s-h1-abc-def").exists());
    assert!(target.join("debug/incremental/serde-1a/s-h2-xyz-working/query-cache.bin").exists());
    assert!(target.join("debug/deps/libserde.rlib").exists());
}

/// Over the cap with no cargo running there, the target is cleared but its locks stay; the build carries on.
#[test]
fn over_the_cap_with_cargo_idle_the_target_is_cleared() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, 8 * MB);
    let Some(Look::Cleared(from, to)) = look(dir.path(), 4 * MB) else { panic!("cleared") };
    assert!(from > 8 * MB && to < MB, "{from} {to}");
    assert!(!target.join("debug/deps").exists());
    assert!(target.join("debug/.cargo-lock").is_file());
}

/// Over the cap while cargo holds its lock, nothing of its output is removed: the step is to stop.
#[test]
fn over_the_cap_while_cargo_builds_the_step_is_to_stop() {
    use rustix::fs::{FlockOperation, flock};
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, 8 * MB);
    let cargo = std::fs::OpenOptions::new().write(true).open(target.join("debug/.cargo-lock")).unwrap();
    flock(&cargo, FlockOperation::NonBlockingLockExclusive).unwrap();
    assert!(matches!(look(dir.path(), 4 * MB), Some(Look::Over(size)) if size > 8 * MB));
    assert!(target.join("debug/deps/libserde.rlib").exists());
    let reason = stopped_reason(30 << 30, 10 << 30);
    assert!(reason.contains("reached 30 GB") && reason.contains("10 GB target_cap_gb") && reason.contains("stopped the step"), "{reason}");
    assert!(reason.len() < farcooler_workflow::MAX_REWORK_REASON_BYTES, "{}", reason.len());
}

/// Each running build sets aside what it may still grow: its cap less its measured size, only under this engine's base.
#[test]
fn running_builds_reserve_what_they_may_still_grow() {
    let live = LiveBuilds::default();
    let base = Path::new("/builds");
    live.set(&base.join("a"), 4 << 30, 10 << 30);
    live.set(&base.join("b"), 12 << 30, 10 << 30);
    live.set(&base.join("c"), 0, 10 << 30);
    live.set(Path::new("/elsewhere/d"), 0, 10 << 30);
    assert_eq!(live.reserved(base), 16 << 30);
    live.forget(&base.join("c"));
    assert_eq!(live.reserved(base), 6 << 30);
}

/// Dec 9 on carson: 95 GB free, four builds of a 10 GB cap, and the 71 GB build floor (61 GB for a landing check and
/// a 10 GB margin). Each build is counted from launch at its whole cap, then at what it has grown. Three start
/// together; the fourth waits on its ticket until the others' growth leaves the landing check its 61 GB, so the four
/// never take the disk under it, as on Dec 9 they took it to 61 GB in 15 minutes.
#[tokio::test]
async fn four_builds_on_carson_keep_the_disk_above_the_floor() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let base = runtime.build_base().unwrap();
    let tree = runtime.root.clone();
    let cap = 10u64 << 30;
    let floor = DiskFloor::default();
    let mut free = 95u64 << 30;
    let mut started = Vec::new();
    for build in 0..4 {
        runtime.build_free_bytes = Some(free);
        if runtime.build_short_of_space(&tree).unwrap().is_some() {
            assert_eq!(build, 3, "only the fourth waits");
            let said = runtime.low_disk(free);
            assert!(said.contains("30 GB of that is set aside"), "{said}");
            break;
        }
        let dir = base.join(format!("farcooler-build-{build}"));
        runtime.live_builds.set(&dir, 0, cap);
        started.push(dir);
        // Each started build grows to its cap, and the free space with it; the landing check keeps its need.
        assert!(free - started.len() as u64 * cap >= floor.need, "{} GB", free >> 30);
    }
    assert_eq!(started.len(), 3);
    // The running three grow, measured: 6 GB each leaves 12 GB set aside of 77 GB free, and the fourth still waits.
    for dir in &started { runtime.live_builds.set(dir, 6 << 30, cap); }
    free -= 18 << 30;
    runtime.build_free_bytes = Some(free);
    assert_eq!(runtime.build_short_of_space(&tree).unwrap(), Some(free));
    // One finishes at 9 GB and its folder goes: 77 GB free, 2 GB set aside for the other two. The fourth starts, and with
    // all three still running grown to their caps the landing check keeps its 61 GB.
    for dir in &started { runtime.live_builds.set(dir, 9 << 30, cap); }
    runtime.live_builds.forget(&started.remove(0));
    free -= 9 << 30;
    free += 9 << 30;
    runtime.build_free_bytes = Some(free);
    assert_eq!(runtime.build_short_of_space(&tree).unwrap(), None, "{} GB free", free >> 30);
    assert!(free - 2 * (1 << 30) - cap >= floor.need);
    let said = runtime.low_disk(70 << 30);
    assert!(said.contains("2 GB of that is set aside"), "{said}");
    // No running builds: today's message, unchanged.
    for dir in &started { runtime.live_builds.forget(dir); }
    assert_eq!(runtime.low_disk(70 << 30), low_disk(70 << 30, DiskFloor::default()));
}

/// A build whose folder outgrows the cap while cargo builds is stopped, and fails saying so (ov-1776).
#[tokio::test]
async fn a_build_over_its_cap_while_cargo_builds_fails_saying_so() {
    let (dir, mut runtime) = configured(false, "pass").await;
    runtime.target_cap_bytes = Some(2 * MB);
    let path = dir.path().join("adapter.py");
    let script = std::fs::read_to_string(&path).unwrap().replacen("if stage == 'build':\n", "if stage == 'build':\n    \
        import fcntl\n    profile = pathlib.Path(os.environ['CARGO_TARGET_DIR']) / 'debug'\n    \
        (profile / 'deps').mkdir(parents=True, exist_ok=True)\n    \
        lock = open(profile / '.cargo-lock', 'w')\n    fcntl.flock(lock, fcntl.LOCK_EX)\n    \
        (profile / 'deps' / 'big').write_bytes(b'x' * (8 << 20))\n    time.sleep(30)\n", 1);
    std::fs::write(&path, script).unwrap();
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Failed);
    let reason = runtime.read_get("w").unwrap()["state"]["items"]["one"]["reason"].as_str().unwrap_or_default().to_owned();
    assert!(reason.contains("target_cap_gb") && reason.contains("stopped the step"), "{reason}");
    assert_eq!(runtime.reserved_for_builds(), 0, "a stopped build no longer counts as running");
}

/// A build whose folder outgrows the cap between cargo commands is cleared, and carries on to pass.
#[tokio::test]
async fn a_build_over_its_cap_between_cargo_commands_is_cleared_and_carries_on() {
    let (dir, mut runtime) = configured(false, "pass").await;
    runtime.target_cap_bytes = Some(2 * MB);
    let path = dir.path().join("adapter.py");
    let script = std::fs::read_to_string(&path).unwrap().replacen("if stage == 'build':\n", "if stage == 'build':\n    \
        big = pathlib.Path(os.environ['CARGO_TARGET_DIR']) / 'debug' / 'deps' / 'big'\n    \
        big.parent.mkdir(parents=True, exist_ok=True)\n    big.write_bytes(b'x' * (8 << 20))\n    \
        deadline = time.monotonic() + 20\n    \
        while big.exists() and time.monotonic() < deadline: time.sleep(0.02)\n    \
        assert not big.exists(), 'the runner cleared the target'\n", 1);
    std::fs::write(&path, script).unwrap();
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Done, "{:?}", state.items["one"].failure);
}

/// Over the cap with more than the cap outside the target and cargo idle: clearing the target can't bring the folder
/// back under, so it is left as it is and the step is to stop, rather than cleared again every look (ov-1776 review).
#[test]
fn over_the_cap_outside_the_target_the_step_is_to_stop_and_the_target_stays() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, MB);
    write(&dir.path().join("bench-data/big"), 8 * MB);
    let Some(Look::OverOutside(size, outside)) = look(dir.path(), 4 * MB) else { panic!("over outside") };
    assert!(size > 8 * MB && outside >= 8 * MB && outside <= size, "{size} {outside}");
    assert!(target.join("debug/deps/libserde.rlib").exists(), "the target the build still needs stays");
    // Looked at again, the same: nothing is cleared, and the step is still to stop.
    assert!(matches!(look(dir.path(), 4 * MB), Some(Look::OverOutside(..))));
    assert!(target.join("debug/deps/libserde.rlib").exists());
    let reason = stopped_outside_reason(30 << 30, 25 << 30, 10 << 30);
    assert!(reason.contains("reached 30 GB") && reason.contains("25 GB of it is outside its target")
        && reason.contains("10 GB target_cap_gb") && reason.contains("stopped the step"), "{reason}");
    assert!(reason.len() < farcooler_workflow::MAX_REWORK_REASON_BYTES, "{}", reason.len());
}

/// With no target at all there is nothing to clear: a folder over the cap is to stop, not said to be cleared.
#[test]
fn over_the_cap_with_no_target_the_step_is_to_stop() {
    let dir = tempfile::tempdir().unwrap();
    write(&dir.path().join("out/big"), 8 * MB);
    assert!(matches!(look(dir.path(), 4 * MB), Some(Look::OverOutside(size, outside)) if size == outside && size > 4 * MB));
}

/// Over the cap outside the target but under it once the target is cleared: the target is cleared, the build carries on.
#[test]
fn over_the_cap_partly_outside_the_target_the_target_is_cleared() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, 6 * MB);
    write(&dir.path().join("bench-data/big"), 2 * MB);
    let Some(Look::Cleared(from, to)) = look(dir.path(), 4 * MB) else { panic!("cleared") };
    assert!(from > 8 * MB && to < 4 * MB, "{from} {to}");
    assert!(!target.join("debug/deps").exists());
}

/// A build that puts more than the cap in its build folder outside the target fails saying so, without its target
/// cleared over and over and the ticket told so every look (ov-1776 review).
#[tokio::test]
async fn a_build_over_its_cap_outside_its_target_fails_saying_so() {
    let (dir, mut runtime) = configured(false, "pass").await;
    runtime.target_cap_bytes = Some(2 * MB);
    let path = dir.path().join("adapter.py");
    let script = std::fs::read_to_string(&path).unwrap().replacen("if stage == 'build':\n", "if stage == 'build':\n    \
        build = pathlib.Path(os.environ['CARGO_TARGET_DIR']).parent\n    \
        (build / 'data').mkdir(parents=True, exist_ok=True)\n    \
        (build / 'data' / 'big').write_bytes(b'x' * (8 << 20))\n    time.sleep(30)\n", 1);
    std::fs::write(&path, script).unwrap();
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Failed);
    let reason = runtime.read_get("w").unwrap()["state"]["items"]["one"]["reason"].as_str().unwrap_or_default().to_owned();
    assert!(reason.contains("outside its target") && reason.contains("stopped the step"), "{reason}");
    assert_eq!(runtime.reserved_for_builds(), 0, "a stopped build no longer counts as running");
}
