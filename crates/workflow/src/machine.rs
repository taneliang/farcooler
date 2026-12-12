//! What the runner's machine can take (ov-1662): build jobs, load, disk and build slots. The owner asked on Nov 15
//! for limits per workspace, and moving to a bigger box must not mean editing code to use it.
//!
//! Each limit the workflow leaves out takes the runner's default, worked out from its cores, memory and disk
//! (`MachineSize::defaults`). One the workflow sets wins over that default and over any value a gate's own
//! environment pins, so changing one is a definition change the orchestrator can publish.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The variables a step's processes read each limit from. `scripts/machine_limits.py` reads the same names.
pub const BUILD_JOBS_ENV: &str = "CARGO_BUILD_JOBS";
pub const LOAD_LIMIT_ENV: &str = "HEAVY_LOAD_LIMIT";
pub const TARGET_CAP_ENV: &str = "FARCOOLER_TARGET_MAX_GB";

/// The limits a workflow sets. Every one is optional; see `MachineSize::defaults` for what an unset one takes.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Machine {
    /// Compiler jobs one build runs at once (`CARGO_BUILD_JOBS`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_jobs: Option<u16>,
    /// The load average at or above which a heavy job waits to start (`HEAVY_LOAD_LIMIT`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_limit: Option<u16>,
    /// GiB a landing check needs free. A build starts only while this plus `disk_margin_gib` is free.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_floor_gib: Option<u32>,
    /// GiB of room left for the builds already running to grow while a new one starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_margin_gib: Option<u32>,
    /// GB one lane's Rust target folder may reach before its caches go (`FARCOOLER_TARGET_MAX_GB`). A Build or Review's
    /// `$FARCOOLER_BUILD_DIR` is held to it too: trimmed, cleared, or the step stopped, and a new build needs the disk
    /// floor free besides a quarter over this for itself and what the running ones may still grow (ov-1776).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_cap_gb: Option<u32>,
    /// Agent sessions (builds and agent reviews) the runner runs at once, across its workspaces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_slots: Option<u8>,
}

impl Machine {
    pub fn is_empty(&self) -> bool { *self == Self::default() }

    pub fn validate(&self) -> Result<(), String> {
        let bad = |field: &str, rule: &str| Err(format!("machine.{field} {rule}"));
        if self.build_jobs.is_some_and(|n| n == 0 || n > 512) { return bad("build_jobs", "must be 1 to 512"); }
        if self.load_limit.is_some_and(|n| n == 0 || n > 4096) { return bad("load_limit", "must be 1 to 4096"); }
        if self.disk_floor_gib.is_some_and(|n| n > 65_536) { return bad("disk_floor_gib", "must be at most 65536"); }
        if self.disk_margin_gib.is_some_and(|n| n > 65_536) { return bad("disk_margin_gib", "must be at most 65536"); }
        if self.target_cap_gb.is_some_and(|n| n == 0 || n > 65_536) { return bad("target_cap_gb", "must be 1 to 65536"); }
        if self.build_slots.is_some_and(|n| n == 0 || n > 64) { return bad("build_slots", "must be 1 to 64"); }
        Ok(())
    }

    /// The variables this workflow sets for every step's processes: only the limits it names.
    pub fn environment(&self) -> BTreeMap<String, String> {
        [(BUILD_JOBS_ENV, self.build_jobs.map(u32::from)), (LOAD_LIMIT_ENV, self.load_limit.map(u32::from)),
            (TARGET_CAP_ENV, self.target_cap_gb)]
            .into_iter().filter_map(|(key, value)| Some((key.to_string(), value?.to_string()))).collect()
    }

    /// Each limit, set or defaulted from `size`, with where it came from.
    pub fn resolved(&self, size: &MachineSize) -> Resolved {
        let d = size.defaults();
        let pick = |set: Option<u64>, default: u64| Limit { value: set.unwrap_or(default), set: set.is_some(), default };
        Resolved {
            build_jobs: pick(self.build_jobs.map(u64::from), d.build_jobs),
            load_limit: pick(self.load_limit.map(u64::from), d.load_limit),
            disk_floor_gib: pick(self.disk_floor_gib.map(u64::from), d.disk_floor_gib),
            disk_margin_gib: pick(self.disk_margin_gib.map(u64::from), d.disk_margin_gib),
            target_cap_gb: pick(self.target_cap_gb.map(u64::from), d.target_cap_gb),
            build_slots: pick(self.build_slots.map(u64::from), d.build_slots),
        }
    }
}

/// What the runner's machine has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MachineSize { pub cores: u64, pub memory_gib: u64, pub disk_gib: u64 }

