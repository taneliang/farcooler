//! What the workspaces' chat list keeps (ov-2245): each workspace's
//! orchestrator's last words, and how far each person has read them.
//!
//! The words are kept so a restarted runner still shows them: a session log is
//! followed from its end, so nothing replays them. They are one redacted line
//! and are never logged.
//!
//! Read state is per person, as a board's is (`board_reads::Reader`): the
//! owner's in one table, each member's in another, merged by max.

use std::collections::HashMap;

use rusqlite::{OptionalExtension, Transaction, params, params_from_iter};
use uuid::Uuid;

use farcooler_core::Result;

use crate::board_reads::{FIRST_LOOK_MS, Reader};
use crate::error::map_err;
use crate::models::{get_uuid, uuid_blob};
use crate::store::Store;

pub(crate) fn migration(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        r#"
        CREATE TABLE workspace_chat_words (
            workspace_id BLOB PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
            line TEXT NOT NULL,
            at_ms INTEGER NOT NULL
        );
        CREATE TABLE workspace_chat_reads (
            workspace_id BLOB PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
            read_ms INTEGER NOT NULL
        );
        CREATE TABLE member_workspace_chat_reads (
            workspace_id BLOB NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            handle TEXT NOT NULL REFERENCES members(handle) ON DELETE CASCADE,
            read_ms INTEGER NOT NULL,
            PRIMARY KEY (workspace_id, handle)
        );
        "#,
    )
}

fn table(reader: Reader) -> &'static str {
    match reader {
        Reader::Owner => "workspace_chat_reads",
        Reader::Member(_) => "member_workspace_chat_reads",
    }
}

impl Store {
    /// Keep `line` as `workspace`'s last words, said now. `false` when they
    /// are the ones already kept, whose time stands. Each new line's time is
    /// after the last one's, so a mark on the old never covers the new.
    pub fn note_chat_words(&self, workspace: Uuid, line: &str, now_ms: i64) -> Result<bool> {
        if line.is_empty() || self.chat_words(workspace)?.is_some_and(|(held, _)| held == line) {
            return Ok(false);
        }
        let changed = self
            .conn()
            .execute(
                "INSERT INTO workspace_chat_words (workspace_id, line, at_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT(workspace_id) DO UPDATE SET line = excluded.line, at_ms = MAX(excluded.at_ms, at_ms + 1)
                   WHERE line != excluded.line",
                params![uuid_blob(workspace), line, now_ms],
            )
            .map_err(map_err)?;
        Ok(changed > 0)
    }

