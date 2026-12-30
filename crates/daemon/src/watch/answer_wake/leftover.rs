//! What stays in an agent's box and keeps messages out (ov-2235).
//!
//! On Dec 30 the owner's message from the app was refused as `draft`: the
//! orchestrator's box held a line the runner itself had pasted for an
//! approval on a ticket long closed, "Paste left in the composer; not sent",
//! and everything since had been held behind it.
//!
//! **The runner's own.** Every paste into claude's box is a row in the store
//! before it's pasted (`keep_paste`), with its words, the claude it went to
//! and, once read back, how the box drew it. The row goes when its Enter was
//! seen to land. One still there is a leftover, however the send ended and
//! whichever run of the runner made it. It's **taken out, never sent**: words
//! typed as the owner can approve things, and an approval left in a box may
//! be about work that has moved on (the owner's rule). `take_out` runs
//! - at the gate, when a message finds the box holding something
//!   (`proven_past_leftover`), so it never keeps a later message out;
//! - on every tick (`pump_leftovers`), so nothing is left for a person to
//!   send by mistake, or to say yes with.
//!
//! It's taken out only while the same claude (its pid) shows exactly that
//! text and nothing else (`composer::own`), idle or working, with no key in
//! the pane for 3 s: a ctrl+u a row at a time, each read back, and ctrl+y to
//! put it all back when anything else shows. A paste still waiting for its
//! Enter (a pasted wake, `finish`; a composed message, `compose::pending`)
//! is not a leftover, also before a restarted runner has picked its wait up
//! (`enter_waits_in`), and its box isn't even taken to look: the wait reads
//! that box itself, and never waits for it. The ticket a leftover was about,
//! and the conversation, say it was taken out.
//!
//! **A person's message** the runner pasted and never sent goes the same way,
//! as it keeps the next one out just the same, but its words are theirs: the
//! row holds them as written (`Kept.words`), and they're put aside in the
//! store before the first ctrl+u and shown whole in the conversation, for a
//! week, as a draft put aside is (`over`). So are those of a message whose
//! wait or hold was given up, wherever its text is (`keep_words`): the notice
//! of it quotes only its start.
//!
//! **Placeholders.** A long paste, or an image, shows only as a numbered
//! placeholder, and the row learns which as soon as one is drawn, also when
//! a key someone typed ends the read-back (`paste_drawn`, `drawn_late`): a
//! person's own beside it has a higher number.
//!
//! One that can't be taken out is left, tried again every
//! `STUCK_FOR_MS`, and still known for the runner's: a message meanwhile is
//! refused as `leftover`, and its words are never offered as a person's.
//!
//! **In a stash.** ctrl+s puts the whole box aside, a leftover beside a
//! person's words with them, and claude brings it back after the next
//! message, or at another ctrl+s. So a row the stash may hold (`Kept.stashed`)
//! outlives the box being empty and a message going, until its text shows in
//! the box again, or another claude runs there.
//!
//! claude alone: no other agent's keys were measured. A line left by a
//! runner from before this has no row, so it's a person's draft to this one.
//!
//! **A person's.** Never touched here. A message refused for it says so, and
//! the person can send it or put it aside (`over`). With a leftover in the
//! box beside their words, only their words are theirs to send.
//!
//! **Said.** A box that has held something for `SAID_AFTER_MS` and kept a
//! message out is noted on its terminal (`Terminal.box_held`), which the apps
//! show on the agent's row, until it empties. Kept across a restart.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use farcooler_core::composer::drawn::collapses;
use farcooler_core::composer::own::{Found, Paste};
use farcooler_core::composer::{self, Composer, draft};
use farcooler_protocol::v1::{self as pb, AgentActivity};
use farcooler_store::models::{Actor, NoteKind, Terminal};
use farcooler_store::{BoxPaste, PendingWake, PutAside};
use uuid::Uuid;

use super::bring::{KEY_SETTLES, TYPED_WITHIN_MS};
use super::{Held, PASTE_POLL, Proven, spoken_name};
use crate::runtime::{Runtime, last_input};
use crate::watch::{Watcher, now_millis};

