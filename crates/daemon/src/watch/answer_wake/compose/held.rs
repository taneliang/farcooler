//! A message composed while claude can't be typed to safely yet, held and
//! typed once it can (ov-468).
//!
//! claude takes a message mid-turn into a queue of its own, but the runner
//! presses that Enter only under `mid_turn`'s checks: no call in flight, no
//! dialog announced, a turn boundary seen since the daemon started. A send
//! that fails one of them, or that is a command, which waits for the turn to
//! end, used to be refused as `busy`. Now it's answered Queued, as claude's
//! own queue would answer it, and held behind any message already held for
//! that pane.
//!
//! **Kept.** Each is a row in the store (`Store::hold_compose`), so a
//! restart picks the line up where it was (`resume_held_composes`), as
//! answer wakes are kept. A row is claimed before its message is typed, so
//! one a restart finds claimed is never typed again: it may have reached
//! claude, and the pane says so.
//!
//! **In order.** A pane's slot (`compose_slot`) is held from a send's first
//! look at the line through its typing or its hold, and by the teller for
//! each try, so two sends can't pass each other.
//!
//! **Told.** Every `RETRY` the pane's teller tries the oldest through the
//! whole gate again (`compose_checked`). A draft in the box, someone typing
//! or a dialog up keeps it held, as the gate's own wait does. A draft can
//! stay for hours, and only a person can say what becomes of it (ov-2235):
//! the pane's rows say it stops the line (`say_stopped`), and a new message
//! is refused as `draft` rather than queued behind it, so whoever sends it is
//! asked. Their answer empties the box (`compose_over`), and the line goes in
//! order: those held before, then theirs. Told, its row
//! goes. Given up (the agent gone, `GIVE_UP_MS` passed, or a refusal once
//! typing began), it goes too, and the pane's rows say so.
//!
//! **Shown.** While held, the pane's rows carry it as Queued
//! (`Projection::runner_held`), which settles the Queued echo a view drew
//! when it sent it; typed, that row is taken back, and claude's own shows
//! it; given up, it's Withdrawn, with a notice saying why, and its words are
//! put aside whole first (`leftover::keep_words`, ov-2235). codex is never
//! held; it refuses mid-turn as before (`compose::codex`).

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::Instant;

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::AgentActivity;
use farcooler_store::ComposeHold;
use farcooler_store::models::Terminal;
use uuid::Uuid;

use super::super::leftover::Refused;
use super::super::{Held, Turn};
use crate::watch::{Watcher, now_millis};

/// What `compose_locked` refuses with for a send that should wait rather
/// than be refused. Never sent to a client: `compose_or_hold` holds it.
pub(super) const HOLD: &str = "hold";

/// What `compose_locked` refuses with when a read of the pane's processes
/// missed its deadline before anything was typed: a busy runner's `ps`,
/// slow, not the agent gone (ov-1540). Held like `HOLD`, and kept held try
/// after try until a read answers or the person takes it back; never sent
/// to a client. A miss once something is typed is `process_unreadable`,
/// which is given up, so nothing is typed twice.
pub(super) const SLOW_READ: &str = "slow_read";

/// How often a pane's oldest held message tries the gate again.
pub(crate) const RETRY: Duration = Duration::from_millis(500);

/// How long a message is held before it's given up: a long turn's worth, as
/// a message between agents waits (`messages::GIVE_UP_AFTER_MS`).
pub(crate) const GIVE_UP_MS: i64 = 4 * 60 * 60 * 1_000;

/// What `compose_checked` refuses with when claude's registry file is there
/// but doesn't parse: claude's own write caught half-way, most likely. Held
/// like `HOLD` and tried again, but only for `TORN_FOR` (ov-645), then given
/// up as `unconfirmable`; a file that is missing or stale is `unconfirmable`
/// at once.
pub(super) const TORN: &str = "torn";

/// How long the registry may read torn, try after try, before the held
/// message is given up as `unconfirmable`: a write is over in milliseconds,
/// so a file still torn after this is a format the runner doesn't know, and
/// would otherwise hold a message for `GIVE_UP_MS`. A slow process read
/// (`SLOW_READ`) has no such cap: a busy runner stays busy for minutes.
pub(crate) const TORN_FOR: Duration = Duration::from_secs(10);

