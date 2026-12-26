//! Where a git the daemon starts may write: the repository it works in, and nothing else.
//!
//! Every step writes the repository's shared `.git`, and git opens the files in it by path and follows links. A step
//! that put a link in a branch log's place chose which file of the owner's the daemon's next cherry-pick appended to,
//! with a line that carries the picked commit's subject (ov-2140). No look beforehand helps, as a step can plant the link
//! right after it. So the kernel checks where a write lands: on Linux the ruleset a git runs in
//! (`crate::git_sandbox`) also handles every right that writes, and grants them only beneath
//!
//! - the repository's common git folder, once it is shown to be this tree's own, or is one on the daemon's record;
//! - the tree, for a command that writes files in it ([`WRITES_TREE`]);
//! - the worktree a `git worktree` command names;
//! - the folder the engine's own bare repository is in, for a git that works there ([`Writes::within`]);
//! - `/dev/null`;
//!
//! and two smaller things that a call was seen to need: `worktree repair` writes the `.git` file of every worktree the
//! repository records, and `worktree remove` removes the worktree's folder, once it is empty, from the one it is in.
//!
//! Each is held by a descriptor that was opened through no link, so nothing swapped in later moves the grant. A git whose
//! repository can't be shown to be its own still reads, and its writes fail. A link the owner put in `.git`, say
//! `objects` on another disk, looks just like one a step planted: the log names it, and nothing is written through it.
//!
//! **What names the repository can't be trusted either.** A tree's `.git` file and the `commondir` it leads to are a
//! step's to write, and could name the home folder. So the common folder must be a `.git`, or in one, and it must record
//! this tree as its own (`git_exclude::belongs_to`): a step can then only name a `.git` it could write in any case. One
//! by another name, such as the `.bare` some keep their worktrees around, must be on the daemon's record ([`on_record`]).
//! Where the tree's `.git` is a link, the same is asked of the folder it leads to, and only that folder is granted. So a
//! store by another name works from behind a link once it is on record. Another folder's `.git` doesn't, on record or not:
//! it is that folder's, and a step could link its tree to any repository of the owner's.
//!
//! **An older kernel.** Before Linux 6.2 Landlock can't refuse to cut a file short by its path; git does that only to a
//! file it has open, which is refused. Before Linux 5.19 it refuses every move between folders, which a repository that
//! receives a push makes, so a push to one on this machine isn't limited there. With no Landlock git runs with no limit
//! on its writes. The log says each.
//!
//! macOS isn't covered: steps have no view there, so they need no git of the daemon's to write such a file.

use std::path::{Path, PathBuf};
use std::sync::{PoisonError, RwLock};

/// The commands of git's that write files in the work tree. One that isn't here can't.
#[cfg(target_os = "linux")]
const WRITES_TREE: &[&str] = &["init", "reset", "checkout", "checkout-index", "cherry-pick", "read-tree", "switch", "restore", "merge",
    "rebase", "revert", "apply", "am", "stash", "rm", "mv", "clean"];

/// The folders one git may write in, held open. [`Writes::none`] still lets it write to `/dev/null`.
#[derive(Default)]
pub struct Writes {
    /// Where it may make, change and remove anything.
    #[cfg(target_os = "linux")]
    pub(crate) folders: Vec<std::os::fd::OwnedFd>,
    /// Files it may change, and not remove or replace.
    #[cfg(target_os = "linux")]
    pub(crate) files: Vec<std::os::fd::OwnedFd>,
    /// Where it may only remove a folder that is empty: above a worktree it is to remove.
    #[cfg(target_os = "linux")]
    pub(crate) above: Vec<std::os::fd::OwnedFd>,
    /// The folder made for a new worktree, by the one it is in.
    #[cfg(target_os = "linux")]
    made: Option<(crate::beneath::Folder, std::ffi::OsString)>,
}

impl Writes {
    /// For a git that only reads.
    pub fn none() -> Self { Self::default() }

    /// What `git <args>` in `cwd` has to write. For a new worktree, its folder is made here, as only one that is there can
    /// be granted: keep this until the git has ended, and a folder it left empty goes.
    #[cfg(target_os = "linux")]
    pub fn of(cwd: &Path, args: &[&str]) -> Self { imp::of(cwd, args) }
    #[cfg(not(target_os = "linux"))]
    pub fn of(_cwd: &Path, _args: &[&str]) -> Self { Self::default() }

