//! A person's answer to a run that waits on them does what it says (ov-2171).
//!
//! An engine's stop asks on its card, with choices that each name an engine action (`wait_line::of_run`). The answer
//! arrives as every answer does, a `task.note` ANSWER from Needs you, and here it becomes that action, sent through
//! the same admission and inbox as `workflow.review` and the rest: Accept is the review's Approve, Send back its
//! Request changes. The note is written once the engine took it, so a note is never the only thing an answer did.
//!
//! What it takes to act:
//! - **the words of a button**: the option and its code, which names the commit and the stop that were on screen
//!   (`wait_line::Answer`). A code for another commit or another stop is refused, and so is an option with none, and
//!   a yes to a commit the run's branch has moved past;
//! - **the person the line names**, by what the daemon reads of the caller (`Admission`), never the note's `actor`:
//!   not an agent, not the orchestrator, and not another member, the owner included.
//!
//! Any other words are a reply: a note, as before, which leaves the run and its card where they are. The person's
//! replies since the stop are the reason a Send back or a Decline gives.
use farcooler_core::{DomainError, Result};
use farcooler_protocol::{v1 as pb, workflow_commands::{Action, Mutation}};
use farcooler_store::{models::{Actor, NoteKind, TaskNote, TaskStatus}, wait_line::{self, Answer, Bound, Stop}};
use farcooler_workflow::{Item, Phase, State};
use uuid::Uuid;

use super::Rpc;

const NOT_A_PERSON: &str = "Only the person this run waits on can answer it, not an agent.";
const NO_REASON: &str = "Sent back from Needs you, with no reason given. Read the ticket's notes for what to change.";
const DECLINED: &str = "from Needs you, with no reason given";
/// The most of a person's replies a reason carries: under what the engine takes for any of them.
const REASON_BYTES: usize = 1900;
/// The engine takes a command against one revision of the board, so a board that moved is read and checked again.
const TRIES: usize = 5;