/// The gate's refusals that keep a held message held: nothing was typed,
/// and each passes on its own. Not `unconfirmable`: `session_of` returns it
/// on a registry read that finds no live claude, and the held message is
/// then given up. `unfamiliar` is one screen that didn't read, a redraw
/// say: the message is typed at the next box that does (ov-1908). `TORN` is here for `TORN_FOR`, which `tell_held_once`
/// counts; at that cap it's given up. Not `process_unreadable`: that is a
/// read missed after something was typed (`SLOW_READ`).
const STILL_HELD: &[&str] = &[HOLD, TORN, SLOW_READ, "draft", "leftover", "typing", "prompt", "unfamiliar"];

/// The panes with a teller running, each pane's slot, and whether the line
/// kept across a restart has been picked up.
#[derive(Default)]
pub(crate) struct Tellers {
    running: HashSet<Uuid>,
    slots: HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>,
    resumed: bool,
    /// Every wait the store kept is in `pending`, or over.
    pub(super) waits_resumed: bool,
    /// Panes whose composed message waits in the box for its Enter
    /// (`pending`): a send meanwhile is held behind it.
    pub(super) pending: HashMap<Uuid, super::pending::Waiting>,
    /// When each pane's registry first read torn, in a run of tries that
    /// all did (`torn_for`).
    torn_since: HashMap<Uuid, Instant>,
    /// The held message a draft or a leftover stops in each pane, and how many
    /// tries running it has (`say_stopped`).
    stopped: HashMap<Uuid, (Uuid, u32)>,
    /// What each pane's box showed as a person had it stashed for the
    /// messages held there: put aside again before each (`over`), until none
    /// is held. In memory: after a restart the person is asked again.
    stashed: HashMap<Uuid, String>,
    /// Each pane's parked messages wait on this, which the watcher wakes
    /// when that pane's activity moves (`pending`, "Parked", ov-827).
    pub(super) turns: HashMap<Uuid, Arc<tokio::sync::Notify>>,
    /// Each pasted wake's claude transcript, and how far it has been read
    /// for a stopped turn, and whether one was found (`Watcher::stopped_since_paste`, ov-827).
    pub(in crate::watch::answer_wake) stop_reads: HashMap<Uuid, (PathBuf, u64, bool)>,
    /// A test's pause after a send the gate said to hold, before it's held:
    /// says so on the first, waits on the second.
    #[cfg(test)]
    pub(crate) pause_before_hold: Option<(tokio::sync::oneshot::Sender<()>, tokio::sync::oneshot::Receiver<()>)>,
}

pub(crate) type HeldComposes = std::sync::Mutex<Tellers>;

#[cfg(test)]
impl Tellers {
    /// As a fresh start: the next pump resumes what the store keeps.
    pub(super) fn forget_resumed_for_tests(&mut self) {
        self.resumed = false;
        self.waits_resumed = false;
    }
}

impl Watcher {
    /// `compose_checked`, or, when it says to wait or messages are already
    /// held for `id`, the message held and answered Queued (`Turn::During`).
    pub(super) async fn compose_or_hold(
        &self,
        id: Uuid,
        raw: &str,
        images: &[(String, Vec<u8>)],
        files: &[PathBuf],
        pasted: Option<&[String]>,
    ) -> Result<Turn> {
        let _slot = self.compose_slot(id).await;
        self.compose_in_slot(id, raw, images, files, pasted).await
    }

