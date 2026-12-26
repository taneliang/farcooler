//! A build folder is held to target_cap_gb, and the space running builds may still take is set aside (ov-1776).
use super::*;
use super::super::builder_resources::low_disk;
use super::super::coding_tests::configured;
use super::super::scripted_adapter::{step, Adapter};
use super::super::concurrency_tests::enqueue_item;
use super::super::machine_limits::DiskFloor;
use super::super::tests::{enqueue, finish};
use farcooler_workflow::Phase;

const MB: u64 = 1024 * 1024;

thread_local! {
    /// Called with each path in the target just before it is removed: what a step does at that moment.
    #[allow(clippy::type_complexity)]
    pub(super) static BEFORE_REMOVAL: std::cell::RefCell<Option<Box<dyn FnMut(&Path)>>> = const { std::cell::RefCell::new(None) };
}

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
    write(&target.join("debug/.cargo-build-lock"), 0);
    target
}

#[test]
fn a_folder_under_its_trim_line_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, MB);
    assert!(matches!(look(&dir.path().canonicalize().unwrap(), 100 * MB), Some(Look::Fine(_))));
    assert!(target.join("debug/incremental/serde-1a/s-h1-abc-def").exists());
}

/// Near the cap, the finished incremental sessions go and the running one stays: a compiler working in it carries on.
#[test]
fn near_the_cap_finished_incremental_sessions_go_and_the_build_carries_on() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), 6 * MB, MB);
    let Some(Look::Trimmed(from, to)) = look(&dir.path().canonicalize().unwrap(), 9 * MB) else { panic!("trimmed") };
    assert!(from >= 8 * MB && to < 3 * MB, "{from} {to}");
    assert!(!target.join("debug/incremental/serde-1a/s-h1-abc-def").exists());
    assert!(target.join("debug/incremental/serde-1a/s-h2-xyz-working/query-cache.bin").exists());
    assert!(target.join("debug/deps/libserde.rlib").exists());
}

/// Over the cap with no cargo running there, the target is cleared but its locks stay; the build carries on.
#[test]
fn over_the_cap_with_cargo_idle_the_target_is_cleared() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, 8 * MB);
    let Some(Look::Cleared(from, to)) = look(&dir.path().canonicalize().unwrap(), 4 * MB) else { panic!("cleared") };
    assert!(from > 8 * MB && to < MB, "{from} {to}");
    assert!(!target.join("debug/deps").exists());
    assert!(target.join("debug/.cargo-lock").is_file() && target.join("debug/.cargo-build-lock").is_file());
}

/// The build folders may be beneath one the runner can enter and not list, as `/home` is at 0711: the target is cleared.
#[test]
fn a_target_beneath_a_folder_that_can_only_be_entered_is_cleared() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().canonicalize().unwrap().join("home");
    let target = target(&home.join("me/build"), MB, 8 * MB);
    let mode = |mode| std::fs::set_permissions(&home, std::fs::Permissions::from_mode(mode)).unwrap();
    mode(0o311);
    let listed = std::fs::read_dir(&home).is_ok();
    let looked = look(&home.join("me/build"), 4 * MB);
    mode(0o755);
    assert!(!listed, "this user can list any folder, so nothing is tested");
    assert!(matches!(looked, Some(Look::Cleared(..))), "{looked:?}");
    assert!(!target.join("debug/deps").exists());
}

/// A target that is there and can't be opened wasn't cleared, and the step is told so.
#[test]
fn a_target_that_cant_be_opened_is_not_taken_for_a_cleared_one() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().canonicalize().unwrap();
    let target = target(&base.join("real/build"), MB, 8 * MB);
    std::os::unix::fs::symlink("real", base.join("led")).unwrap();
    let looked = look(&base.join("led/build"), 4 * MB);
    let Some(Look::OverUnopened(size, why)) = looked else { panic!("{looked:?}") };
    assert!(size > 8 * MB && !why.is_empty() && target.join("debug/deps/libserde.rlib").exists());
    assert!(stopped_unopened_reason(size, 4 * MB, &why).contains(&why));
}

