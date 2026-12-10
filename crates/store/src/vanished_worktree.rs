//! ov-1785: dropping the row of a worktree whose folder is gone, when a card the engine owns still names it.
//!
//! Deleting a `worktrees` row nulls `ticket_lines.worktree_id` and `tasks.worktree_id` (`ON DELETE SET NULL`),
//! and on a card the engine owns the fences refuse that write: the delete fails with `engine_owned`, every time.
//! Reconcile met 19 such rows on Dec 10 and retried each one on every pass, 11,153 times in 25 minutes.
//!
//! A run that ended leaves its card's column final (`refuse_if_owned`), and nothing the engine does afterwards
//! reads the line's worktree id: the line keeps its `worktree_path` as the record. So for a worktree whose every
//! owned card has ended, the fences on the two columns the cascade writes are dropped for the length of the
//! delete and put back from their stored text, as `move_paths` and the engine's projection do. A card whose run is
//! still going keeps its worktree row: the delete is refused with `engine_owned`, and it is the engine's to release.
use farcooler_core::{DomainError, Result};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use uuid::Uuid;

use crate::Store;
use crate::error::map_err;
use crate::models::uuid_blob;

/// The tables a worktree delete writes through `ON DELETE SET NULL` that the engine fences.
const CASCADED: [&str; 2] = ["ticket_lines", "tasks"];

