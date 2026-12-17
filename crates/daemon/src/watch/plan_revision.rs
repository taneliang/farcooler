//! A board's plan revision (ov-1764), the `plan_changed` event that carries
//! it, and what `plan.get since=` answers from it.
//!
//! Every plan write bumps its board's revision and notes which parts of the
//! plan it touched. The event is sent at most once per `EVENT_GAP`: the first
//! write goes out at once, writes that follow within the gap are folded into
//! one event sent when the gap ends, carrying the latest revision. A client
//! that holds revision R asks `plan.get since=R` and is told which parts moved
//! after R, or that it must read the whole plan again.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use farcooler_protocol::v1::{Event, PlanChanged, event};
use farcooler_store::models::Actor;
use tokio::sync::broadcast;
use uuid::Uuid;

use super::Watcher;
use crate::wire::id_bytes;

/// The least time between two `plan_changed` events for one board.
pub(crate) const EVENT_GAP: Duration = Duration::from_millis(250);
/// Writes remembered per board. A client further behind reads again.
const HISTORY: usize = 256;

/// What a write touched.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Parts(u8);

impl Parts {
    pub const THEMES: Parts = Parts(1);
    pub const LINE: Parts = Parts(2);
    pub const SLOTS: Parts = Parts(4);
    /// Anything the three above don't name: rulings, landings, CI, cost. A
    /// client behind such a write reads the plan again.
    pub const OTHER: Parts = Parts(8);
    /// The engine's state for the board: its pipeline, landing groups, red-main
    /// fix and resource holds. Moved by every step result the workflow runtime
    /// writes; the client reads that state again (a separate request).
    pub const WORKFLOW: Parts = Parts(16);
    /// A write that doesn't say what it touched.
    pub const ALL: Parts = Parts(31);

    pub const fn or(self, other: Parts) -> Parts { Parts(self.0 | other.0) }
    pub const fn has(self, other: Parts) -> bool { self.0 & other.0 != 0 }
}

/// What `since` found.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Since {
    /// Nothing moved after it.
    Same,
    /// These parts moved, and nothing else.
    Parts(Parts),
    /// Too far behind, from another runner run, or more than the three parts
    /// moved.
    Reread,
}

#[derive(Default)]
struct Board {
    revision: u64,
    history: VecDeque<(u64, Parts)>,
    last_sent: Option<Instant>,
    /// The actor of writes not yet announced: `Some("")` when they differ.
    pending: Option<String>,
    /// The generation of the timer that will announce the folded writes.
    timer: Option<u64>,
    generation: u64,
    /// When a listed subagent's recency lapses (Unix ms): the plan's agents
    /// change then with no write.
    lapse_ms: Option<i64>,
}

pub(crate) struct Revisions {
    /// Revisions start from the daemon's start time, so one a client took from
    /// an earlier run is never inside this run's history.
    base: u64,
    boards: Mutex<HashMap<Uuid, Board>>,
    /// Boards whose Plan read how many agent places are taken since that was last announced (ov-1758). Each is told
    /// once and reads again if it is still open, so a Plan somebody closed costs one event.
    slot_readers: Mutex<HashSet<Uuid>>,
    /// Boards with a task waiting for their agents' lapse.
    lapse_waits: Mutex<HashSet<Uuid>>,
}

