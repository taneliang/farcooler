//! ov-965: the engine owns only a ticket's stage. A ticket it holds with no run (its column) keeps every other
//! record open to the orchestrator: its line, plan rank and hold, its wait, its blocks and its subagents. A card
//! with a run, and a closed ticket, keep every fence. Each case runs at `legacy` and at `released`, and no
//! write may lift a fence to get through: the schema cookie must not move.
use super::*;
use crate::models::{Actor, TaskStatus};
use crate::ticket_lines::{LineUpdate, NewTicketLine, Stage};
use crate::waits::Wait;
use crate::workers::{EndReason, LinkedBy, WorkerRecord};
use farcooler_workflow::{Command, Definition, Grant, Input};

#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase { Legacy, Released }
const PHASES: [Phase; 2] = [Phase::Legacy, Phase::Released];

struct Board { _tmp: tempfile::TempDir, store: Store, ws: uuid::Uuid, other: uuid::Uuid, run: uuid::Uuid, ticket: crate::models::Task, sequence: std::cell::Cell<u64> }

impl Board {
    fn apply(&self, id: &str, command: Command) -> crate::workflow::Receipt {
        let n = self.sequence.get() + 1;
        self.sequence.set(n);
        let revision = self.store.workflow_state(&self.ws.to_string()).unwrap().map_or(0, |s| s.revision);
        self.store.workflow_apply(&Input { schema: 1, id: id.into(), workspace: self.ws.to_string(), expected_revision: revision, epoch: 1,
            source: "controller".into(), source_sequence: n, now_ms: 0, grant: Grant::Controller, landing_holds: Default::default(), busy_resources: Default::default(), command }).unwrap()
    }
    fn apply_as(&self, id: &str, grant: Grant, command: Command) -> crate::workflow::Receipt {
        let n = self.sequence.get() + 1;
        self.sequence.set(n);
        let revision = self.store.workflow_state(&self.ws.to_string()).unwrap().map_or(0, |s| s.revision);
        self.store.workflow_apply(&Input { schema: 1, id: id.into(), workspace: self.ws.to_string(), expected_revision: revision, epoch: 1,
            source: "controller".into(), source_sequence: n, now_ms: 0, grant, landing_holds: Default::default(), busy_resources: Default::default(), command }).unwrap()
    }
    fn cookie(&self) -> i64 { self.store.conn().query_row("PRAGMA schema_version", [], |r| r.get(0)).unwrap() }
    fn resting(&self) -> Vec<uuid::Uuid> {
        let conn = self.store.conn();
        let mut q = conn.prepare("SELECT task_id FROM engine_stage_tickets ORDER BY rowid").unwrap();
        q.query_map([], |r| r.get::<_, Vec<u8>>(0)).unwrap().map(|b| uuid::Uuid::from_slice(&b.unwrap()).unwrap()).collect()
    }
}

