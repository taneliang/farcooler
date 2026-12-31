//! `farcoolerd` — the runner daemon.
//!
//! It binds no port on any interface. The only entry point it accepts on
//! directly is a mode-0600 Unix socket under a user-only directory; reaching a
//! runner from elsewhere means going through sshd, which already authenticates
//! both directions. That holds for the web sessions this process may also
//! carry (`web_door`): the relay link is an OUTBOUND connection, and what
//! arrives down a data channel is delivered to this host's own sshd on
//! loopback rather than to the daemon. That is the whole of Far Cooler's attack
//! surface, and it is deliberately this small.
//!
//! The daemon owns the SQLite database. Nothing else may open it — two writers
//! would contend for the same file lock and, worse, two processes would each
//! believe they were the authority on durable intent. Runtime truth is a
//! different matter: that lives in tmux, which is safe for anything to read,
//! which is why streaming a terminal does not have to come through here.

use std::sync::Arc;
use std::time::Duration;

// The scope words come from `fence` rather than from a pair of matches here,
// because that module WRITES the `--scope` word this one reads back off the
// command line sshd forced. Two spellings of the same vocabulary would mean an
// enrollment that grants nothing, and it would say so only on the runner.
use farcooler_fence::{scope_from_word, scope_word};
use farcooler_daemon::{
    paths,
    request_executor::on_a_thread,
    rpc::RpcFactory,
    service::Service,
    sessions::admit_preamble,
    watch::Watcher,
};
use farcooler_daemon_contracts::start_hold;
use farcooler_protocol::v1::Scope;
use farcooler_transport::{HandshakeConfig, UnixListenerServer};

fn main() {
    // The native agent's hold (ov-1330) runs in a pane, before anything a daemon sets up: no log, no runtime root,
    // and no runtime. It waits for SIGCHLD with every thread blocking it, so it must be the process's only thread
    // when it blocks it: a tokio worker started first would take a child's exit and drop it (ov-1770).
    if let Some(code) = farcooler_daemon::native_hold::from_args() { std::process::exit(code); }
    if let Some(code) = farcooler_daemon::review_shells::from_args() { std::process::exit(code); }
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("cannot build the tokio runtime")
        .block_on(daemon_main());
}

async fn daemon_main() {
    let selected = match paths::selection() {
        Ok(selected) => selected,
        Err(e) => { eprintln!("invalid runtime root: {e}"); std::process::exit(1); }
    };
    // A `farcooler` in an agent's view starts the runner when it finds none, as during an update. Started there it would
    // hold the runner's lock with none of the owner's sign-ins in sight, so nothing could land (ov-2140).
    if daemon_proper() && farcooler_daemon::step_caller::in_a_view_of(selected.root()) {
        eprintln!("this is an engine step's own view: the runner starts outside it");
        std::process::exit(1);
    }
    farcooler_daemon::ask_the_shell_where_no_sign_in_shows(selected.root());
    // stderr always: in --stdio mode stdout IS the wire, and one log line
    // on it would corrupt the first frame.
    let builder = tracing_subscriber::fmt().with_env_filter(
        tracing_subscriber::EnvFilter::try_from_default_env()
            .unwrap_or_else(|_| "farcooler=info,warn".into()),
    );
    match kept_log(selected) {
        // The daemon proper keeps its log (ov-798): whoever started it handed
        // it `/dev/null`, so what it says would otherwise be said to no one.
        Some(log) => builder.with_writer(log).init(),
        None => builder.with_writer(std::io::stderr).init(),
    }

    let ran = run(selected).await;
    // A `--stdio` session that is over ends this process, now. Returning from
    // `main` instead drops the runtime, which waits for its blocking threads,
    // and `tokio::io::stdin()` keeps one parked in a `read` until the device's
    // ssh closes its end: so a daemon that hung up on a revoked device left
    // the relay alive, ssh open, and the device waiting on a close that never
    // came (ov-856: the CI flake in `a_real_sshd_forces_the_scope`).
    if std::env::args().any(|a| a == "--stdio") {
        std::process::exit(ran.err().unwrap_or(0));
    }
    // The daemon proper ends here too, rather than by returning (ov-1674).
    // Returning drops the runtime, which waits for every thread on the
    // blocking pool, and one reading a stuck volume never returns: the
    // runner that logged `shutting down` on Dec 5 held its lock for four more
    // minutes. Its stop has already had `shutdown::LIMIT`; nothing left is
    // worth more. The log is unbuffered, so nothing said is lost.
    if daemon_proper() {
        let _ = std::io::Write::flush(&mut std::io::stdout());
        std::process::exit(ran.err().unwrap_or(0));
    }
    if let Err(code) = ran {
        std::process::exit(code);
    }
}

/// Whether this process is the daemon, rather than one of the short-lived
/// modes a flag selects.
fn daemon_proper() -> bool {
    let modes = ["--stdio", "--stdio-runner", "--stream", "--fanout", "--version", "-V"];
    !std::env::args().any(|a| modes.contains(&a.as_str()))
}

