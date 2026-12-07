//! Moving a runner's state to another machine (ov-1679, reports/ov-1661.md §2).
//!
//! A runner copied while stopped carries everything, but its database stores absolute paths: the runtime root, the
//! repository checkouts and the worktrees. On the new machine every one of them changes. This rewrites the mutable
//! ones, old prefix to new, in one transaction: the path columns, and the worktree paths inside the engine's JSON,
//! which are each run's record in `workflow_states` and each build-output clean-up in `engine_build_cleanup`
//! (ov-1700). The published workflow configurations hold paths too, but those rows are immutable: the daemon's
//! `runner_move` publishes a moved copy of each instead. The outbox's effects and the event log keep their old
//! paths: they're history, immutable, and receipts are bound to their exact bytes.
use farcooler_workflow::{RunRecord, RunTree, State, cleanup::{CleanupEffect, CleanupResult}};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::Store;

/// Every column that holds an absolute path on this runner, by table. Kept in step with the schema by
/// `every_path_column_is_moved_or_named`: a new path column fails that test until it's listed here or in
/// `NOT_MOVED`. `lanes` and `task_workers`, which ov-1661 names, were folded into `ticket_lines` and `agents` by
/// the line migration; the database is migrated before it moves, so neither is left to rewrite.
pub const PATH_COLUMNS: &[(&str, &str)] = &[
    ("repository_roots", "path"),
    ("repositories", "canonical_git_dir"),
    ("worktrees", "worktree_path"),
    ("ticket_lines", "worktree_path"),
    ("agents", "session_cwd"),
    ("check_in_occurrences", "rollout_path"),
    ("terminal_logins", "config_dir"),
];

/// Columns whose names say "path" but that hold no absolute path on this runner, and why each stays.
#[cfg(test)]
pub(crate) const NOT_MOVED: &[(&str, &str, &str)] = &[
    ("worktree_lfs_pointers", "path", "relative to its worktree, from `git ls-files`"),
];

/// One old prefix and what it becomes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Prefix {
    pub old: String,
    pub new: String,
}

/// The prefixes a move rewrites, longest old prefix first, so the runtime root wins over the home it sits in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Prefixes(Vec<Prefix>);

/// Where a prefix may start and end inside a longer value: a command line, a `PATH`, a `--flag=value`.
fn boundary(c: char) -> bool {
    matches!(c, ':' | '=' | ' ' | '\t' | '\n' | '"' | '\'' | ',' | ';' | '(' | ')')
}

fn normal(path: &str) -> Result<String, String> {
    let trimmed = path.trim_end_matches('/');
    if !trimmed.starts_with('/') {
        return Err(format!("{path} isn't an absolute path."));
    }
    if trimmed.split('/').any(|part| part == "." || part == "..") || trimmed.contains("//") {
        return Err(format!("{path} has to be written without `.`, `..` or `//`."));
    }
    if trimmed.chars().any(|c| c.is_control() || boundary(c) && c != ' ') {
        return Err(format!("{path} has a character a stored path can't be matched on."));
    }
    Ok(trimmed.to_string())
}

/// Whether `path` is `prefix` or inside it.
fn under(path: &str, prefix: &str) -> bool {
    path == prefix || path.strip_prefix(prefix).is_some_and(|rest| rest.starts_with('/'))
}

impl Prefixes {
    /// Refuses a relative prefix, the same old prefix twice, and a new prefix inside an old one: a second run would
    /// move those paths again, and the source runner's own paths would look like ones to move.
    pub fn new(pairs: impl IntoIterator<Item = (String, String)>) -> Result<Self, String> {
        let mut prefixes = Vec::new();
        for (old, new) in pairs {
            if old.trim_end_matches('/').is_empty() && old.starts_with('/') {
                return Err("The old prefix can't be `/`: every path is under it.".into());
            }
            let (old, new) = (normal(&old)?, normal(&new)?);
            prefixes.push(Prefix { old, new });
        }
        if prefixes.is_empty() {
            return Err("Name at least one old prefix and its new one.".into());
        }
        for a in &prefixes {
            if prefixes.iter().filter(|b| b.old == a.old).count() > 1 {
                return Err(format!("{} is named twice.", a.old));
            }
            if let Some(b) = prefixes.iter().find(|b| under(&a.new, &b.old)) {
                return Err(format!("The new {} is inside the old {}. Move to a path outside the old runner's.", a.new, b.old));
            }
        }
        prefixes.sort_by(|a, b| b.old.len().cmp(&a.old.len()).then_with(|| a.old.cmp(&b.old)));
        Ok(Self(prefixes))
    }