fn board(phase: Phase) -> Board {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("db.sqlite");
    let store = Store::open(&path).unwrap().legacy_for_tests();
    let repo = store.register_repository_for_test("Stage");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    let other = store.create_task(ws, "other", Actor::User).unwrap().id;
    let run = store.create_task(ws, "run", Actor::User).unwrap();
    let ticket = store.create_task(ws, "ticket", Actor::User).unwrap();
    let store = if phase == Phase::Released {
        drop(store);
        let store = Store::open(&path).unwrap().legacy_for_tests();
        let plan = preflight(&store.conn()).unwrap();
        store.engine_quiesce(joined(&store)).unwrap();
        store.engine_commit_for_test(&plan, &proof(&store), "stage").unwrap();
        store.engine_release(&plan, joined(&store)).unwrap();
        drop(store);
        Store::open(&path).unwrap().legacy_for_tests()
    } else { store };
    let b = Board { _tmp: tmp, store, ws, other, run: run.id, ticket, sequence: Default::default() };
    let tracker = Definition::tracker("owner");
    assert!(b.apply("run", Command::Enqueue { item: run.key.clone(), policy_pin: tracker.pin(), resource: "own-run".into(),
        dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker }).result.is_ok(), "the engine runs one card");
    let definition = Definition::ticket();
    let policy_pin = b.store.workflow_ticket_bundle(&definition).unwrap();
    assert!(b.apply("ticket", Command::Enqueue { item: b.ticket.key.clone(), policy_pin, resource: "own-ticket".into(),
        dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok(), "and tracks a ticket");
    let authority: String = b.store.conn().query_row("SELECT phase FROM engine_cutover_authority", [], |r| r.get(0)).unwrap();
    assert_eq!(authority, if phase == Phase::Legacy { "legacy" } else { "released" });
    assert!(b.store.task_is_tracked_ticket(b.ticket.id).unwrap());
    b
}

fn line() -> NewTicketLine { NewTicketLine { reason: "plan".into(), branch: "b".into(), worktree_id: None, worktree_path: "/p".into(), stack_parent: None } }
fn worker(id: &str) -> WorkerRecord {
    WorkerRecord { harness: "claude".into(), agent_id: id.into(), session_id: None, session_cwd: None,
        orchestrator_terminal: None, label: Some("build".into()), model: None, linked_by: LinkedBy::Orchestrator }
}

/// Lines, plan rank and a line's hold: what still stopped plan order and PR chips on a tracked card.
#[test]
fn a_ticket_at_rest_takes_its_line_rank_and_hold() {
    for phase in PHASES {
        let b = board(phase);
        let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
        let cookie = b.cookie();
        s.put_on_line(t, &line(), user).unwrap_or_else(|e| panic!("{phase:?}: a ticket goes on the line: {e:?}"));
        s.set_line_order(b.ws, &[t], user).unwrap_or_else(|e| panic!("{phase:?}: and takes a plan rank: {e:?}"));
        assert_eq!(s.ticket_line(t).unwrap().plan_rank, Some(1));
        s.update_line(t, &LineUpdate { branch: Some("c".into()), pr_number: Some(Some(7)), ..Default::default() }, user)
            .unwrap_or_else(|e| panic!("{phase:?}: its line is set: {e:?}"));
        for stage in [Stage::Building, Stage::Reviewing] {
            s.update_line(t, &LineUpdate { stage: Some(stage), ..Default::default() }, user).unwrap_or_else(|e| panic!("{phase:?}: PR stage {stage:?}: {e:?}"));
        }
        s.ensure_on_line(t, user).unwrap_or_else(|e| panic!("{phase:?}: dispatch finds it on the line: {e:?}"));
        assert_eq!(b.cookie(), cookie, "{phase:?}: no fence was lifted to get through");
        assert_eq!(s.get_task(t).unwrap().status, TaskStatus::Backlog, "{phase:?}: a line moves no column");
    }
}

/// A line's hold (`held_off`) is the landing queue's, which is fenced for everyone after release; at legacy a
/// ticket's line takes it like any other.
#[test]
fn a_ticket_at_rest_takes_a_line_hold_at_legacy() {
    let b = board(Phase::Legacy);
    let (s, t) = (&b.store, b.ticket.id);
    s.put_on_line(t, &line(), Actor::User).unwrap();
    s.update_line(t, &LineUpdate { held_off: Some(true), ..Default::default() }, Actor::User).expect("a ticket's line is held");
    assert!(s.ticket_line(t).unwrap().held_off);
}

/// Waits, holds, blocks and subagents already got through by dropping the fences for one write (ov-962). The
/// guards now say the rule, so none of these touches the schema.
#[test]
fn a_ticket_at_rest_takes_waits_blocks_and_subagents_with_no_fence_lifted() {
    for phase in PHASES {
        let b = board(phase);
        let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
        let cookie = b.cookie();
        s.set_wait(t, Some(Wait::Parked), user).unwrap_or_else(|e| panic!("{phase:?}: park: {e:?}"));
        s.set_wait(t, None, user).unwrap_or_else(|e| panic!("{phase:?}: clear: {e:?}"));
        let now = crate::tasks::now_millis();
        s.set_wait(t, Some(Wait::Until(now + 60_000)), user).unwrap_or_else(|e| panic!("{phase:?}: hold: {e:?}"));
        assert_eq!(s.release_due_holds(now + 120_000).unwrap().len(), 1, "{phase:?}: the hold lets go");
        s.set_block(t, b.other, Some("because")).unwrap_or_else(|e| panic!("{phase:?}: block: {e:?}"));
        s.set_block(t, b.other, Some("still")).unwrap_or_else(|e| panic!("{phase:?}: block again: {e:?}"));
        s.unblock(t, b.other).unwrap_or_else(|e| panic!("{phase:?}: unblock: {e:?}"));
        s.record_worker(t, &worker("a1"), user).unwrap_or_else(|e| panic!("{phase:?}: subagent: {e:?}"));
        s.end_worker(t, "claude", Some("a1"), EndReason::Finished, user).unwrap_or_else(|e| panic!("{phase:?}: subagent ends: {e:?}"));
        s.record_worker(t, &worker("a1"), user).unwrap_or_else(|e| panic!("{phase:?}: subagent resumes: {e:?}"));
        let agent: Vec<u8> = s.conn().query_row("SELECT agent_id FROM ticket_work WHERE task_id=?1 AND ended_at IS NULL",
            [t.as_bytes().as_slice()], |r| r.get(0)).unwrap();
        s.end_agent(uuid::Uuid::from_slice(&agent).unwrap(), crate::ticket_work::Verdict::Finished).unwrap_or_else(|e| panic!("{phase:?}: its agent ends: {e:?}"));
        assert_eq!(b.cookie(), cookie, "{phase:?}: no fence was lifted to get through");
    }
}

/// A ticket's hold leaves its column where the engine put it, so a ticket held in Todo must still let go.
#[test]
fn a_ticket_held_in_todo_lets_go() {
    for phase in PHASES {
        let b = board(phase);
        let (s, t) = (&b.store, b.ticket.id);
        assert!(b.apply("todo", Command::Move { item: b.ticket.key.clone(), to: "todo".into() }).result.is_ok());
        assert_eq!(s.get_task(t).unwrap().status, TaskStatus::Todo);
        let now = crate::tasks::now_millis();
        s.set_wait(t, Some(Wait::Until(now + 60_000)), Actor::User).unwrap();
        assert_eq!(s.get_task(t).unwrap().status, TaskStatus::Todo, "{phase:?}: the hold moves no column");
        assert_eq!(s.next_hold_due().unwrap(), Some(now + 60_000), "{phase:?}: the sweep waits for it");
        let gone = s.release_due_holds(now + 120_000).unwrap();
        assert_eq!(gone.iter().map(|(x, _)| x.id).collect::<Vec<_>>(), vec![t], "{phase:?}: it lets go");
    }
}

/// The column is the engine's alone, on a ticket and on a run; a run keeps every other fence too.
#[test]
fn the_stage_and_a_run_stay_the_engines() {
    for phase in PHASES {
        let b = board(phase);
        let (s, user) = (&b.store, Actor::User);
        assert!(s.set_task_status(b.ticket.id, TaskStatus::InProgress, user).is_err(), "{phase:?}: a hand never moves a ticket's column");
        let run = b.run;
        assert!(s.put_on_line(run, &line(), user).is_err(), "{phase:?}: a run's line is its own");
        assert!(s.set_wait(run, Some(Wait::Parked), user).is_err(), "{phase:?}: a run takes no wait");
        assert!(s.record_worker(run, &worker("a2"), user).is_err(), "{phase:?}: nor a hand subagent");
        if phase == Phase::Released {
            assert!(s.set_block(run, b.other, None).is_err(), "{phase:?}: nor a block");
            // The guards themselves, under any code path: a raw write to a run's records aborts.
            let raw = |sql: &str| s.conn().execute(sql, [run.as_bytes().as_slice()]).is_err();
            assert!(raw("UPDATE tasks SET wait_kind='parked' WHERE id=?1"), "the wait fence holds for a run");
            assert!(raw("UPDATE tasks SET status='done' WHERE id=?1"), "the stage fence holds for a run");
            let t = b.ticket.id.as_bytes().to_vec();
            assert!(s.conn().execute("UPDATE tasks SET status='done' WHERE id=?1", [&t]).is_err(), "and for a ticket");
            assert!(s.conn().execute("UPDATE tasks SET wait_kind='parked' WHERE id=?1", [&t]).is_ok(), "a ticket's wait is open");
        }
    }
}

/// The marker the guards read follows the engine's own state: a ticket at rest is on it, a run and a closed
/// ticket are not. Absence fences, so a missed sync fails closed.
#[test]
fn the_marker_follows_the_run() {
    for phase in PHASES {
        let b = board(phase);
        assert_eq!(b.resting(), vec![b.ticket.id], "{phase:?}: only the ticket at rest");
        assert!(b.apply("doing", Command::Move { item: b.ticket.key.clone(), to: "doing".into() }).result.is_ok());
        assert_eq!(b.resting(), vec![b.ticket.id], "{phase:?}: a column move keeps it at rest");
        let tracker = Definition::tracker("owner");
        assert!(b.apply("start", Command::Start { start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
            dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker, models: Default::default(), tree: None, with: vec![] }).result.is_ok());
        assert!(b.resting().is_empty(), "{phase:?}: Start takes it off");
        assert!(b.store.put_on_line(b.ticket.id, &line(), Actor::User).is_err(), "{phase:?}: and its line is the run's again");
        // A ticket that closes is fenced like a run.
        let second = b.store.create_task(b.ws, "second", Actor::User).unwrap();
        let definition = Definition::ticket();
        let policy_pin = b.store.workflow_ticket_bundle(&definition).unwrap();
        assert!(b.apply("second", Command::Enqueue { item: second.key.clone(), policy_pin, resource: "own-second".into(),
            dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok());
        assert_eq!(b.resting(), vec![second.id]);
        assert!(b.apply("close", Command::Move { item: second.key.clone(), to: "done".into() }).result.is_ok());
        assert!(b.resting().is_empty(), "{phase:?}: a closed ticket leaves it");
        assert!(b.store.set_block(second.id, b.other, None).is_err() || phase == Phase::Legacy, "{phase:?}: a closed ticket is fenced");
    }
}

/// The marker is the engine's own record: a write the projection makes to a run's card, closing it with an open
/// wait it can't keep, still goes through. The guards it lifts include the new wait fence.
#[test]
fn closing_a_ticket_clears_what_it_held() {
    for phase in PHASES {
        let b = board(phase);
        let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
        s.set_wait(t, Some(Wait::Parked), user).unwrap();
        s.record_worker(t, &worker("a1"), user).unwrap();
        assert!(b.apply("close", Command::Move { item: b.ticket.key.clone(), to: "done".into() }).result.is_ok(), "{phase:?}: the ticket closes");
        let task = s.get_task(t).unwrap();
        assert_eq!(task.status, TaskStatus::Done);
        assert!(task.wait.is_none(), "{phase:?}: the wait went with it");
        assert!(s.workers_for(t).unwrap().iter().all(|w| w.ended_at.is_some()), "{phase:?}: and its subagent");
    }
}

/// Registry 68's catalog is pinned, and differs from schema65's in exactly the four narrowed guards, each the
/// text `engine_stage::excludes` writes. A fresh install at 68 is a known source, not `schema:unknown`.
#[test]
fn registry68_catalog_is_pinned_and_narrows_only_the_four_guards() {
    let mut c65 = Connection::open_in_memory().unwrap();
    c65.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);").unwrap();
    crate::migrate::migrate_only_to(&mut c65, 65);
    let m65 = Manifest::capture(&c65).unwrap();
    let mut c68 = Connection::open_in_memory().unwrap();
    c68.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);").unwrap();
    crate::migrate::migrate_only_to(&mut c68, 68);
    let plan = preflight(&c68).unwrap();
    assert_eq!(plan.registry, 68);
    assert_eq!(catalog_hash(&plan.raw), SOURCE68_SCHEMA_HASH, "the composed registry-68 catalog");
    assert!(!plan.quarantines.iter().any(|q| q.resource == "schema:unknown"), "a fresh install is a known source");
    // `meta` has two equivalent spellings, which `catalog_hash` already treats as one.
    let changed: Vec<&String> = plan.raw.objects.iter().filter(|(name, value)| *name != "meta" && m65.objects.get(*name) != Some(value)).map(|(name, _)| name).collect();
    let mut four: Vec<String> = crate::engine_stage::EXCLUDES.iter().map(|(t, s, _)| format!("workflow_excludes_{t}_{s}")).collect();
    four.sort();
    assert_eq!(changed, four.iter().collect::<Vec<_>>(), "only the four guards changed since 65");
    assert!(m65.objects.keys().eq(plan.raw.objects.keys()), "no object came or went outside the engine's namespace");
    for (table, suffix, event) in crate::engine_stage::EXCLUDES {
        let name = format!("workflow_excludes_{table}_{suffix}");
        assert_eq!(m65.objects[&name].2.as_deref(), Some(crate::engine_stage::excludes(table, suffix, event, false).as_str()), "{name} before");
        assert_eq!(plan.raw.objects[&name].2.as_deref(), Some(crate::engine_stage::excludes(table, suffix, event, true).as_str()), "{name} after");
    }
}

/// ov-963's path, with a real migration: a released install at registry 67, already tracking a ticket and running
/// a card, is admitted, migrates to 68, stays released, and its ticket (only) takes its line at once.
#[test]
fn a_released_install_at_67_carries_its_tickets_forward() {
    let Board { _tmp: tmp, store, ticket, run, ws, .. } = board(Phase::Released);
    drop(store);
    let path = tmp.path().join("db.sqlite");
    roll_back_to_67(&path);
    // Under 67's guards the ticket's line is refused: what the migration must change.
    {
        let conn = Connection::open(&path).unwrap();
        assert!(conn.execute("INSERT INTO ticket_lines (task_id, stage, stage_since, created_at, resource_version) VALUES (?1,'waiting',1,1,1)",
            [ticket.id.as_bytes().as_slice()]).is_err(), "registry 67 refuses a ticket's line");
    }
    assert_eq!(startup::ordinary_admission(&path).unwrap(), startup::Admission::Existing, "a released 67 is admitted");
    let store = Store::open(&path).expect("and migrates forward");
    let version: String = store.conn().query_row("SELECT value FROM meta WHERE key='schema_version'", [], |r| r.get(0)).unwrap();
    assert_eq!(version, crate::migrate::CURRENT_SCHEMA_VERSION.to_string());
    let phase: String = store.conn().query_row("SELECT phase FROM engine_cutover_authority", [], |r| r.get(0)).unwrap();
    assert_eq!(phase, "released");
    let resting: Vec<Vec<u8>> = { let c = store.conn(); let mut q = c.prepare("SELECT task_id FROM engine_stage_tickets").unwrap();
        q.query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap() };
    assert_eq!(resting, vec![ticket.id.as_bytes().to_vec()], "the backfill found the ticket, and not the run");
    store.put_on_line(ticket.id, &line(), Actor::User).expect("the ticket takes its line");
    store.set_line_order(ws, &[ticket.id], Actor::User).expect("and its rank");
    store.set_wait(ticket.id, Some(Wait::Parked), Actor::User).expect("and its wait");
    assert!(store.put_on_line(run, &line(), Actor::User).is_err(), "the run keeps its fence");
    assert!(store.set_task_status(ticket.id, TaskStatus::Done, Actor::User).is_err(), "and the column stays the engine's");
}

/// Registry 72 (ov-1875) added two columns to `check_in_schedules`; a roll back to an earlier registry drops them, and
/// the catalog text must come back exactly as `CHECK_IN_SCHEDULES_SQL`.
///
/// Registries 73 (ov-1885) and 74 (ov-1891) added a table each, which go first.
fn roll_back_enabler_columns(conn: &Connection) {
    conn.execute_batch("DROP TABLE IF EXISTS workspace_former_prefixes; DROP TABLE IF EXISTS landing_closures;").unwrap();
    conn.execute_batch("ALTER TABLE check_in_schedules DROP COLUMN authorizer_handle; ALTER TABLE check_in_schedules DROP COLUMN authorizer_role;").unwrap();
    let sql: String = conn.query_row("SELECT sql FROM sqlite_master WHERE name='check_in_schedules'", [], |r| r.get(0)).unwrap();
    assert_eq!(sql, crate::check_ins::CHECK_IN_SCHEDULES_SQL);
}

/// Put the database at `path` back exactly as registry 67 left it: its guards, its stamps, no marker. Only the
/// objects later migrations changed are touched. Compare against a database migrated only to 67.
fn roll_back_to_67(path: &std::path::Path) {
    let mut reference = Connection::open_in_memory().unwrap();
    reference.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);").unwrap();
    crate::migrate::migrate_only_to(&mut reference, 67);
    let conn = Connection::open(path).unwrap();
    conn.execute_batch("DROP TRIGGER engine_task_wait_fence; DROP TABLE engine_stage_tickets; DROP TABLE engine_build_cleanup; DROP TABLE task_board_positions;").unwrap();
    for (name, _, _) in crate::workflow::READ_INDEXES {
        conn.execute_batch(&format!("DROP INDEX {name}")).unwrap();
    }
    let mut names: Vec<String> = crate::engine_stage::EXCLUDES.iter().map(|(t, s, _)| format!("workflow_excludes_{t}_{s}")).collect();
    names.extend(["engine_fence_ticket_lines_d", "engine_fence_ticket_work_d", "engine_fence_task_blocks_d", "engine_fence_task_blocks_i",
        "engine_fence_task_blocks_u", "engine_task_execution_fence"].map(String::from));
    for name in &names {
        let sql: String = reference.query_row("SELECT sql FROM sqlite_master WHERE name=?1", [name], |r| r.get(0)).unwrap();
        conn.execute_batch(&format!("DROP TRIGGER {name}; {sql};")).unwrap();
    }
    roll_back_enabler_columns(&conn);
    conn.execute("UPDATE meta SET value='67' WHERE key='schema_version'", []).unwrap();
    conn.execute("UPDATE meta SET value=?1 WHERE key='compatible_down_to'", [crate::compat::floor_at(67).to_string()]).unwrap();
    let objects = |c: &Connection| { let mut o = Manifest::capture(c).unwrap().objects; o.remove("meta"); o };
    assert_eq!(objects(&conn), objects(&reference), "exactly registry 67's catalog, but for `meta`'s spelling");
    drop(conn);
}

/// The commit's own answer, then the release's: a hand-changed guard must be refused at the commit, by the exact
/// text check, before `schema:unknown` refuses the release.
fn cut_over(path: &std::path::Path, registry: u32) -> Result<Result<()>> {
    // Raw, as the cutover reads a source: no ordinary open has migrated it.
    let mut conn = Connection::open(path).unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;").unwrap();
    let plan = preflight(&conn)?;
    assert_eq!(plan.registry, registry);
    // What the freeze does in the same transaction as the quiesce: the source takes every later migration.
    crate::migrate::migrate(&mut conn, registry).unwrap();
    let store = Store::from_engine_cutover_connection(conn, None).unwrap();
    store.engine_quiesce(joined(&store))?;
    store.engine_commit_for_test(&plan, &proof(&store), "stage-migration")?;
    Ok(store.engine_release(&plan, joined(&store)))
}

/// A board still at registry 67 and `legacy` cuts over to 68 through the one named delta. A guard someone
/// changed by hand is not that delta, and the release is refused.
#[test]
fn a_legacy_67_source_cuts_over_through_the_named_delta_only() {
    for tampered in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("db.sqlite");
        {
            let store = Store::open(&path).unwrap().legacy_for_tests();
            let repo = store.register_repository_for_test("Sixty-seven");
            let ws = store.ensure_main_workspace(repo).unwrap().id;
            store.create_task(ws, "history", Actor::User).unwrap();
        }
        roll_back_to_67(&path);
        if tampered {
            let conn = Connection::open(&path).unwrap();
            let sql = crate::engine_stage::excludes("ticket_lines", "insert", "INSERT", false).replace("WHEN NEW.task_id IS NOT NULL AND", "WHEN");
            conn.execute_batch(&format!("DROP TRIGGER workflow_excludes_ticket_lines_insert; {sql};")).unwrap();
        }
        let done = cut_over(&path, 67);
        if tampered { assert!(matches!(&done, Err(Error::Refused(why)) if why.contains("source changed")), "refused at the commit: {done:?}"); }
        else { assert!(matches!(done, Ok(Ok(()))), "{done:?}"); }
        if !tampered {
            let store = Store::open(&path).unwrap().legacy_for_tests();
            assert_eq!(store.schema().unwrap().version, crate::migrate::CURRENT_SCHEMA_VERSION);
            assert_eq!(store.engine_authority().unwrap().phase, "released");
        }
    }
}

