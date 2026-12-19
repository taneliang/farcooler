//! No hold outlives its run, whatever became of the message that should have ended it (ov-1816).
//!
//! A hold ends with its agent, and the engine ends an agent when its step settles. Both have been missed: the runner
//! stopped between the two, the step was cancelled with the hold still waiting on what the agent had left, or the hold
//! was a release's that waited for ever. On Dec 11 nineteen such holds used four of carson's twelve cores. So at start
//! and once a minute the runner lists every hold of its engine, from any release, and stops each one whose run is over.
//!
//! It goes by run and nothing else: never by age, by release or by how busy a hold is. The run is the one on the
//! hold's command line, which every release writes. A hold is left alone while
//! - an item that isn't done, failed or cancelled has that run, or is stopping it;
//! - this runner is working on an effect of that run;
//! - its command line names no run. That is counted as an orphan, and logged, for a person to look at.
//!
//! The holds are listed before the runs are read. A run is recorded before its agent is launched, so a hold on the
//! list whose run isn't recorded is not a new one. When the runs can't be read, nothing is stopped.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use farcooler_workflow::{Phase, State};

use super::{Exec, Result};
use crate::native_hold::census::{self, Found};

/// How often the holds are matched to their runs. Stopping one takes up to 6 seconds more ([`census::stop`]), so a
/// settled run's hold is gone within 70.
pub(in crate::workflow_runtime) const EVERY: Duration = Duration::from_secs(60);

/// What the last look found, shared by every copy of the engine's reader.
pub(in crate::workflow_runtime) type Holds = Arc<Mutex<Looked>>;
#[derive(Default)]
pub(in crate::workflow_runtime) struct Looked {
    summary: Option<Summary>,
    /// When the last look was, and the processor time each hold had used by then.
    before: Option<(Instant, Used)>,
}
/// Processor seconds by hold: its pid and socket.
type Used = BTreeMap<(i32, PathBuf), f64>;

/// The holds of this runner, as `plan --json` gives them.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub(in crate::workflow_runtime) struct Summary {
    count: usize,
    /// All of them together, in percent of one core, since the look before (a minute). `None` until there have been
    /// two looks, and where it isn't measured (macOS).
    cpu_percent: Option<f64>,
    /// Holds of no live run: ones that couldn't be stopped, or whose command line names no run.
    orphans: usize,
    /// Exited processes the holds haven't reaped; a hold's own agent is one for the moments before it exits. `None`
    /// where it isn't measured (macOS).
    zombies: Option<usize>,
}

impl Summary {
    /// Whether an open Plan is right to go on showing `before`: the same holds, within a hundredth of a core.
    fn reads_as(&self, before: &Self) -> bool {
        let cpu = |summary: &Self| summary.cpu_percent.unwrap_or(-1.0);
        (self.count, self.orphans, self.zombies) == (before.count, before.orphans, before.zombies)
            && (cpu(self) - cpu(before)).abs() < 1.0
    }
}

/// Stops the reconcile when the runtime that started it ends.
pub(in crate::workflow_runtime) struct Reconciling(tokio::task::JoinHandle<()>);
impl Drop for Reconciling { fn drop(&mut self) { self.0.abort(); } }

/// The runs of `state` that aren't over.
fn live_runs(state: &State) -> impl Iterator<Item = &str> {
    state.items.values().filter(|item| !matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled))
        .flat_map(|item| [Some(item.run.as_str()), item.stopped_from.as_deref()]).flatten().filter(|run| !run.is_empty())
}

/// Whether the engine knows the run of `hold` to be over.
fn is_over(hold: &Found, live: &BTreeSet<String>) -> bool { hold.run.as_ref().is_some_and(|run| !live.contains(run)) }

impl Exec {
    /// Look now and every minute from here on, off the dispatch loop: a look reads the process table, and stopping a
    /// hold waits for it.
    pub(in crate::workflow_runtime) fn reconcile_holds(&self) -> Reconciling {
        let engine = self.clone();
        Reconciling(tokio::spawn(async move {
            loop {
                let started = tokio::time::Instant::now();
                let looking = engine.clone();
                match tokio::task::spawn_blocking(move || looking.reconcile_holds_now()).await {
                    Ok(Ok(())) => {}
                    Ok(Err(error)) => tracing::warn!(%error, "could not match the native holds to their runs"),
                    Err(error) => tracing::warn!(%error, "matching the native holds to their runs failed"),
                }
                tokio::time::sleep_until(started + EVERY).await;
            }
        }))
    }

