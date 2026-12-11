//! Builders yield to landing (ov-1214), and a new build waits while starting it could leave a
//! landing check without the disk it needs (ov-1516). A build, test or landing check also waits while this
//! user's processes are too near the per-user limit to start one without starving tmux and git (ov-1501).
use super::*;
use farcooler_core::process_limit::Headroom;
use super::machine_limits::DiskFloor;

const GIB: u64 = 1024 * 1024 * 1024;
/// Budget for a cold dependency seed. With incremental compilation off and a strip between
/// the test and binary builds, the larger target measured 9.9 GiB on main (ov-1560). What a landing check needs
/// and the margin beside it are the workflow's (`machine_limits::DiskFloor`, ov-1662).
pub(super) const SEED_PEAK: u64 = 14 * GIB;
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
#[cfg(test)]
pub(super) fn low_disk(free: u64, floor: DiskFloor) -> String { low_disk_reserving(free, floor, 0) }

/// The same, when `reserved` of the free space is set aside for the running builds to grow to their caps (ov-1776).
pub(super) fn low_disk_reserving(free: u64, floor: DiskFloor, reserved: u64) -> String {
    let running = if reserved == 0 { String::new() } else {
        format!(" {} GB of that is set aside for the running builds to grow to their target_cap_gb.", reserved.div_ceil(GIB))
    };
    format!("{RESOURCE_HOLD_PREFIX}{BUILD_DISK_WAIT} {} GB is free, and builds start at {} GB so a landing check keeps the {} GB it needs.{running} \
        It starts by itself once space is free.", free / GIB, floor.min_free() / GIB, floor.need / GIB)
}

impl Exec {
    /// The free bytes on the fuller of the engine's volume and the build's worktree, when they're
    /// under what a new build needs; `None` when there's room.
    pub(super) fn build_short_of_space(&self, tree: &Path) -> Result<Option<u64>> {
        self.short_of_space(tree, self.disk_floor().min_free())
    }

    /// The same, for a build that needs `need` free to start. What the running builds may still grow, each from its
    /// measured size up to its target_cap_gb, is set aside first (ov-1776): four builds started together at 95 GB
    /// free on Dec 9 then took the disk under the floor.
    pub(super) fn short_of_space(&self, tree: &Path, need: u64) -> Result<Option<u64>> {
        let free = self.available_bytes(tree)?;
        Ok((free < need.saturating_add(self.reserved_for_builds())).then_some(free))
    }

    /// What a ticket says while its build waits for `free` bytes.
    pub(super) fn low_disk(&self, free: u64) -> String {
        low_disk_reserving(free, self.disk_floor(), self.reserved_for_builds())
    }

    fn available_bytes(&self, tree: &Path) -> std::io::Result<u64> {
        #[cfg(test)]
        if let Some(bytes) = self.build_free_bytes { return Ok(bytes); }
        #[cfg(debug_assertions)]
        if let Some(free) = std::env::var(TEST_FREE_BYTES).ok().and_then(|v| v.parse::<u64>().ok()) {
            return Ok(free);
        }
        let mut free = free_bytes(&self.root)?;
        if tree != self.root { free = free.min(free_bytes(tree)?); }
        // Builders' output lives under the build base (ov-1768), so its disk counts too when it isn't the engine's.
        if let Some(base) = self.build_base().ok().and_then(|base| base.ancestors().find(|p| p.is_dir()).map(Path::to_path_buf)) { free = free.min(free_bytes(&base)?); }
        Ok(free)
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

    pub(super) fn build_disk_status(&self, workspace: &str) -> serde_json::Value {
        let min_free = self.published_floor(workspace).min_free();
        let free = self.available_bytes(&self.root).ok();
        let reserved = self.reserved_for_builds();
        let warning = free.filter(|&bytes| bytes < min_free.saturating_add(reserved)).map(|bytes| match reserved {
            0 => format!("The engine has {} GB free. Builds need {} GB free to start.", bytes / GIB, min_free / GIB),
            _ => format!("The engine has {} GB free, {} GB of it set aside for running builds to grow to their target_cap_gb. \
                Builds need {} GB free besides to start.", bytes / GIB, reserved.div_ceil(GIB), min_free / GIB),
        });
        serde_json::json!({ "free_bytes": free, "min_free_bytes": min_free, "reserved_bytes": reserved, "warning": warning })
    }
}

#[cfg(test)]
pub(super) mod tests;
