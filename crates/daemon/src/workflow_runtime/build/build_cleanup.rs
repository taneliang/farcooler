//! Non-gating build output release, driven by the engine's durable cleanup outbox.
use super::*;
use farcooler_workflow::cleanup::{CleanupEffect, CleanupResult, DEFAULT_BUILD_FOLDERS, RetainedTree, valid_folder};
use std::{collections::BTreeMap, os::unix::ffi::OsStrExt, sync::{Arc, Mutex, Weak}};
use tokio::sync::{OwnedMutexGuard, OwnedRwLockWriteGuard, RwLock};
use tokio::time::Instant;

mod generated;

// Older landing gates and local builders used these paths as well as the defaults.
const LEGACY_BUILD_FOLDERS: &[&str] = &["crates/web/target", "apps/macos/.build", "apps/shared/AgentKit/.build"];
const LEGACY_PUBLISHED_DEFAULTS: &[&str] = &["target", "apps/android/app/build", "apps/*/build", ".build"];

pub(in crate::workflow_runtime) const OUTPUT_INTERRUPTED: &str = "build output cleanup interrupted; bytes freed unknown";
pub(in crate::workflow_runtime) const CLEANUP_RETRY: Duration = Duration::from_secs(1);
pub(in crate::workflow_runtime) const CHECKOUT_RETRY: Duration = Duration::from_secs(5 * 60);

pub(in crate::workflow_runtime) const GROUP_INTERRUPTED: &str = "group tree cleanup interrupted; bytes freed unknown";

#[derive(Clone, Default)]
pub(in crate::workflow_runtime) struct TreeLocks(Arc<Mutex<BTreeMap<PathBuf, Weak<RwLock<()>>>>>);

impl Exec {
    fn tree_key(&self, tree: &Path) -> PathBuf {
        let mut key = tree.canonicalize().unwrap_or_else(|_| tree.to_path_buf());
        // An old private checkout switches names once removed. Fence both names until pruning finishes.
        if key.parent() == Some(self.root.as_path())
            && let Some(legacy) = key.file_name().and_then(|name| name.to_str()).and_then(|name| name.strip_prefix("tree-wf1:"))
        {
            key = self.root.join(format!("tree-wf1-{legacy}"));
        }
        key
    }

    pub(in crate::workflow_runtime) fn tree_lock(&self, tree: &Path) -> Arc<RwLock<()>> {
        let key = self.tree_key(tree);
        let mut locks = self.tree_locks.0.lock().unwrap();
        locks.retain(|_, lock| lock.strong_count() > 0);
        let entry = locks.entry(key).or_default();
        entry.upgrade().unwrap_or_else(|| {
            let lock = Arc::new(RwLock::new(()));
            *entry = Arc::downgrade(&lock);
            lock
        })
    }
}

/// Also retained by blocking deletion, which can outlive a cancelled async caller.
pub(in crate::workflow_runtime) struct CleanupFences {
    _tree: OwnedRwLockWriteGuard<()>,
    _repository: Option<OwnedMutexGuard<()>>,
}

impl Exec {
    /// One round of cleanup, run off the dispatch loop: releases build output and sweeps what is due. Returns
    /// when the next release is due, and the legacy trees still to retry.
    pub(in crate::workflow_runtime) async fn cleanup_round(self, prune_logs: bool, sweep_scratch: bool, recover_trees: bool, mut orphans: BTreeMap<PathBuf, Instant>)
        -> Result<(Option<Instant>, BTreeMap<PathBuf, Instant>)>
    {
        if prune_logs {
            let pruner = self.clone();
            match tokio::task::spawn_blocking(move || pruner.prune_process_logs()).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => tracing::warn!(%error, "could not prune orphan process logs"),
                Err(error) => tracing::warn!(%error, "process log pruning worker failed"),
            }
        }
        let workspaces = self.store.workflow_workspaces()?;
        let deadline = self.release_builds(&workspaces).await?;
        // At runner start and then often enough that an unowned folder goes within the hour (ov-1738).
        if sweep_scratch && self.service_mode {
            match self.sweep_scratch().await {
                Ok(0) => {}
                Ok(removed) => tracing::info!(removed, "swept unowned scratch folders"),
                Err(error) => tracing::warn!(%error, "could not sweep unowned scratch folders"),
            }
        }
        let deadline = deadline.into_iter().chain(self.sweep_finished_trees(now()).await).min();
        let now = self.clock.now();
        if recover_trees {
            match self.private_trees() {
                Ok(trees) => orphans.extend(trees.into_iter().map(|tree| (tree, now))),
                Err(error) => tracing::warn!(%error, "could not list legacy workflow trees"),
            }
        }
        let mut due = Vec::new();
        orphans.retain(|tree, retry_at| {
            if *retry_at > now { return true; }
            due.push(tree.clone());
            false
        });
        match self.release_orphan_builds(&due).await {
            Ok(pending) => orphans.extend(pending),
            Err(error) => {
                tracing::warn!(%error, "could not sweep legacy build output");
                let retry_at = self.due_in(CLEANUP_RETRY);
                orphans.extend(due.iter().cloned().map(|tree| (tree, retry_at)));
            }
        }
        if (recover_trees || !due.is_empty()) && self.service_mode {
            drop(self.refresh_disk_usage());
        }
        Ok((deadline, orphans))
    }
}

/// Retry on a monotonic deadline, only while a cleanup blocker remains.
pub(in crate::workflow_runtime) async fn wait_for_retry(clock: std::sync::Arc<dyn crate::clock::Clock>, deadline: Option<tokio::time::Instant>) {
    match deadline {
        Some(time) => clock.sleep(time.saturating_duration_since(clock.now())).await,
        None => std::future::pending::<()>().await,
    }
}

