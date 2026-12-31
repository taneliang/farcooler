//! A message in place of a draft a person left in claude's box (ov-2235).
//!
//! `terminal.compose` refuses a box holding a person's words as `draft`.
//! From a phone that was the end of it. A client that offers the choice now
//! sends the message again saying what it read there (`OverDraft`):
//! - to **send the draft**, the message is the draft's own words;
//! - to **put it aside**, it's the person's new message.
//!
//! Both are one act here: empty the box, only while it holds exactly what
//! the person was shown, and compose. The words go into the store before the
//! box is touched. They're dropped once they are the message and it's sent,
//! or kept whole by what waits to send it (a hold's row, a paste's), which
//! puts them aside itself if it's given up (`leftover::keep_words`); and
//! otherwise shown in the conversation, whole, for a week.
//!
//! A leftover of the runner's own beside them (`leftover`) goes with the
//! clear and is never sent: the person is shown, and confirms, only their
//! own words. If it's an earlier message of theirs, its words are put aside.
//!
//! A draft that can't be read whole (a collapsed paste, a box too tall, a
//! cursor moved back) can't be shown or kept, so it can only be put aside by
//! claude itself: ctrl+s empties the box ("draft stashed"), and claude puts
//! the draft back after the next message (measured on 2.1.358). It keeps one
//! stash, so a stash there already is never replaced (`stashed`). A message
//! refused after the stash brings it back with ctrl+s again. One that goes
//! behind messages already held (`compose::held`) would find the draft back
//! after the first of them, so the line puts the same draft aside again
//! before each (`stash_again`), and it's back for good after the last. A
//! leftover in the box goes into the stash with it, and comes back still
//! known for the runner's own (`leftover`, "In a stash").

use farcooler_core::composer::draft::{self, Draft, Held};
use farcooler_core::composer::{self, Composer};
use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::AgentActivity;
use farcooler_store::PutAside;
use farcooler_store::models::Terminal;
use uuid::Uuid;

use super::Turn;
use super::bring::{KEY_SETTLES, TYPED_WITHIN_MS, conflict};
use super::leftover::{Out, say_aside, stash_shown};
use crate::runtime::{Runtime, last_input};
use crate::watch::{Watcher, now_millis};

/// ctrl+s: claude's own stash.
const STASH: &str = "13";

/// What becomes of the draft in the box.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Over {
    /// It reads exactly this: cleared, and kept unless it's the message.
    Words(String),
    /// It can't be read whole: claude's own stash.
    Stash,
}

impl Over {
    pub(crate) fn of(wire: farcooler_protocol::v1::OverDraft) -> Result<Over> {
        match (wire.stash, wire.expected) {
            (true, expected) if expected.is_empty() => Ok(Over::Stash),
            (false, expected) if !expected.trim().is_empty() => Ok(Over::Words(expected)),
            _ => Err(DomainError::InvalidArgument { what: "over_draft" }),
        }
    }
}