    /// All of `folders`, for a git in a bare repository that the engine made or the owner's configuration names. One that
    /// is reached through a link isn't granted.
    #[cfg(target_os = "linux")]
    pub(crate) fn within(folders: &[&Path]) -> Self {
        let mut writes = Self::default();
        writes.folders.extend(folders.iter().filter_map(|path| imp::tree(path, false)));
        writes
    }
    #[cfg(not(target_os = "linux"))]
    pub(crate) fn within(_folders: &[&Path]) -> Self { Self::default() }

    /// What a push from the repository of `from` to the bare one at `to`, on this machine, has to write: both. `None`
    /// where `to` has hooks. They are the owner's programs, which may write anywhere, and who can put one there can have
    /// it run (ov-2165), so a limit would break the owner's and stop nobody. `None` too where a limit would refuse every
    /// push: what receives one moves the objects from a folder of its own once they are checked.
    ///
    /// `to` is the owner's to configure, and may lead through a link, to another disk say: what it leads to now is granted,
    /// so one that is changed later moves nothing.
    pub(crate) fn push(from: Self, to: &Path) -> Option<Self> {
        let at = receiver(to);
        let store = at.as_deref().unwrap_or(to);
        let hooks = std::fs::read_dir(store.join("hooks")).into_iter().flatten().flatten()
            .any(|hook| !hook.file_name().as_encoded_bytes().ends_with(b".sample"));
        let config = std::fs::read_to_string(store.join("config")).unwrap_or_default().to_ascii_lowercase();
        let named = config.lines().any(|line| ["hookspath", "[hook", "[include"].iter().any(|word| line.trim_start().starts_with(word)));
        if hooks || named {
            say_once(to, "a push to this repository runs its hooks, so what it may write isn't limited");
            return None;
        }
        if !crate::git_sandbox::moves_between_folders() {
            say_once(to, "Landlock before Linux 5.19, or in a sandbox this runner is itself in, refuses any move between folders, \
                so what a push to this repository may write isn't limited");
            return None;
        }
        Some(from.and_receiver(to, at.as_deref()))
    }
    /// These, and the repository `at` that a push to `to` reaches, with the checkout it is in: one may be set to follow
    /// a push.
    #[cfg(target_os = "linux")]
    fn and_receiver(mut self, to: &Path, at: Option<&Path>) -> Self {
        let Some(at) = at else {
            tracing::warn!(path = %to.display(), "there is no git repository here to push to");
            return self;
        };
        self.folders.extend(imp::tree(at, false));
        if let Some(top) = to.canonicalize().ok().filter(|top| top != at && top.join(".git").exists()) { self.folders.extend(imp::tree(&top, false)); }
        self
    }
    #[cfg(not(target_os = "linux"))]
    fn and_receiver(self, _to: &Path, _at: Option<&Path>) -> Self { self }

    /// Keep the writes of `cmd`, and of all it starts, to these. For a git that must start programs of its own; the others
    /// get this with their exec allowlist (`Launch::git`). Nothing on a host that can't, which its log has said.
    pub(crate) fn confine(&self, cmd: &mut std::process::Command) -> std::io::Result<()> { crate::git_sandbox::confine_writes(cmd, self) }
}

#[cfg(target_os = "linux")]
impl Drop for Writes {
    fn drop(&mut self) {
        // Refused, as it should be, when git put its worktree there.
        if let Some((parent, name)) = &self.made { let _ = parent.remove_empty(name); }
    }
}

/// The real path of the common git folder that a push to `to` reaches: found as git finds it, which also tries `to` with a
/// `.git` in it or after it.
fn receiver(to: &Path) -> Option<PathBuf> {
    // Without a slash at its end, as git takes it.
    let to: PathBuf = to.components().collect();
    let named = |file: &Path, start: &str| Some(PathBuf::from(std::fs::read_to_string(file).ok()?.strip_prefix(start)?.trim_end()));
    ["/.git", "", ".git/.git", ".git"].iter().find_map(|end| {
        let mut path = to.clone().into_os_string();
        path.push(end);
        let mut at = PathBuf::from(path).canonicalize().ok()?;
        if at.is_file() { at = at.parent()?.join(named(&at, "gitdir:")?.to_str()?.trim_start()).canonicalize().ok()?; }
        let common = match named(&at.join("commondir"), "") { Some(common) => at.join(common).canonicalize().ok()?, None => at.clone() };
        (at.join("HEAD").symlink_metadata().is_ok() && common.join("objects").is_dir() && common.join("refs").is_dir()).then_some(common)
    })
}