#[test]
fn registry_70_cutover_keeps_read_indexes_and_backfills_board_order() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("db.sqlite");
    let store = Store::open(&path).unwrap().legacy_for_tests();
    let repo = store.register_repository_for_test("Board upgrade");
    let workspace = store.ensure_main_workspace(repo).unwrap().id;
    let first = store.create_task(workspace, "Filed first", Actor::User).unwrap();
    let second = store.create_task(workspace, "Placed first", Actor::User).unwrap();
    store.put_on_line(second.id, &line(), Actor::User).unwrap();
    {
        let conn = store.conn();
        conn.execute("UPDATE ticket_lines SET plan_rank=1 WHERE task_id=?1", [second.id.as_bytes().as_slice()]).unwrap();
        conn.execute_batch("DROP TABLE task_board_positions;").unwrap();
        roll_back_enabler_columns(&conn);
        conn.execute_batch("UPDATE meta SET value='70' WHERE key IN ('schema_version', 'compatible_down_to');").unwrap();
    }
    drop(store);

    cut_over(&path, 70).unwrap().unwrap();
    let store = Store::open(&path).unwrap();
    assert_eq!(store.board_task_keys(workspace).unwrap(), [second.key, first.key]);
    let conn = store.conn();
    for (name, _, expected) in crate::workflow::READ_INDEXES {
        let sql: String = conn.query_row("SELECT sql FROM sqlite_master WHERE name=?1", [name], |row| row.get(0)).unwrap();
        assert_eq!(sql, expected);
    }
}

