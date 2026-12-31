//! A red main is read again until it turns green or a newer push replaces it (ov-1618). A landing's verdict is
//! written once, when its CI wait ends, but CI on that commit can be run again: a later attempt that passes makes
//! main green, and the groups waiting for it go.
use super::*;
use super::super::{BackgroundTask, Runtime};
use farcooler_store::workflow::RedMain;

/// How often a red main is read while a landing group waits on it.
const HELD: Duration = Duration::from_secs(60);
/// And while nothing waits, so the plan doesn't go on calling a green main red.
const IDLE: Duration = Duration::from_secs(10 * 60);

/// A run to close as landed: its item, its commit, and for a run no join marked, its run and pin.
type Landed = (String, String, Option<(String, String)>);

impl Runtime {
    /// The look that's due now, if any: the red mains it finds green. A pumped test runtime is always due.
    pub(in crate::workflow_runtime) fn main_look(&mut self, workspaces: &[String], now_ms: i64)
        -> Result<Option<BackgroundTask<Vec<RedMain>>>>
    {
        let at = tokio::time::Instant::now();
        // This runs on every scan, so reading the verdicts is itself paced.
        if self.continuous && self.next_main_check.is_some_and(|due| at < due) { return Ok(None); }
        self.next_main_check = Some(at + HELD);
        let reds = self.store.workflow_red_mains()?;
        if reds.is_empty() { return Ok(None); }
        let mut held = false;
        for workspace in workspaces {
            held |= self.state_shared(workspace)?.is_some_and(|s| s.items.values().any(|i| i.landing_hold().is_some()));
        }
        if self.continuous && !held && self.last_main_look.is_some_and(|last| at < last + IDLE) { return Ok(None); }
        self.last_main_look = Some(at);
        let mut looks = Vec::new();
        for red in reds {
            match self.main_binding(&red, now_ms) {
                Ok(Some(look)) => looks.push((red, look)),
                Ok(None) => {}
                Err(error) => tracing::warn!(workspace = %red.workspace, group = %red.group, %error, "could not set up another look at a red main"),
            }
        }
        if looks.is_empty() { return Ok(None); }
        Ok(Some(BackgroundTask::new(async move {
            let mut green = Vec::new();
            for (red, (exec, binding)) in looks {
                match exec.main_turned_green(&binding, &red.sha).await {
                    Ok(true) => green.push(red),
                    Ok(false) => {}
                    Err(error) => tracing::warn!(workspace = %red.workspace, group = %red.group, %error, "could not look at a red main again"),
                }
            }
            Ok(green)
        })))
    }

    /// Close each run landed with red CI once a main CI that includes its commits passes (ov-1958). The group
    /// pushed them, so they are on the target; only the store's verdicts are read, so this runs on every scan.
    ///
    /// A run failed at its join before ov-1958 marked it carries no landed commit, only the candidate its join took
    /// from the group (ov-1919, ov-1942). It closes by itself too (ov-1977): once a recorded push of that commit has
    /// a green main verdict since, the remote is read, once per run, and the run closes when the target holds it.
    pub(in crate::workflow_runtime) async fn close_landed_on_green(&mut self, workspaces: &[String], now_ms: i64) -> Result<usize> {
        let mut closed = 0;
        for workspace in workspaces {
            let Some(state) = self.state_shared(workspace)? else { continue };
            let landed: Vec<Landed> = state.items.iter().filter_map(|(id, item)| {
                if let Some(sha) = item.landed_red_ci() { return Some((id.clone(), sha.to_owned(), None)) }
                unmarked_landed(item).map(|sha| (id.clone(), sha.to_owned(), Some((item.run.clone(), item.pin.clone()))))
            }).collect();
            for (item, sha, unmarked) in landed {
                if let Some((run, _)) = &unmarked && self.landed_unread.contains(&(workspace.clone(), item.clone(), run.clone())) { continue }
                match self.store.workflow_green_since(workspace, &sha) {
                    Ok(true) => {}
                    Ok(false) => continue,
                    Err(error) => { tracing::warn!(%workspace, %item, %error, "could not read whether main went green"); continue; }
                }
                if let Some((run, pin)) = &unmarked {
                    match self.landed_check(workspace, &item, run, pin, &sha).await {
                        Ok(None) => {}
                        Ok(Some(why)) => {
                            tracing::info!(%workspace, %item, %why, "a run failed at its join is not on the target; it stays for a person");
                            self.landed_unread.insert((workspace.clone(), item.clone(), run.clone()));
                            continue;
                        }
                        Err(error) => { tracing::warn!(%workspace, %item, %error, "could not read the remote for a run failed at its join"); continue; }
                    }
                }
                match self.internal(workspace, Command::Land { item: item.clone(), commit: sha }, Grant::Controller, now_ms)?.result {
                    Ok(_) => closed += 1,
                    Err(refusal) => tracing::warn!(%workspace, %item, ?refusal, "a run landed with red CI was not closed on a green main"),
                }
            }
        }
        Ok(closed)
    }

