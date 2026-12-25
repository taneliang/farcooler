//! What an agent left outside its group ends with the agent (ov-1816).
//!
//! A hold used to wait for these, however long they ran, and only named them: tmux servers, sshds and scratch daemons
//! that an agent's tests leaked kept holds alive for days after their tickets landed, each with its agent unreaped.
//! Nobody is coming back for them. Once the agent has exited and its group is empty, the session is over, so the hold
//! gives them a moment to finish, asks them to stop, kills what is left, and exits either way within [`GIVE_UP`].
//!
//! Every signal goes through [`super::strays::signal_stray`], which proves first that the number is still a process
//! descended from this hold. What is spared, and everything below it:
//! - the runner, when an agent's command started it ([`runner`]). The runner's own children can't be told from the
//!   agent's then, and other agents' sessions are among them, so nothing is stopped;
//! - a tmux server configured by the runner, for the same reason once that runner has gone;
//! - a VM (ov-1604): killing one can damage its disk, and the engine stops the ones in the step's own homes itself;
//! - a compile cache's server, which other builds use, unless it was started in a step's view, where only that step does.
//!
//! The hold exits without waiting for what it spares. What it stopped, what it left and what it kept on purpose is
//! written beside its socket, so the runner can put it on the ticket ([`outcome`]). Only what it left asks for anyone:
//! the runner, its tmux servers and a compile cache are meant to go on running (ov-2083).

use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, Instant};

use farcooler_store::process_cleanups::CleanupLeft;

use super::{Leftover, Look, command_line, process_list, strays};

/// How long what is left may take to finish by itself: a push, a hook's last write.
const GRACE: Duration = Duration::from_secs(2);
/// When what ignored `SIGTERM` is killed.
const KILL: Duration = Duration::from_secs(4);
/// When the hold stops waiting even for what `SIGKILL` didn't end (a process stuck in the kernel). With the group's
/// own grace before it, a hold is gone within 10 seconds of its agent.
pub(super) const GIVE_UP: Duration = Duration::from_secs(8);

/// How far a hold has come with what its agent left.
#[derive(Default)]
pub(super) struct Stopping {
    /// When the group was first found empty, with the agent gone.
    since: Option<Instant>,
    /// The runner said it wants nothing that is left, so there is nothing to wait for.
    released: bool,
    asked: HashSet<(i32, u64)>,
    record: Record,
}

/// What a hold did with its agent's leftovers, in `<socket>.leftovers`.
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Record {
    stopped: Vec<Leftover>,
    left: Vec<Leftover>,
    /// Running on purpose, for the runner or for other builds. A hold from before ov-2083 has these in `left`.
    #[serde(default)]
    kept: Vec<Leftover>,
}

impl Stopping {
    pub(super) fn release(&mut self) { self.released = true; }

    /// Act on what `look` found outside an empty group. Whether nothing is left that the hold must wait for.
    pub(super) fn step(&mut self, look: &Look, socket: &Path) -> bool {
        if cfg!(debug_assertions) && std::env::var_os(super::WAITS).is_some() { return look.strays.is_empty(); }
        let spent = self.since.get_or_insert_with(Instant::now).elapsed();
        // A released hold starts at the end of its grace.
        let spent = if self.released { spent + GRACE } else { spent };
        if look.strays.is_empty() { return true; }
        let spared = spared(look, socket);
        let due: Vec<_> = look.stray_ids.iter().copied().filter(|&(_, id)| !spared.contains(&id)).collect();
        let named = |ids: &[(i32, u64)]| -> Vec<Leftover> {
            look.strays.iter().filter(|s| ids.iter().any(|&(pid, _)| pid == s.pid))
                .map(|s| Leftover { pid: s.pid, command: command_line(s), started: crate::process_reads::owner_start_micros(s.pid) }).collect()
        };
        let over = due.is_empty() || spent >= GIVE_UP;
        if over {
            let kept = kept(look, socket);
            let (kept, left): (Vec<_>, Vec<_>) = look.stray_ids.iter().copied().partition(|(_, id)| kept.contains(id));
            self.record.left = named(&left[..left.len().min(12)]);
            self.record.kept = named(&kept[..kept.len().min(12)]);
            self.record.stopped.retain(|s| look.strays.iter().all(|left| left.pid != s.pid));
            self.write(socket);
            return true;
        }
        if spent < GRACE { return false; }
        let fresh: Vec<_> = due.iter().copied().filter(|stray| !self.asked.contains(stray)).collect();
        if !fresh.is_empty() && self.record.stopped.len() < 12 {
            // Named before the signal: a command line goes with its process.
            self.record.stopped.extend(named(&fresh).into_iter().take(12 - self.record.stopped.len()));
            self.write(socket);
        }
        for (pid, id) in fresh {
            strays::signal_stray(pid, id, libc::SIGTERM);
            // One that is stopped takes the signal only when it runs again.
            strays::signal_stray(pid, id, libc::SIGCONT);
            self.asked.insert((pid, id));
        }
        if spent >= KILL { for (pid, id) in due { strays::signal_stray(pid, id, libc::SIGKILL); } }
        false
    }