/// The guards themselves, under any code path: raw writes to each record a ticket at rest keeps pass, and the same
/// writes to a run's card abort. The delete fences apply only after release.
#[test]
fn the_guards_pass_a_ticket_at_rest_and_hold_a_run() {
    for phase in PHASES {
        let b = board(phase);
        let s = &b.store;
        let other = b.other.as_bytes().to_vec();
        let agent = { s.record_worker(b.other, &worker("seed"), Actor::User).unwrap();
            s.conn().query_row("SELECT agent_id FROM ticket_work WHERE task_id=?1", [&other], |r| r.get::<_, Vec<u8>>(0)).unwrap() };
        for (card, open) in [(b.ticket.id, true), (b.run, false)] {
            let id = card.as_bytes().to_vec();
            // Each statement binds only the parameters it names: the card, the other card, the agent.
            let bind = |c: &Connection, sql: &str| -> rusqlite::Result<()> {
                let mut q = c.prepare(sql)?;
                let n = q.parameter_count();
                q.execute(rusqlite::params_from_iter([&id, &other, &agent].into_iter().take(n))).map(|_| ())
            };
            let run = |sql: &str| bind(&s.conn(), sql);
            // `workflow_excludes_*` hold at every phase; the `engine_fence_*` ones only after release.
            let fenced = |gated: bool| !open && (!gated || phase == Phase::Released);
            let steps: [(&str, &str, bool); 9] = [
                ("line insert", "INSERT INTO ticket_lines (task_id, stage, stage_since, created_at, resource_version) VALUES (?1,'waiting',1,1,1)", false),
                ("line update", "UPDATE ticket_lines SET plan_rank = 3 WHERE task_id = ?1", false),
                ("work insert", "INSERT INTO ticket_work (agent_id, task_id, role, started_at, linked_by) VALUES (?3, ?1, 'build', 1, 'orchestrator')", false),
                ("work update", "UPDATE ticket_work SET ended_at = 2 WHERE task_id = ?1", false),
                ("block insert", "INSERT INTO task_blocks (task_id, blocked_by, reason) VALUES (?1, ?2, 'x')", true),
                ("block update", "UPDATE task_blocks SET reason = 'y' WHERE task_id = ?1", true),
                ("block delete", "DELETE FROM task_blocks WHERE task_id = ?1", true),
                ("work delete", "DELETE FROM ticket_work WHERE task_id = ?1", true),
                ("line delete", "DELETE FROM ticket_lines WHERE task_id = ?1", true),
            ];
            for (what, sql, gated) in steps {
                // A refused insert leaves no row for the next step to fence, so seed it past the guards.
                if !open && (sql.starts_with("UPDATE") || sql.starts_with("DELETE")) {
                    let seed = match what.split(' ').next().unwrap() {
                        "line" => "INSERT OR IGNORE INTO ticket_lines (task_id, stage, stage_since, created_at, resource_version) VALUES (?1,'waiting',1,1,1)",
                        "work" => "INSERT OR IGNORE INTO ticket_work (agent_id, task_id, role, started_at, linked_by) VALUES (?3, ?1, 'build', 1, 'orchestrator')",
                        _ => "INSERT OR IGNORE INTO task_blocks (task_id, blocked_by, reason) VALUES (?1, ?2, 'x')",
                    };
                    let c = s.conn();
                    let saved: Vec<String> = { let mut q = c.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND (name LIKE 'workflow_excludes_%' OR name LIKE 'engine_fence_%')").unwrap();
                        q.query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap() };
                    let names: Vec<String> = { let mut q = c.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND (name LIKE 'workflow_excludes_%' OR name LIKE 'engine_fence_%')").unwrap();
                        q.query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap() };
                    for n in &names { c.execute_batch(&format!("DROP TRIGGER {n}")).unwrap(); }
                    bind(&c, seed).unwrap();
                    for q in &saved { c.execute_batch(q).unwrap(); }
                }
                let done = run(sql);
                assert_eq!(done.is_err(), fenced(gated), "{phase:?} {} {what}: {done:?}", if open { "ticket" } else { "run" });
            }
        }
        // The column, on both: the engine's alone after release.
        for card in [b.ticket.id, b.run] {
            let moved = s.conn().execute("UPDATE tasks SET status='todo' WHERE id=?1", [card.as_bytes().as_slice()]);
            assert_eq!(moved.is_err(), phase == Phase::Released, "{phase:?}: a raw column write");
        }
    }
}