/// The step is running while its target is cleared, and owns every folder in it. One it swaps for a link after the look
/// at it leads the runner, which sees the owner's whole home, to nothing: only what was in the target goes (ov-2140).
#[test]
fn a_folder_swapped_for_a_link_while_the_target_is_cleared_leads_nowhere() {
    use std::os::unix::fs::symlink;
    for swapped in ["target", "target/debug"] {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let (build, owners) = (base.join("build"), base.join("owners"));
        target(&build, MB, 8 * MB);
        // What the owner has, under the names the runner is about to remove.
        for kept in ["debug/deps/login", "deps/login", "debug/incremental/login", "incremental/login"] { write(&owners.join(kept), 1); }
        let (from, aside, to) = (build.join(swapped), base.join("aside"), owners.clone());
        let mut done = false;
        BEFORE_REMOVAL.set(Some(Box::new(move |path| {
            assert!(path.starts_with("debug"), "{path:?}");
            if !std::mem::replace(&mut done, true) {
                std::fs::rename(&from, &aside).unwrap();
                symlink(&to, &from).unwrap();
            }
        })));
        let looked = look(&build, 4 * MB);
        BEFORE_REMOVAL.set(None);
        assert!(build.join(swapped).is_symlink(), "the folder was swapped: {looked:?}");
        for kept in ["debug/deps/login", "deps/login", "debug/incremental/login", "incremental/login"] {
            assert!(owners.join(kept).exists(), "{kept} was removed through a link at {swapped}");
        }
    }
}

/// Links that are there from the start: nothing they lead to is trimmed, locked or cleared.
#[test]
fn a_target_full_of_links_has_only_the_links_removed() {
    use rustix::fs::{FlockOperation, flock};
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().canonicalize().unwrap();
    let (build, owners) = (base.join("build"), base.join("owners"));
    let target = target(&build, MB, 8 * MB);
    let sessions = owners.join("incremental/serde-1a/s-h1-abc-def");
    write(&sessions.join("login"), 1);
    write(&owners.join("lock"), 1);
    let lock = std::fs::File::open(owners.join("lock")).unwrap();
    flock(&lock, FlockOperation::NonBlockingLockExclusive).unwrap();
    std::fs::create_dir_all(target.join("release/incremental")).unwrap();
    symlink(&owners, target.join("linked")).unwrap();
    symlink(owners.join("incremental/serde-1a"), target.join("release/incremental/serde-1a")).unwrap();
    symlink(owners.join("lock"), target.join("release/.cargo-lock")).unwrap();
    let looked = look(&build, 4 * MB);
    assert!(matches!(looked, Some(Look::Cleared(..))), "{looked:?}");
    assert!(sessions.join("login").exists() && owners.join("lock").exists());
    assert!(!target.join("linked").is_symlink() && !target.join("release").exists() && target.join("debug/.cargo-lock").is_file());

    // The target itself is a link: nothing is cleared.
    std::fs::rename(&target, base.join("aside")).unwrap();
    symlink(&owners, &target).unwrap();
    write(&build.join("out/big"), 8 * MB);
    assert!(matches!(look(&build, 4 * MB), Some(Look::OverOutside(..))));
    assert!(sessions.join("login").exists());
}

/// Over the cap while cargo holds its lock, nothing of its output is removed: the step is to stop.
#[test]
fn over_the_cap_while_cargo_builds_the_step_is_to_stop() {
    use rustix::fs::{FlockOperation, flock};
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, 8 * MB);
    let cargo = std::fs::OpenOptions::new().write(true).open(target.join("debug/.cargo-lock")).unwrap();
    flock(&cargo, FlockOperation::NonBlockingLockExclusive).unwrap();
    assert!(matches!(look(&dir.path().canonicalize().unwrap(), 4 * MB), Some(Look::Over(size)) if size > 8 * MB));
    assert!(target.join("debug/deps/libserde.rlib").exists());
    let reason = stopped_reason(30 << 30, 10 << 30);
    assert!(reason.contains("reached 30 GB") && reason.contains("10 GB target_cap_gb") && reason.contains("stopped the step"), "{reason}");
    assert!(reason.len() < farcooler_workflow::MAX_REWORK_REASON_BYTES, "{}", reason.len());
}