/// The log file, for the one mode that is a daemon. The others are short-lived
/// children of sshd or tmux whose stderr is somebody's pipe and is read.
/// Failing to open it is not a reason to not run: stderr stays as it was.
fn kept_log(selected: &paths::RuntimeSelection) -> Option<farcooler_daemon::daemon_log::RotatingLog> {
    use farcooler_daemon::daemon_log as log;
    if !daemon_proper() {
        return None;
    }
    let dir = log::log_dir_for(selected)?;
    log::RotatingLog::open(&dir, log::MAX_BYTES, log::KEEP, true, Some(log::SWEEP_EVERY))
        .inspect_err(|e| eprintln!("cannot keep a log in {}: {e}", dir.display()))
        .ok()
}

async fn run(selected: &paths::RuntimeSelection) -> Result<(), i32> {
    // `farcoolerd --stdio` is the remote entry point.
    //
    // sshd launches it, and it speaks the identical framing over stdin and
    // stdout that the socket speaks. That is the whole of Far Cooler's remote
    // transport: no listener, no port, no second authentication system. SSH has
    // already proved who the caller is, and the caller is the same Unix user
    // who owns the database and could read it directly anyway.
    // `farcoolerd --version` answers instead of starting a daemon.
    //
    // It used to do neither: the flag was unrecognized, so the process started
    // up, logged, and exited — and `runner probe`, which runs
    // `farcoolerd --version` over ssh to find out what is installed, captured
    // that log line as the version. There was no way to ask this binary what it
    // was, which is a strange gap in a system whose components check each
    // other's build stamps.
    if std::env::args().any(|a| a == "--version" || a == "-V") {
        println!("farcoolerd {}", farcooler_protocol::BUILD);
        return Ok(());
    }

    if std::env::args().any(|a| a == "--stdio") {
        return serve_stdio_session(selected).await;
    }
    if std::env::args().any(|a| a == "--stdio-runner") {
        return serve_stdio_runner(selected).await;
    }

    // `farcoolerd --stream <terminal>` is the data plane, and it is deliberately
    // not the control plane.
    //
    // Screens used to reach a phone by polling a request/response method, which
    // put the latency floor at the poll interval — a second, where the capture
    // itself costs sixteen milliseconds. Everything else was already fast; the
    // waiting was ours.
    //
    // This is a separate ssh channel carrying nothing but the pane's bytes, so
    // the floor becomes the network's round trip and nothing else. It is a
    // second channel rather than frames multiplexed onto the control connection
    // because that connection serializes calls: a stream sharing it would sit
    // behind every fleet refresh, and a fleet refresh behind every byte. ssh
    // already multiplexes channels, so the simplest correct answer is to let it.
    let args: Vec<String> = std::env::args().collect();
    if let Some(index) = args.iter().position(|a| a == "--stream") {
        let Some(terminal) = args.get(index + 1) else {
            eprintln!("--stream needs a terminal id");
            return Err(2);
        };
        return stream_terminal(terminal).await;
    }

    // `farcoolerd --fanout <pane>` is what tmux pipes a pane into, so that every
    // watcher of that pane can have the same bytes.
    //
    // Not a mode a human runs. tmux allows one `pipe-pane` per pane, so before
    // this existed the second watcher of a terminal replaced the first one's
    // pipe and ended its stream without either of them being told. See `fanout`.
    if let Some(index) = args.iter().position(|a| a == "--fanout") {
        let Some(pane) = args.get(index + 1) else {
            eprintln!("--fanout needs a pane id");
            return Err(2);
        };
        // Which install's pane this is. A pane number is unique only within one
        // tmux server, so two daemons on this host both have a `%0`; without
        // this they share one socket and the second silently reads the first
        // one's pane. See `fanout::socket_path`.
        //
        // Told to us rather than worked out here, because this process is
        // spawned by tmux and the daemon that started the pipe is the one that
        // knows. Defaulted rather than required so a pipe command written by an
        // older daemon still serves its pane instead of dying: that pane's
        // watcher is looking for the old name too, and both go away with it.
        let install = args
            .iter()
            .position(|a| a == "--install")
            .and_then(|i| args.get(i + 1))
            .map(String::as_str)
            .unwrap_or("");
        // The pane's tty, where its size is read so the stream can carry it.
        // Optional for the same reason `--install` is. See `fanout::PaneSize`.
        let tty = args.iter().position(|a| a == "--tty").and_then(|i| args.get(i + 1));
        let tty = tty.map(String::as_str);
        return farcooler_daemon::fanout::serve(install, pane, tty).await.map_err(|e| {
            eprintln!("cannot serve that pane: {e}");
            1
        });
    }

    let socket = selected.socket_path().map_err(|e| {
        eprintln!("cannot determine the socket path: {e}");
        1
    })?;

    // Refuse to start beside a live daemon rather than stealing its socket.
    //
    // `UnixListenerServer::bind` unlinks a stale socket, so a crashed daemon
    // cannot lock the user out forever. That is right for a dead socket and
    // wrong for a live one, so probe first: if something answers, this process
    // is redundant and exits quietly.
    if tokio::net::UnixStream::connect(&socket).await.is_ok() {
        tracing::info!("a daemon is already listening; exiting");
        return Ok(());
    }

    // And then take the lock, because the probe above is a check against a
    // condition this process is about to change, with a great deal of work in
    // between.
    //
    // That gap was wide — `Service::open` opens SQLite and inventories tmux,
    // `backfill_pane_tags` walks every pane, and only then does the bind
    // happen — so daemons started in the same moment all probed, all found
    // nothing, all did the setup, and all bound. The last one unlinked the
    // others' socket and won. The losers did not exit: they went on running
    // forever, holding the database and sampling every pane once a second
    // through a `Watcher` no client could reach.
    //
    // It is not a rare race. Sixty-three of these were found alive on one
    // runner, in groups sharing a start time to the second, and they are the
    // likeliest reason `capture-pane` on that runner had slowed from
    // milliseconds to the better part of a second.
    //
    // An advisory `flock` closes it properly: the kernel hands it to exactly
    // one process, and releases it when that process exits — including when it
    // crashes, so there is no stale lock to clear and no pid file to disbelieve.
    let lock_path = socket.with_extension("lock");
    let _lock = match acquire_daemon_lock(&lock_path) {
        Ok(Some(lock)) => lock,
        Ok(None) => {
            tracing::info!("another daemon holds the lock for this runtime directory; exiting");
            return Ok(());
        }
        Err(e) => {
            eprintln!("cannot lock {}: {e}", lock_path.display());
            return Err(1);
        }
    };

    // A retired runner, or one a move is still being copied into, doesn't start whoever asks: launchd at login,
    // systemd at boot, or a person (ov-1701). Looked at under the lock, so `runner retire` either sees this process
    // or is seen by it. Exiting zero is what keeps launchd and systemd from starting it again.
    if let Err(why) = start_hold::check(selected.root()) {
        tracing::warn!("{why}");
        return Ok(());
    }

    // Whether a browser's passkey can log in here (ov-765): `passkey_keys`
    // is withheld until this has read the sshd's version, before any hello.
    farcooler_daemon::sshd_version::offer_passkey_keys().await;

    // Read now rather than at the first agent launch, so a stand-in leaked
    // into this daemon's environment is in the log from its first line. It
    // also rides on `Host`, which is where a person will see it.
    let _ = farcooler_daemon::service::stand_in_agent();
    // The same for the integration tests' switch, which a shipped install
    // never sets: if it is set, the log says so from the first line.
    let _ = farcooler_daemon::service::test_stub_agents();

    let database = selected.root().join(farcooler_daemon::service::DATABASE);
    let service = match Service::open_selected(selected).await {
        Ok(service) => Arc::new(service),
        // Up, but refusing: see `refusal` for why this doesn't exit. The lock
        // is still held, so a second start finds the socket and goes quietly.
        Err(e) if farcooler_daemon::refusal::stays_up_for(&e) => {
            eprintln!("{e}");
            return farcooler_daemon::refusal::hold(&socket, e, farcooler_daemon::refusal::signaled())
                .await
                .map_err(|e| {
                    eprintln!("cannot bind {}: {e}", socket.display());
                    1
                });
        }
        Err(e) => {
            eprintln!("cannot open the service: {e}");
            return Err(1);
        }
    };

    // The exclusive owner can clear a fence left by an interrupted updater.
    farcooler_store::workflow_effects::clear_legacy_landing_fence(&database).map_err(|error| {
        eprintln!("cannot clear the legacy landing update fence: {error}");
        1
    })?;
    let connections = farcooler_daemon::request_executor::start().map_err(|error| {
        eprintln!("cannot start the threads requests are served on: {error}");
        1
    })?;
    farcooler_daemon::request_watchdog::start(connections);
    service.start_workflows().map_err(|error| {
        eprintln!("cannot start workflow service: {error}"); 1
    })?;

    // Every open card on a board with a published workflow is an engine item (ov-951, ov-962); a card made
    // later is tracked when it is made. A board with none keeps its cards as they were.
    service.track_tickets(None).await;

    service.know_workflows();

    // This process holds the daemon lock. Claimed and submitted check-ins
    // cannot be replayed after a crash; admitted fences remain held until the
    // old sender is proven unable to start a late key.
    if let Err(error) = service.store.recover_check_ins_after_exclusive_start() {
        eprintln!("cannot recover check-in state: {error}");
        return Err(1);
    }

    // Repair identity on any pane still carrying it at window level. See
    // `backfill_pane_tags`: those panes read correctly until something moves
    // them, and then stop being identifiable at all.
    service.backfill_pane_tags().await;
    // The panes are read once a second from here on: over one client, not a
    // process each time (ov-1450).
    service.tmux.enable_read_channel();
    // The hooks of every live agent session report on this socket.
    service.resume_agent_listeners();
    // Whether the owner's shell startup files export a Claude credential,
    // for the warning a runner with members shows (ov-651).
    service.refresh_claude_key_exports();
    // A released device a failed revoke left a line for is cut off (ov-783),
    // before the web door below admits anyone from the file. Awaited: one
    // store read and one file write at most, and never past
    // `release_sweep::START_LIMIT` (the fence's lock has no timeout).
    farcooler_daemon::release_sweep::sweep_at_start(&service).await;
    // Lines from the tunnel's builds lose their unused `--node-key` (ov-1538).
    // Bounded like the sweep: the fence's lock has no timeout.
    match tokio::time::timeout(
        farcooler_daemon::release_sweep::START_LIMIT,
        farcooler_daemon::enrollment::strip_node_keys(&service),
    )
    .await
    {
        Ok(Ok(0)) => {}
        Ok(Ok(n)) => tracing::info!(lines = n, "took the node key off older device lines"),
        Ok(Err(e)) => tracing::warn!(error = %e, "could not take node keys off older device lines"),
        Err(_) => tracing::warn!("gave up taking node keys off older device lines: the file stayed locked"),
    }
    // Whose each device is, and what each person may do, written down once
    // from the lines as they are (ov-856, slice 1). Nothing enforces from it
    // yet, and it writes no line.
    farcooler_daemon::access_migration::migrate_at_start(&service).await;
    // A pane still in chat mode from the build before moves to its TUI at
    // its next idle (ov-376).
    farcooler_daemon::chat_migration::start(&service);
    // Homes, and each repository's charter, for the daemon alone: see
    // `prepare_workspace_homes` for why no `--stream` or `--stdio` process
    // does it. On the blocking pool rather than inline, because it reads
    // every repository's main checkout, and one on a slow volume mustn't
    // keep the socket below from being bound. Awaited from a task only so a
    // panic reaches the log rather than just stderr.
    //
    // A stop while it's stuck on such a volume removes the socket and gives
    // up the lock as usual: `main` exits the process rather than dropping
    // the runtime, which would wait for that read to return (ov-1674).
    let homes = service.clone();
    tokio::spawn(async move {
        if let Err(e) = tokio::task::spawn_blocking(move || homes.prepare_workspace_homes()).await {
            tracing::error!(error = %e, "making workspace homes failed");
        }
    });

    // Web sessions over WebRTC (ov-1535): an outbound socket to the relay, and
    // nothing listening until an enrolled device's offer arrives through it.
    let web_door = farcooler_daemon::web_door::start(&service);

    // One watcher for the runner, shared by every connection. Deriving activity
    // once and pushing it is the whole point: N clients must not mean N
    // processes reading the same screens.
    // Each of the daemon's own loops runs on a thread of its own, because each reads and writes the store.
    let watcher = Watcher::new(service.clone());
    tokio::spawn(on_a_thread(watcher.clone().run()));
    // A published workflow that pins the engine's own hook files keeps running on them across an update; when this
    // build writes them differently, the engine files the re-pin draft for a person itself (ov-1259).
    for draft in farcooler_daemon::workflow_starter::file_repin_drafts(&service, &watcher) {
        eprintln!("filed workflow draft {} to re-pin the engine's hooks for workspace {}", draft.id, draft.workspace);
    }
    #[cfg(unix)]
    let (check_in_shutdown, check_in_shutdown_rx) = tokio::sync::watch::channel(false);
    #[cfg(unix)]
    let check_in_task = tokio::spawn(on_a_thread(watcher.clone().run_check_in_scheduler(uuid::Uuid::now_v7(), check_in_shutdown_rx)));

    // The CI watch reads GitHub Actions through `gh` for commits pushed by
    // landing groups. It runs here, outside the `--stdio` session.
    tokio::spawn(on_a_thread(farcooler_daemon::ci_watch::run(service.clone(), watcher.clone())));

    // The PR watch (ov-312): re-reads the pull requests of lanes in review or
    // landing every minute, and reads nothing while none is.
    let pull_requests = farcooler_daemon::pr_watch::run(service.clone(), watcher.clone());
    tokio::spawn(on_a_thread(farcooler_daemon::own_cpu::PULL_REQUESTS.metered(pull_requests)));

    // The review requests of this runner's `gh` login (ov-315): read only
    // while a board lands through pull requests.
    tokio::spawn(on_a_thread(farcooler_daemon::pr_review::run(service.clone(), watcher.clone())));

    // How each repository lands work (ov-313): re-read daily per workspace, so
    // a base branch that came to refuse direct pushes is said, never switched.
    tokio::spawn(on_a_thread(farcooler_daemon::landing_read::run(service.clone(), watcher.clone())));

    // Expire pasted images. Once at startup and hourly after that, because the
    // host this runs on is a laptop that is asleep more often than it is
    // up — an interval alone would let a directory grow for weeks between two
    // long-running sessions that never reached the next tick. Hourly of awake
    // time, so a composed image is gone within a day of its send while the
    // host is awake, and in its first awake hour after that (ov-393).
    let sweeping = service.clone();
    tokio::spawn(async move {
        loop {
            farcooler_daemon::pastes::sweep(sweeping.root_dir()).await;
            tokio::time::sleep(farcooler_daemon::pastes::SWEEP_EVERY).await;
        }
    });

    // This runner's old test leftovers, at startup and daily (ov-1913).
    tokio::spawn(farcooler_daemon::tmp_sweep::run());

    // This process's own CPU, in the log once an hour, to compare one build with the next (ov-2290).
    tokio::spawn(farcooler_daemon::own_cpu::run());

    let server = {
        let _on = connections.enter();
        UnixListenerServer::bind(&socket)
    }.map_err(|e| {
        eprintln!("cannot bind {}: {e}", socket.display());
        1
    })?;

    tracing::info!(socket = %socket.display(), "farcoolerd listening");

    // Stop on a signal rather than being killed, so the socket is unlinked and
    // the next start does not have to reason about whether it is stale.
    //
    // `daemon.shutdown` arrives on the third arm. A client that has just found
    // a daemon built from different source than itself asks for exactly this,
    // and it has to be the same orderly stop a signal gets — not a kill — or
    // the replacement would start by inheriting a socket nobody unlinked.
    let stop = std::sync::Arc::new(tokio::sync::Notify::new());
    let shutdown = {
        let stop = stop.clone();
        async move {
            let mut term =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                    .expect("SIGTERM handler");
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
                _ = stop.notified() => {}
            }
        }
    };

    let sessions = socket_sessions(service.clone(), watcher.clone(), stop.clone());

    farcooler_protocol::capability::offer(farcooler_protocol::capability::LANDING_UPDATE_LOCK);
    let mut serving = connections.spawn(async move { server.serve_with_pid(sessions).await });
    let result = tokio::select! {
        served = &mut serving => served.unwrap_or_else(|e| Err(std::io::Error::other(e))).map_err(|e| {
            tracing::error!(error = %e, "listener stopped");
            1
        }),
        _ = shutdown => {
            tracing::info!("shutting down");
            Ok(())
        }
    };

    // From here the stop has `shutdown::LIMIT` in all, and `main` exits when
    // it's over (ov-1674). Nothing new comes in first: the listener closes
    // and the socket goes, so a CLI or a tab's ssh that dials now is told no
    // runner answers rather than waiting on one that won't; and the web door
    // ends its sessions and refuses the next, so a tab that reconnects by
    // itself doesn't keep a stopping runner serving. The lock is the signal a
    // replacement waits on, and it goes with the process.
    tracing::info!(limit_s = farcooler_daemon::shutdown::LIMIT.as_secs(), "stopping: no new connections or web sessions");
    farcooler_daemon::shutdown::end(&mut serving).await;
    let _ = std::fs::remove_file(&socket);
    let mut stop = farcooler_daemon::shutdown::Stop::within(farcooler_daemon::shutdown::LIMIT);
    stop.step("web sessions", web_door.shut()).await;

    // Stop between scheduler passes and join its active bounded send, so an
    // ordinary stop doesn't drop its gate.
    #[cfg(unix)]
    {
        let _ = check_in_shutdown.send(true);
        if let Some(Err(error)) = stop.step("check-in scheduler", check_in_task).await {
            tracing::warn!(%error, "check-in scheduler could not be joined");
        }
    }

    let workflow_stop = stop.step("workflow owner", service.stop_workflows()).await;
    if let Some(Err(error)) = &workflow_stop { tracing::error!(%error, "workflow shutdown failed"); }
    // A member's sign-in under way ends with the daemon, claude and all
    // (ov-584, review L3); its watchdog is the backstop for a crash.
    service.end_sign_ins();
    // An owner still running at the limit is left like a crash leaves it:
    // the engine recovers its runs at the next start. Not a failed exit, which
    // a launchd job would answer by starting the runner that is being stopped.
    let result = result.and(match workflow_stop { Some(Err(_)) => Err(1), _ => Ok(()) });
    // Last of the writes: the database goes back to its one file, for whoever copies it next.
    let settling = service.clone();
    let settled = tokio::task::spawn_blocking(move || settling.store.settle());
    if let Some(Ok(Err(error))) = stop.step("database", settled).await {
        tracing::warn!(%error, "the database's log was left beside it; the next start takes it in");
    }
    match stop.overran() {
        Some(step) => tracing::warn!(step, "stopped at the limit"),
        None => tracing::info!("stopped"),
    }
    result
}

