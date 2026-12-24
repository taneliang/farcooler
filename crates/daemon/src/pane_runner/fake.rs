//! [`FakeRunner`]: panes, processes and holds kept in memory, on tokio's clock (ov-1796).
//!
//! A pane's command is not run. It names a [`Program`] the test registered with [`FakeRunner::programs`]: a closure that
//! is told what happens to its process ([`Event`]) and acts through [`Os`]. Everything under the program is modelled:
//! the terminal (its line discipline and its screen), process groups, signals and their dispositions, a `vfork`
//! parent that can't stop, and the hold.
//!
//! Nothing runs in the background. Each call first plays what fell due since the last one, in order, at the time it
//! was due; so under tokio's paused clock a test is exact, and the same every time.
//!
//! A program never blocks: what would (an agent's hook waiting for the daemon's answer, a `git commit`) it hands to
//! [`Os::away`], which does it on a thread and says so with [`Event::Done`]. [`script`] writes all this as one async
//! function. [`FakeRunner::for_step`] runs a native step whole, its holds answering at their real sockets (ov-1859).

mod hold;
pub(crate) mod script;
mod screen;

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::task::{Context, Poll};
use std::time::Duration;

use async_trait::async_trait;
use farcooler_core::inventory::{ScreenStamp, TaggedPane};
use farcooler_core::{DomainError, Result, SCHEMA_VERSION};
use farcooler_tmux::PaneLife;
use farcooler_tmux::windows::PaneModes;
use tokio::io::{AsyncRead, ReadBuf};
use tokio::sync::mpsc;
use tokio::time::Instant;
use uuid::Uuid;

use crate::native_hold::Leftover;
use crate::native_hold::record::Dead;
use super::{Beside, Command, Freeze, Open, Output, Pane, PaneRunner, Process, ProcessState, Unopened};
use screen::Screen;

/// What a process is told.
#[derive(Debug)]
pub(crate) enum Event {
    /// It starts.
    Start,
    /// What it read from its terminal, once it asked to ([`Os::read`]): a line with its newline, or, in raw mode, what
    /// one call sent. Empty is end of file.
    Input(Vec<u8>),
    /// The time it asked for with [`Os::after`] has passed.
    Timer,
    /// A signal it said it catches ([`Os::catch`]).
    Signal(i32),
    /// What it handed to [`Os::away`] is done.
    Done,
}

