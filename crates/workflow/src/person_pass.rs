//! Person passes across a return (ov-1678): carry an unchanged pass forward, and say on the card why a run went back.
use super::*;

/// A person review step the run is entering again (ov-1678). The pass its person gave last time carries forward
/// when nothing it judged has changed: the same person, candidate and policy. Either way the card says why: that
/// the pass carried, or why the person is asked again. A group's steps are never person steps, so tickets only.
pub(super) fn carried_pass(item: &mut Item) -> Option<PersonPass> {
    let stage = &item.definition.stages[item.stage];
    let StageKind::Review(Reviewer::Person(person)) = &stage.kind else { return None };
    if item.group_of.is_some() { return None; }
    let pass = item.passes.get(&stage.id)?.clone();
    let came_back = pass.returned.as_deref().map_or(String::new(), |why| format!(" It came back because: {why}"));
    let cause = if &pass.principal != person {
        format!("Asked again: {} passed this step, and it now asks {person}.", pass.principal)
    } else if item.candidate.as_ref() != Some(&pass.evidence.candidate) {
        format!("Asked again: {person} passed {} at revision {}, and the candidate is now {}.", pass.evidence.candidate,
            pass.revision, item.candidate.as_deref().unwrap_or("none"))
    } else if pass.evidence.policy_pin != item.policy_pin {
        format!("Asked again: {person} passed {} at revision {}, and the workflow's policy has changed since.",
            pass.evidence.candidate, pass.revision)
    } else {
        item.reason = Some(format_reason(&stage.id, &format!("{person} passed {} at revision {}, and the candidate is unchanged, \
            so that pass carries forward.{came_back}", pass.evidence.candidate, pass.revision), None));
        return Some(pass);
    };
    item.reason = Some(format_reason(&stage.id, &format!("{cause}{came_back}"), None));
    None
}
/// Whatever takes a run back to before a step its person passed is why that step will be met again (ov-1678).
/// A ticket that leaves its landing join for an earlier step says so on its card.
pub(super) fn note_returns(state: &State, next: &mut State) {
    for (id, item) in next.items.iter_mut().filter(|(_, i)| i.group_of.is_none()) {
        let Some(old) = state.items.get(id) else { continue };
        if item.stage >= old.stage || old.pin != item.pin || old.stage >= old.definition.stages.len() { continue; }
        let from = &old.definition.stages[old.stage].id;
        let to = &item.definition.stages[item.stage].id;
        let left_join = matches!(old.phase, Phase::Joined | Phase::WaitingJoin);
        if left_join && (item.reason.is_none() || item.reason == old.reason) && item.phase != Phase::Failed {
            let why = item.brief.as_deref().map_or(String::new(), |brief| format!(" {brief}"));
            item.reason = Some(format_reason(from, &format!("The ticket went back to {to}.{why}"), None));
        }
        let why = item.reason.clone().filter(|r| Some(r) != old.reason.as_ref())
            .or_else(|| item.sent_back.last().filter(|_| item.sent_back.len() > old.sent_back.len()).map(|s| format_reason(&s.from, &s.reason, None)))
            .unwrap_or_else(|| format!("{from}: The run went back to {to}."));
        let why = bounded(&why, MAX_RETURN_REASON_BYTES);
        let crossed: Vec<String> = item.definition.stages[item.stage..=old.stage].iter().map(|s| s.id.clone()).collect();
        for (step, pass) in item.passes.iter_mut() {
            if crossed.contains(step) { pass.returned = Some(why.clone()); }
        }
    }
}
