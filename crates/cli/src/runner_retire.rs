//! `runner retire`: stop this computer's runner for good (ov-1701). After a move the old copy still has the moved
//! runner's identity, and its service started it again at the next login, as did any CLI command. Retiring marks the
//! runtime directory (`start_hold`), which the CLI and `farcoolerd` both check before starting a daemon, turns the
//! service off, and stops the daemon. `--undo` takes all of that back.

use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::Output;

use farcooler_daemon_contracts::paths;
use farcooler_daemon_contracts::standalone_macos::{INSTALL_LOCK, LABEL, install_root};
use farcooler_daemon_contracts::start_hold::StartHold;
use farcooler_protocol::{CHANNEL, Channel};
use rustix::fs::{FlockOperation, flock};

use crate::{Fallible, daemon_link, runner_install, standalone_shared};

#[derive(clap::Args, Debug)]
pub(crate) struct Args {
    /// Use a retired runner here again: turn its service back on and start it. Only when no other machine runs with
    /// its identity.
    #[arg(long)]
    pub(crate) undo: bool,
}

type Error = Box<dyn std::error::Error>;
/// Runs a program with arguments: the real one, or a test's.
pub(crate) type Run<'a> = &'a dyn Fn(&str, &[&str]) -> std::io::Result<Output>;

pub(crate) fn command(program: &str, args: &[&str]) -> std::io::Result<Output> {
    std::process::Command::new(program).args(args).stdin(std::process::Stdio::null()).output()
}

pub(crate) async fn run(runner: Option<&str>, args: Args, json: bool) -> Fallible {
    if runner.is_some() {
        return Err("Run `runner retire` on the runner's own computer, as its Unix user, without --runner.".into());
    }
    let selection = paths::selection()?;
    let root = selection.root();
    if !root.join("farcooler.db").is_file() {
        return Err(format!("There's no {} runner here: {} has no farcooler.db.", CHANNEL.cli_binary_name(), root.display()).into());
    }
    // A runtime named by FARCOOLER_HOME isn't the one the service runs.
    let home = if selection.is_explicit() { None } else { Some(PathBuf::from(std::env::var("HOME")?)) };
    let _updates = home.as_deref().map(hold_updates).transpose()?;
    let service = home.as_deref().and_then(|home| Service::installed(home, cfg!(target_os = "macos")));
    let (action, said) = if args.undo {
        undo(root, service.as_ref(), &command)?
    } else {
        ("retired", retire(root, service.as_ref(), &command).await?)
    };
    if json {
        println!("{}", serde_json::json!({ "action": action, "message": said }));
    } else {
        println!("{said}");
    }
    Ok(())
}

/// The standalone runner's install lock, so no update starts the runner while its service is turned off or on.
/// `None` when no standalone runner is installed.
fn hold_updates(home: &Path) -> Result<Option<File>, Error> {
    if CHANNEL != Channel::Canary { return Ok(None); }
    let path = install_root(home).join(INSTALL_LOCK);
    let lock = match OpenOptions::new().read(true).write(true).open(&path) {
        Ok(lock) => lock,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Couldn't open {}: {err}", path.display()).into()),
    };
    match flock(&lock, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => Ok(Some(lock)),
        Err(rustix::io::Errno::WOULDBLOCK) => Err("The runner is being updated or started now. Nothing was changed. Run this again in a moment.".into()),
        Err(err) => Err(format!("Couldn't lock {}: {err}", path.display()).into()),
    }
}

