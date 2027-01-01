//! The engine wakes a workspace's orchestrator when something needs it, so nobody polls (ov-2258).
//!
//! What is news is read from the engine's state (`farcooler_workflow::news`); this says when it is told. A committed
//! engine command schedules a look at its board a moment later, so what comes together is one message. News that only
//! time makes (a ticket that waits to land, a machine that stays loaded) has no command of its own: it is found on the
//! watcher's minute tick, which was there already. No model decides any of it.
//!
//! A message names a few pieces, and only those are told by it: the rest stay due, and the next message names them, the
//! longest due first. Each piece is told once, by the book the store keeps (`Store::news_book`), which outlives a
//! restart. It is told as any other message of the runner's (`answer_wake::messages`): on a card, in the queue, typed
//! by the same pump, which holds it behind a person's draft. Until the pump begins, the message waiting is kept to what
//! still stands. A board with its wake switch off, or with no orchestrator running, is told nothing: its stops are the
//! owner's (ov-2244). A message that was waiting when its orchestrator ended is kept so for the next one.

use std::collections::BTreeSet;
use std::time::Duration;

use farcooler_core::DomainError;
use farcooler_store::models::{Actor, Task};
use farcooler_store::orchestrator_news::{NewsBook, NewsMessage, Told};
use farcooler_workflow::State;
use farcooler_workflow::news::{self, Machine, News, Red};
use uuid::Uuid;

use super::{Watcher, now_millis};
use crate::needs_you::stops;

const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 60 * MINUTE_MS;
/// How long after a command its board is looked at: long enough to take in what one failure sets off.
pub(super) const GATHERS: Duration = Duration::from_secs(10);
/// The most messages of news one orchestrator is sent in an hour. What is over it waits, and is told if it still stands.
const MOST_PER_HOUR: usize = 6;
/// The most pieces of news one message names: each has to keep its reason in `messages::LONGEST_TEXT`.
const MOST_NAMED: usize = 4;
/// How long news that is over is remembered as told, so the same occurrence coming back is not news.
const REMEMBERED_MS: i64 = 24 * HOUR_MS;
/// How long a run told of as stalled has to be seen running before another stall is news. A restart forgets a stall that
/// still stands until its agent has been quiet for `STALLED_AFTER` again, so this is that and a little more.
const STALL_OVER_MS: i64 = crate::engine_stuck::STALLED_AFTER.as_millis() as i64 + 2 * MINUTE_MS;
/// A gap in the looks longer than this says nothing of the machine in between.
const UNWATCHED_MS: i64 = 5 * MINUTE_MS;
/// What the message ends with when the owner hears of its news later (`needs_you::stops`).
const OWNERS_LATER: &str = "The owner is told after two hours. If only they can decide, ask now: `task create` a card \
    unless it has one, then `task ask <key> --body \"…\" --decider owner --option \"…\"`.";

/// `book` with what stands at `now` laid on it. `waiting` is the message not yet begun; `measured` is false when nothing
/// could say how the machine is.
fn look(mut book: NewsBook, standing: &[News], waiting: Option<Uuid>, measured: bool, now: i64) -> NewsBook {
    if book.looked.is_none_or(|at| now.saturating_sub(at) > UNWATCHED_MS) {
        book.seen.retain(|key, _| !news::is_measured(key));
    }
    let remembered = |key: &str| if news::is_stall(key) { STALL_OVER_MS } else { REMEMBERED_MS };
    // Over for long enough by now, though no look came in between to say so.
    book.told.retain(|key, told| told.gone.is_none_or(|gone| now.saturating_sub(gone) < remembered(key)));
    let stands = |key: &str| standing.iter().any(|n| n.key == key) || !measured && news::is_observed(key);
    book.seen.retain(|key, _| stands(key));
    book.told.retain(|key, told| {
        if stands(key) {
            told.gone = None;
            return true;
        }
        // Never told after all, or news again once it has stood its whole time again.
        if Some(told.note) == waiting || news::is_timed(key) { return false; }
        now.saturating_sub(*told.gone.get_or_insert(now)) < remembered(key)
    });
    for n in standing {
        if !book.told.contains_key(&n.key) { book.seen.entry(n.key.clone()).or_insert(now); }
    }
    book.sent.retain(|at| now.saturating_sub(*at) < HOUR_MS);
    book.looked = book.seen.keys().any(|key| news::is_measured(key)).then_some(now);
    book
}

