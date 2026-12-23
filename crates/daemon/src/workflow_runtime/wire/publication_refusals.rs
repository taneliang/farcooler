//! Why `workspace set-workflow` refused, and what gets the change published instead (ov-1703).
//!
//! Every other engine error reaches a client as `not-found`, which told an orchestrator nothing about a changed
//! landing remote. A refusal here names the field or the rule, never a path, a URL or a value from the file: a
//! remote's URL can carry a token, and these sentences reach every client.
use super::*;
use farcooler_core::DomainError;
use farcooler_protocol::{workflow_commands::Mutation, workflow_config::{AdapterConfiguration, CodingLanding}};
use farcooler_store::{workflow::WorkflowError, workflow_publication::{Configuration, Difference, first_difference}};

/// The way through for a change only a person may make.
const DRAFT: &str = "File it with `farcooler workspace workflow-draft <workspace> --file <bundle.json> --reason \"<why>\"`, \
    and a person approves it on the board.";
const CORRECT: &str = "Correct it in the file, then run set-workflow again.";

pub(crate) const RESERVED: &str = "The owner reserved publishing this workspace's workflow to a person. \
    File the change with `farcooler workspace workflow-draft`, and a person approves it on the board.";
pub(crate) const NO_REASON: &str = "An orchestrator's publication needs a reason of at most 4,096 bytes on --reason, \
    with no control characters. Add one and run set-workflow again.";
pub(crate) const UNKNOWN_PIN: &str = "--expected-pin names a workflow this runner doesn't have. \
    Pass the pin under `configuration` in `farcooler workflow get <workspace>`.";
const NOT_A_PUBLISHER: &str = "Only the owner or this workspace's own orchestrator sets its workflow. The workspace's \
    lead, a Maintainer or the orchestrator can file the change with `farcooler workspace workflow-draft` instead, and a \
    person approves it on the board.";
const UNKNOWN_CALLER: &str = "The runner couldn't tell which terminal this command came from, so it can't tell whether \
    you may set this workflow. Run it in the orchestrator's own terminal, not detached with nohup or &.";

// Rules the engine refuses a publication by, worded in `rule`.
pub(in crate::workflow_runtime) const AUTHORITY_CHANGED: &str = "workflow caller authority changed";
pub(in crate::workflow_runtime) const HIDDEN_VALUE: &str = "the adapter's environment holds hidden values";
pub(in crate::workflow_runtime) const OTHER_REPOSITORY: &str = "configuration belongs to another repository";
pub(in crate::workflow_runtime) const NO_ADAPTER: &str = "coding definition requires versioned configuration";
pub(in crate::workflow_runtime) const SLOW_GIT: &str = "publication identity check timed out";

/// Dispatch's refusal of a caller who doesn't set workflows, in words.
pub(crate) fn not_a_publisher(error: DomainError) -> DomainError {
    match error {
        DomainError::ScopeDenied { needed: "known caller" } => DomainError::denied(UNKNOWN_CALLER),
        DomainError::ScopeDenied { needed: "owner" | "workspace orchestrator" } | DomainError::NotYours { .. } => DomainError::denied(NOT_A_PUBLISHER),
        other => other,
    }
}

/// A command the runner couldn't read at all, by the rule it broke (`workflow_commands::parse`).
pub(crate) fn unreadable(rule: &str) -> DomainError {
    DomainError::refused(format!("The runner couldn't read this workflow command: {rule}. A workflow file holds at most \
        60 KiB, and only fields this runner's version knows. Shorten it, or update Far Cooler on this machine and the runner."))
}

