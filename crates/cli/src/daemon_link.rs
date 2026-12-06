//! Reaching the daemon — locally, or on another runner.
//!
//! Durable state has exactly one owner. Before this existed, every `farcooler`
//! invocation opened the database itself, which meant two commands running at
//! once were two authorities on the same file — and it made a second client,
//! which is the entire point of the product, impossible.
//!
//! Local and remote produce the SAME `Link`, because they are the same
//! protocol: one over a Unix socket, one over ssh's stdin and stdout. Every
//! command above this file is written once and works against either, which is
//! the property that keeps a remote runner from being a second-class citizen with
//! its own subtly different behavior.
//!
//! Auto-start is local-only and deliberate: the first thing a user does is run
//! a command, not install a service. Two commands racing to start the daemon is
//! harmless, because it probes for a live socket before binding.

use std::path::{Path, PathBuf};
use std::time::Duration;

use farcooler_protocol::v1::{Request, request, result};
use farcooler_transport::{Client, ClientError};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::process::Child;

type Reader = Box<dyn AsyncRead + Unpin + Send>;
type Writer = Box<dyn AsyncWrite + Unpin + Send>;

/// A connection to a daemon, however it was reached.
pub struct Link {
    client: Client<Reader, Writer>,
    /// The ssh process, for a remote link. Held so the session lives exactly as
    /// long as the link does and is killed on drop rather than leaking.
    _ssh: Option<Child>,
    /// The process on the other end, for a local link. See `peer_pid`.
    peer: Option<i32>,
}

impl Link {
    pub async fn call(
        &mut self,
        request: Request,
    ) -> Result<farcooler_protocol::v1::Result, ClientError> {
        self.client.call(request).await
    }

    /// Block until the daemon pushes something.
    pub async fn next_event(&mut self) -> Result<farcooler_protocol::v1::Event, ClientError> {
        self.client.next_event().await
    }

    /// Which source the daemon on the other end was built from.
    ///
    /// Free: it arrives in the handshake, so asking costs no round trip.
    pub fn daemon_build(&self) -> &str {
        &self.client.server_hello().daemon_version
    }

    /// The process that owns this local connection, as reported by the kernel.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn local_pid(&self) -> Option<i32> {
        self.peer
    }

    /// What the daemon on the other end can do, by name.
    ///
    /// Also free, and for the same reason. The Mac app drives remote runners
    /// through this CLI rather than through the FFI, so `runner status --json`
    /// is how it learns the same thing the phones learn from the handshake.
    pub fn daemon_capabilities(&self) -> &[String] {
        &self.client.server_hello().capabilities
    }

    /// The transport underneath, for callers reusing shared request-building
    /// code from `farcooler_client::actions` instead of building requests
    /// inline.
    pub fn client_mut(&mut self) -> &mut Client<Reader, Writer> {
        &mut self.client
    }
}

/// Connect to a daemon: the local one, or `target`'s over ssh.
pub async fn connect_to(target: Option<&str>) -> Result<Link, Box<dyn std::error::Error>> {
    match target {
        Some(runner) => {
            // No identity named: ssh offers whatever the agent and `~/.ssh`
            // volunteer, which is what a person at a shell expects and what
            // this has always done. Device onboarding is what will pass one.
            let remote = crate::remote::connect(runner, None).await?;
            Ok(Link { client: remote.client, _ssh: Some(remote.child), peer: None })
        }
        None => connect().await,
    }
}

/// Connect to the local daemon, starting it if nothing answers.
pub async fn connect() -> Result<Link, Box<dyn std::error::Error>> {
    let socket = farcooler_daemon_contracts::paths::socket_path()?;
    let database = farcooler_daemon_contracts::paths::database_path()?;
    connect_in(&socket, &database).await
}

/// `connect` against an explicit socket and database, so a test can point it
/// at a runner of its own.
async fn connect_in(socket: &std::path::Path, database: &std::path::Path) -> Result<Link, Box<dyn std::error::Error>> {
    match dial(socket).await {
        Ok(link) => return Ok(link),
        Err(ClientError::Connect(_)) => {}
        // A failure for any reason OTHER than not reaching the socket is a real
        // problem — a version mismatch, say. Starting a second daemon would not
        // fix it and would bury the message.
        Err(other) => return Err(Box::new(other)),
    }

    // Nothing answers, and a cutover is frozen at a schema this build cannot
    // finish or undo: a daemon started here would refuse every call, and the
    // runner would look broken rather than held (ov-963 M3).
    if cutover_stranded_here(database) { return Err(CUTOVER_STRANDED.into()); }
    spawn_daemon()?;
    wait_for(socket).await
}

pub(crate) async fn dial(socket: &std::path::Path) -> Result<Link, ClientError> {
    let stream = tokio::net::UnixStream::connect(socket).await.map_err(ClientError::Connect)?;
    let peer = peer_pid(&stream);
    let (read, write) = stream.into_split();
    let client = Client::over_with_writer_instance(
        Box::new(read) as Reader,
        Box::new(write) as Writer,
        "farcooler-cli",
        env!("CARGO_PKG_VERSION"),
        crate::terminal_input::writer_instance(),
    )
    .await?;
    Ok(Link { client, _ssh: None, peer })
}

