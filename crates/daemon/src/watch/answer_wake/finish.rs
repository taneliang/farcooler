//! Finishing an answer a dialog stopped short of its Enter (ov-385). See
//! `answer_wake`'s docs, "A dialog in the way".
//!
//! The row is claimed and marked pasted (`Store::mark_wake_pasted`): its text
//! went into the box, and a dialog came up before the Enter. A later pass
//! that reaches it past checks 1 and 2 (`ready`, so no dialog is on the
//! screen the watcher reads) presses the Enter only when:
//! - the agent in front is the one the pane runs, proven by its process
//!   (`proven_agent`);
//! - a fresh capture reads the box holding exactly the text, with no dialog
//!   over it;
//! - nobody has typed there since the paste began, or since the last key
//!   read, the box unchanged by it (below);
//! - for claude, every check a mid-turn Enter makes, whether or not it reads
//!   as working: the session quiet, no call in flight, no ask held
//!   (`witness`), and the same again under the fence (`enter`). A box holding
//!   text hides the line that says claude is working (it drops "esc to
//!   interrupt"), so the screen can't be trusted to say it's between turns.
//!   A claude no hook was ever heard from (started by hand) is pressed
//!   Enter on only when its session registry says it's between turns, as
//!   `type_into`'s own between-turns Enter is (`between_unhooked`, ov-711);
//!   until then it waits. A hooked one whose hooks can't vouch waits;
//! - for codex, which says nothing through hooks, between turns as both the
//!   watcher and a fresh capture read it, and as its rollout says
//!   (`codex_turn`), as any Enter into codex is. codex
//!   keeps "esc to interrupt" with text in its box (measured on 0.153.4), so
//!   that reading holds. Any other agent's screen with text in the box was
//!   never measured, so its answer settles as a paste left in the box.
//!
//! **A key typed since the paste** (ov-827). A dialog answered from inside
//! Far Cooler, typed in the pane from the Mac or a phone, marks input as
//! typing in the box does. In claude the box tells them apart (measured on
//! 2.1.309, ov-816: a dialog's key leaves the box as it was): still holding exactly
//! the text, the key went elsewhere and the wait goes on, its checks counting
//! keys from the last one read; changed, it settles as a paste left in the
//! box. In codex any key still settles it so. Before ov-827 claude's did too, and a notice a dialog's answer
//! followed was left in the box for good. Nobody may have typed for
//! `QUIET_MS` (`ready`), longer than a compose's 3 s, and a claude no hook is
//! heard from is read between turns twice, `idle_twice` apart, before its
//! Enter.
//!
//! **A dialog that leaves the box the keyboard** (ov-391). Measured on claude
//! 2.1.358 (2.1.346 alike), a line pasted in the box as a permission dialog,
//! or a question, came up over it:
//! - with text in the box, a key goes to the box and never the dialog:
//!   `1` made it `Drill in1`, Down and Tab did nothing, and Enter queued the
//!   text (an `enqueue` record) with the dialog still up. Esc alone goes to
//!   the dialog, which it refuses, stopping the turn; the box is unchanged;
//! - with the box empty, every key goes to the dialog and none to the box;
//! - emptied under a dialog (sent, cleared, or stashed with ctrl+s), the box
//!   keeps the keys a moment longer: an Enter 0.3 s after did nothing, one
//!   0.7 s after answered the dialog;
//! - text stashed so isn't put back once the dialog is answered.
//!
//! So a waiting answer keeps the person from answering the dialog, and one
//! they stash to do it is out of reach. `enter_over_dialog` presses the
//! Enter while the dialog is up instead: only when claude's own line says
//! the box has the keys (`claude_box_has_keys`; an older claude, whose dialog
//! takes the box's place, never draws it, and waits as above), the box holds
//! exactly the text, nobody has typed for `QUIET_MS`, and the Enter goes
//! within `OVER_DIALOG` of asking for that screen, inside the moment above if
//! the box is emptied meanwhile. No fence: a dialog drawn meanwhile doesn't
//! take the keys either. A box holding the person's words too gets no Enter.
//! One they submitted themselves is told, not "not sent" (`recorded_since`).
//!
//! A box holding anything else, or nothing, settles "Paste left in the
//! composer; not sent", as a box that never matched always has. The text is
//! never pasted again. The mark comes off before the Enter goes, so a crash
//! from there reads as one mid-typing: "Couldn't confirm", never a second Enter.