    /// `compose_or_hold` in place of the draft in the box (`over`). In the
    /// pane's slot throughout, so nothing else is told in between; behind
    /// any message held already, which the draft may have stopped.
    pub(super) async fn compose_over(
        &self,
        id: Uuid,
        raw: &str,
        images: &[(String, Vec<u8>)],
        files: &[PathBuf],
        pasted: Option<&[String]>,
        over: &super::super::over::Over,
    ) -> Result<Turn> {
        let _slot = self.compose_slot(id).await;
        // What would be refused anyway is, before the box is touched.
        let (to, _) = self.compose_request(id, raw, images, files)?;
        self.bring_gate(id)?;
        let cleared = self.clear_for(&to, raw, over).await?;
        let composed = self.compose_in_slot(id, raw, images, files, pasted).await;
        if let super::super::over::Cleared::Stashed(shown) = &cleared
            && composed.is_ok()
            && self.service.store.holds_compose(id).unwrap_or(false)
        {
            self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).stashed.insert(id, shown.clone());
        }
        self.went_over(&to, cleared, &composed).await;
        composed
    }

    /// Hold a message behind `who`, typing there now (ov-2235): it goes by
    /// itself once they stop and leave the box empty, and the pane's rows say who. `None` for an
    /// agent whose messages aren't held.
    pub(in crate::watch::answer_wake) async fn compose_behind(&self, id: Uuid, raw: &str, images: &[(String, Vec<u8>)], files: &[PathBuf], pasted: Option<&[String]>, who: &str) -> Option<Result<Turn>> {
        let to = self.service.store.get_terminal(id).ok()?;
        if to.command_preset.split(':').next() != Some("claude") {
            return None;
        }
        let _slot = self.compose_slot(id).await;
        // What would be refused anyway is, and by the send's own path.
        self.compose_request(id, raw, images, files).ok()?;
        Some(self.hold_composed(id, raw, images, files, pasted).map(|()| {
            let said = format!("{who} is typing there. Your message goes once they’re done and the box is empty.");
            crate::session_projectors::global().runner_dropped(id, &format!("behind:{}", Uuid::now_v7()), &said, now_millis());
            Turn::During
        }))
    }

    async fn compose_in_slot(&self, id: Uuid, raw: &str, images: &[(String, Vec<u8>)], files: &[PathBuf], pasted: Option<&[String]>) -> Result<Turn> {
        let pending = self.enter_pending(id);
        if pending || self.service.store.holds_compose(id)? {
            let (to, _) = self.compose_request(id, raw, images, files)?;
            if !pending && let Some(what) = self.line_stopped(&to).await {
                return Err(DomainError::Conflict { what });
            }
            self.hold_composed(id, raw, images, files, pasted)?;
            return Ok(Turn::During);
        }
        match self.compose_checked(id, raw, images, files, pasted).await {
            Err(DomainError::Conflict { what: HOLD | TORN | SLOW_READ }) => {
                #[cfg(test)]
                self.pause_before_hold_for_tests().await;
                self.hold_composed(id, raw, images, files, pasted)?;
                Ok(Turn::During)
            }
            // A box that doesn't read while claude is mid-turn: held for the
            // next one that does (ov-1908). Between turns it's refused, and
            // the words stay with the person.
            Err(DomainError::Conflict { what: "unfamiliar" }) if self.claude_mid_turn(id).await => {
                self.hold_composed(id, raw, images, files, pasted)?;
                Ok(Turn::During)
            }
            other => other,
        }
    }

    /// What only a person can clear from `to`'s box, stopping the messages
    /// held for it: the word the gate refuses a message with when none is
    /// held. `None` for a box that's free, or stopped by what passes.
    async fn line_stopped(&self, to: &Terminal) -> Option<&'static str> {
        let _typing = self.typing(to.id).await;
        self.told_settles(to.id).await;
        // Someone typing now isn't done with it.
        if self.ready(to).await.is_err_and(|held| held != Held::Busy) {
            return None;
        }
        match self.proven_past_leftover(to).await {
            Err(Refused::Held(Held::Draft)) => Some("draft"),
            Err(Refused::Stuck) => Some("leftover"),
            _ => None,
        }
    }

    /// `hold`, the first in its pane's line, was refused for `what`. For a
    /// draft or a leftover, twice running (one read can be a redraw's), the
    /// pane's rows say so, once.
    fn say_stopped(&self, hold: &ComposeHold, what: &str) {
        let tries = {
            let mut tellers = self.composed_held.lock().unwrap_or_else(|e| e.into_inner());
            if !matches!(what, "draft" | "leftover") {
                tellers.stopped.remove(&hold.terminal);
                return;
            }
            let stopped = tellers.stopped.entry(hold.terminal).or_insert((hold.id, 0));
            if stopped.0 != hold.id {
                *stopped = (hold.id, 0);
            }
            stopped.1 = stopped.1.saturating_add(1);
            stopped.1
        };
        if tries != 2 {
            return;
        }
        let agent = self.service.store.get_terminal(hold.terminal).map(|t| agent_name(&t.command_preset)).unwrap_or("The agent");
        let whose = if what == "draft" { "that nobody sent" } else { "that Far Cooler left there" };
        let said = format!("“{}” is still waiting: {agent}’s message box has words in it {whose}. Send a message here to choose what to do with them.", quoted(&hold.text));
        crate::session_projectors::global().runner_dropped(hold.terminal, &format!("stopped:{}", hold.id), &said, now_millis());
    }

    /// Put the draft that stops `id`'s line aside again, if a person had it
    /// put aside for the messages held there.
    async fn stash_for_line(&self, id: Uuid) -> bool {
        let shown = self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).stashed.get(&id).cloned();
        let (Some(shown), Ok(to)) = (shown, self.service.store.get_terminal(id)) else { return false };
        self.stash_again(&to, &shown).await
    }

    #[cfg(test)]
    async fn pause_before_hold_for_tests(&self) {
        let pause = self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).pause_before_hold.take();
        if let Some((said, go)) = pause {
            let _ = said.send(());
            let _ = go.await;
        }
    }

    /// Whether the watcher reads `id`'s claude as working. codex and cursor
    /// are never held.
    async fn claude_mid_turn(&self, id: Uuid) -> bool {
        let other = self.service.store.get_terminal(id).is_ok_and(|t| {
            matches!(t.command_preset.split(':').next(), Some("codex" | "cursor"))
        });
        !other && self.activity(id).await.0 == AgentActivity::Working
    }

    /// `id`'s slot: one send, or one teller's try, at a time.
    async fn compose_slot(&self, id: Uuid) -> tokio::sync::OwnedMutexGuard<()> {
        let slot = Arc::clone(self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).slots.entry(id).or_default());
        slot.lock_owned().await
    }

    /// Whether a send or a try waits for `id`'s slot, which another holds.
    #[cfg(test)]
    pub(in crate::watch) fn compose_slot_wanted(&self, id: Uuid) -> bool {
        // The map's, the holder's, and one per waiter.
        self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).slots.get(&id).is_some_and(|slot| Arc::strong_count(slot) > 2)
    }

    /// `compose_slot`, for a test that holds it to wait out a try in flight.
    #[cfg(test)]
    pub(in crate::watch) async fn compose_slot_for_test(&self, id: Uuid) -> tokio::sync::OwnedMutexGuard<()> {
        self.compose_slot(id).await
    }

    /// Hold a message for `id`, behind any held already, show it on the
    /// pane's rows, and start its teller if none runs.
    fn hold_composed(&self, id: Uuid, raw: &str, images: &[(String, Vec<u8>)], files: &[PathBuf], pasted: Option<&[String]>) -> Result<()> {
        let files: Vec<String> = files.iter().map(|f| f.display().to_string()).collect();
        let hold = self.service.store.hold_compose_marked(id, raw, images, &files, pasted)?;
        show_held(&hold);
        self.start_teller(id);
        Ok(())
    }

    /// A teller for `id`, unless one runs.
    fn start_teller(&self, id: Uuid) {
        let started = self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).running.insert(id);
        if started && let Some(me) = self.me.upgrade() {
            tokio::spawn(tell_held(me, id));
        }
    }

    /// Once, after a start: a teller for every pane with messages kept
    /// held across the restart, and every wait for an Enter kept
    /// (`pending::resume_compose_waits`).
    pub(crate) fn resume_held_composes(&self) {
        if std::mem::replace(&mut self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).resumed, true) {
            return;
        }
        // Waits first: a held message for the same pane waits behind one.
        let resumed = self.resume_compose_waits();
        {
            let mut tellers = self.composed_held.lock().unwrap_or_else(|e| e.into_inner());
            tellers.waits_resumed = resumed;
            // The store couldn't be read: the next pump tries again.
            tellers.resumed = resumed;
        }
        if !resumed {
            return;
        }
        for id in self.service.store.compose_hold_terminals().unwrap_or_default() {
            self.start_teller(id);
        }
    }

    /// Try `id`'s held messages, oldest first, until one must wait or none
    /// is left: `false` once none is, and the teller has stopped.
    async fn tell_held_once(&self, id: Uuid) -> bool {
        let _slot = self.compose_slot(id).await;
        loop {
            // A message ahead in the box waits for its Enter: nothing behind
            // it can be typed until it's gone, and a try would take the box
            // for the gate's slow reads, every `RETRY`, starving that wait's
            // own reads, which never wait for the box (`pending`). On a loaded
            // runner it never read the turn's end twice and was never entered
            // (CI, Oct 27, `a_second_send_during_the_wait_is_held_behind_it`).
            if self.enter_pending(id) {
                return true;
            }
            #[cfg(test)]
            told_try(id);
            let hold = match self.service.store.first_compose_hold(id) {
                Ok(Some(hold)) => hold,
                Ok(None) => {
                    self.torn_for(id, false);
                    let mut tellers = self.composed_held.lock().unwrap_or_else(|e| e.into_inner());
                    tellers.running.remove(&id);
                    tellers.stopped.remove(&id);
                    tellers.stashed.remove(&id);
                    return false;
                }
                Err(_) => return true,
            };
            show_held(&hold);
            if hold.claimed_at.is_some() {
                self.give_up(&hold, "claimed");
                continue;
            }
            if now_millis() - hold.enqueued_at >= GIVE_UP_MS {
                self.give_up(&hold, "expired");
                continue;
            }
            if self.service.store.claim_compose_hold(hold.id, true).is_err() {
                return true;
            }
            let files: Vec<PathBuf> = hold.files.iter().map(PathBuf::from).collect();
            let mut tried = self.compose_checked(id, &hold.text, &hold.images, &files, hold.pasted.as_deref()).await;
            // A registry caught mid-write passes on its own: tried again for
            // `torn_cap`, then given up as `unconfirmable`. A slow process
            // read (`SLOW_READ`) is only held: a busy runner's `ps` answers
            // once the load drops (ov-1576, ov-1540).
            let mut capped = false;
            if matches!(tried, Err(DomainError::Conflict { what: TORN })) {
                if self.torn_for(id, true) >= self.timing().torn_cap {
                    capped = true;
                    tried = Err(DomainError::Conflict { what: "unconfirmable" });
                }
            } else if !matches!(tried, Err(DomainError::Conflict { what: SLOW_READ })) {
                self.torn_for(id, false);
            }
            // A given-up run is over: the next message's torn reads count
            // from their own first (ov-645 review).
            if capped || matches!(tried, Err(DomainError::Conflict { what: "unconfirmable" })) {
                self.torn_for(id, false);
            }
            match tried {
                Err(DomainError::Conflict { what }) if !capped && STILL_HELD.contains(&what) => {
                    let _ = self.service.store.claim_compose_hold(hold.id, false);
                    // Put aside again, the next try finds the box empty.
                    if !(matches!(what, "draft" | "leftover") && self.stash_for_line(id).await) {
                        self.say_stopped(&hold, what);
                    }
                    return true;
                }
                Ok(_) => {
                    let _ = self.service.store.drop_compose_hold(hold.id);
                    crate::session_projectors::global().runner_told(id, &hold.id.to_string());
                }
                Err(e) => {
                    tracing::warn!(terminal = %id, error = %e, "a held message wasn't sent");
                    let what = match &e {
                        DomainError::Conflict { what } => what,
                        DomainError::NotFound => "not_running",
                        _ => "failed",
                    };
                    if what != "unconfirmed" {
                        for file in &files {
                            let _ = std::fs::remove_file(file);
                        }
                    }
                    self.give_up(&hold, what);
                }
            }
        }
    }

    /// Drive one retry explicitly in tests, without a timer racing the writer.
    #[cfg(test)]
    pub(in crate::watch) async fn tell_held_once_for_test(&self, id: Uuid) -> bool {
        self.tell_held_once(id).await
    }

    /// How long `id`'s registry has read torn, or its processes unreadable,
    /// try after try: started by such a try, and ended by anything else.
    fn torn_for(&self, id: Uuid, torn: bool) -> Duration {
        let mut tellers = self.composed_held.lock().unwrap_or_else(|e| e.into_inner());
        if !torn {
            tellers.torn_since.remove(&id);
            return Duration::ZERO;
        }
        let now = self.clock().now();
        now.duration_since(*tellers.torn_since.entry(id).or_insert(now))
    }

    /// Give `hold` up, for `what`: gone from the line, and the pane's rows
    /// say why.
    fn give_up(&self, hold: &ComposeHold, what: &str) {
        let aside = self.keep_words(hold.terminal, &echo(hold));
        let _ = self.service.store.drop_compose_hold(hold.id);
        let agent = self.service.store.get_terminal(hold.terminal).map(|t| agent_name(&t.command_preset)).unwrap_or("The agent");
        let why = why_not_sent(agent, &hold.text, what);
        let (id, typed) = (hold.id.to_string(), matches!(what, "claimed" | "unconfirmed"));
        let projectors = crate::session_projectors::global();
        // Typed, or it may have been: claude's own rows show it if it took it.
        if typed {
            projectors.runner_told(hold.terminal, &id);
        }
        projectors.runner_dropped(hold.terminal, &id, &why, now_millis());
        if let Some(aside) = aside {
            super::super::leftover::say_words(&aside);
        }
    }
}

