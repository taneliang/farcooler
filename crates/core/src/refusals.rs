//! Every word a message to an agent can come back with (ov-2235): the one
//! list the runner's refusals, the apps' sentences and the CLI's are held to.
//! The runner's words are its `DomainError::what`, and `CODES` its error
//! codes (`error::word`) where it names nothing more.
//!
//! A word the runner says and this doesn't list fails the runner's test
//! (`answer_wake::refusal_tests`); one listed with no sentence fails
//! `farcooler_client::conversation_words`' and the CLI's.

/// A message, its images and its files.
pub const MESSAGE: &[&str] = &[
    "backslash", "busy", "command", "dialog", "draft", "file", "file_too_large", "files", "files_too_large", "flood", "followup",
    "followup_limit", "handoff", "image", "image_too_large", "images", "images_too_large", "in_pane", "left_at_shell", "no_task",
    "not_an_agent", "not_running", "paste_left", "picker", "process_unreadable", "prompt", "terminal", "text", "too_long", "too_tall",
    "typing", "typing_off", "unconfirmable", "unconfirmed", "unfamiliar", "unproven", "unsupported", "writer_busy", "writer_taken_over",
];

/// Reading the draft in an agent's box, and sending in its place.
/// `too_tall` there is the box's (`too_tall:box` to the apps).
pub const BOX: &[&str] = &["changed", "cursor", "leftover", "partly", "pasted", "sending", "stashed"];

/// Stopping an agent's turn.
pub const STOP: &[&str] = &["idle", "nothing_queued", "settling", "too_soon"];

/// The error codes a message can fail with and no word beside them.
pub const CODES: &[&str] = &[
    "attachment-limit", "auth-required", "capability-unsupported", "client-too-slow", "host-offline", "idempotency-mismatch",
    "invalid-argument", "method-retired", "not-found", "not-yours", "operation-failed", "resource-conflict", "scope-denied",
    "tmux-timed-out", "tmux-unavailable", "unrecognized", "unspecified", "version-incompatible",
];

/// The codes only something other than a message answers with: git,
/// workspaces, files read and dispatch.
pub const CODES_ELSEWHERE: &[&str] = &[
    "base-unresolvable", "branch-exists", "confirmation-required", "diff-too-large", "diff-unsupported", "dirty-worktree",
    "dispatch-unknown", "output-gap", "path-not-allowed", "pr-state-unavailable", "repository-locked", "running-processes",
    "sensitive-root", "workspaces-exist", "worktree-exists",
];

/// What went wrong on the way to the runner: a client's own words.
pub const LINK: &[&str] = &["closed", "no_answer", "protocol", "runner_too_old", "timed_out"];

/// All of them.
pub fn all() -> impl Iterator<Item = &'static str> {
    [MESSAGE, BOX, STOP, CODES, LINK].into_iter().flatten().copied()
}

#[cfg(test)]
mod tests {
    use super::*;
    use farcooler_protocol::v1::ErrorCode;

    #[test]
    fn each_word_is_listed_once() {
        let mut words: Vec<_> = all().chain(CODES_ELSEWHERE.iter().copied()).collect();
        let many = words.len();
        words.sort_unstable();
        words.dedup();
        assert_eq!(words.len(), many);
    }

    /// A new error code is a message's, or said here not to be.
    #[test]
    fn every_error_code_is_placed() {
        for code in (0..500).filter_map(|n| ErrorCode::try_from(n).ok()) {
            let word = crate::error::word(code);
            assert!(CODES.contains(&word) || CODES_ELSEWHERE.contains(&word), "{word}");
        }
    }
}
