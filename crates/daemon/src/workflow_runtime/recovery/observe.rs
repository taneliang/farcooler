//! Writing what an effect found back into the engine.
use farcooler_workflow::*;
use uuid::Uuid;
#[cfg(test)]
use super::Error;
use super::{Result, Runtime};

impl Runtime {
    pub(in crate::workflow_runtime) fn say_uncertain(&self, workspace: &str, effect: &Effect, item: &farcooler_workflow::Item, finding: &str, now_ms: i64) -> Result<bool> {
        let finding: String = finding.chars().filter(|c| !c.is_control()).take(650).collect();
        let tickets = if effect.members.is_empty() { effect.item.clone() } else {
            effect.members.iter().map(|member| member.item.as_str()).collect::<Vec<_>>().join(", ")
        };
        let tickets: String = tickets.chars().take(250).collect();
        let reason = format!("The runner checked the uncertain step for {tickets}. {finding}");
        if item.failure.as_deref() == Some(&reason) { return Ok(false); }
        // Another look at a remote that's still away finds nothing new: the line that says since when stays (ov-2329).
        if finding.contains(super::coding_landing::CANNOT_BE_READ) && item.failure.as_deref().is_some_and(|said| said.contains(REMOTE_AWAY)) {
            return Ok(false);
        }
        let written = self.observe(workspace, effect, Outcome::UncertainBecause(reason), true, now_ms)?;
        if written { crate::engine_stuck::announce(); }
        Ok(written)
    }

    /// Write what an effect found. The engine may refuse the result (evidence for another policy, a
    /// label the step does not declare, a quarantined resource). That must fail the one item, never
    /// end the service for every workspace: a refused result settles the item as `Uncertain`, which
    /// always fits, and a refusal that cannot even be settled is left for a person. True when something was written.
    pub(in crate::workflow_runtime) fn observe(&self, workspace: &str, effect: &Effect, outcome: Outcome, resolving: bool, now_ms: i64) -> Result<bool> {
        #[cfg(test)]
        if !resolving && self.fail_observe.swap(false, std::sync::atomic::Ordering::SeqCst) { return Err(Error::Refused("injected write failure")); }
        let uncertain = outcome == Outcome::Uncertain;
        let disk_wait = matches!(effect.kind, EffectKind::Execute(StageKind::Build | StageKind::Check)) && matches!(&outcome, Outcome::ResourceHold(_));
        let quarantine = matches!(&outcome, Outcome::SafeFailureBecause(reason)
            if reason.starts_with(crate::engine_stuck::QUARANTINE_PREFIX)
                || reason.starts_with(crate::engine_stuck::FIRST_RUN_PREFIX));
        let limit = matches!(&outcome, Outcome::SafeFailureBecause(reason)
            if crate::provider_limit::parse(reason).is_some());
        match self.write_result(workspace, effect, outcome, resolving, now_ms)? {
            Ok(()) => {
                if disk_wait {
                    crate::engine_stuck::announce_change(Uuid::parse_str(workspace).ok());
                } else if quarantine || limit {
                    crate::engine_stuck::announce();
                }
                Ok(true)
            }
            Err(reason) => {
                tracing::warn!(effect = %effect.id, item = %effect.item, ?reason, "workflow result refused");
                // A refused settlement of an unknown outcome has nothing further to say.
                if resolving || uncertain { return Ok(false); }
                Ok(self.write_result(workspace, effect, Outcome::Uncertain, false, now_ms)?.is_ok())
            }
        }
    }
    /// One result write: its refusal is an answer, not an error. Only a store failure is an error
    /// (losing engine authority among them, which should stop the service).
    fn write_result(&self, workspace: &str, effect: &Effect, outcome: Outcome, resolving: bool, now_ms: i64)
        -> Result<std::result::Result<(), Refusal>>
    {
        let outcome = match &outcome {
            // A launch macOS would block meets the same block until a person clears it, so it spends nothing (ov-1511).
            Outcome::SafeFailureBecause(reason) if reason.starts_with(crate::engine_stuck::QUARANTINE_PREFIX) =>
                Outcome::LaunchRefused(reason.clone()),
            // So does a claude at a first-run prompt, until the owner answers it (ov-1705).
            Outcome::SafeFailureBecause(reason) if reason.starts_with(crate::engine_stuck::FIRST_RUN_PREFIX) =>
                Outcome::LaunchRefused(reason.clone()),
            // A provider at its limit refuses the next launch too: the workflow's fallback, or a failure now (ov-1515).
            Outcome::SafeFailureBecause(reason) if let Some((harness, until)) = crate::provider_limit::parse(reason) => {
                // "1pm" is the first 1pm after it was said. A result recovered later was said when its receipt was written.
                let written = || std::fs::metadata(self.journal_path(effect)).and_then(|m| m.modified()).ok()?
                    .duration_since(std::time::UNIX_EPOCH).ok().and_then(|at| i64::try_from(at.as_millis()).ok());
                let said_ms = if resolving { written().map_or(now_ms, |at| at.min(now_ms)) } else { now_ms };
                Outcome::UsageLimit { harness: harness.into(), reason: reason.clone(), lifts_ms: crate::provider_limit::lifts_at(until, said_ms) }
            }
            // The provider went down under the agent, which says nothing of the work: wait and go on (ov-1686).
            Outcome::SafeFailureBecause(reason) if provider_outage(reason).is_some() => Outcome::ProviderOutage(reason.clone()),
            Outcome::SafeFailure | Outcome::SafeFailureBecause(_) => {
                let journal = self.journal_path(effect);
                match journal.file_name().and_then(|name| name.to_str()).filter(|_| journal.is_file()) {
                    Some(receipt) => Outcome::SafeFailureWithReceipt {
                        reason: match outcome { Outcome::SafeFailureBecause(reason) => Some(reason), _ => None },
                        receipt: receipt.into(),
                    },
                    None => outcome,
                }
            }
            _ => outcome,
        };
        let command = if let EffectKind::Decide { input, .. } = &effect.kind {
            let result = match outcome { Outcome::Hook(result) => result, _ => HookResult::Missing };
            Command::Decide { item: effect.item.clone(), call: input.call.clone(), fence: effect.fence,
                policy_pin: effect.policy_pin.clone(), result }
        } else if resolving {
            Command::Resolve { item: effect.item.clone(), effect: effect.id.clone(), run: effect.run.clone(),
                fence: effect.fence, outcome }
        } else {
            Command::Observe { item: effect.item.clone(), effect: effect.id.clone(), run: effect.run.clone(),
                fence: effect.fence, outcome }
        };
        let grant = if resolving { Grant::Controller } else {
            Grant::Operation { effect: effect.id.clone(), run: effect.run.clone(), fence: effect.fence }
        };
        Ok(self.internal(workspace, command, grant, now_ms)?.result.map(|_| ()))
    }
}