/// Tell `id`'s held messages in order, each once the gate lets it through,
/// until none is left.
async fn tell_held(me: Arc<Watcher>, id: Uuid) {
    loop {
        let retry = me.clock().sleep(me.timing().held_retry);
        #[cfg(test)]
        napped(Teller(id));
        retry.await;
        if !me.tell_held_once(id).await {
            return;
        }
    }
}

/// `hold` on its pane's rows, as Queued.
fn show_held(hold: &ComposeHold) {
    let text = echo(hold);
    crate::session_projectors::global().runner_held(hold.terminal, &hold.id.to_string(), &text, hold.enqueued_at);
}

/// A held message's words, as a view's echo draws them: each image as
/// `[Image]`, then the text.
fn echo(hold: &ComposeHold) -> String {
    let text = hold.text.trim();
    let mut parts = vec!["[Image]"; hold.images.len()];
    if !text.is_empty() {
        parts.push(text);
    }
    parts.join(" ")
}

/// The agent a preset launches, by name.
pub(super) fn agent_name(preset: &str) -> &'static str {
    match preset.split(':').next() {
        Some("claude") => "Claude",
        Some("codex") => "Codex",
        _ => "The agent",
    }
}

/// The start of `text`, on one line, to name it by.
pub(in crate::watch::answer_wake) fn quoted(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let start: String = line.chars().take(60).collect();
    if start.len() < line.len() { format!("{start}…") } else { start }
}

