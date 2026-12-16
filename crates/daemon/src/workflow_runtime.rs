//! Workflow runtime for private fixtures and the sole ordinary Service owner.
//! The local capability boundary is intended for authenticated embedding, not wire grants.
pub(crate) mod execution;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, OpenOptions};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;
use farcooler_store::{Store, workflow::Receipt, workflow_effects::EffectClaim};
#[cfg(test)]
use farcooler_store::workflow::WorkflowError;
use farcooler_workflow::*;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use tokio::sync::{mpsc, oneshot};

mod background_task;
use background_task::{BackgroundTask, Slot, effect_slot, next_finished};
mod scheduling;
mod waiting_join;
mod pass_carry;
mod adapters;
mod process_logs;
mod script_hooks;
pub(crate) mod coding;
mod coding_review_policy;
mod service_owner;
mod coding_execute;
mod command_runner;
mod ticket_brief;
#[cfg(test)]
#[macro_use]
mod test_waits;
#[cfg(test)]
use test_waits::wait_until;
mod coding_native;
mod failure_reason;
mod native_control;
mod native_messages;


#[cfg(test)]
mod native_steering_live_tests;
mod coding_landing;
mod coding_verbs;
mod coding_candidate;
mod coding_ci_rerun;
mod coding_settle;
mod close_run;
mod coding_pr;
mod review_agent;
mod fold_trees;
mod spotlight;
mod builder_resources;
mod build_cap;
mod builder_vms;
#[cfg(test)]
pub(crate) use builder_resources::tests::disk_held_build;
mod places;
mod machine_limits;
pub use places::{DEFAULT_EFFECT_CAP, DEFAULT_LANDING_PLACES, DEFAULT_WORK_PLACES};
use places::{Placed, Places, Pool, WAITS_TO_MOVE};
pub(crate) use places::project_move_wait;
mod build_cleanup;
mod dependency_seed;
mod disk_usage;
mod hold_reconcile;
mod owned_directories;
mod scratch_sweep;
#[cfg(test)]
mod repin_reply_tests;
#[cfg(test)]
mod plan_moved_tests;
#[cfg(test)]
mod build_cleanup_tests;
mod recovery_backoff;
mod restart_pacing;
#[cfg(test)]
mod recovery_backoff_tests;
pub use coding::{AGENT_REVIEWER, CodingConfigExt,CodingConfig, CodingCommand, CodingHarness, CodingReviewer, CodingCi, CodingLanding, CodingPullRequest, LaunchFile, MAX_COMMAND_MS};
pub(crate) use coding::PinnedDefinition;
pub use coding_execute::{CodingReviewReceipt, CodingCiReceipt, write_agent_verdict, write_agent_verdict_with_summary};
mod wire_commands;
pub(crate) use wire_commands::{GetView, encode_plan_get};
mod wire_history;
mod named_tree;
pub use named_tree::{RepoLocks, WorktreeHost};
mod admission;
pub(crate) use admission::Admission;
#[cfg(test)]
mod admission_tests;
#[cfg(test)]
mod publication_bounds_tests;
#[cfg(test)]
mod seat_tests;
#[cfg(test)]
mod engine_view_tests;
#[cfg(test)]
mod member_tests;
#[cfg(test)]
mod review_tests;
#[cfg(test)]
mod decider_tests;
use adapters::{Binding, Journal};
pub use adapters::coding_definition;

mod error;
pub use error::{Error, Result};

/// Never serialized or accepted from a request body. Authority is local to one open.
pub struct Controller { instance: Uuid }
pub struct DecisionSession { instance: Uuid, principal: String }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub id: String,
    pub workspace: String,
    pub expected_revision: u64,
    pub sequence: u64,
    pub command: Command,
}

/// Bounded mutation inbox and committed reads. Both paths recheck caller admission before use.
#[derive(Clone)]
pub struct CommandHandle {
    send: mpsc::Sender<Inbox>,
    // Reads use the committed store without waiting for the effect owner or its git/cleanup work.
    reader: Exec,
}
enum Authority { Controller(Uuid), Decision(Uuid, String) }
enum Inbox {
    Apply(Authority, Box<Request>, i64, oneshot::Sender<Result<Receipt>>),
    State(String, oneshot::Sender<Result<Option<State>>>),
    Wire(Box<Admission>, Box<farcooler_protocol::workflow_commands::Action>, oneshot::Sender<Result<serde_json::Value>>),
    PublicationPreview(Box<Admission>, Box<farcooler_protocol::workflow_commands::Action>, oneshot::Sender<Result<usize>>),
    /// Bring cards under the engine with no run: (workspace, item, column).
    Track(Vec<(String, String, String)>, oneshot::Sender<Result<usize>>),
    /// Move a tracker-only ticket to a column: (workspace, item, column), as `MoveBy` says.
    MoveTicket(String, String, String, MoveBy, oneshot::Sender<Result<bool>>),
    Reconcile,
    /// `resolve_provision` as the wire's Resolve runs it, inside the loop, without an RPC admission (ov-1220).
    #[cfg(test)]
    Resolve(String, String, oneshot::Sender<Result<()>>),
}
impl Inbox {
    fn is_read_only(&self) -> bool {
        matches!(self, Self::State(..) | Self::PublicationPreview(..))
            || matches!(self, Self::Wire(_, action, _) if matches!(**action, farcooler_protocol::workflow_commands::Action::Get))
    }
}
/// Who moves a ticket, for its card's history, and whether they still may when the engine takes the move: asked
/// in the inbox, with no await before the write (R-111, L8). A move the daemon makes for itself always may.
pub struct MoveBy { pub actor: farcooler_store::models::Actor, pub still: Box<dyn FnOnce() -> bool + Send> }
impl MoveBy {
    /// The daemon's own move (a draft's card closed): the runner's, with nobody to recheck.
    pub fn runner() -> Self { Self { actor: farcooler_store::models::Actor::Runner, still: Box::new(|| true) } }
}
impl CommandHandle {
    pub(crate) fn is_closed(&self) -> bool { self.send.is_closed() }
    pub async fn submit(&self, controller: &Controller, request: Request, now_ms: i64) -> Result<Receipt> {
        self.apply(Authority::Controller(controller.instance), request, now_ms).await
    }
    pub async fn decide(&self, session: &DecisionSession, request: Request, now_ms: i64) -> Result<Receipt> {
        self.apply(Authority::Decision(session.instance, session.principal.clone()), request, now_ms).await
    }
    async fn apply(&self, authority: Authority, request: Request, now_ms: i64) -> Result<Receipt> {
        let (send, receive) = oneshot::channel();
        self.send.send(Inbox::Apply(authority, Box::new(request), now_ms, send)).await
            .map_err(|_| Error::Refused("runtime inbox closed"))?;
        receive.await.map_err(|_| Error::Refused("runtime reply closed"))?
    }
    pub async fn state(&self, workspace: &str) -> Result<Option<State>> {
        let (send, receive) = oneshot::channel();
        self.send.send(Inbox::State(workspace.into(), send)).await
            .map_err(|_| Error::Refused("runtime inbox closed"))?;
        receive.await.map_err(|_| Error::Refused("runtime reply closed"))?
    }
    /// Move a tracker-only ticket to `column` on the orchestrator's say. False when the item is not a ticket
    /// at rest (a run owns it), so the caller can say so.
    pub async fn move_ticket(&self, workspace: &str, item: &str, column: &str, by: MoveBy) -> Result<bool> {
        let (send, receive) = oneshot::channel();
        self.send.send(Inbox::MoveTicket(workspace.into(), item.into(), column.into(), by, send)).await
            .map_err(|_| Error::Refused("runtime inbox closed"))?;
        receive.await.map_err(|_| Error::Refused("runtime reply closed"))?
    }
    /// Bring cards under the engine as tracker-only tickets, each in the column it is in. Returns how many were taken.
    pub async fn track(&self, tickets: Vec<(String, String, String)>) -> Result<usize> {
        let (send, receive) = oneshot::channel();
        self.send.send(Inbox::Track(tickets, send)).await.map_err(|_| Error::Refused("runtime inbox closed"))?;
        receive.await.map_err(|_| Error::Refused("runtime reply closed"))?
    }
    /// Trusted runner signals that a delayed local receipt is available; never supplies a result.
    pub async fn reconcile(&self) -> Result<()> {
        self.send.send(Inbox::Reconcile).await.map_err(|_| Error::Refused("runtime inbox closed"))
    }
}

