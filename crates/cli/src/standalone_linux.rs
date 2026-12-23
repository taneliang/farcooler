//! The standalone canary runner on Linux (ov-1659): installed and updated on the computer itself, with no sshd,
//! from the same signed feed as the Mac's (`scripts/install-linux-runner.sh` verifies it), and kept running by the
//! systemd user unit `runner install` writes (`runner_install::unit`). Swaps builds the way the Mac updater does,
//! through `standalone_shared`: each build in its own `releases/<build>-…`, one `current` pointer, the landing
//! reservation and the runner's stop before the pointer moves, and the previous build back if the new one never
//! answers as the unit.

use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use farcooler_daemon_contracts::standalone_macos::{INSTALL_LOCK, SYSTEMD_UNIT, install_root};
use farcooler_protocol::{BUILD, CHANNEL, Channel, build_identity::same_build};
use rustix::fs::{FlockOperation, flock};

use crate::Fallible;
use crate::daemon_link;
use crate::standalone_shared::{POLL, atomic_link, drain, publish_links, release_build, reserve, version_of, wait_for_runtime_stop};

const CLI: &str = "farcooler-canary";
const DAEMON: &str = "farcoolerd-canary";
const LFS_FILTER: &str = "farcooler-lfs-filter";
const INSTALLER: &str = "install-linux-runner.sh";
/// Each build carries the installer it was built with, as the Mac archive does; the Linux archive has none of its
/// own, so the CLI writes this copy into the release.
const INSTALLER_TEXT: &str = include_str!("../../../scripts/install-linux-runner.sh");
/// The archive's names (cargo's) and the names each takes in a release (this channel's).
const PAYLOAD: [(&str, &str); 3] = [("farcooler", CLI), ("farcoolerd", DAEMON), ("farcooler-lfs-filter", LFS_FILTER)];
/// How long a new build has to answer as the unit.
const START_WAIT: Duration = Duration::from_secs(30);

struct Install {
    home: PathBuf,
    root: PathBuf,
}

impl Install {
    fn local(runner: Option<&str>) -> Result<Self, Box<dyn std::error::Error>> {
        // SAFETY: geteuid has no preconditions.
        let uid = unsafe { libc::geteuid() };
        if runner.is_some() || CHANNEL != Channel::Canary || uid == 0 {
            return Err("The standalone updater runs on this computer as the canary runner's own user, not root.".into());
        }
        if farcooler_daemon_contracts::paths::selection()?.is_explicit() {
            return Err("Unset FARCOOLER_HOME before installing or updating the standalone runner.".into());
        }
        let home = PathBuf::from(std::env::var("HOME")?);
        if !home.is_absolute() || home.to_string_lossy().chars().any(char::is_control) {
            return Err("The account needs an absolute home directory without control characters.".into());
        }
        let root = install_root(&home);
        Ok(Self { home, root })
    }

    fn unit_path(&self) -> PathBuf {
        self.home.join(".config/systemd/user").join(SYSTEMD_UNIT)
    }

