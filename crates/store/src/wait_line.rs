//! ov-1977: every stop for a person names its reason, who decides, and the choices.
//!
//! A card waits on a person in `needs_decision`. What it waits for is its **wait line**: the card's latest
//! QUESTION nobody has answered yet, whose body is the reason, whose `extra.decider` names who decides
//! (`owner`, `member:<handle>`, …) and whose `extra.options` are the choices (`farcooler task ask --decider
//! --option`). A move into `needs_decision` without one is refused (`refuse_without`), so Needs you never
//! lists a card that says nothing about why it is there (ov-1922: 11 cards sat there with nothing to read).
use farcooler_core::{DomainError, Result};
use crate::models::{Actor, NoteKind, TaskNote, TaskStatus};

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
    // An engine's stop is its run's, not a line a card may be moved on by hand with.
    let latest = notes.iter().rposition(|n| n.kind == NoteKind::Question && stop_of(n).is_none());
    let open = latest.filter(|&q| !notes[q + 1..].iter().any(is_a_persons_answer));
    match open.map(|q| &notes[q]).and_then(of_note) {
        Some(_) => Ok(()),
        None => Err(DomainError::Conflict { what: "no_wait_line" }),
    }
}

/// An ANSWER written by a person (`user`, or a member, ov-707), not by an
/// agent or the orchestrator, which the runner records under its own actor
/// (ov-630).
fn is_a_persons_answer(note: &TaskNote) -> bool {
    note.kind == NoteKind::Answer && note.actor.is_person() && !answers_a_stop(note)
}

/// Whether an ANSWER was given to a run's stop, which `stop` in its `extra` names: `task.note` writes it on words
/// said while the card shows one, and on the record of an option the engine took. It settles nothing else, so a
/// question the ticket had open before a run took it is still open once that run ends.
fn answers_a_stop(note: &TaskNote) -> bool { note.extra.get("stop").is_some() }

/// A QUESTION, as the row `n` of `task_notes`, that is the stop of a run its card no longer has: SQL, for every read
/// that picks a card's question. The engine writes a stop's question on every card its run carries, and a ticket
/// handed back at rest keeps the note, not the wait. While a run has the card, the engine's latest stop on it is the
/// one that run makes, because every command that changes it asks (`workflow_projection::project`).
pub(crate) const STOP_IS_OVER: &str = "(n.kind = 'question' AND n.actor = 'runner' AND json_extract(n.extra, '$.stop') IS NOT NULL
    AND (NOT EXISTS (SELECT 1 FROM workflow_owned_items o WHERE o.task_id = n.task_id)
        OR EXISTS (SELECT 1 FROM engine_stage_tickets r WHERE r.task_id = n.task_id)))";

/// Whether a task in Needs Decision since `status_since` is still waiting on
/// its decision, and on which question: `Some(Some(q))` for its latest
/// QUESTION, `Some(None)` for none asked, `None` once answered. `notes` are
/// its QUESTION and ANSWER notes, oldest first, as `Store::questions_and_answers`
/// reads them: without the stops of a run the card no longer has, so any stop
/// among them says a run still waits.
///
/// **A run's own stop is never answered by a note** (ov-2171): only its run moving settles it, which moves the card
/// or asks the next stop's question. A person's option on it runs the engine's action (the daemon's `wait_answer`),
/// so words that did nothing leave the card where it was. That holds too when somebody asked something else on the
/// card since and was answered: the run still waits.
///
/// Answered, for any other question: a person's ANSWER (an agent's, ov-630, is not: it answers the
/// agent, not the person's item) after the latest QUESTION, or, with no
/// question, one since the task last moved. An answer only appends a note; the task stays
/// where the orchestrator left it. Needs you, the task notice composer and the
/// Board's summary all ask this, so they can't disagree (ov-94, ov-2039).
pub fn waiting_question(status_since: i64, notes: &[TaskNote]) -> Option<Option<&TaskNote>> {
    let asked = notes.iter().rposition(|n| n.kind == NoteKind::Question);
    let answered = match asked {
        Some(q) => stop_of(&notes[q]).is_none() && notes[q + 1..].iter().any(is_a_persons_answer),
        None => notes.iter().any(|n| is_a_persons_answer(n) && n.at >= status_since),
    };
    if !answered { return Some(asked.map(|q| &notes[q])); }
    notes.iter().rfind(|n| stop_of(n).is_some()).map(Some)
}

