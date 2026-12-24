//! The hold: the one process allowed to signal a native agent (ov-1330).
//!
//! A native agent used to be ended by finding its processes afterwards, by tty and pid, and proving they were still
//! the agent's. Six reviews of ov-1319 and ov-1325 each found a way that proof could be stale (a reused tty, a reused
//! pid, a parent-child edge read across two incarnations of one pid) and a signal could reach someone else.
//!
//! So nothing is found any more. tmux runs `farcoolerd --native-hold <socket> -- <command>` in the agent's pane. The
//! hold starts `<command>` as its own child, in a new process group led by that child, and never reaps the child
//! until the group is empty. A pid is not reused while its process is unreaped, nor while it is in use as a process
//! group id, on Linux or macOS, so from `fork` until the hold reaps the child, `killpg(leader, _)` reaches this group
//! and no other. Every signal the engine sends a native agent is that call, made here, in [`signal_group`].
//! The one exception is a test fixture the agent's tests leaked and left behind (ov-1583), in [`signal_fixture`]:
//! see [`end_fixtures`].
//!
//! The daemon never signals the agent. It asks the hold over `<socket>` to `pause`, `stop`, `cont` or `end`. The hold reads
//! the process table only to wait (is anything left in the group, is all of it stopped); while the leader is
//! unreaped a row with its group id is one of ours, so a stale read can only make it wait longer.
//!
//! When the agent exits by itself, or tmux hangs the pane up, the hold ends the group just as `end` does, removes its
//! socket and exits with the agent's status. The socket is removed only after the group is empty, so a socket that
//! is gone is a hold that finished its work.
//!
//! A hold that is killed leaves its socket behind. What it kept in [`record`] lets the runner look for what it left
//! (ov-1734).
//!
//! A process that leaves the group (`setsid`, `setpgid`) is out of the group's signals, but not out of sight:
//! [`Lineage`] follows every descendant of the hold, in the group or not. A landing gate's `stop` and `cont` reach it
//! ([`strays`], ov-1732): agents run their commands that way, and a gate gets no CPU while they run.
//! `end` sends `SIGTERM` first and waits a second, so an agent can end what it started itself (as their parent it can
//! do so without a race), then kills the group. With the agent gone and its group empty the session is over, and what
//! it left outside the group is stopped too ([`leftovers`], ov-1816). The hold answers `ended`, and removes its
//! socket, once nothing descended from it is alive but what it spares. Until then it keeps its socket, and the runner
//! can read the leader's exit and the remaining processes with `status`.
//!
//! **A hold never outlives its agent by more than 10 seconds**, whatever its agent left and whether or not a runner
//! is there to ask. It used to wait for leaked servers without end, and only a `release` from the runner ended that
//! (ov-1770), so a lost message or a step the runner never released left a hold for days. `release` now only says
//! there is no point waiting for what is left to finish by itself.
//!
//! On macOS the hold uses observed lineage and the kernel's
//! responsibility record. Some launch environments only report self-responsibility, so a reparented process the hold
//! never saw can escape observation there. On Linux the hold is a child subreaper. See reports/ov-1330/design.md.
//!
//! Requests are answered one at a time, in the order their clients connected, so a `stop` asked before a `cont` is
//! done before it even when its words arrive later (a landing gate tells and does not wait).

pub(crate) mod census;
mod leftovers;
pub(crate) mod record;
mod strays;
pub(crate) use leftovers::Outcome;
#[cfg(not(target_os = "linux"))]
pub(crate) use strays::cargo_downloading;
#[cfg(target_os = "linux")]
pub(crate) use strays::is_below;

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use farcooler_store::process_cleanups::{CleanupLeft, LeftProcess};

/// The `farcoolerd` flag that runs a hold.
pub const FLAG: &str = "--native-hold";

/// How long `end` lets the agent end its own work after `SIGTERM` before the group is killed.
const GRACE: Duration = Duration::from_secs(1);
/// How long `end` waits, once the group is empty, for descendants that left it before it answers `unsettled`.
const STRAY_WAIT: Duration = Duration::from_secs(5);
/// How long `end` gives a test fixture it ended to go, before it answers `unsettled` for it as for any stray.
const FIXTURE_WAIT: Duration = Duration::from_secs(2);
/// How often `end` reads the strays' command lines for fixtures while it waits on them.
const FIXTURE_LOOK: Duration = Duration::from_millis(200);
/// How often the hold learns its lineage while the agent runs. Only macOS learns: see [`Lineage`].
const LEARN_EVERY: Duration = Duration::from_millis(100);
/// How often a hold that need not learn looks, to keep its record of what left the group. It reads only its own
/// descendants ([`Lineage::glance`]), not the whole process table, so an idle hold costs next to nothing (ov-1770).
const RECORD_EVERY: Duration = Duration::from_secs(1);
/// How often a hold whose agent has exited, but whose strays live on, looks at everything again. Only while it stops
/// them, which ends within [`leftovers::GIVE_UP`].
const UNSETTLED_LOOK: Duration = Duration::from_millis(250);
/// How long `end` looks every 10 ms, for an agent that exits at once, before it looks less often: each look reads the
/// whole process table.
const KEEN: Duration = Duration::from_millis(500);
pub(crate) const PAUSE_ACK: [u8; 1] = *b"1";

/// `farcoolerd --native-hold <socket> -- <program> [args…]`, if that is how this process was started: run the hold
/// and return the exit status for `main`.
pub fn from_args() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some(FLAG) { return None; }
    let (Some(socket), Some("--")) = (args.get(2), args.get(3).map(String::as_str)) else {
        eprintln!("usage: farcoolerd {FLAG} <socket> -- <program> [args…]");
        return Some(125);
    };
    if args.len() < 5 { eprintln!("{FLAG}: no program to hold"); return Some(125); }
    Some(serve(Path::new(socket), &args[4..]))
}

/// The pane command that runs `command` (a `/bin/sh -c` script) under a hold listening on `socket`.
pub fn pane_command(hold: &Path, socket: &Path, script: &str) -> String {
    use farcooler_core::shell::shell_quote as q;
    // An engine's tmux starts panes with `/bin/sh` and names it in `SHELL`, where an agent looks for the person's own.
    format!("exec /usr/bin/env SHELL={} {} {FLAG} {} -- /bin/sh -c {}", q(&farcooler_core::shell::login_shell()), q(&hold.to_string_lossy()), q(&socket.to_string_lossy()), q(script))
}

/// The pid `fork` returned to the hold. Only `spawn` makes one, and the hold never reaps it except in `end`, under
/// the same lock as every signal, so while a `Leader` is reachable through an unreaped [`Held`] its pid and group id
/// are this agent's.
struct Leader(i32);
struct Held {
    leader: Leader,
    reaped: Option<i32>,
    lineage: Lineage,
    gate_stop: bool,
    /// What a gate's stop stopped outside the group, so that only those are continued.
    strays: strays::Stopped,
    leftovers: leftovers::Stopping,
    end_requested: bool,
    reported_kill: bool,
}

/// The only signal call in the native engine (ov-1330, enforced by `the_native_engine_signals_only_its_own_group`).
/// Nothing once the leader is reaped: its number may belong to someone else from then on.
fn signal_group(held: &Held, signal: i32) -> bool {
    if held.reaped.is_some() || held.leader.0 <= 1 { return false; }
    // SAFETY: `killpg` takes no pointers. The group is pinned by the unreaped leader (module docs).
    unsafe { libc::killpg(held.leader.0, signal) == 0 }
}

static HANGUP: AtomicBool = AtomicBool::new(false);
extern "C" fn on_hangup(_: libc::c_int) { HANGUP.store(true, Ordering::SeqCst); }

/// Set in the environment of a hold that a relay started (macOS), and removed before the agent starts.
#[cfg(target_os = "macos")]
const RELAYED: &str = "FARCOOLER_NATIVE_HOLD_RELAYED";
/// Debug builds only: the hold learns no lineage, so the tests can show that responsibility alone finds a process
/// whose parent the hold never saw (macOS). Release builds never read it.
const BLIND: &str = "FARCOOLER_NATIVE_HOLD_BLIND_FOR_TEST";
/// Debug builds only: the hold waits for what its agent left, however long that runs, and doesn't know `release`, as
/// holds did before ov-1816, so a test can be an older release's hold.
pub(crate) const WAITS: &str = "FARCOOLER_NATIVE_HOLD_WAITS_FOR_TEST";

