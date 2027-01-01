//! A done ticket's worktree goes a day later, by itself (ov-2108).
//!
//! `build_cleanup` frees a run's build output as it ends and keeps the worktree. By Dec 23, 247 finished tickets still
//! had theirs, 146 GB, mostly `node_modules`, and a build waited for disk space.
//!
//! Only a folder that a run made goes. The run says so as it makes it ([`Exec::note_made`]): its own record holds the
//! folder's path, its inode and an id, and git's record of the worktree holds the same id. A path or a branch proves
//! nothing, since a person can make another worktree there. With no record the folder is kept.
//!
//! It goes when every ticket that used it ended at least a day ago ([`KEPT_FOR_MS`] says why not at once), everything
//! in it is committed or can be made again, and nothing runs in it. Then it is deleted as a person's removal is
//! (`crate::worktree_removal`), and the branch stays. Otherwise it is kept, and both the log, once per reason, and the
//! board's Plan ([`Exec::finished_tree_holds`]) say why.
//!
//! A removal can stop partway, and what it leaves looks like a tree with uncommitted deletions. So before the first
//! delete the sweep records that this one passed every check ([`Begun`]). The next look puts the missing files back from
//! git, which overwrites nothing, and checks the tree as it would any other (ov-2142).
use super::build_cleanup::{CLEANUP_MAINTENANCE_INTERVAL, CLEANUP_RETRY_INTERVAL, build_folders};
use super::fold_trees::{landing_tree_bytes, swiftpm};
use super::*;
use farcooler_workflow::cleanup::DEFAULT_BUILD_FOLDERS;
use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};
use std::sync::{Arc, Mutex};
use tokio::time::Instant;

/// How long a ticket stays done before its worktree goes. The engine itself reads nothing there once the card is closed:
/// a landing takes the ticket's commits, and a red main is read from the remote. People do. The apps read a ticket's
/// changes and files from its worktree, which is where someone looks at what has just landed. Its build output is no
/// reason: `build_cleanup` has freed that by then.
const KEPT_FOR_MS: i64 = 24 * 60 * 60 * 1000;
/// Looking at a tree can take seconds. A round stops starting on more after this, so build cleanup isn't held up.
const ROUND: Duration = Duration::from_secs(60);
/// Long enough to write a large tree's files back.
const RESTORE_WAIT: Duration = Duration::from_secs(300);
/// How long to wait for a worktree being made in the same repository.
const REPOSITORY_WAIT: Duration = Duration::from_secs(30);
const YOUNG: &str = "its ticket ended less than a day ago, and its changes and files can still be opened";
const NOT_LOOKED: &str = "it is due to go, and has not been looked at yet";

/// Folders that tools make and make again, which git is told to ignore.
const MADE_AGAIN: &[&str] = &["node_modules", "target", "dist", "build", ".build", "DerivedData", ".gradle", ".kotlin",
    ".expo", ".next", ".turbo", ".wrangler", ".fc-web", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"];

#[derive(Clone, Default)]
pub(in crate::workflow_runtime) struct FinishedTrees(Arc<Mutex<Looked>>);

#[derive(Default)]
struct Looked {
    next: Option<Instant>,
    kept: BTreeMap<PathBuf, Hold>,
}

/// Why a look kept a finished worktree.
struct Hold {
    why: String,
    looked: Instant,
    /// When its tickets had ended, at that look: a reason holds for that ending only.
    ended: i64,
}

/// A worktree whose tickets have all ended.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Finished {
    path: PathBuf,
    workspace: String,
    /// The tickets whose runs used it.
    items: BTreeSet<String>,
    /// The branches those runs had there.
    branches: BTreeSet<String>,
    named: bool,
    /// The records of the runs that made a folder at this path: more than one if it was removed and made again.
    made: Vec<Made>,
    /// When the last of those tickets ended. A reopened ticket ends again at another time.
    ended: i64,
}

