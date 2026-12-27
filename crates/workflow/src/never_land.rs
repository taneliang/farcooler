//! Mark a run never to land, or remove the mark (ov-1652).
use super::*;

pub(super) fn set(next: &mut State, id: &str, enabled: bool, input: &Input,
    effects: &mut Vec<Effect>) -> Result<(), Refusal>
{
    if !valid_id(id) { return Err(Refusal::Invalid); }
    if !enabled {
        next.never_land.remove(id);
        // A ticket whose record left the board keeps only its name in the set.
        if let Some(item) = next.items.get_mut(id) { item.never_lands = false; }
        return Ok(());
    }
    let mut item = next.items.remove(id).ok_or(Refusal::Missing)?;
    let refused = |why: String| Err(Refusal::TicketControl(why));
    if item.group_of.is_some() { return refused("A landing group can't be marked never to land. Mark its tickets.".into()); }
    if let Some(lead) = &item.follows { return refused(format!("This ticket goes where {lead}'s run goes. Mark {lead}.")); }
    if item.phase == Phase::Done { return refused("This ticket is already done.".into()); }
    let steps = &item.definition.stages;
    if !item.definition.is_ticket() && (steps.iter().take(item.stage).any(|s| lands(&s.kind))
        || item.pending.is_some() && steps.get(item.stage).is_some_and(|s| starts_a_landing(&s.kind)))
    {
        return refused("This run has already started landing.".into());
    }
    if item.phase == Phase::Joined { group_fold::pull(next, id, &mut item, input, effects)?; }
    item.never_lands = true;
    item.queue_hold = None;
    next.items.insert(id.into(), item);
    next.never_land.insert(id.into());
    Ok(())
}
