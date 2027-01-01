//! Board operations, one function per RPC method.
//!
//! Separate from `rpc.rs` so the dispatch table stays a table, and separate
//! from `farcooler_store::tasks` so the wire shapes stay out of the store.
//!
//! **The split this file exists to preserve.** Current understanding is mutable
//! and lives on the task row; the record of how you got there is append-only
//! and lives in typed notes that can be superseded but never edited. `update`
//! below revises the row. `note` appends. There is deliberately no function
//! here that changes a note, and there must never be one — `task_notes` carries
//! a `BEFORE UPDATE` trigger (`task_notes_forbid_update`) that refuses
//! unconditionally, so such a route would fail at runtime rather than at
//! review, on a caller's data.
//!
//! **Every write here announces.** A change no watcher observes leaves every
//! other client rendering the old state until something unrelated happens, and
//! for a status move there is not even a `resource_version` bump to notice —
//! `Store::set_task_status` deliberately does not bump one, so the announce is
//! the ONLY signal a client gets. The announce is at the foot of each write in
//! this file rather than in the dispatch arm so that a route cannot be added
//! without one being right there to copy.

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1 as pb;
use farcooler_store::models::{
    AcceptanceItem, Actor, NoteHit, NoteKind, Task, TaskBlock, TaskNote, TaskStatus, TaskUpdate,
};
use farcooler_store::TaskScope;
use uuid::Uuid;

use crate::service::Service;
use crate::watch::Watcher;
use crate::watch::task_notice::TaskEvent;
use crate::wire::id_bytes;

// ---------------------------------------------------------------------------
// wire conversions
// ---------------------------------------------------------------------------

pub(crate) fn pb_status(status: TaskStatus) -> i32 {
    (match status {
        TaskStatus::Backlog => pb::TaskStatus::Backlog,
        TaskStatus::Todo => pb::TaskStatus::Todo,
        TaskStatus::NeedsDecision => pb::TaskStatus::NeedsDecision,
        TaskStatus::InProgress => pb::TaskStatus::InProgress,
        TaskStatus::InReview => pb::TaskStatus::InReview,
        TaskStatus::Done => pb::TaskStatus::Done,
        TaskStatus::Cancelled => pb::TaskStatus::Cancelled,
    }) as i32
}

/// The status a request names, or `None` for UNSPECIFIED.
///
/// `None` is a legitimate answer only where the field is a FILTER — `task.list`
/// reads it as "every status", which is the store's own `Option<TaskStatus>`.
/// Where it is a value, `set_status` refuses it rather than defaulting; see
/// that function.
pub(crate) fn status_from_wire(raw: i32) -> Option<TaskStatus> {
    match pb::TaskStatus::try_from(raw).ok()? {
        pb::TaskStatus::Unspecified => None,
        pb::TaskStatus::Backlog => Some(TaskStatus::Backlog),
        pb::TaskStatus::Todo => Some(TaskStatus::Todo),
        pb::TaskStatus::NeedsDecision => Some(TaskStatus::NeedsDecision),
        pb::TaskStatus::InProgress => Some(TaskStatus::InProgress),
        pb::TaskStatus::InReview => Some(TaskStatus::InReview),
        pb::TaskStatus::Done => Some(TaskStatus::Done),
        pb::TaskStatus::Cancelled => Some(TaskStatus::Cancelled),
    }
}

fn pb_note_kind(kind: NoteKind) -> i32 {
    (match kind {
        NoteKind::Decision => pb::TaskNoteKind::Decision,
        NoteKind::Finding => pb::TaskNoteKind::Finding,
        NoteKind::Question => pb::TaskNoteKind::Question,
        NoteKind::Answer => pb::TaskNoteKind::Answer,
        NoteKind::Progress => pb::TaskNoteKind::Progress,
        NoteKind::Comment => pb::TaskNoteKind::Comment,
        NoteKind::StatusChange => pb::TaskNoteKind::StatusChange,
        NoteKind::Created => pb::TaskNoteKind::Created,
        NoteKind::Wait => pb::TaskNoteKind::Wait,
        NoteKind::Worker => pb::TaskNoteKind::Worker,
        // A kind a newer build wrote: on the wire as UNSPECIFIED, which every
        // client shows generically.
        NoteKind::Unknown => pb::TaskNoteKind::Unspecified,
    }) as i32
}

/// The kind a request names, or `None` for UNSPECIFIED — a filter meaning
/// "every kind". `note` refuses `None` rather than picking one.
fn note_kind_from_wire(raw: i32) -> Option<NoteKind> {
    match pb::TaskNoteKind::try_from(raw).ok()? {
        pb::TaskNoteKind::Unspecified => None,
        pb::TaskNoteKind::Decision => Some(NoteKind::Decision),
        pb::TaskNoteKind::Finding => Some(NoteKind::Finding),
        pb::TaskNoteKind::Question => Some(NoteKind::Question),
        pb::TaskNoteKind::Answer => Some(NoteKind::Answer),
        pb::TaskNoteKind::Progress => Some(NoteKind::Progress),
        pb::TaskNoteKind::Comment => Some(NoteKind::Comment),
        pb::TaskNoteKind::StatusChange => Some(NoteKind::StatusChange),
        pb::TaskNoteKind::Created => Some(NoteKind::Created),
        pb::TaskNoteKind::Wait => Some(NoteKind::Wait),
        pb::TaskNoteKind::Worker => Some(NoteKind::Worker),
    }
}

/// Who a write says it is.
///
/// Empty is `user`: a call arriving with nobody named is a person at a client,
/// which is what `user` means, while `manager` and `agent:<uuid>` are claims
/// made out loud. A non-empty word that does not parse is REFUSED rather than
/// read as `user` — a typo in an agent's uuid must not file its work under a
/// person.
///
/// `Actor::parse` is the store's own reader, paired with the `Display` that
/// wrote the column and the event. There is no second stringifier here.
///
/// `runner` parses and is refused: it's the daemon's own voice ("Told Agent 2
/// about the decision"), and a caller claiming it would put words in the
/// runner's mouth.
pub(crate) fn actor_from_wire(raw: &str) -> Result<Actor> {
    if raw.is_empty() {
        return Ok(Actor::User);
    }
    match Actor::parse(raw) {
        Some(Actor::Runner) | None => Err(DomainError::InvalidArgument { what: "actor" }),
        Some(actor) => Ok(actor),
    }
}

/// A uuid a request must carry. `NotFound` rather than `InvalidArgument`, the
/// same answer `Rpc::target` gives: to a caller, an id that cannot be read and
/// an id that names nothing are the same fact.
pub(crate) fn required_id(bytes: &[u8]) -> Result<Uuid> {
    crate::wire::parse_id(bytes).ok_or(DomainError::NotFound)
}

/// An optional uuid: absent stays absent, present must be readable.
///
/// Not silently dropped when unreadable. `worktree_id` is the lane a task is
/// using, and quietly clearing it because sixteen bytes were malformed would
/// unpick a link the caller believes it just made.
fn optional_id(bytes: Option<&bytes::Bytes>, what: &'static str) -> Result<Option<Uuid>> {
    match bytes {
        None => Ok(None),
        Some(raw) => {
            crate::wire::parse_id(raw).map(Some).ok_or(DomainError::InvalidArgument { what })
        }
    }
}