/// The real Prepare and Commit on a file at registry 67: `transfer::begin` lifts it to 68 inside the freeze, and
/// the closed commit maps and verifies it through the named delta.
#[test]
fn a_legacy_67_file_prepares_and_commits_through_the_real_path() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("db.sqlite");
    {
        let store = Store::open(&path).unwrap().legacy_for_tests();
        let repo = store.register_repository_for_test("Sixty-seven");
        let ws = store.ensure_main_workspace(repo).unwrap().id;
        store.create_task(ws, "history", Actor::User).unwrap();
    }
    roll_back_to_67(&path);
    let (store, plan) = transfer::begin(&path, join_db(&path, "a")).unwrap();
    assert_eq!(plan.registry, 67);
    assert_eq!(store.schema().unwrap().version, crate::migrate::CURRENT_SCHEMA_VERSION, "the freeze migrated to the current registry");
    drop(store);
    closing::commit(&path, join_db(&path, "a")).expect("the commit conserves the source through the named delta");
    let owners = join_db(&path, "a");
    let store = startup::open_recovery(&path, &owners).unwrap();
    assert_eq!(store.engine_authority().unwrap().phase, "committed");
    let (_, plan) = transfer::bound_plan(&path, &store).unwrap();
    store.engine_verify(&plan).unwrap();
}

