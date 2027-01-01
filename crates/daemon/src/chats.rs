//! `workspace.chats` and `workspace.chat_read` (ov-2245): the workspaces as a
//! list of chats, one row each, read and followed by one call.
//!
//! **Cheap.** A row is made from what the runner already holds: its database
//! and what the watcher last saw. No transcript is opened and git is never
//! asked. A follow sends only the rows whose version differs from the one the
//! client says it holds, so nothing is kept per client here.
//!
//! **One broken workspace holds up no other.** The only thing that touches a
//! repository's folder is one `stat` per repository, all of them at once, each
//! off the async workers and given `PROBE_WAIT`. A folder that is gone or not
//! answering is said on its own rows. A workspace that can't be read says so
//! on its row.
//!
//! **Words are never logged.** Nothing here traces a row, a line or a
//! question, and every line is redacted and cut before it leaves.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{self as pb, AgentActivity, NeedsYouKind};
use farcooler_store::models::Workspace;
use prost::Message as _;
use tokio::sync::watch;
use tokio::time::Instant;
use uuid::Uuid;

use crate::people::{Person, reader_of};
use crate::service::Service;
use crate::watch::Watcher;
use crate::watch::chat_words::one_line;
use crate::wire::{id_bytes, parse_id};

/// The longest a follow is held open.
pub(crate) const MAX_WAIT: Duration = Duration::from_secs(25);
/// How long rows may go without being made again while a follow is held, for
/// a change nothing announces: a folder gone or back.
const LOOK_AGAIN: Duration = Duration::from_secs(5);
/// The least time between two makings of the rows for one follow.
const SETTLE: Duration = Duration::from_secs(1);
/// How long a repository's folder has to answer.
const PROBE_WAIT: Duration = Duration::from_millis(500);
/// The most rows a client may say it holds.
const MAX_HELD: usize = 2000;

/// Whether `person` sees workspaces at all. A runner has no narrower rule than
/// this, so a row is listed exactly where `workspace.list` lists it: every one
/// to the owner and to a member, none to a released device.
fn may_see(person: &Person) -> bool {
    !matches!(person, Person::Released)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Folder {
    There,
    Gone,
    Unreadable,
    Unanswering,
}

impl Folder {
    fn problem(self) -> &'static str {
        match self {
            Folder::There => "",
            Folder::Gone => "Its repository folder is gone.",
            Folder::Unreadable => "Its repository folder can’t be read.",
            Folder::Unanswering => "Its repository folder isn’t answering.",
        }
    }
}

fn stat(path: &Path) -> Folder {
    match std::fs::metadata(path) {
        Ok(found) if found.is_dir() => Folder::There,
        Ok(_) => Folder::Gone,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Folder::Gone,
        Err(_) => Folder::Unreadable,
    }
}

/// The probes under way, one per folder: a folder that hangs holds one
/// blocking thread, however often it is asked about.
static PROBES: LazyLock<Mutex<HashMap<PathBuf, watch::Receiver<Option<Folder>>>>> = LazyLock::new(Mutex::default);

fn probe(path: PathBuf, look: fn(&Path) -> Folder) -> watch::Receiver<Option<Folder>> {
    let mut under_way = PROBES.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(receiver) = under_way.get(&path) {
        return receiver.clone();
    }
    let (sender, receiver) = watch::channel(None);
    under_way.insert(path.clone(), receiver.clone());
    tokio::task::spawn_blocking(move || {
        let found = look(&path);
        PROBES.lock().unwrap_or_else(|e| e.into_inner()).remove(&path);
        let _ = sender.send(Some(found));
    });
    receiver
}

async fn answered(mut receiver: watch::Receiver<Option<Folder>>, by: Instant) -> Folder {
    match tokio::time::timeout_at(by, receiver.wait_for(Option::is_some)).await {
        Ok(Ok(found)) => found.unwrap_or(Folder::Unanswering),
        _ => Folder::Unanswering,
    }
}

