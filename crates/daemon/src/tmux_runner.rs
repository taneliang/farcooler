//! [`PaneRunner`] on real tmux, real processes and the real native hold, each reached through the production code that
//! the daemon already uses (ov-1796). It decides nothing itself, so the contract suite tests that code.

#[cfg(test)]
mod contract;

use std::path::{Path, PathBuf};
use std::time::Duration;

use async_trait::async_trait;
use farcooler_core::inventory::TaggedPane;
use farcooler_core::{DomainError, Result};
use farcooler_tmux::windows::PaneModes;
use farcooler_tmux::{PaneLife, TmuxServer};

use crate::native_hold::{self, Answer};
use crate::pane_runner::{Freeze, Open, Pane, PaneRunner, Process, ProcessState};
use crate::process_reads::Lane;
use crate::proc_table;

/// How long an opened hold may take to answer. It is a process starting, so only a loaded machine comes near this.
const READY: Duration = Duration::from_secs(30);
/// `native_hold::stop` gives up within about 1.5 s, unless the machine is loaded.
const STOP: Duration = Duration::from_secs(10);
const END: Duration = Duration::from_secs(30);

pub(crate) struct TmuxRunner {
    tmux: TmuxServer,
    /// The `farcoolerd` that runs a hold.
    hold: PathBuf,
    /// Where the holds' sockets go.
    sockets: PathBuf,
    table: &'static Lane,
}

impl TmuxRunner {
    pub(crate) fn new(tmux: TmuxServer, hold: PathBuf, sockets: PathBuf) -> Self {
        Self { tmux, hold, sockets, table: &crate::process_reads::LABELS }
    }

    /// Read the process table through `lane` from now on, for a test that times out a read.
    pub(crate) fn read_through(&mut self, lane: &'static Lane) { self.table = lane; }

    pub(crate) fn tmux(&self) -> &TmuxServer { &self.tmux }
}

#[async_trait]
impl PaneRunner for TmuxRunner {
    async fn open(&self, open: Open<'_>) -> Result<Pane> {
        let hold = open.held.then(|| self.sockets.join(format!("{}.sock", open.terminal.simple())));
        let command = match &hold {
            Some(socket) => native_hold::pane_command(&self.hold, socket, open.command),
            None => open.command.to_owned(),
        };
        let window = self.tmux
            .create_terminal_window(open.worktree, open.terminal, open.title, &open.dir.to_string_lossy(), &command)
            .await?;
        let pane = Pane { id: window.pane_id, window: window.window_id, terminal: open.terminal, hold };
        let Some(socket) = &pane.hold else { return Ok(pane) };
        let until = tokio::time::Instant::now() + READY;
        loop {
            match native_hold::ask(socket, "ready", Duration::from_secs(1)).await {
                Answer::Said(word) if word == "ready" => return Ok(pane),
                // An agent that ended at once may have taken its hold with it, and left its exit.
                _ if native_hold::settled_exit(socket).is_some() => return Ok(pane),
                _ if tokio::time::Instant::now() >= until => {
                    self.tmux.kill_pane(&pane.id).await?;
                    return Err(DomainError::TmuxTimedOut);
                }
                _ => tokio::time::sleep(Duration::from_millis(10)).await,
            }
        }
    }

    async fn panes(&self) -> Result<Vec<TaggedPane>> { self.tmux.list_tagged_panes().await }

    async fn life(&self, pane: &Pane) -> Result<PaneLife> { self.tmux.pane_life(&pane.id, pane.terminal).await }

    async fn send_text(&self, pane: &Pane, text: &str) -> Result<()> { self.tmux.send_literal(&pane.id, text).await }

    async fn send_bytes(&self, pane: &Pane, bytes: &[u8]) -> Result<()> {
        let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        self.tmux.send_bytes_hex(&pane.id, &hex).await
    }

    async fn screen(&self, pane: &Pane) -> Result<String> { self.tmux.capture_screen(&pane.id).await }

