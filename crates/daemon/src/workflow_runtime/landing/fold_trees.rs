//! Release finished landing worktrees and recover cleanup for idle runs.
use std::os::unix::fs::MetadataExt;
use std::sync::Arc;

use farcooler_workflow::cleanup::{CleanupEffect, CleanupResult, RetainedTree};

use super::build_cleanup::{CLEANUP_RETRY_INTERVAL, CleanupFences, GROUP_INTERRUPTED};
use super::*;

pub(in crate::workflow_runtime) mod swiftpm;

impl Exec {
    /// Recover interrupted cleanup intents before dispatch starts.
    pub(in crate::workflow_runtime) fn recover_trees(&self, workspaces: &[String]) {
        for workspace in workspaces {
            if let Err(error) = self.recover_disk_cleanups(workspace) {
                tracing::warn!(%error, "could not retain recovery cleanup intents");
            }
        }
    }
}

impl Exec {
    fn recover_disk_cleanups(&self, workspace: &str) -> Result<()> {
        let records = self.store.workflow_cleanups(workspace)?;
        for record in &records {
            if !record.result.as_ref().is_some_and(|result| result.skipped.iter()
                .any(|note| note.starts_with("cleanup attempt interrupted"))) { continue; }
            if record.effect.directory.is_some() {
                self.store.workflow_cleanup_recover(&record.effect, owned_directories::DIRECTORY_INTERRUPTED)?;
            } else if record.effect.tree.is_none() && !record.effect.uncertain && self.ended_group(&record.effect)? {
                self.store.workflow_cleanup_recover(&record.effect, build_cleanup::OUTPUT_INTERRUPTED)?;
            }
        }
        self.retain_finished_group_cleanups(workspace, &records)?;
        self.retain_idle_run_cleanups(workspace, &records)?;
        Ok(())
    }

    /// Revisit the checkout retained by an older engine in a known finished group.
    fn retain_finished_group_cleanups(&self, workspace: &str, records: &[farcooler_store::workflow_cleanup::CleanupRecord]) -> Result<()> {
        let Some(state) = self.state(workspace)? else { return Ok(()) };
        let ended = state.items.iter().filter(|(_, i)| i.group_of.is_some() && i.tree.is_none()
            && matches!(i.phase, Phase::Done | Phase::Failed | Phase::Cancelled))
            .map(|(id, i)| (id, i.run.clone(), Some(i.definition.build_folders())))
            .chain(state.archive.iter().filter(|(_, a)| a.group.is_some()
                && matches!(a.phase, Phase::Done | Phase::Failed | Phase::Cancelled)).map(|(id, _)| (id, String::new(), None)));
        for (id, run, folders) in ended {
            if !self.item_tree(workspace, id).try_exists()? || records.iter().any(|r| r.effect.directory.is_none() && r.effect.item == *id
                && r.result.as_ref().is_none_or(|r| (r.retry && (r.retry_at_ms.is_none() || r.retained_tree.is_some()))
                    || r.skipped.iter().any(|s| s.starts_with("cleanup attempt interrupted")))) { continue; }
            let folders = folders.or_else(|| {
                // The old whole-tree intent used an empty list regardless of the published policy.
                let legacy_release = digest(&("group-tree-release/v1", workspace, id));
                records.iter().rev().find(|r| r.effect.directory.is_none() && r.effect.item == *id
                    && r.effect.id != legacy_release).map(|r| r.effect.folders.clone())
            }).unwrap_or_else(|| farcooler_workflow::cleanup::DEFAULT_BUILD_FOLDERS.iter().map(|folder| (*folder).into()).collect());
            self.store.workflow_cleanup_enqueue(&farcooler_workflow::cleanup::CleanupEffect { restart: None,
                id: digest(&("group-tree-release/v3", workspace, id)), workspace: workspace.into(),
                revision: state.revision, item: id.clone(), run, tree: None, folders, uncertain: false, directory: None,
            })?;
        }
        Ok(())
    }

