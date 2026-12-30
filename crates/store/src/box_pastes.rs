//! What the runner knows of an agent's box across a restart (ov-2235):
//! - `box_pastes`: text the runner pasted and hasn't seen sent, written
//!   before the paste, so a leftover is known for the runner's own whatever
//!   ended the send;
//! - `put_aside`: a person's words that weren't sent, kept to be shown:
//!   taken out of the box at their word, so another message could go, or a
//!   message of theirs the runner gave up on;
//! - `box_blocks`: a box that held something when a message was refused for
//!   it, and since when.
//!
//! A paste is the daemon's own JSON (`answer_wake::leftover`), never read
//! into here. A pane's rows go with it by cascade.

use rusqlite::params;
use uuid::Uuid;

use farcooler_core::Result;

use crate::error::map_err;
use crate::models::{get_uuid, uuid_blob};
use crate::store::Store;
use crate::tasks::now_millis;

pub(crate) fn migration(tx: &rusqlite::Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        r#"
        CREATE TABLE box_pastes (
            id BLOB PRIMARY KEY,
            terminal_id BLOB NOT NULL REFERENCES terminals(id) ON DELETE CASCADE,
            note_id BLOB,
            paste TEXT NOT NULL,
            kept_at INTEGER NOT NULL
        );
        CREATE TABLE put_aside (
            id BLOB PRIMARY KEY,
            terminal_id BLOB NOT NULL REFERENCES terminals(id) ON DELETE CASCADE,
            text TEXT NOT NULL,
            at INTEGER NOT NULL
        );
        CREATE TABLE box_blocks (
            terminal_id BLOB PRIMARY KEY REFERENCES terminals(id) ON DELETE CASCADE,
            since INTEGER NOT NULL,
            refused_at INTEGER NOT NULL
        );
        "#,
    )
}

/// Text the runner pasted into `terminal`'s box and hasn't seen sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoxPaste {
    pub id: Uuid,
    pub terminal: Uuid,
    /// The answer or message it is, when it came from the queue.
    pub note: Option<Uuid>,
    pub paste: String,
    /// Unix milliseconds.
    pub kept_at: i64,
}

/// A person's words put aside from `terminal`'s box.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PutAside {
    pub id: Uuid,
    pub terminal: Uuid,
    pub text: String,
    /// Unix milliseconds.
    pub at: i64,
}

