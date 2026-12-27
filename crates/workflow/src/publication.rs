//! Move quiet runs onto a newly published workflow (ov-1425, ov-1906). The runtime decides which runs a change
//! reaches (`publication_classes` in the daemon, docs/publication-changes.md); this applies its answer.
use super::*;

fn settled(phase: &Phase) -> bool {
    matches!(phase, Phase::Done | Phase::Cancelled | Phase::Failed | Phase::Cancelling | Phase::Uncertain)
}

pub(super) fn adopt(next: &mut State, input: &Input, definition: &Definition, policy_pin: &str,
    items: &BTreeMap<String, bool>, why: &BTreeMap<String, String>, effects: &mut Vec<Effect>) -> Result<(), Refusal>
{
    controller(input)?;
    definition.validate()?;
    if !valid_id(policy_pin) || items.is_empty() || items.len() > MAX_ITEMS
        || why.iter().any(|(id, reason)| items.get(id) != Some(&true) || !valid_rework_reason(reason))
    { return Err(Refusal::Invalid); }
    let mut released = BTreeSet::new();
    for (id, _) in items.iter().filter(|(_, restart)| **restart) {
        let mut group = next.items.remove(id).ok_or(Refusal::Missing)?;
        if group.group_of.is_none() { next.items.insert(id.clone(), group); continue; }
        if group.policy_pin == policy_pin || group.pushed.is_some() || group.stopping.is_some() || group.deciding.is_some()
            || settled(&group.phase)
        { return Err(Refusal::Phase); }
        if !group.members.is_empty() && group.members.iter().all(|member| items.get(&member.item) != Some(&true)) {
            start_group_over(&mut group, definition, policy_pin, why.get(id))?;
        } else {
            // A ticket that starts over can't stay in its group. An unpushed group belongs to the old landing plan:
            // release the members without taking any of that plan's result routes.
            group.phase = Phase::Cancelled;
            group.pending = None;
            group.changed_step = None;
            group.handed = group.members.iter().map(|m| m.item.clone()).collect();
            for member in std::mem::take(&mut group.members) {
                let ticket = next.items.get_mut(&member.item).ok_or(Refusal::Missing)?;
                ticket.phase = Phase::WaitingJoin;
                ticket.grouped_in = None;
            }
        }
        released.insert(id);
        next.items.insert(id.clone(), group);
    }
    for (id, restart) in items.iter().filter(|(id, _)| !released.contains(id)) {
        let item = next.items.remove(id).ok_or(Refusal::Missing)?;
        if (!restart && item.policy_pin == policy_pin) || item.stopping.is_some() || item.deciding.is_some()
            || settled(&item.phase) || item.phase == Phase::Held || (*restart && item.grouped_in.is_some())
        { return Err(Refusal::Phase); }
        let item = if *restart { start_over(item, definition, policy_pin, why.get(id))? }
            else { carry(item, id, input, definition, policy_pin, effects)? };
        next.items.insert(id.clone(), item);
    }
    Ok(())
}

/// The run begins again from its first step, on the branch it already has.
fn start_over(mut item: Item, definition: &Definition, policy_pin: &str, why: Option<&String>) -> Result<Item, Refusal> {
    let initial = matches!(definition.stages[0].kind, StageKind::Tracker).then(|| definition.pin());
    let mut replacement = new_item(definition, policy_pin, &item.resource, &item.dependencies, &initial);
    replacement.fence = item.fence.checked_add(1).ok_or(Refusal::Limit)?;
    let mut prior = item.last_run();
    prior.phase = Phase::Cancelled;
    prior.reason = Some(match why {
        Some(why) => format!("A workflow publication restarted this run. {why}"),
        None => "A workflow publication restarted this run.".into(),
    });
    replacement.history = std::mem::take(&mut item.history);
    replacement.history.push(prior);
    // The checkout identity is independent of the new run's fence and receipts.
    replacement.tree = item.tree.take();
    replacement.reuse_checkout = definition.stages.iter().any(|stage| stage.kind == StageKind::Build)
        && (item.reuse_checkout || item.definition.stages[..item.stage].iter()
            .any(|stage| stage.kind == StageKind::Provision));
    replacement.restart = item.restart.take();
    replacement.followers = std::mem::take(&mut item.followers);
    replacement.start_load = item.start_load.take();
    // Taken out of landing by the orchestrator, and still not queued by the board (ov-1652).
    replacement.left_queue = item.left_queue;
    if replacement.reuse_checkout {
        replacement.brief = Some("The workflow changed. Continue from the work already on this branch.".into());
    }
    // The commit's open review round ends here, as at a send-back: the rebuild is told what the reviews found, and the
    // round counts towards the re-scope (ov-2054).
    if !item.rejections.is_empty() {
        let intro = replacement.brief.as_deref().unwrap_or("The workflow changed.");
        replacement.brief = Some(review_round::sent_back(&mut item, intro));
        replacement.review_rounds = item.review_rounds;
    }
    replacement.models = definition.picked_models(&BTreeMap::new())?;
    Ok(replacement)
}