    /// What's on PATH for a person at a terminal. The unit starts the daemon through the second one.
    fn links(&self) -> [(PathBuf, &'static str); 2] {
        [(self.home.join(".local/bin").join(CLI), CLI), (self.home.join(".local/bin").join(DAEMON), DAEMON)]
    }
}

/// The installed build's own installer, as the Mac's runs it.
fn installer(runner: Option<&str>, json: bool) -> Result<Command, Box<dyn std::error::Error>> {
    let install = Install::local(runner)?;
    let script = install.root.join("current").join(INSTALLER);
    if !script.is_file() {
        return Err("Install the standalone canary runner first. See docs/runners.md.".into());
    }
    let mut command = Command::new("/bin/bash");
    command.arg(script);
    if json {
        command.arg("--report-json");
    }
    Ok(command)
}

/// `runner version`: the installed build and the newest one the feed offers, as the Mac's.
pub(crate) fn version(json: bool) -> Fallible {
    Err(installer(None, json)?.arg("--version").exec().into())
}

/// `runner update`: run the installed build's own installer, as the Mac's does.
pub(crate) fn update(runner: Option<&str>, wait: bool, json: bool) -> Fallible {
    let mut command = installer(runner, json)?;
    if wait {
        command.arg("--wait");
    }
    Err(command.exec().into())
}

pub(crate) async fn activate(
    runner: Option<&str>, build: u64, payload: &Path, migrate_app: Option<&Path>, wait: bool, dry_run: bool,
) -> Fallible {
    if migrate_app.is_some() {
        return Err("--migrate-app moves a Mac app's runner; there's no app on Linux.".into());
    }
    let install = Install::local(runner)?;
    let current = install.root.join("current");
    let _mutex = if dry_run { None } else {
        fs::create_dir_all(&install.root)?;
        let mutex = OpenOptions::new().read(true).write(true).create(true).truncate(false)
            .open(install.root.join(INSTALL_LOCK))?;
        if let Err(err) = flock(&mutex, FlockOperation::NonBlockingLockExclusive) {
            return Err(format!("Cannot lock the standalone runner installation: {err}").into());
        }
        Some(mutex)
    };
    // Under the lock `runner retire` takes too, so an update never turns the service back on after it (ov-1701).
    farcooler_daemon_contracts::start_hold::check(&farcooler_daemon_contracts::paths::runtime_dir()?)?;
    let previous = match fs::read_link(&current) {
        Ok(path) => Some(path),
        Err(err) if err.kind() == ErrorKind::NotFound => None,
        Err(err) => return Err(err.into()),
    };
    let installed = previous.as_deref().map(|path| {
        release_build(path).ok_or("Invalid standalone runner installation pointer.")
    }).transpose()?;
    if installed.is_some_and(|old| build < old) {
        return Err("The canary feed is older than the installed runner.".into());
    }
    for (name, _) in PAYLOAD {
        let path = payload.join(name);
        if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Err(format!("The runner payload has no {name}.").into());
        }
    }
    let links = install.links();
    let mut replaced = Vec::new();
    for (link, binary) in &links {
        if take_over(link, &current.join(binary))? {
            replaced.push(link.clone());
        }
    }
    let unit = crate::runner_install::unit();
    let unit_path = install.unit_path();
    let old_unit = match fs::read(&unit_path) {
        Ok(text) => Some(text),
        Err(err) if err.kind() == ErrorKind::NotFound => None,
        Err(err) => return Err(err.into()),
    };
    let runtime = if dry_run {
        farcooler_daemon_contracts::paths::runtime_dir()?
    } else {
        farcooler_daemon_contracts::paths::ensure_runtime_dir()?
    };
    let socket = runtime.join("farcoolerd.sock");
    let database = runtime.join("farcooler.db");
    if dry_run {
        println!("{}", dry_run_report(build, installed, &current, &links, &replaced, &unit_path,
            old_unit.as_deref() != Some(unit.as_bytes())));
        return Ok(());
    }
    // A user manager is what keeps the runner, so it's checked before anything changes.
    systemctl(&["show-environment"]).map_err(|_| no_manager())?;

    if installed == Some(build) && old_unit.as_deref() == Some(unit.as_bytes()) && replaced.is_empty() {
        publish_links(&links, &current)?;
        start_unit()?;
        wait_for_unit(&socket, &version_of(&current.join(CLI))?).await?;
        println!("Standalone canary runner build {build} is up to date.");
        return Ok(());
    }

    // Stage the release before reserving the landing fence or stopping the old runner.
    // Previous releases stay: panes already running may refer to their CLI.
    let releases = install.root.join("releases");
    fs::create_dir_all(&releases)?;
    let release = tempfile::Builder::new().prefix(&format!("{build}-")).tempdir_in(&releases)?;
    for (from, to) in PAYLOAD {
        fs::rename(payload.join(from), release.path().join(to))?;
    }
    let installer = release.path().join(INSTALLER);
    fs::write(&installer, INSTALLER_TEXT)?;
    fs::set_permissions(&installer, fs::Permissions::from_mode(0o755))?;

    let reservation = reserve(&runtime, &socket, &database, wait).await?;
    // The unit's runner is stopped by its manager, which would otherwise start it again; a runner the unit doesn't
    // run (started on demand, or by hand) is asked to stop, as the Mac's is.
    let link = if unit_active() {
        drop(reservation.link);
        systemctl(&["stop", SYSTEMD_UNIT])?;
        None
    } else {
        reservation.link
    };
    drain(link, &socket, &database, reservation.legacy).await?;

