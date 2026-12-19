//! Why a step failed, in plain words (ov-1593), and the receipt a reason cites, read by its id. ov-1589's build
//! failed saying only "The operation failed before completing", and the receipt it cited sat in the runner's own
//! folder where no one could open it, so the orchestrator restarted it blind.
use super::{Binding, Error, Exec, Result};
use farcooler_workflow::{EffectKind, StageKind};
use farcooler_agent_core::event::{EndReason, FailureKind};

/// How many of a process's last printed lines a reason quotes, and how many characters of each.
const LAST_LINES: usize = 8;
const LINE_CHARS: usize = 200;

/// `text` with terminal escapes and control characters taken out, at most `max` characters, trimmed.
fn clean(text: &str, max: usize) -> String {
    farcooler_core::activity::strip_ansi(text).chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim().to_owned()
}

/// The last few non-blank lines of `text`, each as a quoted line, in at most `budget` bytes. A line a progress bar
/// redrew with carriage returns keeps only what it showed last. The budget is in bytes because a reason's cap is
/// (`MAX_REWORK_REASON_BYTES`), and a line of a terminal's box-drawing rules is three bytes a character: a reason
/// over the cap is dropped for the bare "failed before completing" (ov-1593). The newest lines are kept; one that
/// alone would not fit is cut on a character boundary.
fn last_lines(text: &str, budget: usize) -> String {
    let text = farcooler_core::activity::strip_ansi(text);
    let lines: Vec<String> = text.lines()
        .filter_map(|line| line.split('\r').map(|part| clean(part, LINE_CHARS)).rfind(|part| !part.is_empty()))
        .collect();
    let mut kept: Vec<String> = Vec::new();
    let mut used = 0;
    for line in lines.iter().rev().take(LAST_LINES) {
        let quoted = format!("| {line}");
        let cost = quoted.len() + usize::from(!kept.is_empty());
        if used + cost <= budget {
            used += cost;
            kept.push(quoted);
            continue;
        }
        if kept.is_empty() {
            let mut end = budget;
            while !quoted.is_char_boundary(end) { end -= 1; }
            kept.push(quoted[..end].to_owned());
        }
        break;
    }
    kept.reverse();
    kept.join("\n")
}

/// A time limit as words: "90-second", "30-minute".
fn span(ms: u64) -> String {
    if ms < 60_000 { format!("{}-second", ms.div_ceil(1000).max(1)) } else { format!("{}-minute", (ms / 1000).div_ceil(60)) }
}

/// What a native turn that ended other than by finishing says of how it ended; `None` for a finished turn. It must
/// never read as a usage limit (`provider_limit::parse`), which has its own path and fallback.
pub(in crate::workflow_runtime) fn turn_end(reason: &EndReason) -> Option<String> {
    let said = match reason {
        EndReason::EndTurn => return None,
        EndReason::Cancelled => "The agent's turn was cancelled before it finished.".to_owned(),
        EndReason::Refusal => "The model refused to carry on, so the agent's turn ended.".to_owned(),
        EndReason::MaxTokens => "The agent's reply reached the model's output limit, so its turn ended.".to_owned(),
        EndReason::Failed { kind, detail } => {
            let what = match kind {
                FailureKind::Auth => "the agent isn't signed in, or its key was refused",
                FailureKind::Quota => "the account is out of credit or over its spending limit",
                FailureKind::RateLimited => "the provider turned its requests away as too many",
                FailureKind::Overloaded => "the provider was overloaded or down",
                FailureKind::Network => "the provider could not be reached",
                FailureKind::Other => "something between the agent and its model failed",
            };
            match clean(detail, 300) {
                detail if detail.is_empty() => format!("The agent's turn failed: {what}."),
                detail => format!("The agent's turn failed: {what} ({detail})."),
            }
        }
    };
    Some(format!("{said} Its work stays in the worktree for the step's next attempt, a retry or a send-back."))
}