/// A note's kind-specific structure, as the store wants it.
///
/// Empty is `{}`. Anything that is not a JSON OBJECT is refused rather than
/// stored: `extra` is read by field name everywhere it is read, so a bare
/// string or an array is a value nothing downstream can ask a question of.
fn extra_from_wire(raw: &str) -> Result<serde_json::Value> {
    if raw.trim().is_empty() {
        return Ok(serde_json::json!({}));
    }
    match serde_json::from_str::<serde_json::Value>(raw) {
        Ok(value @ serde_json::Value::Object(_)) => Ok(value),
        // Never the parser's message. A client shows its own sentence about
        // its own field; a serde error naming a byte offset is not one.
        _ => Err(DomainError::InvalidArgument { what: "extra_json" }),
    }
}

/// One line for the board.
///
/// Bounded because this is a column a person reads at a glance and an agent
/// writes unattended; two hundred scalars is longer than any title worth
/// having and short enough that a runaway prompt cannot make a row nobody can
/// render. `title` rather than `display_name` as the machine word, because the
/// field a client has to point its user at is called title.
fn checked_title(title: &str) -> Result<&str> {
    let trimmed = title.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 200 {
        return Err(DomainError::InvalidArgument { what: "title" });
    }
    Ok(trimmed)
}

fn pb_acceptance(item: &AcceptanceItem) -> pb::TaskAcceptanceItem {
    pb::TaskAcceptanceItem { id: id_bytes(item.id), text: item.text.clone(), met: item.met }
}

/// An acceptance item from the wire.
///
/// An empty `id` is a NEW item and gets one, so a client adding a line does not
/// have to mint a uuid to do it. A present id is kept, which is what lets a
/// client tick a box without the item becoming a different item.
fn acceptance_from_wire(item: &pb::TaskAcceptanceItem) -> Result<AcceptanceItem> {
    let id = if item.id.is_empty() {
        Uuid::now_v7()
    } else {
        crate::wire::parse_id(&item.id)
            .ok_or(DomainError::InvalidArgument { what: "acceptance" })?
    };
    Ok(AcceptanceItem { id, text: item.text.clone(), met: item.met })
}

pub(crate) fn pb_task(task: &Task) -> pb::Task {
    pb::Task {
        id: id_bytes(task.id),
        resource_version: task.resource_version,
        repository_id: id_bytes(task.repository_id),
        key: task.key.clone(),
        title: task.title.clone(),
        status: pb_status(task.status),
        status_since: task.status_since,
        intent: task.intent.clone(),
        acceptance: task.acceptance.iter().map(pb_acceptance).collect(),
        constraints: task.constraints.clone(),
        worktree_id: task.worktree_id.map(id_bytes),
        labels: task.labels.clone(),
        created_at: task.created_at,
        updated_at: task.updated_at,
        workspace_id: id_bytes(task.workspace_id),
        // The derived half, which needs the store: `task_starts::pb_tasks`.
        wait: None,
        waiting_on: Vec::new(),
        workers: Vec::new(),
    }
}

fn pb_note(note: &TaskNote) -> pb::TaskNote {
    pb::TaskNote {
        id: id_bytes(note.id),
        task_id: id_bytes(note.task_id),
        kind: pb_note_kind(note.kind),
        // The store's own `Display`, which is also what `TaskChanged.actor`
        // carries. One stringifier for one fact.
        actor: note.actor.to_string(),
        at: note.at,
        body: note.body.clone(),
        extra_json: note.extra.to_string(),
        supersedes: note.supersedes.map(id_bytes),
    }
}

fn pb_block(block: &TaskBlock) -> pb::TaskBlock {
    pb::TaskBlock {
        task_id: id_bytes(block.task_id),
        blocked_by: id_bytes(block.blocked_by),
        reason: block.reason.clone(),
    }
}

fn pb_hit(hit: &NoteHit) -> pb::TaskNoteHit {
    pb::TaskNoteHit { note: Some(pb_note(&hit.note)), superseded: hit.superseded }
}

/// Say that a task moved, naming who moved it and the board it is on.
///
/// Every write in this file ends here. See the module doc for why it is not
/// left to the dispatch arm. `task.move` announces through the watcher
/// directly, because it also names the board the task left.
fn announce(watcher: &Watcher, task: &Task, actor: Actor) {
    watcher.announce_task_changed(task, None, actor);
}

/// As `announce`, naming the parts of the task that moved (ov-1766), so a
/// ticket page re-reads its brief, its status or its notes and not all three.
fn announce_parts(watcher: &Watcher, task: &Task, actor: Actor, parts: &[pb::TaskPart]) {
    watcher.announce_task_parts(task, None, actor, parts);
}

/// Whether a task in this status is off its worktree's open tasks.
fn is_closed(status: TaskStatus) -> bool {
    matches!(status, TaskStatus::Done | TaskStatus::Cancelled)
}

/// Whether a task in this status is on the needs-you list: a decision or a
/// review.
fn is_an_item(status: TaskStatus) -> bool {
    matches!(status, TaskStatus::NeedsDecision | TaskStatus::InReview)
}

/// The workspace a request names, which must be in `repository` when the
/// request names one of those too.
///
/// `NotFound` for a workspace that isn't there, and `other_repository` for
/// one in another repository than the request says: a caller naming both
/// has said two things, and filing on either would be a guess.
pub(crate) fn named_workspace(
    svc: &Service,
    workspace: &bytes::Bytes,
    repository: &bytes::Bytes,
) -> Result<farcooler_store::models::Workspace> {
    let workspace = svc.store.get_workspace(required_id(workspace)?)?;
    if !repository.is_empty() && required_id(repository)? != workspace.repository_id {
        return Err(DomainError::InvalidArgument { what: "other_repository" });
    }
    Ok(workspace)
}

// ---------------------------------------------------------------------------
// reads
// ---------------------------------------------------------------------------

/// `task.list`: one board, or every board in a repository, or the part of
/// either that has gone quiet.
///
/// `workspace_id` names one board; without it, every workspace in
/// `repository_id` is listed, each task naming its own.
///
/// `stale_after_millis` swaps the question rather than filtering the answer,
/// because staleness is a different query with a different order — oldest
/// sitting first, and only `in_progress` and `in_review`, where an agent is
/// meant to be working (see `Store::list_tasks_stale_for`). A staleness view
/// that listed every finished or waiting task beside the ones needing
/// attention is a view nobody reads.
///
/// A board's read state is `person`'s (ov-740): the caller's own.
pub fn list(svc: &Service, req: &pb::TaskListRequest, person: &crate::people::Person) -> Result<pb::TaskList> {
    let mut board = None;
    let scope = match &req.workspace_id {
        Some(workspace) => {
            let id = named_workspace(svc, workspace, &req.repository_id)?.id;
            board = Some(id);
            TaskScope::Workspace(id)
        }
        None => TaskScope::Repository(required_id(&req.repository_id)?),
    };
    let stale = req.stale_after_millis.filter(|ms| *ms > 0);
    let tasks = match stale {
        Some(millis) => svc.store.list_tasks_stale_for(scope, std::time::Duration::from_millis(millis))?,
        None => svc.store.list_tasks(scope, status_from_wire(req.status))?,
    };
    let mut items = crate::task_starts::pb_tasks(svc, &tasks)?;
    // A task whose subagent was seen working inside the window hasn't gone
    // quiet, however long its card has sat (ov-213): the card says nothing
    // of work a subagent does, and its transcript does.
    if let Some(window) = stale {
        let now = crate::review::now_millis();
        items.retain(|task| !task.workers.iter().any(|w| worked_within(w, now, window)));
    }
    // A read that names a board brings its read state in the same round trip
    // (ov-113), so every re-read a client already does keeps Unread current.
    let reads = board.map(|id| crate::board_reads_ops::reads_of(svc, id, person)).transpose()?;
    match &req.page_after {
        Some(after) => page(items, reads, after),
        None => Ok(fit_unpaged(pb::TaskList { items, reads, ..Default::default() })),
    }
}