/// Everything one effect needs to run, and nothing a sweep owns. Cheap to clone, so each
/// concurrent effect gets its own copy with its own item's configuration (ov-952).
#[derive(Clone)]
pub struct Exec {
    /// Shared observations for reads outside the writer inbox.
    activities: execution::Activities,
    /// Each pool's places, what holds them and what waits for one (ov-1198).
    places: std::sync::Arc<std::sync::Mutex<Places>>,
    /// What this machine has, for the limits a workflow leaves to the runner (ov-1662).
    machine_size: farcooler_workflow::machine::MachineSize,
    /// The machine limits the current run's workflow sets; `None` takes the runner's defaults.
    machine: Option<farcooler_workflow::machine::Machine>,
    root: PathBuf,
    store: std::sync::Arc<Store>,
    service_mode: bool,
    resource: String,
    base: String,
    coding: Option<CodingConfig>,
    /// When this copy was started, by the sweep's clock and by the monotonic one, so a wait measures
    /// its patience on the same clock its effect was created on.
    launched: Option<(i64, tokio::time::Instant)>,
    /// Time as this copy's waits read it. A test sets it (`Exec::on_clock`).
    clock: std::sync::Arc<dyn crate::clock::Clock>,
    #[cfg(test)]
    test_clock: Option<(crate::clock::TestClock, Duration)>,
    /// This sweep is draining its effects, either for shutdown or after a runner error.
    runner_interrupted: std::sync::Arc<std::sync::atomic::AtomicBool>,
    /// Cleanup takes exclusive access to a tree. Dispatch only tries the lock, so other trees can proceed.
    tree_locks: build_cleanup::TreeLocks,
    disk_usage: disk_usage::DiskUsage,
    holds: hold_reconcile::Holds,
    /// The build folders of the steps running now, their sizes and caps, in every copy (ov-1776).
    live_builds: build_cap::LiveBuilds,
    /// The dependency seed builders' scratch starts from, shared by every copy (ov-1516).
    seeds: dependency_seed::Seeds,
    /// Set by the Service: makes a run's named worktree one the app lists (ov-967).
    pub host: Option<WorktreeHost>,
    /// One first download of a landing remote's main at a time, per remote, shared by every copy (ov-1058 review 3):
    /// four Provisions starting together wait on one download instead of each fetching all of main, and share its failure.
    seeding: std::sync::Arc<std::sync::Mutex<std::collections::BTreeMap<String, std::sync::Arc<coding_landing::Seeding>>>>,
    /// A test's stand-in for the runner user's home, where git and ssh read their own configuration (ov-1026).
    #[cfg(test)]
    pub(super) user_home: Option<PathBuf>,
    #[cfg(test)]
    pub(super) build_free_bytes: Option<u64>,
    /// A test's build folder cap in bytes, under the workflow's whole gigabytes (ov-1776).
    #[cfg(test)]
    pub(super) target_cap_bytes: Option<u64>,
    /// This user's processes and limit as a test sets them; `None` reads the machine's (ov-1501).
    #[cfg(test)]
    pub(super) process_headroom: Option<farcooler_core::process_limit::Headroom>,
    /// A test's stand-in for the platform's file clone under the dependency seed (ov-1524).
    #[cfg(test)]
    pub(super) seed_clone: Option<fn(&Path, &Path) -> std::io::Result<()>>,
    /// A test's stand-in for the load the dependency seed waits under; `None` reads as no load (ov-1843).
    #[cfg(test)]
    pub(super) seed_load: Option<std::sync::Arc<dyn Fn() -> Option<f64> + Send + Sync>>,
    /// Where a test's scratch folders go; by default beside its engine root (ov-1516).
    #[cfg(test)]
    pub(super) scratch_base: Option<PathBuf>,
    /// Where a test wants builders' output, apart from its scratch (ov-1768).
    #[cfg(test)]
    pub(super) build_base: Option<PathBuf>,
    #[cfg(test)]
    cleanup_check: Option<std::sync::Arc<(tokio::sync::Notify, tokio::sync::Notify)>>,
    #[cfg(test)]
    cleanup_test_probe: Option<build_cleanup::CleanupTestProbe>,
    /// Let the resumed-turn fixture observe the wait from its spawned effect.
    #[cfg(test)]
    native_unfinished_waiting: Option<std::sync::Arc<tokio::sync::Notify>>,
    /// A test's stand-in for the machine's running boot; `None` reads the kernel's (ov-1620).
    #[cfg(test)] pub(super) boot: Option<crate::boot_session::Boot>,
    /// A test's runner for every native step's panes, in place of each step's private tmux server (ov-1858).
    #[cfg(test)] pub(super) pane_runner: Option<std::sync::Arc<dyn crate::pane_runner::PaneRunner>>,
    open_file_checks: Option<build_cleanup::OpenFileChecks>,
    /// Builders pause while a landing gate runs, in every copy (ov-1214).
    pub(crate) yielding: crate::yielding::Yielding,
}
impl Exec {
    fn places(&self) -> std::sync::MutexGuard<'_, Places> {
        self.places.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
    /// The sweep's clock, moved on by the time this effect has been running.
    pub(super) fn clock_ms(&self) -> i64 {
        match self.launched {
            Some((at, started)) => at.saturating_add(i64::try_from(self.clock.now().saturating_duration_since(started).as_millis()).unwrap_or(i64::MAX)),
            None => now(),
        }
    }
    /// Each item holds its own resource, so items in one repository never wait on each other
    /// for it. What serializes work on the repository is its own refs, not this name (ov-952).
    pub(crate) fn item_resource(workspace: &str, item: &str) -> String {
        digest(&("workflow-item/v1", workspace, item))
    }
    /// Items enqueued before per-item resources hold the repository's resource instead.
    pub(crate) fn resource_matches(&self, workspace: &str, effect: &Effect) -> bool {
        effect.resource == self.resource || effect.resource == Self::item_resource(workspace, &effect.item)
            // A group holds the landing target for everyone who lands on it.
            || self.coding.as_ref().and_then(|c| c.landing_resource()).is_some_and(|r| r == effect.resource)
    }
    /// An item's definition against what the configuration pins: a group item runs the group's steps.
    pub(super) fn validate_item_definition(&self, item: &Item) -> Result<()> {
        use coding::PinnedDefinition;
        let config = self.coding.as_ref().ok_or(Error::Refused("missing coding config"))?;
        if item.group_of.is_some() { config.validate_pinned_group(&item.definition) } else { config.validate_pinned_definition(&item.definition) }
    }
    pub fn state(&self, workspace: &str) -> Result<Option<State>> {
        Ok(self.store.workflow_state(workspace)?)
    }
}
#[cfg(test)]
impl Exec {
    /// Time since this call on the test clock, when a test has set one: the sweep's stamps then read the test's time.
    fn stopwatch(&self) -> Option<Box<dyn Fn() -> Duration + Send + Sync>> {
        use crate::clock::Clock as _;
        let (clock, _) = self.test_clock.clone()?;
        let at = clock.now();
        Some(Box::new(move || clock.now().saturating_duration_since(at)))
    }
    /// Run this copy's waits on a clock that stands still until a test moves it.
    pub(crate) fn on_clock(&mut self, clock: &crate::clock::TestClock) {
        self.clock = std::sync::Arc::new(clock.clone());
        self.test_clock = Some((clock.clone(), Duration::from_millis(20)));
    }
    /// How far `pump` moves the test clock each time a wait falls asleep: zero leaves it standing still.
    pub(crate) fn drive_by(&mut self, step: Duration) {
        if let Some((_, by)) = &mut self.test_clock { *by = step; }
    }
}
#[cfg(not(test))]
impl Exec {
    fn stopwatch(&self) -> Option<Box<dyn Fn() -> Duration + Send + Sync>> { None }
}
impl std::ops::Deref for Runtime { type Target = Exec; fn deref(&self) -> &Exec { &self.exec } }
impl std::ops::DerefMut for Runtime { fn deref_mut(&mut self) -> &mut Exec { &mut self.exec } }

