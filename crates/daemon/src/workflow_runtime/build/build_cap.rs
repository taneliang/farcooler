//! A build folder's target is held to the workflow's `target_cap_gb` (ov-1776).
//!
//! Since ov-1768 a builder's `CARGO_TARGET_DIR` is `$FARCOOLER_BUILD_DIR/target` on the main disk. /tmp's 16 GB used to
//! bound a build by accident. On Dec 9 one reached 30 GB in 26 minutes against a 10 GB cap, and four builders took the disk
//! from 95 to 61 GB in 15 minutes, under the build floor. So while a Build or Review runs, the runner measures its
//! build folder about every half minute:
//!
//! - Past `TRIM_AT` of the cap, it removes the finished incremental sessions in it. A compiler that is running works
//!   in its own `-working` session, so the build carries on.
//! - Over the cap with nothing using the target, it clears the target, holding every `.cargo-lock` so no cargo starts
//!   meanwhile. The build carries on, and its next cargo command builds from scratch.
//! - A free lock doesn't say the target is unused: cargo lets go of it before it runs test binaries. So while a cargo
//!   building into the folder, or a process running from the target, is there, nothing is cleared. The runner looks
//!   again, and stops the step once the folder passes `WAIT_TO` of the cap.
//! - Over the cap while cargo builds in it (a lock is held), it stops the step, which fails saying why.
//! - Over the cap with more than the cap outside the target, which clearing it can't bring back under, or still over
//!   once it is cleared, it stops the step too, without clearing the target when that alone can't help.
//!
//! Each of these is said on the ticket. And a new build starts only if the floor stays free once every running build
//! and the new one have grown as far as they are allowed: `most(cap)`, which is `WAIT_TO` of the cap, since a target
//! in use may reach that before the step is stopped. A running build counts from its measured size. It is checked and
//! set aside in one step (`reserve_build`), since builds dispatched together each run on their own task.
use super::{Binding, Exec, digest, durable};
use crate::beneath::Folder;
use rustix::fs::{FileType, OFlags};
use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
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
/// The share of the cap up to which the runner waits for what is using the target before it can clear it.
const WAIT_TO: (u64, u64) = (5, 4);
/// How seldom a trim, a clear or a wait that let the build carry on is told on the ticket again.
const TRIM_NOTE_EVERY: Duration = Duration::from_secs(10 * 60);

/// Each running build folder's last measured size and its cap, shared by every copy of the engine.
#[derive(Clone, Default)]
pub(in crate::workflow_runtime) struct LiveBuilds(Arc<Mutex<BTreeMap<PathBuf, (u64, u64)>>>);

type Sizes = BTreeMap<PathBuf, (u64, u64)>;

/// The most a build folder under `cap` is allowed to reach before its step is stopped.
pub(in crate::workflow_runtime) fn most(cap: u64) -> u64 { cap.saturating_mul(WAIT_TO.0) / WAIT_TO.1 }

fn grown(sizes: &Sizes, base: &Path) -> u64 {
    sizes.iter().filter(|(dir, _)| dir.starts_with(base))
        .fold(0u64, |sum, (_, &(size, cap))| sum.saturating_add(most(cap).saturating_sub(size)))
}

impl LiveBuilds {
    fn lock(&self) -> std::sync::MutexGuard<'_, Sizes> { self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner) }
    fn insert(&self, sizes: &mut Sizes, dir: &Path, cap: u64) -> Reservation {
        sizes.insert(dir.to_path_buf(), (0, cap));
        Reservation { live: self.clone(), dir: dir.to_path_buf() }
    }
    /// Count `dir` as running, at nothing yet grown, whatever is free: for a step that can't be held.
    fn hold(&self, dir: &Path, cap: u64) -> Reservation { self.insert(&mut self.lock(), dir, cap) }
    /// Count `dir` as running if `free` covers `floor` besides what it and the folders under `base` may still grow.
    /// Both under one lock, so builds dispatched together each see those admitted before them.
    fn reserve(&self, base: &Path, dir: &Path, cap: u64, free: u64, floor: u64) -> Option<Reservation> {
        let mut sizes = self.lock();
        let need = floor.saturating_add(most(cap)).saturating_add(grown(&sizes, base));
        (free >= need).then(|| self.insert(&mut sizes, dir, cap))
    }
    /// A running folder's measured size. One no longer counted is not added back by a look that outlived it.
    fn measured(&self, dir: &Path, size: u64) {
        if let Some(entry) = self.lock().get_mut(dir) { entry.0 = size; }
    }
    /// What the running build folders under `base` may still grow: the most each may reach less its measured size.
    pub(in crate::workflow_runtime) fn reserved(&self, base: &Path) -> u64 { grown(&self.lock(), base) }
}

