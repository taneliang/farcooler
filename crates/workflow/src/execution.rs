//! Read-time execution truth. Scheduling intent alone can never yield Running.
use crate::Phase;
use serde::{Deserialize, Serialize};

/// Only the host observes presence; the pure view requires a claim before considering it.
pub enum Dispatch<'a> {
    Pending,
    Claimed { alive: bool, lost: Option<&'a str> },
    Stalled(&'a str),
    /// The live agent waits on a question on its screen (ov-1580): its words, options and how to answer.
    Question(&'a str),
    Uncertain,
    UncertainBecause(&'a str),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExecutionView {
    pub phase: Phase,
    pub position: Option<usize>,
    pub holders: Vec<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heavy_lock_wait: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landing_check: Option<LandingCheck>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landing_wait: Option<LandingCiWait>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LandingCheck {
    pub label: String,
    pub since_ms: i64,
}

/// A predecessor CI wait reported by older runners.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LandingCiWait {
    pub predecessor: String,
    pub ci_run_ids: Vec<u64>,
    pub since_ms: i64,
}

/// The id of the landing a group draws as (ov-958): stable for the board and the group, so the
/// runner and a client name the same record. A UUID in its hyphenated form.
pub fn group_landing_id(workspace: &str, group: &str) -> String {
    let hex = crate::digest(&("overlay", workspace, group));
    let hex = &hex[4..36];
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

pub fn landing_group_number(id: &str) -> String {
    id.strip_prefix("group-").and_then(|s| s.split('-').next())
        .and_then(|s| s.parse::<u64>().ok()).map_or_else(|| id.to_owned(), |n| n.to_string())
}

impl LandingCiWait {
    pub fn label(&self) -> String {
        let group = landing_group_number(&self.predecessor);
        match self.ci_run_ids.as_slice() {
            [] => format!("Waiting for CI on landing group {group} (run ID pending)"),
            [run] => format!("Waiting for CI run {run} on landing group {group}"),
            runs => {
                let ids = runs.iter().map(u64::to_string).collect::<Vec<_>>().join(", ");
                format!("Waiting for CI runs {ids} on landing group {group}")
            }
        }
    }

    pub fn elapsed_minutes(&self, now_ms: i64) -> i64 {
        now_ms.saturating_sub(self.since_ms).max(0) / 60_000
    }

    pub fn text(&self, now_ms: i64) -> String {
        let minutes = self.elapsed_minutes(now_ms);
        let elapsed = match minutes {
            0 => "less than a minute".into(),
            1 => "1 minute".into(),
            _ => format!("{minutes} minutes"),
        };
        format!("{}. Waited {elapsed}.", self.label())
    }
}

pub fn execution_view(dispatch: Dispatch<'_>, position: Option<usize>, holders: Vec<String>) -> ExecutionView {
    let (phase, position, text) = match (dispatch, position) {
        (Dispatch::Pending, None) => (Phase::WaitingSlot, None,
            "Waiting for the runner to observe the external condition. No execution slot is needed.".into()),
        (Dispatch::Pending, Some(position)) => (Phase::WaitingSlot, Some(position),
            format!("Waiting for a slot. Place in line: {position}. Slots held by: {}.",
                if holders.is_empty() { "none".into() } else { holders.join(", ") })),
        (Dispatch::Claimed { lost: Some(reason), .. }, _) => (Phase::Uncertain, None, reason.into()),
        (Dispatch::Claimed { alive: true, lost: None }, _) => (Phase::Running, None, "The runner is executing this step or verifying its result.".into()),
        (Dispatch::Claimed { alive: false, lost: None }, _) => (Phase::Starting, None, "The effect is claimed and its session is starting.".into()),
        (Dispatch::Stalled(reason), _) => (Phase::Stalled, None, reason.into()),
        (Dispatch::Question(text), _) => (Phase::WaitingQuestion, None, text.into()),
        (Dispatch::UncertainBecause(reason), _) => (Phase::Uncertain, None, reason.into()),
        (Dispatch::Uncertain, _) => (Phase::Uncertain, None, "The effect lost its runtime session without a receipt. Check it before it continues.".into()),
    };
    ExecutionView { phase, position, holders, text, heavy_lock_wait: None, landing_check: None, landing_wait: None }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unclaimed_work_cannot_be_running() {
        let view = execution_view(Dispatch::Pending, Some(3), vec!["w/one".into()]);
        assert_eq!(view.phase, Phase::WaitingSlot);
        assert_eq!(view.position, Some(3));
        assert!(view.text.contains("w/one"));
        let passive = execution_view(Dispatch::Pending, None, vec![]);
        assert_eq!(passive.position, None);
        assert!(!passive.text.contains("Place in line"));
        assert_ne!(passive.phase, Phase::Running);
        assert_eq!(execution_view(Dispatch::Claimed { alive: false, lost: None }, None, vec![]).phase, Phase::Starting);
        assert_eq!(execution_view(Dispatch::Claimed { alive: true, lost: None }, None, vec![]).phase, Phase::Running);
        assert_eq!(execution_view(Dispatch::Question("Tabs or spaces?"), None, vec![]).phase, Phase::WaitingQuestion);
        assert_eq!(execution_view(Dispatch::Claimed { alive: true, lost: Some("The session was lost without a receipt.") }, None, vec![]).phase, Phase::Uncertain);
    }
}