/// Which process is on the other end of this socket.
///
/// The kernel answers, so it is not a guess: no pidfile to go stale, no name to
/// match, no way to signal something that merely used to be the daemon. That
/// matters because the one thing this pid is used for is `SIGTERM`, and the
/// caller reaching for it is replacing a daemon too old to know how to stop
/// itself — which is precisely the daemon that cannot be asked politely.
#[cfg(target_os = "macos")]
fn peer_pid(stream: &tokio::net::UnixStream) -> Option<i32> {
    use std::os::fd::AsRawFd;

    let mut pid: libc::pid_t = 0;
    let mut len = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    // SAFETY: a valid borrowed fd, an out-parameter of the size the option
    // documents, and its length passed by pointer as getsockopt requires.
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            &mut pid as *mut libc::pid_t as *mut libc::c_void,
            &mut len,
        )
    };
    (rc == 0 && pid > 0).then_some(pid)
}

#[cfg(target_os = "linux")]
fn peer_pid(stream: &tokio::net::UnixStream) -> Option<i32> {
    stream.peer_cred().ok().and_then(|c| c.pid()).filter(|p| *p > 0)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn peer_pid(_stream: &tokio::net::UnixStream) -> Option<i32> {
    None
}

/// Connect to the local daemon only if one is already there.
///
/// The difference from `connect` is the whole point: this one never starts a
/// daemon, so "nothing is running" comes back as an answer rather than being
/// quietly fixed. Anything managing the daemon's lifecycle has to be able to
/// ask that question without changing it.
pub async fn connect_existing() -> Result<Option<Link>, Box<dyn std::error::Error>> {
    let socket = farcooler_daemon_contracts::paths::socket_path()?;
    match dial(&socket).await {
        Ok(link) => Ok(Some(link)),
        Err(ClientError::Connect(_)) => Ok(None),
        Err(other) => Err(Box::new(other)),
    }
}

/// What `ensure_local` had to do to leave a matching daemon running.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ensured {
    /// One was already running, built from this same source.
    Unchanged,
    /// Nothing was listening, so one was started.
    Started,
    /// One was running from different source; it was stopped and replaced.
    Replaced,
    /// One was running from different source, and left running: this
    /// runner's database is newer than this build (ov-143). Replacing it would
    /// be a downgrade, paid for with every agent transcript the running
    /// daemon holds, and if this build can't open that database, it would
    /// leave a runner that refuses everyone. The app goes on talking to the
    /// newer daemon, and `status --json`'s `runnerIsNewer` says why the
    /// builds differ.
    KeptNewer,
    /// One was running from different source, and left running: a cutover
    /// is unfinished on this runner and this build can neither finish nor
    /// recover it. Only the build that froze the database can (ov-963 M3).
    KeptHeld,
}

impl Ensured {
    pub fn as_str(self) -> &'static str {
        match self {
            Ensured::Unchanged => "unchanged",
            Ensured::Started => "started",
            Ensured::Replaced => "replaced",
            Ensured::KeptNewer => "kept_newer",
            Ensured::KeptHeld => "kept_held",
        }
    }
}

/// Leave this runner running a daemon built from the same source as this CLI.
///
/// The Mac app calls this at launch, which is what makes "the app owns the
/// local daemon" true rather than aspirational. Before it existed, a daemon
/// started by yesterday's build kept the socket for as long as it stayed alive
/// — through every rebuild, every reinstall — and the only sign was a MISMATCH
/// line in `farcooler status` that nothing was obliged to read. Two components
/// built from different source behave like two different programs, and the
/// symptom is a bug you already fixed still happening.
///
/// Terminals outlive replacement in tmux, and agent shims reconnect on the next
/// start. Landing checks and pushes must record their results before it starts.
pub async fn ensure_local(json: bool) -> Result<(Ensured, String), Box<dyn std::error::Error>> {
    let socket = farcooler_daemon_contracts::paths::socket_path()?;
    let database = farcooler_daemon_contracts::paths::database_path()?;
    ensure_in(&socket, &database, || {
        let view = farcooler_client::runner_update_view::landing_wait();
        if json {
            // Keep stdout available for the final ensure result.
            eprintln!("{}", serde_json::json!(view));
        } else {
            eprintln!("{}", view.message);
        }
    }).await
}

/// `ensure_local` against an explicit socket and database, so a test can
/// point it at a daemon of its own.
async fn ensure_in(
    socket: &std::path::Path,
    database: &std::path::Path,
    on_wait: impl FnOnce(),
) -> Result<(Ensured, String), Box<dyn std::error::Error>> {
    ensure_in_with_start(socket, database, on_wait, spawn_daemon).await
}