/// Each running build sets aside what it may still grow: the most its folder is allowed, a quarter over the cap, less
/// its measured size, only under this engine's base. A new one counts its own too.
#[test]
fn running_builds_reserve_what_they_may_still_grow() {
    let live = LiveBuilds::default();
    let base = Path::new("/builds");
    let cap = 8 << 30;
    let _a = live.hold(&base.join("a"), cap);
    let _b = live.hold(&base.join("b"), cap);
    let c = live.hold(&base.join("c"), cap);
    let _d = live.hold(Path::new("/elsewhere/d"), cap);
    live.measured(&base.join("a"), 4 << 30);
    live.measured(&base.join("b"), 12 << 30);
    assert_eq!(live.reserved(base), 16 << 30);
    drop(c);
    assert_eq!(live.reserved(base), 6 << 30);
    // A look that outlived its watch doesn't count the folder again.
    live.measured(&base.join("c"), 1 << 30);
    assert_eq!(live.reserved(base), 6 << 30);
    // A new build needs the floor besides what the others may still grow and what it may reach itself (10 GB).
    assert!(live.reserve(base, &base.join("e"), cap, (30 << 30) - 1, 14 << 30).is_none());
    assert!(live.reserve(base, &base.join("e"), cap, 30 << 30, 14 << 30).is_some());
}

/// Admit what fits at `free`, then grow every admitted build as far as it is allowed: the floor must still be free.
fn admitted_at(runtime: &Exec, dirs: &[PathBuf], free: u64) -> usize {
    let tree = runtime.root.clone();
    let cap = runtime.target_cap_bytes();
    let mut places = Vec::new();
    for dir in dirs {
        let Ok(place) = runtime.reserve_build(dir, &tree).unwrap() else { break };
        places.push(place);
        let grown = places.len() as u64 * most(cap);
        assert!(free - grown >= runtime.disk_floor().min_free(), "{} builds at {} GB free", places.len(), free >> 30);
    }
    places.len()
}

/// Dec 9 on carson: 95 GB free, builds of a 10 GB cap, and the 71 GB build floor. Each may reach 12.5 GB, so one
/// starts; the next waits until the free space covers the floor, what the first may still grow and its own 12.5 GB.
/// Grown as far as they are allowed, the builds never take the disk under 71 GB, as on Dec 9 they took it to 61.
#[tokio::test]
async fn four_builds_on_carson_keep_the_disk_above_the_floor() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let base = runtime.build_base().unwrap();
    let tree = runtime.root.clone();
    let cap = 10u64 << 30;
    runtime.seams.target_cap_bytes = Some(cap);
    let floor = DiskFloor::default().min_free();
    assert_eq!(floor, 71 << 30);
    let dirs: Vec<PathBuf> = (0..4).map(|n| base.join(format!("farcooler-build-{n}"))).collect();
    for (free, expected) in [(83u64, 0), (95, 1), (96, 2), (109, 3), (121, 4)] {
        runtime.seams.build_free_bytes = Some(free << 30);
        assert_eq!(admitted_at(&runtime, &dirs, free << 30), expected, "{free} GB free");
    }

    // One running at 95 GB free: the second waits, saying what it needs.
    runtime.seams.build_free_bytes = Some(95 << 30);
    let first = runtime.reserve_build(&dirs[0], &tree).unwrap().unwrap_or_else(|free| panic!("{free}"));
    assert_eq!(runtime.reserve_build(&dirs[1], &tree).unwrap().err(), Some(95 << 30));
    let said = runtime.low_disk(95 << 30);
    assert!(said.contains("starts at 96 GB") && said.contains("12.5 GB for running builds"), "{said}");
    // It has grown to 9 GB, measured: 3.5 GB of it is still set aside, and 86 GB free doesn't cover 87.
    runtime.live_builds.measured(&dirs[0], 9 << 30);
    runtime.seams.build_free_bytes = Some(86 << 30);
    assert_eq!(runtime.reserve_build(&dirs[1], &tree).unwrap().err(), Some(86 << 30));
    assert!(runtime.low_disk(86 << 30).contains("3.5 GB for running builds"));
    // It finishes and its folder goes: the second starts.
    drop(first);
    runtime.seams.build_free_bytes = Some(95 << 30);
    let second = runtime.reserve_build(&dirs[1], &tree).unwrap().unwrap_or_else(|free| panic!("{free}"));
    drop(second);
    assert_eq!(runtime.reserved_for_builds(), 0);
    assert_eq!(runtime.low_disk(70 << 30), low_disk(70 << 30, DiskFloor::default(), most(cap), 0));
}