/// One limit as the runner applies it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Limit { pub value: u64, pub set: bool, pub default: u64 }

/// Every limit as the runner applies it, for `workflow get`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Resolved {
    pub build_jobs: Limit, pub load_limit: Limit, pub disk_floor_gib: Limit, pub disk_margin_gib: Limit,
    pub target_cap_gb: Limit, pub build_slots: Limit,
}

/// The defaults, one number each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Defaults {
    pub build_jobs: u64, pub load_limit: u64, pub disk_floor_gib: u64, pub disk_margin_gib: u64,
    pub target_cap_gb: u64, pub build_slots: u64,
}

/// What `scripts/gate_disk.py` admits a Rust landing check with: its 36 GB budget and the daemon's 25 GB reserve.
/// A need of the check, not of the machine, so it does not scale.
pub const DEFAULT_DISK_FLOOR_GIB: u64 = 61;
/// Room for the builds already running to grow while a new one starts. Also the work's, not the machine's.
pub const DEFAULT_DISK_MARGIN_GIB: u64 = 10;

impl MachineSize {
    /// The defaults for this machine. They keep the values tuned on the 10-core, 24 GiB, 926 GiB Mac this runner
    /// started on (4 jobs, load 20, 4 slots, 20 GB) and grow with a bigger box:
    /// - build jobs and slots: two of every five cores, but no more than one per 6 GiB of memory, which is about
    ///   what one Rust build of this workspace holds at its peak;
    /// - load limit: twice the cores, the point past which timing tests failed on the Mac (ov-831);
    /// - target cap: a 45th of the disk, between 10 and 40 GB, since five lanes' targets filled the Mac (ov-837).
    pub fn defaults(&self) -> Defaults {
        let share = (self.cores * 2 / 5).min(self.memory_gib / 6).max(1);
        Defaults {
            build_jobs: share,
            load_limit: (self.cores * 2).max(2),
            disk_floor_gib: DEFAULT_DISK_FLOOR_GIB,
            disk_margin_gib: DEFAULT_DISK_MARGIN_GIB,
            target_cap_gb: (self.disk_gib / 45).clamp(10, 40),
            build_slots: share.min(64),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAC: MachineSize = MachineSize { cores: 10, memory_gib: 24, disk_gib: 926 };
    const BOX: MachineSize = MachineSize { cores: 16, memory_gib: 64, disk_gib: 1863 };

    #[test]
    fn defaults_keep_the_macs_values_and_grow_with_the_box() {
        assert_eq!(MAC.defaults(), Defaults { build_jobs: 4, load_limit: 20, disk_floor_gib: 61, disk_margin_gib: 10,
            target_cap_gb: 20, build_slots: 4 });
        assert_eq!(BOX.defaults(), Defaults { build_jobs: 6, load_limit: 32, disk_floor_gib: 61, disk_margin_gib: 10,
            target_cap_gb: 40, build_slots: 6 });
        // A small box still gets one of each.
        let tiny = MachineSize { cores: 1, memory_gib: 2, disk_gib: 50 }.defaults();
        assert_eq!((tiny.build_jobs, tiny.load_limit, tiny.target_cap_gb, tiny.build_slots), (1, 2, 10, 1));
    }

    #[test]
    fn a_set_limit_wins_and_only_set_ones_reach_the_environment() {
        let machine = Machine { build_jobs: Some(8), target_cap_gb: Some(30), ..Default::default() };
        let r = machine.resolved(&MAC);
        assert_eq!(r.build_jobs, Limit { value: 8, set: true, default: 4 });
        assert_eq!(r.load_limit, Limit { value: 20, set: false, default: 20 });
        assert_eq!(machine.environment(), BTreeMap::from([
            ("CARGO_BUILD_JOBS".to_string(), "8".to_string()), ("FARCOOLER_TARGET_MAX_GB".to_string(), "30".to_string())]));
        assert!(Machine::default().environment().is_empty());
    }

    #[test]
    fn limits_are_bounded_and_unknown_ones_refused() {
        assert!(Machine { build_slots: Some(0), ..Default::default() }.validate().is_err());
        assert!(Machine { build_jobs: Some(0), ..Default::default() }.validate().is_err());
        assert!(Machine { disk_margin_gib: Some(0), ..Default::default() }.validate().is_ok());
        assert!(serde_json::from_str::<Machine>(r#"{"build_job": 4}"#).is_err());
        // Unset limits leave no bytes, so a definition without them keeps its pin.
        assert_eq!(serde_json::to_string(&Machine { load_limit: Some(30), ..Default::default() }).unwrap(), r#"{"load_limit":30}"#);
    }
}
