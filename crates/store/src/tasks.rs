//! The board: a task's current understanding, and the record of how it got
//! there.
//!
//! The split is the whole design. A task row holds what is understood NOW --
//! intent, acceptance, constraints, status -- and every field of it may be
//! revised freely. Everything about how that understanding was reached is a
//! note, and no note is ever edited: correcting the record is a new note
//! carrying `supersedes`. There is no function in this module that changes a
//! note, `task_notes` carries triggers that refuse one, and the reason is that
//! an agent revising a description to reflect what it has learned overwrites
//! the reasoning, and the reasoning is the part you want in three weeks.
//!
//! The other half of this module is the key people and agents actually use:
//! `fc-42`. The prefix belongs to a workspace (see `workspaces.rs`): Main's is
//! derived once from the repository's name when Main is made, and every other
//! workspace's is the user's. Either way it is stored, never recomputed from a
//! name, and a key is stored whole on its task. A prefix that answered to the
//! CURRENT name would change under a rename, and every key ever written into
//! a note, spoken aloud, or handed to an agent in its opening prompt would
//! stop resolving. Keys are the one identifier in this system that leaves the
//! database.

use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OptionalExtension, params};
use serde_json::json;
use uuid::Uuid;

use farcooler_core::{DomainError, Result};

use crate::error::map_err;
use crate::models::{
    Actor, NoteHit, NoteKind, Task, TaskBlock, TaskNote, TaskStatus, TaskUpdate, Workspace, acceptance_to_json,
    get_uuid, row_to_note_hit, row_to_task, row_to_task_block, row_to_task_note, strings_to_json,
    uuid_blob,
};
use crate::store::Store;

mod order;
pub(crate) use order::{BOARD_ORDER, BOARD_ORDER_JOIN, BOARD_ORDER_SCHEMA, BOARD_ORDER_TABLE,
    LEGACY_BOARD_ORDER, migration_board_order, prioritize_board_tasks};

/// A repository's task key prefix, from its name: what its Main starts with.
///
/// Initials for a multi-word name, the first two letters otherwise. Short
/// because a person types these and says them out loud.
///
/// Computed ONCE, when a repository's Main is made, and stored. See
/// `renaming_a_repository_does_not_change_its_task_keys` in this module's
/// tests for why this must never become a function of the current name.
///
/// Not held to `valid_prefix` here: a name starting with a digit, or of nine
/// words, derives a prefix a person could not have typed. A new Main clamps
/// it (`workspaces::main_prefix`); migration 0015 stored what earlier
/// migrations derived, and keys minted under those resolve all the same.
///
/// Word-splitting is `is_ascii_alphanumeric`, so a name with no ASCII
/// letters or digits in it -- a name written entirely in a non-Latin script,
/// for instance -- collapses to the `"t"` fallback below, same as `"---"`
/// does. Not a correctness bug: `free_prefix`'s collision
/// resolution handles two repositories landing on the same prefix regardless
/// of why they did, including two differently-named repositories that both
/// fall back to `"t"`. But it does mean prefixes for such names carry no
/// resemblance to the name they came from, worth knowing going in rather
/// than discovering it from a support ticket.
pub fn derive_prefix(repository_name: &str) -> String {
    let words: Vec<&str> = repository_name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();

    let prefix: String = if words.len() > 1 {
        words.iter().filter_map(|w| w.chars().next()).collect()
    } else {
        words.first().map(|w| w.chars().take(2).collect()).unwrap_or_default()
    };

    let prefix = prefix.to_ascii_lowercase();
    // A repository named `---` still gets keys. `t` for task, which is what
    // this is a key for, rather than a random string nobody can predict.
    if prefix.is_empty() { "t".to_string() } else { prefix }
}

/// True for any SQLite constraint failure (rusqlite's primary result code
/// does not distinguish UNIQUE from CHECK, NOT NULL, or a foreign key).
/// `claim_task_key_prefix` is the only caller, and the one constraint its
/// UPDATE can ever hit is `repositories_one_task_prefix`, so here this
/// specifically means "another repository already holds this prefix" --
/// retry with a different candidate rather than propagate.
fn is_unique_violation(err: &rusqlite::Error) -> bool {
    matches!(err, rusqlite::Error::SqliteFailure(e, _) if e.code == ErrorCode::ConstraintViolation)
}

/// How a repository registered before the board got its prefix, in the
/// transaction `migration_0012_every_board_has_a_prefix` runs in: derived from
/// its name, with a digit appended until no other repository holds it.
///
/// Only that migration calls this now. Since migration 0015 a prefix is a
/// workspace's, and `workspaces::free_prefix` is the same rule over
/// workspaces; this one stays because a database older than 0012 still runs
/// 0012 on its way to the current schema.
///
/// Inside a transaction the retry still works: a constraint failure aborts
/// only the one `UPDATE` (SQLite's default `ABORT` resolution), not the
/// transaction around it.
///
/// `repo` is the row's id as stored, not a `Uuid`: the migration passes each
/// row's id through untouched rather than parsing it, so a row it cannot
/// parse is still given a prefix instead of stopping the store from opening.
///
/// Only a repository that has none yet is written: the `UPDATE` is guarded on
/// `task_key_prefix = ''`, so a claim that loses a race to another (two
/// first tasks created at once, say) returns the prefix the winner stored
/// rather than re-deriving one from a name that may have changed since.
pub(crate) fn claim_task_key_prefix(conn: &Connection, repo: &[u8], name: &str) -> rusqlite::Result<String> {
    let base = derive_prefix(name);

    let mut candidate = base.clone();
    let mut attempt = 1u32;
    loop {
        let outcome = conn.execute(
            "UPDATE repositories SET task_key_prefix = ?1, resource_version = resource_version + 1
             WHERE id = ?2 AND task_key_prefix = ''",
            params![candidate, repo],
        );
        match outcome {
            Ok(1) => return Ok(candidate),
            // Somebody else set it first (or the row is gone, which the
            // read below reports as the `NotFound` it is).
            Ok(_) => {
                return conn.query_row(
                    "SELECT task_key_prefix FROM repositories WHERE id = ?1",
                    params![repo],
                    |r| r.get(0),
                );
            }
            Err(e) if is_unique_violation(&e) => {
                attempt += 1;
                candidate = format!("{base}{attempt}");
            }
            Err(e) => return Err(e),
        }
    }
}

/// The next key under `prefix`: one more than the highest number any task on
/// the runner carries under it, in its key or in its former key.
///
/// Runner-wide rather than per workspace, and counting former keys, so a key
/// is never issued twice: not after a task moves to another workspace (it
/// keeps its key), not after a workspace renames its prefix away and back
/// (`bil-3` was minted, `pay` came and went, the next `bil` is `bil-4`), and
/// not after migration 0012 renamed `-3` to `ov-3` and kept `-3` as a former
/// key. The one number that can come back is the top one, if the task holding
/// it is deleted: there is deliberately no stored high-water mark.
///
/// A plain aggregate query always returns exactly one row, even when nothing
/// matches: it is `MAX` that comes back NULL, not the row that goes missing.
pub(crate) fn next_key_under(conn: &Connection, prefix: &str) -> rusqlite::Result<String> {
    let max: Option<i64> = conn.query_row(
        "SELECT MAX(n) FROM (
             SELECT CAST(SUBSTR(key, LENGTH(?1) + 2) AS INTEGER) AS n
               FROM tasks WHERE key LIKE ?1 || '-%'
             UNION ALL
             SELECT CAST(SUBSTR(former_key, LENGTH(?1) + 2) AS INTEGER)
               FROM tasks WHERE former_key LIKE ?1 || '-%')",
        params![prefix],
        |r| r.get(0),
    )?;
    Ok(format!("{prefix}-{}", max.unwrap_or(0) + 1))
}

/// Which tasks a listing covers: one board, or every board in a repository.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskScope {
    Workspace(Uuid),
    Repository(Uuid),
}

impl TaskScope {
    /// The WHERE clause and its one parameter, for a query reading `FROM
    /// tasks` unaliased.
    fn clause(self) -> (&'static str, Vec<u8>) {
        match self {
            TaskScope::Workspace(id) => ("workspace_id = ?1", uuid_blob(id)),
            TaskScope::Repository(id) => ("repository_id = ?1", uuid_blob(id)),
        }
    }
}

impl Store {
    /// The next key this workspace would issue: `<prefix>-<n>`. See
    /// `next_key_under` for how `n` is counted.
    ///
    /// The prefix is the workspace's own, read from its row, never derived
    /// from a name; see this module's doc for why.
    pub fn next_task_key(&self, workspace: Uuid) -> Result<String> {
        let prefix = self.get_workspace(workspace)?.task_prefix;
        next_key_under(&self.conn(), &prefix).map_err(map_err)
    }
}

/// Unix milliseconds, now.
///
/// The rest of this crate takes the clock from its caller --
/// `create_repository_root` and `mark_reviewed` both do -- and the board
/// deliberately does not. `status_since` and a note's `at` say when a task
/// actually moved, and moving one is meant to be driven from the wire, where
/// a timestamp parameter would be a clock a client could set.
pub(crate) fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The character `search_notes` uses to mark an escaped wildcard in its
/// `LIKE` pattern -- SQLite's default `LIKE` treats `%` and `_` as wildcards
/// with no way to write a literal one, which is exactly the character a
/// person searching this tool's own history is likeliest to type: a table
/// name (`task_notes`, underscore and all) or a percentage (`50%`).
const LIKE_ESCAPE: char = '\\';

