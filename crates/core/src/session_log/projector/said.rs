//! What claude said, once each: a hook's words and the transcript's record of
//! them made one row (ov-363, ov-2241).
//!
//! `MessageDisplay` names a message the transcript does not, so the two are
//! matched by their words. Nothing is ever filled in from another message:
//! words not matched yet are the hook's own, shown as they came.

use std::collections::BTreeMap;

use serde_json::Value;

use super::fold::{squeeze, Projection};
use super::hooks::text;
use super::rows::*;

/// One `MessageDisplay` message, as far as it has arrived.
#[derive(Debug, Default)]
pub(super) struct HookMessage {
    /// The prose row it became or matched, once it has words.
    row: Option<usize>,
    /// The next `index` to apply.
    next: u64,
    /// Flushes that came ahead of one still missing. Each hook is its own
    /// process, so a message's last flush can arrive before its first
    /// (claude 2.1.346 and 2.1.358, ov-2241): applied as it came, the row
    /// began mid-message and no record matched it.
    early: BTreeMap<u64, String>,
    /// Words applied before there was a row to hold them.
    words: String,
}

impl HookMessage {
    /// Take one flush, and return the words that now follow on, in order. A
    /// repeat gives none, as does one whose earlier flush is still missing.
    fn take(&mut self, index: Option<u64>, delta: &str) -> String {
        let index = index.unwrap_or(self.next);
        if index >= self.next {
            self.early.entry(index).or_insert_with(|| delta.to_string());
        }
        let mut ready = String::new();
        while let Some(delta) = self.early.remove(&self.next) {
            ready.push_str(&delta);
            self.next += 1;
        }
        ready
    }
}

impl Projection {
    /// A text block, confirming the hook's provisional prose for it when one
    /// is waiting: the oldest unconfirmed row in this turn whose words are the
    /// start of these. Returns its row.
    pub(super) fn prose(&mut self, turn: usize, id: String, text: &str, conclusion: bool, at: Option<i64>) -> usize {
        let turn_id = self.rows[turn].id.clone();
        let words = squeeze(text, usize::MAX);
        let waiting = self.since_turn(turn).find(|&i| {
            let row = &self.rows[i];
            row.provisional
                && self.filed_with(row, turn, at)
                && matches!(&row.kind, RowKind::Prose(p) if !p.text.is_empty() && words.starts_with(&squeeze(&p.text, usize::MAX)))
        });
        let prose = Prose { text: text.to_string(), conclusion, at_ms: at, images: Vec::new() };
        match waiting {
            Some(i) => {
                self.rows[i].provisional = false;
                self.rows[i].turn = Some(turn_id);
                self.rows[i].kind = RowKind::Prose(prose);
                self.index.insert(id, i);
                self.touch(i);
                i
            }
            None => self.push(id, Some(turn), false, RowKind::Prose(prose)),
        }
    }

    /// Whether the hook's prose `row` can be what the transcript, in `turn`,
    /// writes at `at`: filed under that turn, or under one a hook opened by
    /// then that the transcript never wrote (its prompt's line was too large
    /// to read, say), whose replies the transcript files under `turn`.
    fn filed_with(&self, row: &Row, turn: usize, at: Option<i64>) -> bool {
        let Some(id) = row.turn.as_deref() else { return false };
        if id == self.rows[turn].id {
            return true;
        }
        self.index.get(id).is_some_and(|&t| {
            self.rows[t].provisional && matches!(&self.rows[t].kind, RowKind::Turn(t) if t.started_ms.is_some() && t.started_ms <= at)
        })
    }