/// Whether `quoted` shows less of `text` than all of it, as written.
pub(in crate::watch::answer_wake) fn cuts(text: &str) -> bool {
    quoted(text) != text.trim()
}

/// What the pane's rows say of a held message given up for `what`. One left
/// in claude's box is taken out as soon as it can be (`leftover`, ov-2235).
pub(crate) fn why_not_sent(agent: &str, text: &str, what: &str) -> String {
    let quoted = quoted(text);
    match what {
        "claimed" => format!("“{quoted}” may not have reached {agent}: the runner restarted as it was typed. Check the terminal before sending it again."),
        "unconfirmed" => format!("{agent} didn’t confirm it took “{quoted}”. Check the terminal before sending it again."),
        "expired" => format!("Not sent: “{quoted}”. {agent} didn’t take it within 4 hours."),
        "not_running" | "not_an_agent" => format!("Not sent: “{quoted}”. {agent} isn’t running in this pane anymore."),
        "paste_left" | "dialog" => format!("Not sent: “{quoted}”. It didn’t land as typed, so the runner is taking it back out of {agent}’s box."),
        super::super::PROCESS_UNREADABLE => format!("Not sent: “{quoted}”. The runner couldn’t read the agent pane’s processes as it typed, so part of it may be in {agent}’s box until the runner can take it out."),
        "left_at_shell" => format!("Not sent: “{quoted}”. {agent} quit as it was typed."),
        "stopped" => format!("Not sent: “{quoted}”. You stopped {agent}, so the runner is taking it back out of {agent}’s box."),
        "stayed_busy" => format!("Not sent: “{quoted}”. {agent} stayed busy, so the runner is taking it back out of {agent}’s box."),
        "stayed_agents" => format!("Not sent: “{quoted}”. {agent}’s background agents were still running, so the runner is taking it back out of {agent}’s box."),
        "interrupted" => format!("Not sent: “{quoted}”. {agent}’s turn was stopped, so the runner is taking it back out of {agent}’s box."),
        "runner_down" => format!("Not sent: “{quoted}”. The runner was stopped while it waited. Check the terminal."),
        "stayed_blocked" => format!("Not sent: “{quoted}”. {agent} was still asking you something, so the runner didn’t send it. Check the terminal."),
        "taken_back" => format!("Not sent: “{quoted}”. {agent} stayed busy too long, so the runner took it back out of {agent}’s box. Send it again when you’re ready."),
        "partly_taken_back" => format!("Not sent: “{quoted}”. {agent} stayed busy too long, and the runner only partly took it back out of {agent}’s box. Check the box before sending anything there."),
        "session_changed" => format!("{agent} moved to another conversation while “{quoted}” waited, so the runner didn’t send it. Check the terminal."),
        "box_cleared" => format!("{agent}’s box was cleared while “{quoted}” waited, so the runner didn’t send it."),
        "unreadable" => format!("The runner couldn’t read {agent}’s screen while “{quoted}” waited, so it didn’t send it. Check the terminal."),
        "agent_restarted" => format!("{agent} restarted while “{quoted}” waited, so the runner didn’t send it. Check the terminal."),
        "typed" => format!("Someone typed in {agent}’s terminal while “{quoted}” waited, so the runner didn’t send it. Check the terminal."),
        "box_changed" => format!("{agent}’s box changed while “{quoted}” waited, so the runner didn’t send it. Check the terminal."),
        "unchecked" => format!("Not sent: “{quoted}”. The runner couldn’t tell whether {agent} was free, so it’s taking it back out of {agent}’s box."),
        "enter_failed" => format!("Not sent: “{quoted}”. The runner couldn’t press Return, so it’s taking it back out of {agent}’s box."),
        "queued_unseen" => format!("{agent} took “{quoted}” into its queue but never showed it ran. Check the terminal before sending it again."),
        _ => format!("Not sent: “{quoted}”. The runner couldn’t type it."),
    }
}