/// Write one terminal's live output to stdout until the pane goes away.
async fn stream_terminal(terminal: &str) -> Result<(), i32> {
    let Ok(id) = terminal.parse::<uuid::Uuid>() else {
        eprintln!("--stream needs a terminal uuid");
        return Err(2);
    };
    let service = Service::open().await.map_err(|e| {
        eprintln!("cannot open the service: {e}");
        1
    })?;
    // The inventory has to be fresh, or the pane this id names is looked up in a
    // snapshot taken before the process started.
    service.inventory.refresh().await;
    // No size markers: this is how a phone reaches a pane over ssh, and the
    // phones do not honor them yet. See `Runtime::stream`.
    service.runtime().stream(id, false).await.map_err(|e| {
        eprintln!("cannot stream that terminal: {e}");
        1
    })
}

/// The local listener and the on-demand runner use the same trusted peer
/// preamble and the same runner state for every accepted connection.
fn socket_sessions(
    service: Arc<Service>,
    watcher: Arc<Watcher>,
    stop: Arc<tokio::sync::Notify>,
) -> impl Fn(Option<farcooler_transport::SessionPreamble>, Option<i32>) -> Option<(HandshakeConfig, RpcFactory)> {
    move |preamble, pid| {
        let peer = admit_preamble(&service, preamble.as_ref(), pid)?;
        Some((
            HandshakeConfig { daemon_version: farcooler_protocol::BUILD.to_string() },
            RpcFactory::new(service.clone(), watcher.clone(), stop.clone(), peer).with_socket_caller(pid).admit_session_key(preamble.and_then(|said| said.session_key))?,
        ))
    }
}

