//! Reads that never wait for a commit (ov-2162).
//!
//! The store had one connection behind one mutex, over a file in
//! rollback-journal mode. A commit there syncs the disk several times, and it
//! held the mutex throughout, so on a disk busy with builds one commit of the
//! engine's kept every read of every request waiting for as long as the disk
//! took: `workflow.get` took 40 s on Dec 24, and it was only waiting its turn.
//!
//! So the daemon's store keeps the file in write-ahead-log mode, where a
//! reader sees the last commit whatever a writer is doing, and reads through
//! connections of their own. The one writing connection is as it was, and so
//! is what a commit promises: `synchronous` stays `FULL`.
//!
//! `Store::open` alone changes nothing. `read_beside_writes` turns this on
//! once a service owns the store, and `settle` turns it off at an orderly
//! stop, so everything a stopped runner has is again in the one file that is
//! copied to a new machine and that an older build opens.
//!
//! The log and its index hold what the database does, and an engine step's
//! view hides them by a mount over each (`agent_view`). A mount goes with the
//! file it is over, and a step may outlive the runner that started it. So
//! nothing here removes either file, or puts another in its place: a stop
//! empties the log, and the next runner writes in the same one (`keep_log`).

use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

use farcooler_core::Result;
use rusqlite::{Connection, FileControl, MAIN_DB, OpenFlags};

use crate::Store;
use crate::error::map_err;

/// How many reads run at once. Each may be waiting on the disk itself, and
/// the next read waits only when all of them are.
const MOST: usize = 6;

/// A reader's page cache: 16 MiB. A commit by the writer empties it, so it
/// serves one read's repeated pages rather than ov-1770's long-lived copy.
const PAGE_CACHE: &str = "PRAGMA query_only = ON; PRAGMA cache_size = -16384;";

#[derive(Default)]
pub(crate) struct Readers {
    pool: Mutex<Pool>,
    returned: Condvar,
    /// Bumped as each write to the store ends.
    writes: AtomicU64,
}

#[derive(Default)]
struct Pool {
    /// The database, while reads have connections of their own.
    path: Option<PathBuf>,
    idle: Vec<(u64, Connection)>,
    open: usize,
    next: u64,
}

impl Readers {
    fn pool(&self) -> MutexGuard<'_, Pool> {
        self.pool.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A connection to read on, or `None` when the store has none but its own.
    fn take(&self) -> Option<(u64, Connection)> {
        let mut pool = self.pool();
        loop {
            let path = pool.path.clone()?;
            // The one used last, whose pages are likeliest still good.
            if let Some(reader) = pool.idle.pop() {
                return Some(reader);
            }
            if pool.open < MOST {
                pool.open += 1;
                pool.next += 1;
                let id = pool.next;
                drop(pool);
                match open(&path) {
                    Ok(conn) => return Some((id, conn)),
                    Err(error) => {
                        tracing::warn!(%error, "could not open a connection to read on; reading on the writing one");
                        self.pool().open -= 1;
                        self.returned.notify_one();
                        return None;
                    }
                }
            }
            pool = self.returned.wait(pool).unwrap_or_else(PoisonError::into_inner);
        }
    }

    fn give_back(&self, reader: (u64, Connection)) {
        let mut pool = self.pool();
        if pool.path.is_some() {
            pool.idle.push(reader);
        } else {
            pool.open -= 1;
        }
        self.returned.notify_one();
    }

    fn drop_one(&self) {
        self.pool().open -= 1;
        self.returned.notify_one();
    }
}

/// Leave the log and its index where they are when `conn` closes, or leaves the log's mode, as the last one on the
/// database. SQLite removes them then unless told not to, so every connection that can write is told.
pub(crate) fn keep_log(conn: &Connection) -> rusqlite::Result<()> {
    conn.file_control(Some(MAIN_DB), FileControl::PersistWal(&mut 1))
}

/// Take the log into the database and leave its mode, on a connection that keeps the log's file (`keep_log`). The answer
/// is the mode the database is in now; an error, that another process has it open.
pub(crate) fn leave_log(conn: &Connection) -> rusqlite::Result<String> {
    let limit = |bytes: i64| conn.query_row(&format!("PRAGMA journal_size_limit = {bytes}"), [], |_| Ok(()));
    // SQLite cuts a log that it keeps to this size as it leaves the mode, and with no limit leaves it as it was.
    limit(0)?;
    let left = conn.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get::<_, String>(0));
    limit(-1)?;
    // What a log still holds, the next to open the database takes for commits newer than the file's. So one that
    // couldn't be emptied has to go.
    if let (Ok(mode), Some(path)) = (&left, conn.path().filter(|path| !path.is_empty()))
        && !mode.eq_ignore_ascii_case("wal")
    {
        let log = PathBuf::from(format!("{path}-wal"));
        if std::fs::metadata(&log).is_ok_and(|m| m.len() > 0) {
            tracing::warn!("the database's log couldn't be emptied, so it is removed");
            std::fs::remove_file(&log).map_err(|_| rusqlite::Error::InvalidPath(log))?;
        }
    }
    left
}

