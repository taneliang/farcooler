//! One review round for all of a ticket's reviewers (ov-2054). A rejection is kept while the other agent reviews the
//! ticket's files call for judge the same commit; then the ticket goes back once, with one list grouped by reviewer.
//!
//! Nothing here can take a rejected commit past its reviews: with a rejection kept, a run may only enter another review
//! of the same round, or a route step that can still lead to one. Anywhere else it goes back.
use super::*;

/// The first line of a list from more than one reviewer.
const HEADING: &str = "reviewers requested changes on this commit. Close all of these before you commit; each reviewer's full finding is on the ticket.";

/// After every step of the run. Rejections are of one commit, so whatever gives the run another, or none, ends their
/// round. While it is open the card says who has asked for changes, and that others are still to report.
pub(super) fn settle(item: &mut Item) {
    let Some(first) = item.rejections.first() else { return };
    if item.candidate.as_ref() != Some(&first.evidence.candidate) { item.rejections.clear(); return; }
    if item.reason.is_some() || !matches!(item.phase, Phase::Running | Phase::Blocked) { return; }
    let names: Vec<&str> = item.rejections.iter().map(|r| r.step.as_str()).collect();
    let note = format!("{} requested changes. The ticket goes back once the other reviews of this commit have reported.", names.join(", "));
    item.reason = Some(format_reason(&item.definition.stages[item.stage].id, &note, None));
}

/// The steps that belong to a round whose rejections go to `back`: agent reviews that reject to there too, and the
/// routes that can lead forward to one.
fn round_steps(definition: &Definition, back: &Target) -> Vec<bool> {
    let stages = &definition.stages;
    let mut inside = vec![false; stages.len()];
    for index in (0..stages.len()).rev() {
        let stage = &stages[index];
        inside[index] = stage.progression == Progression::Automatic && match stage.kind {
            StageKind::Review(Reviewer::Agent) => stage.routes.get("rejected") == Some(back),
            StageKind::Route => stage.routes.values().any(|target| matches!(target, Target::Step(to)
                if stages.iter().position(|s| &s.id == to).is_some_and(|to| to > index && inside[to]))),
            _ => false,
        };
    }
    inside
}

/// Whether `target`, from where the run is, is still inside the round its first rejection opened.
fn stays(item: &Item, target: &Target) -> bool {
    let Some(back) = item.rejections.first().and_then(|first| item.definition.stages.iter().find(|s| s.id == first.step))
        .and_then(|stage| stage.routes.get("rejected")) else { return false };
    let Target::Step(to) = target else { return false };
    item.definition.stages.iter().position(|s| &s.id == to)
        .is_some_and(|to| to > item.stage && round_steps(&item.definition, back)[to])
}

/// Take a review's rejection. `broken` is the reviewer's word that the change doesn't work at all, which sends it back
/// at once. `None` is an event from before ov-2054, which always did. A review whose rejection doesn't go back to an
/// earlier step has no round to share, so its route decides alone.
pub(super) fn rejected(item: &mut Item, id: &str, input: &Input, rejection: Rejection, broken: Option<bool>, out: Out)
    -> Result<(), Refusal>
{
    let shared = item.definition.schema == 2 && item.group_of.is_none()
        && item.definition.stages[item.stage].kind == StageKind::Review(Reviewer::Agent)
        && is_back_edge(item, &target_of(item, "rejected"));
    if !shared || broken.is_none() && item.rejections.is_empty() {
        finish(item, id, input, false, &rejection.evidence, Some(&rejection.summary), out)?;
        if item.phase == Phase::Failed && item.rescope_wait().is_none() {
            describe_failure(item, &rejection.summary, Some(&rejection.receipt));
        }
        return Ok(());
    }
    let evidence = rejection.evidence.clone();
    item.rejections.push(rejection);
    if broken == Some(true) { return go_back(item, id, input, None, out); }
    // On to what follows a pass, as far as the next review of this commit. `take_route` ends the round where none is left.
    let next = target_of(item, "passed");
    take_route(item, id, input, ("passed", Some(&evidence)), next, None, out)
}

/// Whether the run is at a later step of a round a rejection opened. A run going back is at the rejecting step or before.
pub(super) fn open(item: &Item) -> bool {
    item.rejections.first().is_some_and(|first| item.candidate.as_ref() == Some(&first.evidence.candidate)
        && item.definition.stages.iter().position(|s| s.id == first.step).is_some_and(|at| at < item.stage))
}

/// With a rejection kept, whether a step's answer ends the round rather than taking its route.
pub(super) fn ends(item: &Item, target: &Target) -> bool { !item.rejections.is_empty() && !stays(item, target) }

