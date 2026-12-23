//! The places effects run in, by pool, and what waits for one (ov-1198). Agent sessions keep a cap that bounds CPU;
//! a landing group and short steps have places of their own, so neither ever waits behind a build.
use super::*;

/// Most agent sessions (builds and reviews) that run at once across all workspaces.
pub const DEFAULT_EFFECT_CAP: usize = 4;
/// Most steps of landing groups (fold, gate, push and the rest) that run at once. Each group holds its landing
/// target through its push; its CI can overlap the next group's fold and gate.
pub const DEFAULT_LANDING_PLACES: usize = 2;
/// Most other effects (provisions, checks, runs, pull request steps) that run at once. A ticket-level check or run
/// can be a heavy command, so this stays low beside the agent and landing pools.
pub const DEFAULT_WORK_PLACES: usize = 2;

/// Which places an effect takes while it runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Pool { Agent, Landing, Work }
impl Pool {
    const ALL: [Pool; 3] = [Pool::Agent, Pool::Landing, Pool::Work];
    /// The pool an effect of `item` runs in. None for an effect that takes no place: a stop, which must always get
    /// through, and a wait on the base, CI or a pull request, which does no work of its own.
    pub(crate) fn of(effect: &Effect, item: &Item) -> Option<Pool> {
        match &effect.kind {
            EffectKind::Stop { .. } | EffectKind::Decide { .. } => None,
            EffectKind::Execute(StageKind::AwaitBase | StageKind::AwaitCi | StageKind::AwaitPr) => None,
            EffectKind::Execute(StageKind::Build | StageKind::Review(Reviewer::Agent)) => Some(Pool::Agent),
            _ if item.group_of.is_some() => Some(Pool::Landing),
            EffectKind::Execute(_) => Some(Pool::Work),
        }
    }
}

/// One effect that holds a place, or waits for one.
#[derive(Clone)]
pub(crate) struct Placed { pub workspace: String, pub item: String, pub effect: String, pub kind: EffectKind,
    pub pool: Pool, pub since_ms: i64,
    /// Its place among the steps that wait for a slot (ov-1914).
    pub class: SlotClass,
    /// Why this step waits although a place may be free: the runner's pacing of restarts (ov-1592).
    pub hold: Option<String> }
impl Placed {
    pub(crate) fn new(workspace: &str, effect: &Effect, pool: Pool) -> Self {
        Self { workspace: workspace.into(), item: effect.item.clone(), effect: effect.id.clone(), kind: effect.kind.clone(),
            pool, since_ms: effect.created_ms, class: SlotClass::default(), hold: None }
    }
}

/// Said of a step that waits for the runner to pace restarts, though its pool has a free place.
pub(crate) const PACED_RESTART: &str = "Waiting its turn after a runner restart: the runner starts one interrupted \
    run at a time, spaced across a minute, so every run does not start at once.";
/// Said of a step whose worktree is in use by cleanup or another step of the same run.
pub(crate) const TREE_BUSY: &str = "Waiting for its worktree: cleanup or another step is using it, and this step \
    starts as soon as that ends.";
/// Said of a landing step that waits for the runner's landing lock.
pub(crate) const LANDING_BUSY: &str = "Waiting for the landing lock: a runner update or another landing step holds \
    it, and this step starts as soon as it is free.";

/// How many places each pool has, what holds them and what waits, as the last scan left them. Shared, so a test can
/// read it while a sweep runs; `workflow get` reads it from the runtime.
pub(crate) struct Places { pub agent: usize,
    /// The agent places when no workflow sets build slots: `workflow-places.json`, else the machine's default.
    pub runner_agent: usize,
    /// Whether a published workflow's build slots set `agent` (ov-1662).
    pub slots_from_workflow: bool, pub landing: usize, pub work: usize, pub holding: Vec<Placed>, pub waiting: Vec<Placed>,
    /// Runs that wait to move onto a newly published workflow, by (workspace, item), with why they still wait. A run
    /// that waits to move starts nothing, whatever places are free (ov-1552).
    pub moving: BTreeMap<(String, String), String>,
    /// Steps the last scan held for a reason other than a full pool or a move, by (workspace, item): when the step
    /// began waiting, and why it still waits (ov-1592).
    pub held: BTreeMap<(String, String), (i64, String)> }
impl Default for Places {
    fn default() -> Self {
        Self { agent: DEFAULT_EFFECT_CAP, runner_agent: DEFAULT_EFFECT_CAP, slots_from_workflow: false, landing: DEFAULT_LANDING_PLACES, work: DEFAULT_WORK_PLACES,
            holding: Vec::new(), waiting: Vec::new(), moving: BTreeMap::new(), held: BTreeMap::new() }
    }
}