    let activation = async {
        write_unit(&unit_path, unit.as_bytes())?;
        let path = release.path().strip_prefix(&install.root)?.to_owned();
        atomic_link(&current, &path)?;
        publish_links(&links, &current)?;
        start_unit()?;
        wait_for_unit(&socket, BUILD).await
    }.await;
    if let Err(error) = activation {
        let Some(previous) = previous else {
            // Nothing to go back to, and the release this pointed at goes with this run.
            let _ = systemctl(&["stop", SYSTEMD_UNIT]);
            let _ = fs::remove_file(&current);
            return Err(error);
        };
        let rollback = async {
            let _ = systemctl(&["stop", SYSTEMD_UNIT]);
            wait_for_runtime_stop(&socket).await?;
            atomic_link(&current, &previous)?;
            match &old_unit {
                Some(text) => write_unit(&unit_path, text)?,
                None => fs::remove_file(&unit_path)?,
            }
            start_unit()?;
            wait_for_unit(&socket, &version_of(&current.join(CLI))?).await
        }.await;
        return match rollback {
            Ok(()) => Err(format!("Standalone runner update failed: {error} Previous release restored.").into()),
            Err(rollback) => Err(format!("Standalone runner update failed: {error} Could not restart the previous release: {rollback}").into()),
        };
    }
    let _ = release.keep();
    linger(&install.home);
    println!("Standalone canary runner build {build} is running.");
    Ok(())
}

/// Whether `link` may become a link to `target`: it is one already, there's nothing there, or it's a file `runner
/// install` copied there over ssh, which this install takes over (true). A link to anything else is another
/// installation's.
fn take_over(link: &Path, target: &Path) -> Result<bool, Box<dyn std::error::Error>> {
    match fs::symlink_metadata(link) {
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err.into()),
        Ok(meta) if meta.file_type().is_symlink() => match fs::read_link(link)? {
            old if old == target => Ok(false),
            _ => Err(format!("{} already exists and is managed by another installation.", link.display()).into()),
        },
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err(format!("{} already exists and isn't a Far Cooler binary.", link.display()).into()),
    }
}

fn dry_run_report(
    build: u64, installed: Option<u64>, current: &Path, links: &[(PathBuf, &str)], replaced: &[PathBuf], unit: &Path,
    unit_changes: bool,
) -> String {
    let mut lines = vec![match installed {
        Some(old) if old == build => format!("Build {build} is installed already."),
        Some(old) => format!("Would update build {old} to build {build}."),
        None => format!("Would install build {build}."),
    }];
    lines.push(format!("Would point {} at the new release.", current.display()));
    for (link, binary) in links {
        let taking = if replaced.contains(link) { ", replacing the copy `runner install` put there" } else { "" };
        lines.push(format!("Would link {} to {}{taking}.", link.display(), current.join(binary).display()));
    }
    lines.push(if unit_changes { format!("Would write {}.", unit.display()) } else { format!("{} is current.", unit.display()) });
    lines.push(format!("Would restart {SYSTEMD_UNIT} and wait for it to answer."));
    lines.join("\n")
}

fn write_unit(path: &Path, content: &[u8]) -> Fallible {
    let dir = path.parent().expect("the unit path has a parent");
    fs::create_dir_all(dir)?;
    let mut staged = tempfile::NamedTempFile::new_in(dir)?;
    staged.write_all(content)?;
    staged.as_file().set_permissions(fs::Permissions::from_mode(0o644))?;
    staged.persist(path)?;
    Ok(())
}

/// Reload the unit, enable it for every boot, and (re)start it on the build `current` names.
fn start_unit() -> Fallible {
    systemctl(&["daemon-reload"])?;
    systemctl(&["enable", SYSTEMD_UNIT])?;
    systemctl(&["restart", SYSTEMD_UNIT])?;
    Ok(())
}

fn unit_active() -> bool {
    systemctl(&["is-active", "--quiet", SYSTEMD_UNIT]).is_ok()
}