/// Listen on `socket`, which appears only once it accepts. `UnixListener::bind`
/// names the file at bind(2) and listens a moment later, so a client that saw
/// the file in between was refused (`ECONNREFUSED`, macOS CI, ov-1539). So bind
/// a side name in the same folder, listen, and link it into place: the link
/// fails as bind did when `socket` exists, and replaces nothing.
pub(crate) fn listen(socket: &Path) -> std::io::Result<UnixListener> {
    let side = socket.with_file_name(format!(".hold-{}", std::process::id()));
    let _ = std::fs::remove_file(&side);
    let listener = UnixListener::bind(&side)?;
    let published = std::fs::hard_link(&side, socket);
    let _ = std::fs::remove_file(&side);
    published.map(|()| listener)
}

/// Run the hold: listen on `socket`, start `argv` in its own group, and answer until the group has ended.
pub fn serve(socket: &Path, argv: &[String]) -> i32 {
    // A launcher can ignore SIGCHLD across exec. Restore normal child
    // accounting before any spawn so waitid can observe (and pin) our leader.
    // SAFETY: SIG_DFL is a valid disposition.
    unsafe { libc::signal(libc::SIGCHLD, libc::SIG_DFL); }
    // macOS: the hold must be the process the kernel holds responsible for everything the agent starts (see
    // `responsibility`). tmux started this process, so it is not; it starts the real hold as a disclaimed child and
    // relays to it. A relayed hold that still is not responsible for itself cannot prove its agent ended: refuse.
    #[cfg(target_os = "macos")]
    if !responsibility::is_own() {
        if std::env::var_os(RELAYED).is_some() {
            eprintln!("{FLAG}: macOS did not make the hold responsible for its agent; it could not prove the agent ended");
            return 125;
        }
        return relay();
    }
    // Owner-only from the moment it exists; restored before the agent inherits the mask.
    let mask = unsafe { libc::umask(0o177) };
    let listener = listen(socket);
    unsafe { libc::umask(mask); }
    let listener = match listener {
        Ok(listener) => listener,
        Err(error) => { eprintln!("{FLAG}: cannot listen on {}: {error}", socket.display()); return 125; }
    };
    for extension in ["exit", "cleanup", "leftovers", "proc"] {
        let record = socket.with_extension(extension);
        if let Err(error) = std::fs::remove_file(&record) && error.kind() != std::io::ErrorKind::NotFound {
            eprintln!("{FLAG}: cannot clear {}: {error}", record.display());
            let _ = std::fs::remove_file(socket);
            return 125;
        }
    }
    // An orphaned descendant is reparented to the hold, not to init, so it stays in sight (`Lineage`).
    #[cfg(target_os = "linux")]
    // SAFETY: `prctl` with integer arguments only.
    unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0); }
    for signal in [libc::SIGHUP, libc::SIGTERM] {
        // SAFETY: the handler only stores to an atomic, which is async-signal-safe.
        unsafe { libc::signal(signal, on_hangup as *const () as libc::sighandler_t); }
    }
    // Linux: the hold waits for these in `wait_for`, so every thread blocks them from here on. Blocked, a SIGCHLD is
    // queued although its action is to ignore it. The agent starts with nothing blocked (`spawn`). Threads inherit
    // the mask only from the thread that starts them, so this must be the only thread: one that already exists
    // (a tokio worker, ov-1770) does not block them, takes a child's exit while the hold is busy, and drops it.
    #[cfg(target_os = "linux")]
    {
        if let Some(threads) = threads().filter(|&n| n != 1) {
            eprintln!("{FLAG}: the hold must start as the process's only thread, not one of {threads}");
            let _ = std::fs::remove_file(socket);
            return 125;
        }
        // SAFETY: the set is valid; a null old mask is allowed.
        unsafe { libc::pthread_sigmask(libc::SIG_BLOCK, &awaited(), std::ptr::null_mut()); }
    }
    let Some(mut lineage) = Lineage::new() else {
        eprintln!("{FLAG}: cannot read this process's own identity");
        let _ = std::fs::remove_file(socket);
        return 125;
    };
    let leader = match spawn(argv, socket) {
        Ok(pid) => pid,
        Err(error) => {
            eprintln!("{FLAG}: cannot start {}: {error}", argv[0]);
            let _ = std::fs::remove_file(socket);
            return 127;
        }
    };
    // Written before anything is answered, so a launched agent always has a record.
    let mut kept = record::Record::new(leader);
    kept.write(socket);
    if let Some(look) = lineage.look(leader) { kept.saw(socket, &look); }
    let held = Arc::new(Mutex::new(Held { leader: Leader(leader), reaped: None, lineage, gate_stop: false, strays: Default::default(),
        leftovers: Default::default(), end_requested: false, reported_kill: false }));
    let socket: PathBuf = socket.to_path_buf();
    {
        let (held, socket) = (held.clone(), socket.clone());
        // One request at a time, on this thread, in the order the clients connected: a client that connected first
        // is answered first even if its words arrive after a later client's.
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() { answer(stream, &held, &socket); }
        });
    }
    let mut learned = Instant::now();
    // When `end` last looked for everything descended from the hold, once the agent had exited or was hung up.
    let mut ended_at: Option<Instant> = None;
    loop {
        if HANGUP.load(Ordering::SeqCst) || exit_code(leader).is_some() {
            // Linux: whether a child of the hold other than the leader is alive. Every live descendant has a chain of
            // live parents back to the hold (it is their subreaper), so with none of those nothing is left to wait
            // for, and `end` can prove it now. Until then, only a child's exit (SIGCHLD) can change that.
            #[cfg(target_os = "linux")]
            let others = reap_orphans(leader);
            #[cfg(not(target_os = "linux"))]
            let others = true;
            if ended_at.is_none_or(|at| !others || at.elapsed() >= UNSETTLED_LOOK) {
                let mut held = lock(&held);
                held.end_requested |= exit_code(leader).is_none();
                if let Ended::Settled(code) = end(&mut held, &socket, Duration::ZERO) {
                    finish(&socket, code, !held.end_requested, None);
                }
                ended_at = Some(Instant::now());
                // Something that left the group is still alive, and is being stopped. Keep the socket, so nobody takes
                // its absence for an ended agent, and look again. What has exited is still reaped (ov-1731).
                if let Some(look) = held.lineage.look(leader) { kept.saw(&socket, &look); }
            } else if let Some(look) = lock(&held).lineage.glance(leader) { kept.saw(&socket, &look); }
            wait_for(UNSETTLED_LOOK.saturating_sub(ended_at.map_or(Duration::ZERO, |at| at.elapsed())));
            continue;
        }
        #[cfg(target_os = "linux")]
        reap_orphans(leader);
        let every = if Lineage::LEARNS { LEARN_EVERY } else { RECORD_EVERY };
        if learned.elapsed() >= every {
            if let Some(look) = lock(&held).lineage.glance(leader) { kept.saw(&socket, &look); }
            learned = Instant::now();
        }
        // macOS learns only by looking, so it looks for the leader's exit every 20 ms, as before.
        wait_for(if cfg!(target_os = "linux") { every.saturating_sub(learned.elapsed()) } else { Duration::from_millis(20) });
    }
}

/// The signals the hold waits for on Linux, blocked in every thread so that only [`wait_for`] takes them.
#[cfg(target_os = "linux")]
fn awaited() -> libc::sigset_t {
    // SAFETY: `set` is initialised by `sigemptyset` before it is added to.
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        for signal in [libc::SIGCHLD, libc::SIGHUP, libc::SIGTERM] { libc::sigaddset(&mut set, signal); }
        set
    }
}

/// How many threads this process has, from `/proc/self/status`, or `None` if it cannot be read.
#[cfg(target_os = "linux")]
fn threads() -> Option<usize> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    status.lines().find_map(|line| line.strip_prefix("Threads:"))?.trim().parse().ok()
}

