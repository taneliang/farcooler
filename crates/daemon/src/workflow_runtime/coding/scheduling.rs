//! Owner-published automatic starts. Every transition still passes through the durable reducer.
use super::*;
use farcooler_workflow::scheduling::{Budget, StartPolicy};
use std::collections::BTreeMap;
use farcooler_store::workflow_publication::Configuration;

const REFUSED_RETRY_MS: i64 = 60_000;

#[derive(Default)]
pub(in crate::workflow_runtime) struct Scheduler {
    boards: BTreeMap<String, Board>,
    refused: BTreeMap<(String, String, bool), i64>,
    recovered_start: bool,
    #[cfg(test)]
    state_reads: usize,
    #[cfg(test)]
    load_override_milli: Option<u64>,
}
struct Board {
    revision: Option<u64>,
    policy_enabled: bool,
    state: Option<State>,
}

pub(super) fn active(item: &Item) -> bool {
    !item.definition.is_ticket() && item.group_of.is_none() && !item.stopped_before_landing()
        && !matches!(item.phase, Phase::Done | Phase::Cancelled | Phase::Failed | Phase::WaitingJoin | Phase::Joined | Phase::Held)
}
fn finished(state: &State, key: &str) -> bool {
    state.items.get(key).is_some_and(|i| i.phase == Phase::Done)
        || state.archive.get(key).is_some_and(|i| i.phase == Phase::Done)
}
/// Only observed load is used, never guessed capacity. A failed sample holds load-based starts.
fn load_milli() -> Option<u64> {
    let mut load = 0.0;
    let read = unsafe { libc::getloadavg(&mut load, 1) };
    (read == 1 && load >= 0.0).then_some((load * 1000.0) as u64)
}
impl Runtime {
    pub(in crate::workflow_runtime) fn automatic_queue_deferred(&self, workspace: &str, item: &str, now_ms: i64) -> bool {
        self.scheduling.lock().unwrap().refused.get(&(workspace.into(), item.into(), true))
            .is_some_and(|until| now_ms < *until)
    }
    pub(in crate::workflow_runtime) fn defer_automatic_queue(&self, workspace: &str, item: &str, now_ms: i64) {
        self.scheduling.lock().unwrap().refused.insert((workspace.into(), item.into(), true), now_ms.saturating_add(REFUSED_RETRY_MS));
    }
    pub(in crate::workflow_runtime) fn schedule_ready(&self, workspaces: &[String], now_ms: i64, ready_queues: &BTreeSet<(String, String)>) -> Result<()> {
        #[cfg(test)]
        let load = {
            let fake = self.scheduling.lock().unwrap().load_override_milli;
            fake.or_else(load_milli)
        };
        #[cfg(not(test))]
        let load = load_milli();
        self.schedule(workspaces, now_ms, load, Some(ready_queues))
    }
    #[cfg(test)]
    fn schedule_with_load(&self, workspaces: &[String], now_ms: i64, load: Option<u64>) -> Result<()> {
        self.schedule(workspaces, now_ms, load, None)
    }
    fn schedule(&self, workspaces: &[String], now_ms: i64, load: Option<u64>,
        ready_queues: Option<&BTreeSet<(String, String)>>) -> Result<()>
    {
        let mut scan = self.scheduling.lock().unwrap();
        // Admission history outlives both completed runs and runtime restarts. Read it once,
        // rather than parsing the durable event log on every one-second service scan.
        if !scan.recovered_start {
            *self.last_start.lock().unwrap() = self.store.workflow_last_automatic_start_ms()?;
            scan.recovered_start = true;
        }
        // Inventory belongs to the runner, even when this pass was woken for only one board.
        let all = self.store.workflow_scheduling_workspaces()?;
        scan.boards.retain(|w, _| all.contains(w));
        scan.refused.retain(|(w, _, _), _| all.contains(w));
        let configs = self.configurations(&all)?;
        for workspace in &all {
            let enabled = configs.get(workspace).is_some_and(|c| c.definition.start_policy.is_some());
            let revision = self.store.workflow_state_revision(workspace)?;
            if !scan.boards.get(workspace).is_some_and(|b| b.revision == revision && b.policy_enabled == enabled) {
                let state = if enabled || self.store.workflow_has_runs(workspace)? {
                    #[cfg(test)] { scan.state_reads += 1; }
                    self.state(workspace)?
                } else { None };
                scan.boards.insert(workspace.clone(), Board { revision, policy_enabled: enabled, state });
            }
        }
        let mut busy = scan.boards.values().filter_map(|b| b.state.as_ref())
            .flat_map(|s| s.items.values()).filter(|i| active(i)).count();
        // The boards share one start allowance, so the board with the red-main fix is read first (ov-2070).
        let mut workspaces: Vec<_> = workspaces.iter().collect();
        workspaces.sort_by_key(|w| !scan.boards.get(*w).and_then(|b| b.state.as_ref()).is_some_and(|s| s.red_main_fix.is_some()));
        for workspace in workspaces {
            if self.shutdown.as_ref().is_some_and(|s| *s.borrow()) { return Ok(()); }
            if self.service_mode && self.store.workflow_board_deleted(workspace)? { continue; }
            let Some(state) = scan.boards.get(workspace).and_then(|b| b.state.as_ref()) else { continue };
            let mut keys: Vec<_> = state.items.keys().cloned().collect();
            if let Some(marked) = state.red_main_fix.as_ref()
                && state.items.get(marked).is_some_and(|item| item.phase == Phase::WaitingJoin)
                && let Some(index) = keys.iter().position(|key| key == marked)
            {
                keys[..=index].rotate_right(1);
            }
            let config = configs.get(workspace);
            let policy = config.and_then(|c| c.definition.start_policy.as_ref());
            if let Some(policy) = policy {
                let startable = |key: &String| at_start(&state.items[key], |column| policy.columns.contains(column));
                let mut starts: Vec<_> = keys.iter().filter(|key| startable(key)).cloned().collect();
                if starts.len() > 1 {
                    let order = self.board_order(state)?;
                    starts.sort_by_key(|key| (state.red_main_fix.as_ref() != Some(key), order.get(key).copied().unwrap_or(usize::MAX)));
                    let mut ordered = starts.into_iter();
                    // Keep the existing scan order of auto-queue commands.
                    for key in keys.iter_mut().filter(|key| startable(key)) {
                        *key = ordered.next().expect("one ticket per start candidate");
                    }
                }
            }
            for key in keys {
                let state = scan.boards[workspace].state.as_ref().unwrap();
                let Some(item) = state.items.get(&key) else { continue };
                // Queue follows the admitted policy, including after publication removal.
                let queue = item.phase == Phase::WaitingJoin && item.may_auto_queue() && (item.queue_hold.is_some()
                    || item.definition.start_policy.as_ref().is_some_and(|p| p.auto_queue));
                if queue && ready_queues.is_some_and(|ready| !ready.contains(&(workspace.clone(), key.clone()))) { continue; }
                let retry_key = (workspace.clone(), key.clone(), queue);
                if scan.refused.get(&retry_key).is_some_and(|until| now_ms < *until) { continue; }
                let command = if queue { Command::Queue { item: key.clone() } } else {
                    let (Some(config), Some(policy)) = (config, policy) else { continue };
                    let boards = || scan.boards.iter().filter_map(|(w, b)| Some((w.as_str(), b.state.as_ref()?)));
                    if !self.may_start(boards, &Room { configs: &configs, busy, load, now_ms }, workspace, state, &key)? { continue; }
                    let ordinal = state.items.values().filter(|i| !i.definition.is_ticket() && i.group_of.is_none()).count() + state.archive.len();
                    Command::Start { never_land: false, start_load: Some(farcooler_workflow::StartLoad { sample_milli: load,
                        below_milli: budgets(&configs).filter_map(|b| match b { Budget::Load { below_milli, .. } => Some(*below_milli), _ => None }).min() }), item: key.clone(), definition: config.definition.clone(), policy_pin: config.pin.clone(),
                        resource: Exec::item_resource(workspace, &key), dependencies: policy.dependencies.get(&key).cloned().unwrap_or_default(),
                        initial_candidate: matches!(config.definition.stages[0].kind, StageKind::Tracker).then(|| config.pin.clone()),
                        models: with_ticket_picks(policy.models(&config.definition, ordinal), item, &config.definition),
                        tree: None, with: vec![] }
                };
                let input = Input { schema: 1, id: format!("runtime:{}", Uuid::now_v7()), workspace: workspace.clone(),
                    expected_revision: state.revision, epoch: state.epoch, source: "runtime".into(),
                    source_sequence: state.source_sequences.get("runtime").copied().unwrap_or(0) + 1,
                    now_ms, grant: Grant::Controller, command, landing_holds: Default::default(), busy_resources: BTreeSet::new() };
                let before = state.items.values().filter(|i| active(i)).count();
                // The store supplies the state it committed: no per-item aggregate reload or speculative local reducer.
                let applied = self.store.workflow_apply_snapshot(&input);
                if let Some(wake) = &self.notice_wake { wake.notify_one(); }
                match applied {
                    Ok((receipt, next)) if receipt.result.is_ok() => {
                        let next = next.ok_or(Error::Refused("missing committed scheduling state"))?;
                        busy = busy - before + next.items.values().filter(|i| active(i)).count();
                        let board = scan.boards.get_mut(workspace).unwrap();
                        board.revision = Some(next.revision);
                        board.state = Some(next);
                        scan.refused.remove(&retry_key);
                        if !queue { *self.last_start.lock().unwrap() = Some(now_ms); }
                    }
                    other => {
                        // Refusals do not change revision, and ownership can clear outside workflow state.
                        // Retry after a minute rather than creating 86,400 immutable receipts per day.
                        scan.refused.insert(retry_key, now_ms.saturating_add(REFUSED_RETRY_MS));
                        match other {
                            Ok((receipt, _)) => tracing::warn!(%workspace, item = %key, ?receipt.result, "automatic command refused"),
                            Err(error) => return Err(error.into()),
                        }
                    }
                }
            }
        }
        Ok(())
    }
}
/// Whether `item` is a ticket at rest in a column work `starts` from.
pub(super) fn at_start(item: &Item, starts: impl Fn(&str) -> bool) -> bool {
    item.definition.is_ticket() && item.follows.is_none() && item.phase == Phase::WaitingApproval
        && starts(&item.definition.stages[item.stage].id)
}
fn budgets(configs: &BTreeMap<String, Configuration>) -> impl Iterator<Item = &Budget> {
    configs.values().filter_map(|c| c.definition.start_policy.as_ref()).map(|p| &p.budget)
}
/// What every automatic start on the runner shares.
pub(super) struct Room<'a> {
    pub configs: &'a BTreeMap<String, Configuration>,
    /// The active runs of every board.
    pub busy: usize,
    pub load: Option<u64>,
    pub now_ms: i64,
}
impl Exec {
    /// What each of `workspaces` has published. Deleted boards' runs still consume capacity, but their publications
    /// cannot hold other boards paused.
    pub(super) fn configurations(&self, workspaces: &[String]) -> Result<BTreeMap<String, Configuration>> {
        let mut configs = BTreeMap::new();
        for workspace in workspaces {
            if self.service_mode && self.store.workflow_board_deleted(workspace)? { continue; }
            if let Some(config) = self.store.workflow_configuration(workspace)? { configs.insert(workspace.clone(), config); }
        }
        Ok(configs)
    }