    /// The red group's own CI wait, bound as it ran: its configuration names the provider and every workflow
    /// that has to pass. The group itself may have left live state.
    fn main_binding(&self, red: &RedMain, now_ms: i64) -> Result<Option<(Exec, Binding)>> {
        let outbox = self.store.workflow_outbox(&red.workspace)?;
        let Some(stored) = outbox.iter().rev().find(|s| s.effect.item == red.group
            && s.effect.kind == EffectKind::Execute(StageKind::AwaitCi) && s.effect.candidate.as_ref() == Some(&red.sha))
        else { return Ok(None) };
        let Some(generation) = stored.resource_generation else { return Ok(None) };
        let mut exec = self.exec.clone();
        if self.service_mode {
            let bundle = self.store.workflow_bundle(&stored.effect.policy_pin)?.ok_or(Error::Refused("missing item bundle"))?;
            exec.coding = bundle.adapter.map(|farcooler_protocol::workflow_config::AdapterConfiguration::Coding(config)| config);
            exec.base = exec.coding.as_ref().map_or_else(|| "0".repeat(40), |c| c.base.clone());
        }
        exec.launched = Some((now_ms, exec.clock.now()));
        let base = exec.item_base(&red.workspace, &stored.effect)?;
        let iteration = self.state_shared(&red.workspace)?.and_then(|s| s.items.get(&red.group).map(|i| i.iteration)).unwrap_or(1);
        let binding = Binding::new(&red.workspace, &stored.effect, generation, iteration, &base);
        Ok(Some((exec, binding)))
    }
}

impl Exec {
    /// Whether every workflow the CI wait names now passes on `sha`. A look that finds otherwise leaves no
    /// receipt: a main can stay red for days.
    async fn main_turned_green(&self, binding: &Binding, sha: &str) -> Result<bool> {
        let (_hold, cancel) = tokio::sync::watch::channel(false);
        // Receipt names are written once. These sit between the wait's own polls and the walks behind it, and
        // follow the wall clock so a restarted runner doesn't reuse one.
        let wall = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
        let poll = 0x2000_0000 + (wall % 0x2000_0000) as u32;
        // A retry still being scheduled isn't green either way, so there's nothing to follow.
        let observed = self.ci_poll_following(binding, sha, poll, false, &cancel).await;
        let green = matches!(&observed, Ok(Some(o)) if o.status == CiStatus::Passed);
        if !green {
            let stem = format!("{}.poll-{poll}", digest(&binding.effect));
            let also = binding.effect.operation.arguments.get(4).and_then(|text| super::super::coding::also_workflows(text));
            for index in 0..=also.map_or(0, |names| names.len()) {
                let stem = if index == 0 { stem.clone() } else { format!("{stem}.ci-{index}") };
                for suffix in ["provider.json", "output"] {
                    let _ = std::fs::remove_file(self.root.join("receipts").join(format!("{stem}.{suffix}")));
                }
            }
        }
        observed?;
        Ok(green)
    }
}

/// The commit a run failed at its adopting join before ov-1958 holds, with no landed mark: the candidate its join took
/// from its group, which that group pushed if any main verdict for a push of it exists (`workflow_green_since`).
fn unmarked_landed(item: &farcooler_workflow::Item) -> Option<&str> {
    let adopting = item.definition.stages.get(item.stage).is_some_and(|s| matches!(s.kind, StageKind::Join { adopt: true, .. }));
    (item.phase == Phase::Failed && adopting && item.landed.is_none() && item.pending.is_none() && item.group_of.is_none()
        && item.follows.is_none() && !item.definition.is_ticket()).then_some(item.candidate.as_deref()?)
        .filter(|sha| super::coding::sha(sha))
}