// Pace recursive probes across directories and retry rounds. A slow check
// cannot leave another lsof queued or allow a burst once it finishes.
const OPEN_FILE_CHECK_INTERVAL: Duration = Duration::from_secs(5);
pub(in crate::workflow_runtime) const CLEANUP_RETRY_INTERVAL: Duration = Duration::from_secs(15);
pub(in crate::workflow_runtime) const CLEANUP_MAINTENANCE_INTERVAL: Duration = Duration::from_secs(3600);
// Leave time for both the retry and the final validation of a large tree.
const LANDING_PROBE_BACKOFF: Duration = Duration::from_secs(40);

#[derive(Default)]
struct OpenFileCheckState {
    last_finished: Option<tokio::time::Instant>,
    blocked: BTreeMap<PathBuf, ProbeRetry>,
}

#[derive(Clone, Debug)]
struct ProbeRetry {
    after: Duration,
    due: tokio::time::Instant,
    reason: String,
}

impl ProbeRetry {
    fn new(reason: String, after: Duration) -> Self {
        Self { after, due: Instant::now() + after, reason }
    }

    fn landing_hold(self, tree: RetainedTree) -> CleanupResult {
        let delay = self.due.saturating_duration_since(Instant::now()).as_millis() as i64;
        CleanupResult {
            skipped: vec![self.reason],
            retry: true,
            // Round up so the durable deadline cannot precede the in-memory deadline.
            retry_at_ms: Some(now().saturating_add(delay + 1)),
            retained_tree: Some(tree),
            ..CleanupResult::default()
        }
    }
}

#[derive(Clone, Default)]
pub(in crate::workflow_runtime) struct OpenFileChecks {
    state: Arc<tokio::sync::Mutex<OpenFileCheckState>>,
    /// True, or its sender gone, once the runner is stopping.
    stop: Option<tokio::sync::watch::Receiver<bool>>,
}

#[cfg(test)]
#[derive(Clone)]
pub(in crate::workflow_runtime) struct CleanupTestProbe {
    pub(in crate::workflow_runtime) program: PathBuf,
    pub(in crate::workflow_runtime) walking: Arc<std::sync::atomic::AtomicBool>,
}

impl OpenFileChecks {
    pub(in crate::workflow_runtime) fn stop_on(&mut self, stop: tokio::sync::watch::Receiver<bool>) {
        self.stop = Some(stop);
    }

    async fn stopping(&self) {
        match self.stop.clone() {
            Some(mut stop) => { let _ = stop.wait_for(|stop| *stop).await; }
            None => std::future::pending().await,
        }
    }

    async fn run(
        &self,
        path: &Path,
        max_backoff: Duration,
        check: impl std::future::Future<Output = std::result::Result<(), String>>,
    ) -> std::result::Result<(), ProbeRetry> {
        let mut state = self.state.lock().await;
        let now = tokio::time::Instant::now();
        // Forget paths that no longer appear in cleanup, with an extra
        // maintenance interval for a due retry to make it through a sweep.
        state.blocked.retain(|_, retry| now < retry.due + CLEANUP_MAINTENANCE_INTERVAL);
        if let Some(retry) = state.blocked.get(path)
            && now < retry.due
        {
            return Err(retry.clone());
        }
        if let Some(finished) = state.last_finished {
            // A stop waits for the cleanup round, so the round can't wait out the pacing:
            // it keeps the folder unchecked, for the next runner to try (ov-2099).
            tokio::select! { biased;
                _ = self.stopping() => return Err(ProbeRetry::new(
                    "not checked for open files: the runner is stopping".into(), CLEANUP_RETRY_INTERVAL)),
                _ = tokio::time::sleep_until(finished + OPEN_FILE_CHECK_INTERVAL) => {}
            }
        }
        let result = check.await;
        let finished = tokio::time::Instant::now();
        state.last_finished = Some(finished);
        match result {
            Ok(()) => {
                state.blocked.remove(path);
                Ok(())
            }
            Err(reason) => {
                let after = state.blocked.get(path).map_or(CLEANUP_RETRY_INTERVAL, |retry|
                    (retry.after * 2).min(max_backoff));
                let retry = ProbeRetry { after, due: finished + after, reason };
                state.blocked.insert(path.to_path_buf(), retry.clone());
                Err(retry)
            }
        }
    }
}

impl Exec {
    pub(in crate::workflow_runtime) async fn check_open_files(&self, path: &Path) -> std::result::Result<(), String> {
        self.probe_open_files(path, CLEANUP_MAINTENANCE_INTERVAL).await.map_err(|retry| retry.reason)
    }

    /// Backs off less than a sweep apart, so a folder that is let go still goes within the hour (ov-1738).
    pub(in crate::workflow_runtime) async fn scratch_open_files(&self, path: &Path) -> std::result::Result<(), String> {
        self.probe_open_files(path, super::scratch_sweep::SWEEP_INTERVAL / 2).await.map_err(|retry| retry.reason)
    }

    pub(in crate::workflow_runtime) async fn landing_open_file_hold(&self, path: &Path, tree: RetainedTree) -> Option<CleanupResult> {
        self.probe_open_files(path, LANDING_PROBE_BACKOFF).await.err().map(|retry| retry.landing_hold(tree))
    }