/// Rewrites `raw` so every `%`, `_`, and literal `\` in it is prefixed with
/// `LIKE_ESCAPE`, and so a `LIKE ... ESCAPE '\'` pattern built by wrapping the
/// result in a leading and trailing `%` matches `raw` as literal text, not as
/// a pattern with its own wildcards. `search_notes` is the only caller: a
/// search for `50%` must not also match `"5000"`, and a search for
/// `task_notes` must not also match `"taskXnotes"` -- a search that quietly
/// widens is worse than one that finds nothing, because the person reading
/// the results has no way to tell it happened.
fn escape_like(raw: &str) -> String {
    raw.replace(LIKE_ESCAPE, "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// `Task::updated_at` as SQL, for the query that filters and sorts on it
/// (`list_tasks_stale_for`) as well as the column list that reads it. A macro
/// so both are the same literal: the staleness view and the card must
/// measure from one clock, and two copies of the expression are two clocks.
macro_rules! updated_at_sql {
    () => {
        "max(created_at, status_since, coalesce(edited_at, 0), \
             coalesce((SELECT max(n.at) FROM task_notes n \
                        WHERE n.task_id = tasks.id AND n.kind != 'created'), 0))"
    };
}
pub(crate) const UPDATED_AT: &str = updated_at_sql!();

/// Every column of `tasks` that `row_to_task` reads, in its order. Named once
/// because several queries share it and a drifting column order is a silent
/// field swap rather than a compile error.
///
/// The last one is not a column: it is `Task::updated_at`, derived here on
/// every read as the latest of the four things that change a card -- being
/// filed, a status move (`status_since`), a note (`task_notes.at`), and a
/// revision (`edited_at`, see `migration_0013_task_edited_at`). Derived rather
/// than stored so that no write path can forget to move it: every note and
/// every move already records its own time, and a second copy of that time
/// is a second thing to keep in step.
///
/// The `created` note is left out, and that is load-bearing. `create_task`
/// stamps the row and its `Created` note with two reads of the clock, so the
/// note can land a millisecond after `created_at` -- and a card nothing has
/// happened to would then read "Updated just now" instead of "Added".
///
/// `coalesce`, because SQLite's many-argument `max` is NULL when any argument
/// is: a task never revised (`edited_at` NULL) or with no notes but its
/// creation must still have an answer. Every query using this reads `FROM
/// tasks` unaliased, which is what `tasks.id` in the subquery names.
/// `task_notes_by_task (task_id, at)` keeps the subquery to one task's notes.
const TASK_COLUMNS: &str = concat!(
    "id, repository_id, key, title, status, status_since, \
     intent, acceptance, constraints, labels, worktree_id, resource_version, created_at, \
     workspace_id, wait_kind, wait_line, wait_until, wait_event, wait_since, ",
    updated_at_sql!()
);

/// `Store::open_tasks_in_worktree`'s query, one copy for it and for the test
/// that checks it is served by an index.
fn open_tasks_sql() -> String {
    format!(
        "SELECT {TASK_COLUMNS} FROM tasks
          WHERE worktree_id = ?1 AND status NOT IN (?2, ?3)
          ORDER BY created_at, rowid"
    )
}

/// The same, for `row_to_task_note`.
const NOTE_COLUMNS: &str = "id, task_id, kind, actor, at, body, extra, supersedes";

/// The one place `task_notes` is ever written.
///
/// Takes a `&Connection` rather than reaching for the store's own so that
/// `create_task` and `set_task_status` can call it inside their transactions,
/// which is what makes a row and the note recording it land together or not
/// at all.
///
/// There is no matching update helper, and there must never be one. The table
/// carries triggers that refuse an UPDATE outright and refuse a DELETE while
/// the note's task still exists, so an edit path could not work even if
/// somebody wrote one; correcting the record is `add_note_superseding`.
pub(crate) fn insert_note(
    conn: &Connection,
    task: Uuid,
    kind: NoteKind,
    actor: Actor,
    body: &str,
    extra: &serde_json::Value,
    supersedes: Option<Uuid>,
) -> Result<TaskNote> {
    let note = TaskNote {
        id: Uuid::now_v7(),
        task_id: task,
        kind,
        actor,
        at: now_millis(),
        body: body.to_string(),
        extra: extra.clone(),
        supersedes,
    };
    conn.execute(
        "INSERT INTO task_notes (id, task_id, kind, actor, at, body, extra, supersedes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            uuid_blob(note.id),
            uuid_blob(note.task_id),
            note.kind.as_str(),
            note.actor.to_string(),
            note.at,
            note.body,
            note.extra.to_string(),
            note.supersedes.map(uuid_blob),
        ],
    )
    .map_err(map_err)?;
    Ok(note)
}

/// Move a task from `from` to `to` inside a caller's transaction: the row,
/// what the move does to its wait and subagents (`waits::after_move`), and
/// the `StatusChange` note saying so.
pub(crate) fn move_in(
    tx: &Connection,
    task: Uuid,
    from: TaskStatus,
    to: TaskStatus,
    actor: Actor,
    now: i64,
) -> Result<(TaskNote, crate::waits::Moved)> {
    tx.execute(
        "UPDATE tasks SET status = ?1, status_since = ?2 WHERE id = ?3",
        params![to.as_str(), now, uuid_blob(task)],
    )
    .map_err(map_err)?;
    let after = crate::waits::after_move(tx, task, from, to)?;
    let mut extra = json!({ "from": from.as_str(), "to": to.as_str() });
    after.annotate(&mut extra);
    let body = format!("moved from {} to {}", from.as_str(), to.as_str());
    let moved = insert_note(tx, task, NoteKind::StatusChange, actor, &body, &extra, None)?;
    Ok((moved, after))
}

/// Insert a complete card and its creation note in the caller's transaction.
pub(crate) fn insert_task(tx: &Connection, workspace: &Workspace, update: &TaskUpdate, actor: Actor) -> Result<Task> {
    let key = next_key_under(tx, &workspace.task_prefix).map_err(map_err)?;
    let now = now_millis();
    let task = Task {
        id: Uuid::now_v7(),
        key,
        repository_id: workspace.repository_id,
        workspace_id: workspace.id,
        title: update.title.clone(),
        status: TaskStatus::Backlog,
        status_since: now,
        intent: update.intent.clone(),
        acceptance: update.acceptance.clone(),
        constraints: update.constraints.clone(),
        worktree_id: update.worktree_id,
        labels: update.labels.clone(),
        resource_version: 1,
        created_at: now,
        // Equal, so a card nothing else has happened to reads "Added".
        updated_at: now,
        wait: None,
    };

    tx.execute(
        "INSERT INTO tasks
         (id, repository_id, workspace_id, key, title, status, status_since, created_at,
          resource_version, intent, acceptance, constraints, labels, worktree_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10, ?11, ?12, ?13)",
        params![
            uuid_blob(task.id),
            uuid_blob(task.repository_id),
            uuid_blob(task.workspace_id),
            task.key,
            task.title,
            task.status.as_str(),
            task.status_since,
            now,
            task.intent,
            acceptance_to_json(&task.acceptance),
            strings_to_json(&task.constraints),
            strings_to_json(&task.labels),
            task.worktree_id.map(uuid_blob),
        ],
    )
    .map_err(map_err)?;
    insert_note(tx, task.id, NoteKind::Created, actor, &task.title, &json!({}), None)?;
    Ok(task)
}

impl Store {
    // ---- the task row: current understanding ----

    /// A new task on `workspace`'s board, in the backlog, carrying the
    /// workspace's next key.
    ///
    /// The key is counted inside the transaction that writes the row, on the
    /// store's one connection, so two creations cannot both take it.
    ///
    /// `actor` is recorded as the first entry in the record. The row has no
    /// author column -- who made a task is history, not current understanding,
    /// and history lives in notes.
    pub fn create_task(&self, workspace: Uuid, title: &str, actor: Actor) -> Result<Task> {
        let update = TaskUpdate { title: title.to_string(), intent: String::new(), acceptance: Vec::new(), constraints: Vec::new(), labels: Vec::new(), worktree_id: None };
        self.create_task_complete(workspace, &update, actor)
    }

    /// Create a card with its initial understanding and creation note.
    pub fn create_task_complete(&self, workspace: Uuid, update: &TaskUpdate, actor: Actor) -> Result<Task> {
        let workspace = self.get_workspace(workspace)?;
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(map_err)?;
        let task = insert_task(&tx, &workspace, update, actor)?;
        tx.commit().map_err(map_err)?;
        Ok(task)
    }

    pub fn get_task(&self, task: Uuid) -> Result<Task> {
        self.conn()
            .query_row(
                &format!("SELECT {TASK_COLUMNS} FROM tasks WHERE id = ?1"),
                params![uuid_blob(task)],
                row_to_task,
            )
            .map_err(map_err)
    }

    /// Every task whose lane is `worktree` and which is neither Done nor
    /// Cancelled, in the order they were filed: what `Worktree.open_tasks`
    /// carries, so a row can name its task without a board read.
    pub fn open_tasks_in_worktree(&self, worktree: Uuid) -> Result<Vec<Task>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&open_tasks_sql())
            .map_err(map_err)?;
        let rows = stmt
            .query_map(
                params![uuid_blob(worktree), TaskStatus::Done.as_str(), TaskStatus::Cancelled.as_str()],
                row_to_task,
            )
            .map_err(map_err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)
    }

    /// Every task whose key is `key`, on one board or on all of them.
    ///
    /// The lookup a person's `fc-42` deserves. Resolving a key had exactly one
    /// route -- `list_tasks` on every registered repository, then a string
    /// compare over every row's key -- which read each board's whole contents,
    /// intent and acceptance and constraints and all, to answer a question
    /// `UNIQUE (repository_id, key)` already indexes. `farcooler task block`
    /// paid it twice, once per end of the edge.
    ///
    /// `repository: None` asks every board, which is not the same question as
    /// asking one.
    ///
    /// A key a task USED to answer to is still its key here: `former_key`,
    /// which `migration_0012_every_board_has_a_prefix` wrote when it gave a
    /// prefixless board its prefix and renamed `-3` to `ov-3`. The old key
    /// is in notes nobody may rewrite, in an agent pane's `FARCOOLER_TASK`
    /// from before the upgrade, and in people's heads, so it keeps
    /// resolving rather than any of those being chased down. A former key
    /// always starts with `-` and a current one never does, so the two can
    /// never name two different tasks on one board.
    ///
    /// A list rather than an `Option`, and the reason is narrower than it
    /// looks. A runner that has always worked cannot mint the same key twice:
    /// a workspace's prefix is unique on the runner, every key is
    /// `<prefix>-<n>`, and `n` is counted across the whole runner (see
    /// `next_key_under`). Former keys can collide, though: two boards that
    /// were both prefixless each had a `-1`, and asked without a board, `-1`
    /// still names two tasks. So the shape here lets a caller REFUSE an
    /// ambiguous key rather than pick from it, because picking is how a write
    /// lands on the wrong board and nobody notices for days.
    ///
    /// `COLLATE NOCASE`, because `FC-42` is the same ticket as `fc-42` to
    /// everyone but a database, and the one caller there is already lowercased
    /// both sides before comparing.
    ///
    /// Ordered like `list_tasks`, for the same reason: a listing read twice
    /// reads the same both times.
    pub fn tasks_with_key(&self, repository: Option<Uuid>, key: &str) -> Result<Vec<Task>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM tasks
                  WHERE (key = ?1 COLLATE NOCASE OR former_key = ?1 COLLATE NOCASE)
                    AND (?2 IS NULL OR repository_id = ?2)
                  ORDER BY created_at, rowid"
            ))
            .map_err(map_err)?;
        let rows = stmt
            .query_map(params![key, repository.map(uuid_blob)], row_to_task)
            .map_err(map_err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)
    }

    /// Every task on one board, or on every board in a repository,
    /// optionally narrowed to one status.
    ///
    /// Manual board order, with unplaced cards following in filing order.
    pub fn list_tasks(&self, scope: TaskScope, status: Option<TaskStatus>) -> Result<Vec<Task>> {
        let (within, id) = scope.clause();
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM tasks {BOARD_ORDER_JOIN}
                  WHERE {within} AND (?2 IS NULL OR status = ?2)
                  ORDER BY {BOARD_ORDER}"
            ))
            .map_err(map_err)?;
        let rows = stmt
            .query_map(params![id, status.map(TaskStatus::as_str)], row_to_task)
            .map_err(map_err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)
    }

    /// Revise what is currently understood about a task.
    ///
    /// Writes no note, deliberately. This is the mutable half of the design:
    /// intent and acceptance are meant to be rewritten as understanding
    /// improves, and a log entry per wording change would bury the reasoning
    /// the record exists to keep.
    ///
    /// Version-checked, unlike `set_task_status` below: two clients revising
    /// the same fields must not both believe they won, while a status move
    /// touches none of these fields and so is deliberately allowed to happen
    /// underneath a revision in flight.
    ///
    /// A revision that changes a field dates itself in `edited_at`, which is
    /// what moves the card's `updated_at`. Every field `TaskUpdate` carries
    /// counts, `worktree_id` included: linking a card to a lane, or
    /// unlinking it, is a change to the card, and the dispatch that links one
    /// moves it at the same moment anyway. One that changes nothing -- a
    /// client writing back exactly what it read -- still bumps the version
    /// (the write happened) but leaves the date alone: "Updated 2m ago" on a
    /// card nobody changed is a small lie on every card a script touches.
    pub fn update_task(
        &self,
        task: Uuid,
        expected_version: u64,
        update: &TaskUpdate,
    ) -> Result<Task> {
        self.revise_task(task, expected_version, update, true)
    }

    /// The rest of a task `create_task` has just made, which is not an update.
    ///
    /// `task.create` is two store calls -- `create_task` writes the title and
    /// the `Created` note, and the intent, acceptance and the rest follow as
    /// a revision (see `task_ops::create`). Through `update_task` that second
    /// write would date itself a millisecond after creation, and every card
    /// filed with an intent would read "Updated just now" from the moment it
    /// appeared. The same write, undated.
    ///
    /// Version-checked like `update_task`, so it cannot land on a task that
    /// something else has revised in between. And refused outright for any
    /// version but 1, the one `create_task` hands back: `pub` because the
    /// daemon is another crate, this would otherwise be an undated edit
    /// available to any caller, and a card revised through it would go on
    /// reading "Added" forever.
    pub fn fill_in_new_task(
        &self,
        task: Uuid,
        expected_version: u64,
        update: &TaskUpdate,
    ) -> Result<Task> {
        if expected_version != 1 {
            return Err(DomainError::InvalidArgument { what: "expected_version" });
        }
        self.revise_task(task, expected_version, update, false)
    }

    fn revise_task(
        &self,
        task: Uuid,
        expected_version: u64,
        update: &TaskUpdate,
        dated: bool,
    ) -> Result<Task> {
        // `IS` rather than `=`: `worktree_id` is nullable, and `NULL = NULL`
        // is NULL, which would read an unchanged empty lane as a change.
        self.run_versioned(
            "UPDATE tasks
                SET edited_at = CASE
                        WHEN ?10 AND NOT (title IS ?1 AND intent IS ?2 AND acceptance IS ?3
                                          AND constraints IS ?4 AND labels IS ?5
                                          AND worktree_id IS ?6)
                        THEN ?11 ELSE edited_at END,
                    title = ?1, intent = ?2, acceptance = ?3, constraints = ?4, labels = ?5,
                    worktree_id = ?6, resource_version = ?7
              WHERE id = ?8 AND resource_version = ?9",
            &[
                &update.title,
                &update.intent,
                &acceptance_to_json(&update.acceptance),
                &strings_to_json(&update.constraints),
                &strings_to_json(&update.labels),
                &update.worktree_id.map(uuid_blob),
                &(expected_version as i64 + 1),
                &uuid_blob(task),
                &(expected_version as i64),
                &dated,
                &now_millis(),
            ],
            "SELECT 1 FROM tasks WHERE id = ?1",
            &[&uuid_blob(task)],
        )?;
        self.get_task(task)
    }

    /// Move a task, and record the move in the same transaction.
    ///
    /// A status change that failed to record itself would be a hole in the log
    /// exactly where it matters, so the row and its `StatusChange` note are
    /// one write.
    ///
    /// Unversioned, unlike `update_task`, and it does not bump
    /// `resource_version` either -- the same answer `add_note` gives, for the
    /// same reason. `TaskUpdate` carries no status, so a move and a revision
    /// touch disjoint fields and neither can lose the other's work; a version
    /// bump here would only fail a manager's in-flight `update_task` because
    /// an agent moved the task meanwhile, which is a conflict about nothing.
    ///
    /// The cost is real and is paid elsewhere: a client that refetches only
    /// when `resource_version` moves will not see a status change, so the
    /// change signal for a status move has to be an announced event rather
    /// than the version.
    ///
    /// Setting the status a task already has does nothing at all -- no row
    /// write, no note. `status_since` answers "how long has this sat here",
    /// and re-asserting a status is not sitting somewhere new.
    pub fn set_task_status(&self, task: Uuid, status: TaskStatus, actor: Actor) -> Result<Task> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(map_err)?;
        crate::workflow_projection::refuse_if_owned(&tx, task)?;

        let existing: Task = tx
            .query_row(
                &format!("SELECT {TASK_COLUMNS} FROM tasks WHERE id = ?1"),
                params![uuid_blob(task)],
                row_to_task,
            )
            .optional()
            .map_err(map_err)?
            .ok_or(DomainError::NotFound)?;

        if existing.status == status {
            return Ok(existing);
        }

        let now = now_millis();
        let (moved, after) = move_in(&tx, task, existing.status, status, actor, now)?;
        tx.commit().map_err(map_err)?;

        // What `TASK_COLUMNS` would derive on a re-read: the move's note is
        // the newest thing on the card, and it read the clock after `now`.
        let updated_at = existing.updated_at.max(now).max(moved.at);
        let wait = if after.wait_cleared.is_some() { None } else { existing.wait };
        Ok(Task { status, status_since: now, updated_at, wait, ..existing })
    }

    // ---- the notes: the record of how it got there ----

    /// Append one entry to a task's record.
    ///
    /// There is no counterpart that changes an entry already there. That is
    /// the whole design: an edited decision is indistinguishable from a
    /// decision that was always that way, which makes the log worth nothing
    /// exactly when somebody leans on it.
    pub fn add_note(
        &self,
        task: Uuid,
        kind: NoteKind,
        actor: Actor,
        body: &str,
        extra: serde_json::Value,
    ) -> Result<TaskNote> {
        self.append(task, kind, actor, body, extra, None)
    }

    /// Correct the record: a NEW entry, naming the one it replaces.
    ///
    /// Both entries stay readable forever. "We decided X, then learned better
    /// and decided Y" is a thing a reader in three weeks needs to see, and an
    /// in-place edit would have shown them only Y.
    ///
    /// The superseded note must be on the same task and of the same kind. The
    /// column's foreign key only proves it exists somewhere.
    ///
    /// Same task, because a note correcting another task's history reads as a
    /// correction and is not one. Same kind, because the superseded note
    /// carries no back-pointer -- the only marker that a decision was
    /// retracted lives on the newer note, so a `Progress` note superseding a
    /// `Decision` would leave `notes_for(t, Some(Decision))` returning a
    /// retracted decision with nothing in the result set saying so.
    pub fn add_note_superseding(
        &self,
        task: Uuid,
        kind: NoteKind,
        actor: Actor,
        body: &str,
        extra: serde_json::Value,
        supersedes: Uuid,
    ) -> Result<TaskNote> {
        let superseded: Option<(Vec<u8>, String)> = self
            .conn()
            .query_row(
                "SELECT task_id, kind FROM task_notes WHERE id = ?1",
                params![uuid_blob(supersedes)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(map_err)?;
        let matches = superseded.is_some_and(|(owner, was)| {
            owner == task.as_bytes().as_slice() && was == kind.as_str()
        });
        if !matches {
            return Err(DomainError::InvalidArgument { what: "supersedes" });
        }
        self.append(task, kind, actor, body, extra, Some(supersedes))
    }

    /// The shared body of the two appenders, and the only caller of
    /// `insert_note` outside a transaction.
    ///
    /// `StatusChange` and `Created` are refused here. Both are written by the
    /// transactions that actually move a task, and this pair of appenders is
    /// meant to be the surface a client reaches: a caller appending a
    /// `StatusChange` whose `from` and `to` no status change ever produced
    /// would be writing a lie into a log whose entire claim is that a move is
    /// recorded rather than inferred.
    fn append(
        &self,
        task: Uuid,
        kind: NoteKind,
        actor: Actor,
        body: &str,
        extra: serde_json::Value,
        supersedes: Option<Uuid>,
    ) -> Result<TaskNote> {
        if matches!(kind, NoteKind::StatusChange | NoteKind::Created | NoteKind::Wait | NoteKind::Worker | NoteKind::Unknown) {
            return Err(DomainError::InvalidArgument { what: "kind" });
        }
        let written = insert_note(&self.conn(), task, kind, actor, body, &extra, supersedes);
        match written {
            // A note whose task is gone fails on the foreign key, which maps
            // to a version conflict -- a sentence telling somebody to retry
            // something that can never work. It is a missing task, and it
            // should say so.
            Err(DomainError::ResourceConflict) if self.get_task(task).is_err() => {
                Err(DomainError::NotFound)
            }
            other => other,
        }
    }

    /// A task's record, oldest first, optionally narrowed to one kind.
    ///
    /// Oldest first because the record is read to follow how understanding
    /// moved, and `rowid` breaks a tie between two notes written in the same
    /// millisecond so that order is the order they were appended in.
    ///
    /// Narrowing is what makes the split pay: `notes_for(t, Some(Decision))`
    /// answers "why is it like this" without reading a wall of progress
    /// chatter.
    pub fn notes_for(&self, task: Uuid, kind: Option<NoteKind>) -> Result<Vec<TaskNote>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {NOTE_COLUMNS} FROM task_notes
                  WHERE task_id = ?1 AND (?2 IS NULL OR kind = ?2)
                  ORDER BY at, rowid"
            ))
            .map_err(map_err)?;
        let rows = stmt
            .query_map(params![uuid_blob(task), kind.map(NoteKind::as_str)], row_to_task_note)
            .map_err(map_err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)
    }

    /// Up to `limit` of a task's notes older than `before`, newest first, and
    /// whether older ones remain (ov-1766).
    ///
    /// The cursor is a note, not an offset: a note appended between two reads
    /// moves every offset and no cursor. "Older" is the order `notes_for`
    /// reads in, `(at, rowid)`, so two reads of one record agree. A `before`
    /// that is not one of this task's notes (or not one that matches `kind`)
    /// is `InvalidArgument`, because a cursor that names nothing would
    /// otherwise answer the newest page again and loop the reader.
    pub fn notes_page(
        &self,
        task: Uuid,
        before: Option<Uuid>,
        limit: usize,
        kind: Option<NoteKind>,
    ) -> Result<(Vec<TaskNote>, bool)> {
        let conn = self.conn();
        let (at, rowid): (i64, i64) = match before {
            None => (i64::MAX, i64::MAX),
            Some(note) => conn
                .query_row(
                    "SELECT at, rowid FROM task_notes WHERE id = ?1 AND task_id = ?2",
                    params![uuid_blob(note), uuid_blob(task)],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(map_err)?
                .ok_or(DomainError::InvalidArgument { what: "before" })?,
        };
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {NOTE_COLUMNS} FROM task_notes
                  WHERE task_id = ?1 AND (?2 IS NULL OR kind = ?2) AND (at, rowid) < (?3, ?4)
                  ORDER BY at DESC, rowid DESC LIMIT ?5"
            ))
            .map_err(map_err)?;
        let rows = stmt
            .query_map(
                params![uuid_blob(task), kind.map(NoteKind::as_str), at, rowid, limit as i64 + 1],
                row_to_task_note,
            )
            .map_err(map_err)?;
        let mut notes = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)?;
        let more = notes.len() > limit;
        notes.truncate(limit);
        Ok((notes, more))
    }

    // ---- blocking ----

    /// Record that `task` cannot proceed until `blocked_by` does, and why.
    ///
    /// An upsert, and idempotent like `unblock` below. `task_blocks` is keyed
    /// `PRIMARY KEY (task_id, blocked_by)`, so blocking a pair that is
    /// already blocked conflicts on that key; `ON CONFLICT DO UPDATE` takes
    /// the new reason rather than refusing. The row keeps its `rowid`, so a
    /// correction does not move the edge to the end of `blocks_for`'s
    /// listing.
    ///
    /// This was once a plain `INSERT`, which meant a caller correcting a
    /// `reason` got the constraint violation `map_err` turns into
    /// `ResourceConflict` -- read by a client as "this changed while you were
    /// reading it, read it again and reapply," advice that could never
    /// succeed however many times it was followed. A verb named `set_` that
    /// refuses a re-set is surprising on its own.
    ///
    /// The append-only rule this store keeps elsewhere protects the RECORD --
    /// `task_notes`, where a correction is a new note that `supersedes` an
    /// old one and both survive. A block is not a record; it is current
    /// understanding of what a task is waiting on, and current understanding
    /// is meant to be revisable in place. The reason a block was written is
    /// not history worth keeping once it is known to be wrong.
    ///
    /// `reason` is an `Option` because "correct this reason" and "re-assert
    /// this block" are different intents and the second one must not destroy
    /// the first one's words. `None` leaves whatever reason is on the edge
    /// standing (`DO UPDATE SET reason = COALESCE(?3, reason)` -- the bound
    /// NULL falls through to the column's own value); `Some("")` clears it,
    /// because that is a caller saying so; `Some(words)` replaces it.
    ///
    /// This was briefly `SET reason = excluded.reason` against a `&str`, with
    /// the CLI handing it `reason.unwrap_or_default()`. Re-blocking a pair
    /// without `--reason` therefore wrote `""` over a reason someone had
    /// taken the trouble to write. Before the upsert that same call was
    /// refused outright, so the words were safe by accident; the upsert
    /// removed the accident without putting anything in its place.
    ///
    /// Note that `excluded.reason` is NOT usable in the update: the insert
    /// half has to spell `COALESCE(?3, '')` because the column is
    /// `NOT NULL DEFAULT ''` (see `migrate.rs`), so `excluded.reason` on an
    /// absent reason would read `''` and clear the row -- which is the exact
    /// bug. The update half binds `?3` again, unflattened.
    ///
    /// A FIRST block with no reason still writes `''` rather than NULL. The
    /// column is `NOT NULL`, `TaskBlock::reason` is a `String`, and the READ
    /// side of the wire (`TaskBlock`, not `TaskBlockSet`) is a plain
    /// `string`; NULL would need a migration that relaxed a constraint --
    /// not additive -- and an `Option` through the whole read path, to draw
    /// a distinction no reader could see. "No reason" and "an
    /// empty reason" are the same fact once written; the difference this
    /// function cares about is between the two only at the moment of WRITING,
    /// and that is what the `Option` argument carries.
    ///
    /// Refuses a `blocked_by` that names no task, in its own words. Both ids
    /// are checked before anything is written, but they answer differently:
    /// `task` is the row being written and answers `NotFound`, while
    /// `blocked_by` is an argument this write carries and answers
    /// `InvalidArgument { what: "blocked_by" }`, so a caller can tell which of
    /// the two it got wrong. Left to the foreign key it arrived as
    /// `ResourceConflict` -- "read it again and reapply the change", which is
    /// advice that loops forever.
    ///
    /// Refuses a cycle. Before inserting, this walks the graph forward from
    /// `blocked_by` -- what `blocked_by` itself is blocked on, and what
    /// blocks THAT, and so on -- and refuses the moment the walk reaches
    /// `task`. A self-block (`task == blocked_by`) needs no separate check:
    /// the walk starts at `blocked_by` and the very first node it looks at
    /// is `task` itself.
    ///
    /// A cycle is a deadlock the manager would never resolve, and it would
    /// present as a queue that quietly stopped moving rather than as an
    /// error -- so this is checked here, once, rather than left for whatever
    /// eventually reads the graph to notice.
    ///
    /// The whole check-then-insert runs inside one transaction, holding the
    /// store's single connection for its duration: two `set_block` calls
    /// racing each other must not both walk the graph before either has
    /// written its edge, which is the one way a real cycle could slip past a
    /// check that only ever looked at a still-clean graph.
    ///
    /// The walk itself is bounded by the number of tasks in `task`'s OWN
    /// repository, read fresh inside this same transaction, so a corrupt or
    /// enormous graph cannot hang the daemon -- past that many distinct
    /// tasks visited, the walk gives up and refuses rather than keep going.
    ///
    /// That bound is narrower than it sounds. `task_blocks`' foreign keys
    /// (see `migrate.rs`) only guarantee both ids name real rows in `tasks`
    /// -- nothing constrains `task` and `blocked_by` to the same repository,
    /// and this function does not check that itself. A block whose chain
    /// wanders into a second repository's tasks is therefore a graph this
    /// function CAN write, and if that wandering pushes the walk past `task`'s
    /// own repository's task count, a legitimate acyclic chain can be refused
    /// as a cycle. Fixing that -- a schema constraint requiring both ends of
    /// a block to share a repository, a same-repository check here, or
    /// widening the bound to every task the runner holds -- is a design
    /// decision for this plan's owner, not one this function has made.
    pub fn set_block(&self, task: Uuid, blocked_by: Uuid, reason: Option<&str>) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(map_err)?;

        let repository_id: Vec<u8> = tx
            .query_row(
                "SELECT repository_id FROM tasks WHERE id = ?1",
                params![uuid_blob(task)],
                |r| r.get(0),
            )
            .optional()
            .map_err(map_err)?
            .ok_or(DomainError::NotFound)?;
        // `blocked_by` is checked HERE rather than left to the foreign key,
        // and what turns on it is whether the refusal can be acted on.
        // `task_blocks.blocked_by REFERENCES tasks(id)` does catch this -- but
        // as a constraint violation, which `error::map_err` maps to
        // `ResourceConflict`, which a client renders as "this task changed
        // while you were reading it. read it again and reapply the change".
        // That is advice which loops forever: nothing changed, re-reading
        // shows the same thing, and reapplying fails identically. It is the
        // same unfollowable sentence the `COALESCE` fix removed from the other
        // half of this function.
        //
        // `InvalidArgument`, not `NotFound`, and the line is between the
        // resource a call is ABOUT and an argument it carries. `task` above is
        // the row being written and answers `NotFound` when it is not there,
        // the way `Rpc::target` does. `blocked_by` is a reference this write
        // takes, the way `optional_id(.., "worktree_id")` is -- and naming
        // the field is the only thing that lets a caller tell which of the two
        // ids it got wrong.
        let blocker_exists = tx
            .query_row("SELECT 1 FROM tasks WHERE id = ?1", params![uuid_blob(blocked_by)], |_| {
                Ok(())
            })
            .optional()
            .map_err(map_err)?
            .is_some();
        if !blocker_exists {
            return Err(DomainError::InvalidArgument { what: "blocked_by" });
        }

        let task_count: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM tasks WHERE repository_id = ?1",
                params![repository_id],
                |r| r.get(0),
            )
            .map_err(map_err)?;

        if blocking_walk_reaches(&tx, blocked_by, task, task_count as usize)? {
            return Err(DomainError::InvalidArgument { what: "cycle" });
        }

        // A ticket at rest keeps its blocks; the fence on `task_blocks` passes it (ov-965).
        tx.execute(
            "INSERT INTO task_blocks (task_id, blocked_by, reason) VALUES (?1, ?2, COALESCE(?3, ''))
             ON CONFLICT (task_id, blocked_by) DO UPDATE SET reason = COALESCE(?3, reason)",
            params![uuid_blob(task), uuid_blob(blocked_by), reason],
        )
        .map_err(map_err)?;
        tx.commit().map_err(map_err)?;
        Ok(())
    }

    /// Everything currently blocking `task`, one row per thing it is waiting
    /// on. `rowid` orders it, so a listing read twice reads the same both
    /// times -- the same reasoning `notes_for` and `list_tasks` follow.
    pub fn blocks_for(&self, task: Uuid) -> Result<Vec<TaskBlock>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!("SELECT {BLOCK_COLUMNS} FROM task_blocks WHERE task_id = ?1 ORDER BY rowid"))
            .map_err(map_err)?;
        let rows = stmt.query_map(params![uuid_blob(task)], row_to_task_block).map_err(map_err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)
    }

    /// Remove one block. Not an error if it was never there: whether it was
    /// resolved a moment ago by someone else or never existed, the state
    /// afterward -- `task` is not blocked on `blocked_by` -- is the same
    /// either way.
    pub fn unblock(&self, task: Uuid, blocked_by: Uuid) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(map_err)?;
        tx.execute("DELETE FROM task_blocks WHERE task_id = ?1 AND blocked_by = ?2", params![uuid_blob(task), uuid_blob(blocked_by)])
            .map_err(map_err)?;
        tx.commit().map_err(map_err)?;
        Ok(())
    }

    // ---- reads a manager can afford ----

    /// Every note across a whole repository whose body contains `query`
    /// LITERALLY, oldest first, optionally narrowed to one kind, each hit
    /// flagged with whether some other note supersedes it.
    ///
    /// `notes_for` answers "why is it like this" for one task whose key you
    /// already have. This is the read for "why did we do it this way," asked
    /// months later, about a task nobody remembers the key of -- the case the
    /// split between `tasks` and `task_notes` exists for.
    ///
    /// A `LIKE` over `body`, not FTS5: the volume here is a person's tasks on
    /// one runner, not a search engine's corpus, and a second index is a
    /// second thing that can drift from the rows it is supposed to mirror.
    ///
    /// `query` is escaped (`escape_like`) before it reaches the pattern, and
    /// the pattern carries an explicit `ESCAPE` clause: SQLite's `LIKE`
    /// otherwise treats `%` and `_` IN THE QUERY as wildcards too, so a
    /// search for `50%` would also match `"5000"`, and a search for
    /// `task_notes` would also match `"taskXnotes"` -- exactly the two kinds
    /// of term (a percentage, a table name) someone searching this tool's own
    /// history is likely to type. A search that quietly widens is worse than
    /// one that finds nothing, because nothing in the result tells the reader
    /// it happened.
    ///
    /// `NoteHit::superseded` answers "has this been revised," a narrower and
    /// much cheaper question than "what is the current word on this," which
    /// this function still cannot answer from its own result set: the flag is
    /// a correlated `EXISTS (SELECT 1 FROM task_notes WHERE supersedes =
    /// tn.id)`, true the moment ANY note names this one in its `supersedes`
    /// column, regardless of whether that retracting note's own body matches
    /// `query` -- a search for "sqlite" flags "use sqlite" as superseded even
    /// when the note that superseded it reads "use files after all" and would
    /// never itself have matched. What this cannot do is hand back the
    /// retracting note's text, or a chain more than one link long, without a
    /// second read: a caller that needs the actual current word, not just the
    /// fact that this one is stale, follows `task_id` back to `notes_for`.
    pub fn search_notes(
        &self,
        repository: Uuid,
        query: &str,
        kind: Option<NoteKind>,
    ) -> Result<Vec<NoteHit>> {
        let pattern = format!("%{}%", escape_like(query));
        let conn = self.conn();
        let mut stmt = conn
            .prepare(
                "SELECT tn.id, tn.task_id, tn.kind, tn.actor, tn.at, tn.body, tn.extra, tn.supersedes,
                        EXISTS (SELECT 1 FROM task_notes s WHERE s.supersedes = tn.id) AS superseded
                   FROM task_notes tn
                   JOIN tasks t ON t.id = tn.task_id
                  WHERE t.repository_id = ?1
                    AND tn.body LIKE ?2 ESCAPE '\\'
                    AND (?3 IS NULL OR tn.kind = ?3)
                  ORDER BY tn.at, tn.rowid",
            )
            .map_err(map_err)?;
        let rows = stmt
            .query_map(
                params![uuid_blob(repository), pattern, kind.map(NoteKind::as_str)],
                row_to_note_hit,
            )
            .map_err(map_err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)
    }

    /// Tasks in `scope` that have sat in their current status longer than
    /// `threshold`, oldest-sitting first.
    ///
    /// The failure mode this whole arrangement is built to surface is not an
    /// agent doing the wrong thing -- it is a task a manager assumed was in
    /// flight that stopped. `status_since` is on the row precisely so this
    /// never has to read a history to answer; see `set_task_status` for where
    /// that column is actually kept honest.
    ///
    /// Only `in_progress` and `in_review`, the rule every board draws
    /// (AgentKit's `TaskRow.staleness(at:)`, Android's `TaskRow.isStale`):
    /// the two statuses where an agent is meant to be working. `backlog` and
    /// `todo` wait their turn and are not expected to move, `needs_decision`
    /// waits on the owner, and `done` and `cancelled` sit still forever. A
    /// staleness view that listed a month-old backlog beside the one stalled
    /// lane is a view nobody reads (ov-28).
    ///
    /// Measured from `updated_at`, not `status_since`: a note or an edit is
    /// movement, so a card whose agent wrote ten minutes ago has not stopped,
    /// however long it has been in progress. The same clock the boards use
    /// ("Hasn’t moved in N days"), from the same expression, so this sweep
    /// and the cards never disagree about which card stopped.
    pub fn list_tasks_stale_for(&self, scope: TaskScope, threshold: Duration) -> Result<Vec<Task>> {
        let (within, id) = scope.clause();
        let cutoff = now_millis() - threshold.as_millis() as i64;
        let conn = self.conn();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM tasks
                  WHERE {within}
                    AND status IN ('in_progress', 'in_review')
                    AND {UPDATED_AT} < ?2
                  ORDER BY {UPDATED_AT}, rowid"
            ))
            .map_err(map_err)?;
        let rows = stmt
            .query_map(params![id, cutoff], row_to_task)
            .map_err(map_err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)
    }
}

