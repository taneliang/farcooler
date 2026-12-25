//! Scratch and gate logs have an explicit owner in the cleanup outbox.
use super::{Binding, CodingCommand, EffectKind, Error, Exec, Phase, Result, StageKind, adapters, digest, now};
use farcooler_workflow::cleanup::{CleanupEffect, CleanupResult, OwnedDirectory};
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Path, PathBuf};

const LOG_RETENTION_MS: i64 = 7 * 24 * 60 * 60 * 1_000;
/// An uncertain owner's directory is an orphan this long after it was recorded (or its retention ended).
pub(in crate::workflow_runtime) const ORPHAN_AGE_MS: i64 = 24 * 60 * 60 * 1_000;
pub(in crate::workflow_runtime) const DIRECTORY_INTERRUPTED: &str = "directory cleanup interrupted; bytes freed unknown";
pub(in crate::workflow_runtime) const SCRATCH_PREFIX: &str = "farcooler-scratch-";
/// Hex digits in a scratch folder's name.
pub(in crate::workflow_runtime) const SCRATCH_HEX: usize = 16;
pub(in crate::workflow_runtime) const SCRATCH_ENV: &str = "FARCOOLER_SCRATCH";
/// Where a Build or Review's large output goes: on the main disk, not the 16 GB RAM-backed /tmp (ov-1768).
pub(in crate::workflow_runtime) const BUILD_ENV: &str = "FARCOOLER_BUILD_DIR";
pub(in crate::workflow_runtime) const BUILD_PREFIX: &str = "farcooler-build-";
pub(in crate::workflow_runtime) const SCRATCH_PROMPT: &str = "Put large build output in `$FARCOOLER_BUILD_DIR`, on the main disk: `CARGO_TARGET_DIR` already points into it, so leave it set. Put small temporary files in `$FARCOOLER_SCRATCH`. Never create build folders elsewhere under `/tmp` or `/private/tmp`, which is a small RAM-backed disk. `LIMA_HOME` and `COLIMA_HOME` point into the scratch, so leave them set. The engine stops VMs kept there and clears both directories when the step ends."; // tmp-exempt: tells an agent where not to build

impl Exec {
    pub(in crate::workflow_runtime) fn attach_owned_directory(&self, binding: &Binding, owner: &str, command: &mut CodingCommand) -> Result<()> {
        let keys: &[(&str, i64)] = match binding.effect.kind {
            EffectKind::Execute(StageKind::Build | StageKind::Review(_)) => &[(SCRATCH_ENV, 0), (BUILD_ENV, 0)],
            EffectKind::Execute(StageKind::Run) => &[("FARCOOLER_LANE_GATE_LOG_DIR", LOG_RETENTION_MS)],
            _ => return Ok(()),
        };
        for &(key, retention) in keys { self.attach_one_directory(binding, owner, command, key, retention)?; }
        Ok(())
    }