/// How long a box holds something, a message kept out, before the agent's
/// row says so.
pub(crate) const SAID_AFTER_MS: i64 = 10 * 60 * 1_000;

/// How long a row whose text the box doesn't show is kept: a slow claude can
/// draw a paste after the runner stopped waiting for it.
const UNSEEN_KEPT_MS: i64 = 60 * 1_000;

/// How long words put aside are shown in the conversation.
const ASIDE_KEPT_MS: i64 = 7 * 24 * 60 * 60 * 1_000;

/// How many times running a leftover is cleared before it's left in the box,
/// and how long until it's tried again.
const CLEARS: usize = 3;
const STUCK_FOR_MS: i64 = 10 * 1_000;

/// How long a pane shows no agent before what its box held is forgotten: a
/// hook or a command of claude's can hide it for a moment.
const GONE_AFTER_MS: i64 = 30 * 1_000;

/// The most rows a leftover is cleared over.
const MOST_ROWS: usize = 1_500;

/// A paste as its store row keeps it.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct Kept {
    pid: i32,
    /// When the paste began (`last_input`'s clock).
    started: i64,
    images: usize,
    texts: Vec<String>,
    #[serde(default)]
    drawn: Vec<String>,
    /// A person's message, as they wrote it: `None` for the runner's own.
    #[serde(default)]
    words: Option<String>,
    /// The ticket it was about.
    #[serde(default)]
    task: Option<Uuid>,
    /// claude's stash may hold it.
    #[serde(default)]
    stashed: bool,
    /// A clear began on it, so only its start may be left.
    #[serde(default)]
    cut: bool,
}

/// Whether `screen` says claude holds a stash.
pub(super) fn stash_shown(screen: &str) -> bool {
    composer::printed(screen).contains("draft stashed")
}

impl Kept {
    fn paste(&self) -> Paste {
        Paste { images: self.images, texts: self.texts.clone(), drawn: self.drawn.clone() }
    }
}

/// What a paste is.
pub(super) enum Pasted<'a> {
    /// The answer, notice or message of a wake. Its ticket has the words.
    Wake(&'a PendingWake),
    /// A person's composed message, as they wrote it.
    Persons(String),
}

/// What the runner knows of the agents' boxes, in memory.
#[derive(Default)]
pub(crate) struct Boxes {
    /// What the store kept has been read.
    loaded: bool,
    /// The store may hold a paste.
    pastes: bool,
    /// Leftovers a clear failed on, and when.
    stuck: HashMap<Uuid, i64>,
    /// Each box that holds something.
    held: HashMap<Uuid, Holding>,
}

#[derive(Debug, Clone, Copy)]
struct Holding {
    since: i64,
    /// When it last kept a message out.
    refused: Option<i64>,
    /// Its terminal's row says so.
    said: bool,
    /// Since when its pane has shown no agent.
    gone: Option<i64>,
}

impl Holding {
    fn new(since: i64) -> Holding {
        Holding { since, refused: None, said: false, gone: None }
    }

    fn due(&self, now: i64) -> bool {
        self.refused.is_some() && now - self.since >= SAID_AFTER_MS
    }
}

/// What a box that holds something came to.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Out {
    /// It holds nothing, or held the runner's own alone, now taken out.
    Empty,
    /// The runner's own, still waiting for its Enter, or not to be touched
    /// this moment (a key just typed): try again.
    Later,
    /// The runner's own and these words of a person's.
    Beside(String),
    /// The runner's own alone, which couldn't be taken out.
    Stuck,
    /// A person's.
    Theirs,
    /// No box to read: a dialog, or no claude.
    Unread,
}

/// Why a message can't go past the gate.
pub(super) enum Refused {
    /// The gate's own word.
    Held(Held),
    /// The runner's own text is still in the box, for a moment.
    Own,
    /// The runner's own text couldn't be taken out.
    Stuck,
}

