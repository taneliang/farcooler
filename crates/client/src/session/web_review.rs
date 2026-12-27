//! Ticket-linked review through the existing scoped runner methods.
use super::{FilesPlace, Session, SessionError, task_note_append, web_board::on_board};
use crate::{
    engine_page, web_board,
    web_review::{self, Candidate, Edit, Position, Request},
    workflow_presentation::{Action, ActionKind, Style},
};
use farcooler_protocol::{
    capability,
    v1::{self as pb, ErrorCode},
    workflow_commands,
};
use farcooler_workflow::{Item, Phase};
use serde_json::Value;
use uuid::Uuid;

/// Who moves a ticket's card (ov-2032): what decides which verdicts its Changes offer, and how one is sent.
#[derive(Clone, Copy, PartialEq)]
enum Holder {
    /// No engine holds it: a person moves it (`task.set_status`).
    Board,
    /// The engine holds it at rest, with no run: whoever acts on this board's runs moves it (`workflow.move`).
    AtRest,
    /// A run holds it, this person may not act on it, or the engine couldn't be read. It isn't moved from here.
    Workflow,
}

impl Session {
    pub async fn web_review(
        &self,
        workspace: Uuid,
        ticket: Uuid,
        request: Request,
    ) -> Result<Value, SessionError> {
        // Runner file and diff reads expose source, so both require control.
        let scope = self.granted_scope();
        if !web_board::can_write(scope) {
            return Err(refused(ErrorCode::ScopeDenied, ""));
        }
        let (detail, terminals, trees) =
            tokio::try_join!(self.task_record(ticket), self.terminals(), self.worktrees(),)?;
        let task = on_board(&detail, workspace)?;
        let in_review = task.status == pb::TaskStatus::InReview as i32;
        let (agent, tree) = web_board::destinations(task, &terminals, &trees);
        let tree = tree.ok_or_else(|| refused(ErrorCode::NotFound, "review_worktree"))?;
        let key = task.key.clone();
        let place = FilesPlace::Worktree(tree);
        match request {
            Request::Directory { path } => Ok(web_review::files(
                &self.list_dir(&place, &path).await?,
                true,
            )),
            Request::File { path } => Ok(web_review::files(
                &self.read_file(&place, &path).await?,
                false,
            )),
            Request::Verify { candidate } => {
                if candidate.is_empty() {
                    return Err(stale());
                }
                let changes = self.change_set_record(tree, true).await?;
                check_candidate(&Candidate::new(
                    tree,
                    &changes,
                    Position {
                        candidate,
                        ..Position::default()
                    },
                ))?;
                Ok(Value::Null)
            }
            Request::Changes {
                position,
                mut marks,
                edit,
            } => {
                let changes = self.change_set_record(tree, true).await?;
                let view = Candidate::new(tree, &changes, position.clone());
                if edit.is_some() {
                    if position.candidate.is_empty() || position.file != view.position.file {
                        return Err(stale());
                    }
                    check_candidate(&view)?;
                }
                let patch = if view.position.file.is_empty() {
                    None
                } else {
                    let patch = self
                        .file_diff_record(
                            tree,
                            &view.position.file,
                            view.position.comparison.scope(),
                            view.position.from,
                            0,
                        )
                        .await?;
                    if !view.matches_patch(&patch) {
                        return Err(stale());
                    }
                    // Local diffs read mutable files. A committed diff is pinned
                    // on current runners, but a fresh read also rejects movement
                    // between the two reads on older runners.
                    let after = self.change_set_record(tree, true).await?;
                    check_candidate(&Candidate::new(tree, &after, view.position.clone()))?;
                    Some(patch)
                };
                let mut notes = detail.notes;
                // A verdict is on the candidate: the branch against its base, with something in it.
                let candidate = matches!(view.position.comparison, web_review::Comparison::Branch)
                    && !changes.base_commit.is_empty();
                let (holder, approval) = if candidate {
                    self.web_review_holder(workspace, &key, &changes.head_commit).await?
                } else {
                    (Holder::Workflow, None)
                };
                let candidate = candidate && !changes.files.is_empty();
                let mut in_review = in_review;
                let mut said = None;
                match edit {
                    Some(Edit::Review { reviewed }) => {
                        let patch = patch.as_ref().ok_or_else(stale)?;
                        if reviewed && !view.can_mark_reviewed(patch) {
                            return Err(refused(ErrorCode::InvalidArgument, "review_incomplete"));
                        }
                        view.update_marks(&mut marks, reviewed);
                    }
                    Some(Edit::Comment { body }) => {
                        if !patch.as_ref().is_some_and(|p| view.selected_line(p)) {
                            return Err(stale());
                        }
                        if body.trim().is_empty() {
                            return Err(refused(ErrorCode::InvalidArgument, "review_comment"));
                        }
                        let mut note = task_note_append(ticket, pb::TaskNoteKind::Comment, &body);
                        note.extra_json = view.comment_extra();
                        notes.push(self.task_note_record(note).await?);
                    }
                    Some(verdict @ (Edit::Approve | Edit::Request { .. })) => {
                        if !in_review || !candidate {
                            return Err(refused(ErrorCode::InvalidArgument, "review_settled"));
                        }
                        let (note, words, moved) = self
                            .web_review_verdict((workspace, ticket, &key), &changes.head_commit, agent, holder, &verdict)
                            .await?;
                        notes.push(note);
                        said = Some(words);
                        in_review = !moved;
                    }
                    None => {}
                }
                let verdict = (in_review && candidate)
                    .then(|| web_review::verdict(holder != Holder::Workflow, agent.is_some()));
                let mut out = view.view(
                    patch.as_ref(),
                    &notes,
                    scope,
                    &marks,
                    approval.as_ref().map(|a| (key.as_str(), a)),
                    verdict,
                );
                if let Some(said) = said {
                    out["said"] = said.into();
                }
                Ok(out)
            }
        }
    }