/// The engine's refusal of a publication or its preview.
pub(crate) fn refusal(error: Error) -> DomainError {
    let said = match error {
        Error::Domain(refused) => return refused,
        Error::Refused(AUTHORITY_CHANGED) => return DomainError::denied("What you may publish changed while this command \
            waited, so nothing was published. Run set-workflow again: it says what the change needs now."),
        Error::Refused(why) => rule(why),
        Error::Validation(why) => rule(&why),
        changed @ Error::Changed { .. } => format!("The workflow file isn't valid: {}. Run `farcooler workspace re-pin \
            <workspace> --out <file>` to pin the files as they are now, then publish what it writes.", changed.validation_rule()),
        Error::Store(WorkflowError::IdentityConflict) =>
            "That --command-id was already used for a different command. Send this one with a new --command-id.".into(),
        Error::Store(WorkflowError::Oversized) => return unreadable("oversized workflow command"),
        other => {
            tracing::warn!(error = %other, "a workflow publication failed");
            "The runner couldn't read or save the workflow, so this wasn't published. Try again, and if it fails again \
                read the reason in the runner's log.".into()
        }
    };
    DomainError::refused(said)
}

/// A rule the file or the command broke, with what to do about it.
fn rule(why: &str) -> String {
    match why {
        "runtime inbox closed" => return "The runner's workflow engine isn't taking commands, so this wasn't published. \
            It may be restarting: try again in a moment.".into(),
        "runtime reply closed" => return "The runner's workflow engine stopped before it answered, so this may have been \
            published. Send the same command again: one --command-id publishes once.".into(),
        "invalid command id" => return "--command-id must be 1 to 100 letters, digits or any of `-_:./`. \
            Send this with another one.".into(),
        "oversized command" => return "The workflow is larger than the 60 KiB the engine takes. Shorten it, then run \
            set-workflow again.".into(),
        "invalid publication reason" => return "--reason must be 1 to 4,096 bytes with no control characters. Change it, or \
            leave it out if you're the owner.".into(),
        HIDDEN_VALUE => return "The adapter's environment holds `(hidden)` in place of real values, and publishing it would \
            replace them. The owner can export the real ones with `farcooler workflow bundle <workspace>`: publish from that.".into(),
        OTHER_REPOSITORY => return "The adapter's `repository` isn't the one this workspace belongs to. Name the \
            runner's checkout of this workspace's repository, or publish to a workspace of the other one.".into(),
        NO_ADAPTER => return "This definition has coding steps but the file has no `adapter`, which says what they run. \
            Start from `farcooler workflow bundle <workspace>`, which has both.".into(),
        "unsupported or altered pinned adapter" => return "A tracker step's `operation` was changed, and without an \
            `adapter` it can't be. Put the step's operation back, then run set-workflow again.".into(),
        SLOW_GIT => return "Git took more than 5 seconds to check the adapter's `base` and branches, so this wasn't \
            published. The runner may be busy: try again.".into(),
        _ => {}
    }
    let way = if why.contains("must match the adapter pin") || why.contains("must hold the adapter landing target") {
        // A changed adapter has a new pin, and a changed landing a new lock: the refusal gives the value.
        "The adapter changed and the steps still name the old one. Put the value given here in every step or group that \
            holds the old one, then run set-workflow again. `farcooler workspace workflow-draft --file` fills them in for you.".to_string()
    } else if why.contains("isn't a commit") || why.contains("isn't a branch") || why.contains("doesn't contain base") {
        "Fetch in that repository, or name a commit and branch it has, with the base on the branch. Then run set-workflow again.".into()
    } else if why.contains("decider who isn't on this runner") {
        "Name `owner`, `role:maintainer` or a member who is on this runner, then run set-workflow again.".into()
    } else {
        CORRECT.into()
    };
    format!("The workflow file isn't valid: {why}. {way}")
}

/// A publication's refusal in its receipt, which a retry with the same --command-id is answered from again.
pub(in crate::workflow_runtime) fn refused_receipt(refusal: &Refusal) -> String {
    match refusal {
        Refusal::Stale => "The board or its published workflow changed after this command was prepared. Read `farcooler \
            workflow get <workspace>` again, then send it with a new --command-id and the --revision, --epoch and \
            --expected-pin it shows.".into(),
        Refusal::Definition => format!("The workflow file's definition isn't valid. {CORRECT} Use a new --command-id."),
        other => format!("The engine refused the publication ({other:?}). Read `farcooler workflow get <workspace>`, then \
            send it with a new --command-id."),
    }
}