/// The user services that start this channel's daemon on this computer.
enum Service {
    Systemd(&'static str),
    /// Each installed LaunchAgent's label and plist.
    Launchd { uid: u32, agents: Vec<(&'static str, PathBuf)> },
}

impl Service {
    fn installed(home: &Path, mac: bool) -> Option<Self> {
        if !mac {
            let unit = runner_install::systemd_unit_name();
            return home.join(".config/systemd/user").join(unit).exists().then_some(Service::Systemd(unit));
        }
        let standalone = (CHANNEL == Channel::Canary).then_some(LABEL);
        let agents: Vec<_> = standalone.into_iter().chain([runner_install::launchd_label()])
            .map(|label| (label, home.join(format!("Library/LaunchAgents/{label}.plist"))))
            .filter(|(_, plist)| plist.exists()).collect();
        // SAFETY: geteuid has no preconditions.
        (!agents.is_empty()).then(|| Service::Launchd { uid: unsafe { libc::geteuid() }, agents })
    }

    /// Stop the service, and keep it from starting at the next login or boot.
    fn turn_off(&self, run: Run) -> Result<(), Error> {
        match self {
            Service::Systemd(unit) => ok(run("systemctl", &["--user", "disable", "--now", unit])?, "turn off", unit),
            Service::Launchd { uid, agents } => {
                for (label, _) in agents {
                    // A LaunchAgent is off for the account, so this outlasts the plist's RunAtLoad. Off first: a job
                    // that's only unloaded comes back at the next login.
                    launchctl_each(run, "disable", *uid, label)?;
                    // The login session's domain, and the one runners from before ov-1641 ran in.
                    for domain in ["gui", "user"] {
                        let job = format!("{domain}/{uid}/{label}");
                        if !loaded(run, &job)? { continue; }
                        let out = run("/bin/launchctl", &["bootout", &job])?;
                        if !out.status.success() && loaded(run, &job)? { ok(out, "unload", &job)?; }
                    }
                }
                Ok(())
            }
        }
    }

    /// Let the service start again at login or boot, without starting it now.
    fn turn_on(&self, run: Run) -> Result<(), Error> {
        match self {
            Service::Systemd(unit) => ok(run("systemctl", &["--user", "enable", unit])?, "turn on", unit),
            Service::Launchd { uid, agents } => agents.iter().try_for_each(|(label, _)| launchctl_each(run, "enable", *uid, label)),
        }
    }

    fn start(&self, run: Run) -> Result<(), Error> {
        match self {
            Service::Systemd(unit) => ok(run("systemctl", &["--user", "start", unit])?, "start", unit),
            Service::Launchd { uid, agents } => {
                let (domain, (label, plist)) = (format!("gui/{uid}"), &agents[0]);
                let job = format!("{domain}/{label}");
                if !loaded(run, &job)? {
                    // Its plist starts it as it loads.
                    return ok(run("/bin/launchctl", &["bootstrap", &domain, &plist.to_string_lossy()])?, "load", &job);
                }
                ok(run("/bin/launchctl", &["kickstart", &job])?, "start", &job)
            }
        }
    }
}

/// `launchctl disable` or `enable` for `label` in both of the account's domains. One of them may not exist now, with
/// nobody logged in, so either is enough. launchd keeps `disable` for the account, outside the runtime directory, and
/// won't load a disabled job, so an install that finds no mark still has to `enable` its label.
pub(crate) fn launchctl_each(run: Run, verb: &str, uid: u32, label: &str) -> Result<(), Error> {
    let gui = run("/bin/launchctl", &[verb, &format!("gui/{uid}/{label}")])?;
    let user = run("/bin/launchctl", &[verb, &format!("user/{uid}/{label}")])?;
    if gui.status.success() { Ok(()) } else { ok(user, verb, label) }
}

fn loaded(run: Run, job: &str) -> std::io::Result<bool> {
    Ok(run("/bin/launchctl", &["print", job])?.status.success())
}

fn ok(out: Output, verb: &str, what: &str) -> Result<(), Error> {
    if out.status.success() { return Ok(()); }
    Err(format!("Couldn't {verb} {what} ({}): {}", out.status, String::from_utf8_lossy(&out.stderr).trim()).into())
}

async fn retire(root: &Path, service: Option<&Service>, run: Run<'_>) -> Result<String, Error> {
    // The mark goes first, so nothing starts a daemon between here and the service being off.
    StartHold::Retired.set(root).map_err(|e| format!("Couldn't mark {} retired: {e}", root.display()))?;
    let cli = CHANNEL.cli_binary_name();
    // Stopped even when the service couldn't be turned off: the mark alone keeps it from starting again.
    let off = service.map_or(Ok(()), |service| service.turn_off(run));
    let socket = root.join("farcoolerd.sock");
    let stopped = match daemon_link::stop_on(&socket).await {
        Ok(()) => standalone_shared::wait_for_runtime_stop(&socket).await,
        failed => failed,
    };
    let failed: Vec<String> = [off, stopped].into_iter().filter_map(|r| r.err().map(|e| e.to_string())).collect();
    if !failed.is_empty() {
        return Err(format!("This runner is marked retired, so nothing starts it again, but this didn't finish: {} Fix \
            that and run `{cli} runner retire` again.", failed.join(" ")).into());
    }
    Ok(format!("This runner is retired: it's stopped{}, and `{cli}` won't start it. Its data in {} is untouched. To use \
        it again, run `{cli} runner retire --undo`.",
        if service.is_some() { ", its service is off" } else { "" }, root.display()))
}

fn undo(root: &Path, service: Option<&Service>, run: Run) -> Result<(&'static str, String), Error> {
    if !StartHold::Retired.is_set(root)? {
        return Ok(("not_retired", "This runner isn't retired, so nothing was changed.".into()));
    }
    // The mark goes last: until then a failure leaves the runner retired, and running this again finishes it.
    if let Some(service) = service {
        service.turn_on(run).map_err(|e| format!("This runner is still retired. {e}"))?;
    }
    StartHold::Retired.clear(root).map_err(|e| format!("This runner is still retired: couldn't clear its mark: {e}"))?;
    let cli = CHANNEL.cli_binary_name();
    if StartHold::Moving.is_set(root)? {
        return Ok(("undone", format!("This runner isn't retired any more. {}", StartHold::Moving.reason())));
    }
    if let Some(service) = service {
        service.start(run).map_err(|e| format!("This runner isn't retired any more, but it didn't start. {e}"))?;
        return Ok(("undone", format!("This runner isn't retired any more, and its service is on. Check it with `{cli} status`.")));
    }
    Ok(("undone", format!("This runner isn't retired any more. It has no service here, so the next `{cli}` command starts it.")))
}

#[cfg(test)]
#[path = "runner_retire_tests.rs"]
mod tests;
