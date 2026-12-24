//! Removing a worktree so that stopping partway loses nothing (ov-2108).
//!
//! `git worktree remove` deletes the folder's files in directory order, `.git` among them, and only then forgets the
//! worktree. A big folder takes longer than [`super::GIT_TIMEOUT`], so git was killed in the middle: ov-1965's lost its
//! `.git` and kept 159 MB. Git refuses to remove a folder with no `.git`, and the runner had stopped listing it, so
//! nothing could try again.
//!
//! So the folder is first renamed beside itself, which happens whole or not at all. Git then has only its own record to
//! forget, which is quick, and if it won't, the folder goes back under its name. Deleting the renamed folder comes last,
//! with no deadline.
//!
//! A worktree can be anywhere on the disk, so before the rename a note of it is written among the runner's own files
//! ([`notes_dir`]) and stays until the last file is deleted. One cut short, or that fails, is found by its note
//! ([`leftovers`]) for another try.

use std::path::{Path, PathBuf};
use std::time::Duration;

use uuid::Uuid;

const PREFIX: &str = ".farcooler-removing-";
/// Git only deletes its own small record here, but a busy disk can hold even that up.
const FORGET_TIMEOUT: Duration = Duration::from_secs(60);

fn aside(tree: &Path) -> Option<PathBuf> {
    let leaf = tree.file_name()?.to_str()?;
    Some(tree.with_file_name(format!("{PREFIX}{}-{leaf}", Uuid::now_v7().simple())))
}

/// The path a folder made by `aside` had, or `None` for any other name.
fn original(aside: &Path) -> Option<PathBuf> {
    let rest = aside.file_name()?.to_str()?.strip_prefix(PREFIX)?;
    let (id, leaf) = rest.split_at_checked(32)?;
    let leaf = leaf.strip_prefix('-').filter(|leaf| !leaf.is_empty())?;
    id.bytes().all(|b| b.is_ascii_hexdigit()).then(|| aside.with_file_name(leaf))
}

/// Where a runner whose files are in `root` notes the removals it hasn't finished.
pub(crate) fn notes_dir(root: &Path) -> PathBuf { root.join("removing") }

/// A removal that isn't finished, as its note says it.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Left {
    /// Whose lock guards it.
    pub(crate) repository_id: Uuid,
    /// Where git is asked about it.
    repository: PathBuf,
    tree: PathBuf,
    /// Where the folder is until it is deleted.
    pub(crate) moved: PathBuf,
    #[serde(skip)]
    note: PathBuf,
}

impl Left {
    /// Write the note, on the disk for good before anything is renamed.
    async fn write_note(&self) -> Result<(), String> {
        let left = self.clone();
        tokio::task::spawn_blocking(move || {
            let dir = left.note.parent().ok_or_else(|| std::io::Error::other("it has no folder"))?;
            std::fs::create_dir_all(dir)?;
            let half = left.note.with_extension("half");
            let mut file = std::fs::File::create(&half)?;
            std::io::Write::write_all(&mut file, &serde_json::to_vec(&left)?)?;
            file.sync_all()?;
            std::fs::rename(&half, &left.note)?;
            std::fs::File::open(dir)?.sync_all()
        }).await.map_err(|error| error.to_string())?.map_err(|error| format!("the removal could not be noted: {error}"))
    }

    /// One that stays is read again, and finds nothing left to do.
    fn drop_note(&self) { let _ = std::fs::remove_file(&self.note); }
}

