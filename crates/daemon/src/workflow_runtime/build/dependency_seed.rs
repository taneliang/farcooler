//! Builders start from landed main's build output instead of from nothing (ov-1516).
//!
//! Four builders each compiling every third-party crate cold took 30 to 50 GB apiece. When the adapter names a
//! `dependency_seed` command, the engine runs it after each landing in a private checkout of the landed commit,
//! with `FARCOOLER_SEED` set to an empty folder under the engine root. Builders never get that folder: agents can
//! write anywhere under /tmp, so the seed is made and kept where only the engine writes. Each Build or Review step's
//! scratch then starts as a clone of the newest seed, which shares its blocks until a builder writes: clonefile(2)
//! on APFS, FICLONE on a Linux filesystem with reflinks (btrfs, XFS). Where the engine's disk can't clone, there
//! are no seeds at all (ov-1524): a full copy per builder would cost the very disk a seed exists to save, and a
//! seed nobody can clone would only hold its 20 GB.
//!
//! Every folder here is named in the ledger before it is made, and only a folder the ledger names is ever deleted,
//! by that exact path, once no process has a file open in it.
use super::{CodingCommand, Error, Exec, Result, adapters, coding, durable};
use crate::beneath::Folder;
use std::ffi::OsStr;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

const SEEDS: &str = "dependency-seed";
const LEDGER: &str = "ledger.json";
/// How often a seed waiting for the load to fall looks again, as `scripts/heavy` does.
const LOAD_POLL: Duration = Duration::from_secs(if cfg!(test) { 0 } else { 30 });

#[derive(Clone, Default)]
pub(in crate::workflow_runtime) struct Seeds(std::sync::Arc<std::sync::Mutex<SeedState>>);

#[derive(Default)]
struct SeedState {
    /// A seed build is under way; one at a time per engine.
    building: bool,
    /// The last commit whose seed failed, so the next landing tries again but the same commit doesn't.
    failed: Option<String>,
    /// Whether the seed folder's disk clones files, found the first time a seed would start.
    clones: Option<bool>,
}

/// What the engine made under its seed folder: the seed builders clone, and folders still to remove.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(in crate::workflow_runtime) struct Ledger {
    /// The commit whose finished seed builders start from.
    pub current: Option<String>,
    /// Folders this engine made and no longer needs: an earlier seed, or a build that stopped part-way.
    pub retired: Vec<String>,
    /// Newest failure, kept across daemon restarts until a seed succeeds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<String>,
}

impl Exec {
    fn seeds_dir(&self) -> PathBuf { self.root.join(SEEDS) }
    fn seed_path(&self, commit: &str) -> PathBuf { self.seeds_dir().join(commit) }
    fn seed_partial(&self, commit: &str) -> PathBuf { self.seeds_dir().join(format!("{commit}.partial")) }
    fn seed_checkout(&self, commit: &str) -> PathBuf { self.seeds_dir().join(format!("{commit}.checkout")) }

