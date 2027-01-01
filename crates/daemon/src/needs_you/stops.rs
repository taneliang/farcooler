//! An engine stop is the orchestrator's before it is the owner's (ov-2244). A re-scope, a retry, a failed landing:
//! the orchestrator settles those, so while the workspace has one running, the stop is not on Needs you, is not
//! counted and sends no notice. It reaches the owner when the orchestrator passes it on, by asking its own question
//! on the card (which is then the card's question, not the stop), or after `ACT_WITHIN_MS` with nobody acting,
//! and then says so.
//!
//! A gate a person must pass (Approve, a person's review) is the owner's at once, as are asks, sign-ins and an
//! agent's question. So is everything in a workspace with no orchestrator running.
//!
//! A red main and a stopped landing have no card to ask on: the orchestrator passes one on by asking on a card of
//! its own that names it (`acted_without_card`).
//!
//! What was held back from the owner is recorded as owed (`Store::owe_stops`) until a notice tells them, so a restart
//! doesn't take it for old news.

use std::collections::HashSet;

use farcooler_core::DomainError;
use farcooler_protocol::v1::NeedsYouKind;
use farcooler_store::TaskScope;
use farcooler_store::models::{Actor, NoteKind, Task, TaskNote, TaskStatus};
use farcooler_store::wait_line::{self, waiting_question};
use uuid::Uuid;

use super::{Inputs, Signal};
use crate::engine_stuck::Stuck;
use crate::service::Service;
use crate::watch::Watcher;

/// How long the orchestrator has to act on a stop before the owner is told.
pub(crate) const ACT_WITHIN_MS: i64 = 60 * 60 * 1000;

/// What a stop says once it reaches the owner because nobody acted.
pub(crate) const NOBODY_ACTED: &str = "No one has acted on this for an hour. ";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Hold {
    /// The orchestrator's: the owner hears nothing.
    Held,
    /// Nobody acted in time: the owner's since then.
    Overdue { since_ms: i64 },
}

/// Whether `question` is an engine stop an orchestrator settles: one the engine asked that no person's gate is.
pub(crate) fn is_orchestrators(question: &TaskNote) -> bool {
    wait_line::stop_of(question).is_some()
        && !wait_line::offered(question).iter().any(|(_, o)| o == wait_line::APPROVE || o == wait_line::ACCEPT)
}

/// When somebody last acted on the stop `question` asks: when it was asked, or the orchestrator's or a person's
/// latest note on the card since.
pub(crate) fn acted_at(question: &TaskNote, notes: &[TaskNote]) -> i64 {
    notes.iter()
        .filter(|n| n.id != question.id && (n.actor == Actor::Manager || n.actor.is_person()))
        .map(|n| n.at)
        .fold(question.at, i64::max)
}

/// What becomes of a card's `question`, or `None` when it is the owner's as any other.
pub(crate) fn hold(question: &TaskNote, acted_ms: i64, orchestrated: bool, now_ms: i64) -> Option<Hold> {
    if !orchestrated || !is_orchestrators(question) {
        return None;
    }
    let since_ms = acted_ms.saturating_add(ACT_WITHIN_MS);
    Some(if now_ms < since_ms { Hold::Held } else { Hold::Overdue { since_ms } })
}

/// Whether `workspace` has an orchestrator to take its stops: one running or starting, or one a tmux that isn't
/// answering says nothing about. Only a finding that it ended hands the stops to the owner.
pub(crate) fn orchestrated(svc: &Service, workspace: Uuid) -> bool {
    svc.live_orchestrator(workspace).ok().flatten().is_some_and(|o| !svc.has_ended(&o))
}

/// `hold` for the card `task`, as the store has it now.
pub(crate) fn of_task(svc: &Service, task: &Task, now_ms: i64) -> Option<Hold> {
    let asked = svc.store.questions_and_answers(task.id).ok()?;
    let question = waiting_question(task.status_since, &asked).flatten()?;
    let notes = svc.store.notes_for(task.id, None).ok()?;
    hold(question, acted_at(question, &notes), orchestrated(svc, task.workspace_id), now_ms)
}

