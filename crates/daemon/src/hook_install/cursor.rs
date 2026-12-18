//! Cursor's registrations (ov-1995: split out of `hook_install` by agent kind).

use std::path::Path;

use serde_json::json;

use super::merge;

/// Cursor's own vocabulary for the same three moments, camelCase. Its tool
/// gates are `beforeShellExecution` and `beforeMCPExecution`, where claude and
/// codex both say `PreToolUse`. Neither is registered: cursor's output shape
/// for them is unmeasured, and so is what it does with a hook that prints
/// nothing, which is the answer a gate gives far more often than any other.
pub(super) const CURSOR_EVENTS: &[(&str, bool)] = &[
    ("sessionStart", false),
    ("beforeSubmitPrompt", false),
    // Waits for the daemon's word, which may be a message to take as the
    // next turn (`wire::FOLLOWUPS`).
    ("stop", true),
];

/// Merge our registrations into `existing`, a `.cursor/hooks.json`. Cursor's
/// shape is flatter than the other two — no inner `hooks` array — and its
/// event names are its own; both are captured in `CURSOR_EVENTS` and the
/// entry shape below, and nothing else about the file (its `version` key
/// included) is touched.
pub fn merge_cursor(existing: &str, socket: &Path) -> String {
    merge(existing, socket, "cursor", CURSOR_EVENTS, false, |command| json!({ "command": command }))
}
