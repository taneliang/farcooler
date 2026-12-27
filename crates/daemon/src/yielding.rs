//! Builders and native reviews pause while a landing gate runs, and resume after (ov-1214, ov-1829).
//!
//! A gate that shares ten cores with four builders and their compilers ran 40 minutes at load 40. Niceness can't
//! be taken back without privilege, so a builder is paused with SIGSTOP and resumed with SIGCONT instead. The
//! engine records each builder's process group (or its native agent's hold) while it runs, and each landing gate
//! while it runs. A builder yields even while it holds or waits for the machine-wide heavy-job lock: whoever
//! waits passes a stopped holder (`scripts/heavy_lock.py`, ov-1732, ov-1736). Only a ticket in an older temp-folder queue,
//! which the gate may not see as stopped, keeps its builder running.
//! A step's own scripts/heavy runs no longer take that lock (ov-1845): it is for people's terminals and lane-gate.py.
//! The marked red-main fix keeps running, in its build and in its review.
//! A builder that holds Cargo's package-cache lock, or any lock a running process waits for, runs on until it lets
//! go (`held_locks`, ov-2068), and the landing's record names it. The next sweep pauses it.
//! A review compiles and tests as a build does, so it is recorded here as one: below, a builder is either.
//! When the last gate ends every automatically paused builder is continued. A pause is written to disk, so
//! a daemon that died mid-gate continues what it had stopped when it starts again.
mod heavy_queue;
mod held_locks;
#[cfg(test)]
pub(crate) use heavy_queue::NAME as TEST_QUEUE_NAME;

use std::collections::BTreeMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use crate::clock::Clock;

/// How long a gate's admission waits for the stops to take effect, and how often it looks.
const SETTLE: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_millis(10);
/// How often a running gate stops again.
const SWEEP: Duration = Duration::from_millis(500);

/// What a build's or a review's run says while a gate holds it stopped.
pub(crate) const PAUSED_FOR_LANDING: &str = "This step is paused for a landing check. It continues when the check ends.";

/// What a builder's processes are found by.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) enum Target {
    /// A process group the engine created, led by `pid`, which started at `started` (so a recycled pid is never ours).
    Group { pid: u32, started: String },
    // Read pre-hold records without sending signals to their tty or PID.
    Tty(String),
    Native { tty: String, supervisor: u32, started: String },
    /// The socket of the hold that alone signals the native agent's group.
    Hold(PathBuf),
}

/// A builder, and whether the orchestrator has paused it by hand (ov-1205). A builder may be stopped by a gate,
/// by hand, or by both. It is continued when neither pause remains.
/// `held_for` and `held_since` count the time a gate has held it stopped and its hand pause has not (ov-1301), so its
/// step's clocks can leave that time out: a hand pause already stops them itself.
struct Builder {
    target: Target,
    ticket: Option<(String, String)>,
    manual: bool,
    held_for: Duration,
    held_since: Option<tokio::time::Instant>,
}

impl Builder {
    /// As the landing's record names it. Only the engine's own dependency seed has no ticket.
    fn name(&self) -> String {
        self.ticket.as_ref().map_or_else(|| "the engine's dependency seed".into(), |(_, item)| format!("{item}'s step"))
    }

    fn yields_to_gate(&self, marked: Option<&(String, String)>) -> bool {
        self.ticket.as_ref().is_none_or(|ticket| Some(ticket) != marked)
    }

    fn count_hold(&mut self, held: bool, clock: &dyn Clock) {
        match (held && !self.manual, self.held_since) {
            (true, None) => self.held_since = Some(clock.now()),
            (false, Some(at)) => { self.held_for += clock.now().duration_since(at); self.held_since = None; }
            _ => {}
        }
    }

    fn continue_from_gate(&mut self, clock: &dyn Clock) {
        if self.held_since.is_some() { signal(&self.target, libc::SIGCONT); }
        self.count_hold(false, clock);
    }
}

/// A builder a gate let run on for a lock, and the sentence for the gate's record.
struct RanOn { builder: u64, pid: i32, waiter: Option<i32>, lock: Option<String>, note: String }