impl Revisions {
    pub(crate) fn new() -> Revisions {
        let base = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64)
            << 12;
        Revisions { base, boards: Mutex::new(HashMap::new()), slot_readers: Mutex::default(), lapse_waits: Mutex::default() }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<Uuid, Board>> {
        self.boards.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The board's revision now.
    pub(crate) fn current(&self, board: Uuid) -> u64 {
        self.lock().get(&board).map_or(self.base, |b| b.revision)
    }

    /// Set when the agents as last read next change by time alone.
    pub(crate) fn set_lapse(&self, board: Uuid, at: Option<i64>) {
        let mut boards = self.lock();
        let b = boards.entry(board).or_insert_with(|| Board { revision: self.base, ..Board::default() });
        b.lapse_ms = at;
    }

    /// When the board's agents next change by time alone, if they do.
    fn lapse(&self, board: Uuid) -> Option<i64> {
        self.lock().get(&board).and_then(|b| b.lapse_ms)
    }

    /// The board's Plan reads how many agent places are taken.
    pub(crate) fn reads_slots(&self, board: Uuid) {
        self.slot_readers.lock().unwrap_or_else(|e| e.into_inner()).insert(board);
    }

    /// Whether the lapse is due at `now_ms`; taken, so it is due once.
    fn lapse_due(&self, board: Uuid, now_ms: i64) -> bool {
        let mut boards = self.lock();
        match boards.get_mut(&board) {
            Some(b) if b.lapse_ms.is_some_and(|at| now_ms >= at) => {
                b.lapse_ms = None;
                true
            }
            _ => false,
        }
    }

    /// Note a write. Returns the revision and the actor and revision to send
    /// now, if the gap allows it, or whether to arrange a send at its end.
    fn note(&self, board: Uuid, actor: &str, parts: Parts, now: Instant) -> (Send, u64) {
        let mut boards = self.lock();
        let b = boards.entry(board).or_insert_with(|| Board { revision: self.base, ..Board::default() });
        b.revision += 1;
        b.history.push_back((b.revision, parts));
        if b.history.len() > HISTORY {
            b.history.pop_front();
        }
        b.pending = Some(match b.pending.take() {
            Some(p) if p != actor => String::new(),
            _ => actor.to_string(),
        });
        let rev = b.revision;
        let wait = b.last_sent.map(|t| EVENT_GAP.saturating_sub(now.saturating_duration_since(t)));
        match wait {
            Some(w) if !w.is_zero() => {
                if b.timer.is_some() {
                    (Send::Nothing, rev)
                } else {
                    b.generation += 1;
                    b.timer = Some(b.generation);
                    (Send::After(w, b.generation), rev)
                }
            }
            _ => (Send::Now, rev),
        }
    }

    /// Take what to announce: the actor of the writes folded in, and the
    /// revision they reached. `timer` is the generation of the timer asking;
    /// one that a send since has retired does nothing, so it can't fire early.
    fn take(&self, board: Uuid, now: Instant, timer: Option<u64>) -> Option<(String, u64)> {
        let mut boards = self.lock();
        let b = boards.get_mut(&board)?;
        if timer.is_some() && b.timer != timer {
            return None;
        }
        b.timer = None;
        let actor = b.pending.take()?;
        b.last_sent = Some(now);
        Some((actor, b.revision))
    }

    pub(crate) fn since(&self, board: Uuid, since: u64) -> Since {
        let boards = self.lock();
        let Some(b) = boards.get(&board) else {
            return if since == self.base { Since::Same } else { Since::Reread };
        };
        if since == b.revision {
            return Since::Same;
        }
        let oldest = b.history.front().map_or(b.revision + 1, |(r, _)| *r);
        if since > b.revision || since + 1 < oldest {
            return Since::Reread;
        }
        let mut seen = Parts(0);
        for (r, p) in &b.history {
            if *r > since {
                seen = seen.or(*p);
            }
        }
        if seen.has(Parts::OTHER) { Since::Reread } else { Since::Parts(seen) }
    }
}

enum Send {
    Now,
    After(Duration, u64),
    Nothing,
}

fn event_of(board: Uuid, actor: String, revision: u64) -> Event {
    Event {
        event_id: bytes::Bytes::copy_from_slice(Uuid::now_v7().as_bytes()),
        sequence: 0,
        payload: Some(event::Payload::PlanChanged(PlanChanged { workspace_id: id_bytes(board), actor, revision })),
    }
}

impl Watcher {
    /// A write to the plan that touched `parts`: bump the revision and tell
    /// listeners, at most once per `EVENT_GAP` per board.
    pub fn announce_plan_parts(&self, board: Uuid, actor: Actor, parts: Parts) {
        let (send, _) = self.plan_revisions.note(board, &actor.to_string(), parts, Instant::now());
        match send {
            Send::Nothing => {}
            Send::Now => self.send_plan_changed(board),
            Send::After(wait, generation) => match tokio::runtime::Handle::try_current() {
                Ok(runtime) => {
                    let (events, revisions) = (self.events.clone(), self.plan_revisions.clone());
                    runtime.spawn(async move {
                        tokio::time::sleep(wait).await;
                        flush(&events, &revisions, board, Some(generation));
                    });
                }
                // No runtime to wait on: send it now rather than not at all.
                Err(_) => self.send_plan_changed(board),
            },
        }
        self.schedule_count_notice();
        // A landing moves with the workflow: its steps, its commits, its state (ov-1765).
        if parts.has(Parts::WORKFLOW) {
            self.announce_landings_changed(board);
        }
    }