/// The run's stop a QUESTION asks about, when the engine itself asked it. `runner` is an actor no caller can claim,
/// so another's question with a `stop` of its own is an ordinary question.
pub fn stop_of(note: &TaskNote) -> Option<&str> {
    (note.kind == NoteKind::Question && note.actor == Actor::Runner)
        .then(|| note.extra.get("stop").and_then(|s| s.as_str())).flatten()
}

/// The answers a question offers, each as what answers it and what its button says. An engine's stop needs its
/// code with the words (`Answer`), so the button carries it and the words are what a person reads.
pub fn offered(question: &TaskNote) -> Vec<(String, String)> {
    let options = question.extra.get("options").and_then(|o| o.as_array()).into_iter().flatten().filter_map(|o| o.as_str());
    let stop = stop_of(question);
    let commit = question.extra.get("commit").and_then(|c| c.as_str());
    options.map(|o| (stop.map_or_else(|| o.to_string(), |stop| format!("{o} {}", code(stop, commit))), o.to_string())).collect()
}

/// How much of a commit an answer names and a line shows.
const COMMIT_SHOWN: usize = 12;
const STOP_SHOWN: usize = 8;

/// What binds an answer to what was on screen: the commit a gate asks about, when it has one, and the one stop.
fn code(stop: &str, commit: Option<&str>) -> String {
    let stop = farcooler_workflow::digest(&stop);
    let stop = &stop.rsplit(':').next().unwrap_or_default()[..STOP_SHOWN];
    match commit { Some(commit) => format!("{}-{stop}", shown(commit)), None => stop.to_string() }
}
fn shown(commit: &str) -> &str { commit.get(..COMMIT_SHOWN).unwrap_or(commit) }

/// One of the options an engine's stop offers, as an answer's words name it: the option, and the code its button
/// carried. `None` for any other words, which are a reply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer { pub option: &'static str, code: Option<String> }

/// Whether an answer is for what its run waits on now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bound { Here, NoCode, NewerCommit, MovedOn }

impl Answer {
    pub fn read(words: &str) -> Option<Answer> {
        let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
        OPTIONS.into_iter().find_map(|option| {
            let rest = words.get(option.len()..).filter(|_| words[..option.len()].eq_ignore_ascii_case(option))?;
            if rest.is_empty() { return Some(Answer { option, code: None }); }
            let code = rest.strip_prefix(' ')?.to_ascii_lowercase();
            let hex = |s: &str, len: usize| s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit());
            let reads = match code.split_once('-') {
                Some((commit, stop)) => hex(commit, COMMIT_SHOWN) && hex(stop, STOP_SHOWN),
                None => hex(&code, STOP_SHOWN),
            };
            reads.then_some(Answer { option, code: Some(code) })
        })
    }
    /// Whether it carries a stop's code, which only an engine's button gives it.
    pub fn is_coded(&self) -> bool { self.code.is_some() }
    pub fn bound_to(&self, stop: &Stop) -> Bound {
        let Some(said) = self.code.as_deref() else { return Bound::NoCode };
        if said == code(&stop.key, stop.commit.as_deref()) { return Bound::Here; }
        match (said.split_once('-'), stop.commit.as_deref()) {
            (Some((then, _)), Some(now)) if then != shown(now) => Bound::NewerCommit,
            _ => Bound::MovedOn,
        }
    }
}

/// Every option `of_run` offers. Each runs one engine action (the daemon's `wait_answer`).
const OPTIONS: [&str; 9] = [ACCEPT, SEND_BACK, RETRY, RESCOPE, SPLIT, DECLINE, APPROVE, RESOLVE, CANCEL_RUN];
pub const ACCEPT: &str = "Accept";
pub const SEND_BACK: &str = "Send back";
pub const RETRY: &str = "Retry";
pub const RESCOPE: &str = "Re-scope";
pub const SPLIT: &str = "Split";
pub const DECLINE: &str = "Decline";
pub const APPROVE: &str = "Approve";
pub const RESOLVE: &str = "Resolve";
pub const CANCEL_RUN: &str = "Cancel";

/// Whether an option ends the run, so a button for it says so.
pub fn ends_the_run(option: &str) -> bool { matches!(option, DECLINE | CANCEL_RUN) }

/// One stop a run made for a person: its line, a key naming this stop alone, where in the run it stopped (what the
/// key starts with), and the commit a gate asks about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stop { pub line: WaitLine, pub key: String, place: String, pub commit: Option<String> }