/// ov-965 B1: Start would keep a ticket's open subagents and blocks and then fence them, so a stopped subagent
/// could never end (the daemon read "Stopping" for good) and a block could never clear. Start is refused while
/// either is open, as Enqueue is; once they are settled it goes through, and the run's own fences are intact.
#[test]
fn start_waits_for_a_tickets_subagents_and_blocks_to_settle() {
    for phase in PHASES {
        let b = board(phase);
        let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
        let tracker = Definition::tracker("owner");
        let start = |b: &Board, id: &str| b.apply(id, Command::Start { start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
            dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None, with: vec![] }).result.is_ok();
        s.record_worker(t, &worker("a1"), user).unwrap();
        assert!(!start(&b, "start-1"), "{phase:?}: an open subagent holds Start back");
        assert_eq!(b.resting(), vec![t], "{phase:?}: and the ticket stays at rest");
        s.end_worker(t, "claude", Some("a1"), EndReason::Finished, user).unwrap_or_else(|e| panic!("{phase:?}: so it can still end: {e:?}"));
        s.set_block(t, b.other, Some("because")).unwrap();
        assert!(!start(&b, "start-2"), "{phase:?}: an open block holds Start back");
        s.unblock(t, b.other).unwrap_or_else(|e| panic!("{phase:?}: so it can still clear: {e:?}"));
        assert!(start(&b, "start-3"), "{phase:?}: settled, Start goes through");
        assert!(s.record_worker(t, &worker("a2"), user).is_err(), "{phase:?}: and the run's records are fenced");
    }
}

/// ov-1505: a block on a ticket that is done or cancelled holds nothing. ov-1485 was refused as `Held` over its
/// block on ov-1484, which had landed, while `task show` already read it as finished.
#[test]
fn a_block_on_a_finished_ticket_holds_no_start() {
    for phase in PHASES {
        for closed in [TaskStatus::Done, TaskStatus::Cancelled] {
            let b = board(phase);
            let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
            let tracker = Definition::tracker("owner");
            let still_open = s.create_task(b.ws, "still open", user).unwrap();
            let start = |id: &str| b.apply(id, Command::Start { start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
                dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None, with: vec![] }).result;
            s.set_block(t, b.other, Some("lands first")).unwrap();
            s.set_block(t, still_open.id, None).unwrap();
            s.set_task_status(b.other, closed, user).unwrap();
            let Err(farcooler_workflow::Refusal::Held(why)) = start("start-1") else { panic!("{phase:?} {closed:?}: the open block still holds") };
            let finished = s.get_task(b.other).unwrap().key;
            assert!(why.contains(&format!("waits on {}", still_open.key)), "{phase:?} {closed:?}: {why}");
            assert!(!why.contains(&format!("waits on {finished};")), "{phase:?} {closed:?}: the finished one isn't named: {why}");
            s.set_task_status(still_open.id, closed, user).unwrap();
            let result = start("start-2");
            assert!(result.is_ok(), "{phase:?} {closed:?}: every blocker is finished, so the ticket starts: {result:?}");
        }
    }
}

