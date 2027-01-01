//! Runtime observations expire with the owned future; nothing here is durable authority.
use super::*;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use farcooler_workflow::{Dispatch, execution_view};
use farcooler_store::workflow::StoredEffect;
use super::places::waits_to_move;

#[derive(Default)]
pub(crate) struct Activity {
    process: AtomicU32,
    started: AtomicBool,
    settling: AtomicBool,
    pub(crate) startup_stall: Mutex<Option<String>>,
    /// What the live agent's screen asks, while it asks (ov-1580). Outranks a stall: it says why it is quiet.
    pub(crate) question: Mutex<Option<String>>,
    /// Since when the step has waited for a landing remote that doesn't answer, while it does (ov-2329).
    remote_away: Mutex<Option<i64>>,
    /// Whether a landing gate holds the live agent stopped (ov-1829).
    pub(crate) paused: AtomicBool,
    landing_logs: OnceLock<PathBuf>,
    /// The builders this landing gate let run on, and why (ov-2068).
    gate_notes: OnceLock<crate::yielding::GateNotes>,
    pub(in crate::workflow_runtime) session: AtomicBool,
    pub(in crate::workflow_runtime) lost: AtomicBool,
}
impl Activity {
    fn alive(&self) -> bool {
        let pid = self.process.load(Ordering::SeqCst);
        self.settling.load(Ordering::SeqCst) || self.session.load(Ordering::SeqCst) || (pid > 0 && crate::effect_runner::present(pid))
    }
    /// Supervision handed the result to the still-owned adapter for verification and receipt writing.
    pub(in crate::workflow_runtime) fn settle(&self) {
        self.settling.store(true, Ordering::SeqCst);
    }
}
pub(in crate::workflow_runtime) type Activities = Arc<Mutex<BTreeMap<(String, String), Arc<Activity>>>>;
tokio::task_local! { pub(crate) static ACTIVITY: Arc<Activity>; }
// The clock a running effect's waits read: its copy of the runtime's, so a test's clock reaches them (`coding_verbs::pause`).
tokio::task_local! { pub(in crate::workflow_runtime) static WAIT_CLOCK: Arc<dyn crate::clock::Clock>; }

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
/// A step the test process runs in place of a child (ov-1860) reads as a live process does: started, and present
/// until its run returns, as a process is while its adapter settles. It has no process group, so the board reads
/// no landing check or heavy-lock wait for it; those rows run a real process.
#[cfg(test)]
pub(crate) fn in_process() -> Process {
    let activity = ACTIVITY.try_with(Arc::clone).ok();
    if let Some(activity) = &activity {
        activity.started.store(true, Ordering::SeqCst);
        activity.settle();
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

/// What a landing's row says while its step waits for the remote.
const REMOTE_WAIT: &str = "Waiting for the landing remote";
/// The running step's line says it waits for the landing remote, until this is dropped (ov-2329).
pub(in crate::workflow_runtime) struct RemoteLine { activity: Arc<Activity>, board: Option<Uuid> }
impl RemoteLine {
    /// `None` outside a running step, which has no line.
    pub(in crate::workflow_runtime) fn show(since_ms: i64, board: Option<Uuid>) -> Option<Self> {
        let line = Self { activity: ACTIVITY.try_with(Arc::clone).ok()?, board };
        line.say(Some(since_ms));
        Some(line)
    }
    fn say(&self, since_ms: Option<i64>) {
        *self.activity.remote_away.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = since_ms;
        if let Some(board) = self.board { crate::engine_stuck::announce_landing_progress(board); }
    }
}
impl Drop for RemoteLine {
    fn drop(&mut self) { self.say(None); }
}

pub(in crate::workflow_runtime) fn show_gate_notes(notes: crate::yielding::GateNotes) {
    let _ = ACTIVITY.try_with(|activity| activity.gate_notes.set(notes));
}

pub(in crate::workflow_runtime) async fn watch_landing_progress(workspace: &str, logs: Option<&Path>) -> std::convert::Infallible {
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

/// What the Plan reads of the engine (ov-1758).
pub(crate) struct PlanFacts {
    /// The board's runs with what is observed of each laid on it; None when the board has none.
    pub state: Option<State>,
    /// The runs in line for a place with nothing else holding them.
    pub in_line: std::collections::HashSet<String>,
    /// The agent places taken, on every board, of how many.
    pub slots: Option<(usize, usize)>,
}

impl CommandHandle {
    /// A read of committed records off the single writer, as `read_get` is. Whoever may read the board's plan may
    /// read this: it carries no definition, receipt or environment past the caller.
    pub(crate) async fn plan_facts(&self, workspace: String) -> Result<PlanFacts> {
        if self.is_closed() { return Err(Error::Refused("runtime inbox closed")); }
        let reader = self.reader.clone();
        tokio::task::spawn_blocking(move || {
            let snapshot = reader.execution_snapshot(&workspace)?;
            let slots = Some(reader.places().agents());
            let Some((state, queued)) = snapshot else { return Ok(PlanFacts { state: None, in_line: Default::default(), slots }) };
            let in_line = queued.into_iter().filter(|p| p.workspace == workspace && p.hold.is_none()).map(|p| p.item).collect();
            Ok(PlanFacts { state: Some(state), in_line, slots })
        }).await.map_err(|_| Error::Refused("workflow read worker failed"))?
    }
}

impl Exec {
    pub(in crate::workflow_runtime) fn board_order(&self, state: &State) -> Result<BTreeMap<String, usize>> {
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

    /// Each effect's pool and class, for those that wait for a slot an agent or a short step takes (ov-1914).
    pub(in crate::workflow_runtime) fn slot_places(&self, state: &State, effects: &[StoredEffect]) -> Result<Vec<Option<(Pool, SlotClass)>>> {
        let line = match Uuid::parse_str(&state.workspace) {
            Ok(id) => self.store.manual_build_line(id).map_err(Error::Domain)?,
            Err(_) => Default::default(),
        };
        effects.iter().map(|stored| {
            let Some(item) = state.items.get(&stored.effect.item).filter(|_| stored.can_wait_for_slot()) else { return Ok(None) };
            let Some(pool) = Pool::of(&stored.effect, item).filter(|pool| *pool != Pool::Landing) else { return Ok(None) };
            let named = !line.is_empty()
                && self.store.workflow_item_task(&state.workspace, &stored.effect.item)?.is_some_and(|task| line.contains(&task));
            Ok(Some((pool, state.slot_class(&stored.effect.item, named))))
        }).collect()
    }

    /// The board's order, within one board. [`order_by_class`] then lays the classes over every board's.
    pub(in crate::workflow_runtime) fn order_effects(&self, state: &State, effects: &mut [StoredEffect]) -> Result<()> {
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
    pub(in crate::workflow_runtime) fn execution_state(&self, workspace: &str) -> Result<Option<State>> {
        Ok(self.execution_snapshot(workspace)?.map(|(state, _)| state))
    }

    /// The publication new steps must run under, when the runner owns its boards' publications.
    fn published_pin(&self, workspace: &str) -> Result<Option<String>> {
        Ok(if self.service_mode { self.store.workflow_configuration(workspace)?.map(|c| c.pin) } else { None })
    }
    pub(in crate::workflow_runtime) fn execution_snapshot(&self, workspace: &str) -> Result<Option<(State, Vec<Placed>)>> {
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
            let board_pin = self.published_pin(&board)?;
            if let Some(board_state) = board_state {
                self.order_effects(board_state, &mut effects_in_board)?;
            }
            let classes = match board_state {
                Some(board_state) => self.slot_places(board_state, &effects_in_board)?,
                None => vec![None; effects_in_board.len()],
            };
            for (stored, class) in effects_in_board.into_iter().zip(classes) {
                let key = (board.clone(), stored.effect.id.clone());
                let pool = board_state.and_then(|state| state.items.get(&stored.effect.item))
                    .and_then(|item| Pool::of(&stored.effect, item));
                // A live pre-admission claim is launching, so it holds a slot rather than a place in line.
                let claimed = stored.has_live_claim(now_ms);
                if (activities.contains_key(&key) || claimed) && pool.is_some() {
                    holders.push((pool, format!("{}/{}", board, stored.effect.item)));
                } else if let Some(pool) = pool && stored.can_wait_for_slot()
                    && board_state.and_then(|s| s.items.get(&stored.effect.item)).is_none_or(|item|
                        item.start_wait().is_none() && !waits_to_move(&stored.effect, item, board_pin.as_deref())) {
                    let mut placed = Placed::new(&board, &stored.effect, pool);
                    placed.class = class.map(|(_, class)| class).unwrap_or_default();
                    placed.hold = self.places().held.get(&(board.clone(), stored.effect.item.clone())).map(|(_, why)| why.clone());
                    queued.push(placed);
                }
                if stored.active && board == workspace { effects.insert(stored.effect.id.clone(), stored); }
            }
        }
        // Stable, so the board's order, then the boards', holds within a class. Positions are read per pool.
        queued.sort_by_key(|placed| placed.class);
        let published = self.published_pin(workspace)?;
        let moving = self.places().moving.clone();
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
            let question = activity.and_then(|a| a.question.lock().ok()?.clone());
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
                    match (question.as_deref(), startup_stall.as_deref()) {
                        (Some(asked), _) if lost.is_none() && alive => Dispatch::Question(asked),
                        (None, Some(reason)) if lost.is_none() && alive => Dispatch::Stalled(reason),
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
            if let Some(placed) = position.and_then(|_| queued.iter().find(|p| p.workspace == workspace && p.effect == key.1)) {
                view.text = format!("{} {}", view.text, placed.class.why());
            }
            let held = self.places().held.get(&(workspace.to_owned(), id.clone())).map(|(_, why)| why.clone());
            if view.phase == Phase::WaitingSlot && let Some(why) = held.filter(|_| item.start_wait().is_none()) {
                // The runner holds this step for a reason a free place would not lift (ov-1592).
                view.text = why;
                view.position = None;
                view.holders.clear();
            } else if view.phase == Phase::WaitingSlot && let Some(reason) = item.start_wait() {
                view.text = reason.into();
                view.position = None;
                view.holders.clear();
            } else if view.phase == Phase::WaitingSlot
                && stored.is_some_and(|s| waits_to_move(&s.effect, item, published.as_deref()))
            {
                // Not a slot wait: free places would not start it (ov-1552).
                view.text = moving.get(&(workspace.to_owned(), id.clone())).map_or(WAITS_TO_MOVE, String::as_str).into();
                view.position = None;
                view.holders.clear();
            }
            if view.phase == Phase::Running && activity.is_some_and(|a| a.paused.load(Ordering::SeqCst)) {
                view.text = crate::yielding::PAUSED_FOR_LANDING.into();
            }
            let away = activity.and_then(|a| *a.remote_away.lock().unwrap_or_else(std::sync::PoisonError::into_inner));
            if view.phase == Phase::Running && let Some(since_ms) = away {
                view.text = format!("{REMOTE_WAIT}, which hasn’t answered since {}. This step goes on by itself once it does.",
                    farcooler_core::local_time::moment(since_ms));
                // A landing's row reads its step's own line here.
                if item.group_of.is_some() {
                    view.landing_check = Some(farcooler_workflow::LandingCheck { label: REMOTE_WAIT.into(), since_ms });
                }
            }
            if view.phase == Phase::Running && item.group_of.is_some()
                && matches!(stored.map(|s| &s.effect.kind), Some(EffectKind::Execute(StageKind::Run)))
                && let Some(activity) = activity
            {
                let group = activity.process.load(Ordering::SeqCst) as i32;
                if group > 1 {
                    landing_groups.insert(group);
                    landing_processes.push((id.clone(), group));
                    for note in activity.gate_notes.get().map(crate::yielding::GateNotes::read).unwrap_or_default() {
                        view.text = format!("{} {note}", view.text);
                    }
                    view.landing_check = activity.landing_logs.get().and_then(|path| landing_check(path));
                }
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

/// Give the slots to classes in order (ov-1914): only steps that wait for one move, among their own pool's
/// positions, and the order they arrived in holds within a class.
pub(in crate::workflow_runtime) fn order_by_class<T: Clone>(queue: &mut [T], place: impl Fn(&T) -> Option<(Pool, SlotClass)>) {
    for pool in [Pool::Agent, Pool::Work] {
        let competing = |entry: &T| place(entry).is_some_and(|(at, _)| at == pool);
        let mut waiting: Vec<T> = queue.iter().filter(|entry| competing(entry)).cloned().collect();
        waiting.sort_by_key(|entry| place(entry).map(|(_, class)| class));
        let mut ordered = waiting.into_iter();
        for entry in queue.iter_mut().filter(|entry| competing(entry)) {
            *entry = ordered.next().expect("one step per place in the queue");
        }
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

    /// A landing gate's current check reaches an open Plan as it changes, and only then. The gate's log directory
    /// is kept on its activity, where the board's view reads the check. Steps run in the test process (ov-1860)
    /// reach this watcher only by a board whose name is a UUID, so it is driven here directly.
    #[tokio::test]
    async fn a_landing_gates_current_check_moves_the_plan_only_when_it_changes() {
        let (_dir, svc, _repo) = crate::test_support::fixture().await;
        let board = uuid::Uuid::new_v4();
        let watcher = crate::watch::Watcher::new(svc.clone());
        crate::engine_stuck::listen(&watcher);
        let logs = tempfile::tempdir().unwrap();
        let steps = logs.path().join("active-steps");
        std::fs::create_dir(&steps).unwrap();
        let step = |label: &str| std::fs::write(steps.join("rust.json"),
            format!(r#"{{"label":"{label}","since_ms":{}}}"#, now())).unwrap();
        step("Clippy");
        let activity = Arc::new(Activity::default());

        tokio::time::pause();
        let board_name = board.to_string();
        let watch = ACTIVITY.scope(activity.clone(), watch_landing_progress(&board_name, Some(logs.path())));
        tokio::pin!(watch);
        let mut run_for = async |seconds| {
            tokio::select! { never = &mut watch => match never {}, () = tokio::time::sleep(Duration::from_secs(seconds)) => {} }
        };
        let mut seen = watcher.plan_revisions.current(board);
        let mut moved = || { let was = seen; seen = watcher.plan_revisions.current(board); seen > was };
        run_for(1).await;
        assert_eq!(activity.landing_logs.get().map(PathBuf::as_path), Some(logs.path()), "the view reads the check here");
        assert!(moved(), "a check that starts moves the plan");
        run_for(10).await;
        assert!(!moved(), "the same check, in the same minute, moves nothing");
        step("Unit tests");
        run_for(5).await;
        assert!(moved(), "the next check moves the plan");
        std::fs::remove_file(steps.join("rust.json")).unwrap();
        run_for(5).await;
        assert!(moved(), "so does the gate finishing its checks");
        run_for(10).await;
        assert!(!moved());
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
            startup.observe(false, None, None, false, None);
            assert!(crate::engine_stuck::list().is_empty());
            assert_ne!(runtime.execution_state("w").unwrap().unwrap().items[ticket].phase, Phase::Stalled);

            tokio::time::advance(Duration::from_secs(1)).await;
            startup.observe(false, None, None, false, None);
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

            startup.observe(true, None, None, false, None);
            assert_eq!(runtime.wire_command("w", "orchestrator", retry).unwrap(), answer, "a retried request keeps its receipt");
            assert!(crate::engine_stuck::list().is_empty());
            assert_eq!(runtime.execution_state("w").unwrap().unwrap().items[ticket].phase, Phase::Running);
        }).await;
    }

    /// ov-1558 sat on a question box and read only "Stalled". A question outranks the stall; a trust or permission
    /// prompt, which only the owner answers, is never read as one.
    #[tokio::test]
    async fn a_builder_on_a_question_reads_waiting_question_with_it_not_stalled() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let ticket = "ov-1558";
        enqueue_item(&mut runtime, "w", ticket, coding_definition(false));
        let effect = admit(&runtime);
        let activity = Arc::new(Activity::default());
        activity.session.store(true, Ordering::SeqCst);
        runtime.activities.lock().unwrap().insert(("w".into(), effect.id), activity.clone());
        let asked = crate::engine_question::read(crate::engine_question::tests::TALL).unwrap().describe("w", ticket);
        let quiet = "claude printed nothing and used no CPU for 10 minutes.";

        tokio::time::pause();
        ACTIVITY.scope(activity, async {
            let startup = crate::engine_stuck::Startup::new("w", ticket, "claude");
            tokio::time::advance(Duration::from_secs(600)).await;
            startup.observe(true, None, Some(&asked), true, Some(quiet));
            let item = &runtime.execution_state("w").unwrap().unwrap().items[ticket];
            assert_eq!(item.phase, Phase::WaitingQuestion);
            let text = &item.execution.as_ref().unwrap().text;
            assert!(text.contains("Which way should the store migration go?") && text.contains("2. Rename in place"), "{text}");
            assert!(text.contains("farcooler workflow answer w ov-1558 <number>"), "{text}");

            // The same quiet with a permission prompt on the screen: the owner's, so a stall, never a question.
            startup.observe(true, None, Some("Do you want to allow this?"), false, Some(quiet));
            assert_eq!(runtime.execution_state("w").unwrap().unwrap().items[ticket].phase, Phase::Stalled);

            // Answered, it runs again.
            startup.observe(true, None, None, false, None);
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
        runtime.exec.launched = Some((at + 30_001, runtime.exec.clock.now()));
        let state = runtime.execution_state("w").unwrap().unwrap();
        for (id, position) in [("one", 1), ("two", 2), ("three", 3)] {
            let view = state.items[id].execution.as_ref().unwrap();
            assert_eq!(view.phase, Phase::WaitingSlot);
            assert_eq!(view.position, Some(position));
            assert!(view.holders.is_empty());
        }
    }
}
