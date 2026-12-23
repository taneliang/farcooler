//! Why a runner's daemon must not start on this runtime directory (ov-1701). A moved runner's old copy and its new
//! one share one identity, so the old one is marked retired (`runner retire`), and the new one is marked while its
//! copy is incomplete (`runner move --begin`). The CLI and `farcoolerd` both ask here before starting one: a start
//! can also come from launchd at login, systemd at boot, or an ssh session.
//!
//! Each mark is an empty file in the runtime directory, so it survives reboots and updates. Neither is in the list
//! of files a move copies.

use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

use farcooler_protocol::CHANNEL;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartHold {
    /// Stopped for good: another machine runs this identity now.
    Retired,
    /// Another runner's state is being copied here or its paths rewritten.
    Moving,
}

impl StartHold {
    /// The mark's file name in the runtime directory.
    pub fn file(self) -> &'static str {
        match self {
            StartHold::Retired => "runner-retired",
            StartHold::Moving => "runner-moving",
        }
    }

    pub fn is_set(self, root: &Path) -> io::Result<bool> {
        match fs::symlink_metadata(root.join(self.file())) {
            Ok(_) => Ok(true),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
            Err(err) => Err(err),
        }
    }

    pub fn set(self, root: &Path) -> io::Result<()> {
        let file = OpenOptions::new().write(true).create(true).truncate(false).mode(0o600).open(root.join(self.file()))?;
        file.sync_all()
    }

    /// Whether there was a mark to clear.
    pub fn clear(self, root: &Path) -> io::Result<bool> {
        match fs::remove_file(root.join(self.file())) {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
            Err(err) => Err(err),
        }
    }

    /// Why nothing starts, and the command that changes it. A device reads this too, so it names no path.
    pub fn reason(self) -> String {
        let cli = CHANNEL.cli_binary_name();
        match self {
            StartHold::Retired => format!(
                "This runner is retired, so it won't start: another machine may be running with its identity. If none \
                 is, run `{cli} runner retire --undo` on its computer to use it again."),
            StartHold::Moving => format!(
                "Another runner is being moved here, so this one won't start until the move is done. Finish it with \
                 `{cli} runner move`, or run `{cli} runner move --cancel` on its computer to give it up."),
        }
    }
}

/// What keeps a daemon from starting on `root`, if anything does.
pub fn held(root: &Path) -> io::Result<Option<StartHold>> {
    for hold in [StartHold::Retired, StartHold::Moving] {
        if hold.is_set(root)? { return Ok(Some(hold)); }
    }
    Ok(None)
}

/// `Err` with the reason when no daemon may start on `root`. A mark that can't be read refuses too: a second runner
/// with the same identity is worse than one that needs a person.
pub fn check(root: &Path) -> Result<(), String> {
    match held(root) {
        Ok(None) => Ok(()),
        Ok(Some(hold)) => Err(hold.reason()),
        Err(err) => Err(format!("Couldn't tell whether this runner is retired or being moved, so it won't start: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mark_refuses_a_start_until_it_is_cleared_and_retired_is_said_first() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(check(root), Ok(()));
        StartHold::Moving.set(root).unwrap();
        assert!(check(root).unwrap_err().contains("runner move --cancel"));
        StartHold::Retired.set(root).unwrap();
        StartHold::Retired.set(root).unwrap();
        let said = check(root).unwrap_err();
        assert!(said.contains(&format!("{} runner retire --undo", CHANNEL.cli_binary_name())), "{said}");
        assert!(!said.contains('/'), "a device reads it: {said}");
        assert!(StartHold::Retired.clear(root).unwrap());
        assert!(!StartHold::Retired.clear(root).unwrap());
        assert_eq!(held(root).unwrap(), Some(StartHold::Moving));
        assert!(StartHold::Moving.clear(root).unwrap());
        assert_eq!(check(root), Ok(()));
    }

    #[test]
    fn a_mark_that_cannot_be_read_refuses() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("file");
        fs::write(&file, "").unwrap();
        assert!(check(&file).unwrap_err().contains("won't start"));
    }
}