pub(crate) async fn ensure_in_with_start(
    socket: &Path,
    database: &Path,
    on_wait: impl FnOnce(),
    start: impl FnOnce() -> Result<(), Box<dyn std::error::Error>>,
) -> Result<(Ensured, String), Box<dyn std::error::Error>> {
    let link = match dial(socket).await {
        Ok(link) => link,
        Err(ClientError::Connect(_)) => {
            if cutover_stranded_here(database) { return Err(CUTOVER_STRANDED.into()); }
            start()?;
            let started = wait_for(socket).await?;
            return Ok((Ensured::Started, started.daemon_build().to_string()));
        }
        // Up, but refusing every session (`farcooler_daemon::refusal`): most
        // likely an older build than this one, held on a database a newer
        // one wrote, which is what installing this build was meant to fix.
        // Its build is unknowable, since no session gets as far as the hello
        // that carries it, so the database decides: if this build can't open
        // it either, a replacement would only refuse again, and the refusal
        // is passed on as it is.
        Err(refused @ ClientError::Daemon { .. }) => {
            if !schema_of(database).is_none_or(|s| s.opens_here()) || cutover_stranded_here(database) {
                return Err(Box::new(refused));
            }
            let Some(pid) = peer_of(socket).await else {
                return Err("the daemon on this runner is refusing every session and did not identify itself".into());
            };
            terminate(pid)?;
            wait_until_gone(socket, false).await?;
            start()?;
            let started = wait_for(socket).await?;
            return Ok((Ensured::Replaced, started.daemon_build().to_string()));
        }
        Err(other) => return Err(Box::new(other)),
    };

    if let Some(kept) = keep_running(link.daemon_build(), database) {
        return Ok((kept, link.daemon_build().to_string()));
    }

    // A gate can start while Sparkle downloads the new app. Take the lock
    // at the point that actually stops the old runner.
    drop(link);
    let home = database.parent().expect("database has a runtime directory");
    let _waiting = farcooler_daemon::landing_update::announce_update(home)?;
    let mut on_wait = Some(on_wait);
    let (_landing, mut link, legacy) = loop {
        if let Some(landing) = farcooler_daemon::landing_update::try_update(home)? {
            // The runner may have changed while we waited.
            let link = dial(socket).await?;
            let running = link.daemon_build();
            if let Some(kept) = keep_running(running, database) {
                return Ok((kept, running.to_string()));
            }
            if has_landing_update_lock(&link) {
                break (landing, link, false);
            }
            if farcooler_store::workflow_effects::try_legacy_landing_fence(database)? {
                break (landing, link, true);
            }
        }
        if let Some(report) = on_wait.take() { report(); }
        tokio::time::sleep(Duration::from_secs(1)).await;
    };
    let running = link.daemon_build();
    tracing::info!(running, ours = farcooler_protocol::BUILD, "replacing the local daemon");
    stop(&mut link).await?;
    drop(link);
    wait_until_gone(socket, legacy).await?;
    if legacy {
        farcooler_store::workflow_effects::clear_legacy_landing_fence(database)?;
    }

    start()?;
    let started = wait_for(socket).await?;
    let build = started.daemon_build().to_string();
    if !farcooler_protocol::build_identity::same_build(&build, farcooler_protocol::BUILD) {
        // The daemon beside this CLI is not the daemon this CLI was built with,
        // so replacing it again would loop forever. Say which two, and stop.
        return Err(format!(
            "started {}, which was built from different source than this CLI ({})",
            build,
            farcooler_protocol::BUILD
        )
        .into());
    }
    Ok((Ensured::Replaced, build))
}

/// Leave the runner in place if it matches, owns an unfinished cutover, or
/// has written data this build cannot open.
fn keep_running(build: &str, database: &Path) -> Option<Ensured> {
    if farcooler_protocol::build_identity::same_build(build, farcooler_protocol::BUILD) {
        Some(Ensured::Unchanged)
    } else if cutover_stranded_here(database) {
        Some(Ensured::KeptHeld)
    } else if schema_of(database).is_some_and(|schema| schema.newer_than_here()) {
        Some(Ensured::KeptNewer)
    } else {
        None
    }
}

pub(crate) fn has_landing_update_lock(link: &Link) -> bool {
    link.daemon_capabilities().iter().any(|cap| cap == farcooler_protocol::capability::LANDING_UPDATE_LOCK)
}

/// Preflight the app update against an older runner, without starting it or
/// keeping its database locked while Sparkle downloads. Ensure fences the
/// old runner separately at the actual handoff.
pub(crate) async fn legacy_landing_active(home: &Path) -> Result<bool, Box<dyn std::error::Error>> {
    let socket = home.join("farcoolerd.sock");
    match dial(&socket).await {
        Ok(link) if !has_landing_update_lock(&link) =>
            Ok(farcooler_store::workflow_effects::legacy_landing_active(&home.join("farcooler.db"))?),
        Ok(_) | Err(ClientError::Daemon { .. }) => Ok(false),
        Err(ClientError::Connect(err)) if matches!(err.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused) =>
            Ok(false),
        Err(err) => Err(Box::new(err)),
    }
}