fn conflict(what: &'static str) -> DomainError { DomainError::Conflict { what } }

impl Rpc {
    /// Run the engine action `p` answers with, and record it. `None` when it isn't an engine stop's answer, which
    /// `task.note` then writes as it always has.
    pub(super) async fn wait_answer(&self, p: &pb::TaskNoteAppend) -> Result<Option<pb::TaskNote>> {
        if p.kind != pb::TaskNoteKind::Answer as i32 { return Ok(None); }
        let store = &self.service.store;
        let card = store.get_task(crate::task_ops::required_id(&p.task_id)?)?;
        let notes: Vec<TaskNote> = store.notes_for(card.id, None)?.into_iter()
            .filter(|n| matches!(n.kind, NoteKind::Question | NoteKind::Answer)).collect();
        let waits = card.status == TaskStatus::NeedsDecision
            && wait_line::waiting_question(card.status_since, &store.questions_and_answers(card.id)?).flatten().is_some_and(|q| wait_line::stop_of(q).is_some());
        let Some(answer) = Answer::read(&p.body) else { return if waits { self.members_reply(p).await } else { Ok(None) } };
        if !waits && !(answer.is_coded() && notes.iter().any(|n| wait_line::stop_of(n).is_some())) { return Ok(None); }

        if !crate::task_ops::actor_from_wire(&p.actor)?.is_person() { return Err(DomainError::denied(NOT_A_PERSON)); }
        // A button's code is an engine's stop's even once the run has moved on, so it is never kept as a note. But it
        // acts only while the card asks the engine's question: an agent can read the code, and could put it on a
        // button under a question of its own, for the person to press without seeing what they decide.
        if !waits { return Err(conflict("gate_moved_on")); }
        for _ in 0..TRIES {
            let admission = self.admit(card.workspace_id).await.map_err(not_a_person)?;
            admission.require_person().map_err(not_a_person)?;
            let (workspace, key) = store.workflow_item_of_task(card.id).map_err(|_| DomainError::OperationFailed)?
                .ok_or(conflict("gate_moved_on"))?;
            let state = store.workflow_state(&workspace).map_err(|_| DomainError::OperationFailed)?.ok_or(conflict("gate_moved_on"))?;
            let (item, run) = run_of(&state, &key).ok_or(conflict("gate_moved_on"))?;
            let stop = wait_line::of_run(run).ok_or(conflict("gate_moved_on"))?;
            if !admission.deciders()?.contains(&stop.line.decider) { return Err(DomainError::NotYours { what: "gate_not_yours" }); }
            match answer.bound_to(&stop) {
                Bound::Here if stop.line.options.iter().any(|o| o == answer.option) => {}
                Bound::Here | Bound::MovedOn => return Err(conflict("gate_moved_on")),
                Bound::NewerCommit => return Err(conflict("gate_newer_commit")),
                Bound::NoCode => return Err(conflict("gate_no_commit")),
            }
            if matches!(answer.option, wait_line::ACCEPT | wait_line::APPROVE) && let Some(commit) = &stop.commit {
                still_at(run, commit, &stop).await?;
            }
            let principal = admission.principal();
            // Who they are is what the daemon reads of the caller, on their note as on the engine's receipt.
            let actor = if principal == "owner" { Actor::User } else { Actor::parse(&principal).ok_or(conflict("gate_refused"))? };
            let mutation = Mutation { id: Uuid::now_v7().to_string(), revision: state.revision, epoch: state.epoch,
                sequence: state.source_sequences.get(&format!("wire:{principal}")).copied().unwrap_or(0) + 1 };
            let action = action(answer.option, mutation, item, run, replies(&notes, &stop, actor)).ok_or(conflict("gate_refused"))?;
            // The line names them, and ending a run still takes who may act on this board's runs (R-107).
            admission.permits(&action).map_err(|_| DomainError::NotYours { what: "gate_ends_run" })?;
            let handle = self.workflow.as_ref().ok_or(DomainError::CapabilityUnsupported { needed: "workflow execution service" })?;
            let reply = handle.wire_command(admission, action).await.map_err(|error| {
                tracing::warn!(%error, card = %card.key, option = answer.option, "an answer's engine action failed");
                conflict("gate_refused")
            })?;
            if reply.pointer("/receipt/result/Ok").is_some() { return self.answered(&card.id, &answer, &stop, actor).map(Some); }
            let refused = reply.pointer("/receipt/result/Err");
            if refused.and_then(|e| e.as_str()) == Some("Stale") { continue; }
            tracing::info!(card = %card.key, option = answer.option, refused = ?refused, "the engine refused an answer");
            // The engine's own sentence, when it has one, says what would work: kept where the answer was given.
            if let Some(said) = refused.and_then(said) {
                let _ = store.add_note(card.id, NoteKind::Finding, Actor::Runner, &format!("{} did nothing. {said}", answer.option), serde_json::json!({}));
                if let Ok(card) = store.get_task(card.id) { self.watcher.announce_task_changed(&card, None, Actor::Runner); }
            }
            return Err(conflict("gate_refused"));
        }
        Err(conflict("gate_refused"))
    }

    /// A reply a member typed in their own shell here, which arrives as `user`, is theirs and not the owner's: it can
    /// become the reason for a decision (`replies`). `None` for anyone else's, written as it always has been.
    async fn members_reply(&self, p: &pb::TaskNoteAppend) -> Result<Option<pb::TaskNote>> {
        use crate::{caller_person::caller_person, caller_seat::{Seat, caller_seat}, people::Person};
        if self.peer.client_id.is_some() || crate::task_ops::actor_from_wire(&p.actor)? != Actor::User
            || caller_seat(&self.service, self.caller_pid).await != Seat::Person { return Ok(None); }
        let Person::Member(handle) = caller_person(&self.service, &self.peer, self.caller_pid, &self.caller_pane)? else { return Ok(None) };
        let theirs = pb::TaskNoteAppend { actor: format!("member:{handle}"), ..p.clone() };
        crate::task_ops::note(&self.service, &self.watcher, &theirs).map(Some)
    }

    /// Record an answer the engine has taken, in the words a person reads, with the commit it was for.
    fn answered(&self, card: &Uuid, answer: &Answer, stop: &Stop, actor: Actor) -> Result<pb::TaskNote> {
        let mut extra = serde_json::json!({ "stop": stop.key });
        if let Some(commit) = &stop.commit { extra["commit"] = commit.as_str().into(); }
        let note = pb::TaskNoteAppend { task_id: crate::wire::id_bytes(*card), kind: pb::TaskNoteKind::Answer as i32, body: answer.option.into(),
            extra_json: extra.to_string(), supersedes: None, actor: actor.to_string() };
        // The action is done whatever becomes of its note, so a write that fails is tried once more.
        crate::task_ops::note(&self.service, &self.watcher, &note).or_else(|_| crate::task_ops::note(&self.service, &self.watcher, &note))
            .inspect_err(|error| tracing::warn!(%error, "an answer ran and its note was not written"))
    }
}

/// An agent's pane, the orchestrator's among them, and a caller nobody can place are told whose answer it is.
fn not_a_person(error: DomainError) -> DomainError {
    match error { DomainError::ScopeDenied { .. } => DomainError::denied(NOT_A_PERSON), other => other }
}

/// Refuse a yes to `commit` once the run's own branch has moved past it, as the review itself offers no Approve then:
/// what lands is `commit`, without the newer work. A tree that is gone has nothing newer in it. The refusal names what the
/// card offers: Send back at a review, a reply at an approval, which the engine can't send back from a landing step.
async fn still_at(run: &Item, commit: &str, stop: &Stop) -> Result<()> {
    let Some(tree) = run.tree.as_ref().map(|t| std::path::Path::new(&t.path)).filter(|path| path.exists()) else { return Ok(()) };
    let head = crate::git::git(tree, &["rev-parse", "HEAD"]).await?;
    if !head.ok { return Err(conflict("gate_refused")); }
    if head.stdout.trim().eq_ignore_ascii_case(commit) { return Ok(()); }
    Err(conflict(if stop.line.options.iter().any(|o| o == wait_line::SEND_BACK) { "gate_branch_moved" } else { "gate_branch_ahead" }))
}

/// The run `key`'s card waits with: its own, or the one it follows (ov-970).
fn run_of<'a>(state: &'a State, key: &str) -> Option<(&'a str, &'a Item)> {
    let (name, item) = state.items.get_key_value(key)?;
    match &item.follows {
        Some(lead) => state.items.get_key_value(lead).map(|(name, lead)| (name.as_str(), lead)),
        None => Some((name.as_str(), item)),
    }
}

