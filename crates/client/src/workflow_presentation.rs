//! Finite workflow semantics shared by every renderer. No I/O or execution authority.
//! Hosts must supply capabilities from an authenticated session, never from page/user JSON.
use farcooler_workflow::{digest, Command, Evidence, Phase, Progression, Reviewer, StageKind, State};
use serde::{Deserialize, Serialize};
use typeshare::typeshare;

pub const SCHEMA: u32 = 2;

mod display;
mod page;
pub use page::{DetailRow, RunPage, StepRow};
use farcooler_workflow::MAX_RETRIES;
mod style;
pub use style::Style;
// The plan's run note words itself from the same labels (ov-1040).
pub(crate) fn phase_label(phase: &Phase, style: Style) -> String { display::phase_label(phase, style) }
pub(crate) fn stage_label(kind: &StageKind) -> &'static str { display::stage_label(kind) }
pub(crate) fn gate_card(kind: GateKind, principal: &str, style: Style) -> GateCard { display::gate_card(kind, principal, style) }

/// This is an explicit trusted input, not a credential or a transport grant.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Capabilities {
    pub workspace: String,
    pub epoch: u64,
    pub inspect: bool,
    pub controller: bool,
    pub decision_principal: Option<String>,
}
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Reason {
    Automatic, ApprovalRequired, ReviewRequired, DependenciesOrResource,
    EffectUncertain, Reworking, EvidenceInvalidated, Completed, Failed, Cancelling, Cancelled,
    /// The runner stopped the run on changes in its worktree, and says which (ov-979).
    WorktreeChanged,
    Held,
}
pub(crate) const HELD_NOTE: &str = "Resume the ticket to continue from this step.";

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ActionKind { InspectLatestEvidence, InspectUncertainty, Approve, AcceptReview, RequestRework, RejectReview, Cancel, Retry }
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ActionWeight { Primary, Secondary, Destructive }
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub weight: ActionWeight,
    pub kind: ActionKind,
    pub label: String,
    /// Binds the entire snapshot and capability context; not a secret or an authorization token.
    pub guard: String,
}
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageCard {
    pub id: String,
    pub label: String,
    pub progression_label: String,
    #[typeshare(skip)]
    pub kind: StageKind,
    #[typeshare(skip)]
    pub progression: Progression,
}
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum GateKind { Approval, Review }
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateCard {
    pub kind: GateKind,
    pub principal: String,
    pub label: String,
    pub text: String,
}
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReasonCard { pub kind: Reason, pub label: String, pub text: String }
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionForm {
    pub action: ActionKind,
    pub label: String,
    pub help: String,
    pub submit_label: String,
    #[typeshare(serialized_as = "I54")]
    pub max_bytes: usize,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InputError { pub code: String, pub text: String }
/// Validation is shared with every port; renderers forward text without policy.
pub fn validate_input(kind: &ActionKind, reason: Option<&str>) -> Result<(), InputError> {
    let text = if *kind == ActionKind::RequestRework {
        if reason.is_some_and(farcooler_workflow::valid_rework_reason) { return Ok(()); }
        "Enter a nonblank rework reason of at most 4096 UTF-8 bytes, without control characters except tabs and line breaks."
    } else {
        if reason.is_none() { return Ok(()); }
        "This action does not accept a rework reason."
    };
    Err(InputError { code: "workflow_reason".into(), text: text.into() })
}
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunCard {
    pub label: String,
    pub phase_label: String,
    pub item: String,
    pub run: String,
    pub definition_pin: String,
    pub policy_pin: String,
    pub phase: Phase,
    pub stages: Vec<StageCard>,
    /// None after the last stage. The definition's approval policies remain visible.
    pub stage: Option<StageCard>,
    pub gate: Option<GateCard>,
    pub candidate: Option<String>,
    pub latest_evidence: Option<Evidence>,
    pub pending_effect: Option<String>,
    pub iteration: u8,
    pub reworks_remaining: u8,
    pub attempt: u8,
    #[typeshare(serialized_as = "I54")]
    pub fence: u64,
    pub reasons: Vec<ReasonCard>,
    /// What the run's page shows by default; the fields above stay for the actions and the stops.
    pub page: RunPage,
    pub actions: Vec<Action>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub forms: Vec<ActionForm>,
    /// How a person ends a step whose receipt was lost (ov-1760). Each is sent by `workflow.repair`, which holds it to
    /// this run alone, so a board that moves meanwhile doesn't refuse it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub repairs: Vec<crate::engine_page::Offer>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rework_history: Vec<farcooler_workflow::ReworkDecision>,
}
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Presentation {
    pub schema: u32,
    pub workspace: String,
    #[typeshare(serialized_as = "I54")]
    pub epoch: u64,
    #[typeshare(serialized_as = "I54")]
    pub revision: u64,
    pub runs: Vec<RunCard>,
    /// Engine groups, including failed groups whose members have been handed back.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub landing_groups: Vec<LandingGroup>,
}
#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LandingGroup {
    pub id: String,
    pub label: String,
    pub step: String,
    #[typeshare(serialized_as = "I54")]
    pub since: i64,
    pub members: Vec<String>,
    pub failure: Option<farcooler_workflow::GroupFailure>,
    pub split: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heavy_lock_wait: Option<String>,
    // Native views use the projected step and timestamp. The CLI also renders the complete wait.
    #[typeshare(skip)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ci_wait: Option<farcooler_workflow::LandingCiWait>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Error { Invalid, Unauthorized, Missing, Stale, Unavailable, ReasonRequired }
// A command grew with Start's followers and a send-back's reason (ov-968, ov-970). An intent is made once per
// action and matched by value, as `PreparedWorkflowResult` is, so boxing it would only cost the callers.
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Intent {
    InspectLatestEvidence { evidence: Evidence },
    InspectUncertainty { effect: String, run: String, fence: u64 },
    /// Transport must reauthenticate, supply Input identity/revision/epoch, and run the reducer.
    Command(Command),
}

/// Why the runner stopped a run, sent beside the state in the `workflow.get` reply, by item (ov-979).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stop { pub run: String, pub text: String }
/// Show each run the reason its runner stopped it, when the stop is for the run the card shows.
pub fn add_stops(view: &mut Presentation, stops: &std::collections::BTreeMap<String, Stop>, style: Style) {
    for card in &mut view.runs {
        let Some(stop) = stops.get(&card.item).filter(|s| s.run == card.run) else { continue };
        let mut reason = display::reason_card(Reason::WorktreeChanged, style);
        reason.text = stop.text.clone();
        // A run's own kept sentence is the better answer; the stop goes under it.
        let kept = card.phase == Phase::Failed && card.reasons.first().is_some_and(|r| r.text != card.page.reason);
        if kept { card.page.more.push(reason.text.clone()); } else { card.page.reason = reason.text.clone(); }
        card.reasons.push(reason);
    }
}

pub fn project(state: &State, auth: &Capabilities, style: Style) -> Result<Presentation, Error> {
    if state.schema != 1 || state.epoch == 0 || state.items.len() > 1024 {
        return Err(Error::Invalid);
    }
    if auth.workspace != state.workspace || auth.epoch != state.epoch || !auth.inspect {
        return Err(Error::Unauthorized);
    }
    let snapshot_guard = digest(&("workflow-presentation/v2", state, auth));
    let mut runs = Vec::new();
    for (id, original) in &state.items {
        // Old runners send scheduling intent as Running. Without execution facts, fail closed.
        let mut observed = original.clone();
        if matches!(original.phase, Phase::Running | Phase::WaitingSlot | Phase::Starting | Phase::Stalled | Phase::WaitingQuestion) {
            observed.phase = original.execution.as_ref().map_or(Phase::WaitingSlot, |e| e.phase.clone());
        }
        let item = &observed;
        let guard = digest(&(&snapshot_guard, id));
        // Groups have their own legal stages and split routes, just as the reducer validates them.
        let valid = if item.group_of.is_some() { item.definition.validate_group() } else { item.definition.validate() };
        if valid.is_err() || item.pin != item.definition.pin()
            || (item.definition.schema == 1 && item.iteration > item.definition.max_reworks)
            || (if item.phase == Phase::Done { item.stage != item.definition.stages.len() }
                else { item.stage >= item.definition.stages.len() })
        { return Err(Error::Invalid); }
        // A tracker-only ticket is a board card, not a run: it has no gate to approve and nothing to
        // stop, and listing every open card as an awaiting-approval run would bury the real ones (ov-962).
        if item.definition.is_ticket() { continue; }
        let stage = item.definition.stages.get(item.stage);
        let gate = match (&item.phase, stage) {
            (Phase::WaitingApproval, Some(s)) => match &s.progression {
                Progression::AwaitApproval { principal } => Some(display::gate_card(GateKind::Approval, principal, style)),
                _ => return Err(Error::Invalid),
            },
            (Phase::WaitingReview, Some(s)) => match &s.kind {
                StageKind::Review(Reviewer::Person(p) | Reviewer::Orchestrator(p)) => Some(display::gate_card(GateKind::Review, p, style)),
                _ => return Err(Error::Invalid),
            },
            _ => None,
        };
        let mut kinds_of_reason = vec![match item.phase {
            Phase::Blocked | Phase::WaitingJoin | Phase::Joined => Reason::DependenciesOrResource,
            Phase::WaitingApproval | Phase::WaitingQuestion => Reason::ApprovalRequired,
            Phase::WaitingReview => Reason::ReviewRequired,
            Phase::Running => Reason::Automatic,
            Phase::WaitingSlot | Phase::Starting | Phase::Stalled => Reason::DependenciesOrResource,
            Phase::Held => Reason::Held,
            Phase::Uncertain => Reason::EffectUncertain,
            Phase::Cancelling => Reason::Cancelling,
            Phase::Done => Reason::Completed,
            Phase::Failed => Reason::Failed,
            Phase::Cancelled => Reason::Cancelled,
        }];
        let evidence_valid = item.last_evidence.as_ref().is_some_and(|e|
            item.candidate.as_ref() == Some(&e.candidate) && item.policy_pin == e.policy_pin);
        if item.iteration > 0 { kinds_of_reason.push(Reason::Reworking); }
        if item.last_evidence.is_some() && !evidence_valid { kinds_of_reason.push(Reason::EvidenceInvalidated); }
        let mut reasons: Vec<ReasonCard> = kinds_of_reason.into_iter().map(|r| display::reason_card(r, style))
            .map(|card| display::with_cancel_reason(card, item.cancel_reason.as_deref())).collect();
        if let Some(execution) = &item.execution {
            if let Some(reason) = reasons.first_mut() {
                reason.label = display::phase_label(&execution.phase, style);
                reason.text = execution.text.clone();
            }
        } else if item.phase == Phase::WaitingSlot {
            if let Some(reason) = reasons.first_mut() {
                reason.label = display::phase_label(&item.phase, style);
                reason.text = "Waiting for a slot. The runner has not reported a live claim.".into();
            }
        }
        let mut kinds = Vec::new();
        // Inspection returns the retained evidence identity even when it no longer authorizes action.
        if item.last_evidence.is_some() { kinds.push(ActionKind::InspectLatestEvidence); }
        if item.phase == Phase::Uncertain && item.pending.is_some() { kinds.push(ActionKind::InspectUncertainty); }
        if item.phase == Phase::WaitingApproval && stage.is_some_and(|s|
            matches!(&s.progression, Progression::AwaitApproval { principal }
                if auth.decision_principal.as_ref() == Some(principal)))
        { kinds.push(ActionKind::Approve); }
        if item.phase == Phase::WaitingReview && evidence_valid && stage.is_some_and(|s|
            matches!(&s.kind, StageKind::Review(Reviewer::Person(p) | Reviewer::Orchestrator(p))
                if auth.decision_principal.as_ref() == Some(p)))
        {
            kinds.push(ActionKind::AcceptReview);
            if item.iteration < item.definition.max_reworks { kinds.push(ActionKind::RequestRework); }
            else { kinds.push(ActionKind::RejectReview); }
        }
        // Only what the reducer accepts: a follower goes where its lead goes, and a group whose push may be in flight
        // cannot be called back. A failed run is retried, or closed (that is what cancelling it does).
        if auth.controller && item.phase == Phase::Failed && item.group_of.is_none() && item.retries < MAX_RETRIES
        { kinds.push(ActionKind::Retry); }
        if auth.controller && cancellable(item) { kinds.push(ActionKind::Cancel); }
        let primary = [ActionKind::Approve, ActionKind::AcceptReview, ActionKind::Retry,
            ActionKind::InspectUncertainty, ActionKind::InspectLatestEvidence]
            .into_iter().find(|kind| kinds.contains(kind));
        let page = page::run_page(id, item, &reasons, gate.as_ref(), auth.decision_principal.as_deref(), style);
        runs.push(RunCard { label: display::run_label(style), phase_label: display::phase_label(&item.phase, style),
            item: id.clone(), run: item.run.clone(), definition_pin: item.pin.clone(),
            policy_pin: item.policy_pin.clone(), phase: item.phase.clone(),
            stages: item.definition.stages.iter().map(|s| display::stage_card(s, style)).collect(),
            stage: stage.map(|s| display::stage_card(s, style)), gate, candidate: item.candidate.clone(),
            latest_evidence: item.last_evidence.clone(), pending_effect: item.pending.clone(),
            iteration: item.iteration, reworks_remaining: item.definition.max_reworks.saturating_sub(item.iteration),
            attempt: item.attempt, fence: item.fence,
            forms: if kinds.contains(&ActionKind::RequestRework) {
                vec![display::rework_form(farcooler_workflow::MAX_REWORK_REASON_BYTES, style)] } else { Vec::new() },
            repairs: crate::engine_page::run_repairs(state, id, original, auth),
            rework_history: item.rework_history.clone(),
            reasons: reasons.clone(), page,
            actions: kinds.into_iter().map(|kind| Action { weight: if kind == ActionKind::Cancel || kind == ActionKind::RejectReview { ActionWeight::Destructive } else if Some(&kind) == primary.as_ref() { ActionWeight::Primary } else { ActionWeight::Secondary }, label: if kind == ActionKind::Cancel && item.phase == Phase::Failed { display::close_label(style) } else { display::action_label(&kind, style) }, kind, guard: guard.clone() }).collect() });
    }
    Ok(Presentation { schema: SCHEMA, workspace: state.workspace.clone(), epoch: state.epoch,
        revision: state.revision, runs, landing_groups: state.items.iter()
            .filter(|(_, i)| i.group_of.is_some() && !matches!(i.phase, Phase::Done | Phase::Cancelled))
            .map(|(id, i)| {
                let check = i.execution.as_ref().and_then(|view| view.landing_check.as_ref());
                let wait = i.execution.as_ref().and_then(|view| view.landing_wait.as_ref());
                LandingGroup {
                    id: id.clone(), label: format!("Landing group {}", farcooler_workflow::landing_group_number(id)),
                    step: i.landing_hold().map(str::to_owned).or_else(|| wait.map(|wait| wait.label())).or_else(|| check.map(|check| check.label.clone()))
                        .or_else(|| i.definition.stages.get(i.stage).map(|s| format!("{} · {}",
                            display::stage_label(&s.kind), display::phase_label(&i.phase, Style::Material))))
                        .unwrap_or_else(|| display::phase_label(&i.phase, Style::Material)),
                    since: wait.map_or_else(|| check.map_or(i.since_ms, |check| check.since_ms), |wait| wait.since_ms),
                    members: if i.members.is_empty() { i.handed.clone() } else { i.members.iter().map(|m| m.item.clone()).collect() },
                    failure: i.group_failure.clone().or_else(|| i.failure.as_ref().filter(|_| i.landing_hold().is_none()).map(|f| farcooler_workflow::GroupFailure {
                        job: i.definition.stages.get(i.stage).map(|s| display::stage_label(&s.kind).to_owned()).unwrap_or_default(),
                        first_line: f.clone(), split: false,
                    })), split: i.group_failure.as_ref().is_some_and(|f| f.split),
                    heavy_lock_wait: i.execution.as_ref().and_then(|view| view.heavy_lock_wait.clone()),
                    ci_wait: wait.cloned(),
                }
            }).collect() })
}

/// What the reducer lets a person cancel (or close, when it has failed): a follower goes where its lead
/// goes, and a group whose push may be in flight can't be called back. The Landings page asks the same.
pub(crate) fn cancellable(item: &farcooler_workflow::Item) -> bool {
    let pushing = !item.members.is_empty() && (item.pushed.is_some()
        || matches!(item.definition.stages.get(item.stage).map(|s| &s.kind), Some(StageKind::Push)));
    let ended = matches!(item.phase, Phase::Done | Phase::Cancelled | Phase::Cancelling) || item.run.starts_with("cancel:");
    !ended && !pushing && item.follows.is_none()
}

/// Reproject against the latest snapshot AND current authenticated context on every click.
/// The resulting command is only an intent; it cannot bypass reducer/store authorization.
pub fn action(state: &State, auth: &Capabilities, style: Style, item: &str, requested: &Action) -> Result<Intent, Error> {
    action_with_reason(state, auth, style, item, requested, None)
}
pub fn action_with_reason(state: &State, auth: &Capabilities, style: Style, item: &str, requested: &Action,
    reason: Option<&str>) -> Result<Intent, Error>
{
    let view = project(state, auth, style)?;
    let card = view.runs.iter().find(|c| c.item == item).ok_or(Error::Missing)?;
    if requested.guard != digest(&(digest(&("workflow-presentation/v2", state, auth)), item)) { return Err(Error::Stale); }
    if !card.actions.contains(requested) { return Err(Error::Unavailable); }
    validate_input(&requested.kind, reason).map_err(|_| Error::ReasonRequired)?;
    Ok(match requested.kind {
        ActionKind::InspectLatestEvidence => Intent::InspectLatestEvidence {
            evidence: card.latest_evidence.clone().ok_or(Error::Unavailable)? },
        ActionKind::InspectUncertainty => Intent::InspectUncertainty {
            effect: card.pending_effect.clone().ok_or(Error::Unavailable)?, run: card.run.clone(), fence: card.fence },
        ActionKind::Approve => Intent::Command(Command::Approve { item: item.into(), run: card.run.clone(),
            pin: card.definition_pin.clone(), candidate: card.candidate.clone() }),
        ActionKind::AcceptReview | ActionKind::RequestRework | ActionKind::RejectReview => Intent::Command(Command::Review {
            item: item.into(), run: card.run.clone(), evidence: card.latest_evidence.clone().ok_or(Error::Unavailable)?,
            passed: requested.kind == ActionKind::AcceptReview, reason: reason.map(str::to_owned) }),
        ActionKind::Cancel => Intent::Command(Command::Cancel { item: item.into() , reason: None }),
        ActionKind::Retry => Intent::Command(Command::Retry { item: item.into() }),
    })
}

/// A local bridge DTO. Context is supplied by the host's authenticated adapter, never trusted on receipt.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub schema: u32,
    pub snapshot: State,
    pub capabilities: Capabilities,
    /// Which platform's case the labels come back in. Required: there is no default to forget.
    pub style: Style,
    pub selection: Option<Selection>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection { pub item: String, pub action: Action,
    #[serde(default)] pub reason: Option<String> }
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Response {
    pub schema: u32,
    pub card: Option<Presentation>,
    pub intent: Option<Intent>,
    pub error: Option<Error>,
}

/// All three bridges use these exact bytes, including stable error codes, without platform reducers.
pub fn json(request: &str) -> String {
    let result = (|| {
        if request.len() > 4 * 1024 * 1024 { return Err(Error::Invalid); }
        let request: Request = serde_json::from_str(request).map_err(|_| Error::Invalid)?;
        if request.schema != SCHEMA { return Err(Error::Invalid); }
        let card = project(&request.snapshot, &request.capabilities, request.style)?;
        let intent = request.selection.as_ref().map(|s|
            action_with_reason(&request.snapshot, &request.capabilities, request.style, &s.item, &s.action, s.reason.as_deref())).transpose()?;
        Ok((card, intent))
    })();
    let response = match result {
        Ok((card, intent)) => Response { schema: SCHEMA, card: Some(card), intent, error: None },
        Err(error) => Response { schema: SCHEMA, card: None, intent: None, error: Some(error) },
    };
    serde_json::to_string(&response).expect("closed workflow presentation types serialize")
}

#[cfg(test)]
mod tests;