/// ov-1220: a Start held back by a block or an open subagent says which, and the command that settles it. ov-1187
/// was refused as a bare `Resource` five times, with an owner ask on it taking the blame, while what held it was a
/// block on a ticket still in review. The ask itself holds nothing: answered and moved on, the ticket starts.
#[test]
fn a_start_held_back_says_what_holds_it() {
    for phase in PHASES {
        let b = board(phase);
        let (s, t, user) = (&b.store, b.ticket.id, Actor::User);
        let key = b.ticket.key.clone();
        let other = s.get_task(b.other).unwrap().key;
        let tracker = Definition::tracker("owner");
        let start = |b: &Board, id: &str| b.apply(id, Command::Start { start_load: None, item: key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
            dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None, with: vec![] }).result;
        s.set_block(t, b.other, Some("waits on the spike")).unwrap();
        let Err(farcooler_workflow::Refusal::Held(why)) = start(&b, "start-1") else { panic!("{phase:?}: a block is named") };
        assert!(why.contains(&format!("{key} waits on {other}")), "{phase:?}: {why}");
        assert!(why.contains(&format!("`farcooler task block {key} --on {other} --clear`")), "{phase:?}: {why}");
        s.unblock(t, b.other).unwrap();
        s.record_worker(t, &worker("a1"), user).unwrap();
        let Err(farcooler_workflow::Refusal::Held(why)) = start(&b, "start-2") else { panic!("{phase:?}: a subagent is named") };
        assert!(why.contains("`farcooler agent end a1 --verdict stopped`"), "{phase:?}: {why}");
        s.end_worker(t, "claude", Some("a1"), EndReason::Finished, user).unwrap();
        // An owner ask, answered with a ruling and moved on (ov-1187's own history), holds nothing.
        s.add_note(t, crate::models::NoteKind::Question, Actor::Manager, "Which way?", serde_json::json!({"options": ["this", "that"]})).unwrap();
        s.add_note(t, crate::models::NoteKind::Decision, Actor::Manager, "Ruling: this way.", serde_json::json!({})).unwrap();
        assert!(start(&b, "start-3").is_ok(), "{phase:?}: settled, the ticket starts");
    }
}

