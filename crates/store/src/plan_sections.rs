//! What the web's Plan draws, and nothing else of the board (ov-1758): the
//! open tickets in board order with the facts of why each waits, the live
//! initiatives with their counts, and the newest standing rulings.
//!
//! `plan_read` builds the whole plan (lines, cards, landings, CI and spend)
//! for the CLI and the other apps. These are separate queries over the same
//! rows, so a Plan that shows four short lists never pays for the rest.

use std::collections::HashMap;

use farcooler_core::Result;
use rusqlite::{Connection, params};
use uuid::Uuid;

use crate::Store;
use crate::error::map_err;
use crate::models::{TaskStatus, get_status, get_uuid, uuid_blob};
use crate::plan_agents::AgentView;
use crate::plan_read::StatusCounts;
use crate::rulings::{Ruling, rulings_standing};
use crate::tasks::{BOARD_ORDER, BOARD_ORDER_JOIN, now_millis};
use crate::wait_line::STOP_IS_OVER;

/// A ticket that is neither finished nor in the backlog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenTicket {
    pub id: Uuid,
    pub key: String,
    pub title: String,
    pub status: TaskStatus,
    pub status_since: i64,
    /// The keys of the open tickets that block it, in the order they were set.
    pub blocked_by: Vec<String>,
    /// Its newest question's text, while it waits for a decision; else empty.
    pub question: String,
}

/// A live initiative: its words and how far along its tickets are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Initiative {
    pub id: Uuid,
    pub name: String,
    pub outcome: String,
    pub next: String,
    pub owner_ask: String,
    pub paused: bool,
    pub counts: StatusCounts,
    /// The `done` or `cancelled` tickets its Next line names (ov-2028).
    pub closed_next: Vec<String>,
    /// The same, of its story.
    pub closed_story: Vec<String>,
    /// Its place among the themes not dropped, 1 being first: what `move_theme` takes.
    pub place: u32,
}

impl Store {
    /// The board's tickets in To Do, In Progress, In Review and Needs Decision, in board order.
    pub fn open_tickets(&self, workspace: Uuid) -> Result<Vec<OpenTicket>> {
        let conn = self.conn();
        crate::agents::board_exists(&conn, workspace)?;
        let mut blocks = blocked_by(&conn, workspace)?;
        let mut stmt = conn
            .prepare_cached(&format!(
                "SELECT tasks.id, tasks.key, tasks.title, tasks.status, tasks.status_since,
                        CASE WHEN tasks.status = 'needs_decision' THEN COALESCE((
                            SELECT body FROM task_notes n WHERE n.task_id = tasks.id AND n.kind = 'question' AND NOT {STOP_IS_OVER}
                             ORDER BY n.rowid DESC LIMIT 1), '') ELSE '' END
                   FROM tasks {BOARD_ORDER_JOIN}
                  WHERE tasks.workspace_id = ?1 AND tasks.status IN ('needs_decision', 'todo', 'in_progress', 'in_review')
                  ORDER BY {BOARD_ORDER}"
            ))
            .map_err(map_err)?;
        let rows = stmt
            .query_map(params![uuid_blob(workspace)], |r| {
                Ok(OpenTicket {
                    id: get_uuid(r, 0)?,
                    key: r.get(1)?,
                    title: r.get(2)?,
                    status: get_status(r, 3)?,
                    status_since: r.get(4)?,
                    blocked_by: Vec::new(),
                    question: r.get(5)?,
                })
            })
            .map_err(map_err)?;
        rows.map(|row| {
            let mut ticket = row.map_err(map_err)?;
            ticket.blocked_by = blocks.remove(&ticket.id).unwrap_or_default();
            Ok(ticket)
        })
        .collect()
    }