impl Exec {
    /// Why a step's process ended unsuccessfully, from its settled exit: its code and the last lines it printed,
    /// or that the step's time limit ended it. A native agent's exit is the engine's word for its turn, not a
    /// process's code, so it quotes the agent's last message where there is one. `None` for a process that was
    /// stopped (a cancel, a person's stop): that is not a failure to explain, and it settles as before.
    pub(in crate::workflow_runtime) fn exit_reason(&self, binding: &Binding, exit: Option<i32>, timed_out: bool) -> Option<String> {
        // The runner stopped it for its build folder's size (ov-1776): that is the reason, however it ended.
        if exit.is_none() && let Some(reason) = self.build_cap_stop(binding) { return Some(reason); }
        let who = if matches!(binding.effect.kind, EffectKind::Execute(StageKind::Build | StageKind::Review(_))) { "agent" } else { "command" };
        let native = self.is_native_agent(binding);
        let said = match exit {
            Some(_) if native => "The agent's turn ended without finishing its work.".to_owned(),
            Some(code) => format!("The {who} exited with code {code}."),
            None if timed_out => match self.bound_command(binding, false, true) {
                Ok(command) => format!("The {who} ran past the step's {} time limit, so it was ended.", span(command.timeout_ms)),
                Err(_) => format!("The {who} ran past the step's time limit, so it was ended."),
            },
            None => return None,
        };
        // What the quote may take: the whole reason must fit the cap, or the reducer drops it.
        let budget = |heading: &str| farcooler_workflow::MAX_REWORK_REASON_BYTES.saturating_sub(said.len() + heading.len() + 3);
        let message = native.then(|| self.native_last_message(binding).ok().flatten()).flatten()
            .map(|message| ("Its last message", last_lines(&message, budget("Its last message"))));
        let printed = || self.bytes(&self.process_log(binding)).ok()
            .map(|log| ("Its last lines", last_lines(&String::from_utf8_lossy(&log), budget("Its last lines"))));
        Some(match message.filter(|(_, lines)| !lines.is_empty()).or_else(printed) {
            Some((heading, lines)) if !lines.is_empty() => format!("{said} {heading}:\n{lines}"),
            _ => said,
        })
    }

    /// A receipt a reason cites, by its id: a step's journal (`wf1:….json`, kept in the runner's own folder,
    /// where a person or orchestrator can't open it) or a stored command's receipt. Only this workspace's are found.
    pub(in crate::workflow_runtime) fn read_receipt(&self, workspace: &str, id: &str) -> Result<serde_json::Value> {
        let missing = || Error::Domain(farcooler_core::DomainError::refused("No receipt by that id in this workspace.".into()));
        if id.is_empty() || id.len() > 200 { return Err(missing()); }
        if let Some(stem) = id.strip_suffix(".json") {
            // A journal's name is its effect's digest; nothing else may name a file.
            let digest = stem.strip_prefix("wf1:").filter(|hex| !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit()));
            if digest.is_none() { return Err(missing()); }
            let bytes = match self.bytes(&self.root.join("receipts").join(id)) {
                Ok(bytes) => bytes,
                Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => return Err(missing()),
                Err(error) => return Err(error),
            };
            let journal: super::adapters::Journal = serde_json::from_slice(&bytes)?;
            if journal.binding.workspace != workspace { return Err(missing()); }
            return Ok(serde_json::json!({ "id": id, "kind": "step", "receipt": serde_json::from_slice::<serde_json::Value>(&bytes)? }));
        }
        let Some((command, receipt)) = self.store.workflow_stored_receipt(workspace, id)? else { return Err(missing()) };
        Ok(serde_json::json!({ "id": id, "kind": "command",
            "command": serde_json::from_str::<serde_json::Value>(&command)?,
            "receipt": serde_json::from_str::<serde_json::Value>(&receipt)? }))
    }
}

#[cfg(test)]
#[path = "failure_reason_tests.rs"]
mod tests;