    fn write(&self, socket: &Path) {
        let written = serde_json::to_vec(&self.record).map_err(std::io::Error::other)
            .and_then(|bytes| std::fs::write(socket.with_extension("leftovers"), bytes));
        if let Err(error) = written { eprintln!("{}: cannot record what the agent left running: {error}", super::FLAG); }
    }
}

/// The strays the hold must not stop, by identity, with everything below them.
pub(super) fn spared(look: &Look, socket: &Path) -> HashSet<u64> {
    let all = || look.stray_ids.iter().map(|&(_, id)| id).collect();
    if look.strays.iter().any(|s| s.command.starts_with("farcoolerd"))
        && runner(socket).is_some_and(|runner| look.stray_ids.iter().any(|&(pid, _)| pid == runner)) {
        return all();
    }
    with_children(look, |s| ours(s, socket) || super::vm_stop(s.pid).is_some())
}

/// The strays that are meant to go on running, by identity: the runner, what it configured and a compile cache, with
/// everything below them.
fn kept(look: &Look, socket: &Path) -> HashSet<u64> {
    let runner = look.strays.iter().any(|s| s.command.starts_with("farcoolerd")).then(|| runner(socket)).flatten();
    with_children(look, |s| Some(s.pid) == runner || ours(s, socket))
}

/// [`kept`], by pid.
pub(super) fn kept_pids(look: &Look, socket: &Path) -> Vec<i32> {
    let kept = kept(look, socket);
    look.stray_ids.iter().filter(|(_, id)| kept.contains(id)).map(|&(pid, _)| pid).collect()
}

/// The strays `of` picks, by identity, with everything below them.
fn with_children(look: &Look, of: impl Fn(&Leftover) -> bool) -> HashSet<u64> {
    let mut found: HashSet<u64> = look.strays.iter().filter(|s| of(s))
        .filter_map(|s| look.stray_ids.iter().find(|&&(pid, _)| pid == s.pid).map(|&(_, id)| id)).collect();
    while !found.is_empty() {
        let before = found.len();
        for &(id, parent) in &look.stray_parents { if found.contains(&parent) { found.insert(id); } }
        if found.len() == before { break; }
    }
    found
}

/// Whether other builds or the runner use it.
fn ours(stray: &Leftover, socket: &Path) -> bool {
    if strays::shared(stray.pid, &stray.command) { return true; }
    stray.command.starts_with("tmux")
        && crate::process_reads::command_of(stray.pid).is_some_and(|(_, args)| configured_by_runner(&args, socket))
}

/// Whether a tmux server's command line names a config the runner keeps: in its own folder, or in the engine's, where
/// the hold's socket is.
pub(super) fn configured_by_runner(args: &str, socket: &Path) -> bool {
    let Some(engine) = socket.parent() else { return false };
    [Some(engine), engine.parent()].into_iter().flatten().any(|folder| {
        let config = folder.join("tmux.conf");
        let config = config.to_string_lossy();
        args.split_once(" -f ").is_some_and(|(_, rest)| rest.strip_prefix(&*config).is_some_and(|rest| rest.is_empty() || rest.starts_with(' ')))
    })
}

/// The pid of the runner this hold belongs to, by the socket it listens on, two folders up from the hold's.
pub(super) fn runner(socket: &Path) -> Option<i32> {
    let socket = socket.parent()?.parent()?.join("farcoolerd.sock");
    super::peer(&std::os::unix::net::UnixStream::connect(socket).ok()?)
}

/// What a hold did with what its agent left.
#[derive(Default)]
pub(crate) struct Outcome {
    /// What it stopped and what it kept on purpose, as sentences for the ticket. Nobody has to do anything about it.
    pub(crate) done: Vec<String>,
    /// What it could not stop.
    pub(crate) left: Option<CleanupLeft>,
    /// Whether it says what is still running, which a hold records last.
    pub(crate) finished: bool,
}

/// What the hold at `socket` did when its agent was gone.
pub(super) fn outcome(socket: &Path) -> Outcome {
    let record: Record = std::fs::read(socket.with_extension("leftovers")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    say(&record)
}

/// What to say of `leftovers` when the build is released before its hold is done with them.
pub(super) fn released(leftovers: &[Leftover], kept: &[i32]) -> Outcome {
    let (kept, left) = leftovers.iter().map(|p| Leftover { pid: p.pid, command: command_line(p), started: p.started }).partition(|p| kept.contains(&p.pid));
    say(&Record { stopped: Vec::new(), left, kept })
}

fn say(record: &Record) -> Outcome {
    let mut said = Outcome { finished: !record.left.is_empty() || !record.kept.is_empty(), ..Default::default() };
    if !record.stopped.is_empty() {
        said.done.push(format!("The engine stopped processes the agent left running: {}.", process_list(&record.stopped)));
    }
    if !record.kept.is_empty() {
        said.done.push(format!("The engine kept these running, since the runner or other builds use them: {}.", process_list(&record.kept)));
    }
    said.left = (!record.left.is_empty()).then(|| super::detached(&record.left));
    if record.kept.iter().any(|kept| kept.command.contains("farcoolerd")) && let Some(left) = &mut said.left {
        left.text.insert_str(0, "The agent also started the runner, so check that each of these is the agent's before you stop it. ");
    }
    said
}