/// Pump bytes between this process's stdio and the running daemon.
///
/// Deliberately dumb: it parses nothing and knows nothing about the protocol,
/// because the two ends already agree about it and anything this understood
/// would be a third opinion to keep in step. Either direction closing ends the
/// session, which is what an ssh client disconnecting looks like from here.
async fn relay_stdio(stream: tokio::net::UnixStream) -> Result<(), i32> {
    use tokio::io::AsyncWriteExt;

    let (mut daemon_read, mut daemon_write) = stream.into_split();
    let mut stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();

    let up = async {
        let _ = tokio::io::copy(&mut stdin, &mut daemon_write).await;
        let _ = daemon_write.shutdown().await;
    };
    let down = async {
        let _ = tokio::io::copy(&mut daemon_read, &mut stdout).await;
        let _ = stdout.flush().await;
    };

    tokio::pin!(up, down);
    tokio::select! {
        _ = &mut down => {}
        _ = &mut up => {
            // The daemon closing its end makes the next write to it fail, so
            // `up` can finish while the daemon's last words (the
            // `device_released` farewell, ov-820) are still on their way to
            // stdout. Ending here would cut that frame in half. Let `down`
            // drain to the daemon's close, but not for long: the daemon
            // closes within `FAREWELL_DEADLINE` of saying it.
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), &mut down).await;
        }
    }
    Ok(())
}