impl RanOn {
    /// Whether `need` is what this note already tells: the same lock by name, or the same holder and waiter, however
    /// much either look could name. Cargo's package-cache lock has no waiter in its note, so a look that can't name
    /// it, and so reports its waiter, is still that note's.
    fn covers(&self, need: &held_locks::Need) -> bool {
        self.builder == need.builder && (need.lock.is_some() && self.lock == need.lock
            || self.pid == need.pid && (self.waiter == need.waiter
                || self.waiter.is_none() && need.lock.is_none() || need.waiter.is_none() && self.lock.is_none()))
    }
}

#[derive(Default)]
struct State {
    /// Each running gate, with what it let run on.
    gates: BTreeMap<u64, Vec<RanOn>>,
    builders: BTreeMap<u64, Builder>,
    red_main_fix: Option<(String, String)>,
    next: u64,
    paused: bool,
    ticking: bool,
    queue_latch: Option<File>,
}
pub(crate) struct Inner {
    state: Mutex<State>,
    record: Option<PathBuf>,
    queue: PathBuf,
    store: Option<Arc<farcooler_store::Store>>,
    clock: Arc<dyn Clock>,
    #[cfg(test)]
    _scratch: Option<tempfile::TempDir>,
}

/// Shared by every copy of the engine's executor.
#[derive(Clone)]
pub(crate) struct Yielding(Arc<Inner>);
#[cfg(test)]
impl Default for Yielding {
    fn default() -> Self {
        let scratch = tempfile::tempdir().expect("isolated heavy queue");
        let queue = scratch.path().join(heavy_queue::NAME);
        Self(Arc::new(Inner { state: Default::default(), record: None, queue, store: None, clock: crate::clock::system(), _scratch: Some(scratch) }))
    }
}

/// Held while a gate runs.
pub(crate) struct GateGuard(Yielding, u64);
/// Held while a builder runs.
pub(crate) struct BuilderGuard(Yielding, u64);

/// Registration of a build once its process identity is available.
#[derive(Clone, Copy)]
pub(crate) struct BuilderRegistration<'a> {
    yielding: &'a Yielding,
    ticket: Option<(&'a str, &'a str)>,
}
impl BuilderRegistration<'_> {
    pub(crate) fn register(self, target: Target) -> BuilderGuard {
        self.yielding.register_builder(target, self.ticket.map(|(workspace, item)| (workspace.into(), item.into())))
    }
}
impl GateGuard {
    pub(crate) fn notes(&self) -> GateNotes { GateNotes(self.0.clone(), self.1) }
}
/// Reads which builders a gate let run on because they held a lock (ov-2068), one sentence each. Empty once it ends.
#[derive(Clone)]
pub(crate) struct GateNotes(Yielding, u64);
impl GateNotes {
    pub(crate) fn read(&self) -> Vec<String> {
        let state = self.0.0.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        state.gates.get(&self.1).into_iter().flatten().map(|ran| ran.note.clone()).collect()
    }
}
impl Drop for GateGuard {
    fn drop(&mut self) { self.0.change(|s| { s.gates.remove(&self.1); }); }
}
impl Drop for BuilderGuard {
    fn drop(&mut self) {
        // Continued before it is forgotten, so nothing is left stopped that no one will resume.
        self.0.change(|s| { if let Some(target) = s.builders.remove(&self.1) { signal(&target.target, libc::SIGCONT); } });
    }
}
impl BuilderGuard {
    /// The orchestrator paused (`true`) or resumed (`false`) this builder by hand. A hand pause survives the end of
    /// a gate, and a hand resume leaves the builder stopped while a gate still holds it.
    pub(crate) fn manual(&self, on: bool) {
        self.0.change(|s| {
            if !on { self.0.0.refresh_mark(s); }
            if let Some(b) = s.builders.get_mut(&self.1) {
                b.manual = on;
                let gate_holds = !s.gates.is_empty() && b.yields_to_gate(s.red_main_fix.as_ref());
                b.count_hold(gate_holds, &*self.0.0.clock);
                if !on && !gate_holds { signal(&b.target, libc::SIGCONT); }
            }
        });
    }
    /// How long gates have held this builder stopped so far, and whether one holds it now (ov-1301). A step's time
    /// limit and quiet periods leave this out: a builder stopped for a gate is waiting, not slow.
    pub(crate) fn held(&self) -> (Duration, bool) { self.0.held(self.1) }
    /// A handle that reads `held`, for a clock that outlives no builder guard.
    pub(crate) fn held_clock(&self) -> HeldClock { HeldClock(self.0.clone(), self.1) }
}
/// Reads how long gates have held one builder stopped; see [`BuilderGuard::held`].
#[derive(Clone)]
pub(crate) struct HeldClock(Yielding, u64);
impl HeldClock {
    pub(crate) fn held(&self) -> Duration { self.0.held(self.1).0 }
}

