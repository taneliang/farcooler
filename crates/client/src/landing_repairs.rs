//! The rare repairs in a Landings row's ⋯ menu, and Retry on a failed one (ov-1759).
//!
//! The repairs are the engine's own actions (`engine_page`): cancel or close the landing, settle a push whose outcome was
//! lost, and resolve a step one of its tickets left behind. They are read when the menu opens, from the runner's
//! bounded `workflow.get`, and never on a timer. A failed landing the engine no longer holds an action for is closed as
//! a record (`landing.close`, ov-1891), which takes the person's reason.
//!
//! **Retry** is the landing's failed tickets, each run again from the step it failed at: the engine never runs a failed
//! group itself again, it hands its tickets back, and those that pass join another landing. A ticket it already sent
//! back to be rebuilt needs no retry, and the answer says so.
//!
//! As in `engine_page`, nothing here decides who may act: the runner does, for every command.
use farcooler_protocol::workflow_commands::Action;
use farcooler_workflow::{Item, MAX_RETRIES, Phase, State, group_landing_id};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::engine_page::{self as page, Kind, Offer, Outcome, Selection};
use crate::glacier_landings::named;
use crate::session::SessionError;
use crate::workflow_presentation::Style;

/// One of the menu's actions: an engine one on `item`, or with no item, closing the record.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repair {
    pub item: Option<String>,
    pub kind: Option<Kind>,
    pub label: String,
    pub confirm: String,
    pub destructive: bool,
    pub reason_label: Option<String>,
    pub guard: String,
}

/// A press: a [`Repair`] sent back, with the person's reason when it asks for one.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Press {
    pub item: Option<String>,
    pub kind: Option<Kind>,
    pub guard: String,
    #[serde(default)]
    pub reason: Option<String>,
}

impl Press {
    /// The engine action it names, or None for closing the record.
    pub fn selection(self) -> Result<Selection, Option<String>> {
        match (self.item, self.kind) {
            (Some(item), Some(kind)) => Ok(Selection { item, kind, guard: self.guard, reason: self.reason }),
            _ => Err(self.reason),
        }
    }
}

/// The group that `landing` draws, in the engine's state.
fn group_of(state: &State, workspace: Uuid, landing: Uuid) -> Option<(&String, &Item)> {
    let (workspace, landing) = (workspace.to_string(), landing.to_string());
    state.items.iter().find(|(id, item)| item.group_of.is_some() && group_landing_id(&workspace, id) == landing)
}

/// The tickets a group holds, or held before it ended.
fn tickets(group: &Item) -> impl Iterator<Item = &String> { group.members.iter().map(|m| &m.item).chain(&group.handed) }

fn repair(item: &str, label: String, offer: Offer) -> Repair {
    Repair { item: Some(item.into()), kind: Some(offer.kind), label, confirm: offer.confirm, destructive: offer.destructive,
        reason_label: offer.reason_label, guard: offer.guard }
}

/// What can be done about `landing` now, the destructive last. `record` is whether closing its record is open to this
/// caller: it reads as failed, and the runner takes `landing.close`.
pub fn repairs(workspace: Uuid, raw: &serde_json::Value, landing: Uuid, record: bool) -> Result<Vec<Repair>, SessionError> {
    let (state, auth) = page::decode(workspace, raw)?;
    let mut out = Vec::new();
    if let Some((id, group)) = group_of(&state, workspace, landing) {
        for ticket in tickets(group) {
            let Some(item) = state.items.get(ticket) else { continue };
            out.extend(page::offers(&state, ticket, item, &auth).into_iter()
                .filter(|o| matches!(o.kind, Kind::Resolve | Kind::ResolveCancellation))
                .map(|o| { let label = format!("{} · {ticket}", o.label); repair(ticket, label, o) }));
        }
        out.extend(page::offers(&state, id, group, &auth).into_iter().map(|o| repair(id, o.label.clone(), o)));
    }
    if record && auth.controller && !out.iter().any(|r| r.kind == Some(Kind::Cancel)) {
        out.push(Repair { item: None, kind: None, label: Style::Web.label("close landing"),
            confirm: "Closes the failed landing’s record. Its history stays, and its commits and tickets aren’t touched.".into(),
            destructive: true, reason_label: Some(Style::Web.label("why it is over")), guard: String::new() });
    }
    out.sort_by_key(|r| r.destructive);
    Ok(out)
}

/// What Retry has to send.
#[derive(Debug, PartialEq, Eq)]
pub enum Retry { Send(Vec<(String, Action)>), Nothing(&'static str) }

const MOVING: &str = "Its tickets are already moving again, so there was nothing to retry.";
const UNKNOWN: &str = "Nobody knows yet whether this landing pushed. Settle it from its ⋯ menu first.";
const SPENT: &str = "Its failed tickets have no retries left. Open the ticket to send it back or close it.";
const GONE: &str = "This landing changed since you looked, so nothing was done.";

/// The commands for `landing`'s failed tickets, from a read made now. Each moves the board's revision, so the caller
/// sends the first and reads again; `done` are the ones already sent.
pub fn retry(workspace: Uuid, raw: &serde_json::Value, landing: Uuid, done: &[String]) -> Result<Retry, SessionError> {
    let (state, auth) = page::decode(workspace, raw)?;
    let Some((_, group)) = group_of(&state, workspace, landing) else { return Ok(Retry::Nothing(GONE)) };
    if group.phase == Phase::Uncertain { return Ok(Retry::Nothing(UNKNOWN)); }
    let failed: Vec<_> = tickets(group).filter(|t| !done.contains(t))
        .filter_map(|t| Some((t, state.items.get(t)?))).filter(|(_, i)| i.phase == Phase::Failed).collect();
    if failed.is_empty() { return Ok(Retry::Nothing(MOVING)); }
    let open: Vec<_> = failed.into_iter().filter(|(_, i)| i.retries < MAX_RETRIES || i.retry_is_free()).collect();
    if open.is_empty() { return Ok(Retry::Nothing(SPENT)); }
    let mutation = page::mutation(&state, &auth)?;
    Ok(Retry::Send(open.into_iter().map(|(id, item)| (id.clone(), Action::Retry {
        mutation: mutation.clone(), item: id.clone(), run: item.run.clone(), pin: item.pin.clone(),
    })).collect()))
}

/// What came of a Retry: the tickets the engine took, and the first refusal.
pub fn retried(done: &[String], refused: Option<Outcome>) -> Outcome {
    let keys: Vec<&str> = done.iter().map(String::as_str).collect();
    match (keys.as_slice(), refused) {
        ([], Some(refused)) => refused,
        (keys, None) => Outcome::done(&format!("Retried {}. What passes joins another landing.", named(keys))),
        (keys, Some(refused)) => Outcome::no(&format!("Retried {}, but not the rest. {}", named(keys), refused.message), refused.detail),
    }
}

#[cfg(test)]
mod tests;
