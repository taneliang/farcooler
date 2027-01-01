//! An engine stop is the orchestrator's before it is the owner's (ov-2244). A re-scope, a retry, a failed landing:
//! the orchestrator settles those, so while the workspace has one running, a stop is not on Needs you, is not counted
//! and sends no notice until `OWNERS_AFTER_MS` after it began. Then it is the owner's, and says how long it has
//! waited. Nothing here judges whether anyone did anything about it. A question of the orchestrator's own is an item
//! like any other, at once.
//!
//! A gate a person must pass (Approve, a person's review) is the owner's at once, as are asks, sign-ins and an
//! agent's question. So is everything in a workspace with no orchestrator running.
//!
//! A run that took other tickets with it asks its stop on every one of their cards (ov-970). That is one stop: one
//! card shows it (the lead's, while it waits on it), and while one of the cards waits on a question of the
//! orchestrator's or a person's, that question is the run's one item.
//!
//! What was held back from the owner is recorded as owed (`Store::owe_stops`) until a notice tells them, so a restart
//! doesn't take it for old news.

use std::collections::HashSet;

use farcooler_core::DomainError;
use farcooler_store::TaskScope;
use farcooler_store::models::{Actor, Task, TaskNote, TaskStatus};
use farcooler_store::wait_line::{self, waiting_question};
use uuid::Uuid;

use super::{Inputs, Signal};
use crate::engine_stuck::Stuck;
use crate::service::Service;
use crate::watch::Watcher;

/// How long after it began a stop is the orchestrator's alone.
pub(crate) const OWNERS_AFTER_MS: i64 = 2 * 60 * 60 * 1000;

/// How long `ms` is, as a stop that reaches the owner says it. Never less than `OWNERS_AFTER_MS` there.
pub(crate) fn span(ms: i64) -> String {
    let hours = ms / (60 * 60 * 1000);
    if hours < 48 { format!("{hours} hours") } else { format!("{} days", hours / 24) }
}

