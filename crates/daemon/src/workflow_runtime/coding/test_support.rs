//! The test stand-ins of `Exec`, gathered so a new seam edits this file, not the engine's hub (ov-1994).
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::build_cleanup;

/// What clones a name from one folder into another, in place of the disk's own.
type CloneTree = fn(&crate::beneath::Folder, &std::ffi::OsStr, &crate::beneath::Folder) -> std::io::Result<()>;

/// What a test replaces on an `Exec`; `Exec.seams` holds one, and `ExecSeams::new()` is the production-like default.
#[derive(Clone)]
pub(crate) struct ExecSeams {
    pub(in crate::workflow_runtime) test_clock: Option<(crate::clock::TestClock, Duration)>,
    /// A test's stand-in for the runner user's home, where git and ssh read their own configuration (ov-1026).
    pub(in crate::workflow_runtime) user_home: Option<PathBuf>,
    /// What a test does to the plan of each step's view, by its path, before the step starts (ov-2140).
    pub(in crate::workflow_runtime) break_view: Option<fn(&Path)>,
    pub(in crate::workflow_runtime) build_free_bytes: Option<u64>,
    /// A test's build folder cap in bytes, under the workflow's whole gigabytes (ov-1776).
    pub(in crate::workflow_runtime) target_cap_bytes: Option<u64>,
    /// This user's processes and limit as a test sets them; `None` reads the machine's (ov-1501).
    pub(in crate::workflow_runtime) process_headroom: Option<farcooler_core::process_limit::Headroom>,
    /// A test's stand-in for the platform's file clone under the dependency seed (ov-1524).
    pub(in crate::workflow_runtime) seed_clone: Option<CloneTree>,
    /// A test's stand-in for the load the dependency seed waits under; `None` reads as no load (ov-1843).
    pub(in crate::workflow_runtime) seed_load: Option<std::sync::Arc<dyn Fn() -> Option<f64> + Send + Sync>>,
    /// Where a test's scratch folders go; by default beside its engine root (ov-1516).
    pub(in crate::workflow_runtime) scratch_base: Option<PathBuf>,
    /// Where a test wants builders' output, apart from its scratch (ov-1768).
    pub(in crate::workflow_runtime) build_base: Option<PathBuf>,
    pub(in crate::workflow_runtime) cleanup_check: Option<std::sync::Arc<(tokio::sync::Notify, tokio::sync::Notify)>>,
    pub(in crate::workflow_runtime) cleanup_test_probe: Option<build_cleanup::CleanupTestProbe>,
    /// Let the resumed-turn fixture observe the wait from its spawned effect.
    pub(in crate::workflow_runtime) native_unfinished_waiting: Option<std::sync::Arc<tokio::sync::Notify>>,
    /// A test's stand-in for the machine's running boot; `None` reads the kernel's (ov-1620).
    pub(in crate::workflow_runtime) boot: Option<crate::boot_session::Boot>,
    /// A test's runner for every native step's panes, in place of each step's private tmux server (ov-1858).
    pub(in crate::workflow_runtime) pane_runner: Option<std::sync::Arc<dyn crate::pane_runner::PaneRunner>>,
    /// Runs as each `workflow.get` read begins, where a test makes the disk as slow as it wants (ov-2162).
    pub(crate) slow_read: Option<std::sync::Arc<dyn Fn() + Send + Sync>>,
}

impl ExecSeams {
    /// No stand-ins, except plenty of free disk and process headroom.
    pub(crate) fn new() -> Self {
        Self {
            test_clock: None, user_home: None, break_view: None, build_free_bytes: Some(u64::MAX), target_cap_bytes: None,
            process_headroom: Some(farcooler_core::process_limit::Headroom { used: 0, limit: usize::MAX }),
            seed_clone: None, seed_load: None, scratch_base: None, build_base: None, cleanup_check: None,
            cleanup_test_probe: None, native_unfinished_waiting: None, boot: None, pane_runner: None, slow_read: None,
        }
    }
}