/// The Needs You id of `task`'s stop.
fn card_item(task: Uuid) -> String {
    format!("decision:{task}")
}

/// When somebody last acted on a stop that has no card, named `name` and made at `since_ms`: a note by the
/// orchestrator or a person on one of `cards`, or on a card the orchestrator asked about it. `None` while such a
/// question is still open, which is then what the owner has of it.
pub(crate) fn acted_without_card(svc: &Service, workspace: &str, name: &str, since_ms: i64, cards: &[Uuid]) -> Option<i64> {
    let workspace = Uuid::parse_str(workspace).ok()?;
    let asked = svc.store.orchestrator_asks_naming(workspace, since_ms, name).unwrap_or_default();
    for id in &asked {
        let Ok(task) = svc.store.get_task(*id) else { continue };
        let open = task.status == TaskStatus::NeedsDecision
            && svc.store.questions_and_answers(*id).is_ok_and(|n| waiting_question(task.status_since, &n).flatten().is_some());
        if open {
            return None;
        }
    }
    // What the engine writes on a card (made, moved) is nobody acting.
    let acted = asked.iter().chain(cards)
        .flat_map(|id| svc.store.notes_for(*id, None).unwrap_or_default())
        .filter(|n| !matches!(n.kind, NoteKind::Created | NoteKind::StatusChange))
        .filter(|n| n.actor == Actor::Manager || n.actor.is_person())
        .map(|n| n.at)
        .fold(since_ms, i64::max);
    Some(acted)
}

/// A stuck build's `signal`, as a held landing leaves it: nothing while it is the orchestrator's or asked about, and
/// the owner's since the hour ran out, saying so.
pub(super) fn landing_signal(mut signal: Signal, stuck: &Stuck, inputs: &Inputs, now_ms: i64) -> Option<Signal> {
    let key = (stuck.workspace.clone(), stuck.item.clone());
    if signal.kind == NeedsYouKind::Blocked && let Some(acted) = inputs.landings.get(&key) {
        let due = (*acted)?.saturating_add(ACT_WITHIN_MS);
        if now_ms < due {
            return None;
        }
        signal.since_ms = due;
        signal.question = format!("{NOBODY_ACTED}{}", signal.question);
    }
    Some(signal)
}

impl Watcher {
    /// A stop that is the orchestrator's goes to it, since the owner isn't told (ov-2244).
    pub(crate) fn tell_orchestrator_of_stop(&self, task: &Task) {
        if of_task(&self.service, task, crate::watch::now_millis()) != Some(Hold::Held) { return; }
        self.owe(&[card_item(task.id)]);
        let key = &task.key;
        let body = format!("{key}'s run stopped, and it is yours to settle: the card says why and what it offers. The owner \
            isn't told. If only they can decide, ask them in plain words with `task ask {key} --body \"…\" --decider owner \
            --option \"…\"`; with nobody acting on it for an hour, it goes to them.");
        self.notify_orchestrator(task, &body);
    }

    /// Put `body` to `task`'s orchestrator as the runner.
    pub(crate) fn notify_orchestrator(&self, task: &Task, body: &str) {
        let extra = serde_json::json!({ "message": { "to": "the orchestrator" } });
        match self.service.store.send_runner_notice(task.id, body, extra) {
            Ok(_) => {
                self.announce_task_changed(task, None, Actor::Runner);
                self.message_queued();
            }
            Err(DomainError::Conflict { what: "typing_off" }) => {}
            Err(error) => tracing::warn!(%error, "couldn't tell the orchestrator about a stop"),
        }
    }

    fn owe(&self, items: &[String]) {
        if let Err(error) = self.service.store.owe_stops(items) {
            tracing::warn!(%error, "couldn't record a stop held from the owner");
        }
    }

