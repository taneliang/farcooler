//! Scratch folders that no run owns are removed within an hour (ov-1528, ov-1738).
//!
//! A recorded folder is released by its cleanup record (`owned_directories`). Once that record is done
//! nothing names the folder, yet a straggler can make it again and fill it: 4.8 GB sat in /tmp until a
//! landing gate ran out of room. This sweep takes a folder with the engine's own scratch name that no
//! pending record names, with nothing in it changed for half an hour, and that no process uses: none
//! has a file open there, and none names it in its environment or command line. The last is what
//! protects a live step of another engine on this machine, whose records this one can't read.
use super::owned_directories::{BUILD_PREFIX, SCRATCH_HEX, SCRATCH_PREFIX, output_bytes};
use super::{Exec, Result};
use std::collections::BTreeSet;
use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Folders per open-file check, well inside the argument limit. A thousand take about half a second.
const BATCH: usize = 500;
/// How long nothing in an unowned folder may have changed before it goes.
const IDLE: Duration = Duration::from_secs(30 * 60);
/// With `IDLE`, an unowned folder is gone well within an hour.
pub(in crate::workflow_runtime) const SWEEP_INTERVAL: Duration = Duration::from_secs(10 * 60);

struct Candidate {
    path: PathBuf,
    device: u64,
    inode: u64,
    empty: bool,
}

impl Exec {
    /// One sweep as the runner makes it, keeping every folder a pending record names.
    pub(in crate::workflow_runtime) async fn sweep_scratch(&self) -> Result<usize> {
        if !self.store.workflow_cleanup_has_authority()? { return Ok(0); }
        self.sweep_unowned_scratch(&self.recorded_paths()?, SystemTime::now()).await
    }

    fn recorded_paths(&self) -> Result<BTreeSet<PathBuf>> {
        Ok(self.store.workflow_pending_output_paths()?.into_iter().map(PathBuf::from).collect())
    }

