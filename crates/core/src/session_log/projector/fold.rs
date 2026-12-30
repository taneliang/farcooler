//! The fold: transcript records in, rows out.
//!
//! A port of the spike's `project.py` (branch agent-architecture, 27bd9f83),
//! with what the spike left out: the rows the design names beyond turns, tools
//! and subagents; a gap where a record cannot be read; and the hook overlay in
//! `hooks.rs`, which needs the transcript's turn and the hooks' turn kept
//! apart (see `Projection::turn`).
//!
//! Line order is the only order trusted. `timestamp` is read for durations and
//! never to sort: claude's timestamps are not monotonic, and a duration that
//! would come out negative is clamped to zero instead.

use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};

use super::record::{decode, Block, Content, Input, Record, SubagentMeta, ToolUseResult};
use super::rows::*;
pub(super) use super::fold_text::{clip, squeeze, summarize};
use crate::session_log::claude::parse_iso8601_millis;
use crate::session_log::SubagentStatus;

/// The longest prompt a `Turn` row keeps, line breaks and all. Long enough
/// for any typed message and most pastes; a 1 MB paste is cut, with `…`.
pub(super) const PROMPT_CHARS: usize = 16_000;

/// The longest one-line text a queued message, notice or ask keeps.
pub(super) const LINE_CHARS: usize = 200;

/// The longest summary a `Tool` row or a subagent's action line keeps.
pub(super) const SUMMARY_CHARS: usize = 80;

/// What a subagent's own transcript said before anything joined it to the
/// `Agent` call that launched it.
#[derive(Debug, Default, Clone)]
pub(super) struct Orphan {
    tool_count: u32,
    /// What a `<task-notification>` said it used (`<tool_uses>`), for an agent
    /// whose row is not known yet. A count told, not seen: joined as a max.
    told_tools: u32,
    current_action: String,
    last_ms: Option<i64>,
    tokens: u64,
    /// `SubagentStop` arrived for it.
    stopped: bool,
    /// A `<task-notification>` ended it, how and when. On a rebuild the main
    /// transcript is read before any subagent file, so a nested agent's
    /// notification there comes before the row it ends (ov-366 review 1).
    ended: Option<(SubagentState, Option<i64>)>,
}

/// One entry in claude's queue.
#[derive(Debug, Clone)]
struct QueueEntry {
    /// The enqueued text, as written, for `remove`, which names it whole.
    content: String,
    /// Its first words, for matching the prompt a dequeue delivered.
    key: String,
    /// Its `Queued` row, when it is a person's message. One in a check-in's
    /// words has none until a running turn takes it.
    row: Option<usize>,
}

fn queue_key(text: &str) -> String {
    squeeze(text, 40)
}

/// Text claude queues for itself rather than for a person.
pub fn machine_queued(text: &str) -> bool {
    let text = text.trim_start();
    text.starts_with("<task-notification>") || text.starts_with("<agent-message")
}

/// Counts for the benchmark and for logs.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct FoldStats {
    pub lines: u64,
    pub bytes: u64,
    pub gaps: u64,
}

/// One session's rows, folded from its transcripts and its hooks.
#[derive(Debug, Default)]
pub struct Projection {
    pub(super) rows: Vec<Row>,
    pub(super) index: HashMap<String, usize>,
    /// Parallel to `rows`: whether the row is already in `changed`.
    marked: Vec<bool>,
    /// Every scheduled prompt that has fired, as written. Claude queues one,
    /// and tells the hook of it, with nothing to say no person typed it: the
    /// same words again are the schedule's until the transcript says (ov-2229).
    pub(super) scheduled: HashSet<String>,
    /// Rows made for messages in a check-in's words that a running turn took,
    /// each with its `commandUuid` and text, until its attachment says who
    /// sent it.
    unsure: Vec<(Option<String>, String, usize)>,
    changed: Vec<usize>,
    /// The turn the TRANSCRIPT is in. Hooks arrive ahead of the transcript, so
    /// a hook's turn is found by its own `prompt_id` rather than by this, or
    /// the tail of one turn would be filed under the next.
    pub(super) turn: Option<usize>,
    /// The newest `Turn` row, whichever source made it.
    pub(super) newest_turn: Option<usize>,
    /// The time of the transcript's previous record in this turn, which is
    /// when a thinking block began.
    turn_clock: Option<i64>,
    /// `agentId` to its `Subagent` row.
    pub(super) agents: HashMap<String, usize>,
    pub(super) orphans: HashMap<String, Orphan>,
    /// Tool calls counted in each subagent row's own transcript. The row shows
    /// the larger of this and the count its launch result reports, which
    /// covers the same calls: adding them would count each one twice.
    seen_tools: HashMap<usize, u32>,
    /// Claude's queue as its `queue-operation` records leave it, oldest
    /// first: every entry, including the ones that are not a person's message
    /// and so have no row.
    queue: Vec<QueueEntry>,
    /// Dequeues not yet matched to the prompt they delivered. A `dequeue`
    /// record names no entry, and claude does not take the oldest: replayed
    /// over 156 real files, a front-of-queue pop was wrong 1,506 times in
    /// 1,888. The prompt that follows says which it was.
    pending_dequeues: u32,
    /// Hashes of every line with a `uuid` already folded. A rewrite read again
    /// from its start, or a `/resume` back into a session already shown,
    /// re-reads lines this projection has; folding them twice would duplicate
    /// their rows. (Lines without a `uuid` are always folded; see `repeated`.)
    seen_lines: HashSet<u64>,
    /// Turns a `turn_duration` has already timed. A second one is not theirs.
    timed: HashSet<usize>,
    /// Each hook message by its `message_id`, as far as it has arrived.
    pub(super) hook_messages: HashMap<String, super::said::HookMessage>,
    /// The rows in `hook_messages`, so a match need not walk it.
    pub(super) claimed: HashSet<usize>,
    /// Prose rows made from progress updates, which fire no `MessageDisplay`:
    /// a hook's words are never paired with one by its place alone.
    pub(super) updates: HashSet<usize>,
    /// The turn row showing `activity`, so a new one clears just that one.
    activity_shown: Option<usize>,
    /// The next prompt claude's box suggests, read off the screen (ov-409),
    /// and the turn row showing it.
    suggestion: Option<String>,
    suggestion_shown: Option<usize>,
    /// Turns a hook opened that the transcript has not yet written, so a
    /// confirmed turn retires them without walking every row.
    hook_turns: Vec<usize>,
    /// Agents a `SubagentStart` tied to a row by type alone. The hook names
    /// no `tool_use_id`, and folded out of order it can tie two agents of
    /// one type each to the other's row, so its tie holds only until a meta
    /// file or a launch result names the row (`join_surely`).
    pub(super) hook_linked: HashSet<String>,
    /// Uuid-less lines folded so far, by scope and line hash, as the most
    /// copies of each met in any one read of its file (see `repeated`).
    folded_copies: HashMap<u64, u32>,
    /// The same, for the read of each file now under way, by scope.
    read_copies: HashMap<String, HashMap<u64, u32>>,
    /// Held permissions not yet tied to the tool call they hold (`asks.rs`).
    pub(super) perm_waiting: Vec<super::asks::PermWait>,
    /// A tool call's id to the permission row that held it.
    pub(super) tool_asks: HashMap<String, usize>,
    /// Each subagent's tool calls that have not come back, as id, name and
    /// summary: what a permission one of its calls asks for is matched to.
    pub(super) sub_tools: HashMap<String, Vec<(String, String, String)>>,
    /// Asks the runner's hook holds, and what's waiting to be tied (`held.rs`).
    pub(super) held: super::held::HeldAsks,
    /// The held messages the runner gave up on, whose notice is in: said
    /// once however often it's told (`runner_holds.rs`).
    pub(super) runner_dropped: std::collections::HashSet<String>,
    seq: u64,
    /// Bumped by every change; a row's `rev` is the value when it last moved.
    revision: u64,
    pub(super) activity: Option<Activity>,
    pub(super) session_id: Option<String>,
    stats: FoldStats,
    /// What only a codex rollout's fold keeps (`codex.rs`).
    pub(super) codex: super::codex::CodexState,
    /// The files sent, and the Markdown that may name them (`sent_files.rs`).
    pub(super) sent: super::sent_files::SentState,
    /// The agent's task list, and its calls waiting on results (`tasks.rs`).
    pub(super) tasks: super::tasks::TaskState,
    /// Where the main transcript's line being folded is, when the reader
    /// said (`fold_line_at`): a prompt with images keeps it (ov-454).
    line_at: Option<RecordAt>,
    /// Turns that are an agent's report or message, for `name_reports`.
    pub(super) reports: Vec<usize>,
    /// Hashes of the record types nothing reads, already logged
    /// (`record_types`).
    pub(super) unknown_logged: HashSet<u64>,
    /// Rows the per-turn walks covered, for `follow_tests.rs`.
    #[cfg(test)]
    pub(super) walked: std::sync::atomic::AtomicU64,
}