/// A build folder's place among the running ones. Dropped, the folder no longer counts as running.
pub(in crate::workflow_runtime) struct Reservation { live: LiveBuilds, dir: PathBuf }
impl Drop for Reservation {
    fn drop(&mut self) { self.live.lock().remove(&self.dir); }
}

/// A build folder watched while its step runs. Dropped, the watch ends and the folder's reservation goes with it.
pub(in crate::workflow_runtime) struct Watch { task: tokio::task::JoinHandle<()>, _reserved: Reservation }
impl Drop for Watch {
    fn drop(&mut self) { self.task.abort(); }
}

pub(in crate::workflow_runtime) fn gb(bytes: u64) -> String {
    let tenths = (bytes.saturating_mul(10) + GIB / 2) / GIB;
    if tenths % 10 == 0 { format!("{}", tenths / 10) } else { format!("{}.{}", tenths / 10, tenths % 10) }
}

/// Why a step was stopped: its build folder went over the cap while cargo was building in it.
pub(in crate::workflow_runtime) fn stopped_reason(size: u64, cap: u64) -> String {
    format!("The build folder ($FARCOOLER_BUILD_DIR) reached {} GB while cargo was building in it, over this machine's \
        {} GB target_cap_gb, so the runner stopped the step. Finished incremental caches were removed first. Build \
        fewer packages or targets at once (cargo -p), or raise target_cap_gb in the workflow's machine section. The \
        work stays in the worktree for the step's next attempt, a retry or a send-back.", gb(size), gb(cap))
}

/// Why a step was stopped: its build folder is over the cap outside its target, which the runner doesn't remove, so
/// clearing the target can't bring it back under.
pub(in crate::workflow_runtime) fn stopped_outside_reason(size: u64, outside: u64, cap: u64) -> String {
    format!("The build folder ($FARCOOLER_BUILD_DIR) reached {} GB, over this machine's {} GB target_cap_gb, and {} GB \
        of it is outside its target, which the runner does not remove, so it stopped the step. Remove what you no longer \
        need from $FARCOOLER_BUILD_DIR, or raise target_cap_gb in the workflow's machine section. The work stays in the \
        worktree for the step's next attempt, a retry or a send-back.", gb(size), gb(cap), gb(outside))
}

/// Why a step was stopped: its build folder is over the cap, and its target is there and couldn't be opened to clear it.
pub(in crate::workflow_runtime) fn stopped_unopened_reason(size: u64, cap: u64, why: &str) -> String {
    format!("The build folder ($FARCOOLER_BUILD_DIR) reached {} GB, over this machine's {} GB target_cap_gb, and the runner \
        couldn't open its target to clear it ({why}), so it stopped the step. The work stays in the worktree for the step's \
        next attempt, a retry or a send-back.", gb(size), gb(cap))
}

/// Why a step was stopped: its build folder stayed over the cap while something used its target, which couldn't be
/// cleared from under it.
pub(in crate::workflow_runtime) fn stopped_in_use_reason(size: u64, cap: u64, user: &str) -> String {
    format!("The build folder ($FARCOOLER_BUILD_DIR) reached {} GB, over this machine's {} GB target_cap_gb, while {user} \
        was using its target, so the runner couldn't clear it and stopped the step. Build or test fewer packages at once \
        (cargo -p), or raise target_cap_gb in the workflow's machine section. The work stays in the worktree for the \
        step's next attempt, a retry or a send-back.", gb(size), gb(cap))
}