    fn attach_one_directory(&self, binding: &Binding, owner: &str, command: &mut CodingCommand, key: &str, retention: i64) -> Result<()> {
        let id = owned_id(binding, key);
        let path = match key {
            SCRATCH_ENV => self.scratch_path(&id)?,
            BUILD_ENV => self.build_path(&id)?,
            _ => self.owned_directory_path(&id),
        };
        if self.root.canonicalize()? != self.root { return Err(Error::Refused("aliased engine root")); }
        if key == BUILD_ENV { if let Some(base) = path.parent() { std::fs::DirBuilder::new().recursive(true).mode(0o700).create(base)?; } }
        std::fs::DirBuilder::new().mode(0o700).create(&path)?;
        let metadata = path.symlink_metadata()?;
        let path_text = path.to_string_lossy().into_owned();
        let effect = CleanupEffect { id, workspace: binding.workspace.clone(), revision: 0, item: binding.effect.item.clone(),
            run: binding.effect.run.clone(), restart: None, tree: None, folders: Vec::new(), uncertain: false,
            directory: Some(OwnedDirectory { path: path_text.clone(), device: metadata.dev(), inode: metadata.ino(),
                owner_effect: owner.into(), retain_until_ms: now().saturating_add(retention) }) };
        if let Err(error) = self.store.workflow_cleanup_enqueue(&effect) {
            let _ = std::fs::remove_dir(&path);
            return Err(error.into());
        }
        if key == SCRATCH_ENV { super::builder_vms::homes(&path, &mut command.environment); }
        // An agent review's own temp (ov-1947 round seven), private as Claude requires of `CLAUDE_CODE_TMPDIR`.
        if key == SCRATCH_ENV && matches!(binding.effect.kind, EffectKind::Execute(StageKind::Review(super::Reviewer::Agent))) {
            std::fs::DirBuilder::new().mode(0o700).create(super::review_shell::review_temp(&path))?;
        }
        if key == BUILD_ENV { command.environment.insert("CARGO_TARGET_DIR".into(), path.join("target").to_string_lossy().into_owned()); }
        command.environment.insert(key.into(), path_text);
        Ok(())
    }

    /// The main-disk folder a Build or Review of `binding` was given for large output (ov-1768).
    pub(in crate::workflow_runtime) fn step_build_dir(&self, binding: &Binding) -> Result<PathBuf> {
        self.build_path(&owned_id(binding, BUILD_ENV))
    }

    fn build_path(&self, id: &str) -> Result<PathBuf> {
        let name = self.scratch_name(id);
        let hex = name.rsplit('-').next().unwrap_or(&name);
        Ok(self.build_base()?.join(format!("{BUILD_PREFIX}{}", &hex[..hex.len().min(SCRATCH_HEX)])))
    }