impl Stop {
    /// Whether `question` is the engine asking about this same stop, though in an earlier key: before another workflow
    /// was published, or by a release whose key was the place alone.
    pub fn was_asked_by(&self, question: &TaskNote) -> bool {
        stop_of(question).and_then(|key| key.strip_prefix(self.place.as_str())).is_some_and(|rest| rest.is_empty() || rest.starts_with(':'))
    }
}

/// The wait line of a run the engine stops for a person, and a key naming that one stop (ov-1977). The
/// projection puts a run that failed, waits on an approval, is uncertain, or waits on a person's review in
/// `needs_decision` (`workflow_projection::place`); a card that arrives there says why, from the run itself:
/// the step it stopped at and the run's own reason. `None` for every other phase. The key changes when the
/// run stops again (another step, attempt, retry, phase, commit or workflow), so each stop is asked once.
pub fn of_run(item: &farcooler_workflow::Item) -> Option<Stop> {
    use farcooler_workflow::{Phase, Progression, Reviewer, StageKind};
    let stage = item.definition.stages.get(item.stage);
    let step = stage.map_or("its step", |s| s.id.as_str());
    // The run's reason often starts with the step's name, which the line already says.
    let why = item.reason.as_deref().map(str::trim)
        .map(|r| r.strip_prefix(step).and_then(|r| r.strip_prefix(':')).map_or(r, str::trim)).filter(|r| !r.is_empty());
    let with = |said: String| match why { Some(why) => format!("{said}: {why}"), None => format!("{said}.") };
    let owner = || "owner".to_string();
    // What a gate decides about: a commit, not a ticket's or a tracker's stand-in for one.
    let commit = item.candidate.clone().filter(|c| matches!(item.phase, Phase::WaitingReview | Phase::WaitingApproval)
        && c.len() == 40 && c.bytes().all(|b| b.is_ascii_hexdigit())).map(|c| c.to_ascii_lowercase());
    let on = commit.as_deref().map(|c| format!(", on commit {}", shown(c))).unwrap_or_default();
    let (reason, decider, options): (String, String, &[&str]) = match item.phase {
        // A run its reviews sent back three times, or to a gate's limit, refuses a retry (ov-1978, ov-2029): its line
        // is the re-scope wait itself, open items included, and its choices are the only verbs that restart it.
        Phase::Failed if item.rescope_due() => {
            let limit = item.review_limit_failure();
            let wait = item.rescope_wait().or(limit.as_deref()).unwrap_or_default();
            (format!("{step}: {}", wait.strip_prefix(step).and_then(|w| w.strip_prefix(':')).map_or(wait, str::trim)), owner(),
                // A split narrows the ticket to what the last review left open, so with nothing written there is none.
                if item.open_items().is_empty() { &[RESCOPE, DECLINE] } else { &[RESCOPE, SPLIT, DECLINE] })
        }
        Phase::Failed => (with(format!("The run failed at {step} and did not land")), owner(),
            // A run that failed before its first build, or once it landed, has nothing to be sent back to.
            if item.has_a_build_to_send_back_to() { &[RETRY, SEND_BACK, DECLINE] } else { &[RETRY, DECLINE] }),
        Phase::Uncertain => (with(format!("The run is uncertain at {step}: what it did is unknown")), owner(), &[RESOLVE, CANCEL_RUN]),
        Phase::WaitingApproval => {
            let principal = stage.and_then(|s| match &s.progression { Progression::AwaitApproval { principal } => Some(principal.clone()), _ => None });
            (with(format!("The run waits for approval to start {step}{on}")), principal.unwrap_or_else(owner), &[APPROVE, DECLINE])
        }
        Phase::WaitingReview => match stage.map(|s| &s.kind) {
            Some(StageKind::Review(Reviewer::Person(person))) =>
                (with(format!("The run waits for {person}'s review at {step}{on}")), person.clone(), &[ACCEPT, SEND_BACK]),
            _ => return None,
        },
        _ => return None,
    };
    // The workflow too, as the engine's own commands name it: publishing another can change what a yes here starts.
    let place = format!("{}:{}:{}:{}:{}:{:?}", item.run, item.stage, item.iteration, item.attempt, item.retries, item.phase);
    let key = format!("{place}:{}:{}:{}", item.candidate.as_deref().unwrap_or_default(), item.pin, item.policy_pin);
    Some(Stop { line: WaitLine { reason, decider, options: options.iter().map(|o| o.to_string()).collect() }, key, place, commit })
}

#[cfg(test)]
#[path = "wait_line_tests.rs"]
mod tests;