/// What a process runs. It goes on living after each event until it calls [`Os::exit`] or a signal ends it.
pub(crate) type Program = Box<dyn FnMut(Event, &mut Os<'_>) + Send>;

type Find = Box<dyn Fn(&str) -> Option<Program> + Send>;

/// How long a `vfork` child takes to exec. Until then its parent waits in the kernel.
const EXEC: Duration = Duration::from_millis(1);
/// How long a read of the process table is waited for, as `process_reads` does on an idle host.
const READ: Duration = Duration::from_millis(500);
/// As `native_hold::GRACE`, and `leftovers::GRACE` and `leftovers::KILL` there.
const GROUP_GRACE: Duration = Duration::from_secs(1);
const STRAY_GRACE: Duration = Duration::from_secs(2);
const STRAY_KILL: Duration = Duration::from_secs(4);
/// More events than this in one call is a program that never lets time pass.
const TOO_MANY: usize = 100_000;

/// No real process has these: above any `pid_max`. So a pid of the fake's that reaches the kernel names nobody, and no
/// two fakes in a test share one.
static NEXT_PID: AtomicI32 = AtomicI32::new(5_000_000);

pub(crate) struct FakeRunner {
    world: Mutex<World>,
    /// For a native step ([`FakeRunner::for_step`]): where its holds listen, and its terminal, which tags its server.
    step: Option<(PathBuf, Uuid)>,
    me: Weak<FakeRunner>,
}

impl FakeRunner {
    pub(crate) fn new() -> Self { Self::with_step(None, Weak::new()) }

    /// The runner of one native step, as `TmuxRunner::for_step` is: its holds answer at the sockets that step's receipts
    /// and recovery know, in `root`, and its panes carry the tags of `terminal`'s private server.
    pub(crate) fn for_step(root: PathBuf, terminal: Uuid) -> Arc<Self> {
        Arc::new_cyclic(|me| Self::with_step(Some((root, terminal)), me.clone()))
    }

    fn with_step(step: Option<(PathBuf, Uuid)>, me: Weak<Self>) -> Self {
        let now = Instant::now();
        let (done, finished) = std::sync::mpsc::channel();
        Self { step, me, world: Mutex::new(World {
            began: now, time: now, next_pane: 0, programs: Vec::new(), procs: BTreeMap::new(),
            panes: BTreeMap::new(), stalled: HashSet::new(), done, finished, ended: BTreeMap::new(), killed: Vec::new(), below_3_7: false,
        }) }
    }

    /// What `pid` is doing now, and [`FakeRunner::kill`] for a signal from outside: a test's `ps` and `kill`.
    pub(crate) fn state_of(&self, pid: i32) -> ProcessState {
        self.with(|world| match world.procs.get(&pid) {
            Some(proc) if proc.stopped => ProcessState::Stopped,
            Some(_) => ProcessState::Running,
            None => ProcessState::Gone,
        })
    }
    pub(crate) fn alive(&self) -> usize { self.with(|world| world.procs.len()) }
    pub(crate) fn kill(&self, pid: i32, signal: i32) { self.with(|world| world.signal(pid, signal)); }

    /// Run what `find` gives for a pane's command. The newest is asked first. A command nothing answers for behaves as
    /// one the shell can't find.
    pub(crate) fn programs(&self, find: impl Fn(&str) -> Option<Program> + Send + 'static) {
        self.with(|world| world.programs.push(Box::new(find)));
    }

    /// Run what `make` makes wherever a pane is opened with exactly `command`.
    pub(crate) fn program(&self, command: &str, make: impl Fn() -> Program + Send + 'static) {
        let command = command.to_owned();
        self.programs(move |asked| (asked == command).then(&make));
    }

    /// Hold every read of the process table at `pid`, as the kernel does for a process still in exec, until
    /// [`FakeRunner::release_reads`].
    pub(crate) fn stall_reads(&self, pid: i32) { self.with(|world| world.stalled.insert(pid)); }
    pub(crate) fn release_reads(&self, pid: i32) { self.with(|world| world.stalled.remove(&pid)); }
    /// Act as a tmux older than 3.7 (Ubuntu 24.04's 3.4): it can't say whether a pane asked for bracketed paste.
    pub(crate) fn as_tmux_below_3_7(&self) { self.with(|world| world.below_3_7 = true); }

    fn with<T>(&self, act: impl FnOnce(&mut World) -> T) -> T {
        // A program that panicked has already failed its test; let the others say what they saw.
        let mut world = self.world.lock().unwrap_or_else(PoisonError::into_inner);
        let now = Instant::now();
        world.play(now);
        let out = act(&mut world);
        world.play(now);
        out
    }

    fn on<T>(&self, pane: &Pane, act: impl FnOnce(&mut PaneState) -> T) -> Result<T> {
        self.with(|world| world.panes.get_mut(&pane.id).map(act)).ok_or(DomainError::TmuxUnavailable)
    }
}

struct World {
    began: Instant,
    /// The time of the event being played.
    time: Instant,
    next_pane: u32,
    programs: Vec<Find>,
    procs: BTreeMap<i32, Proc>,
    /// By tmux pane id.
    panes: BTreeMap<String, PaneState>,
    stalled: HashSet<i32>,
    /// Who has had something done for it by [`Os::away`].
    done: std::sync::mpsc::Sender<i32>,
    finished: std::sync::mpsc::Receiver<i32>,
    /// The holds that have ended: their agent's status, and whether it ended by itself.
    ended: BTreeMap<i32, (i32, bool)>,
    /// The holds that were killed, and so proved nothing.
    killed: Vec<Killed>,
    /// Like a tmux older than 3.7, which renders `#{pane_bracketed_paste}` as nothing.
    below_3_7: bool,
}

#[derive(Clone, Copy, Debug)]
enum Exit { Code(i32), Signal(i32) }

struct Proc {
    parent: i32,
    group: i32,
    /// The pane whose terminal it is on.
    tty: Option<String>,
    args: String,
    /// Out of its place only while it handles an event.
    program: Option<Program>,
    caught: HashSet<i32>,
    ignored: HashSet<i32>,
    reads: bool,
    timer: Option<Instant>,
    inbox: VecDeque<Event>,
    /// Signals it hasn't taken yet, which go before anything else.
    signals: VecDeque<i32>,
    stopped: bool,
    /// A SIGSTOP that reached it while it waited on a `vfork` child: it stops when it runs again.
    stop_pending: bool,
    /// The `vfork` child it waits for.
    waits_for: Option<i32>,
    /// When it execs, while it still hasn't.
    execs: Option<Instant>,
    /// When it could last run again: what fell due before that happens then.
    runs_from: Instant,
    exit: Option<Exit>,
    hold: Option<Hold>,
    /// What claude's session registry would say of it: its turn is over.
    turn_over: bool,
    /// The CPU time it has used, with that of the children it has reaped.
    cpu: Duration,
}

/// What a hold that was killed had under it.
struct Killed {
    socket: PathBuf,
    leader: i32,
    below: HashSet<i32>,
}

struct Hold {
    leader: i32,
    /// Where it listens, and beside which it writes what it did.
    socket: PathBuf,
    /// The leader's status, as a shell reports it.
    code: Option<i32>,
    /// It was asked to end its agent while that still ran, so the status is no exit of the agent's own.
    ended_early: bool,
    ending: Option<Instant>,
    /// When the group was first found empty.
    emptied: Option<Instant>,
    /// The next of its steps against what is left, so that each is taken once.
    step: u8,
    /// What a freeze stopped outside the group.
    strays: HashSet<i32>,
}

struct PaneState {
    pane: Pane,
    worktree: Uuid,
    /// Where its command started.
    dir: PathBuf,
    /// The process tmux started.
    pid: i32,
    tty: String,
    screen: Screen,
    raw: bool,
    /// The terminal's foreground group.
    foreground: i32,
    /// The line being typed, in cooked mode.
    line: Vec<u8>,
    /// What was typed and not read yet, a read at a time.
    typed: VecDeque<Vec<u8>>,
    activity: u64,
    dead: Option<Exit>,
    /// Each reader of what its programs write.
    outputs: Vec<mpsc::UnboundedSender<Vec<u8>>>,
}

impl PaneState {
    fn fresh(&mut self, pid: i32) {
        let (columns, rows) = self.screen.size();
        self.screen = Screen::new(columns, rows);
        (self.pid, self.foreground, self.raw, self.dead) = (pid, pid, false, None);
        self.line.clear();
        self.typed.clear();
    }

    /// What a program writes: the terminal turns a newline into a return and a newline, unless it is raw.
    fn write(&mut self, text: &str) {
        let text = if self.raw { text.to_owned() } else { text.replace('\n', "\r\n") };
        self.screen.feed(text.as_bytes());
        self.outputs.retain(|output| output.send(text.as_bytes().to_vec()).is_ok());
    }
}

impl Proc {
    fn can_run(&self) -> bool { !self.stopped && self.waits_for.is_none() }

    /// When the next thing that happens to it is due, if it could run.
    fn due(&self, time: Instant) -> Option<Instant> {
        if let Some(hold) = &self.hold { return hold.due(); }
        if let Some(at) = self.execs { return Some(at.max(self.runs_from)); }
        if !self.signals.is_empty() || !self.inbox.is_empty() { return Some(time); }
        self.timer.map(|at| at.max(self.runs_from))
    }
}

impl Hold {
    fn due(&self) -> Option<Instant> {
        match (self.emptied, self.step) {
            (None, 0) => self.ending.map(|at| at + GROUP_GRACE),
            (Some(at), 0 | 1) => Some(at + STRAY_GRACE),
            (Some(at), 2) => Some(at + STRAY_KILL),
            _ => None,
        }
    }
}

impl World {
    /// Play everything due by `now`, each at its own time.
    fn play(&mut self, now: Instant) {
        while let Ok(pid) = self.finished.try_recv() {
            if let Some(proc) = self.procs.get_mut(&pid) { proc.inbox.push_back(Event::Done); }
        }
        for _ in 0..TOO_MANY {
            self.tend_holds();
            let due = self.procs.iter().filter(|(_, p)| p.can_run())
                .filter_map(|(&pid, p)| Some((p.due(self.time)?, pid)))
                .filter(|&(at, _)| at <= now).min();
            let Some((at, pid)) = due else {
                self.time = self.time.max(now);
                return;
            };
            self.time = self.time.max(at);
            self.happen(pid);
        }
        panic!("more than {TOO_MANY} events by one call: a program never lets time pass");
    }

    /// The next thing due for `pid`.
    fn happen(&mut self, pid: i32) {
        let proc = self.procs.get_mut(&pid).expect("a process with something due");
        if proc.hold.is_some() { return self.press_on(pid); }
        if proc.execs.take().is_some() { return self.let_go(pid); }
        let event = if let Some(signal) = proc.signals.pop_front() {
            if proc.ignored.contains(&signal) { return; }
            if !proc.caught.contains(&signal) {
                if !matches!(signal, libc::SIGCHLD | libc::SIGWINCH | libc::SIGCONT) { self.die(pid, Exit::Signal(signal)); }
                return;
            }
            Event::Signal(signal)
        } else if let Some(event) = proc.inbox.pop_front() {
            event
        } else {
            proc.timer = None;
            Event::Timer
        };
        let Some(mut program) = proc.program.take() else { return };
        program(event, &mut Os { world: self, pid });
        let Some(proc) = self.procs.get_mut(&pid) else { return };
        proc.program = Some(program);
        if let Some(exit) = proc.exit { self.die(pid, exit); }
    }

    /// `child` execs or ends, so a parent waiting for that runs again.
    fn let_go(&mut self, child: i32) {
        let time = self.time;
        for parent in self.procs.values_mut().filter(|p| p.waits_for == Some(child)) {
            parent.waits_for = None;
            parent.runs_from = time;
            parent.stopped |= std::mem::take(&mut parent.stop_pending);
        }
    }

    fn start(&mut self, parent: i32, group: Option<i32>, tty: Option<String>, args: &str, program: Program) -> i32 {
        let pid = NEXT_PID.fetch_add(1, Ordering::Relaxed);
        self.procs.insert(pid, Proc {
            parent, group: group.unwrap_or(pid), tty, args: args.to_owned(), program: Some(program), caught: HashSet::new(),
            ignored: HashSet::new(), reads: false, timer: None, inbox: VecDeque::from([Event::Start]), signals: VecDeque::new(),
            stopped: false, stop_pending: false, waits_for: None, execs: None, runs_from: self.time, exit: None, hold: None,
            turn_over: false, cpu: Duration::ZERO,
        });
        pid
    }

    /// Start `command` in `pane`'s terminal, under a hold if the pane is held. The pid tmux would give the pane.
    fn launch(&mut self, pane: &Pane, command: &str) -> i32 {
        let program = self.programs.iter().rev().find_map(|find| find(command)).unwrap_or_else(|| not_found(command));
        let tty = Some(pane.id.clone());
        let args = format!("sh -c {command}");
        if pane.hold.is_none() { return self.start(1, None, tty, &args, program); }
        let hold = self.start(1, None, tty.clone(), &format!("farcoolerd --native-hold -- {args}"), Box::new(|_, _| {}));
        let leader = self.start(hold, None, tty, &args, program);
        let held = self.procs.get_mut(&hold).expect("the hold just started");
        held.inbox.clear();
        let socket = pane.hold.clone().expect("a held pane");
        // As `native_hold` does, clear what an earlier hold at this socket wrote, then record this one.
        for extension in ["exit", "cleanup", "leftovers"] { let _ = std::fs::remove_file(socket.with_extension(extension)); }
        crate::native_hold::record::write_for_a_fake(&socket, hold, leader);
        held.hold = Some(Hold { leader, socket, code: None, ended_early: false, ending: None, emptied: None, step: 0, strays: HashSet::new() });
        hold
    }

    fn signal(&mut self, pid: i32, signal: i32) {
        let time = self.time;
        let Some(proc) = self.procs.get_mut(&pid) else { return };
        match signal {
            libc::SIGKILL => self.die(pid, Exit::Signal(signal)),
            libc::SIGSTOP if proc.waits_for.is_some() => proc.stop_pending = true,
            libc::SIGSTOP => proc.stopped = true,
            libc::SIGCONT => {
                if std::mem::take(&mut proc.stopped) { proc.runs_from = time; }
                proc.stop_pending = false;
            }
            // A hangup, or a SIGTERM, has the hold end its agent.
            _ if proc.hold.is_some() => {
                if matches!(signal, libc::SIGHUP | libc::SIGTERM) { self.ask_to_end(pid); }
            }
            _ => proc.signals.push_back(signal),
        }
    }

    fn group(&self, group: i32) -> Vec<i32> {
        self.procs.iter().filter(|(_, p)| p.group == group).map(|(&pid, _)| pid).collect()
    }

    fn signal_group(&mut self, group: i32, signal: i32) {
        for pid in self.group(group) { self.signal(pid, signal); }
    }

    fn die(&mut self, pid: i32, exit: Exit) {
        if let Some(hold) = self.procs.get(&pid).and_then(|p| p.hold.as_ref()).filter(|_| !self.ended.contains_key(&pid)) {
            let (socket, leader) = (hold.socket.clone(), hold.leader);
            let below = self.procs.keys().copied().filter(|&of| self.descends(of, pid)).collect();
            self.killed.push(Killed { socket, leader, below });
        }
        let Some(proc) = self.procs.remove(&pid) else { return };
        self.let_go(pid);
        // An orphan goes to the hold above it, which is a subreaper, or to init.
        let mut heir = proc.parent;
        while self.procs.get(&heir).is_some_and(|above| above.hold.is_none()) { heir = self.procs[&heir].parent; }
        if !self.procs.contains_key(&heir) { heir = 1; }
        for orphan in self.procs.values_mut().filter(|p| p.parent == pid) { orphan.parent = heir; }
        if let Some(parent) = self.procs.get_mut(&proc.parent) {
            // Reaped at once, and the kernel gives the parent its time.
            parent.cpu += proc.cpu;
            match &mut parent.hold {
                Some(hold) if hold.leader == pid => hold.code = Some(match exit { Exit::Code(code) => code, Exit::Signal(s) => 128 + s }),
                Some(_) => {}
                None => parent.signals.push_back(libc::SIGCHLD),
            }
        }
        let Some(pane) = proc.tty.and_then(|id| self.panes.get_mut(&id)).filter(|pane| pane.pid == pid) else { return };
        pane.dead = Some(exit);
        // As tmux draws a pane it keeps: everything up a line, and why at the bottom.
        let (_, rows) = pane.screen.size();
        let why = match exit { Exit::Code(code) => format!("status {code}"), Exit::Signal(signal) => format!("signal {signal}") };
        pane.screen.feed(format!("\x1b[r\x1b[{rows};1H\n\x1b[0mPane is dead ({why})\r").as_bytes());
        // The session's leader has gone, so the kernel hangs up the terminal.
        let foreground = pane.foreground;
        self.signal_group(foreground, libc::SIGHUP);
    }

    /// tmux lets go of the terminal of what runs in `pane`.
    fn hang_up(&mut self, pid: i32, foreground: i32) {
        self.signal(pid, libc::SIGHUP);
        if foreground != pid { self.signal_group(foreground, libc::SIGHUP); }
    }

    /// Everything descended from the hold `pid` that left its agent's group.
    fn strays(&self, pid: i32) -> Vec<i32> {
        let Some(hold) = self.procs.get(&pid).and_then(|p| p.hold.as_ref()) else { return Vec::new() };
        self.procs.iter().filter(|&(&of, p)| p.group != hold.leader && self.descends(of, pid)).map(|(&of, _)| of).collect()
    }

    fn descends(&self, mut of: i32, from: i32) -> bool {
        while let Some(proc) = self.procs.get(&of) {
            if proc.parent == from { return true; }
            of = proc.parent;
        }
        false
    }

    /// What a killed hold at `socket` left alive: its agent's group, and what was under it.
    fn left_by(&self, socket: &Path) -> Vec<Leftover> {
        let Some(killed) = self.killed.iter().rev().find(|killed| killed.socket == socket) else { return Vec::new() };
        self.procs.iter()
            .filter(|&(&pid, p)| p.group == killed.leader || killed.below.contains(&pid)
                || killed.below.iter().any(|&above| self.descends(pid, above)))
            .map(|(&pid, p)| Leftover { pid, command: p.args.clone(), started: None }).collect()
    }

    fn named(&self, pids: &[i32]) -> Vec<Leftover> {
        pids.iter().filter_map(|&pid| Some(Leftover { pid, command: self.procs.get(&pid)?.args.clone(), started: None })).collect()
    }

    fn table(&self) -> Vec<Process> {
        self.procs.iter().map(|(&pid, proc)| {
            let pane = proc.tty.as_ref().and_then(|id| self.panes.get(id));
            let foreground = pane.is_some_and(|pane| pane.foreground == proc.group);
            Process {
                pid, parent: proc.parent, group: proc.group, tty: pane.map_or_else(|| "??".into(), |pane| pane.tty.clone()),
                foreground, args: if foreground { proc.args.clone() } else { String::new() },
            }
        }).collect()
    }

    fn hold_of(&mut self, pane: &Pane) -> Option<(i32, &mut Hold)> {
        pane.hold.as_ref()?;
        let pid = self.panes.get(&pane.id)?.pid;
        Some((pid, self.procs.get_mut(&pid)?.hold.as_mut()?))
    }

    fn group_stopped(&self, group: i32) -> bool { self.group(group).iter().all(|pid| self.procs[pid].stopped) }

    /// Stop what the hold `pid` has outside its agent's group, and remember it for [`World::thaw`].
    fn stop_strays(&mut self, pid: i32) {
        for stray in self.strays(pid) {
            if self.procs[&stray].stopped { continue; }
            self.signal(stray, libc::SIGSTOP);
            if let Some(hold) = self.procs.get_mut(&pid).and_then(|p| p.hold.as_mut()) { hold.strays.insert(stray); }
        }
    }

    /// Let the hold `pid`'s agent go on, and what a stop found outside its group.
    fn thaw(&mut self, pid: i32) {
        let Some(hold) = self.procs.get_mut(&pid).and_then(|p| p.hold.as_mut()) else { return };
        let (leader, strays) = (hold.leader, std::mem::take(&mut hold.strays));
        for stray in strays { self.signal(stray, libc::SIGCONT); }
        self.signal_group(leader, libc::SIGCONT);
    }

    fn ask_to_end(&mut self, pid: i32) {
        let time = self.time;
        let alive = self.procs.get(&pid).and_then(|p| p.hold.as_ref()).is_some_and(|hold| self.procs.contains_key(&hold.leader));
        let Some(hold) = self.procs.get_mut(&pid).and_then(|p| p.hold.as_mut()) else { return };
        if hold.ending.is_some() { return; }
        hold.ending = Some(time);
        hold.ended_early = alive;
        let (leader, strays) = (hold.leader, std::mem::take(&mut hold.strays));
        for stray in strays { self.signal(stray, libc::SIGCONT); }
        self.signal_group(leader, libc::SIGCONT);
        self.signal_group(leader, libc::SIGTERM);
    }

    /// Each hold ends its group when its agent has exited, and itself once nothing is left.
    fn tend_holds(&mut self) {
        let holds: Vec<_> = self.procs.iter().filter_map(|(&pid, p)| Some((pid, p.hold.as_ref()?.leader))).collect();
        for (pid, leader) in holds {
            if !self.procs.contains_key(&leader) { self.ask_to_end(pid); }
            let (empty, strays, time) = (self.group(leader).is_empty(), self.strays(pid), self.time);
            let hold = self.procs.get_mut(&pid).and_then(|p| p.hold.as_mut()).expect("a hold");
            if !empty { continue; }
            hold.emptied.get_or_insert(time);
            if strays.is_empty() {
                let code = hold.code.unwrap_or_default();
                self.ended.insert(pid, (code, !hold.ended_early));
                self.die(pid, Exit::Code(code));
            }
        }
    }

    /// The hold `pid` has waited long enough: kill what is left of the group, or ask and then kill the strays.
    fn press_on(&mut self, pid: i32) {
        let strays = self.strays(pid);
        let hold = self.procs.get_mut(&pid).and_then(|p| p.hold.as_mut()).expect("a hold");
        let leader = hold.leader;
        let socket = hold.socket.clone();
        if hold.emptied.is_none() {
            hold.step = 1;
            // What it had to kill, as `native_hold::end` writes it down.
            let killed = self.named(&self.group(leader));
            if !killed.is_empty() { write_json(&socket.with_extension("cleanup"), &killed); }
            return self.signal_group(leader, libc::SIGKILL);
        }
        let kill = hold.step == 2;
        hold.step = if kill { 3 } else { 2 };
        // Named before the signal, as `native_hold::leftovers` does: a command line goes with its process.
        if !kill {
            let record = serde_json::json!({ "stopped": self.named(&strays), "left": [] });
            write_json(&socket.with_extension("leftovers"), &record);
        }
        for stray in strays {
            if kill { self.signal(stray, libc::SIGKILL); continue; }
            self.signal(stray, libc::SIGTERM);
            self.signal(stray, libc::SIGCONT);
        }
    }

    /// Bytes typed into a pane, through its terminal.
    fn typed(&mut self, id: &str, bytes: &[u8]) {
        let seconds = self.time.duration_since(self.began).as_secs();
        let Some(pane) = self.panes.get_mut(id).filter(|pane| pane.dead.is_none()) else { return };
        pane.activity = seconds;
        let mut signals = Vec::new();
        if pane.raw {
            pane.typed.push_back(bytes.to_vec());
        } else {
            for &byte in bytes {
                match byte {
                    b'\r' | b'\n' => {
                        pane.line.push(b'\n');
                        pane.typed.push_back(std::mem::take(&mut pane.line));
                        pane.screen.feed(b"\r\n");
                    }
                    0x03 | 0x1c => {
                        pane.line.clear();
                        pane.typed.clear();
                        pane.screen.feed(if byte == 0x03 { b"^C" } else { b"^\\" });
                        signals.push(if byte == 0x03 { libc::SIGINT } else { libc::SIGQUIT });
                    }
                    // End of file at the start of a line; anywhere else, what is typed so far.
                    0x04 => pane.typed.push_back(std::mem::take(&mut pane.line)),
                    0x7f => {
                        // A character at a time, however many bytes it has.
                        while let Some(last) = pane.line.pop() {
                            if last & 0xc0 != 0x80 { pane.screen.feed(b"\x08 \x08"); break; }
                        }
                    }
                    _ => {
                        pane.line.push(byte);
                        match byte {
                            0x09 | 0x20.. => pane.screen.feed(&[byte]),
                            _ => pane.screen.feed(&[b'^', byte + 0x40]),
                        }
                    }
                }
            }
        }
        let foreground = pane.foreground;
        for signal in signals { self.signal_group(foreground, signal); }
        self.offer(id);
    }

    /// Give what was typed to a foreground process that reads, if there is one yet.
    fn offer(&mut self, id: &str) {
        let Some(pane) = self.panes.get_mut(id) else { return };
        let reader = self.procs.values_mut()
            .rfind(|p| p.reads && p.group == pane.foreground && p.tty.as_deref() == Some(id));
        if let Some(reader) = reader { reader.inbox.extend(pane.typed.drain(..).map(Event::Input)); }
    }
}

fn write_json(path: &Path, what: &impl serde::Serialize) {
    // A plain fake's sockets are nowhere, and nothing reads what its holds did.
    let _ = std::fs::write(path, serde_json::to_vec(what).expect("a record"));
}

/// What the shell does with a command it can't find.
fn not_found(command: &str) -> Program {
    let said = format!("sh: 1: {command}: not found\n");
    Box::new(move |_, os| {
        os.say(&said);
        os.exit(127);
    })
}

/// What a [`Program`] can do, as the process it runs in.
pub(crate) struct Os<'a> { world: &'a mut World, pid: i32 }