    pub fn iter(&self) -> impl Iterator<Item = &Prefix> { self.0.iter() }

    /// Whether `path` is under one of the old prefixes.
    pub fn is_old(&self, path: &str) -> bool { self.0.iter().any(|p| under(path, &p.old)) }

    /// Whether `path` is under one of the new prefixes: where the move put it, or where it already was.
    pub fn is_new(&self, path: &str) -> bool { self.0.iter().any(|p| under(path, &p.new)) }

    /// `path` moved by the longest old prefix it starts with, or `None` when it starts with none.
    pub fn map(&self, path: &str) -> Option<String> {
        self.0.iter().find(|p| under(path, &p.old)).map(|p| format!("{}{}", p.new, &path[p.old.len()..]))
    }

    /// `text` with every old prefix that stands as a path inside it moved: at its start or after a separator, and
    /// followed by `/`, a separator or the end. `None` when nothing moved.
    pub fn map_text(&self, text: &str) -> Option<String> {
        let mut out = String::with_capacity(text.len());
        let mut changed = false;
        let mut at = 0;
        let mut previous: Option<char> = None;
        while at < text.len() {
            let rest = &text[at..];
            let starts = previous.is_none_or(boundary);
            let found = starts.then(|| self.0.iter().find(|p| {
                rest.starts_with(p.old.as_str())
                    && rest[p.old.len()..].chars().next().is_none_or(|c| c == '/' || boundary(c))
            })).flatten();
            if let Some(prefix) = found {
                out.push_str(&prefix.new);
                at += prefix.old.len();
                previous = prefix.old.chars().last();
                changed = true;
                continue;
            }
            let c = rest.chars().next().expect("not at the end");
            out.push(c);
            at += c.len_utf8();
            previous = Some(c);
        }
        changed.then_some(out)
    }
}

/// One stored path the move rewrites.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PathChange {
    pub table: &'static str,
    pub column: &'static str,
    pub rowid: i64,
    pub before: String,
    pub after: String,
}

/// A stored path under no old prefix, which the move leaves as it is, and how many rows hold it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PathKept {
    pub table: &'static str,
    pub column: &'static str,
    pub value: String,
    pub rows: usize,
}

/// A path inside the engine's JSON which the move rewrites.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RunPathChange {
    pub table: &'static str,
    pub workspace: String,
    /// The run's item.
    pub item: String,
    pub before: String,
    pub after: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PathPlan {
    pub changed: Vec<PathChange>,
    pub runs: Vec<RunPathChange>,
    pub kept: Vec<PathKept>,
}

/// One JSON value to write back whole.
struct Rewrite {
    table: &'static str,
    column: &'static str,
    rowid: i64,
    before: String,
    after: String,
}

/// The paths one JSON value holds, moved in place, noting what moved and what stayed.
struct Moving<'a> {
    prefixes: &'a Prefixes,
    moved: Vec<(String, String, String)>,
    kept: Vec<String>,
}

impl Moving<'_> {
    fn path(&mut self, item: &str, path: &mut String) {
        match self.prefixes.map(path) {
            Some(after) => self.moved.push((item.into(), std::mem::replace(path, after.clone()), after)),
            None => self.kept.push(path.clone()),
        }
    }
    fn tree(&mut self, item: &str, tree: &mut Option<RunTree>) {
        if let Some(tree) = tree { self.path(item, &mut tree.path); }
    }
    fn records<'r>(&mut self, item: &str, records: impl IntoIterator<Item = &'r mut RunRecord>) {
        for record in records { self.tree(item, &mut record.tree); }
    }
    /// Every run's worktree in a board's state: live runs, their earlier runs, and the archive's.
    fn state(&mut self, state: &mut State) {
        for (id, item) in &mut state.items {
            self.tree(id, &mut item.tree);
            self.records(id, &mut item.history);
        }
        for (id, archived) in &mut state.archive {
            self.records(id, archived.last_run.iter_mut().chain(&mut archived.history));
        }
    }
}