/// A removal the sweep began, having passed every check. Good for the folder, commit and ticket endings it names.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
struct Begun {
    made: Made,
    commit: String,
    ended: i64,
    /// The repositories inside it that passed, and what each held then. Half of one would pass no check again.
    nested: Nested,
    /// The missing files have been put back since: any deleted from here on are somebody else's.
    restored: bool,
}

type Nested = BTreeMap<PathBuf, Contents>;

/// One digest for each thing in a repository: a folder by its inode, anything else also by its length and when it was
/// last written. A removal only takes from this set. A commit, an edit or another repository adds to it.
type Contents = BTreeSet<String>;

/// What a run writes down about the folder it just made.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Made {
    path: PathBuf,
    /// Also in git's record of the worktree ([`crate::git::mark_made`]).
    id: String,
    /// The folder's own. The device isn't kept, as its number can change when the machine restarts.
    inode: u64,
}

type Kept<T> = std::result::Result<T, String>;

fn unread(error: impl std::fmt::Display) -> String { format!("it could not be checked: {error}") }

impl Exec {
    fn made_record(&self, workspace: &str, effect: &str) -> PathBuf {
        self.root.join("receipts").join(format!("{}.made.json", digest(&(workspace, effect))))
    }

    fn begun_record(&self, tree: &Finished) -> PathBuf {
        self.root.join("receipts").join(format!("{}.removing.json", digest(&(&tree.workspace, &tree.path))))
    }

    /// Written whole or not at all, and on disk when this returns.
    fn note_begun(&self, tree: &Finished, begun: &Begun) -> Kept<()> {
        let record = self.begun_record(tree);
        let new = record.with_extension("new");
        let _ = std::fs::remove_file(&new);
        durable(&new, &serde_json::to_vec(begun).map_err(unread)?).map_err(unread)?;
        std::fs::rename(&new, &record).map_err(unread)?;
        record.parent().map_or(Ok(()), |parent| File::open(parent)?.sync_all()).map_err(unread)
    }

    /// The removal the sweep began here, if it is still about this folder and these tickets as they ended.
    fn begun(&self, tree: &Finished) -> Option<Begun> {
        let begun: Begun = serde_json::from_slice(&std::fs::read(self.begun_record(tree)).ok()?).ok()?;
        let inode = tree.path.symlink_metadata().ok().filter(|meta| meta.is_dir())?.ino();
        (begun.ended == tree.ended && begun.made.path == tree.path && begun.made.inode == inode && tree.made.contains(&begun.made))
            .then_some(begun)
    }

    /// Put back what a removal the sweep began had deleted, so the tree can be checked like any other. Returns the
    /// repositories inside it that had passed. Nothing that is there is written over.
    async fn restore(&self, tree: &Finished) -> Kept<Nested> {
        let Some(mut begun) = self.begun(tree) else { return Ok(Nested::new()) };
        if begun.restored { return Ok(begun.nested); }
        let path = &tree.path;
        if self.private_tree_in_use(path).map_err(unread)? { return Err("a run is using it".into()); }
        let head = crate::git::git(path, &["rev-parse", "HEAD"]).await.map_err(unread)?;
        if crate::git::made_mark(path).await.as_ref() != Some(&begun.made.id) || !head.ok || head.stdout.trim() != begun.commit {
            return Ok(Nested::new());
        }
        // Without `--force` this writes only the files that are missing. It fails for one that is there and was changed,
        // which the look that follows says, so whether any is still missing is asked instead.
        let put = crate::git::git_with(path, &["checkout-index", "--all", "--quiet"], &[], RESTORE_WAIT).await.map_err(unread)?;
        let missing = crate::git::git_bytes(path, &["ls-files", "-z", "--deleted"]).await.map_err(unread)?;
        if !missing.ok || !missing.stdout.is_empty() {
            return Err(format!("a removal stopped partway, and git could not put its files back: {}", put.stderr.trim()));
        }
        begun.restored = true;
        self.note_begun(tree, &begun)?;
        Ok(begun.nested)
    }