impl Os<'_> {
    fn proc(&mut self) -> &mut Proc { self.world.procs.get_mut(&self.pid).expect("the running process") }

    fn pane(&mut self) -> Option<&mut PaneState> {
        let id = self.proc().tty.clone()?;
        self.world.panes.get_mut(&id)
    }

    pub(crate) fn pid(&self) -> i32 { self.pid }

    /// Write to the terminal, escape sequences and all.
    pub(crate) fn say(&mut self, text: &str) {
        let seconds = self.world.time.duration_since(self.world.began).as_secs();
        if let Some(pane) = self.pane() {
            pane.activity = seconds;
            pane.write(text);
        }
    }

    /// Read what is typed, from now on, what was typed before this included.
    pub(crate) fn read(&mut self) {
        self.proc().reads = true;
        if let Some(id) = self.proc().tty.clone() { self.world.offer(&id); }
    }

    /// Take keys as they come and draw them itself, as a TUI does: no echo, no line editing, no signals.
    pub(crate) fn raw(&mut self) {
        if let Some(pane) = self.pane() { pane.raw = true; }
    }

    /// The directory its pane's command started in.
    pub(crate) fn dir(&mut self) -> PathBuf { self.pane().map_or_else(PathBuf::new, |pane| pane.dir.clone()) }

    /// The terminal's columns and rows.
    pub(crate) fn size(&mut self) -> (u16, u16) { self.pane().map_or((0, 0), |pane| pane.screen.size()) }

    /// Have [`Event::Timer`] after `wait`, in place of any earlier one.
    pub(crate) fn after(&mut self, wait: Duration) {
        let at = self.world.time + wait;
        self.proc().timer = Some(at);
    }

    pub(crate) fn catch(&mut self, signal: i32) { self.proc().caught.insert(signal); }
    pub(crate) fn ignore(&mut self, signal: i32) { self.proc().ignored.insert(signal); }

    /// Become another command line, as `exec` does.
    pub(crate) fn becomes(&mut self, args: &str) { args.clone_into(&mut self.proc().args); }

    /// Say what claude's session registry would: whether its turn is over.
    pub(crate) fn turn_over(&mut self, over: bool) { self.proc().turn_over = over; }

    /// Use this much more CPU time.
    pub(crate) fn works(&mut self, cpu: Duration) { self.proc().cpu += cpu; }

    pub(crate) fn exit(&mut self, code: i32) { self.proc().exit = Some(Exit::Code(code)); }

    /// Start a child in this process's group.
    pub(crate) fn spawn(&mut self, args: &str, program: Program) -> i32 {
        let (group, tty) = (self.proc().group, self.proc().tty.clone());
        self.world.start(self.pid, Some(group), tty, args, program)
    }

    /// Start a child in a session of its own, as an agent's tool shell is: out of the group, and with no terminal.
    pub(crate) fn spawn_session(&mut self, args: &str, program: Program) -> i32 {
        self.world.start(self.pid, None, None, args, program)
    }

    /// Start a child as a shell starts a command, with `vfork`: this process can't run, or stop, until the child execs.
    pub(crate) fn vfork(&mut self, args: &str, program: Program) -> i32 {
        let child = self.spawn(args, program);
        let at = self.world.time + EXEC;
        self.world.procs.get_mut(&child).expect("the child just started").execs = Some(at);
        self.proc().waits_for = Some(child);
        child
    }

    /// Do `job`, which may block, on a thread of its own, and go on at once: [`Event::Done`] says it is finished. The
    /// fake's lock isn't held meanwhile, so a job may wait on the daemon. Stopping or ending this process doesn't stop
    /// the job.
    pub(crate) fn away(&mut self, job: impl FnOnce() + Send + 'static) {
        let (pid, done) = (self.pid, self.world.done.clone());
        std::thread::spawn(move || {
            // Told even when the job panicked, so the program isn't left waiting for it.
            struct Tell(i32, std::sync::mpsc::Sender<i32>);
            impl Drop for Tell { fn drop(&mut self) { let _ = self.1.send(self.0); } }
            let _tell = Tell(pid, done);
            job();
        });
    }

    pub(crate) fn kill(&mut self, pid: i32, signal: i32) {
        // Its own end waits for it to return, as this process is in the middle of an event.
        if pid == self.pid && signal == libc::SIGKILL { self.proc().exit = Some(Exit::Signal(signal)); } else { self.world.signal(pid, signal); }
    }
}

