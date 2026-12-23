//! What a hold writes beside its socket, so the runner can tell what a hold that died left running (ov-1734).
//!
//! A hold that was killed leaves its socket behind and can prove nothing (ov-1330). The runner can still look, if it
//! knows what to look for: the hold's own pid, the agent's process group, the descendants the hold last saw outside
//! that group, and the name of the hold in the environment of everything the agent started ([`MARKER`]). Only when
//! none of those is alive does the runner remove the socket, which then reads as a hold that finished its work.
//! A hold launched by an engine that kept no record stays unproved. Nothing here signals anything.

use std::io::ErrorKind;
use std::os::unix::net::UnixStream;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{Leftover, Look};
use crate::process_reads::owner_start_micros;

/// Set for the agent, and so inherited by what it starts, in or out of its group: the sockets of the holds above it,
/// separated by `:` (a hold's own tests run holds inside a held agent).
pub(super) const MARKER: &str = "FARCOOLER_NATIVE_HOLD_SOCKETS";

#[derive(Serialize, Deserialize)]
pub(crate) struct Record {
    hold: i32,
    started: Option<i64>,
    group: i32,
    /// Descendants outside the group at the hold's last look, as (pid, start).
    seen: Vec<(i32, Option<i64>)>,
}

impl Record {
    pub(super) fn new(group: i32) -> Self {
        let hold = std::process::id() as i32;
        Self { hold, started: owner_start_micros(hold), group, seen: Vec::new() }
    }

    /// Keep what `look` found outside the group, writing only when it changed.
    pub(super) fn saw(&mut self, socket: &Path, look: &Look) {
        let pids = || look.stray_ids.iter().map(|&(pid, _)| pid);
        if pids().eq(self.seen.iter().map(|&(pid, _)| pid)) { return; }
        self.seen = pids().map(|pid| (pid, owner_start_micros(pid))).collect();
        self.write(socket);
    }

    pub(super) fn write(&self, socket: &Path) {
        let path = socket.with_extension("proc");
        let staged = socket.with_extension("proc-new");
        let written = serde_json::to_vec(self).map_err(std::io::Error::other)
            .and_then(|bytes| std::fs::write(&staged, bytes))
            .and_then(|()| std::fs::rename(&staged, &path));
        if let Err(error) = written { eprintln!("{}: cannot record the hold's processes: {error}", super::FLAG); }
    }
}

fn read(socket: &Path) -> Option<Record> {
    serde_json::from_slice(&std::fs::read(socket.with_extension("proc")).ok()?).ok()
}

/// "its hold (PID 12, socket /…/h-….sock)", for a refusal that waits on it.
pub(crate) fn name(socket: &Path) -> String {
    match read(socket) {
        Some(record) => format!("its hold (PID {}, socket {})", record.hold, socket.display()),
        None => format!("its hold (socket {})", socket.display()),
    }
}

/// Why a hold that is there but doesn't answer keeps its step from settling.
pub(crate) fn silent_reason(socket: &Path) -> String {
    if read(socket).is_some() {
        return format!("Waiting for {}, which is not answering, to confirm the agent's processes have exited.", name(socket));
    }
    format!("Waiting for {}, which is not answering and left no record of its processes, so the runner can't prove they \
        ended. If you have checked that none is running, remove that socket file.", name(socket))
}

/// What [`clear_dead`] found.
pub(crate) enum Dead {
    /// No socket, a hold still listening, or one that left no record: nothing was proved either way.
    Unproved,
    /// The hold and everything it recorded are gone, and its socket has been removed.
    Cleared,
    /// The hold is dead and something of it may still run: what, naming the hold.
    Waiting(String),
}

/// Look at what a dead hold left. Blocking.
pub(crate) fn clear_dead(socket: &Path) -> std::io::Result<Dead> {
    clear_dead_of(socket, |record| left_by(socket, record))
}

