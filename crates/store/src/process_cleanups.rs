//! What the engine did about processes a step left running, on its ticket (ov-1816).
//!
//! Every cleanup is a finding on the ticket, so it is in the Activity. One the engine finished asks nothing of anyone
//! (ov-2083): only what it could not stop is `cleanup_left`, and only that goes to Needs you.

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::Store;
use crate::models::{Actor, NoteKind};
use crate::workflow::{Result, WorkflowError};

/// Something the engine could not stop.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CleanupLeft {
    /// What is still running and the command that stops it.
    pub text: String,
    /// The processes it is about. Empty when it isn't known by pid, such as a container.
    pub processes: Vec<LeftProcess>,
}

/// A process the engine could not stop. Its number can be another's later, so what tells it apart is kept too.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeftProcess {
    pub pid: i32,
    pub command: String,
    /// When it started, in microseconds since 1970, which can be read even of a process whose command line can't.
    /// `None` if it couldn't be read.
    pub started: Option<i64>,
}

/// A ticket with something the engine could not stop.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnfinishedCleanup {
    pub workspace: String,
    pub item: String,
    pub at_ms: i64,
    pub left: Vec<CleanupLeft>,
}

/// How a note from before ov-2083 begins what the engine could not stop. Everything from there to its end is that.
const LEFT_BEFORE: [&str; 2] = ["These processes were still running outside the builder's group", "The engine couldn't stop what this step left running."];

/// What a note from before `cleanup_left` was recorded says is still running.
fn left_before(body: &str) -> Option<CleanupLeft> {
    let from = LEFT_BEFORE.iter().filter_map(|begins| body.find(begins)).min()?;
    Some(CleanupLeft { text: body[from..].into(), processes: Vec::new() })
}

impl Store {
    /// Keep the cleanup on the ticket even after the builder releases its slot. `left` is what it could not stop.
    pub fn workflow_record_process_cleanup(&self, workspace: &str, item: &str, effect: &str, said: &str, left: &[CleanupLeft]) -> Result<bool> {
        let Some(task) = self.workflow_item_task(workspace, item)? else { return Ok(false) };
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM task_notes WHERE task_id=?1 AND json_extract(extra, '$.builder_cleanup')=?2)",
            params![task.as_bytes().as_slice(), effect], |row| row.get(0))?;
        if exists { return Ok(false); }
        crate::tasks::insert_note(&tx, task, NoteKind::Finding, Actor::Runner, said,
            &serde_json::json!({"builder_cleanup": effect, "cleanup_left": left}), None)
            .map_err(|e| WorkflowError::Board(e.to_string()))?;
        tx.commit()?;
        Ok(true)
    }

    /// The cleanups that left something running, newest first. One known by its processes is returned however old it
    /// is, since the caller can look for them. Any other is returned only if it was recorded at `since_ms` or later.
    pub fn workflow_unfinished_cleanups(&self, since_ms: i64) -> Result<Vec<UnfinishedCleanup>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT i.workspace, t.key, n.at, n.body, json_extract(n.extra, '$.cleanup_left')
             FROM workflow_owned_items i JOIN tasks t ON t.id=i.task_id
             JOIN task_notes n ON n.task_id=t.id
             WHERE n.kind='finding' AND n.actor='runner' AND json_type(n.extra, '$.builder_cleanup')='text'
               AND (json_array_length(n.extra, '$.cleanup_left')>0
                    OR n.at>=?1 AND json_type(n.extra, '$.cleanup_left') IS NULL)
             ORDER BY n.at DESC")?;
        let rows = stmt.query_map([since_ms], |row| Ok((
            UnfinishedCleanup { workspace: row.get(0)?, item: row.get(1)?, at_ms: row.get(2)?, left: Vec::new() },
            row.get::<_, String>(3)?, row.get::<_, Option<String>>(4)?,
        )))?;
        let mut found = Vec::new();
        for row in rows {
            let (mut cleanup, body, left) = row?;
            cleanup.left = match left {
                Some(left) => serde_json::from_str(&left)?,
                None => left_before(&body).into_iter().collect(),
            };
            let recent = cleanup.at_ms >= since_ms;
            cleanup.left.retain(|left| recent || !left.processes.is_empty());
            if !cleanup.left.is_empty() { found.push(cleanup); }
        }
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use super::left_before;

    #[test]
    fn a_note_from_before_says_only_what_was_left() {
        let stopped = "The engine stopped processes the agent left running: sleep 60 (PID 7).";
        let ended = "The engine ended builder processes still running after SIGTERM: ps (PID 8).";
        let left = "These processes were still running outside the builder's group when the engine released the build: \
            sshd (PID 9). To stop it, run: kill 9";
        let vm = "The engine couldn't stop what this step left running. To stop it, run: docker stop abc";
        assert_eq!(left_before(stopped), None);
        assert_eq!(left_before(ended), None);
        assert_eq!(left_before(left).unwrap().text, left);
        assert_eq!(left_before(&format!("{ended} {stopped} {left} {vm}")).unwrap().text, format!("{left} {vm}"));
        assert_eq!(left_before(&format!("{stopped} {vm}")).unwrap().text, vm);
    }
}
