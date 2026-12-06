//! Install a verified canary payload and let launchd own its lifecycle.

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::os::unix::{fs::symlink, process::CommandExt};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output};
use std::time::Duration;

use farcooler_daemon_contracts::standalone_macos::{INSTALL_LOCK, LABEL, install_root};
use farcooler_daemon::landing_update;
use farcooler_store::engine_agents::{self, RunningAgent};
use farcooler_protocol::{BUILD, CHANNEL, Channel, build_identity::same_build};
use farcooler_transport::ClientError;
use rustix::fs::{FlockOperation, flock};
use rustix::io::Errno;

use crate::Fallible;
use crate::daemon_link::{self, Link};

// Rehearsal overrides, as for `LABEL`.
const LOGIN_LABEL: &str = match option_env!("FARCOOLER_REHEARSAL_LOGIN_LABEL") {
    Some(label) => label,
    None => "com.farcooler.daemon.canary.bootstrap",
};
const APP_LABEL: &str = match option_env!("FARCOOLER_REHEARSAL_APP_LABEL") {
    Some(label) => label,
    None => "com.farcooler.daemon.canary",
};
const APP_ID: &str = "com.farcooler.FarCooler.canary";
const CLI: &str = "farcooler-canary";
const DAEMON: &str = "farcoolerd-canary";
const INSTALLER: &str = "install-mac-runner.sh";
const POLL: Duration = Duration::from_millis(250);
/// The launchd session the runner's job runs in: the login session, where the app's runner ran (ov-1641).
const SESSION: &str = "Aqua";

struct Install {
    home: PathBuf,
    root: PathBuf,
    uid: u32,
}

impl Install {
    fn local(runner: Option<&str>) -> Result<Self, Box<dyn std::error::Error>> {
        // SAFETY: geteuid has no preconditions.
        let uid = unsafe { libc::geteuid() };
        if runner.is_some() || CHANNEL != Channel::Canary || uid == 0 {
            return Err("The standalone updater runs locally as the canary runner's Mac user.".into());
        }
        if farcooler_daemon_contracts::paths::selection()?.is_explicit() {
            return Err("Unset FARCOOLER_HOME before installing or updating the standalone runner.".into());
        }
        let home = PathBuf::from(std::env::var("HOME")?);
        if !home.is_absolute() || home.to_string_lossy().chars().any(char::is_control) {
            return Err("The account needs an absolute home directory without control characters.".into());
        }
        let root = install_root(&home);
        Ok(Self { home, root, uid })
    }

    /// The runner's job, in the login session's domain.
    fn job(&self) -> String {
        format!("{}/{LABEL}", self.gui_domain())
    }

    /// Where a runner's job can be loaded: the login session's domain, and the `user/<uid>` domain a runner
    /// from before ov-1641 ran in.
    fn jobs(&self) -> [String; 2] {
        [self.job(), format!("{}/{LABEL}", self.user_domain())]
    }

    fn gui_domain(&self) -> String {
        format!("gui/{}", self.uid)
    }

    fn user_domain(&self) -> String {
        format!("user/{}", self.uid)
    }

    fn plist_path(&self) -> PathBuf {
        self.home.join(format!("Library/LaunchAgents/{LABEL}.plist"))
    }

    fn login_plist_path(&self) -> PathBuf {
        self.home.join(format!("Library/LaunchAgents/{LOGIN_LABEL}.plist"))
    }

    /// The runner's job. launchd loads an Aqua LaunchAgent at every login by itself, so it needs no helper.
    fn plist(&self) -> String {
        let executable = xml(&self.root.join("current").join(DAEMON));
        let home = xml(&self.home);
        let path = xml(&self.home.join(".local/bin"));
        let cargo = xml(&self.home.join(".cargo/bin"));
        format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>{LABEL}</string>
    <key>ProgramArguments</key><array><string>{executable}</string></array>
    <key>LimitLoadToSessionType</key><string>{SESSION}</string>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
    <key>AbandonProcessGroup</key><true/>
    <key>ProcessType</key><string>Interactive</string>
    <key>EnvironmentVariables</key><dict>
        <key>HOME</key><string>{home}</string>
        <key>PATH</key><string>{path}:{cargo}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
</dict>
</plist>
"#)
    }

