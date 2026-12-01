//! Runtime observations expire with the owned future; nothing here is durable authority.
use super::*;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use farcooler_store::board_ci::CiStatus;
use farcooler_workflow::{Dispatch, LandingCiWait, execution_view, landing_group_number};
use farcooler_store::workflow::StoredEffect;

#[derive(Default)]
pub(crate) struct Activity {
    process: AtomicU32,
    started: AtomicBool,
    settling: AtomicBool,
    pub(crate) startup_stall: Mutex<Option<String>>,
    landing_logs: OnceLock<PathBuf>,
    ci_runs: Mutex<BTreeMap<usize, (u64, CiStatus)>>,
    pub(super) session: AtomicBool,
    pub(super) lost: AtomicBool,
}
impl Activity {
    fn alive(&self) -> bool {
        let pid = self.process.load(Ordering::SeqCst);
        self.settling.load(Ordering::SeqCst) || self.session.load(Ordering::SeqCst) || (pid > 0 && crate::effect_runner::present(pid))
    }
    /// Supervision handed the result to the still-owned adapter for verification and receipt writing.
    pub(super) fn settle(&self) {
        self.settling.store(true, Ordering::SeqCst);
    }
}
pub(super) type Activities = Arc<Mutex<BTreeMap<(String, String), Arc<Activity>>>>;
tokio::task_local! { pub(crate) static ACTIVITY: Arc<Activity>; }

/// Use the provider's validated run ID even when it omits the attempt number.
pub(super) fn observe_ci_run(workflow_index: usize, id: u64, status: CiStatus) {
    let _ = ACTIVITY.try_with(|activity| {
        if let Ok(mut runs) = activity.ci_runs.lock() {
            runs.insert(workflow_index, (id, status));
        }
    });
}

type LandingWaits = Mutex<BTreeMap<(String, String), (String, LandingCiWait)>>;

fn landing_waits() -> &'static LandingWaits {
    #[cfg(test)]
    {
        thread_local! { static WAITS: &'static LandingWaits = Box::leak(Box::default()); }
        WAITS.with(|waits| *waits)
    }
    #[cfg(not(test))]
    {
        static WAITS: std::sync::LazyLock<LandingWaits> = std::sync::LazyLock::new(Default::default);
        &WAITS
    }
}

/// A notice exists only while the owned push is in the predecessor wait.
pub(super) struct LandingWaitNotice<'a> {
    binding: &'a Binding,
    key: (String, String),
    since_ms: i64,
    shown_minute: Option<i64>,
}

impl<'a> LandingWaitNotice<'a> {
    pub(super) fn new(binding: &'a Binding) -> Self {
        Self { binding, key: (binding.workspace.clone(), binding.effect.id.clone()), since_ms: now(), shown_minute: None }
    }

    pub(super) fn report(&mut self, predecessor: &str, ci_run_ids: Vec<u64>) {
        let wait = LandingCiWait { predecessor: predecessor.into(), ci_run_ids, since_ms: self.since_ms };
        let minute = wait.elapsed_minutes(now());
        let changed = landing_waits().lock().is_ok_and(|mut waits| {
            let entry = (self.binding.effect.item.clone(), wait);
            if waits.get(&self.key) == Some(&entry) { return false; }
            waits.insert(self.key.clone(), entry);
            true
        });
        if changed || self.shown_minute != Some(minute) {
            self.shown_minute = Some(minute);
            self.announce();
        }
    }

    fn announce(&self) {
        crate::engine_stuck::announce_change(Uuid::parse_str(&self.binding.workspace).ok());
    }
}

impl Drop for LandingWaitNotice<'_> {
    fn drop(&mut self) {
        if landing_waits().lock().is_ok_and(|mut waits| waits.remove(&self.key).is_some()) {
            self.announce();
        }
    }
}

pub(crate) fn landing_wait_notices(now_ms: i64) -> Vec<crate::engine_stuck::Stuck> {
    landing_waits().lock().map(|waits| waits.iter().map(|((workspace, _), (item, wait))| {
        crate::engine_stuck::Stuck {
            workspace: workspace.clone(), item: item.clone(), since_ms: wait.since_ms,
            question: format!("Landing group {} passed its check. {}", landing_group_number(item), wait.text(now_ms)),
        }
    }).collect()).unwrap_or_default()
}