/// Take `tree` out of git's list, leaving its branch, and return what is still to delete: `None` when the folder
/// was already gone. On an error the tree is where it was. `force` is git's own `--force`; whoever calls without it
/// has looked at the files first, because by the time git is asked there are none at `tree` for it to check.
///
/// The caller holds the lock of `repository_id`, and `notes` is the runner's [`notes_dir`].
pub(crate) async fn take_out(notes: &Path, repository_id: Uuid, repository: &Path, tree: &Path, force: bool)
    -> Result<Option<Left>, String> {
    let there = match tree.symlink_metadata() {
        Ok(_) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.to_string()),
    };
    if !there {
        return forget(repository, tree, force).await.map(|()| None);
    }
    let tree = tree.canonicalize().map_err(|error| error.to_string())?;
    let moved = aside(&tree).ok_or("the folder has no usable name")?;
    let note = notes.join(format!("{}.json", Uuid::now_v7().simple()));
    let left = Left { repository_id, repository: repository.to_path_buf(), tree, moved, note };
    left.write_note().await?;
    if let Err(error) = std::fs::rename(&left.tree, &left.moved) {
        left.drop_note();
        return Err(format!("the folder could not be moved aside: {error}"));
    }
    forget_or_put_back(&left, force).await.map(|()| Some(left))
}

/// Have git forget a worktree whose folder is moved aside. If it won't, the folder goes back and `Err` says why.
async fn forget_or_put_back(left: &Left, force: bool) -> Result<(), String> {
    let Err(why) = forget(&left.repository, &left.tree, force).await else { return Ok(()) };
    // A git killed late may have finished. Only a tree it still lists, or may, goes back.
    if listed(&left.repository, &left.tree).await == Some(false) && !points_at_a_record(&left.moved) { return Ok(()); }
    match put_back(&left.moved, &left.tree) {
        Ok(()) => {
            left.drop_note();
            Err(why)
        }
        Err(error) => Err(format!("{why}; its files are in {}: {error}", left.moved.display())),
    }
}

async fn forget(repository: &Path, tree: &Path, force: bool) -> Result<(), String> {
    let path = tree.to_string_lossy();
    let mut args = vec!["worktree", "remove"];
    if force { args.push("--force"); }
    args.extend(["--", &*path]);
    match super::git_with(repository, &args, &[], FORGET_TIMEOUT).await {
        Ok(output) if output.ok => Ok(()),
        Ok(output) => Err(format!("git refused: {}", output.stderr.trim())),
        Err(error) => Err(format!("git did not finish: {error}")),
    }
}

/// Whether git still lists `tree`; `None` when it can't say.
async fn listed(repository: &Path, tree: &Path) -> Option<bool> {
    let trees = super::list_worktrees(repository).await.ok()?;
    Some(trees.iter().any(|listed| Path::new(&listed.path) == tree))
}

/// Whether the `.git` file in `folder` names a record git still has.
fn points_at_a_record(folder: &Path) -> bool {
    std::fs::read_to_string(folder.join(".git")).ok()
        .and_then(|pointer| Some(folder.join(pointer.trim_end().strip_prefix("gitdir: ")?)))
        .is_some_and(|record| record.exists())
}

/// `rename` replaces an empty folder, so a name taken meanwhile is left alone.
fn put_back(moved: &Path, tree: &Path) -> std::io::Result<()> {
    if tree.symlink_metadata().is_ok() {
        return Err(std::io::Error::other("something else is at its path now"));
    }
    std::fs::rename(moved, tree)
}

/// Every removal noted in `notes` and not finished, the oldest first. One may be under way: [`settle`] tells.
pub(crate) fn leftovers(notes: &Path) -> std::io::Result<Vec<Left>> {
    let entries = match std::fs::read_dir(notes) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let mut found = Vec::new();
    for entry in entries {
        let note = entry?.path();
        if note.extension().is_none_or(|kind| kind != "json") { continue; }
        let read = std::fs::read(&note).and_then(|text| Ok(serde_json::from_slice::<Left>(&text)?));
        match read {
            Ok(left) if original(&left.moved).as_ref() == Some(&left.tree) => found.push(Left { note, ..left }),
            Ok(_) => tracing::warn!(note = %note.display(), "a removal's note names a folder no removal made"),
            // Finished since the folder was read.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => tracing::warn!(note = %note.display(), %error, "a removal's note could not be read"),
        }
    }
    found.sort_by(|a, b| a.note.cmp(&b.note));
    Ok(found)
}

