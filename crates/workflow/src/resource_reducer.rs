use super::{dependency_done, enter, launch, owns_resource, run_id};
use crate::{Effect, Input, Item, Phase, Refusal, StageKind, State};

pub(super) fn advance(next: &mut State, input: &Input, effects: &mut Vec<Effect>) -> Result<(), Refusal> {
    // A held group has no target claim. A marked fix can take it, including
    // when a different group finished its check before CI turned red.
    let landing_holds: Vec<_> = next.items.iter().filter(|(_, i)| matches!(i.phase, Phase::Blocked | Phase::WaitingApproval)
        && i.group_of.is_some() && i.deciding.is_none() && !i.at_limit() && i.outage_wait().is_none()
        && i.self_test_wait().is_none())
        .map(|(id, i)| (id.clone(), landing_hold(next, i, input).map(str::to_owned))).collect();
    for (id, hold) in landing_holds {
        let group = next.items.get_mut(&id).ok_or(Refusal::Missing)?;
        if hold.is_some() { group.phase = Phase::Blocked; }
        if hold.is_some() || group.landing_hold().is_some() {
            group.failure = hold;
        }
    }
    // Completion of a prerequisite can release blocked work without another controller command.
    let mut ready_ids: Vec<_> = next.items.iter().filter(|(_, i)| i.phase == Phase::Blocked && ready(next, i, input))
        .map(|(id, _)| id.clone()).collect();
    if let Some((id, _)) = next.waiting_red_main_landing()
        && let Some(index) = ready_ids.iter().position(|ready| ready == id)
    {
        ready_ids[..=index].rotate_right(1);
    }
    // A group carrying a ticket whose fold conflicted lands before groups that queued later (ov-1542).
    // The sort is stable, so a red-main fix keeps its place and the rest stay oldest first.
    ready_ids.sort_by_key(|id| {
        let first = next.waiting_red_main_landing().is_some_and(|(red, _)| red == id);
        let returned = next.items.get(id).is_some_and(|g| g.group_of.is_some()
            && g.members.iter().any(|m| next.items.get(&m.item).is_some_and(|t| t.goes_first())));
        (!first, !returned)
    });
    for id in ready_ids {
        let mut item = next.items.remove(&id).ok_or(Refusal::Missing)?;
        // Earlier eligible items may have acquired this resource during this sweep.
        if !ready(next, &item, input) { next.items.insert(id, item); continue; }
        // A held Push already passed any approval and keeps the gated tree.
        if item.group_of.is_some() && item.definition.stages[item.stage].kind == StageKind::Push && item.wait_since.is_some() {
            launch(&mut item, &id, input, effects)?;
        } else if item.outage_wait().is_some() {
            // The step goes on after its provider's outage (ov-1686), with any approval it was started with: a new
            // model ends the wait (`set_model`), and a publication that changes an approved step restarts the run.
            item.run = run_id(&item, &id, input);
            item.reason = None;
            launch(&mut item, &id, input, effects)?;
        } else {
            enter(&mut item, &id, input, effects)?;
        }
        next.items.insert(id, item);
    }
    Ok(())
}

fn landing_hold<'a>(state: &State, item: &Item, input: &'a Input) -> Option<&'a str> {
    if item.group_of.is_none() || item.pushed.is_some() || state.is_red_main_fix_group(item) {
        return None;
    }
    input.landing_holds.get(&item.resource).map(String::as_str)
}

pub(super) fn ready(state: &State, item: &Item, input: &Input) -> bool {
    if item.deciding.is_some() || item.at_limit() || item.self_test_wait().is_some() || item.stopped_before_landing() { return false; }
    if item.outage_wait().is_some_and(|outage| !outage.over(input.now_ms)) { return false; }
    if input.busy_resources.contains(&item.resource) || landing_hold(state, item, input).is_some() { return false; }
    item.dependencies.iter().all(|d| dependency_done(state, d))
        && !state.items.values().any(|i| owns_resource(i) && i.resource == item.resource)
}