/// Every folder's state, all asked at once.
async fn folders(paths: HashMap<Uuid, PathBuf>, look: fn(&Path) -> Folder) -> HashMap<Uuid, Folder> {
    let by = Instant::now() + PROBE_WAIT;
    let asked: Vec<_> = paths.into_iter().map(|(id, path)| (id, probe(path, look))).collect();
    let mut found = HashMap::new();
    for (id, receiver) in asked {
        found.insert(id, answered(receiver, by).await);
    }
    found
}

/// How many Needs You items each workspace has that are `viewer`'s or
/// nobody's, from the list `needs_you.list` answers with. An FYI needs nobody.
async fn needs_you(svc: &Service, watcher: &Watcher, viewer: &Person, may_control: bool) -> Result<HashMap<Vec<u8>, u32>> {
    let mut inputs = crate::needs_you::gather_to_count(svc, watcher).await?;
    watcher.observed_as(viewer, &mut inputs.observed);
    inputs.viewer = Some(viewer.clone());
    crate::needs_you::with_people(&svc.store, &mut inputs)?;
    let mut items = crate::needs_you::assemble(&inputs, std::time::SystemTime::now());
    if !may_control {
        items = crate::needs_you::redact_list_below_control(items);
    }
    let mut counts = HashMap::new();
    for item in items {
        if item.kind() != NeedsYouKind::Fyi && !crate::needs_you::concern::is_others(&item) {
            *counts.entry(item.workspace_id.to_vec()).or_insert(0) += 1;
        }
    }
    Ok(counts)
}

/// Every row `viewer` may see, in repository and workspace order.
pub(crate) async fn rows(svc: &Service, watcher: &Watcher, viewer: &Person, may_control: bool) -> Result<Vec<pb::WorkspaceChatRow>> {
    if !may_see(viewer) {
        return Ok(Vec::new());
    }
    let workspaces = svc.store.list_workspaces(None)?;
    let mut names = HashMap::new();
    let mut paths = HashMap::new();
    for repository in svc.list_repositories()? {
        names.insert(repository.id, repository.display_name.clone());
        paths.insert(repository.id, PathBuf::from(&repository.canonical_git_dir));
    }
    let found = folders(paths, stat).await;
    let counts = needs_you(svc, watcher, viewer, may_control).await;
    if let Err(error) = &counts {
        tracing::warn!(error = %error.what(), "could not count what needs a person for the chat list");
    }

    let reads = match reader_of(viewer) {
        Some(reader) => {
            let ids: Vec<Uuid> = workspaces.iter().map(|w| w.id).collect();
            svc.store.chat_reads(reader, &ids, crate::review::now_millis())?
        }
        None => HashMap::new(),
    };

    let mut rows = Vec::with_capacity(workspaces.len());
    for workspace in &workspaces {
        let mut row = pb::WorkspaceChatRow {
            workspace_id: id_bytes(workspace.id),
            repository_id: id_bytes(workspace.repository_id),
            name: workspace.name.clone(),
            repository_name: names.get(&workspace.repository_id).cloned().unwrap_or_default(),
            ordinal: workspace.ordinal,
            problem: found.get(&workspace.repository_id).map_or("", |f| f.problem()).to_string(),
            ..Default::default()
        };
        match &counts {
            Ok(counts) => row.needs_you = counts.get(row.workspace_id.as_ref()).copied().unwrap_or(0),
            Err(_) if row.problem.is_empty() => row.problem = "Couldn’t count what needs you.".to_string(),
            Err(_) => {}
        }
        let read = reads.get(&workspace.id).copied();
        if let Err(error) = fill(svc, watcher, viewer, may_control, workspace, read, &mut row).await {
            tracing::warn!(workspace = %workspace.id, error = %error.what(), "could not read a workspace's chat row");
            if row.problem.is_empty() {
                row.problem = "Couldn’t read this workspace.".to_string();
            }
        }
        row.version = version_of(&row);
        rows.push(row);
    }
    Ok(rows)
}

