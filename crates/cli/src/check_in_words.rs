//! Why an hourly check-in isn't being sent, in plain words, and what fixes it
//! (ov-1707). The runner sends words of its own; this is the only place a
//! person reads them as sentences.

use farcooler_protocol::v1 as pb;

pub(super) struct Problem {
    pub why: String,
    pub fix: String,
}

/// Everything between `status` and the next check-in being sent, the
/// scheduler's own trouble first. Empty when nothing is. `workspace` is what
/// the person typed, for the commands a fix names.
pub(super) fn problems(status: &pb::CheckInStatus, workspace: &str) -> Vec<Problem> {
    if !status.configured {
        return Vec::new();
    }
    let workspace = if workspace.contains(char::is_whitespace) { format!("\"{workspace}\"") } else { workspace.to_string() };
    let command = |rest: &str| format!("`farcooler workspace check-in {workspace} {rest}`");
    let enable = command("enable --task <ticket>");
    let disable = command("disable");
    let mut out = Vec::new();
    let mut say = |why: &str, fix: String| out.push(Problem { why: why.to_string(), fix });

    match status.scheduler_blocker.as_str() {
        // A runner too old to say which.
        "" if status.state == "unavailable" && status.reason == "scheduler_unavailable_unclean_or_storage" => say(
            "the runner's check-in scheduler isn't running",
            "update the runner, then run show again".into(),
        ),
        "" => {}
        "starting" => say("the runner's check-in scheduler is still starting", "wait a few seconds, then run show again".into()),
        "stopped" => say(
            "the runner's check-in scheduler stopped",
            "restart the runner: `farcooler daemon stop`, then `farcooler daemon ensure`".into(),
        ),
        "unclean_instance" => say(
            "an earlier run of the runner ended without closing its check-in scheduler",
            format!("turn the check-in on again: {enable}"),
        ),
        "uncertain_attempt" => say(
            "an earlier check-in on this runner may or may not have reached its agent",
            format!(
                "in the workspace that shows it, check what the agent got, then run {disable} and {}",
                command("enable --task <ticket> --acknowledge-uncertain")
            ),
        ),
        "target_hold" => say(
            "stopping or replacing an agent on this runner never finished",
            format!(
                "list it with `farcooler workspace check-in-holds`, clear it with `farcooler workspace check-in-resolve-hold <token>`, then run {enable}"
            ),
        ),
        "cleanup_unknown" => say(
            "the runner can't tell whether closing a terminal finished",
            "no command clears this yet, so this runner can't send check-ins".into(),
        ),
        "enter_unknown" => say(
            "the runner can't tell whether it pressed Enter on an earlier check-in",
            "no command clears this yet, so this runner can't send check-ins".into(),
        ),
        other => say(&format!("the runner's check-in scheduler is blocked ({other})"), "update this command, then run show again".into()),
    }

    let codex_only = "check-ins are only sent to a Codex orchestrator";
    let no_codex = format!("if this workspace no longer uses Codex, turn them off with {disable}");
    match status.reason.as_str() {
        "eligibility_changed" => say(
            "the check-in was suspended because something it was set up with changed: the orchestrator, the report ticket, the workspace lead or wake-on-answer",
            format!("with an open ticket and wake-on-answer on, run {enable}. {codex_only}: {no_codex}"),
        ),
        "authorizer_changed" => say(
            "the check-in was suspended because the device that turned it on changed or lost access",
            format!("from the owner's seat, run {enable}"),
        ),
        "disabled" => say("the check-in was turned off", format!("run {enable}")),
        "target_change_in_progress" => say(
            "an agent in this workspace is being stopped or replaced",
            "run show again. if this stays, look at `farcooler workspace check-in-holds`".into(),
        ),
        // The blocker above already says this one.
        "cleanup_completion_unknown" if status.scheduler_blocker != "cleanup_unknown" => {
            say("a terminal is being closed", "run show again".into())
        }
        _ => {}
    }

    // What became of the last one matters only while the schedule is on.
    if matches!(status.state.as_str(), "enabled" | "unavailable") && status.reason != "disabled" {
        match status.occurrence_reason.as_str() {
            "skipped_agent_gone" => say(
                "the last check-in was skipped because no orchestrator was running",
                format!("start one: `farcooler workspace start-orchestrator {workspace} --harness codex`. {no_codex}"),
            ),
            "skipped_harness_not_codex" => say(
                "the last check-in was skipped because this workspace's orchestrator isn't Codex",
                format!("{codex_only}: start one with `farcooler workspace start-orchestrator {workspace} --harness codex --replace`. {no_codex}"),
            ),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(state: &str, reason: &str, blocker: &str, occurrence_reason: &str) -> pb::CheckInStatus {
        pb::CheckInStatus {
            configured: true,
            state: state.into(),
            reason: reason.into(),
            scheduler_blocker: blocker.into(),
            occurrence_reason: occurrence_reason.into(),
            ..Default::default()
        }
    }

    fn text(status: &pb::CheckInStatus) -> String {
        problems(status, "Main").iter().map(|p| format!("{} | {}\n", p.why, p.fix)).collect()
    }

    #[test]
    fn a_suspended_schedule_on_a_blocked_runner_says_both_and_how_to_fix_them() {
        let said = text(&status("unavailable", "eligibility_changed", "unclean_instance", "skipped_schedule_suspended"));
        assert_eq!(said.lines().count(), 2, "{said}");
        assert!(said.contains("without closing its check-in scheduler"), "{said}");
        assert!(said.contains("was suspended"), "{said}");
        assert!(said.contains("`farcooler workspace check-in Main enable --task <ticket>`"), "{said}");
        assert!(said.contains("turn them off with `farcooler workspace check-in Main disable`"), "{said}");
        assert!(!said.contains("eligibility_changed") && !said.contains("unclean_instance"), "{said}");
    }

    #[test]
    fn every_word_the_runner_sends_has_a_sentence_and_a_fix() {
        for blocker in ["starting", "stopped", "unclean_instance", "uncertain_attempt", "target_hold", "cleanup_unknown", "enter_unknown"] {
            let said = problems(&status("unavailable", "scheduler_unavailable_unclean_or_storage", blocker, ""), "Main");
            assert_eq!(said.len(), 1, "{blocker}");
            assert!(!said[0].why.contains('_') && !said[0].why.contains("blocked (") && !said[0].fix.is_empty(), "{blocker}");
        }
        for reason in ["skipped_agent_gone", "skipped_harness_not_codex"] {
            let said = text(&status("enabled", "", "", reason));
            assert!(said.contains("was skipped") && said.contains("start-orchestrator Main"), "{said}");
        }
    }

    #[test]
    fn a_working_or_unconfigured_check_in_has_nothing_to_say() {
        assert!(problems(&status("enabled", "", "", "awaiting_receipt"), "Main").is_empty());
        assert!(problems(&pb::CheckInStatus::default(), "Main").is_empty());
    }
}