/// Pins a real child until its supervisor stops observing it, including cancellation.
pub(crate) struct Process(Option<Arc<Activity>>);
pub(crate) fn process(pid: u32) -> Process {
    let activity = ACTIVITY.try_with(Arc::clone).ok();
    if let Some(activity) = &activity {
        activity.process.store(pid, Ordering::SeqCst);
        activity.settling.store(false, Ordering::SeqCst);
        activity.started.store(true, Ordering::SeqCst);
    }
    Process(activity)
}
impl Process {
    pub(crate) fn settle(&self) {
        if let Some(activity) = &self.0 { activity.settle(); }
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        if let Some(activity) = &self.0 { activity.process.store(0, Ordering::SeqCst); }
    }
}

pub(super) async fn watch_landing_progress(workspace: &str, logs: Option<&Path>) -> std::convert::Infallible {
    let Some(logs) = logs else { match std::future::pending::<std::convert::Infallible>().await {} };
    let _ = ACTIVITY.try_with(|activity| activity.landing_logs.set(logs.to_owned()));
    let Ok(board) = Uuid::parse_str(workspace) else { match std::future::pending::<std::convert::Infallible>().await {} };
    let mut interval = tokio::time::interval(Duration::from_secs(5));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut shown = None;
    loop {
        interval.tick().await;
        let observed = landing_check(logs).map(|step| {
            let minutes = now().saturating_sub(step.since_ms) / 60_000;
            (step, minutes)
        });
        if observed != shown {
            shown = observed;
            crate::engine_stuck::announce_landing_progress(board);
        }
    }
}

/// Show the longest-running current check when families run in parallel.
fn landing_check(logs: &Path) -> Option<farcooler_workflow::LandingCheck> {
    use std::io::Read;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let steps = logs.join("active-steps");
    if !steps.symlink_metadata().ok()?.is_dir() { return None; }
    std::fs::read_dir(steps).ok()?.take(32).filter_map(|entry| {
        let path = entry.ok()?.path();
        if path.extension()?.to_str()? != "json" { return None; }
        let file = std::fs::OpenOptions::new().read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW).open(path).ok()?;
        let meta = file.metadata().ok()?;
        if !meta.is_file() || meta.nlink() != 1 { return None; }
        let mut bytes = Vec::new();
        file.take(4096).read_to_end(&mut bytes).ok()?;
        let mut step: farcooler_workflow::LandingCheck = serde_json::from_slice(&bytes).ok()?;
        step.label = step.label.chars().filter(|c| !c.is_control()).take(256).collect();
        (step.since_ms > 0 && !step.label.is_empty()).then_some(step)
    }).min_by_key(|step| step.since_ms)
}

impl Exec {
    pub(super) fn landing_ci_runs(&self, workspace: &str, effect: &str) -> Vec<u64> {
        let activity = self.activities.lock().ok().and_then(|activities| activities.get(&(workspace.into(), effect.into())).cloned());
        let Some(runs) = activity.as_ref().and_then(|activity| activity.ci_runs.lock().ok()) else { return Vec::new() };
        let mut pending: Vec<_> = runs.values().filter_map(|(id, status)|
            matches!(status, CiStatus::Queued | CiStatus::Running | CiStatus::Unknown).then_some(*id)).collect();
        if pending.is_empty() {
            pending.extend(runs.values().map(|(id, _)| *id));
        }
        pending.sort_unstable();
        pending.dedup();
        pending
    }

    pub(super) fn board_order(&self, state: &State) -> Result<BTreeMap<String, usize>> {
        let Ok(id) = Uuid::parse_str(&state.workspace) else { return Ok(BTreeMap::new()) };
        let keys = self.store.board_task_keys(id).map_err(Error::Domain)?;
        let mut order: BTreeMap<_, _> = keys.into_iter().enumerate().map(|(index, key)| (key, index)).collect();
        // A run may have been started using a card UUID or a former key.
        for item in state.items.keys() {
            if order.contains_key(item) { continue; }
            let Some(id) = self.store.workflow_item_task(&state.workspace, item)? else { continue };
            let task = self.store.get_task(id).map_err(Error::Domain)?;
            if let Some(&position) = order.get(&task.key) { order.insert(item.clone(), position); }
        }
        Ok(order)
    }