fn open(path: &std::path::Path) -> rusqlite::Result<Connection> {
    // Not SQLITE_OPEN_READ_ONLY: a write-ahead log's reader updates its shared index. `query_only` refuses writes.
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(Store::BUSY_TIMEOUT)?;
    keep_log(&conn)?;
    conn.execute_batch(PAGE_CACHE)?;
    Ok(conn)
}

/// The store, held for one read. Everything read through it is of one moment,
/// as it was while a read held the store's only connection.
pub(crate) struct Reading<'a>(On<'a>);

enum On<'a> {
    Own { readers: &'a Readers, reader: Option<(u64, Connection)> },
    Writing(Writing<'a>),
}

impl Reading<'_> {
    /// Which connection this is, for a caller that compares what one
    /// connection counts between two reads. The writing one is 0.
    pub(crate) fn id(&self) -> u64 {
        match &self.0 {
            On::Own { reader, .. } => reader.as_ref().expect("held until dropped").0,
            On::Writing(_) => 0,
        }
    }
}

impl Deref for Reading<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        match &self.0 {
            On::Own { reader, .. } => &reader.as_ref().expect("held until dropped").1,
            On::Writing(conn) => conn,
        }
    }
}

impl Drop for Reading<'_> {
    fn drop(&mut self) {
        let On::Own { readers, reader } = &mut self.0 else { return };
        let Some(reader) = reader.take() else { return };
        // A connection whose read can't be ended would hold its moment for good.
        match reader.1.execute_batch("ROLLBACK") {
            Ok(()) => readers.give_back(reader),
            Err(_) => {
                drop(reader);
                readers.drop_one();
            }
        }
    }
}

/// The store's writing connection, locked.
pub(crate) struct Writing<'a> {
    conn: MutexGuard<'a, Connection>,
    readers: &'a Readers,
    changes: u64,
}

impl Deref for Writing<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.conn
    }
}

impl DerefMut for Writing<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }
}

impl Drop for Writing<'_> {
    fn drop(&mut self) {
        if self.conn.total_changes() != self.changes {
            self.readers.writes.fetch_add(1, Ordering::SeqCst);
        }
    }
}

impl Store {
    /// The writing connection, locked.
    ///
    /// A poisoned lock means a previous caller panicked mid-query. The
    /// connection itself is unaffected, and refusing every later request
    /// because of one panic would turn a single bug into an outage.
    pub(crate) fn conn(&self) -> Writing<'_> {
        let conn = self.db.lock().unwrap_or_else(PoisonError::into_inner);
        Writing { changes: conn.total_changes(), conn, readers: &self.readers }
    }

    /// The store, for a read alone. It never waits for a write, and what it
    /// sees is every write that ended before it.
    pub(crate) fn read(&self) -> Reading<'_> {
        if let Some((id, conn)) = self.readers.take() {
            let reading = Reading(On::Own { readers: &self.readers, reader: Some((id, conn)) });
            if reading.execute_batch("BEGIN").is_ok() {
                return reading;
            }
        }
        Reading(On::Writing(self.conn()))
    }

    /// How many writes to this store have ended. A reader that began at one
    /// count has seen everything a later reader would, while it is the same.
    pub fn writes_ended(&self) -> u64 {
        self.readers.writes.load(Ordering::SeqCst)
    }

    /// Give reads connections of their own, so none waits for a commit (see
    /// the module). A store with no file, or one whose file can't be kept this
    /// way, reads on its one connection as before.
    pub fn read_beside_writes(&self) {
        let conn = self.conn();
        let Some(path) = conn.path().filter(|path| !path.is_empty()).map(PathBuf::from) else { return };
        match conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get::<_, String>(0)) {
            Ok(mode) if mode.eq_ignore_ascii_case("wal") => self.readers.pool().path = Some(path),
            kept => tracing::warn!(?kept, "this database can't be read beside a write; reads will wait for commits"),
        }
    }

    /// Put everything back in the database's one file, at an orderly stop, and
    /// leave the log beside it empty. Reads after this use the store's one
    /// connection.
    pub fn settle(&self) -> Result<()> {
        {
            let mut pool = self.readers.pool();
            pool.path = None;
            pool.open -= pool.idle.len();
            pool.idle.clear();
        }
        self.readers.returned.notify_all();
        let conn = self.conn();
        // Leaving the mode needs the file to itself. With another process still reading it, the log is at least
        // emptied into the file.
        let left = leave_log(&conn);
        if !matches!(&left, Ok(mode) if mode.eq_ignore_ascii_case("delete")) {
            conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).map_err(map_err)?;
        }
        Ok(())
    }

    /// Hold the writing connection as a commit waiting on a slow disk does, for as long as `during` runs.
    #[cfg(any(test, feature = "testing"))]
    pub fn hold_a_write_for_tests<T>(&self, during: impl FnOnce() -> T) -> T {
        let conn = self.conn();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        let done = during();
        conn.execute_batch("ROLLBACK").unwrap();
        done
    }
}

#[cfg(test)]
#[path = "readers_tests.rs"]
mod tests;
