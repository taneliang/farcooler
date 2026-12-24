//! What the daemon asks of a machine that runs agents in panes: pane I/O, the process table, and freezing (ov-1796).
//!
//! One trait, [`PaneRunner`], and two implementations: `tmux_runner::TmuxRunner`, which uses the production code for
//! real tmux, real processes and the real native hold, and [`fake::FakeRunner`], which keeps all of it in memory on
//! tokio's clock. `tmux_runner::contract` runs every one of its tests against both, so a test written on the fake
//! proves something about the real one. docs/pane-runner.md says how to use and extend them.
//!
//! The native build's launch and the watchers of its turn run on it (ov-1858): `coding_native::run_native`, the stuck
//! watch, pause and stop, the idle prompt and recovery. Production passes `TmuxRunner`.

#[cfg(test)]
pub(crate) mod fake;

use std::path::{Path, PathBuf};

use async_trait::async_trait;
use farcooler_core::Result;
use farcooler_core::inventory::TaggedPane;
use farcooler_tmux::PaneLife;
use farcooler_tmux::windows::PaneModes;
use uuid::Uuid;

/// A pane to open.
pub(crate) struct Open<'a> {
    pub(crate) worktree: Uuid,
    pub(crate) terminal: Uuid,
    pub(crate) title: &'a str,
    /// The directory the command starts in.
    pub(crate) dir: &'a Path,
    /// A shell command, as `TmuxServer::create_terminal_window` takes it.
    pub(crate) command: &'a str,
    /// Run the command under a native hold, as a builder's agent is. Only a held pane can be frozen and ended.
    pub(crate) held: bool,
}

/// Where the hold of `terminal`'s pane listens, in `dir`: twelve hex digits of the id keep the path inside Darwin's
/// 104-byte limit (`Exec::validate_native_configuration`).
pub(crate) fn hold_socket(dir: &Path, terminal: Uuid) -> PathBuf {
    dir.join(format!("h-{}.sock", &terminal.simple().to_string()[..12]))
}

/// Why no pane was opened.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Unopened {
    /// No pane: what tmux said, or else what went wrong, as a sentence for a failure receipt.
    Window(String),
    /// The pane opened, but the hold it runs under never answered. The pane is left as it is: what it runs waits for
    /// input, so closing it, or the server, ends it.
    Hold,
}

impl std::fmt::Display for Unopened {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Window(why) => f.write_str(why),
            Self::Hold => f.write_str("the agent's hold did not start"),
        }
    }
}

/// What a pane's program writes, from when it was asked for, until the pane closes.
pub(crate) type Output = Box<dyn tokio::io::AsyncRead + Send + Unpin>;

/// An open pane. Its ids are tmux's, so they say nothing once the pane is closed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Pane {
    pub(crate) id: String,
    pub(crate) window: String,
    pub(crate) terminal: Uuid,
    /// The socket of the hold the command runs under, for a held pane.
    pub(crate) hold: Option<PathBuf>,
}

/// One row of the process table.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Process {
    pub(crate) pid: i32,
    pub(crate) parent: i32,
    pub(crate) group: i32,
    /// `pts/3`, or `??` for none.
    pub(crate) tty: String,
    /// In its terminal's foreground group.
    pub(crate) foreground: bool,
    /// The command line, read only for a foreground process. A foreground process that is a zombie, or that may not be
    /// read, has none.
    pub(crate) args: String,
}

/// A process an agent has running beside itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Command {
    pub(crate) pid: i32,
    /// The CPU time it has used, with that of its children that have exited and been reaped.
    pub(crate) cpu: std::time::Duration,
    pub(crate) args: String,
}

/// Everything under an agent's hold but the agent.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Beside {
    pub(crate) commands: Vec<Command>,
    /// The CPU time of what the hold itself has reaped: on Linux, orphans of the commands.
    pub(crate) orphans: std::time::Duration,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProcessState {
    /// Alive and not stopped. A parent waiting on a `vfork` child is this too, whatever signal it was sent.
    Running,
    Stopped,
    /// Exited, whether or not its parent has reaped it.
    Gone,
    /// It couldn't be read in time, which is never a reason to take it for gone.
    Unknown,
}

/// What a freeze came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Freeze {
    /// Every process in the agent's group is stopped, confirmed by the kernel.
    Frozen,
    /// Not proven in time. The caller asks again.
    Unsettled,
    /// The agent has ended, so there is nothing to freeze.
    Ended,
    /// The pane runs no hold, so nothing may signal what is in it.
    NotHeld,
}

