//! Fixtures for other crates' tests. Built only under `cfg(test)` or the
//! `testing` feature, which the daemon enables from its dev-dependencies.

use std::path::Path;

use rusqlite::{Connection, params};
use uuid::Uuid;

use crate::models::uuid_blob;

#[path = "testing_board.rs"]
mod board;
pub use board::{Board, seed_board};

/// `Store::open` for a file at an old schema, which it refuses (`Store::open_fixture`).
pub fn open_old_fixture(path: &Path) -> farcooler_core::Result<crate::Store> { crate::Store::open_fixture(path) }

/// Run `seed` on `tables` as if their triggers weren't there, and put each back word for word: how a test writes
/// the rows from before the engine, which nothing may write now.
pub fn behind_fences<T>(store: &crate::Store, tables: &[&str], seed: impl FnOnce(&Connection) -> T) -> T {
    let conn = store.conn();
    let mut fences: Vec<(String, String)> = Vec::new();
    for table in tables {
        let mut found = conn.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name=?1").unwrap();
        fences.extend(found.query_map([table], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()));
    }
    for (name, _) in &fences { conn.execute_batch(&format!("DROP TRIGGER \"{name}\"")).unwrap(); }
    let seeded = seed(&conn);
    for (_, sql) in &fences { conn.execute_batch(sql).unwrap(); }
    seeded
}

/// Writes a database file at `path` exactly as a schema-11 runner left it:
/// one repository, `repository`, named `overnight`, registered before the
/// board, so it has no task key prefix; and on it one task, `task`, keyed
/// `-1`. Opening it with `Store::open` runs migration 12 on it.
pub fn write_prefixless_board_at_schema_11(path: &Path, repository: Uuid, task: Uuid) {
    let mut conn = Connection::open(path).unwrap();
    conn.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);").unwrap();
    crate::migrate::migrate_only_to(&mut conn, 11);
    let (root, host) = (uuid_blob(Uuid::now_v7()), uuid_blob(Uuid::now_v7()));
    conn.execute("INSERT INTO repository_roots VALUES (?1, ?2, '/r', 0, 1)", params![root, host]).unwrap();
    conn.execute(
        "INSERT INTO repositories VALUES (?1, ?2, ?3, 'overnight', '/r/.git', '', 1, '')",
        params![uuid_blob(repository), host, root],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO tasks (id, repository_id, key, title, status, status_since, created_at, resource_version)
         VALUES (?1, ?2, '-1', 'first', 'backlog', 0, 0, 1)",
        params![uuid_blob(task), uuid_blob(repository)],
    )
    .unwrap();
}

/// A task's `edited_at`, which no `Task` field carries: the time of the
/// last revision that changed a field, or `None` if nothing has been
/// revised since the column existed. For a test that has to tell "this write
/// was dated" from "this write landed in the same millisecond as creation",
/// which `updated_at` alone cannot.
pub fn edited_at(store: &crate::Store, task: Uuid) -> Option<i64> {
    store
        .conn()
        .query_row("SELECT edited_at FROM tasks WHERE id = ?1", params![uuid_blob(task)], |r| r.get(0))
        .expect("the task exists")
}

/// Move every queued answer's `enqueued_at` back by `by_ms`, for a test of
/// what happens to an answer that has waited too long.
pub fn backdate_answer_wakes(store: &crate::Store, by_ms: i64) {
    store.conn().execute("UPDATE answer_wakes SET enqueued_at = enqueued_at - ?1", params![by_ms]).unwrap();
}

/// The same for every queued hold that ended.
pub fn backdate_hold_wakes(store: &crate::Store, by_ms: i64) {
    store.conn().execute("UPDATE hold_wakes SET enqueued_at = enqueued_at - ?1", params![by_ms]).unwrap();
}

/// The same for every queued message (ov-711).
pub fn backdate_message_wakes(store: &crate::Store, by_ms: i64) {
    store.conn().execute("UPDATE message_wakes SET enqueued_at = enqueued_at - ?1", params![by_ms]).unwrap();
}

/// The same for every held composed message (ov-468).
pub fn backdate_compose_holds(store: &crate::Store, by_ms: i64) {
    store.conn().execute("UPDATE compose_holds SET enqueued_at = enqueued_at - ?1", params![by_ms]).unwrap();
}

/// Rewrite every kept wait for an Enter (ov-816), as `change` makes it:
/// a wait some other runner's claude, or an older start, left.
pub fn rewrite_compose_waits(store: &crate::Store, change: impl Fn(&str) -> String) {
    for wait in store.compose_waits().unwrap() {
        store.conn().execute("UPDATE compose_waits SET wait = ?2 WHERE id = ?1", params![crate::models::uuid_blob(wait.id), change(&wait.wait)]).unwrap();
    }
}