pub struct Runtime {
    exec: Exec,
    pub(crate) notice_wake: Option<std::sync::Arc<tokio::sync::Notify>>,
    configuration_locks: std::collections::BTreeMap<PathBuf, File>,
    shutdown: Option<tokio::sync::watch::Receiver<bool>>,
    instance: Uuid,
    last_occupancy: Option<String>,
    /// Whether a sweep has cleared the trees an earlier daemon left half deleted (ov-1084).
    trees_recovered: bool,
    next_join_refresh: Option<tokio::time::Instant>,
    /// When red mains are next checked for, and when their CI was last read again (ov-1618).
    next_main_check: Option<tokio::time::Instant>,
    last_main_look: Option<tokio::time::Instant>,
    cleanup_started: Option<tokio::time::Instant>,
    /// Runs on a deleted board whose cancel the engine refused, so the sweep asks once and not on every pass: each
    /// refusal is a permanent receipt (ov-1047 review).
    cancel_refused: std::collections::BTreeSet<(String, String)>,
    /// Uncertain effects the sweep couldn't recover, looked at less and less often (ov-1301).
    recovery: recovery_backoff::RecoveryBackoff,
    restart_pacing: restart_pacing::RestartPacing,
    scheduling: std::sync::Mutex<scheduling::Scheduler>,
    inbox: mpsc::Receiver<Inbox>,
    send: mpsc::Sender<Inbox>,
    next_lease: Option<i64>,
    /// Pending transient cleanup must wake both idle and occupied dispatch loops (ov-1203).
    next_cleanup: Option<tokio::time::Instant>,
    orphan_cleanup_retries: BTreeMap<PathBuf, tokio::time::Instant>,
    /// Frequent build retries and messages do not move this maintenance deadline.
    next_process_log_prune: Option<tokio::time::Instant>,
    next_scratch_sweep: Option<tokio::time::Instant>,
    continuous: bool,
    #[cfg(test)]
    sweeps: usize,
    /// Test hook: make the next result write fail, and count effects joined after a failed sweep.
    #[cfg(test)]
    fail_observe: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    drained: usize,
    // Kept after all state/process owners; dropping the runtime releases ownership.
    _writer: File,
    _repository_writer: Option<File>,
    _landing_writer: Option<File>,
}
impl Drop for Runtime {
    fn drop(&mut self) {
        // Concurrent fork/pre-exec in another thread may briefly inherit a CLOEXEC
        // descriptor. Explicit unlock ends our ownership even during that window.
        if let Err(error) = rustix::fs::flock(&self._writer, rustix::fs::FlockOperation::Unlock) {
            tracing::warn!(%error, "could not unlock isolated workflow writer");
        }
        for file in [&self._repository_writer, &self._landing_writer].into_iter().flatten() {
            let _ = rustix::fs::flock(file, rustix::fs::FlockOperation::Unlock);
        }
    }
}
/// Whether the sweep should ask the engine to cancel a run on a deleted board. A follower ends with the run it
/// follows, and a group whose push is in flight or landed cannot be called back: the engine refuses both, and every
/// refusal is a receipt that stays, so the sweep never asks.
pub(crate) fn cancellable_on_deleted_board(i: &Item) -> bool {
    !matches!(i.phase, Phase::Done | Phase::Cancelled | Phase::Cancelling) && i.follows.is_none()
        && !(!i.members.is_empty() && (i.pushed.is_some() || matches!(i.definition.stages[i.stage].kind, StageKind::Push)))
}
impl Runtime {
    /// Only creates a fresh private fixture; cannot point at an existing repository/DB.
    pub async fn create(root: &Path) -> Result<Self> {
        std::fs::create_dir(root)?;
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700))?;
        std::fs::create_dir(root.join("receipts"))?;
        std::fs::create_dir(root.join("repo"))?;
        let repo = root.join("repo");
        adapters::git(&repo, &["init", "--quiet"]).await?;
        adapters::git(&repo, &["-c", "user.name=Workflow Fixture", "-c", "user.email=fixture@localhost",
            "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "fixture base"]).await?;
        let base = adapters::git(&repo, &["rev-parse", "HEAD"]).await?;
        adapters::git(&repo, &["update-ref", "refs/heads/landed", &base]).await?;
        durable(&root.join("fixture.json"), &serde_json::to_vec(&base)?)?;
        Self::open(root)
    }
    pub fn open(root: &Path) -> Result<Self> {
        let root = root.canonicalize()?;
        let metadata = std::fs::metadata(&root)?;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(Error::Refused("fixture root must be private"));
        }
        let writer = OpenOptions::new().read(true).write(true).create(true).truncate(false)
            .mode(0o600).custom_flags(libc::O_NOFOLLOW).open(root.join("writer.lock"))?;
        rustix::fs::flock(&writer, rustix::fs::FlockOperation::NonBlockingLockExclusive)
            .map_err(|_| Error::Refused("fixture already has a writer"))?;
        let coding_path = root.join("coding.json");
        if coding_path.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink() || m.nlink() > 1) {
            return Err(Error::Refused("coding configuration is an alias"));
        }
        let coding: Option<CodingConfig> = if coding_path.try_exists()? {
            let config: CodingConfig = serde_json::from_slice(&std::fs::read(&coding_path)?)?;
            config.validate()?;
            Some(config)
        } else { None };
        let repository_writer = if let Some(config) = &coding {
            let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
                .mode(0o600).custom_flags(libc::O_NOFOLLOW)
                .open(config.repository.join(".git/farcooler-workflow.lock"))?;
            if file.metadata()?.nlink() != 1 { return Err(Error::Refused("repository writer lock is aliased")); }
            rustix::fs::flock(&file, rustix::fs::FlockOperation::NonBlockingLockExclusive)
                .map_err(|_| Error::Refused("repository already has a configured writer"))?;
            Some(file)
        } else { None };
        // A network remote can't be locked from here; its push leases instead (ov-1026).
        let landing_writer = if let Some(identity) = coding.as_ref().and_then(|c| c.landing.as_ref()).filter(|l| coding::landing_url(l).is_none()) {
            let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
                .mode(0o600).custom_flags(libc::O_NOFOLLOW).open(identity.repository.join("farcooler-workflow.lock"))?;
            if file.metadata()?.nlink() != 1 { return Err(Error::Refused("landing writer lock is aliased")); }
            rustix::fs::flock(&file, rustix::fs::FlockOperation::NonBlockingLockExclusive)
                .map_err(|_| Error::Refused("landing repository already has a configured writer"))?;
            Some(file)
        } else { None };
        for name in if coding.is_some() { vec!["receipts"] } else { vec!["repo", "receipts"] } {
            if root.join(name).canonicalize()? != root.join(name) {
                return Err(Error::Refused("fixture path is an alias"));
            }
        }
        for name in ["fixture.json", "workflow.sqlite", "workflow.sqlite-wal", "workflow.sqlite-shm", "repo/.git"] {
            let path = root.join(name);
            if path.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink() || (m.is_file() && m.nlink() > 1)) {
                return Err(Error::Refused("fixture file is an alias"));
            }
        }
        if coding.is_none() && !root.join("repo/.git").is_dir() { return Err(Error::Refused("fixture git directory is external")); }
        let base: String = match &coding {
            Some(config) => config.base.clone(),
            None => serde_json::from_slice(&std::fs::read(root.join("fixture.json"))?)?,
        };
        if base.len() != 40 || !base.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Error::Refused("fixture base must be a full SHA"));
        }
        let resource = match &coding {
            Some(config) => digest(&("configured-repository/v1", &config.repository)),
            None => digest(&("local-fixture/v1", root.join("repo"))),
        };
        let store = Store::open(root.join("workflow.sqlite"))
            .map_err(|_| Error::Refused("cannot open fixture database"))?;
        let (send, inbox) = mpsc::channel(32);
        let store = std::sync::Arc::new(store);
        let size = machine_limits::this_machine(&root);
        let runtime = Self { inbox, send, next_lease: None, next_cleanup: None, orphan_cleanup_retries: BTreeMap::new(), next_process_log_prune: None, next_scratch_sweep: None, continuous: false,
            #[cfg(test)] sweeps: 0, #[cfg(test)] fail_observe: Default::default(), #[cfg(test)] drained: 0,
            exec: Exec { yielding: crate::yielding::Yielding::at(&root, Some(store.clone())), activities: Default::default(), places: std::sync::Arc::new(std::sync::Mutex::new(Places::load(&root, machine_limits::runner_slots(&size))?)), machine_size: size, machine: None, root, store, service_mode: false, resource, base, coding, launched: None, clock: crate::clock::system(), #[cfg(test)] test_clock: None, runner_interrupted: Default::default(), host: None,
                seeding: Default::default(), tree_locks: Default::default(), disk_usage: Default::default(), holds: Default::default(), live_builds: Default::default(), seeds: Default::default(), #[cfg(test)] user_home: None, #[cfg(test)] build_free_bytes: Some(u64::MAX), #[cfg(test)] target_cap_bytes: None, #[cfg(test)] process_headroom: Some(farcooler_core::process_limit::Headroom { used: 0, limit: usize::MAX }), #[cfg(test)] seed_clone: None, #[cfg(test)] seed_load: None, #[cfg(test)] scratch_base: None, #[cfg(test)] build_base: None, #[cfg(test)] cleanup_check: None, #[cfg(test)] cleanup_test_probe: None, #[cfg(test)] native_unfinished_waiting:  None, #[cfg(test)] boot: None, #[cfg(test)] pane_runner: None, open_file_checks: None },
            notice_wake: None, configuration_locks: Default::default(), shutdown: None, instance: Uuid::now_v7(), last_occupancy: None, trees_recovered: false, next_join_refresh: None, next_main_check: None, last_main_look: None, cleanup_started: None, cancel_refused: Default::default(), recovery: Default::default(), restart_pacing: Default::default(), scheduling: Default::default(),
            _writer: writer, _repository_writer: repository_writer, _landing_writer: landing_writer };
        runtime.validate_native_host()?;
        Ok(runtime)
    }
    /// Most agent sessions (builds and reviews) that run at once across all workspaces. A landing group's steps and
    /// short steps such as provisions have places of their own, so they never wait behind these (ov-1198).
    pub fn set_effect_cap(&mut self, cap: usize) {
        let mut places = self.places();
        places.agent = cap.max(1);
        places.runner_agent = places.agent;
    }
    /// Record what holds a place now, for `workflow get`.
    fn note_holding(&self, running: &[Running]) {
        self.places().holding = running.iter().filter_map(|j| j.pool.map(|pool| Placed::new(&j.workspace, &j.effect, pool))).collect();
    }
    pub fn command_handle(&self, controller: &Controller) -> Result<CommandHandle> {
        self.authorize(controller.instance)?;
        Ok(CommandHandle { send: self.send.clone(), reader: self.exec.clone() })
    }
    pub fn resource(&self) -> &str { &self.resource }
    pub fn controller(&self) -> Controller { Controller { instance: self.instance } }
    pub fn decision_session(&self, controller: &Controller, principal: &str) -> Result<DecisionSession> {
        self.authorize(controller.instance)?;
        if !valid_id(principal) || principal.len() > 100 { return Err(Error::Refused("invalid principal")); }
        Ok(DecisionSession { instance: self.instance, principal: principal.into() })
    }
    fn authorize(&self, instance: Uuid) -> Result<()> {
        if instance == self.instance { Ok(()) } else { Err(Error::Refused("foreign local capability")) }
    }
    pub fn notices(&self, workspace: &str, after_revision: u64)
        -> Result<Vec<farcooler_store::workflow::WorkflowNotice>>
    {
        Ok(self.store.workflow_notices(workspace, after_revision)?)
    }
    pub fn events(&self, workspace: &str) -> Result<Vec<Input>> {
        Ok(self.store.workflow_events(workspace)?)
    }
    pub async fn submit(&self, controller: &Controller, request: Request, now_ms: i64) -> Result<Receipt> {
        self.authorize(controller.instance)?;
        if let Command::Queue { item } = &request.command {
            let check = self.check_queue(&request.workspace, item, request.expected_revision, None, None).await;
            let held = matches!(check, waiting_join::QueueCheck::Held(_));
            if let Some(reason) = self.apply_queue_check(&request.workspace, item, check, now_ms)?
                && let Some(state) = self.state(&request.workspace)?.filter(|s| s.revision == request.expected_revision)
            {
                if held && let Some(checked) = state.items.get(item) {
                    self.record_queue_hold(&request.workspace, item, checked, &reason, now_ms)?;
                }
                return Err(Error::QueueHeld(reason));
            }
        }
        self.submit_now(controller, request, now_ms)
    }
    fn submit_now(&self, controller: &Controller, request: Request, now_ms: i64) -> Result<Receipt> {
        self.authorize(controller.instance)?;
        match &request.command {
            Command::Enqueue { definition, resource, .. } => {
                let item = match &request.command { Command::Enqueue { item, .. } => item, _ => unreachable!() };
                if resource != &self.resource && resource != &Exec::item_resource(&request.workspace, item) {
                    return Err(Error::Refused("noncanonical resource"));
                }
                self.validate_definition(definition)?;
            }
            Command::Cancel { .. } | Command::Retry { .. } | Command::Hold { .. } | Command::ResumeTicket { .. }
            | Command::Queue { .. } | Command::Leave { .. } | Command::Move { .. } | Command::SetModel { .. } => {}
            _ => return Err(Error::Refused("not a controller command")),
        }
        self.apply(request, "controller", Grant::Controller, now_ms)
    }
    pub fn decide(&self, session: &DecisionSession, request: Request, now_ms: i64) -> Result<Receipt> {
        self.authorize(session.instance)?;
        if !matches!(request.command, Command::Approve { .. } | Command::Review { .. }) {
            return Err(Error::Refused("not a decision"));
        }
        self.apply(request, &format!("decision:{}", session.principal),
            Grant::Decision { principal: session.principal.clone() }, now_ms)
    }
    fn apply(&self, request: Request, source: &str, grant: Grant, now_ms: i64) -> Result<Receipt> {
        self.apply_by(request, source, grant, now_ms, None)
    }
    /// `apply`, with the card history naming `by` for any card the command moves (R-108).
    fn apply_by(&self, request: Request, source: &str, grant: Grant, now_ms: i64, by: Option<&farcooler_store::models::Actor>) -> Result<Receipt> {
        let epoch = self.state(&request.workspace)?.map_or(1, |s| s.epoch);
        let request_workspace = request.workspace.clone();
        let receipt = self.store.workflow_apply_by(&Input { schema: 1, id: request.id, workspace: request.workspace,
            expected_revision: request.expected_revision, epoch, source: source.into(),
            source_sequence: request.sequence, now_ms, grant, command: request.command,
            landing_holds: Default::default(), busy_resources: BTreeSet::new() }, by)?;
        if let Some(wake) = &self.notice_wake { wake.notify_one(); }
        // An open Plan draws the pipeline and landing groups from this state (ov-1764).
        if receipt.result.is_ok() {
            if let Ok(board) = Uuid::parse_str(&request_workspace) { crate::engine_stuck::announce_workflow_moved(board); }
        }
        Ok(receipt)
    }
    fn internal(&self, workspace: &str, command: Command, grant: Grant, now_ms: i64) -> Result<Receipt> {
        let state = self.state(workspace)?.ok_or(Error::Refused("missing workspace"))?;
        let sequence = state.source_sequences.get("runtime").copied().unwrap_or(0) + 1;
        self.apply(Request { id: format!("runtime:{}", Uuid::now_v7()), workspace: workspace.into(),
            expected_revision: state.revision, sequence, command }, "runtime", grant, now_ms)
    }
    /// Rebind only idle landing work; executing effects keep the bundle they were admitted under.
    fn refresh_groups(&self, workspace: &str, now_ms: i64) -> Result<()> {
        if let Some(published) = self.store.workflow_configuration(workspace)? {
            let grouping = Grouping { definition: published.definition, policy_pin: published.pin };
            // Ungrouped workflows need no grouping event. Once a grouping exists, an empty
            // publication must still replace it so old landing rules cannot survive removal.
            if self.state(workspace)?.is_some_and(|s| s.grouping.as_ref() != Some(&grouping)
                && (s.grouping.is_some() || !grouping.definition.groups.is_empty())
                // Give the migration first use of an idle group and its tickets.
                && (!self.service_mode || !s.items.values().any(|i| i.group_of.is_some() && i.phase == Phase::Blocked
                    && i.stage == 0 && i.candidate.is_none() && i.pending.is_none() && i.policy_pin != grouping.policy_pin))) {
                self.internal(workspace, Command::RefreshGroups { definition: grouping.definition,
                    policy_pin: grouping.policy_pin }, Grant::Controller, now_ms)?;
            }
        }
        Ok(())
    }
    /// One owned sweep. This API has no delivery cursor, informational ACK or controller dependency.
    /// Effects run concurrently, within the places of each one's pool. A plain sweep starts what is
    /// ready now and waits for it; the service loop also starts follow-on effects as each ends.
    pub async fn pump(&mut self, now_ms: i64) -> Result<usize> {
        #[cfg(test)]
        if let Some((clock, step)) = self.exec.test_clock.clone().filter(|(_, step)| !step.is_zero()) {
            // The waits sleep on the test clock; it moves as they fall asleep, so a wait never takes real time.
            return tokio::select! { biased; swept = self.pump_on(now_ms) => swept, never = clock.drive(step) => match never {} };
        }
        self.pump_on(now_ms).await
    }
    async fn pump_on(&mut self, now_ms: i64) -> Result<usize> {
        #[cfg(test)] { self.sweeps += 1; }
        // The inbox is read while effects run, so cancels and decisions are never held up.
        let (_, placeholder) = mpsc::channel(1);
        let mut inbox = std::mem::replace(&mut self.inbox, placeholder);
        let result = self.sweep(now_ms, &mut inbox).await;
        self.inbox = inbox;
        result
    }
    async fn sweep(&mut self, now_ms: i64, inbox: &mut mpsc::Receiver<Inbox>) -> Result<usize> {
        self.runner_interrupted.store(false, std::sync::atomic::Ordering::SeqCst);
        let mut running: Vec<Running> = Vec::new();
        let mut futures: Vec<Slot> = Vec::new();
        let result = self.sweep_loop(now_ms, inbox, &mut running, &mut futures).await;
        if result.is_err() {
            // One failed write must not kill its siblings mid-effect: stop them, wait for
            // each to end, and keep what each one learned so recovery can read it.
            self.runner_interrupted.store(true, std::sync::atomic::Ordering::SeqCst);
            for job in &running { job.cancel.send_replace(true); }
            while !running.is_empty() {
                let (index, outcome) = next_finished(&mut futures).await;
                let job = running.remove(index);
                self.activities.lock().unwrap().remove(&(job.workspace.clone(), job.effect.id.clone()));
                futures.remove(index);
                #[cfg(test)] { self.drained += 1; }
                if !job.reconciling && let Ok(outcome) = outcome {
                    if let Err(error) = self.write_journal(&Journal { binding: job.binding, outcome }) {
                        tracing::warn!(effect = %job.effect.id, %error, "workflow settlement could not be retained");
                    }
                }
            }
        }
        self.note_holding(&running);
        self.places().waiting.clear();
        // `held` stays until the next scan replaces it, as `moving` does, so an idle runner still names its holds.
        result
    }
    async fn sweep_loop(&mut self, now_ms: i64, inbox: &mut mpsc::Receiver<Inbox>,
        running: &mut Vec<Running>, futures: &mut Vec<Slot>) -> Result<usize>
    {
        let started = std::time::Instant::now();
        let continuous_started = tokio::time::Instant::now();
        let continuous = self.continuous;
        let watch = self.stopwatch();
        let clock = || {
            let elapsed = if let Some(watch) = &watch { watch() } else if continuous { continuous_started.elapsed() } else { started.elapsed() };
            now_ms.saturating_add(i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
        };
        let mut count = 0;
        let workspaces = self.store.workflow_workspaces()?;
        // Recover interrupted cleanup and retain output cleanup intents before starting effects.
        let mut recover_trees = !self.trees_recovered;
        if recover_trees {
            let exec = self.exec.clone();
            let boards = workspaces.clone();
            tokio::task::spawn_blocking(move || exec.recover_trees(&boards))
                .await.map_err(|_| Error::Refused("cleanup recovery worker failed"))?;
            self.trees_recovered = true;
        }
        // Nobody can decide a run on a board that was deleted, so it stops, with the reason on the run (ov-1047).
        for workspace in &workspaces {
            match self.store.workflow_board_deleted(workspace) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(error) => { tracing::warn!(%workspace, %error, "could not tell whether a board was deleted"); continue; }
            }
            let Some(state) = self.state(workspace)? else { continue };
            let asks: Vec<(String, Phase)> = state.items.iter().filter(|(id, i)| cancellable_on_deleted_board(i) && !self.cancel_refused.contains(&(workspace.clone(), (*id).clone())))
                .map(|(id, i)| (id.clone(), i.phase.clone())).collect();
            for (id, phase) in asks {
                let reason = Some("This run was cancelled because its board was deleted.".to_string());
                match self.internal(workspace, Command::Cancel { item: id.clone(), reason }, Grant::Controller, clock()) {
                    Ok(Receipt { result: Err(refusal), .. }) => {
                        tracing::warn!(%workspace, item = %id, phase = ?phase, ?refusal, "the engine refused to cancel a run on a deleted board");
                        self.cancel_refused.insert((workspace.clone(), id));
                    }
                    Ok(_) => {}
                    Err(error) => tracing::warn!(%workspace, item = %id, phase = ?phase, %error, "a run on a deleted board could not be cancelled"),
                }
            }
        }
        let mut stopping = false;
        let mut scan = true;
        let mut cleanup_requested = !continuous || recover_trees
            || self.next_cleanup.is_some_and(|due| tokio::time::Instant::now() >= due);
        let mut cleanup = None;
        // Another read of a red main's CI, off the dispatch path (ov-1618).
        let mut main_look = None;
        let cleanup_interval = if continuous && self.service_mode { build_cleanup::CLEANUP_RETRY_INTERVAL } else { Duration::ZERO };
        loop {
            // Ended groups' candidate branches leave the landing remote (ov-1269), off this loop.
            self.exec.sweep_candidate_branches();
            if scan {
                scan = false;
                let current = self.store.workflow_workspaces()?;
                let before = count;
                let scan_at = clock();
                // Idle polling is due one second after the latest scan. A long cleanup
                // can leave this sweep open for several scans.
                self.next_lease = self.service_mode.then_some(scan_at.saturating_add(1_000));
                self.launch_ready(&current, scan_at, running, futures, &mut count).await?;
                cleanup_requested |= count != before;
                if main_look.is_none() && !stopping {
                    main_look = self.main_look(&current, scan_at)?;
                    if let Some(task) = &mut main_look { task.start(); }
                }
            }
            // A round may walk many trees (ov-1376). Coalesce requests while it is running
            // and keep dispatching commands and effects, even if cleanup is the only work left.
            if cleanup_requested && cleanup.is_none() && !stopping {
                let at = tokio::time::Instant::now();
                let eligible = self.cleanup_started.map_or(at, |last| last + cleanup_interval);
                if at >= eligible {
                    let exec = self.exec.clone();
                    let recover_trees = std::mem::take(&mut recover_trees);
                    let orphans = std::mem::take(&mut self.orphan_cleanup_retries);
                    let prune_logs = self.next_process_log_prune.is_none_or(|due| at >= due);
                    if prune_logs {
                        self.next_process_log_prune = Some(at + build_cleanup::CLEANUP_MAINTENANCE_INTERVAL);
                    }
                    let sweep = self.next_scratch_sweep.is_none_or(|due| at >= due);
                    if sweep {
                        self.next_scratch_sweep = Some(at + scratch_sweep::SWEEP_INTERVAL);
                    }
                    let mut task = BackgroundTask::new(exec.cleanup_round(prune_logs, sweep, recover_trees, orphans));
                    task.start();
                    cleanup = Some(task);
                    cleanup_requested = false;
                    self.cleanup_started = Some(at);
                    self.next_cleanup = None;
                } else {
                    self.next_cleanup = Some(eligible);
                }
            }
            if running.is_empty() && cleanup.is_none() && main_look.is_none() { break; }
            let mut shutdown = self.shutdown.clone();
            let event = tokio::select! {
                _ = self.clock.sleep(Duration::from_secs(1)), if self.continuous && !stopping => Event::Tick,
                (index, result) = next_finished(futures) => Event::Finished(index, result),
                _ = async {
                    match &mut shutdown {
                        Some(signal) => { if !*signal.borrow() { let _ = signal.changed().await; } },
                        None => std::future::pending::<()>().await,
                    }
                }, if !stopping => Event::Shutdown,
                message = inbox.recv() => Event::Message(message),
                result = async { cleanup.as_mut().expect("cleanup in progress").await }, if cleanup.is_some() => Event::CleanupFinished(result),
                _ = build_cleanup::wait_for_retry(self.next_cleanup), if !stopping => Event::CleanupRetry,
                result = async { main_look.as_mut().expect("look in progress").await }, if main_look.is_some() => Event::MainLooked(result),
            };
            match event {
                Event::Tick => { scan = true; }
                Event::CleanupRetry => {
                    self.next_cleanup = None;
                    cleanup_requested = true;
                }
                Event::CleanupFinished(result) => {
                    cleanup = None;
                    let (deadline, orphans) = result?;
                    self.orphan_cleanup_retries = orphans;
                    self.next_cleanup = deadline.into_iter().chain(self.orphan_cleanup_retries.values().copied())
                        .chain(self.next_process_log_prune.into_iter().chain(self.next_scratch_sweep).filter(|_| continuous)).min();
                    // A pending effect may have been waiting for cleanup to release its tree.
                    scan = self.continuous && !stopping;
                }
                Event::MainLooked(result) => {
                    main_look = None;
                    for red in result? {
                        let command = Command::MainGreen { item: red.group.clone(), sha: red.sha.clone() };
                        match self.internal(&red.workspace, command, Grant::Controller, clock())?.result {
                            Ok(_) => {
                                count += 1;
                                // The groups waiting for it can go now.
                                scan = !stopping;
                            }
                            Err(refusal) => tracing::warn!(workspace = %red.workspace, group = %red.group, ?refusal, "a green main was not recorded"),
                        }
                    }
                }
                Event::Shutdown => {
                    stopping = true;
                    main_look = None;
                    scan = false;
                    self.runner_interrupted.store(true, std::sync::atomic::Ordering::SeqCst);
                    for job in running.iter() { job.cancel.send_replace(true); }
                }
                Event::Message(message) => {
                    if let Some(message) = message {
                        let read_only = message.is_read_only();
                        self.receive(message).await;
                        // A cancel may have ended a group.
                        cleanup_requested |= !read_only;
                        // A command may have started work, and a long wait must not hold it back.
                        scan |= self.continuous && !stopping;
                        for job in running.iter() {
                            if self.state(&job.workspace)?.is_some_and(|s| s.items.get(&job.effect.item)
                                .is_some_and(|i| i.phase == Phase::Cancelling)) {
                                job.cancel.send_replace(true);
                            }
                        }
                    }
                }
                Event::Finished(index, result) => {
                    let job = running.remove(index);
                    self.activities.lock().unwrap().remove(&(job.workspace.clone(), job.effect.id.clone()));
                    futures.remove(index);
                    self.note_holding(running);
                    if job.reconciling {
                        let now = clock();
                        let state = self.state(&job.workspace)?.ok_or(Error::Refused("missing state"))?;
                        if let Some(item) = state.items.get(&job.effect.item)
                            .filter(|item| item.phase == Phase::Uncertain && item.pending.as_ref() == Some(&job.effect.id))
                        {
                            let result = match result {
                                Ok(outcome) if outcome != Outcome::Uncertain => {
                                    if self.observe(&job.workspace, &job.effect, outcome, true, now)? {
                                        if item.failure.is_some() { crate::engine_stuck::announce(); }
                                        self.recovery.settled(&job.workspace, &job.effect.id);
                                        count += 1;
                                        cleanup_requested = true;
                                        None
                                    } else { Some("the engine could not accept the recovered result".into()) }
                                }
                                Err(Error::NativeLeftovers(reason)) => {
                                    self.recovery.wait_for_leftovers(&job.workspace, &job.effect, reason, now);
                                    None
                                }
                                Ok(_) => Some("the available evidence could not establish an outcome".into()),
                                Err(error) => Some(error.to_string()),
                            };
                            if let Some(finding) = result {
                                if self.say_uncertain(&job.workspace, &job.effect, item, &finding, now)? { count += 1; }
                                self.recovery.unsettled(&job.workspace, &job.effect.id, Some(finding), now);
                            }
                        }
                        scan |= self.continuous && !stopping;
                        continue;
                    }
                    let (workspace, effect, binding) = (job.workspace, job.effect, job.binding);
                    let mut why = None;
                    let outcome = match result {
                        Ok(outcome) => {
                            match self.write_journal(&Journal { binding, outcome: outcome.clone() }) {
                                Ok(()) => outcome,
                                Err(error) => {
                                    tracing::warn!(effect = %effect.id, %error, "workflow settlement could not be retained");
                                    Outcome::Uncertain
                                }
                            }
                        }
                        Err(error) => {
                            tracing::warn!(effect = %effect.id, %error, "workflow effect requires reconciliation");
                            why = Some(match error { Error::Domain(said) => said.to_string(), other => other.to_string() });
                            Outcome::Uncertain
                        }
                    };
                    // A cancel fences the original Observe; its private settlement
                    // remains available for the Stop effect's quiescence check.
                    let current = self.state(&workspace)?.ok_or(Error::Refused("missing state"))?;
                    if current.items.get(&effect.item).is_some_and(|i| i.pending.as_ref() == Some(&effect.id))
                        && self.observe(&workspace, &effect, outcome, false, clock())?
                        && let Some(why) = why
                        && matches!(effect.kind, EffectKind::Execute(_))
                    {
                        // The step says why it is Uncertain, not only the runner's log: ov-1620's review sat there with
                        // no reason while its log named the files that stopped it (ov-1626). A cancel's stop already
                        // says what it couldn't verify.
                        let why: String = why.chars().filter(|c| !c.is_control()).take(650).collect();
                        let reason = format!("The step ended with a result the runner couldn't take: {why} The runner \
                            checks it again by itself.");
                        self.observe(&workspace, &effect, Outcome::UncertainBecause(reason), true, clock())?;
                    }
                    drop(job._landing);
                    count += 1;
                    // Reclaim while other effects are still running.
                    cleanup_requested = true;
                    scan |= self.continuous && !stopping;
                }
            }
        }
        Ok(count)
    }
    fn admit_effect(&self, claim: &EffectClaim, now_ms: i64) -> Result<bool> {
        Ok(if self.service_mode { self.store.workflow_admit_published_effect(claim, now_ms)? }
            else { self.store.workflow_admit_effect(claim, now_ms)? })
    }
    fn advance_blocked(&mut self, workspaces: &[String], now_ms: i64) -> Result<()> {
        let mut occupancy = Vec::new();
        let mut priority_landing = None;
        let mut held_targets_possible = false;
        let mut blocked_boards = Vec::new();
        for workspace in workspaces {
            if let Some(state) = self.state(workspace)? {
                let waiting_landing = state.items.values().any(|i| i.group_of.is_some()
                    && matches!(i.phase, Phase::Blocked | Phase::WaitingApproval));
                if waiting_landing || state.items.values().any(|i| i.phase == Phase::Blocked) {
                    blocked_boards.push(workspace);
                }
                held_targets_possible |= waiting_landing;
                if let Some((id, group)) = state.waiting_red_main_landing() {
                    priority_landing = Some((workspace.clone(), id.to_owned(), group.resource.clone()));
                }
                for (id, item) in state.items.iter().filter(|(_, i)| owns_resource(i)) {
                    occupancy.push((workspace.clone(), id.clone(), item.resource.clone(), item.run.clone()));
                }
            }
        }
        let holds = if held_targets_possible { self.store.workflow_landing_holds()? } else { Default::default() };
        let fingerprint = digest(&(occupancy, priority_landing, holds));
        let released_or_recovered = self.last_occupancy.as_ref() != Some(&fingerprint);
        self.last_occupancy = Some(fingerprint);
        if released_or_recovered {
            for workspace in blocked_boards {
                // Store stamps actual cross-workspace occupancy in the same transaction.
                self.internal(workspace, Command::Advance, Grant::Controller, now_ms)?;
            }
        }
        Ok(())
    }
    #[allow(clippy::too_many_arguments)] // The waiting and held notes are outputs of the same sweep.
    async fn launch_ready_noting(&mut self, workspaces: &[String], now_ms: i64, running: &mut Vec<Running>,
        futures: &mut Vec<Slot>, count: &mut usize, waiting: &mut Vec<Placed>,
        held: &mut BTreeMap<(String, String), (i64, String)>) -> Result<()>
    {
        for workspace in workspaces {
            if self.adopt_publication(workspace, now_ms)? { *count += 1; }
            self.refresh_groups(workspace, now_ms)?;
        }
        // A green verdict can release a group while older CI jobs keep the sweep open.
        self.advance_blocked(workspaces, now_ms)?;
        // Passive waiting branches used to ask the remote on every dispatch
        // turn. An explicit Queue still verifies the current head immediately.
        let at = tokio::time::Instant::now();
        let ready_queues = if !self.continuous || self.next_join_refresh.is_none_or(|due| at >= due) {
            self.next_join_refresh = Some(at + Duration::from_secs(30));
            // A rebuilt candidate waiting on a person who passed the work before it is compared first (ov-1687).
            self.check_pass_carries(workspaces, now_ms).await?;
            self.check_auto_queues(workspaces, now_ms).await?
        } else {
            BTreeSet::new()
        };
        self.schedule_ready(workspaces, now_ms, &ready_queues)?;
        // Build slots are the workflow's when it sets them, the fewest any workspace asks for (ov-1662). Once none
        // does, the runner's own places come back.
        {
            let slots = machine_limits::build_slots(&self.store, workspaces);
            let mut places = self.places();
            match slots {
                Some(n) => { places.agent = n; places.slots_from_workflow = true; }
                None if places.slots_from_workflow => { places.agent = places.runner_agent; places.slots_from_workflow = false; }
                None => {}
            }
        }
        let started = std::time::Instant::now();
        let watch = self.stopwatch();
        let clock = || now_ms.saturating_add(i64::try_from(watch.as_ref().map_or_else(|| started.elapsed(), |watch| watch()).as_millis()).unwrap_or(i64::MAX));
        for workspace in workspaces {
            let published = if self.service_mode { self.store.workflow_configuration(workspace)? } else { None };
            let mut uncertain = BTreeSet::new();
            let mut effects = self.store.workflow_dispatch_effects(workspace, &[])?;
            if effects.iter().filter(|stored| stored.can_wait_for_slot()).take(2).count() == 2 {
                let state = self.state(workspace)?.ok_or(Error::Refused("missing state"))?;
                self.order_effects(&state, &mut effects)?;
            }
            for stored in effects {
                if self.shutdown.as_ref().is_some_and(|s| *s.borrow()) { return Ok(()); }
                let effect = stored.effect;
                if stored.dispatch_state == "uncertain" { uncertain.insert(effect.id.clone()); }
                if running.iter().any(|j| j.effect.id == effect.id && &j.workspace == workspace) { continue; }
                // Back off an inconclusive recovery or a hold still draining detached processes.
                if matches!(stored.dispatch_state.as_str(), "admitted" | "uncertain")
                    && self.recovery.waiting(workspace, &effect.id, now_ms) {
                    uncertain.insert(effect.id.clone());
                    continue;
                }
                let state = self.state(workspace)?.ok_or(Error::Refused("missing state"))?;
                // A finished item has left live state and has nothing left to run.
                let Some(item) = state.items.get(&effect.item) else { continue };
                if item.pending.as_ref() != Some(&effect.id) { continue; }
                // Resource holds retry at most once a minute, including after a restart.
                if item.phase == Phase::Running && item.failure.as_deref().is_some_and(|reason| reason.starts_with("resource hold:"))
                    && matches!(effect.kind, EffectKind::Execute(StageKind::Run | StageKind::Build | StageKind::Check))
                    && now_ms < effect.created_ms.saturating_add(60_000) { continue; }
                let selected = self.select_item_configuration(workspace, &effect.item, item);
                if matches!(stored.dispatch_state.as_str(), "admitted" | "uncertain") {
                    let tree = self.effect_tree(workspace, &effect);
                    let Ok(tree) = self.tree_lock(&tree).try_read_owned() else { continue };
                    let resolving = stored.dispatch_state == "uncertain";
                    let auto = resolving && item.phase == Phase::Uncertain
                        && matches!(effect.kind, EffectKind::Execute(StageKind::Provision | StageKind::Build | StageKind::Push))
                        && self.recovery.automatic_due(workspace, &effect.id, now_ms);
                    if let Err(error) = selected {
                        if stored.dispatch_state != "uncertain" {
                            tracing::warn!(effect = %effect.id, %error, "retained configuration unavailable; ownership remains uncertain");
                            if self.observe(workspace, &effect, Outcome::Uncertain, false, clock())? {
                                *count += 1;
                                uncertain.insert(effect.id.clone());
                                self.recovery.unsettled(workspace, &effect.id, None, now_ms);
                            }
                        } else {
                            let finding = format!("retained configuration unavailable: {error}");
                            if auto && self.say_uncertain(workspace, &effect, item, &finding, clock())? { *count += 1; }
                            self.recovery.unsettled(workspace, &effect.id, Some(finding), now_ms);
                        }
                        continue;
                    }
                    self.recovery.looking();
                    let binding: Result<Binding> = (|| Ok(Binding::new(workspace, &effect, stored.resource_generation
                        .ok_or(Error::Refused("admitted effect lacks generation"))?, item.iteration, &self.item_base(workspace, &effect)?)))();
                    let binding = match binding {
                        Ok(binding) => binding,
                        Err(error) => {
                            let finding = format!("could not bind the effect: {error}");
                            if auto && self.say_uncertain(workspace, &effect, item, &finding, clock())? { *count += 1; }
                            self.recovery.unsettled(workspace, &effect.id, Some(finding), now_ms);
                            if !resolving && self.observe(workspace, &effect, Outcome::Uncertain, false, clock())? {
                                *count += 1;
                                uncertain.insert(effect.id.clone());
                            }
                            continue;
                        }
                    };
                    if auto && self.coding.is_some() {
                        let exec = self.exec.clone();
                        let (cancel, _) = tokio::sync::watch::channel(false);
                        let probe = binding.clone();
                        self.activities.lock().unwrap().insert((workspace.clone(), effect.id.clone()), Default::default());
                        futures.push(effect_slot(async move {
                            match exec.reconcile_coding(&probe).await {
                                Ok(outcome) if outcome != Outcome::Uncertain => Ok(outcome),
                                Err(error @ Error::NativeLeftovers(_)) => Err(error),
                                _ => exec.auto_settle(&probe).await,
                            }
                        }));
                        running.push(Running { workspace: workspace.clone(), effect, binding, cancel,
                            pool: None, _tree: tree, _landing: None, reconciling: true });
                        continue;
                    }
                    let recovered = async {
                        if matches!(effect.kind, EffectKind::Decide { .. }) {
                            self.recover_hook(&binding, now_ms).map(Some)
                        } else if self.coding.is_some() {
                            self.reconcile_coding(&binding).await.map(Some)
                        } else {
                            self.read_journal(&binding).map(|journal| journal.map(|j| j.outcome))
                        }
                    }.await;
                    let (outcome, why) = match recovered {
                        Ok(outcome) => (outcome.unwrap_or(Outcome::Uncertain), None),
                        Err(Error::NativeLeftovers(reason)) => {
                            uncertain.insert(effect.id.clone());
                            self.recovery.wait_for_leftovers(workspace, &effect, reason, now_ms);
                            continue;
                        }
                        Err(error) => (Outcome::Uncertain, Some(error.to_string())),
                    };
                    if outcome == Outcome::Uncertain {
                        uncertain.insert(effect.id.clone());
                        self.recovery.unsettled(workspace, &effect.id, why, now_ms);
                        if resolving { continue; }
                    } else {
                        self.recovery.settled(workspace, &effect.id);
                    }
                    if self.observe(workspace, &effect, outcome, resolving, clock())? {
                        *count += 1;
                        if resolving && item.failure.is_some() { crate::engine_stuck::announce(); }
                    }
                    continue;
                }
                if item.deciding.is_none() && !matches!(item.phase, Phase::Running | Phase::WaitingSlot | Phase::Cancelling) { continue; }
                // A stop waits for the effect it stops to end; they must not touch one pane at once.
                if let EffectKind::Stop { operation } = &effect.kind {
                    if running.iter().any(|j| &j.effect.id == operation && &j.workspace == workspace) { continue; }
                }
                // Only admitted operations and post-push group accounting may
                // continue on the previous publication while a migration waits. Such a step is
                // not in any pool's line: `workflow get` says why it waits (ov-1552).
                if places::waits_to_move(&effect, item, published.as_ref().map(|c| c.pin.as_str())) { continue; }
                // A stop and a wait take no place; everything else waits for a free place in its own pool, so a
                // landing group or a provision never waits behind a build (ov-1198).
                let pool = Pool::of(&effect, item);
                if let Some(pool) = pool
                    && running.iter().filter(|j| j.pool == Some(pool)).count() >= self.places().cap(pool)
                {
                    waiting.push(Placed::new(workspace, &effect, pool));
                    continue;
                }
                let mut hold = |why: &str| { held.insert((workspace.clone(), effect.item.clone()), (effect.created_ms, why.into())); };
                if self.restart_pacing.delayed(workspace, &effect) {
                    hold(places::PACED_RESTART);
                    if let Some(pool) = pool {
                        let mut placed = Placed::new(workspace, &effect, pool);
                        placed.hold = Some(places::PACED_RESTART.into());
                        waiting.push(placed);
                    }
                    continue;
                }
                let tree = self.effect_tree(workspace, &effect);
                let Ok(tree) = self.tree_lock(&tree).try_read_owned() else { hold(places::TREE_BUSY); continue };
                let landing = match &effect.kind {
                    EffectKind::Execute(StageKind::Land | StageKind::Push | StageKind::PushCandidate | StageKind::PushBranch) => true,
                    EffectKind::Execute(StageKind::Run | StageKind::Check | StageKind::Review(Reviewer::Agent | Reviewer::Dispatch)) =>
                        item.group_of.is_some(),
                    _ => false,
                };
                let landing = if landing {
                    let home = if self.service_mode { self.root.parent().unwrap_or(&self.root) } else { &self.root };
                    let Some(lock) = crate::landing_update::try_landing(home)? else { hold(places::LANDING_BUSY); continue };
                    Some(lock)
                } else { None };
                let Some(claim) = self.store.workflow_claim_effect(workspace, &effect.id,
                    &format!("runtime:{}", self.instance), state.revision, state.epoch,
                    clock(), clock().saturating_add(30_000))? else {
                    if let Some(deadline) = stored.lease_until.filter(|t| *t > clock()) {
                        self.next_lease = Some(self.next_lease.map_or(deadline, |t| t.min(deadline)));
                    }
                    continue;
                };
                // Stop uses retained evidence and never needs current launch files
                // or a new repository lock. A fresh launch still validates all of them.
                let prepared = async {
                    selected?;
                    if matches!(effect.kind, EffectKind::Decide { .. }) { return self.item_base(workspace, &effect); }
                    if matches!(effect.kind, EffectKind::Stop { .. }) {
                        return self.item_base(workspace, &effect);
                    }
                    self.validate_item_launch(workspace, item)?;
                    let base = self.pin_base(workspace, &effect).await?;
                    if self.coding.is_some() {
                        self.prepare_provision_lock(&effect)?;
                        self.prepare_push_lock(&effect)?;
                    }
                    Ok(base)
                }.await;
                let base = match prepared {
                    Ok(base) => base,
                    Err(error) => {
                        tracing::warn!(effect = %effect.id, %error, "workflow item refused before external execution");
                        // No external operation was invoked. Persist the refusal
                        // through the normal admission/observation fence, so Get
                        // exposes Failed rather than silently abandoning the item.
                        if self.admit_effect(&claim, clock())? {
                            // A refusal that is a sentence (an unreadable landing remote, ov-1059) stays on the run.
                            let outcome = if matches!(effect.kind, EffectKind::Stop { .. }) {
                                Outcome::Uncertain
                            } else if let Some(reason) = error.reason() {
                                Outcome::SafeFailureBecause(reason)
                            } else { Outcome::SafeFailure };
                            if self.observe(workspace, &effect, outcome, false, clock())? { *count += 1; }
                        }
                        continue;
                    }
                };
                if !self.admit_effect(&claim, clock())? { continue; }
                let per_minute = self.places().cap(Pool::Agent);
                self.restart_pacing.started(workspace, &effect, per_minute);
                let activity = std::sync::Arc::new(execution::Activity::default());
                self.activities.lock().unwrap().insert((workspace.clone(), effect.id.clone()), activity.clone());
                if item.start_wait().is_some() {
                    crate::engine_stuck::announce_change(Uuid::parse_str(workspace).ok());
                }
                let binding = Binding::new(workspace, &effect, claim.resource_generation, item.iteration, &base);
                // Any I/O failure beyond admission is ambiguous, not a retry permission.
                let (cancel, cancelled) = tokio::sync::watch::channel(false);
                // This effect runs on its own copy of the item's configuration, so the next
                // item's selection cannot change what it sees.
                let mut exec = self.exec.clone();
                exec.launched = Some((clock(), exec.clock.now()));
                let (run_workspace, run_binding) = (workspace.clone(), binding.clone());
                let wait_clock = exec.clock.clone();
                futures.push(effect_slot(execution::WAIT_CLOCK.scope(wait_clock, execution::ACTIVITY.scope(activity.clone(), async move {
                    // Internal adapters own an async session; native agents and configured commands
                    // publish presence only after the real PTY or child exists.
                    let process = exec.coding.is_some() && matches!(run_binding.effect.kind,
                        EffectKind::Execute(StageKind::Build | StageKind::Check | StageKind::Run | StageKind::Review(Reviewer::Agent | Reviewer::Dispatch)));
                    if !process { activity.session.store(true, std::sync::atomic::Ordering::SeqCst); }
                    if matches!(run_binding.effect.kind, EffectKind::Decide { .. }) { exec.execute_hook(&run_binding, Some(cancelled)).await }
                    else if exec.coding.is_some() { exec.execute_coding(&run_workspace, &run_binding, cancelled).await }
                    else { exec.execute(&run_workspace, &run_binding).await }
                }))));
                running.push(Running { workspace: workspace.clone(), effect, binding, cancel, pool, _tree: tree, _landing: landing, reconciling: false });
            }
            self.recovery.keep_only(workspace, &uncertain);
        }
        Ok(())
    }
    fn say_uncertain(&self, workspace: &str, effect: &Effect, item: &farcooler_workflow::Item, finding: &str, now_ms: i64) -> Result<bool> {
        let finding: String = finding.chars().filter(|c| !c.is_control()).take(650).collect();
        let tickets = if effect.members.is_empty() { effect.item.clone() } else {
            effect.members.iter().map(|member| member.item.as_str()).collect::<Vec<_>>().join(", ")
        };
        let tickets: String = tickets.chars().take(250).collect();
        let reason = format!("The runner checked the uncertain step for {tickets}. {finding}");
        if item.failure.as_deref() == Some(&reason) { return Ok(false); }
        let written = self.observe(workspace, effect, Outcome::UncertainBecause(reason), true, now_ms)?;
        if written { crate::engine_stuck::announce(); }
        Ok(written)
    }

    /// Write what an effect found. The engine may refuse the result (evidence for another policy, a
    /// label the step does not declare, a quarantined resource). That must fail the one item, never
    /// end the service for every workspace: a refused result settles the item as `Uncertain`, which
    /// always fits, and a refusal that cannot even be settled is left for a person. True when something was written.
    fn observe(&self, workspace: &str, effect: &Effect, outcome: Outcome, resolving: bool, now_ms: i64) -> Result<bool> {
        #[cfg(test)]
        if !resolving && self.fail_observe.swap(false, std::sync::atomic::Ordering::SeqCst) { return Err(Error::Refused("injected write failure")); }
        let uncertain = outcome == Outcome::Uncertain;
        let disk_wait = matches!(effect.kind, EffectKind::Execute(StageKind::Build | StageKind::Check)) && matches!(&outcome, Outcome::ResourceHold(_));
        let quarantine = matches!(&outcome, Outcome::SafeFailureBecause(reason)
            if reason.starts_with(crate::engine_stuck::QUARANTINE_PREFIX)
                || reason.starts_with(crate::engine_stuck::FIRST_RUN_PREFIX));
        let limit = matches!(&outcome, Outcome::SafeFailureBecause(reason)
            if crate::provider_limit::parse(reason).is_some());
        match self.write_result(workspace, effect, outcome, resolving, now_ms)? {
            Ok(()) => {
                if disk_wait {
                    crate::engine_stuck::announce_change(Uuid::parse_str(workspace).ok());
                } else if quarantine || limit {
                    crate::engine_stuck::announce();
                }
                Ok(true)
            }
            Err(reason) => {
                tracing::warn!(effect = %effect.id, item = %effect.item, ?reason, "workflow result refused");
                // A refused settlement of an unknown outcome has nothing further to say.
                if resolving || uncertain { return Ok(false); }
                Ok(self.write_result(workspace, effect, Outcome::Uncertain, false, now_ms)?.is_ok())
            }
        }
    }
    /// One result write: its refusal is an answer, not an error. Only a store failure is an error
    /// (losing engine authority among them, which should stop the service).
    fn write_result(&self, workspace: &str, effect: &Effect, outcome: Outcome, resolving: bool, now_ms: i64)
        -> Result<std::result::Result<(), Refusal>>
    {
        let outcome = match &outcome {
            // A launch macOS would block meets the same block until a person clears it, so it spends nothing (ov-1511).
            Outcome::SafeFailureBecause(reason) if reason.starts_with(crate::engine_stuck::QUARANTINE_PREFIX) =>
                Outcome::LaunchRefused(reason.clone()),
            // So does a claude at a first-run prompt, until the owner answers it (ov-1705).
            Outcome::SafeFailureBecause(reason) if reason.starts_with(crate::engine_stuck::FIRST_RUN_PREFIX) =>
                Outcome::LaunchRefused(reason.clone()),
            // A provider at its limit refuses the next launch too: the workflow's fallback, or a failure now (ov-1515).
            Outcome::SafeFailureBecause(reason) if let Some((harness, _)) = crate::provider_limit::parse(reason) =>
                Outcome::UsageLimit { harness: harness.into(), reason: reason.clone() },
            Outcome::SafeFailure | Outcome::SafeFailureBecause(_) => {
                let journal = self.journal_path(effect);
                match journal.file_name().and_then(|name| name.to_str()).filter(|_| journal.is_file()) {
                    Some(receipt) => Outcome::SafeFailureWithReceipt {
                        reason: match outcome { Outcome::SafeFailureBecause(reason) => Some(reason), _ => None },
                        receipt: receipt.into(),
                    },
                    None => outcome,
                }
            }
            _ => outcome,
        };
        let command = if let EffectKind::Decide { input, .. } = &effect.kind {
            let result = match outcome { Outcome::Hook(result) => result, _ => HookResult::Missing };
            Command::Decide { item: effect.item.clone(), call: input.call.clone(), fence: effect.fence,
                policy_pin: effect.policy_pin.clone(), result }
        } else if resolving {
            Command::Resolve { item: effect.item.clone(), effect: effect.id.clone(), run: effect.run.clone(),
                fence: effect.fence, outcome }
        } else {
            Command::Observe { item: effect.item.clone(), effect: effect.id.clone(), run: effect.run.clone(),
                fence: effect.fence, outcome }
        };
        let grant = if resolving { Grant::Controller } else {
            Grant::Operation { effect: effect.id.clone(), run: effect.run.clone(), fence: effect.fence }
        };
        Ok(self.internal(workspace, command, grant, now_ms)?.result.map(|_| ()))
    }
    async fn receive(&self, message: Inbox) {
        // The orchestrator's word may have written the receipt an Uncertain effect waits on: look at once (ov-1301).
        if !message.is_read_only() { self.recovery.wake(); }
        match message {
            Inbox::Apply(authority, request, time, reply) => {
                let request = *request;
                let result = match authority {
                    Authority::Controller(instance) => self.submit(&Controller { instance }, request, time).await,
                    Authority::Decision(instance, principal) =>
                        self.decide(&DecisionSession { instance, principal }, request, time),
                };
                // A dropped caller never rolls back an accepted durable command.
                let _ = reply.send(result);
            }
            Inbox::State(workspace, reply) => { let _ = reply.send(self.execution_state(&workspace)); }
            #[cfg(test)]
            Inbox::Resolve(workspace, item, reply) => {
                let _ = reply.send(self.resolve_provision(&self.controller(), &workspace, &item).await);
            }
            Inbox::PublicationPreview(admission, action, reply) => {
                let result = admission.recheck().and_then(|()| admission.permits(&action)).map_err(Error::Domain)
                    .and_then(|()| self.publication_preview(&admission.workspace(), &admission.principal(), &action));
                let _ = reply.send(result);
            }
            Inbox::Wire(admission, action, reply) => {
                let result = async {
                    admission.recheck().and_then(|()| admission.permits(&action))
                        .map_err(|_| Error::Refused("workflow caller authority changed"))?;
                    self.validate_wire_publication(&admission.workspace(), &admission.principal(), &action).await?;
                    let tree = self.prepare_start(&admission.workspace(), &admission.principal(), &action).await?;
                    let close_verified = self.verify_close(&admission.workspace(), &admission.principal(), &action).await?;
                    let queue_check = self.wire_queue_check(&admission.workspace(), &admission.principal(), &action).await?;
                    // The remote is read before anything is written: a commit it does not hold lands nothing.
                    // It is the last await, so the recheck below sees any authority lost while it was pending.
                    let landed_refusal = if let farcooler_protocol::workflow_commands::Action::Landed { item, run, pin, sha, .. } = &*action {
                        self.landed_check(&admission.workspace(), item, run, pin, sha).await?
                    } else { None };
                    // No await separates final retained authority recheck from receipt/transaction.
                    admission.recheck().and_then(|()| admission.permits(&action))
                        .map_err(|_| Error::Refused("workflow caller authority changed"))?;
                    let deciders = admission.deciders().map_err(|_| Error::Refused("workflow caller authority changed"))?;
                    let queue_hold = if let farcooler_protocol::workflow_commands::Action::Queue { item, .. } = &*action {
                        self.apply_queue_check(&admission.workspace(), item, queue_check, now())?
                    } else { None };
                    let get = matches!(*action, farcooler_protocol::workflow_commands::Action::Get);
                    let mut result = if let farcooler_protocol::workflow_commands::Action::Settle { mutation, item, run, pin, landed } = &*action {
                        self.settle_wire(&admission.workspace(), item, run, pin, *landed, mutation.epoch).await?
                    } else if let Some(why) = landed_refusal {
                        serde_json::json!({ "schema": 1, "receipt": { "result": { "Err": why } } })
                    } else if let farcooler_protocol::workflow_commands::Action::Resolve { mutation, item, run, pin } = &*action {
                        self.resolve_wire(&admission.workspace(), item, run, pin, mutation.epoch).await?
                    } else {
                        self.wire_command_with(&admission.workspace(), &admission.principal(), &deciders, Some(&admission.actor()), *action, wire_commands::Prepared { tree, close_verified, queue_hold })?
                    };
                    if get {
                        let epoch = result.pointer("/state/epoch").and_then(|v| v.as_u64()).unwrap_or(1);
                        result["context"] = admission.context(epoch);
                        // A gate's settings can carry secrets the owner set (`--gate-env`): theirs alone (R-111, M1).
                        if !admission.is_owner() { wire_commands::hide_environment(&mut result); }
                    }
                    Ok(result)
                }.await;
                let _ = reply.send(result);
            }
            Inbox::Track(tickets, reply) => { let _ = reply.send(self.track_tickets(&tickets)); }
            Inbox::MoveTicket(workspace, item, column, MoveBy { actor, still }, reply) => {
                let result = if still() { self.move_ticket_now(&workspace, &item, &column, actor) }
                    else { Err(Error::Refused("ticket mover authority changed")) };
                let _ = reply.send(result);
            }
            Inbox::Reconcile => {}
        }
    }
    fn move_ticket_now(&self, workspace: &str, item: &str, column: &str, by: farcooler_store::models::Actor) -> Result<bool> {
        let Some(state) = self.state(workspace)? else { return Ok(false) };
        if !state.items.get(item).is_some_and(|i| i.definition.is_ticket()) { return Ok(false); }
        let sequence = state.source_sequences.get("runtime").copied().unwrap_or(0) + 1;
        let receipt = self.apply_by(Request { id: format!("runtime:{}", Uuid::now_v7()), workspace: workspace.into(),
            expected_revision: state.revision, sequence, command: Command::Move { item: item.into(), to: column.into() } },
            "runtime", Grant::Controller, now(), Some(&by))?;
        // Moving a card to the column it is in changes nothing, and that is not a failure.
        Ok(receipt.result.is_ok() || receipt.result == Err(Refusal::Invalid))
    }
    /// A card the engine refuses (a live worker or landing owns it) stays out and is not an error.
    fn track_tickets(&self, tickets: &[(String, String, String)]) -> Result<usize> {
        let mut taken = 0;
        for (workspace, item, column) in tickets {
            let Some(definition) = Definition::ticket_at(column) else { continue };
            let policy_pin = self.store.workflow_ticket_bundle(&definition)?;
            let Ok(Some(state)) = self.state(workspace).map(|s| Some(s.unwrap_or_else(|| State::empty(workspace.clone(), 1)))) else { continue };
            let sequence = state.source_sequences.get("runtime").copied().unwrap_or(0) + 1;
            let receipt = self.apply(Request { id: format!("track:{}", Uuid::now_v7()), workspace: workspace.clone(),
                expected_revision: state.revision, sequence, command: Command::Enqueue { item: item.clone(),
                    initial_candidate: Some(definition.pin()), definition, policy_pin,
                    resource: Exec::item_resource(workspace, item), dependencies: BTreeSet::new() } },
                "runtime", Grant::Controller, now());
            if receipt.is_ok_and(|r| r.result.is_ok()) { taken += 1; }
        }
        Ok(taken)
    }
    pub async fn run(&mut self, mut shutdown: tokio::sync::watch::Receiver<bool>) -> Result<()> {
        self.shutdown = Some(shutdown.clone());
        self.continuous = true;
        self.retain_interrupted_runs()?;
        self.next_cleanup = Some(tokio::time::Instant::now());
        if self.service_mode {
            self.exec.open_file_checks.get_or_insert_with(Default::default);
        }
        let _holds = self.reconcile_holds();
        loop {
            if *shutdown.borrow() { return Ok(()); }
            // Bounded drain prevents a busy sender from starving effects/shutdown.
            for _ in 0..32 {
                let Ok(message) = self.inbox.try_recv() else { break; };
                if !message.is_read_only() {
                    self.next_cleanup = Some(tokio::time::Instant::now());
                }
                self.receive(message).await;
            }
            if self.pump(now()).await? > 0 { continue; }
            loop {
                let deadline = self.next_lease;
                tokio::select! {
                    changed = shutdown.changed() => {
                        if changed.is_err() || *shutdown.borrow() { return Ok(()); }
                    }
                    message = self.inbox.recv() => {
                        let Some(message) = message else { return Ok(()); };
                        let read_only = message.is_read_only();
                        self.receive(message).await;
                        if !read_only {
                            self.next_cleanup = Some(tokio::time::Instant::now());
                            break;
                        }
                    }
                    _ = async {
                        match deadline {
                            Some(time) => tokio::time::sleep(Duration::from_millis(
                                time.saturating_sub(now()).max(0) as u64)).await,
                            None => std::future::pending::<()>().await,
                        }
                    } => break,
                    _ = build_cleanup::wait_for_retry(self.next_cleanup) => break,
                }
            }
        }
    }
}
/// An effect that has been admitted and is executing.
struct Running {
    workspace: String,
    effect: Effect,
    binding: Binding,
    cancel: tokio::sync::watch::Sender<bool>,
    /// The places it holds; None for a stop or a wait on the base, CI or a pull request, which take none.
    pool: Option<Pool>,
    _tree: tokio::sync::OwnedRwLockReadGuard<()>,
    _landing: Option<std::fs::File>,
    reconciling: bool,
}
enum Event {
    Tick,
    CleanupRetry,
    CleanupFinished(Result<(Option<tokio::time::Instant>, BTreeMap<PathBuf, tokio::time::Instant>)>),
    Finished(usize, Result<Outcome>),
    Shutdown,
    Message(Option<Inbox>),
    MainLooked(Result<Vec<farcooler_store::workflow::RedMain>>),
}
fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default().as_millis().min(i64::MAX as u128) as i64
}
fn durable(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600)
        .custom_flags(libc::O_NOFOLLOW).open(path)?;
    std::io::Write::write_all(&mut file, bytes)?;
    file.sync_all()?;
    File::open(path.parent().ok_or(Error::Refused("missing parent"))?)?.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod coding_tests;