    /// Take the owner's verdict on the candidate at `head` (ov-2032). Approve moves the card, then leaves a note.
    /// Request changes leaves the note first and moves the card next, so the agent is told last: whatever fails
    /// before that, a retry can't send it the words twice. A card that isn't ours to move stays where it is.
    /// Answers the note, what the page says, and whether the card moved.
    async fn web_review_verdict(
        &self,
        card: (Uuid, Uuid, &str),
        head: &str,
        agent: Option<Uuid>,
        holder: Holder,
        verdict: &Edit,
    ) -> Result<(pb::TaskNote, String, bool), SessionError> {
        let (_, ticket, key) = card;
        let head = head.get(..12).unwrap_or(head);
        let note = async |body: String| {
            self.task_note_record(task_note_append(ticket, pb::TaskNoteKind::Decision, &body)).await
        };
        let Edit::Request { body } = verdict else {
            if holder == Holder::Workflow {
                return Err(refused(ErrorCode::InvalidArgument, "review_held"));
            }
            if !self.web_review_move(card, holder, pb::TaskStatus::Done).await? {
                return Err(refused(ErrorCode::InvalidArgument, "review_settled"));
            }
            return Ok((note(format!("Approved at {head}.")).await?, web_review::approved_said(key), true));
        };
        if body.trim().is_empty() {
            return Err(refused(ErrorCode::InvalidArgument, "review_request"));
        }
        let message = web_review::request_message(key, body);
        let note = note(format!("{message} (at {head})")).await?;
        let moved = match self.web_review_move(card, holder, pb::TaskStatus::InProgress).await {
            Err(SessionError::Refused { .. }) => false,
            moved => moved?,
        };
        let told = match agent {
            Some(terminal) => Some(match self.compose(terminal, &message, &[]).await {
                Ok(_) => Ok(()),
                Err(SessionError::Refused { what, .. }) => Err(what),
                // Nobody knows whether it arrived. The words are on the ticket either way.
                Err(e) if e.is_disconnect() || matches!(e, SessionError::TimedOut { .. }) => Err("timed_out".into()),
                Err(_) => Err(String::new()),
            }),
            None => None,
        };
        let told = told.as_ref().map(|t| t.as_ref().map(|_| ()).map_err(String::as_str));
        Ok((note, web_review::request_said(key, moved, told), moved))
    }

