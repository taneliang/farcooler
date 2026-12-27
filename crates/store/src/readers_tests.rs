use std::sync::mpsc;
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::Store;

fn on_disk() -> (tempfile::TempDir, std::path::PathBuf, Store) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("farcooler.db");
    let store = Store::open(&path).unwrap();
    (dir, path, store)
}

/// The cause of ov-2162, and its fix: a write held as a slow commit holds it keeps a read of a store with one
/// connection waiting for all of it, and a read with a connection of its own for none of it.
#[test]
fn a_read_waits_for_a_held_write_only_without_a_connection_of_its_own() {
    let (_dir, _path, store) = on_disk();
    store.create_repository_root(Uuid::now_v7(), "/one", 1).unwrap();
    let read_during_a_write = |store: &Store| std::thread::scope(|s| {
        let (held, wait) = mpsc::channel();
        s.spawn(move || store.hold_a_write_for_tests(|| {
            held.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(1500));
        }));
        wait.recv().unwrap();
        let asked = Instant::now();
        assert_eq!(store.list_repository_roots().unwrap().len(), 1);
        asked.elapsed()
    });
    assert!(read_during_a_write(&store) >= Duration::from_millis(1000), "one connection: the read waits its turn");
    store.read_beside_writes();
    assert!(read_during_a_write(&store) < Duration::from_millis(1000), "its own connection: it doesn't");
}

/// Needs you reads these for every card that waits on a person, so it would wait for a commit once a card.
#[test]
fn a_cards_questions_and_answers_are_read_beside_a_held_write() {
    let (_dir, _path, store) = on_disk();
    store.read_beside_writes();
    std::thread::scope(|s| {
        let (held, wait) = mpsc::channel();
        s.spawn(|| store.hold_a_write_for_tests(move || {
            held.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(1500));
        }));
        wait.recv().unwrap();
        let asked = Instant::now();
        assert!(store.questions_and_answers(Uuid::now_v7()).unwrap().is_empty());
        assert!(asked.elapsed() < Duration::from_millis(1000));
    });
}

#[test]
fn a_read_sees_every_write_that_ended_and_one_read_is_of_one_moment() {
    let (_dir, _path, store) = on_disk();
    store.read_beside_writes();
    for n in 1..=20 {
        let before = store.writes_ended();
        store.create_repository_root(Uuid::now_v7(), &format!("/{n}"), n).unwrap();
        assert_ne!(store.writes_ended(), before);
        assert_eq!(store.list_repository_roots().unwrap().len(), n as usize);
    }
    let count = |conn: &rusqlite::Connection| conn.query_row("SELECT COUNT(*) FROM repository_roots", [], |r| r.get::<_, i64>(0)).unwrap();
    let reading = store.read();
    assert_eq!(count(&reading), 20);
    store.create_repository_root(Uuid::now_v7(), "/later", 21).unwrap();
    assert_eq!(count(&reading), 20, "still the moment it began");
    drop(reading);
    assert_eq!(count(&store.read()), 21);
    let writes = store.writes_ended();
    store.list_repository_roots().unwrap();
    drop(store.conn());
    assert_eq!(store.writes_ended(), writes, "a read is no write");
}

#[test]
fn a_reading_connection_refuses_to_write() {
    let (_dir, _path, store) = on_disk();
    store.read_beside_writes();
    assert!(store.read().execute("DELETE FROM repository_roots", []).is_err());
}

#[test]
fn more_reads_than_connections_wait_for_one_rather_than_fail() {
    let (_dir, _path, store) = on_disk();
    store.read_beside_writes();
    std::thread::scope(|s| {
        for _ in 0..super::MOST * 4 {
            s.spawn(|| {
                let reading = store.read();
                std::thread::sleep(Duration::from_millis(10));
                reading.query_row("SELECT COUNT(*) FROM repositories", [], |r| r.get::<_, i64>(0)).unwrap();
            });
        }
    });
    assert!(store.readers.pool().open <= super::MOST);
}

/// A stopped runner's database is one file: what a move copies, and what an older build's backup copies.
#[test]
fn settling_leaves_everything_in_the_one_file() {
    let (dir, path, store) = on_disk();
    store.read_beside_writes();
    store.create_repository_root(Uuid::now_v7(), "/kept", 1).unwrap();
    store.list_repository_roots().unwrap();
    let beside = |suffix: &str| std::fs::metadata(dir.path().join(format!("farcooler.db{suffix}"))).map_or(0, |m| m.len());
    assert!(beside("-wal") > 0);
    store.settle().unwrap();
    assert_eq!(beside("-wal"), 0);
    assert!(!dir.path().join("farcooler.db-journal").exists());
    let copy = dir.path().join("copy.db");
    std::fs::copy(&path, &copy).unwrap();
    assert_eq!(Store::open(&copy).unwrap().list_repository_roots().unwrap().len(), 1);
    // Still a store, until the process ends.
    store.create_repository_root(Uuid::now_v7(), "/after", 2).unwrap();
    assert_eq!(store.list_repository_roots().unwrap().len(), 2);
}

/// An engine step may outlive the runner, and what hides the log from it is a mount over the file: it goes when the file
/// does. So the same two files are there through a stop, a crash, an upgrade's open and an updater's look.
#[test]
fn the_log_is_the_same_file_whoever_closes_the_database() {
    use std::os::unix::fs::MetadataExt;
    let (dir, path, store) = on_disk();
    let files = || ["-wal", "-shm"].map(|end| std::fs::metadata(dir.path().join(format!("farcooler.db{end}"))).map(|m| m.ino()).ok());
    store.read_beside_writes();
    store.create_repository_root(Uuid::now_v7(), "/one", 1).unwrap();
    let first = files();
    assert!(first.iter().all(Option::is_some));
    store.settle().unwrap();
    assert_eq!(files(), first, "an orderly stop");
    drop(store);
    assert_eq!(files(), first);

    // Closed with no `settle`, so the last commits are in the log or its file is as it was.
    let store = Store::open(&path).unwrap();
    store.read_beside_writes();
    store.create_repository_root(Uuid::now_v7(), "/two", 2).unwrap();
    store.list_repository_roots().unwrap();
    drop(store);
    assert_eq!(files(), first, "a stop that wasn't orderly");
    assert_eq!(crate::read_schema(&path).unwrap().unwrap().version, crate::DatabaseSchema::here());
    assert!(crate::workflow_effects::try_legacy_landing_fence(&path).unwrap());
    crate::workflow_effects::clear_legacy_landing_fence(&path).unwrap();
    assert_eq!(files(), first, "an update's looks at it");

    let mut conn = rusqlite::Connection::open(&path).unwrap();
    super::keep_log(&conn).unwrap();
    assert_eq!(super::leave_log(&conn).unwrap(), "delete");
    assert_eq!(files(), first, "what an upgrade does before its backup");
    // The log it leaves holds nothing that would be taken for newer than what is written without one.
    let tx = conn.transaction().unwrap();
    tx.execute("UPDATE repository_roots SET path = '/newer' WHERE path = '/two'", []).unwrap();
    tx.commit().unwrap();
    drop(conn);
    let store = Store::open(&path).unwrap();
    store.read_beside_writes();
    let paths: Vec<String> = store.list_repository_roots().unwrap().into_iter().map(|root| root.path).collect();
    assert!(paths.contains(&"/one".to_owned()) && paths.contains(&"/newer".to_owned()), "{paths:?}");
    assert_eq!(files(), first);
}