use farcooler_core::composer;
use farcooler_store::{Delivery, PendingWake};
use farcooler_store::models::{Task, Terminal};

use super::{Held, PASTE_LEFT, Pass, Turn, couldnt_confirm, mid_turn, told};
use crate::runtime::{Runtime, last_input};
use crate::watch::Watcher;

/// From asking for the screen to the Enter having gone, over a dialog: under
/// the 0.3 s an emptied box was measured to keep the keys.
const OVER_DIALOG: std::time::Duration = std::time::Duration::from_millis(250);

impl Watcher {
    /// A dialog came up between `wake`'s paste, begun at `pasted` (Unix ms),
    /// and its Enter: mark the row pasted and wait for the dialog to go, or
    /// settle as a paste left in the box when the mark can't be written.
    pub(super) fn paste_waits(&self, wake: &PendingWake, task: &Task, pasted: i64) -> Pass {
        match self.service.store.mark_wake_pasted(wake, pasted) {
            Ok(true) => Pass::Waiting(Held::Prompt),
            _ => self.settle(wake, Some(task), Delivery::NotTold, Some(PASTE_LEFT.into())),
        }
    }

    /// Press the Enter for `wake`, whose `text` was pasted into `to` at
    /// `pasted`, if this module's checks all pass now.
    /// `seen` is the turn the watcher reads (`ready`).
    pub(super) async fn finish_paste(
        &self,
        wake: &PendingWake,
        task: &Task,
        to: &Terminal,
        text: &str,
        pasted: i64,
        seen: Turn,
    ) -> Pass {
        let (preset, _, pid) = match self.proven_agent(to).await {
            Ok(proven) => proven,
            Err(held) => return Pass::Waiting(held),
        };
        if !matches!(preset, "claude" | "codex") {
            return self.settle(wake, Some(task), Delivery::NotTold, Some(PASTE_LEFT.into()));
        }
        // codex's rollout first, so the screen is the newest read. The paste
        // is in the box because an earlier pass proved the agent, so a
        // rollout seen on this process and missed now is a lost one.
        let said = if preset == "codex" { super::codex_turn::said_held(pid, false).await.0 } else { super::registry_turn::Said::Nothing };
        let turn = match self.box_shows(to, preset, &composer::drawn::Expected::plain(text)).await {
            Ok(Ok((true, Turn::Between))) => seen,
            Ok(Ok((true, Turn::During))) => Turn::During,
            Ok(Err(held)) => return Pass::Waiting(held),
            Err(_) => return Pass::Waiting(Held::Unfamiliar),
            // The person may have sent it themselves, to reach a dialog.
            Ok(Ok(_)) => {
                let took = if preset == "claude" { self.sent_since(pid, pasted, text).await } else { None };
                return match took {
                    Some(took) => self.settle(wake, Some(task), Delivery::Told, told(wake.kind, to, took)),
                    // claude's transcript says nobody sent it; codex's was never asked.
                    None => self.settle(wake, Some(task), if preset == "claude" { Delivery::NotTold } else { Delivery::Unsure }, Some(PASTE_LEFT.into())),
                };
            }
        };
        // A screen between turns while codex's rollout says one runs: wait.
        let turn = match (preset, turn) {
            ("codex", Turn::Between) if said == super::registry_turn::Said::NotIdle => Turn::During,
            _ => turn,
        };
        // A key typed since the paste that left the box exactly the text (it
        // was just read so) went somewhere else: a dialog's answer, from the
        // Mac or a phone. Not the end of the wait (ov-827, as ov-816 made it
        // for a compose); nobody has typed for `QUIET_MS` (`ready`), and the
        // checks below count keys only from the last one read.
        // codex keeps the old rule: what its box does with a dialog's key was
        // never measured, and no fence reads its keyboard again.
        let typed = last_input(self.service.root_dir(), to.id).filter(|at| *at >= pasted);
        if typed.is_some() && preset != "claude" {
            return self.settle(wake, Some(task), Delivery::NotTold, Some(PASTE_LEFT.into()));
        }
        let since = typed.map_or(pasted, |at| at + 1);
        let proven = super::Proven { preset, tty: String::new(), pid, turn, held: false, background: farcooler_core::activity::Background::None };
        let witness = match (super::queues_mid_turn(preset), turn) {
            (true, _) => match self.witness(&proven, to, text).await {
                Ok(Some(witness)) => Some(witness.pasted_at(since)),
                Err(held) => return Pass::Waiting(held),
                // No hook was ever heard from it (ov-711): claude's own
                // registry may still say it's between turns, read so twice
                // `idle_twice` apart, as a waiting compose's plain Enter is:
                // one stray frame read idle mid-turn sends no key (ov-827).
                Ok(None) if turn == Turn::Between && self.between_unhooked(to, &proven, since, text).await => {
                    tokio::time::sleep(self.timing().idle_twice).await;
                    if !self.between_unhooked(to, &proven, since, text).await {
                        return Pass::Waiting(Held::Busy);
                    }
                    None
                }
                Ok(None) => return Pass::Waiting(Held::Busy),
            },
            (false, Turn::Between) => None,
            (false, Turn::During) => return Pass::Waiting(Held::Busy),
        };
        // The turn stopped since this pass began (an unmarked Esc: Stop, or
        // one typed straight in tmux, repainting idle while the checks above
        // ran): no Enter. The next pass takes it back (`wake`, ov-827 R1).
        #[cfg(test)]
        if let Some(run) = self.before_notice_enter.lock().unwrap_or_else(|e| e.into_inner()).take() {
            run();
        }
        if self.stopped_since_paste(wake, to, pasted).await {
            return Pass::Waiting(Held::Typing);
        }
        match self.service.store.take_wake_paste(wake) {
            Ok(true) => {}
            Ok(false) => return Pass::Settled,
            Err(_) => return Pass::Waiting(Held::Busy),
        }
        // From here, as in `type_into`, nothing is retried but a dialog that
        // comes up again: the text is still in the box, so the mark goes back.
        let entered = match &witness {
            // No fence: for a claude that no hook was ever heard from
            // (`between_unhooked`), a dialog drawn between `still_between`'s
            // reads and this key would take it, and so would one a background
            // subagent raises. The same window `type_into`'s between-turns
            // Enter has always had; accepted (ov-711 review, finding 3).
            None => {
                let runtime = Runtime { marks: None, ..self.service.runtime() };
                if self.fail_sends_for_tests() {
                    Err(mid_turn::NoEnter::Failed)
                } else {
                    runtime.send_bytes_hex(to.id, "0d").await.map_err(|_| mid_turn::NoEnter::Failed)
                }
            }
            Some(witness) => self.enter(to, preset, witness, text).await,
        };
        match entered {
            Ok(()) => {}
            Err(mid_turn::NoEnter::Failed) => return self.settle(wake, Some(task), Delivery::Unsure, Some(couldnt_confirm(wake.kind))),
            Err(mid_turn::NoEnter::Dialog) => return self.paste_waits(wake, task, pasted),
            Err(mid_turn::NoEnter::Moved) => return self.settle(wake, Some(task), Delivery::NotTold, Some(PASTE_LEFT.into())),
        }
        self.mark_told(to.id);
        // What claude's transcript says took it, not the screen's turn: a box
        // holding text reads as Idle while claude works.
        let turn = match &witness {
            None => turn,
            Some(witness) => match self.queued_how(witness, text).await {
                Some(took) => took,
                None => return self.settle(wake, Some(task), Delivery::Unsure, Some(couldnt_confirm(wake.kind))),
            },
        };
        self.paste_over(to.id);
        self.settle(wake, Some(task), Delivery::Told, told(wake.kind, to, turn))
    }