    pub(super) fn order_effects(&self, state: &State, effects: &mut [StoredEffect]) -> Result<()> {
        if effects.iter().filter(|stored| stored.can_wait_for_slot()).take(2).count() < 2 { return Ok(()); }
        let order = self.board_order(state)?;
        if order.is_empty() { return Ok(()); }
        // Permute only effects competing for the same pool. Recovery, stops,
        // and landing groups keep their original places in the scan.
        for pool in [Pool::Agent, Pool::Work] {
            let competing = |stored: &StoredEffect| {
                stored.can_wait_for_slot()
                    && state.items.get(&stored.effect.item).is_some_and(|item| Pool::of(&stored.effect, item) == Some(pool))
            };
            let mut candidates = effects.iter().filter(|stored| competing(stored)).cloned().collect::<Vec<_>>();
            candidates.sort_by_key(|stored| order.get(&stored.effect.item).copied().unwrap_or(usize::MAX));
            let mut ordered = candidates.into_iter();
            for stored in effects.iter_mut().filter(|stored| competing(stored)) {
                *stored = ordered.next().expect("one effect per slot in the scan");
            }
        }
        Ok(())
    }

    /// Same launch order and slot holders across boards. A missing runtime owner never means Running.
    pub(super) fn execution_state(&self, workspace: &str) -> Result<Option<State>> {
        Ok(self.execution_snapshot(workspace)?.map(|(state, _)| state))
    }

