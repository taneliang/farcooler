//! The large-board fixture (ov-1883): every row of a board of thousands in one transaction.
//!
//! Through the store's own writers, each card is a commit of its own, which a disk takes 50-100 s over. These use
//! the same inner writers, so the rows are the ones the store would have written.

use rusqlite::{Connection, params};
use uuid::Uuid;

use crate::models::{Actor, NoteKind, Task, TaskStatus, TaskUpdate, Workspace, uuid_blob};
use crate::ticket_lines::{LineSubject, Stage, line_event};

/// A board being seeded. Its writes are one transaction, committed when [`seed_board`] returns, so the closure
/// writes only through this: a `Store` method would wait on the connection this holds.
pub struct Board<'a> {
    pub(crate) conn: &'a Connection,
    pub(crate) workspace: Workspace,
    actor: Actor,
}

/// Run `seed` as one transaction on `workspace`'s board, its writes made by `actor`.
pub fn seed_board<T>(store: &crate::Store, workspace: Uuid, actor: Actor, seed: impl FnOnce(&Board<'_>) -> T) -> T {
    let workspace = store.get_workspace(workspace).unwrap();
    let mut conn = store.conn();
    let tx = conn.transaction().unwrap();
    let out = seed(&Board { conn: &tx, workspace, actor });
    tx.commit().unwrap();
    out
}

impl Board<'_> {
    /// A card with a title and nothing else, as `Store::create_task` makes it.
    pub fn card(&self, title: &str) -> Task {
        self.card_with(&TaskUpdate { title: title.to_string(), intent: String::new(), acceptance: Vec::new(),
            constraints: Vec::new(), labels: Vec::new(), worktree_id: None })
    }

    pub fn card_with(&self, update: &TaskUpdate) -> Task {
        crate::tasks::insert_task(self.conn, &self.workspace, update, self.actor).unwrap()
    }

    /// Move a new card (still in the backlog) to `status`.
    pub fn status(&self, task: &Task, status: TaskStatus) {
        crate::tasks::move_in(self.conn, task.id, task.status, status, self.actor, crate::tasks::now_millis()).unwrap();
    }

    pub fn progress_note(&self, task: &Task, body: &str) {
        crate::tasks::insert_note(self.conn, task.id, NoteKind::Progress, self.actor, body, &serde_json::json!({}), None)
            .unwrap();
    }

    /// Put the card on the line, waiting.
    pub fn on_line(&self, task: &Task, reason: &str, branch: &str) {
        let now = crate::tasks::now_millis();
        self.conn.execute(
            "INSERT INTO ticket_lines (task_id, stage, reason, branch, worktree_path, stage_since, created_at, resource_version)
             VALUES (?1, 'waiting', ?2, ?3, '', ?4, ?4, 1)",
            params![uuid_blob(task.id), reason, branch, now],
        ).unwrap();
        line_event(self.conn, LineSubject::Ticket(task.id), "stage", self.actor, "Waiting.", serde_json::json!({ "to": "waiting" }))
            .unwrap();
    }

    /// Drop a waiting card from the line.
    pub fn dropped(&self, task: &Task) {
        self.conn.execute(
            "UPDATE ticket_lines SET stage = 'dropped', stage_since = ?2, plan_rank = NULL, resource_version = resource_version + 1
              WHERE task_id = ?1",
            params![uuid_blob(task.id), crate::tasks::now_millis()],
        ).unwrap();
        let extra = serde_json::json!({ "from": Stage::Waiting.as_str(), "to": Stage::Dropped.as_str() });
        line_event(self.conn, LineSubject::Ticket(task.id), "stage", self.actor, Stage::Dropped.said(), extra).unwrap();
    }

    /// An active theme holding `cards`, with its story already written.
    pub fn theme(&self, name: &str, outcome: &str, story: &str, next: &str, ordinal: u32, cards: &[Uuid]) {
        let id = Uuid::now_v7();
        let now = crate::tasks::now_millis();
        self.conn.execute(
            "INSERT INTO board_themes (id, workspace_id, name, outcome, story, next, story_at, state, ordinal, created_at, resource_version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', ?8, ?7, 1)",
            params![uuid_blob(id), uuid_blob(self.workspace.id), name, outcome, story, next, now, ordinal],
        ).unwrap();
        crate::plan::add_theme_cards(self.conn, id, cards, self.actor).unwrap();
    }

    /// `testing::old_landing`, in this transaction.
    pub fn old_landing(&self, number: u32, state: &str, tickets: &[Uuid], state_since: i64) -> Uuid {
        super::old_landing_in(self.conn, self.workspace.id, number, state, None, tickets, state_since)
    }
}