/// The run stays at its step, by the step's id, and goes on under the new definition. A step that has not started
/// is asked for again, so it runs as the new definition says.
fn carry(mut item: Item, id: &str, input: &Input, definition: &Definition, policy_pin: &str,
    effects: &mut Vec<Effect>) -> Result<Item, Refusal>
{
    let step = item.definition.stages.get(item.stage).ok_or(Refusal::Definition)?.id.clone();
    item.definition = if let Some(group) = &mut item.group_of {
        group.pin = definition.pin();
        definition.group_definition(&group.name).ok_or(Refusal::Definition)?
    } else { definition.clone() };
    item.stage = item.definition.stages.iter().position(|s| s.id == step).ok_or(Refusal::Definition)?;
    // The step a kept rejection goes back by (ov-2054). `publication_classes` starts a run over when one is gone.
    if item.rejections.iter().any(|r| !item.definition.stages.iter().any(|s| s.id == r.step)) { return Err(Refusal::Definition); }
    item.pin = item.definition.pin();
    item.policy_pin = policy_pin.into();
    let picks = item.models.into_iter().filter(|(stage, model)|
        item.definition.models.get(stage).is_some_and(|list| list.contains(model))).collect();
    item.models = item.definition.picked_models(&picks)?;
    // What was spent at a CI wait that is gone bounds nothing.
    let definition = &item.definition;
    item.ci_reruns.retain(|step, _| definition.policies.values().any(|p| &p.step == step)
        || definition.stages.iter().any(|s| &s.id == step && s.kind == StageKind::AwaitCi));
    item.carried_progress = true;
    item.changed_step = None;
    item.fence = item.fence.checked_add(1).ok_or(Refusal::Limit)?;
    if item.pending.is_some() {
        let kind = if item.ci_retry.as_ref().is_some_and(|retry| retry.pending) { StageKind::RerunCi }
            else { item.definition.stages[item.stage].kind.clone() };
        emit(&mut item, id, input, EffectKind::Execute(kind), effects);
    }
    Ok(item)
}

/// A landing group begins again from its first step with the tickets it holds. What it folded and gated so far was
/// under rules nobody publishes any more; the tickets' own work wasn't.
fn start_group_over(group: &mut Item, definition: &Definition, policy_pin: &str, why: Option<&String>) -> Result<(), Refusal> {
    restart_group(group)?;
    let origin = group.group_of.as_mut().ok_or(Refusal::Invalid)?;
    group.resource = definition.groups.get(&origin.name).ok_or(Refusal::Definition)?.exclusive.clone();
    group.definition = definition.group_definition(&origin.name).ok_or(Refusal::Definition)?;
    origin.pin = definition.pin();
    group.pin = group.definition.pin();
    group.policy_pin = policy_pin.into();
    // Counts name the old steps, and this is a new run of the new ones.
    group.iteration = 0;
    group.back_edges.clear();
    group.rework_history.clear();
    group.ci_reruns.clear();
    group.hook_calls.clear();
    group.hook_refused = None;
    group.retries = 0;
    group.changed_step = None;
    group.reason = Some(match why {
        Some(why) => format!("A workflow publication started this landing group over. {why}"),
        None => "A workflow publication started this landing group over.".into(),
    });
    Ok(())
}

pub(super) fn note_changed_steps(next: &mut State, input: &Input, steps: &BTreeMap<String, Option<String>>) -> Result<(), Refusal> {
    controller(input)?;
    if steps.is_empty() || steps.len() > MAX_ITEMS { return Err(Refusal::Invalid); }
    for (id, step) in steps {
        let item = next.items.get_mut(id).ok_or(Refusal::Missing)?;
        if step.as_ref().is_some_and(|step| !item.definition.stages.iter().any(|s| &s.id == step)) {
            return Err(Refusal::Definition);
        }
        item.changed_step.clone_from(step);
    }
    Ok(())
}