#[async_trait]
impl PaneRunner for FakeRunner {
    async fn open(&self, open: Open<'_>) -> std::result::Result<Pane, Unopened> {
        let pane = self.with(|world| {
            let number = world.next_pane;
            world.next_pane += 1;
            let hold = open.held.then(|| match &self.step {
                Some((root, _)) => super::hold_socket(root, open.terminal),
                None => PathBuf::from(format!("/fake/{}.sock", open.terminal.simple())),
            });
            let pane = Pane { id: format!("%{number}"), window: format!("@{number}"), terminal: open.terminal, hold };
            world.panes.insert(pane.id.clone(), PaneState {
                pane: pane.clone(), worktree: open.worktree, dir: open.dir.to_owned(), pid: 0, tty: format!("fake/{number}"), screen: Screen::new(120, 40),
                raw: false, foreground: 0, line: Vec::new(), typed: VecDeque::new(), activity: 0, dead: None,
                outputs: Vec::new(),
            });
            world.settle_in(&pane, open.command);
            (pane.clone(), world.panes[&pane.id].pid)
        });
        let (pane, pid) = pane;
        if let (Some(socket), Some(me), true) = (&pane.hold, self.me.upgrade(), self.step.is_some()) {
            hold::serve(&me, pid, socket.clone());
        }
        Ok(pane)
    }

