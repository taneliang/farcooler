//! ov-948: the engine's phase, shown on the board. A card the engine owns
//! (`workflow_owned_items`) has its column (`tasks.status`) and its line stage
//! (`ticket_lines.stage`) written from the run, inside the same transaction that
//! accepted the command, so a card can never disagree with the state that
//! moved it. Nobody else writes them: a hand move on such a card is refused in
//! plain words (`refuse_if_owned`). Cards outside a run stay hand-moved (R-98).
use crate::models::{Actor, NoteKind, TaskStatus};
use crate::ticket_lines::{LineSubject, Stage};
use crate::workflow::{Result, WorkflowError};
use farcooler_core::{DomainError, Result as DomainResult};
use farcooler_workflow::{Item, Phase, Reviewer, StageKind, State};
use rusqlite::{Connection, OptionalExtension, Transaction, params};

/// Whether the engine owns this card.
pub(crate) fn is_owned(conn: &Connection, task: uuid::Uuid) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=?1)",
        [task.as_bytes().as_slice()], |r| r.get(0))
}

/// Whether the engine holds this card as a tracker-only ticket at rest: no run, only a column. Everything but
/// the column is then the orchestrator's (ov-965). Read from the same record the guards read
/// (`engine_stage_tickets`), so the store's answer and the database's can't differ.
pub(crate) fn is_ticket(conn: &Connection, task: uuid::Uuid) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id=?1)", [task.as_bytes().as_slice()], |r| r.get(0))
}

/// `refuse_if_owned` for a write to a card's own records (its line, wait, blocks, subagents): a ticket at rest
/// takes it, and a card with a run or a closed ticket is refused.
pub(crate) fn refuse_unless_at_rest(conn: &Connection, task: uuid::Uuid) -> DomainResult<()> {
    if is_ticket(conn, task).map_err(crate::error::map_err)? { return Ok(()); }
    refuse_if_owned(conn, task)
}