fn signal(target: &Target, sig: i32) -> bool {
    match target {
        Target::Group { pid, started } => {
            // The leader is the identity: a group whose leader started at another time is not ours.
            match crate::effect_runner::Owner::matches_started(*pid, started) {
                Ok(false) => return true,
                Err(_) => return matches!(crate::effect_runner::Group::gone(*pid), Ok(true)),
                Ok(true) => {},
            }
            unsafe { libc::killpg(*pid as i32, sig); }
            if sig == libc::SIGSTOP {
                // Wait for the pending stops before another process can enter the heavy queue.
                return heavy_queue::group_stopped(*pid as i32) && heavy_queue::group_stopped(*pid as i32);
            }
        }
        Target::Hold(hold) => {
            if sig == libc::SIGSTOP {
                use crate::native_hold::{self, Answer};
                return match native_hold::ask_blocking(hold, "stop", Duration::from_millis(100)) {
                    Answer::Gone => true,
                    Answer::Said(word) => matches!(word.as_str(), "stopped" | "ended"),
                    Answer::Silent => false,
                };
            }
            crate::native_hold::tell(hold, "cont");
        }
        Target::Tty(_) | Target::Native { .. } => {}
    }
    true
}

fn stop_builders(state: &mut State, inner: &Inner) -> bool {
    stop_builders_with_snapshot(state, inner, heavy_queue::snapshot)
}

fn stop_builders_with_snapshot(state: &mut State, inner: &Inner, snapshot: impl FnOnce() -> Option<String>) -> bool {
    let (queue, clock) = (inner.queue.as_path(), &*inner.clock);
    let marked = state.red_main_fix.clone();
    let marked = marked.as_ref();
    for b in state.builders.values_mut().filter(|b| !b.manual && !b.yields_to_gate(marked)) {
        b.continue_from_gate(clock);
    }
    let pausable = |b: &Builder| !b.manual && b.yields_to_gate(marked);
    if !state.builders.values().any(pausable) {
        state.queue_latch = None;
        return true;
    }
    // One at a time: a hold too busy to name its group must not keep another builder frozen with a lock.
    let groups: Vec<_> = state.builders.iter().filter(|(_, b)| pausable(b))
        .flat_map(|builder| builder_groups(std::iter::once(builder)).unwrap_or_default()).collect();
    // Before any stop, so a builder that runs on isn't stopped for a moment at every sweep.
    let runs_on = let_lock_holders_run(state, clock, &groups);
    if state.queue_latch.is_none() {
        let Ok(enter) = heavy_queue::try_enter(queue) else { return false };
        state.queue_latch = Some(enter);
    }
    let mut legacy_latches = heavy_queue::LegacyLatches::default();
    let Ok(ticketed) = ticketed_builders(&mut legacy_latches, queue, snapshot,
        state.builders.iter().filter(|(_, b)| pausable(b)))
        else { return false };
    let mut settled = true;
    for (id, b) in state.builders.iter_mut().filter(|(id, b)| pausable(b) && !runs_on.contains(id)) {
        if ticketed.contains(id) {
            // An older wrapper's ticket: leave the whole builder runnable so it can
            // reap its children and remove it. Any queued ticket may become head.
            b.continue_from_gate(clock);
            continue;
        }
        settled &= signal(&b.target, libc::SIGSTOP);
        b.count_hold(true, clock);
    }
    // One may have taken a lock between the look and its stop. Stopped, it can take no more.
    let_lock_holders_run(state, clock, &groups);
    // A legacy wrapper can fork or create its private queue after the first
    // snapshot. Check again while the canonical and known legacy latches are
    // still held. Audit partial stops too: a gate may already be running.
    if state.builders.values().any(|b| !b.manual && b.held_since.is_some()) {
        let checked = ticketed_builders(&mut legacy_latches, queue, heavy_queue::snapshot,
            state.builders.iter().filter(|(_, b)| !b.manual && b.held_since.is_some()));
        // If a late latch is busy, a stopped wrapper may own it. Let it run
        // before retrying, even if it hasn't published a ticket yet.
        for (id, b) in state.builders.iter_mut().filter(|(_, b)| !b.manual && b.held_since.is_some()) {
            let keep_paused = checked.as_ref().is_ok_and(|ticketed| !ticketed.contains(id));
            if !keep_paused {
                b.continue_from_gate(clock);
            }
        }
        settled &= checked.is_ok();
    }
    if settled { state.queue_latch = None; }
    settled
}