impl Watcher {
    /// Keep what is about to be pasted into `to`'s claude, `pid`: the row's
    /// id, or `None` for an agent whose box isn't cleared here.
    pub(super) fn keep_paste(&self, to: &Terminal, proven: &Proven, started: i64, images: usize, texts: &[String], what: Option<Pasted<'_>>) -> Option<Uuid> {
        if proven.preset != "claude" {
            return None;
        }
        let id = Uuid::now_v7();
        let (wake, words) = match what {
            Some(Pasted::Wake(wake)) => (Some(wake), None),
            Some(Pasted::Persons(words)) => (None, Some(words)),
            None => (None, None),
        };
        let kept = Kept { pid: proven.pid, started, images, texts: texts.to_vec(), drawn: Vec::new(), words, task: wake.map(|w| w.task), stashed: false, cut: false };
        let json = serde_json::to_string(&kept).ok()?;
        self.boxes().pastes = true;
        match self.service.store.keep_box_paste(id, to.id, wake.map(|w| w.note), &json) {
            Ok(()) => Some(id),
            Err(e) => {
                tracing::warn!(terminal = %to.id, error = %e, "a paste couldn't be kept: left in the box, it would read as a person's");
                None
            }
        }
    }

    /// The box shows the paste `id`, or its first pieces, as `held`: remember
    /// its placeholders. True once there's none left to learn.
    pub(super) fn paste_drawn(&self, id: Option<Uuid>, held: &Composer) -> bool {
        let Some(row) = self.service.store.box_pastes().unwrap_or_default().into_iter().find(|row| Some(row.id) == id) else { return true };
        let Ok(mut kept) = serde_json::from_str::<Kept>(&row.paste) else { return true };
        let paste = kept.paste();
        if !paste.draws_placeholders() {
            return true;
        }
        let Composer::Holds(held) = held else { return false };
        let drawn = paste.drawn_in(held);
        // Once known they stay as first read.
        if drawn.len() > kept.drawn.len() && drawn.starts_with(&kept.drawn) {
            kept.drawn = drawn;
            self.keep_again(&row, &kept);
        }
        kept.drawn.len() == paste.images + paste.texts.iter().filter(|text| collapses(text)).count()
    }

    /// The read-back of the paste `id` in `to`'s box ended without showing
    /// it, on a key someone typed or at its deadline: read its placeholders
    /// for a moment more, so it's still told from a person's.
    pub(super) async fn drawn_late(&self, to: &Terminal, id: Option<Uuid>) {
        let deadline = tokio::time::Instant::now() + KEY_SETTLES;
        loop {
            let screen = self.service.screen(to.id).await.map(|(screen, _, _)| screen).unwrap_or_default();
            if self.paste_drawn(id, &composer::read("claude", &screen)) || tokio::time::Instant::now() >= deadline {
                return;
            }
            tokio::time::sleep(PASTE_POLL).await;
        }
    }

    /// Put `words`, a person's message to `terminal` that wasn't sent, or
    /// isn't known to have been, aside in the store, whole. `None` when they
    /// couldn't be kept.
    pub(super) fn keep_words(&self, terminal: Uuid, words: &str) -> Option<PutAside> {
        let aside = PutAside { id: Uuid::now_v7(), terminal, text: words.to_string(), at: now_millis() };
        let kept = self.service.store.put_aside_once(aside);
        kept.inspect_err(|e| tracing::warn!(%terminal, error = %e, "the words of a message not sent couldn't be kept")).ok()
    }

    /// Put aside the words of every message of a person's still kept for
    /// `terminal`'s box, which is about to be emptied of them.
    pub(super) fn keep_pasted_words(&self, terminal: Uuid) {
        for row in self.pastes_of(terminal) {
            let words = serde_json::from_str::<Kept>(&row.paste).ok().and_then(|kept| kept.words);
            if let Some(aside) = words.and_then(|words| self.keep_words(terminal, &words)) {
                say_words(&aside);
            }
        }
    }

