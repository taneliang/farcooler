//! Group helpers: the conflict brief, batch room, pulling a ticket out, and folding idle groups together.
use super::*;

/// Quote paths and bound the build brief independently of the full fold receipt.
pub(super) fn conflict_brief(evidence: &Evidence, files: &[String]) -> Result<String, Refusal> {
    let mut reason = format!("Rebase your existing work onto landing base {} and resolve the cherry-pick conflicts in: {}. {REBASE_NOT_MERGE} Run the affected tests and commit the result. Checks and review will run again for the new candidate.",
        evidence.candidate, serde_json::to_string(files).map_err(|_| Refusal::Invalid)?);
    if reason.len() > MAX_REWORK_REASON_BYTES {
        let mut end = MAX_REWORK_REASON_BYTES - 80;
        while !reason.is_char_boundary(end) { end -= 1; }
        reason.truncate(end);
        reason.push_str("… See the fold receipt for the full conflicting file list.");
    }
    Ok(reason)
}

/// One member's own conflict (ov-1477): its files and what it hit, so no builder is told to resolve another's.
/// `ahead` is the group's members, for the commit of each ticket named.
fn return_brief(evidence: &Evidence, ret: &FoldReturn, ahead: &[Member]) -> Result<String, Refusal> {
    let against = if ret.with.is_empty() { "They conflict with main itself.".to_owned() } else {
        let named: Vec<_> = ret.with.iter().map(|id| ahead.iter().find(|m| &m.item == id)
            .map_or_else(|| id.clone(), |m| format!("{id} (commit {})", m.candidate))).collect();
        format!("Your work applies to main and conflicts with {}, which lands ahead of this ticket. If that isn't on \
            the target yet, read its commit with `git show` so your change fits beside it, and don't copy its commits \
            onto your branch.", named.join(", "))
    };
    let files = serde_json::to_string(&ret.files).map_err(|_| Refusal::Invalid)?;
    Ok(bounded(&format!("Rebase your existing work onto landing base {} and resolve the cherry-pick conflicts in: \
        {files}. {against} {REBASE_NOT_MERGE} Run the affected tests and commit the result. Checks and review will \
        run again for the new candidate.", evidence.candidate), MAX_REWORK_REASON_BYTES))
}

/// Act on a sorted fold (ov-1477): each returned member goes back to its build with its own conflict, each landed
/// one passes its join, and the group goes on without them.
pub(super) fn sorted(next: &mut State, id: &str, item: &mut Item, input: &Input,
    (evidence, returns, landed): (&Evidence, &[FoldReturn], &[String]),
    effects: &mut Vec<Effect>, spawn: &mut Vec<(String, Vec<Member>)>) -> Result<(), Refusal>
{
    if item.run.starts_with("cancel:") { return Err(Refusal::Phase); }
    let named: Vec<&String> = returns.iter().map(|r| &r.item).chain(landed).collect();
    if item.definition.schema != 2 || item.group_of.is_none()
        || item.definition.stages[item.stage].kind != StageKind::Fold
        || item.pushed.is_some() || named.is_empty()
        || named.iter().collect::<BTreeSet<_>>().len() != named.len()
        || named.iter().any(|id| !item.members.iter().any(|m| &&m.item == id))
        || returns.iter().any(|r| r.files.is_empty()
            || r.with.iter().any(|id| id == &r.item || !item.members.iter().any(|m| &m.item == id)))
    { return Err(Refusal::Evidence); }
    evidence_matches(item, evidence)?;
    let ahead = item.members.clone();
    // Nothing of these is left to land: each passes its join on the base that holds its work.
    for member in landed {
        let mut ticket = next.items.remove(member).ok_or(Refusal::Missing)?;
        ticket.grouped_in = None;
        ticket.clear_fold_return();
        ticket.brief = None;
        if let StageKind::Join { adopt: true, .. } = ticket.definition.stages[ticket.stage].kind {
            ticket.candidate = Some(evidence.candidate.clone());
        }
        let fits = room(next, spawn);
        route(&mut ticket, member, input, "passed", None,
            Out { room: fits, effects, spawn })?;
        if ticket.phase == Phase::Done { ticket.landed = Some(evidence.candidate.clone()); }
        next.items.insert(member.clone(), ticket);
    }
    item.members.retain(|m| !landed.contains(&m.item));
    item.handed.extend(landed.iter().cloned());
    item.last_evidence = Some(evidence.clone());
    if returns.is_empty() {
        item.pending = None;
        // The others start again from a fresh read of the target.
        if item.members.is_empty() { item.phase = Phase::Cancelled; }
        else { restart_group(item)?; }
    } else if let Target::Split { step, .. } = target_of(item, "conflict") {
        for ret in returns {
            let brief = return_brief(evidence, ret, &ahead)?;
            let fits = room(next, spawn);
            return_member(next, &ret.item, input, brief,
                Out { room: fits, effects, spawn })?;
        }
        item.members.retain(|m| !returns.iter().any(|r| r.item == m.item));
        if item.members.is_empty() {
            item.handed.extend(returns.iter().map(|r| r.item.clone()));
            item.pending = None;
            item.phase = Phase::Failed;
        } else {
            go_on_without(item, id, input, &step, evidence, effects)?;
        }
    } else {
        // A published non-splitting conflict policy still decides as written.
        let fits = room(next, spawn);
        route(item, id, input, "conflict", Some(evidence),
            Out { room: fits, effects, spawn })?;
        if item.phase == Phase::Failed {
            item.brief = Some(conflict_brief(evidence, &sorted_files(returns))?);
        }
    }
    Ok(())
}