    /// The board's initiatives that aren't done or dropped: the active ones first, each in the owner's order.
    pub fn live_initiatives(&self, workspace: Uuid) -> Result<Vec<Initiative>> {
        let conn = self.conn();
        crate::agents::board_exists(&conn, workspace)?;
        let mut counts: HashMap<Uuid, StatusCounts> = HashMap::new();
        {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT tt.theme_id, t.status FROM board_theme_tasks tt JOIN tasks t ON t.id = tt.task_id
                      WHERE t.workspace_id = ?1",
                )
                .map_err(map_err)?;
            let rows = stmt
                .query_map(params![uuid_blob(workspace)], |r| Ok((get_uuid(r, 0)?, get_status(r, 1)?)))
                .map_err(map_err)?;
            for row in rows {
                let (theme, status) = row.map_err(map_err)?;
                counts.entry(theme).or_default().add(status);
            }
        }
        let mut keys = crate::closed_named::Keys::default();
        {
            let mut stmt = conn.prepare_cached("SELECT key, status FROM tasks WHERE workspace_id = ?1").map_err(map_err)?;
            let rows = stmt
                .query_map(params![uuid_blob(workspace)], |r| Ok((r.get::<_, String>(0)?, get_status(r, 1)?)))
                .map_err(map_err)?;
            for row in rows {
                let (key, status) = row.map_err(map_err)?;
                keys.add(&key, status);
            }
        }
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, name, outcome, next, owner_ask, state = 'paused', story, place FROM (
                     SELECT *, ROW_NUMBER() OVER (ORDER BY ordinal, created_at, id) AS place FROM board_themes
                      WHERE workspace_id = ?1 AND state <> 'dropped')
                  WHERE state IN ('active', 'paused')
                  ORDER BY state = 'paused', ordinal, created_at, id",
            )
            .map_err(map_err)?;
        let rows = stmt
            .query_map(params![uuid_blob(workspace)], |r| {
                let id = get_uuid(r, 0)?;
                let (next, story): (String, String) = (r.get(3)?, r.get(6)?);
                Ok(Initiative {
                    closed_next: keys.closed_in(&[&next]),
                    closed_story: keys.closed_in(&[&story]),
                    id,
                    name: r.get(1)?,
                    place: r.get(7)?,
                    outcome: r.get(2)?,
                    next,
                    owner_ask: r.get(4)?,
                    paused: r.get(5)?,
                    counts: counts.remove(&id).unwrap_or_default(),
                })
            })
            .map_err(map_err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(map_err)
    }

    /// The newest `limit` of the board's standing rulings, and how many stand in all.
    pub fn standing_rulings(&self, workspace: Uuid, limit: usize) -> Result<(Vec<Ruling>, usize)> {
        rulings_standing(&self.conn(), workspace, limit)
    }

    /// The agents at work on the board (`plan_with_agents` without the plan).
    pub fn agents_at_work(&self, workspace: Uuid, live: &dyn Fn(Uuid) -> Option<bool>) -> Result<Vec<AgentView>> {
        Ok(crate::plan_agents::agents_of(&self.conn(), workspace, now_millis(), live)?.agents)
    }
}

/// Each ticket's open blockers on `workspace`, by key. A blocker on another board still blocks.
fn blocked_by(conn: &Connection, workspace: Uuid) -> Result<HashMap<Uuid, Vec<String>>> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT b.task_id, o.key FROM task_blocks b JOIN tasks t ON t.id = b.task_id JOIN tasks o ON o.id = b.blocked_by
              WHERE t.workspace_id = ?1 AND o.status NOT IN ('done', 'cancelled') ORDER BY b.rowid",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map(params![uuid_blob(workspace)], |r| Ok((get_uuid(r, 0)?, r.get::<_, String>(1)?)))
        .map_err(map_err)?;
    let mut out: HashMap<Uuid, Vec<String>> = HashMap::new();
    for row in rows {
        let (task, key) = row.map_err(map_err)?;
        out.entry(task).or_default().push(key);
    }
    Ok(out)
}

#[cfg(test)]
#[path = "plan_sections_tests.rs"]
mod tests;
