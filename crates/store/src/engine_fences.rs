//! The triggers that keep the engine's cards, and the history from before the engine, out of everyone else's
//! writes. Each one always applies (ov-2027): there is no phase in which a card has another owner.
//!
//! Until registry 75 a database moved to the engine by an explicit cutover, and every fence asked which side of
//! it the file was on. Registry 75 drops that question with the cutover's tables. Its evidence (the conservation
//! ledger, the attempts) goes with them; the rows it described stay where they always were.
//!
//! - **Old landings and wakes are history.** Nothing writes a landing. A wake is written, claimed or settled only
//!   when the engine bound its note (`engine_manual_delivery`), so a row queued before the cutover is never told.
//! - **A card with a run is the run's**, records and all. A ticket at rest gives up only its column (`engine_stage`).
use farcooler_core::DomainError;
use rusqlite::{Connection, OptionalExtension, Transaction};

/// The registry that dropped the cutover. Below it, a file says whether it finished.
const RETIRED_AT: u32 = 75;

fn create(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    let fence = |name: &str, event: &str, table: &str, when: &str, why: &str| {
        let when = if when.is_empty() { String::new() } else { format!("\n        WHEN {when}") };
        tx.execute_batch(&format!("CREATE TRIGGER {name} BEFORE {event} ON {table}{when}
        BEGIN SELECT RAISE(ABORT,'{why}'); END;"))
    };
    const RETIRED: &str = "legacy execution authority retired";
    for table in ["landings", "landing_tickets"] {
        for (suffix, event) in [("i", "INSERT"), ("u", "UPDATE"), ("d", "DELETE")] {
            fence(&format!("engine_fence_{table}_{suffix}"), event, table, "", RETIRED)?;
        }
    }
    let unbound = |row: &str| format!("NOT EXISTS(SELECT 1 FROM engine_manual_delivery WHERE note_id={row}.note_id)");
    for table in ["message_wakes", "answer_wakes", "hold_wakes"] {
        fence(&format!("engine_fence_{table}_i"), "INSERT", table, &unbound("NEW"), RETIRED)?;
        fence(&format!("engine_fence_{table}_u"), "UPDATE", table, &unbound("OLD"), RETIRED)?;
        fence(&format!("engine_fence_{table}_d"), "DELETE", table, "", RETIRED)?;
    }

    // Insert and update of a line or of subagent work are `workflow_excludes_*`'s to refuse.
    let owned = |task: &str| format!("EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id={task})");
    let run = |task: &str| format!("({} AND NOT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id={task}))", owned(task));
    let (old, new) = (run("OLD.task_id"), run("NEW.task_id"));
    const OWNED: &str = "task owned by workflow engine";
    for table in ["ticket_lines", "ticket_work", "task_blocks"] {
        fence(&format!("engine_fence_{table}_d"), "DELETE", table, &old, OWNED)?;
    }
    fence("engine_fence_task_blocks_i", "INSERT", "task_blocks", &new, OWNED)?;
    fence("engine_fence_task_blocks_u", "UPDATE", "task_blocks", &format!("{old} OR {new}"), OWNED)?;

    // The column is the engine's on every card it holds; the wait is the card's own on a ticket at rest.
    const COLUMN: &str = "legacy task execution authority retired";
    fence("engine_task_execution_fence", "UPDATE OF status,status_since", "tasks", &owned("OLD.id"), COLUMN)?;
    fence("engine_task_wait_fence", "UPDATE OF wait_kind,wait_line,wait_rank,wait_until,wait_event,wait_since", "tasks", &run("OLD.id"), COLUMN)?;
    fence("engine_task_delete_fence", "DELETE", "tasks", &owned("OLD.id"), "retain migrated task identity")?;
    let changed = |columns: &str| columns.split(',').map(|c| format!("OLD.{c} IS NOT NEW.{c}")).collect::<Vec<_>>().join(" OR ");
    const IDENTITY: &str = "id,workspace_id,repository_id,key,former_key,worktree_id";
    fence("engine_task_identity_fence", &format!("UPDATE OF {IDENTITY}"), "tasks",
        &format!("{} AND ({})", owned("OLD.id"), changed(IDENTITY)), "migrated task identity is fenced")?;

    let (old, new) = (owned("OLD.task_id"), owned("NEW.task_id"));
    const PANE: &str = "task_id,worktree_id,workspace_id,command_preset,intent,runtime_confirmed,lease_generation,epoch,agent_session_id,role,pane_mode";
    fence("engine_terminal_task_insert_fence", "INSERT", "terminals", &new, "legacy task-bound terminal admission retired")?;
    fence("engine_terminal_task_delete_fence", "DELETE", "terminals", &old, "retain migrated terminal evidence")?;
    fence("engine_terminal_task_update_fence", &format!("UPDATE OF {PANE}"), "terminals",
        &format!("({old} OR {new}) AND ({})", changed(PANE)), "legacy task-bound terminal restart retired")
}

/// Registry 66 made the cutover's tables and its first fences. A new install has no use for either, so the entry
/// keeps its number and does nothing: `migration` makes the fences for both.
pub(crate) fn migration_former_cutover(_: &Transaction<'_>) -> rusqlite::Result<()> { Ok(()) }

/// Registry 75 (ov-2027): the cutover is over. One way: a build from before it reads the tables this drops.
///
/// Only a file that finished gets here (`refuse_unfinished_cutover`), and this asks again inside the transaction,
/// so a row that isn't `released` fails the migration and changes nothing.
pub(crate) fn migration(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    if has_authority(tx)? {
        tx.query_row("SELECT 1 FROM engine_cutover_authority WHERE singleton=1 AND phase='released'", [], |_| Ok(()))?;
    }
    // Every trigger that reads a table about to go, whatever its name: one left behind would fail each write it guards.
    let stale: Vec<String> = tx.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND sql LIKE '%engine_cutover_%'")?
        .query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    for name in stale { tx.execute_batch(&format!("DROP TRIGGER \"{name}\";"))?; }
    for table in ["authority", "workspaces", "items", "ledger", "quarantine", "external", "attempts"] {
        tx.execute_batch(&format!("DROP TABLE IF EXISTS engine_cutover_{table};"))?;
    }
    // Which cutover a binding belonged to. There was only ever one, so the binding alone says it.
    tx.execute_batch("ALTER TABLE engine_manual_delivery DROP COLUMN incarnation;
        ALTER TABLE engine_notice_eligibility DROP COLUMN incarnation;")?;
    create(tx)
}

fn has_authority(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='engine_cutover_authority')", [], |r| r.get(0))
}

/// Refuse a database that never finished the cutover, before anything is written to it: this build has no way to
/// finish it, and migrating it would hand the engine cards that a person's agents may still be working. A new
/// file, and one from registry 75 on, has nothing to finish.
pub(crate) fn refuse_unfinished_cutover(conn: &Connection) -> farcooler_core::Result<()> {
    if finished_cutover(conn).map_err(crate::error::map_err)? { return Ok(()); }
    tracing::error!("the database was never moved to the workflow engine; refusing to open it");
    Err(DomainError::PreEngineData)
}

pub(crate) fn finished_cutover(conn: &Connection) -> rusqlite::Result<bool> {
    let has_meta: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta')", [], |r| r.get(0))?;
    if !has_meta { return Ok(true); }
    let version: Option<String> = conn.query_row("SELECT value FROM meta WHERE key='schema_version'", [], |r| r.get(0)).optional()?;
    let version: u32 = version.and_then(|v| v.parse().ok()).unwrap_or(0);
    // No version is a new file only while it holds nothing else.
    if version == 0 {
        return conn.query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name!='meta' AND name NOT LIKE 'sqlite_%')", [], |r| r.get(0));
    }
    if version >= RETIRED_AT { return Ok(true); }
    Ok(has_authority(conn)?
        && conn.query_row("SELECT EXISTS(SELECT 1 FROM engine_cutover_authority WHERE singleton=1 AND phase='released')", [], |r| r.get(0))?)
}

#[cfg(test)]
mod tests;
