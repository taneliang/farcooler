//! Hooks as provisional rows, which the transcript then confirms.
//!
//! A hook reaches the daemon within milliseconds; the transcript line for the
//! same moment can trail it by a flush. So a hook puts a row up at once,
//! marked provisional, under the id the transcript will later use for it
//! (`turn:<promptId>`, `tool:<tool_use_id>`), and the transcript's record
//! confirms it in place. Prose is the one row with no shared id: a
//! `MessageDisplay` names a message the transcript does not (its `message_id`
//! is a fresh uuid, "not the API msg_ id"), so the transcript confirms the
//! oldest waiting prose whose words its own begin with, and when the turn
//! closes any still waiting is paired off or stands (`settle_prose`).
//!
//! Registered for every claude pane Far Cooler launches: `SessionStart`,
//! `UserPromptSubmit`, `Stop`, `StopFailure`, `MessageDisplay`,
//! `PermissionRequest`, `Notification`, the tool hooks (`PreToolUse`,
//! `PostToolUse`, `PostToolUseFailure`) and the subagent hooks
//! (`SubagentStart`, `SubagentStop`). `Notification` changes no row.
//!
//! Every hook finds its turn by its own `prompt_id`, never by the
//! transcript's current turn: the hook for turn 2 routinely arrives while the
//! transcript is still writing turn 1's last lines.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;

use super::fold::{clip, Projection, PROMPT_CHARS};
use super::record::{Block, Bool, Input, List, Str, ToolInput};
use super::rows::*;

/// What a hook asks of whoever holds this projection, beyond its rows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HookEffect {
    None,
    /// The pane's conversation moved to another session: `/clear` starts a
    /// new one, and a `SessionStart` naming a session this projection is not
    /// is the same news however it came about. The holder starts reading the
    /// new transcript; the rows so far stay.
    Rebind { session_id: String, transcript_path: Option<PathBuf>, source: String },
}

pub(super) fn text<'v>(payload: &'v Value, key: &str) -> Option<&'v str> {
    payload.get(key).and_then(Value::as_str)
}

/// A hook's `tool_input`, read into the same `Input` a transcript block has,
/// so a summary is the same words from either source.
fn input_of(payload: &Value) -> Input<'static> {
    let field = |key: &str| Str(payload.pointer(&format!("/tool_input/{key}")).and_then(Value::as_str).map(|s| s.to_string().into()));
    Input {
        description: field("description"),
        command: field("command"),
        file_path: field("file_path"),
        pattern: field("pattern"),
        path: field("path"),
        subject: field("subject"),
        url: field("url"),
        query: field("query"),
        subagent_type: field("subagent_type"),
        run_in_background: Bool(payload.pointer("/tool_input/run_in_background").and_then(Value::as_bool)),
        // Whole, so a question's row can offer its options before its record
        // is in. Owned: a hook's payload outlives no fold.
        questions: payload
            .pointer("/tool_input/questions")
            .and_then(|q| List::deserialize(q.clone()).ok())
            .unwrap_or_default(),
        plan: field("plan"),
    }
}

impl Projection {
    /// The turn a hook belongs to: its own `prompt_id`'s row, else the newest.
    pub(super) fn hook_turn(&mut self, payload: &Value, now: i64) -> usize {
        if let Some(i) = text(payload, "prompt_id").and_then(|p| self.index.get(&format!("turn:{p}")).copied()) {
            return i;
        }
        if let Some(i) = self.newest_turn {
            return i;
        }
        let id = format!("turn:resumed:{}", self.next_seq());
        self.open_turn(id, TurnOrigin::Other, "", Some(now), true)
    }