/// What leads the words of a stop that has waited since `began_ms`.
fn waiting(began_ms: i64, now_ms: i64) -> String {
    format!("Waiting {}. ", span(now_ms.saturating_sub(began_ms)))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Hold {
    /// The orchestrator's: the owner hears nothing.
    Held,
    /// The owner's now, with what it says of its wait.
    Overdue(String),
    /// Said on another card of its run, so nothing of its own.
    Folded,
}

/// Whether `question` is an engine stop an orchestrator settles: one the engine asked that no person's gate is.
pub(crate) fn is_orchestrators(question: &TaskNote) -> bool {
    wait_line::stop_of(question).is_some()
        && !wait_line::offered(question).iter().any(|(_, o)| o == wait_line::APPROVE || o == wait_line::ACCEPT)
}

/// The cards of each run of `workspace` that took other tickets with it (ov-970), the lead's first.
pub(crate) fn shared_runs(svc: &Service, workspace: Uuid) -> Vec<Vec<Uuid>> {
    let name = workspace.to_string();
    let Ok(Some(state)) = svc.store.workflow_state_shared(&name) else { return Vec::new() };
    state.items.iter().filter(|(_, item)| !item.followers.is_empty()).map(|(lead, item)| {
        let following = item.followers.iter()
            .filter(|f| state.items.get(*f).is_some_and(|f| f.follows.as_ref() == Some(lead)));
        std::iter::once(lead).chain(following)
            .filter_map(|card| svc.store.workflow_item_task(&name, card).ok().flatten())
            .collect()
    }).collect()
}

/// The stop `task` waits on, over every card of its run: when it began, or `None` when this card says nothing of it
/// (another does, or one of them waits on a question of the orchestrator's or a person's). `None` outside when `task`
/// waits on no stop. `runs` is `shared_runs` of its workspace.
pub(crate) fn of_run(svc: &Service, runs: &[Vec<Uuid>], task: &Task) -> Option<Option<i64>> {
    let alone = [task.id];
    let cards = runs.iter().find(|r| r.contains(&task.id)).map_or(&alone[..], Vec::as_slice);
    let (mut first, mut mine, mut asked_of_owner, mut began) = (None, false, false, i64::MAX);
    for id in cards {
        let Ok(card) = svc.store.get_task(*id) else { continue };
        if card.status != TaskStatus::NeedsDecision {
            continue;
        }
        let asked = svc.store.questions_and_answers(*id).unwrap_or_default();
        match waiting_question(card.status_since, &asked).flatten() {
            Some(q) if is_orchestrators(q) => {
                // The first time this stop was asked: the engine asks it again over somebody else's question.
                let stop = wait_line::stop_of(q);
                began = asked.iter().filter(|n| wait_line::stop_of(n) == stop).map(|n| n.at).fold(began, i64::min);
                first.get_or_insert(*id);
                mine |= *id == task.id;
            }
            Some(q) if wait_line::stop_of(q).is_none() && (q.actor == Actor::Manager || q.actor.is_person()) => {
                asked_of_owner = true;
            }
            _ => {}
        }
    }
    mine.then(|| (!asked_of_owner && first == Some(task.id)).then_some(began))
}

/// What becomes of a stop that began at `began_ms`, or of one said elsewhere (`None`). `None` when it is the owner's
/// as any other item is.
pub(crate) fn hold(began_ms: Option<i64>, orchestrated: bool, now_ms: i64) -> Option<Hold> {
    let Some(began_ms) = began_ms else { return Some(Hold::Folded) };
    orchestrated.then(|| {
        if now_ms < began_ms.saturating_add(OWNERS_AFTER_MS) { Hold::Held } else { Hold::Overdue(waiting(began_ms, now_ms)) }
    })
}

/// Whether `workspace` has an orchestrator to take its stops: one running or starting, or one a tmux that isn't
/// answering says nothing about. Only a finding that it ended hands the stops to the owner.
pub(crate) fn orchestrated(svc: &Service, workspace: Uuid) -> bool {
    svc.live_orchestrator(workspace).ok().flatten().is_some_and(|o| !svc.has_ended(&o))
}

/// `hold` for the card `task`, as the store has it now.
pub(crate) fn of_task(svc: &Service, task: &Task, now_ms: i64) -> Option<Hold> {
    let began = of_run(svc, &shared_runs(svc, task.workspace_id), task)?;
    hold(began, orchestrated(svc, task.workspace_id), now_ms)
}

/// The Needs You id of `task`'s stop.
fn card_item(task: Uuid) -> String {
    format!("decision:{task}")
}

/// A stuck build's `signal`, as a held landing leaves it: nothing while it is the orchestrator's, then the owner's,
/// saying how long it has waited.
pub(super) fn landing_signal(mut signal: Signal, stuck: &Stuck, inputs: &Inputs, now_ms: i64) -> Option<Signal> {
    if inputs.landings.contains(&(stuck.workspace.clone(), stuck.item.clone())) {
        match hold(Some(stuck.since_ms), true, now_ms) {
            Some(Hold::Overdue(waited)) => signal.question = format!("{waited}{}", signal.question),
            _ => return None,
        }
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
            isn't told until it has waited two hours, when it goes to them. If only they can decide, ask them now, in plain \
            words, with `task ask {key} --body \"…\" --decider owner --option \"…\"`.");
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

    /// Whether `what` is yet to be told to an orchestrator, and record that it now has been.
    pub(crate) fn first_telling(&self, what: &str) -> bool {
        self.service.store.tell_orchestrator_once(what).unwrap_or_else(|error| {
            tracing::warn!(%error, "couldn't record what the orchestrator was told");
            false
        })
    }

    /// Tell the orchestrator of each stopped landing it takes, on one of the landing's cards, once.
    pub(crate) fn tell_orchestrator_of_landings(&self) {
        let now = crate::watch::now_millis();
        for (stuck, cards) in crate::engine_stuck::stopped_landings(&self.service.store) {
            let Ok(workspace) = Uuid::parse_str(&stuck.workspace) else { continue };
            if !orchestrated(&self.service, workspace) || hold(Some(stuck.since_ms), true, now) != Some(Hold::Held) {
                continue;
            }
            self.owe(&[format!("engine-stuck-{}-{}", stuck.workspace, stuck.item)]);
            let Some(task) = cards.first().and_then(|id| self.service.store.get_task(*id).ok()) else { continue };
            let item = &stuck.item;
            if !self.first_telling(&format!("{workspace}:{item}:{}", stuck.since_ms)) { continue; }
            let body = format!("The landing {item} stopped, and it is yours to settle: {} The owner isn't told until it \
                has waited two hours, when it goes to them. If only they can decide, ask them now: `task create` a card \
                for it, then `task ask <its key> --body \"…\" --decider owner --option \"…\"`.", stuck.question);
            self.notify_orchestrator(&task, &body);
        }
    }

    /// Nothing moves when a held stop's two hours run out or its orchestrator ends, so this looks, and says the list
    /// moved when which stops are the owner's has changed. Red main is looked at again for the same reason.
    pub(crate) fn release_held_stops(&self, now_ms: i64) {
        let store = &self.service.store;
        // The stops that are still there, those of them held back now, and those that are the owner's.
        let (mut there, mut held, mut owners) = (HashSet::new(), Vec::new(), HashSet::new());
        let mut sort = |item: String, hold: Option<Hold>| {
            there.insert(item.clone());
            match hold {
                Some(Hold::Held) => held.push(item),
                _ => { owners.insert(item); }
            }
        };
        // A failed read says nothing is over, so it forgets nothing.
        let Ok(workspaces) = store.list_workspaces(None) else { return };
        for workspace in workspaces {
            let Ok(waiting) = store.list_tasks(TaskScope::Workspace(workspace.id), Some(TaskStatus::NeedsDecision)) else { return };
            if waiting.is_empty() { continue; }
            let orchestrated = orchestrated(&self.service, workspace.id);
            let runs = shared_runs(&self.service, workspace.id);
            for task in waiting {
                let Some(Some(began)) = of_run(&self.service, &runs, &task) else { continue };
                sort(card_item(task.id), hold(Some(began), orchestrated, now_ms));
            }
        }
        for (stuck, _) in crate::engine_stuck::stopped_landings(store) {
            let orchestrated = Uuid::parse_str(&stuck.workspace).is_ok_and(|w| orchestrated(&self.service, w));
            sort(format!("engine-stuck-{}-{}", stuck.workspace, stuck.item), hold(Some(stuck.since_ms), orchestrated, now_ms));
        }
        self.owe(&held);
        let over: Vec<String> = store.owed_stops().unwrap_or_default().into_iter().filter(|i| !there.contains(i)).collect();
        if !over.is_empty() && let Err(error) = store.paid_stops(&over) {
            tracing::warn!(%error, "couldn't forget the stops that are over");
        }
        // Either way: one that went back to the orchestrator takes its count, badge and notice with it.
        let moved = {
            let mut shown = self.owners_stops.lock().unwrap_or_else(|e| e.into_inner());
            let moved = *shown != owners;
            *shown = owners;
            moved
        };
        if moved { self.announce_needs_you(); }
        self.web_main();
    }
}
