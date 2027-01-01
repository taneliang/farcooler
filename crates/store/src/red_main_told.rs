//! Which red mains the owner has been told of (ov-2244), in `meta`, so a restart doesn't take one that was held
//! back for an orchestrator as already told.

use std::collections::BTreeMap;

use farcooler_core::Result;
use rusqlite::{OptionalExtension, params};

use crate::error::map_err;
use crate::store::Store;

const KEY: &str = "red_main_told";

impl Store {
    /// Each red target as last recorded, and whether the owner was told of it.
    pub fn red_main_told(&self) -> Result<BTreeMap<String, bool>> {
        let said: Option<String> =
            self.read().query_row("SELECT value FROM meta WHERE key = ?1", [KEY], |r| r.get(0)).optional().map_err(map_err)?;
        // A record that can't be read says nothing is known.
        Ok(said.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    /// Record them, in place of what was there.
    pub fn record_red_main_told(&self, told: &BTreeMap<String, bool>) -> Result<()> {
        let said = serde_json::to_string(told).expect("a map of strings to bools");
        self.conn()
            .execute(
                "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![KEY, said],
            )
            .map(drop)
            .map_err(map_err)
    }
}