    async fn panes(&self) -> Result<Vec<TaggedPane>> {
        Ok(self.with(|world| {
            world.panes.values().map(|pane| {
                let (columns, rows) = pane.screen.size();
                let (cursor, history) = (pane.screen.cursor(), pane.screen.history_size());
                let front = world.procs.get(&pane.foreground).map_or("", |p| p.args.as_str());
                let front = front.split(' ').next().unwrap_or_default().rsplit('/').next().unwrap_or_default();
                TaggedPane {
                    daemon_id: self.step.as_ref().map_or_else(Uuid::nil, |(_, terminal)| *terminal), worktree_id: pane.worktree, terminal_id: pane.pane.terminal, schema_version: SCHEMA_VERSION,
                    pane_id: pane.pane.id.clone(), window_id: pane.pane.window.clone(), columns: columns.into(), rows: rows.into(),
                    left: 0, top: 0, window_active: true, pane_active: true, zoomed: false, tty: format!("/dev/{}", pane.tty),
                    dead: pane.dead.is_some(),
                    dead_status: pane.dead.and_then(|exit| match exit { Exit::Code(code) => Some(code), Exit::Signal(_) => None }),
                    dead_signal: pane.dead.and_then(|exit| match exit { Exit::Signal(signal) => Some(signal.to_string()), Exit::Code(_) => None }),
                    command: front.to_owned(), title: pane.screen.title.clone(),
                    stamp: ScreenStamp { activity: pane.activity as _, history, cursor, pid: pane.pid as u32 },
                }
            }).collect()
        }))
    }