    async fn probe_open_files(&self, path: &Path, max_backoff: Duration) -> std::result::Result<(), ProbeRetry> {
        let check = check_open_files(path, #[cfg(test)] self.seams.cleanup_test_probe.as_ref());
        match &self.open_file_checks {
            Some(checks) => checks.run(path, max_backoff, check).await,
            None => check.await.map_err(|reason| ProbeRetry::new(reason, CLEANUP_RETRY_INTERVAL)),
        }
    }

    /// Which of these empty folders a process has open, as its working directory or by a handle.
    /// Plain names, so one `lsof` answers for many folders. Any answer it can't account for is an error.
    pub(in crate::workflow_runtime) async fn held_folders(&self, folders: &[PathBuf]) -> std::result::Result<BTreeSet<PathBuf>, String> {
        let mut command = lsof(#[cfg(test)] self.seams.cleanup_test_probe.as_ref());
        command.args(["pn", "--"]).args(folders);
        let output = lsof_output(command).await?;
        // Status 1 says some name wasn't found open; 0 says all were.
        if !matches!(output.status.code(), Some(0 | 1)) || !output.stderr.is_empty() {
            return Err("open-file check could not establish safety".into());
        }
        let asked: BTreeSet<&Path> = folders.iter().map(PathBuf::as_path).collect();
        let mut held = BTreeSet::new();
        for name in output.stdout.split(|b| *b == b'\n').filter_map(|line| line.strip_prefix(b"n")) {
            let name = Path::new(std::ffi::OsStr::from_bytes(name));
            if !asked.contains(name) { return Err("open-file check named another path".into()); }
            held.insert(name.to_path_buf());
        }
        if held.is_empty() && (output.status.code() == Some(0) || !output.stdout.is_empty()) {
            return Err("open-file check named no folder it found open".into());
        }
        Ok(held)
    }

    pub(in crate::workflow_runtime) fn private_trees(&self) -> std::io::Result<Vec<PathBuf>> {
        let mut trees = Vec::new();
        for entry in std::fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name();
            let digest = name.to_str().and_then(|name|
                name.strip_prefix("tree-wf1-").or_else(|| name.strip_prefix("tree-wf1:")));
            if digest.is_some_and(|key| key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()))
                && entry.file_type()?.is_dir() {
                trees.push(entry.path());
            }
        }
        Ok(trees)
    }

    /// A legacy checkout can outlast all its run records. The private namespace
    /// identifies candidates, but only linked checkouts with no live user qualify.
    pub(in crate::workflow_runtime) async fn release_orphan_builds(&self, trees: &[PathBuf]) -> Result<BTreeMap<PathBuf, Instant>> {
        if trees.is_empty() { return Ok(BTreeMap::new()); }
        // Let a queued cleanup own its checkout. The legacy scan can take
        // several recursive probes and inventory walks before the next retry.
        let mut queued = BTreeSet::new();
        for workspace in self.store.workflow_workspaces()? {
            for record in self.store.workflow_pending_cleanups(&workspace)? {
                let effect = record.effect;
                if effect.directory.is_none() && effect.tree.is_none() {
                    queued.insert(self.item_tree_for(&workspace, &effect.item, effect.restart.as_deref()));
                }
            }
        }
        let mut bytes_freed = 0u64;
        let mut pending = BTreeMap::new();
        for tree in trees {
            if queued.contains(tree) { continue; }
            let paths: BTreeSet<_> = DEFAULT_BUILD_FOLDERS.iter().chain(LEGACY_BUILD_FOLDERS)
                .filter_map(|folder| checked_folder(tree, folder).ok().flatten())
                .chain(cargo_cache_folders(tree)).collect();
            if paths.is_empty() { continue; }
            let Ok(guard) = self.tree_lock(tree).try_write_owned() else {
                pending.insert(tree.clone(), self.due_in(CLEANUP_RETRY));
                continue;
            };
            if tree.canonicalize().ok().as_deref() != Some(tree.as_path())
                || !tree.join(".git").symlink_metadata().is_ok_and(|m| m.is_file()) {
                continue;
            }
            let held = Arc::new(CleanupFences { _tree: guard, _repository: None });
            let exec = self.clone();
            let checkout = tree.clone();
            let fences = held.clone();
            if tokio::task::spawn_blocking(move || {
                let _fences = fences;
                exec.private_tree_in_use(&checkout)
            }).await.map_err(|_| Error::Refused("legacy cleanup ownership worker failed"))?? {
                continue;
            }
            if !registered_private_checkout(tree).await { continue; }
            for path in paths {
                let mut retry = None;
                match self.release_folder(tree, &path, held.clone(), &mut retry, true).await {
                    Ok(bytes) => bytes_freed = bytes_freed.saturating_add(bytes),
                    Err(reason) => tracing::debug!(?path, %reason, "legacy build output retained"),
                }
                if let Some(delay) = retry {
                    pending.insert(tree.clone(), self.due_in(delay));
                    break;
                }
            }
        }
        if bytes_freed > 0 {
            tracing::info!(bytes_freed, "released legacy workflow build output");
        }
        Ok(pending)
    }