    /// Press the Enter for `wake`, whose `text` waits in `to`'s box under a
    /// dialog that leaves the box the keyboard, or go on waiting. See this
    /// module's docs, "A dialog that leaves the box the keyboard".
    pub(super) async fn enter_over_dialog(&self, wake: &PendingWake, task: &Task, to: &Terminal, text: &str) -> Pass {
        const WAITS: Pass = Pass::Waiting(Held::Prompt);
        let Some(pasted) = wake.pasted_at else { return WAITS };
        let Ok(("claude", _, pid)) = self.proven_agent(to).await else { return WAITS };
        let expected = composer::drawn::Expected::plain(text);
        let ready = async || {
            let Ok((screen, _, _)) = self.service.screen(to.id).await else { return false };
            composer::claude_box_has_keys(&screen) && expected.shown_on("claude", &screen) && !self.typed_lately(to.id, crate::watch::now_millis())
        };
        if !ready().await {
            return WAITS;
        }
        // What will say the Enter landed; without it there's no Enter.
        let Some(witness) = self.witness_over_dialog(pid, text).await else { return WAITS };
        match self.service.store.take_wake_paste(wake) {
            Ok(true) => {}
            Ok(false) => return Pass::Settled,
            Err(_) => return WAITS,
        }
        // Read again, last: the write above can be slow, and the Enter must
        // land soon after the screen that allows it.
        let asked = tokio::time::Instant::now();
        if !ready().await || asked.elapsed() >= OVER_DIALOG {
            return self.paste_waits(wake, task, pasted);
        }
        let runtime = Runtime { marks: None, ..self.service.runtime() };
        // One that overran, or failed, may still have landed: the transcript says.
        let _ = tokio::time::timeout_at(asked + OVER_DIALOG, runtime.send_bytes_hex(to.id, "0d")).await;
        self.mark_told(to.id);
        match self.queued_how(&witness, text).await {
            Some(took) => {
                self.paste_over(to.id);
                self.settle(wake, Some(task), Delivery::Told, told(wake.kind, to, took))
            }
            None => self.settle(wake, Some(task), Delivery::Unsure, Some(couldnt_confirm(wake.kind))),
        }
    }