    pub(super) fn message_display(&mut self, payload: &Value, now: i64) {
        let Some(message) = text(payload, "message_id") else { return };
        let delta = text(payload, "delta").unwrap_or_default();
        let index = payload.get("index").and_then(Value::as_u64);
        let turn = self.hook_turn(payload, now);
        let heard = self.hook_messages.entry(message.to_string()).or_default();
        let ready = heard.take(index, delta);
        if let Some(i) = heard.row {
            if self.rows[i].provisional && !ready.is_empty() {
                if let RowKind::Prose(p) = &mut self.rows[i].kind {
                    p.text.push_str(&ready);
                }
                self.touch(i);
            }
            return;
        }
        heard.words.push_str(&ready);
        if heard.words.trim().is_empty() {
            return;
        }
        let said = std::mem::take(&mut heard.words);
        // The transcript may already have written this message; then the hook
        // has nothing to add, and later flushes of it are dropped too. Its row
        // is the first in this turn that the transcript wrote, that no other
        // message has claimed, and whose words BEGIN with these: hooks and
        // records each arrive in order. Matching these words anywhere inside
        // a row bound a short first flush ("I'll") to an earlier row that
        // happened to contain it (ov-363 review 1, finding 10).
        let turn_id = self.rows[turn].id.clone();
        let words = squeeze(&said, usize::MAX);
        // The transcript can have filed it under another turn: this hook's
        // own is one it has not written, so what it wrote since that turn
        // began, wherever it put it, is this turn's (ov-2241).
        let unwritten = self.rows[turn].provisional;
        let began = self.turn_mut(turn).and_then(|t| t.started_ms);
        let written = self.since_turn(turn).find(|&i| {
            let row = &self.rows[i];
            !row.provisional
                && !row.retracted
                && !self.claimed.contains(&i)
                && matches!(&row.kind, RowKind::Prose(p)
                    if (row.turn.as_deref() == Some(&turn_id) || unwritten && began.is_some() && p.at_ms >= began)
                        && squeeze(&p.text, usize::MAX).starts_with(&words))
        });
        // A turn the transcript has closed has all its words written: a flush
        // that matches none of them is not news, and a row for it would wait
        // for a record that never comes.
        let closed = !self.rows[turn].provisional && matches!(&self.rows[turn].kind, RowKind::Turn(t) if t.outcome.is_some());
        let i = match written {
            Some(i) => i,
            None if closed => return,
            None => {
                let id = format!("hprose:{message}");
                let prose = Prose { text: said, conclusion: false, at_ms: Some(now), images: Vec::new() };
                self.push(id, Some(turn), true, RowKind::Prose(prose))
            }
        };
        if let Some(heard) = self.hook_messages.get_mut(message) {
            heard.row = Some(i);
        }
        self.claimed.insert(i);
    }

    /// The transcript has closed `turn`, so every word it will write for it
    /// is in, and a hook's prose still waiting will never be confirmed.
    ///
    /// Each such row is paired with a row the transcript wrote in the turn
    /// that no hook message has claimed: the one whose words hold its words
    /// or begin them, else the oldest, since both arrive in order. That
    /// covers a display that changed the words (claude's `MessageDisplay`
    /// delta is what was drawn, not what was stored). A paired row is
    /// retracted as a copy. A progress update is only ever paired by its
    /// words: no hook fires for one, so its place says nothing. One left over was shown and never written, as
    /// when a reply is cut off, and stands as the only record of it.
    pub(super) fn settle_prose(&mut self, turn: usize) {
        let turn_id = self.rows[turn].id.clone();
        let in_turn = |row: &Row| row.turn.as_deref() == Some(turn_id.as_str()) && !row.retracted && matches!(row.kind, RowKind::Prose(_));
        let waiting: Vec<usize> = self.since_turn(turn).filter(|&i| self.rows[i].provisional && in_turn(&self.rows[i])).collect();
        if waiting.is_empty() {
            return;
        }
        let mut unclaimed: Vec<usize> =
            self.since_turn(turn).filter(|&i| !self.rows[i].provisional && in_turn(&self.rows[i]) && !self.claimed.contains(&i)).collect();
        let words = |row: &Row| match &row.kind {
            RowKind::Prose(p) => squeeze(&p.text, usize::MAX),
            _ => String::new(),
        };
        for i in waiting {
            let shown = words(&self.rows[i]);
            let by_words = unclaimed.iter().position(|&j| {
                let written = words(&self.rows[j]);
                !written.is_empty() && (written.contains(&shown) || shown.starts_with(&written))
            });
            match by_words.or_else(|| unclaimed.iter().position(|j| !self.updates.contains(j))) {
                Some(n) => {
                    let written = unclaimed.remove(n);
                    self.retract(i);
                    for heard in self.hook_messages.values_mut().filter(|m| m.row == Some(i)) {
                        heard.row = Some(written);
                    }
                    self.claimed.insert(written);
                }
                None => {
                    self.rows[i].provisional = false;
                    self.touch(i);
                }
            }
        }
    }
}