/// Every column of `task_blocks`, in `row_to_task_block`'s order.
const BLOCK_COLUMNS: &str = "task_id, blocked_by, reason";

/// True if, starting at `start` and repeatedly following "what does this task
/// block on", the walk ever reaches `target`.
///
/// `limit` bounds the number of distinct tasks the walk will visit before
/// giving up and reporting a cycle rather than looping forever. See
/// `Store::set_block`'s doc: that bound is sized to `task`'s own repository,
/// and a chain that wanders into another repository's tasks can exhaust it
/// and be refused even when it is not actually a cycle.
fn blocking_walk_reaches(conn: &Connection, start: Uuid, target: Uuid, limit: usize) -> Result<bool> {
    let mut stack = vec![start];
    let mut seen = std::collections::HashSet::new();

    while let Some(node) = stack.pop() {
        if node == target {
            return Ok(true);
        }
        if !seen.insert(node) {
            continue;
        }
        if seen.len() > limit {
            // Past `task`'s own repository's task count. Almost always a
            // genuine cycle or a corrupt graph, but see `set_block`'s doc:
            // a chain that wanders into another repository's tasks can also
            // land here without being one, since nothing stops a block from
            // crossing repositories.
            return Ok(true);
        }

        let mut stmt = conn
            .prepare("SELECT blocked_by FROM task_blocks WHERE task_id = ?1")
            .map_err(map_err)?;
        let next = stmt
            .query_map(params![uuid_blob(node)], |r| get_uuid(r, 0))
            .map_err(map_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(map_err)?;
        stack.extend(next);
    }

    Ok(false)
}

#[cfg(test)]
impl Store {
    /// A repository, registered as the daemon registers one, bar its Main:
    /// `ensure_main_workspace` makes that, and the helpers below call it.
    pub(crate) fn register_repository_for_test(&self, name: &str) -> Uuid {
        let host = Uuid::now_v7();
        // A fresh path per call: `repository_roots.path` is globally unique,
        // and a fixture registering more than one repository (every
        // collision test does) must not trip that constraint itself.
        let path = format!("/repos/test-{}", Uuid::now_v7());
        let root = self.create_repository_root(host, &path, 0).expect("root");
        let repo = self
            .create_repository(host, root.id, name, &format!("{path}/.git"), "")
            .expect("repo");
        repo.id
    }

    pub(crate) fn rename_repository_for_test(&self, id: Uuid, new_name: &str) {
        let repo = self.get_repository(id).expect("repo");
        self.update_repository(id, repo.resource_version, new_name, &repo.canonical_git_dir, &repo.remote_summary)
            .expect("rename");
    }

    /// A task on `repo`'s Main whose key is whatever `next_task_key`
    /// currently says, so a test creating one and then asking for the next key
    /// exercises the exact same counting the real thing does.
    pub(crate) fn create_task_for_test(&self, repo: Uuid, title: &str) -> Uuid {
        let main = self.ensure_main_workspace(repo).expect("Main").id;
        let key = self.next_task_key(main).expect("key");
        let id = Uuid::now_v7();
        self.conn()
            .execute(
                "INSERT INTO tasks (id, repository_id, workspace_id, key, title, status, status_since,
                                    created_at, resource_version)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'backlog', 0, 0, 1)",
                params![uuid_blob(id), uuid_blob(repo), uuid_blob(main), key, title],
            )
            .expect("insert task");
        id
    }

    /// A card filed `ago` in the past and sitting in `status` ever since, with
    /// nothing on it: no note, no edit, no later move. The staleness view
    /// measures from `updated_at`, so an old-looking card needs every clock
    /// that feeds it to be old. Backdating `status_since` alone, which is how
    /// these tests used to age a card, leaves a fresh `created_at` and a fresh
    /// `status_change` note behind, and the card reads as moved just now.
    pub(crate) fn a_card_that_sat_for_test(
        &self,
        repo: Uuid,
        title: &str,
        status: TaskStatus,
        ago: Duration,
    ) -> Uuid {
        let main = self.ensure_main_workspace(repo).expect("Main").id;
        let key = self.next_task_key(main).expect("key");
        let id = Uuid::now_v7();
        let since = now_millis() - ago.as_millis() as i64;
        self.conn()
            .execute(
                "INSERT INTO tasks (id, repository_id, workspace_id, key, title, status, status_since,
                                    created_at, resource_version)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, 1)",
                params![uuid_blob(id), uuid_blob(repo), uuid_blob(main), key, title, status.as_str(), since],
            )
            .expect("insert a card that sat");
        id
    }

    /// A note carrying a caller-chosen `at`, not `now_millis()`'s.
    ///
    /// There is no UPDATE-based way to backdate a note, the way
    /// `a_card_that_sat_for_test` above ages a task row, and there cannot be one:
    /// `task_notes_forbid_update` (`migrate.rs`) refuses EVERY `UPDATE` on
    /// `task_notes` unconditionally, with no `WHEN` clause carving out a
    /// test-only column the way `task_notes_forbid_delete` carves out a
    /// note whose task is already gone. An `UPDATE ... SET at = ...` here
    /// would abort exactly the way `there_is_no_path_that_rewrites_a_note`
    /// proves a body rewrite does.
    ///
    /// An `INSERT` is not blocked, and gets a test the same fixture it
    /// needs: every note written through `add_note` alone has `at`
    /// (stamped by `now_millis()` at the moment of that note's own INSERT),
    /// `rowid` (assigned at INSERT, always increasing), and even its
    /// UUIDv7 `id` (also time-ordered) all increase together -- so no
    /// fixture built only from `add_note` can tell `search_notes`'s
    /// `ORDER BY tn.at, tn.rowid` apart from an implementation that instead
    /// orders by `rowid` or by `id`. This inserts a note directly, the way
    /// `create_task_for_test` inserts a task directly, with `at` chosen by
    /// the caller rather than the clock -- letting a test put two notes'
    /// `rowid` order and `at` order in disagreement, which nothing written
    /// through the crate's own API can ever produce.
    pub(crate) fn insert_note_with_at_for_test(
        &self,
        task: Uuid,
        kind: NoteKind,
        body: &str,
        at: i64,
    ) -> Uuid {
        let id = Uuid::now_v7();
        self.conn()
            .execute(
                "INSERT INTO task_notes (id, task_id, kind, actor, at, body, extra)
                 VALUES (?1, ?2, ?3, 'user', ?4, ?5, '{}')",
                params![uuid_blob(id), uuid_blob(task), kind.as_str(), at, body],
            )
            .expect("insert note with chosen at");
        id
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::models::AcceptanceItem;

    #[test]
    fn a_prefix_is_letters_from_the_name_lowercased() {
        assert_eq!(derive_prefix("Far Cooler"), "fc");
        assert_eq!(derive_prefix("overnight"), "ov");
        assert_eq!(derive_prefix("my-web-app"), "mwa");
    }

    /// A name with nothing usable in it still needs a key.
    #[test]
    fn a_name_with_no_letters_falls_back_rather_than_producing_an_empty_prefix() {
        assert!(!derive_prefix("---").is_empty());
        assert!(!derive_prefix("").is_empty());
    }

    /// `repo`'s Main, made if need be.
    fn main_of(store: &Store, repo: Uuid) -> Uuid {
        store.ensure_main_workspace(repo).expect("Main").id
    }

    /// The reason the prefix is stored and not computed on read.
    ///
    /// A prefix derived on every read changes when a repository is renamed,
    /// and every key ever written into a note, spoken aloud, or pasted into a
    /// prompt stops resolving. Keys are the one identifier in this system that
    /// leaves the database.
    #[test]
    fn renaming_a_repository_does_not_change_its_task_keys() {
        let store = Store::open_in_memory().expect("store");
        let repo = store.register_repository_for_test("Far Cooler");
        let main = main_of(&store, repo);
        let before = store.next_task_key(main).expect("key");
        store.rename_repository_for_test(repo, "Something Else");
        let after = store.next_task_key(main).expect("key");
        assert_eq!(before, "fc-1");
        assert_eq!(after, before, "the prefix is Main's, once, forever");
    }

    /// A worktree's open tasks are read on every fleet read, one worktree at
    /// a time, so the read is by index rather than a scan of every task.
    #[test]
    fn a_worktrees_open_tasks_are_found_by_index() {
        let store = Store::open_in_memory().expect("store");
        let plan: Vec<String> = {
            let conn = store.conn();
            let mut stmt = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {}", open_tasks_sql()))
                .unwrap();
            stmt.query_map(params![uuid_blob(Uuid::now_v7()), "done", "cancelled"], |r| r.get::<_, String>(3))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        assert!(plan.iter().any(|step| step.contains("tasks_by_worktree")), "{plan:?}");
    }

    /// Asking for a repository's Main again, even after a rename, hands back
    /// the one it has rather than deriving another.
    #[test]
    fn a_main_already_made_is_never_made_again() {
        let store = Store::open_in_memory().expect("store");
        let repo = store.register_repository_for_test("Far Cooler");
        let main = store.ensure_main_workspace(repo).unwrap();
        store.rename_repository_for_test(repo, "Something Else");
        assert_eq!(store.ensure_main_workspace(repo).unwrap(), main, "the stored Main, not a new one");
        assert_eq!(store.list_workspaces(Some(repo)).unwrap().len(), 1);
    }

    #[test]
    fn keys_count_up_within_a_workspace() {
        let store = Store::open_in_memory().expect("store");
        let repo = store.register_repository_for_test("Far Cooler");
        let main = main_of(&store, repo);
        assert_eq!(store.next_task_key(main).unwrap(), "fc-1");
        store.create_task_for_test(repo, "first");
        assert_eq!(store.next_task_key(main).unwrap(), "fc-2");
    }

    /// Two repositories that would derive the SAME prefix from their names
    /// ("Far Cooler" and "Far Corral" both reduce to "fc") is the fixture that
    /// exercises `free_prefix`'s retry loop -- and distinguishes a real
    /// resolver from one that only ever returns the base prefix and lets the
    /// unique index fail the second Main outright.
    #[test]
    fn two_repositories_that_derive_the_same_prefix_do_not_collide() {
        let store = Store::open_in_memory().expect("store");
        let first = store.register_repository_for_test("Far Cooler");
        let second = store.register_repository_for_test("Far Corral");
        let (first, second) =
            (store.ensure_main_workspace(first).unwrap(), store.ensure_main_workspace(second).unwrap());

        assert_eq!(first.task_prefix, "fc", "the first Main gets the plain prefix");
        assert_eq!(second.task_prefix, "fc2", "the second is still recognizably derived from its name");

        // And each counts up independently under its own, distinct, prefix.
        assert_eq!(store.next_task_key(first.id).unwrap(), "fc-1");
        assert_eq!(store.next_task_key(second.id).unwrap(), "fc2-1");
    }

    /// Two tasks in one repository and none in another: each prefix counts
    /// its own keys, and the nearest wrong implementation, a `MAX` over every
    /// key whatever its prefix, would say `tp-3`.
    #[test]
    fn key_numbering_does_not_leak_across_prefixes() {
        let store = Store::open_in_memory().expect("store");
        let one = store.register_repository_for_test("One Project");
        let two = store.register_repository_for_test("Two Project");

        store.create_task_for_test(one, "first in one");
        store.create_task_for_test(one, "second in one");

        assert_eq!(store.next_task_key(main_of(&store, two)).unwrap(), "tp-1");
        assert_eq!(store.next_task_key(main_of(&store, one)).unwrap(), "op-3");
    }

    // ---- the board ----

    /// The one repository every test below works in.
    ///
    /// A fixed id rather than whatever `seeded` happened to generate, so a
    /// test can name the repository without threading it through every call.
    fn repo() -> Uuid {
        Uuid::from_u128(0x0000_fc00_0000_0000_0000_0000_0000_0001)
    }

    /// A store holding exactly that repository and its Main, made by the real
    /// `ensure_main_workspace`, so the keys these tests see are the keys
    /// production issues.
    fn seeded() -> Store {
        let store = Store::open_in_memory().expect("store");
        let host = Uuid::now_v7();
        let root = store.create_repository_root(host, "/repos/board", 0).expect("root");
        // Inserted directly rather than through `create_repository`, which
        // picks its own id: `repo()` has to be knowable before the row exists.
        store
            .conn()
            .execute(
                "INSERT INTO repositories
                 (id, host_id, repository_root_id, display_name, canonical_git_dir,
                  remote_summary, resource_version)
                 VALUES (?1, ?2, ?3, 'Far Cooler', '/repos/board/.git', '', 1)",
                params![uuid_blob(repo()), uuid_blob(host), uuid_blob(root.id)],
            )
            .expect("repository");
        store.ensure_main_workspace(repo()).expect("Main");
        store
    }

    /// The board every test here files on: `repo()`'s Main.
    fn board(store: &Store) -> Uuid {
        store.main_workspace(repo()).expect("Main").id
    }

    /// Every board in `repo()`: what the listings here read, as they did
    /// when a repository had one board.
    fn ours() -> TaskScope {
        TaskScope::Repository(repo())
    }

    /// The key a person types, resolved from the index rather than by reading
    /// every board.
    ///
    /// Read back through `tasks_with_key` on rows `create_task` wrote, so what
    /// is asserted is what the table holds under the real key the real
    /// numbering issued -- not a string this test made up.
    #[test]
    fn a_key_resolves_to_the_task_it_names() {
        let store = seeded();
        let first = store.create_task(board(&store), "fix the thing", Actor::User).unwrap();
        store.create_task(board(&store), "and the other thing", Actor::User).unwrap();

        let found = store.tasks_with_key(Some(repo()), &first.key).unwrap();
        assert_eq!(found.len(), 1, "one key, one task on one board: {found:?}");
        assert_eq!(found[0].id, first.id);
        assert_eq!(found[0].title, "fix the thing", "the whole row comes back, not just the id");

        // Every board, asked without naming one, is the same single answer
        // when only one board holds the key.
        let anywhere = store.tasks_with_key(None, &first.key).unwrap();
        assert_eq!(anywhere.len(), 1);
        assert_eq!(anywhere[0].id, first.id);

        // `FC-42` is the same ticket as `fc-42` to everyone but a database.
        let shouted = store.tasks_with_key(None, &first.key.to_uppercase()).unwrap();
        assert_eq!(shouted.len(), 1, "a key typed in capitals is the same key");
        assert_eq!(shouted[0].id, first.id);

        // A key nothing carries is an empty answer, never somebody else's row.
        assert!(store.tasks_with_key(None, "fc-9999").unwrap().is_empty());
    }

    /// No board named reaches every board; a board named reaches only it.
    ///
    /// Both halves matter and they fail in opposite directions. A lookup that
    /// silently stayed on one board would report somebody's task missing; one
    /// that ignored `--repo` would hand back a task from a board they did not
    /// ask about, which is how a write lands somewhere nobody looks for days.
    ///
    /// The two keys here are DIFFERENT, and that is worth saying: this runner
    /// cannot mint the same key twice, because a workspace's prefix is
    /// unique on the runner and every key is `<prefix>-<n>`. See
    /// `tasks_with_key` for why the answer is a list anyway.
    #[test]
    fn a_key_is_looked_for_on_every_board_and_narrowed_by_one() {
        let store = seeded();
        let other = store.register_repository_for_test("Far Cooler");

        let here = store.create_task(board(&store), "ours", Actor::User).unwrap();
        let there = store.create_task(main_of(&store, other), "theirs", Actor::User).unwrap();
        assert_ne!(here.key, there.key, "two boards on one runner cannot share a prefix");

        let found = store.tasks_with_key(None, &there.key).unwrap();
        assert_eq!(found.len(), 1, "a key on the other board is still found: {found:?}");
        assert_eq!(found[0].id, there.id);
        assert_eq!(found[0].repository_id, other);

        assert!(
            store.tasks_with_key(Some(repo()), &there.key).unwrap().is_empty(),
            "naming a board does not reach past it"
        );
        let narrowed = store.tasks_with_key(Some(repo()), &here.key).unwrap();
        assert_eq!(narrowed.len(), 1, "and does reach its own");
        assert_eq!(narrowed[0].id, here.id);
    }

    #[test]
    fn a_status_change_records_when_it_happened_and_who_did_it() {
        let store = seeded();
        let task = store.create_task(board(&store), "fix the thing", Actor::User).unwrap();
        let before = task.status_since;
        std::thread::sleep(std::time::Duration::from_millis(5));

        let after = store
            .set_task_status(task.id, TaskStatus::InProgress, Actor::Manager)
            .unwrap();

        assert_eq!(after.status, TaskStatus::InProgress);
        assert!(after.status_since > before, "the board's staleness column depends on this");

        let notes = store.notes_for(task.id, None).unwrap();
        let change = notes.iter().find(|n| n.kind == NoteKind::StatusChange).expect("recorded");
        assert_eq!(change.actor, Actor::Manager, "who moved it is the point of the log");
        assert_eq!(change.extra["from"], "backlog");
        assert_eq!(change.extra["to"], "in_progress");
    }

    /// The constraint the whole design rests on, checked through the store's
    /// own API rather than only in the schema.
    #[test]
    fn correcting_the_record_supersedes_rather_than_edits() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let first = store
            .add_note(task.id, NoteKind::Decision, Actor::Manager, "use sqlite", json!({}))
            .unwrap();
        let second = store
            .add_note_superseding(
                task.id,
                NoteKind::Decision,
                Actor::Manager,
                "use files after all",
                json!({}),
                first.id,
            )
            .unwrap();

        let notes = store.notes_for(task.id, Some(NoteKind::Decision)).unwrap();
        assert_eq!(notes.len(), 2, "the old decision is still there; that is the point");
        assert_eq!(second.supersedes, Some(first.id));
    }

    #[test]
    fn a_decision_keeps_what_it_rejected() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let note = store
            .add_note(
                task.id,
                NoteKind::Decision,
                Actor::Manager,
                "sqlite, not files",
                json!({ "rejected": ["files: merge conflicts on every status change"] }),
            )
            .unwrap();
        assert_eq!(note.extra["rejected"][0], "files: merge conflicts on every status change");
    }

    #[test]
    fn an_agent_note_names_the_terminal_you_can_go_and_read() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let terminal = Uuid::now_v7();
        let note = store
            .add_note(task.id, NoteKind::Progress, Actor::Agent { terminal }, "building", json!({}))
            .unwrap();
        assert_eq!(note.actor, Actor::Agent { terminal });
    }

    #[test]
    fn listing_filters_by_status_and_reports_staleness() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        store.create_task(board(&store), "b", Actor::User).unwrap();
        store.set_task_status(a.id, TaskStatus::InProgress, Actor::Manager).unwrap();

        let in_progress = store.list_tasks(ours(), Some(TaskStatus::InProgress)).unwrap();
        assert_eq!(in_progress.len(), 1);
        assert_eq!(in_progress[0].id, a.id);
    }

    /// `create_task` is the only thing that issues a key; nothing outside a
    /// test calls `next_task_key` directly. Two tasks, because one proves
    /// only that a key was produced: the nearest wrong implementation asks
    /// `next_task_key` for a key and never writes the row it counted, and so
    /// hands out `fc-1` twice.
    #[test]
    fn a_created_task_carries_the_repositorys_next_key() {
        let store = seeded();
        let first = store.create_task(board(&store), "first", Actor::User).unwrap();
        let second = store.create_task(board(&store), "second", Actor::User).unwrap();
        assert_eq!(first.key, "fc-1");
        assert_eq!(second.key, "fc-2");
        assert_eq!(first.status, TaskStatus::Backlog, "a task is born in the backlog");
    }

    /// The mutable half of the design, and the half that writes nothing to the
    /// record. The nearest wrong implementation is an `update_task` that also
    /// appends a note "recording" the revision, which would bury the reasoning
    /// the log exists for under every wording tweak.
    #[test]
    fn revising_the_understanding_rewrites_the_row_and_records_nothing() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let notes_before = store.notes_for(task.id, None).unwrap().len();
        let item = Uuid::now_v7();

        let updated = store
            .update_task(
                task.id,
                task.resource_version,
                &TaskUpdate {
                    title: "t, better understood".to_string(),
                    intent: "the daemon drops the second connection".to_string(),
                    acceptance: vec![AcceptanceItem {
                        id: item,
                        text: "a second client reconnects".to_string(),
                        met: false,
                    }],
                    constraints: vec!["never blocks the reactor".to_string()],
                    labels: vec!["daemon".to_string()],
                    worktree_id: None,
                },
            )
            .unwrap();

        assert_eq!(updated.intent, "the daemon drops the second connection");
        assert_eq!(updated.constraints, ["never blocks the reactor"]);
        assert_eq!(updated.acceptance.len(), 1);
        assert_eq!(updated.acceptance[0].id, item, "an acceptance item keeps the id it was given");
        assert_eq!(updated.resource_version, task.resource_version + 1);
        assert_eq!(
            store.notes_for(task.id, None).unwrap().len(),
            notes_before,
            "revising current understanding is not an entry in the record"
        );
        // Read back rather than trusted from the value `update_task` returned:
        // acceptance, constraints and labels all round-trip through JSON text
        // columns, and only a fresh read proves the decoding matches.
        assert_eq!(store.get_task(task.id).unwrap(), updated);
    }

    /// Versioned, unlike `set_task_status`: two clients revising the same
    /// fields must not both believe they won.
    #[test]
    fn a_revision_against_a_stale_version_is_refused() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let update = TaskUpdate {
            title: "t".to_string(),
            intent: "first".to_string(),
            acceptance: Vec::new(),
            constraints: Vec::new(),
            labels: Vec::new(),
            worktree_id: None,
        };
        store.update_task(task.id, task.resource_version, &update).expect("the first write wins");

        let err = store
            .update_task(task.id, task.resource_version, &update)
            .expect_err("the second holds a version that has moved");
        assert!(matches!(err, DomainError::ResourceConflict), "got {err}");
    }

    /// Setting the status a task already has is not a change, and must not
    /// look like one. `status_since` answers "how long has this sat here",
    /// which is the board's most important column; a manager re-asserting a
    /// status it read a moment ago would otherwise hide a week-old stall.
    #[test]
    fn re_asserting_the_status_a_task_already_has_does_not_restart_its_clock() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));

        let again = store.set_task_status(task.id, TaskStatus::Backlog, Actor::Manager).unwrap();

        assert_eq!(again.status_since, task.status_since, "nothing moved, so the clock did not");
        assert!(
            store.notes_for(task.id, Some(NoteKind::StatusChange)).unwrap().is_empty(),
            "nothing changed, so there is nothing to record"
        );
    }

    /// A status change nobody can land is `NotFound`, and leaves nothing
    /// behind.
    ///
    /// This proves the error and the empty table, and deliberately not the
    /// transaction: the foreign key refuses a note for a missing task whether
    /// or not one is open. `a_status_change_whose_note_is_refused_leaves_the_row_where_it_was`
    /// is what actually exercises the rollback.
    #[test]
    fn a_status_change_that_cannot_land_writes_no_note() {
        let store = seeded();
        let err = store
            .set_task_status(Uuid::now_v7(), TaskStatus::Done, Actor::Manager)
            .expect_err("there is no such task");
        assert!(matches!(err, DomainError::NotFound), "got {err}");

        let notes: i64 = store
            .conn()
            .query_row("SELECT count(*) FROM task_notes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(notes, 0);
    }

    /// A note belongs to its task, and `notes_for` must not hand a reader
    /// another task's history. The nearest wrong implementation filters on
    /// `kind` alone.
    #[test]
    fn notes_do_not_leak_between_tasks() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        store.add_note(a.id, NoteKind::Decision, Actor::User, "a's", json!({})).unwrap();
        store.add_note(b.id, NoteKind::Decision, Actor::User, "b's", json!({})).unwrap();

        let for_a = store.notes_for(a.id, Some(NoteKind::Decision)).unwrap();
        assert_eq!(for_a.len(), 1);
        assert_eq!(for_a[0].body, "a's");
        assert_eq!(for_a[0].task_id, a.id);
    }

    /// The whole point of the split, stated as a test: there is no API that
    /// edits a note, and the schema refuses one even if somebody writes the
    /// SQL by hand. `insert_note` is the only writer -- the two appenders and
    /// the two transactions all go through it -- and it only ever INSERTs, so
    /// no caller of any of them can reach a row that already exists.
    #[test]
    fn there_is_no_path_that_rewrites_a_note() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let note =
            store.add_note(task.id, NoteKind::Decision, Actor::Manager, "as written", json!({}))
                .unwrap();

        let err = store
            .conn()
            .execute(
                "UPDATE task_notes SET body = 'rewritten' WHERE id = ?1",
                params![uuid_blob(note.id)],
            )
            .expect_err("the record refuses");
        assert!(err.to_string().contains("append-only"), "{err}");

        let decisions = store.notes_for(task.id, Some(NoteKind::Decision)).unwrap();
        assert_eq!(decisions[0].body, "as written");
    }

    /// `as_str` and `parse` are two lists that have to agree, and nothing but
    /// this notices when they stop. A single mistyped arm would make one
    /// status or kind unreadable on the way back out, and `get_status`
    /// refuses an unreadable status rather than guessing -- so the defect
    /// would present as one whole task that can no longer be read.
    #[test]
    fn every_status_and_kind_round_trips_through_its_stored_form() {
        for status in [
            TaskStatus::Backlog,
            TaskStatus::Todo,
            TaskStatus::NeedsDecision,
            TaskStatus::InProgress,
            TaskStatus::InReview,
            TaskStatus::Done,
            TaskStatus::Cancelled,
        ] {
            assert_eq!(TaskStatus::parse(status.as_str()), Some(status), "{status:?}");
        }
        for kind in [
            NoteKind::Decision,
            NoteKind::Finding,
            NoteKind::Question,
            NoteKind::Answer,
            NoteKind::Progress,
            NoteKind::Comment,
            NoteKind::StatusChange,
            NoteKind::Created,
        ] {
            assert_eq!(NoteKind::parse(kind.as_str()), Some(kind), "{kind:?}");
        }
        let terminal = Uuid::now_v7();
        for actor in [Actor::User, Actor::Manager, Actor::Agent { terminal }] {
            assert_eq!(Actor::parse(&actor.to_string()), Some(actor), "{actor}");
        }

        // And nothing unreadable is quietly accepted as something else.
        assert_eq!(TaskStatus::parse("nonsense"), None);
        assert_eq!(NoteKind::parse("nonsense"), None);
        assert_eq!(Actor::parse("agent:not-a-uuid"), None);
    }

    /// A note about a task that does not exist is a missing task, not a
    /// version conflict. The foreign key raises the latter, and a person told
    /// their write conflicted would retry something that can never work.
    #[test]
    fn a_note_on_a_task_that_does_not_exist_says_so() {
        let store = seeded();
        let err = store
            .add_note(Uuid::now_v7(), NoteKind::Comment, Actor::User, "hello?", json!({}))
            .expect_err("there is no such task");
        assert!(matches!(err, DomainError::NotFound), "got {err}");
    }

    /// A correction has to be a correction OF something, on the task it
    /// claims to correct. The column's foreign key only proves the superseded
    /// note exists somewhere; a note pointing at another task's history would
    /// read as a correction and not be one.
    #[test]
    fn a_note_cannot_supersede_another_tasks_note() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        let theirs =
            store.add_note(b.id, NoteKind::Decision, Actor::Manager, "b's call", json!({})).unwrap();

        let err = store
            .add_note_superseding(
                a.id,
                NoteKind::Decision,
                Actor::Manager,
                "not mine to correct",
                json!({}),
                theirs.id,
            )
            .expect_err("must refuse");
        assert!(matches!(err, DomainError::InvalidArgument { .. }), "got {err}");
        assert_eq!(
            store.notes_for(b.id, Some(NoteKind::Decision)).unwrap().len(),
            1,
            "and the other task's record is untouched"
        );
    }

    /// The design's one link, read back OUT of the database rather than taken
    /// from the struct `add_note_superseding` built on the way in.
    ///
    /// `insert_note` returns a value it constructed before the INSERT, so an
    /// assertion against that value proves only that an argument reached a
    /// struct field -- it holds just as well if the column is written NULL
    /// forever. That failure is invisible from inside the process and total
    /// from outside it: two `Decision` notes with no relation between them,
    /// so "we decided X, then learned better" reads as two people deciding
    /// two different things.
    #[test]
    fn a_supersede_link_survives_the_database() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let first = store
            .add_note(task.id, NoteKind::Decision, Actor::Manager, "use sqlite", json!({}))
            .unwrap();
        let second = store
            .add_note_superseding(
                task.id,
                NoteKind::Decision,
                Actor::Manager,
                "use files after all",
                json!({}),
                first.id,
            )
            .unwrap();

        let read = store.notes_for(task.id, Some(NoteKind::Decision)).unwrap();
        assert_eq!(read.len(), 2);
        assert_eq!(read[0].id, first.id);
        assert_eq!(read[0].supersedes, None, "the first entry corrected nothing");
        assert_eq!(read[1].id, second.id);
        assert_eq!(
            read[1].supersedes,
            Some(first.id),
            "the link is the design; a NULL here is two unrelated decisions"
        );
    }

    /// The same weakness as the supersede link, on the two other fields whose
    /// entire value is that a reader gets them back out later: the terminal
    /// you can go and open, and what a decision rejected.
    #[test]
    fn an_agents_terminal_and_a_decisions_alternatives_survive_the_database() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let terminal = Uuid::now_v7();
        store
            .add_note(task.id, NoteKind::Progress, Actor::Agent { terminal }, "building", json!({}))
            .unwrap();
        store
            .add_note(
                task.id,
                NoteKind::Decision,
                Actor::Manager,
                "sqlite, not files",
                json!({ "rejected": ["files: merge conflicts on every status change"] }),
            )
            .unwrap();

        let progress = store.notes_for(task.id, Some(NoteKind::Progress)).unwrap();
        assert_eq!(
            progress[0].actor,
            Actor::Agent { terminal },
            "an entry saying an agent did something is only useful if you can find the pane"
        );

        let decisions = store.notes_for(task.id, Some(NoteKind::Decision)).unwrap();
        assert_eq!(
            decisions[0].extra["rejected"][0],
            "files: merge conflicts on every status change"
        );
    }

    /// `create_task` takes an actor and the task row has no author column, so
    /// this note is the only place who made a task is ever written down.
    #[test]
    fn creating_a_task_records_who_made_it() {
        let store = seeded();
        let terminal = Uuid::now_v7();
        let task = store.create_task(board(&store), "fix the thing", Actor::Agent { terminal }).unwrap();

        let created = store.notes_for(task.id, Some(NoteKind::Created)).unwrap();
        assert_eq!(created.len(), 1, "a task's record starts with how it started");
        assert_eq!(
            created[0].actor,
            Actor::Agent { terminal },
            "the caller's actor, not whichever one the implementation felt like"
        );
        assert_eq!(created[0].body, "fix the thing", "and what it was originally called");
    }

    /// The row and its note are one write, proven by making the note fail
    /// AFTER the row update has already succeeded -- which is the only
    /// arrangement that tells a transaction apart from two statements in a
    /// row. An implementation without one leaves the task moved and the move
    /// unrecorded, which is the hole in the log this design cannot afford.
    #[test]
    fn a_status_change_whose_note_is_refused_leaves_the_row_where_it_was() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        store
            .conn()
            .execute_batch(
                "CREATE TRIGGER refuse_status_notes BEFORE INSERT ON task_notes
                 WHEN NEW.kind = 'status_change'
                 BEGIN SELECT RAISE(ABORT, 'injected: the note cannot be written'); END;",
            )
            .expect("fault injection");

        let err = store
            .set_task_status(task.id, TaskStatus::Done, Actor::Manager)
            .expect_err("the note cannot be written, so the move cannot happen");
        assert!(matches!(err, DomainError::ResourceConflict), "got {err}");

        let after = store.get_task(task.id).unwrap();
        assert_eq!(after.status, TaskStatus::Backlog, "a move the log never saw did not happen");
        assert_eq!(after.status_since, task.status_since, "nor did its clock move");
    }

    /// A correction has to correct the same kind of thing. The superseded
    /// note carries no back-pointer, so the only marker that a decision was
    /// retracted lives on the newer note -- and a `Progress` note superseding
    /// a `Decision` leaves `notes_for(t, Some(Decision))`, whose whole job is
    /// answering "why is it like this", returning a retracted decision with
    /// nothing in the result set saying so.
    #[test]
    fn a_note_cannot_supersede_a_note_of_another_kind() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let decision = store
            .add_note(task.id, NoteKind::Decision, Actor::Manager, "sqlite", json!({}))
            .unwrap();

        let err = store
            .add_note_superseding(
                task.id,
                NoteKind::Progress,
                Actor::Manager,
                "still going",
                json!({}),
                decision.id,
            )
            .expect_err("must refuse");
        assert!(matches!(err, DomainError::InvalidArgument { .. }), "got {err}");

        let decisions = store.notes_for(task.id, Some(NoteKind::Decision)).unwrap();
        assert_eq!(decisions.len(), 1, "and the decision stands, unretracted");
        assert_eq!(decisions[0].supersedes, None);
    }

    /// `StatusChange` and `Created` are written by the two transactions that
    /// actually move a task, and by nothing else. `add_note` is meant to be
    /// callable by anyone, so a caller appending a `StatusChange` carrying a
    /// `from` and `to` that no status change ever produced would be writing a
    /// lie into a log whose entire claim is that a move is recorded rather
    /// than inferred.
    #[test]
    fn a_caller_cannot_append_a_status_change_or_a_creation_by_hand() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();

        for forged in [NoteKind::StatusChange, NoteKind::Created] {
            let err = store
                .add_note(task.id, forged, Actor::User, "never happened", json!({}))
                .expect_err("must refuse");
            assert!(matches!(err, DomainError::InvalidArgument { .. }), "{forged:?}: {err}");
        }

        assert!(
            store.notes_for(task.id, Some(NoteKind::StatusChange)).unwrap().is_empty(),
            "and nothing was written"
        );
        assert_eq!(
            store.notes_for(task.id, Some(NoteKind::Created)).unwrap().len(),
            1,
            "the one `create_task` wrote is still the only one"
        );
    }

    /// A status move and a revision touch different fields -- `TaskUpdate`
    /// carries no status -- so neither can lose the other's work, and an agent
    /// moving a task to `in_review` must not fail a manager's in-flight
    /// `update_task`. That is exactly the false conflict `add_note` is spared,
    /// for exactly the same reason, and the pair has to answer the same way.
    #[test]
    fn a_status_move_does_not_conflict_with_a_revision_in_flight() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let terminal = Uuid::now_v7();

        // The manager holds the version it read; an agent moves the task.
        store
            .set_task_status(task.id, TaskStatus::InProgress, Actor::Agent { terminal })
            .unwrap();

        let revised = store
            .update_task(
                task.id,
                task.resource_version,
                &TaskUpdate {
                    title: "t".to_string(),
                    intent: "now better understood".to_string(),
                    acceptance: Vec::new(),
                    constraints: Vec::new(),
                    labels: Vec::new(),
                    worktree_id: None,
                },
            )
            .expect("a status move is not a competing revision");

        assert_eq!(revised.intent, "now better understood");
        assert_eq!(
            revised.status,
            TaskStatus::InProgress,
            "and the move it did not conflict with still stands"
        );
    }

    /// The task ROW, read back, for the two writers that return a struct they
    /// built rather than one they read.
    ///
    /// The same defect as the supersede link, one field over: `set_task_status`
    /// could write any status it liked and return the one it was asked for.
    ///
    /// A wrong `status` on the row would still be caught elsewhere --
    /// `listing_filters_by_status_and_reports_staleness` discards the return
    /// and goes through `list_tasks`'s own SELECT, and
    /// `a_status_move_does_not_conflict_with_a_revision_in_flight` reads
    /// through `update_task`, which ends in a fresh `get_task`. A wrong
    /// `status_since` is caught here and nowhere else, which is the one that
    /// matters: that is the board's staleness column.
    #[test]
    fn a_created_and_moved_task_reads_back_as_what_was_returned() {
        let store = seeded();

        let created = store.create_task(board(&store), "fix the thing", Actor::User).unwrap();
        assert_eq!(
            store.get_task(created.id).unwrap(),
            created,
            "the row `create_task` wrote, not the struct it returned"
        );

        let moved =
            store.set_task_status(created.id, TaskStatus::InReview, Actor::Manager).unwrap();
        let row = store.get_task(created.id).unwrap();
        assert_eq!(row, moved, "the row `set_task_status` wrote, not the struct it returned");
        assert_eq!(row.status, TaskStatus::InReview);
        assert_eq!(row.status_since, moved.status_since, "including the board's staleness column");
    }

    // ---- when a card last changed ----
    //
    // `updated_at` is derived in `TASK_COLUMNS`, not stored, so each of the
    // four things that move it gets a test through the real write, and each of
    // the two things that must NOT move it gets one too. A clock that only
    // ever went forward would pass every "it moved" test below while telling
    // every card it was just updated.

    /// The clocks here are milliseconds, and two writes in one test can land
    /// in the same one. A pause long enough that "later" is strictly later.
    fn tick() {
        std::thread::sleep(std::time::Duration::from_millis(3));
    }

    fn revision(title: &str, intent: &str) -> TaskUpdate {
        TaskUpdate {
            title: title.to_string(),
            intent: intent.to_string(),
            acceptance: Vec::new(),
            constraints: Vec::new(),
            labels: Vec::new(),
            worktree_id: None,
        }
    }

    /// A card nothing has happened to reads "Added", so its two clocks agree.
    ///
    /// Its `Created` note is the one note that must not count: `create_task`
    /// reads the clock twice, once for the row and once for the note, and a
    /// note a millisecond later would read as an update. Pinned with a second
    /// `created` note well after creation, because the real one usually lands
    /// in the same millisecond and a test relying on it would pass by luck.
    #[test]
    fn a_card_nothing_has_happened_to_was_added_and_not_updated() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        assert_eq!(task.updated_at, task.created_at);
        assert!(task.created_at > 0);

        store.insert_note_with_at_for_test(task.id, NoteKind::Created, "t", task.created_at + 5_000);
        let row = store.get_task(task.id).unwrap();
        assert_eq!(row.created_at, task.created_at);
        assert_eq!(row.updated_at, row.created_at, "a creation note read as an update");
    }

    /// The brief's own case: a note on a card is a change to the card.
    #[test]
    fn a_note_moves_updated_at() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        tick();
        let note =
            store.add_note(task.id, NoteKind::Finding, Actor::User, "it leaks", json!({})).unwrap();
        let row = store.get_task(task.id).unwrap();
        assert_eq!(row.updated_at, note.at);
        assert!(row.updated_at > row.created_at, "{row:?}");
        assert_eq!(row.created_at, task.created_at, "and creation stays where it was");

        // Every read path, not just `get_task`: they share `TASK_COLUMNS`,
        // and the board reads `list_tasks`.
        let listed = store.list_tasks(ours(), None).unwrap();
        assert_eq!(listed[0].updated_at, note.at);
    }

    #[test]
    fn a_move_moves_updated_at() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        tick();
        let moved = store.set_task_status(task.id, TaskStatus::InProgress, Actor::User).unwrap();
        assert!(moved.updated_at > task.created_at);
        assert_eq!(store.get_task(task.id).unwrap().updated_at, moved.updated_at);
    }

    /// A revision that changes a field moves it; one that writes back exactly
    /// what it read does not, though the version still counts the write.
    #[test]
    fn a_revision_moves_updated_at_and_one_that_changes_nothing_does_not() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        tick();
        let edited =
            store.update_task(task.id, task.resource_version, &revision("t", "why")).unwrap();
        assert!(edited.updated_at > task.created_at, "an edit to the intent is an update");

        tick();
        let again =
            store.update_task(task.id, edited.resource_version, &revision("t", "why")).unwrap();
        assert_eq!(again.resource_version, edited.resource_version + 1, "the write happened");
        assert_eq!(again.updated_at, edited.updated_at, "and changed nothing, so dated nothing");
    }

    /// The second half of `task.create` is the act of filing, not an edit.
    #[test]
    fn filling_in_a_new_task_is_not_an_update() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        tick();
        let filled =
            store.fill_in_new_task(task.id, task.resource_version, &revision("t", "why")).unwrap();
        assert_eq!(filled.intent, "why");
        assert_eq!(filled.updated_at, filled.created_at, "a card filed with an intent read as updated");

        // Only a new task: past version 1 it would be an undated edit.
        let refused = store.fill_in_new_task(task.id, filled.resource_version, &revision("t", "later"));
        assert!(
            matches!(refused, Err(DomainError::InvalidArgument { what: "expected_version" })),
            "{refused:?}"
        );
        assert_eq!(store.get_task(task.id).unwrap().intent, "why", "and wrote nothing");
    }

    /// A block names another card; it does not change this one.
    #[test]
    fn a_block_does_not_move_updated_at() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let other = store.create_task(board(&store), "u", Actor::User).unwrap();
        tick();
        store.set_block(task.id, other.id, Some("needs it")).unwrap();
        assert_eq!(store.get_task(task.id).unwrap().updated_at, task.created_at);
    }

    /// A task's key is scoped to its repository, and so is every listing of
    /// it. The nearest wrong implementation forgets the `repository_id`
    /// predicate and shows one runner's whole board under every repository.
    #[test]
    fn a_listing_shows_only_its_own_repositorys_tasks() {
        let store = seeded();
        let other = store.register_repository_for_test("Other Thing");
        store.create_task(board(&store), "ours", Actor::User).unwrap();
        store.create_task(main_of(&store, other), "theirs", Actor::User).unwrap();

        let ours = store.list_tasks(ours(), None).unwrap();
        assert_eq!(ours.len(), 1);
        assert_eq!(ours[0].title, "ours");
    }

    // ---- blocking ----

    #[test]
    fn a_task_can_be_blocked_on_several_things_each_with_a_reason() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        let c = store.create_task(board(&store), "c", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("needs the migration first")).unwrap();
        store.set_block(a.id, c.id, Some("needs the CLI")).unwrap();

        let blocks = store.blocks_for(a.id).unwrap();
        assert_eq!(blocks.len(), 2);
        assert!(blocks.iter().any(|x| x.reason == "needs the migration first"));
    }

    /// The correction path, read back OUT of the database rather than taken
    /// on faith from `set_block` returning `Ok(())` a second time. That
    /// return value proves only that nothing refused: an `ON CONFLICT DO
    /// NOTHING` would hand back exactly the same `Ok(())` while leaving the
    /// old reason sitting in the row, and only a read through `blocks_for`
    /// can tell those two apart.
    ///
    /// This is the bug the upsert fixes. A plain `INSERT` here hit the
    /// primary key and came back `ResourceConflict`, which a client renders
    /// as "this task changed while you were reading it, read it again and
    /// reapply the change" -- advice that fails identically however many
    /// times it is followed, because nothing about the task had changed.
    #[test]
    fn re_blocking_a_pair_replaces_the_reason_rather_than_refusing() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("needs the cheap lookup")).unwrap();

        store.set_block(a.id, b.id, Some("corrected reason")).expect("a re-set is not a conflict");

        let blocks = store.blocks_for(a.id).unwrap();
        assert_eq!(blocks.len(), 1, "a corrected block is the same edge, not a second one");
        assert_eq!(blocks[0].reason, "corrected reason", "the new reason is what the row holds");
    }

    /// A correction updates the row in place, so the edge keeps its `rowid`
    /// and `blocks_for`'s `ORDER BY rowid` goes on listing it where it was.
    /// A delete-then-insert would satisfy both assertions in the test above
    /// and still shuffle a task's blockers under its reader every time one
    /// of them was corrected -- which is the thing that ordering exists to
    /// promise it will not do.
    #[test]
    fn a_corrected_reason_keeps_the_edge_where_it_was_in_the_listing() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        let c = store.create_task(board(&store), "c", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("needs the migration first")).unwrap();
        store.set_block(a.id, c.id, Some("needs the CLI")).unwrap();

        store.set_block(a.id, b.id, Some("needs the migration and the backfill")).unwrap();

        let blocks = store.blocks_for(a.id).unwrap();
        assert_eq!(blocks.len(), 2, "correcting one edge adds none");
        assert_eq!(blocks[0].blocked_by, b.id, "the corrected edge stays first");
        assert_eq!(blocks[0].reason, "needs the migration and the backfill");
        assert_eq!(blocks[1].blocked_by, c.id, "and the edge beside it is untouched");
        assert_eq!(blocks[1].reason, "needs the CLI");
    }

    /// Re-asserting a block says nothing about its reason, so the reason
    /// stands. This is the data loss the `Option` exists to close: while
    /// `set_block` took a `&str` and updated `SET reason = excluded.reason`,
    /// and the CLI handed it `reason.unwrap_or_default()`, `farcooler task
    /// block A --on B` with no `--reason` silently wrote `""` over words
    /// somebody had taken the trouble to write. Before the upsert that call
    /// was refused outright, so the words were safe by accident.
    ///
    /// Read back through `blocks_for`, not from anything this test passed in
    /// or that `set_block` built: `Ok(())` says only that nothing refused,
    /// and the row is the only witness to which reason survived.
    ///
    /// The length assertion above the reason one is a check, not the check.
    /// Every way of getting the reason wrong here -- `SET reason = ?3`, `SET
    /// reason = excluded.reason`, `COALESCE(reason, ?3)` with the arguments
    /// the wrong way round -- still leaves exactly one row, so the count
    /// cannot fire first and leave the equality under test unproven.
    #[test]
    fn re_blocking_without_a_reason_leaves_the_reason_that_was_there() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("needs the migration first")).unwrap();

        store.set_block(a.id, b.id, None).expect("re-asserting a block is not a conflict");

        let blocks = store.blocks_for(a.id).unwrap();
        assert_eq!(blocks.len(), 1, "re-asserting an edge writes no second one");
        assert_eq!(
            blocks[0].reason,
            "needs the migration first",
            "saying nothing about the reason is not the same as saying it is nothing"
        );
    }

    /// Clearing a reason on purpose still works, and it is the same call
    /// with an empty string rather than nothing at all. `Some("")` is a
    /// caller who typed `--reason ""` and meant it; `None` is a caller who
    /// did not mention the reason. Collapsing those two back together is
    /// what made this bug, so both are pinned.
    ///
    /// The count here holds at one under every mutation that gets the reason
    /// wrong, for the same reason it does in the test above, so the equality
    /// is what has to catch them.
    #[test]
    fn re_blocking_with_an_empty_reason_clears_the_reason_that_was_there() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("needs the cheap lookup")).unwrap();

        store.set_block(a.id, b.id, Some("")).unwrap();

        let blocks = store.blocks_for(a.id).unwrap();
        assert_eq!(blocks.len(), 1, "clearing a reason does not remove the edge");
        assert_eq!(blocks[0].reason, "", "an empty reason asked for is an empty reason written");
    }

    /// A FIRST block with no reason writes an empty one, not NULL --
    /// `task_blocks.reason` is `NOT NULL DEFAULT ''` (see `migrate.rs`) and
    /// `TaskBlock::reason` is a `String`, so the insert half has to flatten
    /// `None` with `COALESCE(?3, '')` before it reaches the column.
    ///
    /// Which makes this test the one that would catch that flattening being
    /// dropped: binding NULL straight into a `NOT NULL` column is a
    /// constraint violation `map_err` turns into `ResourceConflict`, so the
    /// `unwrap` below would fail before any assertion ran. The same
    /// flattening must NOT appear in the update half -- `excluded.reason`
    /// there reads `''` and clears the row, which is the bug the test above
    /// pins.
    #[test]
    fn a_first_block_with_no_reason_reads_back_as_an_empty_reason() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();

        store.set_block(a.id, b.id, None).expect("a block with no reason is still a block");

        let blocks = store.blocks_for(a.id).unwrap();
        assert_eq!(blocks.len(), 1, "the edge is written even with nothing to say about it");
        assert_eq!(blocks[0].reason, "", "no reason reads back as an empty one, never as NULL");
    }

    /// A blocker that is not a task says so, in a word a caller can act on.
    ///
    /// Unreachable from `farcooler task block`, which resolves the blocker
    /// through `find_task` before it sends -- and reachable by anything else
    /// that speaks the protocol, which is every reason this is checked in the
    /// store rather than in one client. Left to the foreign key it came back
    /// as `ResourceConflict`: "this task changed while you were reading it.
    /// read it again and reapply the change", which is advice that fails
    /// identically however many times it is followed.
    ///
    /// Asserted as the variant rather than as the sentence, and asserted NOT
    /// to be the conflict: what is being pinned is the word that crosses the
    /// wire, and a refusal that went back to `ResourceConflict` while still
    /// refusing would pass any test that only checked for `Err`.
    #[test]
    fn a_block_on_a_task_that_is_not_there_names_the_argument_and_not_a_conflict() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();

        let err = store
            .set_block(a.id, Uuid::now_v7(), Some("waiting on a ghost"))
            .expect_err("a blocker that does not exist must be refused");
        assert!(
            matches!(err, DomainError::InvalidArgument { what: "blocked_by" }),
            "the refusal has to name which of the two ids was wrong: {err:?}"
        );
        assert!(
            !matches!(err, DomainError::ResourceConflict),
            "a conflict tells the caller to re-read and retry, which never ends: {err:?}"
        );

        // And nothing was written, read back rather than assumed from the
        // `Err`.
        //
        // Precisely what this catches is worth stating, because it is narrower
        // than "nothing was half-applied". `set_block` holds a `Transaction`
        // and every early `return Err` drops it, so a refusal that ran BEFORE
        // the commit rolls its work back and leaves the store looking exactly
        // as it does here -- indistinguishable from outside, because nothing
        // happened. What this assertion sees is a refusal that ends up BELOW
        // the commit: a check moved down, or an insert moved up, so the edge
        // is durable by the time the caller is told no. That is the reachable
        // regression, and the `Err` alone is identical under it.
        assert!(
            store.blocks_for(a.id).unwrap().is_empty(),
            "a refused block leaves no edge behind"
        );
    }

    /// The other id keeps its own answer, which is what makes the pair worth
    /// telling apart. `task` is the row the write is about, so it is
    /// `NotFound`; `blocked_by` is an argument it carries.
    #[test]
    fn a_block_on_a_task_that_is_not_there_is_still_not_found() {
        let store = seeded();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();

        let err = store
            .set_block(Uuid::now_v7(), b.id, Some(""))
            .expect_err("a task that does not exist must be refused");
        assert!(matches!(err, DomainError::NotFound), "{err:?}");
    }

    /// A cycle is a deadlock the manager would never resolve, and it would
    /// present as a queue that quietly stops moving rather than as an error.
    #[test]
    fn a_cycle_is_refused_rather_than_stored() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("")).unwrap();

        let err = store.set_block(b.id, a.id, Some("")).expect_err("must refuse");
        assert!(
            format!("{err}").contains("cycle"),
            "the refusal says what is wrong: {err}"
        );
    }

    /// A two-task fixture cannot tell a real cycle check apart from one that
    /// only ever refuses the immediate reverse of an edge just inserted (or
    /// only ever refuses a self-block): with just `a` and `b`, both of those
    /// narrower checks happen to give the same answer as a real walk of the
    /// graph. Three tasks, with the new edge closing the loop one hop further
    /// away than the edge it would directly reverse, is what actually forces
    /// the walk to look past its immediate neighbor.
    #[test]
    fn a_cycle_three_tasks_long_is_also_refused() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        let c = store.create_task(board(&store), "c", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("a waits on b")).unwrap();
        store.set_block(b.id, c.id, Some("b waits on c")).unwrap();

        // Closing the loop: c waits on a, and a already (transitively) waits
        // on c. Neither `c == a` nor a row already blocking `a` on `c` is
        // true yet, so only a real walk from `a` through `b` to `c` notices.
        let err = store.set_block(c.id, a.id, Some("c waits on a")).expect_err("must refuse");
        assert!(format!("{err}").contains("cycle"), "the refusal says what is wrong: {err}");

        // And the graph is exactly as it was before the refused call: two
        // edges, not three.
        assert_eq!(store.blocks_for(a.id).unwrap().len(), 1);
        assert_eq!(store.blocks_for(b.id).unwrap().len(), 1);
        assert!(store.blocks_for(c.id).unwrap().is_empty());
    }

    /// A revisit inside one walk is not a cycle: it means "this task was
    /// already found some other way," which is exactly what two things
    /// sharing a dependency looks like -- `p` waiting on both `q1` and `q2`,
    /// which both in turn wait on the same `r`, is legitimate and must be
    /// allowed. `blocking_walk_reaches`'s `if !seen.insert(node) { continue;
    /// }` treats a revisit as nothing new to learn; the nearby-wrong version
    /// -- `return Ok(true)` on that same line -- would refuse every
    /// multi-parent convergence, and no straight-line fixture would ever
    /// notice, including the three-task cycle above: a straight line never
    /// revisits a node, so it cannot exercise this line at all.
    #[test]
    fn a_diamond_of_shared_dependencies_is_allowed() {
        let store = seeded();
        let p = store.create_task(board(&store), "p", Actor::User).unwrap();
        let q1 = store.create_task(board(&store), "q1", Actor::User).unwrap();
        let q2 = store.create_task(board(&store), "q2", Actor::User).unwrap();
        let r = store.create_task(board(&store), "r", Actor::User).unwrap();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();

        // p waits on both q1 and q2, and both of those wait on the same r.
        store.set_block(p.id, q1.id, Some("")).unwrap();
        store.set_block(p.id, q2.id, Some("")).unwrap();
        store.set_block(q1.id, r.id, Some("")).unwrap();
        store.set_block(q2.id, r.id, Some("")).unwrap();

        // a's walk from p reaches r twice -- once through q1, once through
        // q2 -- which is the revisit this test exists to exercise.
        store.set_block(a.id, p.id, Some("")).expect("a diamond below p is not a cycle");

        assert_eq!(store.blocks_for(a.id).unwrap().len(), 1);
        assert_eq!(store.blocks_for(p.id).unwrap().len(), 2, "p still waits on both q1 and q2");
    }

    #[test]
    fn a_task_cannot_block_on_itself() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        assert!(store.set_block(a.id, a.id, Some("")).is_err());
    }

    /// The other half of the pair, read back OUT of the database rather than
    /// taken on faith from `unblock` returning `Ok(())`: a no-op that quietly
    /// left the row behind would be invisible from `unblock`'s own return
    /// value and total from `blocks_for`'s.
    #[test]
    fn unblocking_removes_the_edge_and_only_that_edge() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        let c = store.create_task(board(&store), "c", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("needs the migration first")).unwrap();
        store.set_block(a.id, c.id, Some("needs the CLI")).unwrap();

        store.unblock(a.id, b.id).unwrap();

        let remaining = store.blocks_for(a.id).unwrap();
        assert_eq!(remaining.len(), 1, "only the one edge named should go");
        assert_eq!(remaining[0].blocked_by, c.id);
    }

    /// Unblocking something that was never a block, or was already removed,
    /// ends in the same state either way -- not an error a caller has to
    /// special-case.
    #[test]
    fn unblocking_something_never_blocked_is_not_an_error() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        store.unblock(a.id, b.id).unwrap();
        assert!(store.blocks_for(a.id).unwrap().is_empty());
    }

    /// Once a block is lifted, the edge that would have closed a cycle is
    /// free to be added: a refusal is about the graph as it stands, not a
    /// permanent memory of a pair of ids.
    #[test]
    fn unblocking_a_link_in_a_cycle_lets_it_be_closed_the_other_way() {
        let store = seeded();
        let a = store.create_task(board(&store), "a", Actor::User).unwrap();
        let b = store.create_task(board(&store), "b", Actor::User).unwrap();
        store.set_block(a.id, b.id, Some("")).unwrap();
        store.set_block(b.id, a.id, Some("")).expect_err("still a cycle while a->b stands");

        store.unblock(a.id, b.id).unwrap();
        store.set_block(b.id, a.id, Some("now it's b waiting on a")).unwrap();

        let blocks = store.blocks_for(b.id).unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].blocked_by, a.id);
    }

    // ---- reads a manager can afford ----

    /// "Why did we do it this way" is asked months later, about a task nobody
    /// remembers the key of. Without this the board is a queue, not a memory.
    ///
    /// The brief's fixture, plus one assertion this fix round added: the one
    /// hit here was never superseded, so `NoteHit::superseded` must read
    /// `false` -- without this line, `search_flags_a_hit_that_was_later_superseded`
    /// below could pass against an implementation that returns `true` for
    /// every row unconditionally, and this test alone would never notice.
    #[test]
    fn decisions_are_searchable_across_every_task_in_a_repository() {
        let store = seeded();
        let a = store.create_task(board(&store), "storage", Actor::User).unwrap();
        let b = store.create_task(board(&store), "unrelated", Actor::User).unwrap();
        store
            .add_note(a.id, NoteKind::Decision, Actor::Manager, "sqlite over files", json!({}))
            .unwrap();
        store
            .add_note(b.id, NoteKind::Progress, Actor::Manager, "sqlite is installed", json!({}))
            .unwrap();

        let hits = store.search_notes(repo(), "sqlite", Some(NoteKind::Decision)).unwrap();
        assert_eq!(hits.len(), 1, "narrowing to decisions skips the progress chatter");
        assert_eq!(hits[0].note.task_id, a.id);
        assert!(!hits[0].superseded, "nothing has ever replaced this decision");

        let all = store.search_notes(repo(), "sqlite", None).unwrap();
        assert_eq!(all.len(), 2);
    }

    /// The whole reason this fix round exists: SQLite's `LIKE` treats `%` and
    /// `_` as wildcards even when they appear IN THE SEARCH TERM, and the two
    /// terms most likely to appear in a search of this tool's own history are
    /// exactly those characters -- a table name (`task_notes`) and a
    /// percentage (`50%`). An unescaped search silently returns more than it
    /// claims to, and nothing in the result says so.
    #[test]
    fn a_percent_or_underscore_in_the_query_is_matched_literally_not_as_a_wildcard() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        store.add_note(task.id, NoteKind::Finding, Actor::User, "grep task_notes", json!({})).unwrap();
        store.add_note(task.id, NoteKind::Finding, Actor::User, "taskXnotes typo", json!({})).unwrap();
        store.add_note(task.id, NoteKind::Finding, Actor::User, "hit rate is 50%", json!({})).unwrap();
        store.add_note(task.id, NoteKind::Finding, Actor::User, "5000 requests", json!({})).unwrap();

        let underscore_hits = store.search_notes(repo(), "task_notes", None).unwrap();
        assert_eq!(underscore_hits.len(), 1, "`_` must match only a literal underscore");
        assert_eq!(underscore_hits[0].note.body, "grep task_notes");

        let percent_hits = store.search_notes(repo(), "50%", None).unwrap();
        assert_eq!(percent_hits.len(), 1, "`%` must match only a literal percent sign");
        assert_eq!(percent_hits[0].note.body, "hit rate is 50%");
    }

    /// The escape character itself has to be escaped, and correct only "by
    /// inspection" until a test proves it. `escape_like` runs three
    /// `.replace` calls in sequence -- backslash, then `%`, then `_` -- and
    /// the order is load-bearing: escaping backslash FIRST means the
    /// backslashes `%` and `_` insert next are never re-escaped by a step
    /// that already ran. A query with only a literal `\` and no `%` or `_`
    /// cannot tell that order apart from its reverse (nothing exists yet
    /// for a misordered backslash step to corrupt), so this combines a
    /// literal backslash with a `%` in the SAME query, which is exactly the
    /// shape that breaks under the wrong order: escaping `%` first inserts
    /// a backslash, and THEN escaping backslash (wrongly, last) doubles
    /// that inserted backslash too, along with the query's own literal one,
    /// scrambling the pattern.
    #[test]
    fn a_literal_backslash_in_the_query_is_matched_literally() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        store
            .add_note(task.id, NoteKind::Finding, Actor::User, "rate is 50%\\d always", json!({}))
            .unwrap();
        store
            .add_note(task.id, NoteKind::Finding, Actor::User, "5000d nothing else", json!({}))
            .unwrap();

        let hits = store.search_notes(repo(), "50%\\d", None).unwrap();
        assert_eq!(hits.len(), 1, "the literal backslash and percent must both match literally");
        assert_eq!(hits[0].note.body, "rate is 50%\\d always");
    }

    /// The brief's own fixture above cannot tell a repository-scoped search
    /// apart from one that searches every repository on the runner: both
    /// tasks it creates live in `repo()`. A second repository holding a note
    /// with the same matching body is what actually exercises the join's
    /// `WHERE t.repository_id = ?1` -- the same gap `notes_do_not_leak_between_tasks`
    /// and `a_listing_shows_only_its_own_repositorys_tasks` close for
    /// `notes_for` and `list_tasks`.
    #[test]
    fn search_does_not_leak_across_repositories() {
        let store = seeded();
        let other = store.register_repository_for_test("Other Thing");
        let ours = store.create_task(board(&store), "ours", Actor::User).unwrap();
        let theirs = store.create_task(main_of(&store, other), "theirs", Actor::User).unwrap();
        store.add_note(ours.id, NoteKind::Decision, Actor::User, "sqlite", json!({})).unwrap();
        store.add_note(theirs.id, NoteKind::Decision, Actor::User, "sqlite", json!({})).unwrap();

        let hits = store.search_notes(repo(), "sqlite", None).unwrap();
        assert_eq!(hits.len(), 1, "the other repository's matching note must not appear");
        assert_eq!(hits[0].note.task_id, ours.id);
    }

    /// Search does not hide a note that was later superseded, the same
    /// choice `notes_for` makes -- see `search_notes`'s doc for why filtering
    /// it out here would not actually close the gap it looks like it would
    /// close. Proven against what the database hands back, not asserted in
    /// prose: both notes come back when both match, `TaskNote::supersedes`
    /// still names the one the newer note replaced, and `NoteHit::superseded`
    /// tells a reader which of the two is the stale one without them having
    /// to notice the link themselves.
    #[test]
    fn search_does_not_hide_a_note_that_was_later_superseded() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let first = store
            .add_note(task.id, NoteKind::Decision, Actor::Manager, "sqlite over files", json!({}))
            .unwrap();
        let second = store
            .add_note_superseding(
                task.id,
                NoteKind::Decision,
                Actor::Manager,
                "sqlite, but see the earlier note about files",
                json!({}),
                first.id,
            )
            .unwrap();

        let hits = store.search_notes(repo(), "sqlite", None).unwrap();
        assert_eq!(hits.len(), 2, "the retracted decision is still a hit, same as notes_for");
        assert_eq!(hits[0].note.id, first.id);
        assert_eq!(hits[0].note.supersedes, None);
        assert!(hits[0].superseded, "the second note replaced this one");
        assert_eq!(hits[1].note.id, second.id);
        assert_eq!(
            hits[1].note.supersedes,
            Some(first.id),
            "the link a reader would need to notice the retraction without the flag"
        );
        assert!(!hits[1].superseded, "nothing has replaced the second note");
    }

    /// The coordinator's ruling, proven directly: `search_notes` flags a hit
    /// as superseded by inspecting `task_notes.supersedes` for ANY row that
    /// names it, not by checking whether the retracting note's own body
    /// matches `query`. So this is the case
    /// `search_does_not_hide_a_note_that_was_later_superseded` above cannot
    /// exercise -- there, both notes happen to contain "sqlite," which would
    /// let a wrong implementation that only flags a hit when the retracting
    /// note ALSO matches the query pass anyway. Here the retracting note
    /// deliberately shares no words with the query, so only a real
    /// `EXISTS` over the unfiltered table gets this right.
    #[test]
    fn search_flags_a_hit_that_was_later_superseded_even_when_the_retracting_note_does_not_match() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();
        let first = store
            .add_note(task.id, NoteKind::Decision, Actor::Manager, "use sqlite", json!({}))
            .unwrap();
        store
            .add_note_superseding(
                task.id,
                NoteKind::Decision,
                Actor::Manager,
                "use files after all",
                json!({}),
                first.id,
            )
            .unwrap();

        let hits = store.search_notes(repo(), "sqlite", None).unwrap();
        assert_eq!(hits.len(), 1, "only the original decision's body matches \"sqlite\"");
        assert_eq!(hits[0].note.id, first.id);
        assert!(
            hits[0].superseded,
            "flagged as revised even though the retracting note never matched the query"
        );
    }

    /// The two-hit ordering `search_does_not_hide_a_note_that_was_later_superseded`
    /// happens to exercise is not adversarial: every note built through
    /// `add_note` alone has `at`, `rowid`, and its UUIDv7 `id` all increase
    /// together, so nothing in this file's other fixtures can tell
    /// `search_notes`'s documented "oldest first" (`ORDER BY tn.at,
    /// tn.rowid`) apart from an implementation that instead orders by
    /// `rowid` or by `id`. `insert_note_with_at_for_test` breaks that
    /// correlation on purpose: `second_inserted` is written after
    /// `first_inserted` (so its `rowid` and `id` both say it came later),
    /// but carries the EARLIER `at`. Only a real sort on `at` gets the order
    /// right.
    #[test]
    fn search_orders_by_at_not_by_insertion_order() {
        let store = seeded();
        let task = store.create_task(board(&store), "t", Actor::User).unwrap();

        let first_inserted =
            store.insert_note_with_at_for_test(task.id, NoteKind::Finding, "sqlite alpha", 2_000);
        let second_inserted =
            store.insert_note_with_at_for_test(task.id, NoteKind::Finding, "sqlite beta", 1_000);

        let hits = store.search_notes(repo(), "sqlite", None).unwrap();
        assert_eq!(hits.len(), 2);
        assert_eq!(
            hits[0].note.id, second_inserted,
            "the earlier `at` sorts first, even though it was written to the table second"
        );
        assert_eq!(hits[1].note.id, first_inserted);
    }

    /// The failure mode of the whole arrangement is not an agent doing the
    /// wrong thing. It is a task sitting in `todo` that you assumed was in
    /// flight.
    #[test]
    fn a_task_that_has_not_moved_can_be_found_by_how_long_it_has_sat() {
        let store = seeded();
        let old = store.a_card_that_sat_for_test(
            repo(), "forgotten", TaskStatus::InProgress, Duration::from_secs(3 * 86_400));
        store.a_card_that_sat_for_test(repo(), "fresh", TaskStatus::InProgress, Duration::ZERO);

        let stale = store.list_tasks_stale_for(ours(), Duration::from_secs(86_400)).unwrap();
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].id, old);
    }

    /// One stale task, above, proves a task can be found this way at all --
    /// it says nothing about the order several of them come back in. An
    /// implementation with no `ORDER BY`, or one ordered by `created_at`
    /// instead of `status_since`, passes every test above and would still
    /// hand a manager the wrong task first, which defeats the point of a
    /// staleness view: surfacing the worst stall first. Creation order here
    /// is deliberately the OPPOSITE of staleness order -- `less_stale` is
    /// created first but backdated less -- so an implementation ordering by
    /// `created_at` returns these two rows swapped.
    #[test]
    fn several_stale_tasks_sort_worst_stall_first() {
        let store = seeded();
        let less_stale = store.a_card_that_sat_for_test(
            repo(), "less stale", TaskStatus::InProgress, Duration::from_secs(2 * 86_400));
        let more_stale = store.a_card_that_sat_for_test(
            repo(), "more stale", TaskStatus::InReview, Duration::from_secs(5 * 86_400));

        let stale = store.list_tasks_stale_for(ours(), Duration::from_secs(86_400)).unwrap();
        assert_eq!(stale.len(), 2);
        assert_eq!(stale[0].id, more_stale, "the one that has sat longest sorts first");
        assert_eq!(stale[1].id, less_stale);
    }

    /// The sort, apart from the filter. In the test above every clock of a
    /// card agrees (`a_card_that_sat_for_test` files it and leaves it), so an
    /// `ORDER BY status_since` or `ORDER BY created_at` passes it. Here each
    /// of those orders disagrees with `updated_at`'s, and both cards are
    /// listed under either clock, so only the ORDER BY decides:
    ///
    /// - `noted` was filed first and sat ten days in progress, but its agent
    ///   wrote three days ago: rowid, `created_at` and `status_since` all put
    ///   it first, while it moved most recently.
    /// - `silent` was filed second and sat five days with nothing on it.
    ///
    /// The worst stall first is `silent`.
    #[test]
    fn the_stale_sweep_sorts_on_the_last_movement() {
        let store = seeded();
        let day = Duration::from_secs(86_400);
        let noted = store.a_card_that_sat_for_test(repo(), "noted", TaskStatus::InProgress, 10 * day);
        store.insert_note_with_at_for_test(
            noted, NoteKind::Progress, "still on it", now_millis() - 3 * 86_400_000);
        let silent = store.a_card_that_sat_for_test(repo(), "silent", TaskStatus::InProgress, 5 * day);

        let stale: Vec<Uuid> =
            store.list_tasks_stale_for(ours(), day).unwrap().into_iter().map(|t| t.id).collect();
        assert_eq!(stale, [silent, noted], "the card that moved least recently sorts first");
    }

    /// The later of the two: a status move after a card's last note is its
    /// last movement. `updated_at` takes `status_since` into its max, so a
    /// card moved into review an hour ago, whose last note is three days
    /// old, has not stopped -- on the card and in the sweep alike. Measured
    /// from its notes and edits alone, it reads three days stale.
    #[test]
    fn a_move_after_the_last_note_is_the_last_movement() {
        let store = seeded();
        let day = Duration::from_secs(86_400);
        let moved = store.a_card_that_sat_for_test(repo(), "moved", TaskStatus::InReview, 10 * day);
        store.insert_note_with_at_for_test(
            moved, NoteKind::Progress, "handed over", now_millis() - 3 * 86_400_000);
        let an_hour_ago = now_millis() - 3_600_000;
        store
            .conn()
            .execute(
                "UPDATE tasks SET status_since = ?1 WHERE id = ?2",
                params![an_hour_ago, uuid_blob(moved)],
            )
            .unwrap();

        assert_eq!(store.get_task(moved).unwrap().updated_at, an_hour_ago);
        assert!(store.list_tasks_stale_for(ours(), day).unwrap().is_empty(), "moved an hour ago");
    }

    /// Done and cancelled tasks sit still forever and are not stale, they are
    /// finished. A staleness view that lists every completed task is a view
    /// nobody reads.
    #[test]
    fn finished_tasks_are_never_stale() {
        let store = seeded();
        store.a_card_that_sat_for_test(
            repo(), "shipped", TaskStatus::Done, Duration::from_secs(30 * 86_400));
        assert!(store.list_tasks_stale_for(ours(), Duration::from_secs(86_400)).unwrap().is_empty());
    }

    /// The brief's own fixture above only exercises `done`. The
    /// implementation excludes `status NOT IN ('done', 'cancelled')`
    /// together, and a `done`-only fixture cannot tell that apart from an
    /// implementation that excludes `done` alone and lets a stale, abandoned,
    /// cancelled task keep showing up on the board forever.
    #[test]
    fn cancelled_tasks_are_never_stale_either() {
        let store = seeded();
        store.a_card_that_sat_for_test(
            repo(), "abandoned", TaskStatus::Cancelled, Duration::from_secs(30 * 86_400));
        assert!(store.list_tasks_stale_for(ours(), Duration::from_secs(86_400)).unwrap().is_empty());
    }

    /// Which statuses the staleness view lists: a week-old card in each of
    /// the seven, and only the two where an agent is meant to be working come
    /// back. The same rule the boards draw (ov-28); a query written back as
    /// "everything but done and cancelled" lists backlog, todo and
    /// needs_decision here and goes red.
    #[test]
    fn only_active_work_is_listed_as_stale() {
        let store = seeded();
        let every = [
            TaskStatus::Backlog,
            TaskStatus::Todo,
            TaskStatus::NeedsDecision,
            TaskStatus::InProgress,
            TaskStatus::InReview,
            TaskStatus::Done,
            TaskStatus::Cancelled,
        ];
        for status in every {
            store.a_card_that_sat_for_test(
                repo(), status.as_str(), status, Duration::from_secs(7 * 86_400));
        }
        let mut listed: Vec<TaskStatus> = store
            .list_tasks_stale_for(ours(), Duration::from_secs(86_400))
            .unwrap()
            .into_iter()
            .map(|t| t.status)
            .collect();
        listed.sort_by_key(|s| s.as_str());
        assert_eq!(listed, [TaskStatus::InProgress, TaskStatus::InReview]);
    }

    /// A note is movement (the coordinator's ruling on ov-28): a card three
    /// days in progress whose agent wrote ten minutes ago has not stopped. So
    /// is an edit. The control is the same card before either, which is
    /// listed -- without it, a query that listed nothing would pass.
    #[test]
    fn a_note_or_an_edit_is_movement() {
        let store = seeded();
        let day = Duration::from_secs(86_400);
        let noted = store.a_card_that_sat_for_test(repo(), "noted", TaskStatus::InProgress, 3 * day);
        let edited = store.a_card_that_sat_for_test(repo(), "edited", TaskStatus::InReview, 3 * day);
        let listed = |store: &Store| -> Vec<Uuid> {
            store.list_tasks_stale_for(ours(), day).unwrap().into_iter().map(|t| t.id).collect()
        };
        assert_eq!(listed(&store).len(), 2, "the control: both have sat three days");

        store.add_note(noted, NoteKind::Progress, Actor::User, "still on it", json!({})).unwrap();
        store.update_task(edited, 1, &revision("edited", "a better reason")).unwrap();
        assert!(listed(&store).is_empty(), "a card that moved minutes ago was listed as stale");
    }

    /// Staleness is scoped to one repository, for the same reason
    /// `search_does_not_leak_across_repositories` exists: the brief's own
    /// fixture never registers a second repository, so it cannot distinguish
    /// a scoped query from one that stale-checks the whole runner.
    #[test]
    fn staleness_does_not_leak_across_repositories() {
        let store = seeded();
        let other = store.register_repository_for_test("Other Thing");
        // In progress, so it WOULD be listed if the query were not scoped:
        // a backlog task here would pass this test by the status rule alone.
        store.a_card_that_sat_for_test(
            other, "theirs, forgotten", TaskStatus::InProgress, Duration::from_secs(3 * 86_400));
        assert_eq!(
            store.list_tasks_stale_for(TaskScope::Repository(other), Duration::from_secs(86_400)).unwrap().len(),
            1,
            "the control: it is stale on its own board"
        );

        let ours_stale = store.list_tasks_stale_for(ours(), Duration::from_secs(86_400)).unwrap();
        assert!(ours_stale.is_empty(), "another repository's stale task must not appear in ours");
    }
}

