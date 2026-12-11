//! A build folder's target is held to the workflow's `target_cap_gb` (ov-1776).
//!
//! Since ov-1768 a builder's `CARGO_TARGET_DIR` is `$FARCOOLER_BUILD_DIR/target` on the main disk. /tmp's 16 GB used to
//! bound a build by accident. On Dec 9 one reached 30 GB in 26 minutes against a 10 GB cap, and four builders took the disk
//! from 95 to 61 GB in 15 minutes, under the build floor. So while a Build or Review runs, the runner measures its
//! build folder about every half minute:
//!
//! - Past `TRIM_AT` of the cap, it removes the finished incremental sessions in it. A compiler that is running works
//!   in its own `-working` session, so the build carries on.
//! - Over the cap with no cargo holding the folder's `.cargo-lock`, it clears the target, holding those locks so no cargo
//!   starts meanwhile. The build carries on, and its next cargo command builds from scratch.
//! - Over the cap while cargo builds in it, it stops the step, which fails saying why.
//! - Over the cap with more than the cap outside the target, which clearing it can't bring back under, or still over
//!   once it is cleared, it stops the step too, without clearing the target when that alone can't help.
//!
//! Each of these is said on the ticket. And a new build starts only if the space the running builds may still take,
//! each from its measured size up to its cap, leaves the floor free (`reserved`).
use super::{Binding, Exec, digest, durable};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const GIB: u64 = 1024 * 1024 * 1024;
/// How often a running build folder is measured. On Dec 9 a build grew about 1.2 GB a minute.
#[cfg(not(test))]
const LOOK: Duration = Duration::from_secs(30);
#[cfg(test)]
const LOOK: Duration = Duration::from_millis(50);
/// The share of the cap past which finished incremental sessions are removed, before the cap is reached.
const TRIM_AT: (u64, u64) = (4, 5);
/// How seldom a trim or a clear that let the build carry on is told on the ticket again.
const TRIM_NOTE_EVERY: Duration = Duration::from_secs(10 * 60);

/// Each running build folder's last measured size and its cap, shared by every copy of the engine.
#[derive(Clone, Default)]
pub(super) struct LiveBuilds(Arc<Mutex<BTreeMap<PathBuf, (u64, u64)>>>);

impl LiveBuilds {
    fn set(&self, dir: &Path, size: u64, cap: u64) {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(dir.to_path_buf(), (size, cap));
    }
    fn forget(&self, dir: &Path) {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(dir);
    }
    /// What the running build folders under `base` may still grow: each one's cap less its measured size.
    pub(super) fn reserved(&self, base: &Path) -> u64 {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter()
            .filter(|(dir, _)| dir.starts_with(base))
            .fold(0u64, |sum, (_, &(size, cap))| sum.saturating_add(cap.saturating_sub(size)))
    }
}

/// A build folder watched while its step runs. Dropped, the watch ends and the folder no longer counts as running.
pub(super) struct Watch { task: tokio::task::JoinHandle<()>, live: LiveBuilds, dir: PathBuf }
impl Drop for Watch {
    fn drop(&mut self) {
        self.task.abort();
        self.live.forget(&self.dir);
    }
}

fn gb(bytes: u64) -> String {
    let tenths = (bytes.saturating_mul(10) + GIB / 2) / GIB;
    if tenths % 10 == 0 { format!("{}", tenths / 10) } else { format!("{}.{}", tenths / 10, tenths % 10) }
}

/// Why a step was stopped: its build folder went over the cap while cargo was building in it.
pub(super) fn stopped_reason(size: u64, cap: u64) -> String {
    format!("The build folder ($FARCOOLER_BUILD_DIR) reached {} GB while cargo was building in it, over this machine's \
        {} GB target_cap_gb, so the runner stopped the step. Finished incremental caches were removed first. Build \
        fewer packages or targets at once (cargo -p), or raise target_cap_gb in the workflow's machine section. The \
        work stays in the worktree for the step's next attempt, a retry or a send-back.", gb(size), gb(cap))
}

/// Why a step was stopped: its build folder is over the cap outside its target, which the runner doesn't remove, so
/// clearing the target can't bring it back under.
pub(super) fn stopped_outside_reason(size: u64, outside: u64, cap: u64) -> String {
    format!("The build folder ($FARCOOLER_BUILD_DIR) reached {} GB, over this machine's {} GB target_cap_gb, and {} GB \
        of it is outside its target, which the runner does not remove, so it stopped the step. Remove what you no longer \
        need from $FARCOOLER_BUILD_DIR, or raise target_cap_gb in the workflow's machine section. The work stays in the \
        worktree for the step's next attempt, a retry or a send-back.", gb(size), gb(cap), gb(outside))
}

/// What a step's build folder holds, in allocated bytes; `None` when it can't be read.
fn measure(dir: &Path) -> Option<u64> { super::disk_usage::total_bytes([dir.to_path_buf()]) }

