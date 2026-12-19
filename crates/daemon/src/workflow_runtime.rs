//! Workflow runtime for private fixtures and the sole ordinary Service owner.
//! The local capability boundary is intended for authenticated embedding, not wire grants.
pub(crate) mod execution;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, OpenOptions};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;
use farcooler_store::{Store, workflow::Receipt};
#[cfg(test)]
use farcooler_store::workflow::WorkflowError;
use farcooler_workflow::*;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use tokio::sync::{mpsc, oneshot};

mod background_task;
use background_task::{BackgroundTask, Slot, effect_slot, next_finished};
mod inbox;
pub(crate) use execution::PlanFacts;
pub use inbox::{CommandHandle, Controller, DecisionSession, MoveBy, Request};
use inbox::Inbox;
mod open;
mod dispatch;
mod observe;
mod scheduling;
mod waiting_join;
mod pass_carry;
mod adapters;
mod process_logs;
mod script_hooks;
pub(crate) mod coding;
mod coding_review_policy;
mod service_owner;
mod publication_classes;
mod coding_execute;
mod verdict_shots;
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
mod effect_clock;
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
pub(crate) use places::{project_move_wait, project_slot_places};
mod build_cleanup;
mod dependency_seed;
mod disk_usage;
mod hold_reconcile;
mod owned_directories;
mod agent_github;
mod scratch_sweep;
#[cfg(test)]
mod repin_reply_tests;
#[cfg(test)]
mod plan_moved_tests;
#[cfg(test)]
mod plan_sections_tests;
#[cfg(test)]
mod build_cleanup_tests;
mod recovery_backoff;
mod restart_pacing;
#[cfg(test)]
mod recovery_backoff_tests;
pub use coding::{AGENT_REVIEWER, CodingConfigExt,CodingConfig, CodingCommand, CodingHarness, CodingReviewer, CodingCi, CodingLanding, CodingPullRequest, LaunchFile, MAX_COMMAND_MS};
pub(crate) use coding::PinnedDefinition;
pub use coding_execute::{CodingReviewReceipt, CodingCiReceipt};
mod verdict_key;
mod review_shell;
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
    /// Unmarked landed runs whose commit the remote was read for and did not hold, by (workspace, item, run): read once (ov-1977).
    landed_unread: std::collections::BTreeSet<(String, String, String)>,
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
    /// Most agent sessions (builds and reviews) that run at once across all workspaces. A landing group's steps and
    /// short steps such as provisions have places of their own, so they never wait behind these (ov-1198).
    pub fn set_effect_cap(&mut self, cap: usize) {
        let mut places = self.places();
        places.agent = cap.max(1);
        places.runner_agent = places.agent;
    }
    /// Record what holds a place now, for `workflow get`.
    fn note_holding(&self, running: &[Running]) {
        let moved = {
            let mut places = self.places();
            let was = places.agents();
            places.holding = running.iter().filter_map(|j| j.pool.map(|pool| Placed::new(&j.workspace, &j.effect, pool))).collect();
            places.agents() != was
        };
        // The places are every board's, so a Plan open on another one says how many are taken too (ov-1758).
        if moved { crate::engine_stuck::announce_slots_taken(); }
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
        let clock = self.stamps(now_ms);
        let continuous = self.continuous;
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
            || self.next_cleanup.is_some_and(|due| self.is_due(due));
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
                count += self.close_landed_on_green(&current, scan_at).await?;
                cleanup_requested |= count != before;
                if main_look.is_none() && !stopping {
                    main_look = self.main_look(&current, scan_at)?;
                    if let Some(task) = &mut main_look { task.start(); }
                }
            }
            // A round may walk many trees (ov-1376). Coalesce requests while it is running
            // and keep dispatching commands and effects, even if cleanup is the only work left.
            if cleanup_requested && cleanup.is_none() && !stopping {
                let at = self.clock.now();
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
                _ = build_cleanup::wait_for_retry(self.clock.clone(), self.next_cleanup), if !stopping => Event::CleanupRetry,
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
    /// A message that may write makes cleanup due at once, and says so; a read doesn't.
    fn wake_cleanup_for(&mut self, message: &Inbox) -> bool {
        if message.is_read_only() { return false; }
        self.next_cleanup = Some(self.clock.now());
        true
    }
    pub async fn run(&mut self, mut shutdown: tokio::sync::watch::Receiver<bool>) -> Result<()> {
        self.shutdown = Some(shutdown.clone());
        self.continuous = true;
        self.retain_interrupted_runs()?;
        self.next_cleanup = Some(self.clock.now());
        if self.service_mode {
            self.exec.open_file_checks.get_or_insert_with(Default::default);
        }
        let _holds = self.reconcile_holds();
        loop {
            if *shutdown.borrow() { return Ok(()); }
            // Bounded drain prevents a busy sender from starving effects/shutdown.
            for _ in 0..32 {
                let Ok(message) = self.inbox.try_recv() else { break; };
                self.wake_cleanup_for(&message);
                self.receive(message).await;
            }
            if self.pump(now()).await? > 0 { continue; }
            loop {
                let (deadline, clock) = (self.next_lease, self.clock.clone());
                tokio::select! {
                    changed = shutdown.changed() => {
                        if changed.is_err() || *shutdown.borrow() { return Ok(()); }
                    }
                    message = self.inbox.recv() => {
                        let Some(message) = message else { return Ok(()); };
                        let wakes = self.wake_cleanup_for(&message);
                        self.receive(message).await;
                        if wakes { break; }
                    }
                    _ = async {
                        match deadline {
                            Some(time) => tokio::time::sleep(Duration::from_millis(
                                time.saturating_sub(now()).max(0) as u64)).await,
                            None => std::future::pending::<()>().await,
                        }
                    } => break,
                    _ = build_cleanup::wait_for_retry(clock, self.next_cleanup) => break,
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
#[path = "../tests/fixtures/coding_config.rs"]
mod coding_config;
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
mod design_review_tests;
#[cfg(test)]
mod arch_security_review_tests;
#[cfg(test)]
mod send_back_tests;
#[cfg(test)]
mod pass_carry_tests;
#[cfg(test)]
mod landed_tests;
#[cfg(test)]
mod landed_red_ci_tests;
#[cfg(test)]
mod fold_trees_tests;
#[cfg(test)]
mod main_bundle_tests;

#[cfg(test)]
mod script_hooks_tests;

#[cfg(test)]
pub(crate) mod read_perf_tests;