/// Run a group again from `step` once members have left it (ov-1477). It spends none of the step's back edges:
/// each such run has fewer members than the one before, so the original batch size bounds it. The template
/// publishes the fold with no back edge at all.
pub(super) fn go_on_without(item: &mut Item, id: &str, input: &Input, step: &str, evidence: &Evidence,
    effects: &mut Vec<Effect>) -> Result<(), Refusal>
{
    item.pending = None;
    item.ci_retry = None;
    item.brief = None;
    item.last_evidence = Some(evidence.clone());
    item.stage = item.definition.stages.iter().position(|s| s.id == step).ok_or(Refusal::Definition)?;
    item.candidate = None;
    item.attempt = 1;
    item.fence = item.fence.checked_add(1).ok_or(Refusal::Limit)?;
    enter(item, id, input, effects)
}

/// Every file any returned member conflicted in: the group's own account of a fold, never one ticket's brief.
pub(super) fn sorted_files(returns: &[FoldReturn]) -> Vec<String> {
    returns.iter().flat_map(|r| r.files.iter().cloned()).collect::<BTreeSet<_>>().into_iter().collect()
}

/// Send one member a fold could not apply back to its build, with its place at the front (ov-1542).
pub(super) fn return_member(next: &mut State, member: &str, input: &Input, brief: String, out: Out) -> Result<(), Refusal> {
    let mut ticket = next.items.remove(member).ok_or(Refusal::Missing)?;
    ticket.grouped_in = None;
    if let Some(build) = ticket.definition.stages.iter().position(|s| s.kind == StageKind::Build) {
        // A diagnosed conflict is a fold return too (ov-1542): front place, own limit.
        if !ticket.count_fold_return(build, &brief) {
            ticket.brief = Some(brief);
            ticket.candidate = None; ticket.stage = build; ticket.attempt = 1;
            ticket.fence = ticket.fence.checked_add(1).ok_or(Refusal::Limit)?;
            ticket.phase = Phase::Blocked;
        }
    } else {
        route(&mut ticket, member, input, "rejected", None, out)?;
        ticket.brief = Some(brief);
    }
    next.items.insert(member.to_owned(), ticket);
    Ok(())
}

