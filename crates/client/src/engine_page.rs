//! A person's actions on the engine's runs (ov-1486): what each row's state leaves open, and the only commands a
//! client can send for it. A landing's are in its ⋯ menu (`landing_repairs`); a ticket's stuck step is resolved on its
//! own run in Workflow Runs ([`run_repairs`], ov-1760), since the ticket may be in no landing.
//!
//! **Nothing here decides who may act.** The runner does, for every command (`engine_caller` and
//! `Admission::permits`). What this offers only keeps a button off a row where the runner would refuse it for the
//! run's own state.
//!
//! A renderer forwards a press and shows an [`Outcome`]. The command is made here, from a read made at the time of
//! the press, and only if the row is still the one the person saw (`guard`).
use farcooler_protocol::workflow_commands::{Action, Mutation};
use farcooler_workflow::{Item, Phase, StageKind, State, digest};
use serde::{Deserialize, Serialize};
use typeshare::typeshare;
use uuid::Uuid;

use crate::session::SessionError;
use crate::session::workflow::WorkflowContext;
use crate::workflow_presentation::{Capabilities, Style, cancellable};

const STYLE: Style = Style::Web;

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename = "RepairKind", rename_all = "snake_case")]
pub enum Kind {
    /// Cancel a run, or close a failed one.
    Cancel,
    /// Have the runner look at an uncertain build or worktree step, and end it if nothing is there.
    Resolve,
    /// The owner's word that a cancellation whose receipt was lost is over.
    ResolveCancellation,
    /// The owner's word that a push whose outcome was lost landed.
    SettleLanded,
    /// The owner's word that it didn't.
    SettleNotLanded,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename = "RepairOffer", rename_all = "camelCase")]
pub struct Offer {
    pub kind: Kind,
    pub label: String,
    /// What pressing it does, shown before the person confirms.
    pub confirm: String,
    pub destructive: bool,
    /// Set when the action records the person's own words.
    pub reason_label: Option<String>,
    /// Opaque. Names the row as it stood when it was shown.
    pub guard: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub item: String,
    pub kind: Kind,
    pub guard: String,
    #[serde(default)]
    pub reason: Option<String>,
}

/// What came of a press, in sentences.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Outcome {
    pub ok: bool,
    pub message: String,
    /// The runner's own words, shown apart from ours.
    pub detail: Option<String>,
}

impl Outcome {
    pub(crate) fn done(message: &str) -> Self { Self { ok: true, message: message.into(), detail: None } }
    pub(crate) fn no(message: &str, detail: Option<String>) -> Self { Self { ok: false, message: message.into(), detail } }
}

pub(crate) const CHANGED: &str = "This changed since you looked, so nothing was done. Check it and try again.";

fn invalid(message: &str) -> SessionError { SessionError::Protocol(message.into()) }

pub(crate) fn decode(workspace: Uuid, raw: &serde_json::Value) -> Result<(State, Capabilities), SessionError> {
    let context: WorkflowContext = serde_json::from_value(raw["context"].clone()).map_err(|_| invalid("Invalid workflow context"))?;
    let auth = context.capabilities;
    if !auth.inspect || auth.workspace != workspace.to_string() { return Err(invalid("Engine inspection is unavailable")); }
    let state: State = if raw["state"].is_null() { State::empty(workspace.to_string(), auth.epoch) }
        else { serde_json::from_value(raw["state"].clone()).map_err(|_| invalid("Invalid workflow state"))? };
    if state.workspace != auth.workspace || state.epoch != auth.epoch { return Err(invalid("wrong workflow workspace")); }
    Ok((state, auth))
}

/// What the row's own state leaves open. The runner refuses each of these again for itself, and for the caller.
fn offered(item: &Item, auth: &Capabilities) -> Vec<Kind> {
    if item.definition.is_ticket() || item.follows.is_some() { return Vec::new(); }
    let owner = auth.decision_principal.as_deref() == Some("owner");
    let step = item.definition.stages.get(item.stage).map(|s| &s.kind);
    let observed = item.execution.as_ref().map(|e| &e.phase);
    let uncertain = item.phase == Phase::Uncertain;
    let mut kinds = Vec::new();
    if auth.controller && item.pending.is_some() && item.members.is_empty()
        && matches!(step, Some(StageKind::Provision | StageKind::Build))
        // A build can be resolved while the engine still has it running, when what it observes is uncertain.
        && (uncertain || item.phase == Phase::Running && matches!(step, Some(StageKind::Build)) && observed == Some(&Phase::Uncertain))
    { kinds.push(Kind::Resolve); }
    if owner && uncertain && item.stopping.is_some() && item.pending.is_some() && item.run.starts_with("cancel:")
        && item.members.is_empty()
        && matches!(step, Some(StageKind::Provision | StageKind::Build | StageKind::Check | StageKind::Run | StageKind::Review(_)))
    { kinds.push(Kind::ResolveCancellation); }
    if owner && uncertain && item.pending.is_some() && matches!(step, Some(StageKind::Push)) {
        kinds.extend([Kind::SettleLanded, Kind::SettleNotLanded]);
    }
    if auth.controller && cancellable(item) { kinds.push(Kind::Cancel); }
    kinds
}

/// A busy board moves its revision constantly, so a press is held to its own row, not to the whole board.
fn guard(state: &State, id: &str, item: &Item, auth: &Capabilities) -> String {
    digest(&("engine-page/v1", &auth.workspace, state.epoch, id, &item.run, &item.pin, &item.phase, item.stage,
        &item.pending, &auth.decision_principal))
}

