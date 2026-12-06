//! Prefer the service manager for standalone runner startup: launchd on a Mac when the job is loaded, the
//! systemd user manager on Linux (ov-1659).

use std::io;
use std::path::{Path, PathBuf};

/// `scripts/mac-runner-first-move-rehearsal.py` compiles in scratch labels so
/// it can run beside a real runner. Read at compile time only: no shipped
/// build can be pointed at another job.
pub const LABEL: &str = match option_env!("FARCOOLER_REHEARSAL_STANDALONE_LABEL") {
    Some(label) => label,
    None => "com.farcooler.daemon.canary.standalone",
};
pub const INSTALL_LOCK: &str = "activate.lock";

pub fn install_root(home: &Path) -> PathBuf {
    home.join(".local/share/farcooler-runner-canary")
}

/// Whether this account's runner is the standalone one: the installer's
/// release pointer is there. `FARCOOLER_HOME` selects another runtime.
pub fn is_installed() -> bool {
    farcooler_protocol::CHANNEL == farcooler_protocol::Channel::Canary
        && std::env::var_os("FARCOOLER_HOME").is_none()
        && std::env::var_os("HOME")
            .is_some_and(|home| install_root(Path::new(&home)).join("current").is_symlink())
}

/// True when launchd owns startup. An updater holding the exclusive lock
/// will start the job itself, so clients can wait for the socket. If the job
/// has yet to load, clients can use their ordinary on-demand startup.
#[cfg(target_os = "macos")]
pub fn start_if_installed() -> io::Result<bool> {
    use std::process::Command;

    // Held shared until the job is started, so no updater begins in between.
    let _held = match release_lock()? {
        None => return Ok(false),
        Some(Lock::Updating) => return Ok(true),
        Some(Lock::Free(held)) => held,
    };
    // SAFETY: geteuid has no preconditions.
    let uid = unsafe { libc::geteuid() };
    // The job runs in the login session (ov-1641). One from before that ran in the user domain.
    for domain in ["gui", "user"] {
        let output = Command::new("/bin/launchctl")
            .args(["kickstart", &format!("{domain}/{uid}/{LABEL}")]).output()?;
        if kickstart_result(output)? {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(target_os = "macos")]
fn kickstart_result(output: std::process::Output) -> io::Result<bool> {
    match output.status.code() {
        Some(0) => Ok(true),
        // Before the first Aqua login loads the LaunchAgent, launchctl reports
        // no login session's domain (112) or "Could not find service" (113).
        Some(112 | 113) => Ok(false),
        _ => Err(io::Error::other(format!(
            "Could not start the standalone LaunchAgent: {}",
            String::from_utf8_lossy(&output.stderr).trim(),
        ))),
    }
}

/// What the install lock says to a program run from one of the standalone runner's releases.
#[cfg(any(target_os = "macos", target_os = "linux"))]
enum Lock {
    /// An updater holds it, and will start the runner itself.
    Updating,
    /// Nobody updates; the shared lock is held for as long as this is.
    Free(std::fs::File),
}

/// The install lock's state, when this program is one of the standalone runner's releases; `None` when it's
/// another install, or another channel or runtime.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn release_lock() -> io::Result<Option<Lock>> {
    use std::fs::{self, File};

    use rustix::fs::{FlockOperation, flock};
    use rustix::io::Errno;

    if farcooler_protocol::CHANNEL != farcooler_protocol::Channel::Canary
        || std::env::var_os("FARCOOLER_HOME").is_some()
    {
        return Ok(None);
    }
    let Some(home) = std::env::var_os("HOME") else { return Ok(None) };
    let root = install_root(Path::new(&home));
    let Ok(releases) = fs::canonicalize(root.join("releases")) else { return Ok(None) };
    let exe = fs::canonicalize(std::env::current_exe()?)?;
    if exe.parent().and_then(Path::parent) != Some(releases.as_path()) {
        return Ok(None);
    }

    let lock = File::open(root.join(INSTALL_LOCK))?;
    match flock(&lock, FlockOperation::NonBlockingLockShared) {
        Err(err) if err == Errno::WOULDBLOCK => Ok(Some(Lock::Updating)),
        Err(err) => Err(err.into()),
        Ok(()) => Ok(Some(Lock::Free(lock))),
    }
}

/// The standalone runner's systemd user unit on Linux (ov-1659). The same file `runner install` writes over ssh
/// for this channel, so a runner is supervised by one unit however it was installed.
pub const SYSTEMD_UNIT: &str = "farcooler-canary.service";

/// True when the systemd user manager owns startup: an updater holding the lock starts the unit itself, and
/// otherwise the unit is started here. A host with no user manager to ask (no lingering, no login session)
/// leaves clients their ordinary on-demand startup, as a Mac before its first login does.
#[cfg(target_os = "linux")]
pub fn start_if_installed() -> io::Result<bool> {
    use std::process::{Command, Stdio};

    let _held = match release_lock()? {
        None => return Ok(false),
        Some(Lock::Updating) => return Ok(true),
        Some(Lock::Free(held)) => held,
    };
    let started = Command::new("systemctl").args(["--user", "start", SYSTEMD_UNIT])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    Ok(started.is_ok_and(|status| status.success()))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn start_if_installed() -> io::Result<bool> {
    Ok(false)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::kickstart_result;
    use std::os::unix::process::ExitStatusExt;
    use std::process::{ExitStatus, Output};

    fn output(status: ExitStatus, stderr: &str) -> Output {
        Output { status, stdout: Vec::new(), stderr: stderr.as_bytes().to_vec() }
    }

    #[test]
    fn only_an_unloaded_launch_agent_allows_on_demand_startup() {
        assert!(kickstart_result(output(ExitStatus::from_raw(0), "")).unwrap());
        assert!(!kickstart_result(output(ExitStatus::from_raw(113 << 8), "Could not find service")).unwrap());
        assert!(!kickstart_result(output(ExitStatus::from_raw(112 << 8), "Could not find domain")).unwrap());
        let denied = kickstart_result(output(ExitStatus::from_raw(1 << 8), "Operation not permitted"));
        assert!(denied.unwrap_err().to_string().contains("Operation not permitted"));
        assert!(kickstart_result(output(ExitStatus::from_raw(libc::SIGTERM), "")).is_err());
    }
}