    pub(in crate::workflow_runtime) fn private_tree_in_use(&self, tree: &Path) -> Result<bool> {
        let key = self.tree_key(tree);
        for workspace in self.store.workflow_workspaces()? {
            if let Some(state) = self.state_shared(&workspace)? {
                for (id, item) in &state.items {
                    if matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled) { continue; }
                    let path = item.tree.as_ref().map_or_else(|| self.item_tree_for(&workspace, id, item.restart.as_deref()),
                        |tree| PathBuf::from(&tree.path));
                    if self.tree_key(&path) == key { return Ok(true); }
                }
            }
            for effect in self.store.workflow_unsettled_writers(&workspace)? {
                if self.tree_key(&self.effect_tree(&workspace, &effect)) == key { return Ok(true); }
            }
        }
        Ok(false)
    }

    /// Return the earliest dispatch wakeup needed by a pending cleanup.
    pub(in crate::workflow_runtime) async fn release_builds(&self, workspaces: &[String]) -> Result<Option<Instant>> {
        self.release_builds_checked(workspaces, || Ok(())).await
    }
    pub(in crate::workflow_runtime) async fn release_builds_checked(&self, workspaces: &[String], mut before_result: impl FnMut() -> Result<()>) -> Result<Option<Instant>> {
        self.release_builds_at(workspaces, now(), &mut before_result).await
    }
    pub(in crate::workflow_runtime) async fn release_builds_at(&self, workspaces: &[String], at: i64, mut before_result: impl FnMut() -> Result<()>) -> Result<Option<Instant>> {
        let start = self.clock.now();
        let mut deadline = None;
        let mut schedule = |time| deadline = deadline.into_iter().chain(Some(time)).min();
        for workspace in workspaces {
            for record in self.store.workflow_pending_cleanups(workspace)? {
                let effect = record.effect;
                if let Some(until) = record.result.as_ref().and_then(|result| result.retry_at_ms).filter(|until| *until > at) {
                    schedule(start + Duration::from_millis(until.saturating_sub(at) as u64));
                    continue;
                }
                if let Some(directory) = &effect.directory {
                    if self.release_owned_directory(&effect, directory, record.result.as_ref(), at).await? {
                        schedule(self.due_in(CLEANUP_RETRY));
                    }
                    continue;
                }
                let tree = effect.tree.as_ref().map_or_else(|| self.item_tree_for(workspace, &effect.item, effect.restart.as_deref()), |t| PathBuf::from(&t.path));
                // Retry rather than settle a skip. A cancellation can end the item before its
                // already-running future is joined, and a waiting branch can also be in use.
                let Ok(held) = self.tree_lock(&tree).try_write_owned() else {
                    schedule(self.due_in(CLEANUP_RETRY));
                    continue;
                };
                if !self.store.workflow_cleanup_begin(&effect, record.result.as_ref())? { continue; }
                let mut result = match self.release_build_attempt(&effect, &tree, held, record.result.as_ref(), || {}).await {
                    Ok(result) => result,
                    Err(error) => CleanupResult { skipped: vec![format!("cleanup unavailable: {error}")], ..CleanupResult::default() },
                };
                let output_unknown = result.skipped.iter().any(|s| s.contains(OUTPUT_INTERRUPTED) || s.starts_with(GROUP_INTERRUPTED))
                    || record.result.as_ref().is_some_and(|r| r.skipped.iter()
                        .any(|s| s.contains(OUTPUT_INTERRUPTED) || s.starts_with(GROUP_INTERRUPTED)));
                // Completed folders are absent on retry; preserve their byte count exactly once.
                result.bytes_freed = result.bytes_freed.saturating_add(record.result.map_or(0, |r| r.bytes_freed));
                if output_unknown {
                    result.bytes_freed = 0;
                    if !result.skipped.iter().any(|s| s.contains(OUTPUT_INTERRUPTED) || s.starts_with(GROUP_INTERRUPTED)) {
                        result.skipped.push(OUTPUT_INTERRUPTED.into());
                    }
                }
                before_result()?;
                self.store.workflow_cleanup_result(&effect, &result)?;
                if result.retry {
                    let delay = result.retry_at_ms.map_or(CLEANUP_RETRY, |until|
                        Duration::from_millis(until.saturating_sub(now()).max(0) as u64));
                    schedule(self.due_in(delay));
                }
            }
        }
        Ok(deadline)
    }
    #[cfg(test)]
    pub(in crate::workflow_runtime) async fn release_build_checked(&self, effect: &CleanupEffect, after_check: impl FnOnce()) -> Result<CleanupResult> {
        let tree = effect.tree.as_ref().map_or_else(|| self.item_tree_for(&effect.workspace, &effect.item, effect.restart.as_deref()), |t| PathBuf::from(&t.path));
        let held = self.tree_lock(&tree).try_write_owned().map_err(|_| Error::Refused("cleanup tree is busy"))?;
        self.release_build_attempt(effect, &tree, held, None, after_check).await
    }
    async fn release_build_attempt(&self, effect: &CleanupEffect, tree: &Path, tree_guard: OwnedRwLockWriteGuard<()>,
        previous: Option<&CleanupResult>, after_check: impl FnOnce()) -> Result<CleanupResult>
    {
        let skip = |why: &str| CleanupResult { skipped: vec![why.into()], ..CleanupResult::default() };
        // The service shares this fence with provision_named, adoption and worktree.create.
        // The per-tree fence also protects against dispatching effects in either runtime.
        // A service missing its shared repository fence must fail closed.
        let repository_guard = if let Some(host) = &self.host {
            let board = Uuid::parse_str(&effect.workspace).map_err(|_| Error::Refused("cleanup workspace unavailable"))?;
            let repository = self.store.get_workspace(board).map_err(|_| Error::Refused("cleanup repository unavailable"))?.repository_id;
            match host.lock(repository).try_lock_owned() {
                Ok(guard) => Some(guard),
                Err(_) => return Ok(CleanupResult { retry: true, ..skip("worktree provision/claim fence is busy") }),
            }
        } else if self.service_mode {
            return Ok(skip("worktree provision/claim fence is unavailable"));
        } else { None };
        if effect.uncertain { return Ok(skip("run is Uncertain")); }
        let adopted = effect.tree.as_ref().filter(|t| t.adopted);
        if let Some(why) = self.store.workflow_cleanup_skip(effect)? { return Ok(skip(&why)); }
        let held = Arc::new(CleanupFences { _tree: tree_guard, _repository: repository_guard });
        if !tree.try_exists()? { return Ok(skip("worktree is absent")); }
        let canonical = tree.canonicalize()?;
        let linked = match tree.join(".git").symlink_metadata() {
            Ok(meta) => meta.file_type().is_file(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        if canonical != tree || !linked { return Ok(skip("worktree is not an exclusive linked tree")); }
        let exec = self.clone();
        let target = tree.to_path_buf();
        let effect_state = effect.clone();
        let fences = held.clone();
        if let Some(refusal) = tokio::task::spawn_blocking(move || {
            let _fences = fences;
            exec.check_tree_usage(&effect_state, &target)
        }).await.map_err(|_| Error::Refused("cleanup ownership worker failed"))?? {
            return Ok(refusal);
        }
        if let Some(adopted) = adopted {
            // The cleanup records the stage that just ended. Entering the waiting
            // stage changes the run ID, while restart identifies the same start.
            let waiting = self.state_shared(&effect.workspace)?.is_some_and(|state| state.items.get(&effect.item).is_some_and(|item|
                farcooler_workflow::cleanup::waiting_at_rest(&item.phase)
                    && item.restart == effect.restart && item.tree.as_ref() == Some(adopted)));
            if !waiting { return Ok(skip("adopted worktree has no waiting run")); }
            let branch = crate::git::git(tree, &["symbolic-ref", "--quiet", "HEAD"]).await.map_err(Error::Domain)?;
            if !branch.ok || branch.stdout.trim_end() != format!("refs/heads/{}", adopted.branch) {
                return Ok(skip("adopted worktree branch has changed"));
            }
        }
        let ended_group = self.ended_group(effect)?;
        // Reuse the last measured size while a recursive probe still shows a hold.
        // After it clears, the whole-tree path below verifies ownership, inventory
        // and Git again and checks for open files immediately before deletion.
        let previously_open = previous.filter(|result| {
            result.retry && result.skipped.iter().any(|reason|
                reason.starts_with("open files under folder") || reason.starts_with("open-file check "))
        }).and_then(|result| result.retained_tree.as_ref())
            .filter(|known| Path::new(&known.path) == tree);
        if ended_group && effect.tree.is_none()
            && let Some(known) = previously_open
            && let Some(hold) = self.landing_open_file_hold(tree, known.clone()).await
        {
            return Ok(hold);
        }
        if ended_group && !registered_private_checkout(tree).await {
            return Ok(skip("group has no matching Git registration"));
        }
        after_check();
        let mut result = CleanupResult::default();
        if ended_group && effect.tree.is_none()
            && let Some(result) = self.release_landing_tree(effect, tree, held.clone(), &mut result).await? {
            return Ok(result);
        }
        let selective = adopted.is_some() || ended_group;
        let mut paths = BTreeSet::new();
        for folder in build_folders(&effect.folders, selective) {
            for path in folder_paths(tree, folder) {
                match path {
                    Ok(Some(path)) => { paths.insert(path); }
                    Ok(None) => {}
                    Err(error) => result.skipped.push(format!("{folder}: {error}")),
                }
            }
        }
        let discovered = if default_build_folders(&effect.folders) {
            cargo_cache_folders(tree).filter(|path| !paths.contains(path)).collect()
        } else {
            BTreeSet::new()
        };
        paths.extend(discovered.iter().cloned());
        // Nested/duplicate patterns must not count or remove a folder twice.
        let mut removed: Vec<PathBuf> = Vec::new();
        for path in paths {
            if removed.iter().any(|p| path.starts_with(p)) { continue; }
            let label = path.strip_prefix(tree).unwrap().to_string_lossy().into_owned();
            let mut retry = None;
            let answer = self.release_folder(tree, &path, held.clone(), &mut retry,
                selective || discovered.contains(&path)).await;
            result.retry |= retry.is_some();
            match answer {
                Ok(bytes) => { result.bytes_freed = result.bytes_freed.saturating_add(bytes); removed.push(path); }
                Err(why) => result.skipped.push(format!("{label}: {why}")),
            }
            if retry == Some(CHECKOUT_RETRY) {
                result.retry_at_ms = Some(now().saturating_add(CHECKOUT_RETRY.as_millis() as i64));
                break;
            }
        }
        if let Some(tree) = &mut result.retained_tree {
            tree.bytes = tree.bytes.map(|bytes| bytes.saturating_sub(result.bytes_freed));
        }
        if result.skipped.iter().any(|s| s.contains(OUTPUT_INTERRUPTED)) { result.bytes_freed = 0; }
        Ok(result)
    }
    fn check_tree_usage(&self, effect: &CleanupEffect, tree: &Path) -> Result<Option<CleanupResult>> {
        let skip = |why: &str| CleanupResult { skipped: vec![why.into()], ..CleanupResult::default() };
        for workspace in &self.store.workflow_workspaces()? {
            let Some(state) = self.state_shared(workspace)? else { continue };
            for (id, item) in &state.items {
                if item.tree.is_none() && item.definition.is_ticket() { continue; }
                let path = item.tree.as_ref().map_or_else(|| self.item_tree_for(workspace, id, item.restart.as_deref()), |t| PathBuf::from(&t.path));
                let same = path == tree || path.canonicalize().is_ok_and(|p| p == tree);
                if !same { continue; }
                if item.phase == Phase::Uncertain { return Ok(Some(skip("run is Uncertain"))); }
                if workspace == &effect.workspace && id == &effect.item {
                    if item.definition.stages.get(item.stage).is_some_and(|s| matches!(s.kind, StageKind::Build | StageKind::Provision))
                        && !matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled | Phase::WaitingApproval) {
                        return Ok(Some(skip("run is still building")));
                    }
                } else if !matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled) {
                    return Ok(Some(skip("worktree is shared with another live run")));
                }
            }
            // A prior writer can survive daemon restart after its item has left live state.
            for stored in self.store.workflow_unsettled_writers(workspace)? {
                let path = self.effect_tree(workspace, &stored);
                if path == tree || path.canonicalize().is_ok_and(|p| p == tree) {
                    return Ok(Some(CleanupResult { retry: true, ..skip("worktree has an unsettled writer") }));
                }
            }
        }
        Ok(None)
    }

    async fn release_folder(&self, tree: &Path, path: &Path, held: Arc<CleanupFences>, retry: &mut Option<Duration>,
        check_whole_checkout: bool) -> std::result::Result<u64, String> {
        let relative = path.strip_prefix(tree).map_err(|e| e.to_string())?;
        check_output_index(tree, relative, check_whole_checkout).await?;
        let metadata = path.symlink_metadata().map_err(|e| e.to_string())?;
        let device = tree.symlink_metadata().map_err(|e| e.to_string())?.dev();
        let generated_reports = relative.file_name().is_some_and(|n| n == "build");
        let artifacts = if check_whole_checkout {
            // A source reader or a shell's cwd can hold the tree. Check before
            // opening candidate files and walking potentially large outputs.
            self.check_open_files(tree).await.inspect_err(|_| *retry = Some(CHECKOUT_RETRY))?;
            let output = path.to_path_buf();
            let checkout = tree.to_path_buf();
            let plan = tokio::task::spawn_blocking(move || generated::ArtifactPlan::inspect(&checkout, &output, device))
                .await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
            if plan.is_empty() { return Err("no verified build artifacts".into()); }
            Some(plan)
        } else {
            None
        };
        #[cfg(test)]
        if let Some(check) = &self.seams.cleanup_check {
            check.0.notify_one();
            check.1.notified().await;
        }
        // Recheck after inventory in case a process started using the tree
        // during the scan. Keep the short retry for output-folder checks.
        let (scope, delay) = if check_whole_checkout { (tree, CHECKOUT_RETRY) } else { (path, CLEANUP_RETRY) };
        self.check_open_files(scope).await.inspect_err(|_| *retry = Some(delay))?;
        // A completed git add can leave both the artifact inode and the
        // open-file check unchanged. Recheck the index before unlinking.
        check_output_index(tree, relative, check_whole_checkout).await?;
        let tree = tree.to_path_buf();
        let relative = relative.to_string_lossy().into_owned();
        let path = path.to_path_buf();
        #[cfg(test)]
        let probe = self.seams.cleanup_test_probe.clone();
        let result = tokio::task::spawn_blocking(move || {
            // Blocking deletion can outlive a cancelled async caller; retain the fence here too.
            let _held = held;
            let current = path.symlink_metadata().map_err(|e| e.to_string())?;
            if (current.dev(), current.ino()) != (metadata.dev(), metadata.ino())
                || checked_folder(&tree, &relative).map_err(|e| e.to_string())?.is_none()
                || tree.canonicalize().map_err(|e| e.to_string())? != tree {
                return Err("build output path has changed".into());
            }
            // Either deletion can remove some entries before returning an error.
            let released = match artifacts {
                Some(plan) => plan.release(&path),
                None => {
                    // The open-file check can take seconds. Validate descendants
                    // afterward so an inserted repository or report is protected.
                    #[cfg(test)]
                    if let Some(probe) = &probe { probe.walking.store(true, std::sync::atomic::Ordering::Relaxed); }
                    let bytes = size(&path, device, generated_reports);
                    #[cfg(test)]
                    if let Some(probe) = &probe { probe.walking.store(false, std::sync::atomic::Ordering::Relaxed); }
                    let bytes = bytes.map_err(|e| e.to_string())?;

                    // A process a step left can still change the way to it.
                    crate::beneath::remove_folder(&path).map(|()| bytes)
                }
            };
            released.map_err(|e| format!("{OUTPUT_INTERRUPTED}: {e}"))
        }).await.map_err(|e| e.to_string())?;
        if check_whole_checkout && result.as_ref().is_err_and(|why| why.starts_with(OUTPUT_INTERRUPTED)) {
            *retry = Some(CHECKOUT_RETRY);
        }
        result
    }
}