/// Say `what` of `path` in the log, once for as long as the daemon runs: a git may be started every second.
fn say_once(path: &Path, what: &'static str) {
    static SAID: RwLock<Vec<(PathBuf, &str)>> = RwLock::new(Vec::new());
    let mut said = SAID.write().unwrap_or_else(PoisonError::into_inner);
    if said.iter().any(|(at, said)| at == path && *said == what) { return; }
    said.push((path.to_path_buf(), what));
    tracing::warn!(path = %path.display(), "{what}");
}

/// The common git folders of the repositories the daemon was given, as its database has them.
static ON_RECORD: RwLock<Vec<PathBuf>> = RwLock::new(Vec::new());

/// `common` is the common git folder of a repository the owner added.
pub(crate) fn on_record(common: &Path) {
    // Not looked at here: a repository on a volume that doesn't answer would hold up the runner's start.
    let mut all = ON_RECORD.write().unwrap_or_else(PoisonError::into_inner);
    if !all.iter().any(|path| path == common) { all.push(common.to_path_buf()); }
}

/// What a view keeps from steps. A tree that holds one of these is never granted: only a link in a folder's place, or a
/// repository a step made around them, makes a tree of the daemon's do so.
#[derive(Default)]
struct Kept {
    /// The home folder, the engine's data, and what steps can't read or can't write in the home.
    always: Vec<PathBuf>,
    /// The folders on the runner's `PATH`. The owner may well work in a repository that holds one, but a tree that a link
    /// leads to doesn't get to be it.
    through_a_link: Vec<PathBuf>,
}
static KEPT: RwLock<Kept> = RwLock::new(Kept { always: Vec::new(), through_a_link: Vec::new() });