impl Store {
    pub fn keep_box_paste(&self, id: Uuid, terminal: Uuid, note: Option<Uuid>, paste: &str) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO box_pastes (id, terminal_id, note_id, paste, kept_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET paste = excluded.paste",
                params![uuid_blob(id), uuid_blob(terminal), note.map(uuid_blob), paste, now_millis()],
            )
            .map(|_| ())
            .map_err(map_err)
    }

    /// Every paste kept, newest first.
    pub fn box_pastes(&self) -> Result<Vec<BoxPaste>> {
        let conn = self.read();
        let mut stmt = conn.prepare("SELECT id, terminal_id, note_id, paste, kept_at FROM box_pastes ORDER BY kept_at DESC, rowid DESC").map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| {
                let note = r.get::<_, Option<Vec<u8>>>(2)?.and_then(|b| Uuid::from_slice(&b).ok());
                Ok(BoxPaste { id: get_uuid(r, 0)?, terminal: get_uuid(r, 1)?, note, paste: r.get(3)?, kept_at: r.get(4)? })
            })
            .map_err(map_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(map_err)?;
        Ok(rows)
    }

    pub fn drop_box_paste(&self, id: Uuid) -> Result<()> {
        self.conn().execute("DELETE FROM box_pastes WHERE id = ?1", params![uuid_blob(id)]).map(|_| ()).map_err(map_err)
    }

    /// Whether the answer or message `note` is still queued: its wake isn't done.
    pub fn wake_unfinished(&self, note: Uuid) -> Result<bool> {
        let tables = crate::wakes::WakeKind::ALL.map(|kind| format!("SELECT 1 FROM {} WHERE note_id = ?1 AND done_at IS NULL", kind.table()));
        self.read().query_row(&format!("SELECT EXISTS ({})", tables.join(" UNION ALL ")), params![uuid_blob(note)], |r| r.get(0)).map_err(map_err)
    }

    pub fn put_aside(&self, aside: &PutAside) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO put_aside (id, terminal_id, text, at) VALUES (?1, ?2, ?3, ?4)",
                params![uuid_blob(aside.id), uuid_blob(aside.terminal), aside.text, aside.at],
            )
            .map(|_| ())
            .map_err(map_err)
    }

    /// `put_aside`, unless `aside`'s pane has the same words put aside
    /// already: the row kept.
    pub fn put_aside_once(&self, aside: PutAside) -> Result<PutAside> {
        let conn = self.conn();
        let (terminal, text) = (uuid_blob(aside.terminal), aside.text.as_str());
        conn.execute(
            "INSERT INTO put_aside (id, terminal_id, text, at)
             SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM put_aside WHERE terminal_id = ?2 AND text = ?3)",
            params![uuid_blob(aside.id), terminal, text, aside.at],
        )
        .map_err(map_err)?;
        let (id, at) = conn
            .query_row("SELECT id, at FROM put_aside WHERE terminal_id = ?1 AND text = ?2 ORDER BY at DESC LIMIT 1", params![terminal, text], |r| {
                Ok((get_uuid(r, 0)?, r.get(1)?))
            })
            .map_err(map_err)?;
        Ok(PutAside { id, at, ..aside })
    }

    /// Words put aside since `since`, oldest first; older ones are deleted.
    pub fn words_put_aside(&self, since: i64) -> Result<Vec<PutAside>> {
        let conn = self.conn();
        conn.execute("DELETE FROM put_aside WHERE at < ?1", params![since]).map_err(map_err)?;
        let mut stmt = conn.prepare("SELECT id, terminal_id, text, at FROM put_aside ORDER BY at, rowid").map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| Ok(PutAside { id: get_uuid(r, 0)?, terminal: get_uuid(r, 1)?, text: r.get(2)?, at: r.get(3)? }))
            .map_err(map_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(map_err)?;
        Ok(rows)
    }

    /// The words `id` were sent, or never left the box.
    pub fn drop_put_aside(&self, id: Uuid) -> Result<()> {
        self.conn().execute("DELETE FROM put_aside WHERE id = ?1", params![uuid_blob(id)]).map(|_| ()).map_err(map_err)
    }

    /// `terminal`'s box has held something since `since`, and refused a
    /// message at `refused`.
    pub fn keep_box_block(&self, terminal: Uuid, since: i64, refused: i64) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO box_blocks (terminal_id, since, refused_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(terminal_id) DO UPDATE SET since = excluded.since, refused_at = excluded.refused_at",
                params![uuid_blob(terminal), since, refused],
            )
            .map(|_| ())
            .map_err(map_err)
    }

    /// Each blocked box: its terminal, since when, and its last refusal.
    pub fn box_blocks(&self) -> Result<Vec<(Uuid, i64, i64)>> {
        let conn = self.read();
        let mut stmt = conn.prepare("SELECT terminal_id, since, refused_at FROM box_blocks").map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| Ok((get_uuid(r, 0)?, r.get(1)?, r.get(2)?)))
            .map_err(map_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(map_err)?;
        Ok(rows)
    }

    pub fn drop_box_block(&self, terminal: Uuid) -> Result<()> {
        self.conn().execute("DELETE FROM box_blocks WHERE terminal_id = ?1", params![uuid_blob(terminal)]).map(|_| ()).map_err(map_err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panes_box_is_kept_until_dropped_or_its_pane_goes() {
        let store = Store::open_in_memory().unwrap();
        let host = Uuid::now_v7();
        let root = store.create_repository_root(host, "/r", 1_000).unwrap();
        let repo = store.create_repository(host, root.id, "name", "/gitdir", "origin").unwrap();
        let ws = store.create_worktree(repo.id, "feature/x", "/r", false).unwrap();
        let pane = store.create_terminal(ws.id, "Agent", "claude", farcooler_protocol::v1::TerminalIntent::Running, 120, 40).unwrap();
        let (first, second, note) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        store.keep_box_paste(first, pane.id, None, "one").unwrap();
        store.keep_box_paste(second, pane.id, Some(note), "two").unwrap();
        store.keep_box_paste(first, pane.id, None, "one, read back").unwrap();
        let kept: Vec<_> = store.box_pastes().unwrap().into_iter().map(|p| (p.id, p.note, p.paste)).collect();
        assert_eq!(kept, [(second, Some(note), "two".to_string()), (first, None, "one, read back".to_string())]);
        assert!(!store.wake_unfinished(note).unwrap());
        store.drop_box_paste(second).unwrap();
        assert_eq!(store.box_pastes().unwrap().len(), 1);

        let old = PutAside { id: Uuid::now_v7(), terminal: pane.id, text: "old".into(), at: 10 };
        let new = PutAside { id: Uuid::now_v7(), terminal: pane.id, text: "line\ntwo".into(), at: 20 };
        store.put_aside(&old).unwrap();
        store.put_aside(&new).unwrap();
        assert_eq!(store.words_put_aside(15).unwrap(), std::slice::from_ref(&new));
        assert_eq!(store.words_put_aside(0).unwrap(), std::slice::from_ref(&new), "the old one is gone");
        assert_eq!(store.put_aside_once(PutAside { id: Uuid::now_v7(), at: 30, ..new.clone() }).unwrap(), new);
        let other = PutAside { id: Uuid::now_v7(), text: "other".into(), ..new.clone() };
        assert_eq!(store.put_aside_once(other.clone()).unwrap(), other);
        assert_eq!(store.words_put_aside(0).unwrap(), [new, other]);

        store.keep_box_block(pane.id, 5, 6).unwrap();
        store.keep_box_block(pane.id, 5, 9).unwrap();
        assert_eq!(store.box_blocks().unwrap(), [(pane.id, 5, 9)]);
        store.delete_terminal(pane.id, pane.resource_version).unwrap();
        assert!(store.box_pastes().unwrap().is_empty() && store.box_blocks().unwrap().is_empty() && store.words_put_aside(0).unwrap().is_empty());
    }
}