/// The process group of each builder that has one, and whether a native hold leads it.
fn builder_groups<'a>(builders: impl Iterator<Item = (&'a u64, &'a Builder)>) -> std::io::Result<Vec<held_locks::Group>> {
    let mut groups = Vec::new();
    for (&id, builder) in builders {
        let (group, native) = match &builder.target {
            Target::Group { pid, .. } => (Some(*pid as i32), false),
            Target::Hold(hold) => (crate::native_hold::group(hold)?, true),
            Target::Tty(_) | Target::Native { .. } => (None, false),
        };
        if let Some(group) = group { groups.push(held_locks::Group { builder: id, group, native }); }
    }
    Ok(groups)
}

/// Continue each of these builders that holds a lock a gate needs, and note it for every running gate. Returns them.
fn let_lock_holders_run(state: &mut State, clock: &dyn Clock, groups: &[held_locks::Group]) -> std::collections::HashSet<u64> {
    let found = held_locks::needed(groups);
    for need in &found {
        let Some(b) = state.builders.get_mut(&need.builder) else { continue };
        b.continue_from_gate(clock);
        for notes in state.gates.values_mut() {
            let told = notes.iter().position(|ran| ran.covers(need));
            // The first name found is kept; a note without one gets it now.
            if told.is_some_and(|at| notes[at].lock.is_some() || need.lock.is_none()) { continue; }
            let waiter = need.waiter.or_else(|| told.and_then(|at| notes[at].waiter));
            let waited = waiter.map_or_else(String::new, |pid| format!(", which process {pid} was waiting for"));
            let note = format!("The engine let {} run on during this check: its process {} held {}{waited}.", b.name(), need.pid, need.words());
            tracing::info!("{note}");
            let ran = RanOn { builder: need.builder, pid: need.pid, waiter, lock: need.lock.clone(), note };
            match told { Some(at) => notes[at] = ran, None => notes.push(ran) }
        }
    }
    found.into_iter().map(|need| need.builder).collect()
}

fn ticketed_builders<'a>(latches: &mut heavy_queue::LegacyLatches, queue: &Path, snapshot: impl FnOnce() -> Option<String>,
    builders: impl Iterator<Item = (&'a u64, &'a Builder)>) -> std::io::Result<std::collections::HashSet<u64>> {
    let groups = builder_groups(builders)?;
    let ticket_groups = latches.ticket_groups(queue, snapshot, groups.iter().map(|g| g.group), false)?;
    Ok(groups.into_iter().filter_map(|g| ticket_groups.contains(&g.group).then_some(g.builder)).collect())
}

/// Hand pauses must obey the same admission rule, including before a gate starts.
pub(crate) struct ManualPauseLatch {
    queue: PathBuf,
    _enter: File,
    legacy_latches: heavy_queue::LegacyLatches,
}

impl ManualPauseLatch {
    pub(crate) fn check(&mut self, hold: &Path) -> std::io::Result<()> {
        let group = crate::native_hold::group(hold)?.ok_or_else(|| std::io::Error::other("native hold ended"))?;
        // A hand pause has no gate to pass the lock to, so a builder with any ticket is refused.
        if self.legacy_latches.ticket_groups(&self.queue, heavy_queue::snapshot, std::iter::once(group), true)?.contains(&group) {
            return Err(std::io::Error::other("builder has a ticket in the machine-wide heavy-job queue"));
        }
        // No gate's end resumes a hand pause, so a landing's cargo could wait on this one for hours (ov-2068).
        if let Some(need) = held_locks::needed(&[held_locks::Group { builder: 0, group, native: true }]).first() {
            return Err(std::io::Error::other(format!("builder's process {} holds {}", need.pid, need.words())));
        }
        Ok(())
    }
}

