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
mod tests {
    use super::*;
    use farcooler_protocol::workflow_commands::{Action, Mutation};
    fn policy(budget: Budget) -> StartPolicy {
        StartPolicy { columns: ["todo".into()].into(), budget, files: Default::default(), dependencies: Default::default(),
            rotate_models: true, auto_queue: true }
    }
    fn publish(runtime: &Runtime, definition: Definition) { publish_on(runtime, "w", definition); }
    fn publish_on(runtime: &Runtime, workspace: &str, definition: Definition) {
        let state = runtime.state(workspace).unwrap();
        let action = Action::Publish { reason: None, mutation: Mutation { id: format!("pub-{}", definition.pin()), revision: state.map_or(0, |s| s.revision),
            epoch: 1, sequence: 1 }, expected_pin: runtime.store.workflow_configuration(workspace).unwrap().map(|c| c.pin),
            definition, adapter: None, notifications: None };
        let answer = runtime.wire_command(workspace, "owner", action).unwrap();
        assert!(answer.pointer("/receipt/result/Ok").is_some(), "{answer}");
    }
    fn track(runtime: &Runtime, keys: &[&str]) {
        runtime.track_tickets(&keys.iter().map(|k| ("w".into(), (*k).into(), "todo".into())).collect::<Vec<_>>()).unwrap();
    }
    fn complete(runtime: &Runtime, key: &str, time: i64) {
        let effect = runtime.store.workflow_dispatch_effects("w", &[]).unwrap().into_iter()
            .find(|e| e.effect.item == key).unwrap().effect;
        let state = runtime.state("w").unwrap().unwrap();
        let claim = runtime.store.workflow_claim_effect("w", &effect.id, "fake-worker", state.revision,
            state.epoch, time, time + 1000).unwrap().unwrap();
        assert!(runtime.store.workflow_admit_effect(&claim, time).unwrap());
        let evidence = Evidence { candidate: "candidate".into(), manifest: "manifest".into(), receipt: "receipt".into(),
            policy_pin: effect.policy_pin.clone() };
        assert!(runtime.internal("w", Command::Observe { item: key.into(), effect: effect.id.clone(), run: effect.run.clone(),
            fence: effect.fence, outcome: Outcome::Passed(evidence) }, Grant::Operation { effect: effect.id,
                run: effect.run, fence: effect.fence }, time).unwrap().result.is_ok());
    }
    /// ov-1515: a ticket waiting for a build slot is moved with the same command, and the policy that starts it
    /// later keeps that pick over its own rotation.
    #[tokio::test]
    async fn ov_1515_a_ticket_queued_by_the_start_policy_starts_on_the_model_it_was_moved_to() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("fixture")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        let step = d.stages[0].id.clone();
        d.models.insert(step.clone(), vec!["codex:sol".into(), "claude:sonnet".into(), "claude:opus".into()]);
        d.start_policy = Some(policy(Budget::Fixed(0)));
        publish(&runtime, d.clone());
        track(&runtime, &["a"]);
        runtime.schedule(&["w".into()], 1_000, None, None).unwrap();
        let send = |id: &str, model: &str| {
            let state = runtime.state("w").unwrap().unwrap(); let item = &state.items["a"];
            assert!(item.definition.is_ticket(), "still waiting");
            runtime.wire_command("w", "orchestrator", Action::SetModel { mutation: Mutation { id: id.into(),
                revision: state.revision, epoch: 1, sequence: state.source_sequences.get("wire:orchestrator").copied().unwrap_or(0) + 1 },
                item: "a".into(), run: item.run.clone(), pin: item.pin.clone(), model: model.into(), step: None }).unwrap()
        };
        let unlisted = send("unlisted", "claude:haiku");
        assert!(unlisted.pointer("/receipt/result/Err/ModelRefused").is_some(), "{unlisted}");
        let moved = send("move", "claude:opus");
        assert!(moved.pointer("/receipt/result/Ok").is_some(), "{moved}");
        d.start_policy = Some(policy(Budget::Fixed(1)));
        publish(&runtime, d);
        runtime.schedule(&["w".into()], 100_000, None, None).unwrap();
        let item = runtime.state("w").unwrap().unwrap().items["a"].clone();
        assert!(!item.definition.is_ticket(), "{item:?}");
        assert_eq!(item.models[&step], "claude:opus");
        assert!(item.moved.contains(&step), "{item:?}");
    }
    fn todo_cards(runtime: &Runtime, titles: &[&str]) -> (String, Vec<farcooler_store::models::Task>) {
        use farcooler_store::models::{Actor, TaskStatus};
        let host = Uuid::now_v7();
        // Its own path, so that a test may have several boards.
        let path = format!("/repos/{host}");
        let root = runtime.store.create_repository_root(host, &path, 0).unwrap();
        let repo = runtime.store.create_repository(host, root.id, "ordered", &format!("{path}/.git"), "").unwrap();
        let workspace = runtime.store.ensure_main_workspace(repo.id).unwrap().id;
        let tasks = titles.iter().map(|title| {
            let task = runtime.store.create_task(workspace, title, Actor::User).unwrap();
            runtime.store.set_task_status(task.id, TaskStatus::Todo, Actor::User).unwrap()
        }).collect();
        (workspace.to_string(), tasks)
    }

    fn build_only(budget: Budget) -> Definition {
        let mut definition = coding_definition(false);
        definition.stages.retain(|stage| stage.kind == StageKind::Build);
        definition.start_policy = Some(policy(budget));
        definition
    }

    /// A board of `count` runs waiting for a person, each carrying its definition as a live one does.
    async fn waiting_board(runtime: &mut Runtime, count: usize) -> String {
        let titles: Vec<_> = (0..count).map(|n| format!("ticket {n}")).collect();
        let (workspace, tasks) = todo_cards(runtime, &titles.iter().map(String::as_str).collect::<Vec<_>>());
        let mut definition = coding_definition(false);
        definition.start_policy = None;
        // Each board's own, so that each has a bundle of its own.
        let build = definition.stages.iter().find(|stage| stage.kind == StageKind::Build).unwrap().id.clone();
        definition.models.insert(build, vec![format!("claude:{workspace}")]);
        publish_on(runtime, &workspace, definition.clone());
        runtime.track_tickets(&tasks.iter().map(|task| (workspace.clone(), task.key.clone(), "todo".into())).collect::<Vec<_>>()).unwrap();
        let mut state = runtime.state(&workspace).unwrap().unwrap();
        for item in state.items.values_mut() {
            item.definition = definition.clone();
            item.phase = Phase::WaitingApproval;
        }
        runtime.store.workflow_state_for_tests(&state).unwrap();
        workspace
    }

    /// ov-2290: the engine looks once a second, and each look decoded every board's state and bundle several times.
    #[tokio::test]
    async fn a_look_at_a_board_nothing_changed_decodes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let workspace = waiting_board(&mut runtime, 3).await;
        runtime.pump(1_000).await.unwrap();
        let revision = runtime.state(&workspace).unwrap().unwrap().revision;
        let before = runtime.store.workflow_decodes_for_tests();
        for look in 2..5 { runtime.pump(look * 1_000).await.unwrap(); }
        assert_eq!(runtime.state(&workspace).unwrap().unwrap().revision, revision, "a look changed the board");
        assert_eq!(runtime.store.workflow_decodes_for_tests(), before, "a look decoded what it had already read");
        // What the row says next is read, even with its revision left alone.
        let mut state = runtime.state(&workspace).unwrap().unwrap();
        state.never_land.insert("changed".into());
        runtime.store.workflow_state_for_tests(&state).unwrap();
        assert_eq!(*runtime.state_shared(&workspace).unwrap().unwrap(), state);
    }

    /// ov-2290: every look reads the boards in the same order, so a cache with room for fewer than all of them finds
    /// none. The first one had room for 16.
    #[tokio::test]
    async fn a_look_at_many_boards_nothing_changed_decodes_nothing() {
        const BOARDS: usize = 20;
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut boards = Vec::new();
        for _ in 0..BOARDS { boards.push(waiting_board(&mut runtime, 1).await); }
        let pins: BTreeSet<_> = boards.iter().map(|b| runtime.store.workflow_configuration(b).unwrap().unwrap().pin).collect();
        assert_eq!(pins.len(), BOARDS, "each board needs its own bundle");
        // Only the service's runtime reads the published bundles. Set after publishing, which then wants an adapter.
        runtime.exec.service_mode = true;
        runtime.pump(1_000).await.unwrap();
        let before = runtime.store.workflow_decodes_for_tests();
        assert!(before.0 >= BOARDS as u64 && before.1 >= BOARDS as u64, "{before:?}");
        for look in 2..5 { runtime.pump(look * 1_000).await.unwrap(); }
        assert_eq!(runtime.store.workflow_decodes_for_tests(), before, "a look decoded what it had already read");
    }

    /// Prints what one look costs on a quiet board: `cargo test --release ... -- --ignored --nocapture` (ov-2290).
    #[tokio::test]
    #[ignore = "a measurement, for reports/ov-2290.md"]
    async fn measure_a_quiet_look() {
        fn cpu() -> f64 {
            let at = rustix::time::clock_gettime(rustix::time::ClockId::ThreadCPUTime);
            at.tv_sec as f64 * 1e3 + at.tv_nsec as f64 / 1e6
        }
        for count in [50, 200] {
            let dir = tempfile::tempdir().unwrap();
            let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
            let workspace = waiting_board(&mut runtime, count).await;
            let bytes = serde_json::to_string(&runtime.state(&workspace).unwrap().unwrap()).unwrap().len();
            runtime.pump(1_000).await.unwrap();
            let before = cpu();
            for look in 0..50 { runtime.pump(2_000 + look * 1_000).await.unwrap(); }
            println!("{count} runs, {} KB of state: {:.2} ms of CPU a look", bytes / 1024, (cpu() - before) / 50.0);
        }
    }

    #[tokio::test]
    async fn automatic_starts_follow_the_board_order_out_of_key_order() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let (workspace, tasks) = todo_cards(&runtime, &["first filed", "second filed", "third filed"]);
        publish_on(&runtime, &workspace, build_only(Budget::Fixed(3)));
        runtime.track_tickets(&tasks.iter().map(|task| (workspace.clone(), task.key.clone(), "todo".into())).collect::<Vec<_>>()).unwrap();
        let id = Uuid::parse_str(&workspace).unwrap();
        runtime.store.set_line(id, farcooler_store::waits::TaskLine::Agent,
            &[tasks[1].id, tasks[2].id], farcooler_store::models::Actor::Manager).unwrap();
        runtime.store.reorder_task(tasks[2].id, tasks[1].id, false).unwrap();

        runtime.schedule_with_load(std::slice::from_ref(&workspace), 100, Some(0)).unwrap();
        let started: Vec<_> = runtime.events(&workspace).unwrap().into_iter().filter_map(|input| {
            if let Command::Start { item, .. } = input.command { Some(item) } else { None }
        }).collect();
        assert_eq!(started, [2, 1, 0].map(|index| tasks[index].key.clone()));
    }

    /// ov-1505: the policy starts a To Do ticket once what it's blocked on closes, and the block row it
    /// still carries doesn't get that Start refused.
    #[tokio::test]
    async fn a_ticket_starts_by_itself_when_its_last_dependency_closes() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let (workspace, tasks) = todo_cards(&runtime, &["lands", "dropped", "waiter"]);
        let [lands, dropped, waiter] = tasks.as_slice() else { unreachable!() };
        let boards = std::slice::from_ref(&workspace);
        // The blockers rest outside the policy's columns, so only the waiter is a candidate.
        for blocker in [lands, dropped] {
            runtime.store.set_task_status(blocker.id, farcooler_store::models::TaskStatus::Backlog,
                farcooler_store::models::Actor::User).unwrap();
        }
        publish_on(&runtime, &workspace, build_only(Budget::Fixed(3)));
        runtime.store.set_block(waiter.id, lands.id, Some("lands first")).unwrap();
        runtime.store.set_block(waiter.id, dropped.id, None).unwrap();
        runtime.track_tickets(&[(workspace.clone(), lands.key.clone(), "backlog".into()),
            (workspace.clone(), dropped.key.clone(), "backlog".into()),
            (workspace.clone(), waiter.key.clone(), "todo".into())]).unwrap();
        // Board blocks are read only by the service's runtime. Set after publishing, which in service mode
        // wants a coding adapter this test has no use for.
        runtime.exec.service_mode = true;
        let waits = |runtime: &Runtime| runtime.state(&workspace).unwrap().unwrap().items[&waiter.key].definition.is_ticket();

        runtime.schedule_with_load(boards, 100, Some(0)).unwrap();
        assert!(waits(&runtime), "both dependencies are open");
        assert!(runtime.internal(&workspace, Command::Move { item: lands.key.clone(), to: "done".into() }, Grant::Controller, 101).unwrap().result.is_ok());
        runtime.schedule_with_load(boards, 102, Some(0)).unwrap();
        assert!(waits(&runtime), "one dependency is still open");
        assert!(runtime.internal(&workspace, Command::Cancel { item: dropped.key.clone(), reason: None }, Grant::Controller, 103).unwrap().result.is_ok());
        assert_eq!(runtime.store.get_task(dropped.id).unwrap().status, farcooler_store::models::TaskStatus::Cancelled);
        runtime.schedule_with_load(boards, 104, Some(0)).unwrap();
        assert!(!waits(&runtime), "the last dependency closed, so the policy starts it");
        assert!(active(&runtime.state(&workspace).unwrap().unwrap().items[&waiter.key]));
    }

    #[tokio::test]
    async fn full_pools_do_not_return_start_allowances_on_later_scans() {
        for (stage, pool, cap) in [(StageKind::Build, Pool::Agent, 4), (StageKind::Provision, Pool::Work, 2)] {
            let dir = tempfile::tempdir().unwrap();
            let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
            runtime.set_effect_cap(4);
            runtime.places().work = 2;
            let mut definition = coding_definition(false);
            definition.stages.retain(|s| s.kind == stage);
            let budget = cap + 1;
            definition.start_policy = Some(policy(Budget::Fixed(budget)));
            publish(&runtime, definition);
            let tickets = ["a", "b", "c", "d", "e", "f", "g", "h"];
            track(&runtime, &tickets);
            let boards = ["w".into()];
            let mut running = Vec::new();
            let mut futures = Vec::new();
            let mut count = 0;
            runtime.launch_ready(&boards, 100, &mut running, &mut futures, &mut count).await.unwrap();
            assert_eq!(running.len(), cap);
            assert!(running.iter().all(|job| job.pool == Some(pool)));
            assert_eq!(runtime.places().waiting.len(), 1);

            for time in [1100, 61_100, 121_100] {
                runtime.launch_ready(&boards, time, &mut running, &mut futures, &mut count).await.unwrap();
                let state = runtime.state("w").unwrap().unwrap();
                assert_eq!(state.items.values().filter(|item| active(item)).count(), budget,
                    "{pool:?} waiters still count against the fixed budget at {time}");
                for key in &tickets[budget..] {
                    assert!(state.items[*key].definition.is_ticket(), "{key} should still be in To Do");
                }
                assert_eq!(runtime.places().waiting.len(), 1);
            }
        }
    }

    /// The workflow's build slots are the runner's agent places (ov-1662). Published at two, a scan starts two of eight
    /// builds; raised to three the cap follows the next scan, and left out it goes back to the runner's own.
    #[tokio::test]
    async fn build_slots_follow_the_published_workflow() {
        use farcooler_workflow::machine::Machine;
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        runtime.set_effect_cap(4);
        let slots = |n: Option<u8>| {
            let mut definition = build_only(Budget::Fixed(8));
            definition.machine = n.map(|n| Machine { build_slots: Some(n), ..Default::default() });
            definition
        };
        let boards = ["w".into()];
        let (mut running, mut futures, mut count) = (Vec::new(), Vec::new(), 0);
        let mut scan = async |runtime: &mut Runtime, n: Option<u8>, time| {
            publish(runtime, slots(n));
            runtime.launch_ready(&boards, time, &mut running, &mut futures, &mut count).await.unwrap();
            (running.len(), runtime.places().agent)
        };
        track(&runtime, &["a", "b", "c", "d", "e", "f", "g", "h"]);
        assert_eq!(scan(&mut runtime, Some(2), 100).await, (2, 2), "two slots start two builds");
        assert_eq!(scan(&mut runtime, Some(3), 70_100).await, (3, 3), "raised to three, a third starts");
        assert_eq!(scan(&mut runtime, None, 140_100).await, (4, 4), "the runner's own places come back");
        assert_eq!(scan(&mut runtime, Some(1), 210_100).await, (4, 1), "lowered, nothing starts and nothing running stops");
    }

    #[tokio::test]
    async fn a_reordered_waiting_build_gets_the_next_slot_without_preempting_the_holder() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        runtime.set_effect_cap(1);
        let (workspace, tasks) = todo_cards(&runtime, &["holder", "old waiter", "new waiter", "still To Do"]);
        let [holder, old, new, todo] = tasks.as_slice() else { unreachable!() };
        let boards = std::slice::from_ref(&workspace);
        let definition = build_only(Budget::Fixed(3));
        let new_item = new.id.to_string();
        for item in [&holder.key, &old.key, &new_item] {
            super::super::concurrency_tests::enqueue_item(&mut runtime, &workspace, item, definition.clone());
        }
        let mut running = Vec::new();
        let mut futures = Vec::new();
        let mut count = 0;
        runtime.launch_ready(boards, 100, &mut running, &mut futures, &mut count).await.unwrap();
        assert_eq!(running[0].effect.item, holder.key);
        publish_on(&runtime, &workspace, definition);
        runtime.track_tickets(&[(workspace.clone(), todo.key.clone(), "todo".into())]).unwrap();

        let position = |runtime: &Runtime, key: &str| {
            let read = runtime.read_get(&workspace).unwrap();
            let waiting = read["places"]["waiting"].as_array().unwrap().iter().find(|row| row["item"] == key).unwrap();
            assert_eq!(read["state"]["items"][key]["execution"]["position"], waiting["position"]);
            waiting["position"].as_u64().unwrap()
        };
        assert_eq!(position(&runtime, &old.key), 1);
        assert_eq!(position(&runtime, &new_item), 2);
        let revision = runtime.state(&workspace).unwrap().unwrap().revision;
        let id = Uuid::parse_str(&workspace).unwrap();
        runtime.store.set_line(id, farcooler_store::waits::TaskLine::Build, &[new.id, old.id],
            farcooler_store::models::Actor::Manager).unwrap();
        assert_eq!(position(&runtime, &new_item), 1, "the existing build line command reorders live runs");
        assert!(runtime.store.get_task(new.id).unwrap().wait.is_none(), "the engine supplies the live wait");
        runtime.store.reorder_task(old.id, new.id, false).unwrap();
        assert_eq!(position(&runtime, &old.key), 1);
        runtime.store.reorder_task(new.id, old.id, false).unwrap();
        assert_eq!(position(&runtime, &new_item), 1);
        assert_eq!(position(&runtime, &old.key), 2);
        runtime.launch_ready(boards, 101, &mut running, &mut futures, &mut count).await.unwrap();
        let state = runtime.state(&workspace).unwrap().unwrap();
        assert_eq!(state.revision, revision);
        assert!(state.items[&todo.key].definition.is_ticket());
        assert_eq!(running.len(), 1);
        assert_eq!(running[0].effect.item, holder.key);
        assert!(!*running[0].cancel.borrow());

        let finished = running.pop().unwrap();
        runtime.activities.lock().unwrap().remove(&(workspace.clone(), finished.effect.id.clone()));
        futures.clear();
        let evidence = Evidence {
            candidate: "candidate".into(), manifest: "manifest".into(), receipt: "receipt".into(),
            policy_pin: finished.effect.policy_pin.clone(),
        };
        assert!(runtime.observe(&workspace, &finished.effect, Outcome::Passed(evidence), false, 102).unwrap());
        runtime.launch_ready(boards, 103, &mut running, &mut futures, &mut count).await.unwrap();
        assert_eq!(running.len(), 1);
        assert_eq!(running[0].effect.item, new_item, "the later-started build wins the freed slot");
        assert_eq!(position(&runtime, &old.key), 1);
        assert!(!runtime.state(&workspace).unwrap().unwrap().items[&todo.key].definition.is_ticket(),
            "the holder's completion freed one start allowance");
    }

    /// Passes the pending step of `key`, without running anything.
    fn pass(runtime: &Runtime, workspace: &str, key: &str) {
        let effect = runtime.store.workflow_dispatch_effects(workspace, &[]).unwrap().into_iter()
            .find(|e| e.active && e.effect.item == key).unwrap().effect;
        let state = runtime.state(workspace).unwrap().unwrap();
        let claim = runtime.store.workflow_claim_effect(workspace, &effect.id, "fake-worker", state.revision,
            state.epoch, 10, 1000).unwrap().unwrap();
        assert!(runtime.store.workflow_admit_effect(&claim, 10).unwrap());
        // A provision that ran would have recorded the run's base, which a later build is bound to.
        if matches!(effect.kind, EffectKind::Execute(StageKind::Provision)) {
            let base = runtime.base_path(workspace, &effect).unwrap();
            std::fs::write(base, serde_json::to_vec(&runtime.base).unwrap()).unwrap();
        }
        assert!(runtime.observe(workspace, &effect, Outcome::Passed(Evidence { candidate: "a".repeat(40),
            manifest: "manifest".into(), receipt: "receipt".into(), policy_pin: effect.policy_pin.clone() }), false, 11).unwrap());
    }

    /// ov-1914: with the only slot taken and a new start already waiting, a ticket sent back to rebase gets the
    /// next one. The manual build line still wins over it.
    #[tokio::test]
    async fn ov_1914_a_ticket_sent_back_to_rebase_takes_the_next_free_slot() {
        let (_dir, mut runtime) = super::super::coding_verbs_tests::lander("pass").await;
        runtime.set_effect_cap(1);
        let (workspace, tasks) = todo_cards(&runtime, &["holder", "new start", "rebase"]);
        let [holder, new, rebase] = tasks.as_slice() else { unreachable!() };
        let definition = super::super::coding_verbs_tests::batched_push(&runtime, "any", 60_000);
        let boards = std::slice::from_ref(&workspace);
        let (mut running, mut futures, mut count) = (Vec::new(), Vec::new(), 0);
        let enqueue = |runtime: &mut Runtime, key: &str| {
            super::super::concurrency_tests::enqueue_item(runtime, &workspace, key, definition.clone());
            pass(runtime, &workspace, key);
        };
        // The rebase ticket has passed its build and check, and waits to join.
        enqueue(&mut runtime, &rebase.key);
        pass(&runtime, &workspace, &rebase.key);
        pass(&runtime, &workspace, &rebase.key);
        enqueue(&mut runtime, &holder.key);
        runtime.launch_ready(boards, 100, &mut running, &mut futures, &mut count).await.unwrap();
        assert_eq!(running[0].effect.item, holder.key);
        enqueue(&mut runtime, &new.key);
        assert!(runtime.internal(&workspace, Command::RefreshJoin { item: rebase.key.clone(), previous: "a".repeat(40),
            base: "b".repeat(40), result: JoinRefresh::Conflict { paths: vec!["shared.txt".into()] } },
            Grant::Controller, 101).unwrap().result.is_ok());
        runtime.launch_ready(boards, 102, &mut running, &mut futures, &mut count).await.unwrap();
        assert_eq!(running.len(), 1, "no running step is preempted");

        let row = |runtime: &Runtime, key: &str| {
            let read = runtime.read_get(&workspace).unwrap();
            let row = read["places"]["waiting"].as_array().unwrap().iter().find(|row| row["item"] == key).unwrap().clone();
            let text = read["state"]["items"][key]["execution"]["text"].as_str().unwrap().to_owned();
            assert!(text.ends_with(row["place_reason"].as_str().unwrap()), "{text}");
            (row["position"].as_u64().unwrap(), row["order"].as_str().unwrap().to_owned())
        };
        assert_eq!(row(&runtime, &rebase.key), (1, "rebase".into()));
        assert_eq!(row(&runtime, &new.key), (2, "new".into()));
        // The plan reads the stored run, with no runner to ask.
        let mut stored = runtime.state(&workspace).unwrap().unwrap();
        super::super::project_slot_places(&runtime.store, &mut stored).unwrap();
        let said = stored.items[&rebase.key].execution.as_ref().unwrap().text.clone();
        assert!(said.ends_with(farcooler_workflow::SlotClass::Rebase.why()), "{said}");
        let id = Uuid::parse_str(&workspace).unwrap();
        let line = |runtime: &Runtime, ids: &[Uuid]| {
            runtime.store.set_line(id, farcooler_store::waits::TaskLine::Build, ids, farcooler_store::models::Actor::Manager).unwrap();
        };
        line(&runtime, &[new.id]);
        assert_eq!(row(&runtime, &new.key), (1, "build_line".into()));
        line(&runtime, &[]);
        assert_eq!(row(&runtime, &new.key), (2, "new".into()), "board order alone does not beat a rebase");

        let finished = running.pop().unwrap();
        runtime.activities.lock().unwrap().remove(&(workspace.clone(), finished.effect.id.clone()));
        futures.clear();
        assert!(runtime.observe(&workspace, &finished.effect, Outcome::Passed(Evidence { candidate: "c".repeat(40),
            manifest: "manifest".into(), receipt: "receipt".into(), policy_pin: finished.effect.policy_pin.clone() }), false, 103).unwrap());
        // The holder's next step is a check, which takes no agent slot.
        runtime.launch_ready(boards, 104, &mut running, &mut futures, &mut count).await.unwrap();
        let agents: Vec<_> = running.iter().filter(|job| job.pool == Some(Pool::Agent)).map(|job| job.effect.item.clone()).collect();
        assert_eq!(agents, std::slice::from_ref(&rebase.key));
    }

    /// ov-2070: with the only slot taken, an interrupted run, a rebase and a ticket sent back all wait before
    /// a build that is then marked as the red-main fix. The mark puts it first, and it gets the next slot.
    #[tokio::test]
    async fn ov_2070_the_red_main_fix_takes_the_next_free_slot() {
        let (_dir, mut runtime) = super::super::coding_verbs_tests::lander("pass").await;
        runtime.set_effect_cap(2);
        let (workspace, tasks) = todo_cards(&runtime, &["holder", "interrupted", "rebase", "sent back", "fix"]);
        let [holder, interrupted, rebase, sent_back, fix] = tasks.as_slice() else { unreachable!() };
        let definition = super::super::coding_verbs_tests::batched_push(&runtime, "any", 60_000);
        let boards = std::slice::from_ref(&workspace);
        let (mut running, mut futures, mut count) = (Vec::new(), Vec::new(), 0);
        let enqueue = |runtime: &mut Runtime, key: &str| {
            super::super::concurrency_tests::enqueue_item(runtime, &workspace, key, definition.clone());
            pass(runtime, &workspace, key);
        };
        for task in [holder, interrupted] { enqueue(&mut runtime, &task.key); }
        runtime.launch_ready(boards, 100, &mut running, &mut futures, &mut count).await.unwrap();
        assert_eq!(running.len(), 2);
        runtime.set_effect_cap(1);
        let at = running.iter().position(|job| job.effect.item == interrupted.key).unwrap();
        let job = running.remove(at);
        runtime.activities.lock().unwrap().remove(&(workspace.clone(), job.effect.id.clone()));
        assert!(runtime.observe(&workspace, &job.effect, Outcome::Interrupted, false, 101).unwrap());

        // Both have passed their build and check, and wait to join.
        for task in [rebase, sent_back] {
            enqueue(&mut runtime, &task.key);
            pass(&runtime, &workspace, &task.key);
            pass(&runtime, &workspace, &task.key);
        }
        for command in [
            Command::RefreshJoin { item: rebase.key.clone(), previous: "a".repeat(40), base: "b".repeat(40),
                result: JoinRefresh::Conflict { paths: vec!["shared.txt".into()] } },
            Command::SendBack { item: sent_back.key.clone(), reason: "Fix the label.".into() },
        ] {
            assert!(runtime.internal(&workspace, command, Grant::Controller, 102).unwrap().result.is_ok());
        }
        enqueue(&mut runtime, &fix.key);

        let line = |runtime: &Runtime| -> Vec<(String, String)> {
            let read = runtime.read_get(&workspace).unwrap();
            read["places"]["waiting"].as_array().unwrap().iter().filter(|row| row["pool"] == "agent")
                .map(|row| (row["item"].as_str().unwrap().into(), row["order"].as_str().unwrap().into())).collect()
        };
        let row = |task: &farcooler_store::models::Task, order: &str| (task.key.clone(), order.to_owned());
        let mut expected = vec![row(interrupted, "resumed"), row(rebase, "rebase"), row(sent_back, "sent_back"),
            row(fix, "new")];
        assert_eq!(line(&runtime), expected);
        assert!(runtime.internal(&workspace, Command::SetRedMainFix { item: fix.key.clone(), enabled: true },
            Grant::Controller, 103).unwrap().result.is_ok());
        expected.pop();
        expected.insert(0, row(fix, "red_main_fix"));
        assert_eq!(line(&runtime), expected);

        // The live line and the plan, which has no runner to ask, both say why it goes first.
        let why = "It goes first: it is marked as the fix for red main";
        let read = runtime.read_get(&workspace).unwrap();
        let text = read["state"]["items"][&fix.key]["execution"]["text"].as_str().unwrap();
        assert!(text.contains("Place in line: 1.") && text.contains(why), "{text}");
        let mut stored = runtime.state(&workspace).unwrap().unwrap();
        super::super::project_slot_places(&runtime.store, &mut stored).unwrap();
        let text = &stored.items[&fix.key].execution.as_ref().unwrap().text;
        assert!(text.contains(why), "{text}");

        runtime.launch_ready(boards, 104, &mut running, &mut futures, &mut count).await.unwrap();
        let agents = |running: &[Running]| -> Vec<String> {
            running.iter().filter(|job| job.pool == Some(Pool::Agent)).map(|job| job.effect.item.clone()).collect()
        };
        assert_eq!(agents(&running), std::slice::from_ref(&holder.key), "the mark stops no running ticket");
        assert!(!*running[0].cancel.borrow());
        let finished = running.remove(0);
        runtime.activities.lock().unwrap().remove(&(workspace.clone(), finished.effect.id.clone()));
        assert!(runtime.observe(&workspace, &finished.effect, Outcome::Passed(Evidence { candidate: "c".repeat(40),
            manifest: "manifest".into(), receipt: "receipt".into(), policy_pin: finished.effect.policy_pin.clone() }), false, 105).unwrap());
        // Its worktree is briefly in use: the slot is kept for it, not given to the next in line.
        let effect = runtime.store.workflow_dispatch_effects(&workspace, &[]).unwrap().into_iter()
            .find(|stored| stored.active && stored.effect.item == fix.key).unwrap().effect;
        let busy = runtime.tree_lock(&runtime.effect_tree(&workspace, &effect)).try_write_owned().unwrap();
        runtime.launch_ready(boards, 106, &mut running, &mut futures, &mut count).await.unwrap();
        assert!(agents(&running).is_empty(), "{:?}", agents(&running));
        drop(busy);
        runtime.launch_ready(boards, 107, &mut running, &mut futures, &mut count).await.unwrap();
        assert_eq!(agents(&running), std::slice::from_ref(&fix.key));
    }

    /// ov-2070: an agent's review that waited longer gives the next slot to the red-main fix's build.
    #[tokio::test]
    async fn ov_2070_the_red_main_fix_goes_before_a_waiting_review() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        runtime.set_effect_cap(1);
        let mut definition = coding_definition(true);
        definition.stages.retain(|stage| matches!(stage.kind, StageKind::Build | StageKind::Review(_)));
        for stage in &mut definition.stages {
            if matches!(stage.kind, StageKind::Review(_)) { stage.kind = StageKind::Review(Reviewer::Agent); }
        }
        let boards = ["w".into()];
        let (mut running, mut futures, mut count) = (Vec::new(), Vec::new(), 0);
        super::super::concurrency_tests::enqueue_item(&mut runtime, "w", "a-review", definition.clone());
        complete(&runtime, "a-review", 10);
        super::super::concurrency_tests::enqueue_item(&mut runtime, "w", "b-fix", definition);
        assert!(super::super::coding_verbs_tests::set_red_main_fix(&runtime, "b-fix", true));
        runtime.launch_ready(&boards, 100, &mut running, &mut futures, &mut count).await.unwrap();
        assert_eq!(running.iter().map(|job| job.effect.item.as_str()).collect::<Vec<_>>(), ["b-fix"]);
        let waiting: Vec<_> = runtime.places().waiting.iter().map(|p| (p.item.clone(), p.kind.clone())).collect();
        assert_eq!(waiting, [("a-review".into(), EffectKind::Execute(StageKind::Review(Reviewer::Agent)))]);
    }

    /// ov-2070: a red-main fix still in To Do starts before the other tickets, on any board, and does not wait for a
    /// fixed count of runs. A load limit still holds it.
    #[tokio::test]
    async fn ov_2070_the_red_main_fix_starts_first_and_past_a_fixed_budget() {
        use super::super::coding_verbs_tests::set_red_main_fix;
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("fixed")).await.unwrap();
        let started = |runtime: &Runtime, workspace: &str| -> Vec<String> {
            runtime.state(workspace).unwrap().unwrap().items.iter().filter(|(_, item)| active(item)).map(|(key, _)| key.clone()).collect()
        };
        publish(&runtime, build_only(Budget::Fixed(1)));
        track(&runtime, &["a", "b", "c"]);
        let boards = ["w".into()];
        runtime.schedule_with_load(&boards, 100, Some(0)).unwrap();
        assert_eq!(started(&runtime, "w"), ["a"]);
        assert!(set_red_main_fix(&runtime, "c", true));
        runtime.schedule_with_load(&boards, 101, Some(0)).unwrap();
        assert_eq!(started(&runtime, "w"), ["a", "c"], "only the marked ticket passes the full budget");

        let runtime = Runtime::create(&dir.path().join("load")).await.unwrap();
        let boards: [String; 2] = ["v".into(), "w".into()];
        for board in &boards {
            publish_on(&runtime, board, build_only(Budget::Load { below_milli: 1_000, min_start_gap_ms: 60_000 }));
            runtime.track_tickets(&["a", "b"].map(|key| (board.clone(), key.into(), "todo".into()))).unwrap();
        }
        assert!(set_red_main_fix(&runtime, "b", true));
        runtime.schedule_with_load(&boards, 100, Some(1_000)).unwrap();
        assert!(started(&runtime, "w").is_empty(), "the load limit protects the machine");
        runtime.schedule_with_load(&boards, 101, Some(0)).unwrap();
        assert_eq!((started(&runtime, "v"), started(&runtime, "w")), (vec![], vec!["b".into()]));
    }

    /// ov-2070: `Fixed(0)` pauses automatic starts on the whole runner, whichever board published it. The red-main
    /// fix waits for the pause to end, then starts past a full count.
    #[tokio::test]
    async fn ov_2070_a_pause_holds_the_red_main_fix() {
        use super::super::coding_verbs_tests::set_red_main_fix;
        let dir = tempfile::tempdir().unwrap();
        for (name, own, other) in [("own", 0, 3), ("other", 3, 0)] {
            let runtime = Runtime::create(&dir.path().join(name)).await.unwrap();
            let boards: [String; 2] = ["v".into(), "w".into()];
            publish_on(&runtime, "v", build_only(Budget::Fixed(other)));
            publish(&runtime, build_only(Budget::Fixed(own)));
            track(&runtime, &["a", "b"]);
            assert!(set_red_main_fix(&runtime, "b", true));
            let started = || -> Vec<String> {
                runtime.state("w").unwrap().unwrap().items.iter().filter(|(_, item)| active(item)).map(|(key, _)| key.clone()).collect()
            };
            runtime.schedule_with_load(&boards, 100, Some(0)).unwrap();
            assert!(started().is_empty(), "{name} board's pause: {:?}", started());
            publish_on(&runtime, if own == 0 { "w" } else { "v" }, build_only(Budget::Fixed(1)));
            runtime.schedule_with_load(&boards, 100_000, Some(0)).unwrap();
            assert_eq!(started(), ["b"], "{name} board's pause ended");
        }
    }

    /// ov-1955: five builds hold all five slots when a runner update interrupts them. After the update every one
    /// of them resumes, in its own run, before a waiting ticket takes a slot: one queued before the update and named
    /// in the build line, or one queued after it, which the restart pacing does not hold.
    #[tokio::test]
    async fn ov_1955_builds_interrupted_by_an_update_resume_before_any_waiting_ticket() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        runtime.set_effect_cap(5);
        let (workspace, tasks) = todo_cards(&runtime, &["b1", "b2", "b3", "b4", "b5", "line waiter", "late waiter"]);
        let boards = std::slice::from_ref(&workspace);
        let definition = build_only(Budget::Fixed(7));
        let (builders, waiters) = tasks.split_at(5);
        for task in builders {
            super::super::concurrency_tests::enqueue_item(&mut runtime, &workspace, &task.key, definition.clone());
        }
        let (mut running, mut futures, mut count) = (Vec::new(), Vec::new(), 0);
        runtime.launch_ready(boards, 100, &mut running, &mut futures, &mut count).await.unwrap();
        let mut held: Vec<_> = running.iter().map(|job| job.effect.item.clone()).collect();
        held.sort();
        let mut keys: Vec<_> = builders.iter().map(|task| task.key.clone()).collect();
        keys.sort();
        assert_eq!(held, keys, "the five builds hold the five slots");
        let runs: BTreeMap<_, _> = running.iter().map(|job| (job.effect.item.clone(), job.effect.run.clone())).collect();
        // A ticket waits, named first in the build line.
        let (line_waiter, late_waiter) = (&waiters[0], &waiters[1]);
        super::super::concurrency_tests::enqueue_item(&mut runtime, &workspace, &line_waiter.key, definition.clone());
        let id = Uuid::parse_str(&workspace).unwrap();
        runtime.store.set_line(id, farcooler_store::waits::TaskLine::Build, &[line_waiter.id],
            farcooler_store::models::Actor::Manager).unwrap();

        // The update ends every running build, as the old runner's shutdown does.
        for job in running.drain(..) {
            runtime.activities.lock().unwrap().remove(&(workspace.clone(), job.effect.id.clone()));
            assert!(runtime.observe(&workspace, &job.effect, Outcome::Interrupted, false, 200).unwrap());
        }
        futures.clear();
        let state = runtime.state(&workspace).unwrap().unwrap();
        assert!(builders.iter().all(|task| state.items[&task.key].resumed), "each interrupted build is marked to resume");
        // The new runner paces the runs it found, and a ticket is queued after it starts.
        runtime.retain_interrupted_runs().unwrap();
        super::super::concurrency_tests::enqueue_item(&mut runtime, &workspace, &late_waiter.key, definition.clone());

        // The pacing reads the clock, which the test moves on by hand.
        tokio::time::pause();
        for sweep in 0..8 {
            runtime.launch_ready(boards, 300 + sweep, &mut running, &mut futures, &mut count).await.unwrap();
            let taken: Vec<_> = running.iter().map(|job| job.effect.item.clone()).collect();
            assert!(waiters.iter().all(|task| !taken.contains(&task.key)), "sweep {sweep}: a waiting ticket took a slot: {taken:?}");
            if running.len() == 5 { break; }
            tokio::time::advance(Duration::from_secs(13)).await;
        }
        assert_eq!(running.len(), 5, "every interrupted build resumed");
        for job in &running {
            assert_eq!(runs.get(&job.effect.item), Some(&job.effect.run), "a build resumes in its own run");
        }
        let read = runtime.read_get(&workspace).unwrap();
        let waiting: Vec<_> = read["places"]["waiting"].as_array().unwrap().iter()
            .map(|row| (row["item"].as_str().unwrap().to_owned(), row["order"].as_str().unwrap().to_owned())).collect();
        assert_eq!(waiting, [(line_waiter.key.clone(), "build_line".into()), (late_waiter.key.clone(), "new".into())]);
    }

    #[tokio::test]
    async fn continuous_sweep_advances_load_gap_while_an_effect_stays_running() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        super::super::concurrency_tests::enqueue_item(&mut runtime, "w", "gate", coding_definition(false));
        let effect = runtime.store.workflow_outbox("w").unwrap().into_iter().find(|s| s.active).unwrap().effect;
        let binding = Binding::new("w", &effect, 1, 0, &runtime.base);
        let (cancel, _) = tokio::sync::watch::channel(false);
        // Keep the actual continuous sweep open, as a long landing gate does. No external process runs.
        let tree = runtime.tree_lock(&runtime.tree(&binding)).try_read_owned().unwrap();
        let job = Running { workspace: "w".into(), effect, binding, cancel, pool: None, _tree: tree, _landing: None, reconciling: false };
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.stages[0].progression = Progression::AwaitApproval { principal: "owner".into() };
        // Isolate the admission timer from host load; near-limit fake samples are tested separately.
        d.start_policy = Some(policy(Budget::Load { below_milli: u64::MAX, min_start_gap_ms: 60_000 }));
        publish(&runtime, d);
        track(&runtime, &["a", "b", "c"]);
        runtime.continuous = true;
        let handle = runtime.command_handle(&runtime.controller()).unwrap();
        let (finish, finished) = oneshot::channel();
        tokio::time::pause();
        let task = tokio::spawn(async move {
            let (_, placeholder) = mpsc::channel(1);
            let mut inbox = std::mem::replace(&mut runtime.inbox, placeholder);
            runtime.sweep_loop(100, &mut inbox, &mut vec![job],
                &mut vec![Some(Box::pin(async move {
                    finished.await.unwrap();
                    Ok(Outcome::SafeFailure)
                }))]).await.unwrap();
            runtime
        });
        let first = handle.state("w").await.unwrap().unwrap();
        assert!(!first.items["a"].definition.is_ticket());
        assert!(first.items["b"].definition.is_ticket());
        // Reads and scans before the gap cannot spend another allowance.
        for seconds in [1, 1, 57] {
            tokio::time::advance(Duration::from_secs(seconds)).await;
            handle.state("w").await.unwrap();
            assert!(handle.state("w").await.unwrap().unwrap().items["b"].definition.is_ticket());
        }
        tokio::time::advance(Duration::from_secs(1)).await;
        handle.state("w").await.unwrap();
        let after_gap = handle.state("w").await.unwrap().unwrap();
        tokio::time::advance(Duration::from_secs(60)).await;
        handle.state("w").await.unwrap();
        let after_second_gap = handle.state("w").await.unwrap().unwrap();
        finish.send(()).unwrap();
        let runtime = task.await.unwrap();
        assert!(!after_gap.items["b"].definition.is_ticket(), "a running effect must not freeze admission time");
        assert!(after_gap.items["c"].definition.is_ticket(), "one allowance per gap");
        assert!(!after_second_gap.items["c"].definition.is_ticket(), "later gaps keep advancing in the same sweep");
        let observation = runtime.events("w").unwrap().into_iter().find(|event|
            matches!(&event.command, Command::Observe { item, .. } if item == "gate")).unwrap();
        assert!(observation.now_ms >= 120_100, "settlement must use the advanced clock too");
    }

    #[tokio::test]
    async fn fake_clock_and_load_start_three_hold_fourth_and_refill_on_finish() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Fixed(3)));
        publish(&runtime, d);
        track(&runtime, &["a", "b", "c", "d"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(100)).unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        assert_eq!(state.items.values().filter(|i| active(i)).count(), 3);
        assert_eq!(state.items["a"].start_load, Some(farcooler_workflow::StartLoad { sample_milli: Some(100), below_milli: None }));
        assert!(state.items["d"].definition.is_ticket());
        complete(&runtime, "a", 200);
        runtime.schedule_with_load(&["w".into()], 201, Some(100)).unwrap();
        assert!(!runtime.state("w").unwrap().unwrap().items["d"].definition.is_ticket());
    }
    #[tokio::test]
    async fn load_and_known_files_and_dependencies_hold_starts_and_models_rotate() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.models.insert(d.stages[0].id.clone(), vec!["claude:opus".into(), "codex:gpt-5.5".into()]);
        let mut p = policy(Budget::Load { below_milli: 3000, min_start_gap_ms: 60_000 });
        p.files.insert("a".into(), ["shared.rs".into()].into());
        p.files.insert("b".into(), ["shared.rs".into()].into());
        p.dependencies.insert("c".into(), ["b".into()].into());
        d.start_policy = Some(p);
        publish(&runtime, d);
        track(&runtime, &["a", "b", "c", "d"]);
        for load in [None, Some(3000), Some(5000)] {
            runtime.schedule_with_load(&["w".into()], 100, load).unwrap();
            assert!(runtime.state("w").unwrap().unwrap().items.values().all(|i| i.definition.is_ticket()));
        }
        runtime.schedule_with_load(&["w".into()], 101, Some(2000)).unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        assert!(active(&state.items["a"]) && state.items["d"].definition.is_ticket());
        runtime.schedule_with_load(&["w".into()], 60_101, Some(2000)).unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        assert!(active(&state.items["d"]));
        assert!(state.items["b"].definition.is_ticket() && state.items["c"].definition.is_ticket());
        assert_ne!(state.items["a"].models, state.items["d"].models);
        complete(&runtime, "a", 60_102);
        runtime.schedule_with_load(&["w".into()], 120_101, Some(2000)).unwrap();
        assert!(active(&runtime.state("w").unwrap().unwrap().items["b"]));
        complete(&runtime, "b", 120_102);
        runtime.schedule_with_load(&["w".into()], 180_101, Some(2000)).unwrap();
        assert!(active(&runtime.state("w").unwrap().unwrap().items["c"]));
    }
    #[tokio::test]
    async fn published_policy_is_pumped_without_start_commands_and_can_pause_and_resume() {
        const FAKE_LOAD_MILLI: u64 = 100;
        let tickets = ["a", "b", "c", "d", "e"];
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("runtime");
        let mut runtime = Runtime::create(&root).await.unwrap();
        runtime.scheduling.get_mut().unwrap().load_override_milli = Some(FAKE_LOAD_MILLI);
        let mut d = coding_definition(false);
        d.stages[1].progression = Progression::AwaitApproval { principal: "owner".into() };
        d.start_policy = Some(policy(Budget::Fixed(0)));
        publish(&runtime, d.clone());
        track(&runtime, &tickets);
        runtime.pump(100).await.unwrap();
        assert!(runtime.state("w").unwrap().unwrap().items.values().all(|i| i.definition.is_ticket()));
        d.start_policy.as_mut().unwrap().budget = Budget::Unlimited;
        publish(&runtime, d);
        // Restart reads the policy from the durable publication; no in-memory enable switch.
        drop(runtime);
        let mut runtime = Runtime::open(&root).unwrap();
        runtime.scheduling.get_mut().unwrap().load_override_milli = Some(FAKE_LOAD_MILLI);
        // Provision one worktree per sweep to avoid concurrent Git writes in the fixture repository.
        runtime.places().work = 1;
        for _ in &tickets { runtime.pump(200).await.unwrap(); }
        let state = runtime.state("w").unwrap().unwrap();
        let expected_load = Some(farcooler_workflow::StartLoad {
            sample_milli: Some(FAKE_LOAD_MILLI), below_milli: None,
        });
        for key in tickets {
            let item = &state.items[key];
            assert_eq!(item.stage, 1, "{key} reached Build after provisioning (phase: {:?})", item.phase);
            assert_eq!(item.phase, Phase::WaitingApproval, "{key} is waiting to build");
            assert_eq!(item.start_load, expected_load, "{key}'s automatic start recorded the test's load sample");
        }
    }

    #[tokio::test]
    async fn republishing_keeps_the_active_runs_file_claims() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        let mut p = policy(Budget::Fixed(1));
        p.files.insert("a".into(), ["shared.rs".into()].into());
        d.start_policy = Some(p);
        publish(&runtime, d.clone());
        track(&runtime, &["a", "b"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();
        let p = d.start_policy.as_mut().unwrap();
        p.budget = Budget::Unlimited;
        p.files.clear();
        p.files.insert("b".into(), ["shared.rs".into()].into());
        publish(&runtime, d);
        runtime.schedule_with_load(&["w".into()], 101, Some(0)).unwrap();
        assert!(runtime.state("w").unwrap().unwrap().items["b"].definition.is_ticket());
        complete(&runtime, "a", 102);
        runtime.schedule_with_load(&["w".into()], 103, Some(0)).unwrap();
        assert!(active(&runtime.state("w").unwrap().unwrap().items["b"]));
    }

    #[tokio::test]
    async fn file_claims_serialize_across_boards_without_holding_independent_work() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut first = coding_definition(false);
        first.stages.retain(|s| s.kind == StageKind::Build);
        let mut claims = policy(Budget::Unlimited);
        claims.files.insert("a".into(), ["shared.rs".into()].into());
        first.start_policy = Some(claims);
        publish(&runtime, first.clone());
        track(&runtime, &["a"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();

        let mut second = first;
        let claims = second.start_policy.as_mut().unwrap();
        claims.files.clear();
        claims.files.insert("b".into(), ["shared.rs".into()].into());
        claims.files.insert("c".into(), ["independent.rs".into()].into());
        publish_on(&runtime, "other", second);
        runtime.track_tickets(&[("other".into(), "b".into(), "todo".into()),
            ("other".into(), "c".into(), "todo".into())]).unwrap();
        runtime.schedule_with_load(&["other".into()], 101, Some(0)).unwrap();
        let state = runtime.state("other").unwrap().unwrap();
        assert!(state.items["b"].definition.is_ticket(), "the first board still owns shared.rs");
        assert!(active(&state.items["c"]), "an independent file can build in parallel");

        complete(&runtime, "a", 102);
        runtime.schedule_with_load(&["other".into()], 103, Some(0)).unwrap();
        assert!(active(&runtime.state("other").unwrap().unwrap().items["b"]));
    }

    /// ov-2258: the orchestrator is told of free slots for what the scheduler would start, and for nothing it holds.
    #[tokio::test]
    async fn a_ticket_the_scheduler_holds_back_is_not_news_of_free_slots() {
        let dir = tempfile::tempdir().unwrap();
        let mut runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        runtime.seams.seed_load = Some(std::sync::Arc::new(|| Some(1.0)));
        runtime.set_effect_cap(3);
        let mut d = build_only(Budget::Fixed(3));
        let files = &mut d.start_policy.as_mut().unwrap().files;
        for key in ["a", "b"] { files.insert(key.into(), ["shared.rs".into()].into()); }
        publish(&runtime, d.clone());
        track(&runtime, &["a", "b"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();
        // What could start, and whether free slots are news for it.
        let told = |runtime: &Runtime| {
            let (state, machine) = runtime.news_facts("w").unwrap();
            let told = farcooler_workflow::news::standing(&state.unwrap(), &[], Some(&machine), 100).iter().any(|n| n.key == "room");
            (machine.startable, told)
        };
        let budget = |runtime: &Runtime, workspace: &str, d: &mut Definition, budget: Budget| {
            d.start_policy.as_mut().unwrap().budget = budget;
            publish_on(runtime, workspace, d.clone());
        };
        budget(&runtime, "w", &mut d, Budget::Fixed(2));
        assert_eq!(told(&runtime), (vec![], false), "a's run has the file b claims");
        track(&runtime, &["c", "d"]);
        assert_eq!(told(&runtime), (vec!["c".into(), "d".into()], true));
        budget(&runtime, "w", &mut d, Budget::Fixed(1));
        assert_eq!(told(&runtime), (vec![], false), "a full count");
        assert!(super::super::coding_verbs_tests::set_red_main_fix(&runtime, "d", true));
        assert_eq!(told(&runtime), (vec!["d".into()], true), "which the red-main fix passes");

        // Another board's budget holds this one's starts too.
        let mut other = build_only(Budget::Unlimited);
        budget(&runtime, "other", &mut other, Budget::Load { below_milli: 1000, min_start_gap_ms: 1 });
        assert_eq!(told(&runtime), (vec![], false), "its load limit");
        budget(&runtime, "other", &mut other, Budget::Load { below_milli: 2000, min_start_gap_ms: now() as u64 });
        assert_eq!(told(&runtime), (vec![], false), "its gap between starts");
        budget(&runtime, "other", &mut other, Budget::Fixed(0));
        assert_eq!(told(&runtime), (vec![], false), "its pause");
        budget(&runtime, "other", &mut other, Budget::Unlimited);
        assert_eq!(told(&runtime), (vec!["d".into()], true));
    }

    #[tokio::test]
    async fn removing_the_policy_holds_waiting_tickets_without_changing_admitted_runs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("runtime");
        let runtime = Runtime::create(&root).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Fixed(1)));
        publish(&runtime, d.clone());
        track(&runtime, &["a", "b"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();
        let admitted = runtime.state("w").unwrap().unwrap().items["a"].clone();

        d.start_policy = None;
        publish(&runtime, d.clone());
        runtime.schedule_with_load(&["w".into()], 101, Some(0)).unwrap();
        assert_eq!(runtime.state("w").unwrap().unwrap().items["a"], admitted);
        complete(&runtime, "a", 102);
        // Policy removal survives a restart and leaves the waiting ticket available for later admission.
        drop(runtime);
        let runtime = Runtime::open(&root).unwrap();
        runtime.schedule_with_load(&["w".into()], 103, Some(0)).unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        assert!(finished(&state, "a"));
        assert!(state.items["b"].definition.is_ticket());

        d.start_policy = Some(policy(Budget::Unlimited));
        publish(&runtime, d);
        runtime.schedule_with_load(&["w".into()], 104, Some(0)).unwrap();
        assert!(active(&runtime.state("w").unwrap().unwrap().items["b"]));
    }

    #[tokio::test]
    async fn lowering_the_published_budget_preserves_runs_and_holds_new_starts() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Fixed(3)));
        publish(&runtime, d.clone());
        track(&runtime, &["a", "b", "c", "d"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();
        d.start_policy.as_mut().unwrap().budget = Budget::Fixed(1);
        publish(&runtime, d);
        complete(&runtime, "a", 101);
        complete(&runtime, "b", 102);
        runtime.schedule_with_load(&["w".into()], 103, Some(0)).unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        assert!(active(&state.items["c"]));
        assert!(state.items["d"].definition.is_ticket(), "the reduced budget is still full");
        assert_eq!(state.items["c"].definition.start_policy.as_ref().unwrap().budget, Budget::Fixed(3));
        complete(&runtime, "c", 104);
        runtime.schedule_with_load(&["w".into()], 105, Some(0)).unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        assert!(active(&state.items["d"]));
        assert_eq!(state.items["d"].definition.start_policy.as_ref().unwrap().budget, Budget::Fixed(1));
    }

    #[tokio::test]
    async fn regression_load_reading_admits_only_one_run_across_boards() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Load { below_milli: 6000, min_start_gap_ms: 60_000 }));
        for board in ["w", "other"] {
            publish_on(&runtime, board, d.clone());
            runtime.track_tickets(&(0..20).map(|i| (board.into(), format!("t{i}"), "todo".into())).collect::<Vec<_>>()).unwrap();
        }
        let state = runtime.state("w").unwrap().unwrap();
        let marked = runtime.wire_command("w", "orchestrator", Action::SetRedMainFix {
            mutation: Mutation { id: "red-main-load".into(), revision: state.revision, epoch: state.epoch, sequence: 1 },
            item: "t0".into(), enabled: true,
        }).unwrap();
        assert!(marked.pointer("/receipt/result/Ok").is_some(), "{marked}");
        runtime.schedule_with_load(&["w".into(), "other".into()], 99, Some(6000)).unwrap();
        assert!(runtime.state("w").unwrap().unwrap().items["t0"].definition.is_ticket(),
            "the marked ticket still obeys the machine load limit");
        runtime.schedule_with_load(&["w".into(), "other".into()], 100, Some(2000)).unwrap();
        let busy: usize = ["w", "other"].iter().map(|w| runtime.state(w).unwrap().unwrap().items.values().filter(|i| active(i)).count()).sum();
        assert_eq!(busy, 1);
        // Immediate pump re-entry and one-second service ticks must share the gate.
        for time in [100, 101, 1100, 2100, 10_100, 59_100, 60_099] {
            runtime.schedule_with_load(&["other".into()], time, Some(2000)).unwrap();
            let busy: usize = ["w", "other"].iter().map(|w| runtime.state(w).unwrap().unwrap().items.values().filter(|i| active(i)).count()).sum();
            assert_eq!(busy, 1, "load average still lags at {time}");
        }
        runtime.schedule_with_load(&["other".into(), "w".into()], 60_100, Some(2000)).unwrap();
        runtime.schedule_with_load(&["w".into()], 60_101, Some(2000)).unwrap();
        let busy: usize = ["w", "other"].iter().map(|w| runtime.state(w).unwrap().unwrap().items.values().filter(|i| active(i)).count()).sum();
        assert_eq!(busy, 2, "exactly one more start at the gap boundary");
        d.start_policy = Some(policy(Budget::Load { below_milli: 6000, min_start_gap_ms: 120_000 }));
        publish_on(&runtime, "other", d);
        for time in [60_102, 120_100, 180_099] {
            runtime.schedule_with_load(&["w".into()], time, Some(2000)).unwrap();
            let busy: usize = ["w", "other"].iter().map(|w| runtime.state(w).unwrap().unwrap().items.values().filter(|i| active(i)).count()).sum();
            assert_eq!(busy, 2, "republishing keeps the timer and the longest gap wins");
        }
        for load in [None, Some(6000)] {
            runtime.schedule_with_load(&["w".into()], 180_100, load).unwrap();
        }
        runtime.schedule_with_load(&["w".into()], 180_100, Some(2000)).unwrap();
        let busy: usize = ["w", "other"].iter().map(|w| runtime.state(w).unwrap().unwrap().items.values().filter(|i| active(i)).count()).sum();
        assert_eq!(busy, 3, "blocked scans do not move the deadline");
    }

    #[tokio::test]
    async fn near_limit_burst_keeps_load_allowance_across_scans_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("runtime");
        let runtime = Runtime::create(&root).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Load { below_milli: 6000, min_start_gap_ms: 60_000 }));
        publish(&runtime, d.clone());
        track(&runtime, &["a", "b", "c", "d"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(5999)).unwrap();
        for time in [100, 101, 1100, 2100] {
            runtime.schedule_with_load(&["w".into()], time, Some(5999)).unwrap();
            assert_eq!(runtime.state("w").unwrap().unwrap().items.values().filter(|i| active(i)).count(), 1);
        }
        // Completion and restart cannot turn the same lagging load into another allowance.
        complete(&runtime, "a", 2101);
        drop(runtime);
        let runtime = Runtime::open(&root).unwrap();
        publish_on(&runtime, "other", d);
        runtime.track_tickets(&[("other".into(), "z".into(), "todo".into())]).unwrap();
        for time in [99, 2102, 3100, 59_100, 60_099] {
            runtime.schedule_with_load(&["other".into(), "w".into()], time, Some(5999)).unwrap();
            for board in ["w", "other"] {
                assert!(runtime.state(board).unwrap().unwrap().items.values().all(|i| !active(i)),
                    "restart must retain the runner-wide allowance at {time}");
            }
        }
        for load in [None, Some(6000), Some(7000)] {
            runtime.schedule_with_load(&["w".into()], 60_100, load).unwrap();
            assert!(runtime.state("w").unwrap().unwrap().items["b"].definition.is_ticket());
        }
        runtime.schedule_with_load(&["w".into(), "other".into()], 60_100, Some(5999)).unwrap();
        runtime.schedule_with_load(&["other".into()], 60_100, Some(5999)).unwrap();
        let busy: usize = ["w", "other"].iter().map(|w|
            runtime.state(w).unwrap().unwrap().items.values().filter(|i| active(i)).count()).sum();
        assert_eq!(busy, 1, "a fresh acceptable sample after the gap permits exactly one more start");
    }

    #[tokio::test]
    async fn regression_fixed_budget_counts_other_boards_even_without_policy() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Fixed(3)));
        publish(&runtime, d.clone());
        track(&runtime, &["a", "b", "c"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();
        d.start_policy = None;
        publish(&runtime, d.clone());
        d.start_policy = Some(policy(Budget::Fixed(3)));
        publish_on(&runtime, "other", d);
        runtime.track_tickets(&[("other".into(), "d".into(), "todo".into())]).unwrap();
        runtime.schedule_with_load(&["other".into()], 101, Some(0)).unwrap();
        assert!(runtime.state("other").unwrap().unwrap().items["d"].definition.is_ticket());
        complete(&runtime, "a", 102);
        runtime.schedule_with_load(&["other".into()], 103, Some(0)).unwrap();
        assert!(active(&runtime.state("other").unwrap().unwrap().items["d"]));
    }

    #[tokio::test]
    async fn automatic_start_records_effective_load_across_boards_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("runtime");
        let runtime = Runtime::create(&root).await.unwrap();
        let mut d = coding_definition(false);
        d.start_policy = Some(policy(Budget::Fixed(3)));
        publish(&runtime, d.clone());
        track(&runtime, &["a"]);
        d.start_policy = Some(policy(Budget::Load { below_milli: 6000, min_start_gap_ms: 60_000 }));
        publish_on(&runtime, "other", d);
        runtime.schedule_with_load(&["w".into()], 100, Some(4100)).unwrap();
        let expected = farcooler_workflow::StartLoad { sample_milli: Some(4100), below_milli: Some(6000) };
        let event = runtime.events("w").unwrap().into_iter().find(|e| matches!(e.command, Command::Start { .. })).unwrap();
        assert!(matches!(event.command, Command::Start { start_load: Some(ref load), .. } if load == &expected));
        assert_eq!(runtime.state("w").unwrap().unwrap().items["a"].start_load, Some(expected.clone()));
        drop(runtime);
        let runtime = Runtime::open(&root).unwrap();
        assert_eq!(runtime.state("w").unwrap().unwrap().items["a"].start_load, Some(expected));
    }

    #[tokio::test]
    async fn boundary_sized_automatic_start_keeps_load_and_archives_it() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Load { below_milli: 6000, min_start_gap_ms: 60_000 }));
        publish(&runtime, d.clone());
        let deps: Vec<String> = (0..60).map(|n| format!("dep-{n:03}-{}", "x".repeat(90))).collect();
        let refs: Vec<&str> = deps.iter().map(String::as_str).collect();
        track(&runtime, &refs);
        track(&runtime, &["a"]);
        for key in &deps {
            assert!(runtime.internal("w", Command::Move { item: key.clone(), to: "done".into() }, Grant::Controller, 1).unwrap().result.is_ok());
        }
        let p = d.start_policy.as_mut().unwrap();
        p.dependencies.insert("a".into(), deps.into_iter().collect());
        p.files.insert("a".into(), ["x".into()].into());
        let state = runtime.state("w").unwrap().unwrap();
        let sample = |definition: Definition| Input { schema: 1, id: format!("runtime:{}", Uuid::nil()), workspace: "w".into(),
            expected_revision: state.revision + 1, epoch: state.epoch, source: "runtime".into(),
            source_sequence: state.source_sequences.get("runtime").copied().unwrap_or(0) + 1,
            now_ms: 100, grant: Grant::Controller, landing_holds: Default::default(), busy_resources: BTreeSet::new(),
            command: Command::Start { never_land: false, start_load: None, item: "a".into(), policy_pin: definition.pin(),
                resource: Exec::item_resource("w", "a"), dependencies: definition.start_policy.as_ref().unwrap().dependencies["a"].clone(),
                initial_candidate: None, models: Default::default(), tree: None, with: vec![], definition } };
        let base = serde_json::to_vec(&sample(d.clone())).unwrap().len();
        d.start_policy.as_mut().unwrap().files.insert("a".into(), ["x".repeat(1 + 65536 - base)].into());
        assert_eq!(serde_json::to_vec(&sample(d.clone())).unwrap().len(), 65536);
        publish(&runtime, d);
        runtime.schedule_with_load(&["w".into()], 100, Some(4100)).unwrap();
        let expected = Some(farcooler_workflow::StartLoad { sample_milli: Some(4100), below_milli: Some(6000) });
        let event = runtime.events("w").unwrap().into_iter().find(|e| matches!(e.command, Command::Start { .. })).unwrap();
        assert!(serde_json::to_vec(&event).unwrap().len() > 65536);
        assert_eq!(runtime.state("w").unwrap().unwrap().items["a"].start_load, expected);
        complete(&runtime, "a", 200);
        runtime.internal("w", Command::Advance, Grant::Controller, 201).unwrap();
        assert_eq!(runtime.state("w").unwrap().unwrap().archive["a"].start_load, expected);
    }

    #[tokio::test]
    async fn fixed_and_load_constraints_apply_together_on_the_runner() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Fixed(3)));
        publish(&runtime, d.clone());
        track(&runtime, &["a", "b", "c", "d"]);
        d.start_policy = Some(policy(Budget::Load { below_milli: 6000, min_start_gap_ms: 120_000 }));
        publish_on(&runtime, "other", d);
        runtime.track_tickets(&[("other".into(), "z".into(), "todo".into())]).unwrap();
        for load in [None, Some(6000)] {
            runtime.schedule_with_load(&["w".into(), "other".into()], 100, load).unwrap();
            assert!(runtime.state("w").unwrap().unwrap().items.values().all(|i| i.definition.is_ticket()));
        }
        for ordinal in 0..4 {
            let time = 101 + ordinal * 120_000;
            runtime.schedule_with_load(&["w".into(), "other".into()], time, Some(2000)).unwrap();
            let busy: usize = ["w", "other"].iter().map(|w| runtime.state(w).unwrap().unwrap().items.values().filter(|i| active(i)).count()).sum();
            assert_eq!(busy, usize::try_from(ordinal + 1).unwrap().min(3));
        }
        complete(&runtime, "a", 360_102);
        runtime.schedule_with_load(&["other".into()], 360_103, Some(2000)).unwrap();
        assert!(active(&runtime.state("other").unwrap().unwrap().items["z"]));
    }

    #[tokio::test]
    async fn completion_refills_fixed_capacity_only_after_load_gap_and_good_sample() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Fixed(3)));
        publish(&runtime, d.clone());
        track(&runtime, &["a", "b", "c", "d"]);
        d.start_policy = Some(policy(Budget::Load { below_milli: 6000, min_start_gap_ms: 60_000 }));
        publish_on(&runtime, "load-policy", d);
        assert!(runtime.store.workflow_configuration("load-policy").unwrap().is_some());
        assert!(runtime.state("load-policy").unwrap().is_none(), "publication needs no aggregate");
        for time in [100, 60_100, 120_100] {
            runtime.schedule_with_load(&["w".into()], time, Some(2000)).unwrap();
        }
        let state = runtime.state("w").unwrap().unwrap();
        assert_eq!(state.items.values().filter(|i| active(i)).count(), 3);
        assert!(state.items["d"].definition.is_ticket());
        complete(&runtime, "a", 120_101);
        // A backwards clock and a freed build slot must not bypass the admission timer.
        for time in [99, 120_101, 180_099] {
            runtime.schedule_with_load(&["w".into()], time, Some(2000)).unwrap();
            assert!(runtime.state("w").unwrap().unwrap().items["d"].definition.is_ticket(), "gap holds at {time}");
        }
        for load in [None, Some(6000), Some(8000)] {
            runtime.schedule_with_load(&["w".into()], 180_100, load).unwrap();
            assert!(runtime.state("w").unwrap().unwrap().items["d"].definition.is_ticket(), "load holds at {load:?}");
        }
        runtime.schedule_with_load(&["w".into()], 180_100, Some(2000)).unwrap();
        let state = runtime.state("w").unwrap().unwrap();
        assert!(active(&state.items["d"]));
        assert_eq!(state.items.values().filter(|i| active(i)).count(), 3);
    }

    #[tokio::test]
    async fn regression_scan_skips_unconfigured_boards_and_reads_each_state_once() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        track(&runtime, &["a", "b", "c", "d"]);
        runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();
        assert_eq!(runtime.scheduling.lock().unwrap().state_reads, 0, "tracker-only board has no scheduling work");
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Fixed(0)));
        publish(&runtime, d);
        runtime.schedule_with_load(&["w".into()], 101, Some(0)).unwrap();
        assert_eq!(runtime.scheduling.lock().unwrap().state_reads, 1);
        runtime.schedule_with_load(&["w".into()], 102, Some(0)).unwrap();
        assert_eq!(runtime.scheduling.lock().unwrap().state_reads, 1, "unchanged idle state stays cached");
        let mut d = coding_definition(false);
        d.stages.retain(|s| s.kind == StageKind::Build);
        d.start_policy = Some(policy(Budget::Unlimited));
        publish(&runtime, d);
        runtime.schedule_with_load(&["w".into()], 103, Some(0)).unwrap();
        assert_eq!(runtime.state("w").unwrap().unwrap().items.values().filter(|i| active(i)).count(), 4);
        assert_eq!(runtime.scheduling.lock().unwrap().state_reads, 1, "starts and file checks reuse the scan snapshot");
        complete(&runtime, "a", 104);
        runtime.schedule_with_load(&["w".into()], 105, Some(0)).unwrap();
        assert_eq!(runtime.scheduling.lock().unwrap().state_reads, 2, "external transitions invalidate the snapshot once");
    }

    /// ov-1652: an `auto_queue` board queues neither a ticket marked never to land nor one taken out of its group.
    #[tokio::test]
    async fn ov_1652_the_start_policy_does_not_queue_a_marked_or_left_ticket() {
        for (never_lands, left_queue) in [(true, false), (false, true), (false, false)] {
            let dir = tempfile::tempdir().unwrap();
            let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
            let mut d = coding_definition(false);
            d.start_policy = Some(policy(Budget::Unlimited));
            publish(&runtime, d.clone());
            track(&runtime, &["a"]);
            let mut state = runtime.state("w").unwrap().unwrap();
            let item = state.items.get_mut("a").unwrap();
            item.definition = d;
            item.definition.stages[0].kind = StageKind::Join { group: "landing".into(), adopt: false };
            item.stage = 0;
            item.phase = Phase::WaitingJoin;
            item.never_lands = never_lands;
            item.left_queue = left_queue;
            if never_lands {
                state.never_land.insert("a".into());
                // Stopped at a landing step that is not a join, it holds no start-budget slot either.
                let mut stopped = state.items["a"].clone();
                stopped.definition.stages[0].kind = StageKind::Land;
                stopped.phase = Phase::Blocked;
                assert!(!active(&stopped));
                stopped.never_lands = false;
                assert!(active(&stopped), "an ordinary blocked run does hold one");
            }
            let json = serde_json::to_string(&state).unwrap().replace('\'', "''");
            farcooler_store::testing::exec_for_tests(&runtime.store, &format!("UPDATE workflow_states SET state='{json}' WHERE workspace='w'"));
            let count = || farcooler_store::testing::count_rows_for_tests(&runtime.store, "workflow_receipts");
            let before = count();
            runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();
            // The plain ticket is the control: the same board does try to queue it.
            assert_eq!(count() != before, !never_lands && !left_queue, "never={never_lands} left={left_queue}");
        }
    }
    #[tokio::test]
    async fn regression_refused_start_backs_off_receipts() { refused_backoff(false).await; }
    #[tokio::test]
    async fn regression_refused_queue_backs_off_receipts() { refused_backoff(true).await; }
    async fn refused_backoff(queue: bool) {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Runtime::create(&dir.path().join("runtime")).await.unwrap();
        let mut d = coding_definition(false);
        d.start_policy = Some(policy(Budget::Unlimited));
        publish(&runtime, d.clone());
        track(&runtime, &["a"]);
        // Simulate retained state that the reducer cannot admit: a tracker definition cannot Start,
        // or a WaitingJoin run with no candidate cannot Queue. Both refusals are durable receipts.
        let mut state = runtime.state("w").unwrap().unwrap();
        if queue {
            let item = state.items.get_mut("a").unwrap();
            item.definition = d;
            item.phase = Phase::WaitingJoin;
            item.stage = 0;
            item.definition.stages[0].kind = StageKind::Join { group: "landing".into(), adopt: false };
        } else {
            d = Definition::ticket_at("todo").unwrap();
            d.start_policy = Some(policy(Budget::Unlimited));
            publish(&runtime, d);
            state = runtime.state("w").unwrap().unwrap();
        }
        let json = serde_json::to_string(&state).unwrap().replace('\'', "''");
        farcooler_store::testing::exec_for_tests(&runtime.store, &format!("UPDATE workflow_states SET state='{json}' WHERE workspace='w'"));
        let count = || farcooler_store::testing::count_rows_for_tests(&runtime.store, "workflow_receipts");
        let before = count();
        runtime.schedule_with_load(&["w".into()], 100, Some(0)).unwrap();
        assert_eq!(count(), before + 1);
        for time in [1100, 2100, 10_100, 59_100] {
            runtime.schedule_with_load(&["w".into()], time, Some(0)).unwrap();
        }
        assert_eq!(count(), before + 1, "unchanged refusal must not write every second (queue={queue})");
        runtime.schedule_with_load(&["w".into()], 60_100, Some(0)).unwrap();
        assert_eq!(count(), before + 2, "retry eventually without a restart");
    }

}