/// What a step's build folder holds, in allocated bytes; `None` when it can't be read.
fn measure(dir: &Path) -> Option<u64> { super::disk_usage::total_bytes([dir.to_path_buf()]) }

/// Every folder in `target` that may be a profile's, by its path there: `debug`, and `<triple>/debug` for a cross build.
/// One that `is_profile` says is, isn't looked into further.
fn profiles(target: &Folder, is_profile: impl Fn(&Folder) -> bool) -> Vec<(PathBuf, Folder)> {
    let mut found = Vec::new();
    for name in target.names().unwrap_or_default() {
        let Ok(child) = target.folder(&name) else { continue };
        if is_profile(&child) { found.push((name.into(), child)); continue; }
        for inner in child.names().unwrap_or_default() {
            if let Ok(folder) = child.folder(&inner) && is_profile(&folder) { found.push((Path::new(&name).join(&inner), folder)); }
        }
    }
    found
}

/// Remove every finished incremental session in `target`, leaving the `-working` ones running compilers are using.
/// A compiler that starts next begins a fresh session in their place.
fn trim_incremental(target: &Folder) {
    let incremental = OsStr::new("incremental");
    for (_, profile) in profiles(target, |folder| folder.is_folder(incremental)) {
        let Ok(crates) = profile.folder(incremental) else { continue };
        for krate in crates.names().unwrap_or_default() {
            let Ok(sessions) = crates.folder(&krate) else { continue };
            for session in sessions.names().unwrap_or_default() {
                let name = session.to_string_lossy();
                if name.starts_with("s-") && !name.ends_with("-working") && sessions.is_folder(&session) { let _ = sessions.remove(&session); }
            }
        }
    }
}

/// Every profile's cargo locks in `target`, by their paths there: `.cargo-lock`, and the `.cargo-build-lock` and
/// `.cargo-artifact-lock` newer cargo keeps beside it. Each is with its file, where that opens.
fn cargo_locks(target: &Folder) -> Vec<(PathBuf, Option<std::fs::File>)> {
    let in_profile = |profile: &Folder| -> Vec<OsString> {
        profile.names().unwrap_or_default().into_iter().filter(|name| {
            let text = name.to_string_lossy();
            text.starts_with(".cargo-") && text.ends_with("lock") && profile.kind(name).is_ok_and(|kind| kind == FileType::RegularFile)
        }).collect()
    };
    profiles(target, |folder| !in_profile(folder).is_empty()).into_iter().flat_map(|(path, profile)| {
        in_profile(&profile).into_iter().map(|name| (path.join(&name), profile.file(&name, OFlags::RDWR, 0).ok())).collect::<Vec<_>>()
    }).collect()
}

/// What an attempt to clear a target did. Only `Done` removed anything.
enum Clear { Done, CargoBuilding, InUse(String) }

/// Clear `target`, that of the build folder `dir`, if nothing is using it: every profile's lock is taken, and held while
/// the processes are looked at and while everything but the locks is removed, so no cargo starts in a half-cleared folder.
fn clear_if_idle(dir: &Path, target: &Folder) -> Clear {
    use rustix::fs::{FlockOperation, flock};
    let (mut keep, mut held) = (Vec::new(), Vec::new());
    for (path, file) in cargo_locks(target) {
        keep.push(path);
        let Some(file) = file else { continue };
        if flock(&file, FlockOperation::NonBlockingLockExclusive).is_err() { return Clear::CargoBuilding; }
        held.push(file);
    }
    if let Some(user) = crate::proc_table::build_output_user(dir) { return Clear::InUse(user); }
    clear_keeping(target, Path::new(""), &keep);
    drop(held);
    Clear::Done
}