/// The record a fake hold keeps, so that what names a hold reads it as it reads a real one's.
#[cfg(test)]
pub(crate) fn write_for_a_fake(socket: &Path, hold: i32, group: i32) {
    Record { hold, started: None, group, seen: Vec::new() }.write(socket);
}

/// [`clear_dead`], finding what is left with `left_by`: the host's process table, or a fake runner's.
pub(crate) fn clear_dead_of(socket: &Path, left_by: impl Fn(&Record) -> Option<Vec<Leftover>>) -> std::io::Result<Dead> {
    // A live hold that is busy or stopped still takes a connection; only a dead one's socket refuses it.
    match UnixStream::connect(socket) {
        Err(error) if error.kind() == ErrorKind::ConnectionRefused => {}
        _ => return Ok(Dead::Unproved),
    }
    let Some(record) = read(socket) else { return Ok(Dead::Unproved) };
    let named = name(socket);
    // Twice: a process that forks and exits during one look can hide its child from it.
    for _ in 0..2 {
        let Some(left) = left_by(&record) else {
            return Ok(Dead::Waiting(format!("Waiting to read the process table: {named} is gone, and the runner can't yet \
                tell whether its processes are.")));
        };
        if let Some(reason) = super::leftover_reason(&left) {
            return Ok(Dead::Waiting(format!("The runner is waiting on {named}: it is gone, but its agent's work is not. {reason}")));
        }
    }
    for path in [socket.to_path_buf(), socket.with_extension("proc")] {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(Dead::Cleared)
}

/// The processes still alive that are the hold, in its agent's group, seen under it, or carrying its name. `None`
/// when the table can't be read.
fn left_by(socket: &Path, record: &Record) -> Option<Vec<Leftover>> {
    let me = std::process::id() as i32;
    // The hold's own read of the table: live processes only (no zombies), of every user.
    let rows = super::rows()?;
    // A start that can't be read again can't clear a pid: take it for the same process.
    let same = |pid: i32, started: Option<i64>| started.zip(owner_start_micros(pid)).is_none_or(|(was, is)| was == is);
    let left = rows.into_iter().filter(|row| row.pid != me).filter(|row| {
        row.pgid == record.group
            || (row.pid == record.hold && same(row.pid, record.started))
            || record.seen.iter().any(|&(seen, started)| seen == row.pid && same(row.pid, started))
            || carries(row.pid, socket)
    });
    Some(left.map(|row| {
        let command = crate::process_reads::command_of(row.pid).map(|(_, args)| args.chars().filter(|c| !c.is_control()).take(120).collect())
            .filter(|args: &String| !args.is_empty()).unwrap_or_else(|| super::display_command(&row.command));
        Leftover { pid: row.pid, command, started: None }
    }).collect())
}

/// Whether `pid`'s environment names the hold at `socket`. An environment that can't be read names nothing: the
/// kernel keeps some from everyone (a non-dumpable process on Linux, a system binary on macOS), and the group and
/// the hold's own sightings still speak for those.
fn carries(pid: i32, socket: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let socket = socket.as_os_str().as_bytes();
    environment(pid).iter().any(|entry| {
        entry.strip_prefix(MARKER.as_bytes()).and_then(|rest| rest.strip_prefix(b"="))
            .is_some_and(|value| value.split(|&b| b == b':').any(|held| held == socket))
    })
}

#[cfg(target_os = "linux")]
fn environment(pid: i32) -> Vec<Vec<u8>> {
    std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default().split(|&b| b == 0).map(<[u8]>::to_vec).collect()
}

#[cfg(target_os = "macos")]
fn environment(pid: i32) -> Vec<Vec<u8>> {
    let Some(buf) = crate::process_reads::procargs2(pid) else { return Vec::new() };
    let Some((argc, rest)) = crate::process_reads::procargs_payload(&buf) else { return Vec::new() };
    rest.split(|&b| b == 0).skip(argc).map(<[u8]>::to_vec).collect()
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn environment(_pid: i32) -> Vec<Vec<u8>> { Vec::new() }