    /// Tell the orchestrator of each stopped landing it takes, on one of the landing's cards, once.
    pub(crate) fn tell_orchestrator_of_landings(&self) {
        let now = crate::watch::now_millis();
        for (stuck, cards) in crate::engine_stuck::uncertain_landings(&self.service.store) {
            let Ok(workspace) = Uuid::parse_str(&stuck.workspace) else { continue };
            if !orchestrated(&self.service, workspace) { continue; }
            let acted = acted_without_card(&self.service, &stuck.workspace, &stuck.item, stuck.since_ms, &cards);
            if acted.is_some_and(|a| now >= a.saturating_add(ACT_WITHIN_MS)) { continue; }
            self.owe(&[format!("engine-stuck-{}-{}", stuck.workspace, stuck.item)]);
            let told = format!("{}:{}:{}", stuck.workspace, stuck.item, stuck.since_ms);
            if !self.told_landings.lock().unwrap_or_else(|e| e.into_inner()).insert(told) { continue; }
            let Some(task) = cards.first().and_then(|id| self.service.store.get_task(*id).ok()) else { continue };
            let item = &stuck.item;
            let body = format!("The landing {item} stopped, and it is yours to settle: {} The owner isn't told. If only \
                they can decide, `task create` a card for it, then `task ask <its key> --body \"… {item} …\" --decider owner \
                --option \"…\"`, naming {item} in it. With nobody acting on it for an hour, it goes to them.", stuck.question);
            self.notify_orchestrator(&task, &body);
        }
    }

    /// Nothing moves when a held stop's hour runs out or its orchestrator ends, so this looks, and says the list
    /// moved when a stop has newly become the owner's. Red main is looked at again for the same reason.
    pub(crate) fn release_held_stops(&self, now_ms: i64) {
        let store = &self.service.store;
        // The stops that are still there, those of them held back now, and those that are the owner's.
        let (mut there, mut held, mut owners) = (HashSet::new(), Vec::new(), HashSet::new());
        for workspace in store.list_workspaces(None).unwrap_or_default() {
            let waiting = store.list_tasks(TaskScope::Workspace(workspace.id), Some(TaskStatus::NeedsDecision)).unwrap_or_default();
            if waiting.is_empty() { continue; }
            let orchestrated = orchestrated(&self.service, workspace.id);
            for task in waiting {
                let Ok(asked) = store.questions_and_answers(task.id) else { continue };
                let Some(question) = waiting_question(task.status_since, &asked).flatten().filter(|q| is_orchestrators(q)) else { continue };
                let acted = acted_at(question, &store.notes_for(task.id, None).unwrap_or_default());
                let item = card_item(task.id);
                there.insert(item.clone());
                match hold(question, acted, orchestrated, now_ms) {
                    Some(Hold::Held) => held.push(item),
                    _ => { owners.insert(item); }
                }
            }
        }
        for (stuck, cards) in crate::engine_stuck::uncertain_landings(store) {
            let item = format!("engine-stuck-{}-{}", stuck.workspace, stuck.item);
            there.insert(item.clone());
            let orchestrated = Uuid::parse_str(&stuck.workspace).is_ok_and(|w| orchestrated(&self.service, w));
            if !orchestrated {
                owners.insert(item);
                continue;
            }
            match acted_without_card(&self.service, &stuck.workspace, &stuck.item, stuck.since_ms, &cards) {
                Some(acted) if now_ms >= acted.saturating_add(ACT_WITHIN_MS) => { owners.insert(item); }
                Some(_) => held.push(item),
                None => {}
            }
        }
        self.owe(&held);
        let over: Vec<String> = store.owed_stops().unwrap_or_default().into_iter().filter(|i| !there.contains(i)).collect();
        if !over.is_empty() && let Err(error) = store.paid_stops(&over) {
            tracing::warn!(%error, "couldn't forget the stops that are over");
        }
        let newly = {
            let mut shown = self.owners_stops.lock().unwrap_or_else(|e| e.into_inner());
            let newly = owners.iter().any(|item| !shown.contains(item));
            *shown = owners;
            newly
        };
        if newly { self.announce_needs_you(); }
        self.web_main();
    }
}
