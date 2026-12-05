//! The engine agents running on a runner, read from its database (ov-1665).
//!
//! An engine agent can't outlive the runner that launched it: the runner reads the agent's turn through a socket it
//! binds, and a restarted runner ends an interrupted agent rather than adopting it (`cancel_interrupted_native`). So a
//! move that stops the runner ends every build and agent review that's running. The owner accepts that (Dec 5); the
//! move's dry run names them, so whoever moves the runner knows which builds to retry.
use rusqlite::Connection;

/// One engine agent step that's running: a build or an agent review.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunningAgent {
    pub workspace: String,
    /// The engine item, which is the ticket's key.
    pub item: String,
    /// `build` or `review`.
    pub step: &'static str,
}

impl std::fmt::Display for RunningAgent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.item, self.step)
    }
}

fn busy(err: &rusqlite::Error) -> bool {
    matches!(err.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked))
}

/// The agent steps (`farcooler_workflow::starts_agent`) admitted and not yet settled. As with landings, one whose Stop
/// is still pending counts: its process may still be running.
fn running(conn: &Connection) -> rusqlite::Result<Vec<RunningAgent>> {
    let outbox: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'workflow_outbox')",
        [], |row| row.get(0),
    )?;
    if !outbox { return Ok(Vec::new()); }
    let mut stmt = conn.prepare(
        "SELECT o.workspace, json_extract(o.payload, '$.item'),
                json_extract(o.payload, '$.kind.Execute') = 'Build'
         FROM workflow_outbox o
         WHERE (o.dispatch_state = 'admitted' OR (
             o.dispatch_state = 'uncertain' AND EXISTS (
                 SELECT 1 FROM workflow_outbox stop
                 WHERE stop.workspace = o.workspace AND stop.active = 1
                   AND stop.dispatch_state IN ('pending', 'claimed', 'admitted')
                   AND json_extract(stop.payload, '$.kind.Stop.operation') = o.id
             )
         )) AND (json_extract(o.payload, '$.kind.Execute') = 'Build'
                 OR json_extract(o.payload, '$.kind.Execute.Review') = 'Agent')
         ORDER BY 2, 1",
    )?;
    let rows = stmt.query_map([], |row| Ok(RunningAgent {
        workspace: row.get(0)?,
        item: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
        step: if row.get::<_, bool>(2)? { "build" } else { "review" },
    }))?;
    rows.collect()
}

/// The engine agents running in `database` now. Read only. `None` when the runner is writing and they can't be read
/// from one consistent snapshot; ask again.
pub fn running_agents(database: &std::path::Path) -> rusqlite::Result<Option<Vec<RunningAgent>>> {
    if !database.try_exists().unwrap_or(false) { return Ok(Some(Vec::new())); }
    let conn = Connection::open_with_flags(database, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(std::time::Duration::from_millis(500))?;
    match running(&conn) {
        Err(err) if busy(&err) => Ok(None),
        other => other.map(Some),
    }
}

#[cfg(test)]
mod tests {
    use super::{RunningAgent, running_agents};
    use rusqlite::Connection;

    #[test]
    fn running_agents_are_the_admitted_builds_and_agent_reviews() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("farcooler.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE workflow_outbox (workspace TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
                 active INTEGER NOT NULL DEFAULT 1, dispatch_state TEXT NOT NULL, PRIMARY KEY(workspace, id));",
        ).unwrap();
        for (id, item, kind, state) in [
            ("e1", "ov-2", r#"{"Execute":"Build"}"#, "admitted"),
            ("e2", "ov-1", r#"{"Execute":{"Review":"Agent"}}"#, "admitted"),
            ("e3", "ov-3", r#"{"Execute":"Build"}"#, "claimed"),
            ("e4", "ov-4", r#"{"Execute":"Build"}"#, "settled"),
            ("e5", "ov-5", r#"{"Execute":"Run"}"#, "admitted"),
            ("e6", "ov-6", r#"{"Execute":{"Review":"Dispatch"}}"#, "admitted"),
            // Cancelled, and its Stop hasn't finished: the agent may still be running.
            ("e7", "ov-7", r#"{"Execute":"Build"}"#, "uncertain"),
            ("s7", "ov-7", r#"{"Stop":{"operation":"e7"}}"#, "pending"),
            // Cancelled and stopped.
            ("e8", "ov-8", r#"{"Execute":"Build"}"#, "uncertain"),
        ] {
            conn.execute("INSERT INTO workflow_outbox (workspace, id, payload, dispatch_state) VALUES ('w', ?1, ?2, ?3)",
                rusqlite::params![id, format!(r#"{{"id":"{id}","item":"{item}","kind":{kind}}}"#), state]).unwrap();
        }
        let agents = running_agents(&db).unwrap().unwrap();
        let item = |item: &str, step| RunningAgent { workspace: "w".into(), item: item.into(), step };
        assert_eq!(agents, vec![item("ov-1", "review"), item("ov-2", "build"), item("ov-7", "build")]);
        assert_eq!(agents[0].to_string(), "ov-1 (review)");
    }

    #[test]
    fn a_database_without_an_engine_has_no_agents() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(running_agents(&dir.path().join("none.db")).unwrap(), Some(vec![]));
        let empty = dir.path().join("empty.db");
        Connection::open(&empty).unwrap().execute_batch("CREATE TABLE t (x)").unwrap();
        assert_eq!(running_agents(&empty).unwrap(), Some(vec![]));
    }
}
