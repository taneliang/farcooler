//! Builders yield to landing (ov-1214), and a new build waits while starting it could leave a
//! landing check without the disk it needs (ov-1516). A build, test or landing check also waits while this
//! user's processes are too near the per-user limit to start one without starving tmux and git (ov-1501).
use super::*;
use farcooler_core::process_limit::Headroom;

const GIB: u64 = 1024 * 1024 * 1024;
/// What `scripts/gate_disk.py` admits a Rust landing check with: its 36 GB budget and the
/// daemon's 25 GB reserve.
pub(super) const LANDING_NEED: u64 = 61 * GIB;
/// Room for the builds already running to grow while the new one starts.
pub(super) const BUILD_MARGIN: u64 = 10 * GIB;
pub(super) const MIN_FREE: u64 = LANDING_NEED + BUILD_MARGIN;
/// Budget for a cold dependency seed. With incremental compilation off and a strip between
/// the test and binary builds, the larger target measured 9.9 GiB on main (ov-1560).
pub(super) const SEED_PEAK: u64 = 14 * GIB;
/// A seed holds its whole peak while it pauses for a landing check, so it starts only when the
/// check would still have its need with the seed at full size.
pub(super) const SEED_MIN_FREE: u64 = LANDING_NEED + SEED_PEAK + BUILD_MARGIN;
const RESOURCE_HOLD_PREFIX: &str = "resource hold: ";

/// The variable a debug `farcoolerd` reads as its free disk, in bytes, so an integration test's
/// builds don't wait on how full this machine is. A release build never reads it.
#[cfg(debug_assertions)]
pub(super) const TEST_FREE_BYTES: &str = "FARCOOLER_TEST_BUILD_FREE_BYTES";

/// Processes left under the per-user limit that a build, test or landing check needs before it starts: room
/// for one more step at its peak, with the runner's own tmux and git still able to start. On Nov 26 four
/// builds and a landing check reached the 4000 limit, about 800 each (ov-1494).
pub(super) const PROCESS_MARGIN: usize = 1000;

/// The variable a debug `farcoolerd` reads as this user's process count, so an integration test's steps
/// don't wait on how busy this machine is. A release build never reads it.
#[cfg(debug_assertions)]
pub(super) const TEST_PROCESS_COUNT: &str = "FARCOOLER_TEST_PROCESS_COUNT";

/// What the ticket says while its step waits for processes to end. The runner checks again about once a minute.
pub(super) fn few_processes(headroom: Headroom) -> String {
    format!("{RESOURCE_HOLD_PREFIX}{PROCESS_LIMIT_WAIT} This user runs {} of the {} processes macOS allows it, and steps \
        start with {PROCESS_MARGIN} to spare so tmux and git can still start. It starts by itself once processes end.",
        headroom.used, headroom.limit)
}

fn free_bytes(path: &Path) -> std::io::Result<u64> {
    let stat = rustix::fs::statvfs(path)?;
    Ok(stat.f_bavail.saturating_mul(stat.f_frsize))
}

/// What the ticket says while its build waits for space. The runner checks again about once a minute.
pub(super) fn low_disk(free: u64) -> String {
    format!("{RESOURCE_HOLD_PREFIX}{BUILD_DISK_WAIT} {} GB is free, and builds start at {} GB so a landing check keeps the {} GB it needs. \
        It starts by itself once space is free.", free / GIB, MIN_FREE / GIB, LANDING_NEED / GIB)
}

impl Exec {
    /// The free bytes on the fuller of the engine's volume and the build's worktree, when they're
    /// under what a new build needs; `None` when there's room.
    pub(super) fn build_short_of_space(&self, tree: &Path) -> Result<Option<u64>> { self.short_of_space(tree, MIN_FREE) }

    /// The same, for a build that needs `need` free to start.
    pub(super) fn short_of_space(&self, tree: &Path, need: u64) -> Result<Option<u64>> {
        let free = self.available_bytes(tree)?;
        Ok((free < need).then_some(free))
    }

    fn available_bytes(&self, tree: &Path) -> std::io::Result<u64> {
        #[cfg(test)]
        if let Some(bytes) = self.build_free_bytes { return Ok(bytes); }
        #[cfg(debug_assertions)]
        if let Some(free) = std::env::var(TEST_FREE_BYTES).ok().and_then(|v| v.parse::<u64>().ok()) {
            return Ok(free);
        }
        let free = free_bytes(&self.root)?;
        if tree == self.root { Ok(free) } else { Ok(free.min(free_bytes(tree)?)) }
    }

    /// This user's processes and limit when fewer than `PROCESS_MARGIN` are left; `None` when there's room,
    /// or when the count can't be read (a step is never held on a guess).
    pub(super) fn short_of_processes(&self) -> Option<Headroom> {
        let headroom = self.process_headroom()?;
        (headroom.left() < PROCESS_MARGIN).then_some(headroom)
    }

    fn process_headroom(&self) -> Option<Headroom> {
        #[cfg(test)]
        if let Some(headroom) = self.process_headroom { return Some(headroom); }
        #[cfg(debug_assertions)]
        if let Some(used) = std::env::var(TEST_PROCESS_COUNT).ok().and_then(|v| v.parse::<usize>().ok()) {
            return Some(Headroom { used, limit: farcooler_core::process_limit::user_limit().unwrap_or(usize::MAX) });
        }
        farcooler_core::process_limit::headroom()
    }

    pub(super) fn build_disk_status(&self) -> serde_json::Value {
        let free = self.available_bytes(&self.root).ok();
        let warning = free.filter(|&bytes| bytes < MIN_FREE).map(|bytes| format!(
            "The engine has {} GB free. Builds need {} GB free to start.", bytes / GIB, MIN_FREE / GIB));
        serde_json::json!({ "free_bytes": free, "min_free_bytes": MIN_FREE, "warning": warning })
    }
}

#[cfg(test)]
pub(super) mod tests;
