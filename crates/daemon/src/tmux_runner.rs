//! [`PaneRunner`] on real tmux, real processes and the real native hold, each reached through the production code that
//! the daemon already uses (ov-1796). It decides nothing itself, so the contract suite tests that code. A native build
//! runs on it (ov-1858).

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
use crate::pane_runner::{Freeze, Open, Output, Pane, PaneRunner, Process, ProcessState, Unopened};
use crate::process_reads::Lane;
use crate::proc_table;

/// How many times an opened hold is asked whether it is ready, each given a second to answer and a tenth of one
/// after: what a native build has always waited (ov-1330). It is a process starting, so only a loaded machine comes
/// near this.
const READY_ASKS: u32 = 100;
/// `native_hold::stop` gives up within about 1.5 s, unless the machine is loaded.
const STOP: Duration = Duration::from_secs(10);
const END: Duration = Duration::from_secs(30);

pub(crate) struct TmuxRunner {
    tmux: TmuxServer,
    /// The `farcoolerd` that runs a hold, if this runner's could be found.
    hold: Option<PathBuf>,
    /// Where the holds' sockets go.
    sockets: PathBuf,
    /// Name each socket as a native step does (`pane_runner::hold_socket`), not by the whole terminal id.
    step: bool,
    table: &'static Lane,
}

/// What a native step's launch says when there is no `farcoolerd` to hold its agent.
pub(crate) const NO_HOLD: &str = "runtime refused: this runner's farcoolerd can't be found to hold the agent";

impl TmuxRunner {
    pub(crate) fn new(tmux: TmuxServer, hold: PathBuf, sockets: PathBuf) -> Self {
        Self { tmux, hold: Some(hold), sockets, step: false, table: &crate::process_reads::LABELS }
    }

    /// The runner of one native step, on its private server. Its holds listen in `root` under the names that step's
    /// receipts and recovery know. `hold` is `farcoolerd`, when it can be found; without it nothing held opens.
    pub(crate) fn for_step(tmux: TmuxServer, hold: Option<PathBuf>, root: PathBuf) -> Self {
        Self { tmux, hold, sockets: root, step: true, table: &crate::process_reads::LABELS }
    }

    /// A runner on `tmux` that opens nothing held: for typing into and reading a pane something else opened.
    pub(crate) fn unheld(tmux: TmuxServer) -> Self { Self::for_step(tmux, None, PathBuf::new()) }

    fn socket(&self, terminal: uuid::Uuid) -> PathBuf {
        if self.step { crate::pane_runner::hold_socket(&self.sockets, terminal) }
        else { self.sockets.join(format!("{}.sock", terminal.simple())) }
    }

    /// Read the process table through `lane` from now on, for a test that times out a read.
    pub(crate) fn read_through(&mut self, lane: &'static Lane) { self.table = lane; }

}

#[async_trait]
impl PaneRunner for TmuxRunner {
    async fn open(&self, open: Open<'_>) -> std::result::Result<Pane, Unopened> {
        let hold = open.held.then(|| self.socket(open.terminal));
        let command = match (&hold, &self.hold) {
            (Some(socket), Some(binary)) => native_hold::pane_command(binary, socket, open.command),
            (Some(_), None) => return Err(Unopened::Window(NO_HOLD.to_owned())),
            (None, _) => open.command.to_owned(),
        };
        let mut diagnostic = String::new();
        let window = self.tmux.create_terminal_window_diagnostic(open.worktree, open.terminal, open.title,
            &open.dir.to_string_lossy(), &command, &mut diagnostic).await
            .map_err(|error| Unopened::Window(if diagnostic.is_empty() { error.to_string() } else { diagnostic }))?;
        let pane = Pane { id: window.pane_id, window: window.window_id, terminal: open.terminal, hold };
        let Some(socket) = &pane.hold else { return Ok(pane) };
        for _ in 0..READY_ASKS {
            match native_hold::ask(socket, "ready", Duration::from_secs(1)).await {
                Answer::Said(word) if word == "ready" => return Ok(pane),
                // An agent that ended at once may have taken its hold with it, and left its exit. Not for a native
                // step: its agent waits at its launch barrier until the hold has answered, so it never ends this way,
                // and an exit there is an earlier attempt's, left beside a socket not yet bound.
                _ if !self.step && native_hold::settled_exit(socket).is_some() => return Ok(pane),
                _ => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
        Err(Unopened::Hold)
    }

    async fn panes(&self) -> Result<Vec<TaggedPane>> { self.tmux.list_tagged_panes().await }

    async fn life(&self, pane: &Pane) -> Result<PaneLife> { self.tmux.pane_life(&pane.id, pane.terminal).await }

    async fn life_noted(&self, pane: &Pane) -> Result<PaneLife> {
        self.tmux.pane_life_with_exit_evidence(&pane.id, pane.terminal).await
    }

    async fn pid(&self, pane: &Pane) -> Result<u32> { self.tmux.pane_pid(&pane.id).await }

    async fn started_under(&self, pane: &Pane, pid: i32) -> bool {
        let Ok(program) = self.tmux.pane_pid(&pane.id).await else { return false };
        i32::try_from(program).is_ok_and(|program| crate::process_reads::started_by(pid, program))
    }

    async fn send_text(&self, pane: &Pane, text: &str) -> Result<()> { self.tmux.send_literal(&pane.id, text).await }

    async fn send_bytes(&self, pane: &Pane, bytes: &[u8]) -> Result<()> {
        let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        self.tmux.send_bytes_hex(&pane.id, &hex).await
    }

    async fn screen(&self, pane: &Pane) -> Result<String> { self.tmux.capture_screen(&pane.id).await }

    async fn history(&self, pane: &Pane, lines: u32) -> Result<String> {
        self.tmux.capture_scrollback_tail(&pane.id, lines).await
    }

    async fn tail(&self, pane: &Pane, lines: u32) -> Result<String> { self.tmux.capture_pane(&pane.id, lines).await }

    async fn output(&self, pane: &Pane) -> Result<Output> {
        // The fanout a watcher shares, so watching can't replace this pipe, and a screen clear can't erase the
        // program's earlier output.
        let runtime = crate::runtime::Runtime { inventory: farcooler_tmux::LiveInventory::new(self.tmux.clone()),
            tmux: self.tmux.clone(), marks: None };
        Ok(Box::new(runtime.attach_to_fanout(&pane.id).await?))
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

    async fn close_window(&self, pane: &Pane) -> Result<bool> { self.tmux.kill_terminal_window(pane.terminal).await }

    async fn nudge(&self) { self.tmux.nudge_reap().await; }

    fn reap(&self) { farcooler_tmux::reap_server(self.tmux.socket()); }

    fn tmux(&self) -> Option<&TmuxServer> { Some(&self.tmux) }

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