    /// The engine wrote to the board's workflow: a step result, a run's start
    /// or end, a landing. Open Plans re-read its presentation.
    pub(crate) fn announce_workflow_moved(&self, board: Uuid) {
        self.announce_plan_parts(board, Actor::Runner, Parts::WORKFLOW);
    }

    /// An agent on `terminal`'s board moved: its live state or its doing-now
    /// line. The plan's slots carry both.
    pub(crate) fn announce_slots_moved(&self, terminal: Uuid) {
        let board = self.service.store.get_terminal(terminal).ok().and_then(|t| t.workspace_id);
        if let Some(board) = board {
            self.announce_plan_parts(board, Actor::Runner, Parts::SLOTS);
        }
    }

    /// A subagent's recency may have lapsed since the agents were last read:
    /// move the slots, so a client behind them reads the list again.
    pub(crate) fn slots_lapsed(&self, board: Uuid, now_ms: i64) {
        if self.plan_revisions.lapse_due(board, now_ms) {
            self.announce_plan_parts(board, Actor::Runner, Parts::SLOTS);
        }
    }

    /// `slots_lapsed` without a client that asks on a timer (ov-1758): note when the agents as just read lapse, and
    /// announce it then. One task a board, which sleeps again when a turn since has put the lapse off.
    pub(crate) fn follow_lapse(&self, board: Uuid, at: Option<i64>) {
        self.plan_revisions.set_lapse(board, at);
        if at.is_none() { return; }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        if !self.plan_revisions.lapse_waits.lock().unwrap_or_else(|e| e.into_inner()).insert(board) { return; }
        let (me, revisions) = (self.me.clone(), self.plan_revisions.clone());
        runtime.spawn(async move {
            loop {
                // Under the lock `follow_lapse` takes, so a lapse noted as this ends starts another.
                let mut waits = revisions.lapse_waits.lock().unwrap_or_else(|e| e.into_inner());
                let Some(at) = revisions.lapse(board) else {
                    waits.remove(&board);
                    return;
                };
                drop(waits);
                let now = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
                let wait = at - now();
                if wait > 0 {
                    tokio::time::sleep(Duration::from_millis(wait as u64)).await;
                    continue;
                }
                let Some(watcher) = me.upgrade() else { return };
                watcher.slots_lapsed(board, now());
            }
        });
    }

    /// The engine took or gave back an agent place: tell each board whose Plan read how many are taken.
    pub(crate) fn announce_slots_taken(&self) {
        let boards = std::mem::take(&mut *self.plan_revisions.slot_readers.lock().unwrap_or_else(|e| e.into_inner()));
        for board in boards {
            self.announce_plan_parts(board, Actor::Runner, Parts::SLOTS);
        }
    }

    /// A task's subagent started, ended or was linked: the plan's agents
    /// list changes with it.
    pub(crate) fn announce_slots_of_board(&self, board: Uuid) {
        self.announce_plan_parts(board, Actor::Runner, Parts::SLOTS);
    }

    /// Turns were recorded against `boards`: the themes' spend and the agents'
    /// spend moved.
    pub(crate) fn announce_spend(&self, boards: Vec<Uuid>) {
        for board in boards {
            self.announce_plan_parts(board, Actor::Runner, Parts::THEMES.or(Parts::SLOTS));
        }
    }

    fn send_plan_changed(&self, board: Uuid) {
        flush(&self.events, &self.plan_revisions, board, None);
    }

