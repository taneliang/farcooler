//! Whether a socket connection that names a device proved it (ov-1950, the
//! ov-1927 review's M-3).
//!
//! A preamble is bytes, and any local process can write any bytes: before
//! this, `farcooler-session host_admin <owner-phone-id>` from a pane made that
//! pane the owner's phone, at host_admin, and the product's records then said
//! the phone answered or approved what the pane did. The one writer of a
//! preamble that names a device is `farcoolerd --stdio`, as the forced command
//! of that device's `authorized_keys` line, run by root's `sshd` for a key it
//! authenticated. So a preamble naming a device is taken only from a caller
//! that is that, read from the kernel at admission:
//!
//! - the connecting process (its pid, from the socket) is a `farcoolerd`
//!   started with `--stdio`, whose own `--client` and `--scope` are the ones
//!   its preamble says. The device and scope come from the command line sshd
//!   ran, never from what the connection wrote;
//! - its parent is an `sshd` (or `sshd-session`), with at most one shell
//!   between them (sshd runs a forced command through the account's shell,
//!   which usually `exec`s it), and above it a run of sshd processes ending at
//!   root's: the listener or the `[priv]` monitor every real session has. A
//!   name alone is any copied binary; root's ownership is not.
//!
//! Then `sessions::admit_preamble` caps the scope at what the device's own
//! line grants (`farcooler_fence::granted_to`).
//!
//! **Still not a boundary against the Unix user**, and the docs say so
//! (`docs/runners.md`): the owner's account can `ssh localhost` with a key
//! that has no forced command and run the relay with any `--client` (capped
//! still at that device's line), or ptrace a real relay. What this closes is a
//! pane, an agent or a script writing a device's name on the socket, the path
//! the review found, including the `script` and `tmux new -d` ways around the
//! pane guard: none of them runs under root's sshd.
//!
//! A test daemon (`service::test_stub_agents`) runs its sshd as the test's
//! user, since a test can't start root's: there any sshd at the top of the run
//! stands. Every other check holds there too.

use farcooler_protocol::v1::Scope;
use farcooler_transport::SessionPreamble;

/// The processes this reads, so a test can stand in a table.
pub trait Procs {
    /// A process's executable and its arguments joined by spaces.
    fn command(&self, pid: i32) -> Option<(String, String)>;
    /// Its parent.
    fn parent(&self, pid: i32) -> Option<i32>;
    /// Its program's name (`proc_table::name_of`).
    fn name(&self, pid: i32) -> Option<String>;
    /// The user it runs as.
    fn uid(&self, pid: i32) -> Option<u32>;
}

/// The live process table.
pub struct Live;

impl Procs for Live {
    fn command(&self, pid: i32) -> Option<(String, String)> {
        crate::proc_table::command_of(pid)
    }
    fn parent(&self, pid: i32) -> Option<i32> {
        let table = crate::proc_table::topology()?;
        crate::caller_seat::procs(&table).get(&pid).map(|row| row.ppid)
    }
    fn name(&self, pid: i32) -> Option<String> {
        crate::proc_table::name_of(pid)
    }
    fn uid(&self, pid: i32) -> Option<u32> {
        crate::proc_table::uid_of(pid)
    }
}

/// The programs that serve an ssh session (as `caller_seat` knows them).
const SSHD: [&str; 2] = ["sshd", "sshd-session"];

/// The shells sshd may run a forced command through, by program name.
const SHELLS: [&str; 7] = ["sh", "bash", "zsh", "dash", "ksh", "fish", "tcsh"];

/// How far above the relay a run of sshd processes may go: the per-user
/// child and root's monitor or listener, with room for one more.
const SSHD_DEPTH: usize = 4;

/// Whether the caller at `pid` proved the device and scope `said` names: see
/// the module docs. `any_sshd` lets an sshd owned by anyone end the run (a
/// test daemon's).
pub fn proves(said: &SessionPreamble, pid: Option<i32>, procs: &dyn Procs, any_sshd: bool) -> bool {
    let Some(pid) = pid.filter(|p| *p > 1) else { return false };
    let Some(claimed) = said.client.as_deref() else { return false };
    let Some((exe, args)) = procs.command(pid) else { return false };
    if !is_relay(&exe, &args) {
        return false;
    }
    let (scope, client, key) = session_of(&args);
    if client.as_deref() != Some(claimed)
        || farcooler_fence::scope_from_word(&said.scope) != Some(scope.unwrap_or(Scope::HostAdmin))
        || said.session_key != key
    {
        return false;
    }
    under_roots_sshd(pid, procs, any_sshd)
}

/// Whether a process is `farcoolerd --stdio`: its executable, any channel's
/// (`farcoolerd-canary`), and the mode on its command line.
fn is_relay(exe: &str, args: &str) -> bool {
    let program = std::path::Path::new(exe).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    (program == "farcoolerd" || program.starts_with("farcoolerd-")) && args.split_whitespace().any(|a| a == "--stdio")
}

/// The scope, client and session key a relay's command line gives it, read
/// as its `requested_session` reads them: the first of each, an empty client
/// none, an empty key `?` (ov-1899). A scope word the daemon doesn't have is
/// `Unspecified`, which no preamble matches.
fn session_of(args: &str) -> (Option<Scope>, Option<String>, Option<String>) {
    let words: Vec<&str> = args.split_whitespace().collect();
    let after = |flag: &str| words.iter().position(|w| *w == flag).map(|i| words.get(i + 1).copied().unwrap_or_default());
    let scope = after("--scope").map(|w| farcooler_fence::scope_from_word(w).unwrap_or(Scope::Unspecified));
    let key = after("--session-key").map(|w| if w.is_empty() { "?".to_string() } else { w.to_string() });
    (scope, after("--client").filter(|c| !c.is_empty()).map(str::to_string), key)
}

/// Whether `pid`'s parent, past at most one shell, is an sshd, under a run
/// of sshd processes that ends at root's.
fn under_roots_sshd(pid: i32, procs: &dyn Procs, any_sshd: bool) -> bool {
    let is_sshd = |p: i32| procs.name(p).is_some_and(|n| SSHD.contains(&n.as_str()));
    let Some(mut at) = procs.parent(pid) else { return false };
    if procs.name(at).is_some_and(|n| SHELLS.contains(&n.as_str())) {
        let Some(up) = procs.parent(at) else { return false };
        at = up;
    }
    for _ in 0..SSHD_DEPTH {
        if at <= 1 || !is_sshd(at) {
            return false;
        }
        if any_sshd || procs.uid(at) == Some(0) {
            return true;
        }
        let Some(up) = procs.parent(at) else { return false };
        at = up;
    }
    false
}

#[cfg(test)]
#[path = "relay_proof_tests.rs"]
pub(crate) mod tests;
