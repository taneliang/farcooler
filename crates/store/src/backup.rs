//! Pre-migration backups.
//!
//! A migration rewrites schema in place. Before it runs against a database
//! that might already hold real data, this writes an untouched copy next to
//! it plus a checksum, so a bad migration is recoverable instead of silently
//! destructive. Fresh, never-migrated databases skip this: there is nothing
//! yet that migrating could destroy.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use farcooler_core::{DomainError, Result};
use rusqlite::backup::{Backup, StepResult};
use rusqlite::{Connection, OpenFlags};

use crate::error::map_err;

/// FNV-1a 64-bit. Not cryptographic; this only has to catch a truncated or
/// corrupted copy, not an adversary, and needs no dependency beyond the
/// standard library.
fn fnv1a64(data: &[u8]) -> u64 {
    const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    data.iter().fold(OFFSET, |hash, &b| (hash ^ b as u64).wrapping_mul(PRIME))
}

fn checksum_sidecar(backup_path: &Path) -> PathBuf {
    let mut p = backup_path.as_os_str().to_owned();
    p.push(".checksum");
    PathBuf::from(p)
}

/// Copies `path` to `<path>.bak-v<from_schema_version>` and writes a
/// `<...>.checksum` sidecar holding the hex FNV-1a digest, so a restore can be
/// verified byte for byte before anyone trusts it. The backup gets its name
/// only once it is whole, so one cut short never stands where a good one did.
///
/// Also returns `path`, still open: closing any handle on a database drops
/// every POSIX lock this process holds on it, SQLite's own included, so a
/// caller inside a transaction keeps it until the transaction is over.
pub(crate) fn write_checksummed_backup(path: &Path, from_schema_version: u32) -> Result<(PathBuf, File)> {
    let mut source = File::open(path).map_err(|_| DomainError::OperationFailed)?;
    let mut bytes = Vec::new();
    source.read_to_end(&mut bytes).map_err(|_| DomainError::OperationFailed)?;
    let backup_path = keep(path, from_schema_version, |partial| {
        let mut file = File::create(partial).map_err(|_| DomainError::OperationFailed)?;
        file.write_all(&bytes).and_then(|()| file.sync_all()).map_err(|_| DomainError::OperationFailed)?;
        Ok(fnv1a64(&bytes))
    })?;
    Ok((backup_path, source))
}

/// `write_checksummed_backup` for a database whose last commits are in the
/// write-ahead log beside it, and stay there because another process has it
/// open. SQLite copies it page by page on a connection of its own, which sees
/// every commit and waits for no reader; the caller's write lock keeps out
/// later ones.
pub(crate) fn write_checksummed_backup_through_log(path: &Path, from_schema_version: u32) -> Result<PathBuf> {
    keep(path, from_schema_version, |partial| {
        // One a stopped process left half written.
        let _ = fs::remove_file(partial);
        let from = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(map_err)?;
        let mut to = Connection::open(partial).map_err(map_err)?;
        // Nobody reads the copy until it is whole and synced, so it needs no journal.
        to.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;").map_err(map_err)?;
        let copied = Backup::new(&from, &mut to).and_then(|backup| backup.step(-1)).map_err(map_err)?;
        if copied != StepResult::Done {
            return Err(DomainError::OperationFailed);
        }
        to.close().map_err(|(_, e)| map_err(e))?;
        File::open(partial).and_then(|file| file.sync_all()).map_err(|_| DomainError::OperationFailed)?;
        Ok(fnv1a64(&fs::read(partial).map_err(|_| DomainError::OperationFailed)?))
    })
}

/// Give the backup `write` makes its name once it is whole, and the checksum
/// `write` answers its sidecar.
fn keep(path: &Path, from_schema_version: u32, write: impl FnOnce(&Path) -> Result<u64>) -> Result<PathBuf> {
    let mut backup_path = path.as_os_str().to_owned();
    backup_path.push(format!(".bak-v{from_schema_version}"));
    let mut partial = backup_path.clone();
    partial.push(".partial");
    let (backup_path, partial) = (PathBuf::from(backup_path), PathBuf::from(partial));

    let written = write(&partial)
        .and_then(|checksum| fs::rename(&partial, &backup_path).map(|()| checksum).map_err(|_| DomainError::OperationFailed));
    let checksum = match written {
        Ok(checksum) => checksum,
        Err(e) => {
            let _ = fs::remove_file(&partial);
            return Err(e);
        }
    };
    fs::write(checksum_sidecar(&backup_path), format!("{checksum:016x}"))
        .map_err(|_| DomainError::OperationFailed)?;
    Ok(backup_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir() -> PathBuf {
        let dir = farcooler_core::scratch::dir("store-backup");
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn backup_is_byte_identical_and_checksum_verifies() {
        let dir = scratch_dir();
        let db_path = dir.join("db.sqlite3");
        fs::write(&db_path, b"pretend sqlite file contents").unwrap();

        let (backup_path, _) = write_checksummed_backup(&db_path, 1).unwrap();
        let original = fs::read(&db_path).unwrap();
        let copy = fs::read(&backup_path).unwrap();
        assert_eq!(original, copy, "backup must be byte identical to the source");

        let recorded = fs::read_to_string(checksum_sidecar(&backup_path)).unwrap();
        assert_eq!(recorded, format!("{:016x}", fnv1a64(&original)));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_backup_that_fails_leaves_the_good_one_and_nothing_partial() {
        let dir = scratch_dir();
        let db_path = dir.join("db.sqlite3");
        fs::write(&db_path, b"contents").unwrap();
        // A folder in the backup's place: the last step, the rename, can't happen.
        fs::create_dir_all(dir.join("db.sqlite3.bak-v1").join("kept")).unwrap();
        assert!(write_checksummed_backup(&db_path, 1).is_err());
        assert!(dir.join("db.sqlite3.bak-v1").join("kept").exists());
        assert!(!dir.join("db.sqlite3.bak-v1.partial").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn backup_of_missing_file_fails_cleanly() {
        let dir = scratch_dir();
        let missing = dir.join("does-not-exist.sqlite3");
        let err = write_checksummed_backup(&missing, 1).unwrap_err();
        assert!(matches!(err, DomainError::OperationFailed));
        fs::remove_dir_all(&dir).ok();
    }
}