/// What moving the paths inside the engine's JSON would write. Each value is read and written back as its own type,
/// so it stays spelled as the engine writes it: a clean-up is claimed by comparing its stored text.
fn plan_json(conn: &Connection, prefixes: &Prefixes, plan: &mut PathPlan) -> crate::workflow::Result<Vec<Rewrite>> {
    let mut rewrites = Vec::new();
    let mut kept: std::collections::BTreeMap<(&'static str, &'static str, String), usize> = Default::default();
    let mut read = |table: &'static str, column: &'static str, field: &'static str, workspace: &str, rowid: i64, before: String,
                    visit: &dyn Fn(&mut Moving<'_>, &str) -> serde_json::Result<String>| -> crate::workflow::Result<()> {
        let mut moving = Moving { prefixes, moved: Vec::new(), kept: Vec::new() };
        let after = visit(&mut moving, &before)?;
        for path in moving.kept { *kept.entry((table, field, path)).or_default() += 1; }
        if moving.moved.is_empty() { return Ok(()); }
        plan.runs.extend(moving.moved.into_iter()
            .map(|(item, before, after)| RunPathChange { table, workspace: workspace.into(), item, before, after }));
        rewrites.push(Rewrite { table, column, rowid, before, after });
        Ok(())
    };
    let rows = |sql: &str| -> rusqlite::Result<Vec<(i64, String, String)>> {
        conn.prepare(sql)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect()
    };
    if table_exists(conn, "workflow_states")? {
        for (rowid, workspace, raw) in rows("SELECT rowid, workspace, state FROM workflow_states ORDER BY workspace")? {
            read("workflow_states", "state", "tree.path", &workspace, rowid, raw, &|moving, raw| {
                let mut state: State = serde_json::from_str(raw)?;
                moving.state(&mut state);
                serde_json::to_string(&state)
            })?;
        }
    }
    if table_exists(conn, "engine_build_cleanup")? {
        for (rowid, workspace, raw) in rows("SELECT rowid, workspace, payload FROM engine_build_cleanup ORDER BY rowid")? {
            read("engine_build_cleanup", "payload", "payload.path", &workspace, rowid, raw, &|moving, raw| {
                let mut effect: CleanupEffect = serde_json::from_str(raw)?;
                let item = effect.item.clone();
                moving.tree(&item, &mut effect.tree);
                if let Some(directory) = &mut effect.directory { moving.path(&item, &mut directory.path); }
                serde_json::to_string(&effect)
            })?;
        }
        for (rowid, workspace, raw) in rows("SELECT rowid, workspace, result FROM engine_build_cleanup
            WHERE result IS NOT NULL ORDER BY rowid")?
        {
            let item: String = conn.query_row("SELECT coalesce(json_extract(payload, '$.item'), '') FROM engine_build_cleanup
                WHERE rowid = ?1", [rowid], |r| r.get(0))?;
            read("engine_build_cleanup", "result", "result.path", &workspace, rowid, raw, &|moving, raw| {
                let mut result: CleanupResult = serde_json::from_str(raw)?;
                if let Some(tree) = &mut result.retained_tree { moving.path(&item, &mut tree.path); }
                serde_json::to_string(&result)
            })?;
        }
    }
    plan.kept.extend(kept.into_iter().map(|((table, column, value), rows)| PathKept { table, column, value, rows }));
    Ok(rewrites)
}

fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        params![table, column], |r| r.get(0),
    )
}

/// What moving `conn`'s stored paths by `prefixes` would change, read only. A table an older schema lacks is skipped.
pub fn plan_paths(conn: &Connection, prefixes: &Prefixes) -> crate::workflow::Result<PathPlan> {
    let mut plan = plan_columns(conn, prefixes)?;
    plan_json(conn, prefixes, &mut plan)?;
    Ok(plan)
}

fn plan_columns(conn: &Connection, prefixes: &Prefixes) -> rusqlite::Result<PathPlan> {
    let mut plan = PathPlan::default();
    for &(table, column) in PATH_COLUMNS {
        if !has_column(conn, table, column)? { continue; }
        let mut stmt = conn.prepare(&format!(
            "SELECT rowid, {column} FROM {table} WHERE {column} IS NOT NULL AND {column} != '' ORDER BY rowid"))?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        let mut kept: std::collections::BTreeMap<String, usize> = Default::default();
        for row in rows {
            let (rowid, before) = row?;
            match prefixes.map(&before) {
                Some(after) => plan.changed.push(PathChange { table, column, rowid, before, after }),
                None => *kept.entry(before).or_default() += 1,
            }
        }
        plan.kept.extend(kept.into_iter().map(|(value, rows)| PathKept { table, column, value, rows }));
    }
    Ok(plan)
}