/// The `incremental` folders of every profile in `target`: `target/debug/incremental`, and
/// `target/<triple>/debug/incremental` for a cross build.
fn incremental_folders(target: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let Ok(children) = std::fs::read_dir(target) else { return found };
    for child in children.flatten().map(|e| e.path()).filter(|p| p.is_dir() && !p.is_symlink()) {
        if child.join("incremental").is_dir() { found.push(child.join("incremental")); continue; }
        if let Ok(grandchildren) = std::fs::read_dir(&child) {
            found.extend(grandchildren.flatten().map(|e| e.path().join("incremental")).filter(|p| p.is_dir() && !p.is_symlink()));
        }
    }
    found
}

/// Remove every finished incremental session in `target`, leaving the `-working` ones running compilers are using.
/// A compiler that starts next begins a fresh session in their place.
fn trim_incremental(target: &Path) {
    for incremental in incremental_folders(target) {
        let Ok(crates) = std::fs::read_dir(&incremental) else { continue };
        for krate in crates.flatten().map(|e| e.path()).filter(|p| p.is_dir() && !p.is_symlink()) {
            let Ok(sessions) = std::fs::read_dir(&krate) else { continue };
            for session in sessions.flatten() {
                let name = session.file_name().to_string_lossy().into_owned();
                let path = session.path();
                if name.starts_with("s-") && !name.ends_with("-working") && path.is_dir() && !path.is_symlink() {
                    let _ = std::fs::remove_dir_all(&path);
                }
            }
        }
    }
}

/// Every profile's `.cargo-lock` in `target`.
fn cargo_locks(target: &Path) -> Vec<PathBuf> {
    let mut locks = Vec::new();
    let Ok(children) = std::fs::read_dir(target) else { return locks };
    for child in children.flatten().map(|e| e.path()).filter(|p| p.is_dir() && !p.is_symlink()) {
        if child.join(".cargo-lock").is_file() { locks.push(child.join(".cargo-lock")); continue; }
        if let Ok(grandchildren) = std::fs::read_dir(&child) {
            locks.extend(grandchildren.flatten().map(|e| e.path().join(".cargo-lock")).filter(|p| p.is_file()));
        }
    }
    locks
}

/// Clear `target` if no cargo is building in it: every profile's lock is taken, and held while everything but the
/// locks is removed, so no cargo starts in a half-cleared folder. False, with nothing removed, when cargo holds one.
fn clear_if_idle(target: &Path) -> bool {
    use rustix::fs::{FlockOperation, flock};
    let locks = cargo_locks(target);
    let mut held = Vec::new();
    for lock in &locks {
        let Ok(file) = std::fs::OpenOptions::new().read(true).write(true).open(lock) else { continue };
        if flock(&file, FlockOperation::NonBlockingLockExclusive).is_err() { return false; }
        held.push(file);
    }
    clear_keeping(target, &locks);
    drop(held);
    true
}

fn clear_keeping(dir: &Path, keep: &[PathBuf]) {
    let Ok(children) = std::fs::read_dir(dir) else { return };
    for path in children.flatten().map(|e| e.path()) {
        if keep.contains(&path) { continue; }
        let is_dir = path.symlink_metadata().is_ok_and(|m| m.is_dir());
        if is_dir && keep.iter().any(|k| k.starts_with(&path)) { clear_keeping(&path, keep); }
        else if is_dir { let _ = std::fs::remove_dir_all(&path); }
        else { let _ = std::fs::remove_file(&path); }
    }
}

/// What one look at a build folder over its trim line did.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Look {
    /// Under the line: nothing done.
    Fine(u64),
    /// Finished incremental sessions were removed, from the first size to the second, and the build carries on.
    Trimmed(u64, u64),
    /// Still over the cap with cargo idle: the target was cleared, from the first size to the second.
    Cleared(u64, u64),
    /// Over the cap while cargo builds: the step is to stop.
    Over(u64),
    /// Over the cap at the first size with the second outside the target, so clearing it can't help, or still over the
    /// cap once it was cleared: the step is to stop.
    OverOutside(u64, u64),
}

/// Measure `dir`, and hold it to `cap`: trim, clear or say it is over. `None` when it can't be read.
pub(super) fn look(dir: &Path, cap: u64) -> Option<Look> {
    let size = measure(dir)?;
    if size.saturating_mul(TRIM_AT.1) <= cap.saturating_mul(TRIM_AT.0) { return Some(Look::Fine(size)); }
    let target = dir.join("target");
    trim_incremental(&target);
    let trimmed = measure(dir)?;
    if trimmed <= cap { return Some(if trimmed < size { Look::Trimmed(size, trimmed) } else { Look::Fine(trimmed) }); }
    // Clearing the target can't bring back what is outside it: stop, and leave the target the build still needs.
    let outside = |total: u64| total.saturating_sub(measure(&target).unwrap_or(0));
    if outside(trimmed) > cap { return Some(Look::OverOutside(trimmed, outside(trimmed))); }
    if !clear_if_idle(&target) { return Some(Look::Over(trimmed)); }
    let cleared = measure(dir)?;
    if cleared > cap { return Some(Look::OverOutside(cleared, outside(cleared))); }
    Some(Look::Cleared(size, cleared))
}