/// Wait up to `timeout`, or until something the hold must act on happens. An idle hold costs nothing between its
/// looks (ov-1770): it used to wake every 20 ms. Linux: until a child exits (SIGCHLD), or tmux hangs the pane up.
/// A signal sent while the hold was busy stays pending and ends the next wait at once, so none is missed: every
/// thread blocks these (`serve` blocks them as the only thread, and the answering thread inherits that mask), so
/// none can take one instead.
#[cfg(target_os = "linux")]
fn wait_for(timeout: Duration) {
    let set = awaited();
    let timeout = libc::timespec { tv_sec: timeout.as_secs() as libc::time_t, tv_nsec: timeout.subsec_nanos() as libc::c_long };
    // SAFETY: `set` and `timeout` are valid for the call; a null siginfo is allowed.
    let signal = unsafe { libc::sigtimedwait(&set, std::ptr::null_mut(), &timeout) };
    if signal == libc::SIGHUP || signal == libc::SIGTERM { HANGUP.store(true, Ordering::SeqCst); }
}
/// macOS has no `sigtimedwait`: the hold sleeps, and looks at its agent again when it wakes.
#[cfg(not(target_os = "linux"))]
fn wait_for(timeout: Duration) { std::thread::sleep(timeout); }

/// The pane's process on macOS: start this same hold again as a child that disclaims responsibility, so the kernel
/// records that child as responsible for itself and everything it starts, then wait for it and exit with its status.
/// A hangup from tmux is passed on to it, and that is the relay's only signal: its target is the pid `posix_spawn`
/// returned, which the relay has not reaped, so it is still that child.
#[cfg(target_os = "macos")]
fn relay() -> i32 {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let Some(disclaim) = responsibility::disclaim() else {
        eprintln!("{FLAG}: this macOS cannot make the hold responsible for its agent");
        return 125;
    };
    let Ok(exe) = std::env::current_exe() else { eprintln!("{FLAG}: cannot find this program"); return 125; };
    let cstr = |bytes: &[u8]| CString::new(bytes).ok();
    let Some(path) = cstr(exe.as_os_str().as_bytes()) else { return 125 };
    let Some(args) = std::env::args_os().map(|a| cstr(a.as_bytes())).collect::<Option<Vec<_>>>() else { return 125 };
    let Some(mut env) = std::env::vars_os().filter(|(k, _)| k != RELAYED)
        .map(|(k, v)| cstr(&[k.as_bytes(), b"=", v.as_bytes()].concat())).collect::<Option<Vec<_>>>() else { return 125 };
    env.extend(cstr(format!("{RELAYED}=1").as_bytes()));
    let argv: Vec<*mut libc::c_char> = args.iter().map(|a| a.as_ptr().cast_mut()).chain([std::ptr::null_mut()]).collect();
    let envp: Vec<*mut libc::c_char> = env.iter().map(|e| e.as_ptr().cast_mut()).chain([std::ptr::null_mut()]).collect();
    for signal in [libc::SIGHUP, libc::SIGTERM] {
        // SAFETY: the handler only stores to an atomic, which is async-signal-safe.
        unsafe { libc::signal(signal, on_hangup as *const () as libc::sighandler_t); }
    }
    let mut hold: libc::pid_t = 0;
    // SAFETY: `attr` is initialised before use and destroyed after; every pointer outlives the call.
    let spawned = unsafe {
        let mut attr: libc::posix_spawnattr_t = std::ptr::null_mut();
        if libc::posix_spawnattr_init(&mut attr) != 0 { return 125; }
        let set = disclaim(&mut attr, 1);
        let spawned = if set == 0 { libc::posix_spawn(&mut hold, path.as_ptr(), std::ptr::null(), &attr, argv.as_ptr(), envp.as_ptr()) } else { set };
        libc::posix_spawnattr_destroy(&mut attr);
        spawned
    };
    if spawned != 0 { eprintln!("{FLAG}: cannot start the hold: {}", std::io::Error::from_raw_os_error(spawned)); return 125; }
    loop {
        let mut status = 0;
        // SAFETY: `status` is a valid int.
        if unsafe { libc::waitpid(hold, &mut status, libc::WNOHANG) } == hold {
            return if libc::WIFEXITED(status) { libc::WEXITSTATUS(status) } else { 128 + libc::WTERMSIG(status) };
        }
        if HANGUP.swap(false, Ordering::SeqCst) {
            // SAFETY: `kill` takes no pointers. `hold` is our unreaped child (above), so the pid is still it.
            unsafe { libc::kill(hold, libc::SIGHUP); }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// macOS responsibility (private API in libSystem, looked up at run time). Every process has a *responsible* process,
/// which its children inherit at `fork`, and keep through `exec`, `setsid`, `setpgid` and being reparented to launchd
/// once their parent exits. A process started with responsibility disclaimed is responsible for itself. So once the
/// hold is responsible for itself, everything the agent starts names the hold as responsible, however it leaves the
/// group and whether or not the hold ever saw its parent; only a process that itself disclaims, through this same
/// private API, stops naming it. The kernel answers the hold's own pid only while the hold is alive, and the hold is
/// alive whenever it asks, so a pid in the answer is the hold's and no one else's.
#[cfg(target_os = "macos")]
mod responsibility {
    type Disclaim = unsafe extern "C" fn(*mut libc::posix_spawnattr_t, libc::c_int) -> libc::c_int;
    type Responsible = unsafe extern "C" fn(libc::pid_t) -> libc::pid_t;
    /// `RTLD_DEFAULT` in `<dlfcn.h>` on Apple platforms.
    const DEFAULT: *mut libc::c_void = -2isize as *mut libc::c_void;

    fn symbol(name: &std::ffi::CStr) -> Option<*mut libc::c_void> {
        // SAFETY: `name` is NUL-terminated; `dlsym` only reads it.
        let found = unsafe { libc::dlsym(DEFAULT, name.as_ptr()) };
        (!found.is_null()).then_some(found)
    }
    pub(super) fn disclaim() -> Option<Disclaim> {
        // SAFETY: the symbol has this signature in every macOS that exports it.
        symbol(c"responsibility_spawnattrs_setdisclaim").map(|f| unsafe { std::mem::transmute::<*mut libc::c_void, Disclaim>(f) })
    }
    fn responsible() -> Option<Responsible> {
        static FOUND: std::sync::OnceLock<Option<usize>> = std::sync::OnceLock::new();
        let found = (*FOUND.get_or_init(|| symbol(c"responsibility_get_pid_responsible_for_pid").map(|f| f as usize)))?;
        // SAFETY: as above.
        Some(unsafe { std::mem::transmute::<usize, Responsible>(found) })
    }
    /// The process responsible for `pid`, or `None` when it can't be read (no such process, another user's, or a
    /// macOS without the API).
    pub(super) fn of(pid: i32) -> Option<i32> {
        // SAFETY: takes and returns plain integers.
        let answer = unsafe { responsible()?(pid) };
        (answer > 0).then_some(answer)
    }
    /// Whether this process is responsible for itself.
    pub(super) fn is_own() -> bool {
        let me = std::process::id() as i32;
        of(me) == Some(me)
    }
}

fn lock(held: &Mutex<Held>) -> std::sync::MutexGuard<'_, Held> { held.lock().unwrap_or_else(std::sync::PoisonError::into_inner) }

/// Remove the socket, only now that the group is empty, and exit with the agent's status.
fn finish(socket: &Path, code: i32, natural: bool, reply: Option<&UnixStream>) -> ! {
    // Publish the status before removing the socket. A polling runner may miss
    // the live status reply entirely when the agent and its work exit together.
    if natural && let Err(error) = std::fs::write(socket.with_extension("exit"), code.to_string()) {
        eprintln!("{FLAG}: cannot save the agent's exit status: {error}");
    }
    let _ = std::fs::remove_file(socket);
    let _ = std::fs::remove_file(socket.with_extension("proc"));
    if let Some(mut stream) = reply { let _ = stream.write_all(b"ended\n"); }
    std::process::exit(code)
}

/// One request and reply per connection. A manual pause also takes an acknowledgement.
fn answer(stream: UnixStream, held: &Mutex<Held>, socket: &Path) {
    if !same_user(&stream) { return; }
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut line = String::new();
    let mut reader = BufReader::new(&stream);
    if reader.read_line(&mut line).is_err() { return; }
    let mut held = lock(held);
    if line.trim() == "group" && held.reaped.is_none() {
        let _ = writeln!(&stream, "{}", held.leader.0);
        return;
    }
    if line.trim() == "status" {
        let status = match exit_code(held.leader.0) {
            Some(code) => {
                let leader = held.leader.0;
                let look = held.lineage.look(leader);
                HoldStatus::Exited {
                    code,
                    natural: !held.end_requested,
                    group_empty: look.as_ref().is_some_and(|look| look.group == 0),
                    kept: look.as_ref().map_or_else(Vec::new, |look| leftovers::kept_pids(look, socket)),
                    leftovers: look.map_or_else(Vec::new, |look| look.strays),
                }
            }
            None => HoldStatus::Running,
        };
        let _ = writeln!(&stream, "{}", serde_json::to_string(&status).expect("hold status serializes"));
        return;
    }
    let reply = match line.trim() {
        "ready" if held.reaped.is_none() => "ready",
        "stopped" if held.reaped.is_none() => if group_stopped(&held) { "stopped" } else { "unsettled" },
        "pause" if held.reaped.is_none() => return answer_pause(&stream, &mut reader, &held),
        "stop" if held.reaped.is_none() => {
            held.gate_stop = true;
            // The group first, so the agent starts nothing more. The answer speaks for the group: what is outside it
            // is stopped as far as it safely can be, and the gate's next sweep asks again.
            let stopped = stop(&held);
            if stopped { strays::stop(&mut held); }
            if stopped { "stopped" } else { "unsettled" }
        }
        "cont" if held.reaped.is_none() => {
            held.gate_stop = false;
            strays::resume(&mut held);
            signal_group(&held, libc::SIGCONT);
            "continued"
        }
        "end" | "end-now" => {
            held.end_requested |= exit_code(held.leader.0).is_none();
            let wait = if line.trim() == "end" { STRAY_WAIT } else { Duration::ZERO };
            match end(&mut held, socket, wait) {
                Ended::Settled(code) => finish(socket, code, !held.end_requested, Some(&stream)),
                Ended::Unsettled => "unsettled",
            }
        }
        // The runner has settled the step, so what is left has no one to finish for (ov-1770). The hold's own loop
        // stops it and exits, as it would by itself a little later; a hold whose agent still runs refuses.
        "release" if held.reaped.is_none() => {
            let leader = held.leader.0;
            if exit_code(leader).is_some() && held.lineage.look(leader).is_some_and(|look| look.group == 0) {
                held.leftovers.release();
                "released"
            } else { "running" }
        }
        "ready" | "pause" | "stop" | "stopped" | "cont" | "group" | "release" => "ended",
        _ => "unknown",
    };
    let _ = (&stream).write_all(format!("{reply}\n").as_bytes());
}

/// A hand pause is provisional until the caller confirms it on the same socket. Finish any rollback before
/// processing the next connection, and leave an earlier landing gate's stop in effect.
fn answer_pause(mut stream: &UnixStream, reader: &mut BufReader<&UnixStream>, held: &Held) {
    use std::io::Read;
    use std::os::fd::AsRawFd;

    let mut ack = [0u8];
    // EOF means this caller left while queued. Peeking keeps the normal acknowledgement read intact.
    // SAFETY: ack is writable for one byte; the stream keeps its descriptor open.
    if unsafe { libc::recv(stream.as_raw_fd(), ack.as_mut_ptr().cast(), 1, libc::MSG_PEEK | libc::MSG_DONTWAIT) } == 0 {
        return;
    }
    let stopped = stop(held);
    let reply = if stopped { b"stopped\n".as_slice() } else { b"unsettled\n" };
    let committed = stream.write_all(reply).is_ok() && stopped
        && reader.read_exact(&mut ack).is_ok() && ack == PAUSE_ACK;
    if !committed && !held.gate_stop {
        signal_group(held, libc::SIGCONT);
    }
}

/// The pid of the process listening at the other end of `stream`.
#[cfg(target_os = "linux")]
fn peer(stream: &UnixStream) -> Option<i32> {
    use std::os::fd::AsRawFd;
    // SAFETY: `cred` is a plain struct, and `len` is its size.
    let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: the kernel writes at most `len` bytes into `cred`.
    let got = unsafe { libc::getsockopt(stream.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, (&raw mut cred).cast(), &mut len) };
    (got == 0 && cred.pid > 1).then_some(cred.pid)
}
#[cfg(target_os = "macos")]
fn peer(stream: &UnixStream) -> Option<i32> {
    use std::os::fd::AsRawFd;
    let mut pid: libc::pid_t = 0;
    let mut len = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    // SAFETY: the kernel writes at most `len` bytes into `pid`.
    let got = unsafe { libc::getsockopt(stream.as_raw_fd(), libc::SOL_LOCAL, libc::LOCAL_PEERPID, (&raw mut pid).cast(), &mut len) };
    (got == 0 && pid > 1).then_some(pid)
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn peer(_stream: &UnixStream) -> Option<i32> { None }

#[cfg(target_os = "macos")]
fn same_user(stream: &UnixStream) -> bool {
    use std::os::fd::AsRawFd;
    let (mut uid, mut gid) = (0, 0);
    unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) == 0 && uid == libc::geteuid() }
}
#[cfg(not(target_os = "macos"))]
fn same_user(stream: &UnixStream) -> bool {
    use std::os::fd::AsRawFd;
    let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    unsafe {
        libc::getsockopt(stream.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, (&raw mut cred).cast(), &mut len) == 0
            && cred.uid == libc::geteuid()
    }
}

/// Start `argv` as the leader of a new process group, in the terminal's foreground.
fn spawn(argv: &[String], socket: &Path) -> std::io::Result<i32> {
    use std::os::unix::process::CommandExt;
    let mut command = std::process::Command::new(&argv[0]);
    command.args(&argv[1..]);
    let mut holds = std::env::var_os(record::MARKER).map(|mut above| { above.push(":"); above }).unwrap_or_default();
    holds.push(socket);
    command.env(record::MARKER, holds);
    #[cfg(target_os = "macos")]
    command.env_remove(RELAYED);
    command.env_remove(BLIND);
    command.env_remove(WAITS);
    // SAFETY: only async-signal-safe calls between fork and exec.
    unsafe {
        command.pre_exec(|| {
            if libc::setpgid(0, 0) != 0 { return Err(std::io::Error::last_os_error()); }
            // A background group may not take the terminal unless SIGTTOU is ignored; the default is restored for
            // the agent. No terminal (a test's pipe) is not an error: there is nothing to be in front of.
            libc::signal(libc::SIGTTOU, libc::SIG_IGN);
            libc::tcsetpgrp(0, libc::getpid());
            libc::signal(libc::SIGTTOU, libc::SIG_DFL);
            libc::signal(libc::SIGHUP, libc::SIG_DFL);
            libc::signal(libc::SIGTERM, libc::SIG_DFL);
            // What the hold blocked to wait for (`wait_for`) is the agent's to receive.
            #[cfg(target_os = "linux")]
            libc::pthread_sigmask(libc::SIG_UNBLOCK, &awaited(), std::ptr::null_mut());
            Ok(())
        });
    }
    // `spawn` returns after the child has exec'd, so the group exists before anything can be asked of it.
    let child = command.spawn()?;
    Ok(child.id() as i32)
}

/// Reap the orphans the kernel gave the hold as their subreaper, for as long as it holds (ov-1712, ov-1731). Left as
/// zombies they still answer `kill(pid, 0)` and keep their process group in being, so nothing could see a process or
/// group it had killed go: the engine's tests failed under a hold for that. The leader is left unreaped, which pins
/// its pid and group id; it is the one child the hold starts itself, so every other one is adopted.
/// Whether a child other than the leader may still be alive: only once the leader has exited, when [`reap_behind`]
/// has read the hold's children; `true` otherwise.
#[cfg(target_os = "linux")]
fn reap_orphans(leader: i32) -> bool {
    loop {
        // SAFETY: `info` is a valid siginfo_t, zeroed so that "nothing to report" reads as pid 0.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        if unsafe { libc::waitid(libc::P_ALL, 0, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) } != 0 { return true; }
        // SAFETY: waitid succeeded, so the child fields are initialized or still zero.
        let pid = unsafe { info.si_pid() };
        if pid <= 0 { return true; }
        // An exited leader is answered first every time, hiding every child behind it.
        if pid == leader { return reap_behind(leader); }
        // SAFETY: a null status is allowed. `pid` is an exited child that is not the leader.
        if unsafe { libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) } != pid { return true; }
    }
}

/// [`reap_orphans`] once the leader has exited: reap each of the hold's other children that has exited, and say
/// whether any is still alive (`true` too when the children can't be read). Only the hold's own children are read,
/// never the whole process table: this runs every time one of them exits.
#[cfg(target_os = "linux")]
fn reap_behind(leader: i32) -> bool {
    let Some(children) = children_of(std::process::id() as i32) else { return true };
    let mut alive = false;
    for pid in children.into_iter().filter(|&pid| pid != leader) {
        // SAFETY: a null status is allowed. `waitpid` reaps only a child of ours, and this one is not the leader.
        alive |= unsafe { libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) } != pid;
    }
    alive
}

