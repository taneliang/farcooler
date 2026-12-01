//! Release finished landing worktrees and recover cleanup for idle runs.
use std::os::unix::fs::MetadataExt;
use std::sync::Arc;

use farcooler_workflow::cleanup::{CleanupEffect, CleanupResult};

use super::build_cleanup::{CHECKOUT_RETRY, CleanupFences, GROUP_INTERRUPTED};
use super::*;

impl Exec {
    /// Recover interrupted cleanup intents before dispatch starts.
    pub(super) fn recover_trees(&self, workspaces: &[String]) {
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
                && r.result.as_ref().is_none_or(|r| r.retry
                    || r.skipped.iter().any(|s| s.starts_with("cleanup attempt interrupted")))) { continue; }
            let folders = folders.or_else(|| {
                // The old whole-tree intent used an empty list regardless of the published policy.
                let legacy_release = digest(&("group-tree-release/v1", workspace, id));
                records.iter().rev().find(|r| r.effect.directory.is_none() && r.effect.item == *id
                    && r.effect.id != legacy_release).map(|r| r.effect.folders.clone())
            }).unwrap_or_else(|| farcooler_workflow::cleanup::DEFAULT_BUILD_FOLDERS.iter().map(|folder| (*folder).into()).collect());
            self.store.workflow_cleanup_enqueue(&farcooler_workflow::cleanup::CleanupEffect { restart: None,
                id: digest(&("group-tree-release/v2", workspace, id)), workspace: workspace.into(),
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

    pub(super) fn ended_group(&self, effect: &CleanupEffect) -> Result<bool> {
        let Some(state) = self.state(&effect.workspace)? else { return Ok(false) };
        let ended = |phase: &Phase| matches!(phase, Phase::Done | Phase::Failed | Phase::Cancelled);
        Ok(state.items.get(&effect.item).map_or_else(
            || state.archive.get(&effect.item).is_some_and(|a| a.group.is_some() && ended(&a.phase)),
            |i| i.group_of.is_some() && ended(&i.phase),
        ))
    }

    /// The caller holds both the tree and repository fences. Only the known private checkout on
    /// its own landing branch can be removed. Detached work and local changes stay with the tree.
    pub(super) async fn release_landing_tree(&self, effect: &CleanupEffect, tree: &Path, held: Arc<CleanupFences>)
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
        let branch = format!("wf-{}", &digest(&(&effect.workspace, &effect.item))[4..]);
        let worktrees = crate::git::list_worktrees(&repository).await.map_err(Error::Domain)?;
        if !worktrees.iter().any(|worktree| Path::new(&worktree.path) == tree && !worktree.is_main
            && !worktree.locked && !worktree.prunable && worktree.branch.as_deref() == Some(branch.as_str())) {
            return Ok(None);
        }

        let status = crate::git::git(tree, &["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"])
            .await.map_err(Error::Domain)?;
        if !status.ok || !status.stdout.is_empty() { return Ok(None); }

        let path = tree.to_path_buf();
        let count_guard = held.clone();
        let (identity, bytes) = tokio::task::spawn_blocking(move || {
            let _held = count_guard;
            let metadata = path.symlink_metadata()?;
            let bytes = landing_tree_bytes(&path, metadata.dev(), true)?;
            Ok::<_, std::io::Error>(((metadata.dev(), metadata.ino()), bytes))
        }).await.map_err(|_| Error::Refused("landing tree inventory failed"))??;
        if let Err(why) = self.check_open_files(tree).await {
            return Ok(Some(CleanupResult { skipped: vec![why], retry: true,
                retry_at_ms: Some(now().saturating_add(CHECKOUT_RETRY.as_millis() as i64)), ..CleanupResult::default() }));
        }
        if self.private_tree_in_use(tree)? || !self.ended_group(effect)? {
            return Ok(Some(CleanupResult { skipped: vec!["landing tree still has a live run".into()],
                retry: true, ..CleanupResult::default() }));
        }
        if let Some(why) = self.store.workflow_cleanup_skip(effect)? {
            return Ok(Some(CleanupResult { skipped: vec![why], ..CleanupResult::default() }));
        }

        let metadata = tree.symlink_metadata()?;
        let head = crate::git::git(tree, &["rev-parse", "--path-format=absolute", "--git-common-dir", "--symbolic-full-name", "HEAD"])
            .await.map_err(Error::Domain)?;
        let mut head_lines = head.stdout.lines();
        let branch_ref = format!("refs/heads/{branch}");
        if !metadata.is_dir() || (metadata.dev(), metadata.ino()) != identity || !head.ok
            || head_lines.next().map(Path::new) != Some(repository.as_path()) || head_lines.next() != Some(branch_ref.as_str()) {
            return Ok(Some(CleanupResult { skipped: vec!["landing worktree changed during cleanup".into()], ..CleanupResult::default() }));
        }
        if let Some(id) = repository_id {
            for row in self.store.list_worktrees_for_repository(id).map_err(Error::Domain)? {
                let path = Path::new(&row.worktree_path);
                if (path == tree || path.canonicalize().is_ok_and(|path| path == tree))
                    && (row.workspace_id.is_some() || !self.store.list_terminals_for_worktree(row.id).map_err(Error::Domain)?.is_empty()) {
                    return Ok(Some(CleanupResult { skipped: vec!["landing worktree was opened in Far Cooler".into()], ..CleanupResult::default() }));
                }
            }
        }

        let path = tree.to_string_lossy().into_owned();
        let removed = tokio::spawn(async move {
            let _held = held;
            // Git checks again for local edits and locks, removes the registration, and leaves the branch.
            // Keep the fences with Git even if the sweep is cancelled during a large deletion.
            crate::git::git_with(&repository, &["worktree", "remove", "--", &path], &[], Duration::from_secs(120)).await
        }).await.map_err(|_| Error::Refused("landing tree cleanup worker failed"))?;
        let result = match removed {
            Ok(output) if output.ok => CleanupResult { bytes_freed: bytes, ..CleanupResult::default() },
            Ok(output) => CleanupResult { skipped: vec![format!("{GROUP_INTERRUPTED}: {}", output.stderr.trim())], ..CleanupResult::default() },
            Err(error) => CleanupResult { skipped: vec![format!("{GROUP_INTERRUPTED}: {error}")], ..CleanupResult::default() },
        };
        Ok(Some(result))
    }
}

/// Keep deletion on the checkout's own filesystem and preserve nested Git repositories,
/// including ones ignored by the parent.
fn landing_tree_bytes(path: &Path, device: u64, root: bool) -> std::io::Result<u64> {
    let meta = path.symlink_metadata()?;
    if meta.dev() != device { return Err(std::io::Error::other("landing tree crosses a filesystem boundary")); }
    if !meta.is_dir() { return Ok(if meta.nlink() == 1 { meta.len() } else { 0 }); }
    if (!root && path.join(".git").symlink_metadata().is_ok())
        || (path.join("HEAD").symlink_metadata().is_ok() && path.join("objects").symlink_metadata().is_ok()) {
        return Err(std::io::Error::other("landing tree contains Git metadata"));
    }
    let mut bytes = 0u64;
    for entry in std::fs::read_dir(path)? {
        bytes = bytes.saturating_add(landing_tree_bytes(&entry?.path(), device, false)?);
    }
    Ok(bytes)
}