/// Open cards no run owns: (workspace, key, column the card is in). The engine tracks these (ov-951).
/// A rep's desk card is a person's thread, and a publication notice is informational (ov-1179): neither is
/// engine work. Nor is a card the engine would refuse (a live worker; an old landing holds no card, ov-960): it
/// stays out, and asking the engine each start would write one permanent refusal receipt per card per start.
pub fn untracked(conn: &Connection, only: Option<uuid::Uuid>) -> rusqlite::Result<Vec<(uuid::Uuid, String, TaskStatus)>> {
    let mut statement = conn.prepare("SELECT t.workspace_id, t.key, t.status FROM tasks t
        WHERE t.status NOT IN ('done','cancelled') AND (?1 IS NULL OR t.id=?1)
        AND NOT EXISTS(SELECT 1 FROM workflow_owned_items o WHERE o.task_id=t.id)
        AND NOT EXISTS(SELECT 1 FROM rep_desks d WHERE d.task_id=t.id)
        AND NOT EXISTS(SELECT 1 FROM task_notes n WHERE n.task_id=t.id AND n.kind='created'
            AND json_extract(n.extra,'$.workflow_publication_notice')=1)
        AND NOT EXISTS(SELECT 1 FROM ticket_work w WHERE w.task_id=t.id AND w.ended_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM terminals x WHERE x.task_id=t.id AND x.exit_code IS NULL AND x.exit_signal IS NULL)
        ORDER BY t.created_at, t.rowid")?;
    let rows = statement.query_map([only.map(|u| u.as_bytes().to_vec())], |r| {
        let workspace: Vec<u8> = r.get(0)?; let status: String = r.get(2)?;
        Ok((uuid::Uuid::from_slice(&workspace).ok(), r.get::<_, String>(1)?, TaskStatus::parse(&status)))
    })?;
    Ok(rows.filter_map(|row| row.ok()).filter_map(|(w, k, s)| Some((w?, k, s?))).collect())
}

/// A hand move (column, hold, line edit) on a card the engine owns: refused,
/// because the next step of the run would overwrite it.
pub(crate) fn refuse_if_owned(conn: &Connection, task: uuid::Uuid) -> DomainResult<()> {
    if !is_owned(conn, task).map_err(crate::error::map_err)? { return Ok(()); }
    // Ownership is permanent, so no word here may promise the card comes free.
    // A run that ended says so; the column it left is final.
    let status: Option<String> = conn.query_row("SELECT status FROM tasks WHERE id=?1", [task.as_bytes().as_slice()], |r| r.get(0))
        .optional().map_err(crate::error::map_err)?;
    let ended = status.as_deref().and_then(TaskStatus::parse).is_some_and(|s| matches!(s, TaskStatus::Done | TaskStatus::Cancelled));
    Err(DomainError::Conflict { what: if ended { "engine_owned_ended" } else { "engine_owned" } })
}

/// Where a run puts its card: the column and the line stage.
pub(crate) fn place(item: &Item) -> (TaskStatus, Stage) {
    if item.definition.is_ticket() && !matches!(item.phase, Phase::Done | Phase::Cancelled) {
        // A ticket with no run sits where the orchestrator put it; nobody is asked for anything by the engine.
        return match item.definition.stages.get(item.stage).map(|s| s.id.as_str()) {
            Some("todo") => (TaskStatus::Todo, Stage::Waiting),
            Some("doing") => (TaskStatus::InProgress, Stage::Building),
            Some("review") => (TaskStatus::InReview, Stage::Reviewing),
            Some("decision") => (TaskStatus::NeedsDecision, Stage::NeedsYou),
            _ => (TaskStatus::Backlog, Stage::Waiting),
        };
    }
    // Waiting out a provider's outage, a step's work is still under way (ov-1686): the card stays in its column.
    let phase = if item.outage_wait().is_some() { &Phase::Running } else { &item.phase };
    match phase {
        Phase::Done => (TaskStatus::Done, Stage::Landed),
        Phase::Cancelled => (TaskStatus::Cancelled, Stage::Dropped),
        // Nothing has started: it waits its turn or its dependencies.
        Phase::Blocked | Phase::Held => (TaskStatus::Todo, Stage::Waiting),
        // Built and waiting to land, or queued into a batch: nobody here has a decision to make.
        Phase::WaitingJoin | Phase::Joined => (TaskStatus::InReview, Stage::Landing),
        // Only a person can move these on, or the controller can cancel a failed run.
        Phase::WaitingApproval | Phase::Uncertain | Phase::Failed => (TaskStatus::NeedsDecision, Stage::NeedsYou),
        Phase::WaitingReview if matches!(kind(item), Some(StageKind::Review(Reviewer::Person(_)))) => (TaskStatus::NeedsDecision, Stage::NeedsYou),
        Phase::WaitingReview => (TaskStatus::InReview, Stage::Reviewing),
        Phase::Running | Phase::WaitingSlot | Phase::Starting | Phase::Stalled | Phase::WaitingQuestion | Phase::Cancelling => match kind(item) {
            Some(StageKind::Review(_)) => (TaskStatus::InReview, Stage::Reviewing),
            Some(StageKind::Land | StageKind::Ci) => (TaskStatus::InReview, Stage::Landing),
            _ => (TaskStatus::InProgress, Stage::Building),
        },
    }
}
fn kind(item: &Item) -> Option<&StageKind> { item.definition.stages.get(item.stage).map(|s| &s.kind) }

/// Triggers that refuse a write to an owned card. The projection is the one
/// writer they must let through, and a trigger cannot tell it from a legacy
/// write, so for the length of this transaction they are dropped and put back
/// from their own stored text: the catalog is byte-identical afterward, and a
/// failure rolls the drops back with everything else.
/// The `ticket_work` pair is here because closing a card closes its open subagents inside the move (ov-962), and
/// the wait fence because a move clears a wait that doesn't fit the new column (`waits::after_move`).
const GUARDS: [&str; 6] = ["engine_task_execution_fence", "engine_task_wait_fence", "workflow_excludes_ticket_lines_insert",
    "workflow_excludes_ticket_lines_update", "workflow_excludes_ticket_work_insert", "workflow_excludes_ticket_work_update"];

/// Project every owned card of `state` onto the board. Only a card whose
/// column or stage differs is touched, so a command that moves no card writes
/// nothing.
///
/// Returns the cards it moved or asked a new question on, for the announce after the commit.
/// `by` is who the card history says moved what this moves (ruling R-108); the runner when nobody sent it.
pub(crate) fn project(tx: &Transaction<'_>, workspace: &str, state: &State, by: Option<&Actor>) -> Result<Vec<BoardMove>> {
    let (mut moves, mut told) = (Vec::new(), Vec::new());
    // Tickets let go this step by a run that ended: landed with it, or handed back at rest. Their lines were the
    // run's, so the projection writes where they end; the run is archived next step, and nothing else would.
    let let_go: std::collections::BTreeSet<&str> = state.items.values().filter(|i| matches!(i.phase, Phase::Done | Phase::Cancelled))
        .flat_map(|lead| lead.followers.iter().map(String::as_str)).collect();
    for (name, item) in &state.items {
        let task: Option<Vec<u8>> = tx.query_row("SELECT task_id FROM workflow_owned_items WHERE workspace=?1 AND item=?2",
            params![workspace, name], |r| r.get(0)).optional()?.flatten();
        let Some(task) = task else { continue };
        // A ticket that follows a run sits where the run is, line and all (ov-970).
        let lead = item.follows.as_ref().and_then(|l| state.items.get(l));
        let (status, stage) = place(lead.unwrap_or(item));
        let have: Option<String> = tx.query_row("SELECT status FROM tasks WHERE id=?1", [&task], |r| r.get(0)).optional()?;
        let line: Option<String> = tx.query_row("SELECT stage FROM ticket_lines WHERE task_id=?1", [&task], |r| r.get(0)).optional()?;
        // A ticket with no run holds only its column. Its line, rank and hold are the board's own history, and
        // tracking a card must not rewrite them (ov-962); the run that Start makes projects the line.
        let ticket = item.definition.is_ticket() && lead.is_none() && !let_go.contains(name.as_str());
        let differs = have.as_deref() != Some(status.as_str()) || (!ticket && line.as_deref() != Some(stage.as_str()));
        // A run closed as landed names its commit, which the line keeps (ov-1231).
        let landed = if stage == Stage::Landed { lead.unwrap_or(item).landed.clone().or_else(|| item.landed.clone()) } else { None };
        let note = if stage == Stage::Landed { item.landing_ci.as_ref().and_then(|ci| ci.note()) } else { None };
        // A run that stops for a person says why, who decides and between what (ov-1977), before its card arrives.
        // A run that goes from one such stop to the next asks again and moves nothing: still news, because the
        // answer to the last question took the card off Needs you (ov-2039).
        // A ticket at rest has no run to ask for, though its line was the run's a step ago.
        let at_rest = item.definition.is_ticket() && lead.is_none();
        let asked = status == TaskStatus::NeedsDecision
            && if at_rest { let_go.contains(name.as_str()) } else { ask(tx, &task, lead.unwrap_or(item))? };
        if (differs || asked) && let Ok(id) = uuid::Uuid::from_slice(&task) {
            told.push(BoardMove { task: id, from: have.as_deref().and_then(TaskStatus::parse), to: status, asked });
        }
        if differs { moves.push((task, status, stage, have, line, ticket, landed, note)); }
    }
    if moves.is_empty() { return Ok(told); }
    let saved: Vec<String> = {
        let mut statement = tx.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name IN (SELECT value FROM json_each(?1)) ORDER BY name")?;
        statement.query_map([serde_json::to_string(&GUARDS)?], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
    };
    for name in GUARDS { tx.execute_batch(&format!("DROP TRIGGER IF EXISTS {name}"))?; }
    let written = write(tx, moves, by.copied().unwrap_or(Actor::Runner));
    for sql in &saved { tx.execute_batch(sql)?; }
    written?;
    Ok(told)
}
/// Write the wait line of the stop `item` made, unless the card's latest question is already that stop's.
/// Whether it wrote one.
fn ask(tx: &Transaction<'_>, task: &[u8], item: &Item) -> Result<bool> {
    let Some(crate::wait_line::Stop { line, key: stop, commit, .. }) = crate::wait_line::of_run(item) else { return Ok(false) };
    // Its own latest, by actor: another's question with this `stop` in it is not the engine asking. The
    // orchestrator's question to a named decider (as `task ask` writes it) is passed over: it is this stop put to
    // that person, not one to ask over (ov-2244).
    let asked: Option<Option<String>> = tx.query_row("SELECT CASE WHEN actor=?3 THEN json_extract(extra,'$.stop') END FROM task_notes
        WHERE task_id=?1 AND kind=?2 AND NOT (actor=?4 AND json_extract(extra,'$.decider') IS NOT NULL) ORDER BY at DESC, rowid DESC LIMIT 1",
        params![task, NoteKind::Question.as_str(), Actor::Runner.to_string(), Actor::Manager.to_string()], |r| r.get(0)).optional()?;
    if asked.flatten().as_deref() == Some(stop.as_str()) { return Ok(false); }
    let id = uuid::Uuid::from_slice(task).map_err(|e| WorkflowError::Board(e.to_string()))?;
    let mut extra = serde_json::json!({ "decider": line.decider, "options": line.options, "stop": stop });
    if let Some(commit) = commit { extra["commit"] = commit.into(); }
    crate::tasks::insert_note(tx, id, NoteKind::Question, Actor::Runner, &line.reason, &extra, None)
        .map_err(|e| WorkflowError::Board(e.to_string()))?;
    Ok(true)
}
/// Ask again every stop of `state` whose card carries another key for it, or none: a question an earlier release wrote,
/// whose buttons name a stop this one doesn't know (ov-2171). Only a command asks otherwise, and a board at rest gets
/// none. Returns how many it asked.
pub(crate) fn ask_waiting_again(tx: &Transaction<'_>, state: &State) -> Result<usize> {
    let mut asked = 0;
    for (name, item) in &state.items {
        let lead = item.follows.as_ref().and_then(|l| state.items.get(l));
        if (item.definition.is_ticket() && lead.is_none()) || place(lead.unwrap_or(item)).0 != TaskStatus::NeedsDecision { continue; }
        let Some(stop) = crate::wait_line::of_run(lead.unwrap_or(item)) else { continue };
        let task: Option<Vec<u8>> = tx.query_row("SELECT o.task_id FROM workflow_owned_items o JOIN tasks t ON t.id=o.task_id
            WHERE o.workspace=?1 AND o.item=?2 AND t.status=?3", params![state.workspace, name, TaskStatus::NeedsDecision.as_str()],
            |r| r.get(0)).optional()?;
        let Some(task) = task else { continue };
        // The engine's own last question, past any somebody else asked since: that one is not to be asked over at every start.
        let last: Option<String> = tx.query_row("SELECT json_extract(extra,'$.stop') FROM task_notes WHERE task_id=?1 AND kind=?2 AND actor=?3
            AND json_extract(extra,'$.stop') IS NOT NULL ORDER BY at DESC, rowid DESC LIMIT 1",
            params![task, NoteKind::Question.as_str(), Actor::Runner.to_string()], |r| r.get(0)).optional()?;
        if last.as_deref() != Some(stop.key.as_str()) && ask(tx, &task, lead.unwrap_or(item))? { asked += 1; }
    }
    Ok(asked)
}
/// What the daemon registers to hear of engine moves.
pub type BoardListener = std::sync::Arc<dyn Fn(&[BoardMove]) + Send + Sync>;

/// Record the evidence on the ticket timeline even when Start does not change its line stage.
pub(crate) fn start_load_event(tx: &Transaction<'_>, input: &farcooler_workflow::Input, by: Option<&Actor>) -> Result<()> {
    let farcooler_workflow::Command::Start { item, start_load: Some(farcooler_workflow::StartLoad {
        sample_milli: Some(sample), below_milli: Some(below),
    }), .. } = &input.command else { return Ok(()) };
    let task: Option<Vec<u8>> = tx.query_row("SELECT task_id FROM workflow_owned_items WHERE workspace=?1 AND item=?2",
        params![input.workspace, item], |r| r.get(0)).optional()?.flatten();
    let Some(task) = task else { return Ok(()) };
    let id = uuid::Uuid::from_slice(&task).map_err(|e| WorkflowError::Board(e.to_string()))?;
    let decimal = |n: u64| {
        let fraction = n % 1000;
        if fraction == 0 { format!("{}", n / 1000) }
        else { format!("{}.{fraction:03}", n / 1000).trim_end_matches('0').to_owned() }
    };
    let body = format!("Started at load {}, under {}", decimal(*sample), decimal(*below));
    crate::ticket_lines::line_event(tx, LineSubject::Ticket(id), "start_load", by.copied().unwrap_or(Actor::Runner),
        &body, serde_json::json!({"sample_milli": sample, "below_milli": below}))
        .map_err(|e| WorkflowError::Board(e.to_string()))?;
    Ok(())
}
/// Called with the workspace after every accepted workflow command (ov-1040).
pub type CommitListener = std::sync::Arc<dyn Fn(&str) + Send + Sync>;
/// A card the engine moved, or whose question it changed where it was (`asked`): a new stop's, or none any more
/// because the run that asked let the ticket go. What the board must tell its open clients.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoardMove { pub task: uuid::Uuid, pub from: Option<TaskStatus>, pub to: TaskStatus, pub asked: bool }
/// A card to move: its id, where the run puts it, and what the board has now.
type Move = (Vec<u8>, TaskStatus, Stage, Option<String>, Option<String>, bool, Option<String>, Option<String>);
fn write(tx: &Transaction<'_>, moves: Vec<Move>, by: Actor) -> Result<()> {
    let now = crate::tasks::now_millis();
    let board = |e: DomainError| WorkflowError::Board(e.to_string());
    for (task, status, stage, have, line, ticket, landed, note) in moves {
        let id = uuid::Uuid::from_slice(&task).map_err(|e| WorkflowError::Board(e.to_string()))?;
        if let Some(from) = have.as_deref().and_then(TaskStatus::parse).filter(|from| *from != status) {
            crate::tasks::move_in(tx, id, from, status, by, now).map_err(board)?;
        }
        if let Some(note) = note {
            crate::tasks::insert_note(tx, id, NoteKind::Comment, Actor::Runner, &note,
                &serde_json::json!({ "sha": landed }), None).map_err(board)?;
        }
        if ticket || line.as_deref() == Some(stage.as_str()) { continue; }
        if line.is_none() {
            tx.execute("INSERT INTO ticket_lines (task_id, stage, stage_since, created_at, resource_version) VALUES (?1, ?2, ?3, ?3, 1)",
                params![task, stage.as_str(), now])?;
        } else {
            tx.execute("UPDATE ticket_lines SET stage = ?2, stage_since = ?3, plan_rank = NULL,
                    held_off = 0, resource_version = resource_version + 1 WHERE task_id = ?1", params![task, stage.as_str(), now])?;
        }
        let said = stage.said();
        let extra = serde_json::json!({ "from": line, "to": stage.as_str() });
        if let Some(sha) = landed {
            tx.execute("UPDATE ticket_lines SET landed_sha = ?2 WHERE task_id = ?1", params![task, sha])?;
        }
        crate::ticket_lines::line_event(tx, LineSubject::Ticket(id), "stage", by, said, extra).map_err(board)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
