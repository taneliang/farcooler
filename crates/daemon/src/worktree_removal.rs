//! Deleting a linked worktree so that one that fails partway can be tried again (ov-2142).
//!
//! `git worktree remove` can't be trusted with the files. When it can't delete one, it still deletes its own record of
//! the worktree, and names only the folder. What is left is then a folder git doesn't list, so the next pass drops its
//! row and nothing can remove the rest. A git killed at its time limit leaves much the same.
//!
//! So the runner deletes the files itself, `.git` last, and asks git to forget the worktree only once the folder is
//! gone. Until then git still lists it, so the row stays and Remove can be asked again.
//!
//! Nothing is deleted from a folder unless git lists its path as a linked worktree of this repository AND the folder's
//! own `.git` file leads to a record that leads back to it. A clone or another repository's worktree at the same path
//! fails the second, whatever git still lists.

use std::ffi::OsStr;
use std::io::ErrorKind;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use farcooler_core::{DomainError, Result};
use rustix::fs::FileType;

use crate::beneath::{Folder, split};
use crate::git;

/// Delete the worktree at `dest` and git's record of it. `Ok` means the folder is gone.
///
/// `repo` is where git is asked, and `git_dir` the repository's common git directory. `held` is whatever keeps others
/// off the worktree: it goes with the deleting, which carries on if the caller stops waiting.
pub(crate) async fn remove<H: Send + 'static>(repo: &Path, git_dir: &Path, dest: &Path, held: H) -> Result<()> {
    let listed = {
        let real = real(dest);
        git::list_worktrees(repo).await?.into_iter().find(|listed| real_listed(&listed.path) == real)
    };
    let meta = match dest.symlink_metadata() {
        Ok(meta) => Some(meta),
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        Err(error) => return Err(refused(format!("{} could not be read: {error}.", dest.display()))),
    };
    let Some(listed) = listed else {
        // Gone, and git has forgotten it: there is nothing to delete.
        if meta.is_none() { return Ok(()); }
        return Err(refused(format!("git doesn't list {} as a worktree of this repository, so nothing in it was deleted. \
            Look at what is there, and delete it yourself if you don't want it.", dest.display())));
    };
    if listed.is_main { return Err(DomainError::InvalidArgument { what: "the main checkout" }); }
    if listed.locked { return Err(refused(format!("{} is locked in git. Unlock it, then remove it again.", dest.display()))); }

    let _held = match meta {
        None => held,
        Some(meta) => {
            if !meta.is_dir() { return Err(refused(format!("{} is not a folder, so it was not deleted.", dest.display()))); }
            let (dest, git_dir) = (real(dest), git_dir.to_path_buf());
            let (deleted, held) = tokio::task::spawn_blocking(move || (delete(&dest, &git_dir), held))
                .await.map_err(|_| DomainError::OperationFailed)?;
            deleted?;
            held
        }
    };
    // With the folder gone this only drops git's record. `--force`, as git has nothing left to check.
    let forgot = git::git(repo, &["worktree", "remove", "--force", "--", &listed.path]).await?;
    if !forgot.ok {
        return Err(refused(format!("The folder is deleted, but git could not forget the worktree: {}. Remove it again.",
            forgot.stderr.trim())));
    }
    Ok(())
}

fn refused(said: String) -> DomainError { DomainError::refused(said) }

/// `path` with the links on the way to it resolved, whether or not it is there. A link AT `path` is not followed.
fn real(path: &Path) -> PathBuf {
    match (path.parent().and_then(|parent| parent.canonicalize().ok()), path.file_name()) {
        (Some(parent), Some(name)) => parent.join(name),
        _ => path.to_path_buf(),
    }
}

/// The same for a path as git lists it.
fn real_listed(path: &str) -> PathBuf { real(Path::new(path)) }

