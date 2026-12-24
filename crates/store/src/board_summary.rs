//! A board's rows in summary, and the revision a client follows them by
//! (ov-1763).
//!
//! A board revision is kept in memory, not in the database. Each look at a
//! board reads its rows and compares them with the last look: any row that
//! differs, arrived or left moves the revision. Nothing has to remember to say
//! so, which matters because many paths write a task (a hand, the engine's
//! projection, a pane opened on a card), and a counter each of them must bump
//! is a counter one of them forgets.
//!
//! The cost is that history starts when this process did. Revisions count up
//! from the process's start time in microseconds (Unix milliseconds × 1000), so
//! one from an earlier run is below every board's floor and is answered "too
//! old", never matched against the wrong history. They stay under 2^53, so a
//! browser holds them exactly.

use std::collections::HashMap;

use farcooler_core::Result;
use farcooler_protocol::v1::TerminalIntent;
use rusqlite::{Connection, params};
use uuid::Uuid;

use crate::Store;
use crate::error::map_err;
use crate::models::{TaskStatus, TerminalRole, get_status, get_uuid, uuid_blob};
use crate::tasks::{BOARD_ORDER_JOIN, now_millis, questions_and_answers};
use crate::wait_line::waiting_question;

/// Added to a card nobody has placed, so it ranks after every placed one, in
/// filing order.
const UNPLACED: u64 = 1 << 42;

/// One card as a board row draws it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SummaryRow {
    pub id: Uuid,
    pub key: String,
    pub title: String,
    pub status: TaskStatus,
    pub status_since: i64,
    /// The card's place on its board: ascending, ties broken by `id`. Moves
    /// only when this card is moved, so another card leaving changes nothing.
    pub rank: u64,
    /// The harness working it (`claude`, `codex`, `cursor`): its open
    /// subagent's, else that of a pane opened for it and meant to be running.
    /// Empty when neither.
    pub agent: String,
    pub resource_version: u64,
    /// In Needs Decision, and a person has answered its latest question
    /// (`wait_line::waiting_question`): it waits on whoever asked (ov-2039).
    pub answered: bool,
}

/// What happened on a board after a revision.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardChanges {
    pub revision: u64,
    /// `None` when the revision asked about is not one this run can answer
    /// from: read the board again.
    pub delta: Option<BoardDelta>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BoardDelta {
    /// Rows new or different since, in board order.
    pub changed: Vec<SummaryRow>,
    /// Tasks that were on the board and no longer exist.
    pub removed: Vec<Uuid>,
    /// Tasks that were on the board and are on another one now.
    pub moved_away: Vec<Uuid>,
}

#[derive(Default)]
pub(crate) struct Ledger {
    /// The last revision issued, on any board.
    last: u64,
    boards: HashMap<Uuid, Board>,
}

struct Board {
    /// The revision of the first look: nothing before it can be answered.
    floor: u64,
    revision: u64,
    /// `(total_changes, data_version)` at the last look: unchanged means no
    /// write happened, here or on another connection.
    stamp: (u64, i64, i64),
    rows: HashMap<Uuid, (u64, SummaryRow)>,
    /// Cards that left, with when, and whether they still exist elsewhere.
    gone: HashMap<Uuid, (u64, bool)>,
}

impl Ledger {
    fn next(&mut self) -> u64 {
        let started = u64::try_from(now_millis()).unwrap_or(0).saturating_mul(1000);
        self.last = if self.last == 0 { started.max(1) } else { self.last + 1 };
        self.last
    }
}

fn stamp(conn: &crate::readers::Reading<'_>) -> rusqlite::Result<(u64, i64, i64)> {
    Ok((
        // Both counts are the connection's own, so they say nothing beside another's.
        conn.id(),
        conn.query_row("SELECT total_changes()", [], |r| r.get(0))?,
        conn.query_row("PRAGMA data_version", [], |r| r.get(0))?,
    ))
}