    fn retain_idle_run_cleanups(&self, workspace: &str, records: &[farcooler_store::workflow_cleanup::CleanupRecord]) -> Result<()> {
        use farcooler_workflow::cleanup::{CleanupEffect, waiting_at_rest};
        let Some(state) = self.state(workspace)? else { return Ok(()) };
        for (id, item) in &state.items {
            let ended_owned_run = matches!(item.phase, Phase::Failed | Phase::Cancelled)
                && !item.tree.as_ref().is_some_and(|tree| tree.adopted);
            if item.group_of.is_some() || item.definition.is_ticket() || item.follows.is_some()
                || !(waiting_at_rest(&item.phase) || ended_owned_run) {
                continue;
            }
            if records.iter().any(|r| r.effect.directory.is_none() && r.effect.item == *id
                && r.effect.run == item.run && r.result.as_ref().is_none_or(|result| result.retry)) {
                continue;
            }
            let tree = item.tree.as_ref().map_or_else(|| self.item_tree_for(workspace, id, item.restart.as_deref()),
                |tree| PathBuf::from(&tree.path));
            let folders = item.definition.build_folders();
            let adopted = item.tree.as_ref().is_some_and(|tree| tree.adopted);
            if !build_cleanup::build_folders(&folders, adopted).any(|folder| build_cleanup::folder_paths(&tree, folder)
                .any(|path| matches!(path, Ok(Some(_)))))
                && !(build_cleanup::default_build_folders(&folders) && build_cleanup::cargo_cache_folders(&tree).next().is_some()) { continue; }
            // The expanded artifact inventory can release output a previous
            // engine left after settling its recovery attempt for this run.
            let policy = if adopted { "idle-adopted-build-release/v3" } else { "idle-build-release/v1" };
            self.store.workflow_cleanup_enqueue(&CleanupEffect {
                id: digest(&(policy, workspace, id, &item.run, item.fence)),
                workspace: workspace.into(), revision: state.revision, item: id.clone(), run: item.run.clone(),
                restart: item.restart.clone(), tree: item.tree.clone(), folders, uncertain: false, directory: None,
            })?;
        }
        Ok(())
    }

    pub(in crate::workflow_runtime) fn ended_group(&self, effect: &CleanupEffect) -> Result<bool> {
        let Some(state) = self.state(&effect.workspace)? else { return Ok(false) };
        let ended = |phase: &Phase| matches!(phase, Phase::Done | Phase::Failed | Phase::Cancelled);
        Ok(state.items.get(&effect.item).map_or_else(
            || state.archive.get(&effect.item).is_some_and(|a| a.group.is_some() && ended(&a.phase)),
            |i| i.group_of.is_some() && ended(&i.phase),
        ))
    }

