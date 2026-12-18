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
        // A rebuild on a new base makes a new commit for the same work. The runtime compares the two (ov-1687).
        let comparing = if pass.evidence.policy_pin == item.policy_pin && pass.returned.is_some() {
            " The engine is comparing the two changes against their own bases: if the rebuild changed nothing but the \
                lines that resolve a rebase's conflicts, the pass carries over."
        } else { "" };
        format!("Asked again: {person} passed {} at revision {}, and the candidate is now {}.{comparing}", passed_commit(&pass),
            pass.revision, item.candidate.as_deref().unwrap_or("none"))
    } else if pass.evidence.policy_pin != item.policy_pin {
        format!("Asked again: {person} passed {} at revision {}, and the workflow's policy has changed since.",
            passed_commit(&pass), pass.revision)
    } else {
        let kept = pass.passed.as_ref().map_or(String::new(), |_| format!(", carried over to {}", pass.evidence.candidate));
        item.reason = Some(format_reason(&stage.id, &format!("{person} passed {} at revision {}{kept}, and the candidate is \
            unchanged, so that pass carries forward.{came_back}", passed_commit(&pass), pass.revision), None));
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
/// The commit the person passed, before any rebase the pass carried over (ov-1687).
fn passed_commit(pass: &PersonPass) -> &str { pass.passed.as_deref().unwrap_or(&pass.evidence.candidate) }
/// The kept pass a waiting ticket's rebuilt candidate is to be compared with (ov-1687): the run came back to a person
/// step its person passed, under the same policy, and the candidate is new and not yet compared.
fn owed(item: &Item) -> Option<(&str, &PersonPass, &str)> {
    if item.group_of.is_some() || item.phase != Phase::WaitingReview || item.stage >= item.definition.stages.len() { return None; }
    let stage = &item.definition.stages[item.stage];
    let StageKind::Review(Reviewer::Person(person)) = &stage.kind else { return None };
    let pass = item.passes.get(&stage.id)?;
    let candidate = item.candidate.as_deref()?;
    (&pass.principal == person && pass.returned.is_some() && pass.evidence.policy_pin == item.policy_pin
        && pass.evidence.candidate != candidate && pass.compared.as_deref() != Some(candidate))
        .then_some((stage.id.as_str(), pass, candidate))
}
impl Item {
    /// What the run says about a person's kept pass (ov-1678, ov-1687): that it carried forward or over a rebase, with
    /// the range-diff, or why the person is asked again. The card shows it while the step it names still keeps a pass.
    pub fn pass_note(&self) -> Option<&str> {
        let reason = self.reason.as_deref()?;
        self.passes.keys().any(|step| reason.strip_prefix(step.as_str()).is_some_and(|rest| rest.starts_with(": ")))
            .then_some(reason)
    }
}
impl State {
    /// The comparisons the runtime owes (ov-1687). It reads both changes in git and answers with `Command::CarryPass`.
    pub fn pass_checks(&self) -> Vec<PassCheck> {
        self.items.iter().filter_map(|(id, item)| owed(item).map(|(step, pass, candidate)| PassCheck { item: id.clone(),
            run: item.run.clone(), step: step.into(), approved: pass.evidence.candidate.clone(), candidate: candidate.into() }))
            .collect()
    }
}
/// What the runtime saw comparing a kept pass with a rebuilt candidate (`Command::CarryPass`).
pub(super) struct Carry<'a> {
    pub run: &'a str, pub step: &'a str, pub approved: &'a str, pub candidate: &'a str, pub unchanged: bool,
    pub range_diff: &'a str, pub bases: Option<&'a CarryBases>, pub changed: &'a [String],
}
/// The longest changed path a comparison may name.
const MAX_CHANGED_PATH_BYTES: usize = 1024;
/// The runtime's comparison of a kept pass with the rebuilt candidate (ov-1687). An unchanged change carries the pass
/// over and returns the evidence to pass the step with; a changed one asks the person again. Either way the card
/// shows the range-diff, and only that, so the person reads what the rebuild changed rather than the whole change.
/// Since ov-1954 the comparison names both bases, which the card and the run's history keep, and the routed files
/// that changed; a verdict of unchanged that names a changed file is refused, so no pass carries over a change the
/// person didn't see.
pub(super) fn carry_pass(item: &mut Item, input: &Input, carry: Carry) -> Result<Option<Evidence>, Refusal> {
    let Carry { run, step, approved, candidate, unchanged, range_diff, bases, changed } = carry;
    // Only the runtime reads git. A person passes with `Review`, and no one passes for them.
    controller(input)?;
    if range_diff.len() > MAX_RANGE_DIFF_BYTES || !valid_id(approved) || !valid_id(candidate) { return Err(Refusal::Invalid); }
    if bases.is_some_and(|b| !valid_id(&b.approved) || !valid_id(&b.candidate)) || changed.len() > MAX_CARRY_CHANGED_PATHS
        || changed.iter().any(|p| p.is_empty() || p.len() > MAX_CHANGED_PATH_BYTES) || (unchanged && !changed.is_empty())
    { return Err(Refusal::Invalid); }
    let Some((owed_step, pass, owed_candidate)) = owed(item) else { return Err(Refusal::Stale) };
    if item.run != run || owed_step != step || pass.evidence.candidate != approved || owed_candidate != candidate {
        return Err(Refusal::Stale);
    }
    let evidence = item.last_evidence.clone().filter(|e| e.candidate == candidate).ok_or(Refusal::Stale)?;
    let mut pass = pass.clone();
    let person = pass.principal.clone();
    let passed = passed_commit(&pass).to_owned();
    let came_back = pass.returned.as_deref().map_or(String::new(), |why| format!(" It came back because: {why}"));
    let shown = if range_diff.trim().is_empty() { String::new() } else { format!("\n\nRange-diff:\n{}", range_diff.trim_end()) };
    let text = match (unchanged, bases) {
        // Events from before ov-1954 read as they always did.
        (true, None) => format!("{person} passed {passed} at revision {}. The rebuild {candidate} makes the same change \
            against its own base, apart from the lines that resolve the rebase's conflicts, so that pass carries over.{came_back}",
            pass.revision),
        (false, None) => format!("Asked again: {person} passed {passed} at revision {}, and the rebuild {candidate} changed \
            the work beyond resolving the rebase's conflicts. The range-diff shows only what changed since that pass.{came_back}",
            pass.revision),
        (true, Some(b)) => format!("{person} passed {passed} on base {} at revision {}. The rebuild {candidate} on base {} \
            makes the same change to the paths routed to {person}: the same patch-id, or only the lines that resolve the \
            rebase's conflicts, so that pass carries over.{came_back}", b.approved, pass.revision, b.candidate),
        (false, Some(b)) => {
            let files = if changed.is_empty() { String::new() } else { format!(" Changed since that pass: {}.", changed.join(", ")) };
            format!("Asked again: {person} passed {passed} on base {} at revision {}, and the rebuild {candidate} on base {} \
                changed what {person} approved beyond resolving the rebase's conflicts.{files} The range-diff shows only what \
                changed since that pass.{came_back}", b.approved, pass.revision, b.candidate)
        }
    };
    item.reason = Some(format!("{}{shown}", format_reason(step, &text, None)));
    if unchanged {
        pass.passed = Some(passed);
        pass.evidence = evidence.clone();
        pass.returned = None;
        pass.compared = None;
        item.passes.insert(step.into(), pass);
        Ok(Some(evidence))
    } else {
        pass.compared = Some(candidate.into());
        item.passes.insert(step.into(), pass);
        Ok(None)
    }
}
