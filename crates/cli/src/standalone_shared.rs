//! What the standalone runner's updater does the same way on a Mac and on Linux: the release pointer and the
//! links to it, the landing reservation an update waits on, and stopping the runner it replaces. Moved here
//! unchanged from `standalone_runner` (ov-1659), so the Linux updater swaps builds exactly as the Mac one does.

use std::fs::{self, File};
use std::io::ErrorKind;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::Duration;

use farcooler_daemon::landing_update;
use farcooler_transport::ClientError;

use crate::Fallible;
use crate::daemon_link::{self, Link};

pub(crate) const POLL: Duration = Duration::from_millis(250);

/// Where the updater says to run a command: the Mac's words have been "this Mac" since ov-1674.
const HERE: &str = if cfg!(target_os = "macos") { "this Mac" } else { "this computer" };

pub(crate) fn release_build(path: &Path) -> Option<u64> {
    if path.parent()? != Path::new("releases") { return None; }
    let (build, _) = path.file_name()?.to_str()?.split_once('-')?;
    build.parse().ok()
}

pub(crate) fn atomic_link(link: &Path, target: &Path) -> std::io::Result<()> {
    let dir = link.parent().expect("installation links have a parent");
    fs::create_dir_all(dir)?;
    let temp = tempfile::tempdir_in(dir)?;
    let staged = temp.path().join("link");
    symlink(target, &staged)?;
    fs::rename(staged, link)
}

pub(crate) fn publish_links(links: &[(PathBuf, &str)], current: &Path) -> Fallible {
    for (link, binary) in links {
        let target = current.join(binary);
        if fs::read_link(link).ok().as_ref() != Some(&target) {
            atomic_link(link, &target)?;
        }
    }
    Ok(())
}

pub(crate) fn version_of(cli: &Path) -> Result<String, Box<dyn std::error::Error>> {
    let output = Command::new(cli).arg("--version").output()?;
    let version = success(output, "read installed CLI version")?;
    Ok(version.split_whitespace().last().ok_or("Installed CLI returned no version.")?.to_owned())
}

pub(crate) fn success(out: Output, action: &str) -> Result<String, Box<dyn std::error::Error>> {
    if !out.status.success() {
        return Err(format!("Could not {action} ({}): {}", out.status, String::from_utf8_lossy(&out.stderr).trim()).into());
    }
    Ok(String::from_utf8(out.stdout)?)
}

pub(crate) struct Reservation {
    pub(crate) _waiting: File,
    pub(crate) _landing: File,
    pub(crate) link: Option<Link>,
    pub(crate) legacy: bool,
}