/// The children of `pid`, of every one of its threads, zombies among them; `None` when they can't be read.
#[cfg(target_os = "linux")]
fn children_of(pid: i32) -> Option<Vec<i32>> {
    let mut children = Vec::new();
    for task in std::fs::read_dir(format!("/proc/{pid}/task")).ok()?.flatten() {
        let text = std::fs::read_to_string(task.path().join("children")).ok()?;
        children.extend(text.split_whitespace().filter_map(|child| child.parse::<i32>().ok()));
    }
    Some(children)
}

/// The leader's shell exit status, without reaping it.
fn exit_code(leader: i32) -> Option<i32> {
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    // SAFETY: `info` is a valid siginfo_t; WNOWAIT leaves the child waitable, so its pid stays pinned.
    let got = unsafe { libc::waitid(libc::P_PID, leader as libc::id_t, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) };
    // macOS answers a stopped child here too, though only WEXITED was asked for: a stop is not an exit.
    if got != 0 || info.si_signo != libc::SIGCHLD { return None; }
    // SAFETY: a successful waitid for this child initialized si_status.
    match info.si_code {
        libc::CLD_EXITED => Some(unsafe { info.si_status() }),
        libc::CLD_KILLED | libc::CLD_DUMPED => Some(128 + unsafe { info.si_status() }),
        _ => None,
    }
}