/// Remove what is in `folder`, which is at `at` in the target, but the files `keep` names by their paths there.
fn clear_keeping(folder: &Folder, at: &Path, keep: &[PathBuf]) {
    for name in folder.names().unwrap_or_default() {
        let path = at.join(&name);
        if keep.contains(&path) { continue; }
        if keep.iter().any(|kept| kept.starts_with(&path)) {
            if let Ok(inner) = folder.folder(&name) { clear_keeping(&inner, &path, keep); }
            continue;
        }
        #[cfg(test)]
        tests::BEFORE_REMOVAL.with_borrow_mut(|before| if let Some(before) = before { before(&path) });
        let _ = folder.remove(&name);
    }
}

/// What one look at a build folder over its trim line did.
#[derive(Debug, PartialEq, Eq)]
pub(in crate::workflow_runtime) enum Look {
    /// Under the line: nothing done.
    Fine(u64),
    /// Finished incremental sessions were removed, from the first size to the second, and the build carries on.
    Trimmed(u64, u64),
    /// Still over the cap with nothing using the target: it was cleared, from the first size to the second.
    Cleared(u64, u64),
    /// Over the cap, at most `WAIT_TO` of it, while the named process uses the target: nothing is cleared yet.
    InUse(u64, String),
    /// Past that while the named process uses the target: the step is to stop.
    OverInUse(u64, String),
    /// Over the cap while cargo builds: the step is to stop.
    Over(u64),
    /// Over the cap at the first size with the second outside the target, so clearing it can't help, or still over the
    /// cap once it was cleared: the step is to stop.
    OverOutside(u64, u64),
    /// Over the cap with a target that is there and couldn't be opened, and why: it isn't cleared, and the step is to stop.
    OverUnopened(u64, String),
}

/// Measure `dir`, and hold it to `cap`: trim, clear or say it is over. `None` when it can't be read.
pub(in crate::workflow_runtime) fn look(dir: &Path, cap: u64) -> Option<Look> {
    let size = measure(dir)?;
    if size.saturating_mul(TRIM_AT.1) <= cap.saturating_mul(TRIM_AT.0) { return Some(Look::Fine(size)); }
    // Opened once: the step is still running, and can put a link in the target's place, or in that of a folder in it, at
    // any moment. What is trimmed and cleared is this one, through no link.
    let target = Folder::at(&dir.join("target"));
    if let Ok(target) = &target { trim_incremental(target); }
    let trimmed = measure(dir)?;
    if trimmed <= cap { return Some(if trimmed < size { Look::Trimmed(size, trimmed) } else { Look::Fine(trimmed) }); }
    // Clearing the target can't bring back what is outside it: stop, and leave the target the build still needs.
    let outside = |total: u64| total.saturating_sub(measure(&dir.join("target")).unwrap_or(0));
    if outside(trimmed) > cap { return Some(Look::OverOutside(trimmed, outside(trimmed))); }
    let clear = match &target {
        Ok(target) => clear_if_idle(dir, target),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Clear::Done,
        Err(error) => return Some(Look::OverUnopened(trimmed, error.to_string())),
    };
    match clear {
        Clear::Done => {}
        Clear::CargoBuilding => return Some(Look::Over(trimmed)),
        Clear::InUse(user) if trimmed.saturating_mul(WAIT_TO.1) <= cap.saturating_mul(WAIT_TO.0) =>
            return Some(Look::InUse(trimmed, user)),
        Clear::InUse(user) => return Some(Look::OverInUse(trimmed, user)),
    }
    let cleared = measure(dir)?;
    if cleared > cap { return Some(Look::OverOutside(cleared, outside(cleared))); }
    Some(Look::Cleared(size, cleared))
}

impl Exec {
    /// The cap this run's workflow sets for a build folder, else this machine's default.
    pub(in crate::workflow_runtime) fn target_cap_bytes(&self) -> u64 {
        #[cfg(test)]
        if let Some(bytes) = self.seams.target_cap_bytes { return bytes; }
        self.cap_of(self.machine.as_ref())
    }

    /// The cap `workspace` has published, for `workflow get`.
    pub(in crate::workflow_runtime) fn published_cap_bytes(&self, workspace: &str) -> u64 {
        #[cfg(test)]
        if let Some(bytes) = self.seams.target_cap_bytes { return bytes; }
        if !self.service_mode { return self.target_cap_bytes(); }
        self.cap_of(super::machine_limits::published(&self.store, workspace).as_ref())
    }

