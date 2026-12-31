//! Runs stopped at a provider's usage limit start again by themselves once it lifts (ov-2052).
//!
//! The step is retried as `workflow retry` would: in its own worktree, at the step it stopped at, for free. It then
//! waits for a build slot like any other. A landing group goes on from its step in the same way, with its tickets.
//! One that meets the limit again stops with the new time and waits for that.
use std::collections::BTreeSet;
use farcooler_workflow::*;
use super::{Result, Runtime};
use crate::engine_stuck::Resumed;

/// How often stopped runs are looked at. With `LIMIT_MARGIN_MS`, a step is retried well within five minutes.
const LOOK_EVERY_MS: i64 = 30_000;

#[derive(Default)]
pub(in crate::workflow_runtime) struct LimitResume {
    looked_ms: Option<i64>,
    /// Retries the engine refused, by (workspace, item, fence): each refusal is a permanent receipt, so ask once.
    refused: BTreeSet<(String, String, u64)>,
}

impl Runtime {
    /// Retry each run or landing group whose provider's limit has lifted by `now_ms`. How many started again.
    pub(in crate::workflow_runtime) fn resume_lifted(&mut self, now_ms: i64) -> Result<usize> {
        // A clock set back must not stop the looks until it catches up.
        if self.limit_resume.looked_ms.is_some_and(|last| (last..last.saturating_add(LOOK_EVERY_MS)).contains(&now_ms)) {
            return Ok(0);
        }
        self.limit_resume.looked_ms = Some(now_ms);
        let mut resumed = Vec::new();
        for stopped in self.store.workflow_limit_stops(crate::provider_limit::PREFIX)? {
            if stopped.lifts_ms.is_none_or(|lifts| lifts > now_ms) { continue; }
            let Some(state) = self.state_shared(&stopped.workspace)? else { continue };
            let Some(item) = state.items.get(&stopped.item).filter(|item| item.limit_lifted(now_ms)) else { continue };
            let Some(stop) = &item.limit_stop else { continue };
            let key = (stopped.workspace.clone(), stopped.item.clone(), item.fence);
            if self.limit_resume.refused.contains(&key) { continue; }
            match self.internal(&stopped.workspace, Command::Retry { item: stopped.item.clone() }, Grant::Controller, now_ms)?.result {
                Ok(_) => {
                    tracing::info!(workspace = %stopped.workspace, item = %stopped.item, harness = %stop.harness, "the usage limit lifted; the stopped step starts again");
                    resumed.push(Resumed { harness: stop.harness.clone(), stopped_ms: stop.since_ms,
                        workspace: stopped.workspace, item: stopped.item });
                }
                Err(refusal) => {
                    tracing::warn!(workspace = %key.0, item = %key.1, ?refusal, "a run whose usage limit lifted could not start again");
                    self.limit_resume.refused.insert(key);
                }
            }
        }
        if !resumed.is_empty() { crate::engine_stuck::announce_resumed(&resumed); }
        Ok(resumed.len())
    }
}
