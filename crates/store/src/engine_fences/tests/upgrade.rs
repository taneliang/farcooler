//! ov-2027: registry 75 takes a runner that finished the cutover to the schema a new install has, keeping its rows
//! and its fences, and nothing opens a runner that never finished it.
use farcooler_core::DomainError;
use rusqlite::Connection;

use crate::Store;
use crate::models::{Actor, NoteKind};

/// The cutover's own tables and triggers, as registry 74 left them on a released runner.
const CUTOVER_AT_74: &str = include_str!("../../../fixtures/registry74_engine_cutover.sql");

type Catalog = Vec<(String, String, Option<String>)>;
fn catalog(conn: &Connection) -> Catalog {
    conn.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(|r| r.unwrap()).collect()
}

/// A file at registry 74 in `phase` (no authority row for ""), with a wake the engine bound, one it never did, an old
/// landing, and rows in the cutover's tables.
fn at_74(phase: &str) -> (tempfile::TempDir, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("db.sqlite");
    let mut conn = Connection::open(&path).unwrap();
    conn.execute_batch("PRAGMA recursive_triggers=ON; CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);").unwrap();
    crate::migrate::migrate_only_to(&mut conn, 74);
    conn.execute_batch("PRAGMA foreign_keys=OFF; BEGIN;
        INSERT INTO workspaces(id,repository_id,name,task_prefix,is_main,ordinal,created_at,resource_version) VALUES(x'03',x'02','Main','ov',0,0,1,1);
        INSERT INTO tasks(id,workspace_id,repository_id,key,title,status,status_since,created_at,resource_version) VALUES(x'04',x'03',x'02','ov-1','t','todo',1,1,1);
        INSERT INTO task_notes(id,task_id,kind,actor,at,body,extra) VALUES(x'05',x'04','comment','user',1,'bound','{}'),(x'06',x'04','comment','user',1,'old','{}');
        INSERT INTO engine_manual_delivery VALUES(x'05',x'04',1);
        INSERT INTO engine_notice_eligibility VALUES(1,7,1);
        INSERT INTO message_wakes(note_id,task_id,enqueued_at) VALUES(x'05',x'04',1),(x'06',x'04',1);
        INSERT INTO landings(id,workspace_id,number,route,base,state,state_since,title,collecting,actor,created_at,resource_version) VALUES(x'07',x'03',1,'push','main','pushed',2,'t',0,'user',1,1);").unwrap();
    conn.execute_batch(CUTOVER_AT_74).unwrap();
    if !phase.is_empty() {
        conn.execute("INSERT INTO engine_cutover_authority(singleton,phase,incarnation) VALUES(1,?1,1)", [phase]).unwrap();
    }
    conn.execute_batch("INSERT INTO engine_cutover_items(task,workspace,item,disposition) VALUES(x'04','w','ov-1','quarantined'); COMMIT;").unwrap();
    (tmp, path)
}

#[test]
fn a_released_runner_reaches_the_schema_a_new_install_has_with_its_rows() {
    let (_tmp, path) = at_74("released");
    assert!(crate::compat::read_schema(&path).unwrap().unwrap().opens_here());
    let store = Store::open(&path).expect("a finished cutover opens");
    assert_eq!(store.schema().unwrap().version, crate::migrate::CURRENT_SCHEMA_VERSION);
    let fresh = Store::open_in_memory().unwrap();
    assert_eq!(catalog(&store.conn()), catalog(&fresh.conn()), "word for word");
    for (kind, name, sql) in catalog(&store.conn()) {
        let sql = sql.unwrap_or_default();
        assert!(!sql.contains("engine_cutover") && !(kind == "trigger" && sql.contains("phase")), "{name} asks for a phase");
    }

    let count = |sql: &str| store.conn().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(count("SELECT count(*) FROM message_wakes"), 2, "no wake is lost");
    assert_eq!(count("SELECT count(*) FROM engine_manual_delivery WHERE note_id=x'05' AND task_id=x'04'"), 1, "nor its binding");
    assert_eq!(count("SELECT floor FROM engine_notice_eligibility"), 7, "nor the notice floor");
    assert_eq!(count("SELECT count(*) FROM landings"), 1);
    assert_eq!(count(&format!("SELECT count(*) FROM message_wakes m WHERE {}", crate::engine_manual::visible("m"))), 1, "the old wake is still never told");
    assert!(store.conn().execute("UPDATE message_wakes SET claimed_at=1 WHERE note_id=x'06'", []).is_err());
    assert!(store.conn().execute("UPDATE message_wakes SET claimed_at=1 WHERE note_id=x'05'", []).is_ok());
    drop(store);
    Store::open(&path).expect("and opens again");
}

#[test]
fn a_runner_that_never_finished_the_cutover_is_refused_untouched() {
    for phase in ["legacy", "quiesced", "committed", ""] {
        let (tmp, path) = at_74(phase);
        let before = std::fs::read(&path).unwrap();
        assert!(!crate::compat::read_schema(&path).unwrap().unwrap().opens_here(), "{phase}: no daemon is replaced for it");
        assert!(matches!(Store::open(&path).err(), Some(DomainError::PreEngineData)), "{phase}");
        assert!(std::fs::read(&path).unwrap() == before, "{phase}: not a byte changed");
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1, "{phase}: and nothing was written beside it");
        // Past the gate, the migration asks again and rolls back.
        if !phase.is_empty() {
            assert!(Store::open_fixture(&path).is_err(), "{phase}");
            let conn = Connection::open(&path).unwrap();
            assert_eq!(crate::migrate::read_schema_version(&conn).unwrap(), 74, "{phase}");
            assert_eq!(conn.query_row("SELECT count(*) FROM engine_cutover_items", [], |r| r.get::<_, i64>(0)).unwrap(), 1, "{phase}");
        }
    }
}

