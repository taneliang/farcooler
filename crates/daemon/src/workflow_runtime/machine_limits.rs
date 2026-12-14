//! The machine limits a workflow sets, or the runner's defaults for its cores, memory and disk (ov-1662).
//! `farcooler_workflow::machine` says what each limit is; this reads the machine and applies them.
use std::path::Path;
use farcooler_store::Store;
use super::{CodingCommand, Exec, places};
use farcooler_workflow::machine::{BUILD_JOBS_ENV, LOAD_LIMIT_ENV, Machine, MachineSize, Resolved};

const GIB: u64 = 1024 * 1024 * 1024;

/// What this machine has: its cores, its memory, and the size of the volume `root` is on.
pub(crate) fn this_machine(root: &Path) -> MachineSize {
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get() as u64);
    let disk = rustix::fs::statvfs(root).map_or(0, |s| s.f_blocks.saturating_mul(s.f_frsize));
    MachineSize { cores, memory_gib: memory_bytes() / GIB, disk_gib: disk / GIB }
}

#[cfg(target_os = "macos")]
fn memory_bytes() -> u64 {
    let mut bytes: u64 = 0;
    let mut size = std::mem::size_of::<u64>();
    // SAFETY: hw.memsize is a 64-bit integer, written into `bytes`, whose size we pass.
    let result = unsafe { libc::sysctlbyname(c"hw.memsize".as_ptr(), (&raw mut bytes).cast(), &mut size,
        std::ptr::null_mut(), 0) };
    if result == 0 { bytes } else { 0 }
}

#[cfg(not(target_os = "macos"))]
fn memory_bytes() -> u64 {
    // SAFETY: sysinfo fills the struct we pass and reads nothing from it.
    let mut info: libc::sysinfo = unsafe { std::mem::zeroed() };
    if unsafe { libc::sysinfo(&mut info) } != 0 { return 0; }
    (info.totalram as u64).saturating_mul(u64::from(info.mem_unit))
}

/// The machine section of the definition `workspace` has published, if it has one.
pub(crate) fn published(store: &Store, workspace: &str) -> Option<Machine> {
    store.workflow_configuration(workspace).ok().flatten().and_then(|c| c.definition.machine)
}

/// The build slots the runner's workspaces ask for: the fewest any of them sets, since every workspace shares the
/// one machine. `None` when none sets any.
pub(crate) fn build_slots(store: &Store, workspaces: &[String]) -> Option<usize> {
    workspaces.iter().filter_map(|w| published(store, w)?.build_slots).min().map(usize::from)
}

impl Exec {
    /// Every limit for `workspace` as the runner applies it, for `workflow get`: what its published workflow sets,
    /// else this machine's default. Slots are runner-wide, so the value shown is the one in force.
    pub(super) fn machine_limits(&self, workspace: &str) -> Resolved {
        let machine = if self.service_mode { published(&self.store, workspace) } else { self.machine.clone() };
        let mut resolved = machine.unwrap_or_default().resolved(&self.machine_size);
        resolved.build_slots.value = self.places().agent as u64;
        resolved
    }

    /// What the dependency seed's command runs with, and the load it waits under (ov-1843). As for a step, a limit
    /// the run's workflow sets wins over the command's own; one neither names takes this machine's default, so the
    /// seed never builds on every core beside the steps.
    pub(super) fn seed_limits(&self, command: &CodingCommand) -> (std::collections::BTreeMap<String, String>, f64) {
        let mut environment = command.environment.clone();
        environment.extend(self.machine.as_ref().map(Machine::environment).unwrap_or_default());
        let defaults = self.machine_size.defaults();
        environment.entry(BUILD_JOBS_ENV.into()).or_insert_with(|| defaults.build_jobs.to_string());
        let load_limit = environment.get(LOAD_LIMIT_ENV).and_then(|v| v.parse::<f64>().ok()).filter(|v| *v > 0.0)
            .unwrap_or(defaults.load_limit as f64);
        (environment, load_limit)
    }

    /// What this run's workflow sets for the disk, else the defaults.
    pub(super) fn disk_floor(&self) -> DiskFloor { Self::floor_of(self.machine.as_ref(), &self.machine_size) }