/// What the forced command says this session is.
///
/// `authorized_keys` carries `command="... --scope read --client phone-7"`, and
/// sshd runs that instead of whatever the client asked for — so these are the
/// one part of this process's command line the connecting device cannot choose.
/// That is the whole mechanism: identity and scope are asserted by a file on
/// this runner, not by the connection.
struct Session {
    /// `None` when the command line said nothing about scope at all, which is
    /// every key enrolled before this existed.
    scope: Option<Scope>,
    /// Which enrolled device this is, as this runner's file says rather than as
    /// the connection claims.
    ///
    /// Carried the whole way: into the preamble when this session is relayed
    /// into a running daemon, and into `Peer` either way, which is what makes a
    /// live connection attributable to a device at all. `client.revoke` closing
    /// what it revoked is the first thing that depends on it; writer leases,
    /// per-client idempotency and auditing are the rest.
    client: Option<String>,
    /// The browser session key this login used (ov-1899), as the line names
    /// it: what tells the daemon the login was not a passkey touch.
    session_key: Option<String>,
}

impl Session {
    /// What this session may do.
    ///
    /// Absent means host_admin, which is honest rather than lax. A key with no
    /// forced command lets the device write the entire command line, so it could
    /// pass any scope it liked; defaulting to less would protect nothing and
    /// would break every entry enrolled before this existed.
    fn granted(&self) -> Scope {
        self.scope.unwrap_or(Scope::HostAdmin)
    }