    async fn history(&self, pane: &Pane, lines: u32) -> Result<String> {
        self.tmux.capture_scrollback_tail(&pane.id, lines).await
    }

    async fn cursor(&self, pane: &Pane) -> Result<(u32, u32)> { self.tmux.cursor_position(&pane.id).await }

    async fn modes(&self, pane: &Pane) -> Result<PaneModes> { self.tmux.pane_modes(&pane.id).await }

    async fn bracketed_paste(&self, pane: &Pane) -> Result<Option<bool>> { self.tmux.pane_bracketed_paste(&pane.id).await }

    async fn resize(&self, pane: &Pane, columns: u32, rows: u32) -> Result<()> {
        self.tmux.resize_window(&pane.window, columns, rows).await
    }

    async fn respawn(&self, pane: &Pane, dir: &Path, command: &str) -> Result<()> {
        if pane.hold.is_some() { return Err(DomainError::InvalidArgument { what: "held pane" }); }
        self.tmux.respawn_pane(&pane.id, &dir.to_string_lossy(), command).await
    }

    async fn close(&self, pane: &Pane) -> Result<bool> { self.tmux.kill_pane(&pane.id).await }

    async fn processes(&self) -> Option<Vec<Process>> {
        let text = self.table.read_async(|| proc_table::sample(true)).await.flatten()?;
        Some(text.lines().filter_map(row).collect())
    }

    async fn process_state(&self, pid: i32) -> ProcessState {
        match tokio::task::spawn_blocking(move || proc_table::process_state(pid)).await {
            Ok(proc_table::ProcessState::Running) => ProcessState::Running,
            Ok(proc_table::ProcessState::Stopped) => ProcessState::Stopped,
            Ok(proc_table::ProcessState::Gone) => ProcessState::Gone,
            Ok(proc_table::ProcessState::Unknown) | Err(_) => ProcessState::Unknown,
        }
    }

    async fn group(&self, pane: &Pane) -> Option<i32> {
        match native_hold::ask(pane.hold.as_ref()?, "group", STOP).await {
            Answer::Said(word) => word.parse().ok(),
            Answer::Gone | Answer::Silent => None,
        }
    }

    async fn freeze(&self, pane: &Pane) -> Freeze {
        let Some(socket) = &pane.hold else { return Freeze::NotHeld };
        // The landing gate's `stop`, not a person's `pause`: the two stop the group with the same code, and only the
        // gate's reaches what left the group.
        match native_hold::ask(socket, "stop", STOP).await {
            Answer::Said(word) if word == "stopped" => Freeze::Frozen,
            Answer::Said(word) if word == "ended" => Freeze::Ended,
            Answer::Gone => Freeze::Ended,
            Answer::Said(_) | Answer::Silent => Freeze::Unsettled,
        }
    }

    async fn thaw(&self, pane: &Pane) -> bool {
        let Some(socket) = &pane.hold else { return false };
        native_hold::ask(socket, "cont", STOP).await == Answer::Said("continued".into())
    }

    async fn end(&self, pane: &Pane) -> bool {
        let Some(socket) = &pane.hold else { return false };
        match native_hold::ask(socket, "end", END).await {
            Answer::Said(word) => word == "ended",
            Answer::Gone => true,
            Answer::Silent => false,
        }
    }
}

/// One row as `proc_table` writes it: `pid ppid pgid tty stat args`.
fn row(line: &str) -> Option<Process> {
    let mut fields = line.splitn(6, ' ');
    let mut number = || fields.next()?.parse().ok();
    let (pid, parent, group) = (number()?, number()?, number()?);
    let (tty, stat) = (fields.next()?.to_owned(), fields.next()?);
    let foreground = stat.ends_with('+');
    let args = if foreground { fields.next().unwrap_or_default().to_owned() } else { String::new() };
    Some(Process { pid, parent, group, tty, foreground, args })
}