    /// Fold one hook firing, received at `now` (ms since the epoch, the
    /// daemon's clock).
    pub fn hook(&mut self, event: &str, payload: &Value, now: i64) -> HookEffect {
        let at = Some(now);
        match event {
            "UserPromptSubmit" => {
                let Some(prompt_id) = text(payload, "prompt_id") else { return HookEffect::None };
                let prompt = text(payload, "prompt").unwrap_or_default();
                let id = format!("turn:{prompt_id}");
                if !self.index.contains_key(&id) {
                    let origin = if self.scheduled.contains(prompt) { TurnOrigin::Scheduled } else { TurnOrigin::Typed };
                    self.open_turn(id, origin, prompt, at, true);
                } else if let Some(&i) = self.index.get(&id) {
                    // The hook carries the prompt as typed, pastes expanded; the
                    // transcript's copy may be the same or shorter.
                    if let Some(turn) = self.turn_mut(i) {
                        // Compare with the prompt as the turn shows it: the
                        // reading cuts a system turn's reminders, and the raw
                        // copy must not bring them back (ov-474).
                        let read = super::harness::reading(turn.origin, prompt, false);
                        if turn.harness.is_none() && read.harness.is_none() && turn.prompt.len() < read.prompt.trim().len() {
                            turn.prompt = clip(&read.prompt, PROMPT_CHARS);
                            self.touch(i);
                        }
                    }
                }
            }
            // A subagent's own stop is its end, not the turn's.
            "Stop" | "StopFailure" if payload.get("agent_id").is_some() => {
                let agent = text(payload, "agent_id").unwrap_or_default();
                let state = if event == "Stop" { SubagentState::Completed } else { SubagentState::Failed };
                match self.agents.get(agent).copied() {
                    Some(i) => self.end_subagent(i, state, at),
                    None => self.stop_orphan(agent),
                }
            }
            "Stop" => {
                let turn = self.hook_turn(payload, now);
                self.end_turn(turn, at, TurnOutcome::Finished);
            }
            "StopFailure" => {
                let turn = self.hook_turn(payload, now);
                let detail = text(payload, "last_assistant_message").or(text(payload, "error")).unwrap_or("The turn failed");
                self.fail_turn(turn, detail, at);
            }
            "MessageDisplay" => self.message_display(payload, now),
            // A question's or a plan's dialog is its `Ask` row already; its
            // request only says the runner holds it (`held.rs`).
            "PermissionRequest" if text(payload, "tool_name").is_some_and(super::held::is_dialog_tool) => {
                self.dialog_request(text(payload, "tool_name").unwrap_or_default(), payload);
            }
            "PermissionRequest" => {
                let turn = self.hook_turn(payload, now);
                self.permission_request(turn, payload, &input_of(payload), now);
            }
            super::held::ASK_ENDED => self.ask_ended(payload),
            // A subagent's own tool calls carry its `agent_id`; they are its
            // row's business, not the main turn's. Its transcript counts
            // them; a `PreToolUse` names what it's doing now, ahead of it.
            "PreToolUse" if payload.get("agent_id").is_some() => self.subagent_acting(payload, now),
            "PreToolUse" | "PostToolUse" | "PostToolUseFailure" if payload.get("agent_id").is_some() => {}
            "SubagentStart" => self.subagent_started(payload),
            "PreToolUse" => {
                let turn = self.hook_turn(payload, now);
                let block = Block {
                    kind: Str(Some("tool_use".into())),
                    id: Str(text(payload, "tool_use_id").map(|s| s.to_string().into())),
                    name: Str(text(payload, "tool_name").map(|s| s.to_string().into())),
                    input: ToolInput::owned(input_of(payload), payload.get("tool_input").map(Value::to_string)),
                    ..Block::default()
                };
                self.tool_use(turn, &block, at, true);
            }
            "PostToolUse" | "PostToolUseFailure" => {
                let Some(id) = text(payload, "tool_use_id") else { return HookEffect::None };
                let Some(&i) = self.index.get(&format!("tool:{id}")) else { return HookEffect::None };
                if let RowKind::Tool(tool) = &mut self.rows[i].kind {
                    if tool.status == ToolStatus::Running {
                        tool.status = if event == "PostToolUse" { ToolStatus::Done } else { ToolStatus::Failed };
                        tool.ended_ms = tool.started_ms.map_or(at, |s| Some(now.max(s)));
                        self.touch(i);
                    }
                }
                self.tool_done(id, at);
            }
            "SubagentStop" => {
                let Some(agent) = text(payload, "agent_id") else { return HookEffect::None };
                match self.agents.get(agent).copied() {
                    Some(i) => {
                        if matches!(&self.rows[i].kind, RowKind::Subagent(s) if s.status == SubagentState::Running || s.presumed) {
                            self.end_subagent(i, SubagentState::Completed, at);
                        }
                    }
                    None => self.stop_orphan(agent),
                }
            }
            "SessionStart" => return self.session_start(payload, now),
            _ => {}
        }
        HookEffect::None
    }