/// A cap over the floor's 10 GB margin (20 by default on the Mac, up to 40): the margin doesn't cover one build's
/// growth, so admission counts it, and a build admitted alone can't take a landing check's space.
#[tokio::test]
async fn a_cap_over_the_margin_is_counted_before_the_first_build_starts() {
    let (_dir, mut runtime) = configured(false, "pass").await;
    let base = runtime.build_base().unwrap();
    let dirs: Vec<PathBuf> = (0..4).map(|n| base.join(format!("farcooler-build-{n}"))).collect();
    for (cap, starts) in [(20u64, 96u64), (40, 121)] {
        runtime.seams.target_cap_bytes = Some(cap << 30);
        assert!(cap << 30 > DiskFloor::default().margin);
        for (free, expected) in [(71, 0), (starts - 1, 0), (starts, 1)] {
            runtime.seams.build_free_bytes = Some(free << 30);
            assert_eq!(admitted_at(&runtime, &dirs, free << 30), expected, "cap {cap} GB, {free} GB free");
        }
    }
}

/// A build whose folder outgrows the cap while cargo builds is stopped, and fails saying so (ov-1776).
#[tokio::test]
async fn a_build_over_its_cap_while_cargo_builds_fails_saying_so() {
    let (dir, mut runtime) = configured(false, "pass").await;
    runtime.seams.target_cap_bytes = Some(2 * MB);
    // The build holds cargo's lock while its target grows past the cap, and runs on until it is stopped.
    Adapter::of(dir.path()).before("build", step(|call| async move {
        let profile = PathBuf::from(call.var("CARGO_TARGET_DIR").unwrap()).join("debug");
        std::fs::create_dir_all(profile.join("deps")).unwrap();
        let lock = std::fs::File::create(profile.join(".cargo-lock")).unwrap();
        rustix::fs::flock(&lock, rustix::fs::FlockOperation::LockExclusive).unwrap();
        std::fs::write(profile.join("deps/big"), vec![b'x'; 8 << 20]).unwrap();
        tokio::time::sleep(Duration::from_secs(30)).await;
        drop(lock);
        None
    }));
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
    runtime.seams.target_cap_bytes = Some(2 * MB);
    // Between cargo commands the build's target grows past the cap; it waits for the runner to clear it.
    Adapter::of(dir.path()).before("build", step(|call| async move {
        let big = PathBuf::from(call.var("CARGO_TARGET_DIR").unwrap()).join("debug/deps/big");
        std::fs::create_dir_all(big.parent().unwrap()).unwrap();
        std::fs::write(&big, vec![b'x'; 8 << 20]).unwrap();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        while big.exists() && tokio::time::Instant::now() < deadline { tokio::time::sleep(Duration::from_millis(20)).await; }
        assert!(!big.exists(), "the runner cleared the target");
        None
    }));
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
    let Some(Look::OverOutside(size, outside)) = look(&dir.path().canonicalize().unwrap(), 4 * MB) else { panic!("over outside") };
    assert!(size > 8 * MB && outside >= 8 * MB && outside <= size, "{size} {outside}");
    assert!(target.join("debug/deps/libserde.rlib").exists(), "the target the build still needs stays");
    // Looked at again, the same: nothing is cleared, and the step is still to stop.
    assert!(matches!(look(&dir.path().canonicalize().unwrap(), 4 * MB), Some(Look::OverOutside(..))));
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
    assert!(matches!(look(&dir.path().canonicalize().unwrap(), 4 * MB), Some(Look::OverOutside(size, outside)) if size == outside && size > 4 * MB));
}

