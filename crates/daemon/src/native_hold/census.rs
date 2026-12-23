//! Every hold of this runner's engine, whatever release started it, and how to stop one from outside (ov-1816).
//!
//! A hold is meant to end itself with its agent. This is for the ones that don't: a hold of a release from before that
//! rule, one whose release message was lost, one whose agent still runs though its run was settled. The engine decides
//! which those are, by run (`workflow_runtime::hold_reconcile`); nothing here knows what a run is worth.
//!
//! A hold is recognised by its command line, `<farcoolerd> --native-hold <socket> -- …`, with its socket directly in
//! the engine's own folder. Another channel's runner has another folder, so its holds are never listed.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::{FLAG, Leftover, Look, Row, display_command, leftovers, strays};

/// What one hold is, read from outside it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Found {
    pub(crate) pid: i32,
    /// Named for one launch only, so with the pid it says a process is still this hold.
    pub(crate) socket: PathBuf,
    /// The run and ticket its agent was started for; `None` when its command line names none.
    pub(crate) run: Option<String>,
    pub(crate) item: Option<String>,
    /// The release folder its program is in, or the program's path when it is in none.
    pub(crate) release: String,
}

impl Found {
    /// A hold that has exited has no command line, reaped or not.
    pub(crate) fn running(&self) -> bool { read(self.pid).is_some_and(|now| now == *self) }
}

/// Every live hold with its socket in `engine`, or `None` when the process table can't be read.
///
/// On macOS a hold is two processes with one command line (ov-1835): the pane's process only relays to the real hold,
/// its child, which it started so that the kernel holds that child responsible for the agent (`super::relay`). The
/// relay is not listed. It answers on no socket and is responsible for nothing the agent started, and it exits with
/// the hold. Listed, it was counted twice, and stopping it killed the hold, as its child, before the hold had stopped
/// what its agent left outside the group, which only the hold can find once that has left the hold's lineage.
pub(crate) fn holds(engine: &Path) -> Option<Vec<Found>> {
    let found: Vec<_> = super::rows()?.into_iter()
        .filter_map(|row| Some((row.id, row.parent, read(row.pid)?)))
        .filter(|(_, _, hold)| hold.socket.parent() == Some(engine)).collect();
    let relays: HashSet<u64> = found.iter()
        .filter(|(_, parent, hold)| found.iter().any(|(id, _, other)| id == parent && other.socket == hold.socket))
        .map(|&(_, parent, _)| parent).collect();
    Some(found.into_iter().filter(|(id, _, _)| !relays.contains(id)).map(|(_, _, hold)| hold).collect())
}

fn read(pid: i32) -> Option<Found> {
    let args = arguments(pid)?;
    if args.len() < 5 || args[1] != FLAG || args[3] != "--" { return None; }
    let script = args[4..].join(" ");
    Some(Found { pid, socket: PathBuf::from(&args[2]), run: named(&script, "FARCOOLER_WORKFLOW_RUN="),
        item: named(&script, "FARCOOLER_WORKFLOW_ITEM="), release: release(&args[0]) })
}

/// The value the launch script gives `key`. The environment comes before the brief in it, so the first is the engine's.
fn named(script: &str, key: &str) -> Option<String> {
    let (_, rest) = script.split_once(key)?;
    let value: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_' | '.')).collect();
    (!value.is_empty()).then_some(value)
}

fn release(program: &str) -> String {
    program.split_once("/releases/").and_then(|(_, rest)| rest.split_once('/')).map_or(program, |(name, _)| name).to_owned()
}

#[cfg(target_os = "linux")]
fn arguments(pid: i32) -> Option<Vec<String>> {
    let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    Some(raw.split(|&b| b == 0).map(|a| String::from_utf8_lossy(a).into_owned()).collect())
}
#[cfg(target_os = "macos")]
fn arguments(pid: i32) -> Option<Vec<String>> {
    let buf = crate::process_reads::procargs2(pid)?;
    let (argc, rest) = crate::process_reads::procargs_payload(&buf)?;
    Some(rest.split(|&b| b == 0).take(argc).map(|a| String::from_utf8_lossy(a).into_owned()).collect())
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn arguments(_pid: i32) -> Option<Vec<String>> { None }

/// The processor time `pid` itself has used, in seconds. Linux only.
#[cfg(target_os = "linux")]
pub(crate) fn cpu_seconds(pid: i32) -> Option<f64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // utime and stime are fields 14 and 15; the first after the name is field 3.
    let mut fields = stat.rsplit_once(')')?.1.split_whitespace().skip(11);
    let ticks = fields.next()?.parse::<u64>().ok()? + fields.next()?.parse::<u64>().ok()?;
    // SAFETY: an integer argument only.
    let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    (hz > 0).then(|| ticks as f64 / hz as f64)
}
#[cfg(not(target_os = "linux"))]
pub(crate) fn cpu_seconds(_pid: i32) -> Option<f64> { None }

/// How many of `pid`'s children have exited and not been reaped. Linux only.
#[cfg(target_os = "linux")]
pub(crate) fn zombies(pid: i32) -> Option<usize> {
    Some(super::children_of(pid)?.into_iter().filter(|child| {
        std::fs::read_to_string(format!("/proc/{child}/stat")).ok()
            .and_then(|stat| Some(stat.rsplit_once(')')?.1.trim_start().starts_with('Z'))).unwrap_or(false)
    }).count())
}
#[cfg(not(target_os = "linux"))]
pub(crate) fn zombies(_pid: i32) -> Option<usize> { None }