    /// Remove the scratch folders, idle at `at`, that neither `keep` nor a record names and no process
    /// uses. When a check can't answer, what it was asked about stays.
    pub(in crate::workflow_runtime) async fn sweep_unowned_scratch(&self, keep: &BTreeSet<PathBuf>, at: SystemTime) -> Result<usize> {
        // A step's build folder (ov-1768) lives on the main disk, apart from its scratch.
        let mut bases = vec![self.scratch_base()?];
        let build = self.build_base()?;
        if !bases.contains(&build) { bases.push(build); }
        let mut candidates = tokio::task::spawn_blocking(move || {
            let mut found = Vec::new();
            for base in &bases {
                match idle_scratch(base, at) {
                    Ok(more) => found.extend(more),
                    // A build base that was never made holds nothing.
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
            found.sort_by(|a, b| a.path.cmp(&b.path));
            Ok(found)
        }).await.map_err(std::io::Error::other)??;
        candidates.retain(|candidate| !keep.contains(&candidate.path));
        if candidates.is_empty() { return Ok(0); }
        let paths: Vec<_> = candidates.iter().map(|candidate| candidate.path.clone()).collect();
        let named = match named_by_processes(paths).await {
            Ok(named) => named,
            Err(error) => {
                tracing::warn!(%error, "kept scratch folders: could not read the process list");
                return Ok(0);
            }
        };
        candidates.retain(|candidate| !named.contains(&candidate.path));
        let (empty, full): (Vec<_>, Vec<_>) = candidates.into_iter().partition(|candidate| candidate.empty);
        let mut removed = 0;
        for batch in empty.chunks(BATCH) {
            let asked: Vec<_> = batch.iter().map(|candidate| candidate.path.clone()).collect();
            let held = match self.held_folders(&asked).await {
                Ok(held) => held,
                Err(reason) => {
                    tracing::warn!(%reason, folders = batch.len(), "kept empty scratch folders");
                    continue;
                }
            };
            let free: Vec<_> = asked.into_iter().filter(|path| !held.contains(path)).collect();
            removed += tokio::task::spawn_blocking(move || {
                // `remove_dir` refuses a folder that gained a file since it was listed.
                free.iter().filter(|path| std::fs::remove_dir(path).is_ok()).count()
            }).await.map_err(std::io::Error::other)?;
        }
        for candidate in full {
            if let Err(reason) = self.scratch_open_files(&candidate.path).await {
                tracing::debug!(path = ?candidate.path, %reason, "kept a scratch folder");
                continue;
            }
            // The checks take a while: a step may have recorded this name since.
            if !self.store.workflow_cleanup_has_authority()? { break; }
            if self.recorded_paths()?.contains(&candidate.path) { continue; }
            let path = candidate.path.clone();
            match tokio::task::spawn_blocking(move || remove(&candidate, at)).await.map_err(std::io::Error::other)? {
                Ok(Some(bytes)) => {
                    tracing::info!(?path, bytes, "removed a scratch folder no run owns");
                    removed += 1;
                }
                Ok(None) => {}
                Err(error) => tracing::warn!(?path, %error, "could not remove a scratch folder no run owns"),
            }
        }
        Ok(removed)
    }
}

/// The engine's scratch name for any engine root: the prefix and the start of a digest, or, before ov-1604,
/// a whole one.
fn engine_scratch_name(name: &str) -> bool {
    let hex = |text: &str, length: usize| text.len() == length && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    name.strip_prefix(SCRATCH_PREFIX).is_some_and(|rest|
        hex(rest, SCRATCH_HEX) || rest.strip_prefix("wf1-").is_some_and(|whole| hex(whole, 64)))
        || name.strip_prefix(BUILD_PREFIX).is_some_and(|rest| hex(rest, SCRATCH_HEX))
}

/// Real folders of this user's, with a scratch name and nothing changed in them for `IDLE`. No links.
fn idle_scratch(base: &Path, at: SystemTime) -> std::io::Result<Vec<Candidate>> {
    let user = rustix::process::geteuid().as_raw();
    let mut found = Vec::new();
    for entry in std::fs::read_dir(base)? {
        let Ok(entry) = entry else { continue };
        if !entry.file_name().to_str().is_some_and(engine_scratch_name) { continue; }
        let path = entry.path();
        let Ok(metadata) = path.symlink_metadata() else { continue };
        if !metadata.is_dir() || metadata.uid() != user || !idle(&path, metadata.dev(), at).unwrap_or(false) { continue; }
        let Ok(mut entries) = std::fs::read_dir(&path) else { continue };
        found.push(Candidate { empty: entries.next().is_none(), path, device: metadata.dev(), inode: metadata.ino() });
    }
    found.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(found)
}

/// Whether neither `path` nor anything under it has changed for `IDLE`. Links aren't followed, and a
/// mount inside is an error.
fn idle(path: &Path, device: u64, at: SystemTime) -> std::io::Result<bool> {
    let metadata = path.symlink_metadata()?;
    if metadata.dev() != device { return Err(std::io::Error::other("output crosses a filesystem boundary")); }
    if !at.duration_since(metadata.modified()?).is_ok_and(|quiet| quiet >= IDLE) { return Ok(false); }
    if metadata.is_dir() {
        for entry in std::fs::read_dir(path)? {
            if !idle(&entry?.path(), device, at)? { return Ok(false); }
        }
    }
    Ok(true)
}

/// Delete a folder that is still the one listed and still idle, and say how many bytes it held.
fn remove(candidate: &Candidate, at: SystemTime) -> std::io::Result<Option<u64>> {
    let metadata = candidate.path.symlink_metadata()?;
    if !metadata.is_dir() || (metadata.dev(), metadata.ino()) != (candidate.device, candidate.inode)
        || !idle(&candidate.path, candidate.device, at)? { return Ok(None); }
    let bytes = output_bytes(&candidate.path, candidate.device)?;
    std::fs::remove_dir_all(&candidate.path)?;
    Ok(Some(bytes))
}

/// Which of `paths` some process of this user names in its environment or command line.
#[cfg(target_os = "linux")]
async fn named_by_processes(paths: Vec<PathBuf>) -> std::io::Result<BTreeSet<PathBuf>> {
    tokio::task::spawn_blocking(move || {
        let mut named = BTreeSet::new();
        for entry in std::fs::read_dir("/proc")? {
            let Ok(entry) = entry else { continue };
            if !entry.file_name().as_bytes().iter().all(u8::is_ascii_digit) { continue; }
            // Another user's process, or one that has just exited, can't be read.
            for file in ["environ", "cmdline"] {
                if let Ok(text) = std::fs::read(entry.path().join(file)) { mentions(&text, &paths, &mut named); }
            }
        }
        Ok(named)
    }).await.map_err(std::io::Error::other)?
}

#[cfg(not(target_os = "linux"))]
async fn named_by_processes(paths: Vec<PathBuf>) -> std::io::Result<BTreeSet<PathBuf>> {
    // `-E` adds each process's environment on macOS, though not that of Apple's own protected programs:
    // those are seen by their command line, working directory or open files.
    let output = tokio::process::Command::new("/bin/ps").args(["-axEww", "-o", "command="]).kill_on_drop(true).output();
    let output = tokio::time::timeout(Duration::from_secs(60), output).await.map_err(std::io::Error::other)??;
    if !output.status.success() { return Err(std::io::Error::other("ps failed")); }
    let mut named = BTreeSet::new();
    mentions(&output.stdout, &paths, &mut named);
    Ok(named)
}

fn mentions(text: &[u8], paths: &[PathBuf], named: &mut BTreeSet<PathBuf>) {
    for path in paths {
        let needle = path.as_os_str().as_bytes();
        if !named.contains(path) && text.windows(needle.len()).any(|window| window == needle) {
            named.insert(path.clone());
        }
    }
}

#[cfg(test)]
mod tests;