/// A board from before the board had prefixes, opened by this build.
#[cfg(test)]
mod prefixless_boards {
    use super::*;

    fn id(n: u128) -> Uuid {
        Uuid::from_u128(0x0000_7e57_0000_0000_0000_0000_0000_0000 | n)
    }

    /// A database file exactly as a schema-11 runner left it: `Far Cooler`
    /// registered with the board and holding `fc`; `overnight` and `Far Cry`
    /// registered before it, prefixless, each with a `-1`; `Ovation`, also
    /// prefixless, registered after `overnight` and deriving the same `ov`; and on
    /// `overnight`, a second task blocked on the first, a note naming `-1`
    /// in its text, and a terminal opened for `-1`.
    fn schema_11_database(path: &std::path::Path) {
        let mut conn = Connection::open(path).unwrap();
        conn.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);").unwrap();
        crate::migrate::migrate_only_to(&mut conn, 11);
        let (root, host) = (uuid_blob(id(1)), uuid_blob(id(2)));
        let repo = |n: u128, name: &str, prefix: &str| {
            conn.execute(
                "INSERT INTO repositories VALUES (?1, ?2, ?3, ?4, '/r/.git', '', 1, ?5)",
                params![uuid_blob(id(n)), host, root, name, prefix],
            )
            .unwrap();
        };
        conn.execute("INSERT INTO repository_roots VALUES (?1, ?2, '/r', 0, 1)", params![root, host]).unwrap();
        repo(10, "overnight", "");
        repo(11, "Far Cooler", "fc");
        repo(12, "Far Cry", "");
        repo(13, "Ovation", "");
        let task = |n: u128, repo: u128, key: &str| {
            conn.execute(
                "INSERT INTO tasks (id, repository_id, key, title, status, status_since, created_at, resource_version)
                 VALUES (?1, ?2, ?3, ?3, 'backlog', 0, 0, 1)",
                params![uuid_blob(id(n)), uuid_blob(id(repo)), key],
            )
            .unwrap();
        };
        task(20, 10, "-1");
        task(21, 10, "-2");
        task(22, 11, "fc-1");
        task(23, 12, "-1");
        conn.execute_batch(&format!(
            "INSERT INTO task_notes (id, task_id, kind, actor, at, body, extra)
                 VALUES (x'{n}', x'{t21}', 'decision', 'user', 0, 'waits on -1, see there', '{{}}');
             INSERT INTO task_blocks (task_id, blocked_by, reason) VALUES (x'{t21}', x'{t20}', 'first');
             INSERT INTO workspaces (id, repository_id, branch, worktree_path, hidden, creation_failed, resource_version)
                 VALUES (x'{w}', x'{r10}', 'main', '/r', 0, 0, 1);
             INSERT INTO terminals (id, workspace_id, title, command_preset, intent, runtime_confirmed,
                 lease_generation, epoch, \"columns\", \"rows\", resource_version, task_id)
                 VALUES (x'{term}', x'{w}', 'agent', 'claude', 1, 0, 0, 0, 80, 24, 1, x'{t20}');",
            n = id(30).simple(),
            t20 = id(20).simple(),
            t21 = id(21).simple(),
            r10 = id(10).simple(),
            w = id(40).simple(),
            term = id(41).simple(),
        ))
        .unwrap();
    }