    /// The line to send ahead of a relayed session — and `None` when there is
    /// nothing to say, which is not the same as saying "host_admin".
    ///
    /// Silence is already what an unscoped session means to the daemon at the
    /// other end, so the line would add nothing. It would cost something,
    /// though: a daemon built before preambles reads it as a frame, finds a
    /// sixteen-megabyte length where a length should be, and closes. That is
    /// every relayed session on a runner whose binary has been upgraded but
    /// whose daemon process has not yet restarted — failing IN FRONT OF the
    /// handshake, which is where the version mismatch would otherwise have been
    /// explained and the restart asked for.
    ///
    /// A session that was actually given a scope does send it, and does fail
    /// against such a daemon. That is the right way round: a scope that cannot
    /// be delivered must not be silently traded for host admin.
    fn preamble(&self) -> Option<String> {
        if self.scope.is_none() && self.client.is_none() {
            return None;
        }
        let client = self.client.clone().unwrap_or_else(|| "-".into());
        // Only when there is one: a daemon older than session keys ignores a
        // third word, and every other login reads as it always did.
        let key = self.session_key.as_ref().map(|key| format!(" {key}")).unwrap_or_default();
        Some(format!("farcooler-session {} {client}{key}\n", scope_word(self.granted())))
    }
}

/// Read the session out of this process's own arguments.
fn requested_session() -> Result<Session, i32> {
    let args: Vec<String> = std::env::args().collect();
    let after = |flag: &str| {
        args.iter().position(|a| a == flag).map(|i| args.get(i + 1).cloned().unwrap_or_default())
    };

    let scope = match after("--scope") {
        None => None,
        Some(word) => Some(scope_from_word(&word).ok_or_else(|| {
            eprintln!("--scope must be read, control or host_admin, not {word:?}");
            2
        })?),
    };
    // A flag with no word after it still says this was not a touch: `?` names
    // no key, and the daemon refuses it.
    Ok(Session { scope, client: after("--client").filter(|c| !c.is_empty()), session_key: after("--session-key").map(|word| if word.is_empty() { "?".into() } else { word }) })
}