    /// `workspace`'s last words and when they were first heard.
    pub fn chat_words(&self, workspace: Uuid) -> Result<Option<(String, i64)>> {
        self.read()
            .query_row(
                "SELECT line, at_ms FROM workspace_chat_words WHERE workspace_id = ?1",
                params![uuid_blob(workspace)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(map_err)
    }

    /// How far `reader` has read each of `workspaces`' words. A first look is
    /// written, a day back, as a board's is, so it doesn't move with each read:
    /// every missing one in one transaction, so a first read of many is one
    /// write to disk, and a later read is none.
    pub fn chat_reads(&self, reader: Reader, workspaces: &[Uuid], now_ms: i64) -> Result<HashMap<Uuid, i64>> {
        let mut found = self.chat_reads_held(reader)?;
        let missing: Vec<Uuid> = workspaces.iter().copied().filter(|w| !found.contains_key(w)).collect();
        if missing.is_empty() {
            return Ok(found);
        }
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(map_err)?;
        let first = now_ms.saturating_sub(FIRST_LOOK_MS);
        for workspace in missing {
            let w = uuid_blob(workspace);
            tx.execute(
                &format!(
                    "INSERT OR IGNORE INTO {} (workspace_id, read_ms{}) VALUES (?1, ?2{})",
                    table(reader),
                    reader.handle_column(),
                    reader.handle_value(3),
                ),
                params_from_iter(reader.bind(vec![&w, &first])),
            )
            .map_err(map_err)?;
            found.insert(workspace, first);
        }
        tx.commit().map_err(map_err)?;
        Ok(found)
    }

    fn chat_reads_held(&self, reader: Reader) -> Result<HashMap<Uuid, i64>> {
        let filter = match reader {
            Reader::Owner => String::new(),
            Reader::Member(_) => " WHERE handle = ?1".to_string(),
        };
        let conn = self.read();
        let mut stmt = conn.prepare(&format!("SELECT workspace_id, read_ms FROM {}{filter}", table(reader))).map_err(map_err)?;
        let rows = stmt.query_map(params_from_iter(reader.bind(Vec::new())), |r| Ok((get_uuid(r, 0)?, r.get(1)?))).map_err(map_err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(map_err)
    }

    /// Raise how far `reader` has read `workspace`, to `at_ms` but never past
    /// the later of `now_ms` and the kept words' time: words dated by a clock
    /// since set back can still be marked read. `false` when they had read
    /// that far already.
    pub fn mark_chat_read(&self, reader: Reader, workspace: Uuid, at_ms: i64, now_ms: i64) -> Result<bool> {
        let latest = self.chat_words(workspace)?.map_or(now_ms, |(_, said)| said.max(now_ms));
        let (w, at) = (uuid_blob(workspace), at_ms.min(latest));
        self.chat_reads(reader, &[workspace], now_ms)?;
        let changed = self
            .conn()
            .execute(
                &format!("UPDATE {} SET read_ms = ?2 WHERE workspace_id = ?1 AND read_ms < ?2{}", table(reader), reader.and_handle(3, "")),
                params_from_iter(reader.bind(vec![&w, &at])),
            )
            .map_err(map_err)?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_workspace(store: &Store) -> Uuid {
        let repo = store.register_repository_for_test("r");
        store.ensure_main_workspace(repo).unwrap().id
    }

    fn read_of(store: &Store, reader: Reader, ws: Uuid, now: i64) -> i64 {
        store.chat_reads(reader, &[ws], now).unwrap()[&ws]
    }

    #[test]
    fn a_time_moves_only_with_new_words_and_always_forward() {
        let store = Store::open_in_memory().unwrap();
        let ws = a_workspace(&store);
        assert_eq!(store.chat_words(ws).unwrap(), None);
        assert!(!store.note_chat_words(ws, "", 10).unwrap());
        assert!(store.note_chat_words(ws, "one", 10).unwrap());
        assert!(!store.note_chat_words(ws, "one", 20).unwrap());
        assert_eq!(store.chat_words(ws).unwrap(), Some(("one".into(), 10)));
        // A clock set back still dates the new words after the old.
        assert!(store.note_chat_words(ws, "two", 5).unwrap());
        assert_eq!(store.chat_words(ws).unwrap(), Some(("two".into(), 11)));
    }

    #[test]
    fn a_read_mark_is_a_persons_own_merged_by_max_and_never_ahead_of_the_runner() {
        let store = Store::open_in_memory().unwrap();
        let ws = a_workspace(&store);
        store.set_member("bob", "Bob", &[]).unwrap();
        let bob = Reader::Member("bob");
        let now = 10 * FIRST_LOOK_MS;
        assert_eq!(read_of(&store, Reader::Owner, ws, now), now - FIRST_LOOK_MS);
        // The first look stands.
        assert_eq!(read_of(&store, Reader::Owner, ws, now + 5), now - FIRST_LOOK_MS);
        assert!(store.mark_chat_read(Reader::Owner, ws, now + 1_000, now).unwrap());
        assert_eq!(read_of(&store, Reader::Owner, ws, now), now, "clamped");
        assert!(!store.mark_chat_read(Reader::Owner, ws, now - 1, now).unwrap(), "never back");
        assert_eq!(read_of(&store, bob, ws, now), now - FIRST_LOOK_MS, "Bob's own");
        assert!(store.mark_chat_read(bob, ws, now - 1, now).unwrap());
        // A handle used again starts fresh, and a deleted workspace leaves nothing.
        store.remove_member("bob").unwrap();
        store.set_member("bob", "Bob", &[]).unwrap();
        assert_eq!(read_of(&store, bob, ws, now), now - FIRST_LOOK_MS);
    }

    #[test]
    fn words_dated_by_a_clock_since_set_back_can_still_be_marked_read() {
        let store = Store::open_in_memory().unwrap();
        let ws = a_workspace(&store);
        let now = 10 * FIRST_LOOK_MS;
        let ahead = now + 8 * 60 * 60 * 1000;
        assert!(store.note_chat_words(ws, "one", ahead).unwrap());
        assert!(store.mark_chat_read(Reader::Owner, ws, ahead, now).unwrap());
        assert_eq!(read_of(&store, Reader::Owner, ws, now), ahead);
        // The next line is dated after it, unread until it too is marked.
        assert!(store.note_chat_words(ws, "two", now + 1).unwrap());
        let (_, said) = store.chat_words(ws).unwrap().unwrap();
        assert!(said > read_of(&store, Reader::Owner, ws, now));
        assert!(store.mark_chat_read(Reader::Owner, ws, said + 1_000, now + 2).unwrap());
        assert_eq!(read_of(&store, Reader::Owner, ws, now), said, "never past the words");
    }
}