/// Said of a step whose run has not yet moved onto the newly published workflow, until the runner says why.
pub(crate) const WAITS_TO_MOVE: &str = "This run moves onto the newly published workflow before its next step starts. \
    The runner moves it within a second unless something holds it.";

/// True when `effect` may not start because its run still carries an older publication than `published`. Only
/// admitted operations and post-push group accounting continue on the previous publication while a move waits.
pub(crate) fn waits_to_move(effect: &Effect, item: &Item, published: Option<&str>) -> bool {
    matches!(effect.kind, EffectKind::Execute(_)) && item.pushed.is_none()
        && published.is_some_and(|pin| pin != item.policy_pin)
}

/// Said on the plan of a run that waits on a step but has not moved onto the newly published workflow: no free
/// slot starts it. `workflow get` names what holds it, under `places.moving`.
pub(crate) const PLAN_WAITS_TO_MOVE: &str = "Waiting to move onto the newly published workflow; a free slot won't \
    start it until then. workflow get says what holds it.";

/// Lay the move wait onto a stored run the plan reads (ov-1552), as `engine_stuck::project_leftover_wait` does for
/// its waits. `published` is the board's published pin. True when it did.
pub(crate) fn project_move_wait(published: Option<&str>, item: &mut Item) -> bool {
    if item.phase != Phase::WaitingSlot || item.execution.is_some() || item.pushed.is_some()
        || item.definition.is_ticket() || published.is_none_or(|pin| pin == item.policy_pin) {
        return false;
    }
    item.execution = Some(farcooler_workflow::ExecutionView {
        phase: item.phase.clone(), position: None, holders: Vec::new(), text: PLAN_WAITS_TO_MOVE.into(),
        heavy_lock_wait: None, landing_check: None, landing_wait: None,
    });
    true
}

/// Say a waiting step's place in line on the runs the plan reads (ov-1914). The plan has no runner to ask, so this is
/// worked out from what is stored, and names no position. A run that already says why it waits keeps that.
pub(crate) fn project_slot_places(store: &farcooler_store::Store, state: &mut State) -> Result<()> {
    let line = match uuid::Uuid::parse_str(&state.workspace) {
        Ok(id) => store.manual_build_line(id).map_err(Error::Domain)?,
        Err(_) => Default::default(),
    };
    for stored in store.workflow_dispatch_effects(&state.workspace, &[])? {
        let Some(item) = state.items.get(&stored.effect.item) else { continue };
        if !stored.can_wait_for_slot() || item.pending.as_ref() != Some(&stored.effect.id) || item.execution.is_some()
            || !matches!(Pool::of(&stored.effect, item), Some(Pool::Agent | Pool::Work)) { continue; }
        let named = !line.is_empty()
            && store.workflow_item_task(&state.workspace, &stored.effect.item)?.is_some_and(|task| line.contains(&task));
        let class = state.slot_class(&stored.effect.item, named);
        let Some(item) = state.items.get_mut(&stored.effect.item) else { continue };
        item.execution = Some(farcooler_workflow::ExecutionView {
            phase: item.phase.clone(), position: None, holders: Vec::new(),
            text: format!("Waiting for a free slot. {}", class.why()),
            heavy_lock_wait: None, landing_check: None, landing_wait: None,
        });
    }
    Ok(())
}