fn group_stopped(held: &Held) -> bool {
    let leader = held.leader.0;
    rows().is_some_and(|rows| rows.iter().filter(|row| row.pgid == leader).all(|row| row.stopped))
}

/// How many looks `stop` gives one SIGSTOP to take hold before it lets the group go and stops it again.
const LOOKS_PER_STOP: u32 = 5;

/// Stop the group and wait until the kernel has stopped every member: a stop only requests it.
///
/// Waiting alone is not enough. A shell starting a command may `vfork`, and a stop can land on the child before it
/// execs. The parent then waits in the kernel (Linux state `D`) for a child that is stopped, so it never stops
/// itself and the group never settles (ov-1504). Only continuing the group lets the child exec, so continue it and
/// stop it again, at another instant.
fn stop(held: &Held) -> bool {
    settle(STILL_LOOKS, |signal| { signal_group(held, signal); }, || group_stopped(held), || std::thread::sleep(Duration::from_millis(10)))
}

/// How many looks in a row must find the whole group stopped, each after a stop of its own.
///
/// Linux says a process is stopped once it has stopped, and a fork with a stop pending starts again after it, so one
/// look is enough. macOS says so before it suspends the process, and lets a system call already in the kernel finish
/// (ov-2085). A fork then adds a child the stop never reached, and an exec puts a new, running process in place of
/// the one that took the stop. One look answered `stopped` with that process still to come.
const STILL_LOOKS: u32 = if cfg!(target_os = "macos") { 3 } else { 1 };

/// [`stop`], on whatever `signal` reaches and `stopped` looks at; `pause` waits between looks.
fn settle(still_looks: u32, mut signal: impl FnMut(i32), mut stopped: impl FnMut() -> bool, pause: impl Fn()) -> bool {
    let mut still = 0;
    for look in 1..=100 {
        signal(libc::SIGSTOP);
        still = if stopped() { still + 1 } else { 0 };
        if still == still_looks { return true; }
        pause();
        // Never after the last look: an `unsettled` answer leaves the group as stopped as it got.
        if still == 0 && look % LOOKS_PER_STOP == 0 && look < 100 {
            signal(libc::SIGCONT);
            pause();
        }
    }
    false
}

/// What `end` proved.
enum Ended {
    /// The group is empty and nothing descended from the hold is alive; the leader is reaped. The agent's exit status,
    /// as a shell reports it.
    Settled(i32),
    /// The group is empty, but a descendant that left it was still alive `wait` later. The leader stays unreaped.
    Unsettled,
}

/// End the group, then wait for everything descended from the hold: SIGTERM, a grace for the agent to end its own
/// work, then SIGKILL until two looks in a row find no member of the group and no descendant that the hold must wait
/// for. A descendant that left the group is stopped in its turn ([`leftovers`]), up to `wait` once the group is empty;
/// if it is still alive then the answer is `Unsettled`, and a later `end` goes on with it. A group that `SIGKILL` can't
/// end (a process stuck in the kernel) is given up on after [`leftovers::GIVE_UP`].
fn end(held: &mut Held, socket: &Path, wait: Duration) -> Ended {
    // A stopped process can neither exit on its own nor handle the agent's `SIGTERM`.
    strays::resume(held);
    if let Some(code) = held.reaped { return Ended::Settled(code); }
    let leader = held.leader.0;
    signal_group(held, libc::SIGCONT);
    signal_group(held, libc::SIGTERM);
    let started = Instant::now();
    let mut emptied: Option<Instant> = None;
    let mut fixtures: Option<Instant> = None;
    let mut fixture_look: Option<Instant> = None;
    let mut clear = 0;
    while clear < 2 {
        let look = held.lineage.look(leader);
        if started.elapsed() >= GRACE {
            if !held.reported_kill && let Some(look) = &look {
                let members: Vec<_> = look.jobs.iter().take(12).map(|p| Leftover {
                    pid: p.pid, command: command_line(p), started: None,
                }).collect();
                if !members.is_empty() && let Ok(bytes) = serde_json::to_vec(&members) {
                    if let Err(error) = std::fs::write(socket.with_extension("cleanup"), bytes) {
                        eprintln!("{FLAG}: cannot record the group cleanup: {error}");
                    }
                    held.reported_kill = true;
                }
            }
            signal_group(held, libc::SIGKILL);
        }
        let exited = exit_code(leader).is_some();
        let group_gone = look.as_ref().is_some_and(|l| l.group == 0) && exited;
        match look {
            Some(l) if group_gone && held.leftovers.step(&l, socket) => clear += 1,
            Some(l) if group_gone => {
                clear = 0;
                if fixture_look.is_none_or(|at| at.elapsed() >= FIXTURE_LOOK) {
                    fixture_look = Some(Instant::now());
                    if end_fixtures(&l) { fixtures.get_or_insert_with(Instant::now); }
                }
                let ending_fixtures = fixtures.is_some_and(|at| at.elapsed() < FIXTURE_WAIT);
                if emptied.get_or_insert_with(Instant::now).elapsed() >= wait && !ending_fixtures { return Ended::Unsettled; }
            }
            _ if exited && started.elapsed() >= leftovers::GIVE_UP => {
                eprintln!("{FLAG}: the agent has exited, and something in its group can't be ended; leaving it");
                break;
            }
            _ => clear = 0,
        }
        std::thread::sleep(Duration::from_millis(if started.elapsed() < KEEN { 10 } else { 50 }));
    }
    let mut status = 0;
    // SAFETY: `status` is a valid int. The leader has exited (above), so this returns at once.
    unsafe { libc::waitpid(leader, &mut status, 0); }
    let code = if libc::WIFEXITED(status) { libc::WEXITSTATUS(status) } else { 128 + libc::WTERMSIG(status) };
    held.reaped = Some(code);
    // Linux made us the reaper for orphaned grandchildren. Clear exited
    // fixtures before leaving so they do not become zombies under init.
    #[cfg(target_os = "linux")]
    while unsafe { libc::waitpid(-1, std::ptr::null_mut(), libc::WNOHANG) } > 0 {}
    Ended::Settled(code)
}