    /// The caller holds both the tree and repository fences. Only the known private checkout on
    /// its own landing branch can be removed. Detached work and local changes stay with the tree.
    pub(in crate::workflow_runtime) async fn release_landing_tree(&self, effect: &CleanupEffect, tree: &Path, held: Arc<CleanupFences>,
        fallback: &mut CleanupResult)
        -> Result<Option<CleanupResult>>
    {
        if tree != self.item_tree(&effect.workspace, &effect.item) || tree.parent() != Some(self.root.as_path()) {
            return Ok(None);
        }
        let (repository, repository_id) = if self.service_mode {
            let board = Uuid::parse_str(&effect.workspace).map_err(|_| Error::Refused("cleanup workspace unavailable"))?;
            let id = self.store.get_workspace(board).map_err(Error::Domain)?.repository_id;
            (PathBuf::from(self.store.get_repository(id).map_err(Error::Domain)?.canonical_git_dir), Some(id))
        } else {
            let common = crate::git::git(&self.repository(), &["rev-parse", "--path-format=absolute", "--git-common-dir"])
                .await.map_err(Error::Domain)?;
            if !common.ok { return Ok(None); }
            (PathBuf::from(common.stdout.trim_end()), None)
        };
        let path = tree.to_path_buf();
        let count_guard = held.clone();
        let (identity, bytes, nested) = tokio::task::spawn_blocking(move || {
            let _held = count_guard;
            let metadata = path.symlink_metadata()?;
            let mut nested = Vec::new();
            let bytes = landing_tree_bytes(&path, metadata.dev(), true, Some(&mut nested))?;
            Ok::<_, std::io::Error>(((metadata.dev(), metadata.ino()), bytes, nested))
        }).await.map_err(|_| Error::Refused("landing tree inventory failed"))??;
        let retained_tree = RetainedTree { path: tree.to_string_lossy().into_owned(), bytes: Some(bytes) };
        let retained = |why, retry: bool| CleanupResult {
            skipped: vec![why], retry,
            retry_at_ms: retry.then(|| now().saturating_add(CLEANUP_RETRY_INTERVAL.as_millis() as i64)),
            retained_tree: Some(retained_tree.clone()),
            ..CleanupResult::default()
        };
        if let Some(id) = repository_id {
            for row in self.store.list_worktrees_for_repository(id).map_err(Error::Domain)? {
                let path = Path::new(&row.worktree_path);
                if (path == tree || path.canonicalize().is_ok_and(|path| path == tree))
                    && (row.workspace_id.is_some() || !self.store.list_terminals_for_worktree(row.id).map_err(Error::Domain)?.is_empty()) {
                    return Ok(Some(retained("landing worktree was opened in Far Cooler".into(), false)));
                }
            }
        }
        let branch = format!("wf-{}", &digest(&(&effect.workspace, &effect.item))[4..]);
        let worktrees = crate::git::list_worktrees(&repository).await.map_err(Error::Domain)?;
        let registration = worktrees.iter().find(|worktree| Path::new(&worktree.path) == tree);
        if registration.is_some_and(|worktree| worktree.locked) {
            return Ok(Some(retained("landing worktree is locked in Git".into(), false)));
        }
        if !registration.is_some_and(|worktree| is_landing_worktree(worktree, &branch)) {
            *fallback = retained("landing worktree is no longer on its original branch".into(), false);
            return Ok(None);
        }
        if !on_landing_branch(&repository, tree, &branch).await.map_err(Error::Domain)? {
            return Ok(Some(retained("landing worktree changed during cleanup".into(), false)));
        }

        let unchanged = has_no_local_changes(tree).await.map_err(Error::Domain)?;
        let nested_check = swiftpm::check_nested_repositories(&nested).await;
        if let Some(hold) = self.landing_open_file_hold(tree, retained_tree.clone()).await {
            return Ok(Some(hold));
        }
        if self.private_tree_in_use(tree)? || !self.ended_group(effect)? {
            return Ok(Some(retained("landing tree still has a live run".into(), true)));
        }
        if let Some(why) = self.store.workflow_cleanup_skip(effect)? {
            return Ok(Some(retained(why, false)));
        }
        let metadata = tree.symlink_metadata()?;
        if !metadata.is_dir() || (metadata.dev(), metadata.ino()) != identity {
            return Ok(Some(retained("landing worktree changed during cleanup".into(), false)));
        }
        if !unchanged {
            *fallback = retained("landing worktree has local changes or Git could not verify it".into(), false);
            return Ok(None);
        }
        if let Err(why) = nested_check {
            return Ok(Some(retained(why, false)));
        }

        let path = tree.to_string_lossy().into_owned();
        let removed = tokio::spawn(async move {
            let _held = held;
            // Only now is nothing left that takes long: the open-file check reads the whole tree, and a file saved or a lock
            // taken meanwhile must keep it. Git would refuse both, but the files go first.
            if let Some(why) = landing_tree_hold(&repository, Path::new(&path), &branch).await { return Err(why); }
            // The files don't go by git, which works by path: a process a landing check left can still put links in the
            // tree. Then git checks again for locks, removes the registration, and leaves the branch. The fences are kept
            // even if the sweep is cancelled during a large deletion.
            if let Err(error) = crate::beneath::remove_large_folder(Path::new(&path)).await {
                return Ok(Err(farcooler_core::error::DomainError::refused(error.to_string())));
            }
            Ok(crate::git::git_with(&repository, &["worktree", "remove", "--", &path], &[], Duration::from_secs(120)).await)
        }).await.map_err(|_| Error::Refused("landing tree cleanup worker failed"))?;
        let result = match removed {
            // Nothing was removed. The retry says what holds the tree, or that nothing does any more.
            Err(why) => retained(why, true),
            Ok(Ok(output)) if output.ok => CleanupResult { bytes_freed: bytes, ..CleanupResult::default() },
            Ok(Ok(output)) => retained(format!("{GROUP_INTERRUPTED}: {}", output.stderr.trim()), true),
            Ok(Err(error)) => retained(format!("{GROUP_INTERRUPTED}: {error}"), true),
        };
        Ok(Some(result))
    }
}