    async fn life(&self, pane: &Pane) -> Result<PaneLife> {
        Ok(self.with(|world| match world.panes.get(&pane.id) {
            Some(found) if found.pane.terminal == pane.terminal => {
                if found.dead.is_some() { PaneLife::Dead } else { PaneLife::Live }
            }
            _ => PaneLife::Gone,
        }))
    }

    async fn pid(&self, pane: &Pane) -> Result<u32> { self.on(pane, |pane| pane.pid as u32) }

    /// A scripted agent runs in this test's own process, and its hooks with it: a live pane's agent is this process,
    /// and a process of any other number was started by nothing here.
    async fn started_under(&self, pane: &Pane, pid: i32) -> bool {
        matches!(self.life(pane).await, Ok(PaneLife::Live)) && pid == std::process::id() as i32
    }

    async fn send_text(&self, pane: &Pane, text: &str) -> Result<()> {
        // tmux takes the last `;` of an argument for the end of a command.
        self.send_bytes(pane, text.strip_suffix(';').unwrap_or(text).as_bytes()).await
    }

    async fn send_bytes(&self, pane: &Pane, bytes: &[u8]) -> Result<()> {
        self.with(|world| {
            if !world.panes.contains_key(&pane.id) { return Err(DomainError::TmuxUnavailable); }
            if !bytes.is_empty() { world.typed(&pane.id, bytes); }
            Ok(())
        })
    }