    fn links(&self) -> [(PathBuf, &'static str); 3] {
        [
            (self.home.join(".local/bin").join(CLI), CLI),
            (self.home.join(".local/bin").join(DAEMON), DAEMON),
            (self.home.join(".config/farcooler/canary/bin/farcooler"), CLI),
        ]
    }
}

fn xml(path: &Path) -> String {
    path.to_string_lossy().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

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

pub(crate) fn version(json: bool) -> Fallible {
    Err(installer(None, json)?.arg("--version").exec().into())
}

pub(crate) fn update(runner: Option<&str>, wait: bool, json: bool) -> Fallible {
    let mut command = installer(runner, json)?;
    if wait {
        command.arg("--wait");
    }
    Err(command.exec().into())
}

pub(crate) async fn activate(
    runner: Option<&str>, build: u64, payload: &Path, app: Option<&Path>, wait: bool, dry_run: bool,
) -> Fallible {
    let install = Install::local(runner)?;
    let current = install.root.join("current");
    // A dry run writes nothing, so it neither takes nor waits for the lock.
    let _mutex = if dry_run { None } else {
        let mutex = OpenOptions::new().read(true).write(true).create(true).truncate(false)
            .open(install.root.join(INSTALL_LOCK))?;
        if let Err(err) = flock(&mutex, FlockOperation::NonBlockingLockExclusive) {
            return Err(format!("Cannot lock the standalone runner installation: {err}").into());
        }
        Some(mutex)
    };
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

    let background = LaunchAgent::inspect(&install, LABEL, install.plist_path(), Some(install.plist()))?;
    // Runners from before ov-1641 ran in the Background session, and an Aqua job loaded them at each login. The
    // runner's own job loads at login now, so the helper is taken off.
    let login = LaunchAgent::inspect(&install, LOGIN_LABEL, install.login_plist_path(), None)?;
    let (app, app_build) = match app.map(|path| migration_app(path, build)).transpose()? {
        Some((app, app_build)) => (Some(app), Some(app_build)),
        None => (None, None),
    };
    check_agent_kept(&install)?;
    check_signed_in(&install)?;
    let links = install.links();
    for (link, binary) in &links {
        check_link(link, &current.join(binary), app.as_deref())?;
    }
    let runtime = if dry_run {
        farcooler_daemon_contracts::paths::runtime_dir()?
    } else {
        farcooler_daemon_contracts::paths::ensure_runtime_dir()?
    };
    check_hooks_kept(&runtime, &current.join(CLI), &links)?;
    // A dry run says to quit an open app rather than stopping there.
    let quit_first = dry_run && app_owns_runtime(&runtime)?;
    if !quit_first {
        check_app_stopped(&install, &runtime, app.is_some())?;
    }
    let socket = runtime.join("farcoolerd.sock");
    let database = runtime.join("farcooler.db");
    let standalone_serving = background.is_loaded()?;
    login.is_loaded()?;
    // Unless the standalone job already serves this Mac, the app's runner is
    // what a failed activation has to bring back: no earlier release can.
    let first_move = app.clone().filter(|_| !standalone_serving);
    if first_move.is_some()
        && let Some(refusal) = farcooler_store::read_schema(&database)?.and_then(one_way_refusal)
    {
        return Err(refusal.into());
    }
    if let (Some(app), Some(app_build)) = (first_move.as_deref(), app_build) {
        check_hooks_kept_after_undo(&runtime, app, app_build, &links)?;
    }
    let before = snapshot_links(&current, &links);
    let recovery = first_move.as_deref().map(|app| recovery_command(&install, app, &before));
    if dry_run {
        let engine_agents = match first_move {
            Some(_) => Some(read_running_agents(&database).await?),
            None => None,
        };
        let workflow_check = match tokio::time::timeout(Duration::from_secs(5), daemon_link::dial(&socket)).await {
            Ok(Ok(mut link)) => {
                let pane = crate::workspaces::pane_workspace(std::env::var(crate::workspaces::WORKSPACE_ENV).ok());
                rehearse_a_workflow_command(&mut link, pane).await?
            }
            _ => "No runner answers now, so no workflow command was tried.".to_owned(),
        };
        println!("{}", dry_run_report(&DryRun {
            build, installed, current: &current, links: &links, before: &before,
            agents: [&background, &login], first_move: first_move.is_some(), quit_first,
            job: &install.job(), recovery: recovery.as_deref(), engine_agents: engine_agents.as_deref(),
            workflow_check: Some(&workflow_check),
        }));
        return Ok(());
    }
    if let Some(command) = &recovery {
        println!("{}", first_move_notice(command));
    }

    if installed == Some(build) && app.is_none() && !background.changed() && !login.changed() {
        // Recovery also covers an interrupted bootstrap after the current link moved.
        publish_links(&links, &current)?;
        background.bootstrap()?;
        wait_for_job(&install, &socket, &installed_version(&current)?).await?;
        println!("Standalone canary runner build {build} is up to date.");
        return Ok(());
    }

    // Allocate and stage the final version before reserving the landing fence
    // or interrupting the old daemon.
    // Keep previous releases: already-running panes can refer to their CLI.
    let releases = install.root.join("releases");
    fs::create_dir_all(&releases)?;
    let release = tempfile::Builder::new().prefix(&format!("{build}-")).tempdir_in(&releases)?;
    for name in [CLI, DAEMON, "farcooler-lfs-filter", INSTALLER] {
        fs::rename(payload.join(name), release.path().join(name))?;
    }
    check_app_stopped(&install, &runtime, app.is_some())?;
    let reservation = reserve(&runtime, &socket, &database, wait).await?;
    let drained = drain(reservation.link, &socket, &database, reservation.legacy).await;
    // On a first move even a failed stop may leave no runner, so it's
    // recovered from like any later step.
    let drained = match drained {
        Err(error) if first_move.is_none() => return Err(error),
        other => other,
    };
    let activation = async {
        drained?;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while install.jobs().iter().map(|job| job_pid(job)).collect::<Result<Vec<_>, _>>()?.iter().any(Option::is_some) {
            if tokio::time::Instant::now() >= deadline {
                return Err("The previous LaunchAgent process is still running.".into());
            }
            tokio::time::sleep(POLL).await;
        }

        if let Some(app) = app {
            probe_app(&app, "unregister", "state:  notRegistered").await?;
            wait_for_app_agent_gone(&install).await?;
        }
        check_app_stopped(&install, &runtime, false)?;
        // Unload before replacing the plist so a retry can bootstrap the
        // correct configuration even if this process is interrupted.
        login.replace()?;
        background.replace()?;
        let path = release.path().strip_prefix(&install.root)?.to_owned();
        atomic_link(&current, &path)?;
        let _ = release.keep();
        publish_links(&links, &current)?;
        background.bootstrap()?;
        wait_for_job(&install, &socket, BUILD).await
    }.await;
    if let Err(error) = activation {
        if let (Some(app), Some(command)) = (first_move, recovery) {
            return Err(match recover_to_app(&install, &app, [&login, &background], &before, &socket).await {
                Ok(()) => format!("The move failed: {error} The app's runner is back on and answering."),
                Err(why) => format!(
                    "The move failed: {error} The app's runner couldn't be turned back on automatically: \
                     {why} Run this on this Mac:\n  {command}"
                ),
            }.into());
        }
        if let Some(previous) = previous {
            let rollback = async {
                if login.changed() {
                    login.bootout()?;
                }
                background.bootout()?;
                wait_for_runtime_stop(&socket).await?;
                atomic_link(&current, &previous)?;
                background.restore()?;
                login.restore()?;
                background.bootstrap()?;
                if login.previous.is_some() {
                    login.bootstrap_at_login()?;
                }
                wait_for_job(&install, &socket, &installed_version(&current)?).await
            }.await;
            return match rollback {
                Ok(()) => Err(format!("Standalone runner update failed: {error} Previous release restored.").into()),
                Err(rollback) => Err(format!("Standalone runner update failed: {error} Could not restart the previous release: {rollback}").into()),
            };
        }
        return Err(error);
    }
    println!("Standalone canary runner build {build} is running.");
    Ok(())
}

/// What a dry run found: everything `dry_run_report` describes.
struct DryRun<'a> {
    build: u64,
    installed: Option<u64>,
    current: &'a Path,
    links: &'a [(PathBuf, &'static str)],
    before: &'a Snapshot,
    agents: [&'a LaunchAgent; 2],
    first_move: bool,
    quit_first: bool,
    job: &'a str,
    recovery: Option<&'a str>,
    /// On a first move, the engine agents running now.
    engine_agents: Option<&'a [RunningAgent]>,
    /// What `rehearse_a_workflow_command` found, when it ran.
    workflow_check: Option<&'a str>,
}