/// Name what a view keeps from steps, at every path. What was named before stays kept.
pub(crate) fn keep_from_gits(always: Vec<PathBuf>, through_a_link: Vec<PathBuf>) {
    let mut kept = KEPT.write().unwrap_or_else(PoisonError::into_inner);
    let kept = &mut *kept;
    for (all, more) in [(&mut kept.always, always), (&mut kept.through_a_link, through_a_link)] {
        for path in more { if !all.contains(&path) { all.push(path); } }
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use std::ffi::{OsStr, OsString};
    use std::io::Read;
    use std::os::fd::OwnedFd;
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::sync::PoisonError;

    use rustix::fs::{FileType, OFlags};

    use super::{KEPT, ON_RECORD, WRITES_TREE, Writes, say_once};
    use crate::beneath::Folder;

    /// The most of a `.git`, `gitdir` or `commondir` file that is read.
    const MAX_READ: u64 = 64 * 1024;

    pub(super) fn of(named: &Path, args: &[&str]) -> Writes {
        let mut writes = Writes::default();
        let (Ok(cwd), Some((command, rest))) = (named.canonicalize(), crate::git::subcommand(args)) else { return writes };
        let linked = cwd != named;
        // There is no repository yet.
        if command == "init" {
            writes.folders.extend(tree(&cwd, linked));
            return writes;
        }
        let Some(Repository { top, common, at }) = repository(&cwd, linked) else { return writes };
        if let Some(top) = top.filter(|_| WRITES_TREE.contains(&command)) { writes.folders.extend(tree(&top, linked)); }
        if command == "worktree" && let Some((verb, rest)) = rest.split_first() {
            let named = arguments(rest);
            match (*verb, named.first()) {
                ("add", Some(path)) => add(&mut writes, &cwd.join(path)),
                ("remove", Some(path)) => remove(&mut writes, &cwd.join(path)),
                ("repair", _) => writes.files.extend(recorded(&common, &at)),
                _ => {}
            }
        }
        writes.folders.push(common.into());
        writes
    }

    /// The arguments after `git worktree <verb>` that aren't an option or its value.
    fn arguments<'a>(args: &[&'a str]) -> Vec<&'a str> {
        let (mut named, mut args) = (Vec::new(), args.iter());
        while let Some(arg) = args.next() {
            match *arg {
                "--" => named.extend(args.by_ref()),
                "-b" | "-B" | "--reason" => { args.next(); }
                option if option.starts_with('-') => {}
                path => named.push(path),
            }
        }
        named
    }

    /// `path`, a folder by its real path, unless what is kept from steps is in it. `linked` says that a link led to it.
    pub(super) fn tree(path: &Path, linked: bool) -> Option<OwnedFd> { open(path, linked).map(OwnedFd::from) }
    fn open(path: &Path, linked: bool) -> Option<Folder> {
        let home = std::env::var_os("HOME").map(PathBuf::from).and_then(|home| home.canonicalize().ok());
        let kept = KEPT.read().unwrap_or_else(PoisonError::into_inner);
        if home.iter().chain(&kept.always).chain(kept.through_a_link.iter().filter(|_| linked)).any(|place| place.starts_with(path)) {
            say_once(path, "git may not write in this folder: what steps can't reach is in it");
            return None;
        }
        match Folder::holding(path) {
            Ok(folder) => Some(folder),
            Err(error) => { tracing::warn!(path = %path.display(), %error, "git may not write in this folder"); None }
        }
    }

    /// The real path of the folder `path` is in, and its name there.
    fn placed(path: &Path) -> Option<(PathBuf, OsString)> { Some((path.parent()?.canonicalize().ok()?, path.file_name()?.to_os_string())) }

    fn add(writes: &mut Writes, path: &Path) {
        // The folders above a new worktree are made as git makes them, but through no link that comes in meanwhile.
        let Some(there) = path.ancestors().skip(1).find(|above| above.is_dir()) else { return };
        let (Ok(real), Some(missing)) = (there.canonicalize(), path.parent().and_then(|parent| parent.strip_prefix(there).ok())) else { return };
        let plain = missing.components().all(|part| matches!(part, std::path::Component::Normal(_)));
        if !missing.as_os_str().is_empty() && (!plain || crate::beneath::open_dir_beneath(&real, missing, true).is_err()) { return; }
        let Some((parent, name)) = placed(path) else { return };
        let Ok(above) = Folder::holding(&parent) else { return };
        // One that is there already is git's to accept or refuse.
        if above.make(&name, 0o777).is_ok() { writes.made = Some((above, name.clone())); }
        writes.folders.extend(tree(&parent.join(name), false));
    }

    fn remove(writes: &mut Writes, path: &Path) {
        let Some((parent, name)) = placed(path) else { return };
        let path = parent.join(&name);
        // Often it is gone already, and git only drops its record.
        if path.symlink_metadata().is_err() { return; }
        let Some(folder) = tree(&path, false) else { return };
        writes.folders.push(folder);
        writes.above.extend(Folder::holding(&parent).ok().map(OwnedFd::from));
    }

    /// The `.git` file of each worktree that `common`, which is at `at`, records. `worktree repair` writes them all, those
    /// it isn't given included. A step may have written the record, so it leads to no file but one that is such a file
    /// already, and to no folder.
    fn recorded(common: &Folder, at: &Path) -> Vec<OwnedFd> {
        let name = OsStr::new("worktrees");
        let Ok(all) = common.folder(name) else { return Vec::new() };
        all.names().unwrap_or_default().iter().filter_map(|entry| {
            let named = read(&all.folder(entry).ok()?, OsStr::new("gitdir"))?;
            let file = at.join(name).join(entry).join(OsStr::from_bytes(named.trim_ascii_end()));
            if file.file_name() != Some(OsStr::new(".git")) { return None; }
            let mut file = Folder::holding(&file.parent()?.canonicalize().ok()?).ok()?.file(OsStr::new(".git"), OFlags::RDONLY, 0).ok()?;
            let mut start = [0u8; 7];
            file.read_exact(&mut start).ok()?;
            (start == *b"gitdir:").then(|| file.into())
        }).collect()
    }

    /// The repository git finds from a folder.
    struct Repository {
        /// Its work tree, where there is one.
        top: Option<PathBuf>,
        common: Folder,
        /// Where `common` is.
        at: PathBuf,
    }

    /// The repository git finds from `cwd`, a real path, where its common folder is on record, or is a `.git` that records
    /// this tree as its own. `linked` is as for [`tree`].
    fn repository(cwd: &Path, linked: bool) -> Option<Repository> {
        let dot_git = OsStr::new(".git");
        let bare = |folder: &Path| ["objects", "refs"].iter().all(|name| folder.join(name).is_dir()) && folder.join("HEAD").symlink_metadata().is_ok();
        // As git looks: for a `.git` in each folder, then whether the folder is a repository itself.
        let (top, git_dir) = cwd.ancestors().find_map(|folder| {
            if folder.join(dot_git).symlink_metadata().is_ok() { return Some((Some(folder), folder.join(dot_git))); }
            bare(folder).then(|| (None, folder.to_path_buf()))
        })?;
        let found = match top {
            Some(top) => led_to(top),
            None => Ok(git_dir.clone()),
        }.and_then(|git_dir| {
            let at = match read(&Folder::holding(&git_dir)?, OsStr::new("commondir")) {
                Some(text) => git_dir.join(OsStr::from_bytes(text.trim_ascii_end())).canonicalize()?,
                None => git_dir.clone(),
            };
            Ok((git_dir, at))
        });
        let (git_dir, at) = match found {
            Ok(found) => found,
            Err(error) => {
                tracing::warn!(from = %cwd.display(), git_dir = %git_dir.display(), %error, "git may not write in this repository");
                return None;
            }
        };
        // The daemon named the repository's folder itself, as it does a bare one.
        if top.is_none() && at == git_dir && at == cwd { return Some(Repository { top: None, common: open(&at, linked)?, at }); }
        let named_so = at.components().any(|part| part.as_os_str() == dot_git);
        let common = if !named_so {
            let record = ON_RECORD.read().unwrap_or_else(PoisonError::into_inner).clone();
            if record.contains(&at) || record.iter().any(|path| path.canonicalize().is_ok_and(|real| real == at)) { Folder::holding(&at) }
            else { Err(std::io::Error::other("it is neither a .git nor on this runner's record")) }
        } else if let Some(top) = top {
            crate::git_exclude::proven(top, &git_dir, &at).map_err(|error| {
                let link = top.join(dot_git).is_symlink();
                if link { std::io::Error::other("its .git is a link to another folder's .git, so work from that folder") } else { error }
            })
        } else if at == git_dir { Folder::holding(&at) } else {
            Err(std::io::Error::other("it is another folder's"))
        };
        match common {
            Ok(common) => {
                for name in ["objects", "refs", "logs", "worktrees", "lfs"].map(OsStr::new) {
                    if common.kind(name).is_ok_and(|kind| kind == FileType::Symlink) {
                        say_once(&at.join(name), "this is a link in a repository, and the runner's git writes through none");
                    }
                }
                Some(Repository { top: top.map(Path::to_path_buf), common, at })
            }
            Err(error) => {
                tracing::warn!(from = %cwd.display(), repository = %at.display(), %error, "git may not write in this repository");
                None
            }
        }
    }

    /// The real path of the git folder that the `.git` in `top` is, links to, or names. Where it leads is a step's to
    /// choose, so this grants nothing: [`repository`] opens the path anew, through no link, once it is shown to be right.
    fn led_to(top: &Path) -> std::io::Result<PathBuf> {
        let (holder, name) = (Folder::holding(top)?, OsStr::new(".git"));
        match holder.kind(name)? {
            FileType::Directory => Ok(top.join(name)),
            FileType::Symlink => {
                let real = top.join(name).canonicalize()?;
                if real.is_dir() { Ok(real) } else { Err(std::io::Error::other("its .git is a link to something that isn't a folder")) }
            }
            _ => {
                let text = read(&holder, name).ok_or_else(|| std::io::Error::other("its .git can't be read"))?;
                let named = text.strip_prefix(b"gitdir:").ok_or_else(|| std::io::Error::other("its .git names no git folder"))?;
                top.join(OsStr::from_bytes(named.trim_ascii())).canonicalize()
            }
        }
    }

    fn read(folder: &Folder, name: &OsStr) -> Option<Vec<u8>> {
        let mut text = Vec::new();
        folder.file(name, OFlags::RDONLY, 0).ok()?.take(MAX_READ).read_to_end(&mut text).ok()?;
        Some(text)
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests;

#[cfg(all(test, target_os = "macos"))]
mod mac_tests {
    /// There is no limit here, and git writes as it would without this module.
    #[test]
    fn git_still_writes_where_there_is_no_limit() {
        let dir = tempfile::tempdir().unwrap();
        let mut git = std::process::Command::new("git");
        super::Writes::of(dir.path(), &["init"]).confine(&mut git).unwrap();
        assert!(git.args(["init", "-q"]).arg(dir.path().join("made")).status().unwrap().success());
        assert!(dir.path().join("made/.git").is_dir());
    }
}
