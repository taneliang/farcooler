//! A done ticket's worktree goes a day later, by itself (ov-2108).
//!
//! `build_cleanup` frees a run's build output as it ends and keeps the worktree. By Dec 23, 247 finished tickets still
//! had theirs, 146 GB, mostly `node_modules`, and a build waited for disk space.
//!
//! Only a worktree the engine's own record says it made is looked at. The record names a path, and a person may have
//! made another worktree there since, so the checkout must also have the mark that only provisioning writes
//! ([`crate::git::mark_provisioned`]). One made before there was a mark can't be told from a person's, so it is kept.
//!
//! It goes when every ticket that used it ended at
//! least a day ago, everything in it is committed or can be made again, and nothing runs in it. Its branch stays.
//! Otherwise it is kept whole and the log says why, once per reason. Nothing here is forced, and nobody is asked.
use super::build_cleanup::{CLEANUP_MAINTENANCE_INTERVAL, CLEANUP_RETRY_INTERVAL, build_folders};
use super::fold_trees::{landing_tree_bytes, swiftpm};
use super::*;
use crate::git::worktree_removal;
use farcooler_workflow::cleanup::DEFAULT_BUILD_FOLDERS;
use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};
use std::sync::{Arc, Mutex};
use tokio::time::Instant;

/// How long a ticket stays done before its worktree goes.
const KEPT_FOR_MS: i64 = 24 * 60 * 60 * 1000;
/// Looking at a tree can take seconds. A round stops starting on more after this, so build cleanup isn't held up.
const ROUND: Duration = Duration::from_secs(60);
/// How long to wait for a worktree being made in the same repository.
const REPOSITORY_WAIT: Duration = Duration::from_secs(30);

/// Folders that tools make and make again, which git is told to ignore.
const MADE_AGAIN: &[&str] = &["node_modules", "target", "dist", "build", ".build", "DerivedData", ".gradle", ".kotlin",
    ".expo", ".next", ".turbo", ".wrangler", ".fc-web", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"];

#[derive(Clone, Default)]
pub(in crate::workflow_runtime) struct FinishedTrees(Arc<Mutex<Looked>>);

#[derive(Default)]
struct Looked {
    next: Option<Instant>,
    kept: BTreeMap<PathBuf, (String, Instant)>,
}

/// A worktree whose tickets all ended a day ago or more.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Finished {
    path: PathBuf,
    workspace: String,
    /// The tickets whose runs used it.
    items: BTreeSet<String>,
    /// The branches those runs had there.
    branches: BTreeSet<String>,
    named: bool,
}

type Kept<T> = std::result::Result<T, String>;

/// Where this runner notes the removals it hasn't finished: beside `worktrees/`, where the Service does too.
fn removal_notes(host: &WorktreeHost) -> Option<PathBuf> { host.dir.parent().map(worktree_removal::notes_dir) }

fn unread(error: impl std::fmt::Display) -> String { format!("it could not be checked: {error}") }

impl Exec {
    /// Remove the worktrees that are due, if it is time to look. Returns when to look next.
    pub(in crate::workflow_runtime) async fn sweep_finished_trees(&self, now_ms: i64) -> Option<Instant> {
        if !self.service_mode || self.host.is_none() { return None; }
        let started = self.clock.now();
        if let Some(next) = self.finished_trees.0.lock().unwrap().next.filter(|next| *next > started) { return Some(next); }
        self.finish_removals().await;
        let more = match self.finished_trees(now_ms).await {
            Ok(trees) => self.remove_finished_trees(trees, now_ms, started).await,
            Err(error) => {
                tracing::warn!(%error, "could not list finished tickets' worktrees");
                false
            }
        };
        let next = self.due_in(if more { CLEANUP_RETRY_INTERVAL } else { CLEANUP_MAINTENANCE_INTERVAL });
        self.finished_trees.0.lock().unwrap().next = Some(next);
        Some(next)
    }