/// What the move would do, after its checks passed. Every check the move makes
/// before it stages a release has run; nothing was written or stopped.
fn dry_run_report(run: &DryRun) -> String {
    let mut lines = vec!["Dry run: the move's checks passed and nothing was changed.".to_owned()];
    lines.push(match run.installed {
        None => format!("It would install standalone canary runner build {}.", run.build),
        Some(old) if old == run.build => format!("Build {old} is already installed. It would start it again."),
        Some(old) => format!("It would update standalone canary runner build {old} to {}.", run.build),
    });
    lines.push("Links:".to_owned());
    let was = |link: &Path| run.before.iter().find(|(path, _)| path == link).and_then(|(_, target)| target.clone());
    for (link, binary) in run.links {
        let target = run.current.join(binary);
        lines.push(match was(link) {
            Some(old) if old == target => format!("  {} stays at {}", link.display(), target.display()),
            Some(old) => format!("  {} -> {} (now {})", link.display(), target.display(), old.display()),
            None => format!("  {} -> {} (new)", link.display(), target.display()),
        });
    }
    lines.push("LaunchAgents:".to_owned());
    for agent in run.agents {
        let action = match (&agent.previous, &agent.desired, agent.changed()) {
            (None, None, _) => continue,
            (_, _, false) => "unchanged",
            (None, Some(_), true) => "written",
            (Some(_), Some(_), true) => "replaced",
            (Some(_), None, true) => "removed",
        };
        lines.push(format!("  {} {action}", agent.path.display()));
    }
    if run.first_move {
        lines.push(format!(
            "It would stop the app's runner, unregister the app's LaunchAgent, and start {}. Terminals \
             stay in tmux with the same pane IDs.", run.job
        ));
    }
    if let Some(running) = run.engine_agents {
        lines.push(engine_agents_line(running));
    }
    if let Some(check) = run.workflow_check {
        lines.push(check.to_owned());
    }
    if run.quit_first {
        lines.push("Quit Far Cooler Canary before the move. The move won't start while it's open.".to_owned());
    }
    if let Some(command) = run.recovery {
        lines.push(format!(
            "If the new runner fails, the installer turns the app's runner back on by itself. If the runner \
             still doesn't answer, run this on this Mac:\n  {command}"
        ));
    }
    lines.join("\n")
}

/// The dry run's rehearsal of the orchestrator's first commands after a move
/// (ov-1682): one `workflow get`, sent to the runner that answers now from this
/// process, which is where the move's own checks will run from. Its workspace
/// is the pane's (`FARCOOLER_WORKSPACE`), as the orchestrator's own commands
/// name it, or else the runner's first. The line for the report, or the reason
/// the dry run fails: the runner refused the caller.
///
/// The runner seats a caller by its process (`caller_seat`), so a command left
/// running detached from the orchestrator's pane (`nohup … &`) is an unknown
/// caller, refused before and after the move alike. That is how the Dec 6
/// 02:51 move's checks were all refused, and the move was undone though the
/// standalone runner worked. Anything else that goes wrong is reported, not
/// failed on: it says nothing about who may call.
pub(crate) async fn rehearse_a_workflow_command<L: crate::tasks::DispatchLink>(
    link: &mut L, pane: Option<uuid::Uuid>,
) -> Result<String, Box<dyn std::error::Error>> {
    let workspace = match pane {
        Some(id) => id,
        None => match crate::workspaces::workspaces_on(link, None).await {
            Ok(all) => match all.first().and_then(|w| uuid::Uuid::from_slice(&w.id).ok()) {
                Some(id) => id,
                None => return Ok("The runner has no workspaces, so no workflow command was tried.".to_owned()),
            },
            Err(error) => return Ok(format!("The runner didn't list its workspaces ({error}), so no workflow command was tried.")),
        },
    };
    let request = crate::workflow::request(workspace, &farcooler_protocol::workflow_commands::Action::Get)?;
    match tokio::time::timeout(Duration::from_secs(30), link.call(request)).await {
        Ok(Ok(_)) => Ok(format!("The runner accepted a workflow command from here (workflow get {workspace}). Run the \
            move's checks the same way, so the orchestrator's commands are accepted after it.")),
        Ok(Err(ClientError::Daemon { code, message, .. })) if code == farcooler_protocol::v1::ErrorCode::ScopeDenied as i32 => Err(format!(
            "The runner refused a workflow command from here (workflow get {workspace}): {message}. Every check after \
             the move would be refused the same way, and the move undone. Run the move from the orchestrator's pane \
             or your own terminal, not detached from it with nohup or &.").into()),
        Ok(Err(error)) => Ok(format!("The runner didn't answer a workflow command (workflow get {workspace}): {error}. \
            It didn't refuse the caller, so the dry run goes on.")),
        Err(_) => Ok(format!("The runner didn't answer a workflow command (workflow get {workspace}) in 30 s, so the \
            dry run couldn't check it.")),
    }
}

/// What the dry run says of the engine agents the move would end (ov-1665). A runner can't take over another
/// runner's agents, so each build or review running when the app's runner stops fails, and is retried afterwards.
fn engine_agents_line(running: &[RunningAgent]) -> String {
    if running.is_empty() {
        return "No engine agents are running now, so the move ends none.".to_owned();
    }
    let (them, their) = if running.len() == 1 { ("it", "its step") } else { ("them", "their steps") };
    format!("{} running now: {}. The move ends {them}, because the standalone runner can't take over the app \
        runner's agents. Retry {their} after the move.", count_agents(running.len()), list_agents(running))
}

fn count_agents(n: usize) -> String {
    if n == 1 { "1 engine agent is".to_owned() } else { format!("{n} engine agents are") }
}

fn list_agents(running: &[RunningAgent]) -> String {
    running.iter().map(ToString::to_string).collect::<Vec<_>>().join(", ")
}