/// The orchestrator's half of a row.
async fn fill(
    svc: &Service,
    watcher: &Watcher,
    viewer: &Person,
    may_control: bool,
    workspace: &Workspace,
    read: Option<i64>,
    row: &mut pb::WorkspaceChatRow,
) -> Result<()> {
    if let Some((line, at)) = svc.store.chat_words(workspace.id)? {
        (row.words, row.at_ms, row.unread) = (one_line(&line), at, read.is_some_and(|read| at > read));
    }
    if let Some(orchestrator) = svc.live_orchestrator(workspace.id)? {
        row.orchestrator_terminal_id = Some(id_bytes(orchestrator.id));
        let activity = watcher.activity_for(viewer, orchestrator.id).await.0;
        row.activity = activity as i32;
        let step = match activity {
            AgentActivity::Working => watcher.signal(orchestrator.id).await,
            AgentActivity::Blocked if may_control => watcher.blocked_question(orchestrator.id).await,
            _ => None,
        };
        row.step = step.as_deref().map(one_line).unwrap_or_default();
    }
    Ok(())
}

fn version_of(row: &pb::WorkspaceChatRow) -> u64 {
    use std::hash::{DefaultHasher, Hash as _, Hasher as _};
    let mut hasher = DefaultHasher::new();
    row.encode_to_vec().hash(&mut hasher);
    hasher.finish()
}

/// What `rows` holds that `have` doesn't, and what `have` holds that is gone.
fn differing(rows: Vec<pb::WorkspaceChatRow>, have: &HashMap<Uuid, u64>) -> pb::WorkspaceChats {
    let listed: std::collections::HashSet<Uuid> = rows.iter().filter_map(|r| parse_id(&r.workspace_id)).collect();
    let mut removed: Vec<Uuid> = have.keys().filter(|id| !listed.contains(id)).copied().collect();
    removed.sort();
    pb::WorkspaceChats {
        rows: rows.into_iter().filter(|r| parse_id(&r.workspace_id).and_then(|id| have.get(&id)) != Some(&r.version)).collect(),
        removed: removed.into_iter().map(id_bytes).collect(),
    }
}

/// `workspace.chats`: the rows that differ from the ones held, waiting up to
/// `wait_ms` for one to. The caller is asked who they are each time the rows
/// are made, so a person removed while a follow is held is sent nothing.
pub(crate) async fn follow(
    svc: &Service,
    watcher: &Watcher,
    req: &pb::WorkspaceChatsRequest,
    arrived: Instant,
    may_control: bool,
    caller: impl Fn() -> Result<Person>,
) -> Result<pb::WorkspaceChats> {
    if req.have.len() > MAX_HELD {
        return Err(DomainError::InvalidArgument { what: "have" });
    }
    let have: HashMap<Uuid, u64> = req.have.iter().filter_map(|h| Some((parse_id(&h.workspace_id)?, h.version))).collect();
    let deadline = arrived + Duration::from_millis(u64::from(req.wait_ms)).min(MAX_WAIT);
    let mut events = watcher.subscribe();
    let mut moved = watcher.chat_changes();
    loop {
        // Seen before the rows are made, so a change during the making wakes.
        moved.borrow_and_update();
        events = events.resubscribe();
        let answer = differing(rows(svc, watcher, &caller()?, may_control).await?, &have);
        let now = Instant::now();
        if !answer.rows.is_empty() || !answer.removed.is_empty() || now >= deadline {
            return Ok(answer);
        }
        let settled = (now + SETTLE).min(deadline);
        tokio::select! {
            _ = events.recv() => {}
            _ = moved.changed() => {}
            () = tokio::time::sleep_until((now + LOOK_AGAIN).min(deadline)) => {}
        }
        tokio::time::sleep_until(settled).await;
    }
}

/// `workspace.chat_read`: `person` has read a workspace's words up to `at_ms`.
pub(crate) fn mark_read(svc: &Service, watcher: &Watcher, req: &pb::WorkspaceChatRead, person: &Person) -> Result<()> {
    let reader = reader_of(person).ok_or(DomainError::NotYours { what: "not_yours" })?;
    let workspace = parse_id(&req.workspace_id).ok_or(DomainError::NotFound)?;
    svc.store.get_workspace(workspace)?;
    if svc.store.mark_chat_read(reader, workspace, req.at_ms, crate::review::now_millis())? {
        watcher.chats_changed();
    }
    Ok(())
}

#[cfg(test)]
#[path = "chats_tests.rs"]
mod tests;
