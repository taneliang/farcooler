//! ov-2068, with real processes and real file locks. Linux only: /proc/locks is what tells who holds and who waits.
use super::{Path, PathBuf, Yielding, held_locks};
use super::tests::{admitted, group, latch_free, states, sweep, wait_for, Build};
use crate::clock::TestClock;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};

/// Lock `file` in a group of its own, touch `<file>.<role>` once it is held, and hold it until `<file>.release`.
fn locker(file: &Path, role: &str, before: &str) -> Build {
    let script = format!("{before} open my $f, '>>', $ARGV[0] or die; flock($f, 2) or die; open my $t, '>', \"$ARGV[0].$ARGV[1]\" or die; \
        select(undef, undef, undef, 0.01) until -e \"$ARGV[0].release\"; close $f; sleep 60");
    Build(Command::new("perl").args(["-e", &script]).arg(file).arg(role).stdout(Stdio::null()).process_group(0).spawn().unwrap())
}
fn beside(file: &Path, end: &str) -> PathBuf { PathBuf::from(format!("{}.{end}", file.display())) }
fn stopped(child: &Build) -> bool { states(child).iter().all(|state| state.starts_with('T')) }

/// What stood still on Dec 22: the seed's cargo, stopped with the lock the landing check's cargo needs.
#[tokio::test]
async fn the_seed_runs_on_while_it_holds_cargos_package_cache_lock_and_is_paused_after() {
    let dir = tempfile::tempdir().unwrap();
    let lock = dir.path().join(".package-cache");
    let seed = locker(&lock, "held", "");
    wait_for(|| beside(&lock, "held").exists());
    let clock = TestClock::new();
    let y = Yielding::default().on_clock(&clock);
    // As `build_seed` registers it.
    let guard = y.unassigned().register(group(&seed));
    let gate = admitted(&y, &clock).await.unwrap();
    assert!(!stopped(&seed) && !guard.held().1, "frozen with the lock: {:?}", states(&seed));
    sweep(&clock).await;
    assert!(!stopped(&seed), "a sweep froze it with the lock: {:?}", states(&seed));
    assert_eq!(gate.notes().read(), [format!("The engine let the engine's dependency seed run on during this check: \
        its process {} held Cargo's package-cache lock.", seed.id())]);

    std::fs::write(beside(&lock, "release"), "").unwrap();
    for _ in 0..100 {
        latch_free(&y);
        sweep(&clock).await;
        if guard.held().1 { break; }
    }
    assert!(stopped(&seed), "with the lock let go it yields: {:?}", states(&seed));
    drop(gate);
}

/// Any other lock is known only once the check waits for it, so the builder is frozen first.
#[tokio::test]
async fn a_frozen_builder_runs_on_once_the_check_waits_for_a_lock_it_holds() {
    let dir = tempfile::tempdir().unwrap();
    let lock = dir.path().join("shared.lock");
    let builder = locker(&lock, "held", "");
    wait_for(|| beside(&lock, "held").exists());
    let clock = TestClock::new();
    let y = Yielding::default().on_clock(&clock);
    let _guard = y.for_ticket("w", "ov-1").register(group(&builder));
    let gate = admitted(&y, &clock).await.unwrap();
    assert!(stopped(&builder), "nobody waits for its lock: {:?}", states(&builder));
    assert!(gate.notes().read().is_empty());

    let step = locker(&lock, "step", "");
    wait_for(|| std::fs::read_to_string("/proc/locks").unwrap().lines()
        .any(|line| line.contains("->") && line.split_whitespace().any(|field| field == step.id().to_string())));
    std::fs::write(beside(&lock, "release"), "").unwrap();
    sweep(&clock).await;
    wait_for(|| beside(&lock, "step").exists());
    assert_eq!(gate.notes().read(), [format!("The engine let ov-1's step run on during this check: its process {} held a lock \
        on {}, which process {} was waiting for.", builder.id(), lock.canonicalize().unwrap().display(), step.id())]);
    drop(gate);
}

/// An agent's commands run in sessions of their own, outside the group its hold leads. This process stands in for the
/// hold: it is the leader's parent.
#[test]
fn a_native_agents_command_outside_its_group_counts_as_the_agents() {
    let dir = tempfile::tempdir().unwrap();
    let lock = dir.path().join(".package-cache");
    let agent = locker(&lock, "held", "use POSIX; if (fork) { sleep 60; exit } POSIX::setsid();");
    wait_for(|| beside(&lock, "held").exists());
    let ask = |native| held_locks::needed(&[held_locks::Group { builder: 7, group: agent.id() as i32, native }]);
    let needs = ask(true);
    std::fs::write(beside(&lock, "release"), "").unwrap();
    // The command left the group, so ending the group would miss it.
    if let Some(need) = needs.first() { unsafe { libc::kill(need.pid, libc::SIGKILL); } }
    assert_eq!(needs.iter().map(|need| need.builder).collect::<Vec<_>>(), [7]);
    assert_ne!(needs[0].pid, agent.id() as i32);
}