/// The engine agents running in `database`, retried while the runner is mid-write.
async fn read_running_agents(database: &Path) -> Result<Vec<RunningAgent>, Box<dyn std::error::Error>> {
    for _ in 0..20 {
        if let Some(running) = engine_agents::running_agents(database)? {
            return Ok(running);
        }
        tokio::time::sleep(POLL).await;
    }
    Err("Couldn't read which engine agents are running: the runner kept its database busy. Run this again.".into())
}

/// Why a failed first move couldn't be undone, if it couldn't. The database
/// is at the app runner's schema, so a build that raises the oldest schema
/// allowed to open it past that would lock the app's runner out.
fn one_way_refusal(schema: farcooler_store::DatabaseSchema) -> Option<String> {
    if schema.upgrade_here_keeps_its_build() {
        return None;
    }
    let (old, new) = (schema.version, farcooler_store::DatabaseSchema::here());
    Some(format!(
        "Nothing was changed. A failed move couldn't be undone automatically: this build upgrades the \
         runner database from schema {old} to {new}, and the app's runner can't open it after that. \
         Update Far Cooler Canary to a build that uses schema {new}, open it once, quit it, and run \
         this again."
    ))
}

fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

/// The one line that puts the app's runner back by hand, for an installer that
/// was interrupted before it could. It does what `recover_to_app` does: the
/// standalone jobs unload, nothing starts them again, and the links go back.
fn recovery_command(install: &Install, app: &Path, before: &Snapshot) -> String {
    let quote = |path: &Path| shell_quote(&path.to_string_lossy());
    let mut steps = vec![
        format!("launchctl bootout {}/{LOGIN_LABEL}", install.gui_domain()),
        format!("launchctl bootout {}", install.job()),
        format!("rm -f {} {}", quote(&install.login_plist_path()), quote(&install.plist_path())),
    ];
    steps.extend(before.iter().map(|(link, target)| match target {
        Some(target) => format!("ln -sfn {} {}", quote(target), quote(link)),
        None => format!("rm -f {}", quote(link)),
    }));
    steps.push(format!("FARCOOLER_SERVICE_PROBE=register {}", quote(&app.join("Contents/MacOS/FarCooler"))));
    steps.join("; ")
}

fn first_move_notice(command: &str) -> String {
    format!(
        "This moves the runner out of Far Cooler Canary for the first time. If the new runner fails, \
         the installer turns the app's runner back on by itself. Keep this command. If the runner still \
         doesn't answer, run it on this Mac:\n  {command}"
    )
}

/// Where each link pointed, or `None` where there was none.
type Snapshot = Vec<(PathBuf, Option<PathBuf>)>;

fn snapshot_links(current: &Path, links: &[(PathBuf, &str)]) -> Snapshot {
    std::iter::once(current).chain(links.iter().map(|(link, _)| link.as_path()))
        .map(|link| (link.to_owned(), fs::read_link(link).ok()))
        .collect()
}

/// Take the standalone runner back off this account: its LaunchAgents, its
/// selected release, and the links, which go back where they pointed. The
/// release itself stays for any process that already runs from it.
fn remove_standalone_files(install: &Install, before: &Snapshot) -> Vec<String> {
    let remove = |path: &Path| match fs::remove_file(path) {
        Err(err) if err.kind() != ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    };
    let plists = [install.login_plist_path(), install.plist_path()];
    let removed = plists.iter().map(|path| (path, remove(path)));
    let restored = before.iter().map(|(link, target)| (link, match target {
        Some(target) => atomic_link(link, target),
        None => remove(link),
    }));
    removed.chain(restored)
        .filter_map(|(path, result)| result.err().map(|err| format!("{}: {err}.", path.display())))
        .collect()
}

async fn register_app(app: &Path, pause: Duration) -> Fallible {
    let mut attempt = 1;
    loop {
        let result = probe_app(app, "register", "state:  registered").await;
        // macOS can refuse a registration made right after an unregister.
        // One that waits for a person's approval won't change by asking again.
        match result {
            Err(error) if attempt < 3 && !error.to_string().contains("awaitingApproval") => {}
            other => return other,
        }
        attempt += 1;
        tokio::time::sleep(pause).await;
    }
}

/// Wait for the app bundle's own build to answer.
async fn wait_for_app(app: &Path, socket: &Path) -> Fallible {
    let expected = version_of(&app.join("Contents/Resources/farcooler"))?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(link)) = tokio::time::timeout(Duration::from_secs(1), daemon_link::dial(socket)).await
            && same_build(link.daemon_build(), &expected)
        {
            return Ok(());
        }
        tokio::time::sleep(POLL).await;
    }
    Err("The app's runner didn't answer.".into())
}

/// Every step runs even after one fails; what decides is whether the app's
/// runner is registered and answering at the end.
async fn recover_to_app(
    install: &Install, app: &Path, agents: [&LaunchAgent; 2], before: &Snapshot, socket: &Path,
) -> Result<(), String> {
    eprintln!("The move failed. Turning the app's runner back on.");
    let mut errors = Vec::new();
    for agent in agents {
        if let Err(error) = agent.bootout() {
            errors.push(error.to_string());
        }
    }
    // A new runner that's still exiting holds the lock the old one needs.
    if let Err(error) = wait_for_runtime_stop(socket).await {
        errors.push(error.to_string());
    }
    errors.extend(remove_standalone_files(install, before));
    let registered = register_app(app, Duration::from_secs(2)).await;
    let restored = match registered {
        Ok(()) => wait_for_app(app, socket).await,
        error => error,
    };
    restored.map_err(|error| {
        errors.push(error.to_string());
        errors.join(" ")
    })
}

fn release_build(path: &Path) -> Option<u64> {
    if path.parent()? != Path::new("releases") { return None; }
    let (build, _) = path.file_name()?.to_str()?.split_once('-')?;
    build.parse().ok()
}

fn migration_app(path: &Path, build: u64) -> Result<(PathBuf, u64), Box<dyn std::error::Error>> {
    let path = path.canonicalize()?;
    let info = path.join("Contents/Info.plist");
    let value = |key| -> Result<String, Box<dyn std::error::Error>> {
        let out = Command::new("/usr/bin/plutil")
            .args(["-extract", key, "raw", "-o", "-"]).arg(&info).output()?;
        success(out, key)
    };
    if value("CFBundleIdentifier")?.trim() != APP_ID || value("FarCoolerAgentLabel")?.trim() != APP_LABEL {
        return Err("The migration path must name the Far Cooler Canary app bundle.".into());
    }
    let app_build: u64 = value("CFBundleVersion")?.trim().parse()?;
    if build < app_build {
        return Err(format!("Canary app build {app_build} is newer than standalone build {build}.").into());
    }
    Ok((path, app_build))
}

