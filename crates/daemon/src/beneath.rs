//! Directories inside a worktree, opened so that a write can't leave it.
//!
//! The launch writes two kinds of file into a worktree an agent is working
//! in: a hooks file (`service::install_project_hook_file`) and the codex
//! manager skill (`skill_install::install_file_beneath`). Both refuse a path
//! with a symbolic link on it (`skill_install::crosses_a_symlink`), but that
//! check runs before several gits, and an agent in the worktree can swap a
//! directory for a link in the meantime. A write by path would then follow
//! it out of the worktree.
//!
//! So the directory a file goes in is opened here, one component at a time
//! from the worktree, with `O_NOFOLLOW` on each, and the file is then read,
//! written and renamed relative to that descriptor. A link swapped in at any
//! point is refused, not followed, and so is one whose name only folds to the
//! one asked for (case, or NFD against NFC, on APFS).
//!
//! The worktree itself is opened the ordinary way. It is the path the daemon
//! made or was given, not one a commit chose, and an agent confined to it
//! can't rename it.

use std::ffi::{OsStr, OsString};
use std::os::fd::OwnedFd;
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path};

use rustix::fs::{AtFlags, FileType, Mode, OFlags};

/// Open `dirs`, a relative path of directories, beneath `root`, making the
/// missing ones when `create` is set, and never through a link.
pub(crate) fn open_dir_beneath(root: &Path, dirs: &Path, create: bool) -> std::io::Result<OwnedFd> {
    open_with(root, dirs, create, dir_flags())
}

/// [`open_dir_beneath`], the last one opened with `last`.
fn open_with(root: &Path, dirs: &Path, create: bool, last: OFlags) -> std::io::Result<OwnedFd> {
    let mut dirs = dirs.components().peekable();
    let first = if dirs.peek().is_some() { way_flags() } else { last };
    let mut at = rustix::fs::open(root, first.difference(OFlags::NOFOLLOW), Mode::empty())?;
    while let Some(component) = dirs.next() {
        let Component::Normal(name) = component else {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a plain relative path"));
        };
        if create {
            match rustix::fs::mkdirat(&at, name, Mode::from_raw_mode(0o777)) {
                Ok(()) | Err(rustix::io::Errno::EXIST) => {}
                Err(e) => return Err(e.into()),
            }
        }
        let flags = if dirs.peek().is_some() { way_flags() } else { last };
        at = rustix::fs::openat(&at, name, flags, Mode::empty())?;
    }
    Ok(at)
}

/// `relative` split into the directories above the file and its name.
pub(crate) fn split(relative: &Path) -> std::io::Result<(&Path, &OsStr)> {
    match (relative.parent(), relative.file_name()) {
        (Some(dirs), Some(name)) => Ok((dirs, name)),
        _ => Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "no file name")),
    }
}

/// A directory, never through a link.
fn dir_flags() -> OFlags {
    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW
}

/// A directory on the way to another, never through a link. It is only searched, as a path does: `/home` may well be one
/// that others can enter and not list, and opening that to read is refused (ov-2140).
fn way_flags() -> OFlags {
    #[cfg(target_os = "linux")]
    let search = OFlags::PATH;
    #[cfg(target_os = "macos")]
    let search = OFlags::from_bits_retain(libc::O_SEARCH as _);
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let search = OFlags::RDONLY;
    search | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW
}

/// A folder a step can write, held open while the daemon works in it.
///
/// The daemon runs outside any view, where every folder of the owner's can be written. A step that is still running, or a
/// process one left behind, can put a link in a folder's place between the look at a path and the work done by it. So a
/// folder is opened from `/` through no link, and all that is read, made or removed is a plain name in the one that is open
/// (ov-2140).
pub(crate) struct Folder(OwnedFd);

