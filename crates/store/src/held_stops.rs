//! Stops held for an orchestrator (ov-2244), in `meta`, so a restart neither loses one nor tells it twice: the
//! Needs You items the owner has yet to be told of, and what the orchestrator has been told.

use std::collections::BTreeSet;

use farcooler_core::Result;
use rusqlite::{OptionalExtension, params};

use crate::error::map_err;
use crate::store::Store;

const OWED: &str = "owed_stops";
const TOLD: &str = "orchestrator_told_stops";

impl Store {
    /// The items held back from the owner and not told since, by Needs You id.
    pub fn owed_stops(&self) -> Result<BTreeSet<String>> {
        let said: Option<String> =
            self.read().query_row("SELECT value FROM meta WHERE key = ?1", [OWED], |r| r.get(0)).optional().map_err(map_err)?;
        // A record that can't be read says nothing is owed.
        Ok(said.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    /// Record `items` as owed.
    pub fn owe_stops(&self, items: &[String]) -> Result<()> {
        self.change_stops(OWED, |owed| owed.extend(items.iter().cloned())).map(drop)
    }

    /// `items` were told, or are over.
    pub fn paid_stops(&self, items: &[String]) -> Result<()> {
        self.change_stops(OWED, |owed| owed.retain(|i| !items.contains(i))).map(drop)
    }

    /// Record that the orchestrator is told of `what`, and answer whether it had not been.
    pub fn tell_orchestrator_once(&self, what: &str) -> Result<bool> {
        self.change_stops(TOLD, |told| { told.insert(what.to_owned()); })
    }

    /// Whether `change` changed the set under `key`.
    fn change_stops(&self, key: &str, change: impl FnOnce(&mut BTreeSet<String>)) -> Result<bool> {
        // Read and written under the writer's lock, so two changes can't lose one.
        let conn = self.conn();
        let said: Option<String> =
            conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0)).optional().map_err(map_err)?;
        let before: BTreeSet<String> = said.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        let mut after = before.clone();
        change(&mut after);
        if after == before {
            return Ok(false);
        }
        let said = serde_json::to_string(&after).expect("a set of strings");
        conn.execute("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, said])
            .map_err(map_err)?;
        Ok(true)
    }
}
