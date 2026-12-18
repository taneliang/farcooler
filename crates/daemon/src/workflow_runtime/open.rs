//! Opening a runtime: the writer locks, the checks on the root, and a private fixture's creation.
use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;
use farcooler_store::Store;
use farcooler_workflow::digest;
use uuid::Uuid;
use tokio::sync::mpsc;
use super::{CodingConfig, CodingConfigExt, Error, Exec, Places, Result, Runtime, adapters, coding, durable, machine_limits};

impl Runtime {
    /// Only creates a fresh private fixture; cannot point at an existing repository/DB.
    pub async fn create(root: &Path) -> Result<Self> {
        std::fs::create_dir(root)?;
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700))?;
        std::fs::create_dir(root.join("receipts"))?;
        std::fs::create_dir(root.join("repo"))?;
        let repo = root.join("repo");
        adapters::git(&repo, &["init", "--quiet"]).await?;
        adapters::git(&repo, &["-c", "user.name=Workflow Fixture", "-c", "user.email=fixture@localhost",
            "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "fixture base"]).await?;
        let base = adapters::git(&repo, &["rev-parse", "HEAD"]).await?;
        adapters::git(&repo, &["update-ref", "refs/heads/landed", &base]).await?;
        durable(&root.join("fixture.json"), &serde_json::to_vec(&base)?)?;
        Self::open(root)
    }
    pub fn open(root: &Path) -> Result<Self> {
        let root = root.canonicalize()?;
        let metadata = std::fs::metadata(&root)?;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(Error::Refused("fixture root must be private"));
        }
        let writer = OpenOptions::new().read(true).write(true).create(true).truncate(false)
            .mode(0o600).custom_flags(libc::O_NOFOLLOW).open(root.join("writer.lock"))?;
        rustix::fs::flock(&writer, rustix::fs::FlockOperation::NonBlockingLockExclusive)
            .map_err(|_| Error::Refused("fixture already has a writer"))?;
        let coding_path = root.join("coding.json");
        if coding_path.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink() || m.nlink() > 1) {
            return Err(Error::Refused("coding configuration is an alias"));
        }
        let coding: Option<CodingConfig> = if coding_path.try_exists()? {
            let config: CodingConfig = serde_json::from_slice(&std::fs::read(&coding_path)?)?;
            config.validate()?;
            Some(config)
        } else { None };
        let repository_writer = if let Some(config) = &coding {
            let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
                .mode(0o600).custom_flags(libc::O_NOFOLLOW)
                .open(config.repository.join(".git/farcooler-workflow.lock"))?;
            if file.metadata()?.nlink() != 1 { return Err(Error::Refused("repository writer lock is aliased")); }
            rustix::fs::flock(&file, rustix::fs::FlockOperation::NonBlockingLockExclusive)
                .map_err(|_| Error::Refused("repository already has a configured writer"))?;
            Some(file)
        } else { None };
        // A network remote can't be locked from here; its push leases instead (ov-1026).
        let landing_writer = if let Some(identity) = coding.as_ref().and_then(|c| c.landing.as_ref()).filter(|l| coding::landing_url(l).is_none()) {
            let file = OpenOptions::new().read(true).write(true).create(true).truncate(false)
                .mode(0o600).custom_flags(libc::O_NOFOLLOW).open(identity.repository.join("farcooler-workflow.lock"))?;
            if file.metadata()?.nlink() != 1 { return Err(Error::Refused("landing writer lock is aliased")); }
            rustix::fs::flock(&file, rustix::fs::FlockOperation::NonBlockingLockExclusive)
                .map_err(|_| Error::Refused("landing repository already has a configured writer"))?;
            Some(file)
        } else { None };
        for name in if coding.is_some() { vec!["receipts"] } else { vec!["repo", "receipts"] } {
            if root.join(name).canonicalize()? != root.join(name) {
                return Err(Error::Refused("fixture path is an alias"));
            }
        }
        for name in ["fixture.json", "workflow.sqlite", "workflow.sqlite-wal", "workflow.sqlite-shm", "repo/.git"] {
            let path = root.join(name);
            if path.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink() || (m.is_file() && m.nlink() > 1)) {
                return Err(Error::Refused("fixture file is an alias"));
            }
        }
        if coding.is_none() && !root.join("repo/.git").is_dir() { return Err(Error::Refused("fixture git directory is external")); }
        let base: String = match &coding {
            Some(config) => config.base.clone(),
            None => serde_json::from_slice(&std::fs::read(root.join("fixture.json"))?)?,
        };
        if base.len() != 40 || !base.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Error::Refused("fixture base must be a full SHA"));
        }
        let resource = match &coding {
            Some(config) => digest(&("configured-repository/v1", &config.repository)),
            None => digest(&("local-fixture/v1", root.join("repo"))),
        };
        let store = Store::open(root.join("workflow.sqlite"))
            .map_err(|_| Error::Refused("cannot open fixture database"))?;
        let (send, inbox) = mpsc::channel(32);
        let store = std::sync::Arc::new(store);
        let size = machine_limits::this_machine(&root);
        let runtime = Self { inbox, send, next_lease: None, next_cleanup: None, orphan_cleanup_retries: BTreeMap::new(), next_process_log_prune: None, next_scratch_sweep: None, continuous: false,
            #[cfg(test)] sweeps: 0, #[cfg(test)] fail_observe: Default::default(), #[cfg(test)] drained: 0,
            exec: Exec { yielding: crate::yielding::Yielding::at(&root, Some(store.clone())), activities: Default::default(), places: std::sync::Arc::new(std::sync::Mutex::new(Places::load(&root, machine_limits::runner_slots(&size))?)), machine_size: size, machine: None, root, store, service_mode: false, resource, base, coding, launched: None, clock: crate::clock::system(), #[cfg(test)] test_clock: None, runner_interrupted: Default::default(), host: None,
                seeding: Default::default(), tree_locks: Default::default(), disk_usage: Default::default(), holds: Default::default(), live_builds: Default::default(), seeds: Default::default(), #[cfg(test)] user_home: None, #[cfg(test)] build_free_bytes: Some(u64::MAX), #[cfg(test)] target_cap_bytes: None, #[cfg(test)] process_headroom: Some(farcooler_core::process_limit::Headroom { used: 0, limit: usize::MAX }), #[cfg(test)] seed_clone: None, #[cfg(test)] seed_load: None, #[cfg(test)] scratch_base: None, #[cfg(test)] build_base: None, #[cfg(test)] cleanup_check: None, #[cfg(test)] cleanup_test_probe: None, #[cfg(test)] native_unfinished_waiting:  None, #[cfg(test)] boot: None, #[cfg(test)] pane_runner: None, open_file_checks: None },
            notice_wake: None, configuration_locks: Default::default(), shutdown: None, instance: Uuid::now_v7(), last_occupancy: None, trees_recovered: false, next_join_refresh: None, next_main_check: None, last_main_look: None, cleanup_started: None, cancel_refused: Default::default(), landed_unread: Default::default(), recovery: Default::default(), restart_pacing: Default::default(), scheduling: Default::default(),
            _writer: writer, _repository_writer: repository_writer, _landing_writer: landing_writer };
        runtime.validate_native_host()?;
        Ok(runtime)
    }
}
