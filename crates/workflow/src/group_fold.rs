//! Group helpers: the conflict brief, batch room, and folding idle groups together.
use super::*;

/// Quote paths and bound the build brief independently of the full fold receipt.
pub(super) fn conflict_brief(evidence: &Evidence, files: &[String]) -> Result<String, Refusal> {
    let mut reason = format!("Rebase your existing work onto landing base {} and resolve the cherry-pick conflicts in: {}. Run the affected tests and commit the result. Checks and review will run again for the new candidate.",
        evidence.candidate, serde_json::to_string(files).map_err(|_| Refusal::Invalid)?);
    if reason.len() > MAX_REWORK_REASON_BYTES {
        let mut end = MAX_REWORK_REASON_BYTES - 80;
        while !reason.is_char_boundary(end) { end -= 1; }
        reason.truncate(end);
        reason.push_str("… See the fold receipt for the full conflicting file list.");
    }
    Ok(reason)
}

/// An absent limit leaves the landing batch uncapped. The state envelope still bounds memory.
pub(super) fn has_room(limit: Option<u32>, count: usize) -> bool { limit.is_none_or(|n| count < n as usize) }
pub(super) fn waiting_group(g: &Item) -> bool {
    g.group_of.is_some() && g.phase == Phase::Blocked && g.stage == 0
        && g.pending.is_none() && g.candidate.is_none() && g.pushed.is_none()
}
/// Upgrade idle groups and fold their members into the oldest compatible waiting group. The half
/// already retrying after a split owns the resource and is never folded back into its sibling.
pub(super) fn consolidate_groups(state: &mut State) -> Result<(), Refusal> {
    let ids: Vec<_> = state.items.iter().filter(|(_, g)| waiting_group(g)).map(|(id, _)| id.clone()).collect();
    let mut open: Vec<(String, Option<u32>)> = Vec::new();
    for id in ids {
        let mut group = state.items.remove(&id).ok_or(Refusal::Missing)?;
        let origin = group.group_of.as_mut().ok_or(Refusal::Invalid)?;
        let published = state.grouping.as_ref().filter(|p| p.definition.groups.get(&origin.name)
            .is_some_and(|g| g.exclusive == group.resource));
        let limit = if let Some(p) = published {
            origin.pin = p.definition.pin();
            group.definition = p.definition.group_definition(&origin.name).ok_or(Refusal::Definition)?;
            group.pin = group.definition.pin(); group.policy_pin = p.policy_pin.clone();
            p.definition.groups[&origin.name].limit
        } else {
            group.members.first().and_then(|m| state.items.get(&m.item))
                .and_then(|t| t.definition.groups.get(&origin.name)).map_or(Some(1), |g| g.limit)
        };
        // A settled split script may deliberately keep its own group. Its pending call
        // already excludes it above; do not undo its choice on this or a later sweep.
        if group.definition.script_policies.iter().any(|(name, policy)| policy.point == HookPoint::GroupSplits
            && group.hook_calls.get(name).is_some_and(|calls| *calls > 0)) {
            state.items.insert(id, group);
            continue;
        }
        for (target, cap) in &open {
            let dest = state.items.get_mut(target).ok_or(Refusal::Missing)?;
            if dest.group_of != group.group_of || dest.policy_pin != group.policy_pin || dest.resource != group.resource { continue; }
            let count = cap.map_or(group.members.len(), |n| (n as usize).saturating_sub(dest.members.len()).min(group.members.len()));
            let moved: Vec<_> = group.members.drain(..count).collect();
            for member in &moved {
                state.items.get_mut(&member.item).ok_or(Refusal::Missing)?.grouped_in = Some(target.clone());
            }
            state.items.get_mut(target).ok_or(Refusal::Missing)?.members.extend(moved);
            if group.members.is_empty() { break; }
        }
        if group.members.is_empty() { group.phase = Phase::Cancelled; }
        else { open.push((id.clone(), limit)); }
        state.items.insert(id, group);
    }
    Ok(())
}