/// ov-970: a Start that takes other tickets as followers waits for their subagents as it does for its own, and a
/// follower is the run's from then on: no longer at rest, so its records are fenced like the lead's.
#[test]
fn a_follower_is_fenced_with_the_run_it_follows() {
    for phase in PHASES {
        let b = board(phase);
        let (s, user) = (&b.store, Actor::User);
        let follower = s.create_task(b.ws, "follower", user).unwrap();
        let definition = Definition::ticket();
        let policy_pin = s.workflow_ticket_bundle(&definition).unwrap();
        assert!(b.apply("follower", Command::Enqueue { item: follower.key.clone(), policy_pin, resource: "own-follower".into(),
            dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok());
        let tracker = Definition::tracker("owner");
        let start = |b: &Board, id: &str| b.apply(id, Command::Start { start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
            dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None,
            with: vec![follower.key.clone()] }).result.is_ok();
        s.record_worker(follower.id, &worker("f1"), user).unwrap();
        assert!(!start(&b, "start-1"), "{phase:?}: a follower's open subagent holds Start back");
        s.end_worker(follower.id, "claude", Some("f1"), EndReason::Finished, user).unwrap();
        assert!(start(&b, "start-2"), "{phase:?}: settled, Start goes through");
        assert!(!b.resting().contains(&follower.id), "{phase:?}: a follower isn't at rest");
        assert!(s.record_worker(follower.id, &worker("f2"), user).is_err(), "{phase:?}: and its records are the run's");
    }
}

/// ov-970: a follower's line goes where its run's goes, to the end. A landed run leaves it landed, and a
/// cancelled run hands it back at rest, its line waiting again, rather than cancelling a ticket nobody dropped.
#[test]
fn a_followers_line_ends_where_its_run_ends() {
    for (phase, landed) in [(Phase::Legacy, true), (Phase::Released, true), (Phase::Legacy, false), (Phase::Released, false)] {
        let b = board(phase);
        let s = &b.store;
        let follower = s.create_task(b.ws, "follower", Actor::User).unwrap();
        let definition = Definition::ticket();
        let policy_pin = s.workflow_ticket_bundle(&definition).unwrap();
        assert!(b.apply("follower", Command::Enqueue { item: follower.key.clone(), policy_pin, resource: "own-follower".into(),
            dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok());
        let tracker = Definition::tracker("owner");
        assert!(b.apply("start", Command::Start { start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
            dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker, models: Default::default(), tree: None,
            with: vec![follower.key.clone()] }).result.is_ok());
        let seen = |t: uuid::Uuid| (s.get_task(t).unwrap().status, s.ticket_line(t).unwrap().stage);
        assert_eq!(seen(follower.id), seen(b.ticket.id), "{phase:?}: it follows the run's column and line");
        let item = s.workflow_state(&b.ws.to_string()).unwrap().unwrap().items[&b.ticket.key].clone();
        let (grant, command) = if landed {
            (Grant::Decision { principal: "owner".into() }, Command::Approve { item: b.ticket.key.clone(), run: item.run, pin: item.pin, candidate: item.candidate })
        } else { (Grant::Controller, Command::Cancel { item: b.ticket.key.clone() , reason: None }) };
        assert!(b.apply_as("end", grant, command).result.is_ok(), "{phase:?}: the run ends");
        if landed {
            // Approved, the checklist runs and passes.
            let state = s.workflow_state(&b.ws.to_string()).unwrap().unwrap();
            let item = &state.items[&b.ticket.key];
            let effect = item.pending.clone().unwrap();
            let claim = s.workflow_claim_effect(&state.workspace, &effect, "fixture", state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
            assert!(s.workflow_admit_effect(&claim, 1001).unwrap());
            let proof = farcooler_workflow::Evidence { candidate: item.candidate.clone().unwrap(), manifest: "m".into(), receipt: "r".into(),
                policy_pin: item.policy_pin.clone() };
            assert!(b.apply_as("passed", Grant::Operation { effect: effect.clone(), run: item.run.clone(), fence: item.fence },
                Command::Observe { item: b.ticket.key.clone(), effect, run: item.run.clone(), fence: item.fence,
                    outcome: farcooler_workflow::Outcome::Passed(proof) }).result.is_ok(), "{phase:?}: the run lands");
        }
        if landed {
            assert_eq!(seen(b.ticket.id), (TaskStatus::Done, Stage::Landed), "{phase:?}");
            assert_eq!(seen(follower.id), (TaskStatus::Done, Stage::Landed), "{phase:?}: it landed with its run");
        } else {
            assert_eq!(seen(b.ticket.id), (TaskStatus::Cancelled, Stage::Dropped), "{phase:?}");
            assert_eq!(seen(follower.id), (TaskStatus::Backlog, Stage::Waiting), "{phase:?}: it's back where it was, waiting");
            assert!(b.resting().contains(&follower.id), "{phase:?}: and at rest, the orchestrator's to place again");
        }
    }
}

/// ov-970: a quarantined resource holds a Start back whether it's the lead's or a follower's, since the run takes both.
#[test]
fn a_start_is_held_back_by_a_followers_quarantine() {
    let b = board(Phase::Legacy);
    let s = &b.store;
    let follower = s.create_task(b.ws, "follower", Actor::User).unwrap();
    let definition = Definition::ticket();
    let policy_pin = s.workflow_ticket_bundle(&definition).unwrap();
    assert!(b.apply("follower", Command::Enqueue { item: follower.key.clone(), policy_pin, resource: "own-follower".into(),
        dependencies: Default::default(), initial_candidate: Some(definition.pin()), definition }).result.is_ok());
    s.conn().execute("INSERT INTO engine_cutover_quarantine VALUES('own-follower','held for the test')", []).unwrap();
    let tracker = Definition::tracker("owner");
    let start = |id: &str| b.apply(id, Command::Start { start_load: None, item: b.ticket.key.clone(), policy_pin: tracker.pin(), resource: "own-ticket".into(),
        dependencies: Default::default(), initial_candidate: Some(tracker.pin()), definition: tracker.clone(), models: Default::default(), tree: None,
        with: vec![follower.key.clone()] }).result;
    let Err(farcooler_workflow::Refusal::Held(why)) = start("start-1") else { panic!("the follower's quarantine holds the run back") };
    assert!(why.contains(&format!("{}'s resource own-follower is quarantined since the engine's cutover (held for the test)", follower.key)),
        "and says so (ov-1220): {why}");
    s.conn().execute("DELETE FROM engine_cutover_quarantine WHERE resource='own-follower'", []).unwrap();
    assert!(start("start-2").is_ok(), "lifted, it starts");
}

/// Registry 72 (ov-1875): the catalog is pinned exactly, `check_in_schedules` included. A file at 72 holds the two
/// columns' exact text; a file at 71 holds none; a hand-changed table is quarantined, not trusted.
#[test]
fn registry_72_pins_the_check_in_schedule_columns_exactly() {
    let unknown = |conn: &Connection| preflight(conn).unwrap().quarantines.iter().any(|q| q.resource == "schema:unknown");
    let fresh = || {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("db.sqlite");
        drop(Store::open(&path).unwrap());
        (dir, Connection::open(&path).unwrap())
    };
    let (_dir, conn) = fresh();
    assert_eq!(preflight(&conn).unwrap().registry, 74);
    assert!(!unknown(&conn), "the registry-74 catalog is the pinned one");
    // Without its table, 74 is not the pinned one, and 73 is.
    conn.execute_batch("DROP TABLE landing_closures").unwrap();
    assert!(unknown(&conn), "74 without the landing closures");
    conn.execute("UPDATE meta SET value='73' WHERE key='schema_version'", []).unwrap();
    assert!(!unknown(&conn), "the registry-73 catalog is the pinned one");
    // Without its table, 73 is not the pinned one, and 72 is.
    conn.execute_batch("DROP TABLE workspace_former_prefixes").unwrap();
    assert!(unknown(&conn), "73 without the former prefixes");
    conn.execute("UPDATE meta SET value='72' WHERE key='schema_version'", []).unwrap();
    assert!(!unknown(&conn), "the registry-72 catalog is the pinned one");
    // The same file claiming 71 has columns registry 71 never had.
    conn.execute("UPDATE meta SET value='71' WHERE key='schema_version'", []).unwrap();
    assert!(unknown(&conn));
    // At 71 as 71 left it: no columns, the original text.
    roll_back_enabler_columns(&conn);
    assert!(!unknown(&conn));
    // A file at 72 whose table lacks them, or has another column, or a loosened CHECK, is not the pinned one.
    conn.execute("UPDATE meta SET value='72' WHERE key='schema_version'", []).unwrap();
    assert!(unknown(&conn), "72 without its columns");
    let (_dir, conn) = fresh();
    conn.execute_batch("ALTER TABLE check_in_schedules ADD COLUMN extra TEXT").unwrap();
    assert!(unknown(&conn), "another column");
    let (_dir, conn) = fresh();
    conn.execute_batch("PRAGMA writable_schema=ON; UPDATE sqlite_master SET sql=replace(sql, '''lead'', ', '') WHERE name='check_in_schedules';").unwrap();
    assert!(unknown(&conn), "a changed CHECK");
}

/// A registry-71 install with an enabled schedule: the cutover carries the row, and it reads as the owner's.
#[test]
fn a_registry_71_schedule_is_carried_over_as_the_owners() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("db.sqlite");
    let store = Store::open(&path).unwrap().legacy_for_tests();
    let repo = store.register_repository_for_test("Schedules");
    let ws = store.ensure_main_workspace(repo).unwrap().id;
    let task = store.create_task(ws, "audit", Actor::User).unwrap().id;
    {
        let conn = store.conn();
        conn.execute("INSERT INTO check_in_schedules (workspace_id, task_id, generation, authorizer_source, authorized_at, template_version, next_due, state) VALUES (?1, ?2, ?3, 'local_person', 1, 1, 3600001, 'disabled')",
            rusqlite::params![ws.as_bytes().as_slice(), task.as_bytes().as_slice(), uuid::Uuid::now_v7().as_bytes().as_slice()]).unwrap();
        roll_back_enabler_columns(&conn);
        conn.execute_batch("UPDATE meta SET value='71' WHERE key IN ('schema_version', 'compatible_down_to');").unwrap();
    }
    drop(store);
    cut_over(&path, 71).unwrap().unwrap();
    let store = Store::open(&path).unwrap();
    let row: (Option<String>, String) = store.conn().query_row("SELECT authorizer_handle, authorizer_role FROM check_in_schedules", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(row, (None, "owner".to_string()));
}