/// A page's tasks, by encoded size: half the frame cap, so the board's read state and the envelope fit beside
/// them (ov-1298). A long-lived board's finished tasks alone passed the whole cap on Nov 16.
pub(crate) const PAGE_BYTES: usize = farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES / 2;
/// What an unpaged reply may take, leaving room for the response envelope around it.
const UNPAGED_BYTES: usize = farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES - 16 * 1024;

/// One page of `items`, after the task `after` names (the first page when it is empty). The read state comes
/// with the first page only: it is the board's, not a page's.
fn page(items: Vec<pb::Task>, reads: Option<pb::BoardReads>, after: &[u8]) -> Result<pb::TaskList> {
    use prost::Message;
    let start = if after.is_empty() { 0 } else {
        items.iter().position(|t| t.id.as_ref() == after).ok_or(DomainError::InvalidArgument { what: "page_after" })? + 1
    };
    let mut used = 0;
    let mut end = start;
    while end < items.len() {
        let size = items[end].encoded_len() + 8;
        if end > start && used + size > PAGE_BYTES { break; }
        used += size;
        end += 1;
    }
    let next_page_after = (end < items.len()).then(|| items[end - 1].id.clone());
    let items = items.into_iter().skip(start).take(end - start).collect();
    Ok(pb::TaskList { items, reads: if after.is_empty() { reads } else { None }, next_page_after, ..Default::default() })
}

/// An unpaged reply, as every client before paging asks: whole when it fits a frame. Otherwise finished tasks'
/// intent, acceptance and constraints are shortened, oldest first, until it does: to an excerpt, and then, if
/// excerpts are not enough, to nothing, keeping each acceptance line's `met`. An older app still reads its board,
/// with less of what its oldest done cards said, rather than nothing at all (ov-1298).
fn fit_unpaged(mut list: pb::TaskList) -> pb::TaskList {
    use prost::Message;
    let mut size = list.encoded_len();
    for (intent, line) in [(200, 80), (0, 0)] {
        for task in &mut list.items {
            if size <= UNPAGED_BYTES { return list; }
            if !matches!(pb::TaskStatus::try_from(task.status), Ok(pb::TaskStatus::Done | pb::TaskStatus::Cancelled)) { continue; }
            let before = task.encoded_len();
            shorten(&mut task.intent, intent);
            for item in &mut task.acceptance { shorten(&mut item.text, line); }
            for text in &mut task.constraints { shorten(text, line); }
            size -= before - task.encoded_len();
        }
    }
    list
}

/// `text` cut to at most `max` bytes at a character boundary, with an ellipsis when cut to something.
fn shorten(text: &mut String, max: usize) {
    if text.len() <= max { return; }
    let mut cut = max.saturating_sub('…'.len_utf8());
    while !text.is_char_boundary(cut) { cut -= 1; }
    text.truncate(cut);
    if max >= '…'.len_utf8() { text.push('…'); }
}

/// Whether a subagent is running and wrote a line within `window` of `now`.
fn worked_within(worker: &pb::TaskWorker, now: i64, window: u64) -> bool {
    worker.state == pb::TaskWorkerState::Running as i32
        && worker.last_activity_at > 0
        && now.saturating_sub(worker.last_activity_at) < window.min(i64::MAX as u64) as i64
}

/// `task.get`: one task, its record and what it waits on, in a single read.
pub fn get(svc: &Service, req: &pb::TaskGetRequest) -> Result<pb::TaskDetail> {
    let id = required_id(&req.task_id)?;
    // Before the notes, so a task that does not exist answers `NotFound`
    // rather than a detail with an empty record in it.
    let task = svc.store.get_task(id)?;
    let kind = note_kind_from_wire(req.note_kind);
    // The newest `notes_limit`, oldest first as ever, and the cursor for the
    // rest (ov-1766): a ticket with five hundred notes opens on a page.
    // Zero (or over the cap) is the default page, as in `task.notes`.
    let (notes, older_notes_before) = match req.notes_limit {
        None => (svc.store.notes_for(id, kind)?, None),
        Some(limit) => {
            let limit = if limit == 0 || limit > NOTES_PAGE_MAX { NOTES_PAGE } else { limit };
            let (mut page, more) = svc.store.notes_page(id, None, limit as usize, kind)?;
            page.reverse();
            let cursor = page.first().filter(|_| more).map(|oldest| id_bytes(oldest.id));
            (page, cursor)
        }
    };
    let blocks = svc.store.blocks_for(id)?;
    Ok(pb::TaskDetail {
        task: Some(crate::task_starts::pb_one(svc, &task)?),
        notes: notes.iter().map(pb_note).collect(),
        blocks: blocks.iter().map(pb_block).collect(),
        older_notes_before,
    })
}

/// A page of notes when the request names no size, and the most one may ask.
const NOTES_PAGE: u32 = 50;
const NOTES_PAGE_MAX: u32 = 200;

/// `task.notes`: up to `limit` notes older than `before`, newest first.
pub fn notes(svc: &Service, req: &pb::TaskNotesRequest) -> Result<pb::TaskNotesPage> {
    let id = required_id(&req.task_id)?;
    svc.store.get_task(id)?;
    let before = req
        .before
        .as_ref()
        .map(|raw| crate::wire::parse_id(raw).ok_or(DomainError::InvalidArgument { what: "before" }))
        .transpose()?;
    let limit = if req.limit == 0 || req.limit > NOTES_PAGE_MAX { NOTES_PAGE } else { req.limit };
    let (page, more) = svc.store.notes_page(id, before, limit as usize, note_kind_from_wire(req.note_kind))?;
    let next_before = page.last().filter(|_| more).map(|oldest| id_bytes(oldest.id));
    Ok(pb::TaskNotesPage { notes: page.iter().map(pb_note).collect(), next_before })
}

