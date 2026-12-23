//! Review rounds (ov-1978): how many times a ticket's reviews requested changes, and the re-scope that ends a loop
//! of them.
//!
//! A round is a review finding the runner recorded on the ticket, `finding` by `runner` with the receipt of the
//! review that rejected it (`workflow::record_step_note`). They are counted from the ticket's record, not from
//! the run, so they outlast the run, its retries and its landing. Reviews that reject the same commit are one round
//! (ov-2054): every finding after the round's first carries `same_round`.

use uuid::Uuid;

use crate::models::{AcceptanceItem, Actor, NoteKind, Task, TaskUpdate, uuid_blob};
use crate::Store;
use farcooler_core::Result;
use crate::error::map_err;
use rusqlite::params;

/// The review rounds of the ticket `tasks.id`, as a scalar subquery.
pub const ROUNDS_OF_TASK: &str = "SELECT count(*) FROM task_notes n WHERE n.task_id = tasks.id AND n.kind = 'finding' \
    AND n.actor = 'runner' AND json_extract(n.extra, '$.receipt') IS NOT NULL AND json_extract(n.extra, '$.same_round') IS NULL";

/// Whether a note is one review round: a runner's finding with the receipt of the review that wrote it, unless it
/// joined a round another review had already opened.
pub fn is_round(kind: NoteKind, actor: &Actor, extra: &serde_json::Value) -> bool {
    kind == NoteKind::Finding && *actor == Actor::Runner && extra.get("receipt").is_some_and(|r| !r.is_null())
        && extra.get("same_round").is_none()
}

impl Store {
    /// The review rounds of one ticket, over all its runs.
    pub fn review_rounds(&self, task: Uuid) -> Result<u32> {
        let conn = self.conn();
        conn.query_row(&format!("SELECT ({ROUNDS_OF_TASK}) FROM tasks WHERE id = ?1"), params![uuid_blob(task)], |r| r.get(0))
            .map_err(map_err)
    }

    /// Put a re-scoped ticket's open items in its acceptance (ov-1978), so the fresh agent and its reviewer both read
    /// them there. A re-brief adds each one it doesn't already have after the lines it had; a split narrows it to
    /// them, and the lines it had are kept in a decision note, so none is lost. Either says so on the ticket.
    pub fn rescope_acceptance(&self, task: Uuid, rounds: u8, open: &[String], split: bool) -> Result<Task> {
        let card = self.get_task(task)?;
        let line = |text: &str| AcceptanceItem { id: Uuid::now_v7(), text: text.to_owned(), met: false };
        let mut acceptance = if split { Vec::new() } else { card.acceptance.clone() };
        for item in open {
            if !acceptance.iter().any(|a| a.text.trim() == item.trim()) { acceptance.push(line(item)); }
        }
        let listed = |lines: &mut dyn Iterator<Item = &str>| lines.map(|l| format!("- {l}")).collect::<Vec<_>>().join("\n");
        let body = if split {
            format!("Re-scoped as a split after {rounds} review rounds: its acceptance is now the open items. The lines \
                it had:\n{}", listed(&mut card.acceptance.iter().map(|a| a.text.as_str())))
        } else {
            format!("Re-briefed after {rounds} review rounds: the open items are now in its acceptance.\n{}",
                listed(&mut open.iter().map(String::as_str)))
        };
        let update = TaskUpdate { title: card.title.clone(), intent: card.intent.clone(), acceptance,
            constraints: card.constraints.clone(), labels: card.labels.clone(), worktree_id: card.worktree_id };
        let updated = self.update_task(task, card.resource_version, &update)?;
        self.add_note(task, NoteKind::Decision, Actor::Runner, &body,
            serde_json::json!({ "rescope": if split { "split" } else { "rebrief" }, "rounds": rounds }))?;
        Ok(updated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Store, Task) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("s.db")).unwrap();
        let repo = store.register_repository_for_test("Rounds");
        let ws = store.ensure_main_workspace(repo).unwrap();
        let task = store.create_task(ws.id, "Looping ticket", Actor::User).unwrap();
        let update = TaskUpdate { title: task.title.clone(), intent: "i".into(),
            acceptance: vec![AcceptanceItem { id: Uuid::now_v7(), text: "Old line".into(), met: false }],
            constraints: vec![], labels: vec![], worktree_id: None };
        let task = store.update_task(task.id, task.resource_version, &update).unwrap();
        (dir, store, task)
    }

    /// Only the runner's review findings, with a receipt, are rounds: a person's finding or the runner's cleanup
    /// note is not.
    #[test]
    fn rounds_are_the_runners_review_findings() {
        let (_dir, store, task) = store();
        store.add_note(task.id, NoteKind::Finding, Actor::Runner, "Fix the race", serde_json::json!({"run":"r","receipt":"x"})).unwrap();
        store.add_note(task.id, NoteKind::Finding, Actor::Runner, "Fix the test", serde_json::json!({"run":"r","receipt":"y"})).unwrap();
        store.add_note(task.id, NoteKind::Finding, Actor::Runner, "cleaned up", serde_json::json!({"builder_cleanup":"e"})).unwrap();
        store.add_note(task.id, NoteKind::Finding, Actor::User, "a person's", serde_json::json!({"receipt":"z"})).unwrap();
        let joined = serde_json::json!({"run":"r","receipt":"w","same_round":true});
        store.add_note(task.id, NoteKind::Finding, Actor::Runner, "Fix the copy too", joined.clone()).unwrap();
        assert!(!is_round(NoteKind::Finding, &Actor::Runner, &joined), "a second reviewer of one commit is the same round");
        assert_eq!(store.review_rounds(task.id).unwrap(), 2);
        assert!(is_round(NoteKind::Finding, &Actor::Runner, &serde_json::json!({"receipt":"x"})));
        assert!(!is_round(NoteKind::Finding, &Actor::Runner, &serde_json::json!({"builder_cleanup":"e"})));
    }

    /// A re-brief adds the open items after the lines it had; a split narrows it to them and keeps the old lines
    /// in a note.
    #[test]
    fn a_rescope_puts_the_open_items_in_the_acceptance() {
        let (_dir, store, task) = store();
        let open = vec!["Bound the retry loop".to_owned(), "Old line".to_owned()];
        let rebriefed = store.rescope_acceptance(task.id, 3, &open, false).unwrap();
        assert_eq!(rebriefed.acceptance.iter().map(|a| a.text.as_str()).collect::<Vec<_>>(), ["Old line", "Bound the retry loop"]);
        let split = store.rescope_acceptance(task.id, 3, &["Only this".to_owned()], true).unwrap();
        assert_eq!(split.acceptance.iter().map(|a| a.text.as_str()).collect::<Vec<_>>(), ["Only this"]);
        let notes = store.notes_for(task.id, Some(NoteKind::Decision)).unwrap();
        let said: Vec<&str> = notes.iter().map(|n| n.body.as_str()).collect();
        assert!(said.iter().any(|b| b.starts_with("Re-briefed after 3 review rounds") && b.contains("- Bound the retry loop")), "{said:?}");
        assert!(said.iter().any(|b| b.starts_with("Re-scoped as a split") && b.contains("- Old line")), "{said:?}");
    }
}