    /// Whether some were left for the next round.
    async fn remove_finished_trees(&self, trees: Vec<Finished>, now_ms: i64, started: Instant) -> bool {
        self.finished_trees.0.lock().unwrap().kept.retain(|path, _| trees.iter().any(|tree| tree.path == *path));
        for tree in trees {
            let at = self.clock.now();
            // One kept in an earlier round of this sweep. Half the interval, as rounds don't start on the dot.
            if self.finished_trees.0.lock().unwrap().kept.get(&tree.path)
                .is_some_and(|(_, looked)| at < *looked + CLEANUP_MAINTENANCE_INTERVAL / 2) { continue; }
            if at >= started + ROUND { return true; }
            let tickets = tree.items.iter().cloned().collect::<Vec<_>>().join(", ");
            match self.remove_finished_tree(&tree, now_ms).await {
                Ok((left, bytes)) => {
                    tracing::info!(path = %tree.path.display(), %tickets, bytes, "removed a finished ticket's worktree; its branch stays");
                    if let Err(why) = worktree_removal::delete(left).await {
                        tracing::warn!(%tickets, %why, "a removed worktree's files are not all deleted; trying again within the hour");
                    }
                }
                Err(why) => {
                    let said = self.finished_trees.0.lock().unwrap().kept
                        .insert(tree.path.clone(), (why.clone(), self.clock.now())).is_some_and(|(before, _)| before == why);
                    if !said { tracing::info!(path = %tree.path.display(), %tickets, %why, "kept a finished ticket's worktree"); }
                }
            }
        }
        false
    }

    /// Finish the removals that a restart or an error cut short, the engine's and people's, wherever the worktree was.
    async fn finish_removals(&self) {
        let Some((host, notes)) = self.host.as_ref().and_then(|host| Some((host, removal_notes(host)?))) else { return };
        let found = match tokio::task::spawn_blocking(move || worktree_removal::leftovers(&notes)).await {
            Ok(Ok(found)) => found,
            Ok(Err(error)) => return tracing::warn!(%error, "could not list the removals that are not finished"),
            Err(_) => return,
        };
        for left in found {
            let path = left.moved.clone();
            // A removal under way holds this until git has forgotten the worktree. Deleting needs no lock.
            let settled = match tokio::time::timeout(REPOSITORY_WAIT, host.lock(left.repository_id).lock_owned()).await {
                Ok(_repository) => worktree_removal::settle(&left).await,
                Err(_) => Err("its repository is busy".into()),
            };
            let done = match settled {
                Ok(true) => worktree_removal::delete(left).await,
                Ok(false) => continue,
                Err(why) => Err(why),
            };
            match done {
                Ok(()) => tracing::info!(path = %path.display(), "finished removing a worktree"),
                Err(why) => tracing::warn!(path = %path.display(), %why, "could not finish removing a worktree"),
            }
        }
    }

