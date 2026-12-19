//! The machine limits a workflow sets, or the runner's defaults for its cores, memory and disk (ov-1662).
//! `farcooler_workflow::machine` says what each limit is; this reads the machine and applies them.
use std::path::Path;
use farcooler_store::Store;
use farcooler_workflow::{EffectKind, StageKind};
use super::{CodingCommand, Exec, places};
use farcooler_workflow::machine::{BUILD_JOBS_ENV, LOAD_LIMIT_ENV, Machine, MachineSize, Resolved};

const GIB: u64 = 1024 * 1024 * 1024;

/// What each test runner reads its parallelism from: nextest's test processes (over the repo's `.config/nextest.toml`),
/// and vitest's workers, whichever pool a suite uses. The repo has no Playwright runner to cap, only scripts.
const TEST_JOBS_ENV: [&str; 3] = ["NEXTEST_TEST_THREADS", "VITEST_MAX_FORKS", "VITEST_MAX_THREADS"];

/// The runner's `cargo` for an agent's step (`Exec::budget_cargo`). The tree decides what the budget is: in one with
/// `scripts/cargo_budget.py` it runs there, else it is the next cargo on PATH.
const CARGO_SHIM: &str = r#"#!/bin/sh
# The runner's cargo for this step (ov-1925): in a tree with scripts/cargo_budget.py, a cargo that compiles runs
# inside the machine's CPU budget. Anywhere else this is the next cargo on PATH.
top=$(git rev-parse --show-toplevel 2>/dev/null) && [ -f "$top/scripts/cargo_budget.py" ] &&
    command -v python3 >/dev/null 2>&1 && exec python3 "$top/scripts/cargo_budget.py" "$(dirname -- "$0")" "$@"
IFS=:
for dir in $PATH; do
    [ -x "${dir:-.}/cargo" ] && ! [ "${dir:-.}/cargo" -ef "$0" ] && exec "${dir:-.}/cargo" "$@"