    /// Where builders' large output lives: the user's cache folder on the main disk, which the engine's
    /// disk floor counts (`builder_resources`). Where scratch is not the real /tmp (tests, a debug build under a
    /// temporary root), it sits beside scratch, which is removed with its root.
    pub(in crate::workflow_runtime) fn build_base(&self) -> Result<PathBuf> {
        #[cfg(test)]
        if let Some(base) = &self.seams.build_base { return Ok(base.clone()); }
        let scratch = self.scratch_base()?;
        #[cfg(not(test))]
        if scratch == Path::new("/tmp").canonicalize()? { // tmp-exempt: only to tell the real /tmp from a test's scratch
            let cache = std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from).filter(|p| p.is_absolute())
                .map_or_else(|| Ok(self.user_home()?.join(".cache")), Ok::<PathBuf, Error>)?;
            return Ok(canonical_through(&cache)?.join("farcooler-builds"));
        }
        Ok(scratch)
    }

    fn owned_directory_path(&self, id: &str) -> PathBuf {
        self.root.join(format!("output-{}", adapters::folder_name(id)))
    }

    /// The scratch a Build or Review of `binding` was given.
    pub(in crate::workflow_runtime) fn step_scratch(&self, binding: &Binding) -> Result<PathBuf> {
        self.scratch_path(&owned_id(binding, SCRATCH_ENV))
    }

    /// The name is short because a VM's sockets live under it (ov-1604): macOS caps a socket path at 104 bytes.
    fn scratch_path(&self, id: &str) -> Result<PathBuf> {
        // Codex workspace-write includes /tmp. Use its canonical spelling on macOS,
        // and namespace each directory by the engine root as well as the effect.
        let name = self.scratch_name(id);
        let hex = name.rsplit('-').next().unwrap_or(&name);
        Ok(self.scratch_base()?.join(format!("{SCRATCH_PREFIX}{}", &hex[..hex.len().min(SCRATCH_HEX)])))
    }

    /// The whole digest, which named scratch before ov-1604. Records made then are still released.
    fn long_scratch_path(&self, id: &str) -> Result<PathBuf> {
        Ok(self.scratch_base()?.join(format!("{SCRATCH_PREFIX}{}", self.scratch_name(id))))
    }

    fn scratch_name(&self, id: &str) -> String { adapters::folder_name(&digest(&(&self.root, id))) }

    /// Tests keep scratch beside their engine root, which their temporary directory removes. In
    /// /tmp no recorded path would ever name them: 6,568 empty folders built up in three days (ov-1516).
    pub(in crate::workflow_runtime) fn scratch_base(&self) -> Result<PathBuf> {
        #[cfg(test)]
        if let Some(base) = &self.seams.scratch_base { return Ok(base.clone()); }
        #[cfg(test)]
        if let Some(parent) = self.root.parent() { return Ok(parent.to_path_buf()); }
        // An integration test links this crate without `cfg(test)`, so its engine would fill the real
        // /tmp with empty folders (about 25 a run, ov-1562). That holds for a test's own process and
        // for a `farcoolerd` it spawns, which is not a Cargo harness. A debug build whose engine root
        // is under the temporary directory is a test's: keep scratch beside the root, which the test
        // removes. Failing that, a Cargo harness keeps it in a process-wide scratch directory removed
        // at exit. An installed or built daemon with a real home keeps /tmp, so a running engine's
        // folders are untouched.
        #[cfg(debug_assertions)]
        {
            let in_temp = |path: &Path| path.canonicalize().is_ok_and(|path| {
                [std::env::temp_dir(), "/tmp".into()].iter().any(|temp| temp.canonicalize().is_ok_and(|temp| path.starts_with(temp))) // tmp-exempt: a debug build also keeps scratch beside a root there
            });
            if let Some(parent) = self.root.parent().filter(|parent| in_temp(parent)) { return Ok(parent.canonicalize()?); }
            if std::env::current_exe().is_ok_and(|exe| farcooler_core::scratch::cargo_profile(&exe).is_some()) {
                static HARNESS_BASE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
                return Ok(HARNESS_BASE.get_or_init(|| { let dir = farcooler_core::scratch::dir("engine"); dir.canonicalize().unwrap_or(dir) }).clone());
            }
        }
        Ok(Path::new("/tmp").canonicalize()?) // tmp-exempt: where an installed runner keeps scratch, which Codex may write
    }

    /// Whether the effect that created `directory` can no longer write to it. A settled or never-run
    /// owner cannot. An uncertain one (its hold never reported, ov-1435) cannot once its run is over:
    /// ended, cancelled or failed, archived, moved on to another step, or recorded over a day ago.
    /// Deletion still waits for no process to have files open in the directory.
    fn owner_ended(&self, effect: &CleanupEffect, directory: &OwnedDirectory, at: i64) -> Result<bool> {
        let Some(dispatch) = self.store.workflow_cleanup_owner_state(effect, &directory.owner_effect)? else { return Ok(false) };
        match dispatch.as_str() {
            "settled" | "suppressed" => Ok(true),
            "uncertain" => {
                if at.saturating_sub(directory.retain_until_ms) >= ORPHAN_AGE_MS { return Ok(true); }
                let Some(state) = self.state(&effect.workspace)? else { return Ok(false) };
                Ok(state.items.get(&effect.item).is_none_or(|item|
                    matches!(item.phase, Phase::Done | Phase::Failed | Phase::Cancelled)
                        || item.run.starts_with("cancel:")
                        || item.pending.as_deref() != Some(directory.owner_effect.as_str())))
            }
            _ => Ok(false),
        }
    }

    pub(in crate::workflow_runtime) async fn release_owned_directory(&self, effect: &CleanupEffect, directory: &OwnedDirectory,
        previous: Option<&CleanupResult>, at: i64) -> Result<bool> {
        if at < directory.retain_until_ms || !self.owner_ended(effect, directory, at)? { return Ok(false); }
        if !self.store.workflow_cleanup_begin(effect, previous)? { return Ok(false); }
        let path = PathBuf::from(&directory.path);
        let mut result = CleanupResult::default();
        let deletion = async {
            // Keep accepting recorded output under the engine root, including scratch
            // created before agent scratch moved to the sandbox's writable area.
            let engine_output = path.parent() == Some(self.root.as_path()) && path == self.owned_directory_path(&effect.id);
            if self.root.canonicalize()? != self.root
                || (!engine_output && ![self.scratch_path(&effect.id), self.long_scratch_path(&effect.id), self.build_path(&effect.id)].into_iter()
                    .any(|expected| expected.is_ok_and(|expected| path == expected))) {
                return Err(std::io::Error::other("foreign engine output directory"));
            }
            if !owned_identity(&path, directory)? { return Ok(0); }
            // Unused scratch has no output to inspect. The atomic empty-directory
            // removal fails if a file appeared since the owner settled.
            match std::fs::remove_dir(&path) {
                Ok(()) => return Ok(0),
                Err(error) if error.kind() == std::io::ErrorKind::DirectoryNotEmpty => {}
                Err(error) => return Err(error),
            }
            if let Err(why) = self.check_open_files(&path).await {
                result.retry = true;
                return Err(std::io::Error::other(why));
            }
            let directory = directory.clone();
            tokio::task::spawn_blocking(move || {
                if !owned_identity(&path, &directory)? { return Ok(0); }
                if path.canonicalize()? != path {
                    return Err(std::io::Error::other("engine output path has changed"));
                }
                let bytes = output_bytes(&path, directory.device)?;
                crate::beneath::remove_folder(&path).map_err(|error|
                    std::io::Error::other(format!("{DIRECTORY_INTERRUPTED} ({error})")))?;
                Ok(bytes)
            }).await.map_err(std::io::Error::other)?
        }.await;
        match deletion {
            Ok(bytes) => result.bytes_freed = bytes,
            Err(error) => {
                let reason = error.to_string();
                result.retry |= reason.starts_with(DIRECTORY_INTERRUPTED);
                result.skipped.push(reason);
            }
        }
        if previous.is_some_and(|result| result.skipped.iter().any(|note| note.starts_with(DIRECTORY_INTERRUPTED))) {
            result.bytes_freed = 0;
            result.skipped.push(DIRECTORY_INTERRUPTED.into());
        }
        self.store.workflow_cleanup_result(effect, &result)?;
        Ok(result.retry)
    }
}