impl Places {
    /// Runner-wide configuration: all workspaces share the same CPU budget. Without `workflow-places.json` the runner
    /// has `default` agent places; a workflow's build slots win over both (ov-1662).
    pub(crate) fn load(root: &Path, default: usize) -> Result<Self> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Config { agent: usize }
        let path = root.join("workflow-places.json");
        let config: Config = match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound =>
                return Ok(Self { agent: default.max(1), runner_agent: default.max(1), ..Self::default() }),
            Err(error) => return Err(error.into()),
        };
        if config.agent == 0 { return Err(Error::Refused("agent place limit must be positive")); }
        Ok(Self { agent: config.agent, runner_agent: config.agent, ..Self::default() })
    }
    pub(crate) fn cap(&self, pool: Pool) -> usize {
        match pool { Pool::Agent => self.agent, Pool::Landing => self.landing, Pool::Work => self.work }
    }
    /// How many agent places are taken, on every board, and how many there are.
    pub(crate) fn agents(&self) -> (usize, usize) {
        (self.holding.iter().filter(|p| p.pool == Pool::Agent).count(), self.agent)
    }
    /// What `workflow get` shows for `workspace`: each pool's cap, what holds its places and what waits, with each
    /// waiting effect's place in its pool's line. Another board's effects are counted, never named.
    #[cfg(test)]
    pub(crate) fn view(&self, workspace: &str) -> serde_json::Value {
        self.view_with_waiting(workspace, &self.waiting)
    }

    /// Each waiting row says since when it has waited, whether its pool has a free place, and what holds it when it is
    /// not only the full pool; `held` lists the steps the runner holds for another reason (ov-1592). The view carries
    /// no read-time clock: a paged `workflow get` compares every page's digest, so a reader works out how long a step
    /// has waited as its own now minus `since_ms`.
    pub(in crate::workflow_runtime) fn view_with_waiting(&self, workspace: &str, queue: &[Placed]) -> serde_json::Value {
        let entry = |p: &Placed| serde_json::json!({"item": p.item, "effect": p.effect, "kind": p.kind, "since_ms": p.since_ms});
        let mut view = serde_json::Map::new();
        let moving: serde_json::Map<_, _> = self.moving.iter().filter(|((board, _), _)| board == workspace)
            .map(|((_, item), why)| (item.clone(), why.clone().into())).collect();
        if !moving.is_empty() { view.insert("moving".into(), moving.into()); }
        let held: serde_json::Map<_, _> = self.held.iter().filter(|((board, _), _)| board == workspace)
            .map(|((_, item), (since_ms, why))| (item.clone(), serde_json::json!({"why": why, "since_ms": since_ms}))).collect();
        if !held.is_empty() { view.insert("held".into(), held.into()); }
        for pool in Pool::ALL {
            let held: Vec<_> = self.holding.iter().filter(|p| p.pool == pool).collect();
            let key = serde_json::to_value(pool).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default();
            view.insert(key, serde_json::json!({"cap": self.cap(pool), "used": held.len(),
                "holding": held.iter().filter(|p| p.workspace == workspace).map(|p| entry(p)).collect::<Vec<_>>(),
                "elsewhere": held.iter().filter(|p| p.workspace != workspace).count()}));
        }
        let waiting: Vec<_> = queue.iter().enumerate().filter(|(_, p)| p.workspace == workspace).map(|(index, p)| {
            let position = 1 + queue[..index].iter().filter(|q| q.pool == p.pool).count();
            let mut value = entry(p);
            let used = self.holding.iter().filter(|h| h.pool == p.pool).count();
            value["pool"] = serde_json::json!(p.pool);
            value["position"] = serde_json::json!(position);
            value["order"] = serde_json::json!(p.class.name());
            value["place_reason"] = serde_json::json!(p.class.why());
            let free = used < self.cap(p.pool);
            value["free_place"] = serde_json::json!(free);
            value["hold"] = serde_json::json!(p.hold.clone().unwrap_or_else(|| if free {
                "A place is free, so this step starts on the runner's next scan.".to_string()
            } else {
                format!("Every {} place is in use ({used} of {}).", match p.pool { Pool::Agent => "agent", Pool::Landing => "landing", Pool::Work => "work" },
                    self.cap(p.pool))
            }));
            value
        }).collect();
        view.insert("waiting".into(), serde_json::json!(waiting));
        serde_json::Value::Object(view)
    }
}

impl Runtime {
    /// Recover or start every effect that is ready and not already running, within its pool's places. What finds
    /// its pool full is noted as waiting, in the order it would start (ov-1198).
    pub(in crate::workflow_runtime) async fn launch_ready(&mut self, workspaces: &[String], now_ms: i64, running: &mut Vec<Running>,
        futures: &mut Vec<Slot>,
        count: &mut usize) -> Result<()>
    {
        let mut waiting = Vec::new();
        let mut held = BTreeMap::new();
        let result = self.launch_ready_noting(workspaces, now_ms, running, futures, count, &mut waiting, &mut held).await;
        self.note_holding(running);
        self.places().waiting = waiting;
        self.places().held = held;
        result
    }
}

#[cfg(test)]
mod config_tests {
    use super::*;

    #[test]
    fn agent_limit_is_loaded_from_workflow_configuration() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("workflow-places.json"), r#"{"agent":2}"#).unwrap();
        let places = Places::load(dir.path(), DEFAULT_EFFECT_CAP).unwrap();
        assert_eq!(places.view("w")["agent"]["cap"], 2);
    }
}
