//! The queue of messages between a workspace's orchestrator and its lanes
//! (ov-455).
//!
//! A message is a note on a card and a row in `message_wakes`, written in one
//! transaction, so a crash can't keep one and lose the other. The note is the
//! record: a COMMENT from whoever sent it, or a PROGRESS note from the runner
//! for its own notice, so the card's thread shows the conversation with no
//! screen of its own. The row is the delivery, told by the answer wake's pump
//! under its gate and its rules (`wakes.rs`): claimed before anything is
//! typed, so at most once; marked done with a note saying what happened; and
//! kept across a restart. `to_terminal` names the pane it is for, or is NULL
//! for the workspace's orchestrator, found when it is told, so a restarted
//! orchestrator still gets it.
//!
//! Pane messages require a board that wakes on answers. Explicit direction to a
//! live native engine agent is delivered by its hooks and does not type into a pane.

use rusqlite::params;
use uuid::Uuid;

use farcooler_core::{DomainError, Result};

use crate::error::map_err;
use crate::models::{Actor, NoteKind, TaskNote, uuid_blob};
use crate::store::Store;
use crate::tasks::{insert_note, now_millis};
use crate::wakes::{PendingWake, WakeKind};

/// One new table, so a build from before it reads every table it knows
/// exactly as it did.
pub(crate) fn migration_0043_message_wakes(tx: &rusqlite::Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        r#"
        CREATE TABLE message_wakes (
            note_id BLOB PRIMARY KEY NOT NULL,
            task_id BLOB NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            to_terminal BLOB,
            enqueued_at INTEGER NOT NULL,
            claimed_at INTEGER,
            pasted_at INTEGER,
            done_at INTEGER
        );
        CREATE INDEX message_wakes_pending ON message_wakes (enqueued_at) WHERE done_at IS NULL;
        "#,
    )
}

/// Whether a message that is done reached its agent (ov-2258, `Delivery`): 1 it did, 0 it didn't. NULL for one not
/// done, one nobody can tell of, and one done before this.
pub(crate) fn migration_told(tx: &rusqlite::Transaction) -> rusqlite::Result<()> {
    tx.execute_batch("ALTER TABLE message_wakes ADD COLUMN told INTEGER;")
}

/// The engine's news waits on a card of its own choosing (`orchestrator_news.rs`): it is no notice about that card, so
/// it neither merges with one nor stands for one.
const NOT_NEWS: &str = "json_type(n.extra, '$.message.news') IS NULL";

/// File a message and queue it inside the caller's transaction (`Store::send_message`).
pub(crate) fn queue_in(tx: &rusqlite::Connection, task: Uuid, actor: Actor, body: &str, to: Option<Uuid>,
    extra: &serde_json::Value, require_wake: bool) -> Result<TaskNote> {
    let wakes: Option<bool> = {
        use rusqlite::OptionalExtension;
        tx.query_row(
            "SELECT w.wake_on_answer FROM tasks t JOIN workspaces w ON w.id = t.workspace_id WHERE t.id = ?1",
            params![uuid_blob(task)],
            |r| r.get(0),
        )
        .optional()
        .map_err(map_err)?
    };
    match wakes {
        None => return Err(DomainError::NotFound),
        Some(false) if require_wake => return Err(DomainError::Conflict { what: "typing_off" }),
        Some(_) => {}
    }
    let kind = if actor == Actor::Runner { NoteKind::Progress } else { NoteKind::Comment };
    let note = insert_note(tx, task, kind, actor, body, extra, None)?;
    crate::engine_manual::bind(tx, note.id, task)?;
    tx.execute(
        "INSERT INTO message_wakes (note_id, task_id, to_terminal, enqueued_at) VALUES (?1, ?2, ?3, ?4)",
        params![uuid_blob(note.id), uuid_blob(task), to.map(uuid_blob), now_millis()],
    )
    .map_err(map_err)?;
    Ok(note)
}

