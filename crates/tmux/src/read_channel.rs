//! One long-lived tmux client for the inventory's `list-panes` (ov-1450).
//!
//! The sampling loop reads the panes once a second, and as a process each time
//! that was nearly every tmux launch an idle runner made. A control-mode client
//! takes the same command on its stdin and answers it between `%begin` and
//! `%end`, so the read costs a line in a pipe.
//!
//! The client only ever reads. It attaches with:
//! - `-N`, so asking never starts a server;
//! - `-E`, so the daemon's environment is never copied into the session;
//! - `ignore-size`, so it has no say in how big a window is;
//! - `no-output`, so no pane's bytes are sent to it.
//!
//! Anything unexpected drops the client and answers `None`, and the caller
//! reads by spawning tmux as it always did, which is also where "no server" and
//! every other failure are told apart. A tmux too old for these flags
//! therefore behaves as before.
//!
//! A held client stays with its server, not with the socket's path. When the
//! socket file is removed under a live server, the next open starts another
//! server at that path, and every spawned command reaches that one. So the
//! client remembers which file it came through, and is dropped once the path
//! holds another (ov-2221). That costs a stat a read.
//!
//! A path that holds no file keeps the client: the old server is still the only
//! one and its panes are alive, while a spawned `list-panes` would find nothing
//! and call the runner empty. A server that really exits ends its client.
//!
//! Off until `enable_read_channel`: only a process that stays up wants a client.

use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use crate::server::{SESSION_NAME, Timed, TmuxServer};

/// How long after a client that never answered before another is tried.
const RETRY: Duration = Duration::from_secs(30);

#[derive(Debug, Default)]
pub(crate) struct ReadChannel {
    enabled: AtomicBool,
    state: tokio::sync::Mutex<State>,
}

#[derive(Debug, Default)]
struct State {
    client: Option<Client>,
    retry_at: Option<Instant>,
}

#[derive(Debug)]
struct Client {
    /// Killed with the client, however it is dropped.
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    /// The socket file this client's server was reached through.
    socket: (PathBuf, Option<FileId>),
}

/// Device and inode. Not the times: tmux changes the socket's mode as clients
/// come and go. The inode is not reused while the old server holds it: on Linux
/// and macOS alike a bound socket keeps a reference to its file, unlinked or not.
type FileId = (u64, u64);

fn file_id(path: &Path) -> Option<FileId> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    Some((meta.dev(), meta.ino()))
}

impl Client {
    /// Whether no other socket has taken the path this client came through.
    fn at_its_socket(&self) -> bool {
        let (path, file) = &self.socket;
        file_id(path).is_none_or(|now| Some(now) == *file)
    }

    async fn line(&mut self) -> Option<String> {
        let mut line = Vec::new();
        if self.stdout.read_until(b'\n', &mut line).await.ok()? == 0 || line.pop() != Some(b'\n') {
            return None;
        }
        Some(String::from_utf8_lossy(&line).into_owned())
    }

    /// Write `command` and return what it printed. The attach's own block and
    /// every notification between blocks are passed over.
    async fn ask(&mut self, command: &str) -> Option<String> {
        self.stdin.write_all(format!("{command}\n").as_bytes()).await.ok()?;
        self.stdin.flush().await.ok()?;
        // A block's guard is `<time> <number> <flags>`, and flags 1 marks an
        // answer to something this client wrote.
        let guard = loop {
            let line = self.line().await?;
            if line.starts_with("%exit") {
                return None;
            }
            if let Some(guard) = line.strip_prefix("%begin ").filter(|g| g.ends_with(" 1")) {
                break guard.to_string();
            }
        };
        let (end, error) = (format!("%end {guard}"), format!("%error {guard}"));
        let mut out = String::new();
        loop {
            let line = self.line().await?;
            if line == end {
                return Some(out);
            }
            if line == error {
                return None;
            }
            out.push_str(&line);
            out.push('\n');
        }
    }
}

impl TmuxServer {
    /// Read the panes over one long-lived client from here on, for this handle
    /// and every clone of it.
    pub fn enable_read_channel(&self) {
        self.read_channel.enabled.store(true, Ordering::Relaxed);
    }

    /// What `command` prints, asked of the long-lived client. `None` when there
    /// is no client to ask or it did not answer in `deadline`: spawn instead.
    ///
    /// `command` is one line of tmux's own command syntax.
    pub(crate) async fn read_over_channel(&self, command: &str, deadline: Duration) -> Option<String> {
        let channel = Arc::clone(&self.read_channel);
        if !channel.enabled.load(Ordering::Relaxed) {
            return None;
        }
        let mut state = channel.state.lock().await;
        // Taken out while it is used, so a caller cancelled halfway through an
        // answer drops it rather than leaving the rest for the next one.
        let kept = state.client.take().filter(Client::at_its_socket);
        let (mut client, fresh) = match kept {
            Some(client) => (client, false),
            None => {
                if state.retry_at.is_some_and(|at| Instant::now() < at) {
                    return None;
                }
                state.retry_at = Some(Instant::now() + RETRY);
                (self.attach_reader(deadline).await?, true)
            }
        };
        let timed = Timed::start("list-panes", "channel");
        let answer = tokio::time::timeout(deadline, client.ask(command)).await.ok().flatten();
        drop(timed);
        if answer.is_some() {
            state.client = Some(client);
            state.retry_at = None;
        } else if !fresh {
            // One that had been answering: the server went, or restarted. The
            // next read may attach again at once.
            state.retry_at = None;
        }
        answer
    }

    async fn attach_reader(&self, deadline: Duration) -> Option<Client> {
        let session = format!("={SESSION_NAME}");
        let mut cmd: Command = self.client_command().await.ok()?;
        cmd.args(["-u", "-N", "-C", "attach-session", "-E", "-f", "no-output,ignore-size", "-t", &session]);
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        self.count_call("attach-session");
        let mut child = cmd.spawn().ok()?;
        let stdin = child.stdin.take()?;
        let stdout = BufReader::new(child.stdout.take()?);
        let mut client = Client { _child: child, stdin, stdout, socket: Default::default() };
        let about = tokio::time::timeout(deadline, client.ask("display-message -p '#{pid} #{socket_path}'")).await.ok()??;
        let (pid, path) = about.trim_end_matches('\n').split_once(' ')?;
        let path = PathBuf::from(path);
        // The socket may have been replaced since the client connected, and the
        // file there now would be another server's. It is this client's only if
        // a new connection through it reaches the same process.
        let file = file_id(&path)?;
        let there = self.run(&["display-message", "-p", "#{pid}"]).await.ok()?;
        if there.stdout.trim_end() != pid || file_id(&path) != Some(file) {
            return None;
        }
        client.socket = (path, Some(file));
        Some(client)
    }
}

#[cfg(test)]
#[path = "read_channel_tests.rs"]
mod tests;