    fn cap_of(&self, machine: Option<&farcooler_workflow::machine::Machine>) -> u64 {
        machine.cloned().unwrap_or_default().resolved(&self.machine_size).target_cap_gb.value.saturating_mul(GIB)
    }

    /// What the running build folders may still grow to reach the most they are allowed, set aside from the free space a new build
    /// or seed needs.
    pub(in crate::workflow_runtime) fn reserved_for_builds(&self) -> u64 {
        self.build_base().map_or(0, |base| self.live_builds.reserved(&base))
    }

    fn build_cap_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.build-cap", digest(&binding.effect)))
    }

    /// Why the runner stopped this step for its build folder's size, if it did.
    pub(in crate::workflow_runtime) fn build_cap_stop(&self, binding: &Binding) -> Option<String> {
        self.bytes(&self.build_cap_path(binding)).ok().and_then(|raw| String::from_utf8(raw).ok()).filter(|reason| !reason.is_empty())
    }

    /// Admit a build whose folder is `dir`: set aside the most it may reach if the floor stays free besides that and
    /// what the running ones may still grow, or else say how much is free.
    pub(in crate::workflow_runtime) fn reserve_build(&self, dir: &Path, tree: &Path) -> super::Result<std::result::Result<Reservation, u64>> {
        let free = self.available_bytes(tree)?;
        let base = self.build_base()?;
        Ok(self.live_builds.reserve(&base, dir, self.target_cap_bytes(), free, self.disk_floor().min_free()).ok_or(free))
    }

    /// Watch `dir`, a step's build folder, while the step runs: hold it to the cap, say what was done on the ticket,
    /// and send `stop` once the step must end. It counts as running for `reserved_for_builds` until the watch is dropped:
    /// by the reservation it was admitted with, or one made now for a step that wasn't held for space.
    pub(in crate::workflow_runtime) fn watch_build_cap(&self, binding: &Binding, dir: &Path, reserved: Option<Reservation>,
        stop: tokio::sync::watch::Sender<bool>) -> Watch {
        let cap = self.target_cap_bytes();
        let (exec, binding, dir_owned) = (self.clone(), binding.clone(), dir.to_path_buf());
        let reserved = reserved.unwrap_or_else(|| self.live_builds.hold(dir, cap));
        let task = tokio::spawn(async move {
            let (mut told, mut cleared_told, mut waiting_told): (Option<Instant>, Option<Instant>, Option<Instant>) =
                (None, None, None);
            loop {
                let path = dir_owned.clone();
                let looked = tokio::task::spawn_blocking(move || look(&path, cap)).await.ok().flatten();
                let say = |kind, line: String| exec.note_build_cap(&binding, kind, &line);
                // A trim, a clear or a wait that let the build carry on is told at most every TRIM_NOTE_EVERY.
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
                                with nothing using its target: the runner cleared it ({} GB now). The build carries \
                                on; its next cargo command builds from scratch.", gb(from), gb(cap), gb(to)));
                        }
                        (to, None)
                    }
                    Some(Look::InUse(size, user)) => {
                        if due(&mut waiting_told) {
                            say(Progress, format!("The build folder reached {} GB, over this machine's {} GB target_cap_gb, \
                                while {user} uses its target: the runner waits to clear it, and stops the step if it passes \
                                {} GB.", gb(size), gb(cap), gb(most(cap))));
                        }
                        (size, None)
                    }
                    Some(Look::Over(size)) => (size, Some(stopped_reason(size, cap))),
                    Some(Look::OverInUse(size, user)) => (size, Some(stopped_in_use_reason(size, cap, &user))),
                    Some(Look::OverUnopened(size, why)) => (size, Some(stopped_unopened_reason(size, cap, &why))),
                    Some(Look::OverOutside(size, outside)) => (size, Some(stopped_outside_reason(size, outside, cap))),
                };
                exec.live_builds.measured(&dir_owned, size);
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
        Watch { task, _reserved: reserved }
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