/// Over the cap outside the target but under it once the target is cleared: the target is cleared, the build carries on.
#[test]
fn over_the_cap_partly_outside_the_target_the_target_is_cleared() {
    let dir = tempfile::tempdir().unwrap();
    let target = target(dir.path(), MB, 6 * MB);
    write(&dir.path().join("bench-data/big"), 2 * MB);
    let Some(Look::Cleared(from, to)) = look(&dir.path().canonicalize().unwrap(), 4 * MB) else { panic!("cleared") };
    assert!(from > 8 * MB && to < 4 * MB, "{from} {to}");
    assert!(!target.join("debug/deps").exists());
}

/// A build that puts more than the cap in its build folder outside the target fails saying so, without its target
/// cleared over and over and the ticket told so every look (ov-1776 review).
#[tokio::test]
async fn a_build_over_its_cap_outside_its_target_fails_saying_so() {
    let (dir, mut runtime) = configured(false, "pass").await;
    runtime.seams.target_cap_bytes = Some(2 * MB);
    // The build puts more than the cap in its build folder, outside the target, and runs on until it is stopped.
    Adapter::of(dir.path()).before("build", step(|call| async move {
        let data = PathBuf::from(call.var("CARGO_TARGET_DIR").unwrap()).parent().unwrap().join("data");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("big"), vec![b'x'; 8 << 20]).unwrap();
        tokio::time::sleep(Duration::from_secs(30)).await;
        None
    }));
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Failed);
    let reason = runtime.read_get("w").unwrap()["state"]["items"]["one"]["reason"].as_str().unwrap_or_default().to_owned();
    assert!(reason.contains("outside its target") && reason.contains("stopped the step"), "{reason}");
    assert_eq!(runtime.reserved_for_builds(), 0, "a stopped build no longer counts as running");
}

/// Builds dispatched together see each other's reservation (ov-1776 review): with room for one, four queued at once
/// run one at a time, each launched once, though each effect runs on its own task.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn builds_dispatched_together_with_room_for_one_run_one_at_a_time() {
    let (dir, mut runtime) = configured(false, "pass").await;
    runtime.seams.build_free_bytes = Some(90 << 30);
    runtime.seams.target_cap_bytes = Some(10 << 30);
    // Each build notes that it launched, and whether another was running then.
    let shared = dir.path().to_owned();
    Adapter::of(dir.path()).before("build", step(move |_| {
        let shared = shared.clone();
        async move {
            if std::fs::create_dir(shared.join("running")).is_err() { std::fs::write(shared.join("overlapped"), "x").unwrap(); }
            use std::io::Write;
            std::fs::OpenOptions::new().append(true).create(true).open(shared.join("launched")).unwrap().write_all(b"x").unwrap();
            tokio::time::sleep(Duration::from_secs(1)).await;
            let _ = std::fs::remove_dir(shared.join("running"));
            None
        }
    }));
    // A build takes its second and then two git commands: the fixture's 5 s leaves a busy Mac too little (ov-2085).
    let super::super::CodingHarness::Command(build) = &mut runtime.exec.coding.as_mut().unwrap().harness else { unreachable!() };
    build.timeout_ms = 60_000;
    let mut definition = runtime.configured_definition().unwrap();
    // Up to the build: four tickets on one base would collide at landing.
    definition.stages.truncate(2);
    for item in ["one", "two", "three", "four"] { enqueue_item(&mut runtime, "w", item, definition.clone()); }
    let mut done = false;
    // A held build is offered again about a minute on.
    for look in 0..40 {
        runtime.pump(2 + look * 70_000).await.unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        if state.items.values().all(|i| matches!(i.phase, Phase::Done | Phase::Failed | Phase::Cancelled)) {
            let ended: Vec<_> = state.items.iter().map(|(id, i)| (id, &i.phase, &i.reason)).collect();
            assert!(state.items.values().all(|i| i.phase == Phase::Done), "{ended:?}");
            done = true;
            break;
        }
    }
    assert!(done, "{:?}", runtime.state("w").unwrap());
    assert!(!dir.path().join("overlapped").exists(), "two builds ran at once with room for one");
    assert_eq!(std::fs::read_to_string(dir.path().join("launched")).unwrap(), "xxxx");
    assert_eq!(runtime.reserved_for_builds(), 0);
}

