//! Which runs a publication reaches (ov-1906). A run restarts only when the step it is in changed, or when its state
//! means nothing under the new definition. Everything else waits for the run to get there: limits, models, routes,
//! gates and steps ahead. docs/publication-changes.md has the table, field by field.
use super::{Definition, Item, Phase, Progression, Reviewer, StageKind, digest};
use farcooler_protocol::workflow_config::AdapterConfiguration;
use farcooler_store::workflow_publication::Configuration;
use farcooler_workflow::Stage;

/// The steps `item` runs under `configuration`: its landing group's, or the ticket's own.
fn definition_of(configuration: &Configuration, item: &Item) -> Option<Definition> {
    match &item.group_of {
        Some(group) => configuration.definition.group_definition(&group.name),
        None => Some(configuration.definition.clone()),
    }
}

/// What running `stage` does under `adapter`: its own operation, and the parts of the adapter it runs. Every step
/// names the whole adapter by digest, so that digest says nothing of which step changed.
fn work(stage: &Stage, adapter: Option<&AdapterConfiguration>) -> String {
    let operation = &stage.operation;
    let Some(AdapterConfiguration::Coding(c)) = adapter else { return digest(operation) };
    let mut arguments = operation.arguments.clone();
    if let Some(first) = arguments.first_mut().filter(|first| **first == c.pin()) { first.clear(); }
    let command = |index: Option<usize>| index.and_then(|index| c.checks.get(index));
    let target = digest(&(&c.landing_ref, &c.landing));
    let parts = match &stage.kind {
        StageKind::Build => digest(&c.harness),
        StageKind::Check | StageKind::Run => digest(&command(arguments.get(1).and_then(|i| i.parse().ok()))),
        StageKind::Review(Reviewer::Agent) => digest(&(&c.harness, command(arguments.get(2)
            .and_then(|text| crate::review_agent::ReviewOptions::read(text)).and_then(|options| options.check)))),
        StageKind::Review(Reviewer::Dispatch) => digest(&c.reviewer),
        StageKind::Provision | StageKind::Land | StageKind::Fold | StageKind::Push | StageKind::PushCandidate => target,
        StageKind::Ci | StageKind::AwaitCi | StageKind::RerunCi | StageKind::AwaitBase => digest(&(&c.ci, target)),
        StageKind::PushBranch | StageKind::OpenPr | StageKind::PrReady | StageKind::AwaitPr => digest(&(&c.pull_request, target)),
        // These run nothing: their operation is all there is.
        StageKind::Review(Reviewer::Person(_) | Reviewer::Orchestrator(_)) | StageKind::Route | StageKind::Join { .. }
            | StageKind::Tracker => String::new(),
        StageKind::Action(_) | StageKind::Evaluate(_) => digest(c),
    };
    digest(&(&operation.adapter_version, arguments, &operation.environment, parts))
}

/// Where the run's branch was cut from and lands. A branch made for one target is no work on another.
fn target(adapter: Option<&AdapterConfiguration>) -> Option<[String; 2]> {
    adapter.map(|AdapterConfiguration::Coding(c)|
        [digest(&(&c.repository, &c.landing_ref)), digest(&c.landing.as_ref().map(|l| (&l.repository, &l.target)))])
}

/// Whether `item` goes on at `stage` on an approval it was given there: it waits for a slot, runs, or waits out a
/// provider outage (ov-1686), after which it starts again without asking.
fn approved(item: &Item, stage: &Stage) -> bool {
    matches!(stage.progression, Progression::AwaitApproval { .. }) && (item.phase == Phase::Running || item.outage_wait().is_some())
}

/// Whether `item` is inside its step: something of the old step has run or been decided. `busy` is an operation in
/// flight. A step that only waits for a slot isn't started: it is asked for again and runs as now published. One a
/// person approved is, as the approval was for what the step did then.
fn started(item: &Item, stage: &Stage, busy: bool) -> bool {
    busy || item.phase == Phase::WaitingReview || item.ci_retry.is_some() || approved(item, stage)
}

/// Why `item`, on `previous`, can't go on under `current`, in a sentence. `None`: it carries on from where it is.
pub(in crate::workflow_runtime) fn restart_reason(previous: &Configuration, current: &Configuration, item: &Item, busy: bool) -> Option<String> {
    if target(previous.adapter.as_ref()) != target(current.adapter.as_ref()) {
        return Some("The repository or landing target this run's branch was made for changed.".into());
    }
    let old = definition_of(previous, item)?;
    let Some(new) = definition_of(current, item) else {
        return Some("The landing group this run belongs to is no longer in the workflow.".into());
    };
    if let Some(group) = &item.group_of
        && previous.definition.groups.get(&group.name).map(|g| &g.exclusive) != current.definition.groups.get(&group.name).map(|g| &g.exclusive) {
        return Some("The resource this landing group holds changed.".into());
    }
    if old.schema != new.schema { return Some("The workflow's schema changed, and a run's counts follow its schema.".into()); }
    let was = old.stages.get(item.stage)?;
    let place = |id: &str| new.stages.iter().position(|s| s.id == id);
    let Some(now) = place(&was.id) else {
        return Some(format!("Step {}, which this run was in, is no longer in the workflow.", was.id));
    };
    let changed = |was: &Stage, now: &Stage| was.kind != now.kind || was.progression != now.progression
        || work(was, previous.adapter.as_ref()) != work(now, current.adapter.as_ref());
    let next = &new.stages[now];
    // A review has rejected this commit, and the run goes back once the others have reported (ov-2054). Nothing of it
    // can land, so no answer given on it by a step that changed is one the run rests on: the next commit meets the new
    // step. Starting over would only drop the round.
    let going_back = !item.rejections.is_empty();
    // An approval also named the agent it was given for.
    let approved_model_gone = approved(item, was)
        && item.models.get(&was.id).is_some_and(|model| !new.models.get(&was.id).is_some_and(|list| list.contains(model)));
    if was.kind != next.kind || was.progression != next.progression || approved_model_gone
        || !going_back && started(item, was, busy) && changed(was, next) {
        return Some(format!("Step {} changed while this run was in it.", was.id));
    }
    // The step in flight at the publication has ended, and the run went on past it on its old answer. A run the
    // step sent back, or that tries it again, meets the new one by itself.
    if !going_back && let Some((index, step)) = item.changed_step.as_ref().and_then(|id| old.stages.iter().enumerate().find(|(_, s)| &s.id == id))
        && index < item.stage && place(&step.id).is_none_or(|at| changed(step, &new.stages[at])) {
        return Some(format!("Step {} changed while this run was in it.", step.id));
    }
    // Both workflows ask for this step and the run would get it from neither.
    if let Some(skipped) = old.stages[item.stage + 1..].iter().find(|s| place(&s.id).is_some_and(|at| at < now)) {
        return Some(format!("Step {} now comes before {}, where this run is, so the run would miss it.", skipped.id, was.id));
    }
    if let Some(step) = item.back_edges.keys().find(|step| place(step).is_none()) {
        return Some(format!("This run was sent back by step {step}, which is no longer in the workflow."));
    }
    if let Some(rejection) = item.rejections.iter().find(|r| place(&r.step).is_none()) {
        return Some(format!("Step {}, which asked this run for changes, is no longer in the workflow.", rejection.step));
    }
    if item.ci_retry.as_ref().is_some_and(|r| r.policy != farcooler_workflow::SETUP_RERUN && !new.policies.contains_key(&r.policy)) {
        return Some(format!("The CI rerun rule this run is using at step {} is no longer in the workflow.", was.id));
    }
    None
}