async fn registered_private_checkout(tree: &Path) -> bool {
    let Ok(result) = crate::git::git(tree, &["rev-parse", "--show-toplevel", "--absolute-git-dir"]).await else {
        return false;
    };
    let mut lines = result.stdout.lines();
    if !result.ok || lines.next().map(Path::new) != Some(tree) { return false; }
    let Some(git_dir) = lines.next().map(Path::new) else { return false; };
    // A standalone repository with a separate Git directory also has a .git
    // file. Only a linked worktree has a registration pointing back to it.
    let Ok(link) = std::fs::read_to_string(git_dir.join("gitdir")) else { return false; };
    git_dir.join(link.trim_end()).canonicalize().is_ok_and(|path| path == tree.join(".git"))
}

async fn check_output_index(tree: &Path, relative: &Path, check_staged: bool) -> std::result::Result<(), String> {
    let spec = format!(":(icase,literal){}", relative.to_string_lossy());
    let tracked = crate::git::git(tree, &["ls-files", "-z", "--cached", "--", &spec])
        .await.map_err(|e| e.to_string())?;
    if !tracked.ok || !tracked.stdout.is_empty() {
        return Err("contains tracked files or git could not check".into());
    }
    if check_staged {
        // A staged removal can hide still-present source from the index.
        let staged = crate::git::git(tree, &["diff", "--cached", "--name-only", "-z", "HEAD", "--", &spec])
            .await.map_err(|e| e.to_string())?;
        if !staged.ok || !staged.stdout.is_empty() {
            return Err("contains staged changes or git could not check".into());
        }
    }
    Ok(())
}