/// Delete the folder at `dest`, a real path, once it shows itself to be `git_dir`'s worktree.
fn delete(dest: &Path, git_dir: &Path) -> Result<()> {
    let cannot = |path: &Path, error: std::io::Error| refused(format!(
        "The worktree was not removed: could not delete {}: {error}. Fix that, then remove it again.", path.display()));
    let (parent_path, name) = split(dest).map_err(|error| cannot(dest, error))?;
    let parent = Folder::holding(parent_path).map_err(|error| cannot(dest, error))?;
    let folder = parent.folder(name).map_err(|error| cannot(dest, error))?;
    let names = folder.names().map_err(|error| cannot(dest, error))?;
    let dot_git = OsStr::new(".git");
    if !names.iter().any(|name| name == dot_git) {
        // All that a removal stopped just short of the end leaves. Only an empty folder can go without its `.git`.
        if names.is_empty() { return parent.remove_empty(name).map_err(|error| cannot(dest, error)); }
        return Err(refused(format!("The .git file in {} is gone, so what is left can't be checked and was not deleted. \
            Look at it, delete it yourself, then remove the worktree again.", dest.display())));
    }
    let pointer = own_pointer(&folder, dest, git_dir).ok_or_else(|| refused(format!(
        "{} is not git's worktree of this repository: its .git doesn't lead there. Nothing in it was deleted.",
        dest.display())))?;

    let device = device_of(&folder).map_err(|error| cannot(dest, error))?;
    for inner in names.iter().filter(|name| *name != dot_git) {
        delete_entry(&folder, inner, &dest.join(inner), device).map_err(|(path, error)| cannot(&path, error))?;
    }
    folder.remove_file(dot_git).map_err(|error| cannot(&dest.join(dot_git), error))?;
    if let Err(error) = parent.remove_empty(name) {
        // Put back what says whose folder this is, so it can be tried again.
        let flags = rustix::fs::OFlags::WRONLY | rustix::fs::OFlags::CREATE | rustix::fs::OFlags::EXCL;
        if let Err(lost) = folder.file(dot_git, flags, 0o666).and_then(|mut file| std::io::Write::write_all(&mut file, &pointer)) {
            tracing::warn!(path = %dest.display(), error = %lost, "could not put a worktree's .git file back");
        }
        return Err(cannot(dest, error));
    }
    Ok(())
}

/// What the folder's `.git` file holds, if it names a record under `git_dir` that names this folder back.
fn own_pointer(folder: &Folder, dest: &Path, git_dir: &Path) -> Option<Vec<u8>> {
    let mut pointer = Vec::new();
    let mut file = folder.file(OsStr::new(".git"), rustix::fs::OFlags::RDONLY, 0).ok()?;
    std::io::Read::read_to_end(&mut std::io::Read::take(&mut file, 64 * 1024), &mut pointer).ok()?;
    let record = dest.join(path_line(pointer.strip_prefix(b"gitdir:")?)).canonicalize().ok()?;
    if record.parent()? != git_dir.join("worktrees").canonicalize().ok()? { return None; }
    let back = std::fs::read(record.join("gitdir")).ok()?;
    (real(&record.join(path_line(&back))) == dest.join(".git")).then_some(pointer)
}

fn path_line(line: &[u8]) -> &Path { Path::new(OsStr::from_bytes(line.trim_ascii())) }

/// The disk `folder` is on. `st_dev` is an i32 on macOS and a u64 on Linux.
#[allow(clippy::unnecessary_cast)]
fn device_of(folder: &Folder) -> std::io::Result<u64> {
    Ok(rustix::fs::fstat(folder.fd())?.st_dev as u64)
}

/// Delete `name` in `folder` and all that is in it, or say which path would not go. No link is followed, and nothing
/// mounted there is entered.
fn delete_entry(folder: &Folder, name: &OsStr, path: &Path, device: u64) -> std::result::Result<(), (PathBuf, std::io::Error)> {
    // Gone already is as good as deleted.
    let gone = |result: std::io::Result<()>| match result {
        Err(error) if error.kind() != ErrorKind::NotFound => Err((path.to_path_buf(), error)),
        _ => Ok(()),
    };
    match folder.kind(name) {
        Ok(FileType::Directory) => {}
        Ok(_) => return gone(folder.remove_file(name)),
        Err(error) => return gone(Err(error)),
    }
    let inner = folder.folder(name).map_err(|error| (path.to_path_buf(), error))?;
    if device_of(&inner).map_err(|error| (path.to_path_buf(), error))? != device {
        return Err((path.to_path_buf(), std::io::Error::other("another disk is mounted there")));
    }
    for child in inner.names().map_err(|error| (path.to_path_buf(), error))? {
        delete_entry(&inner, &child, &path.join(&child), device)?;
    }
    gone(folder.remove_empty(name))
}