/// Mark every held composed message claimed, as a restart mid-typing leaves it.
pub fn claim_compose_holds(store: &crate::Store) {
    store.conn().execute("UPDATE compose_holds SET claimed_at = 1", []).unwrap();
}

/// The store's own clock, for a test that sets a time relative to it.
pub fn now_millis() -> i64 {
    crate::tasks::now_millis()
}

/// A note on `task` as a newer build might write it: a kind and an actor
/// this build has no word for.
pub fn note_from_a_newer_build(store: &crate::Store, task: Uuid, kind: &str, actor: &str, body: &str) {
    store
        .conn()
        .execute(
            "INSERT INTO task_notes (id, task_id, kind, actor, at, body, extra) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '{}')",
            params![uuid_blob(Uuid::now_v7()), uuid_blob(task), kind, actor, crate::tasks::now_millis(), body],
        )
        .unwrap();
}

/// Remove the plan layer from a database: its themes, rulings (ov-304), the
/// line and its landings (ov-872), its history, budgets (ov-307) and CI reads,
/// children first. What deleting the experiment's migrations would leave
/// behind, for the drill that checks the board reads the same without it.
/// `agents` and `ticket_work` stay: they are the board's record of who works a
/// task (ov-213), as `task_workers` was.
pub fn drop_plan_layer(store: &crate::Store) {
    store
        .conn()
        .execute_batch(
            "DROP TABLE plan_budgets; DROP TABLE board_ci; DROP TABLE landing_tickets; DROP TABLE line_events;
             DROP TABLE landings; DROP TABLE ticket_lines;
             DROP TABLE board_ruling_tasks; DROP TABLE board_rulings;
             DROP TABLE board_theme_tasks; DROP TABLE board_themes;",
        )
        .unwrap();
}

/// Forget every pane's recorded Claude login, as a pane from before they
/// were recorded (ov-583).
pub fn forget_terminal_logins(store: &crate::Store) {
    store.conn().execute("DELETE FROM terminal_logins", []).unwrap();
}

/// Make the members' own-login policy unreadable (ov-652 review 1, item 5):
/// a read of it fails as a damaged table would.
pub fn break_member_login_policy(store: &crate::Store) {
    store.conn().execute_batch("DROP TABLE member_login_policy").unwrap();
}

/// Make the kept revoked marks unwritable (ov-832): a lift of one fails as
/// a damaged table would.
pub fn break_revoked_marks(store: &crate::Store) {
    store.conn().execute_batch("DROP TABLE revoked_marks").unwrap();
}

/// Fixture-only: run one statement on the store's connection (no params).
pub fn exec_for_tests(store: &crate::Store, sql: &str) { store.conn().execute(sql, []).unwrap(); }

/// Mark `item` of a seeded board as the red-main fix, as the engine records one marked at `at_ms`.
pub fn seed_red_main_fix_mark(store: &crate::Store, workspace: Uuid, item: &str, at_ms: i64) {
    use farcooler_workflow::{Command, Grant, Input};
    let mut state = store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    state.red_main_fix = Some(item.into());
    store.workflow_state_for_tests(&state).unwrap();
    let revision = state.revision + 1;
    let input = Input { schema: 1, id: format!("mark-{revision}"), workspace: workspace.to_string(), expected_revision: state.revision,
        epoch: state.epoch, source: "controller".into(), source_sequence: revision, now_ms: at_ms, grant: Grant::Controller,
        landing_holds: Default::default(), busy_resources: Default::default(),
        command: Command::SetRedMainFix { item: item.into(), enabled: true } };
    store.conn().execute("INSERT INTO workflow_events(workspace,revision,id,payload,payload_hash,notices) VALUES(?1,?2,?3,?4,'h','[]')",
        params![input.workspace, revision, input.id, serde_json::to_string(&input).unwrap()]).unwrap();
}

/// Leave a seeded landing group unsure what its push did, since `since_ms`.
pub fn seed_landing_uncertain(store: &crate::Store, workspace: Uuid, group: &str, reason: &str, since_ms: i64) {
    let mut state = store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    let item = state.items.get_mut(group).unwrap();
    (item.phase, item.failure, item.since_ms) = (farcooler_workflow::Phase::Uncertain, Some(reason.into()), since_ms);
    store.workflow_state_for_tests(&state).unwrap();
}