    /// One look. Blocking.
    pub(in crate::workflow_runtime) fn reconcile_holds_now(&self) -> Result<()> {
        let Some(holds) = census::holds(&self.root) else { return Ok(()) };
        let live = self.live_hold_runs()?;
        let cpu = self.holds_cpu(&holds);
        let (over, rest): (Vec<_>, Vec<_>) = holds.into_iter().partition(|hold| is_over(hold, &live));
        for hold in rest.iter().filter(|hold| hold.run.is_none()) {
            tracing::warn!(pid = hold.pid, release = %hold.release, socket = %hold.socket.display(),
                "a native hold names no run, so the runner leaves it alone");
        }
        let summary = |left: &[Found]| Summary {
            count: rest.len() + left.len(), cpu_percent: cpu,
            orphans: left.len() + rest.iter().filter(|hold| hold.run.is_none()).count(),
            zombies: rest.iter().chain(left).map(|hold| census::zombies(hold.pid)).sum(),
        };
        // What was found is worth seeing while it is being stopped.
        self.keep_summary(summary(&over));
        if over.is_empty() { return Ok(()); }
        for hold in &over {
            tracing::info!(pid = hold.pid, ticket = hold.item.as_deref().unwrap_or("unknown"), release = %hold.release,
                run = hold.run.as_deref().unwrap_or_default(), "stopping a native hold whose run is over");
        }
        let gone = census::stop(&over);
        let left: Vec<_> = over.into_iter().zip(gone).filter(|(_, gone)| !gone).map(|(hold, _)| hold).collect();
        for hold in &left {
            tracing::warn!(pid = hold.pid, ticket = hold.item.as_deref().unwrap_or("unknown"), release = %hold.release,
                "a native hold whose run is over could not be stopped; the runner tries again in a minute");
        }
        self.keep_summary(summary(&left));
        Ok(())
    }

    /// Every run a hold may still be working for.
    fn live_hold_runs(&self) -> Result<BTreeSet<String>> {
        // This runner's own effects first: one that settles between the two reads is still in the first.
        let at_work: Vec<_> = self.activities.lock().unwrap_or_else(PoisonError::into_inner).keys().cloned().collect();
        let mut live = BTreeSet::new();
        for (workspace, effect) in at_work {
            live.extend(self.store.workflow_dispatch_effects(&workspace, &[effect.as_str()])?.into_iter()
                .filter(|stored| stored.effect.id == effect).map(|stored| stored.effect.run));
        }
        for workspace in self.store.workflow_workspaces()? {
            if let Some(state) = self.store.workflow_state(&workspace)? { live.extend(live_runs(&state).map(str::to_owned)); }
        }
        Ok(live)
    }

    /// What `holds` used since the last look, in percent of one core.
    fn holds_cpu(&self, holds: &[Found]) -> Option<f64> {
        let now = Instant::now();
        let used: Used = holds.iter()
            .filter_map(|hold| Some(((hold.pid, hold.socket.clone()), census::cpu_seconds(hold.pid)?))).collect();
        if used.len() < holds.len() && !cfg!(target_os = "linux") { return None; }
        let (at, before) = self.holds.lock().unwrap_or_else(PoisonError::into_inner).before.replace((now, used.clone()))?;
        let spent: f64 = used.iter().map(|(hold, spent)| (spent - before.get(hold).copied().unwrap_or(0.0)).max(0.0)).sum();
        let percent = 100.0 * spent / now.duration_since(at).as_secs_f64().max(1.0);
        Some((percent * 10.0).round() / 10.0)
    }

    fn keep_summary(&self, summary: Summary) {
        let before = self.holds.lock().unwrap_or_else(PoisonError::into_inner).summary.replace(summary.clone());
        if before.is_some_and(|before| summary.reads_as(&before)) { return; }
        // An open Plan shows this, and reads again only when it hears that the board moved.
        for workspace in self.store.workflow_workspaces().unwrap_or_default() {
            if let Ok(board) = uuid::Uuid::parse_str(&workspace) { crate::engine_stuck::announce_workflow_moved(board); }
        }
    }

    /// `None` before the first look.
    pub(in crate::workflow_runtime) fn holds_summary(&self) -> Option<Summary> {
        self.holds.lock().unwrap_or_else(PoisonError::into_inner).summary.clone()
    }
}

#[cfg(test)]
#[path = "hold_reconcile_tests.rs"]
mod tests;