    fn opened() -> (std::path::PathBuf, Store) {
        let dir = farcooler_core::scratch::dir("prefixless");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("db.sqlite3");
        schema_11_database(&path);
        let store = Store::open_fixture(&path).expect("a schema-11 board opens");
        (dir, store)
    }

    /// Every board gets a prefix, by registration's own rule: `overnight`
    /// derives `ov`, and `Ovation`, registered after it, `ov2`: in
    /// registration order, so the older board wins. `Far Cry` derives `fc`,
    /// which `Far Cooler` already holds, so it gets `fc2` the way a second
    /// registration would. A board that already had one keeps it.
    #[test]
    fn a_board_registered_before_prefixes_gets_one_by_the_registration_rule() {
        let (dir, store) = opened();
        // Migration 0012 gave each repository its prefix, and 0015 gave it
        // to the repository's Main.
        let prefix = |n| store.main_workspace(id(n)).unwrap().task_prefix;
        assert_eq!(prefix(10), "ov");
        assert_eq!(prefix(11), "fc", "an assigned prefix is never recomputed");
        assert_eq!(prefix(12), "fc2", "a contested prefix resolves like registration's");
        assert_eq!(prefix(13), "ov2", "the older of two prefixless boards wins the prefix");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The backup is the schema-11 file as it was BEFORE the migration: a
    /// backup named `.bak-v11` but taken after would hold the renamed keys
    /// and be no way back at all.
    #[test]
    fn the_backup_is_the_board_before_the_migration() {
        let (dir, _store) = opened();
        let backup = Connection::open_with_flags(
            dir.join("db.sqlite3.bak-v11"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .expect("the backup is there");
        let version: String = backup
            .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, "11");
        let key: String = backup
            .query_row("SELECT key FROM tasks WHERE id = ?1", params![uuid_blob(id(20))], |r| r.get(0))
            .unwrap();
        assert_eq!(key, "-1", "the backup holds the key as it was");
        let former: i64 = backup
            .query_row("SELECT count(*) FROM pragma_table_info('tasks') WHERE name = 'former_key'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(former, 0, "and no trace of migration 12");
        drop(backup);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Its tasks are renamed, nothing that points at them moves, and the next
    /// key carries on from the renamed ones.
    #[test]
    fn its_tasks_take_the_prefix_and_keep_their_history() {
        let (dir, store) = opened();
        assert_eq!(store.get_task(id(20)).unwrap().key, "ov-1");
        assert_eq!(store.get_task(id(21)).unwrap().key, "ov-2");
        assert_eq!(store.get_task(id(22)).unwrap().key, "fc-1", "a prefixed board's keys are untouched");
        assert_eq!(store.get_task(id(23)).unwrap().key, "fc2-1");

        let notes = store.notes_for(id(21), None).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].body, "waits on -1, see there", "no note is rewritten");
        let blocks = store.blocks_for(id(21)).unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].blocked_by, id(20));
        assert_eq!(store.get_terminal(id(41)).unwrap().task_id, Some(id(20)));

        let main = store.main_workspace(id(10)).unwrap();
        assert_eq!(store.next_task_key(main.id).unwrap(), "ov-3");
        assert_eq!(
            store.list_tasks(TaskScope::Workspace(main.id), None).unwrap().len(),
            2,
            "both renamed tasks are on overnight's Main"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A repository that has no Main yet (created, then its registration
    /// failed before Main was made) gets one on asking, with a prefix by the
    /// collision rule, and never mints `-1`.
    #[test]
    fn a_repository_without_a_main_gets_one_with_a_free_prefix() {
        let store = Store::open_in_memory().unwrap();
        let host = Uuid::now_v7();
        let root = store.create_repository_root(host, "/r", 0).unwrap();
        let taken = store.create_repository(host, root.id, "Far Cooler", "/r/a/.git", "").unwrap().id;
        store.ensure_main_workspace(taken).unwrap();
        let bare = store.create_repository(host, root.id, "Far Cry", "/r/b/.git", "").unwrap().id;
        assert!(matches!(store.main_workspace(bare), Err(DomainError::NotFound)));

        let main = store.ensure_main_workspace(bare).unwrap().id;
        let first = store.create_task(main, "first", Actor::User).unwrap();
        assert_eq!(first.key, "fc2-1", "a real prefix, by the collision rule, not -1");
        assert_eq!(store.main_workspace(bare).unwrap().task_prefix, "fc2", "and it is stored");
        assert_eq!(store.create_task(main, "second", Actor::User).unwrap().key, "fc2-2");
    }

    /// The old key still names its task: the note above says `-1`, and a pane
    /// launched before the upgrade still exports it. On one board it is that
    /// board's task; asked of every board it is the two it always was, which
    /// a caller refuses rather than picks from.
    #[test]
    fn the_old_key_still_resolves() {
        let (dir, store) = opened();
        let found = store.tasks_with_key(Some(id(10)), "-1").unwrap();
        assert_eq!(found.iter().map(|t| t.id).collect::<Vec<_>>(), vec![id(20)]);
        assert_eq!(found[0].key, "ov-1", "and comes back under its new key");
        assert_eq!(store.tasks_with_key(Some(id(10)), "ov-1").unwrap().len(), 1);
        assert_eq!(store.tasks_with_key(None, "-1").unwrap().len(), 2, "still two boards' -1");
        assert!(store.tasks_with_key(Some(id(11)), "-1").unwrap().is_empty(), "never had one");
        std::fs::remove_dir_all(&dir).ok();
    }
}

/// A board from before `edited_at`, opened by this build: migration 13.
#[cfg(test)]
mod boards_from_before_card_times {
    use super::*;

    fn id(n: u128) -> Uuid {
        Uuid::from_u128(0x0000_7131_0000_0000_0000_0000_0000_0000 | n)
    }

    /// A database file as a schema-12 runner left it: one board, a task with
    /// a decision on it long after it was filed, and a task nothing happened
    /// to but its creation.
    fn opened() -> (std::path::PathBuf, Store) {
        let dir = farcooler_core::scratch::dir("card-times");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("db.sqlite3");
        {
            let mut conn = Connection::open(&path).unwrap();
            conn.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);").unwrap();
            crate::migrate::migrate_only_to(&mut conn, 12);
            conn.execute_batch(&format!(
                "INSERT INTO repository_roots VALUES (x'{root}', x'{host}', '/r', 0, 1);
                 INSERT INTO repositories VALUES (x'{repo}', x'{host}', x'{root}', 'overnight', '/r/.git', '', 1, 'ov');
                 INSERT INTO tasks (id, repository_id, key, title, status, status_since, created_at, resource_version)
                     VALUES (x'{decided}', x'{repo}', 'ov-1', 'decided', 'backlog', 1000, 1000, 1),
                            (x'{quiet}', x'{repo}', 'ov-2', 'quiet', 'backlog', 2000, 2000, 1);
                 INSERT INTO task_notes (id, task_id, kind, actor, at, body, extra)
                     VALUES (x'{n1}', x'{decided}', 'created', 'user', 1001, 'decided', '{{}}'),
                            (x'{n2}', x'{decided}', 'decision', 'user', 5000, 'because', '{{}}'),
                            (x'{n3}', x'{quiet}', 'created', 'user', 2001, 'quiet', '{{}}');",
                root = id(1).simple(),
                host = id(2).simple(),
                repo = id(3).simple(),
                decided = id(10).simple(),
                quiet = id(11).simple(),
                n1 = id(20).simple(),
                n2 = id(21).simple(),
                n3 = id(22).simple(),
            ))
            .unwrap();
        }
        let store = Store::open_fixture(&path).expect("a schema-12 board opens");
        (dir, store)
    }

    /// What was already on disk answers "last updated" the moment the board
    /// opens: the decision's time, not the migration's and not 1970. And a
    /// revision from before the migration, which left no time, is not
    /// invented as one -- `edited_at` is NULL until something is revised.
    #[test]
    fn an_old_board_reads_its_last_change_from_what_was_already_written() {
        let (dir, store) = opened();
        let decided = store.get_task(id(10)).unwrap();
        assert_eq!((decided.created_at, decided.updated_at), (1000, 5000));
        let quiet = store.get_task(id(11)).unwrap();
        assert_eq!(
            (quiet.created_at, quiet.updated_at),
            (2000, 2000),
            "a card nothing happened to reads as added, its creation note notwithstanding"
        );
        let edited: Option<i64> = store
            .conn()
            .query_row("SELECT edited_at FROM tasks WHERE id = ?1", params![uuid_blob(id(10))], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(edited, None, "no revision time was made up for the rows already there");
        std::fs::remove_dir_all(&dir).ok();
    }
}
