//! Scratch directories for tests, removed when the test process ends (ov-541).
//!
//! A test used to make its directory with
//! `std::env::temp_dir().join(format!("farcooler-x-{}", std::process::id()))`
//! and never remove it, so every run left one more entry per test in `$TMPDIR`
//! (685,000 of them by 14 Oct). Every directory made here lives under one root
//! per test process, and that root is deleted by an `atexit` handler, so a test
//! that panics or forgets to clean up leaves nothing either. Code that is not a
//! test has no use for this; it is public only so the crates' own tests can share
//! it.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(0);

/// The profile directory above a Cargo harness. `cfg(test)` cannot identify a
/// harness to a dependency it calls, so config isolation and test-only binary
/// lookup recognize both Cargo layouts here (Rust 1.100 changed it, ov-1125).
/// Built or installed binaries beside the profile must keep their real config.
pub fn cargo_profile(exe: &Path) -> Option<&Path> {
    let dir = exe.parent()?;
    if dir.file_name()? == "deps" {
        return dir.parent();
    }
    let hash = if dir.file_name()? == "out" { dir.parent()? } else { dir };
    let build = hash.parent()?.parent()?;
    (build.file_name()? == "build").then(|| build.parent()).flatten()
}

/// Run `body`, where a panic must not unwind into C: it is dropped.
#[cfg(not(target_arch = "wasm32"))]
fn guarded(body: impl FnOnce()) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(body));
}

/// Registered with `atexit`, where a panic must not unwind into C.
#[cfg(not(target_arch = "wasm32"))]
extern "C" fn remove_root() {
    guarded(|| {
        if let Some(root) = ROOT.get() {
            let _ = std::fs::remove_dir_all(root);
        }
    })
}

/// The directory every scratch directory of this process lives in.
pub fn root() -> &'static Path {
    ROOT.get_or_init(|| {
        // Short, because a test binds a Unix socket in one of these, and a path
        // over about 100 bytes is refused (keep tags short where one is bound).
        // The suffix is the clock's low digits, so a root left by a killed
        // process whose pid has come round again is never the one handed out.
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.subsec_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("fc-t{}-{nanos:x}", std::process::id()));
        std::fs::create_dir_all(&root).expect("a scratch root");
        // SAFETY: `remove_root` is an `extern "C"` function that takes nothing
        // and only removes a directory. No tests run in a browser (ov-768),
        // so there is nothing to remove there and no `atexit` to ask.
        #[cfg(not(target_arch = "wasm32"))]
        unsafe {
            libc::atexit(remove_root);
        }
        root
    })
}