/// Task to harness, from rows of `(task_id, word)` read oldest first, so the
/// newest wins. A preset such as `claude:opus` is its harness; one that runs
/// no known agent is left out.
fn harnesses(conn: &Connection, sql: &str, args: impl rusqlite::Params, into: &mut HashMap<Uuid, String>) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare_cached(sql)?;
    let rows = stmt.query_map(args, |r| Ok((get_uuid(r, 0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (task, word) = row?;
        let harness = word.split_once(':').map_or(word.as_str(), |(harness, _)| harness);
        if matches!(harness, "claude" | "codex" | "cursor") {
            into.insert(task, harness.to_string());
        }
    }
    Ok(())
}

fn read_rows(conn: &Connection, workspace: Uuid) -> rusqlite::Result<Vec<SummaryRow>> {
    let mut agents = HashMap::new();
    harnesses(
        conn,
        "SELECT t.task_id, t.command_preset FROM terminals t JOIN tasks ON tasks.id = t.task_id
          WHERE tasks.workspace_id = ?1 AND t.role = ?2 AND t.intent = ?3 ORDER BY t.rowid",
        params![uuid_blob(workspace), TerminalRole::Agent.as_i64(), TerminalIntent::Running as i32],
        &mut agents,
    )?;
    // Second, so an open subagent wins over a pane.
    harnesses(
        conn,
        "SELECT w.task_id, a.harness FROM ticket_work w JOIN agents a ON a.id = w.agent_id
           JOIN tasks ON tasks.id = w.task_id
          WHERE tasks.workspace_id = ?1 AND a.kind = 'subagent' AND w.ended_at IS NULL
          ORDER BY w.started_at, a.id",
        params![uuid_blob(workspace)],
        &mut agents,
    )?;
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT tasks.id, tasks.key, tasks.title, tasks.status, tasks.status_since,
                tasks.created_at, tasks.resource_version, position
           FROM tasks {BOARD_ORDER_JOIN} WHERE tasks.workspace_id = ?1"
    ))?;
    let rows = stmt.query_map(params![uuid_blob(workspace)], |r| {
        let id = get_uuid(r, 0)?;
        let rank = match r.get::<_, Option<i64>>(7)? {
            Some(position) => position as u64,
            None => UNPLACED + r.get::<_, i64>(5)?.max(0) as u64,
        };
        Ok(SummaryRow {
            id,
            key: r.get(1)?,
            title: r.get(2)?,
            status: get_status(r, 3)?,
            status_since: r.get(4)?,
            rank,
            agent: agents.get(&id).cloned().unwrap_or_default(),
            resource_version: r.get::<_, i64>(6)? as u64,
            answered: false,
        })
    })?;
    let mut rows = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    for row in rows.iter_mut().filter(|row| row.status == TaskStatus::NeedsDecision) {
        row.answered = waiting_question(row.status_since, &questions_and_answers(conn, row.id)?).is_none();
    }
    Ok(rows)
}

impl Store {
    /// Bring the ledger's picture of one board up to date and hand it over.
    ///
    /// The ledger stays locked across the read, so two looks can't apply their
    /// rows out of order. Nothing takes the ledger while holding the
    /// connection.
    fn with_board<T>(&self, workspace: Uuid, read: impl FnOnce(&Board) -> T) -> Result<T> {
        let mut ledger = self.board_ledger.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let conn = self.read();
        let now = stamp(&conn).map_err(map_err)?;
        if ledger.boards.get(&workspace).is_none_or(|board| board.stamp != now) {
            let rows = read_rows(&conn, workspace).map_err(map_err)?;
            match ledger.boards.remove(&workspace) {
                None => {
                    let revision = ledger.next();
                    let rows = rows.into_iter().map(|row| (row.id, (revision, row))).collect();
                    let board = Board { floor: revision, revision, stamp: now, rows, gone: HashMap::new() };
                    ledger.boards.insert(workspace, board);
                }
                Some(mut board) => {
                    let mut left = std::mem::take(&mut board.rows);
                    let mut changed = Vec::new();
                    for row in rows {
                        match left.remove(&row.id) {
                            Some((at, old)) if old == row => {
                                board.rows.insert(row.id, (at, old));
                            }
                            _ => changed.push(row),
                        }
                    }
                    let mut gone = Vec::new();
                    let mut exists = conn
                        .prepare_cached("SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?1)")
                        .map_err(map_err)?;
                    for id in left.into_keys() {
                        let moved: bool = exists.query_row([uuid_blob(id)], |r| r.get(0)).map_err(map_err)?;
                        gone.push((id, moved));
                    }
                    if !changed.is_empty() || !gone.is_empty() {
                        board.revision = ledger.next();
                    }
                    for row in changed {
                        board.gone.remove(&row.id);
                        board.rows.insert(row.id, (board.revision, row));
                    }
                    for (id, moved) in gone {
                        board.gone.insert(id, (board.revision, moved));
                    }
                    board.stamp = now;
                    ledger.boards.insert(workspace, board);
                }
            }
        }
        Ok(read(&ledger.boards[&workspace]))
    }

    /// The board's revision now.
    pub fn board_revision(&self, workspace: Uuid) -> Result<u64> {
        self.with_board(workspace, |board| board.revision)
    }

    /// Every card on one board in summary, in board order, with the revision
    /// they were read at.
    pub fn board_summary(&self, workspace: Uuid) -> Result<(u64, Vec<SummaryRow>)> {
        self.with_board(workspace, |board| {
            let mut rows: Vec<_> = board.rows.values().map(|(_, row)| row.clone()).collect();
            rows.sort_by_key(|row| (row.rank, row.id));
            (board.revision, rows)
        })
    }

    /// What changed on one board after `since`.
    pub fn board_changes(&self, workspace: Uuid, since: u64) -> Result<BoardChanges> {
        self.with_board(workspace, |board| {
            let delta = (board.floor..=board.revision).contains(&since).then(|| {
                let mut changed: Vec<_> = board
                    .rows
                    .values()
                    .filter(|(at, _)| *at > since)
                    .map(|(_, row)| row.clone())
                    .collect();
                changed.sort_by_key(|row| (row.rank, row.id));
                let mut delta = BoardDelta { changed, ..Default::default() };
                for (&id, &(at, moved)) in &board.gone {
                    if at > since {
                        if moved { delta.moved_away.push(id) } else { delta.removed.push(id) }
                    }
                }
                delta.removed.sort();
                delta.moved_away.sort();
                delta
            });
            BoardChanges { revision: board.revision, delta }
        })
    }
}

#[cfg(test)]
#[path = "board_summary_tests.rs"]
mod tests;
