//! A test's stand-in for the process table, which on a real host other tests change at any moment (ov-1636).
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Arc, Mutex};

static HOSTS: Mutex<Vec<(PathBuf, Arc<AtomicBool>)>> = Mutex::new(Vec::new());

/// While this lives, a scan naming a path under `root` sees only the runner itself, or, while `busy`,
/// also a process that is new in every pass and gone before it can be read.
pub(crate) struct FakeHost(Arc<AtomicBool>);

impl FakeHost {
    pub(crate) fn over(root: &Path) -> Self {
        let busy = Arc::new(AtomicBool::new(false));
        let mut hosts = HOSTS.lock().unwrap();
        // The scan names paths both as given and resolved (`/var` is `/private/var` on a Mac).
        for root in [Some(root.to_path_buf()), root.canonicalize().ok()].into_iter().flatten() {
            hosts.push((root, busy.clone()));
        }
        Self(busy)
    }
    pub(crate) fn busy(&self, busy: bool) { self.0.store(busy, Ordering::SeqCst); }
}

impl Drop for FakeHost {
    fn drop(&mut self) { HOSTS.lock().unwrap().retain(|(_, busy)| !Arc::ptr_eq(busy, &self.0)); }
}

/// What one scan of `paths` reads: the fake host over them, else this machine.
pub(super) fn inventory(paths: &[PathBuf]) -> impl FnMut() -> Option<Vec<i32>> + Send + use<> {
    let busy = HOSTS.lock().unwrap().iter()
        .find(|(root, _)| paths.iter().any(|path| path.starts_with(root))).map(|(_, busy)| busy.clone());
    // Above any pid either kernel hands out.
    let next = AtomicI32::new(i32::MAX);
    move || {
        let Some(busy) = &busy else { return super::own_pids() };
        let mut pids = vec![std::process::id() as i32];
        if busy.load(Ordering::SeqCst) { pids.push(next.fetch_sub(1, Ordering::SeqCst)); }
        Some(pids)
    }
}
