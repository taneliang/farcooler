//! What the daemon asks of a machine that runs agents in panes: pane I/O, the process table, and freezing (ov-1796).
//!
//! One trait, [`PaneRunner`], and two implementations: `tmux_runner::TmuxRunner`, which uses the production code for
//! real tmux, real processes and the real native hold, and [`fake::FakeRunner`], which keeps all of it in memory on
//! tokio's clock. `tmux_runner::contract` runs every one of its tests against both, so a test written on the fake
//! proves something about the real one. docs/pane-runner.md says how to use and extend them.
//!
//! Test-only until the first module moves onto it.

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
    async fn open(&self, open: Open<'_>) -> Result<Pane>;
    /// Every pane carrying this daemon's tags, dead ones too. None at all when nothing was ever opened.
    async fn panes(&self) -> Result<Vec<TaggedPane>>;
    async fn life(&self, pane: &Pane) -> Result<PaneLife>;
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