/// Everything descended from the hold, in the agent's group or not. Found by looking, so only ever waited for:
/// nothing a look finds is signalled.
///
/// macOS reports the current parent's unique id (`p_puniqueid`). Unique ids are 64-bit and never reused, so a
/// process learned while its parent was alive remains recognised after it is reparented to launchd. Linux has no such id, but there the hold is a child subreaper: an orphaned
/// descendant is reparented to the hold, never to init, so every live descendant has a chain of live parents back to
/// the hold, and each look starts afresh from the hold's pid (a pid is no identity across looks there).
///
/// On macOS a process whose parent exited before the hold ever saw it alive has a parent id the hold never learned,
/// so lineage alone would miss it. There `responsible` covers it: a live process that names the hold as responsible
/// for it (see `responsibility`) is the agent's, whatever the hold saw of its parents. Lineage still counts what
/// disclaimed responsibility, if the hold saw its parent.
struct Lineage { me: u64, known: HashSet<u64>, blind: bool }

/// A live process: its pid, group, identity and its parent's identity (unique ids on macOS, pids on Linux), and
/// whether it names the hold as responsible for it (macOS; always false on Linux).
struct Row { pid: i32, pgid: i32, id: u64, parent: u64, responsible: bool, stopped: bool, command: [u8; 16] }

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct Leftover {
    pub(crate) pid: i32,
    pub(crate) command: String,
    /// When it started ([`crate::process_reads::owner_start_micros`]), if a hold recorded it.
    #[serde(default)]
    pub(crate) started: Option<i64>,
}

#[derive(serde::Serialize, serde::Deserialize)]
pub(crate) enum HoldStatus {
    Running,
    Exited {
        code: i32,
        natural: bool,
        #[serde(default)]
        group_empty: bool,
        leftovers: Vec<Leftover>,
        /// The pids in `leftovers` that are meant to go on running ([`leftovers`]). A hold from before ov-2083 names none.
        #[serde(default)]
        kept: Vec<i32>,
    },
}

fn process_list(processes: &[Leftover]) -> String {
    processes.iter().map(|p| format!("{} (PID {})", p.command, p.pid)).collect::<Vec<_>>().join(", ")
}

pub(crate) fn leftover_reason(leftovers: &[Leftover]) -> Option<String> {
    (!leftovers.is_empty()).then(|| format!("Waiting for processes left by the agent to exit: {}.{}",
        process_list(leftovers), stops(leftovers)))
}

/// The command that stops the Lima instance `name` kept in `home`.
pub(crate) fn lima_stop(home: &str, name: &str) -> String {
    format!("LIMA_HOME='{}' limactl stop --force {name}", home.replace('\'', "'\\''"))
}

/// How to stop `leftovers` (ov-1608): each VM by its own command (ov-1604), the rest by `kill`. The hold
/// stops what it can soon after the agent exits (ov-1816); this is for what it spares, and for a hold that is gone.
fn stops(leftovers: &[Leftover]) -> String {
    let (mut vms, mut pids) = (Vec::new(), Vec::new());
    for left in leftovers {
        match vm_stop(left.pid) {
            Some(vm) => vms.push(vm),
            None => pids.push(left.pid.to_string()),
        }
    }
    let mut said = String::new();
    if !vms.is_empty() { said.push_str(&format!(" To stop the VM, run: {}", vms.join(" ; "))); }
    if !pids.is_empty() {
        let whom = if !vms.is_empty() { "the rest" } else if pids.len() == 1 { "it" } else { "them" };
        said.push_str(&format!(" To stop {whom}, run: kill {}", pids.join(" ")));
    }
    said
}

/// How to stop the VM whose host agent is `pid`, if it is one. Lima's host agent, Colima's too, names its instance
/// by its pid file: `<home>/<name>/ha.pid`.
fn vm_stop(pid: i32) -> Option<String> {
    let (_, args) = crate::process_reads::command_of(pid)?;
    let (_, flags) = args.split_once(" hostagent ")?;
    let (_, rest) = flags.split_once("--pidfile ")?;
    let (home, name) = rest.split_once("/ha.pid")?.0.rsplit_once('/')?;
    (home.starts_with('/') && !name.is_empty() && !name.contains(char::is_whitespace)).then(|| lima_stop(home, name))
}

pub(crate) fn cleanup_reason(socket: &Path) -> Option<String> {
    let bytes = std::fs::read(socket.with_extension("cleanup")).ok()?;
    let killed: Vec<Leftover> = serde_json::from_slice(&bytes).ok()?;
    (!killed.is_empty()).then(|| format!("The engine ended builder processes still running after SIGTERM: {}.", process_list(&killed)))
}

/// What the hold stopped, and what it left, outside its agent's group (ov-1816).
pub(crate) fn leftovers_outcome(socket: &Path) -> Outcome { leftovers::outcome(socket) }

/// What to say of a build released while `leftovers` still run, of which its hold keeps the pids in `kept`.
pub(crate) fn released_outcome(leftovers: &[Leftover], kept: &[i32]) -> Outcome { leftovers::released(leftovers, kept) }

/// What is still running once the engine is done with a build, and how to stop it.
fn detached(leftovers: &[Leftover]) -> CleanupLeft {
    let processes: Vec<_> = leftovers.iter().map(left_process).collect();
    let shown: Vec<_> = processes.iter().take(12).map(|p| Leftover { pid: p.pid, command: p.command.clone(), started: p.started }).collect();
    // A hold's record can be read long after it was written. What ended since needs no command, and its number may be
    // another process's now.
    let there: Vec<_> = leftovers.iter().zip(&processes).filter(|(_, p)| seen(p) != Seen::Gone).map(|(left, _)| left.clone()).collect();
    let text = format!("These processes were still running outside the builder's group when the engine released the build: {}.{}",
        process_list(&shown), stops(&there));
    CleanupLeft { text, processes }
}

/// `left` as it is recorded. Its command line is read again only while its number is still its own.
fn left_process(left: &Leftover) -> LeftProcess {
    let now = crate::process_reads::owner_start_micros(left.pid);
    let same = left.started.is_none() || left.started == now;
    LeftProcess {
        pid: left.pid, command: if same { command_line(left) } else { left.command.clone() }, started: left.started.or(now),
    }
}

/// What a look for a recorded process found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Seen {
    Running,
    /// It has ended, whether or not another process has its number now.
    Gone,
    /// The host didn't answer in time, so this look says nothing.
    Unread,
}

/// Look for a process the engine left running.
pub(crate) fn seen(left: &LeftProcess) -> Seen {
    #[cfg(test)]
    if UNREAD.lock().unwrap().contains(&left.pid) { return Seen::Unread; }
    let pid = left.pid;
    if pid <= 0 { return Seen::Gone; }
    let there = crate::process_reads::probe_pid(pid);
    if there.is_err_and(|error| error.raw_os_error() == Some(libc::ESRCH)) { return Seen::Gone; }
    judge(left, crate::process_reads::owner_start_micros(pid),
        || crate::process_reads::ARGUMENTS.read(move || crate::process_reads::read_command_of(pid)))
}

/// Pids whose reads never answer, for tests.
#[cfg(test)]
pub(crate) static UNREAD: std::sync::Mutex<Vec<i32>> = std::sync::Mutex::new(Vec::new());

/// Whether the process that has `left`'s number is `left`, by when it started (`None`: not read) and its program and
/// command line (`None`: not read in time; `Some(None)`: it can't be read). A process that can't be shown to be `left`
/// never counts as it.
fn judge(left: &LeftProcess, started: Option<i64>, command: impl FnOnce() -> Option<Option<(String, String)>>) -> Seen {
    if left.started.is_some() && left.started == started { return Seen::Running; }
    let other_start = left.started.is_some() && started.is_some();
    match command() {
        // Linux counts a start from the boot time, which moves when the clock is set, so the same command line at the
        // same number is still `left`.
        Some(Some((_, args))) if !left.command.is_empty() && command_line_of(&args) == left.command => Seen::Running,
        _ if other_start => Seen::Gone,
        // The name alone was recorded when its command line couldn't be read.
        Some(Some((program, _))) if Path::new(&program).file_name().is_some_and(|name| name == left.command.as_str()) => Seen::Running,
        // Its start is known, but this look couldn't read the one to compare.
        _ if left.started.is_some() => Seen::Unread,
        Some(_) => Seen::Gone,
        None => Seen::Unread,
    }
}

/// End the strays in `look` that are test fixtures the agent's tests leaked (ov-1583): a tmux server or scratch daemon
/// a test started and never ended, which left the group (tmux daemonizes) and names its test's scratch root in the
/// temp folder (`names_fixture`). It is the run's, found by the hold's own lineage, and nothing else will end it: a
/// cancel used to sit in Uncertain on one until someone killed it by hand. Whether any was signalled.
fn end_fixtures(look: &Look) -> bool {
    let temps = temp_folders();
    let mut ended = false;
    for &(pid, id) in &look.stray_ids {
        let Some((_, args)) = crate::process_reads::command_of(pid) else { continue };
        if names_fixture(&args, &temps) { ended |= signal_fixture(pid, id, &temps); }
    }
    ended
}