/// Why `expected`, the pin a publication replaces, isn't the published workflow's.
pub(crate) fn wrong_pin(current: Option<&str>, expected: Option<&str>) -> Option<String> {
    match (current, expected) {
        (current, expected) if current == expected => None,
        (Some(current), None) => Some(format!("This workspace already has a workflow, and --expected-pin says which one you \
            are replacing. If you started from the published one, add --expected-pin {current}.")),
        (Some(current), Some(_)) => Some(format!("Another workflow was published since the one --expected-pin names. Make your \
            change to the published one (`farcooler workflow bundle <workspace>`), then pass --expected-pin {current}.")),
        (None, _) => Some("This workspace has no published workflow, so there is none to replace. Leave out --expected-pin.".into()),
    }
}

/// Why a publication prepared against an earlier board can't be judged against this one.
pub(in crate::workflow_runtime) fn out_of_date(state: &State, mutation: &Mutation, current: Option<&str>, expected: Option<&str>) -> Option<String> {
    wrong_pin(current, expected).or_else(|| (state.revision != mutation.revision || state.epoch != mutation.epoch).then(||
        format!("The board changed after this command was prepared. Run it again with --revision {} --epoch {}.",
            state.revision, state.epoch)))
}

/// What an orchestrator's publication changes that only a person may, and how to ask one. `previous` are the
/// configurations it could count as replacing: the closest one names the change.
pub(crate) fn needs_a_person(previous: [Option<&Configuration>; 2], definition: &Definition, adapter: Option<&AdapterConfiguration>) -> String {
    let Some(change) = previous.into_iter().flatten().map(|p| changes(p, definition, adapter)).min_by_key(Vec::len) else {
        return format!("This is the workspace's first workflow that runs commands, which needs a person. {DRAFT}");
    };
    let what = match &change[..] {
        [] => "what the workflow runs".into(),
        [one] => one.clone(),
        [most @ .., last] => format!("{} and {last}", most.join(", ")),
    };
    format!("This changes {what}, which needs a person. {DRAFT}")
}

fn changes(previous: &Configuration, definition: &Definition, adapter: Option<&AdapterConfiguration>) -> Vec<String> {
    match first_difference(Some(previous), definition, adapter) {
        None => vec![],
        Some(Difference::Environment(step)) => vec![format!("the environment of step {step:?}")],
        Some(Difference::Step(step)) =>
            vec![format!("what step {step:?} runs, which agents it may start, or the approvals and reviews before it")],
        Some(Difference::Adapter) => match (&previous.adapter, adapter) {
            (Some(AdapterConfiguration::Coding(old)), Some(AdapterConfiguration::Coding(new))) => adapter_changes(old, new),
            _ => vec!["the adapter, by adding or removing it".into()],
        },
    }
}

fn adapter_changes(old: &CodingConfig, new: &CodingConfig) -> Vec<String> {
    // Named in full, so a new field can't be left out of the refusal.
    let CodingConfig { security_reviews, repository, base, landing_ref, landing, pull_request, harness, checks, reviewer, ci,
        dependency_seed } = new;
    let landing_what = match (&old.landing, landing) {
        (Some(CodingLanding { repository: was, .. }), Some(CodingLanding { repository: now, .. })) if was == now => "the landing settings",
        _ => "the landing remote",
    };
    [
        (&old.landing != landing, landing_what),
        (&old.repository != repository, "the repository"),
        (&old.base != base, "the base commit"),
        (&old.landing_ref != landing_ref, "the landing branch"),
        (&old.pull_request != pull_request, "the pull request settings"),
        (&old.harness != harness, "the agent harness or its hooks"),
        (&old.checks != checks, "the check commands or their environment"),
        (&old.reviewer != reviewer, "the reviewer"),
        (&old.ci != ci, "the CI settings"),
        (&old.security_reviews != security_reviews, "the required security reviews"),
        (&old.dependency_seed != dependency_seed, "the dependency seed command"),
    ].into_iter().filter(|(changed, _)| *changed).map(|(_, what)| what.to_string()).collect()
}