fn is_landing_worktree(worktree: &crate::git::WorktreeInfo, branch: &str) -> bool {
    !worktree.is_main && !worktree.prunable && worktree.branch.as_deref() == Some(branch)
}

/// Whether the checkout itself still leads to `repository`, with `branch` checked out.
async fn on_landing_branch(repository: &Path, tree: &Path, branch: &str) -> farcooler_core::error::Result<bool> {
    let head = crate::git::git(tree, &["rev-parse", "--path-format=absolute", "--git-common-dir", "--symbolic-full-name", "HEAD"]).await?;
    let mut lines = head.stdout.lines();
    Ok(head.ok && lines.next().map(Path::new) == Some(repository)
        && lines.next().and_then(|name| name.strip_prefix("refs/heads/")) == Some(branch))
}

async fn has_no_local_changes(tree: &Path) -> farcooler_core::error::Result<bool> {
    let status = crate::git::git(tree, &["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]).await?;
    Ok(status.ok && status.stdout.is_empty())
}

/// What keeps the checkout as it is now, asked right before its files are removed. The local changes are read last.
async fn landing_tree_hold(repository: &Path, tree: &Path, branch: &str) -> Option<String> {
    let look: farcooler_core::error::Result<_> = async {
        let worktrees = crate::git::list_worktrees(repository).await?;
        let registration = worktrees.iter().find(|worktree| Path::new(&worktree.path) == tree);
        if registration.is_some_and(|worktree| worktree.locked) { return Ok(Some("landing worktree is locked in Git")); }
        if !registration.is_some_and(|worktree| is_landing_worktree(worktree, branch))
            || !on_landing_branch(repository, tree, branch).await? {
            return Ok(Some("landing worktree changed during cleanup"));
        }
        Ok((!has_no_local_changes(tree).await?).then_some("landing worktree has local changes or Git could not verify it"))
    }.await;
    match look {
        Ok(hold) => hold.map(Into::into),
        Err(error) => Some(format!("landing worktree could not be verified: {error}")),
    }
}

/// Inventory nested Git repositories, including ones ignored by the parent.
pub(in crate::workflow_runtime) fn landing_tree_bytes(path: &Path, device: u64, root: bool, mut nested: Option<&mut Vec<PathBuf>>) -> std::io::Result<u64> {
    let meta = path.symlink_metadata()?;
    if meta.dev() != device { return Err(std::io::Error::other("landing tree crosses a filesystem boundary")); }
    if !meta.is_dir() { return Ok(if meta.nlink() == 1 { meta.len() } else { 0 }); }
    if path.file_name().is_some_and(|name| name == ".git") {
        // Count the metadata and validate its device, without mistaking its
        // HEAD and objects for a second repository inside the checkout.
        nested = None;
    }
    if let Some(nested) = nested.as_deref_mut()
        && ((!root && path.join(".git").symlink_metadata().is_ok())
            || (path.join("HEAD").symlink_metadata().is_ok() && path.join("objects").symlink_metadata().is_ok())) {
        nested.push(path.to_path_buf());
    }
    let mut bytes = 0u64;
    for entry in std::fs::read_dir(path)? {
        bytes = bytes.saturating_add(landing_tree_bytes(&entry?.path(), device, false, nested.as_deref_mut())?);
    }
    Ok(bytes)
}