/// `path` with symlinks resolved through its nearest existing ancestor, so a folder made under it has the
/// canonical spelling the release check demands (a cache folder reached through a symlink, ov-1768).
#[cfg(not(test))]
fn canonical_through(path: &Path) -> std::io::Result<PathBuf> {
    let Some(existing) = path.ancestors().find(|p| p.exists()) else { return Ok(path.to_path_buf()) };
    Ok(existing.canonicalize()?.join(path.strip_prefix(existing).unwrap_or(Path::new(""))))
}

fn owned_id(binding: &Binding, key: &str) -> String { digest(&("owned-directory/v1", binding, key)) }

fn owned_identity(path: &Path, directory: &OwnedDirectory) -> std::io::Result<bool> {
    match path.symlink_metadata() {
        Ok(metadata) if metadata.is_dir() && metadata.dev() == directory.device && metadata.ino() == directory.inode => Ok(true),
        Ok(_) => Err(std::io::Error::other("engine output directory has been replaced")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

pub(in crate::workflow_runtime) fn output_bytes(path: &Path, device: u64) -> std::io::Result<u64> {
    let metadata = path.symlink_metadata()?;
    if metadata.dev() != device { return Err(std::io::Error::other("output crosses a filesystem boundary")); }
    if !metadata.is_dir() { return Ok(metadata.len()); }
    let mut bytes = 0u64;
    for entry in std::fs::read_dir(path)? {
        bytes = bytes.saturating_add(output_bytes(&entry?.path(), device)?);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests;