/// `task.get_by_key`: the task, or tasks, a typed key names.
///
/// An empty `repository_id` asks every board rather than refusing, which is
/// the one place in this file where an unreadable id is not an error: a client
/// resolving a key on behalf of somebody who did not name a board has no id to
/// send, and the runner is the cheapest place to answer that. See
/// `TaskGetByKeyRequest` in the proto.
///
/// An empty key is refused rather than answered. `WHERE key = ''` matches
/// nothing today, so it would come back as a confident "no such task" for a
/// caller that simply forgot to fill the field in.
///
/// Answers a `TaskList` and never `NotFound`: no match is an empty list, which
/// is a true answer to "which tasks are called this". The caller owns the
/// sentence for none and for more than one.
pub fn get_by_key(svc: &Service, req: &pb::TaskGetByKeyRequest) -> Result<pb::TaskList> {
    let key = req.key.trim();
    if key.is_empty() {
        return Err(DomainError::InvalidArgument { what: "key" });
    }
    let repository = optional_id(
        Some(&req.repository_id).filter(|raw| !raw.is_empty()),
        "repository_id",
    )?;
    let tasks = svc.store.tasks_with_key(repository, key)?;
    Ok(pb::TaskList { next_page_after: None, items: crate::task_starts::pb_tasks(svc, &tasks)?, reads: None, ..Default::default() })
}

/// `task.search`: every note in a repository whose body carries a phrase.
pub fn search(svc: &Service, req: &pb::TaskSearchRequest) -> Result<pb::TaskNoteHitList> {
    let repository = required_id(&req.repository_id)?;
    // An empty query matches every note in the repository, which is a whole
    // history dumped down a socket by a client that almost certainly sent an
    // empty search box by accident.
    if req.query.trim().is_empty() {
        return Err(DomainError::InvalidArgument { what: "query" });
    }
    let hits = svc.store.search_notes(repository, &req.query, note_kind_from_wire(req.kind))?;
    Ok(pb::TaskNoteHitList { items: hits.iter().map(pb_hit).collect() })
}

// ---------------------------------------------------------------------------
// writes
// ---------------------------------------------------------------------------

/// `task.create`: a new card in the backlog, with whatever is understood so
/// far already on it.
pub fn create(svc: &Service, watcher: &Watcher, req: &pb::TaskCreate) -> Result<pb::Task> {
    create_with(svc, watcher, req, |repository, workspace, update, actor| {
        let workspace = match workspace {
            Some(id) => id,
            None => svc.store.ensure_main_workspace(repository)?.id,
        };
        svc.store.create_task_complete(workspace, update, actor)
    })
}

/// Validate a create request and announce the saved card after its write commits.
pub(crate) fn create_with(
    svc: &Service,
    watcher: &Watcher,
    req: &pb::TaskCreate,
    save: impl FnOnce(Uuid, Option<Uuid>, &TaskUpdate, Actor) -> Result<Task>,
) -> Result<pb::Task> {
    let named = req
        .workspace_id
        .as_ref()
        .map(|workspace| named_workspace(svc, workspace, &req.repository_id))
        .transpose()?;
    let repository = match &named {
        Some(workspace) => workspace.repository_id,
        None => required_id(&req.repository_id)?,
    };
    let actor = actor_from_wire(&req.actor)?;
    let update = TaskUpdate {
        title: checked_title(&req.title)?.to_string(),
        intent: req.intent.clone(),
        acceptance: req
            .acceptance
            .iter()
            .map(acceptance_from_wire)
            .collect::<Result<Vec<_>>>()?,
        constraints: req.constraints.clone(),
        labels: req.labels.clone(),
        worktree_id: optional_id(req.worktree_id.as_ref(), "worktree_id")?,
    };

    let task = save(repository, named.map(|workspace| workspace.id), &update, actor)?;
    announce(watcher, &task, actor);
    if let Some(lane) = task.worktree_id {
        watcher.announce_worktree_changed(lane);
    }
    // New Task, for the devices that want it (ov-94).
    watcher.task_event(&task, TaskEvent::Created, actor);
    crate::task_starts::pb_one(svc, &task)
}

/// `task.update`: revise what is currently understood.
///
/// The mutable half of the design, and the whole of it: this writes no note,
/// deliberately. Intent and acceptance are meant to be rewritten as
/// understanding improves, and a log entry per wording change would bury the
/// reasoning the record exists to keep.
///
/// A whole revision, not a patch. Every field replaces what was there, which
/// is why `expected_version` is not optional: two clients revising the same
/// fields must not both believe they won.
pub fn update(svc: &Service, watcher: &Watcher, req: &pb::TaskUpdate) -> Result<pb::Task> {
    let id = required_id(&req.task_id)?;
    let actor = actor_from_wire(&req.actor)?;
    let update = farcooler_store::models::TaskUpdate {
        title: checked_title(&req.title)?.to_string(),
        intent: req.intent.clone(),
        acceptance: req
            .acceptance
            .iter()
            .map(acceptance_from_wire)
            .collect::<Result<Vec<_>>>()?,
        constraints: req.constraints.clone(),
        labels: req.labels.clone(),
        worktree_id: optional_id(req.worktree_id.as_ref(), "worktree_id")?,
    };
    // A workflow draft's card is the daemon's to word (ov-971).
    crate::workflow_drafts::refuse_on_card(svc, id, None, &serde_json::Value::Null, None)?;
    let before = svc.store.get_task(id)?;
    let task = svc.store.update_task(id, req.expected_version, &update)?;
    announce_parts(watcher, &task, actor, &[pb::TaskPart::Brief]);
    if before.acceptance != task.acceptance {
        watcher.engine_acceptance_changed(&task);
    }
    // A worktree names its open tasks, so a task moving lanes changes both,
    // and a new title changes the one it's on.
    if before.worktree_id != task.worktree_id || before.title != task.title {
        for lane in [before.worktree_id, task.worktree_id].into_iter().flatten() {
            watcher.announce_worktree_changed(lane);
            if before.worktree_id == task.worktree_id {
                break;
            }
        }
    }
    crate::task_starts::pb_one(svc, &task)
}

/// `task.set_status`: move a task, and record the move in the same
/// transaction.
///
/// UNSPECIFIED is refused rather than defaulted. A client that failed to set
/// this field means "I do not know", and the honest answer to that is not
/// `BACKLOG` — which would quietly move a finished task back onto the board.
///
/// This is the write that most needs its announce. `Store::set_task_status`
/// deliberately does not bump `resource_version`, so a client that refetches
/// on a version change learns nothing at all from a move; the event is the
/// only signal there is.
pub fn set_status(svc: &Service, watcher: &Watcher, req: &pb::TaskSetStatus) -> Result<pb::Task> {
    let id = required_id(&req.task_id)?;
    let actor = actor_from_wire(&req.actor)?;
    let status =
        status_from_wire(req.status).ok_or(DomainError::InvalidArgument { what: "status" })?;
    let before = svc.store.get_task(id)?.status;
    let task = svc.store.set_task_status(id, status, actor)?;
    // A move writes its STATUS_CHANGE note in the same transaction.
    announce_parts(watcher, &task, actor, &[pb::TaskPart::Status, pb::TaskPart::Notes]);
    // Into or out of Done or Cancelled: on its worktree's open tasks, or off.
    if is_closed(before) != is_closed(task.status)
        && let Some(lane) = task.worktree_id
    {
        watcher.announce_worktree_changed(lane);
    }
    // And the tasks blocked on it read differently (`Task.waiting_on`).
    if is_closed(before) != is_closed(task.status) {
        crate::task_starts::announce_dependents(svc, watcher, &task, actor)?;
    }
    if before != task.status && (is_an_item(before) || is_an_item(task.status)) {
        watcher.announce_needs_you();
    }
    // Ruling 3: a decision pushes, now as its task's notice, beside a review
    // and a finish (ov-94). The composer decides which moves are news.
    if before != task.status {
        watcher.task_event(&task, TaskEvent::Moved { to: task.status }, actor);
    }
    crate::task_starts::pb_one(svc, &task)
}