/// Kill the fixture `pid`, which a look found with identity `id`, if it still is that process. macOS: its 64-bit
/// unique id, never reused, read again just before the signal. Linux: a pidfd pins the process, its command line is
/// read again once it is pinned, and the signal goes to the descriptor, not the number.
#[cfg(target_os = "macos")]
fn signal_fixture(pid: i32, id: u64, _temps: &[String]) -> bool {
    if pid <= 1 || unique_ids(pid).map(|ids| ids.id) != Some(id) { return false; }
    // SAFETY: `kill` takes no pointers; `pid` was this fixture an instant ago, by its unique id.
    unsafe { libc::kill(pid, libc::SIGKILL) == 0 }
}
#[cfg(target_os = "linux")]
fn signal_fixture(pid: i32, _id: u64, temps: &[String]) -> bool {
    if pid <= 1 { return false; }
    // SAFETY: integer arguments only.
    let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) } as i32;
    if fd < 0 { return false; }
    let fixture = crate::process_reads::read_command_of(pid).is_some_and(|(_, args)| names_fixture(&args, temps));
    // SAFETY: `fd` is the pidfd just opened; a null siginfo is allowed.
    let sent = fixture && unsafe { libc::syscall(libc::SYS_pidfd_send_signal, fd, libc::SIGKILL,
        std::ptr::null::<libc::siginfo_t>(), 0) } == 0;
    // SAFETY: `fd` is ours, closed once.
    unsafe { libc::close(fd); }
    sent
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn signal_fixture(_pid: i32, _id: u64, _temps: &[String]) -> bool { false }

/// The temp folder, as the agent's tests see it and as the kernel resolves it (`/var` is `/private/var` on macOS).
fn temp_folders() -> Vec<String> {
    let temp = std::env::temp_dir();
    let mut folders = vec![temp.to_string_lossy().trim_end_matches('/').to_owned()];
    if let Ok(real) = temp.canonicalize() { folders.push(real.to_string_lossy().trim_end_matches('/').to_owned()); }
    folders.retain(|folder| !folder.is_empty());
    folders
}

/// Whether the command line `args` names a test scratch root in one of `temps`: `<temp>/fc-t<pid>-<hex>`, the root
/// `farcooler_core::scratch` gives each test process, where a test's tmux server keeps its config and a scratch
/// daemon its home (ov-1583).
fn names_fixture(args: &str, temps: &[String]) -> bool {
    temps.iter().filter(|temp| !temp.is_empty()).any(|temp| args.match_indices(temp.as_str()).any(|(at, _)| {
        let starts_a_path = args[..at].chars().next_back().is_none_or(|c| c.is_whitespace() || c == '=');
        let Some(rest) = args[at + temp.len()..].strip_prefix('/') else { return false };
        let Some(rest) = rest.trim_start_matches('/').strip_prefix("fc-t") else { return false };
        let digits = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        let Some(rest) = rest[digits..].strip_prefix('-') else { return false };
        let hex = rest.find(|c: char| !c.is_ascii_hexdigit()).unwrap_or(rest.len());
        starts_a_path && digits > 0 && hex > 0 && rest[hex..].chars().next().is_none_or(|c| c == '/' || c.is_whitespace())
    }))
}

/// Full commands distinguish, for example, one Python test script from another.
fn command_line(process: &Leftover) -> String {
    crate::process_reads::command_of(process.pid)
        .map(|(_, args)| command_line_of(&args))
        .filter(|command| !command.is_empty()).unwrap_or_else(|| process.command.clone())
}

/// A command line as a ticket shows it.
fn command_line_of(args: &str) -> String { args.trim().chars().filter(|c| !c.is_control()).take(240).collect() }

pub(crate) async fn status(socket: &Path) -> Option<HoldStatus> {
    match ask(socket, "status", Duration::from_millis(500)).await {
        Answer::Said(line) => serde_json::from_str(&line).ok(),
        Answer::Gone => recorded_exit(socket).map(|code| HoldStatus::Exited {
            code, natural: true, group_empty: true, leftovers: Vec::new(), kept: Vec::new(),
        }),
        Answer::Silent => None,
    }
}

fn recorded_exit(socket: &Path) -> Option<i32> {
    let code = std::fs::read_to_string(socket.with_extension("exit")).ok()?.parse().ok()?;
    (0..=255).contains(&code).then_some(code)
}

pub(crate) fn settled_exit(socket: &Path) -> Option<i32> {
    if socket.try_exists().ok()? { return None; }
    recorded_exit(socket)
}

/// What one look found alive: members of the agent's group (the leader among them), and descendants outside it, with
/// each one's pid and identity (`Row::id`) in `stray_ids`.
struct Look { group: usize, jobs: Vec<Leftover>, strays: Vec<Leftover>, stray_ids: Vec<(i32, u64)>,
    /// Each stray's identity and its parent's.
    stray_parents: Vec<(u64, u64)>,
    /// The strays that are not stopped, as (pid, identity, name).
    running: Vec<(i32, u64, String)> }

impl Lineage {
    const LEARNS: bool = cfg!(target_os = "macos");

    /// `None` when the hold can't learn its own identity: it could then follow nothing.
    fn new() -> Option<Self> {
        let me = own_id()?;
        // Only macOS learns, so only there is there anything to be blind to.
        let blind = Self::LEARNS && cfg!(debug_assertions) && std::env::var_os(BLIND).is_some();
        Some(Self { me, known: HashSet::from([me]), blind })
    }

    /// Look once, or `None` when the table can't be read whole. A look that misses a process can only see less of
    /// the lineage, never someone else's process as ours: an identity is learned only from its parent's.
    fn look(&mut self, leader: i32) -> Option<Look> { self.look_at(rows()?, leader) }

    /// A cheaper look, for keeping the record while nothing is asked of the hold. Linux reads the hold's descendants
    /// only ([`descendant_rows`]): every live one has a chain of live parents back to the hold, so that is what a
    /// look would find, save what forks or exits meanwhile. macOS must read every process to learn its lineage.
    fn glance(&mut self, leader: i32) -> Option<Look> {
        #[cfg(target_os = "linux")]
        return self.look_at(descendant_rows()?, leader);
        #[cfg(not(target_os = "linux"))]
        self.look(leader)
    }

    fn look_at(&mut self, rows: Vec<Row>, leader: i32) -> Option<Look> {
        if !Self::LEARNS { self.known = HashSet::from([self.me]); }
        while !self.blind {
            let before = self.known.len();
            for row in &rows { if self.known.contains(&row.parent) { self.known.insert(row.id); } }
            if self.known.len() == before { break; }
        }
        let me = std::process::id() as i32;
        let mut look = Look { group: 0, jobs: Vec::new(), strays: Vec::new(), stray_ids: Vec::new(), stray_parents: Vec::new(), running: Vec::new() };
        for row in rows.into_iter().filter(|row| row.pid != me) {
            if row.pgid == leader {
                look.group += 1;
                if row.pid != leader {
                    look.jobs.push(Leftover { pid: row.pid, command: display_command(&row.command), started: None });
                }
            }
            else if row.responsible || self.known.contains(&row.id) {
                // Remember matches from responsibility as well: descendants can be reparented.
                self.known.insert(row.id);
                look.strays.push(Leftover { pid: row.pid, command: display_command(&row.command), started: None });
                look.stray_ids.push((row.pid, row.id));
                look.stray_parents.push((row.id, row.parent));
                if !row.stopped { look.running.push((row.pid, row.id, display_command(&row.command))); }
            }
        }
        look.jobs.sort_unstable_by_key(|p| p.pid);
        look.strays.sort_unstable_by_key(|p| p.pid);
        Some(look)
    }
}

/// `struct proc_uniqidentifierinfo` and its flavor (`<sys/proc_info.h>`, private headers; not in `libc`).
#[cfg(target_os = "macos")]
#[repr(C)]
struct UniqueIds { uuid: [u8; 16], id: u64, parent: u64, version: i32, original_parent_version: i32, reserved: [u64; 2] }
#[cfg(target_os = "macos")]
const PROC_PIDUNIQIDENTIFIERINFO: i32 = 17;