fn app_owns_runtime(runtime: &Path) -> std::io::Result<bool> {
    // AppControl.swift holds this flock while the app answers on app.sock.
    // A copy of the app using another runtime has a different lock.
    match File::open(runtime.join("app.sock.lock")) {
        Ok(lock) => match flock(&lock, FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => Ok(false),
            Err(err) if err == Errno::WOULDBLOCK => Ok(true),
            Err(err) => Err(err.into()),
        },
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

/// The app's runner signs in to git over ssh with the login session's agent, which launchd hands its job. The
/// standalone job gets none and finds the session's itself (`session_agent`, ov-1633). Refused when it couldn't: the
/// engine's fetches and pushes would lose the keys the app's runner used.
fn check_agent_kept(install: &Install) -> Fallible {
    use farcooler_daemon::session_agent;
    let Some(app) = launch_info(&format!("{}/{APP_LABEL}", install.gui_domain()))? else { return Ok(()) };
    match agent_refusal(session_agent::from_print(&app, "inherited environment"), session_agent::session()) {
        Some(why) => Err(why.into()),
        None => Ok(()),
    }
}

/// Agents the runner starts read claude's sign-in, or are refused, and the move is refused before anything changes
/// when they'd be refused (ov-1641). On macOS claude keeps its sign-in in the login keychain, as the generic password
/// "Claude Code-credentials", and reads it with `security find-generic-password -w`. Each engine step's tmux server
/// is the runner's child, so every agent runs in the runner's launchd session. The login keychain is unlocked for the
/// login (Aqua) session alone: a job in the `user/<uid>` domain's Background session still lists it and can read the
/// item's attributes, but reading the secret fails with errSecInteractionNotAllowed (`security` exits 36), since
/// unlocking it there would need a dialog that session can't show. That's how ov-1640's agent was "Not logged in".
fn check_signed_in(install: &Install) -> Fallible {
    match sign_in_refusal(keychain_reach(install.uid, SESSION)?) {
        Some(why) => Err(why.into()),
        None => Ok(()),
    }
}

/// What a launchd job in a session found when it asked the login keychain for its settings, which needs the
/// keychain unlocked for that session just as reading claude's sign-in does.
#[derive(Debug, PartialEq)]
enum KeychainReach {
    Reached,
    /// What `security` said, or its exit code.
    Refused(String),
    /// The session's launchd domain doesn't exist: nobody is logged in to it.
    NoSession(String),
}

/// The launchd domain a job of `session` (its `LimitLoadToSessionType`) loads in.
fn session_domain(uid: u32, session: &str) -> String {
    match session {
        "Background" => format!("user/{uid}"),
        _ => format!("gui/{uid}"),
    }
}

/// The session a LaunchAgent plist at `path` loads in. LaunchAgents without the key are Aqua's.
fn plist_session(path: &Path) -> Result<String, Box<dyn std::error::Error>> {
    let output = Command::new("/usr/bin/plutil")
        .args(["-extract", "LimitLoadToSessionType", "raw", "-expect", "string", "-n", "-o", "-", "--"])
        .arg(path).output()?;
    Ok(if output.status.success() { String::from_utf8(output.stdout)? } else { "Aqua".into() })
}

/// Run `security show-keychain-info` on the default keychain as a transient launchd job in `session`, the way the
/// runner's job runs, and report what it found. The job is unloaded again before this returns.
fn keychain_reach(uid: u32, session: &str) -> Result<KeychainReach, Box<dyn std::error::Error>> {
    static PROBES: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let domain = session_domain(uid, session);
    if launch_info(&domain)?.is_none() {
        return Ok(KeychainReach::NoSession(domain));
    }
    let dir = tempfile::tempdir()?;
    let label = format!("{LABEL}.keychain-probe.{}.{}", std::process::id(),
        PROBES.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let (plist, said) = (dir.path().join("probe.plist"), dir.path().join("said"));
    fs::write(&plist, format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>{label}</string>
    <key>ProgramArguments</key><array><string>/usr/bin/security</string><string>show-keychain-info</string></array>
    <key>LimitLoadToSessionType</key><string>{}</string>
    <key>RunAtLoad</key><true/>
    <key>StandardOutPath</key><string>/dev/null</string>
    <key>StandardErrorPath</key><string>{}</string>
</dict>
</plist>
"#, xml(Path::new(session)), xml(&said)))?;
    success(Command::new("/bin/launchctl").args(["bootstrap", &domain]).arg(&plist).output()?,
        "start the keychain check")?;
    let job = format!("{domain}/{label}");
    let exit = (|| -> Result<Option<i32>, Box<dyn std::error::Error>> {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while std::time::Instant::now() < deadline {
            if let Some(code) = launch_info(&job)?.as_deref().and_then(last_exit_code) {
                return Ok(Some(code));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Ok(None)
    })();
    let _ = Command::new("/bin/launchctl").args(["bootout", &job]).output();
    Ok(match exit? {
        None => return Err("The keychain check didn't finish within 10 seconds.".into()),
        Some(0) => KeychainReach::Reached,
        Some(code) => KeychainReach::Refused(match fs::read_to_string(&said).unwrap_or_default().trim() {
            "" => format!("security exited {code}"),
            said => said.to_owned(),
        }),
    })
}

/// The exit code `launchctl print` reports for a job that has run, as in `last exit code = 36`.
fn last_exit_code(info: &str) -> Option<i32> {
    info.lines().find_map(|line| line.trim().strip_prefix("last exit code = ")?.parse().ok())
}

/// Why a move would start agents that aren't signed in, given what a job in the runner's session found.
fn sign_in_refusal(reach: KeychainReach) -> Option<String> {
    match reach {
        KeychainReach::Reached => None,
        KeychainReach::Refused(said) => Some(format!("The standalone runner's agents wouldn't be signed in: claude \
            keeps its sign-in in the login keychain, and a job in the runner's launchd session couldn't read it \
            ({said}). Every agent would stop at \"Not logged in\", so nothing was changed.")),
        KeychainReach::NoSession(domain) => Some(format!("The standalone runner runs in this account's login \
            session ({domain}), where its agents can read claude's sign-in, and nobody is logged in to it now. Log \
            in on this Mac and run this again. Nothing was changed.")),
    }
}

/// Why a move would lose the app runner's agent `app`, when the standalone runner would sign in with `found`.
fn agent_refusal(app: Option<String>, found: Option<String>) -> Option<String> {
    let app = app?;
    if found.as_deref() == Some(app.as_str()) { return None; }
    let found = found.map(|f| format!(" It would use {f} instead.")).unwrap_or_default();
    Some(format!("The app's runner pushes over ssh with the login session's SSH agent ({app}), and the standalone \
        runner couldn't find it.{found} Its fetches and pushes would lose those keys, so nothing was changed."))
}

/// The engine's agents report through hooks the published workflow pins by their bytes, naming the CLI of the runner
/// that wrote them. Refused when the standalone runner, whose CLI is `cli`, would turn down hooks that steer the
/// engine today: every step would be refused before it ran, fetches and pushes included (ov-1633). The move points
/// each of `links` at its binary in `current/`, so a hook that runs the CLI link runs `cli` once it's done (ov-1647).
fn check_hooks_kept(runtime: &Path, cli: &Path, links: &[(PathBuf, &'static str)]) -> Fallible {
    let repointed: Vec<_> = links.iter().filter(|(_, binary)| *binary == CLI).map(|(link, _)| link.clone()).collect();
    match hooks_refusal(&farcooler_daemon::hook_install::moved_runner_refuses(runtime, &cli.to_string_lossy(), &repointed)) {
        Some(why) => Err(why.into()),
        None => Ok(()),
    }
}

/// The first app build whose runner reads the CLI link as its own CLI (ov-1647, commit ee42c6f60). Build numbers count
/// main's commits (`scripts/version.sh build`).
const APP_READS_CLI_LINK: u64 = 6601;

/// The hooks the engine's agents use must work on the app's runner too, because a failed first move turns it back on.
/// The undo registers the app's LaunchAgent again, which runs the bundle's daemon, and points the CLI link back at the
/// bundle's CLI. Refused when that runner, at `app_build`, would turn down hooks that steer the engine today: on Dec 5
/// the undo restarted build 6598, and every engine step after it was refused (ov-1665).
fn check_hooks_kept_after_undo(runtime: &Path, app: &Path, app_build: u64, links: &[(PathBuf, &'static str)]) -> Fallible {
    let app_cli = app.join("Contents/Resources/farcooler");
    let link = links.iter().find(|(_, binary)| *binary == CLI).map(|(link, _)| link.as_path())
        .filter(|_| app_build >= APP_READS_CLI_LINK);
    match undo_hooks_refusal(app_build, &farcooler_daemon::hook_install::undone_runner_refuses(runtime, &app_cli, link)) {
        Some(why) => Err(why.into()),
        None => Ok(()),
    }
}

/// Why a move would leave the engine stopped if it were undone, when the app's runner at `app_build` would refuse the
/// pinned hooks in `files`.
fn undo_hooks_refusal(app_build: u64, files: &[PathBuf]) -> Option<String> {
    let first = files.first()?;
    let more = match files.len() { 1 => String::new(), n => format!(" and {} more", n - 1) };
    let start = format!("If this move had to be undone, the app's runner couldn't run the hooks the engine's agents \
        use ({}{more}), so every engine step after the undo would be refused, as on Dec 5.", first.display());
    Some(if app_build < APP_READS_CLI_LINK {
        format!("{start} Far Cooler Canary build {app_build} runs only hooks that call its own CLI, and these call \
            another, such as the CLI link in ~/.local/bin. Update Far Cooler Canary to build {APP_READS_CLI_LINK} or \
            later, open it once, quit it, and run this again. Nothing was changed.")
    } else {
        format!("{start} They call a CLI that isn't Far Cooler Canary's, directly or through the CLI link in \
            ~/.local/bin. Keep the app's runner until the published workflow pins hooks from Far Cooler Canary. \
            Nothing was changed.")
    })
}

/// Why a move would stop the engine, when the standalone runner would refuse the pinned hooks in `files`.
fn hooks_refusal(files: &[PathBuf]) -> Option<String> {
    let first = files.first()?;
    let more = match files.len() { 1 => String::new(), n => format!(" and {} more", n - 1) };
    Some(format!("The standalone runner couldn't run the hooks the engine's agents use ({}{more}): they run a CLI that \
        isn't the Far Cooler Canary app's in /Applications or the standalone runner's. Every engine step, fetches and \
        pushes included, would be refused, so nothing was changed. Keep the app's runner until the published workflow pins hooks from Far Cooler Canary.",
        first.display()))
}

fn check_app_stopped(install: &Install, runtime: &Path, migrating: bool) -> Fallible {
    if app_owns_runtime(runtime)? {
        return Err("Quit Far Cooler Canary before continuing.".into());
    }
    if !migrating {
        for domain in [install.user_domain(), install.gui_domain()] {
            if launch_info(&format!("{domain}/{APP_LABEL}"))?.is_some() {
                return Err("The app still owns its LaunchAgent. Run the bootstrap installer with --migrate-app.".into());
            }
        }
    }
    Ok(())
}

/// An unregistered agent can stay listed in launchd for a moment after the
/// app says so: `launchctl bootout` and SMAppService both return before the
/// job is gone. Under load the move saw it listed and rolled itself back.
async fn wait_for_app_agent_gone(install: &Install) -> Fallible {
    let jobs = [format!("{}/{APP_LABEL}", install.user_domain()), format!("{}/{APP_LABEL}", install.gui_domain())];
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let mut listed = false;
        for job in &jobs {
            listed |= launch_info(job)?.is_some();
        }
        if !listed {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("The app's LaunchAgent was still loaded 10 seconds after the app unregistered it.".into());
        }
        tokio::time::sleep(POLL).await;
    }
}

/// Ask the app to register or unregister its LaunchAgent, and require the
/// state it reports back.
async fn probe_app(app: &Path, action: &str, expected: &str) -> Fallible {
    let output = tokio::time::timeout(Duration::from_secs(15), tokio::process::Command::new(
        app.join("Contents/MacOS/FarCooler")
    ).env("FARCOOLER_SERVICE_PROBE", action).kill_on_drop(true).output()).await??;
    let state = success(output, &format!("{action} the app's LaunchAgent"))?;
    if !state.lines().any(|line| line == expected) {
        return Err(format!("The app's LaunchAgent didn't {action}. App response: {}", state.trim()).into());
    }
    Ok(())
}

fn check_link(link: &Path, target: &Path, app: Option<&Path>) -> Fallible {
    match fs::read_link(link) {
        Ok(old) if old == target => Ok(()),
        Ok(old) if app.is_some_and(|app| {
            let binary = if target.ends_with(DAEMON) { "farcoolerd" } else { "farcooler" };
            let bundled = app.join("Contents/Resources").join(binary);
            old == bundled || old.canonicalize().is_ok_and(|path| path == bundled)
        }) => Ok(()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        _ => Err(format!("{} already exists and is managed by another installation.", link.display()).into()),
    }
}

fn atomic_link(link: &Path, target: &Path) -> std::io::Result<()> {
    let dir = link.parent().expect("installation links have a parent");
    fs::create_dir_all(dir)?;
    let temp = tempfile::tempdir_in(dir)?;
    let staged = temp.path().join("link");
    symlink(target, &staged)?;
    fs::rename(staged, link)
}

struct LaunchAgent {
    label: &'static str,
    uid: u32,
    path: PathBuf,
    /// The plist this build wants, or `None` for one it takes off.
    desired: Option<String>,
    previous: Option<Vec<u8>>,
}

impl LaunchAgent {
    fn inspect(
        install: &Install, label: &'static str, path: PathBuf, desired: Option<String>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let conflict = || format!("LaunchAgent conflict at {}", path.display());
        let previous = match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => {
                let content = fs::read(&path)?;
                if Some(content.as_slice()) != desired.as_deref().map(str::as_bytes) && !owns_plist(install, label, &path)? {
                    return Err(conflict().into());
                }
                Some(content)
            }
            Ok(_) => return Err(conflict().into()),
            Err(err) if err.kind() == ErrorKind::NotFound => None,
            Err(err) => return Err(err.into()),
        };
        Ok(Self { label, uid: install.uid, path, desired, previous })
    }

    fn changed(&self) -> bool {
        self.previous.as_deref() != self.desired.as_deref().map(str::as_bytes)
    }

    fn replace(&self) -> Fallible {
        if self.changed() {
            self.bootout()?;
            match &self.desired {
                Some(desired) => write_plist(&self.path, desired.as_bytes(), self.previous.is_some())?,
                None => remove_plist(&self.path)?,
            }
        }
        Ok(())
    }

    fn restore(&self) -> Fallible {
        if self.changed() {
            match (&self.previous, &self.desired) {
                (Some(previous), _) => write_plist(&self.path, previous, true)?,
                // An earlier interrupted install may have left only the
                // release pointer. The runner's job still needs a plist.
                (None, Some(desired)) if self.label == LABEL => write_plist(&self.path, desired.as_bytes(), true)?,
                (None, _) => remove_plist(&self.path)?,
            }
        }
        Ok(())
    }

    /// The domain the job is loaded in, of the login session's and the `user/<uid>` one.
    fn loaded_in(&self) -> Result<Option<String>, Box<dyn std::error::Error>> {
        for domain in [session_domain(self.uid, "Aqua"), session_domain(self.uid, "Background")] {
            let job = format!("{domain}/{}", self.label);
            let Some(info) = launch_info(&job)? else { continue };
            let path = info.lines().find_map(|line| line.trim_start().strip_prefix("path = ")).map(Path::new);
            let owns_job = path.is_some_and(|path| {
                path == self.path || path.canonicalize().is_ok_and(|loaded| {
                    self.path.canonicalize().is_ok_and(|expected| loaded == expected)
                })
            });
            if !owns_job {
                return Err(format!("LaunchAgent {job} is loaded from a different location.").into());
            }
            return Ok(Some(domain));
        }
        Ok(None)
    }

    fn is_loaded(&self) -> Result<bool, Box<dyn std::error::Error>> {
        Ok(self.loaded_in()?.is_some())
    }

    fn bootout(&self) -> Fallible {
        if let Some(domain) = self.loaded_in()? {
            let job = format!("{domain}/{}", self.label);
            let output = Command::new("/bin/launchctl").args(["bootout", &job]).output()?;
            if !output.status.success() && self.is_loaded()? {
                success(output, &format!("unload LaunchAgent {job}"))?;
            }
        }
        Ok(())
    }

    /// The domain the plist on disk loads in: a restored plist from before ov-1641 loads in `user/<uid>`.
    fn domain(&self) -> Result<String, Box<dyn std::error::Error>> {
        Ok(session_domain(self.uid, &plist_session(&self.path)?))
    }

    fn bootstrap(&self) -> Fallible {
        if !self.is_loaded()? {
            let domain = self.domain()?;
            let output = Command::new("/bin/launchctl").args(["bootstrap", &domain])
                .arg(&self.path).output()?;
            if !output.status.success() && !self.is_loaded()? {
                success(output, &format!("register LaunchAgent {domain}/{}", self.label))?;
            }
        }
        Ok(())
    }

    /// Load the plist on disk, if there is one, when its session is there to load it in. Otherwise the next
    /// login loads it.
    fn bootstrap_at_login(&self) -> Fallible {
        if self.path.is_file() && launch_info(&self.domain()?)?.is_some() {
            self.bootstrap()?;
        }
        Ok(())
    }
}

fn remove_plist(path: &Path) -> Fallible {
    match fs::remove_file(path) {
        Err(err) if err.kind() != ErrorKind::NotFound => Err(err.into()),
        _ => Ok(()),
    }
}

fn owns_plist(install: &Install, label: &str, path: &Path) -> Result<bool, Box<dyn std::error::Error>> {
    // Read the identity fields alone. Other keys can use plist types (such
    // as dates and data) that plutil cannot convert to JSON.
    let extract = |key, format, kind| -> std::io::Result<Option<Vec<u8>>> {
        let output = Command::new("/usr/bin/plutil")
            .args(["-extract", key, format, "-expect", kind, "-n", "-o", "-", "--"])
            .arg(path).output()?;
        Ok(output.status.success().then_some(output.stdout))
    };
    if extract("Label", "raw", "string")?.as_deref() != Some(label.as_bytes()) {
        return Ok(false);
    }
    let program_key = if Command::new("/usr/bin/plutil").args(["-type", "Program", "--"])
        .arg(path).output()?.status.success()
    {
        "Program"
    } else {
        "ProgramArguments.0"
    };
    let Some(program) = extract(program_key, "raw", "string")? else { return Ok(false) };
    let program = Path::new(std::str::from_utf8(&program)?);
    if label == LOGIN_LABEL && program == Path::new("/bin/launchctl") {
        // The login helper of runners from before ov-1641 calls launchctl directly.
        let Some(args) = extract("ProgramArguments", "json", "array")? else { return Ok(false) };
        return Ok(serde_json::from_slice::<serde_json::Value>(&args)? == serde_json::json!([
            "/bin/launchctl", "bootstrap", install.user_domain(), install.plist_path(),
        ]));
    }
    Ok(program.strip_prefix(&install.root).is_ok_and(|relative| {
        !relative.as_os_str().is_empty() && relative.components().all(|c| matches!(c, Component::Normal(_)))
    }) && match program.canonicalize() {
        Ok(program) => install.root.canonicalize().is_ok_and(|root| program.starts_with(&root)),
        Err(err) => err.kind() == ErrorKind::NotFound,
    })
}

fn write_plist(path: &Path, content: &[u8], replace: bool) -> Fallible {
    let dir = path.parent().expect("LaunchAgent path has a parent");
    fs::create_dir_all(dir)?;
    let mut staged = tempfile::NamedTempFile::new_in(dir)?;
    staged.write_all(content)?;
    if replace {
        staged.persist(path)?;
    } else {
        staged.persist_noclobber(path)?;
    }
    Ok(())
}

fn publish_links(links: &[(PathBuf, &str)], current: &Path) -> Fallible {
    for (link, binary) in links {
        let target = current.join(binary);
        if fs::read_link(link).ok().as_ref() != Some(&target) {
            atomic_link(link, &target)?;
        }
    }
    Ok(())
}

fn installed_version(current: &Path) -> Result<String, Box<dyn std::error::Error>> {
    version_of(&current.join(CLI))
}

fn version_of(cli: &Path) -> Result<String, Box<dyn std::error::Error>> {
    let output = Command::new(cli).arg("--version").output()?;
    let version = success(output, "read installed CLI version")?;
    Ok(version.split_whitespace().last().ok_or("Installed CLI returned no version.")?.to_owned())
}

fn launch_info(job: &str) -> Result<Option<String>, Box<dyn std::error::Error>> {
    let output = Command::new("/bin/launchctl").args(["print", job]).output()?;
    match output.status.code() {
        // launchctl reports a missing domain or service with these exit codes.
        Some(112 | 113) => Ok(None),
        _ => success(output, &format!("inspect LaunchAgent {job}")).map(Some),
    }
}

fn success(out: Output, action: &str) -> Result<String, Box<dyn std::error::Error>> {
    if !out.status.success() {
        return Err(format!("Could not {action} ({}): {}", out.status, String::from_utf8_lossy(&out.stderr).trim()).into());
    }
    Ok(String::from_utf8(out.stdout)?)
}

fn job_pid(job: &str) -> Result<Option<i32>, Box<dyn std::error::Error>> {
    Ok(launch_info(job)?.and_then(|info| info.lines().find_map(|line| {
        line.trim().strip_prefix("pid = ")?.parse::<i32>().ok()
    })))
}

async fn wait_for_job(install: &Install, socket: &Path, expected: &str) -> Fallible {
    let job = install.job();
    let output = Command::new("/bin/launchctl").args(["kickstart", &job]).output()?;
    success(output, "start the standalone LaunchAgent")?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    while tokio::time::Instant::now() < deadline {
        let pid = job_pid(&job)?;
        if let Ok(Ok(link)) = tokio::time::timeout(Duration::from_secs(1), daemon_link::dial(socket)).await {
            if pid.is_some() && pid == link.local_pid() && same_build(link.daemon_build(), expected) {
                return Ok(());
            }
        }
        tokio::time::sleep(POLL).await;
    }
    Err("The selected runner did not answer as the launchd service. Check the runner log and rerun the installer.".into())
}

struct Reservation {
    _waiting: File,
    _landing: File,
    link: Option<Link>,
    legacy: bool,
}

async fn reserve(
    runtime: &Path, socket: &Path, database: &Path, wait: bool,
) -> Result<Reservation, Box<dyn std::error::Error>> {
    let waiting = landing_update::announce_update(runtime)?;
    let mut reported = false;
    loop {
        if let Some(landing) = landing_update::try_update(runtime)? {
            if daemon_link::cutover_held_here(database) {
                return Err("Finish the runner's workflow engine cutover before changing the installed build.".into());
            }
            if farcooler_store::read_schema(database)?.is_some_and(|schema| schema.newer_than_here()) {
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

async fn drain(link: Option<Link>, socket: &Path, database: &Path, legacy: bool) -> Fallible {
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
const STOP_WAIT: Duration = Duration::from_secs(farcooler_daemon::shutdown::LIMIT.as_secs() * 3);

async fn wait_for_runtime_stop(socket: &Path) -> Fallible {
    wait_for_runtime_stop_within(socket, STOP_WAIT).await
}

/// Wait for the runtime lock to be free. Past `wait`, say who still holds it
/// and how to stop them, by pid: the Dec 5 move and its recovery each said
/// only "the previous runner", and nobody could tell which process that was
/// (ov-1674).
async fn wait_for_runtime_stop_within(socket: &Path, wait: Duration) -> Fallible {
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
fn still_holding(wait: Duration, lock: &Path, holders: &[(u32, String)]) -> String {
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
        "{waited} Still holding it: {}. To stop it, run `kill {}` on this Mac.",
        named.join(", "),
        pids.join(" "),
    )
}

/// The processes with `lock` open, and the program each is running. Read
/// with `lsof` and `ps`, which see processes of any build, including a runner
/// from before this one.
fn lock_holders(lock: &Path) -> Vec<(u32, String)> {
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

#[cfg(test)]
#[path = "standalone_runner_tests.rs"]
mod tests;