    pub(super) fn execution_snapshot(&self, workspace: &str) -> Result<Option<(State, Vec<Placed>)>> {
        let Some(mut state) = self.state(workspace)? else { return Ok(None) };
        let activities = self.activities.lock().map_err(|_| Error::Refused("execution observations unavailable"))?.clone();
        let now_ms = self.clock_ms();
        let mut queued = Vec::new();
        let mut holders = Vec::new();
        let mut effects = BTreeMap::new();
        let mut landing_groups = std::collections::HashSet::new();
        let mut landing_processes = Vec::new();
        for board in self.store.workflow_workspaces()? {
            let running: Vec<_> = activities.keys().filter(|(workspace, _)| workspace == &board)
                .map(|(_, effect)| effect.as_str()).collect();
            let mut effects_in_board = self.store.workflow_dispatch_effects(&board, &running)?;
            if effects_in_board.is_empty() { continue; }
            let other = if board == workspace { None } else { self.state(&board)? };
            let board_state = if board == workspace { Some(&state) } else { other.as_ref() };
            if let Some(board_state) = board_state {
                self.order_effects(board_state, &mut effects_in_board)?;
            }
            for stored in effects_in_board {
                let key = (board.clone(), stored.effect.id.clone());
                let pool = board_state.and_then(|state| state.items.get(&stored.effect.item))
                    .and_then(|item| Pool::of(&stored.effect, item));
                // A live pre-admission claim is launching, so it holds a slot rather than a place in line.
                let claimed = stored.has_live_claim(now_ms);
                if (activities.contains_key(&key) || claimed) && pool.is_some() {
                    holders.push((pool, format!("{}/{}", board, stored.effect.item)));
                } else if let Some(pool) = pool && stored.can_wait_for_slot()
                    && board_state.and_then(|s| s.items.get(&stored.effect.item)).and_then(Item::build_disk_wait).is_none() {
                    queued.push(Placed::new(&board, &stored.effect, pool));
                }
                if stored.active && board == workspace { effects.insert(stored.effect.id.clone(), stored); }
            }
        }
        for (id, item) in state.items.iter_mut().filter(|(_, i)| matches!(i.phase, Phase::Running | Phase::WaitingSlot | Phase::Uncertain | Phase::Cancelling)) {
            let key = (workspace.to_owned(), item.pending.clone().unwrap_or_default());
            let activity = activities.get(&key);
            let stored = effects.get(&key.1);
            if crate::engine_stuck::project_leftover_wait(workspace, item) { continue; }
            if item.phase == Phase::Cancelling { continue; }
            // A kept uncertainty is an outcome, not evidence that a live session disappeared.
            if item.phase == Phase::Uncertain && activity.is_none() {
                if item.stopping.is_some() && item.failure.is_none() {
                    item.execution = Some(execution_view(Dispatch::UncertainBecause(
                        "The cancellation receipt could not be verified. The original process and its external effects must be checked before this run can be closed."),
                        None, Vec::new()));
                }
                continue;
            }
            let startup_stall = activity.and_then(|a| a.startup_stall.lock().ok()?.clone());
            let dispatch = match stored.map(|s| s.dispatch_state.as_str()) {
                Some("pending") => Dispatch::Pending,
                Some("claimed") if stored.and_then(|s| s.lease_until).is_some_and(|t| t > now_ms) =>
                    Dispatch::Claimed { alive: false, lost: None },
                Some("claimed") => Dispatch::Pending,
                Some("admitted") if activity.is_some() => {
                    let activity = activity.unwrap();
                    let alive = activity.alive();
                    let lost = (activity.lost.load(Ordering::SeqCst)
                        || (!alive && activity.started.load(Ordering::SeqCst)))
                        .then_some("The claimed process or session was lost without a receipt.");
                    match startup_stall.as_deref() {
                        Some(reason) if lost.is_none() && alive => Dispatch::Stalled(reason),
                        _ => Dispatch::Claimed { alive, lost },
                    }
                }
                _ => Dispatch::Uncertain,
            };
            let pool = stored.and_then(|s| Pool::of(&s.effect, item));
            let position = queued.iter().filter(|p| Some(p.pool) == pool)
                .position(|p| p.workspace == workspace && p.effect == key.1).map(|i| i + 1);
            let holding = holders.iter().filter(|(p, _)| *p == pool).map(|(_, h)| h.clone()).collect();
            let mut view = execution_view(dispatch, position, holding);
            if view.phase == Phase::WaitingSlot && let Some(reason) = item.build_disk_wait() {
                view.text = reason.into();
                view.position = None;
                view.holders.clear();
            }
            if view.phase == Phase::Running && item.group_of.is_some()
                && matches!(stored.map(|s| &s.effect.kind), Some(EffectKind::Execute(StageKind::Run)))
                && let Some(activity) = activity
            {
                let group = activity.process.load(Ordering::SeqCst) as i32;
                if group > 1 {
                    landing_groups.insert(group);
                    landing_processes.push((id.clone(), group));
                    view.landing_check = activity.landing_logs.get().and_then(|path| landing_check(path));
                }
            }
            if view.phase == Phase::Running && matches!(stored.map(|s| &s.effect.kind), Some(EffectKind::Execute(StageKind::Push)))
                && let Some(wait) = landing_waits().lock().ok().and_then(|waits| waits.get(&key).map(|(_, wait)| wait.clone()))
            {
                view.text = wait.text(now_ms);
                view.landing_wait = Some(wait);
            }
            item.phase = view.phase.clone();
            item.execution = Some(view);
        }
        let mut waits = self.yielding.heavy_lock_waits(&landing_groups);
        for (id, group) in landing_processes {
            if let Some(view) = state.items.get_mut(&id).and_then(|item| item.execution.as_mut()) {
                view.heavy_lock_wait = waits.remove(&group);
            }
        }
        Ok(Some((state, queued)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::concurrency_tests::enqueue_item;

    #[test]
    fn landing_progress_uses_the_oldest_current_parallel_step() {
        let dir = tempfile::tempdir().unwrap();
        let steps = dir.path().join("active-steps");
        std::fs::create_dir(&steps).unwrap();
        std::fs::write(steps.join("web.json"), r#"{"label":"Web tests","since_ms":1800}"#).unwrap();
        std::fs::write(steps.join("rust.json"), r#"{"label":"Clippy","since_ms":1000}"#).unwrap();
        std::fs::write(steps.join("rust.tmp"), r#"{"label":"Old check","since_ms":1}"#).unwrap();
        assert_eq!(landing_check(dir.path()).unwrap().label, "Clippy");
        std::fs::remove_file(steps.join("rust.json")).unwrap();
        let step = landing_check(dir.path()).unwrap();
        assert_eq!((step.label.as_str(), step.since_ms), ("Web tests", 1800));
    }

    fn admit(runtime: &Runtime) -> Effect {
        let state = runtime.state("w").unwrap().unwrap();
        let effect = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.active).unwrap().effect;
        let now = runtime.clock_ms();
        let claim = runtime.store.workflow_claim_effect("w", &effect.id, "test-owner", state.revision,
            state.epoch, now, now + 30_000).unwrap().unwrap();
        assert!(runtime.store.workflow_admit_effect(&claim, now).unwrap());
        effect
    }

    #[tokio::test]
    async fn a_silent_native_agent_is_stalled_and_needs_you_at_sixty_seconds() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let ticket = "ov-1469";
        enqueue_item(&mut runtime, "w", ticket, coding_definition(false));
        let effect = admit(&runtime);
        let activity = Arc::new(Activity::default());
        activity.session.store(true, Ordering::SeqCst);
        runtime.activities.lock().unwrap().insert(("w".into(), effect.id), activity.clone());

        tokio::time::pause();
        ACTIVITY.scope(activity, async {
            let startup = crate::engine_stuck::Startup::new("w", ticket, "codex");
            tokio::time::advance(Duration::from_secs(59)).await;
            startup.observe(false, false, None, None);
            assert!(crate::engine_stuck::list().is_empty());
            assert_ne!(runtime.execution_state("w").unwrap().unwrap().items[ticket].phase, Phase::Stalled);

            tokio::time::advance(Duration::from_secs(1)).await;
            startup.observe(false, false, None, None);
            let items = crate::engine_stuck::list();
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].item, ticket);
            assert!(items[0].question.contains("codex has not reported its start within 60 seconds"));
            assert!(items[0].question.contains("blocked during launch or waiting for input"));
            let state = runtime.execution_state("w").unwrap().unwrap();
            assert_eq!(state.items[ticket].phase, Phase::Stalled);
            assert_eq!(state.items[ticket].execution.as_ref().unwrap().text, items[0].question);

            use farcooler_protocol::workflow_commands::{Action, Mutation};
            let item = &state.items[ticket];
            let retry = Action::Retry { mutation: Mutation { id: "retry-stalled".into(), revision: state.revision,
                epoch: state.epoch, sequence: 1 }, item: ticket.into(), run: item.run.clone(), pin: item.pin.clone() };
            let answer = runtime.wire_command("w", "orchestrator", retry.clone()).unwrap();
            let guidance = answer["receipt"]["reason"].as_str().unwrap();
            assert!(guidance.contains("farcooler workflow hold w ov-1469"), "{guidance}");
            assert!(guidance.contains("farcooler workflow resume-ticket w ov-1469"), "{guidance}");

            startup.observe(true, false, None, None);
            assert_eq!(runtime.wire_command("w", "orchestrator", retry).unwrap(), answer, "a retried request keeps its receipt");
            assert!(crate::engine_stuck::list().is_empty());
            assert_eq!(runtime.execution_state("w").unwrap().unwrap().items[ticket].phase, Phase::Running);
        }).await;
    }

    #[tokio::test]
    async fn workflow_execution_normal_child_exit_stays_present_until_adapter_returns() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        enqueue_item(&mut runtime, "w", "one", coding_definition(false));
        let effect = admit(&runtime);
        let activity = Arc::new(Activity::default());
        runtime.activities.lock().unwrap().insert(("w".into(), effect.id.clone()), activity.clone());
        ACTIVITY.scope(activity, async {
            assert!(crate::effect_runner::fixture(dir.path(), "exit 0", &dir.path().join("child.log"),
                Duration::from_secs(5), &[]).await.unwrap());
            // The real child is reaped, but this adapter still has receipt verification to do.
            let state = runtime.execution_state("w").unwrap().unwrap();
            assert_eq!(state.items["one"].phase, Phase::Running);
            assert!(!state.items["one"].execution.as_ref().unwrap().text.contains("lost"));
            tokio::task::yield_now().await;
            assert_eq!(runtime.execution_state("w").unwrap().unwrap().items["one"].phase, Phase::Running);
        }).await;
        runtime.activities.lock().unwrap().clear();
        assert_eq!(runtime.execution_state("w").unwrap().unwrap().items["one"].phase, Phase::Uncertain);
    }

    #[tokio::test]
    async fn workflow_execution_exit_before_supervision_distinguishes_completion_from_loss() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        enqueue_item(&mut runtime, "w", "one", coding_definition(false));
        let effect = admit(&runtime);
        for killed in [false, true] {
            let activity = Arc::new(Activity::default());
            runtime.activities.lock().unwrap().insert(("w".into(), effect.id.clone()), activity.clone());
            ACTIVITY.scope(activity, async {
                let mut child = tokio::process::Command::new("/bin/sh")
                    .args(["-c", if killed { "exec sleep 30" } else { "exit 0" }]).spawn().unwrap();
                let pid = child.id().unwrap();
                let presence = process(pid);
                if killed { unsafe { libc::kill(pid as i32, libc::SIGKILL); } }
                crate::effect_runner::exited(pid).await.unwrap();
                // Read before supervision observes or reaps the result: a normal exit is not loss.
                let state = runtime.execution_state("w").unwrap().unwrap();
                assert_eq!(state.items["one"].phase, if killed { Phase::Uncertain } else { Phase::Running });
                child.wait().await.unwrap();
                drop(presence);
            }).await;
        }
    }