/// `note_from` for a caller known to be a person: the runner's own write on
/// a person's action (`pr_actions`). A request over the wire goes through
/// `note_from`, with its caller's seat.
pub fn note(svc: &Service, watcher: &Watcher, req: &pb::TaskNoteAppend) -> Result<pb::TaskNote> {
    note_from(svc, watcher, req, crate::caller_seat::Seat::Person)
}

/// `task.note`: append one entry to a task's record.
///
/// There is no counterpart that edits one, and there must never be. Correcting
/// the record is this call again with `supersedes` set: both entries stay
/// readable forever, because "we decided X, then learned better and decided Y"
/// is what a reader in three weeks needs to see.
///
/// `STATUS_CHANGE` and `CREATED` are refused by the store, not here — they are
/// written by the transactions that actually move or make a task, and a caller
/// appending one would be writing a claim no move ever produced.
///
/// An answer is a person's decision, so it is marked by who ran the CLI, by
/// its process, never by what it claims (`caller_seat`, ov-630): a `user`
/// answer from a claude in a shell pane has no `FARCOOLER_ACTOR`, so it
/// goes as that agent's own (the orchestrator's from its pane, `unknown` from
/// no pane of this runner), marked said from a pane (`extra.message.in_pane`,
/// written here, never taken from a caller) and queued as an agent message
/// (`Watcher::route_of`), never typed as the person's turn (R-78). One from
/// a caller not known to be a person is refused `in_pane`. A caller's own
/// `extra.message` is refused: it is the runner's record of a message.
pub fn note_from(svc: &Service, watcher: &Watcher, req: &pb::TaskNoteAppend, seat: crate::caller_seat::Seat) -> Result<pb::TaskNote> {
    let id = required_id(&req.task_id)?;
    let mut actor = actor_from_wire(&req.actor)?;
    let kind =
        note_kind_from_wire(req.kind).ok_or(DomainError::InvalidArgument { what: "kind" })?;
    // A rep relays its person's answers in a message; it never writes one (ov-494).
    crate::people::refuse_rep_answer(&svc.store, actor, Some(kind))?;
    let mut extra = extra_from_wire(&req.extra_json)?;
    // `rejected` belongs to a decision. On an answer it is another card's
    // options drawn under the owner's words, so it is refused, not stored.
    if kind != NoteKind::Decision && extra.get("rejected").is_some() {
        return Err(DomainError::InvalidArgument { what: "extra_json" });
    }
    if req.body.trim().is_empty() {
        return Err(DomainError::InvalidArgument { what: "body" });
    }
    // The code on a run's own button is the engine's to offer (ov-2171): on another's question it would have the
    // person decide the run without being told so.
    if kind == NoteKind::Question && extra["options"].as_array().into_iter().flatten().filter_map(|o| o.as_str())
        .any(|o| farcooler_store::wait_line::Answer::read(o).is_some_and(|a| a.is_coded()))
    {
        return Err(DomainError::InvalidArgument { what: "options" });
    }
    // An answer's `rejected` is derived here, from the question it answers,
    // never taken from the caller (refused above).
    if kind == NoteKind::Answer
        && let Some(rejected) = rejected_by_answer(svc, id, &req.body)?
        && let Some(map) = extra.as_object_mut()
    {
        map.insert("rejected".into(), serde_json::json!(rejected));
    }

    // A person's answer is queued to wake its agent in the same write
    // (`watch::answer_wake`).
    let supersedes = optional_id(req.supersedes.as_ref(), "supersedes")?;
    // And its comment stays its own: its workspace's cards, its own notes (ov-527).
    crate::people::refuse_rep_reach(&svc.store, actor, id, &extra, supersedes)?;
    // A workflow draft's card asks only what the daemon asked (ov-971).
    crate::workflow_drafts::refuse_on_card(svc, id, Some(kind), &extra, supersedes)?;
    // `message` is the runner's record of a queued message (who it is from,
    // whether it was said in a pane): a caller writing one would queue a
    // note and name its sender.
    if extra.get("message").is_some() {
        return Err(DomainError::InvalidArgument { what: "extra_json" });
    }
    let mut in_pane = false;
    if kind == NoteKind::Answer && actor == Actor::User {
        (actor, in_pane) = answer_actor(&svc.store, seat, &mut extra)?;
    }
    // Words said to a run's stop name it, so they never settle the ticket's own question (`wait_line`, ov-2171).
    if kind == NoteKind::Answer && let Some(map) = extra.as_object_mut() && !map.contains_key("stop") {
        let card = svc.store.get_task(id)?;
        if card.status == TaskStatus::NeedsDecision
            && let Some(stop) = farcooler_store::wait_line::waiting_question(card.status_since, &svc.store.questions_and_answers(id)?)
                .flatten().and_then(farcooler_store::wait_line::stop_of)
        {
            map.insert("stop".into(), stop.into());
        }
    }
    // Whose card a person's answer settled, when it wasn't theirs (ov-737).
    crate::answered_for::stamp(&svc.store, id, kind, actor, &mut extra)?;
    let (written, queued) = svc.store.add_note_waking(id, kind, actor, &req.body, extra, supersedes, in_pane)?;

    // The task rather than the note, because that is what a client re-reads —
    // and read after the append, so a `QUESTION` that moved nothing and one
    // that will be answered later look the same to a watcher.
    let task = svc.store.get_task(id)?;
    announce_parts(watcher, &task, actor, &[pb::TaskPart::Notes]);
    // A question or its answer on a task waiting on one moves the item
    // though the status does not: an answer only appends a note. So does any
    // note of the orchestrator's or a person's, which takes an overdue engine
    // stop back from the owner (`needs_you::stops`).
    let moves = matches!(kind, NoteKind::Question | NoteKind::Answer) || actor == Actor::Manager || actor.is_person();
    if task.status == TaskStatus::NeedsDecision && moves {
        watcher.announce_needs_you();
    }
    // Every client's answer arrives here, so this is where the agent waiting
    // on it is woken (`watch::answer_wake`).
    watcher.answered(&task, &written, queued);
    // A new question on a task waiting for a decision is its notice's news.
    if kind == NoteKind::Question {
        watcher.task_event(&task, TaskEvent::Asked, actor);
    }
    Ok(pb_note(&written))
}

/// Who an answer claiming `user` is from, by its caller's `seat` (ov-630),
/// marking `extra` when it's an agent's, and whether it was said in a pane.
/// As `message.send` does: the orchestrator's pane is the orchestrator,
/// another pane its own agent, and a caller in no pane of this runner an
/// agent nobody can name (`unknown`), never the person.
fn answer_actor(store: &farcooler_store::Store, seat: crate::caller_seat::Seat, extra: &mut serde_json::Value) -> Result<(Actor, bool)> {
    use crate::caller_seat::Seat;
    let pane = match seat {
        Seat::Person => return Ok((Actor::User, false)),
        Seat::Unreadable => return Err(DomainError::Conflict { what: "in_pane" }),
        Seat::Agent(pane) => pane,
    };
    if !extra.is_object() {
        *extra = serde_json::json!({});
    }
    extra["message"] = serde_json::json!({ "in_pane": true });
    let actor = match pane.map(|pane| (pane, store.get_terminal(pane))) {
        Some((_, Ok(t))) if t.role == farcooler_store::models::TerminalRole::Orchestrator => Actor::Manager,
        Some((pane, _)) => Actor::Agent { terminal: pane },
        None => Actor::Unknown,
    };
    Ok((actor, true))
}