    pub(in crate::workflow_runtime) fn seed_ledger(&self) -> Result<Ledger> {
        match std::fs::read(self.seeds_dir().join(LEDGER)) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Ledger::default()),
            Err(error) => Err(error.into()),
        }
    }
    fn write_seed_ledger(&self, ledger: &Ledger) -> Result<()> {
        let next = self.seeds_dir().join(format!("{LEDGER}.next"));
        let _ = std::fs::remove_file(&next);
        durable(&next, &serde_json::to_vec(ledger)?)?;
        std::fs::rename(&next, self.seeds_dir().join(LEDGER))?;
        Ok(())
    }

    /// Explain why builders have no seed or why the last refresh failed.
    pub(in crate::workflow_runtime) fn seed_warning(&self) -> Option<String> {
        self.coding.as_ref()?.dependency_seed.as_ref()?;
        match self.seed_ledger() {
            Ok(ledger) => ledger.failure.or_else(|| {
                if ledger.current.is_some() { return None; }
                if self.seeds.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clones == Some(false) {
                    return Some("The dependency seed needs a disk that can clone files. Builders start cold.".into());
                }
                let need = self.disk_floor().seed_min_free();
                let free = self.short_of_space(&self.root, need).ok()??;
                Some(format!("The dependency seed is waiting for disk space. {} GiB is free and it needs {} GiB to start.",
                    free >> 30, need >> 30))
            }),
            Err(error) => Some(format!("Could not read the dependency seed ledger. {error}")),
        }
    }

    /// Start a seed of `commit` in the background, unless one is under way, `commit` already has one or its
    /// seed already failed. Called when a landing push lands, and when a build starts with no seed at all.
    pub(in crate::workflow_runtime) fn refresh_seed(&self, commit: &str) -> Option<tokio::task::JoinHandle<()>> {
        let command = self.coding.as_ref()?.dependency_seed.clone()?;
        if !coding::sha(commit) { return None; }
        {
            let mut state = self.seeds.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let current = self.seed_ledger().ok()?.current;
            if state.building || current.as_deref() == Some(commit) || state.failed.as_deref() == Some(commit) { return None; }
            if !*state.clones.get_or_insert_with(|| self.seeds_clone()) { return None; }
            state.building = true;
        }
        let (exec, commit) = (self.clone(), commit.to_string());
        Some(tokio::spawn(async move {
            let result = exec.build_seed(&command, &commit).await;
            let mut state = exec.seeds.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            state.building = false;
            match result {
                Ok(true) => tracing::info!(%commit, "builders now start from this commit's dependency seed"),
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!(%commit, %error, "the dependency seed failed");
                    let recorded = exec.seed_ledger().and_then(|mut ledger| {
                        let fallback = if ledger.current.is_some() {
                            "Builders can still use the previous seed."
                        } else {
                            "Builders start cold."
                        };
                        ledger.failure = Some(format!("Dependency seed failed for {}. {error}. {fallback}", &commit[..12]));
                        exec.write_seed_ledger(&ledger)
                    });
                    if let Err(error) = recorded {
                        tracing::warn!(%error, "could not record the dependency seed failure");
                    }
                    state.failed = Some(commit);
                }
            }
        }))
    }

    /// Build the seed for `commit`. `Ok(false)` when there isn't the disk for it yet.
    async fn build_seed(&self, command: &CodingCommand, commit: &str) -> Result<bool> {
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(self.seeds_dir())?;
        self.remove_retired_seeds().await;
        let (mut environment, load_limit) = self.seed_limits(command);
        // Before the disk check and the checkout, so both are as fresh as the build, and the command's own
        // deadline doesn't count the wait.
        self.wait_for_seed_load(load_limit, commit).await;
        // Cold every time, a seed writes its whole peak before it strips, and keeps it while it pauses for a
        // landing check: it starts only when that check would still have its need with the seed at full size.
        if let Some(free) = self.short_of_space(&self.root, self.disk_floor().seed_min_free())? {
            tracing::info!(%commit, free, "no dependency seed until a landing check would still have room beside it");
            return Ok(false);
        }
        let (partial, checkout) = (self.seed_partial(commit), self.seed_checkout(commit));
        // Recorded before they exist, so a crash part-way leaves only folders the ledger names.
        let mut ledger = self.seed_ledger()?;
        let seed = self.seed_path(commit);
        for path in [&partial, &checkout, &seed] {
            let path = path.to_string_lossy().into_owned();
            if !ledger.retired.contains(&path) { ledger.retired.push(path); }
        }
        self.write_seed_ledger(&ledger)?;
        let name = checkout.to_str().ok_or(Error::Refused("invalid seed checkout path"))?;
        let created = crate::git::git(&self.repository(), &["worktree", "add", "--detach", name, commit])
            .await.map_err(Error::Domain)?;
        if !created.ok {
            let reason = last_diagnostic(&created.stderr).unwrap_or_else(|| "git worktree add failed".into());
            return Err(std::io::Error::other(format!("Could not check out the seed commit: {reason}")).into());
        }
        let built = async {
            std::fs::DirBuilder::new().mode(0o700).create(&partial)?;
            environment.insert("FARCOOLER_SEED".into(), partial.to_string_lossy().into_owned());
            let log = self.seeds_dir().join(format!("{commit}.log"));
            let _ = std::fs::remove_file(&log);
            let (_keep, cancel) = tokio::sync::watch::channel(false);
            // It builds what agents landed, which sees none of the owner's sign-ins (ov-2140).
            let view = self.agent_view(super::agent_view::Step { id: commit, tree: &checkout, writable: vec![partial.clone()], receipt: None, review: None },
                &mut environment).await?;
            let argv = view.as_ref().map_or_else(|| command.argv.clone(), |view| view.wrap(&command.argv));
            let exit = crate::effect_runner::owned_yielding(&checkout, &argv, &environment, &log, Duration::from_millis(command.timeout_ms),
                cancel, None, Some(self.yielding.unassigned())).await.map_err(|failure| Error::Io(failure.error))?;
            if exit.code != Some(0) {
                let status = exit.code.map_or_else(|| "ended without an exit code".to_string(),
                    |code| format!("exited with status {code}"));
                // The process runner already bounds the log. Keep one short line in the Plan.
                let reason = std::fs::read(&log).ok().and_then(|bytes| last_diagnostic(&String::from_utf8_lossy(&bytes)));
                let detail = reason.map_or_else(String::new, |line| format!(": {line}"));
                return Err(std::io::Error::other(format!("Seed command {status}{detail}")).into());
            }
            self.seal_seed(&partial, &seed).await
        }.await;
        // Not by git, which works by path: a process the command left can still put links in its checkout.
        match crate::beneath::remove_large_folder(&checkout).await {
            Ok(()) => { let _ = adapters::git(&self.repository(), &["worktree", "remove", "--force", name]).await; }
            Err(error) => tracing::warn!(%commit, %error, "could not remove a dependency seed's checkout; trying again later"),
        }
        if let Err(error) = built {
            self.remove_retired_seeds().await;
            return Err(error);
        }
        let mut ledger = self.seed_ledger()?;
        {
            // Builders read `current` and clone under this lock, so an old seed is never removed mid-clone.
            let _state = self.seeds.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(old) = ledger.current.replace(commit.into()) { ledger.retired.push(self.seed_path(&old).to_string_lossy().into_owned()); }
            ledger.failure = None;
            ledger.retired.retain(|path| Path::new(path) != seed);
            self.write_seed_ledger(&ledger)?;
        }
        self.remove_retired_seeds().await;
        Ok(true)
    }

    /// Make `seed` of what the command left in `partial`, as a clone in a folder it was never given.
    ///
    /// Ending the command ends its process group. A process in a session of its own lives on and can still write `partial`,
    /// so that folder never becomes the seed: builders would be given what it writes later, and the engine would follow what
    /// it puts there. It goes with the retired folders once nothing has it open. No link in it is followed here either.
    async fn seal_seed(&self, partial: &Path, seed: &Path) -> Result<()> {
        let (exec, partial, seed) = (self.clone(), partial.to_path_buf(), seed.to_path_buf());
        tokio::task::spawn_blocking(move || {
            std::fs::DirBuilder::new().mode(0o700).create(&seed)?;
            exec.clone_into(&partial, &seed)
        }).await.map_err(std::io::Error::other)?.map_err(|error| std::io::Error::other(format!("Could not keep the finished seed: {error}")).into())
    }

    /// Clone all that is in the folder `from` into the folder `to`, following no link on the way to either or in them.
    fn clone_into(&self, from: &Path, to: &Path) -> std::io::Result<()> {
        let (from, to) = (Folder::at(from)?, Folder::at(to)?);
        for name in from.names()? { self.clone_tree(&from, &name, &to)?; }
        Ok(())
    }

    /// Wait while the 5-minute load average is at or above `limit`, as a step's build does (`scripts/heavy`).
    /// A load that can't be read doesn't hold the seed back.
    async fn wait_for_seed_load(&self, limit: f64, commit: &str) {
        let mut said = false;
        while let Some(load) = self.seed_load_average().filter(|load| *load >= limit) {
            if !std::mem::replace(&mut said, true) {
                tracing::info!(%commit, load, limit, "the dependency seed is waiting for the load to fall");
            }
            tokio::time::sleep(LOAD_POLL).await;
        }
    }

    /// The machine's 5-minute load average, or a test's stand-in for it.
    pub(in crate::workflow_runtime) fn seed_load_average(&self) -> Option<f64> {
        #[cfg(test)]
        return self.seams.seed_load.as_ref().and_then(|load| load());
        #[cfg(not(test))]
        {
            let mut load = [0.0f64; 2];
            // SAFETY: `load` holds the two samples asked for.
            (unsafe { libc::getloadavg(load.as_mut_ptr(), 2) } == 2).then_some(load[1])
        }
    }

    /// Whether a file in the seed folder clones beside itself. Says once, in the log, why seeds are off when not.
    /// The probe's file and folder are this call's own, made and removed by their exact paths.
    pub(in crate::workflow_runtime) fn seeds_clone(&self) -> bool {
        let (probe, clone) = (self.seeds_dir().join("clone-probe"), self.seeds_dir().join("clone-probe.d"));
        let clear = || { let _ = std::fs::remove_file(&probe); let _ = std::fs::remove_file(clone.join("clone-probe")); let _ = std::fs::remove_dir(&clone); };
        let tried = (|| {
            std::fs::DirBuilder::new().recursive(true).mode(0o700).create(self.seeds_dir())?;
            clear();
            std::fs::write(&probe, b"clone probe")?;
            std::fs::create_dir(&clone)?;
            self.clone_tree(&Folder::at(&self.seeds_dir())?, OsStr::new("clone-probe"), &Folder::at(&clone)?)
        })();
        clear();
        if let Err(error) = &tried {
            tracing::warn!(%error, "no dependency seeds: this engine's disk can't clone files (APFS on a Mac, btrfs or XFS on Linux), \
                and a full copy for every builder would cost the disk a seed saves; builders start cold");
        }
        tried.is_ok()
    }

    /// The platform clone, or a test's stand-in for it.
    fn clone_tree(&self, from: &Folder, name: &OsStr, to: &Folder) -> std::io::Result<()> {
        #[cfg(test)]
        if let Some(clone) = self.seams.seed_clone { return clone(from, name, to); }
        clone_tree(from, name, to)
    }

    /// Remove the folders the ledger retired, each by its exact path, skipping any a process has files open in.
    /// Only the one seed build under way calls this, so it never races a build's own folders.
    async fn remove_retired_seeds(&self) {
        let Ok(ledger) = self.seed_ledger() else { return };
        let mut kept = Vec::new();
        for path in &ledger.retired {
            let folder = PathBuf::from(path);
            // Only this engine's own seed folders: never a path the ledger was edited to name.
            if folder.parent() != Some(self.seeds_dir().as_path()) {
                tracing::warn!(path, "a dependency seed ledger entry is outside the seed folder; left alone");
                continue;
            }
            match folder.symlink_metadata() {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Ok(metadata) if !metadata.is_dir() => {
                    tracing::warn!(path, "a dependency seed ledger entry isn't a folder; left alone");
                    continue;
                }
                _ => {}
            }
            if let Err(why) = self.check_open_files(&folder).await {
                tracing::info!(path, why, "a retired dependency seed is still open; removing it later");
                kept.push(path.clone());
                continue;
            }
            // No lock: builders clone only `current`, and a folder is retired only after `current` moved off it
            // under the lock. A failed seed's partial output can be tens of GB, so it goes off the async workers.
            let removed = match tokio::task::spawn_blocking(move || std::fs::remove_dir_all(&folder)).await {
                Ok(Err(error)) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
                Err(error) => Err(error.to_string()),
                Ok(_) => Ok(()),
            };
            if let Err(error) = removed {
                tracing::warn!(path, %error, "could not remove a retired dependency seed");
                kept.push(path.clone());
            }
        }
        if kept != ledger.retired {
            // Read again under the lock: a build may have finished meanwhile.
            let _state = self.seeds.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Ok(mut now) = self.seed_ledger() {
                now.retired.retain(|path| kept.contains(path) || !ledger.retired.contains(path));
                if let Err(error) = self.write_seed_ledger(&now) { tracing::warn!(%error, "could not record removed seeds"); }
            }
        }
    }

    /// Clone the current seed into a new, empty scratch folder. Best effort: without a seed, or when the scratch is
    /// on another disk than the seed, the builder simply starts cold. Starts a seed of `base` when there is none yet.
    pub(in crate::workflow_runtime) async fn seed_scratch(&self, scratch: &Path, base: &str) {
        if self.coding.as_ref().is_none_or(|c| c.dependency_seed.is_none()) { return; }
        let (exec, scratch) = (self.clone(), scratch.to_path_buf());
        let cloned = tokio::task::spawn_blocking(move || -> Result<Option<String>> {
            let _state = exec.seeds.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let Some(commit) = exec.seed_ledger()?.current else { return Ok(None) };
            let seed = exec.seed_path(&commit);
            // The build folder is where other steps' are too, and one of them may be able to write in it.
            exec.clone_into(&seed, &scratch)?;
            Ok(Some(commit))
        }).await;
        let current = match cloned {
            Ok(Ok(current)) => current,
            Ok(Err(error)) => { tracing::warn!(%error, "could not clone the dependency seed; this build starts cold"); None }
            Err(error) => { tracing::warn!(%error, "the dependency seed clone stopped"); None }
        };
        // Only when there is none: a rebuild after a send-back keeps an older base, and its seed
        // would replace a newer landing's. Landings refresh it from then on.
        if current.is_none() { drop(self.refresh_seed(base)); }
    }
}