pub(in crate::workflow_runtime) fn default_build_folders(folders: &[String]) -> bool {
    [DEFAULT_BUILD_FOLDERS, LEGACY_PUBLISHED_DEFAULTS].into_iter()
        .any(|defaults| folders.iter().map(String::as_str).eq(defaults.iter().copied()))
}

pub(in crate::workflow_runtime) fn build_folders(folders: &[String], include_legacy: bool) -> impl Iterator<Item = &str> {
    // Preserve an explicit policy. Only augment the stock lists.
    let legacy = include_legacy && default_build_folders(folders);
    folders.iter().map(String::as_str).chain(LEGACY_BUILD_FOLDERS.iter().copied().filter(move |_| legacy))
}

/// Discover Cargo targets set by an agent's environment. Nested targets can
/// also be named explicitly in the workflow build-folder policy.
pub(in crate::workflow_runtime) fn cargo_cache_folders(tree: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    std::fs::read_dir(tree).into_iter().flatten().filter_map(|entry| {
        let entry = entry.ok()?;
        if !entry.file_type().ok()?.is_dir() { return None; }
        let name = entry.file_name();
        let name = name.to_str().filter(|name| valid_folder(name))?;
        let path = checked_folder(tree, name).ok()??;
        generated::cargo_cache(&path).then_some(path)
    })
}

