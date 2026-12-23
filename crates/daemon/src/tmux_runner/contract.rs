//! What every [`PaneRunner`] does, checked on the fake and on real tmux and real processes (ov-1796).
//!
//! Each test is one function over a [`Bed`], and runs twice: as `contract::fake::<name>` and `contract::tmux::<name>`.
//! When real tmux or the kernel changes, its half fails here, and not in every test that trusts the fake. When the fake
//! drifts, so does its half.
//!
//! What a pane runs is an [`Act`]: the same behaviour as a shell command and as a fake program.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use farcooler_core::inventory::TaggedPane;
use farcooler_tmux::{PaneLife, TmuxServer};
use farcooler_vt::grid::{Cell, snapshot};
use uuid::Uuid;

use super::TmuxRunner;
use crate::native_hold::record::Dead;
use crate::pane_runner::fake::FakeRunner;
use crate::pane_runner::{Freeze, Open, Pane, PaneRunner, Process, ProcessState};
use crate::proc_table::StalledRead;
use crate::process_reads::Lane;
use crate::test_support::PANE_PATIENCE;

mod acts;
use acts::Act;

macro_rules! contract {
    ($($(#[$real:meta])* $name:ident)*) => {
        mod fake {
            $(#[tokio::test(start_paused = true)] async fn $name() { super::$name(super::Bed::fake()).await; })*
        }
        mod tmux {
            $($(#[$real])* #[tokio::test] async fn $name() { super::$name(super::Bed::tmux()).await; })*
        }
    };
}

contract! {
    nothing_opened_is_no_panes
    an_opened_pane_is_listed_with_its_tags
    two_panes_are_told_apart
    a_command_starts_in_its_directory
    a_pane_is_live_only_to_its_own_terminal
    a_finished_command_leaves_a_dead_pane_with_its_status
    a_killed_command_leaves_its_signal_and_no_status
    a_command_the_shell_cannot_find_exits_127
    a_closed_pane_is_gone_and_its_program_hung_up
    a_missing_pane_refuses_everything_but_says_it_is_gone
    keys_typed_at_a_dead_pane_are_taken_and_lost
    a_respawn_keeps_the_pane_and_replaces_its_program
    a_respawn_revives_a_dead_pane
    the_pid_is_the_one_the_pane_lists
    a_noted_life_is_its_life
    a_window_is_closed_by_its_panes_terminal
    a_reap_closes_every_pane_and_hangs_up_its_program

    a_line_is_read_once_enter_is_typed
    a_backspace_edits_the_line_before_it_is_read
    a_raw_program_gets_every_byte_as_sent
    text_is_characters_and_never_key_names
    a_last_semicolon_is_lost_from_text_and_kept_in_bytes
    a_long_paste_arrives_whole_and_in_order
    what_is_typed_before_a_program_reads_is_kept_for_it
    ctrl_c_interrupts_the_program_in_front
    ctrl_d_ends_the_input

    a_capture_keeps_its_styles
    the_cursor_is_where_the_program_left_it
    modes_are_the_ones_the_program_set
    bracketed_paste_is_right_or_unknown
    what_scrolls_off_the_screen_is_history
    with_nothing_scrolled_off_history_is_the_top_row
    a_resize_reaches_the_program
    a_title_is_the_one_the_program_set
    a_tail_is_the_newest_history_then_the_screen_as_plain_text
    output_is_what_the_program_writes_until_its_pane_closes

    a_panes_program_is_in_front_on_its_terminal
    a_child_is_in_its_parents_group
    a_process_that_ended_is_gone
    a_slow_process_read_is_unread_and_never_a_process_gone

    only_a_held_pane_is_frozen_or_ended
    a_held_pane_is_never_respawned
    a_freeze_stops_the_whole_group_and_not_its_hold
    a_thaw_undoes_every_freeze_before_it
    keys_typed_at_a_frozen_agent_wait_for_the_thaw
    #[cfg(target_os = "linux")]
    a_freeze_settles_a_group_caught_between_vfork_and_exec
    every_freeze_of_a_shell_starting_commands_settles
    a_freeze_reaches_what_left_the_group
    an_agent_that_catches_its_end_goes_its_own_way
    an_agent_that_ignores_its_end_is_killed
    a_frozen_agent_can_be_ended
    ending_takes_what_left_the_group_too
    a_held_agents_own_exit_is_its_panes
    closing_a_held_pane_ends_its_agent
    a_killed_hold_is_cleared_only_once_what_it_left_has_gone
}

// ---- Where a test runs ----

struct Bed { on: On, dir: farcooler_core::scratch::Scratch, opened: Mutex<Vec<Pane>> }

enum On { Fake(Arc<FakeRunner>), Tmux(TmuxRunner) }

/// The process table's lane, cut short: a read that is held still misses it at once, and one that isn't may miss it on
/// a loaded machine, so a test asks this one again.
static SHORT: Lane = Lane::new("contract-table", 1, Duration::from_millis(300)).exact();

impl Bed {
    fn fake() -> Self { Self::on(|_| On::Fake(Arc::new(FakeRunner::new()))) }

    /// A fake whose holds answer at real sockets, as a native step's do. Real tmux's always do.
    fn with_holds(mut self) -> Self {
        if let On::Fake(fake) = &mut self.on { *fake = FakeRunner::for_step(self.dir.to_path_buf(), Uuid::now_v7()); }
        self
    }

    fn tmux() -> Self {
        Self::on(|dir| {
            let tmux = TmuxServer::in_dir(&format!("rc-{}", Uuid::now_v7().simple()), Uuid::now_v7(), dir);
            let hold = crate::test_binary::daemon_binary().expect("build farcoolerd before this test");
            On::Tmux(TmuxRunner::new(tmux, hold, dir.to_owned()))
        })
    }

    /// Real tmux with a relay for its panes' process and the hold as that one's child, as macOS has it by itself.
    fn relayed() -> Self {
        let mut bed = Self::tmux();
        if cfg!(target_os = "linux") && let On::Tmux(runner) = &mut bed.on {
            let hold = crate::test_binary::daemon_binary().expect("build farcoolerd before this test");
            let relay = stand_in_hold(bed.dir.path(), &format!(
                r#"exec perl -e '$p = fork; if (!$p) {{ exec @ARGV }} waitpid $p, 0; exit($? >> 8)' '{}' "$@""#, hold.display()));
            runner.hold = Some(relay);
        }
        bed
    }

    /// The process that holds `pane`'s agent. On macOS the pane's own process only relays to it (`native_hold::relay`).
    async fn hold_pid(&self, pane: &Pane) -> i32 {
        if matches!(self.on, On::Fake(_)) { return self.pid(pane).await; }
        let holds = crate::native_hold::census::holds(self.dir.path()).expect("the process table");
        holds.iter().find(|hold| Some(&hold.socket) == pane.hold.as_ref()).expect("the pane's hold").pid
    }

    fn on(make: impl FnOnce(&std::path::Path) -> On) -> Self {
        let dir = farcooler_core::scratch::short("rc");
        Self { on: make(dir.path()), dir, opened: Mutex::default() }
    }

    fn kill(&self, pid: i32) {
        match &self.on {
            On::Fake(fake) => fake.kill(pid, libc::SIGKILL),
            // SAFETY: a signal to a process this test's own pane started.
            On::Tmux(_) => { unsafe { libc::kill(pid, libc::SIGKILL) }; }
        }
    }

    fn runner(&self) -> &dyn PaneRunner {
        match &self.on { On::Fake(fake) => &**fake, On::Tmux(tmux) => tmux }
    }

    /// `act`'s command, which the fake now knows how to run.
    fn command(&self, act: Act) -> String {
        if let On::Fake(fake) = &self.on { fake.program(&act.command, act.program); }
        act.command
    }

    async fn open_as(&self, act: Act, held: bool) -> Pane {
        let command = self.command(act);
        let open = Open { worktree: Uuid::now_v7(), terminal: Uuid::now_v7(), title: "contract", dir: self.dir.path(),
            command: &command, held };
        let pane = self.runner().open(open).await.expect("the pane opens");
        self.opened.lock().unwrap().push(pane.clone());
        pane
    }
    async fn open(&self, act: Act) -> Pane { self.open_as(act, false).await }
    async fn hold(&self, act: Act) -> Pane { self.open_as(act, true).await }

    /// Look until it is so. The fake has it at the first look or after a wait on its own clock, real tmux when it can.
    async fn until(&self, what: &str, mut look: impl AsyncFnMut() -> bool) {
        let started = tokio::time::Instant::now();
        while !look().await {
            assert!(started.elapsed() < PANE_PATIENCE, "never: {what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Everything the pane still holds, as text: what scrolled off, then the screen.
    async fn text(&self, pane: &Pane) -> String {
        let runner = self.runner();
        let scrolled = self.row(pane).await.is_some_and(|row| row.stamp.history > 0);
        let mut seen = if scrolled { runner.history(pane, 1000).await.expect("the history") } else { String::new() };
        seen += &runner.screen(pane).await.expect("the screen");
        farcooler_core::activity::strip_ansi(&seen)
    }
    async fn shows(&self, pane: &Pane, words: &str) {
        self.until(&format!("{words:?} in the pane"), async || self.text(pane).await.contains(words)).await;
    }
    /// The number after `word` on the screen, once it is there.
    async fn number(&self, pane: &Pane, word: &str) -> i32 {
        let find = |text: &str| text.lines().rev().find_map(|line| line.trim_end().strip_prefix(word)?.trim().parse().ok());
        self.until(&format!("a number after {word:?}"), async || find(&self.text(pane).await).is_some()).await;
        find(&self.text(pane).await).expect("seen just now")
    }

    async fn row(&self, pane: &Pane) -> Option<TaggedPane> {
        self.runner().panes().await.expect("the panes").into_iter().find(|row| row.terminal_id == pane.terminal)
    }
    async fn pid(&self, pane: &Pane) -> i32 { self.row(pane).await.expect("the pane is listed").stamp.pid as i32 }

    async fn dead(&self, pane: &Pane) -> TaggedPane {
        self.until("the pane's program ended", async || matches!(self.runner().life(pane).await.unwrap(), PaneLife::Dead)).await;
        self.row(pane).await.expect("a dead pane is still listed")
    }

    /// The table, read again if the machine was too slow to read it once.
    async fn table(&self) -> Vec<Process> {
        for _ in 0..20 {
            if let Some(table) = self.runner().processes().await { return table; }
        }
        panic!("the process table was never read");
    }
    /// The live members of `group`.
    async fn members(&self, group: i32) -> Vec<i32> {
        let mut live = Vec::new();
        for process in self.table().await.into_iter().filter(|process| process.group == group) {
            if self.runner().process_state(process.pid).await != ProcessState::Gone { live.push(process.pid); }
        }
        live
    }
    async fn is(&self, pid: i32, state: ProcessState) {
        self.until(&format!("{pid} {state:?}"), async || self.runner().process_state(pid).await == state).await;
    }

    /// Freeze until it settles, as a gate does: it asks again on its next sweep.
    async fn freeze(&self, pane: &Pane) {
        self.until("the freeze settles", async || {
            let came_to = self.runner().freeze(pane).await;
            assert!(matches!(came_to, Freeze::Frozen | Freeze::Unsettled), "{came_to:?}");
            came_to == Freeze::Frozen
        }).await;
    }
}

impl Drop for Bed {
    fn drop(&mut self) {
        let On::Tmux(runner) = &self.on else { return };
        // The hold alone can end its agent's group, so it is asked before its pane goes.
        for socket in self.opened.lock().unwrap().iter().filter_map(|pane| pane.hold.as_ref()) {
            let _ = crate::native_hold::ask_blocking(socket, "end", Duration::from_secs(10));
        }
        runner.reap();
    }
}

/// A read of the process table held at one process until dropped.
enum Stall<'a> { Fake(&'a FakeRunner, i32), Tmux(Arc<StalledRead>) }

impl<'a> Stall<'a> {
    /// The real one stalls where `proc_table` reads a foreground process's command line, which is where the kernel does.
    fn at(bed: &'a mut Bed, pid: i32) -> (Self, &'a dyn PaneRunner) {
        if let On::Tmux(runner) = &mut bed.on { runner.read_through(&SHORT); }
        match &bed.on {
            On::Fake(fake) => { fake.stall_reads(pid); (Self::Fake(fake, pid), &**fake) }
            On::Tmux(tmux) => (Self::Tmux(StalledRead::install(pid)), tmux),
        }
    }

    /// The read did get there, and wasn't only slow.
    async fn was_met(&self) {
        let Self::Tmux(read) = self else { return };
        tokio::time::timeout(PANE_PATIENCE, read.entered.notified()).await.expect("a read reached the stalled process");
    }
}

impl Drop for Stall<'_> {
    fn drop(&mut self) {
        match self { Self::Fake(fake, pid) => fake.release_reads(*pid), Self::Tmux(read) => read.release() }
    }
}

// ---- Panes ----

async fn nothing_opened_is_no_panes(bed: Bed) {
    assert!(bed.runner().panes().await.unwrap().is_empty());
}

async fn an_opened_pane_is_listed_with_its_tags(bed: Bed) {
    let command = bed.command(Act::idle());
    let (worktree, terminal) = (Uuid::now_v7(), Uuid::now_v7());
    let open = Open { worktree, terminal, title: "listed", dir: bed.dir.path(), command: &command, held: false };
    let pane = bed.runner().open(open).await.unwrap();
    let [row] = &bed.runner().panes().await.unwrap()[..] else { panic!("one pane") };
    assert_eq!((row.worktree_id, row.terminal_id), (worktree, terminal));
    assert_eq!((&row.pane_id, &row.window_id), (&pane.id, &pane.window));
    assert!(pane.id.starts_with('%') && pane.window.starts_with('@'), "{pane:?}");
    assert!(!row.dead && row.dead_status.is_none() && row.dead_signal.is_none());
    assert_eq!(bed.runner().life(&pane).await.unwrap(), PaneLife::Live);
    bed.is(row.stamp.pid as i32, ProcessState::Running).await;
}

async fn two_panes_are_told_apart(bed: Bed) {
    let (one, two) = (bed.open(Act::idle()).await, bed.open(Act::lines()).await);
    assert!(one.id != two.id && one.window != two.window);
    bed.runner().send_text(&two, "only here").await.unwrap();
    bed.shows(&two, "only here").await;
    assert!(!bed.text(&one).await.contains("only here"));
    assert!(bed.runner().close(&one).await.unwrap());
    assert_eq!(bed.runner().life(&two).await.unwrap(), PaneLife::Live, "closing one leaves the other");
}

async fn a_command_starts_in_its_directory(bed: Bed) {
    let pane = bed.open(Act::says_where()).await;
    let dir = bed.dir.path().canonicalize().unwrap();
    bed.shows(&pane, dir.file_name().unwrap().to_str().unwrap()).await;
}

/// tmux numbers its panes afresh in every server, so an id alone names nothing.
async fn a_pane_is_live_only_to_its_own_terminal(bed: Bed) {
    let pane = bed.open(Act::idle()).await;
    let other = Pane { terminal: Uuid::now_v7(), ..pane.clone() };
    assert_eq!(bed.runner().life(&other).await.unwrap(), PaneLife::Gone);
    assert_eq!(bed.runner().life(&pane).await.unwrap(), PaneLife::Live);
}

async fn a_finished_command_leaves_a_dead_pane_with_its_status(bed: Bed) {
    let pane = bed.open(Act::exits(7)).await;
    let row = bed.dead(&pane).await;
    assert_eq!((row.dead, row.dead_status, row.dead_signal), (true, Some(7), None));
    bed.shows(&pane, "bye").await;
    bed.shows(&pane, "Pane is dead").await;
}

async fn a_killed_command_leaves_its_signal_and_no_status(bed: Bed) {
    let pane = bed.open(Act::kills_itself()).await;
    let row = bed.dead(&pane).await;
    assert!(row.dead_status.is_none() && row.dead_signal.is_some(), "{row:?}");
}

async fn a_command_the_shell_cannot_find_exits_127(bed: Bed) {
    let command = "no-such-command-anywhere";
    let open = Open { worktree: Uuid::now_v7(), terminal: Uuid::now_v7(), title: "missing", dir: bed.dir.path(), command, held: false };
    let pane = bed.runner().open(open).await.unwrap();
    assert_eq!(bed.dead(&pane).await.dead_status, Some(127));
    bed.shows(&pane, "not found").await;
}

async fn a_closed_pane_is_gone_and_its_program_hung_up(bed: Bed) {
    let pane = bed.open(Act::idle()).await;
    bed.shows(&pane, "ready").await;
    let pid = bed.pid(&pane).await;
    assert!(bed.runner().close(&pane).await.unwrap());
    assert_eq!(bed.runner().life(&pane).await.unwrap(), PaneLife::Gone);
    assert!(bed.row(&pane).await.is_none());
    bed.is(pid, ProcessState::Gone).await;
    assert!(!bed.runner().close(&pane).await.unwrap(), "there is nothing left to close");
}

async fn a_missing_pane_refuses_everything_but_says_it_is_gone(bed: Bed) {
    let (gone, _stays) = (bed.open(Act::idle()).await, bed.open(Act::idle()).await);
    let runner = bed.runner();
    assert!(runner.close(&gone).await.unwrap());
    assert_eq!(runner.life(&gone).await.unwrap(), PaneLife::Gone);
    assert!(runner.send_text(&gone, "x").await.is_err());
    assert!(runner.send_bytes(&gone, b"x").await.is_err());
    assert!(runner.screen(&gone).await.is_err());
    assert!(runner.history(&gone, 10).await.is_err());
    assert!(runner.resize(&gone, 80, 24).await.is_err());
    assert!(runner.respawn(&gone, bed.dir.path(), "true").await.is_err());
}

async fn the_pid_is_the_one_the_pane_lists(bed: Bed) {
    let pane = bed.open(Act::idle()).await;
    bed.shows(&pane, "ready").await;
    assert_eq!(bed.runner().pid(&pane).await.unwrap() as i32, bed.pid(&pane).await);
    assert!(bed.runner().close(&pane).await.unwrap());
    assert!(bed.runner().pid(&pane).await.is_err());
}

async fn a_noted_life_is_its_life(bed: Bed) {
    let (live, ends) = (bed.open(Act::idle()).await, bed.open(Act::exits(3)).await);
    bed.dead(&ends).await;
    let runner = bed.runner();
    for (pane, life) in [(&live, PaneLife::Live), (&ends, PaneLife::Dead)] {
        assert_eq!(runner.life_noted(pane).await.unwrap(), life);
    }
    assert!(runner.close(&ends).await.unwrap());
    assert_eq!(runner.life_noted(&ends).await.unwrap(), PaneLife::Gone);
}

/// A native step closes its agent's window by the terminal's tags, as tmux's own windows are found.
async fn a_window_is_closed_by_its_panes_terminal(bed: Bed) {
    let (pane, other) = (bed.open(Act::idle()).await, bed.open(Act::idle()).await);
    bed.shows(&pane, "ready").await;
    let pid = bed.pid(&pane).await;
    assert!(bed.runner().close_window(&pane).await.unwrap());
    assert_eq!(bed.runner().life(&pane).await.unwrap(), PaneLife::Gone);
    bed.is(pid, ProcessState::Gone).await;
    assert_eq!(bed.runner().life(&other).await.unwrap(), PaneLife::Live, "only its own window");
    assert!(!bed.runner().close_window(&pane).await.unwrap(), "there is no such window left");
}

async fn a_reap_closes_every_pane_and_hangs_up_its_program(bed: Bed) {
    let (one, two) = (bed.open(Act::idle()).await, bed.open(Act::idle()).await);
    bed.shows(&one, "ready").await;
    bed.shows(&two, "ready").await;
    let pids = [bed.pid(&one).await, bed.pid(&two).await];
    bed.runner().reap();
    bed.until("no pane is left", async || bed.runner().panes().await.is_ok_and(|panes| panes.is_empty())).await;
    for pid in pids { bed.is(pid, ProcessState::Gone).await; }
}

async fn keys_typed_at_a_dead_pane_are_taken_and_lost(bed: Bed) {
    let pane = bed.open(Act::exits(0)).await;
    bed.dead(&pane).await;
    bed.runner().send_text(&pane, "into the void").await.expect("tmux takes them");
    assert!(!bed.text(&pane).await.contains("void"));
}

async fn a_respawn_keeps_the_pane_and_replaces_its_program(bed: Bed) {
    let pane = bed.open(Act::idle()).await;
    bed.shows(&pane, "ready").await;
    let before = bed.row(&pane).await.unwrap();
    let command = bed.command(Act::lines());
    bed.runner().respawn(&pane, bed.dir.path(), &command).await.unwrap();
    let after = bed.row(&pane).await.unwrap();
    assert_eq!((&after.pane_id, &after.window_id, after.worktree_id), (&before.pane_id, &before.window_id, before.worktree_id));
    assert_ne!(after.stamp.pid, before.stamp.pid);
    bed.is(before.stamp.pid as i32, ProcessState::Gone).await;
    bed.runner().send_text(&pane, "to the new one\r").await.unwrap();
    bed.until("the new program answers", async || bed.text(&pane).await.matches("to the new one").count() == 2).await;
}

async fn a_respawn_revives_a_dead_pane(bed: Bed) {
    let pane = bed.open(Act::exits(3)).await;
    bed.dead(&pane).await;
    let command = bed.command(Act::idle());
    bed.runner().respawn(&pane, bed.dir.path(), &command).await.unwrap();
    assert_eq!(bed.runner().life(&pane).await.unwrap(), PaneLife::Live);
    bed.shows(&pane, "ready").await;
    assert_eq!(bed.row(&pane).await.unwrap().dead_status, None);
}

// ---- Input ----

async fn a_line_is_read_once_enter_is_typed(bed: Bed) {
    let pane = bed.open(Act::lines()).await;
    bed.shows(&pane, "ready").await;
    bed.runner().send_text(&pane, "hello").await.unwrap();
    bed.shows(&pane, "hello").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(bed.text(&pane).await.matches("hello").count(), 1, "the terminal echoes it; the program has not read it");
    bed.runner().send_bytes(&pane, b"\r").await.unwrap();
    bed.until("the program says it back", async || bed.text(&pane).await.matches("hello").count() == 2).await;
}

async fn a_backspace_edits_the_line_before_it_is_read(bed: Bed) {
    let pane = bed.open(Act::lines()).await;
    bed.shows(&pane, "ready").await;
    bed.runner().send_bytes(&pane, "wrék\x7f\x7fite\r".as_bytes()).await.unwrap();
    bed.until("the edited line twice", async || bed.text(&pane).await.matches("write").count() == 2).await;
}

async fn a_raw_program_gets_every_byte_as_sent(bed: Bed) {
    let pane = bed.open(Act::keys()).await;
    bed.shows(&pane, "ready").await;
    // An arrow, Enter, ctrl-c, ctrl-d and a backspace: nothing between here and the program takes them for its own.
    bed.runner().send_bytes(&pane, b"\x1b[A\r\x03\x04\x7f\x00").await.unwrap();
    bed.shows(&pane, "1b 5b 41 0d 03 04 7f 00").await;
    assert_eq!(bed.runner().life(&pane).await.unwrap(), PaneLife::Live);
}

async fn text_is_characters_and_never_key_names(bed: Bed) {
    let pane = bed.open(Act::keys()).await;
    bed.shows(&pane, "ready").await;
    for text in ["Up", "-l", "é;a"] { bed.runner().send_text(&pane, text).await.unwrap(); }
    bed.shows(&pane, "55 70 2d 6c c3 a9 3b 61").await;
}

/// tmux reads it as the end of its own command. Nothing the daemon types ends so: a paste ends in an escape sequence.
async fn a_last_semicolon_is_lost_from_text_and_kept_in_bytes(bed: Bed) {
    let pane = bed.open(Act::keys()).await;
    bed.shows(&pane, "ready").await;
    bed.runner().send_text(&pane, "a;").await.unwrap();
    bed.runner().send_bytes(&pane, b"b;").await.unwrap();
    bed.shows(&pane, "61 62 3b").await;
}

async fn a_long_paste_arrives_whole_and_in_order(bed: Bed) {
    let pane = bed.open(Act::sums()).await;
    bed.shows(&pane, "ready").await;
    let text: String = (0..6000u32).map(|i| char::from(b'a' + (i * i % 26) as u8)).collect();
    bed.runner().send_bytes(&pane, format!("{text}\n").as_bytes()).await.unwrap();
    bed.shows(&pane, &format!("got 6001 sum {}", acts::sum(format!("{text}\n").as_bytes()))).await;
    // The same as text, which tmux is given in runs.
    let text = format!("é{}", text.repeat(2));
    bed.runner().send_text(&pane, &format!("{text}\n")).await.unwrap();
    bed.shows(&pane, &format!("got 12003 sum {}", acts::sum(format!("{text}\n").as_bytes()))).await;
}

async fn what_is_typed_before_a_program_reads_is_kept_for_it(bed: Bed) {
    let pane = bed.open(Act::reads_late()).await;
    bed.runner().send_text(&pane, "early\r").await.unwrap();
    bed.until("echoed, then said back", async || bed.text(&pane).await.matches("early").count() == 2).await;
    let text = bed.text(&pane).await;
    assert!(text.contains("ready"), "{text:?}");
}

async fn ctrl_c_interrupts_the_program_in_front(bed: Bed) {
    let pane = bed.open(Act::lines()).await;
    bed.shows(&pane, "ready").await;
    bed.runner().send_bytes(&pane, b"\x03").await.unwrap();
    let row = bed.dead(&pane).await;
    assert!(row.dead_status.is_none() && row.dead_signal.is_some(), "{row:?}");
}

async fn ctrl_d_ends_the_input(bed: Bed) {
    let pane = bed.open(Act::lines()).await;
    bed.shows(&pane, "ready").await;
    bed.runner().send_bytes(&pane, b"\x04").await.unwrap();
    assert_eq!(bed.dead(&pane).await.dead_status, Some(0));
}

// ---- The screen ----

async fn a_capture_keeps_its_styles(bed: Bed) {
    let pane = bed.open(Act::styles()).await;
    bed.shows(&pane, "ready").await;
    // Drawn again from the capture, as a client does, so that how the sequences are spelled doesn't matter.
    let mut vt = farcooler_vt::Terminal::new(120, 40);
    vt.feed(bed.runner().screen(&pane).await.unwrap().replace('\n', "\r\n").trim_end().as_bytes());
    let seen = snapshot(&vt);
    let row = seen.rows.iter().find(|row| row.cells[0].ch == 'p').expect("the styled row");
    let at = |ch: char| -> &Cell { row.cells.iter().find(|cell| cell.ch == ch).expect("the styled cell") };
    let plain = at('p');
    assert!(!plain.bold && !plain.inverse && !plain.underline);
    assert!(at('B').bold && at('U').underline && at('V').inverse);
    assert!(at('D').fg != plain.fg && at('D').bg == plain.bg, "dimmed");
    assert!(at('R').fg != plain.fg && at('R').fg != at('D').fg, "red");
    assert!(at('M').bold && at('M').fg != plain.fg && at('M').bg != plain.bg, "bold green on blue");
    assert!(at('e').fg == plain.fg && !at('e').bold, "a reset ends it");
}

async fn the_cursor_is_where_the_program_left_it(bed: Bed) {
    let pane = bed.open(Act::moves_the_cursor()).await;
    bed.shows(&pane, "here").await;
    assert_eq!(bed.runner().cursor(&pane).await.unwrap(), (13, 4));
}

async fn modes_are_the_ones_the_program_set(bed: Bed) {
    let (plain, tui) = (bed.open(Act::idle()).await, bed.open(Act::sets_modes()).await);
    bed.shows(&plain, "ready").await;
    bed.shows(&tui, "ready").await;
    let modes = bed.runner().modes(&plain).await.unwrap();
    assert!(modes.cursor_visible && modes.wrap && !modes.alternate_screen && !modes.application_cursor_keys, "{modes:?}");
    assert!(!modes.mouse_standard && !modes.mouse_button && !modes.mouse_any && !modes.mouse_sgr, "{modes:?}");
    let modes = bed.runner().modes(&tui).await.unwrap();
    assert!(modes.alternate_screen && modes.application_cursor_keys && modes.mouse_button && modes.mouse_sgr, "{modes:?}");
    assert!(!modes.cursor_visible, "{modes:?}");
}

async fn bracketed_paste_is_right_or_unknown(bed: Bed) {
    let (plain, tui) = (bed.open(Act::idle()).await, bed.open(Act::sets_modes()).await);
    bed.shows(&plain, "ready").await;
    bed.shows(&tui, "ready").await;
    assert_ne!(bed.runner().bracketed_paste(&plain).await.unwrap(), Some(true));
    assert_ne!(bed.runner().bracketed_paste(&tui).await.unwrap(), Some(false));
}

async fn what_scrolls_off_the_screen_is_history(bed: Bed) {
    let pane = bed.open(Act::counts_to(60)).await;
    bed.shows(&pane, "line 60").await;
    let line = |text: &str, n: u32| text.lines().any(|line| line.trim_end() == format!("line {n}"));
    let screen = bed.runner().screen(&pane).await.unwrap();
    let all = bed.runner().history(&pane, 1000).await.unwrap();
    assert!(line(&screen, 60) && !line(&screen, 1));
    assert!(line(&all, 1) && !line(&all, 60));
    assert!((1..=60).all(|n| line(&screen, n) != line(&all, n)), "each line is in one of them, and only one");
    // The newest of it, in order.
    let last: Vec<_> = all.lines().rev().take(3).collect();
    let tail = bed.runner().history(&pane, 3).await.unwrap();
    assert_eq!(tail.lines().rev().collect::<Vec<_>>(), last);
}

/// What a log keeps of a pane: as much history as asked for, then the screen, with no styles.
async fn a_tail_is_the_newest_history_then_the_screen_as_plain_text(bed: Bed) {
    let pane = bed.open(Act::counts_to(60)).await;
    bed.shows(&pane, "line 60").await;
    let line = |text: &str, n: u32| text.lines().any(|line| line.trim_end() == format!("line {n}"));
    let screen = bed.runner().screen(&pane).await.unwrap();
    let top = (1..=60).find(|&n| line(&screen, n)).expect("the screen shows a line");
    assert!(top > 6, "enough scrolled off: {top}");
    let tail = bed.runner().tail(&pane, 5).await.unwrap();
    assert!((top - 5..=60).all(|n| line(&tail, n)), "{tail}");
    assert!(!line(&tail, top - 6), "{tail}");
    let order: Vec<u32> = tail.lines().filter_map(|line| line.trim_end().strip_prefix("line ")?.parse().ok()).collect();
    assert!(order.windows(2).all(|pair| pair[0] < pair[1]), "{order:?}");
    let styled = bed.open(Act::styles()).await;
    bed.shows(&styled, "ready").await;
    let tail = bed.runner().tail(&styled, 10).await.unwrap();
    assert!(tail.contains("plain B D U V R M end") && !tail.contains('\x1b'), "{tail:?}");
}

async fn output_is_what_the_program_writes_until_its_pane_closes(bed: Bed) {
    use tokio::io::AsyncReadExt;
    let pane = bed.open(Act::lines()).await;
    bed.shows(&pane, "ready").await;
    let mut output = bed.runner().output(&pane).await.unwrap();
    let written = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let reading = tokio::spawn({
        let written = written.clone();
        async move {
            let mut chunk = [0u8; 4096];
            loop {
                match output.read(&mut chunk).await {
                    Ok(0) | Err(_) => return,
                    Ok(n) => written.lock().unwrap().extend_from_slice(&chunk[..n]),
                }
            }
        }
    });
    // tmux's fanout subscribes a reader a moment after it connects, and what the program writes in that moment
    // isn't in the stream (`PaneRunner::output`), so the line is said again until the stream carries it.
    let heard = || String::from_utf8_lossy(&written.lock().unwrap()).contains("heard");
    let mut said = 0;
    while !heard() {
        assert!(said < 50, "the stream never carried a line the pane said back");
        said += 1;
        bed.runner().send_text(&pane, "heard").await.unwrap();
        bed.runner().send_bytes(&pane, b"\r").await.unwrap();
        bed.until("the line said back", async || bed.text(&pane).await.matches("heard").count() >= 2 * said).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(bed.runner().close(&pane).await.unwrap());
    tokio::time::timeout(PANE_PATIENCE, reading).await.expect("it ends with its pane").unwrap();
}

/// tmux has no way to say "nothing above the screen". Whoever puts a history above a screen must ask for its size first,
/// or that row is there twice.
async fn with_nothing_scrolled_off_history_is_the_top_row(bed: Bed) {
    let pane = bed.open(Act::idle()).await;
    bed.shows(&pane, "ready").await;
    assert_eq!(bed.row(&pane).await.unwrap().stamp.history, 0);
    assert_eq!(bed.runner().history(&pane, 10).await.unwrap(), "ready\n");
}

async fn a_resize_reaches_the_program(bed: Bed) {
    let pane = bed.open(Act::says_its_size()).await;
    bed.shows(&pane, "ready").await;
    bed.runner().resize(&pane, 91, 27).await.unwrap();
    bed.shows(&pane, "27 91").await;
    let row = bed.row(&pane).await.unwrap();
    assert_eq!((row.columns, row.rows), (91, 27));
}

async fn a_title_is_the_one_the_program_set(bed: Bed) {
    let pane = bed.open(Act::titles_itself()).await;
    bed.shows(&pane, "ready").await;
    assert_eq!(bed.row(&pane).await.unwrap().title, "hard at work");
}

// ---- Processes ----

async fn a_panes_program_is_in_front_on_its_terminal(bed: Bed) {
    let pane = bed.open(Act::idle()).await;
    let row = bed.row(&pane).await.unwrap();
    let (pid, tty) = (row.stamp.pid as i32, row.tty.trim_start_matches("/dev/").to_owned());
    // The shell becomes the program, so it is the pane's own process.
    bed.until("the program in front", async || {
        bed.table().await.iter().any(|p| p.pid == pid && p.tty == tty && p.foreground && p.args == "sleep 600")
    }).await;
}

async fn a_child_is_in_its_parents_group(bed: Bed) {
    let pane = bed.open(Act::has_a_child()).await;
    let (parent, child) = (bed.pid(&pane).await, bed.number(&pane, "child").await);
    let table = bed.table().await;
    let found = table.iter().find(|p| p.pid == child).expect("the child is in the table");
    assert_eq!((found.parent, found.group), (parent, parent));
    assert!(found.foreground);
}

async fn a_process_that_ended_is_gone(bed: Bed) {
    let pane = bed.open(Act::lines()).await;
    bed.shows(&pane, "ready").await;
    let pid = bed.pid(&pane).await;
    assert_eq!(bed.runner().process_state(pid).await, ProcessState::Running);
    bed.runner().send_bytes(&pane, b"\x04").await.unwrap();
    bed.is(pid, ProcessState::Gone).await;
    assert_eq!(bed.runner().process_state(i32::MAX - 7).await, ProcessState::Gone, "a pid no process has");
}

/// ov-1540: a read of the process table that was only slow was taken for an agent that had gone, and the message for it
/// was dropped. A read that isn't done in time is no answer at all.
async fn a_slow_process_read_is_unread_and_never_a_process_gone(mut bed: Bed) {
    let pane = bed.open(Act::idle()).await;
    bed.shows(&pane, "ready").await;
    let pid = bed.pid(&pane).await;
    let (stall, runner) = Stall::at(&mut bed, pid);
    assert_eq!(runner.processes().await, None, "unread, and not a table without the process");
    stall.was_met().await;
    assert_eq!(runner.process_state(pid).await, ProcessState::Running);
    assert_eq!(runner.life(&pane).await.unwrap(), PaneLife::Live);
    drop(stall);
    bed.until("the next read answers", async || {
        bed.runner().processes().await.is_some_and(|table| table.iter().any(|process| process.pid == pid))
    }).await;
}

// ---- Freezing and ending ----

async fn only_a_held_pane_is_frozen_or_ended(bed: Bed) {
    let pane = bed.open(Act::ticks()).await;
    let at = bed.number(&pane, "tick").await;
    assert_eq!(bed.runner().freeze(&pane).await, Freeze::NotHeld);
    assert_eq!(bed.runner().group(&pane).await, None);
    assert!(!bed.runner().thaw(&pane).await && !bed.runner().end(&pane).await);
    bed.until("it ticks on", async || bed.number(&pane, "tick").await > at).await;
}

async fn a_held_pane_is_never_respawned(bed: Bed) {
    let pane = bed.hold(Act::idle()).await;
    bed.shows(&pane, "ready").await;
    let (pid, command) = (bed.pid(&pane).await, bed.command(Act::lines()));
    assert!(bed.runner().respawn(&pane, bed.dir.path(), &command).await.is_err());
    assert_eq!(bed.pid(&pane).await, pid);
    assert_eq!(bed.runner().process_state(pid).await, ProcessState::Running);
}

async fn a_freeze_stops_the_whole_group_and_not_its_hold(bed: Bed) {
    let pane = bed.hold(Act::has_a_child()).await;
    let child = bed.number(&pane, "child").await;
    let (hold, group) = (bed.pid(&pane).await, bed.runner().group(&pane).await.expect("the agent's group"));
    assert_ne!(hold, group, "the hold stays out of the group it signals");
    let members = bed.members(group).await;
    assert!(members.contains(&group) && members.contains(&child) && !members.contains(&hold), "{members:?}");
    bed.freeze(&pane).await;
    // At once, with nothing to wait for: the freeze has seen each of them stop.
    for pid in members { assert_eq!(bed.runner().process_state(pid).await, ProcessState::Stopped, "{pid}"); }
    assert_eq!(bed.runner().process_state(hold).await, ProcessState::Running);
    assert_eq!(bed.runner().life(&pane).await.unwrap(), PaneLife::Live, "a frozen agent's pane is not a dead one");
}

async fn a_thaw_undoes_every_freeze_before_it(bed: Bed) {
    let pane = bed.hold(Act::ticks()).await;
    bed.number(&pane, "tick").await;
    bed.freeze(&pane).await;
    bed.freeze(&pane).await;
    // What it had written may still be on its way to the screen.
    tokio::time::sleep(Duration::from_millis(100)).await;
    let at = bed.number(&pane, "tick").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(bed.number(&pane, "tick").await, at, "a frozen agent does nothing");
    assert!(bed.runner().thaw(&pane).await);
    bed.until("it ticks on", async || bed.number(&pane, "tick").await > at).await;
}

async fn keys_typed_at_a_frozen_agent_wait_for_the_thaw(bed: Bed) {
    let pane = bed.hold(Act::keys()).await;
    bed.shows(&pane, "ready").await;
    bed.freeze(&pane).await;
    bed.runner().send_text(&pane, "ab").await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!bed.text(&pane).await.contains("61"));
    assert!(bed.runner().thaw(&pane).await);
    bed.shows(&pane, "61 62").await;
}

/// ov-1504: a stop that lands on a shell's `vfork` child before it execs leaves the shell waiting in the kernel for a
/// stopped child. It can't stop, so the group never settled and the pause was refused.
async fn a_freeze_settles_a_group_caught_between_vfork_and_exec(bed: Bed) {
    let pane = bed.hold(Act::is_wedged()).await;
    let group = bed.runner().group(&pane).await.expect("the agent's group");
    let mut members = Vec::new();
    bed.until("the child stopped before its exec", async || {
        members = bed.members(group).await;
        let mut stopped = 0;
        for &pid in &members { stopped += usize::from(bed.runner().process_state(pid).await == ProcessState::Stopped); }
        stopped == 1
    }).await;
    assert!(members.len() >= 3, "the agent, the parent and its child: {members:?}");
    assert!(!bed.text(&pane).await.contains("released"), "its parent still waits for it");
    assert_eq!(bed.runner().freeze(&pane).await, Freeze::Frozen);
    for pid in bed.members(group).await { assert_eq!(bed.runner().process_state(pid).await, ProcessState::Stopped, "{pid}"); }
    assert!(bed.runner().thaw(&pane).await);
    bed.shows(&pane, "released").await;
    for pid in members { bed.is(pid, ProcessState::Running).await; }
}

/// The same race met by chance: this shell starts a command every few milliseconds.
async fn every_freeze_of_a_shell_starting_commands_settles(bed: Bed) {
    let pane = bed.hold(Act::ticks()).await;
    let group = bed.runner().group(&pane).await.expect("the agent's group");
    for _ in 0..8 {
        let at = bed.number(&pane, "tick").await;
        bed.freeze(&pane).await;
        for pid in bed.members(group).await {
            // A command that was already exiting may finish doing so: it runs nothing more.
            let state = bed.runner().process_state(pid).await;
            assert!(matches!(state, ProcessState::Stopped | ProcessState::Gone), "{pid} {state:?}");
        }
        assert!(bed.runner().thaw(&pane).await);
        bed.until("it ticks on", async || bed.number(&pane, "tick").await > at).await;
    }
}

/// ov-1732: agents run their commands in sessions of their own.
async fn a_freeze_reaches_what_left_the_group(bed: Bed) {
    let pane = bed.hold(Act::has_a_stray()).await;
    let stray = bed.number(&pane, "stray").await;
    let group = bed.runner().group(&pane).await.expect("the agent's group");
    bed.until("it leads a group of its own", async || {
        bed.table().await.iter().any(|p| p.pid == stray && p.group == stray && p.tty == "??")
    }).await;
    assert!(!bed.members(group).await.contains(&stray));
    // Not promised by the first freeze that settles, so ask again as the gate's next sweep does.
    bed.until("the stray stops", async || {
        bed.freeze(&pane).await;
        bed.runner().process_state(stray).await == ProcessState::Stopped
    }).await;
    assert!(bed.runner().thaw(&pane).await);
    bed.is(stray, ProcessState::Running).await;
}

async fn an_agent_that_catches_its_end_goes_its_own_way(bed: Bed) {
    let pane = bed.hold(Act::says_goodbye()).await;
    bed.shows(&pane, "ready").await;
    assert!(bed.runner().end(&pane).await);
    assert_eq!(bed.dead(&pane).await.dead_status, Some(3), "the agent's own status, through its hold");
    bed.shows(&pane, "goodbye").await;
}

async fn an_agent_that_ignores_its_end_is_killed(bed: Bed) {
    let pane = bed.hold(Act::is_stubborn()).await;
    bed.shows(&pane, "ready").await;
    let group = bed.runner().group(&pane).await.expect("the agent's group");
    assert!(bed.runner().end(&pane).await);
    assert!(bed.members(group).await.is_empty());
    assert_eq!(bed.dead(&pane).await.dead_status, Some(128 + libc::SIGKILL));
}

async fn a_frozen_agent_can_be_ended(bed: Bed) {
    let pane = bed.hold(Act::says_goodbye()).await;
    bed.shows(&pane, "ready").await;
    bed.freeze(&pane).await;
    assert!(bed.runner().end(&pane).await);
    assert_eq!(bed.dead(&pane).await.dead_status, Some(3), "it ran again to handle its end");
    assert_eq!(bed.runner().freeze(&pane).await, Freeze::Ended);
    assert_eq!(bed.runner().group(&pane).await, None);
    assert!(!bed.runner().thaw(&pane).await);
    assert!(bed.runner().end(&pane).await, "ending again finds it ended");
}

/// ov-1816.
async fn ending_takes_what_left_the_group_too(bed: Bed) {
    let pane = bed.hold(Act::has_a_stray()).await;
    let stray = bed.number(&pane, "stray").await;
    bed.until("the hold ended everything", async || bed.runner().end(&pane).await).await;
    assert_eq!(bed.runner().process_state(stray).await, ProcessState::Gone);
    bed.dead(&pane).await;
}

async fn a_held_agents_own_exit_is_its_panes(bed: Bed) {
    let pane = bed.hold(Act::lines()).await;
    bed.shows(&pane, "ready").await;
    let hold = bed.pid(&pane).await;
    bed.runner().send_bytes(&pane, b"\x04").await.unwrap();
    assert_eq!(bed.dead(&pane).await.dead_status, Some(0));
    bed.is(hold, ProcessState::Gone).await;
    assert_eq!(bed.runner().freeze(&pane).await, Freeze::Ended);
}

async fn closing_a_held_pane_ends_its_agent(bed: Bed) {
    let pane = bed.hold(Act::has_a_child()).await;
    let child = bed.number(&pane, "child").await;
    let pids: BTreeSet<_> = [bed.pid(&pane).await, bed.runner().group(&pane).await.unwrap(), child].into();
    assert!(bed.runner().close(&pane).await.unwrap());
    for pid in pids { bed.is(pid, ProcessState::Gone).await; }
}

/// ov-1734: a hold killed with its agent's stray still running leaves its socket, which refuses, and what recovery reads
/// there names the stray until it ends.
async fn a_killed_hold_is_cleared_only_once_what_it_left_has_gone(bed: Bed) {
    let bed = bed.with_holds();
    let pane = bed.hold(Act::has_a_stray()).await;
    let stray = bed.number(&pane, "stray").await;
    let hold = bed.hold_pid(&pane).await;
    let socket = pane.hold.clone().expect("a held pane");
    // A real hold writes down what it has seen under it on a clock of its own.
    if matches!(bed.on, On::Tmux(_)) { tokio::time::sleep(Duration::from_secs(2)).await; }
    bed.kill(hold);
    bed.until("its socket refuses", async || std::os::unix::net::UnixStream::connect(&socket).is_err()).await;
    let look = || bed.runner().dead_hold(&socket).unwrap_or_else(|| crate::native_hold::record::clear_dead(&socket)).unwrap();
    let why = match look() {
        Dead::Waiting(why) => why,
        Dead::Cleared => panic!("cleared, with the stray still to wait for"),
        Dead::Unproved => panic!("unproved: the socket is there: {}", socket.exists()),
    };
    assert!(why.contains(&format!("(PID {stray})")), "{why}");
    assert!(socket.exists());
    bed.kill(stray);
    bed.until("the dead hold is cleared", async || matches!(look(), Dead::Cleared)).await;
    assert!(!socket.exists());
}

/// ov-2085: on macOS a pane's own process only relays to the hold. When it is killed the hold lives on, so nothing is
/// left for recovery to find: the terminal's hangup ends the agent, and the hold ends what that left and then itself.
#[tokio::test]
async fn a_killed_relay_leaves_its_hold_to_end_everything() {
    let bed = Bed::relayed();
    let pane = bed.hold(Act::has_a_stray()).await;
    let stray = bed.number(&pane, "stray").await;
    let (relay, hold) = (bed.pid(&pane).await, bed.hold_pid(&pane).await);
    assert_ne!(relay, hold);
    let socket = pane.hold.clone().expect("a held pane");
    bed.kill(relay);
    bed.until("the hold removes its socket", async || !socket.exists()).await;
    for pid in [stray, hold] { bed.is(pid, ProcessState::Gone).await; }
    assert!(matches!(crate::native_hold::record::clear_dead(&socket).unwrap(), Dead::Unproved), "no dead hold to clear");
}

// ---- A native step's runner (ov-1858) ----

/// A step's holds listen where its receipts and recovery look for them, and its launch waits for one to answer.
#[tokio::test]
async fn a_step_runner_holds_its_pane_at_the_steps_socket() {
    let scratch = farcooler_core::scratch::short("sr");
    let dir = scratch.to_path_buf();
    let tmux = TmuxServer::in_dir(&format!("rc-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    let hold = crate::test_binary::daemon_binary().expect("build farcoolerd before this test");
    let runner = TmuxRunner::for_step(tmux, Some(hold), dir.clone());
    let terminal = Uuid::now_v7();
    let open = Open { worktree: terminal, terminal, title: "step", dir: &dir, command: "read -r go; echo went; exec sleep 600", held: true };
    let pane = runner.open(open).await.unwrap();
    let socket = crate::pane_runner::hold_socket(&dir, terminal);
    assert_eq!(pane.hold.as_ref(), Some(&socket));
    assert_eq!(crate::native_hold::ask(&socket, "ready", Duration::from_secs(5)).await, crate::native_hold::Answer::Said("ready".into()));
    runner.send_text(&pane, "\n").await.unwrap();
    assert!(runner.end(&pane).await);
    runner.reap();
}

/// ov-1947: what a review's key is given by. A process started under a pane's agent (its hook) was started under the
/// pane; one an earlier pane's agent left behind, in a session of its own with its parent gone, is not, though it is
/// the same user's and knows the same socket. Nor is the daemon, nor the pane's own program.
#[tokio::test]
async fn only_what_a_panes_agent_started_was_started_under_it() {
    let scratch = farcooler_core::scratch::short("su");
    let dir = scratch.to_path_buf();
    let tmux = TmuxServer::in_dir(&format!("rc-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    let hold = crate::test_binary::daemon_binary().expect("build farcoolerd before this test");
    let runner = TmuxRunner::for_step(tmux, Some(hold), dir.clone());
    let pid = |name: &str| -> i32 { std::fs::read_to_string(dir.join(name)).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0) };
    let open = |terminal, command| Open { worktree: terminal, terminal, title: "step", dir: &dir, command, held: true };
    // The first launch's agent leaves a process behind as a daemon does, and goes on. By perl: macOS has no `setsid(1)`.
    let first = runner.open(open(Uuid::now_v7(), "read -r go; ( perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' sh -c 'echo $$ > left; exec sleep 600' & ); exec sleep 600")).await.unwrap();
    runner.send_text(&first, "\n").await.unwrap();
    // The second launch's agent starts a child, as claude starts a hook.
    let second = runner.open(open(Uuid::now_v7(), "read -r go; echo $$ > agent; sh -c 'echo $$ > hook; exec sleep 600' & wait")).await.unwrap();
    runner.send_text(&second, "\n").await.unwrap();
    let until = std::time::Instant::now() + PANE_PATIENCE;
    while [pid("left"), pid("agent"), pid("hook")].contains(&0) && std::time::Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let (left, agent, hook) = (pid("left"), pid("agent"), pid("hook"));
    assert!(left > 0 && agent > 0 && hook > 0, "{left} {agent} {hook}");
    assert!(runner.started_under(&second, hook).await, "the agent's hook");
    assert!(runner.started_under(&second, agent).await, "the agent");
    assert!(!runner.started_under(&second, left).await, "what the first launch left");
    assert!(!runner.started_under(&first, hook).await, "another pane's hook");
    assert!(!runner.started_under(&second, std::process::id() as i32).await, "the daemon");
    let program = runner.pid(&second).await.unwrap() as i32;
    assert!(!runner.started_under(&second, program).await, "the pane's own program");
    // A pane that is gone started nothing that is left.
    assert!(runner.end(&second).await);
    assert!(!runner.started_under(&second, hook).await, "a pane that ended");
    // SAFETY: `kill` takes no pointers; `left` is the process this test's pane left, which nothing has reaped.
    unsafe { libc::kill(left, libc::SIGKILL); }
    assert!(runner.end(&first).await);
    runner.reap();
}

/// Without `farcoolerd` there is nothing to hold an agent, so a held pane isn't opened, and the step's receipt says why.
#[tokio::test]
async fn a_step_runner_without_its_hold_opens_nothing_held() {
    let dir = farcooler_core::scratch::dir("step-runner-unheld");
    let tmux = TmuxServer::in_dir(&format!("rc-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    let runner = TmuxRunner::for_step(tmux, None, dir.clone());
    let terminal = Uuid::now_v7();
    let open = Open { worktree: terminal, terminal, title: "step", dir: &dir, command: "true", held: true };
    assert_eq!(runner.open(open).await, Err(crate::pane_runner::Unopened::Window(super::NO_HOLD.to_owned())));
    assert!(runner.panes().await.unwrap().is_empty(), "no window was made");
}

/// A stand-in for `farcooler-hold` that runs `body` with the hold's socket as `$2`, for a launch whose hold
/// misbehaves in one exact way.
fn stand_in_hold(dir: &std::path::Path, body: &str) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join("hold");
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

/// Outside a step, an agent that ended at once may have taken its hold with it before it ever answered: the exit
/// it left beside the hold's socket is the hold's answer, so the launch doesn't wait out every ask.
#[tokio::test]
async fn a_held_agent_that_ends_before_its_hold_answers_is_opened() {
    let dir = farcooler_core::scratch::dir("runner-ended-at-once");
    let tmux = TmuxServer::in_dir(&format!("rc-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    let hold = stand_in_hold(&dir, r#"printf 3 > "${2%.sock}.exit"; exit 3"#);
    let runner = TmuxRunner::new(tmux, hold, dir.clone());
    let terminal = Uuid::now_v7();
    let open = Open { worktree: terminal, terminal, title: "ended", dir: &dir, command: "true", held: true };
    let started = std::time::Instant::now();
    let pane = runner.open(open).await.expect("an agent that ended is opened, with its exit");
    assert!(started.elapsed() < Duration::from_secs(5), "it waited out the asks: {:?}", started.elapsed());
    assert_eq!(crate::native_hold::settled_exit(pane.hold.as_ref().unwrap()), Some(3));
    runner.reap();
}

/// A step's launch waits for its own hold to say `ready` and takes nothing else for it: not an exit an earlier attempt
/// left beside a socket not yet bound, and not any other word a hold says.
#[tokio::test]
async fn a_steps_launch_takes_only_its_holds_ready() {
    async fn launch(name: &str, before: impl FnOnce(&std::path::Path)) -> Result<Pane, crate::pane_runner::Unopened> {
        // Short: a hold's socket is bound in it, and the landing gate's own `$TMPDIR` is long.
        let scratch = farcooler_core::scratch::short(name);
        let dir = scratch.to_path_buf();
        let tmux = TmuxServer::in_dir(&format!("rc-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
        let runner = TmuxRunner::for_step(tmux, Some(stand_in_hold(&dir, "exec sleep 600")), dir.clone());
        let terminal = Uuid::now_v7();
        before(&crate::pane_runner::hold_socket(&dir, terminal));
        let opened = runner.open(Open { worktree: terminal, terminal, title: "step", dir: &dir, command: "true", held: true }).await;
        runner.reap();
        opened
    }
    let stale = launch("sx", |socket| std::fs::write(socket.with_extension("exit"), "0").unwrap());
    let ended = launch("se", |socket| {
        // A hold that answers, but never `ready`: as one whose agent has already ended says `ended`.
        let listener = std::os::unix::net::UnixListener::bind(socket).unwrap();
        std::thread::spawn(move || {
            use std::io::{BufRead, Write};
            for stream in listener.incoming().flatten() {
                let mut line = String::new();
                let _ = std::io::BufReader::new(&stream).read_line(&mut line);
                let _ = (&stream).write_all(b"ended\n");
            }
        });
    });
    let (stale, ended) = tokio::join!(stale, ended);
    assert_eq!(stale, Err(crate::pane_runner::Unopened::Hold), "an earlier attempt's exit");
    assert_eq!(ended, Err(crate::pane_runner::Unopened::Hold), "a word that isn't ready");
}

/// A nudge is a job run on the runner's own server, whose exit makes a tmux that lost a pane's exit reap it (3.4);
/// the watch view is served from that same server.
#[tokio::test]
async fn a_nudge_runs_a_job_on_the_runners_server() {
    let dir = farcooler_core::scratch::dir("runner-nudge");
    let tmux = TmuxServer::in_dir(&format!("rc-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    let runner = TmuxRunner::unheld(tmux.clone());
    assert_eq!(runner.tmux().map(TmuxServer::socket), Some(tmux.socket()));
    let terminal = Uuid::now_v7();
    runner.open(Open { worktree: terminal, terminal, title: "nudged", dir: &dir, command: "sleep 600", held: false }).await.unwrap();
    let jobs = || tmux.call_counts().get("run-shell").copied().unwrap_or(0);
    let before = jobs();
    runner.nudge().await;
    assert_eq!(jobs(), before + 1);
    runner.reap();
}