    /// A task on `board` moved: the themes' counts and the line change with
    /// it. The revision moves; the event does not, because `task_changed`
    /// already says so.
    pub(crate) fn note_task_moved(&self, board: Uuid) {
        let mut boards = self.plan_revisions.lock();
        let b = boards.entry(board).or_insert_with(|| Board { revision: self.plan_revisions.base, ..Board::default() });
        b.revision += 1;
        b.history.push_back((b.revision, Parts::THEMES.or(Parts::LINE)));
        if b.history.len() > HISTORY {
            b.history.pop_front();
        }
    }
}

fn flush(events: &broadcast::Sender<Event>, revisions: &Revisions, board: Uuid, timer: Option<u64>) {
    if let Some((actor, revision)) = revisions.take(board, Instant::now(), timer) {
        let _ = events.send(event_of(board, actor, revision));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(t: Instant, ms: u64) -> Instant { t + Duration::from_millis(ms) }

    #[test]
    fn a_burst_is_one_event_a_gap() {
        let r = Revisions::new();
        let (b, t0) = (Uuid::now_v7(), Instant::now());
        assert!(matches!(r.note(b, "manager", Parts::LINE, t0).0, Send::Now));
        assert_eq!(r.take(b, t0, None).map(|(_, rev)| rev), Some(r.current(b)));
        // Inside the gap: one timer, however many writes.
        assert!(matches!(r.note(b, "manager", Parts::LINE, at(t0, 10)).0, Send::After(..)));
        assert!(matches!(r.note(b, "runner", Parts::LINE, at(t0, 20)).0, Send::Nothing));
        let (actor, rev) = r.take(b, at(t0, 250), Some(1)).expect("one event");
        assert_eq!(actor, "", "writers differ");
        assert_eq!(rev, r.current(b));
        assert!(r.take(b, at(t0, 251), Some(1)).is_none());
        // After the gap, the next goes at once.
        assert!(matches!(r.note(b, "runner", Parts::LINE, at(t0, 600)).0, Send::Now));
    }

    #[test]
    fn a_retired_timer_does_not_fire_early() {
        let r = Revisions::new();
        let (b, t0) = (Uuid::now_v7(), Instant::now());
        r.note(b, "m", Parts::LINE, t0);
        r.take(b, t0, None);
        let Send::After(_, first) = r.note(b, "m", Parts::LINE, at(t0, 10)).0 else { panic!() };
        // A send at once retires the timer; the next write in the gap arms a new one.
        assert!(r.take(b, at(t0, 20), None).is_some());
        let Send::After(_, second) = r.note(b, "m", Parts::LINE, at(t0, 30)).0 else { panic!() };
        assert_ne!(first, second);
        assert!(r.take(b, at(t0, 260), Some(first)).is_none(), "the stale timer does nothing");
        assert!(r.take(b, at(t0, 270), Some(second)).is_some());
    }

    #[test]
    fn since_names_the_parts_or_asks_for_a_reread() {
        let r = Revisions::new();
        let (b, t) = (Uuid::now_v7(), Instant::now());
        let base = r.current(b);
        assert_eq!(r.since(b, base), Since::Same);
        r.note(b, "a", Parts::LINE, t);
        let one = r.current(b);
        r.note(b, "a", Parts::SLOTS, t);
        assert_eq!(r.since(b, one), Since::Parts(Parts::SLOTS));
        assert_eq!(r.since(b, base), Since::Parts(Parts::LINE.or(Parts::SLOTS)));
        assert_eq!(r.since(b, r.current(b)), Since::Same);
        r.note(b, "a", Parts::ALL, t);
        assert_eq!(r.since(b, one), Since::Reread);
        assert_eq!(r.since(b, r.current(b) + 5), Since::Reread, "a revision from another run");
        assert_eq!(r.since(Uuid::now_v7(), 7), Since::Reread);
    }

    #[test]
    fn a_client_too_far_behind_reads_again() {
        let r = Revisions::new();
        let (b, t) = (Uuid::now_v7(), Instant::now());
        let held = r.current(b);
        for _ in 0..HISTORY + 2 {
            r.note(b, "a", Parts::LINE, t);
        }
        assert_eq!(r.since(b, held), Since::Reread);
    }

    #[tokio::test]
    async fn moved_tasks_past_the_history_make_a_client_read_again() {
        let (_dir, svc, _repo) = crate::test_support::fixture().await;
        let watcher = Watcher::new(svc);
        let b = Uuid::now_v7();
        watcher.note_task_moved(b);
        let held = watcher.plan_revisions.current(b);
        for _ in 0..HISTORY {
            watcher.note_task_moved(b);
        }
        assert_eq!(watcher.plan_revisions.since(b, held), Since::Parts(Parts::THEMES.or(Parts::LINE)));
        watcher.note_task_moved(b);
        assert_eq!(watcher.plan_revisions.since(b, held), Since::Reread);
    }

    #[test]
    fn a_lapse_is_due_once_and_only_when_its_time_comes() {
        let r = Revisions::new();
        let b = Uuid::now_v7();
        assert!(!r.lapse_due(b, 1_000));
        r.set_lapse(b, Some(5_000));
        assert!(!r.lapse_due(b, 4_999));
        assert!(r.lapse_due(b, 5_000));
        assert!(!r.lapse_due(b, 9_000), "taken");
    }

    #[test]
    fn a_workflow_write_is_its_own_part() {
        let r = Revisions::new();
        let (b, t) = (Uuid::now_v7(), Instant::now());
        let held = r.current(b);
        r.note(b, "runner", Parts::WORKFLOW, t);
        assert_eq!(r.since(b, held), Since::Parts(Parts::WORKFLOW));
    }

    fn turn(key: &str) -> farcooler_core::session_log::usage::LoggedTurn {
        farcooler_core::session_log::usage::LoggedTurn {
            key: key.into(),
            started_at_ms: Some(1),
            ended_at_ms: Some(2),
            active_ms: None,
            models: vec![(Some("claude-opus-5".into()), farcooler_core::usage::TokenCounts { input: 10, ..Default::default() })],
            state: farcooler_core::session_log::usage::UsageState::Reported,
            subagent: false,
            description: None,
        }
    }

    /// An agent's live state and what a recorded turn costs both move the
    /// revision, and `since` names the parts the plan carries them in
    /// (ov-1764): without this a client that waits for `plan_changed` and then
    /// reads `since` is told nothing moved while a slot's state is stale.
    #[tokio::test]
    async fn an_agents_activity_and_a_recorded_turn_move_the_revision() {
        use farcooler_agent_core::event::{AgentEvent, Role};
        let (_dir, svc, repo) = crate::test_support::fixture().await;
        crate::reconcile::repository(&svc, repo).await.unwrap();
        let worktree = svc.store.list_worktrees_for_repository(repo).unwrap().remove(0);
        let board = svc.store.ensure_main_workspace(repo).unwrap().id;
        let pane = svc.create_terminal(worktree.id, "Agent", "claude").await.expect("a pane").id;
        svc.store.set_terminal_workspace(pane, board).unwrap();
        let watcher = Watcher::new(svc.clone());
        let revisions = &watcher.plan_revisions;
        let held = revisions.current(board);

        let said = AgentEvent::Message { role: Role::Agent, text: "On it".into(), parent: None };
        svc.agents().record(pane, vec![said.clone()], &|_, _| {});
        assert_eq!(revisions.since(board, held), Since::Parts(Parts::SLOTS), "the agent went to work");
        let held = revisions.current(board);
        svc.agents().record(pane, vec![said], &|_, _| {});
        assert_eq!(revisions.since(board, held), Since::Same, "no change of state, no write");

        let spent = crate::usage::record_log(&svc.store, pane, "claude", vec![turn("claude-log:t1")]);
        assert_eq!(spent, vec![board]);
        watcher.announce_spend(spent);
        assert_eq!(revisions.since(board, held), Since::Parts(Parts::THEMES.or(Parts::SLOTS)));
        let held = revisions.current(board);
        let again = crate::usage::record_log(&svc.store, pane, "claude", vec![turn("claude-log:t1")]);
        assert!(again.is_empty(), "a turn read twice is not new spend");
        assert_eq!(revisions.since(board, held), Since::Same);

        watcher.announce_slots_moved(pane);
        assert_eq!(revisions.since(board, held), Since::Parts(Parts::SLOTS), "a doing-now line moved");
    }
}