    /// `terminal`'s box, which reads `held`, is about to be cleared by
    /// another's keys (`bring`): a paste of the runner's that's all it holds
    /// may be left cut short.
    pub(super) fn clear_begins(&self, terminal: Uuid, held: &str) {
        for row in self.pastes_of(terminal) {
            let Ok(mut kept) = serde_json::from_str::<Kept>(&row.paste) else { continue };
            if !kept.cut && kept.paste().found_in(held, false) == Found::Only {
                kept.cut = true;
                self.keep_again(&row, &kept);
            }
        }
    }

    fn keep_again(&self, row: &BoxPaste, kept: &Kept) {
        let kept = serde_json::to_string(kept).map(|json| self.service.store.keep_box_paste(row.id, row.terminal, row.note, &json));
        if !matches!(kept, Ok(Ok(()))) {
            tracing::warn!(terminal = %row.terminal, "what is known of a paste couldn't be kept");
        }
    }

    /// The Enter for what was pasted into `terminal` landed, or nothing was
    /// pasted after all. Its box was empty before that paste, so nothing
    /// kept for it is still there, but what a stash may hold.
    pub(super) fn paste_over(&self, terminal: Uuid) {
        for row in self.pastes_of(terminal) {
            if !serde_json::from_str::<Kept>(&row.paste).is_ok_and(|kept| kept.stashed) {
                self.forget_paste(row.id);
            }
        }
    }

    fn forget_paste(&self, id: Uuid) {
        self.boxes().stuck.remove(&id);
        let _ = self.service.store.drop_box_paste(id);
    }

    /// claude's stash holds what `terminal`'s box did, or is about to: keep
    /// the leftovers known through it. See this module's docs.
    pub(super) fn pastes_stashed(&self, terminal: Uuid) {
        let rows = self.pastes_of(terminal);
        if self.waits_for_enter(terminal, &rows) {
            return;
        }
        for row in rows {
            let Ok(mut kept) = serde_json::from_str::<Kept>(&row.paste) else { continue };
            if !kept.stashed {
                kept.stashed = true;
                self.keep_again(&row, &kept);
            }
        }
    }

    fn pastes_of(&self, terminal: Uuid) -> Vec<BoxPaste> {
        let mut rows = self.service.store.box_pastes().unwrap_or_default();
        rows.retain(|row| row.terminal == terminal);
        rows
    }

    /// `proven_tui`, past text the runner left in the box itself: taken out,
    /// and the gate run again. A box a person's words are in is noted as
    /// having kept a message out. Called holding `to`'s box.
    pub(super) async fn proven_past_leftover(&self, to: &Terminal) -> std::result::Result<Proven, Refused> {
        // Before the gate's slow reads, which would keep the box from that
        // message's own (`compose::pending`).
        if self.enter_waits_in(to.id) {
            return Err(Refused::Own);
        }
        match self.proven_tui(to).await {
            Err(Held::Draft) => {}
            Ok(proven) => {
                // Stashed at the terminal: a send would forget them.
                if !self.pastes_of(to.id).is_empty() && self.service.screen(to.id).await.is_ok_and(|(screen, _, _)| stash_shown(&screen)) {
                    self.pastes_stashed(to.id);
                }
                return Ok(proven);
            }
            Err(held) => return Err(Refused::Held(held)),
        }
        match self.take_out(to).await {
            Out::Empty => self.proven_tui(to).await.map_err(|held| {
                if held == Held::Draft {
                    self.kept_out(to.id);
                }
                Refused::Held(held)
            }),
            Out::Later => Err(Refused::Own),
            Out::Stuck => {
                self.kept_out(to.id);
                Err(Refused::Stuck)
            }
            Out::Unread => Err(Refused::Held(Held::Draft)),
            Out::Theirs | Out::Beside(_) => {
                self.kept_out(to.id);
                Err(Refused::Held(Held::Draft))
            }
        }
    }