/// Keep the last nonempty diagnostic on one line and bounded for the Plan.
fn last_diagnostic(output: &str) -> Option<String> {
    output.lines().map(str::trim).rfind(|line| !line.is_empty())
        .map(|line| line.chars().filter(|c| !c.is_control()).take(360).collect())
}

/// An APFS clone of `name` in `from` as the same name in `to`, which must not have it. A directory is cloned whole.
#[cfg(target_os = "macos")]
fn clone_tree(from: &Folder, name: &OsStr, to: &Folder) -> std::io::Result<()> {
    use std::os::{fd::AsRawFd, unix::ffi::OsStrExt};
    let name = std::ffi::CString::new(name.as_bytes())?;
    // clonefile(2)'s CLONE_NOFOLLOW, which libc doesn't name: a symlink is cloned as itself.
    const CLONE_NOFOLLOW: u32 = 0x0001;
    // SAFETY: the name is NUL-terminated, and it and both open folders live across the call.
    if unsafe { libc::clonefileat(from.fd().as_raw_fd(), name.as_ptr(), to.fd().as_raw_fd(), name.as_ptr(), CLONE_NOFOLLOW) } == 0 { Ok(()) }
    else { Err(std::io::Error::last_os_error()) }
}
/// A reflink clone of `name` in `from` as the same name in `to`, which must not have it: folders and links are made anew,
/// and each file shares its blocks through FICLONE. Fails on a filesystem without reflinks, such as ext4.
#[cfg(target_os = "linux")]
fn clone_tree(from: &Folder, name: &OsStr, to: &Folder) -> std::io::Result<()> {
    walk_tree(from, name, to, DEEPEST, &|source, target| {
        use std::os::fd::AsRawFd;
        // SAFETY: both descriptors are open files that live across the call.
        if unsafe { libc::ioctl(target.as_raw_fd(), libc::FICLONE, source.as_raw_fd()) } == 0 { Ok(()) }
        else { Err(std::io::Error::last_os_error()) }
    })
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn clone_tree(_: &Folder, _: &OsStr, _: &Folder) -> std::io::Result<()> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "dependency seeds need file clones"))
}