/// End the round: the run takes the first rejecting review's way back, once, with every reviewer's findings. That spends
/// one review round and one of that review's send-backs. `unheard` is a step of the round that failed without an answer.
pub(super) fn go_back(item: &mut Item, id: &str, input: &Input, unheard: Option<&str>, out: Out) -> Result<(), Refusal> {
    let first = item.rejections.first().ok_or(Refusal::Invalid)?.clone();
    item.stage = item.definition.stages.iter().position(|s| s.id == first.step).ok_or(Refusal::Definition)?;
    item.failure = None;
    item.reason = None;
    let brief = grouped(&item.rejections, unheard);
    let target = target_of(item, "rejected");
    leave(item, id, input, ("rejected", Some(&first.evidence)), target, Some(&brief), out)?;
    if item.phase == Phase::Failed && item.rescope_wait().is_none() { describe_failure(item, &brief, Some(&first.receipt)); }
    // A run stopped for a re-scope keeps them: its open items are read from each reviewer.
    if !item.rescope_due() { item.rejections.clear(); }
    Ok(())
}

/// A send-back by the orchestrator, or a restart by a publication, while a round is open: its reason, then what the
/// reviews had asked for. The round ends there, and counts as one.
pub(super) fn sent_back(item: &mut Item, reason: &str) -> String {
    if item.rejections.is_empty() { return reason.to_owned(); }
    item.review_rounds = item.review_rounds.saturating_add(1);
    let list = grouped(&std::mem::take(&mut item.rejections), None);
    bounded(&format!("{reason}\n\n{list}"), MAX_REWORK_REASON_BYTES)
}

/// One list, grouped by reviewer. One reviewer's finding is left exactly as written.
fn grouped(rejections: &[Rejection], unheard: Option<&str>) -> String {
    let unheard = unheard.map_or(String::new(), |step| format!("\n\nThe {step} step failed without an answer on this commit, so its review may still ask for changes."));
    let heading = match rejections {
        [_] => String::new(),
        all => format!("{} {HEADING}", all.len()),
    };
    let label = |r: &Rejection| if rejections.len() == 1 { String::new() } else { format!("\n\n{}:\n", r.step) };
    let fixed = heading.len() + unheard.len() + rejections.iter().map(|r| label(r).len()).sum::<usize>();
    let sizes: Vec<usize> = rejections.iter().map(|r| r.summary.trim().len()).collect();
    let share = fair_share(&sizes, MAX_REWORK_REASON_BYTES.saturating_sub(fixed)).max(3);
    let list: String = rejections.iter().map(|r| format!("{}{}", label(r), bounded(r.summary.trim(), share))).collect();
    bounded(&format!("{heading}{list}{unheard}"), MAX_REWORK_REASON_BYTES)
}

/// The most each of `sizes` may take so that together they fit `room`: short ones leave what they don't use to the rest.
fn fair_share(sizes: &[usize], mut room: usize) -> usize {
    let mut sizes = sizes.to_vec();
    sizes.sort_unstable();
    for (index, size) in sizes.iter().enumerate() {
        let share = room / (sizes.len() - index);
        if *size > share { return share; }
        room -= size;
    }
    sizes.last().copied().unwrap_or(0)
}

/// Count a review's "changes requested" on a ticket's run (ov-1978). The third stops the run at that review, waiting
/// for a re-scope with its open items on its line, and answers true: sending it back again is the loop this ends.
/// A review with no build before it can't be re-scoped, so its own route and limit decide (ov-2029).
pub(super) fn count_review_round(item: &mut Item, id: &str, evidence: Option<&Evidence>) -> bool {
    if item.group_of.is_some() { return false; }
    item.review_rounds = item.review_rounds.saturating_add(1);
    if item.review_rounds < RESCOPE_AFTER_ROUNDS || item.review_build().is_none() { return false; }
    let cause = rescope_cause(id, RescopeWhy::Rounds(item.review_rounds), &item.open_items());
    fail(item, &cause, evidence);
    item.failure = Some(cause);
    true
}

/// A gate out of send-backs stops the run for a re-scope too (ov-2029): a retry there gave the gate a fresh allowance,
/// which is how ov-1760 went round again after its design limit. A ticket in a landing group keeps the plain failure,
/// and so does a review with no build to be re-scoped to.
pub(super) fn fail_review_limit(item: &mut Item, id: &str, limit: u8, evidence: Option<&Evidence>) {
    let cause = if item.group_of.is_none() && item.review_build().is_some() { rescope_cause(id, RescopeWhy::Limit(limit), &item.open_items()) }
        else { review_limit_cause(limit) };
    fail(item, &cause, evidence);
    item.failure = Some(cause);
}