    /// The worktrees the engine made that every ticket is done with, those still on disk.
    async fn finished_trees(&self, now_ms: i64) -> Result<Vec<Finished>> {
        let exec = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut paths: BTreeMap<PathBuf, Vec<_>> = BTreeMap::new();
            for run in exec.store.workflow_provisioned_trees()? {
                let path = run.tree.as_ref().map_or_else(|| exec.item_tree_for(&run.workspace, &run.item, run.restart.as_deref()),
                    |tree| PathBuf::from(&tree.path));
                paths.entry(path).or_default().push(run);
            }
            Ok(paths.into_iter().filter_map(|(path, runs)| {
                let ended = runs.iter().all(|run| run.status.as_ref().is_some_and(|(status, since)|
                    matches!(status.as_str(), "done" | "cancelled") && since.saturating_add(KEPT_FOR_MS) <= now_ms));
                let done = runs.iter().any(|run| run.status.as_ref().is_some_and(|(status, _)| status == "done"));
                // A run that carried on in a worktree already there didn't make it.
                let made = runs.iter().find(|run| run.settled && !run.tree.as_ref().is_some_and(|tree| tree.adopted));
                let workspace = made.filter(|_| ended && done)?.workspace.clone();
                if path.symlink_metadata().is_err() { return None; }
                Some(Finished { path, workspace, named: runs.iter().any(|run| run.tree.is_some()),
                    items: runs.iter().map(|run| run.item.clone()).collect(),
                    branches: runs.iter().filter_map(|run| Some(run.tree.as_ref()?.branch.clone())).collect() })
            }).collect())
        }).await.map_err(|_| Error::Refused("finished worktree lookup failed"))?
    }

    /// Look, then look again once nothing else can take the tree, then take it out of git's list. Returns what is
    /// left to delete, and its size.
    async fn remove_finished_tree(&self, tree: &Finished, now_ms: i64) -> Kept<(worktree_removal::Left, u64)> {
        let _tree = self.tree_lock(&tree.path).try_write_owned().map_err(|_| "a run is using it")?;
        let host = self.host.as_ref().ok_or("this runner has no worktrees of its own")?;
        let board = Uuid::parse_str(&tree.workspace).map_err(unread)?;
        let repository = self.store.get_workspace(board).map_err(unread)?.repository_id;
        let git_dir = PathBuf::from(self.store.get_repository(repository).map_err(unread)?.canonical_git_dir);
        let identity = |path: &Path| path.symlink_metadata().map(|meta| (meta.dev(), meta.ino())).map_err(unread);

        let before = identity(&tree.path)?;
        self.look(tree, repository, &git_dir, &host.install_id).await?;
        let path = tree.path.clone();
        let (bytes, nested) = tokio::task::spawn_blocking(move || inventory(&path)).await.map_err(unread)??;
        swiftpm::check_nested_repositories(&nested).await?;
        // Every folder is read, so it comes last of what can be slow, and before the repository is held.
        self.check_open_files(&tree.path).await?;

        let _repository = tokio::time::timeout(REPOSITORY_WAIT, host.lock(repository).lock_owned()).await
            .map_err(|_| "its repository is busy")?;
        // The ticket may have been reopened, or somebody may have started work there, while it was looked at.
        if !self.finished_trees(now_ms).await.map_err(unread)?.contains(tree) { return Err("its ticket was reopened".into()); }
        self.look(tree, repository, &git_dir, &host.install_id).await?;
        if identity(&tree.path)? != before { return Err("it changed while it was looked at".into()); }
        let notes = removal_notes(host).ok_or("the runner has nowhere to note its removal")?;
        match worktree_removal::take_out(&notes, repository, &git_dir, &tree.path, false).await? {
            Some(left) => Ok((left, bytes)),
            None => Err("its folder is gone".into()),
        }
    }

    /// Everything about the tree that is quick to ask.
    async fn look(&self, tree: &Finished, repository: Uuid, git_dir: &Path, install_id: &str) -> Kept<()> {
        let path = &tree.path;
        if !path.symlink_metadata().is_ok_and(|meta| meta.is_dir()) { return Err("it is not a folder".into()); }
        match path.join(".git").symlink_metadata() {
            Ok(meta) if meta.is_file() => {}
            Ok(_) => return Err("it is a repository of its own".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound =>
                return Err("its .git is gone, as an earlier removal that git was stopped in leaves it, so what is left can't be checked".into()),
            Err(error) => return Err(unread(error)),
        }
        if self.private_tree_in_use(path).map_err(unread)? { return Err("a run is using it".into()); }
        let real = path.canonicalize().map_err(unread)?;
        let listed = crate::git::list_worktrees(git_dir).await.map_err(unread)?.into_iter()
            .find(|listed| Path::new(&listed.path) == real).ok_or("git doesn't list it")?;
        if listed.is_main { return Err("it is the main checkout".into()); }
        if listed.locked { return Err("it is locked in git".into()); }
        let Some(branch) = listed.branch else { return Err("no branch is checked out, so its commits could be lost".into()) };
        if tree.named && !tree.branches.contains(&branch) { return Err(format!("it is on {branch}, not its ticket's branch")); }
        if crate::git::provisioned_by(path).await.as_deref() != Some(install_id) {
            return Err("it isn't marked as made by this runner's engine: a person made it, or it is older than the mark".into());
        }
        for row in self.store.list_worktrees_for_repository(repository).map_err(unread)? {
            if !Path::new(&row.worktree_path).canonicalize().is_ok_and(|row| row == real) { continue; }
            if !self.store.list_terminals_for_worktree(row.id).map_err(unread)?.is_empty() {
                return Err("a terminal is open in it".into());
            }
            if let Some(key) = self.store.open_ticket_naming_worktree(row.id).map_err(unread)? {
                return Err(format!("{key} is still open and names it"));
            }
        }
        let (changes, hooks) = crate::change_set::working_tree_and_hidden(path).await.map_err(unread)?;
        if changes.is_dirty() { return Err("it has changes that aren't committed".into()); }
        let ignored = crate::git::git_bytes(path, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"])
            .await.map_err(unread)?;
        if !ignored.ok { return Err("git could not list its ignored files".into()); }
        let mut folders: Vec<String> = Vec::new();
        for item in &tree.items { folders.extend(self.store.workflow_published_build_folders(&tree.workspace, item).map_err(unread)?); }
        let known = Known { tree: path.clone(), folders,
            runtime_dir: self.host.as_ref().and_then(|host| host.dir.parent()).map(Path::to_path_buf) };
        let files: Vec<PathBuf> = ignored.stdout.split(|b| *b == 0).filter(|name| !name.is_empty())
            .map(|name| PathBuf::from(std::ffi::OsStr::from_bytes(name)))
            .chain(hooks.into_iter().map(|file| PathBuf::from(file.path))).collect();
        let unknown = tokio::task::spawn_blocking(move || {
            for file in &files {
                if let Some(unknown) = known.first_unknown(file)? { return Ok(Some(unknown)); }
            }
            Ok::<_, std::io::Error>(None)
        }).await.map_err(unread)?.map_err(unread)?;
        match unknown {
            Some(file) => Err(format!("it has an ignored file the engine doesn't know: {}", file.display())),
            None => Ok(()),
        }
    }
}

/// What may go with a worktree though git doesn't have it.
struct Known {
    tree: PathBuf,
    /// What the ticket's workflow published as build output.
    folders: Vec<String>,
    /// The runner's own files, its hook socket among them.
    runtime_dir: Option<PathBuf>,
}

impl Known {
    /// The first file at or under `relative` that nothing would make again. Links aren't followed.
    fn first_unknown(&self, relative: &Path) -> std::io::Result<Option<PathBuf>> {
        let path = self.tree.join(relative);
        let meta = path.symlink_metadata()?;
        let folder = meta.is_dir();
        // `node_modules` may be a link to a shared one.
        if (folder || meta.is_symlink()) && self.made_again(relative) { return Ok(None); }
        if !folder { return Ok((!self.own_file(relative)).then(|| relative.to_path_buf())); }
        for entry in std::fs::read_dir(&path)? {
            if let Some(unknown) = self.first_unknown(&relative.join(entry?.file_name()))? { return Ok(Some(unknown)); }
        }
        Ok(None)
    }

    fn made_again(&self, relative: &Path) -> bool {
        if relative.file_name().and_then(|name| name.to_str()).is_some_and(|name| MADE_AGAIN.contains(&name)) { return true; }
        let parts: Vec<_> = relative.components().map(|part| part.as_os_str().to_string_lossy()).collect();
        build_folders(&self.folders, true).chain(DEFAULT_BUILD_FOLDERS.iter().copied()).any(|folder|
            folder.split('/').count() == parts.len() && folder.split('/').zip(&parts).all(|(want, part)| want == "*" || want == part))
    }

    /// A file an app writes by itself, Far Cooler's own among them, unless somebody has edited it.
    fn own_file(&self, relative: &Path) -> bool {
        let Some(name) = relative.to_str() else { return false };
        if name == ".DS_Store" || name.ends_with("/.DS_Store") || name == ".claude/scheduled_tasks.lock" { return true; }
        let path = self.tree.join(relative);
        if crate::skill_install::PROJECT_SKILL_FILES.contains(&name) {
            return crate::skill_install::holds(&path) != crate::skill_install::Holds::Somebodys;
        }
        if !crate::hook_install::PROJECT_HOOK_FILES.contains(&name) { return crate::hook_install::is_our_leftover(name); }
        self.runtime_dir.as_ref().is_some_and(|dir| std::fs::read_to_string(&path)
            .is_ok_and(|text| crate::hook_install::holds_only_runners(&text, dir)))
    }
}

/// The tree's size and the repositories inside it, or why deleting it would stop partway.
fn inventory(tree: &Path) -> Kept<(u64, Vec<PathBuf>)> {
    if let Some(folder) = worktree_removal::undeletable(tree).map_err(unread)? {
        return Err(format!("the runner can't delete what is in {}", folder.display()));
    }
    let mut nested = Vec::new();
    let device = tree.symlink_metadata().map_err(unread)?.dev();
    let bytes = landing_tree_bytes(tree, device, true, Some(&mut nested)).map_err(unread)?;
    Ok((bytes, nested))
}

#[cfg(test)]
mod tests;