    /// How claude, `pid`, took `text` since `pasted`, whoever pressed Enter;
    /// `None` when its transcript doesn't say it did.
    async fn sent_since(&self, pid: i32, pasted: i64, text: &str) -> Option<Turn> {
        let config = super::registry_turn::config_of(pid).await.ok().flatten()?;
        let (_, transcript) = mid_turn::transcript_in(&config, pid)?;
        let kind = mid_turn::recorded_since(&transcript, pasted, text)?;
        Some(if kind == "enqueue" { Turn::During } else { Turn::Between })
    }

    /// Whether claude in `to` recorded a turn the person stopped (No or Esc
    /// on a dialog, Esc, Stop) at or after `pasted`, the wake's paste: such
    /// a notice is never entered after it, but taken back out (ov-827, as a
    /// compose's wait gives up, ov-816 S1). The transcript is found once and
    /// read on from where the last pass stopped (`interrupted_after`).
    pub(super) async fn stopped_since_paste(&self, wake: &PendingWake, to: &Terminal, pasted: i64) -> bool {
        let known = self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).stop_reads.get(&wake.note).cloned();
        let (transcript, from, before) = match known {
            Some(read) => read,
            None => {
                let Ok(("claude", _, pid)) = self.proven_agent(to).await else { return false };
                let found = super::registry_turn::config_of(pid).await.ok().flatten().and_then(|config| mid_turn::transcript_in(&config, pid));
                let Some((_, transcript)) = found else { return false };
                (transcript, 0, false)
            }
        };
        if before {
            return true;
        }
        let (stopped, next) = mid_turn::interrupted_after(&transcript, from, pasted);
        // Once seen, kept: the next read starts past it.
        self.composed_held.lock().unwrap_or_else(|e| e.into_inner()).stop_reads.insert(wake.note, (transcript, next, stopped));
        stopped
    }

    /// `wake`, pasted at `pasted` and never entered, is past its deadline:
    /// its text is taken back out of the box, so it isn't left there as a
    /// draft for someone to send hours later, or to hold every message after
    /// it out (ov-711), and `given_up` says why it wasn't delivered. Taken
    /// back by Bring Here's clear (`bring`): only claude's box, only while it
    /// reads exactly the text (a key typed since the paste that left it so
    /// went elsewhere, ov-827), nobody typing for 3 s, and a row at a time,
    /// each read back. Anything else leaves it, as
    /// before: "Paste left in the composer; not sent". Skipped while another
    /// send holds the box, to be tried on the next pass.
    pub(super) async fn give_up_paste(&self, wake: &PendingWake, task: &Task, pasted: i64, given_up: String) -> Pass {
        self.give_up_paste_why(wake, task, pasted, given_up, false).await
    }

    /// `give_up_paste`; with `keep_why`, a text left in the box keeps
    /// `given_up` before saying so, not "Paste left" alone (ov-827, N-e).
    pub(super) async fn give_up_paste_why(&self, wake: &PendingWake, task: &Task, pasted: i64, given_up: String, keep_why: bool) -> Pass {
        let Some((to, text)) = self.addressed(wake, task).await.unwrap_or_default() else {
            return self.settle(wake, Some(task), Delivery::NotTold, Some(PASTE_LEFT.into()));
        };
        // This pass holds `wake_pump`, so it never waits for the box: the
        // guard taken here is held to the end of the take-back.
        let Some(typing) = self.try_typing(to.id) else { return Pass::Skipped };
        // A person's own words are theirs to send again.
        let person = self.route_of(wake) == super::route::Kind::Prompt;
        let record = match self.take_back(&to, &text, pasted, typing).await {
            TakenBack::Cleared if person => {
                format!("{given_up} Far Cooler took your message back out of the agent's box, so it wasn't sent. Send it again when the agent is ready.")
            }
            TakenBack::Cleared => format!("{given_up} Far Cooler took it back out of the agent's box, so nothing is left there to send by mistake."),
            TakenBack::Partly => format!(
                "{given_up} Far Cooler began taking it back out of the agent's box but only partly cleared it. Check the box before sending anything there."
            ),
            TakenBack::Left if keep_why => format!("{given_up} {PASTE_LEFT}."),
            TakenBack::Left => PASTE_LEFT.into(),
        };
        self.settle(wake, Some(task), Delivery::NotTold, Some(record))
    }

    /// Clear `text`, pasted into `to` at `pasted`, from its box, holding the
    /// box (`typing`) throughout. See `give_up_paste`. On a task of its own,
    /// as `bring_draft` is, so a dropped pass can't stop a clear between a
    /// ctrl+u and the ctrl+y that would put it back.
    async fn take_back(&self, to: &Terminal, text: &str, _pasted: i64, typing: tokio::sync::OwnedMutexGuard<()>) -> TakenBack {
        // A key typed since the paste is no reason to leave it (ov-827): the
        // box must read exactly the text below, and `bring_held` wants
        // nobody typing for 3 s.
        let Some(me) = self.me.upgrade() else { return TakenBack::Left };
        let (to, text) = (to.clone(), text.to_string());
        let run = async move {
            let _typing = typing;
            let to = me.bring_gate(to.id)?;
            let squeeze = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
            let drawn = match me.bring_held(&to, None).await? {
                (drawn, _) if !drawn.is_empty() && squeeze(&drawn) == squeeze(&text) => drawn,
                _ => return Ok(false),
            };
            me.bring_held(&to, Some(drawn)).await.map(|(_, cleared)| cleared)
        };
        match tokio::spawn(run).await.unwrap_or(Err(farcooler_core::DomainError::OperationFailed)) {
            Ok(true) => TakenBack::Cleared,
            Err(farcooler_core::DomainError::Conflict { what: "partly" }) => TakenBack::Partly,
            _ => TakenBack::Left,
        }
    }

    /// Whether claude in `to`, `proven`'s, that no hook was ever heard from, so
    /// none can vouch for a fenced Enter, is proven between turns by what
    /// `type_into`'s own between-turns Enter rests on (`still_between`):
    /// nobody typed since the paste at `pasted`, a fresh capture reads Idle
    /// with the box showing exactly `text`, and claude's session registry
    /// says idle. With text in the box the screen alone can't say a turn
    /// isn't running (see this module's docs), so a claude with no registry
    /// never passes. A hooked claude with no witness waits, as it always has.
    ///
    /// Why (ov-711): the owner's orchestrator is claude started by hand in an
    /// adopted shell pane, so no hook is ever heard from it. A notice marked
    /// pasted to it was never finished, idle or not, and at the give-up was
    /// left typed in its box, where it sat for sixteen hours and kept every
    /// later notice out (`Held::Draft`).
    async fn between_unhooked(&self, to: &Terminal, proven: &super::Proven, pasted: i64, text: &str) -> bool {
        let pid = proven.pid;
        let session = super::registry_turn::config_of(pid).await.ok().flatten().and_then(|config| super::mid_turn::transcript_in(&config, pid));
        let Some((session, _)) = session else { return false };
        let asks = self.service.hooks().asks();
        if asks.hooked(&session) || asks.is_holding(to.id) {
            return false;
        }
        self.still_between(to, proven, pasted, &composer::drawn::Expected::plain(text), false).await.is_ok()
    }
}

/// What a give-up's take-back came to.
enum TakenBack {
    /// The box is empty of it.
    Cleared,
    /// Some rows went and couldn't be put back (`bring`'s `partly`).
    Partly,
    /// Not touched, or put back whole.
    Left,
}