/// The text between `<name>` and `</name>`.
pub(super) fn tag<'t>(text: &'t str, name: &str) -> Option<&'t str> {
    let open = format!("<{name}>");
    let from = text.find(&open)? + open.len();
    let len = text[from..].find(&format!("</{name}>"))?;
    Some(&text[from..from + len])
}

/// The tool count a `<task-notification>` carries, if it carries one.
fn told_tools(body: &str) -> Option<u32> {
    tag(body, "tool_uses").and_then(|n| n.trim().parse().ok())
}

pub(super) fn clamp_end(started: Option<i64>, at: Option<i64>) -> Option<i64> {
    match (started, at) {
        (Some(s), Some(a)) => Some(a.max(s)),
        (_, a) => a,
    }
}

fn subagent_state(word: &str) -> SubagentState {
    match SubagentStatus::parse(word) {
        SubagentStatus::Completed => SubagentState::Completed,
        SubagentStatus::Failed => SubagentState::Failed,
        SubagentStatus::Killed => SubagentState::Killed,
        SubagentStatus::Stopped => SubagentState::Stopped,
    }
}

impl Projection {
    pub fn new() -> Projection {
        Projection::default()
    }

    /// A projection that knows which session it is, so a `SessionStart` for a
    /// different one can be told apart as a rebind.
    pub fn for_session(session_id: &str) -> Projection {
        Projection { session_id: Some(session_id.to_string()), ..Projection::default() }
    }

    pub fn rows(&self) -> &[Row] {
        &self.rows
    }

    pub fn row(&self, id: &str) -> Option<&Row> {
        self.index.get(id).map(|&i| &self.rows[i])
    }

    pub fn stats(&self) -> FoldStats {
        self.stats
    }

    /// The ids of every row added or changed since the last call, in row
    /// order. What a follower sends; the rows themselves are read by id.
    pub fn take_changed(&mut self) -> Vec<String> {
        let mut changed = std::mem::take(&mut self.changed);
        changed.sort_unstable();
        changed
            .into_iter()
            .map(|i| {
                self.marked[i] = false;
                self.rows[i].id.clone()
            })
            .collect()
    }

    /// The projection's current revision: every row with `rev` above a
    /// follower's last-seen value has changed since.
    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub(super) fn touch(&mut self, i: usize) {
        super::words::fill(&mut self.rows[i].kind);
        self.images_changed(i);
        self.revision += 1;
        self.rows[i].rev = self.revision;
        if !self.marked[i] {
            self.marked[i] = true;
            self.changed.push(i);
        }
    }

    pub(super) fn push(&mut self, id: String, turn: Option<usize>, provisional: bool, kind: RowKind) -> usize {
        let i = self.rows.len();
        let turn = turn.map(|t| self.rows[t].id.clone());
        self.index.insert(id.clone(), i);
        self.rows.push(Row { ord: i as u64, rev: 0, id, turn, provisional, retracted: false, born: 0, kind });
        self.marked.push(false);
        self.touch(i);
        self.rows[i].born = self.revision;
        i
    }