    #[tokio::test]
    async fn workflow_execution_stored_uncertainty_is_not_replaced_with_session_loss() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        enqueue_item(&mut runtime, "w", "one", coding_definition(false));
        let effect = admit(&runtime);
        runtime.observe("w", &effect, Outcome::Uncertain, false, runtime.clock_ms()).unwrap();
        let state = runtime.execution_state("w").unwrap().unwrap();
        assert_eq!(state.items["one"].phase, Phase::Uncertain);
        assert!(state.items["one"].execution.is_none(), "no runtime loss was observed");
        assert_eq!(Some(state), runtime.state("w").unwrap());
    }

    #[tokio::test]
    async fn workflow_execution_handle_never_exposes_unclaimed_running_intent() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        enqueue_item(&mut runtime, "w", "one", coding_definition(false));
        let controller = runtime.controller();
        let handle = runtime.command_handle(&controller).unwrap();
        let (_, state) = tokio::join!(async {
            let message = runtime.inbox.recv().await.unwrap();
            runtime.receive(message).await;
        }, handle.state("w"));
        let state = state.unwrap().unwrap();
        assert_eq!(state.items["one"].phase, Phase::WaitingSlot);
        assert_eq!(state.items["one"].execution.as_ref().unwrap().position, Some(1));
        assert_eq!(Some(state), runtime.execution_state("w").unwrap());
    }

    #[tokio::test]
    async fn workflow_execution_live_claim_holds_a_slot_instead_of_a_queue_place() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        for id in ["one", "two", "three"] { enqueue_item(&mut runtime, "w", id, coding_definition(false)); }
        let state = runtime.state("w").unwrap().unwrap();
        let effect = state.items["one"].pending.as_ref().unwrap();
        let at = runtime.clock_ms();
        runtime.store.workflow_claim_effect("w", effect, "test-owner", state.revision,
            state.epoch, at, at + 30_000).unwrap().unwrap();
        let state = runtime.execution_state("w").unwrap().unwrap();
        assert_eq!(state.items["one"].phase, Phase::Starting);
        for (id, position) in [("two", 1), ("three", 2)] {
            let view = state.items[id].execution.as_ref().unwrap();
            assert_eq!(view.phase, Phase::WaitingSlot);
            assert_eq!(view.position, Some(position));
            assert_eq!(view.holders, vec!["w/one"]);
        }
        // A claim that expires before admission returns to its original place in line.
        runtime.exec.launched = Some((at + 30_001, std::time::Instant::now()));
        let state = runtime.execution_state("w").unwrap().unwrap();
        for (id, position) in [("one", 1), ("two", 2), ("three", 3)] {
            let view = state.items[id].execution.as_ref().unwrap();
            assert_eq!(view.phase, Phase::WaitingSlot);
            assert_eq!(view.position, Some(position));
            assert!(view.holders.is_empty());
        }
    }
}