pub(in crate::workflow_runtime) fn folder_paths<'a>(tree: &'a Path, folder: &'a str) -> impl Iterator<Item = std::io::Result<Option<PathBuf>>> + 'a {
    // Older defaults stored a wildcard. Only its known literal replacements may be reclaimed.
    let legacy = folder == "apps/*/build";
    let replacements = if legacy { &DEFAULT_BUILD_FOLDERS[2..6] } else { &[] };
    replacements.iter().copied().chain((!legacy).then_some(folder)).map(move |folder| {
        if !valid_folder(folder) || folder.contains('*') {
            return Err(std::io::Error::other("cleanup requires a literal folder"));
        }
        checked_folder(tree, folder)
    })
}
/// `lsof`, and what a test puts in its place.
fn lsof(#[cfg(test)] probe: Option<&CleanupTestProbe>) -> tokio::process::Command {
    // macOS launch agents may run without /usr/sbin on PATH.
    let program = if cfg!(target_os = "macos") { "/usr/sbin/lsof" } else { "lsof" };
    #[cfg(test)]
    let shim = std::env::var_os("FARCOOLER_TEST_IDLE_SHIMS").map(|root| PathBuf::from(root).join("lsof"));
    #[cfg(test)]
    let program = probe.map(|probe| probe.program.as_path()).or(shim.as_deref()).unwrap_or_else(|| Path::new(program));
    let mut command = tokio::process::Command::new(program);
    // These tests also run in a step's view, whose empty runtime folder covers the desktop's mount in it. lsof warns that
    // it can't look at that one, and the engine, which is never in a view, takes any warning as no answer (ov-2140).
    #[cfg(test)]
    if probe.is_none() && shim.is_none() { command.arg("-w"); }
    command.args(["-nP", "-F"]).kill_on_drop(true);
    command
}

async fn lsof_output(mut command: tokio::process::Command) -> std::result::Result<std::process::Output, String> {
    tokio::time::timeout(Duration::from_secs(120), command.output()).await
        .map_err(|_| "open-file check timed out".to_string())?.map_err(|e| format!("open-file check unavailable: {e}"))
}