impl Store {
    /// Delete a worktree row whose folder is gone, as `delete_worktree` does, past the engine's fences when
    /// every card the engine owns that names it has ended. Refused with `engine_owned` while one is still running.
    pub fn drop_vanished_worktree(&self, id: Uuid, expected_version: u64) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(map_err)?;
        let version: Option<i64> = tx
            .query_row("SELECT resource_version FROM worktrees WHERE id = ?1", [uuid_blob(id)], |r| r.get(0))
            .optional()
            .map_err(map_err)?;
        match version {
            None => return Err(DomainError::NotFound),
            Some(v) if v != expected_version as i64 => return Err(DomainError::ResourceConflict),
            Some(_) => {}
        }
        // Owned cards naming this worktree, through their line or the task itself, whose run hasn't ended.
        let running: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM tasks t JOIN workflow_owned_items o ON o.task_id = t.id
                   WHERE t.status NOT IN ('done', 'cancelled')
                     AND (t.worktree_id = ?1 OR EXISTS(SELECT 1 FROM ticket_lines l WHERE l.task_id = t.id AND l.worktree_id = ?1)))",
                [uuid_blob(id)],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if running {
            return Err(DomainError::Conflict { what: "engine_owned" });
        }
        let fences: Vec<(String, String)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ?1
                       AND sql LIKE '%BEFORE UPDATE%' AND sql LIKE '%workflow_owned_items%' AND sql LIKE '%RAISE(%'
                     ORDER BY name",
                )
                .map_err(map_err)?;
            let mut fences = Vec::new();
            for table in CASCADED {
                let rows = stmt.query_map([table], |r| Ok((r.get(0)?, r.get(1)?))).map_err(map_err)?;
                for row in rows {
                    fences.push(row.map_err(map_err)?);
                }
            }
            fences
        };
        for (name, _) in &fences {
            tx.execute_batch(&format!("DROP TRIGGER \"{name}\"")).map_err(map_err)?;
        }
        let deleted = tx
            .execute(
                "DELETE FROM worktrees WHERE id = ?1 AND resource_version = ?2",
                params![uuid_blob(id), expected_version as i64],
            )
            .map_err(map_err)?;
        for (_, sql) in &fences {
            tx.execute_batch(sql).map_err(map_err)?;
        }
        if deleted != 1 {
            return Err(DomainError::ResourceConflict);
        }
        tx.commit().map_err(map_err)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::Store;
    use crate::models::{Actor, TaskStatus};
    use crate::ticket_lines::NewTicketLine;

    fn triggers(store: &Store) -> Vec<(String, String)> {
        let conn = store.conn();
        let mut stmt = conn.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name").unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    }

    /// A worktree on the line of an owned card, and that card, ended or not.
    fn owned(ended: bool) -> (tempfile::TempDir, Store, uuid::Uuid, uuid::Uuid) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("farcooler.db")).unwrap();
        let host = uuid::Uuid::now_v7();
        let root = store.create_repository_root(host, "/w", 1).unwrap();
        let repo = store.create_repository(host, root.id, "overnight", "/w/overnight/.git", "").unwrap();
        let workspace = store.create_workspace(repo.id, "overnight", "ov").unwrap();
        let worktree = store.create_worktree(repo.id, "ov-1", "/w/worktrees/overnight/ov-1", false).unwrap();
        let task = store.create_task(workspace.id, "Owned", Actor::User).unwrap();
        store.put_on_line(task.id, &NewTicketLine { reason: String::new(), branch: "ov-1".into(),
            worktree_id: Some(worktree.id), worktree_path: worktree.worktree_path.clone(), stack_parent: None }, Actor::User).unwrap();
        if ended {
            store.set_task_status(task.id, TaskStatus::Done, Actor::User).unwrap();
        }
        store.conn().execute("INSERT INTO workflow_owned_items(workspace,item,task_id) VALUES(?1,'ov-1',?2)",
            rusqlite::params![workspace.id.to_string(), task.id.as_bytes().as_slice()]).unwrap();
        let worktree = store.get_worktree(worktree.id).unwrap();
        (dir, store, worktree.id, task.id)
    }

    #[test]
    fn a_plain_delete_is_refused_by_the_engines_fence() {
        let (_dir, store, worktree, _) = owned(true);
        let version = store.get_worktree(worktree).unwrap().resource_version;
        let e = store.delete_worktree(worktree, version).unwrap_err();
        assert!(matches!(e, farcooler_core::DomainError::Conflict { what: "engine_owned" }), "{e:?}");
    }

    #[test]
    fn an_ended_runs_worktree_is_dropped_and_its_fences_stand_again() {
        let (_dir, store, worktree, task) = owned(true);
        let catalog = triggers(&store);
        let version = store.get_worktree(worktree).unwrap().resource_version;
        store.drop_vanished_worktree(worktree, version).unwrap();
        assert!(matches!(store.get_worktree(worktree), Err(farcooler_core::DomainError::NotFound)));
        assert_eq!(triggers(&store), catalog, "every fence is back, byte for byte");
        let (id, path): (Option<Vec<u8>>, String) = store.conn().query_row(
            "SELECT worktree_id, worktree_path FROM ticket_lines WHERE task_id = ?1", [task.as_bytes().as_slice()],
            |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(id, None, "the line no longer names a row that's gone");
        assert_eq!(path, "/w/worktrees/overnight/ov-1", "and keeps the path as its record");
        let refused = store.conn().execute("UPDATE ticket_lines SET worktree_path = '/elsewhere' WHERE task_id = ?1",
            [task.as_bytes().as_slice()]).unwrap_err().to_string();
        assert!(refused.contains("task owned by workflow engine"), "{refused}");
    }

    #[test]
    fn a_running_cards_worktree_is_left_to_the_engine() {
        let (_dir, store, worktree, _) = owned(false);
        let version = store.get_worktree(worktree).unwrap().resource_version;
        let e = store.drop_vanished_worktree(worktree, version).unwrap_err();
        assert!(matches!(e, farcooler_core::DomainError::Conflict { what: "engine_owned" }), "{e:?}");
        assert!(store.get_worktree(worktree).is_ok(), "still there");
    }

    #[test]
    fn a_stale_version_is_a_conflict() {
        let (_dir, store, worktree, _) = owned(true);
        let version = store.get_worktree(worktree).unwrap().resource_version;
        let e = store.drop_vanished_worktree(worktree, version + 1).unwrap_err();
        assert!(matches!(e, farcooler_core::DomainError::ResourceConflict), "{e:?}");
    }
}