fn systemctl(args: &[&str]) -> Result<String, Box<dyn std::error::Error>> {
    let output = Command::new("systemctl").arg("--user").args(args).stdin(Stdio::null()).output()?;
    crate::standalone_shared::success(output, &format!("run systemctl --user {}", args.join(" ")))
}

fn no_manager() -> Box<dyn std::error::Error> {
    "This account has no systemd user manager to run the runner. Sign in to a session on this computer, or have \
     an administrator run `sudo loginctl enable-linger $USER`."
        .into()
}

/// The unit's main process, when it has one.
fn main_pid() -> Option<u32> {
    systemctl(&["show", "--property=MainPID", "--value", SYSTEMD_UNIT]).ok()?.trim().parse().ok().filter(|pid| *pid != 0)
}

/// Wait for the runner on `socket` to be the unit's own process, answering as the `expected` build.
async fn wait_for_unit(socket: &Path, expected: &str) -> Fallible {
    let deadline = tokio::time::Instant::now() + START_WAIT;
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(link)) = tokio::time::timeout(Duration::from_secs(1), daemon_link::dial(socket)).await {
            let pid = main_pid();
            if pid.is_some() && pid == link.local_pid().and_then(|p| u32::try_from(p).ok()) && same_build(link.daemon_build(), expected) {
                return Ok(());
            }
        }
        tokio::time::sleep(POLL).await;
    }
    Err(format!(
        "The new runner did not answer as {SYSTEMD_UNIT}. Check `journalctl --user -u {SYSTEMD_UNIT}` and rerun the installer."
    ).into())
}

/// Keep the user manager, and so the runner, after the last logout. Without lingering systemd stops a user's
/// units when their last session ends, which is exactly when a runner has to stay up.
fn linger(home: &Path) {
    let user = std::env::var("USER").ok().filter(|u| !u.is_empty())
        .or_else(|| home.file_name().map(|n| n.to_string_lossy().into_owned())).unwrap_or_default();
    let on = |out: std::io::Result<std::process::Output>| out.is_ok_and(|o| o.status.success());
    let lingering = Command::new("loginctl").args(["show-user", &user, "--property=Linger", "--value"]).output()
        .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "yes");
    if lingering || on(Command::new("loginctl").args(["enable-linger", &user]).stdin(Stdio::null()).output()) {
        return;
    }
    println!("This runner stops when you sign out: lingering couldn't be turned on. To keep it running, run");
    println!("    sudo loginctl enable-linger {user}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_installer_each_build_carries_is_the_linux_one() {
        assert!(INSTALLER_TEXT.starts_with("#!/bin/bash\n"));
        assert!(INSTALLER_TEXT.contains("runner standalone-activate"));
        assert!(INSTALLER_TEXT.contains("$feed/arm64/latest"), "Linux reads the one signed manifest canary.yml publishes");
        // The pin is the Mac installer's: one signing key for the whole feed.
        let mac = include_str!("../../../scripts/install-mac-runner.sh");
        let pin = |text: &str| text.lines().find(|l| l.contains("canary ssh-ed25519")).map(str::to_string);
        assert!(pin(INSTALLER_TEXT).is_some());
        assert_eq!(pin(INSTALLER_TEXT), pin(mac));
    }

    #[test]
    fn a_copy_runner_install_left_is_taken_over_and_another_installs_link_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("current/farcooler-canary");
        let link = dir.path().join("farcooler-canary");
        assert!(!take_over(&link, &target).unwrap(), "nothing there");
        fs::write(&link, b"binary").unwrap();
        assert!(take_over(&link, &target).unwrap(), "runner install's copy");
        fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(!take_over(&link, &target).unwrap(), "ours already");
        fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(dir.path().join("elsewhere"), &link).unwrap();
        assert!(take_over(&link, &target).unwrap_err().to_string().contains("another installation"));
    }

    #[test]
    fn a_release_takes_this_channels_names() {
        let names: Vec<&str> = PAYLOAD.iter().map(|(_, to)| *to).collect();
        assert_eq!(names, [
            Channel::Canary.cli_binary_name(), Channel::Canary.daemon_binary_name(),
            "farcooler-lfs-filter",
        ]);
    }
}