done
echo "cargo: not found on PATH" >&2
exit 127
"#;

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
    pub(in crate::workflow_runtime) fn machine_limits(&self, workspace: &str) -> Resolved {
        let machine = if self.service_mode { published(&self.store, workspace) } else { self.machine.clone() };
        let mut resolved = machine.unwrap_or_default().resolved(&self.machine_size);
        resolved.build_slots.value = self.places().agent as u64;
        resolved
    }

    /// Holds the test runs of an agent's step (a Build or a Review) to the jobs its compiles get (ov-1857): the
    /// step's `CARGO_BUILD_JOBS`, else this machine's default, so agents testing side by side don't each run at
    /// full width. A workflow that sets build_jobs wins over a count the command pins. A check or a landing check
    /// gets none: their lanes choose their own (`scripts/landing_policy.py`). Added at launch, not to the recorded
    /// command, so a receipt written before an upgrade still matches.
    pub(in crate::workflow_runtime) fn cap_tests(&self, kind: &EffectKind, machine_env: &std::collections::BTreeMap<String, String>,
        environment: &mut std::collections::BTreeMap<String, String>) {
        if !matches!(kind, EffectKind::Execute(StageKind::Build | StageKind::Review(_))) { return; }
        let jobs = environment.get(BUILD_JOBS_ENV).and_then(|v| v.parse::<u64>().ok()).filter(|n| *n > 0)
            .unwrap_or_else(|| self.machine_size.defaults().build_jobs);
        for key in TEST_JOBS_ENV {
            if machine_env.contains_key(BUILD_JOBS_ENV) || !environment.contains_key(key) {
                environment.insert(key.into(), jobs.to_string());
            }
        }
    }

    /// Puts the runner's `cargo` first on the PATH of an agent's step, a Build or a Review (ov-1925), so the cargo the
    /// agent runs itself draws on the machine's CPU budget as every landing check's does (`scripts/cargo_budget.py`
    /// in a tree that has it, `scripts/machine_budget.py` for the budget). It goes in the step's build folder, which
    /// is on the main disk and is the step's alone. Added at launch, as `cap_tests` is, not to the recorded command.
    pub(in crate::workflow_runtime) fn budget_cargo(kind: &EffectKind, environment: &mut std::collections::BTreeMap<String, String>)
        -> std::io::Result<()> {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        if !matches!(kind, EffectKind::Execute(StageKind::Build | StageKind::Review(_))) { return Ok(()); }
        let Some(build) = environment.get(super::owned_directories::BUILD_ENV) else { return Ok(()) };
        let bin = Path::new(build).join("bin");
        std::fs::DirBuilder::new().mode(0o700).create(&bin)?;
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o700).open(bin.join("cargo"))?;
        std::io::Write::write_all(&mut file, CARGO_SHIM.as_bytes())?;
        let bin = bin.to_string_lossy().into_owned();
        let path = environment.get("PATH").map_or(bin.clone(), |rest| format!("{bin}:{rest}"));
        environment.insert("PATH".into(), path);
        Ok(())
    }

    /// What the dependency seed's command runs with, and the load it waits under (ov-1843). As for a step, a limit
    /// the run's workflow sets wins over the command's own; one neither names takes this machine's default, so the
    /// seed never builds on every core beside the steps.
    pub(in crate::workflow_runtime) fn seed_limits(&self, command: &CodingCommand) -> (std::collections::BTreeMap<String, String>, f64) {
        let mut environment = command.environment.clone();
        environment.extend(self.machine.as_ref().map(Machine::environment).unwrap_or_default());
        let defaults = self.machine_size.defaults();
        environment.entry(BUILD_JOBS_ENV.into()).or_insert_with(|| defaults.build_jobs.to_string());
        let load_limit = environment.get(LOAD_LIMIT_ENV).and_then(|v| v.parse::<f64>().ok()).filter(|v| *v > 0.0)
            .unwrap_or(defaults.load_limit as f64);
        (environment, load_limit)
    }

    /// What this run's workflow sets for the disk, else the defaults.
    pub(in crate::workflow_runtime) fn disk_floor(&self) -> DiskFloor { Self::floor_of(self.machine.as_ref(), &self.machine_size) }

    /// The disk floor `workspace` has published, for `workflow get`.
    pub(in crate::workflow_runtime) fn published_floor(&self, workspace: &str) -> DiskFloor {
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

    /// Eight tests that each wait for three others to be running beside them, then note how many are.
    const CROWD: &str = r#"
use std::{fs, thread::sleep, time::{Duration, Instant}};
fn crowd(name: &str) {
    let dir = std::path::PathBuf::from(std::env::var("CROWD").unwrap());
    let running = || fs::read_dir(dir.join("running")).unwrap().count();
    fs::write(dir.join("running").join(name), "").unwrap();
    let started = Instant::now();
    while running() < 4 && !dir.join("full").exists() && started.elapsed() < Duration::from_secs(30) {
        sleep(Duration::from_millis(10));
    }
    fs::write(dir.join("full"), "").unwrap();
    sleep(Duration::from_millis(500));
    fs::write(dir.join("seen").join(name), running().to_string()).unwrap();
    fs::remove_file(dir.join("running").join(name)).unwrap();
}
macro_rules! each { ($($n:ident)*) => { $(#[test] fn $n() { crowd(stringify!($n)) })* } }
each!(a b c d e f g h);
"#;

    /// A build step of a workflow with build_jobs 4 runs a real `cargo nextest run` four tests at a time, over the
    /// eight its project's own nextest.toml asks for (ov-1857).
    #[tokio::test]
    async fn a_build_step_runs_nextest_with_its_build_jobs() {
        use farcooler_protocol::workflow_config::CodingHarness;
        let (dir, mut runtime) = super::super::coding_tests::configured(false, "pass").await;
        let project = dir.path().join("crowd");
        for folder in ["src", ".config", "running", "seen"] { std::fs::create_dir_all(project.join(folder)).unwrap(); }
        std::fs::write(project.join("Cargo.toml"),
            "[package]\nname = \"crowd\"\nversion = \"0.0.0\"\nedition = \"2021\"\n[workspace]\n").unwrap();
        std::fs::write(project.join(".config/nextest.toml"), "[profile.default]\ntest-threads = 8\n").unwrap();
        std::fs::write(project.join("src/lib.rs"), CROWD).unwrap();
        let CodingHarness::Command(command) = &mut runtime.coding.as_mut().unwrap().harness else { panic!("a command harness") };
        command.timeout_ms = 300_000;
        // A step's environment is only what its command names: give this one the toolchain the test runs under.
        let home = std::env::var("HOME").unwrap();
        for (key, default) in [("PATH", String::new()), ("HOME", home.clone()),
            ("CARGO_HOME", format!("{home}/.cargo")), ("RUSTUP_HOME", format!("{home}/.rustup"))] {
            command.environment.insert(key.into(), std::env::var(key).unwrap_or(default));
        }
        if let Ok(toolchain) = std::env::var("RUSTUP_TOOLCHAIN") {
            command.environment.insert("RUSTUP_TOOLCHAIN".into(), toolchain);
        }
        command.environment.insert("CROWD".into(), project.to_string_lossy().into_owned());
        use super::super::scripted_adapter::{step, Adapter};
        let manifest = project.join("Cargo.toml").to_string_lossy().into_owned();
        Adapter::of(dir.path()).before("build", step(move |call| {
            let manifest = manifest.clone();
            async move {
                // The step fails unless the crowd's run passes, as `check=True` did.
                match call.tool("cargo", &["nextest", "run", "--offline", "--manifest-path", &manifest]).await {
                    Ok(Some(0)) => None,
                    other => { call.print(&format!("cargo nextest failed: {other:?}")); Some(1) }
                }
            }
        }));
        let mut definition = runtime.configured_definition().unwrap();
        definition.machine = Some(Machine { build_jobs: Some(4), ..Default::default() });
        super::super::tests::enqueue(&mut runtime, "w", "one", definition);
        for time in 2..6 { runtime.pump(time).await.unwrap(); }
        let seen: Vec<u32> = std::fs::read_dir(project.join("seen")).unwrap()
            .map(|f| std::fs::read_to_string(f.unwrap().path()).unwrap().parse().unwrap()).collect();
        assert_eq!((seen.len(), seen.iter().max()), (8, Some(&4)), "{seen:?}");
    }

    /// Every test runner's count is set for a build and a review, from the workflow's build_jobs, else the step's
    /// own `CARGO_BUILD_JOBS`, else the machine's default. A check and a landing check get none.
    #[tokio::test]
    async fn only_an_agents_step_has_its_tests_capped() {
        use farcooler_workflow::Reviewer;
        let (_dir, mut runtime) = super::super::coding_tests::configured(false, "pass").await;
        runtime.machine_size = MachineSize { cores: 10, memory_gib: 24, disk_gib: 926 };
        let capped = |kind: StageKind, workflow: Option<u16>, pins: &[(&str, &str)]| {
            let machine = Machine { build_jobs: workflow, ..Default::default() }.environment();
            let mut environment: std::collections::BTreeMap<String, String> =
                pins.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            environment.extend(machine.clone());
            runtime.cap_tests(&EffectKind::Execute(kind), &machine, &mut environment);
            TEST_JOBS_ENV.map(|key| environment.get(key).cloned().unwrap_or_default())
        };
        let all = |n: &str| [n, n, n].map(String::from);
        for agent in [StageKind::Build, StageKind::Review(Reviewer::Agent)] {
            assert_eq!(capped(agent.clone(), Some(9), &[("NEXTEST_TEST_THREADS", "16")]), all("9"));
            assert_eq!(capped(agent.clone(), None, &[("CARGO_BUILD_JOBS", "3")]), all("3"));
            assert_eq!(capped(agent.clone(), None, &[]), all("4"), "the machine's default");
            assert_eq!(capped(agent, None, &[("NEXTEST_TEST_THREADS", "2")]), ["2", "4", "4"].map(String::from));
        }
        for lane in [StageKind::Check, StageKind::Run] {
            assert_eq!(capped(lane.clone(), Some(4), &[]), all(""));
            assert_eq!(capped(lane, None, &[("NEXTEST_TEST_THREADS", "16")]), ["16", "", ""].map(String::from));
        }
    }

    /// A Build or a Review finds the runner's cargo first on its PATH (ov-1925). In a tree with
    /// scripts/cargo_budget.py it runs that, told where the shim is; anywhere else it is the next cargo on PATH.
    /// A check and a landing check keep their own PATH.
    #[test]
    fn an_agents_step_runs_its_cargo_through_the_budget() {
        use farcooler_workflow::Reviewer;
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("fake");
        std::fs::create_dir(&fake).unwrap();
        std::fs::write(fake.join("cargo"), "#!/bin/sh\necho \"plain $*\"\n").unwrap();
        std::fs::write(fake.join("python3"), "#!/bin/sh\necho \"budget $*\"\n").unwrap();
        for tool in ["cargo", "python3"] {
            std::fs::set_permissions(fake.join(tool), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        }
        let path = format!("{}:/usr/bin:/bin", fake.display());
        let step = |kind: StageKind, name: &str| {
            let build = dir.path().join(name);
            std::fs::create_dir(&build).unwrap();
            let mut environment = std::collections::BTreeMap::from([("PATH".to_string(), path.clone()),
                (super::super::owned_directories::BUILD_ENV.to_string(), build.to_string_lossy().into_owned())]);
            Exec::budget_cargo(&EffectKind::Execute(kind), &mut environment).unwrap();
            environment.remove("PATH").unwrap()
        };
        assert_eq!((step(StageKind::Check, "check"), step(StageKind::Run, "landing")), (path.clone(), path.clone()));
        let review = step(StageKind::Review(Reviewer::Agent), "review");
        assert_eq!(review, format!("{}:{path}", dir.path().join("review/bin").display()));
        let shim = dir.path().join("build/bin");
        let path = step(StageKind::Build, "build");
        assert_eq!(path, format!("{}:{}", shim.display(), fake.display()) + ":/usr/bin:/bin");
        let cargo = |cwd: &Path| {
            let out = std::process::Command::new("cargo").arg("build").current_dir(cwd).env_clear().env("PATH", &path)
                .output().unwrap();
            String::from_utf8(out.stdout).unwrap()
        };
        let tree = dir.path().join("tree");
        std::fs::create_dir_all(tree.join("scripts")).unwrap();
        assert_eq!(cargo(&tree), "plain build\n", "not a git tree");
        assert!(std::process::Command::new("git").args(["init", "-q"]).current_dir(&tree).status().unwrap().success());
        assert_eq!(cargo(&tree), "plain build\n", "a tree without the budget's script");
        std::fs::write(tree.join("scripts/cargo_budget.py"), "").unwrap();
        let top = tree.canonicalize().unwrap();
        assert_eq!(cargo(&tree), format!("budget {}/scripts/cargo_budget.py {} build\n", top.display(), shim.display()));
    }

    #[test]
    fn the_default_floor_is_todays() {
        let floor = DiskFloor::default();
        assert_eq!((floor.need, floor.min_free(), floor.seed_min_free()), (61 * GIB, 71 * GIB, 85 * GIB));
    }
}