/// Bring a removal that stopped to where only [`delete`] is left, and say whether it is: `false` when there is nothing
/// to delete. One that stopped before git forgot the worktree has git asked again, and if git refuses, the folder goes
/// back under its own name and `Err` says why.
///
/// The caller holds the lock of `left.repository_id`, so no other removal is between its rename and git's answer.
pub(crate) async fn settle(left: &Left) -> Result<bool, String> {
    // Finished, or put back, while the lock was waited for.
    if !left.note.exists() { return Ok(false); }
    match left.moved.symlink_metadata() {
        Ok(_) => {}
        // It stopped before the rename, or after the last file. A missing parent may be a disk that isn't there now.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && left.moved.parent().is_some_and(Path::exists) => {
            left.drop_note();
            return Ok(false);
        }
        Err(error) => return Err(format!("{} can't be reached: {error}", left.moved.display())),
    }
    // A worktree made at the path since is not this one, and a repository that is gone has nothing to forget.
    if left.tree.symlink_metadata().is_err() && left.repository.exists() {
        match listed(&left.repository, &left.tree).await {
            Some(true) => forget_or_put_back(left, false).await.map_err(|why| format!("{why}; git still lists it"))?,
            Some(false) => {}
            None => return Err("git could not list its worktrees".into()),
        }
    }
    Ok(true)
}

/// Delete what `take_out` returned, once git has forgotten it. It may take minutes, and goes on if the caller gives up.
/// On an error the note stays, for another try.
pub(crate) async fn delete(left: Left) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        match std::fs::remove_dir_all(&left.moved) {
            Ok(()) => {}
            // Another try may be deleting it too.
            Err(_) if left.moved.symlink_metadata().is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) => {}
            Err(error) => return Err(format!("{} is only partly deleted: {error}", left.moved.display())),
        }
        left.drop_note();
        Ok(())
    }).await.map_err(|error| error.to_string())?
}