/// The options of the task's latest question that `answer` did not pick.
///
/// `None` when there is no question with options, or when the answer is not
/// one of them: a free-text answer picked nothing from the list, so naming
/// the list's members as rejected would be a guess. Matched on trimmed,
/// case-insensitive text, which is what `farcooler task answer <option>` and
/// the apps' option buttons send.
fn rejected_by_answer(svc: &Service, task: Uuid, answer: &str) -> Result<Option<Vec<String>>> {
    let questions = svc.store.notes_for(task, Some(NoteKind::Question))?;
    let Some(options) = questions
        .last()
        .and_then(|q| q.extra.get("options"))
        .and_then(|o| o.as_array())
        .map(|o| o.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect::<Vec<_>>())
    else {
        return Ok(None);
    };
    // Unicode lowercase, so an option in any script matches itself however
    // the answer was cased. The latest question is the one asked, because an
    // agent that asks again before an answer has withdrawn the earlier ask.
    let same = |a: &str, b: &str| a.trim().to_lowercase() == b.trim().to_lowercase();
    if !options.iter().any(|o| same(o, answer)) {
        return Ok(None);
    }
    let rest: Vec<String> = options.into_iter().filter(|o| !same(o, answer)).collect();
    Ok((!rest.is_empty()).then_some(rest))
}