/// The triggers that could refuse the move's writes: every one that raises before an update of a table the plan
/// changes, by name, with the text that puts it back. Any fence on a path table counts, not a list of today's, so a
/// fence added later can't block a move again. Triggers that only record (`AFTER`, no `RAISE`) stay and run.
fn update_fences(conn: &Connection, plan: &PathPlan, rewrites: &[Rewrite]) -> rusqlite::Result<Vec<(String, String)>> {
    let tables: std::collections::BTreeSet<&str> = plan.changed.iter().map(|c| c.table)
        .chain(rewrites.iter().map(|r| r.table)).collect();
    let mut stmt = conn.prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ?1
           AND sql LIKE '%BEFORE UPDATE%' AND sql LIKE '%RAISE(%' ORDER BY name")?;
    let mut fences = Vec::new();
    for table in tables {
        let rows = stmt.query_map([table], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows { fences.push(row?); }
    }
    Ok(fences)
}

/// An engine run, and why the move cares about it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct EngineRun {
    pub workspace: String,
    pub item: String,
    /// The run's phase, or the dispatch state of an effect still out.
    pub why: String,
}

/// The runs a move has to know about.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct EngineRuns {
    /// Running or queued: a run in a phase that runs or waits for a slot, a dependency or its landing group, and
    /// every effect the runner has still to settle. A move refuses while there's one.
    pub busy: Vec<EngineRun>,
    /// Waiting on a person (an approval or a review) or held. The engine moves an approval or review wait onto
    /// the moved publication when it starts; a held run keeps its old pin until it's resumed.
    pub parked: Vec<EngineRun>,
}

fn table_exists(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)", [name], |r| r.get(0))
}