    /// Take the runner's own text out of `to`'s box. See this module's docs.
    /// Called holding the box (`Watcher::typing`).
    pub(super) async fn take_out(&self, to: &Terminal) -> Out {
        let rows = self.pastes_of(to.id);
        let Ok((preset, _, pid)) = self.proven_agent(to).await else { return Out::Unread };
        let Ok((screen, columns, _)) = self.service.screen(to.id).await else { return Out::Unread };
        if !matches!(self.service.registry().classify(preset, &screen), AgentActivity::Idle | AgentActivity::Working) {
            return Out::Unread;
        }
        let held = match composer::read(preset, &screen) {
            Composer::Empty => {
                if preset == "claude" && !rows.is_empty() && stash_shown(&screen) {
                    self.pastes_stashed(to.id);
                }
                return Out::Empty;
            }
            Composer::Unrecognized => return Out::Unread,
            Composer::Holds(held) => held,
        };
        // Pasted and waiting for its Enter: not left.
        if preset == "claude" && self.waits_for_enter(to.id, &rows) {
            return Out::Later;
        }
        // With its line breaks, for a person's words beside it.
        let text = match draft::claude(&screen, columns) {
            draft::Draft::Holds(draft) => draft.text,
            _ => held,
        };
        for row in rows {
            let Ok(mut kept) = serde_json::from_str::<Kept>(&row.paste) else { continue };
            if preset != "claude" || kept.pid != pid {
                continue;
            }
            let touched = last_input(self.service.root_dir(), to.id).is_some_and(|at| at >= kept.started);
            let paste = kept.paste();
            let whole = paste.texts.iter().fold((0..paste.images).fold(composer::drawn::Expected::default(), |e, _| e.then_image()), |e, text| e.then_paste(text));
            // A tall box shows only its end (`Expected::shown_on`).
            let scrolled = composer::claude_scrolled(&screen) && paste.drawn.is_empty() && whole.shown_on(preset, &screen);
            let mut found = if scrolled { Found::Only } else { paste.found_in(&text, !touched) };
            if found == Found::Nothing && kept.cut {
                found = paste.start_in(&text);
            }
            // Back from the stash: gone once the box is emptied, as any other.
            if found != Found::Nothing && kept.stashed && !stash_shown(&screen) {
                kept.stashed = false;
                self.keep_again(&row, &kept);
            }
            match found {
                Found::Nothing => {}
                Found::Beside(rest) => return Out::Beside(rest),
                Found::Only => {
                    let typed = || last_input(self.service.root_dir(), to.id).is_some_and(|at| now_millis() - at < TYPED_WITHIN_MS);
                    if typed() {
                        return Out::Later;
                    }
                    if self.boxes().stuck.get(&row.id).is_some_and(|at| now_millis() - at < STUCK_FOR_MS) {
                        return Out::Stuck;
                    }
                    // A person's message is kept whole before any of it goes.
                    let aside = match kept.words.as_deref().map(|words| self.keep_words(to.id, words)) {
                        Some(None) => {
                            self.boxes().stuck.insert(row.id, now_millis());
                            return Out::Stuck;
                        }
                        kept => kept.flatten(),
                    };
                    let drawn = paste.drawn_in(&text);
                    if drawn.len() > kept.drawn.len() {
                        kept.drawn = drawn;
                    }
                    kept.cut = true;
                    self.keep_again(&row, &kept);
                    let whole = kept.paste().squeezed();
                    let mut cleared = false;
                    for _ in 0..CLEARS {
                        cleared = self.clear_own(to, &whole).await;
                        if cleared {
                            break;
                        }
                        if typed() {
                            return Out::Later;
                        }
                    }
                    if !cleared {
                        tracing::warn!(terminal = %to.id, "text the runner left in the box couldn't be taken out");
                        self.boxes().stuck.insert(row.id, now_millis());
                        return Out::Stuck;
                    }
                    self.brought.lock().unwrap_or_else(|e| e.into_inner()).insert(to.id, now_millis());
                    self.took_out(to, &row, &kept);
                    if let Some(aside) = aside {
                        say_words(&aside);
                    }
                    return Out::Empty;
                }
            }
        }
        Out::Theirs
    }