/// `task.block`: record that a task is waiting on another, or clear that.
///
/// One route for both directions; see `TaskBlockSet` in the proto for why.
/// Answers with everything the task is waiting on rather than with the one
/// edge, so a client renders the whole answer from one reply.
///
/// `reason` carries presence and is passed through with it, not flattened:
/// absent leaves the reason on an existing edge alone, `""` clears it. An
/// `unwrap_or_default()` here would put the two back together and make every
/// re-block an erasure -- which is exactly what it did until this route
/// stopped doing it.
///
/// A cycle is refused by the store. A deadlock the manager would never resolve
/// presents as a queue that quietly stopped moving rather than as an error,
/// which is exactly the failure this board exists to make visible.
pub fn block(
    svc: &Service,
    watcher: &Watcher,
    req: &pb::TaskBlockSet,
) -> Result<pb::TaskBlockList> {
    let id = required_id(&req.task_id)?;
    let blocked_by = required_id(&req.blocked_by)?;
    let actor = actor_from_wire(&req.actor)?;

    if req.clear {
        svc.store.unblock(id, blocked_by)?;
    } else {
        svc.store.set_block(id, blocked_by, req.reason.as_deref())?;
    }

    let blocks = svc.store.blocks_for(id)?;
    // Read rather than assumed: `unblock` succeeds on an edge that was never
    // there, and the task itself may have gone in the meantime, which is a
    // `NotFound` a caller should see rather than a silent success.
    let task = svc.store.get_task(id)?;
    announce(watcher, &task, actor);
    // A new edge is news; clearing one isn't.
    if !req.clear {
        watcher.task_event(&task, TaskEvent::Blocked { by: blocked_by }, actor);
    }
    Ok(pb::TaskBlockList { items: blocks.iter().map(pb_block).collect() })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ov-1298: a long-lived board, 1,500 tasks with long bodies and longer notes, passed the 1 MiB frame cap
    /// (1,315,517 bytes on Nov 16). Paged, every page fits and the pages add up to every task, whole; unpaged, as
    /// an older client asks, the reply fits by shortening finished tasks only. Notes never ride in a list.
    #[tokio::test]
    async fn a_long_board_lists_within_the_frame_cap() {
        use prost::Message;
        let (_dir, svc, repository) = crate::test_support::fixture().await;
        let line = |n: usize, what: &str| format!("{what} {n}: {}", "the long body a real ticket carries ".repeat(4));
        let board = svc.store.ensure_main_workspace(repository).unwrap().id;
        farcooler_store::testing::seed_board(&svc.store, board, Actor::User, |board| {
            for n in 0..1500 {
                let task = board.card_with(&farcooler_store::models::TaskUpdate {
                    title: format!("ticket {n}"),
                    intent: line(n, "intent").repeat(4),
                    acceptance: (0..4).map(|a| AcceptanceItem { id: Uuid::now_v7(), text: line(a, "acceptance"), met: false }).collect(),
                    constraints: vec![line(n, "constraint"), line(n, "constraint")],
                    labels: Vec::new(),
                    worktree_id: None,
                });
                board.progress_note(&task, &"a long progress note ".repeat(200));
                if n < 1400 { board.status(&task, farcooler_store::models::TaskStatus::Done); }
            }
        });
        let ask = |page_after: Option<bytes::Bytes>| pb::TaskListRequest {
            repository_id: repository.as_bytes().to_vec().into(), page_after, ..Default::default() };
        let frame = |list: &pb::TaskList| farcooler_protocol::framing::encode(&pb::WireEnvelope {
            protocol_version: farcooler_protocol::PROTOCOL_VERSION, message_id: farcooler_protocol::ids::new_id(),
            body: Some(pb::wire_envelope::Body::Response(pb::Response { request_id: farcooler_protocol::ids::new_id(),
                outcome: Some(pb::response::Outcome::Result(pb::Result { value: Some(pb::result::Value::TaskList(list.clone())) })) })),
        }).map(|f| f.len());
        let person = crate::people::Person::Owner;

        let whole: usize = svc.store.list_tasks(TaskScope::Repository(repository), None).unwrap().len();
        assert_eq!(whole, 1500);
        let mut seen = Vec::new();
        let mut after = bytes::Bytes::new();
        let mut pages = 0;
        loop {
            let page = list(&svc, &ask(Some(after.clone())), &person).unwrap();
            let bytes = frame(&page).expect("a page fits the frame cap");
            assert!(bytes <= farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES / 2 + 4096, "page of {bytes} bytes");
            pages += 1;
            for task in &page.items {
                assert!(task.intent.ends_with("carries "), "a paged task is whole");
                assert!(!task.encode_to_vec().windows(20).any(|w| w == b"a long progress note"), "no notes in a list");
            }
            seen.extend(page.items.iter().map(|t| t.title.clone()));
            match page.next_page_after { Some(next) => after = next, None => break }
        }
        assert!(pages > 2, "{pages} pages");
        assert_eq!(seen, (0..1500).map(|n| format!("ticket {n}")).collect::<Vec<_>>(), "every task once, in order");
        assert!(matches!(list(&svc, &ask(Some(bytes::Bytes::from_static(b"gone"))), &person),
            Err(DomainError::InvalidArgument { .. })), "a cursor that went is refused, so the client starts again");

        let unpaged = list(&svc, &ask(None), &person).unwrap();
        let bytes = frame(&unpaged).expect("an unpaged read fits the frame cap");
        eprintln!("1,500 tasks: {pages} pages; unpaged {bytes} bytes");
        assert_eq!(unpaged.items.len(), 1500);
        assert!(unpaged.next_page_after.is_none());
        let (done, open): (Vec<_>, Vec<_>) = unpaged.items.iter().partition(|t| t.status == pb::TaskStatus::Done as i32);
        assert!(open.iter().all(|t| t.intent.ends_with("carries ") && t.acceptance.iter().all(|a| a.text.ends_with("carries "))),
            "open tasks are never shortened");
        assert!(done.first().unwrap().intent.len() <= 200 + '…'.len_utf8(), "the oldest finished task is shortened first");
        assert_eq!(done.first().unwrap().acceptance.len(), 4, "its acceptance lines stay, to count");
        assert!(done.last().unwrap().intent.ends_with('…'), "the newest only to an excerpt");
    }

    /// A key from before the board had a prefix still names its task through
    /// the daemon's own handler, not just in the store: a pane launched
    /// before the upgrade still sends `FARCOOLER_TASK=-1`, and `task.get_by_key`
    /// is the route its CLI resolves that on. The runner opens a real
    /// schema-11 file, so migration 12 has renamed the task `ov-1` by then.
    #[tokio::test]
    async fn an_old_key_resolves_through_get_by_key() {
        let dir = tempfile::tempdir().unwrap();
        let (repository, task) = (Uuid::now_v7(), Uuid::now_v7());
        farcooler_store::testing::write_prefixless_board_at_schema_11(
            &dir.path().join("farcooler.db"),
            repository,
            task,
        );
        let svc = Service::open_in_old_fixture(dir.path().to_path_buf()).await.unwrap();
        let ask = |key: &str, repository_id: Vec<u8>| pb::TaskGetByKeyRequest {
            repository_id: repository_id.into(),
            key: key.to_string(),
        };

        for repository_id in [repository.as_bytes().to_vec(), Vec::new()] {
            let found = get_by_key(&svc, &ask("-1", repository_id)).unwrap().items;
            assert_eq!(found.len(), 1, "{found:?}");
            assert_eq!(found[0].id.as_ref(), task.as_bytes(), "the task the old key named");
            assert_eq!(found[0].key, "ov-1", "and it comes back under its new key");
        }
        let found = get_by_key(&svc, &ask("ov-1", Vec::new())).unwrap().items;
        assert_eq!(found.len(), 1, "the new key too");
    }

    /// Filing with an intent reads "Added" until a real revision dates it.
    #[tokio::test]
    async fn filing_a_task_with_an_intent_is_not_an_edit() {
        let dir = tempfile::tempdir().unwrap();
        let (repository, existing) = (Uuid::now_v7(), Uuid::now_v7());
        farcooler_store::testing::write_prefixless_board_at_schema_11(
            &dir.path().join("farcooler.db"),
            repository,
            existing,
        );
        let svc = std::sync::Arc::new(Service::open_in_old_fixture(dir.path().to_path_buf()).await.unwrap());
        let watcher = Watcher::new(svc.clone());

        let filed = create(
            &svc,
            &watcher,
            &pb::TaskCreate {
                repository_id: repository.as_bytes().to_vec().into(),
                title: "filed with an intent".into(),
                intent: "so the card says why".into(),
                actor: "user".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let id = Uuid::from_slice(&filed.id).unwrap();
        assert_eq!(filed.intent, "so the card says why", "the intent was stored");
        assert_eq!(farcooler_store::testing::edited_at(&svc.store, id), None, "filing read as an edit");
        assert_eq!(filed.updated_at, filed.created_at);

        let revised = update(
            &svc,
            &watcher,
            &pb::TaskUpdate {
                task_id: filed.id.clone(),
                expected_version: filed.resource_version,
                title: "filed with an intent".into(),
                intent: "a better reason".into(),
                actor: "user".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(farcooler_store::testing::edited_at(&svc.store, id).is_some(), "the control");
        assert!(revised.updated_at >= revised.created_at);
    }

    #[test]
    fn an_unnamed_actor_is_the_person_at_the_client() {
        assert_eq!(actor_from_wire("").unwrap(), Actor::User);
        assert_eq!(actor_from_wire("manager").unwrap(), Actor::Manager);
        let terminal = Uuid::now_v7();
        assert_eq!(
            actor_from_wire(&format!("agent:{terminal}")).unwrap(),
            Actor::Agent { terminal }
        );
    }

    #[test]
    fn a_word_that_does_not_parse_is_refused_rather_than_read_as_a_person() {
        // The failure this guards: an agent whose uuid was mistyped filing its
        // decisions under `user`, where nothing in the record would ever say
        // otherwise.
        // `runner` parses, and is still refused: only the daemon speaks as it.
        for raw in ["agent:not-a-uuid", "agent:", "AGENT", "robot", " user", "runner"] {
            assert!(
                matches!(
                    actor_from_wire(raw),
                    Err(DomainError::InvalidArgument { what: "actor" })
                ),
                "{raw} was accepted"
            );
        }
    }

    #[test]
    fn an_unspecified_enum_is_a_filter_and_never_a_value() {
        // Both halves of the rule the proto states. `None` here is what
        // `list` and `get` pass to the store as "no narrowing"; `set_status`
        // and `note` turn the same `None` into a refusal.
        assert_eq!(status_from_wire(pb::TaskStatus::Unspecified as i32), None);
        assert_eq!(note_kind_from_wire(pb::TaskNoteKind::Unspecified as i32), None);
        assert_eq!(status_from_wire(pb::TaskStatus::Done as i32), Some(TaskStatus::Done));
        assert_eq!(
            note_kind_from_wire(pb::TaskNoteKind::Decision as i32),
            Some(NoteKind::Decision)
        );
        // A number no version of this enum has ever defined. Refused, not
        // defaulted: a newer client naming a status this build does not know
        // must not have it silently read as the backlog.
        assert_eq!(status_from_wire(9999), None);
        assert_eq!(note_kind_from_wire(9999), None);
    }

    #[test]
    fn every_status_and_kind_survives_the_round_trip() {
        // A pair of tables mapped by hand in two directions, which is exactly
        // where an arm gets copied onto the wrong neighbor.
        for status in [
            TaskStatus::Backlog,
            TaskStatus::Todo,
            TaskStatus::NeedsDecision,
            TaskStatus::InProgress,
            TaskStatus::InReview,
            TaskStatus::Done,
            TaskStatus::Cancelled,
        ] {
            assert_eq!(status_from_wire(pb_status(status)), Some(status), "{status:?}");
        }
        for kind in [
            NoteKind::Decision,
            NoteKind::Finding,
            NoteKind::Question,
            NoteKind::Answer,
            NoteKind::Progress,
            NoteKind::Comment,
            NoteKind::StatusChange,
            NoteKind::Created,
        ] {
            assert_eq!(note_kind_from_wire(pb_note_kind(kind)), Some(kind), "{kind:?}");
        }
    }

    #[test]
    fn a_notes_structure_has_to_be_an_object() {
        assert_eq!(extra_from_wire("").unwrap(), serde_json::json!({}));
        assert_eq!(extra_from_wire("   ").unwrap(), serde_json::json!({}));
        assert_eq!(
            extra_from_wire(r#"{"rejected":["files"]}"#).unwrap(),
            serde_json::json!({ "rejected": ["files"] })
        );
        // Read by field name everywhere it is read, so anything without fields
        // is a value nothing downstream can ask a question of.
        for raw in ["[1,2]", "\"a string\"", "7", "{not json"] {
            assert!(
                matches!(
                    extra_from_wire(raw),
                    Err(DomainError::InvalidArgument { what: "extra_json" })
                ),
                "{raw} was accepted"
            );
        }
    }

    #[test]
    fn a_title_is_one_line_and_has_to_be_one() {
        assert_eq!(checked_title("  fix the thing  ").unwrap(), "fix the thing");
        for raw in ["", "   ", "\n\t"] {
            assert!(matches!(
                checked_title(raw),
                Err(DomainError::InvalidArgument { what: "title" })
            ));
        }
        // Bounded, because an agent writes these unattended.
        assert!(checked_title(&"a".repeat(200)).is_ok());
        assert!(checked_title(&"a".repeat(201)).is_err());
    }

    #[test]
    fn a_new_acceptance_item_gets_an_id_and_an_existing_one_keeps_its_own() {
        let fresh = acceptance_from_wire(&pb::TaskAcceptanceItem {
            id: bytes::Bytes::new(),
            text: "the suite is green".into(),
            met: false,
        })
        .unwrap();
        assert!(!fresh.id.is_nil(), "a new line is mintable without the client minting it");

        let held = Uuid::now_v7();
        let kept = acceptance_from_wire(&pb::TaskAcceptanceItem {
            id: id_bytes(held),
            text: "the suite is green".into(),
            met: true,
        })
        .unwrap();
        // Ticking a box must not make it a different box.
        assert_eq!(kept.id, held);
        assert!(kept.met);

        // Sixteen bytes that are not a uuid are a mistake, not a new item.
        assert!(acceptance_from_wire(&pb::TaskAcceptanceItem {
            id: bytes::Bytes::from_static(b"nope"),
            text: "x".into(),
            met: false,
        })
        .is_err());
    }

    #[test]
    fn an_unreadable_optional_id_is_refused_rather_than_dropped() {
        assert_eq!(optional_id(None, "worktree_id").unwrap(), None);
        let held = Uuid::now_v7();
        assert_eq!(optional_id(Some(&id_bytes(held)), "worktree_id").unwrap(), Some(held));
        // Quietly clearing the lane because sixteen bytes were malformed would
        // unpick a link the caller believes it just made.
        assert!(matches!(
            optional_id(Some(&bytes::Bytes::from_static(b"nope")), "worktree_id"),
            Err(DomainError::InvalidArgument { what: "worktree_id" })
        ));
    }

    /// `rejected` is a decision's field. An answer that carries one shows a
    /// stranger's options under it (ov-122's answer wore another card's), so
    /// the write is refused rather than stored.
    #[tokio::test]
    async fn only_a_decision_can_carry_rejected_options() {
        let (_dir, svc, repo) = crate::test_support::fixture().await;
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        let watcher = Watcher::new(svc.clone());
        let task = svc.store.create_task(workspace, "Pick", farcooler_store::models::Actor::User).unwrap();
        let write = |kind: pb::TaskNoteKind| {
            note(
                &svc,
                &watcher,
                &pb::TaskNoteAppend {
                    task_id: crate::wire::id_bytes(task.id),
                    kind: kind as i32,
                    actor: "user".into(),
                    body: "Deploy now".into(),
                    extra_json: r#"{"rejected":["Leave them"]}"#.into(),
                    ..Default::default()
                },
            )
        };
        assert!(matches!(
            write(pb::TaskNoteKind::Answer),
            Err(DomainError::InvalidArgument { what: "extra_json" })
        ));
        assert!(write(pb::TaskNoteKind::Decision).is_ok());
    }

    /// An answer records the OTHER options of the question it answers as its
    /// `rejected`, and only those: a question's options, nobody else's, and
    /// nothing at all for words that picked none of them.
    #[tokio::test]
    async fn an_answer_records_only_its_own_questions_other_options() {
        let (_dir, svc, repo) = crate::test_support::fixture().await;
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        let watcher = Watcher::new(svc.clone());
        let actor = farcooler_store::models::Actor::User;
        let task = svc.store.create_task(workspace, "Pick", actor).unwrap();
        // Another card's decision, the source of the stray text on ov-122.
        let other = svc.store.create_task(workspace, "Other", actor).unwrap();
        svc.store
            .add_note(other.id, NoteKind::Decision, actor, "Elsewhere", serde_json::json!({"rejected": ["Build read sync now"]}))
            .unwrap();
        svc.store
            .add_note(task.id, NoteKind::Question, actor, "Which?", serde_json::json!({"options": ["Deploy now", "Wait", "Drop it"]}))
            .unwrap();
        let answer = |body: &str| {
            let written = note(
                &svc,
                &watcher,
                &pb::TaskNoteAppend {
                    task_id: crate::wire::id_bytes(task.id),
                    kind: pb::TaskNoteKind::Answer as i32,
                    actor: "user".into(),
                    body: body.into(),
                    ..Default::default()
                },
            )
            .unwrap();
            serde_json::from_str::<serde_json::Value>(&written.extra_json).unwrap_or_default()
        };
        assert_eq!(answer(" deploy now ")["rejected"], serde_json::json!(["Wait", "Drop it"]));
        assert!(answer("Deploy relay-local now; stable later").get("rejected").is_none());
    }

    /// An agent that asks again before the first ask is answered has replaced
    /// it: an answer is read against the LATEST question, deterministically,
    /// and words that only the withdrawn question offered pick nothing.
    #[tokio::test]
    async fn a_second_question_before_an_answer_is_the_one_answered() {
        let (_dir, svc, repo) = crate::test_support::fixture().await;
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        let watcher = Watcher::new(svc.clone());
        let actor = farcooler_store::models::Actor::User;
        let task = svc.store.create_task(workspace, "Pick", actor).unwrap();
        for options in [serde_json::json!(["Alpha", "Beta"]), serde_json::json!(["Gamma", "ÉCOLE", "Delta"])] {
            svc.store
                .add_note(task.id, NoteKind::Question, actor, "Which?", serde_json::json!({ "options": options }))
                .unwrap();
        }
        let answer = |body: &str| {
            let written = note(
                &svc,
                &watcher,
                &pb::TaskNoteAppend {
                    task_id: crate::wire::id_bytes(task.id),
                    kind: pb::TaskNoteKind::Answer as i32,
                    actor: "user".into(),
                    body: body.into(),
                    ..Default::default()
                },
            )
            .unwrap();
            serde_json::from_str::<serde_json::Value>(&written.extra_json).unwrap_or_default()
        };
        assert_eq!(answer("gamma")["rejected"], serde_json::json!(["ÉCOLE", "Delta"]));
        assert_eq!(answer("école")["rejected"], serde_json::json!(["Gamma", "Delta"]));
        assert!(answer("Alpha").get("rejected").is_none(), "the withdrawn question's option");
    }
}