/// How long a hold may take to end its agent and exit once asked, before what is under it is asked to stop from here.
const ASKED: Duration = Duration::from_millis(1500);
/// How long what ignored `SIGTERM` is given before it is killed, and how long the hold then has to see it gone.
const STEP: Duration = Duration::from_millis(1500);

/// Stop `holds` and what each one still has under it, and say which are gone. Blocking, for up to [`ASKED`] and three
/// [`STEP`]s however many there are. What a hold spares itself ([`leftovers`]) is spared here too.
///
/// Each is first asked to end, which a hold of any release does for its agent's group. The rest is signalled only
/// after proving that it is still below that hold, and the hold last, only if it is still there with nothing left to
/// wait for. Its socket then goes with it, so nothing takes it for a hold that could still answer.
pub(crate) fn stop(holds: &[Found]) -> Vec<bool> {
    for hold in holds { ask_to_end(hold); }
    let left = || holds.iter().filter(|hold| hold.running()).collect::<Vec<_>>();
    let wait = |long: Duration| {
        let until = Instant::now() + long;
        while !left().is_empty() && Instant::now() < until { std::thread::sleep(Duration::from_millis(50)); }
    };
    wait(ASKED);
    for signal in [libc::SIGTERM, libc::SIGKILL] {
        for hold in left() { signal_below(hold, signal); }
        wait(STEP);
    }
    for hold in left() {
        // What forked between the look and its signal gets one more.
        signal_below(hold, libc::SIGKILL);
        if strays::signal_proven(hold.pid, libc::SIGKILL, || hold.running()) {
            for side in [hold.socket.clone(), hold.socket.with_extension("proc")] { let _ = std::fs::remove_file(side); }
        }
    }
    wait(STEP);
    holds.iter().map(|hold| !hold.running()).collect()
}

/// Ask without waiting: an old hold answers only once everything is gone, and serves nobody else meanwhile.
fn ask_to_end(hold: &Found) {
    use std::io::Write;
    let Ok(mut stream) = std::os::unix::net::UnixStream::connect(&hold.socket) else { return };
    // Only the hold that was found: the socket's name could have been taken over since.
    if super::peer(&stream) != Some(hold.pid) { return; }
    let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
    let _ = stream.write_all(b"end\n");
}

fn signal_below(hold: &Found, signal: i32) {
    if !hold.running() { return; }
    let Some(rows) = super::rows() else { return };
    let look = below(rows, hold.pid);
    let spared = leftovers::spared(&look, &hold.socket);
    for &(pid, id) in look.stray_ids.iter().filter(|&&(_, id)| !spared.contains(&id)) {
        // Never this process, which an agent's command can have started.
        if pid == std::process::id() as i32 { continue; }
        strays::signal_proven(pid, signal, || strays::is_below(hold.pid, pid, id));
        if signal == libc::SIGTERM { strays::signal_proven(pid, libc::SIGCONT, || strays::is_below(hold.pid, pid, id)); }
    }
}

/// Everything in `rows` that descends from the process `hold`, its agent's group too, as that hold's strays.
fn below(rows: Vec<Row>, hold: i32) -> Look {
    let mut known: HashSet<u64> = rows.iter().filter(|row| row.pid == hold).map(|row| row.id).collect();
    loop {
        let before = known.len();
        for row in &rows { if known.contains(&row.parent) || answers_to(row.pid, hold) { known.insert(row.id); } }
        if known.len() == before { break; }
    }
    let mut look = Look { group: 0, jobs: Vec::new(), strays: Vec::new(), stray_ids: Vec::new(), stray_parents: Vec::new(), running: Vec::new() };
    for row in rows.into_iter().filter(|row| row.pid != hold && known.contains(&row.id)) {
        look.strays.push(Leftover { pid: row.pid, command: display_command(&row.command), started: None });
        look.stray_ids.push((row.pid, row.id));
        look.stray_parents.push((row.id, row.parent));
    }
    look
}

/// macOS: whether `pid` names `hold` as responsible for it, which an orphan still does when its parents are gone.
#[cfg(target_os = "macos")]
fn answers_to(pid: i32, hold: i32) -> bool { pid != hold && super::responsibility::of(pid) == Some(hold) }
#[cfg(not(target_os = "macos"))]
fn answers_to(_pid: i32, _hold: i32) -> bool { false }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_holds_command_line_names_its_run_ticket_and_release() {
        let script = "exec env -i 'FARCOOLER_WORKFLOW_ITEM=ov-1782' 'FARCOOLER_WORKFLOW_RUN=wf1:0a1b' claude 'set FARCOOLER_WORKFLOW_RUN=wf1:ffff'";
        assert_eq!(named(script, "FARCOOLER_WORKFLOW_RUN=").as_deref(), Some("wf1:0a1b"));
        assert_eq!(named(script, "FARCOOLER_WORKFLOW_ITEM=").as_deref(), Some("ov-1782"));
        assert_eq!(named("claude", "FARCOOLER_WORKFLOW_RUN="), None);
        assert_eq!(release("/home/me/.local/share/farcoolercanary/releases/6897-9ea71e4f5/farcoolerd"), "6897-9ea71e4f5");
        assert_eq!(release("/build/farcoolerd"), "/build/farcoolerd");
    }
}