    async fn screen(&self, pane: &Pane) -> Result<String> { self.on(pane, |pane| pane.screen.visible()) }
    async fn history(&self, pane: &Pane, lines: u32) -> Result<String> { self.on(pane, |pane| pane.screen.history(lines)) }
    async fn tail(&self, pane: &Pane, lines: u32) -> Result<String> {
        self.on(pane, |pane| {
            let screen = pane.screen.visible();
            let plain = |text: &str| strip_sgr(text).lines().map(str::trim_end).collect::<Vec<_>>().join("\n");
            match pane.screen.history_size() {
                0 => plain(&screen) + "\n",
                _ => plain(&pane.screen.history(lines)) + "\n" + &plain(&screen) + "\n",
            }
        })
    }

    async fn output(&self, pane: &Pane) -> Result<Output> {
        let (send, written) = mpsc::unbounded_channel();
        self.on(pane, |pane| pane.outputs.push(send))?;
        Ok(Box::new(Written { written, chunk: Vec::new(), at: 0 }))
    }

    async fn cursor(&self, pane: &Pane) -> Result<(u32, u32)> { self.on(pane, |pane| pane.screen.cursor()) }
    async fn modes(&self, pane: &Pane) -> Result<PaneModes> { self.on(pane, |pane| pane.screen.modes()) }
    async fn bracketed_paste(&self, pane: &Pane) -> Result<Option<bool>> {
        let below_3_7 = self.with(|world| world.below_3_7);
        self.on(pane, |pane| (!below_3_7).then(|| pane.screen.bracketed_paste()))
    }

    async fn resize(&self, pane: &Pane, columns: u32, rows: u32) -> Result<()> {
        let (Ok(columns), Ok(rows)) = (columns.try_into(), rows.try_into()) else { return Err(DomainError::TmuxUnavailable) };
        self.with(|world| {
            let pane = world.panes.get_mut(&pane.id).ok_or(DomainError::TmuxUnavailable)?;
            if pane.screen.size() == (columns, rows) { return Ok(()); }
            pane.screen.resize(columns, rows);
            let foreground = pane.foreground;
            world.signal_group(foreground, libc::SIGWINCH);
            Ok(())
        })
    }

    async fn respawn(&self, pane: &Pane, dir: &Path, command: &str) -> Result<()> {
        if pane.hold.is_some() { return Err(DomainError::InvalidArgument { what: "held pane" }); }
        self.with(|world| {
            let found = world.panes.get_mut(&pane.id).ok_or(DomainError::TmuxUnavailable)?;
            let (pid, foreground) = (found.pid, found.foreground);
            // What is hung up no longer has this terminal, and its end is not the pane's.
            found.pid = 0;
            dir.clone_into(&mut found.dir);
            for proc in world.procs.values_mut().filter(|p| p.tty.as_ref() == Some(&pane.id)) { proc.tty = None; }
            world.hang_up(pid, foreground);
            world.settle_in(pane, command);
            Ok(())
        })
    }