    /// The owner's verdict moves the card, as the owner. `false` when it isn't ours to move, or no longer in review.
    async fn web_review_move(
        &self,
        (workspace, ticket, key): (Uuid, Uuid, &str),
        holder: Holder,
        to: pb::TaskStatus,
    ) -> Result<bool, SessionError> {
        match holder {
            Holder::Workflow => return Ok(false),
            Holder::Board => {
                let payload = pb::request::Payload::TaskSetStatus(pb::TaskSetStatus {
                    task_id: bytes::Bytes::copy_from_slice(ticket.as_bytes()),
                    status: to as i32,
                    actor: "user".into(),
                });
                return self.value("task.set_status", Some(ticket), Some(payload)).await.map(|_| true);
            }
            Holder::AtRest => {}
        }
        let column = if to == pb::TaskStatus::Done { "done" } else { "doing" };
        // The engine takes a command against one revision of the whole board, so a stale answer is read again, as
        // `engine_act` does, and sent only while the ticket is still in review.
        for tries in 0..3 {
            let raw = match tries {
                0 => Some(self.read_workflow(workspace).await?),
                _ => crate::plan_json::read_anew(async || self.read_workflow(workspace).await).await?,
            };
            let Some(raw) = raw else { break };
            let (state, auth) = engine_page::decode(workspace, &raw)?;
            let Some(item) = state.items.get(key).filter(|i| {
                at_rest(i) && i.definition.stages.get(i.stage).is_some_and(|s| s.id == "review")
            }) else {
                return Ok(false);
            };
            let action = workflow_commands::Action::Move {
                mutation: engine_page::mutation(&state, &auth)?,
                item: key.into(),
                run: item.run.clone(),
                pin: item.pin.clone(),
                to: column.into(),
            };
            let reply = self.engine_command(workspace, &action).await?;
            if reply.pointer("/receipt/result/Ok").is_some() {
                return Ok(true);
            }
            if reply.pointer("/receipt/result/Err").and_then(Value::as_str) != Some("Stale") {
                return Ok(false);
            }
        }
        Err(refused(ErrorCode::ResourceConflict, "workflow_stale"))
    }

    /// Who moves the card at `key`, and the workflow's own Approve when it waits on this candidate.
    async fn web_review_holder(
        &self,
        workspace: Uuid,
        key: &str,
        head: &str,
    ) -> Result<(Holder, Option<Action>), SessionError> {
        if !self.can(capability::WORKFLOW_COMMANDS) {
            return Ok((Holder::Board, None));
        }
        let snapshot = match self.workflow_snapshot(workspace, Style::Web).await {
            Ok(snapshot) => snapshot,
            Err(e) if e.is_disconnect() => return Err(e),
            // A runner whose engine isn't running.
            Err(SessionError::Refused { code, .. }) if code == ErrorCode::CapabilityUnsupported as i32 => {
                return Ok((Holder::Board, None));
            }
            // The diff still reads. No verdict here claims a move nobody knows the runner would take.
            Err(_) => return Ok((Holder::Workflow, None)),
        };
        let holder = match snapshot.state.items.get(key) {
            None => Holder::Board,
            Some(item) if at_rest(item) && snapshot.context.capabilities.controller => Holder::AtRest,
            Some(_) => Holder::Workflow,
        };
        Ok((holder, review_action(snapshot.presentation.runs, key, head)))
    }
}

/// A ticket the engine holds with no run, which `workflow.move` takes.
fn at_rest(item: &Item) -> bool {
    item.definition.is_ticket() && item.phase == Phase::WaitingApproval && item.follows.is_none()
}

fn review_action(
    runs: Vec<crate::workflow_presentation::RunCard>,
    key: &str,
    head: &str,
) -> Option<Action> {
    let run = runs
        .into_iter()
        .find(|r| r.item == key && !head.is_empty() && r.candidate.as_deref() == Some(head))?;
    run.actions
        .into_iter()
        .find(|a| matches!(a.kind, ActionKind::Approve | ActionKind::AcceptReview))
}

fn check_candidate(view: &Candidate<'_>) -> Result<(), SessionError> {
    if view.stale { Err(stale()) } else { Ok(()) }
}

fn stale() -> SessionError {
    refused(ErrorCode::ResourceConflict, "review_stale")
}

fn refused(code: ErrorCode, what: &str) -> SessionError {
    SessionError::Refused {
        code: code as i32,
        retryable: false,
        message: what.into(),
        what: what.into(),
    }
}
