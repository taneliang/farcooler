//! What the orchestrator's news is read from (`watch::orchestrator_news`, ov-2258), beyond the runs themselves: whether
//! the machine has room, and what a workspace could start in it.
use super::*;
use farcooler_workflow::news;
use super::scheduling::{Room, at_start};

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

    /// The tickets that could start now, first in line first. With a start policy they are what the scheduler would
    /// start (`may_start`); without one, those at rest in To Do with nothing they wait for.
    fn startable(&self, workspace: &str, state: &State, load: Option<f64>) -> Result<Vec<String>> {
        let policy = self.store.workflow_configuration(workspace)?.and_then(|c| c.definition.start_policy);
        let starts = |column: &str| policy.as_ref().map_or(column == "todo", |p| p.columns.contains(column));
        let mut keys: Vec<&String> = state.items.iter().filter(|(_, item)| at_start(item, starts)).map(|(key, _)| key).collect();
        if keys.is_empty() { return Ok(Vec::new()); }
        let order = self.board_order(state)?;
        keys.sort_by_key(|key| (state.red_main_fix.as_ref() != Some(*key), order.get(*key).copied().unwrap_or(usize::MAX)));
        let mut startable = Vec::new();
        if policy.is_none() {
            for key in keys {
                if self.dependencies_ready(workspace, key, &Default::default(), state)? { startable.push(key.clone()); }
            }
            return Ok(startable);
        }
        let all = self.store.workflow_scheduling_workspaces()?;
        let configs = self.configurations(&all)?;
        let mut boards = Vec::new();
        for board in &all {
            if let Some(state) = self.state_shared(board)? { boards.push((board.as_str(), state)); }
        }
        let room = Room { configs: &configs, load: load.map(|load| (load * 1000.0) as u64), now_ms: now(),
            busy: boards.iter().flat_map(|(_, s)| s.items.values()).filter(|i| scheduling::active(i)).count() };
        for key in keys {
            if self.may_start(|| boards.iter().map(|(w, s)| (*w, &**s)), &room, workspace, state, key)? { startable.push(key.clone()); }
        }
        Ok(startable)
    }
}

#[cfg(test)]
#[path = "news_facts_tests.rs"]
mod tests;