impl Store {
    /// File `body` on `task` from `actor` and queue it for `to` (a terminal,
    /// or `None` for the workspace's orchestrator), in one transaction. A
    /// COMMENT, or a PROGRESS note when the runner sends it. Refused as
    /// `typing_off` when the task's board doesn't wake on answers, writing
    /// nothing.
    pub fn send_message(
        &self,
        task: Uuid,
        actor: Actor,
        body: &str,
        to: Option<Uuid>,
        extra: serde_json::Value,
    ) -> Result<TaskNote> {
        self.queue_message(task, actor, body, to, extra, true)
    }

    /// Explicit direction to a live native engine agent bypasses the pane-typing preference.
    /// The caller must hold that exact agent's admission lock so settlement cannot race this write.
    pub fn send_native_message(&self, task: Uuid, actor: Actor, body: &str, to: Uuid, extra: serde_json::Value) -> Result<TaskNote> {
        if actor == Actor::Runner { return Err(DomainError::InvalidArgument { what: "manual_actor" }); }
        self.queue_message(task, actor, body, Some(to), extra, false)
    }

    /// Both routes retain the same transaction and engine-incarnation fence. Only hook delivery
    /// can opt out of the preference granting permission to type into ordinary panes.
    fn queue_message(&self, task: Uuid, actor: Actor, body: &str, to: Option<Uuid>,
        extra: serde_json::Value, require_wake: bool) -> Result<TaskNote> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(map_err)?;
        let note = queue_in(&tx, task, actor, body, to, &extra, require_wake)?;
        tx.commit().map_err(map_err)?;
        Ok(note)
    }

    /// The runner's notice about `task` for its orchestrator (ov-493), never
    /// dropped behind another of its own still waiting: one not yet claimed
    /// is closed, and this one takes its place in line saying both, newest
    /// first. One already being typed is left to finish, and this one waits
    /// after it. Refused as `send_message` is.
    pub fn send_runner_notice(&self, task: Uuid, body: &str, extra: serde_json::Value) -> Result<TaskNote> {
        let waiting: Option<(Vec<u8>, String, i64)> = {
            use rusqlite::OptionalExtension;
            self.conn()
                .query_row(
                    &format!("SELECT m.note_id, n.body, m.enqueued_at FROM message_wakes m JOIN task_notes n ON n.id = m.note_id
                      WHERE m.task_id = ?1 AND m.done_at IS NULL AND m.claimed_at IS NULL
                        AND m.to_terminal IS NULL AND n.actor = 'runner' AND {NOT_NEWS} AND {}
                      ORDER BY m.enqueued_at LIMIT 1", crate::engine_manual::visible("m")),
                    params![uuid_blob(task)],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(map_err)?
        };
        // Closed only while still unclaimed, so a notice the pump has begun
        // typing is never lost from under it.
        let closed = match &waiting {
            Some((note, _, _)) => {
                self.conn()
                    .execute(
                        "UPDATE message_wakes SET done_at = ?2 WHERE note_id = ?1 AND claimed_at IS NULL AND done_at IS NULL",
                        params![note, now_millis()],
                    )
                    .map_err(map_err)?
                    == 1
            }
            None => false,
        };
        let Some((_, said, at)) = waiting.filter(|_| closed) else {
            return self.send_message(task, Actor::Runner, body, None, extra);
        };
        let note = self.send_message(task, Actor::Runner, &format!("{body} Before that: {said}"), None, extra)?;
        self.conn()
            .execute("UPDATE message_wakes SET enqueued_at = ?2 WHERE note_id = ?1", params![uuid_blob(note.id), at])
            .map_err(map_err)?;
        Ok(note)
    }

    /// Who the runner said a message is from (ov-494): `extra.message.from`,
    /// which only the daemon writes, from its own records of a member or a
    /// rep. `None` when it said nothing, as for every message before it.
    pub fn message_from(&self, note: Uuid) -> Result<Option<String>> {
        use rusqlite::OptionalExtension;
        let from: Option<Option<String>> = self
            .read()
            .query_row(
                "SELECT json_extract(extra, '$.message.from') FROM task_notes WHERE id = ?1",
                params![uuid_blob(note)],
                |r| r.get(0),
            )
            .optional()
            .map_err(map_err)?;
        Ok(from.flatten().filter(|f| !f.trim().is_empty()))
    }

    /// Whether the runner marked a message as said from inside one of its
    /// panes (ov-620): `extra.message.in_pane`, which only the daemon writes
    /// (`task.note` refuses a caller's own `extra.message`, ov-630).
    /// Such a message may be an agent's, whatever actor it claims.
    pub fn message_in_pane(&self, note: Uuid) -> Result<bool> {
        use rusqlite::OptionalExtension;
        let said: Option<Option<bool>> = self
            .read()
            .query_row(
                "SELECT json_extract(extra, '$.message.in_pane') FROM task_notes WHERE id = ?1",
                params![uuid_blob(note)],
                |r| r.get(0),
            )
            .optional()
            .map_err(map_err)?;
        Ok(said.flatten().unwrap_or(false))
    }

    /// Every message not yet told, oldest first.
    pub fn pending_message_wakes(&self) -> Result<Vec<PendingWake>> {
        self.pending_wakes(WakeKind::Message)
    }

    /// How many messages wait for `to` (`None`: an orchestrator) on
    /// `workspace`'s board, not yet told.
    pub fn messages_waiting(&self, workspace: Uuid, to: Option<Uuid>) -> Result<u32> {
        self.read()
            .query_row(
                &format!("SELECT count(*) FROM message_wakes m JOIN tasks t ON t.id = m.task_id
                  WHERE m.done_at IS NULL AND t.workspace_id = ?1 AND m.to_terminal IS ?2 AND {}", crate::engine_manual::visible("m")),
                params![uuid_blob(workspace), to.map(uuid_blob)],
                |r| r.get(0),
            )
            .map_err(map_err)
    }

    /// How many messages `actor` sent to `to` (`None`: an orchestrator) on
    /// `workspace`'s board since `since` (Unix milliseconds), told or not.
    pub fn messages_sent_since(&self, workspace: Uuid, actor: Actor, to: Option<Uuid>, since: i64) -> Result<u32> {
        self.read()
            .query_row(
                "SELECT count(*) FROM message_wakes m JOIN tasks t ON t.id = m.task_id
                   JOIN task_notes n ON n.id = m.note_id
                  WHERE t.workspace_id = ?1 AND n.actor = ?2 AND m.to_terminal IS ?3 AND m.enqueued_at >= ?4",
                params![uuid_blob(workspace), actor.to_string(), to.map(uuid_blob), since],
                |r| r.get(0),
            )
            .map_err(map_err)
    }

    /// Whether the runner's own notice about `task` waits untold, or anything
    /// `actor` wrote on `task` since `since`: a note, a message, a move. What
    /// a turn-end notice is skipped for (`watch::answer_wake::notices`).
    pub fn reported_since(&self, task: Uuid, actor: Actor, since: i64) -> Result<bool> {
        self.read()
            .query_row(
                &format!("SELECT EXISTS (SELECT 1 FROM task_notes WHERE task_id = ?1 AND actor = ?2 AND at >= ?3)
                     OR EXISTS (SELECT 1 FROM message_wakes m JOIN task_notes n ON n.id = m.note_id
                                 WHERE m.task_id = ?1 AND m.done_at IS NULL AND n.actor = 'runner' AND {NOT_NEWS} AND {})", crate::engine_manual::visible("m")),
                params![uuid_blob(task), actor.to_string(), since],
                |r| r.get(0),
            )
            .map_err(map_err)
    }
}

#[cfg(test)]
#[path = "messages_tests.rs"]
mod tests;