async fn check_open_files(path: &Path, #[cfg(test)] probe: Option<&CleanupTestProbe>) -> std::result::Result<(), String> {
    let mut command = lsof(#[cfg(test)] probe);
    command.args(["pc", "+D"]).arg(path);
    let output = lsof_output(command).await?;
    if !output.stdout.is_empty() {
        let mut holders = Vec::new();
        let fields = String::from_utf8_lossy(&output.stdout);
        for line in fields.lines() {
            if let Some(pid) = line.strip_prefix('p').and_then(|pid| pid.parse::<u32>().ok()) {
                holders.push((pid, "unknown process"));
            } else if let Some(name) = line.strip_prefix('c') && let Some((_, command)) = holders.last_mut() {
                *command = name;
            }
        }
        let holders: Vec<_> = holders.iter().map(|(pid, name)| format!("{name} (PID {pid})")).collect();
        return Err(if holders.is_empty() { "open files under folder".into() }
            else { format!("open files under folder: {}", holders.join(", ")) });
    }
    if output.status.code() != Some(1) || !output.stderr.is_empty() {
        return Err("open-file check could not establish safety".into());
    }
    Ok(())
}

/// Check every ancestor without following links. Missing output is already released.
pub(in crate::workflow_runtime) fn checked_folder(tree: &Path, folder: &str) -> std::io::Result<Option<PathBuf>> {
    let mut path = tree.to_path_buf();
    for part in folder.split('/') {
        path.push(part);
        match path.symlink_metadata() {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err(std::io::Error::other("folder or ancestor is a symlink or not a directory")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        }
    }
    Ok(Some(path))
}
fn size(path: &Path, device: u64, generated_reports: bool) -> std::io::Result<u64> {
    let meta = path.symlink_metadata()?;
    if meta.dev() != device { return Err(std::io::Error::other("folder crosses a filesystem boundary")); }
    if path.file_name().is_some_and(|n| n.eq_ignore_ascii_case(".git")) { return Err(std::io::Error::other("contains git metadata")); }
    if !generated_reports && path.file_name().is_some_and(|n| n.eq_ignore_ascii_case("reports")) { return Err(std::io::Error::other("contains reports")); }
    if !meta.file_type().is_dir() { return Ok(meta.len()); }
    // Bare repositories have no `.git` component. Preserve their objects too, even when an
    // untracked cache holds them; a build-folder policy is never permission to delete commits.
    if path.join("HEAD").symlink_metadata().is_ok() && path.join("objects").symlink_metadata().is_ok() {
        return Err(std::io::Error::other("contains git metadata (bare repository)"));
    }
    let mut bytes = 0u64;
    for entry in std::fs::read_dir(path)? { bytes = bytes.saturating_add(size(&entry?.path(), device, generated_reports)?); }
    Ok(bytes)
}

#[cfg(test)]
#[tokio::test(start_paused = true)]
async fn idle_cleanup_open_file_spawn_budget_per_minute() {
    let checks = OpenFileChecks::default();
    let mut spawns = 0;
    let attempts = async {
        for _ in 0..100 {
            // Substitute the spawn, preserving the same dispatch path as lsof.
            checks.run(Path::new("target"), CLEANUP_MAINTENANCE_INTERVAL, async {
                spawns += 1;
                tokio::task::yield_now().await;
                Ok(())
            }).await.unwrap();
        }
    };
    tokio::select! {
        biased;
        _ = tokio::time::sleep(Duration::from_secs(60)) => {}
        _ = attempts => panic!("all 100 idle retries reached the subprocess in a minute"),
    }
    assert_eq!(spawns, 12);
}

#[cfg(test)]
#[tokio::test(start_paused = true)]
async fn slow_open_file_probes_leave_a_gap_after_each_completion() {
    let checks = OpenFileChecks::default();
    let window = Duration::from_secs(100);
    let end = tokio::time::Instant::now() + window;
    let probe_time = Duration::from_secs(20);
    let mut running = Duration::ZERO;
    let sweep = async {
        for n in 0..100 {
            checks.run(Path::new(&format!("target-{n}")), CLEANUP_MAINTENANCE_INTERVAL, async {
                running += probe_time.min(end.saturating_duration_since(tokio::time::Instant::now()));
                tokio::time::sleep(probe_time).await;
                Ok(())
            }).await.unwrap();
        }
    };
    tokio::select! {
        biased;
        _ = tokio::time::sleep_until(end) => {}
        _ = sweep => panic!("sweep finished before the observation window"),
    }
    assert_eq!(running.as_secs_f64() / window.as_secs_f64(), 0.8);
}

#[cfg(test)]
#[tokio::test(start_paused = true)]
async fn slow_blocked_open_file_probe_spends_most_of_its_time_idle() {
    let checks = OpenFileChecks::default();
    let path = Path::new("target");
    let window = Duration::from_secs(600);
    let end = tokio::time::Instant::now() + window;
    let probe_time = Duration::from_secs(20);
    let mut running = Duration::ZERO;
    let sweeps = async {
        loop {
            let _ = checks.run(path, CLEANUP_MAINTENANCE_INTERVAL, async {
                running += probe_time.min(end.saturating_duration_since(tokio::time::Instant::now()));
                tokio::time::sleep(probe_time).await;
                Err("open files under folder".into())
            }).await;
            tokio::time::sleep(CLEANUP_RETRY_INTERVAL).await;
        }
    };
    tokio::select! {
        biased;
        _ = tokio::time::sleep_until(end) => {}
        _ = sweeps => unreachable!(),
    }
    assert_eq!(running.as_secs_f64() / window.as_secs_f64(), 0.2);
}

#[cfg(test)]
#[tokio::test(start_paused = true)]
async fn open_file_backoff_is_per_path_capped_and_cleared_by_success() {
    let checks = OpenFileChecks::default();
    let blocked = Path::new("target");
    let other = Path::new("build");
    for seconds in [15, 30, 60, 120, 240, 480, 960, 1920, 3600, 3600] {
        assert_eq!(checks.run(blocked, CLEANUP_MAINTENANCE_INTERVAL, async { Err("open files".into()) }).await.unwrap_err().reason, "open files");
        let due = tokio::time::Instant::now() + Duration::from_secs(seconds);
        if seconds == 15 {
            checks.run(other, CLEANUP_MAINTENANCE_INTERVAL, async { Ok(()) }).await.unwrap();
        }
        tokio::time::sleep_until(due - Duration::from_secs(1)).await;
        assert_eq!(checks.run(blocked, CLEANUP_MAINTENANCE_INTERVAL, async { panic!("probe started before deadline") }).await.unwrap_err().reason, "open files");
        tokio::time::sleep_until(due).await;
    }
    checks.run(blocked, CLEANUP_MAINTENANCE_INTERVAL, async { Ok(()) }).await.unwrap();
    assert_eq!(checks.run(blocked, CLEANUP_MAINTENANCE_INTERVAL, async { Err("new blocker".into()) }).await.unwrap_err().reason, "new blocker");
    tokio::time::sleep(CLEANUP_RETRY_INTERVAL).await;
    checks.run(blocked, CLEANUP_MAINTENANCE_INTERVAL, async { Ok(()) }).await.unwrap();
}

#[cfg(test)]
#[tokio::test(start_paused = true)]
async fn landing_open_file_backoff_gives_a_persistent_holder_fewer_probes() {
    let checks = OpenFileChecks::default();
    let path = Path::new("landing");
    for seconds in [15, 30, 40, 40] {
        let retry = checks.run(path, LANDING_PROBE_BACKOFF, async { Err("open files".into()) }).await.unwrap_err();
        assert_eq!(retry.due - Instant::now(), Duration::from_secs(seconds));
        tokio::time::sleep_until(retry.due).await;
    }
    checks.run(path, LANDING_PROBE_BACKOFF, async { Ok(()) }).await.unwrap();
}

#[cfg(test)]
#[tokio::test(start_paused = true)]
async fn a_stop_ends_the_wait_between_open_file_probes() {
    let (stop, signal) = tokio::sync::watch::channel(false);
    let mut checks = OpenFileChecks::default();
    checks.stop_on(signal);
    checks.run(Path::new("first"), CLEANUP_MAINTENANCE_INTERVAL, async { Ok(()) }).await.unwrap();
    let started = tokio::time::Instant::now();
    let unreached = async { panic!("probed without the pacing gap") };
    let (waited, ()) = tokio::join!(
        checks.run(Path::new("second"), CLEANUP_MAINTENANCE_INTERVAL, unreached),
        async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            stop.send_replace(true);
        },
    );
    assert!(waited.unwrap_err().reason.contains("stopping"));
    assert_eq!(started.elapsed(), Duration::from_secs(1));
    // Later ones don't wait at all, and a refusal here isn't held against the folder.
    let unreached = async { panic!("probed without the pacing gap") };
    assert!(checks.run(Path::new("third"), CLEANUP_MAINTENANCE_INTERVAL, unreached).await.is_err());
    assert_eq!(started.elapsed(), Duration::from_secs(1));
    assert!(checks.state.lock().await.blocked.is_empty());
}