/// A new, empty directory named for `tag`, unique in this process.
pub fn dir(tag: &str) -> PathBuf {
    let dir = root().join(format!("{tag}-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&dir).expect("a scratch directory");
    dir
}

/// The longest path a Unix socket takes here: `sun_path` less its NUL.
pub const SOCKET_PATH_MAX: usize = if cfg!(any(target_os = "linux", target_os = "android")) { 107 } else { 103 };

/// What a test may add below a [`short`] directory and still bind a socket there,
/// such as `/a/root/farcoolerd.sock`.
const SOCKET_ROOM: usize = 32;

/// A new directory directly under `$TMPDIR` with a short name, for a test that
/// binds a Unix socket in it or below it, removed when the value is dropped.
///
/// Never a fixed folder: Ubuntu 26.04's system temporary folder is a 16 GB
/// tmpfs, under the engine's build floor, so a runner made there never builds
/// (ov-1693). A `$TMPDIR` too long for a socket panics and says so, rather than
/// moving the test somewhere the caller didn't choose.
pub fn short(tag: &str) -> Scratch {
    let base = std::env::temp_dir(); // leak-exempt: the directory is removed when dropped
    let (pid, mut made) = (std::process::id(), None);
    while made.is_none() {
        let dir = base.join(format!("{tag}{pid:x}.{:x}", NEXT.fetch_add(1, Ordering::Relaxed)));
        let mut builder = std::fs::DirBuilder::new();
        // This user's alone, which a umask of 002 would not give by itself.
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        match builder.create(&dir) {
            Ok(()) => made = Some(Scratch(dir)),
            // Left by a killed process whose pid has come round again.
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => panic!("a short scratch directory at {}: {e}", dir.display()),
        }
    }
    let made = made.expect("made above");
    // Measured resolved: a test that canonicalizes it binds the longer path.
    let real = made.0.canonicalize().expect("the directory just made");
    if let Err(why) = socket_room(&real) {
        panic!("{why}");
    }
    made
}

/// Whether a socket fits [`SOCKET_ROOM`] below `dir`, and what to do when not.
fn socket_room(dir: &Path) -> Result<(), String> {
    let length = dir.as_os_str().len();
    if length + SOCKET_ROOM <= SOCKET_PATH_MAX {
        return Ok(());
    }
    Err(format!(
        "TMPDIR is too long for a test's Unix socket: {} is {length} bytes, a socket path holds {SOCKET_PATH_MAX}, \
         and tests need {SOCKET_ROOM} below this directory. Set TMPDIR to a short folder on disk, at most {} bytes, \
         such as ~/.t. Not one under /var: the runner refuses a repository there.",
        dir.display(),
        SOCKET_PATH_MAX - SOCKET_ROOM - 16,
    ))
}

/// Writes `text` to `path` with the modes the key and config writer takes: the
/// folder at 0700 and the file at 0600. For a test that plants an
/// `authorized_keys`: left to the umask, Ubuntu's 002 makes both group-writable,
/// and the runner refuses them before it reads a byte (ov-1693).
#[cfg(unix)]
pub fn private_file(path: &Path, text: impl AsRef<[u8]>) {
    use std::os::unix::fs::PermissionsExt as _;
    let mode = |path: &Path, bits| std::fs::set_permissions(path, std::fs::Permissions::from_mode(bits)).expect("chmod");
    let folder = path.parent().expect("a folder");
    std::fs::create_dir_all(folder).expect("mkdir");
    mode(folder, 0o700);
    std::fs::write(path, text).expect("write");
    mode(path, 0o600);
}

/// A scratch directory that goes as soon as its owner does. One from [`temp`]
/// also goes at process exit if its owner never drops it.
pub struct Scratch(PathBuf);

impl Scratch {
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl std::ops::Deref for Scratch {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl AsRef<Path> for Scratch {
    fn as_ref(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// As [`dir`], removed when the value is dropped.
pub fn temp(tag: &str) -> Scratch {
    Scratch(dir(tag))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_temp_directory_goes_when_dropped() {
        let made = temp("dropped");
        let path = made.path().to_path_buf();
        assert!(path.is_dir() && path.starts_with(root()));
        drop(made);
        assert!(!path.exists());
    }

    #[test]
    fn a_short_directory_is_under_tmpdir_private_and_goes_when_dropped() {
        let made = short("s");
        let path = made.path().to_path_buf();
        assert_eq!(path.parent().unwrap(), std::env::temp_dir().as_path()); // leak-exempt: compares a path, makes nothing
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&path).unwrap().permissions()) & 0o777, 0o700);
        assert_ne!(short("s").path(), path);
        drop(made);
        assert!(!path.exists());
    }

    #[test]
    fn a_directory_too_long_for_a_socket_says_to_shorten_tmpdir() {
        assert_eq!(socket_room(Path::new(&"d".repeat(SOCKET_PATH_MAX - SOCKET_ROOM))), Ok(()));
        let why = socket_room(Path::new(&"d".repeat(SOCKET_PATH_MAX - SOCKET_ROOM + 1))).unwrap_err();
        assert!(why.contains("Set TMPDIR"), "{why}");
    }

    #[test]
    fn cargo_harnesses_in_both_layouts_name_their_profile() {
        for profile in ["target/debug", "custom-target/release", "custom-target/aarch64-apple-darwin/ci"] {
            let profile = Path::new(profile);
            for layout in ["deps/test-hash", "build/package/hash/test-hash", "build/package/hash/out/test-hash"] {
                assert_eq!(cargo_profile(&profile.join(layout)), Some(profile));
            }
            assert_eq!(cargo_profile(&profile.join("farcoolerd")), None);
        }
        assert_eq!(cargo_profile(Path::new("/usr/local/bin/farcooler")), None);
        assert_eq!(cargo_profile(Path::new("target/debug/build/package-hash/build-script-build")), None);
    }

    #[test]
    fn two_directories_are_distinct_and_empty() {
        let a = dir("same");
        let b = dir("same");
        assert_ne!(a, b);
        assert!(a.starts_with(root()) && a.is_dir());
        assert_eq!(std::fs::read_dir(&a).unwrap().count(), 0);
    }

    #[test]
    fn the_root_is_removed_when_the_process_ends() {
        // A child process makes a directory and exits normally; the root it
        // made must be gone afterwards.
        let exe = std::env::current_exe().unwrap();
        let out = std::process::Command::new(exe)
            .args(["scratch::tests::child_makes_a_directory", "--exact", "--nocapture", "--ignored"])
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        let made = text.lines().find_map(|l| l.strip_prefix("SCRATCH=")).expect("the child printed its directory");
        assert!(!Path::new(made.trim()).exists(), "{made} outlived its process");
    }

    #[test]
    #[ignore = "run by the test above, as a child process"]
    fn child_makes_a_directory() {
        println!("SCRATCH={}", dir("child").display());
    }
}