/// Fixture-only: hold `group` as a check that failed twice in only its own self-test leaves it, since `since_ms`.
pub fn seed_landing_self_test_hold(store: &crate::Store, workspace: Uuid, group: &str, since_ms: i64) {
    let mut state = store.workflow_state(&workspace.to_string()).unwrap().unwrap();
    let item = state.items.get_mut(group).unwrap();
    let why = format!("{}: log /l. Once the cause is fixed, `workflow retry {group}` runs the check again.",
        farcooler_workflow::SELF_TEST_WAIT);
    (item.phase, item.failure, item.since_ms) = (farcooler_workflow::Phase::Blocked, Some(why), since_ms);
    store.workflow_state_for_tests(&state).unwrap();
}

/// Fixture-only: make `task`'s notes and its column `by_ms` older, as though that long had passed.
pub fn age_card_for_tests(store: &crate::Store, task: Uuid, by_ms: i64) {
    behind_fences(store, &["tasks"], |conn| {
        let id = task.as_bytes().as_slice();
        conn.execute_batch("DROP TRIGGER task_notes_forbid_update").unwrap();
        conn.execute("UPDATE task_notes SET at = at - ?1 WHERE task_id = ?2", rusqlite::params![by_ms, id]).unwrap();
        conn.execute("UPDATE tasks SET status_since = status_since - ?1 WHERE id = ?2", rusqlite::params![by_ms, id]).unwrap();
    })
}

/// Fixture-only: the row count of `table`.
pub fn count_rows_for_tests(store: &crate::Store, table: &str) -> i64 {
    store.conn().query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
}

/// A landing as the old landing code left it (ov-960): `state` (its stored
/// word) since `state_since`, with `sha` pushed and `tickets` on it. Nothing
/// writes landings any more, so a test seeds the history it reads.
pub fn old_landing(store: &crate::Store, workspace: Uuid, number: u32, state: &str, sha: Option<&str>, tickets: &[Uuid], state_since: i64) -> Uuid {
    behind_fences(store, &["landings", "landing_tickets"], |conn| old_landing_in(conn, workspace, number, state, sha, tickets, state_since))
}

fn old_landing_in(conn: &Connection, workspace: Uuid, number: u32, state: &str, sha: Option<&str>, tickets: &[Uuid], state_since: i64) -> Uuid {
    let id = Uuid::now_v7();
    conn.execute(
        "INSERT INTO landings (id, workspace_id, number, route, base, pushed_sha, state, state_since, title, collecting, actor, created_at, resource_version)
         VALUES (?1, ?2, ?3, 'push', 'origin/main', ?4, ?5, ?6, '', 0, 'manager', 1, 1)",
        rusqlite::params![id.as_bytes().as_slice(), workspace.as_bytes().as_slice(), number, sha, state, state_since],
    )
    .unwrap();
    for task in tickets {
        conn.execute(
            "INSERT INTO landing_tickets (landing_id, task_id, added_at) VALUES (?1, ?2, 1)",
            rusqlite::params![id.as_bytes().as_slice(), task.as_bytes().as_slice()],
        )
        .unwrap();
    }
    id
}

/// How many receipts a workflow board holds for a cancel, refusals included (each stays for good).
pub fn workflow_cancel_receipt_count(store: &crate::Store, workspace: &str) -> i64 {
    store.conn().query_row("SELECT count(*) FROM workflow_receipts WHERE workspace = ?1 AND payload LIKE '%Cancel%'", [workspace], |r| r.get(0)).unwrap()
}