pub(crate) async fn reserve(
    runtime: &Path, socket: &Path, database: &Path, wait: bool,
) -> Result<Reservation, Box<dyn std::error::Error>> {
    let waiting = landing_update::announce_update(runtime)?;
    let mut reported = false;
    loop {
        if let Some(landing) = landing_update::try_update(runtime)? {
            let schema = farcooler_store::read_schema(database)?;
            if schema.is_some_and(|schema| schema.before_engine) {
                return Err(farcooler_core::DomainError::PreEngineData.to_string().into());
            }
            if schema.is_some_and(|schema| schema.newer_than_here()) {
                return Err("The runner database is from a newer build.".into());
            }
            let link = match tokio::time::timeout(Duration::from_secs(5), daemon_link::dial(socket)).await? {
                Ok(link) => Some(link),
                Err(ClientError::Connect(err)) if matches!(err.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => None,
                Err(err) => return Err(err.into()),
            };
            let legacy = link.as_ref().is_some_and(|link| !daemon_link::has_landing_update_lock(link));
            if !legacy || farcooler_store::workflow_effects::try_legacy_landing_fence(database)? {
                return Ok(Reservation { _waiting: waiting, _landing: landing, link, legacy });
            }
        }
        if !wait {
            return Err("A landing is in progress. Run the update again with --wait.".into());
        }
        if !reported {
            eprintln!("Waiting for in-flight landing checks or pushes to finish.");
            reported = true;
        }
        tokio::time::sleep(POLL).await;
    }
}

pub(crate) async fn drain(link: Option<Link>, socket: &Path, database: &Path, legacy: bool) -> Fallible {
    if let Some(mut link) = link {
        tokio::time::timeout(Duration::from_secs(5), daemon_link::stop(&mut link)).await??;
    }
    wait_for_runtime_stop(socket).await?;
    if legacy {
        farcooler_store::workflow_effects::clear_legacy_landing_fence(database)?;
    }
    Ok(())
}

/// How long a replacement waits for the runner before it to let go of the
/// runtime directory: three times the stop's own limit (ov-1674), which a
/// runner of this build or later keeps however its web tabs behave, with room
/// for a Mac that's busy.
pub(crate) const STOP_WAIT: Duration = Duration::from_secs(farcooler_daemon::shutdown::LIMIT.as_secs() * 3);

pub(crate) async fn wait_for_runtime_stop(socket: &Path) -> Fallible {
    wait_for_runtime_stop_within(socket, STOP_WAIT).await
}

/// Wait for the runtime lock to be free. Past `wait`, say who still holds it
/// and how to stop them, by pid: the Dec 5 move and its recovery each said
/// only "the previous runner", and nobody could tell which process that was
/// (ov-1674).
pub(crate) async fn wait_for_runtime_stop_within(socket: &Path, wait: Duration) -> Fallible {
    let deadline = tokio::time::Instant::now() + wait;
    while !landing_update::runner_stopped(socket)? {
        if tokio::time::Instant::now() >= deadline {
            let lock = socket.with_extension("lock");
            let holders = lock_holders(&lock);
            if holders.is_empty() && landing_update::runner_stopped(socket)? {
                return Ok(());
            }
            return Err(still_holding(wait, &lock, &holders).into());
        }
        tokio::time::sleep(POLL).await;
    }
    Ok(())
}

/// What to say about a runtime lock still held after `wait`.
pub(crate) fn still_holding(wait: Duration, lock: &Path, holders: &[(u32, String)]) -> String {
    let waited = format!(
        "The previous runner still owns the runtime directory {} seconds after it was asked to stop, \
         past the {} seconds a runner has to stop.",
        wait.as_secs_f64().round() as u64,
        farcooler_daemon::shutdown::LIMIT.as_secs(),
    );
    if holders.is_empty() {
        return format!("{waited} Nothing has {} open now, so it may have just stopped.", lock.display());
    }
    let named: Vec<String> = holders.iter().map(|(pid, program)| format!("pid {pid} ({program})")).collect();
    let pids: Vec<String> = holders.iter().map(|(pid, _)| pid.to_string()).collect();
    format!(
        "{waited} Still holding it: {}. To stop it, run `kill {}` on {HERE}.",
        named.join(", "),
        pids.join(" "),
    )
}

/// The processes with `lock` open, and the program each is running. Read
/// with `lsof` and `ps`, which see processes of any build, including a runner
/// from before this one.
pub(crate) fn lock_holders(lock: &Path) -> Vec<(u32, String)> {
    let lsof = ["/usr/sbin/lsof", "/usr/bin/lsof"].into_iter().find(|p| Path::new(p).exists()).unwrap_or("lsof");
    let Ok(out) = Command::new(lsof).arg("-t").arg("--").arg(lock).output() else { return Vec::new() };
    let mine = std::process::id();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| line.trim().parse::<u32>().ok())
        .filter(|pid| *pid != mine)
        .map(|pid| {
            let program = Command::new("/bin/ps").args(["-o", "comm=", "-p", &pid.to_string()]).output().ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|p| !p.is_empty())
                .unwrap_or_else(|| "a process that has since exited".into());
            (pid, program)
        })
        .collect()
}