    /// Whether `workspace`'s start policy starts the ticket `key` now. The scheduler starts by this, and the
    /// orchestrator is told of free slots by it (`news_facts`), so neither names a ticket the other holds (ov-2258).
    /// `boards` is every board's state, `workspace`'s `state` among them.
    pub(super) fn may_start<'b, I: Iterator<Item = (&'b str, &'b State)>>(&self, boards: impl Fn() -> I, room: &Room,
        workspace: &str, state: &State, key: &str) -> Result<bool>
    {
        let Some(config) = room.configs.get(workspace) else { return Ok(false) };
        let Some(policy) = config.definition.start_policy.as_ref() else { return Ok(false) };
        if !state.items.get(key).is_some_and(|item| at_start(item, |column| policy.columns.contains(column))) { return Ok(false); }
        // Active runs consume budget even while waiting for an execution slot.
        // All published machine constraints apply together. The red-main fix passes only a full
        // count of runs: waiting for one to finish, it would miss the slots freed meanwhile (ov-2070).
        // `Fixed(0)` is a pause, not a count, and holds it too.
        let marked = state.red_main_fix.as_deref() == Some(key);
        let last = *self.last_start.lock().unwrap();
        let paced = budgets(room.configs).filter_map(|b| b.start_gap_ms()).max().is_some_and(|gap| last.is_some_and(|last|
            room.now_ms < last || (room.now_ms.saturating_sub(last) as u64) < gap));
        Ok(!paced && budgets(room.configs).all(|b| (marked && matches!(b, Budget::Fixed(1..))) || b.permits(room.busy, room.load))
            && !file_conflict(boards(), room.configs, workspace, key, policy)
            && crate::workflow_deciders::names_a_removed_member(&self.store, &config.definition).is_none()
            && self.dependencies_ready(workspace, key, &policy.dependencies, state)?)
    }

    /// Whether nothing `key` waits for is unfinished: what the policy's `dependencies` name, and its card's blockers.
    pub(super) fn dependencies_ready(&self, workspace: &str, key: &str, dependencies: &BTreeMap<String, BTreeSet<String>>, state: &State) -> Result<bool> {
        if dependencies.get(key).is_some_and(|deps| deps.iter().any(|d| !finished(state, d))) { return Ok(false); }
        if !self.service_mode { return Ok(true); }
        let Some(task) = self.store.workflow_item_task(workspace, key)? else { return Ok(false) };
        for block in self.store.blocks_for(task).map_err(|_| Error::Refused("task blockers unreadable"))? {
            let blocker = self.store.get_task(block.blocked_by).map_err(|_| Error::Refused("task blocker missing"))?;
            // Done or cancelled, as Start itself reads a block (ov-1505).
            use farcooler_store::models::TaskStatus;
            if !matches!(blocker.status, TaskStatus::Done | TaskStatus::Cancelled) { return Ok(false); }
        }
        Ok(true)
    }
}