    /// `SubagentStart`: tie its `agent_id` to the `Agent` call's row, when
    /// exactly one running row of its type is still untied. The hook names
    /// no `tool_use_id`, so two of one type launched together wait for their
    /// meta files instead (`join_by_meta`). And folded before the other's
    /// `PreToolUse` (each hook connection is its own task), one row looks
    /// like the only one: so this tie is provisional (`hook_linked`), and the
    /// meta file or the launch result that names the row has the last word.
    fn subagent_started(&mut self, payload: &Value) {
        let Some(agent) = text(payload, "agent_id") else { return };
        if self.agents.contains_key(agent) {
            return;
        }
        let kind = text(payload, "agent_type");
        let mut untied = self.rows.iter().enumerate().filter(|(_, row)| {
            matches!(&row.kind, RowKind::Subagent(s)
                if s.status == SubagentState::Running
                    && s.agent_id.is_none()
                    && kind.is_none_or(|k| s.agent_type == k))
        });
        if let (Some((i, _)), None) = (untied.next(), untied.next()) {
            self.join_agent(agent, i);
            self.hook_linked.insert(agent.to_string());
        }
    }

    /// A subagent's `PreToolUse`: its row's current action, now.
    fn subagent_acting(&mut self, payload: &Value, now: i64) {
        let Some(&i) = text(payload, "agent_id").and_then(|a| self.agents.get(a)) else { return };
        let summary = super::fold::summarize(&input_of(payload));
        let name = text(payload, "tool_name").unwrap_or("Tool");
        if let RowKind::Subagent(sub) = &mut self.rows[i].kind {
            sub.current_action = if summary.is_empty() { name.to_string() } else { format!("{name} {summary}") };
            sub.last_ms = sub.last_ms.max(Some(now));
        }
        self.touch(i);
    }

    /// End every subagent still running as stopped, and say whether one
    /// was (ov-612). For when nothing will end them otherwise: their session
    /// moved on (`/clear`, a resume into another one), or claude exited. A
    /// background agent's end comes as a notification in its own session,
    /// which neither leaves a way to arrive.
    pub fn stop_running_subagents(&mut self, at: Option<i64>) -> bool {
        self.stop_subagents_where(at, |_| true)
    }

    /// End every running subagent launched before `ms` as stopped (ov-623):
    /// a process that started at `ms` launched none of them, so whatever
    /// did is gone. One with no launch time is left as it is.
    pub fn stop_subagents_launched_before(&mut self, ms: i64, at: Option<i64>) -> bool {
        self.stop_subagents_where(at, |s| s.started_ms.is_some_and(|t| t < ms))
    }

    fn stop_subagents_where(&mut self, at: Option<i64>, which: impl Fn(&Subagent) -> bool) -> bool {
        let running: Vec<usize> = self
            .rows
            .iter()
            .enumerate()
            .filter(|(_, row)| matches!(&row.kind, RowKind::Subagent(s) if s.status == SubagentState::Running && which(s)))
            .map(|(i, _)| i)
            .collect();
        for &i in &running {
            self.end_subagent(i, SubagentState::Stopped, at);
            if let RowKind::Subagent(sub) = &mut self.rows[i].kind {
                sub.presumed = true;
            }
        }
        !running.is_empty()
    }

    pub(super) fn session_start(&mut self, payload: &Value, now: i64) -> HookEffect {
        let source = text(payload, "source").unwrap_or("startup");
        let session = text(payload, "session_id");
        let at = Some(now);
        match source {
            "resume" => {
                self.notice(NoticeKind::Resumed, "Conversation resumed".to_string(), at, false);
            }
            "clear" => {
                self.notice(NoticeKind::Cleared, "Conversation cleared".to_string(), at, false);
            }
            "compact" => {
                self.notice(NoticeKind::Compacted, "Context compacted".to_string(), at, true);
            }
            _ => {}
        }
        let moved = match (session, self.session_id.as_deref()) {
            (Some(new), Some(old)) => new != old,
            (Some(_), None) => source == "clear",
            _ => false,
        };
        let Some(session) = session.filter(|_| moved) else { return HookEffect::None };
        self.session_id = Some(session.to_string());
        // The old session's open turn will never be written to again.
        if let Some(turn) = self.turn.take() {
            self.end_turn(turn, at, TurnOutcome::Finished);
        }
        // Nor will a notification end an agent the old session left running
        // (ov-612).
        self.stop_running_subagents(at);
        HookEffect::Rebind {
            session_id: session.to_string(),
            transcript_path: text(payload, "transcript_path").map(PathBuf::from),
            source: source.to_string(),
        }
    }
}