    /// Record that this run made the folder `tree`, just now. Best effort: a folder with no record is kept for good,
    /// which is no reason to fail the run.
    pub(in crate::workflow_runtime) async fn note_made(&self, workspace: &str, effect: &Effect, tree: &Path) {
        let id = Uuid::now_v7().to_string();
        crate::git::mark_made(tree, &id).await;
        let noted = tree.symlink_metadata().map_err(Error::from).and_then(|meta| durable(&self.made_record(workspace, &effect.id),
            &serde_json::to_vec(&Made { path: tree.to_path_buf(), id, inode: meta.ino() })?));
        if let Err(error) = noted {
            tracing::warn!(path = %tree.display(), %error, "could not record that a run made this worktree; it will be kept when its ticket is done");
        }
    }

    /// Remove the worktrees that are due, if it is time to look. Returns when to look next.
    pub(in crate::workflow_runtime) async fn sweep_finished_trees(&self, now_ms: i64) -> Option<Instant> {
        if !self.service_mode || self.host.is_none() { return None; }
        let started = self.clock.now();
        if let Some(next) = self.finished_trees.0.lock().unwrap().next.filter(|next| *next > started) { return Some(next); }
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
                .is_some_and(|hold| at < hold.looked + CLEANUP_MAINTENANCE_INTERVAL / 2) { continue; }
            if tree.ended.saturating_add(KEPT_FOR_MS) > now_ms { continue; }
            if at >= started + ROUND { return true; }
            let tickets = tree.items.iter().cloned().collect::<Vec<_>>().join(", ");
            match self.remove_finished_tree(&tree, now_ms).await {
                Ok(bytes) => {
                    self.finished_trees.0.lock().unwrap().kept.remove(&tree.path);
                    tracing::info!(path = %tree.path.display(), %tickets, bytes, "removed a finished ticket's worktree; its branch stays");
                }
                Err(why) => {
                    let said = self.note_kept(&tree, why.clone());
                    if !said { tracing::info!(path = %tree.path.display(), %tickets, %why, "kept a finished ticket's worktree"); }
                }
            }
        }
        false
    }

    /// Note why `tree` is kept. Whether that reason was already noted.
    fn note_kept(&self, tree: &Finished, why: String) -> bool {
        let hold = Hold { why: why.clone(), looked: self.clock.now(), ended: tree.ended };
        self.finished_trees.0.lock().unwrap().kept.insert(tree.path.clone(), hold).is_some_and(|before| before.why == why)
    }

    /// The board's finished worktrees still on disk and why each is. Which they are is asked of the store now, as a
    /// ticket can land or be reopened between sweeps; only a reason a look found comes from the sweep.
    pub(in crate::workflow_runtime) fn finished_tree_holds(&self, workspace: &str, now_ms: i64) -> Vec<serde_json::Value> {
        if self.host.is_none() { return Vec::new(); }
        let trees = match self.listed_finished_trees(now_ms) {
            Ok(trees) => trees,
            Err(error) => {
                tracing::warn!(%error, "could not list finished tickets' worktrees");
                return Vec::new();
            }
        };
        let looked = self.finished_trees.0.lock().unwrap();
        trees.into_iter().filter(|tree| tree.workspace == workspace && tree.path.is_dir()).map(|tree| {
            let why = match looked.kept.get(&tree.path).filter(|hold| hold.ended == tree.ended) {
                Some(hold) => hold.why.as_str(),
                None if tree.ended.saturating_add(KEPT_FOR_MS) > now_ms => YOUNG,
                None => NOT_LOOKED,
            };
            serde_json::json!({"path": tree.path, "tickets": tree.items, "why": why})
        }).collect()
    }

    /// The worktrees that every ticket whose run used them is done with, those still on disk.
    async fn finished_trees(&self, now_ms: i64) -> Result<Vec<Finished>> {
        let exec = self.clone();
        tokio::task::spawn_blocking(move || exec.listed_finished_trees(now_ms))
            .await.map_err(|_| Error::Refused("finished worktree lookup failed"))?
    }

    fn listed_finished_trees(&self, now_ms: i64) -> Result<Vec<Finished>> {
        let mut paths: BTreeMap<PathBuf, Vec<_>> = BTreeMap::new();
        for run in self.store.workflow_provisioned_trees()? {
            let path = run.tree.as_ref().map_or_else(|| self.item_tree_for(&run.workspace, &run.item, run.restart.as_deref()),
                |tree| PathBuf::from(&tree.path));
            paths.entry(path).or_default().push(run);
        }
        Ok(paths.into_iter().filter_map(|(path, runs)| {
            let ended = runs.iter().all(|run| run.status.as_ref().is_some_and(|(status, since)|
                matches!(status.as_str(), "done" | "cancelled") && *since <= now_ms));
            let done = runs.iter().any(|run| run.status.as_ref().is_some_and(|(status, _)| status == "done"));
            if !ended || !done || path.symlink_metadata().is_err() { return None; }
            // One that can't be read is as good as none: the folder is kept.
            let made = runs.iter().filter_map(|run| std::fs::read(self.made_record(&run.workspace, &run.effect)).ok())
                .filter_map(|text| serde_json::from_slice(&text).ok()).collect();
            let ended = runs.iter().filter_map(|run| run.status.as_ref().map(|(_, since)| *since)).max()?;
            Some(Finished { path, made, ended, workspace: runs[0].workspace.clone(), named: runs.iter().any(|run| run.tree.is_some()),
                items: runs.iter().map(|run| run.item.clone()).collect(),
                branches: runs.iter().filter_map(|run| Some(run.tree.as_ref()?.branch.clone())).collect() })
        }).collect())
    }

    /// Look, then look again once nothing else can take the tree, then remove it. Returns its size.
    async fn remove_finished_tree(&self, tree: &Finished, now_ms: i64) -> Kept<u64> {
        let tree_held = self.tree_lock(&tree.path).try_write_owned().map_err(|_| "a run is using it")?;
        let host = self.host.as_ref().ok_or("this runner has no worktrees of its own")?;
        let board = Uuid::parse_str(&tree.workspace).map_err(unread)?;
        let repository = self.store.get_workspace(board).map_err(unread)?.repository_id;
        let git_dir = PathBuf::from(self.store.get_repository(repository).map_err(unread)?.canonical_git_dir);

        // All that a removal stopped just short of the end leaves: the folder, empty.
        if self.begun(tree).is_some() && tree.path.read_dir().is_ok_and(|mut inside| inside.next().is_none()) {
            let repository_held = tokio::time::timeout(REPOSITORY_WAIT, host.lock(repository).lock_owned()).await
                .map_err(|_| "its repository is busy")?;
            self.delete(tree, &git_dir, (tree_held, repository_held)).await?;
            return Ok(0);
        }
        let passed = self.restore(tree).await?;
        self.look(tree, repository, &git_dir).await?;
        let path = tree.path.clone();
        let (bytes, found, left) = tokio::task::spawn_blocking(move || {
            let (bytes, found) = inventory(&path)?;
            let left = left_by_removal(&passed, &found)?;
            Ok::<_, String>((bytes, found, left))
        }).await.map_err(unread)??;
        let unpassed: Vec<PathBuf> = found.iter().filter(|repo| !left.contains(repo)).cloned().collect();
        swiftpm::check_nested_repositories(&unpassed).await?;
        // Read after the check, as asking git can write a repository's index.
        let repositories: BTreeSet<PathBuf> = found.into_iter().chain(left).collect();
        let nested = tokio::task::spawn_blocking(move || repositories.into_iter()
            .map(|repo| contents(&repo).map(|held| (repo, held))).collect::<std::io::Result<Nested>>())
            .await.map_err(unread)?.map_err(unread)?;
        // Every folder is read, so it comes last of what can be slow, and before the repository is held.
        self.check_open_files(&tree.path).await?;

        let repository_held = tokio::time::timeout(REPOSITORY_WAIT, host.lock(repository).lock_owned()).await
            .map_err(|_| "its repository is busy")?;
        // The ticket may have been reopened, or somebody may have started work there, while it was looked at.
        if !self.finished_trees(now_ms).await.map_err(unread)?.contains(tree) { return Err("its ticket was reopened".into()); }
        self.look(tree, repository, &git_dir).await?;
        let inode = tree.path.symlink_metadata().map_err(unread)?.ino();
        let mark = crate::git::made_mark(&tree.path).await;
        let made = tree.made.iter().find(|made| made.inode == inode && mark.as_ref() == Some(&made.id))
            .ok_or("it changed while it was looked at")?.clone();
        let head = crate::git::git(&tree.path, &["rev-parse", "HEAD"]).await.map_err(unread)?;
        if !head.ok { return Err("git could not say what commit it is on".into()); }
        self.note_begun(tree, &Begun { made, commit: head.stdout.trim().into(), ended: tree.ended, nested, restored: false })?;
        self.delete(tree, &git_dir, (tree_held, repository_held)).await?;
        Ok(bytes)
    }

    async fn delete<H: Send + 'static>(&self, tree: &Finished, git_dir: &Path, held: H) -> Kept<()> {
        crate::worktree_removal::remove(git_dir, git_dir, &tree.path, held).await.map_err(|error| error.to_string())?;
        let _ = std::fs::remove_file(self.begun_record(tree));
        Ok(())
    }

    /// Everything about the tree that is quick to ask.
    async fn look(&self, tree: &Finished, repository: Uuid, git_dir: &Path) -> Kept<()> {
        let path = &tree.path;
        if !path.symlink_metadata().is_ok_and(|meta| meta.is_dir()) { return Err("it is not a folder".into()); }
        match path.join(".git").symlink_metadata() {
            Ok(meta) if meta.is_file() => {}
            Ok(_) => return Err("it is a repository of its own".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound =>
                return Err("its .git is gone, as a removal that git was stopped in leaves it, so what is left can't be checked".into()),
            Err(error) => return Err(unread(error)),
        }
        let inode = path.symlink_metadata().map_err(unread)?.ino();
        let mark = crate::git::made_mark(path).await;
        if !tree.made.iter().any(|made| made.path == *path && made.inode == inode && mark.as_ref() == Some(&made.id)) {
            return Err("the engine has no record of making this folder: a person made it, or it is older than such records".into());
        }
        if self.private_tree_in_use(path).map_err(unread)? { return Err("a run is using it".into()); }
        let real = path.canonicalize().map_err(unread)?;
        let listed = crate::git::list_worktrees(git_dir).await.map_err(unread)?.into_iter()
            .find(|listed| Path::new(&listed.path) == real).ok_or("git doesn't list it")?;
        if listed.is_main { return Err("it is the main checkout".into()); }
        if listed.locked { return Err("it is locked in git".into()); }
        let Some(branch) = listed.branch else { return Err("no branch is checked out, so its commits could be lost".into()) };
        if tree.named && !tree.branches.contains(&branch) { return Err(format!("it is on {branch}, not its ticket's branch")); }
        for row in self.store.list_worktrees_for_repository(repository).map_err(unread)? {
            if !Path::new(&row.worktree_path).canonicalize().is_ok_and(|row| row == real) { continue; }
            if !self.store.list_terminals_for_worktree(row.id).map_err(unread)?.is_empty() {
                return Err("a terminal is open in it".into());
            }
            if let Some(key) = self.store.open_ticket_naming_worktree(row.id).map_err(unread)? {
                return Err(format!("{key} is still open and names it"));
            }
        }
        // Leaves out Far Cooler's own untracked hooks files, unless one holds more than our registrations.
        let (status, hidden) = crate::change_set::working_tree_and_hidden(path).await.map_err(unread)?;
        let runtime = self.host.as_ref().and_then(|host| host.dir.parent());
        if status.is_dirty() || runtime.is_some_and(|dir| crate::service::holds_an_unseen_hook_file(path, &hidden, dir)) {
            return Err("it has changes that aren't committed".into());
        }
        if has_submodules(path).await? { return Err("it has submodules, which can hold commits nothing else does".into()); }
        let ignored = crate::git::git_bytes(path, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"])
            .await.map_err(unread)?;
        if !ignored.ok { return Err("git could not list its ignored files".into()); }
        let mut folders: Vec<String> = Vec::new();
        for item in &tree.items { folders.extend(self.store.workflow_published_build_folders(&tree.workspace, item).map_err(unread)?); }
        let known = Known { tree: path.clone(), folders,
            runtime_dir: self.host.as_ref().and_then(|host| host.dir.parent()).map(Path::to_path_buf) };
        let files: Vec<PathBuf> = ignored.stdout.split(|b| *b == 0).filter(|name| !name.is_empty())
            .map(|name| PathBuf::from(std::ffi::OsStr::from_bytes(name))).collect();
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

/// Whether a submodule is checked out in `tree`, or has a repository in git's record of it.
async fn has_submodules(tree: &Path) -> Kept<bool> {
    let record = crate::git::git(tree, &["rev-parse", "--absolute-git-dir"]).await.map_err(unread)?;
    let staged = crate::git::git_bytes(tree, &["ls-files", "-z", "--stage"]).await.map_err(unread)?;
    if !record.ok || !staged.ok { return Err("git could not be asked about submodules".into()); }
    let holds = |folder: &Path| folder.read_dir().is_ok_and(|mut inside| inside.next().is_some());
    Ok(holds(&Path::new(record.stdout.trim()).join("modules")) || staged.stdout.split(|b| *b == 0)
        .filter(|entry| entry.starts_with(b"160000 "))
        .filter_map(|entry| entry.split(|b| *b == b'\t').nth(1))
        .any(|name| holds(&tree.join(std::ffi::OsStr::from_bytes(name)))))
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

/// The tree's size and the repositories inside it, or why git would stop partway through deleting it.
fn inventory(tree: &Path) -> Kept<(u64, Vec<PathBuf>)> {
    if let Some(folder) = undeletable(tree).map_err(unread)? {
        return Err(format!("the runner can't delete what is in {}", folder.display()));
    }
    let mut nested = Vec::new();
    let device = tree.symlink_metadata().map_err(unread)?.dev();
    let bytes = landing_tree_bytes(tree, device, true, Some(&mut nested)).map_err(unread)?;
    Ok((bytes, nested))
}

/// Of the repositories that passed before a removal began, those that are only what it left of them: whole or in
/// part, with nothing new or written since. Any other is asked again like one never seen, or keeps the tree if it no
/// longer looks like a repository (`found`), as nothing could ask it.
fn left_by_removal(passed: &Nested, found: &[PathBuf]) -> Kept<Vec<PathBuf>> {
    let mut left = Vec::new();
    for (repo, held) in passed {
        match repo.symlink_metadata() {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            meta => meta.map_err(unread)?,
        };
        if contents(repo).map_err(unread)?.is_subset(held) {
            left.push(repo.clone());
        } else if !found.contains(repo) {
            return Err(format!("a removal stopped partway, and {} has been changed since", repo.display()));
        }
    }
    Ok(left)
}

/// What is at and under `repo` now. Links aren't followed.
fn contents(repo: &Path) -> std::io::Result<Contents> {
    fn read(path: &Path, name: &Path, into: &mut Contents) -> std::io::Result<()> {
        let meta = path.symlink_metadata()?;
        // A folder's length and time change as what is in it is deleted.
        let written = (!meta.is_dir()).then(|| (meta.len(), meta.mtime(), meta.mtime_nsec()));
        into.insert(digest(&(name.as_os_str().as_bytes(), meta.ino(), written)));
        if meta.is_dir() {
            for entry in std::fs::read_dir(path)? {
                let entry = entry?;
                read(&entry.path(), &name.join(entry.file_name()), into)?;
            }
        }
        Ok(())
    }
    let mut held = Contents::new();
    read(repo, Path::new(""), &mut held)?;
    Ok(held)
}

/// The first folder under `tree` that has something in it this user may not delete, so deleting would stop partway.
fn undeletable(tree: &Path) -> std::io::Result<Option<PathBuf>> {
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
mod tests;