/// An engine cutover is in flight in `database`: an attempt's baseline is on
/// disk and the authority has left `legacy`. While it is, nothing may replace
/// the build on this runner, because only this one can finish or recover it
/// (ov-963 M3). Read only; a file this cannot read is not called held.
pub fn cutover_held_here(database: &std::path::Path) -> bool {
    use farcooler_store::engine_cutover::startup;
    startup::artifact_dir(database).join("baseline.json").exists()
        && startup::read_authority(database).ok().flatten().is_some_and(|a| a.phase != "legacy")
}

/// [`cutover_held_here`] for this runner's own database.
pub fn cutover_held_local() -> bool {
    farcooler_daemon_contracts::paths::database_path().is_ok_and(|db| cutover_held_here(&db))
}

const CUTOVER_STRANDED: &str = "A cutover started on this runner by another build is unfinished, and this build can't finish or undo it. Reinstall the build that started it, then finish or recover there.";

/// A cutover is frozen in `database` at a schema this build does not write:
/// recovery opens only the current schema, and replaying the upgrade would run
/// this build's registry, so neither Finish nor Recover can work here (ov-963 M3).
/// Read only; a file this cannot read is not called stranded.
fn cutover_stranded_here(database: &std::path::Path) -> bool {
    if !cutover_held_here(database) { return false; }
    let Some(schema) = schema_of(database) else { return false };
    schema.version != farcooler_store::DatabaseSchema::here()
}

/// What `database` says about who may open it, or `None` where there's no
/// file or it can't be read. Unreadable falls back to what `ensure` did before
/// it asked: a file this can't read, the daemon it would start can't either,
/// and that daemon's own failure is the better report.
fn schema_of(database: &std::path::Path) -> Option<farcooler_store::DatabaseSchema> {
    farcooler_store::read_schema(database)
        .inspect_err(|e| tracing::debug!(error = %e, "could not read the database's schema"))
        .ok()
        .flatten()
}

/// Ask the daemon to stop; failing that, tell the kernel to ask it.
///
/// The polite request only works on a daemon new enough to know the method, and
/// the daemon being replaced is by definition an older one — so the fallback is
/// not an edge case, it is the whole upgrade path from every build that shipped
/// before `daemon.shutdown` existed. SIGTERM lands on the same orderly stop the
/// method triggers: the socket is unlinked and nothing is killed.
pub async fn stop(link: &mut Link) -> Result<(), Box<dyn std::error::Error>> {
    let peer = link.peer;
    match link.call(req("daemon.shutdown")).await {
        Ok(_) => return Ok(()),
        Err(e) => tracing::debug!(error = %e, "the daemon would not stop on request"),
    }

    let Some(pid) = peer else {
        return Err("the daemon is too old to stop on request and did not identify itself".into());
    };
    terminate(pid)
}

/// SIGTERM, which every daemon build handles as a clean shutdown: the socket
/// is unlinked and nothing is killed.
fn terminate(pid: i32) -> Result<(), Box<dyn std::error::Error>> {
    // SAFETY: a pid the kernel gave us for this socket's peer, and SIGTERM.
    if unsafe { libc::kill(pid, libc::SIGTERM) } != 0 {
        return Err(format!("could not signal the daemon (pid {pid})").into());
    }
    Ok(())
}

/// Which process holds `socket`, asked of the kernel without a handshake.
async fn peer_of(socket: &std::path::Path) -> Option<i32> {
    let stream = tokio::net::UnixStream::connect(socket).await.ok()?;
    peer_pid(&stream)
}

/// Poll until nothing answers the socket.
async fn wait_until_gone(socket: &Path, legacy_fenced: bool) -> Result<(), Box<dyn std::error::Error>> {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        if tokio::net::UnixStream::connect(socket).await.is_err()
            && (!legacy_fenced || farcooler_daemon::landing_update::runner_stopped(socket)?)
        {
            return Ok(());
        }
        // Once a legacy stop is requested, keep its admission fence until
        // the workflow owner has joined, even if the listener closed earlier.
        if !legacy_fenced && std::time::Instant::now() >= deadline {
            return Err("the running daemon did not stop within 5s".into());
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}

fn spawn_daemon() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if farcooler_daemon_contracts::standalone_macos::start_if_installed()? {
        return Ok(());
    }
    let binary = daemon_binary()?;
    tracing::debug!(binary = %binary.display(), "starting the daemon");
    daemon_command(&binary, std::env::var_os("FARCOOLER_TEST_STUB_AGENTS").as_deref())
        .spawn()
        .map_err(|e| format!("cannot start {}: {e}", binary.display()))?;
    Ok(())
}

