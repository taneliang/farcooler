//! What the orchestrator's news is read from (`watch::orchestrator_news`, ov-2258), beyond the runs themselves: whether
//! the machine has room, and what a workspace could start in it.
use super::*;
use farcooler_workflow::news;
use farcooler_workflow::scheduling::Budget;

impl CommandHandle {
    /// The runs with what is observed of each laid on it, as the Plan has them (`None` when the board has none), and
    /// the machine they run on. A read off the single writer, as `plan_facts` is.
    pub(crate) async fn news_facts(&self, workspace: String) -> Result<(Option<State>, news::Machine)> {
        if self.is_closed() { return Err(Error::Refused("runtime inbox closed")); }
        let reader = self.reader.clone();
        tokio::task::spawn_blocking(move || reader.news_facts(&workspace)).await
            .map_err(|_| Error::Refused("workflow read worker failed"))?
    }
}

impl Exec {
    pub(in crate::workflow_runtime) fn news_facts(&self, workspace: &str) -> Result<(Option<State>, news::Machine)> {
        let state = self.execution_snapshot(workspace)?.map(|(state, _)| state);
        let load = self.seed_load_average();
        let startable = match &state { Some(state) => self.startable(workspace, state, load)?, None => Vec::new() };
        // On its own line, so the lock is let go before `machine_limits` takes it.
        let slots = self.places().agents();
        Ok((state, news::Machine {
            startable, load, slots,
            load_limit: self.machine_limits(workspace).load_limit.value,
            free_bytes: self.available_bytes(&self.root).ok(),
            floor_bytes: self.published_floor(workspace).need,
        }))
    }

    /// The tickets at rest in a column work starts from, with nothing they wait for. With a start policy the columns and
    /// the budget are its own, runner-wide as the scheduler counts them; without one it is To Do.
    fn startable(&self, workspace: &str, state: &State, load: Option<f64>) -> Result<Vec<String>> {
        let policy = self.store.workflow_configuration(workspace)?.and_then(|c| c.definition.start_policy);
        let starts = |column: &str| policy.as_ref().map_or(column == "todo", |p| p.columns.contains(column));
        let mut keys: Vec<&String> = state.items.iter().filter(|(_, item)| item.definition.is_ticket() && item.follows.is_none()
            && item.phase == Phase::WaitingApproval && starts(&item.definition.stages[item.stage].id)).map(|(key, _)| key).collect();
        if keys.is_empty() { return Ok(Vec::new()); }
        if let Some(policy) = &policy {
            let mut active = 0;
            if matches!(policy.budget, Budget::Fixed(_)) {
                for board in self.store.workflow_scheduling_workspaces()? {
                    active += self.state_shared(&board)?.map_or(0, |s| s.items.values().filter(|i| scheduling::active(i)).count());
                }
            }
            if !policy.budget.permits(active, load.map(|load| (load * 1000.0) as u64)) { return Ok(Vec::new()); }
        }
        let order = self.board_order(state)?;
        keys.sort_by_key(|key| order.get(*key).copied().unwrap_or(usize::MAX));
        let none = Default::default();
        let dependencies = policy.as_ref().map_or(&none, |p| &p.dependencies);
        let mut startable = Vec::new();
        for key in keys {
            if self.dependencies_ready(workspace, key, dependencies, state)? { startable.push(key.clone()); }
        }
        Ok(startable)
    }
}

#[cfg(test)]
#[path = "news_facts_tests.rs"]
mod tests;