/// Who has gone to sleep on the watcher's clock, for a test to know a try is
/// over and the next one booked before it moves the clock.
#[cfg(test)]
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Napper {
    /// A pane's teller, between tries of its held messages.
    Teller(Uuid),
    /// A wait for a composed message's Enter (`pending`).
    Wait(Uuid),
}

#[cfg(test)]
pub(crate) use Napper::{Teller, Wait};

#[cfg(test)]
static NAPS: std::sync::Mutex<Option<HashMap<Napper, usize>>> = std::sync::Mutex::new(None);

#[cfg(test)]
pub(crate) fn napped(who: Napper) {
    *NAPS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Default::default).entry(who).or_default() += 1;
}

/// How many times `who` has gone to sleep.
#[cfg(test)]
pub(crate) fn naps(who: Napper) -> usize {
    NAPS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(&who).copied()).unwrap_or(0)
}

/// How many times each pane's teller tried its oldest held message, for a
/// test that none is tried while a message ahead waits for its Enter.
#[cfg(test)]
static TOLD_TRIES: std::sync::Mutex<Option<HashMap<Uuid, usize>>> = std::sync::Mutex::new(None);

#[cfg(test)]
fn told_try(terminal: Uuid) {
    *TOLD_TRIES.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Default::default).entry(terminal).or_default() += 1;
}

/// How many times `terminal`'s teller has tried a held message (`TOLD_TRIES`).
#[cfg(test)]
pub(crate) fn told_tries(terminal: Uuid) -> usize {
    TOLD_TRIES.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(&terminal).copied()).unwrap_or(0)
}
