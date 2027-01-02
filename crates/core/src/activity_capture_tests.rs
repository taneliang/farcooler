//! What every capture in `captures/` classifies as (ov-394), by the command
//! its agent runs. A table, so a change to a rule that moves a real screen
//! fails by name. Taken from origin/main's rules before the spinner rule was
//! anchored, and unchanged by it.

use super::*;
use farcooler_protocol::v1::AgentActivity::{Blocked, Idle, Working};

#[test]
fn every_capture_classifies_as_it_was_read() {
    let table: &[(&str, &str, AgentActivity)] = &[
        ("claude-2.1.290-image-and-long-paste-160x45-e.txt", "claude", Idle),
        ("claude-2.1.290-slash-alias-160x45-e.txt", "claude", Idle),
        ("claude-2.1.290-slash-exact-160x45-e.txt", "claude", Idle),
        ("claude-2.1.290-three-lines-160x45-e.txt", "claude", Idle),
        ("claude-2.1.290-working-long-paste-160x45-e.txt", "claude", Working),
        ("claude-2.1.290-working-paste-160x45-e.txt", "claude", Working),
        ("claude-2.1.290-working-queued-160x45-e.txt", "claude", Working),
        ("claude-2.1.290-working-queued-long-paste-120x45-e.txt", "claude", Working),
        ("claude-2.1.292-after-turn-160x45-e.txt", "claude", Idle),
        ("claude-2.1.292-draft-cursor-moved-100x40-e.txt", "claude", Idle),
        ("claude-2.1.292-draft-multiline-100x40-e.txt", "claude", Idle),
        ("claude-2.1.292-draft-one-line-100x40-e.txt", "claude", Idle),
        ("claude-2.1.292-draft-pasted-100x40-e.txt", "claude", Idle),
        ("claude-2.1.292-draft-tall-100x40-e.txt", "claude", Idle),
        ("claude-2.1.292-draft-working-100x40-e.txt", "claude", Working),
        ("claude-2.1.292-draft-working-after-ctrl-u-100x40-e.txt", "claude", Working),
        ("claude-2.1.292-idle-placeholder-160x45-e.txt", "claude", Idle),
        ("claude-2.1.292-working-160x45-e.txt", "claude", Working),
        ("claude-2.1.296-background-agents-draft-120x40-e.txt", "claude", Working),
        ("claude-2.1.296-background-agents-main-idle-120x40-e.txt", "claude", Working),
        ("claude-2.1.296-working-beside-background-agents-120x40-e.txt", "claude", Working),
        ("claude-2.1.296-working-beside-background-agents-40x40-e.txt", "claude", Working),
        ("claude-2.1.301-collapsed-20000-40x45-e.txt", "claude", Idle),
        ("claude-2.1.301-collapsed-200-lines-40x45-e.txt", "claude", Idle),
        ("claude-2.1.301-draft-then-ten-lines-40x24-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-700-40x24-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-700-80x24-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-700-then-typed-40x24-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-cjk-40x45-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-draft-then-700-40x24-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-ten-lines-then-700-40x24-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-three-lines-40x45-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-two-lines-40x45-e.txt", "claude", Idle),
        ("claude-2.1.301-scrolled-working-700-40x24-e.txt", "claude", Working),
        ("claude-2.1.301-whole-500-40x45-e.txt", "claude", Idle),
        ("claude-2.1.309-agents-shells-empty-59x23-e.txt", "claude", Working),
        ("claude-2.1.309-agents-shells-owner-59x23-e.txt", "claude", Working),
        ("claude-2.1.309-shells-empty-59x41-e.txt", "claude", Working),
        ("claude-2.1.309-shells-owner-59x41-e.txt", "claude", Working),
        ("claude-2.1.339-typed-scrolled-80x23-e.txt", "claude", Idle),
        ("claude-2.1.339-typed-scrolled-80x45-e.txt", "claude", Idle),
        ("claude-2.1.339-typed-whole-160x45-e.txt", "claude", Idle),
        // ov-1908: a Bash call running, mid-turn.
        ("claude-2.1.352-working-bash-tool-120x40-e.txt", "claude", Working),
        // ov-391: a dialog, and a question, above a box holding text.
        ("claude-2.1.358-dialog-over-draft-120x40-e.txt", "claude", Blocked),
        ("claude-2.1.358-question-over-draft-120x40-e.txt", "claude", Blocked),
        // ov-2380: a scrolled box under a session's title.
        ("claude-2.1.358-scrolled-103x40-title-below-e.txt", "claude", Idle),
        ("claude-2.1.358-scrolled-103x40-title-both-e.txt", "claude", Idle),
        ("claude-2.1.358-scrolled-103x40-title-e.txt", "claude", Idle),
        ("claude-2.1.358-scrolled-44x30-title-e.txt", "claude", Idle),
        ("claude-after-a-keyboard-yes.txt", "claude", Working),
        ("claude-asking.txt", "claude", Blocked),
        // ov-1777: the box below the dialog reads idle; the runner answers it (engine_auto_mode).
        ("claude-auto-mode-mid-session-2026-12.txt", "claude", Idle),
        ("claude-background-agent-main-idle-40col.txt", "claude", Working),
        ("claude-background-agents-main-idle.txt", "claude", Working),
        ("claude-background-shell-main-idle-80col.txt", "claude", Working),
        ("claude-blocked.txt", "claude", Blocked),
        ("claude-idle-after-background-agents.txt", "claude", Idle),
        ("claude-idle-fresh.txt", "claude", Idle),
        ("claude-idle-nothing-running.txt", "claude", Idle),
        ("claude-idle-transcript-says-esc-to-interrupt.txt", "claude", Idle),
        ("claude-orchestrator-titled-rule-103x65-e.txt", "claude", Working),
        ("claude-permission-hook-waiting.txt", "claude", Blocked),
        ("claude-add-dir-gate-2026-12.txt", "claude", Blocked),
        ("claude-trust-gate-2026-12.txt", "claude", Blocked),
        ("claude-trust-gate-2.1.341.txt", "claude", Blocked),
        ("claude-trust-gate.txt", "claude", Blocked),
        ("claude-working.txt", "claude", Working),
        ("codex-0.153.4-blank-lines-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-idle-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-image-and-long-paste-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-long-paste-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-mention-no-matches-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-mention-popup-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-skill-no-matches-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-slash-init-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-tall-paste-80x24-e.txt", "codex", Idle),
        ("codex-0.153.4-three-lines-160x45-e.txt", "codex", Idle),
        ("codex-0.153.4-working-paste-160x45-e.txt", "codex", Working),
        ("codex-blocked.txt", "codex", Blocked),
        ("codex-idle-after-turn.txt", "codex", Idle),
        ("codex-trust-gate.txt", "codex", Blocked),
        ("codex-working.txt", "codex", Working),
        ("cursor-2026.09.26-after-turn-120x40-e.txt", "cursor-agent", Idle),
        ("cursor-2026.09.26-collapsed-120x40-e.txt", "cursor-agent", Idle),
        ("cursor-2026.09.26-fresh-120x40-e.txt", "cursor-agent", Idle),
        ("cursor-2026.09.26-image-120x40-e.txt", "cursor-agent", Idle),
        ("cursor-2026.09.26-paragraphs-120x40-e.txt", "cursor-agent", Idle),
        ("cursor-2026.09.26-typed-120x40-e.txt", "cursor-agent", Idle),
        ("cursor-2026.09.26-working-120x40-e.txt", "cursor-agent", Working),
        ("cursor-2026.09.26-wrapped-120x40-e.txt", "cursor-agent", Idle),
        ("cursor-2026.10.16-draft-banner-scrolled-120x40-e.txt", "cursor-agent", Idle),
        ("cursor-blocked.txt", "cursor-agent", Blocked),
        ("cursor-idle.txt", "cursor-agent", Idle),
        ("cursor-trust-gate.txt", "cursor-agent", Blocked),
        ("cursor-working.txt", "cursor-agent", Working),
    ];
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/captures");
    let on_disk = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|n| n.ends_with(".txt"))
        .collect::<std::collections::BTreeSet<_>>();
    let listed = table.iter().map(|(n, ..)| n.to_string()).collect::<std::collections::BTreeSet<_>>();
    assert_eq!(on_disk, listed, "a capture is missing from the table, or the table names one that's gone");
    let registry = Registry::built_in();
    for (name, command, want) in table {
        let screen = std::fs::read_to_string(format!("{dir}/{name}")).unwrap();
        assert_eq!(registry.classify(command, &screen), *want, "{name}");
    }
}