fn offer(kind: Kind, item: &Item, guard: String) -> Offer {
    let landing = item.group_of.is_some();
    let (label, confirm) = match kind {
        Kind::Cancel if item.phase == Phase::Failed => (if landing { "close landing" } else { "close run" },
            "Closes the failed run. Its history stays on the ticket."),
        Kind::Cancel if landing => ("cancel landing", "Stops this landing. Its tickets go back to wait for another one."),
        Kind::Cancel => ("cancel run", "Stops the run and its agent. This can’t be undone."),
        Kind::Resolve => ("resolve step",
            "The runner looks for anything this step left behind. It ends the step only if the step is safely over, and otherwise says what is in the way."),
        Kind::ResolveCancellation => ("resolve cancellation",
            "Ends a cancellation whose receipt was lost. First check that the step’s processes have ended and what it changed outside the runner."),
        Kind::SettleLanded => ("settle as landed",
            "The runner reads the target branch first, and refuses if the commit isn’t there. It pushes nothing."),
        Kind::SettleNotLanded => ("settle as not landed",
            "The runner reads the target branch first, and refuses if the commit is there. The landing then starts over."),
    };
    Offer { kind, label: STYLE.label(label), confirm: confirm.into(),
        destructive: matches!(kind, Kind::Cancel | Kind::ResolveCancellation),
        reason_label: (kind == Kind::ResolveCancellation).then(|| STYLE.label("what you checked")), guard }
}

/// What `item`'s own state leaves open, as offers.
pub(crate) fn offers(state: &State, id: &str, item: &Item, auth: &Capabilities) -> Vec<Offer> {
    if matches!(item.phase, Phase::Done | Phase::Cancelled) { return Vec::new(); }
    let guard = guard(state, id, item, auth);
    offered(item, auth).into_iter().map(|kind| offer(kind, item, guard.clone())).collect()
}

/// What a ticket's own run offers for a step whose receipt was lost. Its Cancel is the card's own action, and a landing
/// group's repairs are in the Landings page's menu.
pub(crate) fn run_repairs(state: &State, id: &str, item: &Item, auth: &Capabilities) -> Vec<Offer> {
    if item.group_of.is_some() { return Vec::new(); }
    offers(state, id, item, auth).into_iter().filter(|o| matches!(o.kind, Kind::Resolve | Kind::ResolveCancellation)).collect()
}

/// The next command's identity, against the board as `state` has it.
pub(crate) fn mutation(state: &State, auth: &Capabilities) -> Result<Mutation, SessionError> {
    let principal = auth.decision_principal.as_ref().ok_or_else(|| invalid("missing workflow caller source"))?;
    let sequence = state.source_sequences.get(&format!("wire:{principal}")).copied().unwrap_or(0)
        .checked_add(1).ok_or_else(|| invalid("workflow source sequence exhausted"))?;
    Ok(Mutation { id: Uuid::now_v7().to_string(), revision: state.revision, epoch: state.epoch, sequence })
}

/// The command a press means, from a read made now. `None` when the row is no longer what the person saw.
pub fn command(workspace: Uuid, raw: &serde_json::Value, selection: &Selection) -> Result<Option<Action>, SessionError> {
    let (state, auth) = decode(workspace, raw)?;
    let Some(item) = state.items.get(&selection.item) else { return Ok(None) };
    if selection.guard != guard(&state, &selection.item, item, &auth) || !offered(item, &auth).contains(&selection.kind) {
        return Ok(None);
    }
    let mutation = mutation(&state, &auth)?;
    let (item_id, run, pin) = (selection.item.clone(), item.run.clone(), item.pin.clone());
    Ok(Some(match selection.kind {
        Kind::Cancel => Action::Cancel { mutation, item: item_id, run, pin },
        Kind::Resolve => Action::Resolve { mutation, item: item_id, run, pin },
        Kind::ResolveCancellation => Action::ResolveCancellation { mutation, item: item_id, run, pin,
            reason: selection.reason.clone().unwrap_or_default() },
        Kind::SettleLanded => Action::Settle { mutation, item: item_id, run, pin, landed: true },
        Kind::SettleNotLanded => Action::Settle { mutation, item: item_id, run, pin, landed: false },
    }))
}

/// Why `selection` can't be sent as it is, before anything is read: a reason is the person's to give.
pub fn missing_reason(selection: &Selection) -> Option<Outcome> {
    (selection.kind == Kind::ResolveCancellation
        && !selection.reason.as_deref().is_some_and(farcooler_workflow::valid_rework_reason))
        .then(|| Outcome::no("Say what you checked, in at most 4096 bytes.", None))
}

/// The engine's receipt, as a person reads it. `Err` is the runner's word for why it did nothing.
pub fn receipt_outcome(kind: Kind, reply: &serde_json::Value) -> Outcome {
    let Some(result) = reply.pointer("/receipt/result") else {
        return Outcome::no("The runner’s answer couldn’t be read. Check the refreshed view.", None);
    };
    if result.get("Ok").is_some() {
        return Outcome::done(match kind {
            Kind::Cancel => "Cancellation accepted.",
            Kind::Resolve => "The step was resolved.",
            Kind::ResolveCancellation => "The cancellation was resolved.",
            Kind::SettleLanded | Kind::SettleNotLanded => "Settled. The engine carries on from here.",
        });
    }
    match result.get("Err").and_then(|e| e.as_str()) {
        Some("Stale") => Outcome::no(CHANGED, None),
        Some("Unauthorized") => Outcome::no("The runner didn’t allow this action. Nothing was done.", None),
        Some("Phase") => Outcome::no("The runner can’t do this at the run’s current step. Nothing was done.", None),
        other => Outcome::no("The runner didn’t do it.", Some(other.map_or_else(|| result["Err"].to_string(), str::to_owned))),
    }
}

#[cfg(test)]
mod tests;