    async fn close(&self, pane: &Pane) -> Result<bool> {
        Ok(self.with(|world| {
            let Some(closed) = world.panes.remove(&pane.id) else { return false };
            world.hang_up(closed.pid, closed.foreground);
            true
        }))
    }

    async fn close_window(&self, pane: &Pane) -> Result<bool> {
        let id = self.with(|world| world.panes.values().find(|found| found.pane.terminal == pane.terminal).map(|found| found.pane.clone()));
        match id { Some(found) => self.close(&found).await, None => Ok(false) }
    }

    fn reap(&self) {
        self.with(|world| {
            for closed in std::mem::take(&mut world.panes).into_values() { world.hang_up(closed.pid, closed.foreground); }
        });
    }

    fn in_foreground(&self, tty: &str) -> Option<Vec<Process>> {
        let tty = tty.strip_prefix("/dev/").unwrap_or(tty);
        Some(self.with(|world| world.table().into_iter().filter(|p| p.foreground && p.tty == tty).collect()))
    }
    fn turn_over(&self, pid: i32) -> Option<bool> {
        Some(self.with(|world| world.procs.get(&pid).is_some_and(|p| p.turn_over)))
    }
    fn beside(&self, pane: &Pane) -> Option<Beside> {
        self.with(|world| {
            let (hold, leader) = world.hold_of(pane).map(|(pid, hold)| (pid, hold.leader))?;
            let commands = world.procs.iter().filter(|&(&pid, _)| pid != leader && world.descends(pid, hold))
                .map(|(&pid, p)| Command { pid, cpu: p.cpu, args: p.args.clone() }).collect();
            Some(Beside { commands, orphans: world.procs.get(&hold)?.cpu })
        })
    }
    fn dead_hold(&self, socket: &Path) -> Option<std::io::Result<Dead>> {
        Some(crate::native_hold::record::clear_dead_of(socket, |_| Some(self.with(|world| world.left_by(socket)))))
    }

    async fn processes(&self) -> Option<Vec<Process>> {
        if self.with(|world| world.stalled.iter().any(|pid| world.procs.contains_key(pid))) {
            tokio::time::sleep(READ).await;
            return None;
        }
        Some(self.with(|world| world.table()))
    }

    async fn process_state(&self, pid: i32) -> ProcessState {
        self.state_of(pid)
    }

    async fn group(&self, pane: &Pane) -> Option<i32> { self.with(|world| Some(world.hold_of(pane)?.1.leader)) }

    /// The hold's own way to stop a group (`native_hold::stop`), over the fake's processes: a stop that has not taken
    /// after five looks is let go and tried again, or a shell caught in `vfork` would never settle (ov-1504).
    async fn freeze(&self, pane: &Pane) -> Freeze {
        if pane.hold.is_none() { return Freeze::NotHeld; }
        for look in 1..=100 {
            let stopped = self.with(|world| {
                let leader = world.hold_of(pane)?.1.leader;
                world.signal_group(leader, libc::SIGSTOP);
                Some(world.group_stopped(leader))
            });
            match stopped {
                None => return Freeze::Ended,
                Some(true) => {
                    self.with(|world| {
                        let Some((hold, _)) = world.hold_of(pane) else { return };
                        world.stop_strays(hold);
                    });
                    return Freeze::Frozen;
                }
                Some(false) => tokio::time::sleep(Duration::from_millis(10)).await,
            }
            if look % 5 == 0 && look < 100 {
                self.with(|world| {
                    let leader = world.hold_of(pane).map(|(_, hold)| hold.leader);
                    if let Some(leader) = leader { world.signal_group(leader, libc::SIGCONT); }
                });
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
        Freeze::Unsettled
    }

    async fn thaw(&self, pane: &Pane) -> bool {
        self.with(|world| {
            let Some((hold, _)) = world.hold_of(pane) else { return false };
            world.thaw(hold);
            true
        })
    }

    async fn end(&self, pane: &Pane) -> bool {
        if pane.hold.is_none() { return false; }
        let running = || self.with(|world| {
            let hold = world.hold_of(pane).map(|(pid, _)| pid);
            if let Some(pid) = hold { world.ask_to_end(pid); }
            hold.is_some()
        });
        // Everything left is killed within this, so what is still there then can't be.
        for _ in 0..1000 {
            if !running() { return true; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }
}

impl World {
    /// Start `command` in a pane that is new or has just been emptied.
    fn settle_in(&mut self, pane: &Pane, command: &str) {
        let pid = self.launch(pane, command);
        // A held agent leads the terminal's foreground group, and not the hold.
        let front = self.procs[&pid].hold.as_ref().map_or(pid, |hold| hold.leader);
        let state = self.panes.get_mut(&pane.id).expect("the pane it was asked for");
        state.fresh(pid);
        state.foreground = front;
    }
}

/// What a pane's programs write, as [`FakeRunner::output`] gives it: it ends when the pane closes.
struct Written {
    written: mpsc::UnboundedReceiver<Vec<u8>>,
    chunk: Vec<u8>,
    at: usize,
}

impl AsyncRead for Written {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        loop {
            if self.at < self.chunk.len() {
                let n = buf.remaining().min(self.chunk.len() - self.at);
                buf.put_slice(&self.chunk[self.at..self.at + n]);
                self.at += n;
                return Poll::Ready(Ok(()));
            }
            match self.written.poll_recv(cx) {
                Poll::Ready(Some(chunk)) => (self.chunk, self.at) = (chunk, 0),
                Poll::Ready(None) => return Poll::Ready(Ok(())),
                Poll::Pending => return Poll::Pending,
            }
        }
    }
}

/// `text` without its SGR sequences, as tmux captures without `-e`.
fn strip_sgr(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() { if c.is_ascii_alphabetic() { break; } }
            continue;
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
#[path = "fake_tests.rs"]
mod tests;