    /// Whether text pasted into `terminal` waits for its Enter: a composed
    /// message's, or a queued one's whose wake isn't done.
    fn waits_for_enter(&self, terminal: Uuid, rows: &[BoxPaste]) -> bool {
        self.enter_waits_in(terminal) || rows.iter().filter_map(|row| row.note).any(|note| self.service.store.wake_unfinished(note).unwrap_or(true))
    }

    /// Empty `to`'s box of `whole`, the runner's own text as drawn and
    /// squeezed, a row at a time: after each ctrl+u the box must show what a
    /// shorter start of `whole` would, or its end when the box is scrolled.
    /// Anything else is put back with ctrl+y, and false.
    async fn clear_own(&self, to: &Terminal, whole: &str) -> bool {
        let whole: Vec<char> = whole.chars().collect();
        let runtime = Runtime { marks: None, ..self.service.runtime() };
        let started = now_millis();
        let typed = || last_input(self.service.root_dir(), to.id).is_some_and(|at| at >= started);
        let mut left = whole.len();
        // The start of `whole`, no longer than `most`, whose end `shown` is.
        let ends = |shown: &[char], most: usize| (shown.len()..=most).rev().find(|end| whole[..*end].ends_with(shown));
        let mut pressed = false;
        for _ in 0..MOST_ROWS {
            let before = match self.own_box_read(to).await {
                Some(shown) if shown.is_empty() => return true,
                Some(shown) if !typed() && ends(&shown, left).is_some() => shown,
                _ => break,
            };
            if runtime.send_bytes_hex(to.id, super::bring::CLEAR_ROW).await.is_err() {
                break;
            }
            pressed = true;
            let deadline = tokio::time::Instant::now() + KEY_SETTLES;
            let mut after = None;
            while tokio::time::Instant::now() < deadline {
                tokio::time::sleep(PASTE_POLL).await;
                after = self.own_box(to).await;
                if after.as_ref().is_some_and(|after| *after != before) {
                    break;
                }
            }
            let Some(after) = after.filter(|after| *after != before) else { break };
            if after.is_empty() {
                return true;
            }
            match ends(&after, left.saturating_sub(1)) {
                Some(end) if !typed() => left = end,
                _ => break,
            }
        }
        if pressed && self.own_box_read(to).await.is_some() {
            let _ = runtime.send_bytes_hex(to.id, super::bring::PUT_BACK).await;
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        false
    }

    /// `own_box`, past a frame caught half-drawn or a capture that failed.
    async fn own_box_read(&self, to: &Terminal) -> Option<Vec<char>> {
        for _ in 0..5 {
            if let Some(shown) = self.own_box(to).await {
                return Some(shown);
            }
            tokio::time::sleep(PASTE_POLL).await;
        }
        None
    }

    /// What `to`'s claude shows in its box, squeezed: `None` for no box.
    async fn own_box(&self, to: &Terminal) -> Option<Vec<char>> {
        let (screen, _, _) = self.service.screen(to.id).await.ok()?;
        if !matches!(self.service.registry().classify("claude", &screen), AgentActivity::Idle | AgentActivity::Working) {
            return None;
        }
        match composer::read("claude", &screen) {
            Composer::Empty => Some(Vec::new()),
            Composer::Holds(held) => Some(held.chars().filter(|c| !c.is_whitespace()).collect()),
            Composer::Unrecognized => None,
        }
    }

    /// Say `row` was taken out of `to`'s box: on its ticket, and in the
    /// conversation.
    fn took_out(&self, to: &Terminal, row: &BoxPaste, kept: &Kept) {
        tracing::info!(terminal = %to.id, "text the runner left in the box was taken out, unsent");
        self.forget_paste(row.id);
        self.paste_over(to.id);
        let texts = kept.texts.join("");
        let quoted = super::compose::held::quoted(kept.words.as_deref().unwrap_or(&texts));
        let why = format!("Far Cooler took “{quoted}” back out of the message box. It wasn’t sent.");
        crate::session_projectors::global().runner_dropped(to.id, &format!("left:{}", row.id), &why, now_millis());
        let Some(task) = kept.task.and_then(|task| self.service.store.get_task(task).ok()) else { return };
        let body = format!("Took the message left in {}'s box back out. It was not sent, and won't be.", spoken_name(to));
        match self.service.store.add_note(task.id, NoteKind::Progress, Actor::Runner, &body, serde_json::json!({})) {
            Ok(_) => self.announce_task_changed(&task, None, Actor::Runner),
            Err(e) => tracing::warn!(error = %e, "couldn't say a leftover was taken out"),
        }
    }

    /// Whether a tick has a leftover to look for (`pump_leftovers`).
    pub(super) fn leftovers_hint(&self) -> bool {
        self.boxes().pastes
    }

    /// Take out every leftover whose box can be typed in now, and forget
    /// what a box no longer shows. A box someone is typing into waits.
    pub(crate) async fn pump_leftovers(&self) {
        self.pump_leftovers_at(now_millis()).await;
    }

    /// `pump_leftovers`, as at `now`: how old a row is.
    pub(super) async fn pump_leftovers_at(&self, now: i64) {
        let Ok(rows) = self.service.store.box_pastes() else { return };
        self.boxes().pastes = !rows.is_empty();
        let mut seen = HashSet::new();
        for row in &rows {
            if !seen.insert(row.terminal) {
                continue;
            }
            // Before the box is taken: held for the reads below on every
            // tick, the wait would never see it free twice running, and its
            // Enter would never go.
            if self.waits_for_enter(row.terminal, &self.pastes_of(row.terminal)) {
                continue;
            }
            let Some(_typing) = self.try_typing(row.terminal) else { continue };
            let Ok(to) = self.service.store.get_terminal(row.terminal) else { continue };
            if !self.service.is_running(&to) {
                continue;
            }
            let out = self.take_out(&to).await;
            if !matches!(out, Out::Empty | Out::Theirs) {
                continue;
            }
            let pid = self.proven_agent(&to).await.ok().map(|(_, _, pid)| pid);
            for row in self.pastes_of(row.terminal) {
                let kept = serde_json::from_str::<Kept>(&row.paste);
                let another = kept.as_ref().map_or(true, |kept| pid.is_some_and(|pid| pid != kept.pid));
                let waits = row.note.is_some_and(|note| self.service.store.wake_unfinished(note).unwrap_or(true));
                // Only an empty box says it's gone: one that holds something
                // may be too tall to show it. One a clear began on was there.
                let old = now - row.kept_at >= UNSEEN_KEPT_MS;
                let gone = out == Out::Empty && kept.is_ok_and(|kept| !kept.stashed && (old || kept.cut));
                if !waits && !self.enter_waits_in(row.terminal) && (another || gone) {
                    self.forget_paste(row.id);
                }
            }
        }
    }

    /// Once, after a start: the boxes that kept messages out, and the words
    /// put aside, read from the store.
    pub(super) fn load_boxes(&self) {
        {
            let mut boxes = self.boxes();
            if std::mem::replace(&mut boxes.loaded, true) {
                return;
            }
            boxes.pastes = true;
            for (terminal, since, refused) in self.service.store.box_blocks().unwrap_or_default() {
                let held = boxes.held.entry(terminal).or_insert(Holding::new(since));
                held.since = held.since.min(since);
                held.refused = held.refused.max(Some(refused));
            }
        }
        for aside in self.service.store.words_put_aside(now_millis() - ASIDE_KEPT_MS).unwrap_or_default() {
            say_aside(&aside);
        }
    }

    /// The tick read `terminal`'s screen: note whether its box holds
    /// something. An agent gone for `GONE_AFTER_MS` took its box with it.
    pub(crate) fn saw_box(&self, terminal: Uuid, agent: Option<&str>, screen: &str, now: i64) {
        let Some(agent) = agent else {
            let left = self.boxes().held.get_mut(&terminal).is_some_and(|held| now - *held.gone.get_or_insert(now) >= GONE_AFTER_MS);
            if left {
                self.box_emptied(terminal);
            }
            return;
        };
        if let Some(held) = self.boxes().held.get_mut(&terminal) {
            held.gone = None;
        }
        match composer::read(agent, screen) {
            Composer::Holds(_) => {
                self.boxes().held.entry(terminal).or_insert(Holding::new(now));
            }
            Composer::Empty => self.box_emptied(terminal),
            // A dialog, or a screen that didn't read: as it was.
            Composer::Unrecognized => {}
        }
    }

    fn box_emptied(&self, terminal: Uuid) {
        let was = self.boxes().held.remove(&terminal);
        if was.is_some_and(|was| was.refused.is_some()) {
            let _ = self.service.store.drop_box_block(terminal);
        }
        if was.is_some_and(|was| was.said) {
            self.announce_terminal(terminal);
        }
    }

    /// What `terminal`'s box holds kept a message out.
    fn kept_out(&self, terminal: Uuid) {
        let now = now_millis();
        let since = {
            let mut boxes = self.boxes();
            let held = boxes.held.entry(terminal).or_insert(Holding::new(now));
            held.refused = Some(now);
            held.since
        };
        let _ = self.service.store.keep_box_block(terminal, since, now);
    }

    /// Announce each terminal whose box has now held something long enough
    /// to say (`SAID_AFTER_MS`).
    pub(super) fn say_held_boxes(&self) {
        let now = now_millis();
        let newly: Vec<Uuid> = {
            let mut boxes = self.boxes();
            let due = boxes.held.iter_mut().filter(|(_, held)| !held.said && held.due(now));
            due.map(|(terminal, held)| {
                held.said = true;
                *terminal
            })
            .collect()
        };
        for terminal in newly {
            tracing::warn!(%terminal, "a message box has kept messages out for over ten minutes");
            self.announce_terminal(terminal);
        }
    }

    /// `Terminal.box_held`: set once `terminal`'s box has kept a message out
    /// and held something for `SAID_AFTER_MS`.
    pub(crate) fn box_held(&self, terminal: Uuid) -> Option<pb::BoxHeld> {
        let held = self.boxes().held.get(&terminal).copied().filter(|held| held.due(now_millis()))?;
        Some(pb::BoxHeld { since_ms: held.since, refused_ms: held.refused.unwrap_or_default() })
    }

    /// Make every box's hold, and failed clear, `by` ms older.
    #[cfg(test)]
    pub(crate) fn age_boxes_for_tests(&self, by: i64) {
        let mut boxes = self.boxes();
        boxes.held.values_mut().for_each(|held| held.since -= by);
        boxes.stuck.values_mut().for_each(|at| *at -= by);
    }

    /// Forget what's in memory, as a restart does.
    #[cfg(test)]
    pub(crate) fn forget_boxes_for_tests(&self) {
        *self.boxes() = Boxes::default();
    }

    fn boxes(&self) -> std::sync::MutexGuard<'_, Boxes> {
        self.boxes.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Show words put aside in their pane's conversation, whole.
pub(super) fn say_aside(aside: &PutAside) {
    show_aside(aside, true);
}

/// `say_aside` for a message whose own notice was just said: a conversation
/// open now gets the words again only when that notice cut them short. One
/// opened later, when the notice may be gone, always does.
pub(super) fn say_words(aside: &PutAside) {
    show_aside(aside, super::compose::held::cuts(&aside.text));
}

fn show_aside(aside: &PutAside, now: bool) {
    // Also for a message that may have gone (`unconfirmed`), so it doesn't
    // say it didn't.
    let said = format!("Put aside here, whole: “{}”", aside.text);
    crate::session_projectors::global().runner_put_aside(aside.terminal, &format!("aside:{}", aside.id), &said, aside.at, now);
}