impl Folder {
    /// The folder at `path`, an absolute one that names no link on the way. A caller with such a path has the canonical one.
    pub(crate) fn at(path: &Path) -> std::io::Result<Self> { Self::from_root(path, dir_flags()) }
    /// [`Folder::at`], for one that only names are looked up in or removed from: it need not be one that can be listed.
    pub(crate) fn holding(path: &Path) -> std::io::Result<Self> { Self::from_root(path, way_flags()) }
    fn from_root(path: &Path, last: OFlags) -> std::io::Result<Self> {
        let within = path.strip_prefix("/").map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "not an absolute path"))?;
        open_with(Path::new("/"), within, false, last).map(Self)
    }
    pub(crate) fn fd(&self) -> &OwnedFd { &self.0 }
    pub(crate) fn folder(&self, name: &OsStr) -> std::io::Result<Self> {
        Ok(Self(rustix::fs::openat(&self.0, name, dir_flags(), Mode::empty())?))
    }
    /// Make the folder `name`, which must not be there, and open it.
    #[cfg(any(test, target_os = "linux"))]
    pub(crate) fn make(&self, name: &OsStr, mode: u32) -> std::io::Result<Self> {
        rustix::fs::mkdirat(&self.0, name, Mode::from_raw_mode(mode as _))?;
        self.folder(name)
    }
    /// The names in it now. All are read first, so a caller can remove them as it goes.
    pub(crate) fn names(&self) -> std::io::Result<Vec<OsString>> {
        let mut names = Vec::new();
        for entry in rustix::fs::Dir::read_from(&self.0)? {
            let name = OsStr::from_bytes(entry?.file_name().to_bytes()).to_os_string();
            if name != "." && name != ".." { names.push(name); }
        }
        Ok(names)
    }
    /// What `name` is itself, not where it leads.
    pub(crate) fn kind(&self, name: &OsStr) -> std::io::Result<FileType> {
        Ok(FileType::from_raw_mode(rustix::fs::statat(&self.0, name, AtFlags::SYMLINK_NOFOLLOW)?.st_mode))
    }
    pub(crate) fn is_folder(&self, name: &OsStr) -> bool { self.kind(name).is_ok_and(|kind| kind == FileType::Directory) }
    /// The file `name`, opened with `flags`: never a link's, and never waiting for the other end of a pipe.
    pub(crate) fn file(&self, name: &OsStr, flags: OFlags, mode: u32) -> std::io::Result<std::fs::File> {
        let flags = flags | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::NOCTTY | OFlags::CLOEXEC;
        let file = std::fs::File::from(rustix::fs::openat(&self.0, name, flags, Mode::from_raw_mode(mode as _))?);
        if file.metadata()?.is_file() { Ok(file) } else { Err(std::io::Error::other("not a file")) }
    }
    pub(crate) fn remove_file(&self, name: &OsStr) -> std::io::Result<()> { Ok(rustix::fs::unlinkat(&self.0, name, AtFlags::empty())?) }
    pub(crate) fn remove_empty(&self, name: &OsStr) -> std::io::Result<()> { Ok(rustix::fs::unlinkat(&self.0, name, AtFlags::REMOVEDIR)?) }
    /// Remove `name` and all that is in it. What is gone already is no error; the folder itself must be there.
    pub(crate) fn remove(&self, name: &OsStr) -> std::io::Result<()> {
        if self.kind(name)? != FileType::Directory { return self.remove_file(name); }
        let folder = self.folder(name)?;
        for inner in folder.names()? {
            match folder.remove(&inner) { Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error), _ => {} }
        }
        self.remove_empty(name)
    }
}

impl From<Folder> for OwnedFd {
    fn from(folder: Folder) -> Self { folder.0 }
}

/// `std::fs::remove_dir_all` for an absolute path a step may have changed the way to: no link on it is followed.
pub(crate) fn remove_folder(path: &Path) -> std::io::Result<()> {
    let (parent, name) = split(path)?;
    let parent = Folder::holding(parent)?;
    if !parent.is_folder(name) {
        parent.kind(name)?;
        return Err(std::io::Error::from(std::io::ErrorKind::NotADirectory));
    }
    parent.remove(name)
}