fn squeezed(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

/// What claude's box shows on `screen`, squeezed: empty for no box.
fn box_text(screen: &str) -> String {
    match composer::read("claude", screen) {
        Composer::Holds(held) => squeezed(&held),
        Composer::Empty | Composer::Unrecognized => String::new(),
    }
}

impl Watcher {
    /// What a person typed in the claude in terminal `id`'s box, without
    /// text the runner left there: nothing typed, and empty for none.
    /// Refused as `bring_draft`'s read is.
    pub(crate) async fn their_draft(&self, id: Uuid) -> Result<String> {
        let to = self.bring_gate(id)?;
        let Ok(_typing) = tokio::time::timeout(self.timing().typing_wait, self.typing(to.id)).await else {
            return Err(conflict("sending"));
        };
        Ok(self.theirs_in(&to).await?.map(|(_, words)| words).unwrap_or_default())
    }

    /// The box, and what in it is a person's: `None` for none. A leftover
    /// alone is taken out on the way.
    async fn theirs_in(&self, to: &Terminal) -> Result<Option<(Held, String)>> {
        let words = match self.take_out(to).await {
            Out::Empty => return Ok(None),
            Out::Later => return Err(conflict("sending")),
            // Never offered as the person's.
            Out::Stuck => return Err(conflict("leftover")),
            Out::Beside(words) => Some(words),
            Out::Theirs | Out::Unread => None,
        };
        let Some(held) = self.draft_shown(to).await? else { return Ok(None) };
        let words = words.unwrap_or_else(|| held.text.clone());
        if !farcooler_core::composer::own::placeholders(&words).is_empty() {
            return Err(conflict("pasted"));
        }
        self.readable(to, &held).await?;
        Ok(Some((held, words)))
    }

    /// Compose in place of the draft in terminal `id`'s box. See this
    /// module's docs.
    pub(super) async fn clear_for(&self, to: &Terminal, message: &str, over: &Over) -> Result<Cleared> {
        let Ok(_typing) = tokio::time::timeout(self.timing().typing_wait, self.typing(to.id)).await else {
            return Err(conflict("sending"));
        };
        let expected = match over {
            Over::Stash => return self.stash(to).await,
            Over::Words(expected) => expected,
        };
        let own = squeezed(expected) == squeezed(message);
        let Some((held, words)) = self.theirs_in(to).await? else {
            // Gone since it was shown: sent or cleared at the terminal. The
            // draft itself isn't sent again; a new message goes.
            return if own { Err(conflict("changed")) } else { Ok(Cleared::Nothing) };
        };
        if squeezed(&words) != squeezed(expected) {
            return Err(conflict("changed"));
        }
        self.quiet(to)?;
        let aside = PutAside { id: Uuid::now_v7(), terminal: to.id, text: words, at: now_millis() };
        self.service.store.put_aside(&aside)?;
        if squeezed(&held.text) != squeezed(&aside.text) {
            self.keep_pasted_words(to.id);
        }
        if let Err(e) = self.clear(to, &held).await {
            // `partly`: some of it is gone from the box, so the copy stays.
            if matches!(e, DomainError::Conflict { what: "partly" }) {
                say_aside(&aside);
            } else {
                let _ = self.service.store.drop_put_aside(aside.id);
            }
            return Err(e);
        }
        self.paste_over(to.id);
        self.brought.lock().unwrap_or_else(|e| e.into_inner()).insert(to.id, now_millis());
        Ok(Cleared::Words { aside, own })
    }

    /// The message that went in place of a draft came to `composed`.
    pub(super) async fn went_over(&self, to: &Terminal, cleared: Cleared, composed: &Result<Turn>) {
        // An unconfirmed send may have arrived: the words are shown, as the
        // message's own refusal says to check. One only held, or waiting for
        // its Enter (`Turn::During`), has its words in its own row by now.
        let sent = composed.is_ok();
        match cleared {
            Cleared::Words { aside, own: true } if sent => {
                let _ = self.service.store.drop_put_aside(aside.id);
            }
            Cleared::Words { aside, .. } => say_aside(&aside),
            // Nothing was submitted, so claude won't bring it back itself.
            Cleared::Stashed(_) if !sent => {
                let _typing = self.typing(to.id).await;
                if matches!(self.shown_draft(to).await, Ok(Draft::Empty)) {
                    let runtime = Runtime { marks: None, ..self.service.runtime() };
                    let _ = runtime.send_bytes_hex(to.id, STASH).await;
                }
            }
            Cleared::Stashed(_) | Cleared::Nothing => {}
        }
    }

    /// Have claude put its box's draft aside.
    async fn stash(&self, to: &Terminal) -> Result<Cleared> {
        match self.take_out(to).await {
            Out::Empty => return Ok(Cleared::Nothing),
            Out::Later => return Err(conflict("sending")),
            Out::Beside(_) | Out::Stuck | Out::Theirs | Out::Unread => {}
        }
        let (preset, _, _) = self.proven_agent(to).await.map_err(|held| conflict(super::tell::held_word(held)))?;
        if preset != "claude" {
            return Err(conflict("unsupported"));
        }
        let (screen, _, _) = self.service.screen(to.id).await?;
        match self.service.registry().classify(preset, &screen) {
            AgentActivity::Idle | AgentActivity::Working => {}
            AgentActivity::Blocked => return Err(conflict("prompt")),
            _ => return Err(conflict("unfamiliar")),
        }
        if stash_shown(&screen) {
            return Err(conflict("stashed"));
        }
        self.quiet(to)?;
        let shown = box_text(&screen);
        self.pastes_stashed(to.id);
        let runtime = Runtime { marks: None, ..self.service.runtime() };
        runtime.send_bytes_hex(to.id, STASH).await?;
        let deadline = tokio::time::Instant::now() + KEY_SETTLES;
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(super::PASTE_POLL).await;
            if matches!(self.shown_draft(to).await, Ok(Draft::Empty)) {
                self.brought.lock().unwrap_or_else(|e| e.into_inner()).insert(to.id, now_millis());
                return Ok(Cleared::Stashed(shown));
            }
        }
        Err(conflict("changed"))
    }

    /// Put the draft in `to`'s box aside once more, as a person asked for the
    /// messages held there: only while the box shows what it did then
    /// (`shown`), so nothing typed since goes.
    pub(super) async fn stash_again(&self, to: &Terminal, shown: &str) -> bool {
        let Ok(_typing) = tokio::time::timeout(self.timing().typing_wait, self.typing(to.id)).await else { return false };
        let same = self.service.screen(to.id).await.is_ok_and(|(screen, _, _)| box_text(&screen) == shown);
        same && matches!(self.stash(to).await, Ok(Cleared::Stashed(_)))
    }

    async fn shown_draft(&self, to: &Terminal) -> Result<Draft> {
        let (screen, columns, _) = self.service.screen(to.id).await?;
        Ok(draft::claude(&screen, columns))
    }

    /// Nobody has pressed a key in `to` for 3 s, as Bring Here's clear asks.
    fn quiet(&self, to: &Terminal) -> Result<()> {
        let typed = last_input(self.service.root_dir(), to.id).is_some_and(|at| now_millis() - at < TYPED_WITHIN_MS);
        if typed { Err(conflict("typing")) } else { Ok(()) }
    }
}

/// What was done with the draft before the message went.
pub(super) enum Cleared {
    /// There was none.
    Nothing,
    /// Cleared, and kept; `own` when the message is these words.
    Words { aside: PutAside, own: bool },
    /// In claude's own stash, with what the box showed (`box_text`).
    Stashed(String),
}