/// The first folder under `tree` that has something in it this user may not delete, so deleting would stop partway.
pub(crate) fn undeletable(tree: &Path) -> std::io::Result<Option<PathBuf>> {
    use rustix::fs::{Access, access};
    use std::io::ErrorKind::{NotFound, PermissionDenied};
    let entries = match std::fs::read_dir(tree) {
        Err(error) if error.kind() == PermissionDenied => return Ok(Some(tree.to_path_buf())),
        // Whatever runs there may be deleting too.
        Err(error) if error.kind() == NotFound => return Ok(None),
        entries => entries?,
    };
    let mut allowed = false;
    for entry in entries {
        if !allowed && access(tree, Access::WRITE_OK | Access::EXEC_OK).is_err() { return Ok(Some(tree.to_path_buf())); }
        allowed = true;
        let entry = entry?;
        let folder = match entry.file_type() {
            Err(error) if error.kind() == NotFound => continue,
            kind => kind?.is_dir(),
        };
        if folder && let Some(found) = undeletable(&entry.path())? { return Ok(Some(found)); }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::{create_worktree_with, git, list_worktrees};

    async fn repository() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let repo = root.join("repo");
        std::fs::create_dir(&repo).unwrap();
        for args in [&["init", "-q", "-b", "main"][..], &["-c", "user.name=T", "-c", "user.email=t@localhost",
            "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"]] {
            assert!(git(&repo, args).await.unwrap().ok);
        }
        let base = git(&repo, &["rev-parse", "HEAD"]).await.unwrap().stdout.trim().to_string();
        let tree = root.join("tree");
        create_worktree_with(&repo, "work", &base, &tree, true).await.unwrap();
        std::fs::create_dir(tree.join("node_modules")).unwrap();
        std::fs::write(tree.join("node_modules/a"), "a").unwrap();
        (dir, repo, tree)
    }
    async fn is_listed(repo: &Path, tree: &Path) -> bool {
        list_worktrees(repo).await.unwrap().iter().any(|w| Path::new(&w.path) == tree)
    }
    async fn has_branch(repo: &Path) -> bool {
        git(repo, &["rev-parse", "--verify", "refs/heads/work"]).await.unwrap().ok
    }

    fn notes(repo: &Path) -> PathBuf { notes_dir(repo.parent().unwrap()) }
    async fn take(repo: &Path, tree: &Path) -> Result<Option<Left>, String> {
        take_out(&notes(repo), Uuid::nil(), repo, tree, true).await
    }
    fn only_leftover(repo: &Path) -> Left {
        let mut found = leftovers(&notes(repo)).unwrap();
        assert_eq!(found.len(), 1);
        found.remove(0)
    }
    /// A removal that stopped right after the rename.
    async fn stopped_before_git(repo: &Path, tree: &Path) -> Left {
        let left = Left { repository_id: Uuid::nil(), repository: repo.into(), tree: tree.into(), moved: aside(tree).unwrap(),
            note: notes(repo).join("1.json") };
        left.write_note().await.unwrap();
        std::fs::rename(tree, &left.moved).unwrap();
        assert_eq!(only_leftover(repo), left);
        left
    }

    #[tokio::test]
    async fn a_removed_tree_is_off_gits_list_before_its_files_go_and_its_branch_stays() {
        let (_dir, repo, tree) = repository().await;
        let left = take(&repo, &tree).await.unwrap().unwrap();
        assert!(!tree.exists() && !is_listed(&repo, &tree).await);
        assert!(left.moved.join("node_modules/a").exists());
        assert_eq!(only_leftover(&repo), left);
        delete(left.clone()).await.unwrap();
        assert!(!left.moved.exists() && has_branch(&repo).await);
        assert!(leftovers(&notes(&repo)).unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_tree_git_wont_forget_goes_back_whole() {
        let (_dir, repo, tree) = repository().await;
        assert!(git(&repo, &["worktree", "lock", tree.to_str().unwrap()]).await.unwrap().ok);
        let why = take(&repo, &tree).await.unwrap_err();
        assert!(why.contains("lock"), "{why}");
        assert!(tree.join("node_modules/a").exists() && is_listed(&repo, &tree).await);
        assert!(leftovers(&notes(&repo)).unwrap().is_empty());
    }

    /// The state ov-1965's was left in, while git still lists it: a removal can be asked for again.
    #[tokio::test]
    async fn a_tree_that_lost_its_git_file_can_still_be_removed() {
        let (_dir, repo, tree) = repository().await;
        std::fs::remove_file(tree.join(".git")).unwrap();
        let old = git(&repo, &["worktree", "remove", "--force", tree.to_str().unwrap()]).await.unwrap();
        assert!(!old.ok, "git alone refuses it");
        delete(take(&repo, &tree).await.unwrap().unwrap()).await.unwrap();
        assert!(!tree.exists() && !is_listed(&repo, &tree).await);
    }

    #[tokio::test]
    async fn a_removal_stopped_at_any_point_is_finished_later() {
        // Noted, and not yet renamed: nothing happened to the tree.
        let (_dir, repo, tree) = repository().await;
        let left = stopped_before_git(&repo, &tree).await;
        std::fs::rename(&left.moved, &tree).unwrap();
        assert!(!settle(&left).await.unwrap());
        assert!(tree.join("node_modules/a").exists() && leftovers(&notes(&repo)).unwrap().is_empty());
        // Stopped before git forgot it, with and without its `.git`.
        for lost in [false, true] {
            let (_dir, repo, tree) = repository().await;
            let left = stopped_before_git(&repo, &tree).await;
            if lost { std::fs::remove_file(left.moved.join(".git")).unwrap(); }
            assert!(settle(&left).await.unwrap());
            delete(left.clone()).await.unwrap();
            assert!(!left.moved.exists() && !is_listed(&repo, &tree).await && has_branch(&repo).await);
        }
        // Stopped while deleting, and a new worktree since made at the path.
        let (_dir, repo, tree) = repository().await;
        let left = take(&repo, &tree).await.unwrap().unwrap();
        std::fs::remove_file(left.moved.join(".git")).unwrap();
        assert!(git(&repo, &["worktree", "add", tree.to_str().unwrap(), "work"]).await.unwrap().ok);
        assert!(settle(&left).await.unwrap());
        delete(left.clone()).await.unwrap();
        assert!(!left.moved.exists() && tree.join(".git").exists() && is_listed(&repo, &tree).await);
        assert!(!settle(&left).await.unwrap(), "finished, for whoever listed it before");
    }

    #[tokio::test]
    async fn a_stopped_removal_git_now_refuses_puts_the_tree_back() {
        let (_dir, repo, tree) = repository().await;
        assert!(git(&repo, &["worktree", "lock", tree.to_str().unwrap()]).await.unwrap().ok);
        let left = stopped_before_git(&repo, &tree).await;
        assert!(settle(&left).await.unwrap_err().contains("lock"));
        assert!(tree.join("node_modules/a").exists() && !left.moved.exists());
        assert!(leftovers(&notes(&repo)).unwrap().is_empty());
    }

    /// Git's own refusal is no reason to put back a folder it no longer lists: nothing would ever remove it.
    #[tokio::test]
    async fn a_folder_git_already_forgot_is_never_put_back() {
        let (_dir, repo, tree) = repository().await;
        let left = take(&repo, &tree).await.unwrap().unwrap();
        assert!(forget(&repo, &tree, false).await.is_err(), "git has nothing left to remove");
        forget_or_put_back(&left, false).await.unwrap();
        assert!(!tree.exists() && left.moved.exists());
        assert_eq!(only_leftover(&repo), left);
    }

    #[tokio::test]
    async fn a_note_that_names_any_other_folder_is_not_followed() {
        let (_dir, repo, tree) = repository().await;
        let id = "0".repeat(32);
        for (at, name) in ["tree".into(), PREFIX.to_string(), format!("{PREFIX}{id}"), format!("{PREFIX}{id}-"),
            format!("{PREFIX}notes-tree"), format!("x{PREFIX}{id}-tree"), format!("{PREFIX}{id}-other")].into_iter().enumerate() {
            let left = Left { repository_id: Uuid::nil(), repository: repo.clone(), tree: tree.clone(),
                moved: tree.with_file_name(name), note: notes(&repo).join(format!("{at}.json")) };
            left.write_note().await.unwrap();
        }
        std::fs::write(notes(&repo).join("8.json"), "{").unwrap();
        assert!(leftovers(&notes(&repo)).unwrap().is_empty());
    }

    #[test]
    fn only_a_folder_with_something_that_cant_be_deleted_is_undeletable() {
        use std::os::unix::fs::PermissionsExt;
        if rustix::process::geteuid().is_root() { return; }
        let dir = tempfile::tempdir().unwrap();
        let held = dir.path().join("a/held");
        std::fs::create_dir_all(&held).unwrap();
        let mode = |mode| std::fs::set_permissions(&held, std::fs::Permissions::from_mode(mode)).unwrap();
        mode(0o500);
        assert_eq!(undeletable(dir.path()).unwrap(), None, "an empty one goes");
        mode(0o700);
        std::fs::write(held.join("file"), "x").unwrap();
        assert_eq!(undeletable(dir.path()).unwrap(), None);
        for refused in [0o500, 0o300] {
            mode(refused);
            assert_eq!(undeletable(dir.path()).unwrap().as_ref(), Some(&held));
        }
        mode(0o700);
    }
}