/// [`remove_folder`] on a thread that may block: a checkout or a build folder can hold tens of GB.
pub(crate) async fn remove_large_folder(path: &Path) -> std::io::Result<()> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || remove_folder(&path)).await.map_err(std::io::Error::other)?
}

/// Whether the volume holding `dir` folds case, as APFS does by default and
/// ext4 doesn't: a probe file made in `dir` is looked up by its uppercase
/// spelling. A link planted as `.AGENTS` names `.agents` only where this
/// says yes; elsewhere it is an unrelated directory, and a test of a
/// case-variant link has to know which it is testing.
#[cfg(test)]
pub(crate) fn folds_case(dir: &Path) -> bool {
    let probe = dir.join(".folds-case-probe");
    std::fs::write(&probe, "").expect("write the case probe");
    let folds = std::fs::symlink_metadata(dir.join(".FOLDS-CASE-PROBE")).is_ok();
    std::fs::remove_file(&probe).expect("remove the case probe");
    folds
}

#[cfg(test)]
mod tests {
    use super::{Folder, remove_folder};
    use rustix::fs::OFlags;
    use std::ffi::OsStr;
    use std::path::Path;
    use std::os::unix::fs::symlink;

    #[test]
    fn a_folder_is_removed_through_no_link_and_nothing_a_link_leads_to_goes() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(base.join("owners/deps")).unwrap();
        std::fs::write(base.join("owners/deps/login"), "").unwrap();
        std::fs::create_dir_all(base.join("tree/target/deps")).unwrap();
        std::fs::write(base.join("tree/target/deps/unit"), "").unwrap();
        for (link, to) in [("tree/target/deps/out", "owners"), ("tree/target/file", "owners/deps/login"), ("tree/led", "owners")] {
            symlink(base.join(to), base.join(link)).unwrap();
        }
        // The last name a link's, or one on the way: refused.
        for path in ["tree/led", "tree/led/deps"] { assert!(remove_folder(&base.join(path)).is_err(), "{path}"); }
        remove_folder(&base.join("tree/target")).unwrap();
        assert!(!base.join("tree/target").exists() && base.join("owners/deps/login").exists());
        assert_eq!(remove_folder(&base.join("tree/target")).unwrap_err().kind(), std::io::ErrorKind::NotFound);
        assert!(Folder::at(&base.join("tree/../owners")).is_err() && Folder::at(Path::new("tree")).is_err());
    }

    /// `/home` at 0711 is root's to list, and everyone's to pass through.
    #[test]
    fn a_folder_beneath_one_that_can_only_be_entered_is_opened_and_removed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        for folder in ["home/me/tree/target", "home/old"] { std::fs::create_dir_all(base.join(folder)).unwrap(); }
        let mode = |mode| std::fs::set_permissions(base.join("home"), std::fs::Permissions::from_mode(mode)).unwrap();
        mode(0o311);
        let listed = std::fs::read_dir(base.join("home")).is_ok();
        let opened = Folder::at(&base.join("home/me")).and_then(|me| me.names());
        // The second one is in the folder itself.
        let removed = ["home/me/tree", "home/old"].map(|path| remove_folder(&base.join(path)));
        mode(0o755);
        assert!(!listed, "this user can list any folder, so nothing is tested");
        assert_eq!(opened.unwrap(), ["tree"]);
        for removed in removed { removed.unwrap(); }
        assert!(!base.join("home/me/tree").exists() && !base.join("home/old").exists());
    }

    #[test]
    fn a_file_is_opened_through_no_link_and_a_pipe_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        std::fs::write(base.join("file"), "").unwrap();
        symlink("file", base.join("link")).unwrap();
        assert!(std::process::Command::new("mkfifo").arg(base.join("pipe")).status().unwrap().success());
        let folder = Folder::at(&base).unwrap();
        assert!(folder.file(OsStr::new("file"), OFlags::RDONLY, 0).is_ok());
        for name in ["link", "pipe"] { assert!(folder.file(OsStr::new(name), OFlags::RDONLY, 0).is_err(), "{name}"); }
    }
}