/// The engine's runs in `conn` that aren't finished, read only. A ticket at rest on the board is no run.
pub fn engine_runs(conn: &Connection) -> crate::workflow::Result<EngineRuns> {
    use farcooler_workflow::Phase;
    let mut runs = EngineRuns::default();
    if table_exists(conn, "workflow_states")? {
        let mut stmt = conn.prepare("SELECT workspace, state FROM workflow_states ORDER BY workspace")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (workspace, raw) in rows {
            let state: farcooler_workflow::State = serde_json::from_str(&raw)?;
            for (item, run) in &state.items {
                if run.definition.is_ticket() { continue; }
                let entry = EngineRun { workspace: workspace.clone(), item: item.clone(), why: format!("{:?}", run.phase) };
                match run.phase {
                    Phase::Done | Phase::Failed | Phase::Cancelled => {}
                    Phase::WaitingApproval | Phase::WaitingReview | Phase::Held => runs.parked.push(entry),
                    Phase::Running | Phase::Starting | Phase::WaitingSlot | Phase::Blocked | Phase::Uncertain
                        | Phase::Cancelling | Phase::WaitingJoin | Phase::Joined | Phase::Stalled
                        | Phase::WaitingQuestion => runs.busy.push(entry),
                }
            }
        }
    }
    if table_exists(conn, "workflow_outbox")? {
        let mut stmt = conn.prepare(
            "SELECT workspace, coalesce(json_extract(payload, '$.item'), ''), dispatch_state FROM workflow_outbox
             WHERE active = 1 AND dispatch_state IN ('pending', 'claimed', 'admitted', 'uncertain') ORDER BY workspace, 2")?;
        let rows = stmt.query_map([], |r| Ok(EngineRun {
            workspace: r.get(0)?, item: r.get(1)?, why: format!("an effect still {}", r.get::<_, String>(2)?) }))?;
        for row in rows {
            let row = row?;
            if !runs.busy.iter().any(|b| b.workspace == row.workspace && b.item == row.item) { runs.busy.push(row); }
        }
    }
    Ok(runs)
}

/// `engine_runs` in the database at `db`, opened read only, so nothing in a copy is written before the move is
/// known to be safe.
pub fn engine_runs_at(db: &std::path::Path) -> crate::workflow::Result<EngineRuns> {
    let conn = Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(std::time::Duration::from_millis(500))?;
    engine_runs(&conn)
}

impl Store {
    /// Rewrite every stored path by `prefixes` in one transaction, and say what changed and what was left alone.
    /// Run again, it changes nothing: no moved path is under an old prefix (`Prefixes::new`).
    ///
    /// A ticket a run owns keeps its line's worktree path, and `workflow_excludes_ticket_lines_update` refuses every
    /// write to that line (ov-1699). A trigger can't tell the move from a hand edit, so, as the engine's own projection
    /// does (`workflow_projection::GUARDS`), the fences on the tables this rewrites are dropped for the length of this
    /// transaction and put back from their stored text: the catalog is byte-identical at commit, the immediate
    /// transaction keeps every other writer out meanwhile, and a failure rolls the drops back with the rest.
    pub fn move_paths(&self, prefixes: &Prefixes) -> farcooler_core::Result<PathPlan> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(crate::error::map_err)?;
        let unreadable = |_| farcooler_core::DomainError::OperationFailed;
        let mut plan = plan_columns(&tx, prefixes).map_err(crate::error::map_err)?;
        let rewrites = plan_json(&tx, prefixes, &mut plan).map_err(unreadable)?;
        let fences = update_fences(&tx, &plan, &rewrites).map_err(crate::error::map_err)?;
        for (name, _) in &fences {
            tx.execute_batch(&format!("DROP TRIGGER \"{name}\"")).map_err(crate::error::map_err)?;
        }
        for change in &plan.changed {
            let updated = tx.execute(
                &format!("UPDATE {} SET {} = ?1 WHERE rowid = ?2 AND {} = ?3", change.table, change.column, change.column),
                params![change.after, change.rowid, change.before],
            ).map_err(crate::error::map_err)?;
            if updated != 1 { return Err(farcooler_core::DomainError::OperationFailed); }
        }
        for change in &rewrites {
            let updated = tx.execute(
                &format!("UPDATE {} SET {} = ?1 WHERE rowid = ?2 AND {} = ?3", change.table, change.column, change.column),
                params![change.after, change.rowid, change.before],
            ).map_err(crate::error::map_err)?;
            if updated != 1 { return Err(farcooler_core::DomainError::OperationFailed); }
        }
        for (_, sql) in &fences { tx.execute_batch(sql).map_err(crate::error::map_err)?; }
        tx.commit().map_err(crate::error::map_err)?;
        Ok(plan)
    }

    /// `plan_paths` on this store, read only.
    pub fn plan_paths(&self, prefixes: &Prefixes) -> crate::workflow::Result<PathPlan> {
        plan_paths(&self.conn(), prefixes)
    }

    /// The prefixes of the move that published `pin` for `workspace`, if a move did: what its `runner move` receipt
    /// records. The engine reads them to tell a moved publication from a changed one (ov-1700).
    pub fn runner_move_prefixes(&self, workspace: &str, pin: &str) -> crate::workflow::Result<Option<Prefixes>> {
        let raw: Option<String> = self.conn().query_row(
            "SELECT payload FROM workflow_wire_receipts WHERE workspace = ?1 AND id = ?2",
            [workspace, &format!("runner-move:{pin}")], |r| r.get(0)).optional()?;
        let Some(raw) = raw else { return Ok(None) };
        let payload: serde_json::Value = serde_json::from_str(&raw)?;
        let Some(prefixes) = payload.pointer("/1/prefixes") else { return Ok(None) };
        let prefixes: Vec<Prefix> = serde_json::from_value(prefixes.clone())?;
        Ok(Prefixes::new(prefixes.into_iter().map(|p| (p.old, p.new))).ok())
    }

    /// `engine_runs` on this store.
    pub fn engine_runs(&self) -> crate::workflow::Result<EngineRuns> { engine_runs(&self.conn()) }

    /// A workspace's name, for the report.
    pub fn workspace_name(&self, workspace: &str) -> Option<String> {
        let id = uuid::Uuid::parse_str(workspace).ok()?;
        self.conn().query_row("SELECT name FROM workspaces WHERE id = ?1", [id.as_bytes().as_slice()], |r| r.get(0))
            .optional().ok().flatten()
    }

    /// Each workspace with a selected workflow, by id.
    pub fn workflow_selections(&self) -> crate::workflow::Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT workspace FROM workflow_bundle_selections ORDER BY workspace")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
}

#[cfg(test)]
#[path = "runner_move_tests.rs"]
mod tests;
