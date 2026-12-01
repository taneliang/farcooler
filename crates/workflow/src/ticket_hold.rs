//! Suspend a ticket without losing the stage or worktree it can resume.
use super::*;

pub(super) fn hold(state: &mut State, item: &mut Item, id: &str, input: &Input,
    effects: &mut Vec<Effect>) -> Result<(), Refusal>
{
    if item.definition.is_ticket() || item.group_of.is_some() || item.follows.is_some()
        || item.stopping.is_some() || !matches!(item.phase, Phase::Blocked | Phase::Running
            | Phase::WaitingApproval | Phase::WaitingReview | Phase::WaitingJoin | Phase::Joined)
    {
        return Err(Refusal::TicketControl("Only a live ticket run can be held.".into()));
    }
    if item.phase == Phase::Joined {
        detach(state, id, item).map_err(|_| Refusal::TicketControl(
            "This ticket's landing group has already started.".into()))?;
    }
    if item.pending.is_some() && !matches!(item.definition.stages[item.stage].kind,
        StageKind::Build | StageKind::Check | StageKind::Run | StageKind::Review(_))
    {
        return Err(Refusal::TicketControl("Wait for the current step to settle before holding this ticket.".into()));
    }
    item.held_from = Some(item.phase.clone());
    item.fence = item.fence.checked_add(1).ok_or(Refusal::Limit)?;
    if let Some(operation) = item.pending.take() {
        stop_execution(item, id, input, operation, effects);
    } else {
        item.phase = Phase::Held;
    }
    Ok(())
}

pub(super) fn resume(item: &mut Item, id: &str, input: &Input, effects: &mut Vec<Effect>) -> Result<(), Refusal> {
    if item.phase != Phase::Held {
        let reason = match (&item.held_from, &item.phase) {
            (Some(_), Phase::Uncertain) => "The stop is unverified. Resolve the cancellation before resuming this ticket.",
            (Some(_), _) => "The ticket is still stopping. Resume it once it reads Held.",
            (None, _) => "This ticket is not held.",
        };
        return Err(Refusal::TicketControl(reason.into()));
    }
    item.phase = item.held_from.take().ok_or(Refusal::Invalid)?;
    item.fence = item.fence.checked_add(1).ok_or(Refusal::Limit)?;
    if item.phase == Phase::Running {
        item.startup_relaunched = false;
        item.run = run_id(item, id, input);
        launch(item, id, input, effects)?;
    }
    Ok(())
}