/// The command that starts `binary` as a daemon, given what the stub switch
/// (`FARCOOLER_TEST_STUB_AGENTS`) holds here. Split out so a test can read
/// what it hands the daemon.
fn daemon_command(binary: &Path, stub_switch: Option<&std::ffi::OsStr>) -> std::process::Command {
    let mut command = std::process::Command::new(binary);
    // Only the app's own connections share its writer identity.
    command.env_remove(crate::terminal_input::WRITER_INSTANCE_ENV);
    // A test run's shell (`shell::TEST_SHELL`) is for the daemons a test
    // starts, which all say so with the stub switch. One a developer's
    // `cargo run` starts outlives the command and would keep `/bin/sh` for
    // every pane it ever opens (ov-547). The switch reads as the daemon
    // reads it: absent or `0` is off.
    if !stub_switch.is_some_and(|v| v != "0") {
        command.env_remove(farcooler_core::shell::TEST_SHELL);
    }
    command
        // Detached: the daemon outlives the command that started it, which is
        // the whole point of a daemon. Its output goes nowhere rather than
        // interleaving with this command's own: the daemon keeps its own log
        // file (`farcooler_daemon::daemon_log`, ov-798), so nothing is lost.
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    command
}

/// Where this build's daemon is.
///
/// Beside this executable first, because that is how both the app bundle and a
/// cargo target directory lay them out, and it guarantees the daemon matches
/// the CLI that started it. A mismatched pair is exactly the failure the
/// version handshake exists to catch, and it is better not to create one.
fn daemon_binary() -> Result<PathBuf, Box<dyn std::error::Error>> {
    if let Ok(explicit) = std::env::var("FARCOOLERD_BIN") {
        return Ok(PathBuf::from(explicit));
    }
    let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(PathBuf::from));
    Ok(resolve_daemon_binary(beside.as_deref()))
}

/// Pick the daemon out of a directory, or fall back to the bare name on PATH.
///
/// Split from `daemon_binary` so the choice can be tested without a real
/// executable, because the choice is where this went wrong: it used to join
/// `farcoolerd` flat, which meant a `farcooler-local` installed into
/// `~/.local/bin` started the RELEASE daemon standing next to it — a local
/// build writing into the stable database, which is the one outcome the
/// channels exist to make impossible.
///
/// `daemon_binary_candidates` is what makes this safe in both directions: the
/// channel's own name wins where both exist, and cargo's bare `farcoolerd`
/// still resolves in a `target/` directory, which never renames anything.
///
/// The last resort stays a bare name for PATH to answer, and stays THIS
/// channel's bare name — an install that separated the pair still put a
/// channel-named binary on the path, and a spawn that fell through to
/// `farcoolerd` would be reaching for a release install one more time.
fn resolve_daemon_binary(beside: Option<&std::path::Path>) -> PathBuf {
    let candidates = farcooler_protocol::CHANNEL.daemon_binary_candidates();
    if let Some(dir) = beside {
        for name in candidates {
            let sibling = dir.join(name);
            if sibling.is_file() {
                return sibling;
            }
        }
    }
    PathBuf::from(farcooler_protocol::CHANNEL.daemon_binary_name())
}

/// How long a starting daemon gets before the CLI gives up on it.
///
/// Generous because a slow start is not a broken one: a daemon opening and
/// migrating its database on a runner whose cores are all busy took past the
/// old five seconds and was reported dead, then came up a moment later. Only a
/// daemon that never starts pays the full wait, and it still gets an error.
const DAEMON_START_BOUND: Duration = Duration::from_secs(30);

/// Poll until the daemon is listening.
///
/// Bounded: a daemon that cannot start must produce an error, not a command
/// that hangs forever waiting for it.
async fn wait_for(socket: &std::path::Path) -> Result<Link, Box<dyn std::error::Error>> {
    let deadline = std::time::Instant::now() + DAEMON_START_BOUND;
    let mut last: Option<ClientError> = None;

    while std::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(40)).await;
        match dial(socket).await {
            Ok(link) => return Ok(link),
            // Up, and refusing with a reason (`farcooler_daemon::refusal`).
            // Waiting out the deadline would bury the one sentence that says
            // what to do under "did not come up".
            Err(refused @ ClientError::Daemon { .. }) => return Err(Box::new(refused)),
            Err(e) => last = Some(e),
        }
    }

    let bound = DAEMON_START_BOUND.as_secs();
    Err(match last {
        Some(e) => format!("the daemon did not come up within {bound}s: {e}").into(),
        None => format!("the daemon did not come up within {bound}s").into(),
    })
}

/// A request with no payload.
pub fn req(method: &str) -> Request {
    farcooler_transport::request(method)
}

/// A request addressed at one resource.
pub fn req_for(method: &str, target: uuid::Uuid) -> Request {
    let mut r = req(method);
    r.target_resource_id = Some(bytes::Bytes::copy_from_slice(target.as_bytes()));
    r
}

/// Attach a payload.
pub fn with(mut r: Request, payload: request::Payload) -> Request {
    r.payload = Some(payload);
    r
}

