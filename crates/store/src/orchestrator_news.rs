//! What a workspace's orchestrator has been told of its engine (ov-2258), in `meta`, so a restart neither loses a
//! piece of news nor tells it twice. The telling itself is a message like any other (`messages.rs`), on a card and in
//! `message_wakes`; `extra.message.news` marks it as this one's. The book and the message are written together.
//!
//! One news message waits for a workspace at a time. While nothing has begun typing it, a newer one may take its
//! place, so news that is over by then is never told, and news that came since is told with it.

use std::collections::BTreeMap;

use farcooler_core::{DomainError, Result};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::map_err;
use crate::models::{Actor, TaskNote, get_uuid, uuid_blob};
use crate::store::Store;

/// A workspace's news by key, as its orchestrator has it. Times are Unix milliseconds.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct NewsBook {
    /// What stands and has yet to be told, by when it was first seen.
    pub seen: BTreeMap<String, i64>,
    pub told: BTreeMap<String, Told>,
    /// When each message of the last hour was queued.
    pub sent: Vec<i64>,
    /// The last look, while news of the machine stands untold: nothing else says how the machine was meanwhile.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub looked: Option<i64>,
}

/// News that went out in the message `note`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Told {
    pub note: Uuid,
    /// When it was first found over.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gone: Option<i64>,
}

/// A news message to queue on `task`'s card.
#[derive(Debug, Clone, Copy)]
pub struct NewsMessage<'a> { pub task: Uuid, pub body: &'a str, pub keys: &'a [String] }

fn key(workspace: Uuid) -> String { format!("orchestrator_news:{workspace}") }

fn write_book(conn: &Connection, workspace: Uuid, book: &NewsBook) -> Result<()> {
    let key = key(workspace);
    if *book == NewsBook::default() {
        conn.execute("DELETE FROM meta WHERE key = ?1", [key]).map_err(map_err)?;
        return Ok(());
    }
    let said = serde_json::to_string(book).expect("maps of strings");
    conn.execute("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, said])
        .map_err(map_err)?;
    Ok(())
}

impl Store {
    /// `workspace`'s book: empty when nothing was ever news there, or when the record can't be parsed.
    pub fn news_book(&self, workspace: Uuid) -> Result<NewsBook> {
        let said: Option<String> = self.read().query_row("SELECT value FROM meta WHERE key = ?1", [key(workspace)], |r| r.get(0))
            .optional().map_err(map_err)?;
        Ok(said.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    /// Write `workspace`'s book with no message.
    pub fn keep_news_book(&self, workspace: Uuid, book: &NewsBook) -> Result<()> {
        write_book(&self.conn(), workspace, book)
    }

    /// The news message that waits for `workspace`'s orchestrator, until something begins to type it.
    pub fn waiting_news(&self, workspace: Uuid) -> Result<Option<Uuid>> {
        self.read().query_row(
            "SELECT m.note_id FROM message_wakes m JOIN task_notes n ON n.id = m.note_id
               JOIN tasks t ON t.id = m.task_id
              WHERE m.done_at IS NULL AND m.claimed_at IS NULL AND t.workspace_id = ?1 AND n.actor = 'runner'
                AND json_type(n.extra, '$.message.news') = 'array'
              ORDER BY m.enqueued_at LIMIT 1",
            [uuid_blob(workspace)], |r| get_uuid(r, 0),
        ).optional().map_err(map_err)
    }

    /// Whether the message `note` ended with nobody told (`Delivery::NotTold`), or is gone with its card. One that may
    /// have been told was, as no message is typed twice.
    pub fn news_went_untold(&self, note: Uuid) -> Result<bool> {
        let row: Option<bool> = self.read()
            .query_row("SELECT done_at IS NOT NULL AND told IS 0 FROM message_wakes WHERE note_id = ?1", [uuid_blob(note)], |r| r.get(0))
            .optional().map_err(map_err)?;
        Ok(row.unwrap_or(true))
    }

    /// Queue `message` for `workspace`'s orchestrator and write the book `book` makes of its note, in one transaction.
    /// It takes the place of the waiting message `over`, in line too; with no `message`, `over` is withdrawn. `None`,
    /// writing nothing, when `over` has begun to be typed since. The caller has taken `over` back from wherever the pump
    /// put it. Refused as `send_message` is.
    pub fn put_news(&self, workspace: Uuid, over: Option<Uuid>, message: Option<NewsMessage<'_>>,
        book: impl FnOnce(Option<Uuid>) -> NewsBook) -> Result<Option<Option<TaskNote>>> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(map_err)?;
        let mut place: Option<i64> = None;
        if let Some(over) = over {
            place = tx.query_row("UPDATE message_wakes SET done_at = ?2, told = 0 WHERE note_id = ?1 AND claimed_at IS NULL AND done_at IS NULL
                RETURNING enqueued_at", params![uuid_blob(over), crate::tasks::now_millis()], |r| r.get(0)).optional().map_err(map_err)?;
            if place.is_none() { return Ok(None); }
        }
        let note = match message {
            Some(NewsMessage { task, body, keys }) => {
                let extra = serde_json::json!({ "message": { "to": "the orchestrator", "news": keys } });
                let note = crate::messages::queue_in(&tx, task, Actor::Runner, body, None, &extra, true)?;
                if let Some(at) = place {
                    tx.execute("UPDATE message_wakes SET enqueued_at = ?2 WHERE note_id = ?1", params![uuid_blob(note.id), at]).map_err(map_err)?;
                }
                Some(note)
            }
            None => None,
        };
        write_book(&tx, workspace, &book(note.as_ref().map(|n| n.id)))?;
        tx.commit().map_err(map_err)?;
        Ok(Some(note))
    }

    /// Whether `workspace` lets the runner type to its orchestrator.
    pub fn wakes_orchestrator(&self, workspace: Uuid) -> Result<bool> {
        match self.get_workspace(workspace) {
            Ok(workspace) => Ok(workspace.wake_on_answer),
            Err(DomainError::NotFound) => Ok(false),
            Err(error) => Err(error),
        }
    }
}