/// Until `ready`, looking every 20 ms; a minute is a failure.
fn until(what: &str, mut ready: impl FnMut() -> bool) {
    let began = Instant::now();
    while !ready() {
        assert!(began.elapsed() < Duration::from_secs(60), "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Cargo lets go of its lock before it runs what it built (ov-1776 review): while `cargo test` is between compiling and
/// its test binary, or a built program runs from the target, nothing is cleared, and past the waiting line the step is
/// to stop. Once both have ended the target is cleared. Real cargo, on a crate with no dependencies.
#[test]
fn a_target_in_use_with_its_lock_free_is_not_cleared() {
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;
    let root = tempfile::tempdir().unwrap();
    let root = root.path().canonicalize().unwrap();
    let (krate, dir) = (root.join("crate"), root.join("farcooler-build-1"));
    write(&krate.join("Cargo.toml"), 0);
    std::fs::write(krate.join("Cargo.toml"), "[package]\nname = \"held\"\nversion = \"0.0.0\"\nedition = \"2021\"\n[workspace]\n").unwrap();
    write(&krate.join("src/main.rs"), 0);
    std::fs::write(krate.join("src/main.rs"),
        "fn main() { std::thread::sleep(std::time::Duration::from_secs(120)) }\n#[test] fn passes() {}\n").unwrap();
    // Runs each test binary only once told to: cargo is running, its lock free, and nothing runs from the target.
    let (runner, waiting, go) = (root.join("runner"), root.join("waiting"), root.join("go"));
    std::fs::write(&runner, format!("#!/bin/sh\n: > '{}'\nwhile [ ! -e '{}' ]; do sleep 0.05; done\nexec \"$@\"\n",
        waiting.display(), go.display())).unwrap();
    std::fs::set_permissions(&runner, std::fs::Permissions::from_mode(0o755)).unwrap();
    let cargo = || {
        let mut cargo = Command::new(env!("CARGO"));
        // No incremental sessions: removing them alone can bring this small target back under the cap (ov-2011).
        cargo.current_dir(&krate).env("CARGO_TARGET_DIR", dir.join("target")).env("CARGO_INCREMENTAL", "0");
        // The gate's leak check names a runner for the host's triple, which Cargo takes over the one set below.
        for (name, _) in std::env::vars_os() {
            if name.to_str().is_some_and(|n| n.starts_with("CARGO_TARGET_") && n.ends_with("_RUNNER")) { cargo.env_remove(name); }
        }
        cargo
    };
    let mut test = cargo().arg("--config").arg(format!("target.'cfg(all())'.runner = '{}'", runner.display()))
        .arg("test").spawn().unwrap();
    until("cargo test reaches its test binary", || waiting.exists());
    let size = measure(&dir).unwrap();
    // Over the cap, within the waiting line; then past it. Nothing is removed either time.
    let within = look(&dir, size - size / 10);
    assert!(matches!(&within, Some(Look::InUse(_, user)) if user.starts_with("cargo (PID ")), "{within:?}");
    let past = look(&dir, size / 2);
    assert!(matches!(past, Some(Look::OverInUse(..))), "{past:?}");
    std::fs::write(&go, "").unwrap();
    assert!(test.wait().unwrap().success(), "cargo test ran what it built");

    // A built program left running, with no cargo at all.
    assert!(cargo().arg("build").status().unwrap().success());
    let mut program = Command::new(dir.join("target/debug/held")).current_dir(&root).spawn().unwrap();
    let size = measure(&dir).unwrap();
    let held = look(&dir, size - size / 10);
    assert!(matches!(&held, Some(Look::InUse(_, user)) if user.starts_with("held (PID ")), "{held:?}");
    assert!(dir.join("target/debug/held").exists());
    program.kill().unwrap();
    program.wait().unwrap();
    let size = measure(&dir).unwrap();
    assert!(matches!(look(&dir, size / 2), Some(Look::Cleared(..))));
    assert!(!dir.join("target/debug/held").exists());
    let reason = stopped_in_use_reason(30 << 30, 10 << 30, "cargo (PID 4194304)");
    assert!(reason.contains("reached 30 GB") && reason.contains("cargo (PID 4194304) was using its target"), "{reason}");
    assert!(reason.len() < farcooler_workflow::MAX_REWORK_REASON_BYTES, "{}", reason.len());
}