/// What this CLI says when the runner's answer is one it can't read: empty,
/// or a different kind of thing from the one asked for.
///
/// One sentence for both, since to whoever typed the command they are one
/// fact, and nothing they can do differs between them. It names the runner
/// and no machine word: this used to be "the daemon returned no change_set"
/// and "the daemon returned the wrong resource", which is a Rust program
/// talking to itself.
pub const UNREADABLE: &str = "the runner answered with something this Far Cooler cannot read";

/// Unwrap a result into the variant the caller expects.
///
/// A runner that answered with nothing is a protocol bug, and saying so
/// beats a panic or a silent default.
pub fn expect_value(value: Option<result::Value>) -> Result<result::Value, Box<dyn std::error::Error>> {
    value.ok_or_else(|| UNREADABLE.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use farcooler_protocol::{CHANNEL, Channel};

    fn dir_holding(names: &[&str]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        for name in names {
            std::fs::write(dir.path().join(name), b"").expect("write");
        }
        dir
    }

    /// The bug: `~/.local/bin` is where every channel installs, so a host
    /// running the release build and a local one has both daemons sitting side
    /// by side. Joining `farcoolerd` flat meant the local CLI started the
    /// release daemon, and nothing anywhere said so — the handshake succeeds,
    /// because both sides really are Far Cooler.
    #[test]
    fn a_directory_with_two_channels_in_it_answers_with_ours() {
        let dir = dir_holding(CHANNEL.daemon_binary_candidates());
        assert_eq!(
            resolve_daemon_binary(Some(dir.path())),
            dir.path().join(CHANNEL.daemon_binary_name())
        );
    }

    /// And the direction that must not break while fixing that one: cargo
    /// writes `farcoolerd` into `target/<profile>` whatever channel stamped
    /// it, so a checkout has to keep finding the daemon it just built.
    #[test]
    fn a_cargo_target_directory_still_answers() {
        let dir = dir_holding(&["farcoolerd"]);
        assert_eq!(resolve_daemon_binary(Some(dir.path())), dir.path().join("farcoolerd"));
    }

    #[test]
    fn nothing_beside_us_falls_through_to_this_channels_name_on_path() {
        let dir = dir_holding(&[]);
        assert_eq!(
            resolve_daemon_binary(Some(dir.path())),
            PathBuf::from(CHANNEL.daemon_binary_name())
        );
        assert_eq!(resolve_daemon_binary(None), PathBuf::from(CHANNEL.daemon_binary_name()));
        if CHANNEL != Channel::Stable {
            assert_ne!(resolve_daemon_binary(None), PathBuf::from("farcoolerd"));
        }
    }

    /// A daemon that is up and refusing is an answer, not a daemon still
    /// starting: waiting for it used to run out the bound and report
    /// "did not come up", burying the sentence that says what to do. That
    /// sentence is what the Mac's runner status shows, through
    /// `daemon ensure`.
    #[tokio::test]
    async fn a_refusing_daemon_is_reported_at_once_in_its_own_words() {
        let dir = tempfile::tempdir().expect("tempdir");
        let socket = dir.path().join("farcooler.sock");
        let stop = std::sync::Arc::new(tokio::sync::Notify::new());
        let held = {
            let socket = socket.clone();
            let stop = stop.clone();
            tokio::spawn(async move {
                farcooler_daemon::refusal::hold(
                    &socket,
                    farcooler_core::DomainError::NewerData,
                    stop.notified(),
                )
                .await
            })
        };

        let started = std::time::Instant::now();
        let err = wait_for(&socket).await.err().expect("refused");
        assert_eq!(
            err.to_string(),
            "This runner's data was written by a newer Far Cooler. Update Far Cooler to use it."
        );
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());

        stop.notify_one();
        held.await.expect("join").expect("held");
    }

    /// A daemon whose `daemon.shutdown` is only counted, built from source
    /// that isn't this CLI's.
    #[derive(Clone, Default)]
    struct OtherBuild {
        shutdowns: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    }

    impl farcooler_transport::Handler for OtherBuild {
        fn peer(&self) -> farcooler_transport::Peer {
            farcooler_transport::Peer {
                client_id: None,
                scope: farcooler_protocol::v1::Scope::HostAdmin,
            }
        }

        fn handle(
            &self,
            req: Request,
        ) -> impl std::future::Future<Output = farcooler_protocol::v1::Response> + Send {
            if req.method == "daemon.shutdown" {
                self.shutdowns.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
            let request_id = req.request_id.clone();
            async move {
                farcooler_protocol::v1::Response {
                    request_id,
                    outcome: Some(farcooler_protocol::v1::response::Outcome::Result(
                        farcooler_protocol::v1::Result { value: None },
                    )),
                }
            }
        }
    }

    #[tokio::test]
    async fn ensure_waits_for_a_landing_and_checks_the_runner_again_before_stopping_it() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("farcooler.sock");
        let database = dir.path().join("farcooler.db");
        let daemon = OtherBuild::default();
        let handshakes = std::sync::Arc::new(AtomicUsize::new(0));
        let server = farcooler_transport::UnixListenerServer::bind(&socket).unwrap();
        let serving = {
            let daemon = daemon.clone();
            let handshakes = handshakes.clone();
            tokio::spawn(async move {
                server.serve(move |_| {
                    let version = match handshakes.fetch_add(1, Ordering::SeqCst) {
                        0 => "a-previous-build",
                        _ => farcooler_protocol::BUILD,
                    };
                    Some((farcooler_transport::HandshakeConfig { daemon_version: version.into() }, daemon.clone()))
                }).await
            })
        };
        let hold = farcooler_daemon::landing_update::try_update(dir.path()).unwrap().unwrap();
        let (report_wait, waiting) = tokio::sync::oneshot::channel();
        let mut ensuring = std::pin::pin!(ensure_in(&socket, &database, || {
            report_wait.send(()).unwrap();
        }));
        tokio::time::timeout(Duration::from_secs(5), async {
            tokio::select! {
                result = &mut ensuring => panic!("ensure finished before the landing released its lock: {result:?}"),
                report = waiting => report.expect("ensure reported that it was waiting"),
            }
        }).await.expect("ensure reached the locked landing");
        assert_eq!(handshakes.load(Ordering::SeqCst), 1);
        assert_eq!(daemon.shutdowns.load(Ordering::SeqCst), 0);
        drop(hold);
        let (result, _) = tokio::time::timeout(Duration::from_secs(5), ensuring).await.unwrap().unwrap();
        assert_eq!(result, Ensured::Unchanged);
        assert_eq!(daemon.shutdowns.load(Ordering::SeqCst), 0);
        serving.abort();
    }

    /// A database one schema ahead of this build, stamped as not readable
    /// by it: what a newer daemon leaves behind.
    fn newer_database(dir: &std::path::Path) -> PathBuf {
        let path = dir.join("farcooler.db");
        drop(farcooler_store::Store::open(&path).expect("store"));
        let conn = rusqlite::Connection::open(&path).expect("open");
        conn.execute_batch(
            "UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'schema_version';
             UPDATE meta SET value = (SELECT value FROM meta WHERE key = 'schema_version')
             WHERE key = 'compatible_down_to';",
        )
        .expect("bump");
        path
    }

    /// The review's case (ov-143): an older app at launch, a newer daemon
    /// running. It used to be stopped, taking every agent transcript, and
    /// replaced with a daemon that refuses the database. It's left alone.
    #[tokio::test]
    async fn a_newer_daemon_is_left_running() {
        let dir = tempfile::tempdir().expect("tempdir");
        let socket = dir.path().join("farcooler.sock");
        let database = newer_database(dir.path());
        let daemon = OtherBuild::default();
        let server = farcooler_transport::UnixListenerServer::bind(&socket).expect("bind");
        let serving = {
            let daemon = daemon.clone();
            tokio::spawn(async move {
                server
                    .serve(move |_| {
                        Some((
                            farcooler_transport::HandshakeConfig {
                                daemon_version: "a-newer-build".into(),
                            },
                            daemon.clone(),
                        ))
                    })
                    .await
            })
        };

        let (ensured, build) = ensure_in(&socket, &database, || panic!("unexpected wait")).await.expect("ensured");
        assert_eq!(ensured, Ensured::KeptNewer);
        assert_eq!(build, "a-newer-build");
        assert_eq!(daemon.shutdowns.load(std::sync::atomic::Ordering::SeqCst), 0, "asked to stop");
        serving.abort();
    }

    /// A database frozen mid-cutover by a build whose schema this one does not
    /// share: the attempt's artifacts, an authority past legacy, and a version
    /// one behind this build's.
    fn frozen_by_another_build(dir: &std::path::Path) -> PathBuf {
        let path = dir.join("farcooler.db");
        drop(farcooler_store::Store::open(&path).expect("store"));
        let conn = rusqlite::Connection::open(&path).expect("open");
        conn.execute_batch(
            "UPDATE engine_cutover_authority SET phase = 'quiesced';
             UPDATE meta SET value = CAST(value AS INTEGER) - 1 WHERE key = 'schema_version';",
        )
        .expect("freeze");
        let artifacts = farcooler_store::engine_cutover::startup::artifact_dir(&path);
        std::fs::create_dir(&artifacts).expect("artifacts");
        std::fs::write(artifacts.join("baseline.json"), b"{}").expect("baseline");
        path
    }

    /// M3 (ov-963): an update lands mid-attempt. This build cannot finish the
    /// attempt or Recover it, so the recovery daemon that can is left running.
    #[tokio::test]
    async fn a_cutover_this_build_cannot_finish_keeps_the_daemon_that_can() {
        let dir = tempfile::tempdir().expect("tempdir");
        let socket = dir.path().join("farcooler.sock");
        let database = frozen_by_another_build(dir.path());
        let daemon = OtherBuild::default();
        let server = farcooler_transport::UnixListenerServer::bind(&socket).expect("bind");
        let serving = {
            let daemon = daemon.clone();
            tokio::spawn(async move {
                server
                    .serve(move |_| {
                        Some((farcooler_transport::HandshakeConfig { daemon_version: "the-build-that-froze-it".into() }, daemon.clone()))
                    })
                    .await
            })
        };
        let (ensured, build) = ensure_in(&socket, &database, || panic!("unexpected wait")).await.expect("ensured");
        assert_eq!(ensured, Ensured::KeptHeld);
        assert_eq!(build, "the-build-that-froze-it");
        assert_eq!(daemon.shutdowns.load(std::sync::atomic::Ordering::SeqCst), 0, "asked to stop");
        serving.abort();
    }

    /// `connect`, which every other command goes through, is the same.
    #[tokio::test]
    async fn connect_starts_no_daemon_for_a_cutover_this_build_cannot_finish() {
        let dir = tempfile::tempdir().expect("tempdir");
        let socket = dir.path().join("farcooler.sock");
        let database = frozen_by_another_build(dir.path());
        let err = connect_in(&socket, &database).await.err().expect("refused");
        assert_eq!(err.to_string(), CUTOVER_STRANDED);
        assert!(!socket.exists(), "nothing was started");
    }

    /// The gate the Mac updater and `runner install` ask about: held while an
    /// attempt's baseline is on disk past `legacy`, and not otherwise.
    #[test]
    fn a_cutover_in_flight_is_held_and_nothing_else_is() {
        let dir = tempfile::tempdir().expect("tempdir");
        let held = frozen_by_another_build(dir.path());
        assert!(cutover_held_here(&held));
        std::fs::remove_file(farcooler_store::engine_cutover::startup::artifact_dir(&held).join("baseline.json")).expect("rm");
        assert!(!cutover_held_here(&held), "no baseline, no attempt");
        assert!(!cutover_held_here(&dir.path().join("absent.db")));
    }

    /// With nothing listening, starting this build would only refuse everyone.
    #[tokio::test]
    async fn no_daemon_is_started_for_a_cutover_this_build_cannot_finish() {
        let dir = tempfile::tempdir().expect("tempdir");
        let socket = dir.path().join("farcooler.sock");
        let database = frozen_by_another_build(dir.path());
        let err = ensure_in(&socket, &database, || panic!("unexpected wait")).await.expect_err("refused");
        assert_eq!(
            err.to_string(),
            "A cutover started on this runner by another build is unfinished, and this build can't finish or undo it. Reinstall the build that started it, then finish or recover there."
        );
        assert!(!socket.exists(), "nothing was started");
    }

    /// And a refusing daemon on a database this build can't open either is
    /// not replaced (a replacement would refuse too): its refusal is the
    /// answer. Before, the socket's peer was sent SIGTERM, which in this test
    /// is the test itself.
    #[tokio::test]
    async fn a_refusal_this_build_would_repeat_is_passed_on_not_replaced() {
        let dir = tempfile::tempdir().expect("tempdir");
        let socket = dir.path().join("farcooler.sock");
        let database = newer_database(dir.path());
        let stop = std::sync::Arc::new(tokio::sync::Notify::new());
        let held = {
            let socket = socket.clone();
            let stop = stop.clone();
            tokio::spawn(async move {
                farcooler_daemon::refusal::hold(
                    &socket,
                    farcooler_core::DomainError::NewerData,
                    stop.notified(),
                )
                .await
            })
        };
        let mut tries = 0;
        while !socket.exists() && tries < 100 {
            tries += 1;
            tokio::time::sleep(Duration::from_millis(10)).await;
        }

        let err = ensure_in(&socket, &database, || panic!("unexpected wait")).await.expect_err("refused");
        assert_eq!(
            err.to_string(),
            "This runner's data was written by a newer Far Cooler. Update Far Cooler to use it."
        );
        stop.notify_one();
        held.await.expect("join").expect("held");
    }

    fn test_shell_removed(stub: Option<&str>) -> bool {
        let command = daemon_command(Path::new("farcoolerd"), stub.map(std::ffi::OsStr::new));
        command.get_envs().any(|(k, v)| k == farcooler_core::shell::TEST_SHELL && v.is_none())
    }

    /// ov-547 N-R1: a daemon a developer's own command starts must not keep
    /// the test shell.
    #[test]
    fn a_daemon_started_outside_a_test_run_loses_the_test_shell() {
        assert!(test_shell_removed(None));
    }

    /// ov-547 N-R2: the switch reads as the daemon reads it, so `0` is off.
    #[test]
    fn the_stub_switch_set_to_zero_is_off() {
        assert!(test_shell_removed(Some("0")));
    }

    #[test]
    fn a_daemon_a_test_starts_keeps_the_test_shell() {
        assert!(!test_shell_removed(Some("1")));
        assert!(!test_shell_removed(Some("")), "any other value is on, as the daemon reads it");
    }
}