#[cfg(target_os = "macos")]
fn unique_ids(pid: i32) -> Option<UniqueIds> {
    let mut ids: UniqueIds = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<UniqueIds>() as i32;
    // SAFETY: `ids` is `size` bytes, and the kernel writes at most that.
    let got = unsafe { libc::proc_pidinfo(pid, PROC_PIDUNIQIDENTIFIERINFO, 0, (&raw mut ids).cast(), size) };
    (got == size).then_some(ids)
}

#[cfg(target_os = "macos")]
fn own_id() -> Option<u64> { unique_ids(std::process::id() as i32).map(|ids| ids.id).filter(|&id| id != 0) }
#[cfg(not(target_os = "macos"))]
fn own_id() -> Option<u64> { Some(u64::from(std::process::id())) }

/// Every live (not zombie) process, or `None` unless the read found the hold itself.
#[cfg(target_os = "macos")]
fn rows() -> Option<Vec<Row>> {
    let mut pids = vec![0i32; 4096];
    let count = loop {
        let bytes = (pids.len() * std::mem::size_of::<i32>()) as i32;
        // SAFETY: `pids` holds `bytes` bytes.
        let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
        if count <= 0 { return None; }
        if (count as usize) < pids.len() { break count as usize; }
        pids.resize(pids.len() * 2, 0);
    };
    let me = std::process::id() as i32;
    let mut complete = false;
    let mut rows = Vec::with_capacity(count);
    for &pid in pids[..count].iter().filter(|&&pid| pid > 0) {
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of_val(&info) as i32;
        // SAFETY: `info` is `size` bytes.
        if unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size) } != size { continue; }
        if info.pbi_status == libc::SZOMB { continue; }
        let Some(ids) = unique_ids(pid) else { continue };
        complete |= pid == me;
        let responsible = pid != me && responsibility::of(pid) == Some(me);
        let command = info.pbi_comm.map(|byte| byte as u8);
        rows.push(Row { pid, pgid: info.pbi_pgid as i32, id: ids.id, parent: ids.parent, responsible,
            stopped: info.pbi_status == libc::SSTOP, command });
    }
    complete.then_some(rows)
}
#[cfg(not(target_os = "macos"))]
fn rows() -> Option<Vec<Row>> {
    let me = std::process::id() as i32;
    let mut complete = false;
    let mut rows = Vec::new();
    for entry in std::fs::read_dir("/proc").ok()?.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|name| name.parse::<i32>().ok()) else { continue };
        let Some(row) = row_of(pid) else { continue };
        complete |= pid == me;
        rows.push(row);
    }
    complete.then_some(rows)
}

/// `pid`'s row, or `None` when it is gone or a zombie.
#[cfg(not(target_os = "macos"))]
fn row_of(pid: i32) -> Option<Row> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let (name, rest) = stat.rsplit_once(')')?;
    let bytes = name.split_once('(').map_or("", |(_, name)| name).as_bytes();
    let mut command = [0; 16];
    let len = bytes.len().min(command.len());
    command[..len].copy_from_slice(&bytes[..len]);
    let mut fields = rest.split_whitespace();
    let (Some(state), Some(Ok(ppid)), Some(Ok(pgid))) =
        (fields.next(), fields.next().map(str::parse::<u32>), fields.next().map(str::parse::<i32>)) else { return None };
    if matches!(state, "Z" | "X" | "x") { return None; }
    Some(Row { pid, pgid, id: u64::from(pid as u32), parent: u64::from(ppid), responsible: false, stopped: matches!(state, "T" | "t"), command })
}

/// The hold's live descendants alone, followed down from the hold through each process's children (Linux), or
/// `None` unless the hold's own children could be read. It reads a few files per descendant, where [`rows`] reads
/// one per process on the machine: thousands on a busy builder, which made each idle hold cost a tenth of a core
/// (ov-1770). The kernel builds a children list without a lock, so a process forking or exiting meanwhile can be
/// missed; a glance only keeps the record, which a miss leaves as it was. `end` and `status` still read every row.
#[cfg(target_os = "linux")]
fn descendant_rows() -> Option<Vec<Row>> {
    let me = std::process::id() as i32;
    let mut rows = Vec::new();
    let mut seen = HashSet::from([me]);
    let mut queue = children_of(me)?;
    while let Some(pid) = queue.pop() {
        if !seen.insert(pid) { continue; }
        let Some(row) = row_of(pid) else { continue };
        rows.push(row);
        queue.extend(children_of(pid).unwrap_or_default());
    }
    Some(rows)
}

fn display_command(bytes: &[u8]) -> String {
    let len = bytes.iter().position(|&byte| byte == 0).unwrap_or(bytes.len());
    let name: String = String::from_utf8_lossy(&bytes[..len]).chars().filter(|c| !c.is_control()).collect();
    if name.is_empty() { "unknown command".into() } else { name }
}

/// What a hold said.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Answer {
    /// Its one-word reply.
    Said(String),
    /// Its socket is gone: the hold ended its group and exited (or never started, which the caller rules out).
    Gone,
    /// Its socket exists, but no complete answer arrived before the caller stopped waiting.
    Silent,
}

/// The pinned group ID is used to observe heavy-queue membership. Only the hold signals the group.
pub(crate) fn group(socket: &Path) -> std::io::Result<Option<i32>> {
    match ask_blocking(socket, "group", Duration::from_millis(100)) {
        Answer::Gone => Ok(None),
        Answer::Said(word) if word == "ended" => Ok(None),
        Answer::Said(word) => word.parse::<i32>().ok().filter(|&pid| pid > 1).map(Some)
            .ok_or_else(|| std::io::Error::other("invalid native hold group")),
        Answer::Silent => Err(std::io::Error::other("native hold did not report its group")),
    }
}

/// Ask the hold at `socket` to do `op`, waiting up to `wait` for its answer. Blocking; see [`ask`].
pub(crate) fn ask_blocking(socket: &Path, op: &str, wait: Duration) -> Answer {
    let gone = || if socket.exists() { Answer::Silent } else { Answer::Gone };
    let Ok(mut stream) = UnixStream::connect(socket) else { return gone() };
    let _ = stream.set_read_timeout(Some(wait));
    let _ = stream.set_write_timeout(Some(wait));
    if stream.write_all(format!("{op}\n").as_bytes()).is_err() { return gone(); }
    let mut line = String::new();
    match BufReader::new(&stream).read_line(&mut line) {
        Ok(n) if n > 0 => Answer::Said(line.trim().to_owned()),
        // Ended between our connect and its reply: the socket is removed before it exits.
        _ => gone(),
    }
}

/// Request a manual pause. Timing out or dropping this future closes the socket, so the hold discards or
/// rolls back the unconfirmed stop before taking another request.
pub(crate) async fn pause(socket: &Path, wait: Duration) -> Answer {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let request = async {
        let mut stream = BufReader::new(tokio::net::UnixStream::connect(socket).await?);
        stream.write_all(b"pause\n").await?;
        let mut line = String::new();
        if stream.read_line(&mut line).await? == 0 { return Ok(None); }
        let word = line.trim();
        if word == "stopped" { stream.write_all(&PAUSE_ACK).await?; }
        Ok::<_, std::io::Error>(Some(Answer::Said(word.to_owned())))
    };
    match tokio::time::timeout(wait, request).await {
        Ok(Ok(Some(answer))) => answer,
        _ if !socket.exists() => Answer::Gone,
        _ => Answer::Silent,
    }
}

/// Ask without waiting for the answer: a landing gate pausing builders holds a lock, and the hold acts on a request
/// it has read whether or not anyone stays for the reply.
pub(crate) fn tell(socket: &Path, op: &str) {
    if let Ok(mut stream) = UnixStream::connect(socket) {
        let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
        let _ = stream.write_all(format!("{op}\n").as_bytes());
    }
}

/// [`ask_blocking`] off the async runtime's threads.
pub(crate) async fn ask(socket: &Path, op: &'static str, wait: Duration) -> Answer {
    let socket = socket.to_path_buf();
    tokio::task::spawn_blocking(move || ask_blocking(&socket, op, wait)).await.unwrap_or(Answer::Silent)
}

#[cfg(test)]
#[path = "native_hold_tests.rs"]
mod tests;
