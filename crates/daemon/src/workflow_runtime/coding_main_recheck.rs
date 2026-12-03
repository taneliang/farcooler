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
            held |= self.state(workspace)?.is_some_and(|s| s.items.values().any(|i| i.landing_hold().is_some()));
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
        exec.launched = Some((now_ms, std::time::Instant::now()));
        let base = exec.item_base(&red.workspace, &stored.effect)?;
        let iteration = self.state(&red.workspace)?.and_then(|s| s.items.get(&red.group).map(|i| i.iteration)).unwrap_or(1);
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