pub(crate) fn manual_pause_latch(builder: Option<&BuilderGuard>, hold: &Path) -> std::io::Result<ManualPauseLatch> {
    let queue = builder.map_or_else(heavy_queue::machine, |builder| builder.0.0.queue.clone());
    let enter = heavy_queue::try_enter(&queue)?;
    let mut latch = ManualPauseLatch { queue, _enter: enter, legacy_latches: heavy_queue::LegacyLatches::default() };
    latch.check(hold)?;
    Ok(latch)
}

impl Yielding {
    fn new(record: Option<PathBuf>, queue: PathBuf, store: Option<Arc<farcooler_store::Store>>) -> Self {
        Self(Arc::new(Inner { state: Default::default(), record, queue, store, clock: crate::clock::system(), #[cfg(test)] _scratch: None }))
    }

    /// Read time from `clock`. Only on an instance nothing else holds yet.
    #[cfg(test)]
    pub(crate) fn on_clock(mut self, clock: &crate::clock::TestClock) -> Self {
        Arc::get_mut(&mut self.0).expect("a fresh instance").clock = Arc::new(clock.clone());
        self
    }

    /// Persist pauses under `root`, and continue anything an earlier daemon left stopped.
    pub(crate) fn at(root: &Path, store: Option<Arc<farcooler_store::Store>>) -> Self {
        let record = root.join("yielding.json");
        if let Ok(raw) = std::fs::read(&record) {
            match serde_json::from_slice::<Vec<Target>>(&raw) {
                Ok(left) => {
                    for target in &left { signal(target, libc::SIGCONT); }
                    let _ = std::fs::remove_file(&record);
                }
                // Kept for a person to read: deleting it would hide that builders may still be stopped.
                Err(e) => tracing::error!(error = %e, path = %record.display(), "the pause record is unreadable; builders it names may still be stopped"),
            }
        }
        #[cfg(test)]
        let queue = root.join(heavy_queue::NAME);
        #[cfg(not(test))]
        let queue = heavy_queue::machine();
        Self::new(Some(record), queue, store)
    }

    pub(crate) fn heavy_lock_waits(&self, groups: &std::collections::HashSet<i32>) -> std::collections::HashMap<i32, String> {
        if groups.is_empty() { return Default::default(); }
        let Ok(tickets) = heavy_queue::live_tickets(&self.0.queue) else { return Default::default() };
        heavy_queue::waiting(&self.0.queue, &tickets, groups)
    }
    /// A landing gate started. Ordinary builders yield until every gate has ended.
    pub(crate) fn gate(&self) -> GateGuard {
        let mut id = 0;
        self.change(|s| { s.next += 1; id = s.next; s.gates.insert(id, Vec::new()); });
        GateGuard(self.clone(), id)
    }
    /// Hold builders and confirm the stops took effect before admitting gate work.
    pub(crate) async fn admit_gate(&self) -> std::io::Result<GateGuard> {
        let gate = self.gate();
        let deadline = self.0.clock.now() + SETTLE;
        loop {
            {
                let mut state = self.0.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                if !state.paused { return Err(std::io::Error::other("could not record the builder pause")); }
                self.0.refresh_mark(&mut state);
                if stop_builders(&mut state, &self.0) { return Ok(gate); }
            }
            if self.0.clock.now() >= deadline {
                return Err(std::io::Error::other("builder pauses did not settle before the landing gate"));
            }
            self.0.clock.sleep(RETRY).await;
        }
    }
    pub(crate) fn for_ticket<'a>(&'a self, workspace: &'a str, item: &'a str) -> BuilderRegistration<'a> {
        BuilderRegistration { yielding: self, ticket: Some((workspace, item)) }
    }

    pub(crate) fn unassigned(&self) -> BuilderRegistration<'_> {
        BuilderRegistration { yielding: self, ticket: None }
    }