/// Seeds `n` engine landing groups on `workspace` (ov-1765), one ticket in review each, `group-000` oldest:
/// running at the gate, so `landing.list` has steps and commits to carry. Returns the tickets.
pub fn seed_landing_groups(store: &crate::Store, workspace: Uuid, n: usize) -> Vec<crate::models::Task> {
    use farcooler_workflow::*;
    use std::collections::{BTreeMap, BTreeSet};
    let stage = |id: &str, kind: StageKind| Stage {
        id: id.into(), kind, progression: Progression::Automatic, max_attempts: 1,
        operation: OperationSpec { adapter_version: "fixture/v1".into(), arguments: vec![id.into()], environment: BTreeMap::new() },
        routes: BTreeMap::new(), limit: 0,
    };
    let stages = vec![stage("base", StageKind::AwaitBase), stage("fold", StageKind::Fold), stage("gate", StageKind::Run),
        stage("push", StageKind::Push), stage("ci", StageKind::AwaitCi)];
    seed_board(store, workspace, crate::models::Actor::User, |board| {
    let tasks: Vec<_> = (0..n).map(|i| board.card(&format!("t{i}"))).collect();
    for task in &tasks { board.status(task, crate::models::TaskStatus::InReview); }
    let mut state = State::empty(workspace.to_string(), 1);
    state.revision = 3;
    for (i, task) in tasks.iter().enumerate() {
        let definition = Definition { machine: None, schema: 2, source: "group/landing".into(), stages: stages.clone(), max_reworks: 0,
            rework_target: None, groups: BTreeMap::new(), models: BTreeMap::new(), fallbacks: Default::default(), send_backs: None, build_folders: None, script_policies: Default::default(), start_policy: None, limits: None, policies: Default::default() };
        let item = Item { start_load: None, execution: None, restart: None, reuse_checkout: false, carried_progress: false, changed_step: None, history: Vec::new(), reason: None, landing_ci: None, stopped_from: None, definition, pin: "pin".into(), policy_pin: "policy".into(), dependencies: BTreeSet::new(),
            resource: "ref:origin:main".into(), stage: 2, iteration: 0, attempt: 0, fence: 1, phase: Phase::Running, run: "run".into(),
            pending: None, candidate: Some("abc1234".into()), last_evidence: None, stopping: None, cancel_reason: None, closed: None, failure: None, queue_hold: None, never_lands: false, left_queue: false, group_failure: None, deciding: None, hook_calls: BTreeMap::new(), hook_refused: None, ci_reruns: BTreeMap::new(), ci_retry: None, landed: None,
            rework_history: vec![], back_edges: BTreeMap::new(), retries: 0, refused_launch: None, pushed: None,
            members: vec![Member { item: task.key.clone(), candidate: format!("cand-{i}") }],
            handed: vec![], since_ms: 100 + i as i64, wait_since: None,
            group_of: Some(GroupOf { name: "landing".into(), pin: "pin".into() }), grouped_in: None, models: BTreeMap::new(), moved: Default::default(), resume_after_stop: false, limit_stop: None, outage: None, held_from: None, startup_relaunched: false, resumed: false, tree: None,
            sent_back: vec![], fold_returned: None, brief: None, follows: None, followers: vec![], passes: Default::default(), review_rounds: 0, rejections: vec![] };
        state.items.insert(format!("group-{i:03}"), item);
    }
    let conn = board.conn;
    conn.execute("INSERT INTO workflow_states(workspace,revision,epoch,state) VALUES(?1,3,1,?2)",
        params![workspace.to_string(), serde_json::to_string(&state).unwrap()]).unwrap();
    for t in &tasks {
        conn.execute("INSERT INTO workflow_owned_items(workspace,item,task_id) VALUES(?1,?2,?3)",
            params![workspace.to_string(), t.key, t.id.as_bytes().as_slice()]).unwrap();
    }
    tasks
    })
}

/// The rows of a query of ours over the database file `path`, read only.
pub fn rows4(path: &std::path::Path, query: &str, bound: i64) -> Vec<(String, String, i64, String)> {
    let conn = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let mut stmt = conn.prepare(query).unwrap();
    stmt.query_map([bound], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().map(|row| row.unwrap()).collect()
}

/// Make the engine the owner of `task`'s run, as an enqueue does.
pub fn own_by_engine(store: &crate::Store, task: &crate::models::Task) {
    store.conn().execute("INSERT INTO workflow_owned_items(workspace,item,task_id) VALUES(?1,?2,?3)",
        params![task.workspace_id.to_string(), task.key, task.id.as_bytes().as_slice()]).unwrap();
}

/// CI's verdict on the landing group `group` of `seed_landing_groups`, which pushed `sha` to the shared target: the
/// group's own record, and the settled Push that orders verdicts (`workflow_landing_ci`).
pub fn seed_landing_verdict(store: &crate::Store, workspace: Uuid, group: &str, sha: &str, ci: farcooler_workflow::LandingCi) {
    let ws = workspace.to_string();
    let mut state = store.workflow_state(&ws).unwrap().unwrap();
    let item = state.items.get_mut(group).unwrap();
    (item.pushed, item.landing_ci) = (Some(sha.into()), Some(ci));
    let payload = serde_json::json!({ "kind": { "Execute": "Push" }, "item": group, "candidate": sha, "resource": item.resource });
    store.workflow_state_for_tests(&state).unwrap();
    let conn = store.conn();
    // The fixture's state was written with no event behind it, which an outbox row must name.
    conn.execute("INSERT OR IGNORE INTO workflow_events(workspace,revision,id,payload,payload_hash,notices) VALUES(?1,?2,'seed','{}','','[]')",
        params![ws, state.revision as i64]).unwrap();
    conn.execute("INSERT OR IGNORE INTO workflow_outbox(workspace,id,revision,payload,payload_hash,active,dispatch_state) VALUES(?1,?2,?3,?4,'',0,'settled')",
        params![ws, format!("push-{sha}"), state.revision as i64, payload.to_string()]).unwrap();
}