impl Watcher {
    /// The engine moved something on `workspace`: look at it once what came with it is in.
    pub(crate) fn news_moved(&self, workspace: Uuid) {
        self.look_for_news(workspace, self.timing().news_gathers);
    }

    /// Look at every board, for what only time makes news.
    pub(crate) fn look_for_all_news(&self) {
        for workspace in self.service.store.workflow_workspaces().unwrap_or_default() {
            if let Ok(workspace) = Uuid::parse_str(&workspace) { self.look_for_news(workspace, Duration::ZERO); }
        }
    }

    fn look_for_news(&self, workspace: Uuid, after: Duration) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        // One already on its way sees this too.
        if !self.news_coming.lock().unwrap_or_else(|e| e.into_inner()).insert(workspace) { return; }
        let me = self.me.clone();
        runtime.spawn(async move {
            tokio::time::sleep(after).await;
            let Some(watcher) = me.upgrade() else { return };
            watcher.news_coming.lock().unwrap_or_else(|e| e.into_inner()).remove(&workspace);
            if let Some(next) = watcher.tell_news(workspace).await { watcher.look_for_news(workspace, next); }
        });
    }

    /// Whether the runner tells `workspace`'s orchestrator anything. With none running, a message that waits for the next
    /// one is still kept to what stands: the pump hands it over the moment one starts.
    fn tells_news(&self, workspace: Uuid) -> bool {
        let store = &self.service.store;
        store.wakes_orchestrator(workspace).unwrap_or(false)
            && (stops::orchestrated(&self.service, workspace) || store.waiting_news(workspace).is_ok_and(|waiting| waiting.is_some()))
    }

    /// Tell `workspace`'s orchestrator what needs it and hasn't been told. Answers how long until the next piece comes
    /// due, when that is before the minute tick would find it.
    pub(crate) async fn tell_news(&self, workspace: Uuid) -> Option<Duration> {
        if !self.tells_news(workspace) { return None; }
        // One look at a time, so two can't both tell what neither has written down.
        let _one = self.news_look.lock().await;
        let board = workspace.to_string();
        let (state, machine) = match self.service.workflow_handle() {
            Some(handle) => match handle.news_facts(board).await {
                Ok((state, machine)) => (state?, Some(machine)),
                Err(error) => {
                    tracing::warn!(%error, "couldn't read the engine for its orchestrator's news");
                    return None;
                }
            },
            None => (self.service.store.workflow_state(&board).ok().flatten()?, None),
        };
        self.tell_standing(workspace, &state, machine.as_ref(), now_millis()).unwrap_or_else(|error| {
            tracing::warn!(%error, "couldn't tell the orchestrator what needs it");
            None
        })
    }

    /// `tell_news`, of `state` and `machine` as they were at `now`.
    pub(crate) fn tell_standing(&self, workspace: Uuid, state: &State, machine: Option<&Machine>, now: i64)
        -> farcooler_core::Result<Option<Duration>> {
        let store = &self.service.store;
        let board = workspace.to_string();
        let reds: Vec<Red> = store.workflow_red_mains().map_err(|_| DomainError::Conflict { what: "red_mains" })?.into_iter()
            .filter(|red| red.workspace == board).map(|red| Red { resource: red.resource, group: red.group, sha: red.sha }).collect();
        let standing = news::standing(state, &reds, machine, now);
        let before = store.news_book(workspace)?;
        if standing.is_empty() && before == NewsBook::default() { return Ok(None); }

        let waiting = store.waiting_news(workspace)?;
        let mut book = before.clone();
        // A message that ended with nobody told leaves its news untold, and due.
        let notes: BTreeSet<Uuid> = book.told.values().map(|t| t.note).collect();
        for note in notes {
            if !store.news_went_untold(note)? { continue; }
            let lost: Vec<String> = book.told.iter().filter(|(_, t)| t.note == note).map(|(key, _)| key.clone()).collect();
            for key in lost {
                book.told.remove(&key);
                book.seen.insert(key, 0);
            }
        }
        let in_waiting: BTreeSet<&String> = before.told.iter().filter(|(_, t)| Some(t.note) == waiting).map(|(key, _)| key).collect();
        let mut book = look(book, &standing, waiting, machine.is_some_and(|m| m.load.is_some()), now);

        let told_by_waiting = |n: &News| book.told.get(&n.key).is_some_and(|t| Some(t.note) == waiting);
        let due_in = |n: &News| book.seen.get(&n.key).map(|since| n.after_ms - now.saturating_sub(*since));
        let mut due: Vec<&News> = standing.iter().filter(|n| told_by_waiting(n) || due_in(n).is_some_and(|ms| ms <= 0)).collect();
        let next = standing.iter().filter_map(due_in).filter(|ms| (1..MINUTE_MS).contains(ms)).min()
            .map(|ms| Duration::from_millis(ms.unsigned_abs()));

        // What waits keeps its place, then the longest due, so nothing is passed over for good. What came due together is
        // in `standing`'s order, most urgent first.
        due.sort_by_key(|n| if told_by_waiting(n) { i64::MIN } else { due_in(n).unwrap_or_default() });
        let more = due.len() > MOST_NAMED;
        due.truncate(MOST_NAMED);

        let said: BTreeSet<&String> = due.iter().map(|n| &n.key).collect();
        let settled = if waiting.is_some() { said == in_waiting } else { due.is_empty() || book.sent.len() >= MOST_PER_HOUR };
        if settled {
            if book != before { store.keep_news_book(workspace, &book)?; }
            return Ok(next);
        }
        // What waits changes. The pump may have dropped it in a mailbox, so it is taken back first, with no pass running
        // that could drop it again. One its orchestrator has by now was told, and what is new goes in the next.
        let again = Ok(Some(Duration::from_secs(1)));
        let card = if due.is_empty() { None } else {
            let Some(task) = self.card_of_news(&board, state, &due) else {
                tracing::warn!(%workspace, "the orchestrator's news has no card to go on");
                return Ok(next);
            };
            Some(task)
        };
        let pump = match waiting {
            Some(note) => {
                let Ok(pump) = self.wake_pump.try_lock() else { return again };
                if !self.take_back_message(note)? { return again; }
                Some(pump)
            }
            None => None,
        };
        let Some(task) = card else {
            store.put_news(workspace, waiting, None, |_| book)?;
            return Ok(next);
        };
        let tail = if due.iter().any(|n| n.owners_later) { OWNERS_LATER } else { "" };
        let body = news::told(&due, more, super::answer_wake::messages::LONGEST_TEXT, tail);
        let keys: Vec<String> = due.iter().map(|n| n.key.clone()).collect();
        let sent = store.put_news(workspace, waiting, Some(NewsMessage { task: task.id, body: &body, keys: &keys }), |note| {
            let note = note.expect("a message was queued");
            for key in &keys {
                book.seen.remove(key);
                book.told.insert(key.clone(), Told { note, gone: None });
            }
            // One that takes another's place wakes nobody again.
            if waiting.is_none() { book.sent.push(now); }
            book
        });
        drop(pump);
        match sent {
            Ok(Some(_)) => {
                self.announce_task_changed(&task, None, Actor::Runner);
                self.message_queued();
                Ok(next)
            }
            // The waiting one began to be typed since: what is new goes in the next.
            Ok(None) => again,
            Err(DomainError::Conflict { what: "typing_off" }) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The card a message about `due` is filed on: the first of its tickets with one, else any of the board's.
    fn card_of_news(&self, board: &str, state: &State, due: &[&News]) -> Option<Task> {
        let store = &self.service.store;
        due.iter().flat_map(|n| &n.items).chain(state.items.keys())
            .find_map(|item| store.get_task(store.workflow_item_task(board, item).ok().flatten()?).ok())
    }
}

#[cfg(test)]
#[path = "orchestrator_news_tests.rs"]
mod tests;
