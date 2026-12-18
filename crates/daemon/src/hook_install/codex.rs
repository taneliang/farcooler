//! Codex's registrations, and the events claude shares with it
//! (ov-1995: split out of `hook_install` by agent kind).

use std::path::Path;

use serde_json::json;

use super::merge;

/// The events claude and codex are both registered against, and whether
/// each is a gate a person's decision has to come back through.
///
/// claude and codex spell every one of these identically, so one table
/// drives both `claude_settings` and `merge_codex`.
///
/// **Only what something consumes.** `assemble.rs`'s assembler reads
/// `UserPromptSubmit` and `Stop`. `hook_ingress::announced_terminal` binds a
/// pane from ANY event's `Facts`, not from `SessionStart` by name, but that
/// early hook still lets a pane bind before its first prompt rather than
/// waiting for one. The tool hooks are claude's alone, with consumers of
/// their own (`CLAUDE_ONLY_EVENTS`). See fix round 1 in
/// `.superpowers/sdd/2026-09-07-live-agent-sessions/task-9-report.md`.
///
/// No gate is shared. Claude's `PermissionRequest` is claude's alone
/// (`CLAUDE_ONLY_EVENTS`). Codex fires an event of the same name, but what it
/// reads from a hook's output is unmeasured, and a gate costs the agent the
/// hook's 400 ms first contact on every prompt. So until codex's shape is
/// measured it gets no gate.
pub(super) const CLAUDE_CODEX_EVENTS: &[(&str, bool)] = &[
    ("SessionStart", false),
    ("UserPromptSubmit", false),
    ("Stop", false),
];

/// Merge our registrations into `existing`, a `.codex/hooks.json` this
/// machine's other tooling may already have entries in. Every event we
/// don't touch, and every entry under an event we do touch that is not
/// exactly ours (`entry_is_ours`), survives unchanged.
pub fn merge_codex(existing: &str, socket: &Path) -> String {
    merge(existing, socket, "codex", CLAUDE_CODEX_EVENTS, true, |command| {
        json!({ "hooks": [ { "type": "command", "command": command } ] })
    })
}
