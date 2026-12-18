//! Claude's registrations: its own events and the settings object it is
//! launched with (ov-1995: split out of `hook_install` by agent kind).

use std::path::Path;

use serde_json::{Value, json};

use super::hook_command;
use super::codex::CLAUDE_CODEX_EVENTS;

/// Claude's alone, fix round 2: `MessageDisplay` is claude's streaming-prose
/// event, the entire subject of `MessageAssembler` (Task 4) and the thing
/// that makes claude the richest of the three agents per the spec's
/// capability table — and round 1's cut, in registering only what
/// `CLAUDE_CODEX_EVENTS` shared, dropped it without anything noticing,
/// because nothing here checked the direction "is every event the
/// assembler CONSUMES actually registered." `every_event_the_assembler_
/// consumes_is_registered_for_that_agent` in this module's tests is that
/// check now, against `farcooler_agent_hooks::assemble::CONSUMED` — a
/// constant that crate itself proves matches `accept`'s match arms, rather
/// than a hand-mirror kept here that could drift the same way again.
///
/// Not folded into `CLAUDE_CODEX_EVENTS`: codex has no streaming-prose hook
/// at all (capability table: "streaming prose: none" for codex), so
/// registering `MessageDisplay` there would install a hook for an event
/// codex never fires — harmless, since an unfired hook simply never runs,
/// but untrue, and it would make `CLAUDE_CODEX_EVENTS`'s claim that claude
/// and codex are "both registered against" every entry in it a small lie.
/// `claude_settings` unions this with `CLAUDE_CODEX_EVENTS`; `merge_codex`
/// deliberately does not.
///
/// `PermissionRequest` is the one gate (ov-14), and it matches
/// `farcooler_agent_hooks::wire::GATES`. Claude runs it while it draws its
/// own dialog. The daemon either says "no decision" at once, or holds the
/// ask while the owner's phone and watch are offered it. Its entry carries
/// `"matcher": "*"` and a `timeout` of `CLAUDE_GATE_TIMEOUT_S`, which is the
/// shape the ov-14 spike measured.
///
/// `PreToolUse` is claude's one fence (ov-360, `wire::FENCES`): registered as
/// waiting, like the gate, with `"matcher": "*"`, because claude waits on it
/// before any permission dialog, and the daemon answers it only once it has
/// marked a tool call in flight, under the lock the mid-turn Enter holds.
/// `PostToolUse` and `PostToolUseFailure` end the mark. Each costs a hook's
/// start and a round trip on every tool call (ov-364's measurements are in
/// its report). The session projector reads all three as tool rows.
///
/// ov-364's four, none gating, each fired once per subagent or turn, not
/// per call. `SubagentStart` joins a subagent's row to its `agent_id` in the
/// projector. `SubagentStop` ends that subagent's calls on the fence and its
/// row. `StopFailure` is the end of a turn that failed, in place of `Stop`:
/// the assembler's failed `TurnEnded`, the fence's turn boundary, a held
/// ask's end, and the projector's failed turn. `Notification` for a
/// permission or an elicitation counts as a gate begun (`hook_ingress::
/// fence::raises_dialog`).
pub(super) const CLAUDE_ONLY_EVENTS: &[(&str, bool)] = &[
    ("MessageDisplay", false),
    ("PermissionRequest", true),
    ("PreToolUse", true),
    ("PostToolUse", false),
    ("PostToolUseFailure", false),
    ("SubagentStart", false),
    ("SubagentStop", false),
    ("Notification", false),
    ("StopFailure", false),
];

/// The hooks claude runs without waiting (`"async": true`), ov-364: a
/// call's end, which only ever clears a mark, so arriving late is safe. Each
/// saved a tool call about one hook's start (ov-364's report). Not a turn's
/// end, which a late arrival could apply to the next turn's calls.
pub(super) const CLAUDE_UNWAITED: &[&str] = &["PostToolUse", "PostToolUseFailure"];

/// What claude's permission hook may take before claude SIGTERMs it, in
/// seconds (measured: spike run 9, 8.004 s for `timeout: 8`).
///
/// It has to sit above everything the hook can legitimately wait: 0.4 s of
/// first contact, the daemon's 60 s hold (`LONGEST_HOLD`) and the hook's 2 s
/// grace past it (`HOLD_GRACE`). Then the daemon's own "no decision" always
/// arrives first, and only a hook that has wedged is killed.
pub(super) const CLAUDE_GATE_TIMEOUT_S: u64 = 70;

/// claude's settings object, for `--settings <file>` in Task 10.
///
/// Never merged with anything: claude never has a user file touched at all,
/// so there is nothing to preserve and every call with the same socket
/// produces the same value. Registers `CLAUDE_CODEX_EVENTS` (shared with
/// codex) union `CLAUDE_ONLY_EVENTS` (claude's alone: prose, the gate, the
/// tool, subagent and failure hooks) — see that constant's doc for why the
/// two are not one table.
pub fn claude_settings(socket: &Path) -> Value {
    let mut hooks = serde_json::Map::new();
    for (event, gating) in CLAUDE_CODEX_EVENTS.iter().chain(CLAUDE_ONLY_EVENTS) {
        let command = hook_command("claude", event, socket, *gating);
        let entry = if *gating {
            // Every tool's ask, and room for a whole hold before claude kills it.
            json!({
                "matcher": "*",
                "hooks": [ { "type": "command", "command": command, "timeout": CLAUDE_GATE_TIMEOUT_S } ]
            })
        } else if CLAUDE_UNWAITED.contains(event) {
            json!({ "hooks": [ { "type": "command", "command": command, "async": true } ] })
        } else {
            json!({ "hooks": [ { "type": "command", "command": command } ] })
        };
        hooks.insert((*event).to_string(), json!([entry]));
    }
    crate::claude_mailbox::arm(&mut hooks, socket);
    json!({ "hooks": Value::Object(hooks) })
}