/// A waiting ticket moved to a model (ov-1515) starts on it, whatever the policy's own rotation would pick.
fn with_ticket_picks(mut models: BTreeMap<String, String>, ticket: &Item, definition: &Definition) -> BTreeMap<String, String> {
    for (step, model) in ticket.moved.iter().filter_map(|step| Some((step, ticket.models.get(step)?))) {
        if definition.models.get(step).is_some_and(|list| list.contains(model)) { models.insert(step.clone(), model.clone()); }
    }
    models
}

/// File claims last through landing, even though landing releases build capacity.
fn file_conflict<'b>(mut boards: impl Iterator<Item = (&'b str, &'b State)>, configs: &BTreeMap<String, Configuration>, workspace: &str,
    key: &str, policy: &StartPolicy) -> bool {
    let mine = configs.get(workspace);
    boards.any(|(other_workspace, state)| {
        let other = configs.get(other_workspace);
        if workspace != other_workspace && mine.and_then(|c| c.adapter.as_ref()).zip(other.and_then(|c| c.adapter.as_ref()))
            .is_some_and(|(a, b)| match (a, b) {
                (farcooler_protocol::workflow_config::AdapterConfiguration::Coding(a),
                 farcooler_protocol::workflow_config::AdapterConfiguration::Coding(b)) => a.repository != b.repository,
            }) { return false; }
        state.items.iter().any(|(other_key, item)| {
            !item.definition.is_ticket() && item.group_of.is_none() && !item.stopped_before_landing() && !matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled)
                && (policy.conflicts(key, other_key) || item.definition.start_policy.as_ref().is_some_and(|p|
                    p.conflicts(key, other_key) || policy.conflicts_with(key, p, other_key)))
        })
    })
}

#[cfg(test)]
#[path = "scheduling_tests.rs"]
mod tests;