/// What `option` does to `run`, as the review and the workflow commands would.
fn action(option: &str, mutation: Mutation, item: &str, run: &Item, said: Option<String>) -> Option<Action> {
    let (item, pin) = (item.to_string(), run.pin.clone());
    let id = run.run.clone();
    let reason = || said.clone().unwrap_or_else(|| NO_REASON.into());
    Some(match (option, &run.phase) {
        (wait_line::ACCEPT, Phase::WaitingReview) =>
            Action::Review { mutation, item, run: id, pin, evidence: run.last_evidence.clone()?, passed: true, reason: None },
        // With no build to go back to, the engine takes the "no" alone: the person's words stay on the card.
        (wait_line::SEND_BACK, Phase::WaitingReview) =>
            Action::Review { mutation, item, run: id, pin, evidence: run.last_evidence.clone()?, passed: false,
                reason: run.takes_rework_reason().then(reason) },
        (wait_line::SEND_BACK, _) => Action::SendBack { mutation, item, run: id, pin, reason: reason() },
        (wait_line::APPROVE, _) => Action::Approve { mutation, item, run: id, pin, candidate: run.candidate.clone() },
        (wait_line::RETRY, _) => Action::Retry { mutation, item, run: id, pin },
        (wait_line::RESCOPE, _) => Action::Rescope { mutation, item, run: id, pin, split: false },
        (wait_line::SPLIT, _) => Action::Rescope { mutation, item, run: id, pin, split: true },
        (wait_line::DECLINE, _) => Action::Decline { mutation, item, run: id, pin, reason: said.unwrap_or_else(|| DECLINED.into()) },
        (wait_line::RESOLVE, _) => Action::Resolve { mutation, item, run: id, pin },
        (wait_line::CANCEL_RUN, _) => Action::Cancel { mutation, item, run: id, pin },
        _ => return None,
    })
}

/// What this person has replied on the card since the run stopped here, if anything: why they decide as they do.
fn replies(notes: &[TaskNote], stop: &Stop, person: Actor) -> Option<String> {
    // From the first time it was asked: the same stop is asked again after somebody else's question or an upgrade.
    // A bare option is a press an earlier release kept as a note, not a reason.
    let asked = notes.iter().position(|n| stop.was_asked_by(n))?;
    let said = notes[asked + 1..].iter().filter(|n| n.kind == NoteKind::Answer && n.actor == person && Answer::read(&n.body).is_none())
        .map(|n| n.body.trim()).collect::<Vec<_>>().join("\n\n");
    let said: String = said.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
    let mut end = said.len().min(REASON_BYTES);
    while !said.is_char_boundary(end) { end -= 1; }
    Some(said[..end].trim().to_string()).filter(|s| !s.is_empty())
}

/// The sentence in a refusal that carries one (`Refusal::TicketControl` and its like), rather than a bare word.
fn said(refused: &serde_json::Value) -> Option<&str> {
    refused.as_str().filter(|s| s.contains(' ')).or_else(|| refused.as_object()?.values().next()?.as_str())
}