    pub(super) fn next_seq(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    /// A gap: one row per reason per turn, counting. Unknown records are
    /// scattered among known ones (a coordinator session writes a
    /// `frame-link` between most of its turns' records), so folding only into
    /// the row just before would still draw hundreds of them.
    pub(super) fn gap(&mut self, reason: GapReason) {
        self.stats.gaps += 1;
        let turn = self.turn.map_or_else(|| "-".to_string(), |t| self.rows[t].id.clone());
        let id = format!("gap:{turn}:{reason:?}");
        if let Some(&i) = self.index.get(&id) {
            if let RowKind::Gap(gap) = &mut self.rows[i].kind {
                gap.count += 1;
            }
            self.touch(i);
            return;
        }
        self.push(id, self.turn, false, RowKind::Gap(Gap { reason, count: 1 }));
    }

    /// Whether `line` is a record already folded, noting it if not.
    ///
    /// Only a record with a `uuid` can be a repeat: claude gives every
    /// message, prompt and system record one, so a second copy of such a line
    /// is the same record read again. A record without one (`queue-operation`
    /// above all) can be written twice on purpose: two identical dequeues in
    /// the same millisecond are two dequeues, 44 times in the real corpus.
    ///
    /// Those are counted instead: the n-th copy met in a read of a file is a
    /// repeat when an earlier read already folded n of them. So a `/resume`
    /// back into a session already shown, which reads its file again from
    /// the start, adds no second Queued row for each enqueue (ov-366), and
    /// twin dequeues in one read still both fold.
    pub(super) fn repeated(&mut self, scope: &str, record: &Record<'_>, line: &[u8]) -> bool {
        if record.uuid.get().is_some() {
            return self.seen(scope, line);
        }
        let key = Self::line_key(scope, line);
        let met = self.read_copies.entry(scope.to_string()).or_default().entry(key).or_default();
        *met += 1;
        let folded = self.folded_copies.entry(key).or_default();
        if *met <= *folded {
            return true;
        }
        *folded = *met;
        false
    }

    /// A file of this scope is being read again from its start (`None`:
    /// every file is), so its uuid-less lines are counted afresh.
    pub fn reread(&mut self, scope: Option<&str>) {
        match scope {
            Some(scope) => {
                self.read_copies.remove(scope);
            }
            None => self.read_copies.clear(),
        }
    }

    fn line_key(scope: &str, line: &[u8]) -> u64 {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        scope.hash(&mut hasher);
        line.hash(&mut hasher);
        hasher.finish()
    }

    /// Whether `line` has been folded already, noting it if not.
    pub(super) fn seen(&mut self, scope: &str, line: &[u8]) -> bool {
        !self.seen_lines.insert(Self::line_key(scope, line))
    }

    /// A turn that failed, whatever ended it first. The transcript writes a
    /// failure as a reply and a `turn_duration` like any other, so a
    /// `Finished` already there is overridden.
    pub(super) fn fail_turn(&mut self, i: usize, detail: &str, at: Option<i64>) {
        let failed = TurnOutcome::Failed { detail: squeeze(detail, LINE_CHARS) };
        let finished = matches!(self.turn_mut(i), Some(t) if t.outcome == Some(TurnOutcome::Finished));
        if finished {
            if let Some(t) = self.turn_mut(i) {
                t.outcome = Some(failed);
            }
            self.touch(i);
        } else {
            self.end_turn(i, at, failed);
        }
    }

    pub(super) fn notice(&mut self, kind: NoticeKind, text: String, at: Option<i64>, provisional: bool) -> usize {
        let id = format!("notice:{}", self.next_seq());
        self.push(id, self.turn, provisional, RowKind::Notice(Notice { kind, text, at_ms: at }))
    }

    /// A screen-only state the view must hand to the terminal.
    pub fn handoff(&mut self, reason: &str, at: Option<i64>) {
        let id = format!("handoff:{}", self.next_seq());
        let turn = self.newest_turn;
        self.push(id, turn, false, RowKind::Handoff(Handoff { reason: reason.to_string(), at_ms: at }));
    }

    /// What claude's registry says the process is doing, shown on the newest
    /// turn and cleared from the one before it.
    pub fn set_activity(&mut self, activity: Activity) {
        self.activity = Some(activity);
        self.show_activity();
    }

    /// The prompt claude's box suggests now (`None` when it suggests none),
    /// shown on the newest turn and cleared from the one before it. It is
    /// only ever a draft the person may take: no row sends it.
    pub fn set_suggestion(&mut self, suggestion: Option<String>) {
        if self.suggestion == suggestion {
            return;
        }
        self.suggestion = suggestion;
        self.show_suggestion();
    }

    /// The `Try "…"` example claude's empty box shows now (`None` when it
    /// shows another text), as the one `Hint` row: made when first seen, its
    /// words emptied when the box says something else. Not a message and
    /// never taken into a draft.
    pub fn set_hint(&mut self, hint: Option<String>) {
        let text = hint.unwrap_or_default();
        let Some(&i) = self.index.get(HINT_ID) else {
            if !text.is_empty() {
                self.push(HINT_ID.to_string(), None, false, RowKind::Hint(Hint { text }));
            }
            return;
        };
        if let RowKind::Hint(hint) = &mut self.rows[i].kind {
            if hint.text != text {
                hint.text = text;
                self.touch(i);
            }
        }
    }

    fn show_suggestion(&mut self) {
        let Some(newest) = self.newest_turn else { return };
        let shown = self.suggestion_shown.replace(newest);
        let want = self.suggestion.clone();
        for (i, want) in [(shown.filter(|&s| s != newest), None), (Some(newest), want)] {
            let Some(i) = i else { continue };
            if let RowKind::Turn(turn) = &mut self.rows[i].kind {
                if turn.suggestion != want {
                    turn.suggestion = want;
                    self.touch(i);
                }
            }
        }
    }

    pub(super) fn show_activity(&mut self) {
        let Some(newest) = self.newest_turn else { return };
        let activity = self.activity;
        let shown = self.activity_shown.replace(newest);
        for (i, want) in [(shown.filter(|&s| s != newest), None), (Some(newest), activity)] {
            let Some(i) = i else { continue };
            if let RowKind::Turn(turn) = &mut self.rows[i].kind {
                if turn.activity != want {
                    turn.activity = want;
                    self.touch(i);
                }
            }
        }
    }

    /// Rows that can belong to `turn`, all added after it: walks start there, not at the session's start.
    pub(super) fn since_turn(&self, turn: usize) -> std::ops::Range<usize> {
        let range = turn..self.rows.len();
        #[cfg(test)]
        self.walked.fetch_add(range.len() as u64, std::sync::atomic::Ordering::Relaxed);
        range
    }

    /// Whether the transcript has written the turn row `id`.
    fn opened(&self, id: &str) -> bool {
        self.index.get(id).is_some_and(|&i| !self.rows[i].provisional)
    }

    pub(super) fn turn_mut(&mut self, i: usize) -> Option<&mut Turn> {
        match &mut self.rows[i].kind {
            RowKind::Turn(turn) => Some(turn),
            _ => None,
        }
    }

    /// End a turn that has not ended, with `outcome`, at `at`.
    pub(super) fn end_turn(&mut self, i: usize, at: Option<i64>, outcome: TurnOutcome) {
        let Some(turn) = self.turn_mut(i) else { return };
        if turn.outcome.is_some() {
            return;
        }
        turn.ended_ms = clamp_end(turn.started_ms, at);
        turn.duration_ms = match (turn.started_ms, turn.ended_ms) {
            (Some(s), Some(e)) => Some(e - s),
            _ => None,
        };
        turn.outcome = Some(outcome);
        self.touch(i);
        self.settle_asks(i, at);
    }

    /// Asks a turn left open are over when the turn is: the keyboard answered
    /// them, or the turn was cut short.
    fn settle_asks(&mut self, turn: usize, at: Option<i64>) {
        let id = self.rows[turn].id.clone();
        for i in self.since_turn(turn) {
            if self.rows[i].turn.as_deref() != Some(&id) {
                continue;
            }
            let row = &mut self.rows[i];
            if let RowKind::Ask(ask) = &mut row.kind {
                // Over with its turn, and no record will confirm it after:
                // the hook that held it is its record.
                if !ask.answered || row.provisional {
                    if !ask.answered {
                        ask.answered = true;
                        ask.answered_ms = at;
                    }
                    row.provisional = false;
                    self.touch(i);
                }
            }
        }
        self.perm_waiting.retain(|w| self.rows[w.ask].provisional);
    }

    /// Open a turn, or confirm the one a hook already opened for this prompt.
    pub(super) fn open_turn(
        &mut self,
        id: String,
        origin: TurnOrigin,
        prompt: &str,
        at: Option<i64>,
        provisional: bool,
    ) -> usize {
        if let Some(&i) = self.index.get(&id) {
            // The same prompt record a second time (a `/resume` into a
            // session already shown re-reads it) must not take the
            // transcript back to a turn it has left.
            let left = !self.rows[i].provisional && self.turn.is_some_and(|t| t != i);
            if !provisional && !left {
                let row = &mut self.rows[i];
                row.provisional = false;
                if let RowKind::Turn(turn) = &mut row.kind {
                    // Written after all: a rebuild that read the file after the
                    // hook arrived saw older turns first.
                    if turn.outcome == Some(TurnOutcome::Unrecorded) {
                        turn.outcome = None;
                        turn.ended_ms = None;
                        turn.duration_ms = None;
                    }
                    turn.started_ms = at.or(turn.started_ms);
                    turn.origin = origin;
                    if turn.prompt.is_empty() || origin != TurnOrigin::Other {
                        let reading = super::harness::reading(origin, prompt, provisional);
                        turn.prompt = clip(&reading.prompt, PROMPT_CHARS);
                        turn.harness = reading.harness;
                    }
                }
                self.touch(i);
                self.note_report(i);
                self.enter_turn(i, at);
            }
            return i;
        }
        let reading = super::harness::reading(origin, prompt, provisional);
        let turn = Turn {
            prompt: clip(&reading.prompt, PROMPT_CHARS),
            origin,
            started_ms: at,
            ended_ms: None,
            duration_ms: None,
            outcome: None,
            background_running: 0,
            activity: None,
            suggestion: None,
            images: Vec::new(),
            source: None,
            tokens: 0,
            harness: reading.harness,
            notice: false,
            aside: None,
            took: None,
        };
        let i = self.push(id, None, provisional, RowKind::Turn(turn));
        self.note_report(i);
        self.newest_turn = Some(i);
        // A new prompt was given: the last suggestion is spent.
        self.suggestion = None;
        self.show_suggestion();
        self.show_activity();
        if provisional {
            self.hook_turns.push(i);
        }
        if !provisional {
            self.enter_turn(i, at);
        }
        i
    }

    /// Make `i` the transcript's turn, ending the one before it if nothing
    /// did. Most turns end with a `turn_duration`; SDK sessions and a turn cut
    /// off by a crash never write one, and a new prompt is proof it is over.
    fn enter_turn(&mut self, i: usize, at: Option<i64>) {
        if self.turn == Some(i) {
            return;
        }
        self.retire_unrecorded(i, at);
        if let Some(previous) = self.turn {
            let end = self.turn_clock.or(at);
            self.end_turn(previous, end, TurnOutcome::Finished);
            self.settle_prose(previous);
        }
        self.turn = Some(i);
        self.turn_clock = at;
    }

    /// Turns a hook opened before `confirmed` that the transcript has now
    /// passed without writing.
    fn retire_unrecorded(&mut self, confirmed: usize, at: Option<i64>) {
        let open = |rows: &[Row], i: usize| rows[i].provisional && matches!(&rows[i].kind, RowKind::Turn(t) if t.outcome.is_none());
        let passed: Vec<usize> = self.hook_turns.iter().copied().filter(|&i| i < confirmed && open(&self.rows, i)).collect();
        for i in passed {
            self.end_turn(i, at, TurnOutcome::Unrecorded);
        }
        let rows = &self.rows;
        self.hook_turns.retain(|&i| open(rows, i));
    }

    /// The transcript's turn, opening a placeholder when a record arrives with
    /// none: a file read from the middle, or a session that began before the
    /// first prompt was written.
    ///
    /// Also when the transcript's turn is over and timed but claude carries
    /// on with no prompt record (seen in real sessions: a run of replies and
    /// a second `turn_duration` with no prompt between them). Unless a hook
    /// heard a prompt since, that work is a turn of its own, and its
    /// `turn_duration` is not the last turn's.
    fn ensure_turn(&mut self, at: Option<i64>) -> usize {
        if let Some(i) = self.turn.filter(|i| !self.timed.contains(i)) {
            return i;
        }
        // A hook heard the prompt this answers, and its record is one the
        // fold couldn't read: the work is that turn's, not a nameless one's.
        let heard = self.hook_turns.iter().rev().copied().find(|&i| {
            self.turn.is_none_or(|t| i > t)
                && self.rows[i].provisional
                && matches!(&self.rows[i].kind, RowKind::Turn(t) if t.started_ms <= at && t.outcome != Some(TurnOutcome::Unrecorded))
        });
        if let Some(i) = heard {
            self.rows[i].provisional = false;
            self.touch(i);
            self.enter_turn(i, at);
            return i;
        }
        let id = format!("turn:resumed:{}", self.next_seq());
        self.open_turn(id, TurnOrigin::Other, "", at, false)
    }

    // -----------------------------------------------------------------
    // The main transcript
    // -----------------------------------------------------------------

    /// Fold one complete line of the main transcript.
    pub fn fold_line(&mut self, line: &[u8]) {
        self.stats.lines += 1;
        self.stats.bytes += line.len() as u64;
        let Some(record) = decode(line) else {
            self.gap(GapReason::Unparsed);
            return;
        };
        if self.repeated("", &record, line) {
            return;
        }
        let at = record.timestamp.get().and_then(parse_iso8601_millis);
        match record.kind.get() {
            Some("user") => self.user(&record, at),
            Some("assistant") => self.assistant(&record, at),
            Some("system") => self.system(&record, at),
            Some("queue-operation") => self.queue_operation(&record, at),
            Some("attachment") => self.attachment(&record, at),
            Some(kind) if super::record_types::silent(kind) => {}
            _ => self.unknown_type(&record),
        }
    }

    /// `fold_line`, for the line that starts at `at`.
    pub fn fold_line_at(&mut self, line: &[u8], at: RecordAt) {
        self.line_at = Some(at);
        self.fold_line(line);
        self.line_at = None;
    }

    /// Count one line read, for `stats`.
    pub(super) fn count_line(&mut self, bytes: usize) {
        self.stats.lines += 1;
        self.stats.bytes += bytes as u64;
    }

    /// A line the reader skipped for its size.
    pub fn fold_too_large(&mut self, bytes: u64) {
        self.stats.lines += 1;
        self.stats.bytes += bytes;
        self.gap(GapReason::TooLarge);
    }

    /// The file was replaced or shrank; what follows is read from its start.
    pub fn fold_rewritten(&mut self) {
        self.gap(GapReason::Rewritten);
    }

    fn user(&mut self, record: &Record<'_>, at: Option<i64>) {
        let message = record.message.0.as_ref();
        let content = message.map(|m| &m.content);
        let mut text: Option<&str> = None;
        let mut results = false;
        let mut images = Vec::new();
        match content {
            Some(Content::Text(t)) => text = Some(t),
            Some(Content::Blocks(blocks)) => {
                for block in blocks.iter().filter_map(|b| b.0.as_ref()) {
                    match block.kind.get() {
                        Some("tool_result") => {
                            results = true;
                            self.tool_result(block, record.tool_use_result.0.as_ref(), at);
                        }
                        Some("text") if text.is_none() => text = block.text.get(),
                        Some("image") => {
                            let mime = block.source.0.as_ref().and_then(|s| s.media_type.get()).unwrap_or_default();
                            images.push(PromptImage { mime: mime.to_string() });
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        // A companion record (an image's source line) shares its prompt's
        // promptId and opens nothing. But claude also writes whole prompts as
        // isMeta: a scheduled heartbeat, a message from another session, each
        // with its own new promptId and `promptSource: system` (1,707 of them
        // in 156 real files), and those are turns. A hook may have opened the
        // turn already (`UserPromptSubmit` carries the same promptId): only
        // a turn the transcript has written is one this record accompanies,
        // or the record that would confirm it is dropped, the turn is shown
        // "Not recorded", and its work lands in a second turn (ov-474).
        let companion = record.is_meta.yes()
            && record.prompt_id.get().is_none_or(|p| self.opened(&format!("turn:{p}")) || record.prompt_source.get().is_none());
        if results || companion || record.is_compact_summary.yes() {
            self.turn_clock = at.or(self.turn_clock);
            return;
        }
        // A prompt of pictures alone is a prompt: skipped, its turn stayed the
        // hook's while the replies went to another, and each reply's late
        // hook, finding no match in its own turn, drew it again (ov-2241).
        let text = match text {
            Some(text) => text,
            None if record.prompt_source.get().is_some() && !images.is_empty() => "",
            None => return,
        };
        let trimmed = text.trim_start();
        if trimmed.starts_with("[Request interrupted by user") {
            if let Some(turn) = self.turn {
                self.end_turn(turn, at, TurnOutcome::Interrupted);
                self.settle_prose(turn);
            }
            return;
        }
        if let Some(body) = trimmed.strip_prefix("<task-notification>") {
            self.task_notification(body, at);
        } else if let Some(name) = trimmed.starts_with("<command-name>").then(|| tag(trimmed, "command-name")).flatten() {
            self.notice(NoticeKind::Command, name.trim().to_string(), at, false);
            return;
        } else if trimmed.starts_with("<local-command-stdout>") || trimmed.starts_with("<local-command-caveat>") {
            return;
        }
        let Some(source) = record.prompt_source.get() else {
            if record.prompt_id.get().is_none() {
                return;
            }
            let id = format!("turn:{}", record.prompt_id.get().unwrap_or_default());
            self.open_turn(id, TurnOrigin::Other, text, at, false);
            return;
        };
        // A scheduled task's firing: claude 2.1.28x says so twice, as
        // `turnOrigin` and as the task's id (657 and 705 times in the corpus).
        let scheduled = record.turn_origin.get() == Some("scheduled") || record.scheduled_task_id.get().is_some();
        let origin = match source {
            "typed" | "suggestion_accepted" => TurnOrigin::Typed,
            "queued" => TurnOrigin::Queued,
            "system" if trimmed.starts_with("<task-notification>") => TurnOrigin::Notification,
            "system" if scheduled => TurnOrigin::Scheduled,
            "system" => TurnOrigin::System,
            "sdk" => TurnOrigin::Sdk,
            _ => TurnOrigin::Other,
        };
        let id = match (record.prompt_id.get(), record.uuid.get()) {
            (Some(p), _) => format!("turn:{p}"),
            (None, Some(u)) => format!("turn:u:{u}"),
            (None, None) => format!("turn:{}", self.next_seq()),
        };
        self.delivered(text);
        if origin == TurnOrigin::Scheduled {
            self.scheduled.insert(text.to_string());
        }
        let i = self.open_turn(id, origin, text, at, false);
        if !images.is_empty() {
            let source = self.line_at.clone();
            if let Some(turn) = self.turn_mut(i) {
                turn.images = images;
                turn.source = source;
            }
            self.touch(i);
        }
    }

    /// A prompt arrived: if a dequeue is waiting to be matched, this is what
    /// it took. The entry whose first words are the prompt's, else (claude
    /// rewrites a peer's `<agent-message>` before delivering it) the newest
    /// entry that is no person's message.
    ///
    /// Its `Queued` row is taken back: the turn it became shows the message,
    /// with where it came from, and the row beside it was the same words
    /// twice (ov-452). A row a mid-turn `remove` sent stays, being the only
    /// place that message shows.
    fn delivered(&mut self, prompt: &str) {
        if self.pending_dequeues == 0 {
            return;
        }
        self.pending_dequeues -= 1;
        // Pictures alone: claude queues no words for them, so no entry is theirs.
        if prompt.trim().is_empty() {
            return;
        }
        let key = queue_key(prompt);
        let found = self
            .queue
            .iter()
            .position(|e| e.key == key)
            .or_else(|| self.queue.iter().rposition(|e| e.row.is_none()));
        if let Some(n) = found {
            let entry = self.queue.remove(n);
            if let Some(i) = entry.row {
                self.retract(i);
            }
        }
    }

    /// `queued_command`: a queued message claude took into the running turn.
    /// A background agent's notification is delivered this way when it lands
    /// mid-turn, and for 834 of 1,164 real async agents it was the only
    /// record of their end (claude.rs's `notified` reads it too).
    fn attachment(&mut self, record: &Record<'_>, at: Option<i64>) {
        let Some(attachment) = record.attachment.0.as_ref() else { return };
        if attachment.kind.get() != Some("queued_command") {
            return;
        }
        let prompt = attachment.prompt.get().unwrap_or_default().trim_start();
        if let Some(body) = prompt.strip_prefix("<task-notification>") {
            self.task_notification(body, at);
        }
        let source = attachment.source_uuid.get();
        let found = self.unsure.iter().position(|(uuid, text, _)| match (uuid.as_deref(), source) {
            (Some(uuid), Some(source)) => uuid == source,
            _ => Some(text.as_str()) == attachment.prompt.get(),
        });
        if let Some(n) = found {
            let (_, _, row) = self.unsure.remove(n);
            if attachment.nobody_typed() {
                self.retract(row);
            }
        }
    }

    fn assistant(&mut self, record: &Record<'_>, at: Option<i64>) {
        let turn = self.ensure_turn(at);
        let Some(message) = record.message.0.as_ref() else { return };
        // Claude reporting a failed request in the model's place: the turn
        // failed, and the text is why, not something the model said.
        if record.is_api_error.yes() {
            let detail = match &message.content {
                Content::Blocks(blocks) => blocks.iter().filter_map(|b| b.0.as_ref()).find_map(|b| b.text.get()),
                Content::Text(t) => Some(t.as_ref()),
                Content::None => None,
            };
            self.fail_turn(turn, detail.unwrap_or("The request failed"), at);
            self.turn_clock = at.or(self.turn_clock);
            return;
        }
        if let Some(tokens) = message.tokens() {
            if self.turn_mut(turn).is_some_and(|t| std::mem::replace(&mut t.tokens, tokens) != tokens) {
                self.touch(turn);
            }
        }
        let ends = message.stop_reason.get() == Some("end_turn");
        let uuid = record.uuid.get().map(str::to_string).unwrap_or_else(|| format!("r{}", self.next_seq()));
        if let Content::Blocks(blocks) = &message.content {
            let last_text = blocks
                .iter()
                .rposition(|b| b.0.as_ref().is_some_and(|b| b.kind.get() == Some("text") && b.text.get().is_some_and(|t| !t.trim().is_empty())));
            for (n, block) in blocks.iter().enumerate() {
                let Some(block) = block.0.as_ref() else { continue };
                match block.kind.get() {
                    Some("text") => {
                        let Some(text) = block.text.get().filter(|t| !t.trim().is_empty()) else { continue };
                        self.prose(turn, format!("prose:{uuid}:{n}"), text, ends && Some(n) == last_text, at);
                    }
                    Some("thinking") if record.update(block).is_some() => {
                        let text = record.update(block).unwrap_or_default();
                        let i = self.prose(turn, format!("prose:{uuid}:{n}"), text, false, at);
                        self.updates.insert(i);
                    }
                    Some("thinking") | Some("redacted_thinking") => {
                        let started = self.turn_clock;
                        let kind = RowKind::Thinking(Thinking { started_ms: started, ended_ms: clamp_end(started, at) });
                        self.push(format!("think:{uuid}:{n}"), Some(turn), false, kind);
                    }
                    Some("tool_use") => self.tool_use(turn, block, at, false),
                    _ => {}
                }
            }
        }
        if ends {
            self.end_turn(turn, at, TurnOutcome::Finished);
        }
        self.turn_clock = at.or(self.turn_clock);
    }

    /// An `Agent`, a question, a plan exit, or any other tool. `provisional`
    /// when a `PreToolUse` hook announced it ahead of the transcript.
    pub(super) fn tool_use(&mut self, turn: usize, block: &Block<'_>, at: Option<i64>, provisional: bool) {
        let Some(id) = block.id.get() else { return };
        let name = block.name.get().unwrap_or_default();
        if super::tasks::writes_tasks(name) {
            return self.task_call(turn, id, name, block.input.raw.as_deref(), provisional);
        }
        let empty = Input::default();
        let input = block.input.fields.as_ref().unwrap_or(&empty);
        let (row_id, kind) = match name {
            "Agent" | "Task" => {
                let sub = Subagent {
                    tool_use_id: id.to_string(),
                    agent_id: None,
                    agent_type: input.subagent_type.get().unwrap_or("general-purpose").to_string(),
                    description: input.description.get().map(|d| squeeze(d, SUMMARY_CHARS)).unwrap_or_default(),
                    background: input.run_in_background.yes(),
                    status: SubagentState::Running,
                    started_ms: at,
                    ended_ms: None,
                    tool_count: 0,
                    current_action: String::new(),
                    last_ms: at,
                    ..Subagent::default()
                };
                (format!("sub:{id}"), RowKind::Subagent(sub))
            }
            "AskUserQuestion" | "ExitPlanMode" => {
                let (kind, text) = if name == "ExitPlanMode" {
                    (AskKind::PlanExit, input.plan.get().map(|p| squeeze(p, LINE_CHARS)).unwrap_or_default())
                } else {
                    let question = input.questions.0.first().and_then(|q| q.0.as_ref()).and_then(|q| q.question.get());
                    (AskKind::Question, question.map(|q| squeeze(q, LINE_CHARS)).unwrap_or_default())
                };
                let ask = Ask {
                    kind,
                    text,
                    tool: Some(name.to_string()),
                    asked_ms: at,
                    answered_ms: None,
                    answered: false,
                    held: None,
                    questions: super::held::questions_of(input),
                    plan: if name == "ExitPlanMode" { super::held::plan_of(input) } else { None },
                    answered_by: None,
                    answered_person: None,
                    answered_for: None,
                };
                (format!("ask:{id}"), RowKind::Ask(ask))
            }
            _ => {
                let tool = Tool {
                    operation: None,
                    name: name.to_string(),
                    summary: summarize(input),
                    status: ToolStatus::Running,
                    started_ms: at,
                    ended_ms: None,
                    diff: Vec::new(),
                    file_path: input.file_path.get().map(str::to_string),
                    input: block.input.raw.as_deref().and_then(super::detail::input_text_of),
                    result: None,
                    sent: None,
                };
                if name == super::sent_files::TOOL {
                    self.send_asked(id, block.input.raw.as_deref());
                }
                (format!("tool:{id}"), RowKind::Tool(tool))
            }
        };
        if let Some(&i) = self.index.get(&row_id) {
            // A hook announced it; the transcript confirms it, and its own
            // time and input are the record.
            if !provisional && self.rows[i].provisional {
                self.rows[i].provisional = false;
                let keep_status = std::mem::replace(&mut self.rows[i].kind, kind);
                if let (RowKind::Tool(old), RowKind::Tool(new)) = (&keep_status, &mut self.rows[i].kind) {
                    new.sent = old.sent.clone();
                    if old.status != ToolStatus::Running {
                        new.status = old.status;
                        new.ended_ms = clamp_end(new.started_ms, old.ended_ms);
                    }
                }
                // A hold the hook put on the row, and who answered it, are
                // the runner's to say, not the record's (`held.rs`).
                if let (RowKind::Ask(old), RowKind::Ask(new)) = (&keep_status, &mut self.rows[i].kind) {
                    new.held = old.held.clone();
                    new.answered_by = old.answered_by.clone();
                    new.answered_person = old.answered_person.clone();
                    new.answered_for = old.answered_for.clone();
                    if new.questions.is_empty() {
                        new.questions = old.questions.clone();
                    }
                    new.plan = new.plan.take().or_else(|| old.plan.clone());
                }
                self.touch(i);
                self.tool_confirmed(id);
            }
            return;
        }
        let summary = match &kind {
            RowKind::Tool(tool) => Some((tool.name.clone(), tool.summary.clone())),
            _ => None,
        };
        let dialog = matches!(&kind, RowKind::Ask(_));
        let pushed = self.push(row_id, Some(turn), provisional, kind);
        if let Some((name, summary)) = summary {
            self.link_tool(None, id, &name, &summary, !provisional);
        }
        if dialog {
            self.dialog_row_up(pushed, name);
        }
    }

    fn tool_result(&mut self, block: &Block<'_>, result: Option<&ToolUseResult<'_>>, at: Option<i64>) {
        let Some(id) = block.tool_use_id.get() else { return };
        let failed = block.is_error.yes();
        if self.task_result(id, failed, block.content.0.as_deref(), result) {
            return;
        }
        if let Some(&i) = self.index.get(&format!("tool:{id}")) {
            let is_tool = matches!(self.rows[i].kind, RowKind::Tool(_));
            if let RowKind::Tool(tool) = &mut self.rows[i].kind {
                tool.status = if failed { ToolStatus::Failed } else { ToolStatus::Done };
                tool.ended_ms = clamp_end(tool.started_ms, at);
                tool.result = block.content.0.clone();
                if let Some(result) = result {
                    tool.diff = result
                        .structured_patch
                        .0
                        .iter()
                        .filter_map(|h| h.0.as_ref())
                        .map(|h| Hunk {
                            old_start: h.old_start.int().unwrap_or(0).max(0) as u32,
                            old_lines: h.old_lines.int().unwrap_or(0).max(0) as u32,
                            new_start: h.new_start.int().unwrap_or(0).max(0) as u32,
                            new_lines: h.new_lines.int().unwrap_or(0).max(0) as u32,
                            lines: h.lines.0.iter().filter_map(|l| l.get().map(str::to_string)).collect(),
                        })
                        .collect();
                    if let Some(path) = result.file_path.get() {
                        tool.file_path = Some(path.to_string());
                    }
                }
            }
            self.rows[i].provisional = false;
            if let Some(result) = result.filter(|_| is_tool) {
                self.send_answered(i, id, result);
            }
            self.touch(i);
            if is_tool {
                self.tool_confirmed(id);
                self.tool_done(id, at);
            }
            return;
        }
        if let Some(&i) = self.index.get(&format!("sub:{id}")) {
            self.subagent_result(i, failed, result, at);
            return;
        }
        if let Some(&i) = self.index.get(&format!("ask:{id}")) {
            if let RowKind::Ask(ask) = &mut self.rows[i].kind {
                ask.answered = true;
                ask.answered_ms = at;
            }
            self.touch(i);
        }
    }

    /// The `Agent` call `i` came back: launched in the background, or over.
    pub(super) fn subagent_result(&mut self, i: usize, failed: bool, result: Option<&ToolUseResult<'_>>, at: Option<i64>) {
        if let Some(result) = result {
            if let Some(agent_id) = result.agent_id.get() {
                self.join_surely(agent_id, i);
            }
            if let RowKind::Subagent(sub) = &mut self.rows[i].kind {
                if let Some(count) = result.total_tool_use_count.int() {
                    sub.tool_count = sub.tool_count.max(count.max(0) as u32);
                }
                if let Some(kind) = result.agent_type.get() {
                    sub.agent_type = kind.to_string();
                }
            }
        }
        let status = result.and_then(|r| r.status.get());
        match status {
            Some("async_launched") => {
                if let RowKind::Subagent(sub) = &mut self.rows[i].kind {
                    sub.background = true;
                }
                self.touch(i);
            }
            _ => {
                let state = if failed { SubagentState::Failed } else { subagent_state(status.unwrap_or("completed")) };
                self.end_subagent(i, state, at);
            }
        }
        self.count_background(i);
    }

    pub(super) fn end_subagent(&mut self, i: usize, state: SubagentState, at: Option<i64>) {
        if let RowKind::Subagent(sub) = &mut self.rows[i].kind {
            // The first real end stands (a presumed one gives way, ov-612): a notification
            // can repeat, and claude writes one ending as several records (queue, attachment, prompt).
            if sub.status != SubagentState::Running && sub.ended_ms.is_some() && !std::mem::take(&mut sub.presumed) {
                return;
            }
            sub.status = state;
            sub.ended_ms = clamp_end(sub.started_ms, at);
        }
        self.touch(i);
        self.count_background(i);
        if let RowKind::Subagent(Subagent { agent_id: Some(agent), .. }) = &self.rows[i].kind {
            let agent = agent.clone();
            self.subagent_asks_over(&agent, at);
        }
    }

    /// Tie an `agentId` to its row, and give the row whatever its own
    /// transcript said before the tie was known.
    pub(super) fn join_agent(&mut self, agent_id: &str, i: usize) {
        self.agents.insert(agent_id.to_string(), i);
        let orphan = self.orphans.remove(agent_id);
        if let RowKind::Subagent(sub) = &mut self.rows[i].kind {
            sub.agent_id = Some(agent_id.to_string());
            if let Some(orphan) = &orphan {
                let seen = self.seen_tools.entry(i).or_default();
                *seen += orphan.tool_count;
                sub.tool_count = sub.tool_count.max(*seen).max(orphan.told_tools);
                if !orphan.current_action.is_empty() {
                    sub.current_action = orphan.current_action.clone();
                }
                if orphan.tokens > 0 {
                    sub.tokens = orphan.tokens;
                }
                sub.last_ms = sub.last_ms.max(orphan.last_ms);
            }
        }
        self.touch(i);
        self.name_reports(agent_id);
        match orphan {
            Some(Orphan { ended: Some((state, at)), .. }) => self.end_subagent(i, state, at),
            Some(Orphan { stopped: true, .. }) => self.end_subagent(i, SubagentState::Completed, None),
            _ => {}
        }
    }

    /// Recount the background agents still running for the turn row `sub`
    /// belongs to.
    pub(super) fn count_background(&mut self, sub: usize) {
        let Some(turn_id) = self.rows[sub].turn.clone() else { return };
        let Some(&t) = self.index.get(&turn_id) else { return };
        let running = self.rows[self.since_turn(t)]
            .iter()
            .filter(|r| !r.retracted)
            .filter(|r| r.turn.as_deref() == Some(&turn_id))
            .filter(|r| matches!(&r.kind, RowKind::Subagent(s) if s.background && s.status == SubagentState::Running))
            .count() as u32;
        if let Some(turn) = self.turn_mut(t) {
            if turn.background_running != running {
                turn.background_running = running;
                self.touch(t);
            }
        }
    }

    /// `<task-notification>`: a background agent (or shell) stopped. It may
    /// repeat for one agent, once per stop.
    pub(super) fn task_notification(&mut self, body: &str, at: Option<i64>) {
        let agent = tag(body, "task-id").map(str::trim);
        let tool = tag(body, "tool-use-id").map(str::trim);
        let status = tag(body, "status").unwrap_or("completed");
        let row = agent
            .and_then(|a| self.agents.get(a).copied())
            .or_else(|| tool.and_then(|t| self.index.get(&format!("sub:{t}")).copied()));
        if let Some(i) = row {
            if let (Some(agent), RowKind::Subagent(sub)) = (agent, &self.rows[i].kind) {
                if sub.agent_id.is_none() {
                    self.join_agent(agent, i);
                }
            }
            // Its own count, when no transcript of the agent's was read: the
            // notification's `<tool_uses>` (a transcript's count never shrinks).
            if let (Some(told), RowKind::Subagent(sub)) = (told_tools(body), &mut self.rows[i].kind) {
                sub.tool_count = sub.tool_count.max(told);
            }
            self.end_subagent(i, subagent_state(status), at);
        } else if let Some(agent) = agent {
            // No row yet: kept, and applied when the agent is joined.
            let orphan = self.orphans.entry(agent.to_string()).or_default();
            orphan.ended = orphan.ended.or(Some((subagent_state(status), at)));
            orphan.told_tools = orphan.told_tools.max(told_tools(body).unwrap_or(0));
        }
    }

    fn system(&mut self, record: &Record<'_>, at: Option<i64>) {
        match record.subtype.get() {
            Some("turn_duration") => {
                let Some(turn) = self.turn else { return };
                if !self.timed.insert(turn) {
                    return;
                }
                self.end_turn(turn, at, TurnOutcome::Finished);
                if let Some(ms) = record.duration_ms.int() {
                    if let Some(t) = self.turn_mut(turn) {
                        t.duration_ms = Some(ms.max(0));
                    }
                }
                self.rows[turn].provisional = false;
                self.touch(turn);
                self.settle_prose(turn);
            }
            Some("compact_boundary") => {
                let trigger = record.compact.0.as_ref().and_then(|c| c.trigger.get()).unwrap_or("");
                let text = if trigger == "auto" { "Context compacted automatically" } else { "Context compacted" };
                // A `SessionStart` hook with `source: compact` may already have
                // put a provisional notice up; this confirms it.
                let waiting = (0..self.rows.len()).rev().find(|&i| {
                    self.rows[i].provisional && matches!(&self.rows[i].kind, RowKind::Notice(n) if n.kind == NoticeKind::Compacted)
                });
                match waiting {
                    Some(i) => {
                        self.rows[i].provisional = false;
                        if let RowKind::Notice(n) = &mut self.rows[i].kind {
                            n.text = text.to_string();
                            n.at_ms = at;
                        }
                        self.touch(i);
                    }
                    None => {
                        self.notice(NoticeKind::Compacted, text.to_string(), at, false);
                    }
                }
            }
            Some("local_command") => {
                // Only the record that names the command; the one carrying its
                // output (`<local-command-stdout>`) is not a notice.
                let content = record.content.get().unwrap_or_default().trim_start();
                let name = content.starts_with("<command-name>").then(|| tag(content, "command-name")).flatten().unwrap_or("").trim();
                if !name.is_empty() {
                    self.notice(NoticeKind::Command, name.to_string(), at, false);
                }
            }
            Some("api_error") => {
                let text = record
                    .error
                    .0
                    .as_ref()
                    .and_then(|e| e.formatted.get().or(e.message.get()))
                    .unwrap_or("The request failed");
                self.notice(NoticeKind::ApiError, squeeze(text, LINE_CHARS), at, false);
            }
            _ => {}
        }
    }

    fn queue_operation(&mut self, record: &Record<'_>, at: Option<i64>) {
        let content = record.content.get().unwrap_or_default();
        match record.operation.get() {
            Some("enqueue") => {
                // 131 real files begin with an enqueue that carries nothing.
                if content.trim().is_empty() {
                    return;
                }
                let row = (!machine_queued(content) && !self.scheduled.contains(content)).then(|| {
                    let id = format!("queued:{}", self.next_seq());
                    let queued = Queued { text: squeeze(content, LINE_CHARS), state: QueuedState::Waiting, at_ms: at };
                    self.push(id, self.turn, false, RowKind::Queued(queued))
                });
                // claude.rs's `notified` reads an enqueued notification as the
                // agent's end; so does this.
                if let Some(body) = content.trim_start().strip_prefix("<task-notification>") {
                    self.task_notification(body, at);
                }
                self.queue.push(QueueEntry { content: content.to_string(), key: queue_key(content), row });
            }
            Some("dequeue") => self.pending_dequeues += 1,
            Some("remove") => {
                let Some(n) = self.queue.iter().position(|e| e.content == content) else { return };
                let entry = self.queue.remove(n);
                // Absorbed into the running turn, or handed to the agent: sent
                // either way. Only a remove with no such reason is taken back.
                let sent = matches!(record.reason.get(), Some("absorbed_mid_turn" | "delivered_to_agent"));
                if let Some(i) = entry.row {
                    self.set_queued(i, if sent { QueuedState::Sent } else { QueuedState::Withdrawn });
                } else if sent && !machine_queued(content) {
                    // Held back for having a check-in's words, but no turn will
                    // follow to show it: a person's until its attachment says
                    // otherwise, or what they typed is lost (ov-2229).
                    let id = format!("queued:{}", self.next_seq());
                    let queued = Queued { text: squeeze(content, LINE_CHARS), state: QueuedState::Sent, at_ms: at };
                    let row = self.push(id, self.turn, false, RowKind::Queued(queued));
                    self.unsure.push((record.command_uuid.get().map(str::to_string), content.to_string(), row));
                }
            }
            // Everything waiting goes back to the input box.
            Some("popAll") => {
                for entry in std::mem::take(&mut self.queue) {
                    if let Some(i) = entry.row {
                        self.set_queued(i, QueuedState::Withdrawn);
                    }
                }
                self.pending_dequeues = 0;
            }
            _ => {}
        }
    }

    pub(super) fn set_queued(&mut self, i: usize, state: QueuedState) {
        if let RowKind::Queued(q) = &mut self.rows[i].kind {
            q.state = state;
        }
        self.touch(i);
    }

    // -----------------------------------------------------------------
    // Subagent transcripts
    // -----------------------------------------------------------------

    /// Fold one line of `subagents/agent-<agent_id>.jsonl`. `meta` is its
    /// `.meta.json`, when it has been written: its `toolUseId` is the join
    /// onto the parent's `Agent` call, available before the parent's result
    /// names the `agentId` (which, for a foreground agent, is not until it
    /// ends).
    pub fn fold_subagent_line(&mut self, agent_id: &str, meta: Option<&SubagentMeta>, line: &[u8]) {
        self.stats.lines += 1;
        self.stats.bytes += line.len() as u64;
        if !self.is_joined(agent_id) {
            if let Some(meta) = meta {
                self.join_by_meta(agent_id, meta);
            }
        }
        let Some(record) = decode(line) else {
            self.stats.gaps += 1;
            return;
        };
        if self.repeated(agent_id, &record, line) {
            return;
        }
        let at = record.timestamp.get().and_then(parse_iso8601_millis);
        self.subagent_record(agent_id, &record, at);
        let mut tools = 0u32;
        let mut action = None;
        let tokens = record.message.0.as_ref().filter(|_| record.kind.get() == Some("assistant")).and_then(|m| m.tokens());
        if record.kind.get() == Some("assistant") {
            if let Some(Content::Blocks(blocks)) = record.message.0.as_ref().map(|m| &m.content) {
                for block in blocks.iter().filter_map(|b| b.0.as_ref()) {
                    if block.kind.get() == Some("tool_use") {
                        tools += 1;
                        let summary = block.input.fields.as_ref().map(summarize).unwrap_or_default();
                        let name = block.name.get().unwrap_or("Tool");
                        action = Some(if summary.is_empty() { name.to_string() } else { format!("{name} {summary}") });
                    }
                }
            }
        }
        match self.agents.get(agent_id).copied() {
            Some(i) => {
                if let RowKind::Subagent(sub) = &mut self.rows[i].kind {
                    let seen = self.seen_tools.entry(i).or_default();
                    *seen += tools;
                    sub.tool_count = sub.tool_count.max(*seen);
                    if let Some(action) = action {
                        sub.current_action = action;
                    }
                    if let Some(tokens) = tokens {
                        sub.tokens = tokens;
                    }
                    sub.last_ms = sub.last_ms.max(at);
                }
                self.touch(i);
            }
            None => {
                let orphan = self.orphans.entry(agent_id.to_string()).or_default();
                orphan.tool_count += tools;
                if let Some(action) = action {
                    orphan.current_action = action;
                }
                if let Some(tokens) = tokens {
                    orphan.tokens = tokens;
                }
                orphan.last_ms = orphan.last_ms.max(at);
            }
        }
    }

    /// Whether a subagent's `agentId` is tied to its row yet.
    ///
    /// One a `SubagentStart` tied by type alone is not: its meta file still
    /// gets to say which row it is.
    pub fn is_joined(&self, agent_id: &str) -> bool {
        self.agents.contains_key(agent_id) && !self.hook_linked.contains(agent_id)
    }

    /// `SubagentStop` for an agent no row has claimed yet: remembered, and
    /// applied when the join arrives.
    pub(super) fn stop_orphan(&mut self, agent_id: &str) {
        self.orphans.entry(agent_id.to_string()).or_default().stopped = true;
    }

    /// Join an agent to its row through its meta file, and take what the meta
    /// says about it that the `Agent` call did not.
    pub fn join_by_meta(&mut self, agent_id: &str, meta: &SubagentMeta) {
        let Some(tool) = meta.tool_use_id.as_deref() else { return };
        let Some(&i) = self.index.get(&format!("sub:{tool}")) else { return };
        if let RowKind::Subagent(sub) = &mut self.rows[i].kind {
            if let Some(kind) = &meta.agent_type {
                sub.agent_type = kind.clone();
            }
            if sub.description.is_empty() {
                sub.description = meta.description.as_deref().map(|d| squeeze(d, SUMMARY_CHARS)).unwrap_or_default();
            }
            if meta.request_shape.as_deref() == Some("background") {
                sub.background = true;
            }
        }
        self.join_surely(agent_id, i);
        self.count_background(i);
    }

    /// Tie `agent_id` to row `i` on a record that names both: a meta file's
    /// `toolUseId`, or a launch result's `agentId`. A tie a `SubagentStart`
    /// made otherwise is undone first, on both sides: the agent leaves the
    /// row it was given, taking what its transcript said with it, and an
    /// agent the hook gave row `i` leaves it for its own meta to place.
    pub(super) fn join_surely(&mut self, agent_id: &str, i: usize) {
        self.hook_linked.remove(agent_id);
        if self.agents.get(agent_id) == Some(&i) {
            return;
        }
        if let Some(j) = self.agents.get(agent_id).copied() {
            self.untie(agent_id, j);
        }
        if let RowKind::Subagent(Subagent { agent_id: Some(other), .. }) = &self.rows[i].kind {
            let other = other.clone();
            if self.hook_linked.contains(&other) {
                self.untie(&other, i);
            }
        }
        self.join_agent(agent_id, i);
    }

    /// Undo a hook's tie of `agent_id` to row `j`: what its transcript gave
    /// the row, and an end it reached, go back to the agent as an orphan's,
    /// for its right row.
    fn untie(&mut self, agent_id: &str, j: usize) {
        self.agents.remove(agent_id);
        let seen = self.seen_tools.remove(&j).unwrap_or(0);
        if let RowKind::Subagent(sub) = &mut self.rows[j].kind {
            let orphan = self.orphans.entry(agent_id.to_string()).or_default();
            orphan.tool_count += seen;
            if !sub.current_action.is_empty() {
                orphan.current_action = std::mem::take(&mut sub.current_action);
            }
            orphan.last_ms = orphan.last_ms.max(sub.last_ms);
            let tokens = std::mem::take(&mut sub.tokens);
            if tokens > 0 {
                orphan.tokens = tokens;
            }
            // An end that came by this agent's id (its stop) is its own, not
            // the row's: it goes with the agent, and the row runs again.
            if sub.status != SubagentState::Running {
                orphan.ended = orphan.ended.or(Some((sub.status, sub.ended_ms)));
                sub.status = SubagentState::Running;
                sub.ended_ms = None;
            }
            sub.agent_id = None;
            sub.tool_count = 0;
            sub.last_ms = sub.started_ms;
        }
        self.touch(j);
        self.count_background(j);
    }
}