    #[cfg(test)]
    pub(crate) fn builder(&self, target: Target) -> BuilderGuard {
        self.unassigned().register(target)
    }

    fn register_builder(&self, target: Target, ticket: Option<(String, String)>) -> BuilderGuard {
        let mut id = 0;
        self.change(|s| {
            s.next += 1;
            id = s.next;
            s.builders.insert(id, Builder { target, ticket, manual: false, held_for: Duration::ZERO, held_since: None });
        });
        BuilderGuard(self.clone(), id)
    }
    /// Whether builders are paused now.
    #[cfg(test)]
    pub(crate) fn paused(&self) -> bool { self.0.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner).paused }

    fn held(&self, id: u64) -> (Duration, bool) {
        let state = self.0.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        state.builders.get(&id).map_or((Duration::ZERO, false),
            |b| (b.held_for + b.held_since.map_or(Duration::ZERO, |at| self.0.clock.now().duration_since(at)), b.held_since.is_some()))
    }
    fn change(&self, edit: impl FnOnce(&mut State)) {
        let mut state = self.0.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        edit(&mut state);
        self.stop_or_continue(&mut state);
    }
    fn stop_or_continue(&self, state: &mut State) {
        if state.gates.is_empty() {
            if state.paused {
                for b in state.builders.values_mut().filter(|b| !b.manual) {
                    b.continue_from_gate(&*self.0.clock);
                }
                if let Some(record) = &self.0.record { let _ = std::fs::remove_file(record); }
            }
            state.paused = false;
            state.queue_latch = None;
            return;
        }
        // The full set that is about to be stopped is on disk, atomically, before any of it stops. If it can't be
        // written, nothing new is stopped and whatever was stopped is continued: a builder never stays stopped with
        // no record that a restarted daemon could resume it from.
        if let Err(e) = self.write(state) {
            tracing::warn!(error = %e, "could not record the builders to pause");
            for b in state.builders.values_mut().filter(|b| !b.manual) {
                b.continue_from_gate(&*self.0.clock);
            }
            state.paused = false;
            state.queue_latch = None;
            return;
        }
        // Also covers a builder that is new, and children a native agent forked before it stopped.
        self.0.refresh_mark(state);
        stop_builders(state, &self.0);
        state.paused = true;
        if !state.ticking { state.ticking = self.tick(); }
    }
    /// Replace the record in one step: a reader sees the whole old set or the whole new set, never a part.
    fn write(&self, state: &State) -> std::io::Result<()> {
        let Some(record) = &self.0.record else { return Ok(()) };
        let targets: Vec<&Target> = state.builders.values().map(|b| &b.target).collect();
        let bytes = serde_json::to_vec(&targets).map_err(std::io::Error::other)?;
        let temp = record.with_extension("json.tmp");
        {
            let mut file = std::fs::File::create(&temp)?;
            std::io::Write::write_all(&mut file, &bytes)?;
            file.sync_all()?;
        }
        std::fs::rename(&temp, record)?;
        if let Some(dir) = record.parent() { std::fs::File::open(dir)?.sync_all()?; }
        Ok(())
    }
    /// While a gate runs, a native PTY may fork descendants before they are stopped: sweep again.
    fn tick(&self) -> bool {
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return false };
        let weak: Weak<Inner> = Arc::downgrade(&self.0);
        let clock = self.0.clock.clone();
        handle.spawn(async move {
            loop {
                clock.sleep(SWEEP).await;
                let Some(inner) = weak.upgrade() else { return };
                let mut state = inner.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                if state.gates.is_empty() || !state.paused { state.ticking = false; return; }
                inner.refresh_mark(&mut state);
                stop_builders(&mut state, &inner);
            }
        });
        true
    }
}

impl Inner {
    fn refresh_mark(&self, state: &mut State) {
        if let Some(store) = &self.store
            && !state.gates.is_empty()
            && state.builders.values().any(|b| b.ticket.is_some())
        {
            match store.workflow_red_main_fix() {
                Ok(marked) => state.red_main_fix = marked,
                Err(error) => tracing::warn!(%error, "could not read the red-main fix mark"),
            }
        }
    }
}

#[cfg(test)]
mod tests;
#[cfg(all(test, target_os = "linux"))]
mod held_locks_tests;