#[cfg(test)]
mod scripted_adapter;
#[cfg(test)]
mod scripted_agent;
#[cfg(test)]
mod template_repo;
#[cfg(test)]
mod concurrency_tests;
#[cfg(test)]
mod start_time_tests;
#[cfg(test)]
mod observe_tests;
#[cfg(test)]
mod coding_verbs_tests;
#[cfg(test)]
mod coding_landing_head_tests;
#[cfg(test)]
mod coding_fold_skip_tests;
#[cfg(test)]
mod coding_gate_tests;
#[cfg(test)]
mod coding_red_base_tests;
#[cfg(test)]
mod coding_setup_rerun_tests;
#[cfg(test)]
mod coding_candidate_tests;
#[cfg(test)]
mod coding_ci_rerun_tests;
#[cfg(test)]
mod coding_remote_tests;
#[cfg(test)]
mod landing_templates_tests;

#[cfg(test)]
mod coding_pr_tests;
#[cfg(test)]
mod gate_tests;
#[cfg(test)]
mod send_back_tests;
#[cfg(test)]
mod pass_carry_tests;
#[cfg(test)]
mod landed_tests;
#[cfg(test)]
mod fold_trees_tests;
#[cfg(test)]
mod main_bundle_tests;

#[cfg(test)]
mod script_hooks_tests;

#[cfg(test)]
pub(crate) mod read_perf_tests;
