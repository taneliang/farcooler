//! ov-1977: every stop for a person names its reason, who decides, and the choices.
//!
//! A card waits on a person in `needs_decision`. What it waits for is its **wait line**: the card's latest
//! QUESTION nobody has answered yet, whose body is the reason, whose `extra.decider` names who decides
//! (`owner`, `member:<handle>`, …) and whose `extra.options` are the choices (`farcooler task ask --decider
//! --option`). A move into `needs_decision` without one is refused (`refuse_without`), so Needs you never
//! lists a card that says nothing about why it is there (ov-1922: 11 cards sat there with nothing to read).
use farcooler_core::{DomainError, Result};
use crate::models::{NoteKind, TaskNote, TaskStatus};

/// A stop's reason, who decides it, and the choices.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitLine {
    pub reason: String,
    pub decider: String,
    pub options: Vec<String>,
}

impl WaitLine {
    /// The line as a Needs you row reads it: the reason's first line, then who decides between which choices,
    /// on one line, because a row shows the first. The rest of the reason follows for the open item.
    pub fn row_text(&self) -> String {
        let mut lines = self.reason.lines().map(str::trim).skip_while(|l| l.is_empty());
        let first = lines.next().unwrap_or_default();
        let rest = lines.collect::<Vec<_>>().join("\n").trim().to_string();
        let line = format!("{first} · {} decides: {}", self.decider, self.options.join(" or "));
        if rest.is_empty() { line } else { format!("{line}\n\n{rest}") }
    }
}

/// The wait line a QUESTION note carries, if it carries all three parts.
pub fn of_note(note: &TaskNote) -> Option<WaitLine> {
    if note.kind != NoteKind::Question { return None; }
    let reason = note.body.trim();
    let decider = note.extra.get("decider").and_then(|d| d.as_str()).map(str::trim).unwrap_or_default();
    let options: Vec<String> = note.extra.get("options").and_then(|o| o.as_array()).into_iter().flatten()
        .filter_map(|o| o.as_str()).map(str::trim).filter(|o| !o.is_empty()).map(str::to_string).collect();
    (!reason.is_empty() && !decider.is_empty() && !options.is_empty())
        .then(|| WaitLine { reason: reason.to_string(), decider: decider.to_string(), options })
}

/// Refuse a move of `task` into `needs_decision` when the card has no wait line (ov-1977). Any other
/// move, and a move of a card already there, goes on.
pub fn refuse_without(store: &crate::Store, task: uuid::Uuid, to: TaskStatus) -> Result<()> {
    if to != TaskStatus::NeedsDecision { return Ok(()); }
    let card = store.get_task(task)?;
    if card.status == TaskStatus::NeedsDecision { return Ok(()); }
    let notes: Vec<TaskNote> = store.notes_for(task, None)?.into_iter()
        .filter(|n| matches!(n.kind, NoteKind::Question | NoteKind::Answer)).collect();
    // The card has not moved yet, so an answer since its last move would count against a question asked
    // before it; only an answer after the latest question settles it.
    let latest = notes.iter().rposition(|n| n.kind == NoteKind::Question);
    let open = latest.filter(|&q| !notes[q + 1..].iter().any(|n| n.kind == NoteKind::Answer && n.actor.is_person()));
    match open.map(|q| &notes[q]).and_then(of_note) {
        Some(_) => Ok(()),
        None => Err(DomainError::Conflict { what: "no_wait_line" }),
    }
}

/// An ANSWER written by a person (`user`, or a member, ov-707), not by an
/// agent or the orchestrator, which the runner records under its own actor
/// (ov-630).
fn is_a_persons_answer(note: &TaskNote) -> bool {
    note.kind == NoteKind::Answer && note.actor.is_person()
}