impl Exec {
    /// The cap this run's workflow sets for a build folder, else this machine's default.
    pub(super) fn target_cap_bytes(&self) -> u64 {
        #[cfg(test)]
        if let Some(bytes) = self.target_cap_bytes { return bytes; }
        self.machine.clone().unwrap_or_default().resolved(&self.machine_size).target_cap_gb.value.saturating_mul(GIB)
    }

    /// What the running build folders may still grow to reach their caps, set aside from the free space a new build
    /// or seed needs.
    pub(super) fn reserved_for_builds(&self) -> u64 {
        self.build_base().map_or(0, |base| self.live_builds.reserved(&base))
    }

    fn build_cap_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.build-cap", digest(&binding.effect)))
    }

    /// Why the runner stopped this step for its build folder's size, if it did.
    pub(super) fn build_cap_stop(&self, binding: &Binding) -> Option<String> {
        std::fs::read_to_string(self.build_cap_path(binding)).ok().filter(|reason| !reason.is_empty())
    }

    /// Watch `dir`, a step's build folder, while the step runs: hold it to the cap, say what was done on the ticket,
    /// and send `stop` once the step must end. It counts as running for `reserved_for_builds` until the watch is dropped.
    pub(super) fn watch_build_cap(&self, binding: &Binding, dir: &Path, stop: tokio::sync::watch::Sender<bool>) -> Watch {
        let cap = self.target_cap_bytes();
        let (exec, binding, dir_owned) = (self.clone(), binding.clone(), dir.to_path_buf());
        let live = self.live_builds.clone();
        // Counted from the start, at nothing yet grown, so builds launched together each reserve their whole cap.
        live.set(dir, 0, cap);
        let task = tokio::spawn(async move {
            let (mut told, mut cleared_told): (Option<Instant>, Option<Instant>) = (None, None);
            loop {
                let path = dir_owned.clone();
                let looked = tokio::task::spawn_blocking(move || look(&path, cap)).await.ok().flatten();
                let say = |kind, line: String| exec.note_build_cap(&binding, kind, &line);
                // A trim or a clear that let the build carry on is told at most every TRIM_NOTE_EVERY.
                let due = |at: &mut Option<Instant>| {
                    let due = at.is_none_or(|at| at.elapsed() >= TRIM_NOTE_EVERY);
                    if due { *at = Some(Instant::now()); }
                    due
                };
                use farcooler_store::models::NoteKind::{Finding, Progress};
                let (size, reason) = match looked {
                    None => { tokio::time::sleep(LOOK).await; continue; }
                    Some(Look::Fine(size)) => (size, None),
                    Some(Look::Trimmed(from, to)) => {
                        if due(&mut told) {
                            say(Progress, format!("The build folder reached {} GB, near this machine's {} GB target_cap_gb: \
                                the runner removed its finished incremental caches ({} GB now), and the build carries on.",
                                gb(from), gb(cap), gb(to)));
                        }
                        (to, None)
                    }
                    Some(Look::Cleared(from, to)) => {
                        if due(&mut cleared_told) {
                            say(Progress, format!("The build folder reached {} GB, over this machine's {} GB target_cap_gb, \
                                with no cargo running in it: the runner cleared its target ({} GB now). The build carries \
                                on; its next cargo command builds from scratch.", gb(from), gb(cap), gb(to)));
                        }
                        (to, None)
                    }
                    Some(Look::Over(size)) => (size, Some(stopped_reason(size, cap))),
                    Some(Look::OverOutside(size, outside)) => (size, Some(stopped_outside_reason(size, outside, cap))),
                };
                exec.live_builds.set(&dir_owned, size, cap);
                if let Some(reason) = reason {
                    if let Err(error) = durable(&exec.build_cap_path(&binding), reason.as_bytes()) {
                        tracing::warn!(%error, "could not record why the build was stopped");
                    }
                    say(Finding, reason);
                    let _ = stop.send(true);
                    return;
                }
                tokio::time::sleep(LOOK).await;
            }
        });
        Watch { task, live, dir: dir.to_path_buf() }
    }

    fn note_build_cap(&self, binding: &Binding, kind: farcooler_store::models::NoteKind, line: &str) {
        tracing::info!(item = %binding.effect.item, "{line}");
        let Ok(Some(task)) = self.store.workflow_item_task(&binding.workspace, &binding.effect.item) else { return };
        if let Err(error) = self.store.add_note(task, kind, farcooler_store::models::Actor::Runner, line, serde_json::json!({})) {
            tracing::warn!(%error, "could not note the build folder's cap on the ticket");
        }
    }
}

#[cfg(test)]
#[path = "build_cap_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "build_cap_carson.rs"]
mod carson;