/// How many folders deep a seed may go. Each on the way is held open, and what writes the seed must not use up the daemon's.
#[cfg(any(test, target_os = "linux"))]
const DEEPEST: usize = 128;

/// Make `name` in `to` as it is in `from`, with `fill` giving each new file the old one's contents: folders keep their
/// mode, links are made anew and never followed, and files and folders keep their modification times, as clonefile(2)
/// does. Cargo rebuilds a crate whose dependency is newer than it, so files stamped in the order a walk makes them would
/// rebuild much of a seed (ov-1817).
#[cfg(any(test, target_os = "linux"))]
fn walk_tree(from: &Folder, name: &OsStr, to: &Folder, deeper: usize, fill: &dyn Fn(&std::fs::File, &std::fs::File) -> std::io::Result<()>) -> std::io::Result<()> {
    use rustix::fs::{FileType, OFlags};
    use std::os::unix::fs::PermissionsExt;
    let keep_time = |made: std::fs::File, was: &std::fs::Metadata| made.set_times(std::fs::FileTimes::new().set_modified(was.modified()?));
    match from.kind(name)? {
        FileType::Symlink => Ok(rustix::fs::symlinkat(rustix::fs::readlinkat(from.fd(), name, Vec::new())?, to.fd(), name)?),
        FileType::RegularFile => {
            let source = from.file(name, OFlags::RDONLY, 0)?;
            let was = source.metadata()?;
            let target = to.file(name, OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL, was.permissions().mode() & 0o7777)?;
            if let Err(error) = fill(&source, &target) {
                let _ = to.remove_file(name);
                return Err(error);
            }
            keep_time(target, &was)
        }
        FileType::Directory => {
            let Some(deeper) = deeper.checked_sub(1) else { return Err(std::io::Error::other("the folders go too deep")) };
            let source = from.folder(name)?;
            let was = std::fs::File::from(source.fd().try_clone()?).metadata()?;
            let target = to.make(name, was.permissions().mode() & 0o7777)?;
            for inner in source.names()? { walk_tree(&source, &inner, &target, deeper, fill)?; }
            // Last: making what's inside moves the folder's time on.
            keep_time(std::fs::File::from(target.fd().try_clone()?), &was)
        }
        _ => Err(std::io::Error::other(format!("{} is not a file, folder or link", name.to_string_lossy()))),
    }
}

#[cfg(test)]
mod tests;
