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
//! - a compile cache's server, which other builds use.
//!
//! The hold exits without waiting for what it spares. What it stopped and what it left is written beside its socket,
//! so the runner can put it on the ticket ([`reason`]).

use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, Instant};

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
struct Record { stopped: Vec<Leftover>, left: Vec<Leftover> }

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
                .map(|s| Leftover { pid: s.pid, command: command_line(s) }).collect()
        };
        let over = due.is_empty() || spent >= GIVE_UP;
        if over {
            let left: Vec<_> = look.stray_ids.iter().copied().take(12).collect();
            self.record.left = named(&left);
            self.record.stopped.retain(|s| self.record.left.iter().all(|left| left.pid != s.pid));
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
    let mut spared: HashSet<u64> = look.strays.iter().filter(|s| keeps(s, socket))
        .filter_map(|s| look.stray_ids.iter().find(|&&(pid, _)| pid == s.pid).map(|&(_, id)| id)).collect();
    while !spared.is_empty() {
        let before = spared.len();
        for &(id, parent) in &look.stray_parents { if spared.contains(&parent) { spared.insert(id); } }
        if spared.len() == before { break; }
    }
    spared
}

fn keeps(stray: &Leftover, socket: &Path) -> bool {
    if strays::SHARED.contains(&stray.command.as_str()) { return true; }
    if super::vm_stop(stray.pid).is_some() { return true; }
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

/// What the hold at `socket` stopped and what it left when its agent was gone, as a sentence for the ticket.
pub(super) fn reason(socket: &Path) -> Option<String> {
    let record: Record = serde_json::from_slice(&std::fs::read(socket.with_extension("leftovers")).ok()?).ok()?;
    let mut said = Vec::new();
    if !record.stopped.is_empty() {
        said.push(format!("The engine stopped processes the agent left running: {}.", process_list(&record.stopped)));
    }
    if !record.left.is_empty() { said.push(super::detached_reason(&record.left)); }
    (!said.is_empty()).then(|| said.join(" "))
}