/// ov-2027: the backup is the only way back, so two processes opening an old file must not both migrate it, nor
/// one copy it while the other writes.
#[test]
fn two_processes_opening_at_once_migrate_it_once_behind_a_good_backup() {
    let (_tmp, path) = at_74("released");
    let before = std::fs::read(&path).unwrap();
    let start = std::sync::Barrier::new(4);
    std::thread::scope(|s| {
        let opens: Vec<_> = (0..4).map(|_| s.spawn(|| { start.wait(); Store::open(&path).map(|store| store.schema().unwrap().version) })).collect();
        for open in opens { assert_eq!(open.join().unwrap().expect("each one opens"), crate::migrate::CURRENT_SCHEMA_VERSION); }
    });
    assert!(std::fs::read(path.with_file_name("db.sqlite.bak-v74")).unwrap() == before, "the backup is the file from before");
}

/// The write lock is held from the version check to the commit, backup and all.
#[test]
fn nothing_writes_between_the_backup_and_the_migration() {
    let (_tmp, path) = at_74("released");
    let mut conn = Connection::open(&path).unwrap();
    let source;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap();
    source = crate::backup::write_checksummed_backup(&path, 74).unwrap();
    // Another process, since locks are the process's: sqlite's own in this one are shared.
    let write = std::process::Command::new("python3").args(["-c",
        "import sqlite3,sys; sqlite3.connect(sys.argv[1],timeout=0).execute('BEGIN IMMEDIATE')"]).arg(&path).output().unwrap();
    assert!(String::from_utf8_lossy(&write.stderr).contains("database is locked"), "{write:?}");
    drop(tx);
    drop(source);
}

/// A file that lost its version is not a new one.
#[test]
fn a_file_with_tables_and_no_version_is_refused_untouched() {
    let (_tmp, path) = at_74("released");
    Connection::open(&path).unwrap().execute("DELETE FROM meta WHERE key='schema_version'", []).unwrap();
    let before = std::fs::read(&path).unwrap();
    assert!(Store::open(&path).is_err());
    assert!(std::fs::read(&path).unwrap() == before);
}

/// A file from before the cutover existed at all has no authority table to ask.
#[test]
fn a_runner_from_before_the_cutover_existed_is_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("db.sqlite");
    let mut conn = Connection::open(&path).unwrap();
    conn.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);").unwrap();
    crate::migrate::migrate_only_to(&mut conn, 60);
    drop(conn);
    assert!(matches!(Store::open(&path).err(), Some(DomainError::PreEngineData)));
}

#[test]
fn a_new_install_delivers_through_the_bound_path() {
    let store = Store::open_in_memory().unwrap();
    let repo = store.register_repository_for_test("Fresh");
    let ws = store.ensure_main_workspace(repo).unwrap();
    let asks = store.create_task(ws.id, "asks", Actor::User).unwrap();
    let (answer, queued) = store.add_note_waking(asks.id, NoteKind::Answer, Actor::User, "yes, ship it", serde_json::json!({}), None, false).unwrap();
    assert!(queued, "the answer is queued");
    let pending = store.pending_answer_wakes().unwrap();
    assert_eq!(pending.iter().map(|p| p.note).collect::<Vec<_>>(), vec![answer.id]);
    assert!(store.claim_wake(&pending[0]).unwrap() && store.finish_wake(&pending[0], crate::Delivery::Told, None).unwrap().is_some(), "and told");
    assert!(store.conn().execute("INSERT INTO answer_wakes(note_id,task_id,enqueued_at) VALUES(x'0102',?1,1)", [asks.id.as_bytes().as_slice()]).is_err(),
        "an unbound wake is fenced from the start");
}

/// Registry 68 carries the tickets already at rest forward (ov-965), so a runner from before it keeps them open.
#[test]
fn a_ticket_at_rest_before_registry_68_is_carried_forward() {
    let b = super::stage::board();
    let state: String = b.store.conn().query_row("SELECT state FROM workflow_states", [], |r| r.get(0)).unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); PRAGMA foreign_keys=OFF;").unwrap();
    crate::migrate::migrate_only_to(&mut conn, 67);
    conn.execute("INSERT INTO workflow_states(workspace,revision,epoch,state) VALUES(?1,1,1,?2)", [b.ws.to_string(), state]).unwrap();
    for (item, task) in b.store.conn().prepare("SELECT item, task_id FROM workflow_owned_items").unwrap()
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))).unwrap().map(|r| r.unwrap()) {
        conn.execute("INSERT INTO workflow_owned_items(workspace,item,task_id) VALUES(?1,?2,?3)", rusqlite::params![b.ws.to_string(), item, task]).unwrap();
    }
    crate::migrate::migrate(&mut conn, 67).unwrap();
    let resting: Vec<Vec<u8>> = conn.prepare("SELECT task_id FROM engine_stage_tickets").unwrap()
        .query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
    assert_eq!(resting, vec![b.ticket.id.as_bytes().to_vec()], "the ticket, and not the run");
}
