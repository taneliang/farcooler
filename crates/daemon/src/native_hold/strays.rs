//! A landing gate's pause for what the agent started outside its group (ov-1732).
//!
//! Claude and Codex run each command in a session of its own, so stopping the group stopped the agent and left its
//! builds, tests and heavy-job wrapper running beside the gate. The hold follows every descendant already
//! ([`super::Lineage`]), so a gate's `stop` stops those too, and `cont` continues the ones it stopped and no others.
//! A signal reaches a stray only through [`signal_proven`], which proves first that the number is still that process.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use super::Held;

/// What a gate's stop stopped outside the group: pid to the identity a look found.
#[derive(Default)]
pub(super) struct Stopped(BTreeMap<i32, u64>);

/// Whether `pid`, whose program is `name`, is a compile cache's server that may serve other builds: it outlives its
/// builder's command, and is never stopped. One started in a step's view serves that step alone, at an address of its own
/// (`agent_view`), and could write no other step's tree. So it is stopped as anything else of the step's is (ov-2140).
pub(super) fn shared(pid: i32, name: &str) -> bool { name == "sccache" && !crate::process_reads::in_a_view(pid) }
const ROUNDS: u32 = 10;
/// The engine waits 100 ms for a `stop`'s answer. What is not stopped by then is left to its next sweep.
const WITHIN: Duration = Duration::from_millis(50);
/// As in [`super::stop`]: a parent waiting in the kernel for a `vfork` child that was stopped before it execs never
/// stops, so continue what was stopped and try again at another instant.
const ROUNDS_PER_STOP: u32 = 5;

pub(super) fn stop(held: &mut Held) {
    let before: Vec<i32> = held.strays.0.keys().copied().collect();
    let until = Instant::now() + WITHIN;
    for round in 1..=ROUNDS {
        let leader = held.leader.0;
        let Some(look) = held.lineage.look(leader) else { break };
        let running: Vec<_> = look.running.iter().filter(|(pid, _, name)| !shared(*pid, name)).collect();
        if running.is_empty() || (round > 1 && Instant::now() >= until) { break; }
        for &&(pid, id, _) in &running {
            if signal_stray(pid, id, libc::SIGSTOP) { held.strays.0.insert(pid, id); }
        }
        std::thread::sleep(Duration::from_millis(5));
        if round % ROUNDS_PER_STOP == 0 && round < ROUNDS && Instant::now() < until {
            resume(held);
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    // A cargo stopped while it holds the download lock would block the gate's own cargo until the gate ends, which
    // it never would. Let what was just stopped run on; the next sweep tries again.
    if held.strays.0.keys().any(|pid| !before.contains(pid)) && cargo_downloading() {
        let fresh: Vec<_> = held.strays.0.iter().filter(|(pid, _)| !before.contains(pid)).map(|(&p, &i)| (p, i)).collect();
        for (pid, id) in fresh {
            signal_stray(pid, id, libc::SIGCONT);
            held.strays.0.remove(&pid);
        }
    }
}

pub(super) fn resume(held: &mut Held) {
    for (pid, id) in std::mem::take(&mut held.strays.0) { signal_stray(pid, id, libc::SIGCONT); }
}

/// Whether some process holds cargo's download lock now.
pub(crate) fn cargo_downloading() -> bool {
    use std::os::fd::AsRawFd;
    let home = std::env::var_os("CARGO_HOME").map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| std::path::Path::new(&home).join(".cargo")));
    let Some(Ok(lock)) = home.map(|home| std::fs::File::open(home.join(".package-cache"))) else { return false };
    // SAFETY: `lock` is open; closing it releases what this takes.
    unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) != 0 }
}

/// Signal `pid`, found with identity `id`, if it still is a descendant of this hold.
pub(super) fn signal_stray(pid: i32, id: u64, signal: i32) -> bool {
    signal_proven(pid, signal, || is_below(std::process::id() as i32, pid, id))
}

/// Whether `pid`, found with identity `id`, is still that descendant of the process `hold`. Linux: its chain of parents
/// is read. (A hold is a child subreaper, so a descendant's parents lead back to it.) macOS: its 64-bit unique id, never
/// reused.
#[cfg(target_os = "linux")]
pub(crate) fn is_below(hold: i32, mut pid: i32, _id: u64) -> bool {
    // A bound, in case reused numbers ever made the chain a loop.
    for _ in 0..256 {
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else { return false };
        let parent = stat.rsplit_once(')').and_then(|(_, rest)| rest.split_whitespace().nth(1)?.parse::<i32>().ok());
        match parent {
            Some(parent) if parent == hold => return true,
            Some(parent) if parent > 1 => pid = parent,
            _ => return false,
        }
    }
    false
}
#[cfg(target_os = "macos")]
pub(crate) fn is_below(_hold: i32, pid: i32, id: u64) -> bool { super::unique_ids(pid).map(|ids| ids.id) == Some(id) }
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(crate) fn is_below(_hold: i32, _pid: i32, _id: u64) -> bool { false }

/// Signal `pid` if `proof` still holds of it. Linux: a pidfd pins the process, `proof` is asked once it is pinned, and
/// the signal goes to the descriptor, not the number. macOS has no such handle, so `proof` is asked just before.
#[cfg(target_os = "linux")]
pub(super) fn signal_proven(pid: i32, signal: i32, proof: impl Fn() -> bool) -> bool {
    if pid <= 1 { return false; }
    // SAFETY: integer arguments only.
    let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) } as i32;
    if fd < 0 { return false; }
    // SAFETY: `fd` is the pidfd just opened; a null siginfo is allowed.
    let sent = proof() && unsafe { libc::syscall(libc::SYS_pidfd_send_signal, fd, signal,
        std::ptr::null::<libc::siginfo_t>(), 0) } == 0;
    // SAFETY: `fd` is ours, closed once.
    unsafe { libc::close(fd); }
    sent
}
#[cfg(target_os = "macos")]
pub(super) fn signal_proven(pid: i32, signal: i32, proof: impl Fn() -> bool) -> bool {
    if pid <= 1 || !proof() { return false; }
    // SAFETY: `kill` takes no pointers; `pid` was proven to be the one meant an instant ago.
    unsafe { libc::kill(pid, signal) == 0 }
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(super) fn signal_proven(_pid: i32, _signal: i32, _proof: impl Fn() -> bool) -> bool { false }