#[async_trait]
pub(crate) trait PaneRunner: Send + Sync {
    /// Open a pane in a window of its own. For a held pane, returns once the hold answers.
    async fn open(&self, open: Open<'_>) -> std::result::Result<Pane, Unopened>;
    /// Every pane carrying this daemon's tags, dead ones too. None at all when nothing was ever opened.
    async fn panes(&self) -> Result<Vec<TaggedPane>>;
    async fn life(&self, pane: &Pane) -> Result<PaneLife>;
    /// As [`PaneRunner::life`], and a pane that isn't live leaves its exit in the log, before anything closes it: the
    /// read a native turn's watch makes (ov-1357).
    async fn life_noted(&self, pane: &Pane) -> Result<PaneLife> { self.life(pane).await }
    /// The pid of the program the pane started.
    async fn pid(&self, pane: &Pane) -> Result<u32>;
    /// Whether the process `pid` was started under the program this pane started, while the pane is open: one of its
    /// descendants, not the program itself (ov-1947). A process an earlier pane left behind is not, whatever it knows.
    async fn started_under(&self, pane: &Pane, pid: i32) -> bool;
    /// Type `text` as characters. tmux takes a `;` at the very end of it for its own, so end with something else, or
    /// use [`PaneRunner::send_bytes`].
    async fn send_text(&self, pane: &Pane, text: &str) -> Result<()>;
    /// Type exactly `bytes`: a key as the terminal encodes it.
    async fn send_bytes(&self, pane: &Pane, bytes: &[u8]) -> Result<()>;
    /// The visible screen, a line per row, with its SGR sequences.
    async fn screen(&self, pane: &Pane) -> Result<String>;
    /// Up to `lines` of what scrolled off the top, the newest, with SGR sequences. With nothing scrolled off, tmux
    /// answers with the screen's top row: `panes` says in `stamp.history` whether there is any.
    async fn history(&self, pane: &Pane, lines: u32) -> Result<String>;
    /// Up to `lines` of history and then the screen, as plain text with wrapped lines joined: what a log keeps.
    async fn tail(&self, pane: &Pane, lines: u32) -> Result<String>;
    /// What the pane's program writes from now on. It ends when the pane closes. On tmux the fanout takes the reader
    /// on a moment after this returns, and what is written in that moment isn't in the stream: start the program's
    /// output after this, as `run_native` does by attaching before it releases the launch barrier.
    async fn output(&self, pane: &Pane) -> Result<Output>;
    /// The cursor's column and row, from zero.
    async fn cursor(&self, pane: &Pane) -> Result<(u32, u32)>;
    async fn modes(&self, pane: &Pane) -> Result<PaneModes>;
    /// Whether the program asked for bracketed paste; `None` where tmux (before 3.7) can't say.
    async fn bracketed_paste(&self, pane: &Pane) -> Result<Option<bool>>;
    async fn resize(&self, pane: &Pane, columns: u32, rows: u32) -> Result<()>;
    /// End what runs in the pane and start `command` in its place, in the same pane. Refused for a held pane, whose
    /// hold alone may end its agent.
    async fn respawn(&self, pane: &Pane, dir: &Path, command: &str) -> Result<()>;
    /// Close the pane, which hangs up what runs in it. `false` when there was no such pane.
    async fn close(&self, pane: &Pane) -> Result<bool>;
    /// Close the window of the pane's terminal, found by its tags. `false` when there was no such window.
    async fn close_window(&self, pane: &Pane) -> Result<bool>;
    /// Have the runner collect what has exited, where that takes being asked: tmux reaps on its event loop.
    async fn nudge(&self) {}
    /// Let go of everything this runner opened, at once and without waiting: its panes close, and what runs in them is
    /// hung up. Called as the owner of a native step's panes is dropped.
    fn reap(&self) {}
    /// The tmux server, for what only real tmux serves: the watch view people attach to.
    fn tmux(&self) -> Option<&farcooler_tmux::TmuxServer> { None }

    // What a caller otherwise reads from the host itself, which knows nothing of the fake's processes. Each is `None`
    // on real panes, where the caller reads it as it always has; production has none of them (ov-1882).

    /// The processes in the foreground of the terminal `tty`.
    #[cfg(test)]
    fn in_foreground(&self, _tty: &str) -> Option<Vec<Process>> { None }
    /// Whether claude's session registry says `pid` is between turns.
    #[cfg(test)]
    fn turn_over(&self, _pid: i32) -> Option<bool> { None }
    /// Everything under `pane`'s hold but its agent (`left_running::commands`).
    #[cfg(test)]
    fn beside(&self, _pane: &Pane) -> Option<Beside> { None }
    /// What `native_hold::record::clear_dead` finds of the hold at `socket`.
    #[cfg(test)]
    fn dead_hold(&self, _socket: &Path) -> Option<std::io::Result<crate::native_hold::record::Dead>> { None }

    /// The whole process table, or `None` when it couldn't be read in time.
    async fn processes(&self) -> Option<Vec<Process>>;
    async fn process_state(&self, pid: i32) -> ProcessState;

    /// The process group of a held pane's agent, while its hold runs.
    async fn group(&self, pane: &Pane) -> Option<i32>;
    /// Stop a held pane's agent and everything in its group, and, as far as can be, what it started outside the group.
    async fn freeze(&self, pane: &Pane) -> Freeze;
    /// Continue what a freeze stopped. Whether the hold did.
    async fn thaw(&self, pane: &Pane) -> bool;
    /// End a held pane's agent and everything it started, frozen or not. Whether all of it is proven gone.
    async fn end(&self, pane: &Pane) -> bool;
}
