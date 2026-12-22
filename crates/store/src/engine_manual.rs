//! Which wakes and notices the engine may tell. Rows queued before the engine in `message_wakes`, `answer_wakes`
//! and `hold_wakes` stay inert history: only a row whose note is bound here may be inserted, claimed or settled
//! (ov-940, ov-949; `engine_fences` refuses the rest). The three queues keep their own claim and finish steps,
//! which is what tells each wake at most once.
//! Notice eligibility is a floor: outbox rows at or below it are retained history the consumer never rediscovers.
use rusqlite::{Transaction, params};
use uuid::Uuid;
use farcooler_core::{DomainError, Result};
use crate::error::map_err;
use crate::models::{Actor, TaskNote, uuid_blob};
use crate::store::Store;

pub(crate) fn migration(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    // `incarnation` goes again at registry 75 (`engine_fences`), which every file from 67 to 74 has to lose.
    tx.execute_batch("
        CREATE TABLE engine_manual_delivery(note_id BLOB PRIMARY KEY, task_id BLOB NOT NULL, incarnation INTEGER NOT NULL);
        CREATE TRIGGER engine_manual_no_update BEFORE UPDATE ON engine_manual_delivery BEGIN SELECT RAISE(ABORT,'immutable manual delivery binding'); END;
        CREATE TRIGGER engine_manual_no_delete BEFORE DELETE ON engine_manual_delivery BEGIN SELECT RAISE(ABORT,'immutable manual delivery binding'); END;
        CREATE TABLE engine_notice_eligibility(singleton INTEGER PRIMARY KEY CHECK(singleton=1), floor INTEGER NOT NULL, incarnation INTEGER NOT NULL);
        CREATE TRIGGER engine_notice_eligibility_no_update BEFORE UPDATE ON engine_notice_eligibility BEGIN SELECT RAISE(ABORT,'immutable notice eligibility'); END;
        CREATE TRIGGER engine_notice_eligibility_no_delete BEFORE DELETE ON engine_notice_eligibility BEGIN SELECT RAISE(ABORT,'immutable notice eligibility'); END;")
}

/// SQL fragment over a queue aliased `alias`: the wakes the consumer may see, which are those the engine bound.
/// Everything queued before the engine is history.
pub(crate) fn visible(alias: &str) -> String {
    format!("EXISTS(SELECT 1 FROM engine_manual_delivery d WHERE d.note_id={alias}.note_id)")
}

/// Bind `note` to the engine inside the caller's transaction, so the binding and the wake it lets through commit
/// or fail together.
pub(crate) fn bind(tx: &rusqlite::Connection, note: Uuid, task: Uuid) -> Result<()> {
    tx.execute("INSERT INTO engine_manual_delivery(note_id,task_id) VALUES(?1,?2)", params![uuid_blob(note), uuid_blob(task)])
        .map_err(map_err)?;
    Ok(())
}

/// A notice may be prepared or admitted only above the floor the cutover to the engine left.
pub(crate) fn notice_eligible(tx: &rusqlite::Connection, id: &str) -> rusqlite::Result<bool> {
    tx.query_row("SELECT COALESCE((SELECT sequence FROM workflow_notice_outbox WHERE id=?1),0) > COALESCE((SELECT floor FROM engine_notice_eligibility WHERE singleton=1),0)
        AND EXISTS(SELECT 1 FROM workflow_notice_outbox WHERE id=?1)", [id], |r| r.get(0))
}

impl Store {
    /// A person's explicit manual message. The caller (Service) has already
    /// authenticated the actor; an authenticated caller's actor (person, member, manager or
    /// agent) is accepted here, never the runner.
    pub fn send_manual_message(&self, task: Uuid, actor: Actor, body: &str, to: Option<Uuid>, extra: serde_json::Value) -> Result<TaskNote> {
        if actor == Actor::Runner { return Err(DomainError::InvalidArgument { what: "manual_actor" }); }
        self.send_message(task, actor, body, to, extra)
    }
}
