//! Stops held for an orchestrator (ov-2244). `owed` is the Needs You items the owner has yet to be told of, in
//! `meta`, so a restart doesn't take one that was held back as already told.

use std::collections::BTreeSet;

use farcooler_core::Result;
use rusqlite::{OptionalExtension, params};
use uuid::Uuid;

use crate::error::map_err;
use crate::models::{Actor, NoteKind, uuid_blob};
use crate::store::Store;

const KEY: &str = "owed_stops";

impl Store {
    /// The items held back from the owner and not told since, by Needs You id.
    pub fn owed_stops(&self) -> Result<BTreeSet<String>> {
        let said: Option<String> =
            self.read().query_row("SELECT value FROM meta WHERE key = ?1", [KEY], |r| r.get(0)).optional().map_err(map_err)?;
        // A record that can't be read says nothing is owed.
        Ok(said.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    /// Record `items` as owed.
    pub fn owe_stops(&self, items: &[String]) -> Result<()> {
        self.change_owed_stops(|owed| owed.extend(items.iter().cloned()))
    }

    /// `items` were told, or are over.
    pub fn paid_stops(&self, items: &[String]) -> Result<()> {
        self.change_owed_stops(|owed| owed.retain(|i| !items.contains(i)))
    }

    fn change_owed_stops(&self, change: impl FnOnce(&mut BTreeSet<String>)) -> Result<()> {
        // Read and written under the writer's lock, so two changes can't lose one.
        let conn = self.conn();
        let said: Option<String> =
            conn.query_row("SELECT value FROM meta WHERE key = ?1", [KEY], |r| r.get(0)).optional().map_err(map_err)?;
        let before: BTreeSet<String> = said.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        let mut owed = before.clone();
        change(&mut owed);
        if owed == before {
            return Ok(());
        }
        let said = serde_json::to_string(&owed).expect("a set of strings");
        conn.execute("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![KEY, said])
            .map(drop)
            .map_err(map_err)
    }

    /// The cards of `workspace` the orchestrator asked a named decider about since `since_ms`, in words (or under a
    /// title) that name `name`.
    pub fn orchestrator_asks_naming(&self, workspace: Uuid, since_ms: i64, name: &str) -> Result<Vec<Uuid>> {
        let conn = self.read();
        let mut statement = conn
            .prepare_cached(
                "SELECT DISTINCT t.id FROM task_notes n JOIN tasks t ON t.id = n.task_id
                  WHERE t.workspace_id = ?1 AND n.kind = ?2 AND n.actor = ?3 AND n.at >= ?4
                    AND json_extract(n.extra, '$.decider') IS NOT NULL AND (instr(n.body, ?5) > 0 OR instr(t.title, ?5) > 0)",
            )
            .map_err(map_err)?;
        let args = params![uuid_blob(workspace), NoteKind::Question.as_str(), Actor::Manager.to_string(), since_ms, name];
        let rows = statement.query_map(args, |r| r.get::<_, Vec<u8>>(0)).map_err(map_err)?;
        let ids = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)?;
        Ok(ids.iter().filter_map(|b| Uuid::from_slice(b).ok()).collect())
    }
}
