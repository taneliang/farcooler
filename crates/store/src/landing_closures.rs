//! Closing a Red or Stalled landing record (ov-1891).
//!
//! A landing that failed stays Red or Stalled for good: nothing moves a
//! stored one, and an engine group keeps its failed item. Two things end that,
//! both on read, so no landing row, line or workflow state is rewritten:
//!
//! - **It is over by itself**: every ticket it holds is done or cancelled, or
//!   a later landing took them all.
//! - **Someone closed it** (`landing.close`), with a reason. That adds a row
//!   here, which is the closure's event in the landing's history.
//!
//! Either way it reads as Dropped, with the reason saying which. A closure by
//! hand holds only for the failure it saw: a landing that moves again after it
//! shows again.

use std::collections::HashMap;

use rusqlite::{Connection, Transaction, params};
use uuid::Uuid;

use farcooler_core::{DomainError, Result};

use crate::agents::clean;
use crate::error::map_err;
use crate::landing_phase::LandingPhase;
use crate::landings::LandingState;
use crate::models::{Actor, get_uuid, uuid_blob};
use crate::plan_read::LandingView;
use crate::store::Store;
use crate::tasks::now_millis;
use crate::ticket_lines::{LINE_MAX, LineEvent};

pub(crate) const TABLE: &str = "landing_closures";
/// `landing_id` has no foreign key: an engine group's landing has no row of
/// its own. `since` is when the failure it closed began. The engine cutover
/// pins this text (registry 74).
pub(crate) const SCHEMA: &str = "CREATE TABLE landing_closures (
    id BLOB PRIMARY KEY NOT NULL,
    workspace_id BLOB NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    landing_id BLOB NOT NULL,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    reason TEXT NOT NULL,
    since INTEGER NOT NULL
)";

pub(crate) fn migration(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(SCHEMA)
}

/// One closure by hand.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Closure {
    pub id: Uuid,
    pub landing_id: Uuid,
    pub at: i64,
    pub actor: String,
    pub reason: String,
    pub since: i64,
}

const COLS: &str = "id, landing_id, at, actor, reason, since";

fn closures_where(conn: &Connection, column: &str, id: Uuid) -> Result<Vec<Closure>> {
    let mut stmt = conn
        .prepare_cached(&format!("SELECT {COLS} FROM landing_closures WHERE {column} = ?1 ORDER BY at, id"))
        .map_err(map_err)?;
    let rows = stmt
        .query_map(params![uuid_blob(id)], |r| {
            Ok(Closure { id: get_uuid(r, 0)?, landing_id: get_uuid(r, 1)?, at: r.get(2)?, actor: r.get(3)?, reason: r.get(4)?, since: r.get(5)? })
        })
        .map_err(map_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(map_err)
}

/// A landing's closures as timeline entries.
pub(crate) fn events_of(conn: &Connection, landing: Uuid, since_ms: i64) -> Result<Vec<LineEvent>> {
    Ok(closures_where(conn, "landing_id", landing)?
        .into_iter()
        .filter(|c| c.at >= since_ms)
        .map(|c| LineEvent {
            id: c.id, at: c.at, actor: c.actor, theme_id: None, task_id: None, landing_id: Some(c.landing_id),
            kind: "closed".into(), body: format!("Closed: {}", c.reason), extra: serde_json::json!({}),
        })
        .collect())
}

/// Red or Stalled: what a landing can be closed out of.
fn stuck(phase: LandingPhase) -> bool {
    matches!(phase, LandingPhase::CiFailed | LandingPhase::Stalled)
}

/// Read `view` as Dropped when it is Red or Stalled and over: closed by hand,
/// `done` (every ticket done or cancelled), or `superseded`.
pub(crate) fn settle(view: &mut LandingView, closures: &HashMap<Uuid, Closure>, done: bool, superseded: bool) {
    if !stuck(view.phase) {
        return;
    }
    let by_hand = closures.get(&view.landing.id).filter(|c| view.phase_since <= c.since);
    let reason = match by_hand {
        Some(c) => format!("Closed by {}: {}", c.actor, c.reason),
        None if done => "Closed: every ticket on it is done or cancelled.".into(),
        None if superseded => "Closed: a later landing took its tickets.".into(),
        None => return,
    };
    view.phase = LandingPhase::Dropped;
    view.landing.state = LandingState::Dropped;
    view.reason = Some(reason);
}

impl Store {
    /// The newest closure of each landing closed on `workspace`.
    pub(crate) fn landing_closures_on(&self, workspace: Uuid) -> Result<HashMap<Uuid, Closure>> {
        Ok(closures_where(&self.conn(), "workspace_id", workspace)?.into_iter().map(|c| (c.landing_id, c)).collect())
    }

    /// A landing's closures, oldest first.
    pub fn landing_closures(&self, landing: Uuid) -> Result<Vec<Closure>> {
        closures_where(&self.conn(), "landing_id", landing)
    }

    /// Close `landing` on `workspace`'s board, which must read Red or Stalled
    /// now. Answers the landing as it reads afterwards.
    pub fn close_landing(&self, workspace: Uuid, landing: Uuid, reason: &str, actor: Actor) -> Result<LandingView> {
        let reason = clean(reason, LINE_MAX, true, "reason")?;
        let mut view = self
            .plan(workspace, i64::MIN)?
            .landings
            .into_iter()
            .chain(self.landing_history(workspace)?.0)
            .find(|v| v.landing.id == landing)
            .ok_or(DomainError::NotFound)?;
        if !stuck(view.phase) {
            return Err(DomainError::InvalidArgument { what: "landing_not_stuck" });
        }
        self.conn()
            .execute(
                "INSERT INTO landing_closures (id, workspace_id, landing_id, at, actor, reason, since)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![uuid_blob(Uuid::now_v7()), uuid_blob(workspace), uuid_blob(landing), now_millis(), actor.to_string(), reason, view.phase_since],
            )
            .map_err(map_err)?;
        let closures = self.landing_closures_on(workspace)?;
        settle(&mut view, &closures, false, false);
        Ok(view)
    }
}
