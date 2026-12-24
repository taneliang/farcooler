//! Removing a worktree so that stopping partway loses nothing (ov-2108).
//!
//! `git worktree remove` deletes the folder's files in directory order, `.git` among them, and only then forgets the
//! worktree. A big folder takes longer than [`super::GIT_TIMEOUT`], so git was killed in the middle: ov-1965's lost its
//! `.git` and kept 159 MB. Git refuses to remove a folder with no `.git`, and the runner had stopped listing it, so
//! nothing could try again.
//!
//! So the folder is first renamed beside itself, which happens whole or not at all. Git then has only its own record to
//! forget, which is quick, and if it won't, the folder goes back under its name. Deleting the renamed folder comes last,
//! with no deadline. One cut short keeps its name, and [`leftovers`] finds it for another try.

use std::os::unix::fs::MetadataExt;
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

/// Take `tree` out of git's list, leaving its branch, and return the folder still to delete: `None` when the folder
/// was already gone. On an error the tree is where it was. `force` is git's own `--force`; whoever calls without it
/// has looked at the files first, because by the time git is asked there are none at `tree` for it to check.
pub(crate) async fn take_out(repository: &Path, tree: &Path, force: bool) -> Result<Option<PathBuf>, String> {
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
    std::fs::rename(&tree, &moved).map_err(|error| format!("the folder could not be moved aside: {error}"))?;
    let Err(why) = forget(repository, &tree, force).await else { return Ok(Some(moved)) };
    // A git killed late may have finished. Only a tree it still lists, or may, goes back.
    if listed(repository, &tree).await == Some(false) && !points_at_a_record(&moved) {
        return Ok(Some(moved));
    }
    match put_back(&moved, &tree) {
        Ok(()) => Err(why),
        Err(error) => Err(format!("{why}; its files are in {}: {error}", moved.display())),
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

/// Git's record of the worktree in `folder`, from the `.git` file in it.
fn record(folder: &Path) -> Option<PathBuf> {
    let pointer = std::fs::read_to_string(folder.join(".git")).ok()?;
    Some(folder.join(pointer.trim_end().strip_prefix("gitdir: ")?))
}

fn points_at_a_record(folder: &Path) -> bool {
    record(folder).is_some_and(|record| record.exists())
}

/// Whether git's `record` is of the worktree that was at `tree`: it names its folder, from the root or from itself.
fn belongs_to(record: &Path, tree: &Path) -> bool {
    let Ok(pointer) = std::fs::read_to_string(record.join("gitdir")) else { return false };
    let named = record.join(pointer.trim_end());
    let Some(folder) = named.parent().filter(|folder| folder.file_name() == tree.file_name()) else { return false };
    let parent = |path: &Path| path.parent().and_then(|parent| parent.canonicalize().ok());
    parent(folder).is_some_and(|there| parent(tree) == Some(there))
}

/// `rename` replaces an empty folder, so a name taken meanwhile is left alone.
fn put_back(moved: &Path, tree: &Path) -> std::io::Result<()> {
    if tree.symlink_metadata().is_ok() {
        return Err(std::io::Error::other("something else is at its path now"));
    }
    std::fs::rename(moved, tree)
}

/// Every folder in `parent` that `take_out` renamed and nothing has finished deleting.
pub(crate) fn leftovers(parent: &Path) -> std::io::Result<Vec<PathBuf>> {
    let user = rustix::process::geteuid().as_raw();
    let mut found = Vec::new();
    for entry in std::fs::read_dir(parent)? {
        let path = entry?.path();
        if original(&path).is_some() && path.symlink_metadata().is_ok_and(|meta| meta.is_dir() && meta.uid() == user) {
            found.push(path);
        }
    }
    found.sort();
    Ok(found)
}

/// Finish a removal that stopped. One that stopped before git forgot the worktree still has git's record: git is asked
/// again, and if it refuses, the folder goes back under its own name and `Err` says why.
pub(crate) async fn finish(moved: &Path) -> Result<(), String> {
    let tree = original(moved).ok_or("not a folder a removal left")?;
    if let Some(record) = record(moved).filter(|record| record.exists()) {
        if tree.symlink_metadata().is_err() && belongs_to(&record, &tree) {
            let repository = record.parent().and_then(Path::parent).ok_or("git's record has no repository")?;
            if let Err(why) = forget(repository, &tree, false).await {
                return Err(match put_back(moved, &tree) {
                    Ok(()) => format!("{why}; the worktree is back at its path"),
                    Err(error) => format!("{why}; its files are in {}: {error}", moved.display()),
                });
            }
        }
    }
    delete(moved.to_path_buf()).await
}

/// Delete a folder `take_out` returned. It may take minutes, and goes on if the caller gives up.
pub(crate) async fn delete(moved: PathBuf) -> Result<(), String> {
    if original(&moved).is_none() { return Err("not a folder a removal left".into()); }
    tokio::task::spawn_blocking(move || match std::fs::remove_dir_all(&moved) {
        // Another try may be deleting it too.
        Err(_) if moved.symlink_metadata().is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) => Ok(()),
        done => done.map_err(|error| format!("{} is only partly deleted: {error}", moved.display())),
    }).await.map_err(|error| error.to_string())?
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

    #[tokio::test]
    async fn a_removed_tree_is_off_gits_list_before_its_files_go_and_its_branch_stays() {
        let (_dir, repo, tree) = repository().await;
        let moved = take_out(&repo, &tree, false).await.unwrap().unwrap();
        assert!(!tree.exists() && !is_listed(&repo, &tree).await);
        assert!(moved.join("node_modules/a").exists());
        assert_eq!(leftovers(tree.parent().unwrap()).unwrap(), std::slice::from_ref(&moved));
        delete(moved.clone()).await.unwrap();
        assert!(!moved.exists() && has_branch(&repo).await);
    }

    #[tokio::test]
    async fn a_tree_git_wont_forget_goes_back_whole() {
        let (_dir, repo, tree) = repository().await;
        assert!(git(&repo, &["worktree", "lock", tree.to_str().unwrap()]).await.unwrap().ok);
        let why = take_out(&repo, &tree, true).await.unwrap_err();
        assert!(why.contains("lock"), "{why}");
        assert!(tree.join("node_modules/a").exists() && is_listed(&repo, &tree).await);
        assert!(leftovers(tree.parent().unwrap()).unwrap().is_empty());
    }

    /// The state ov-1965's was left in, while git still lists it: a removal can be asked for again.
    #[tokio::test]
    async fn a_tree_that_lost_its_git_file_can_still_be_removed() {
        let (_dir, repo, tree) = repository().await;
        std::fs::remove_file(tree.join(".git")).unwrap();
        let old = git(&repo, &["worktree", "remove", "--force", tree.to_str().unwrap()]).await.unwrap();
        assert!(!old.ok, "git alone refuses it");
        delete(take_out(&repo, &tree, true).await.unwrap().unwrap()).await.unwrap();
        assert!(!tree.exists() && !is_listed(&repo, &tree).await);
    }

    #[tokio::test]
    async fn a_removal_stopped_at_any_point_is_finished_later() {
        // Stopped before git forgot it.
        let (_dir, repo, tree) = repository().await;
        let moved = aside(&tree).unwrap();
        std::fs::rename(&tree, &moved).unwrap();
        finish(&moved).await.unwrap();
        assert!(!moved.exists() && !is_listed(&repo, &tree).await && has_branch(&repo).await);
        // Stopped while deleting, with `.git` already gone, and a new worktree since made at the path.
        let (_dir, repo, tree) = repository().await;
        let moved = take_out(&repo, &tree, false).await.unwrap().unwrap();
        std::fs::remove_file(moved.join(".git")).unwrap();
        assert!(git(&repo, &["worktree", "add", tree.to_str().unwrap(), "work"]).await.unwrap().ok);
        finish(&moved).await.unwrap();
        assert!(!moved.exists() && tree.join(".git").exists() && is_listed(&repo, &tree).await);
    }

    #[tokio::test]
    async fn a_stopped_removal_git_now_refuses_puts_the_tree_back() {
        let (_dir, repo, tree) = repository().await;
        assert!(git(&repo, &["worktree", "lock", tree.to_str().unwrap()]).await.unwrap().ok);
        let moved = aside(&tree).unwrap();
        std::fs::rename(&tree, &moved).unwrap();
        assert!(finish(&moved).await.unwrap_err().contains("back at its path"));
        assert!(tree.join("node_modules/a").exists() && !moved.exists());
    }

    #[tokio::test]
    async fn only_a_folder_a_removal_renamed_is_a_leftover() {
        let dir = tempfile::tempdir().unwrap();
        let id = "0".repeat(32);
        for name in ["tree".into(), PREFIX.to_string(), format!("{PREFIX}{id}"), format!("{PREFIX}{id}-"),
            format!("{PREFIX}notes-tree"), format!("x{PREFIX}{id}-tree")] {
            std::fs::create_dir(dir.path().join(name)).unwrap();
        }
        std::os::unix::fs::symlink(dir.path().join("tree"), dir.path().join(format!("{PREFIX}{id}-link"))).unwrap();
        assert!(leftovers(dir.path()).unwrap().is_empty());
        assert!(delete(dir.path().join("tree")).await.is_err() && dir.path().join("tree").exists());
    }
}