/// Take a ticket out of its group on the controller's word, at any point before the group pushes (ov-1600).
/// A group left empty is cancelled. One that already folded the ticket's commits starts over without them,
/// once whatever it is running has stopped.
pub(super) fn pull(next: &mut State, id: &str, item: &mut Item, input: &Input, effects: &mut Vec<Effect>)
    -> Result<(), Refusal>
{
    if item.phase != Phase::Joined { return Err(Refusal::Phase); }
    let gid = item.grouped_in.clone().ok_or(Refusal::Invalid)?;
    let group = next.items.get_mut(&gid).ok_or(Refusal::Missing)?;
    let refused = |why: &str| Err(Refusal::TicketControl(why.into()));
    // A push not yet sent waits, Blocked or for a person; any other state at or after a landing may have moved the target.
    let current = &group.definition.stages[group.stage].kind;
    if group.pushed.is_some() || group.definition.stages[..group.stage].iter().any(|s| lands(&s.kind))
        || lands(current) && !matches!(group.phase, Phase::Blocked | Phase::WaitingApproval)
    {
        return refused("This ticket's landing group may already have pushed, so the ticket can't be pulled from it.");
    }
    if !matches!(group.phase, Phase::Blocked | Phase::Running | Phase::WaitingApproval | Phase::WaitingReview | Phase::Cancelling) {
        return refused("This ticket's landing group has an unsettled result. Settle the group first.");
    }
    let unstarted = group.phase == Phase::Blocked && group.stage == 0 && group.candidate.is_none();
    if group.deciding.is_some() && !unstarted {
        return refused("Wait for the landing group's current decision to settle.");
    }
    let remaining = group.members.iter().filter(|m| m.item != id).count();
    if remaining == group.members.len() { return Err(Refusal::Invalid); }
    if group.phase == Phase::Cancelling {
        // Already stopping. An emptied group has nothing to start over with.
        if remaining == 0 { group.resume_after_stop = false; }
    } else if !unstarted {
        group.fence = group.fence.checked_add(1).ok_or(Refusal::Limit)?;
        // The stop names the members the running operation was started with, so it goes out before they change.
        if let Some(operation) = group.pending.take() {
            group.resume_after_stop = remaining > 0;
            stop_execution(group, &gid, input, operation, effects);
        } else if remaining > 0 {
            restart_group(group)?;
        } else {
            group.phase = Phase::Cancelled;
        }
    } else if remaining == 0 {
        group.phase = Phase::Cancelled;
    }
    group.members.retain(|m| m.item != id);
    item.grouped_in = None;
    item.phase = Phase::WaitingJoin;
    Ok(())
}

/// A group's candidate holds every member's commits, so a change of members starts it again from its first step.
pub(super) fn restart_group(group: &mut Item) -> Result<(), Refusal> {
    super::model_reducer::requeue(group)?;
    group.stage = 0;
    group.run.clear();
    group.pending = None;
    group.stopped_from = None;
    group.candidate = None;
    group.last_evidence = None;
    group.wait_since = None;
    group.ci_retry = None;
    group.landing_ci = None;
    group.group_failure = None;
    group.brief = None;
    Ok(())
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

/// Hold a group whose check failed only in the gate's own self-tests (ov-2220): nothing is pending and no
/// member goes back, so it waits for a Retry.
pub(super) fn hold_for_self_tests(item: &mut Item, id: &str, said: &str, wait_since: Option<i64>) -> Result<(), Refusal> {
    let stage = &item.definition.stages[item.stage];
    if item.run.starts_with("cancel:") || item.group_of.is_none() || item.pushed.is_some()
        || !matches!(stage.kind, StageKind::Run | StageKind::Check) || !valid_rework_reason(said)
    { return Err(Refusal::Phase); }
    let why = format!("{SELF_TEST_WAIT}: {said}. No ticket went back. Once the cause is fixed, `workflow retry {id}` folds the tickets onto the target again and runs the check.");
    item.reason = Some(format_reason(&stage.id, &why, None));
    item.failure = Some(why);
    item.phase = Phase::Blocked;
    item.pending = None;
    item.wait_since = wait_since;
    item.fence = item.fence.checked_add(1).ok_or(Refusal::Limit)?;
    Ok(())
}