/// Whether a task in Needs Decision since `status_since` is still waiting on
/// its decision, and on which question: `Some(Some(q))` for its latest
/// QUESTION, `Some(None)` for none asked, `None` once answered. `notes` are
/// its QUESTION and ANSWER notes, oldest first.
///
/// Answered: a person's ANSWER (an agent's, ov-630, is not: it answers the
/// agent, not the person's item) after the latest QUESTION, or, with no
/// question, one since the task last moved. An answer only appends a note; the task stays
/// where the orchestrator left it. Needs you, the task notice composer and the
/// Board's summary all ask this, so they can't disagree (ov-94, ov-2039).
pub fn waiting_question(status_since: i64, notes: &[TaskNote]) -> Option<Option<&TaskNote>> {
    let asked = notes.iter().rposition(|n| n.kind == NoteKind::Question);
    let answered = match asked {
        Some(q) => notes[q + 1..].iter().any(is_a_persons_answer),
        None => notes.iter().any(|n| is_a_persons_answer(n) && n.at >= status_since),
    };
    (!answered).then(|| asked.map(|q| &notes[q]))
}

/// The wait line of a run the engine stops for a person, and a key naming that one stop (ov-1977). The
/// projection puts a run that failed, waits on an approval, is uncertain, or waits on a person's review in
/// `needs_decision` (`workflow_projection::place`); a card that arrives there says why, from the run itself:
/// the step it stopped at and the run's own reason. `None` for every other phase. The key changes when the
/// run stops again (another step, attempt, retry or phase), so each stop is asked once.
pub(crate) fn of_run(item: &farcooler_workflow::Item) -> Option<(WaitLine, String)> {
    use farcooler_workflow::{Phase, Progression, Reviewer, StageKind};
    let stage = item.definition.stages.get(item.stage);
    let step = stage.map_or("its step", |s| s.id.as_str());
    // The run's reason often starts with the step's name, which the line already says.
    let why = item.reason.as_deref().map(str::trim)
        .map(|r| r.strip_prefix(step).and_then(|r| r.strip_prefix(':')).map_or(r, str::trim)).filter(|r| !r.is_empty());
    let with = |said: String| match why { Some(why) => format!("{said}: {why}"), None => format!("{said}.") };
    let owner = || "owner".to_string();
    let (reason, decider, options): (String, String, &[&str]) = match item.phase {
        // A run its reviews sent back three times, or to a gate's limit, refuses a retry (ov-1978, ov-2029): its line
        // is the re-scope wait itself, open items included, and its choices are the only verbs that restart it.
        Phase::Failed if item.rescope_due() => {
            let limit = item.review_limit_failure();
            let wait = item.rescope_wait().or(limit.as_deref()).unwrap_or_default();
            (format!("{step}: {}", wait.strip_prefix(step).and_then(|w| w.strip_prefix(':')).map_or(wait, str::trim)), owner(),
                &["Re-scope", "Split", "Decline"])
        }
        Phase::Failed => (with(format!("The run failed at {step} and did not land")), owner(), &["Retry", "Send back", "Decline"]),
        Phase::Uncertain => (with(format!("The run is uncertain at {step}: what it did is unknown")), owner(), &["Resolve", "Cancel"]),
        Phase::WaitingApproval => {
            let principal = stage.and_then(|s| match &s.progression { Progression::AwaitApproval { principal } => Some(principal.clone()), _ => None });
            (with(format!("The run waits for approval to start {step}")), principal.unwrap_or_else(owner), &["Approve", "Decline"])
        }
        Phase::WaitingReview => match stage.map(|s| &s.kind) {
            Some(StageKind::Review(Reviewer::Person(person))) =>
                (with(format!("The run waits for {person}'s review at {step}")), person.clone(), &["Accept", "Send back"]),
            _ => return None,
        },
        _ => return None,
    };
    let key = format!("{}:{}:{}:{}:{}:{:?}", item.run, item.stage, item.iteration, item.attempt, item.retries, item.phase);
    Some((WaitLine { reason, decider, options: options.iter().map(|o| o.to_string()).collect() }, key))
}

#[cfg(test)]
#[path = "wait_line_tests.rs"]
mod tests;