/// Every stdio command is a relay. The on-demand runner owns a separate
/// process and socket, so a relay can exit while other clients still use it.
async fn serve_stdio_session(selected: &paths::RuntimeSelection) -> Result<(), i32> {
    use tokio::io::AsyncWriteExt;

    let session = requested_session()?;
    let socket = selected.socket_path().map_err(|e| {
        eprintln!("cannot determine the runner socket: {e}");
        1
    })?;
    let lock_path = socket.with_extension("lock");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let mut starter: Option<tokio::process::Child> = None;
    let mut launchd_starts_runner = None;
    loop {
        if let Ok(mut stream) = tokio::net::UnixStream::connect(&socket).await {
            if let Some(preamble) = session.preamble() {
                stream.write_all(preamble.as_bytes()).await.map_err(|e| {
                    eprintln!("cannot reach the daemon on this runner: {e}");
                    1
                })?;
            }
            return relay_stdio(stream).await;
        }
        // Nothing to relay to, and nothing may be started (ov-1701): the device is told why.
        if let Err(why) = start_hold::check(selected.root()) {
            eprintln!("{why}");
            if let Err(e) = farcooler_transport::refuse_stdio(farcooler_core::DomainError::refused(why)).await {
                tracing::debug!(error = %e, "the session closed before it could be refused");
            }
            return Err(1);
        }
        if tokio::time::Instant::now() >= deadline {
            eprintln!("the runner is not accepting connections");
            return Err(1);
        }

        if let Some(child) = starter.as_mut()
            && let Some(status) = child.try_wait().map_err(|e| {
                eprintln!("cannot check the on-demand runner: {e}");
                1
            })?
        {
            if !status.success() {
                let refusal = match status.code() {
                    Some(STDIO_RUNNER_NEWER_DATA) => Some(farcooler_core::DomainError::NewerData),
                    Some(STDIO_RUNNER_PRE_ENGINE_DATA) => Some(farcooler_core::DomainError::PreEngineData),
                    _ => None,
                };
                if let Some(reason) = refusal {
                    eprintln!("{reason}");
                    if let Err(e) = farcooler_transport::refuse_stdio(reason).await {
                        tracing::debug!(error = %e, "the session closed before it could be refused");
                    }
                    return Err(1);
                }
                eprintln!("the on-demand runner exited: {status}");
                return Err(1);
            }
            // Another runner can win the startup lock.
            starter = None;
        }
        let managed = match launchd_starts_runner {
            Some(managed) => managed,
            None => {
                let managed = farcooler_daemon_contracts::standalone_macos::start_if_installed()
                    .map_err(|e| {
                        eprintln!("{e}");
                        1
                    })?;
                launchd_starts_runner = Some(managed);
                managed
            }
        };
        // An updater replacing the runner starts its own (ov-1674): one
        // started here, from this relay's binary, would take the lock from it.
        if !managed && starter.is_none() && !update_in_progress(selected.root())? && runner_can_start(&lock_path)? {
            starter = Some(start_stdio_runner().map_err(|e| {
                eprintln!("cannot start the on-demand runner: {e}");
                1
            })?);
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}

fn update_in_progress(home: &std::path::Path) -> Result<bool, i32> {
    farcooler_daemon::landing_update::update_in_progress(home).map_err(|e| {
        eprintln!("cannot read the landing update lock in {}: {e}", home.display());
        1
    })
}

/// A relay probes the lock to avoid spawning while another runner initializes.
/// The child takes the actual lock before opening the service.
fn runner_can_start(lock_path: &std::path::Path) -> Result<bool, i32> {
    acquire_daemon_lock(lock_path).map(|lock| lock.is_some()).map_err(|e| {
        eprintln!("cannot lock {}: {e}", lock_path.display());
        1
    })
}

fn start_stdio_runner() -> std::io::Result<tokio::process::Child> {
    use std::process::Stdio;

    let mut runner = tokio::process::Command::new(std::env::current_exe()?);
    runner.arg("--stdio-runner")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: setsid and reading errno on failure are safe after fork.
    // No SSH channel owns the runner's stdio, process group or session.
    unsafe {
        runner.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    runner.spawn()
}

// Startup refusals travel back to the relay as exit codes.
const STDIO_RUNNER_NEWER_DATA: i32 = 20;
const STDIO_RUNNER_PRE_ENGINE_DATA: i32 = 21;

/// The lightweight runner used when nobody has started the local daemon.
/// The idle period covers quick reconnects. Accepted connections, including
/// ones still doing their handshake, keep the runner and its leases alive.
async fn serve_stdio_runner(selected: &paths::RuntimeSelection) -> Result<(), i32> {
    const IDLE: Duration = Duration::from_secs(5);

    let socket = selected.socket_path().map_err(|e| {
        tracing::error!(error = %e, "cannot determine the runner socket");
        1
    })?;
    let lock_path = socket.with_extension("lock");
    let Some(_owner) = acquire_daemon_lock(&lock_path).map_err(|e| {
        tracing::error!(error = %e, "cannot lock {}", lock_path.display());
        1
    })? else {
        return Ok(());
    };
    // Looked at again under the lock: an update that began after the relay
    // looked would otherwise lose the lock to this runner (ov-1674).
    if update_in_progress(selected.root())? {
        tracing::info!("an update is replacing the runner; leaving the start to it");
        return Ok(());
    }
    // And a retirement or a move, which the relay reports (ov-1701).
    if let Err(why) = start_hold::check(selected.root()) {
        tracing::info!("{why}");
        return Ok(());
    }

    let service = match Service::open().await {
        Ok(service) => Arc::new(service),
        Err(farcooler_core::DomainError::NewerData) => return Err(STDIO_RUNNER_NEWER_DATA),
        Err(farcooler_core::DomainError::PreEngineData) => return Err(STDIO_RUNNER_PRE_ENGINE_DATA),
        Err(e) => {
            tracing::error!(error = %e, "cannot open the service");
            return Err(1);
        }
    };
    farcooler_daemon::sshd_version::offer_passkey_keys().await;

    let watcher = Watcher::new(service.clone());
    let watching = tokio::spawn(watcher.clone().run());
    let signaled = farcooler_daemon::refusal::signaled();
    let listener = UnixListenerServer::bind(&socket).map_err(|e| {
        tracing::error!(error = %e, "cannot bind {}", socket.display());
        1
    })?;
    let stop = Arc::new(tokio::sync::Notify::new());
    let sessions = socket_sessions(service.clone(), watcher, stop.clone());
    let serve = listener.serve_until_idle(IDLE, move |preamble, pid| {
        // Preserve the first client's refusal when it names an unknown device.
        sessions(preamble, pid).ok_or(farcooler_core::DomainError::NotYours { what: "not_yours" })
    });
    let result = tokio::select! {
        result = serve => result.map_err(|e| {
            tracing::error!(error = %e, "runner socket stopped");
            1
        }),
        _ = stop.notified() => Ok(()),
        _ = signaled => Ok(()),
    };
    drop(listener);
    watching.abort();
    let _ = watching.await;
    // Before the socket goes, which is what says this runner is over and its lock is free.
    let settling = tokio::task::spawn_blocking(move || service.store.settle());
    let mut stopping = farcooler_daemon::shutdown::Stop::within(farcooler_daemon::shutdown::LIMIT);
    if let Some(Ok(Err(error))) = stopping.step("database", settling).await {
        tracing::warn!(%error, "the database's log was left beside it; the next start takes it in");
    }
    let _ = std::fs::remove_file(&socket);
    result
}

/// The daemon's exclusive claim on one runtime directory.
///
/// The lock lives as long as this value does, which is the whole process — the
/// kernel drops it when the file descriptor closes, so an ordinary exit, a
/// panic and a `kill -9` all release it identically. That is why this is a
/// `flock` and not a pid file: there is no stale state to detect, no pid to
/// check for reuse, and nothing to clean up after a crash.
struct DaemonLock {
    /// Never read, and load-bearing anyway: the lock is the open descriptor.
    ///
    /// `#[allow(dead_code)]` rather than leaving the warning, because "field is
    /// never read" is precisely the advice that would get this deleted — and
    /// deleting it closes the file, releases the lock, and restores the bug
    /// with nothing failing to say so.
    #[allow(dead_code)]
    file: std::fs::File,
}

/// Take the lock, or report that somebody else has it.
///
/// `Ok(None)` is not a failure — it is the answer "another daemon is already
/// the owner here", which is the ordinary outcome whenever two clients race to
/// auto-start one.
fn acquire_daemon_lock(path: &std::path::Path) -> std::io::Result<Option<DaemonLock>> {
    use std::os::unix::io::AsRawFd;

    let file = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(path)?;

    // SAFETY: `file` owns a valid descriptor for the duration of the call, and
    // `flock` only ever reads it.
    let taken = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0;
    if !taken {
        let error = std::io::Error::last_os_error();
        // `EWOULDBLOCK` is somebody else holding it, which is an answer.
        // Anything else — a read-only directory, a filesystem with no locking —
        // is a real failure and must not be mistaken for a healthy duplicate.
        if error.kind() != std::io::ErrorKind::WouldBlock {
            return Err(error);
        }
        return Ok(None);
    }
    Ok(Some(DaemonLock { file }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The two directions have to agree, or a relayed session is granted one
    /// thing here and told another at the far end.
    #[test]
    fn every_scope_survives_the_round_trip_through_a_word() {
        for scope in [Scope::Read, Scope::Control, Scope::HostAdmin] {
            assert_eq!(scope_from_word(scope_word(scope)), Some(scope));
        }
    }

    #[test]
    fn a_word_this_daemon_does_not_have_is_refused_rather_than_rounded_up() {
        // The whole point: a typo in someone's authorized_keys must not become
        // privilege escalation on the quietest possible path.
        for word in ["reed", "admin", "HostAdmin", "host-admin", "", "read control"] {
            assert_eq!(scope_from_word(word), None, "{word:?} must not resolve to a scope");
        }
    }

    #[test]
    fn a_session_told_nothing_says_nothing_and_holds_host_admin() {
        let session = Session { scope: None, client: None, session_key: None };
        assert_eq!(session.granted(), Scope::HostAdmin);
        assert_eq!(session.preamble(), None, "silence already means host_admin at the far end");
    }

    #[test]
    fn a_scoped_session_says_so_in_one_line() {
        let session = Session { scope: Some(Scope::Read), client: Some("phone-7".into()), session_key: None };
        assert_eq!(session.granted(), Scope::Read);
        assert_eq!(session.preamble().as_deref(), Some("farcooler-session read phone-7\n"));
    }

    /// A named device with no scope still speaks: the far end learns which
    /// device this is, and reads the same host_admin it would have defaulted to.
    #[test]
    fn a_named_device_is_relayed_even_at_host_admin() {
        let session = Session { scope: None, client: Some("mac-1".into()), session_key: None };
        assert_eq!(session.preamble().as_deref(), Some("farcooler-session host_admin mac-1\n"));
    }

    /// A scope with no device is the enrollment shape this all exists for, and
    /// the dash is what tells the far end there is no name rather than a blank
    /// field it should try to parse.
    #[test]
    fn an_unnamed_device_relays_a_dash_rather_than_an_empty_field() {
        let session = Session { scope: Some(Scope::Control), client: None, session_key: None };
        assert_eq!(session.preamble().as_deref(), Some("farcooler-session control -\n"));
    }
}