    /// The disk floor `workspace` has published, for `workflow get`.
    pub(super) fn published_floor(&self, workspace: &str) -> DiskFloor {
        if !self.service_mode { return self.disk_floor(); }
        Self::floor_of(published(&self.store, workspace).as_ref(), &self.machine_size)
    }

    fn floor_of(machine: Option<&Machine>, size: &MachineSize) -> DiskFloor {
        let r = machine.cloned().unwrap_or_default().resolved(size);
        DiskFloor { need: r.disk_floor_gib.value * GIB, margin: r.disk_margin_gib.value * GIB }
    }
}

/// The agent places a runner has when no workflow sets its build slots: `workflow-places.json` if the owner wrote
/// one, else this machine's default. A debug `farcoolerd` (tests) keeps the fixed four, so a test never depends on
/// the size of the box it runs on.
pub(crate) fn runner_slots(size: &MachineSize) -> usize {
    if cfg!(debug_assertions) { places::DEFAULT_EFFECT_CAP } else { size.defaults().build_slots as usize }
}

/// What a landing check needs free, and the room for running builds to grow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DiskFloor { pub need: u64, pub margin: u64 }
impl DiskFloor {
    /// What a new build needs free to start.
    pub(crate) fn min_free(&self) -> u64 { self.need + self.margin }
    /// What a cold dependency seed needs free: it holds its whole peak while it pauses for a landing check.
    pub(crate) fn seed_min_free(&self) -> u64 { self.need + super::builder_resources::SEED_PEAK + self.margin }
}
impl Default for DiskFloor {
    fn default() -> Self {
        use farcooler_workflow::machine::{DEFAULT_DISK_FLOOR_GIB, DEFAULT_DISK_MARGIN_GIB};
        Self { need: DEFAULT_DISK_FLOOR_GIB * GIB, margin: DEFAULT_DISK_MARGIN_GIB * GIB }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_machine_is_measured() {
        let dir = tempfile::tempdir().unwrap();
        let size = this_machine(dir.path());
        assert!(size.cores >= 1 && size.memory_gib >= 1 && size.disk_gib >= 1, "{size:?}");
    }

    /// A step's processes get the limits its workflow sets, over what the command's own environment pins (the live
    /// gate pins CARGO_BUILD_JOBS=4 and HEAVY_LOAD_LIMIT=20); a limit the workflow leaves out keeps the command's.
    #[tokio::test]
    async fn a_step_runs_with_the_limits_its_workflow_sets() {
        use farcooler_protocol::workflow_config::CodingHarness;
        let (dir, mut runtime) = super::super::coding_tests::configured(false, "pass").await;
        let CodingHarness::Command(command) = &mut runtime.coding.as_mut().unwrap().harness else { panic!("a command harness") };
        command.environment.extend([("CARGO_BUILD_JOBS".into(), "4".into()), ("HEAVY_LOAD_LIMIT".into(), "20".into())]);
        let limits = dir.path().join("limits");
        use super::super::scripted_adapter::{step, Adapter};
        Adapter::of(dir.path()).before("build", step(move |call| {
            let seen: Vec<String> = ["CARGO_BUILD_JOBS", "HEAVY_LOAD_LIMIT", "FARCOOLER_TARGET_MAX_GB"].iter()
                .map(|key| call.var(key).unwrap_or_else(|| "-".into())).collect();
            std::fs::write(&limits, seen.join(" ")).unwrap();
            async { None }
        }));
        let mut definition = runtime.configured_definition().unwrap();
        definition.machine = Some(Machine { build_jobs: Some(9), target_cap_gb: Some(33), ..Default::default() });
        definition.validate().unwrap();
        super::super::tests::enqueue(&mut runtime, "w", "one", definition);
        for time in 2..6 { runtime.pump(time).await.unwrap(); }
        assert_eq!(std::fs::read_to_string(dir.path().join("limits")).unwrap(), "9 20 33");
    }

    #[test]
    fn the_default_floor_is_todays() {
        let floor = DiskFloor::default();
        assert_eq!((floor.need, floor.min_free(), floor.seed_min_free()), (61 * GIB, 71 * GIB, 85 * GIB));
    }
}
