//! The one thing a word names: a workspace, a worktree or a workflow's ticket
//! (ov-1885, reports/ov-1874.md).
//!
//! - **A full UUID is tried first**, so no name can take over an ID.
//! - **A name two things share is refused**, with both listed, never picked
//!   from.
//! - **A short ID is at least the 8 characters every listing prints.** Any
//!   ending of a UUID used to count, so `fc` could pick a workspace whose ID
//!   happened to end in it.

use std::error::Error;

use farcooler_protocol::v1 as pb;
use uuid::Uuid;

use crate::tasks::DispatchLink;
use crate::{Unresolved, resolve, resolve_repository, short_bytes, uuid_of};

/// How many characters of a UUID's end name it.
const SHORT: usize = 8;

/// Whether `word` could be a short ID or a whole UUID.
fn is_id(word: &str) -> bool {
    let word = word.trim().replace('-', "");
    word.len() >= SHORT && word.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `items` by the end of their ID, for a word long enough to be one.
fn by_id<'a, T>(items: &'a [T], word: &str, id_of: impl Fn(&T) -> &[u8], kind: &str) -> Result<&'a T, Unresolved> {
    if is_id(word) {
        return resolve(items, word, id_of, kind);
    }
    Err(Unresolved::Missing(format!("no {kind} matching {word:?}")))
}

// ---- workspaces ----

/// The workspace `given` names for a command run with `--repo` and in a pane
/// of the workspace `env`.
///
/// A name is looked for among `scope`'s, since every repository has a Main. A
/// UUID, a prefix and a short ID are each unique on the runner, so without
/// `--repo` they are looked for on all of it.
pub(crate) fn find_workspace<'a>(
    all: &'a [pb::Workspace],
    repositories: &[pb::Repository],
    repo: Option<&str>,
    env: Option<Uuid>,
    given: &str,
) -> Result<&'a pb::Workspace, String> {
    let named = scope(all, repositories, repo, env)?;
    if repo.is_some() {
        return among(&named, &named, repositories, given);
    }
    let everywhere: Vec<&pb::Workspace> = all.iter().collect();
    among(&named, &everywhere, repositories, given)
}

/// The workspaces a bare name is looked for among: `--repo`'s, or the only
/// repository's, or those of the repository the pane's own workspace is in.
/// Failing all three, every one.
pub(crate) fn scope<'a>(
    all: &'a [pb::Workspace],
    repositories: &[pb::Repository],
    repo: Option<&str>,
    env: Option<Uuid>,
) -> Result<Vec<&'a pb::Workspace>, String> {
    let in_repository = |id: &[u8]| all.iter().filter(|w| w.repository_id.as_ref() == id).collect();
    if let Some(name) = repo {
        return Ok(in_repository(&resolve_repository(repositories, name)?.id));
    }
    if let [only] = repositories {
        return Ok(in_repository(&only.id));
    }
    if let Some(own) = env.and_then(|id| all.iter().find(|w| uuid_of(&w.id) == id)) {
        return Ok(in_repository(&own.repository_id));
    }
    Ok(all.iter().collect())
}

/// `given` among `workspaces` alone, for a command already held to one
/// repository.
pub(crate) fn resolve_workspace<'a>(
    workspaces: &'a [pb::Workspace],
    repositories: &[pb::Repository],
    given: &str,
) -> Result<&'a pb::Workspace, String> {
    let all: Vec<&pb::Workspace> = workspaces.iter().collect();
    among(&all, &all, repositories, given)
}

/// By UUID, then by name (ignoring case) or current prefix, then by a prefix
/// it used to have, then by short ID. A word that is one workspace's prefix
/// and another's name, or two workspaces' name, is refused with each listed.
fn among<'a>(
    named: &[&'a pb::Workspace],
    everywhere: &[&'a pb::Workspace],
    repositories: &[pb::Repository],
    given: &str,
) -> Result<&'a pb::Workspace, String> {
    let word = given.trim().to_lowercase();
    if let Ok(id) = Uuid::parse_str(&word)
        && let Some(w) = everywhere.iter().find(|w| uuid_of(&w.id) == id)
    {
        return Ok(w);
    }
    let mut found: Vec<&pb::Workspace> = named.iter().copied().filter(|w| w.name.to_lowercase() == word).collect();
    let names = found.len();
    for w in everywhere.iter().filter(|w| w.task_prefix.to_lowercase() == word) {
        if !found.iter().any(|f| f.id == w.id) {
            found.push(w);
        }
    }
    match found.as_slice() {
        [one] => return Ok(one),
        [] => {}
        several => {
            let listed: Vec<String> = several
                .iter()
                .map(|w| format!("{} ({}, in {})", w.name, w.task_prefix, repository_name(repositories, &w.repository_id)))
                .collect();
            let listed = listed.join(", ");
            return Err(if names == several.len() {
                format!(
                    "{names} workspaces are called \"{given}\": {listed}. name one by its prefix, or say which repository with --repo"
                )
            } else {
                format!(
                    "\"{given}\" is one workspace's prefix and another's name: {listed}. name one by its short id from workspace list"
                )
            });
        }
    }
    if let Some(w) = everywhere.iter().find(|w| w.former_prefixes.iter().any(|p| p.to_lowercase() == word)) {
        return Ok(w);
    }
    let owned: Vec<(&[u8], &'a pb::Workspace)> = everywhere.iter().map(|w| (w.id.as_ref(), *w)).collect();
    by_id(&owned, given, |(id, _)| *id, "workspace").map(|(_, w)| *w).map_err(String::from)
}

pub(crate) fn repository_name(repositories: &[pb::Repository], id: &[u8]) -> String {
    repositories.iter().find(|r| r.id.as_ref() == id).map_or_else(|| short_bytes(id), |r| r.display_name.clone())
}

// ---- worktrees ----

/// A worktree by its UUID, then the name it was given, then its short ID.
///
/// Name before short ID: people type the task they gave it. The name as it is
/// spelled wins, and otherwise case is ignored. One that two worktrees share
/// is refused, with the short ID of each. A miss is typed (`Unresolved`), so
/// `--json` says `code: not-found`.
pub(crate) fn find_worktree<'a>(worktrees: &'a [pb::Worktree], needle: &str) -> Result<&'a pb::Worktree, Unresolved> {
    if let Ok(id) = Uuid::parse_str(needle.trim())
        && let Some(w) = worktrees.iter().find(|w| uuid_of(&w.id) == id)
    {
        return Ok(w);
    }
    let mut named: Vec<&pb::Worktree> = worktrees.iter().filter(|w| w.task_name == needle).collect();
    if named.is_empty() {
        let word = needle.trim().to_lowercase();
        named = worktrees.iter().filter(|w| w.task_name.to_lowercase() == word).collect();
    }
    match named.as_slice() {
        [one] => Ok(one),
        [] => by_id(worktrees, needle, |w| &w.id, "worktree"),
        several => {
            let listed: Vec<String> = several.iter().map(|w| format!("{} ({})", short_bytes(&w.id), w.branch)).collect();
            Err(Unresolved::Ambiguous(format!(
                "{} worktrees are called {needle:?}: {}. name one by its short id",
                several.len(),
                listed.join(", ")
            )))
        }
    }
}

/// `find_worktree`, reading the list.
pub(crate) async fn resolve_worktree_id<L: DispatchLink>(link: &mut L, needle: &str) -> Result<Uuid, Box<dyn Error>> {
    let worktrees = crate::list_worktrees(link).await?;
    Ok(uuid_of(&find_worktree(&worktrees, needle)?.id))
}

// ---- what a workflow command names ----

/// The workspace a `workflow` command names, found as `task --workspace` finds
/// one. A full UUID is sent as it is, with nothing read.
pub(crate) async fn workflow_workspace<L: DispatchLink>(
    link: &mut L,
    given: &str,
    env: Option<Uuid>,
) -> Result<Uuid, Box<dyn Error>> {
    if let Ok(id) = Uuid::parse_str(given.trim()) {
        return Ok(id);
    }
    if !crate::workspaces::has_workstreams(&link.capabilities()) {
        return Err(crate::workspaces::NO_WORKSPACES.into());
    }
    let repositories = crate::list_repositories(link).await?;
    let all = crate::workspaces::workspaces_on(link, None).await?;
    Ok(uuid_of(&find_workspace(&all, &repositories, None, env, given)?.id))
}

/// The name the engine holds for the ticket `given` names: by key or former
/// key, then by short ID or UUID.
///
/// The engine holds nearly every ticket by its key. A word that isn't the key
/// as spelled may still be exactly what it holds (a ticket admitted under its
/// former key), so then its own names are read first. A word that names no
/// ticket goes as it was typed: a landing group has a name and no ticket, and
/// the engine refuses one it doesn't know.
pub(crate) async fn workflow_item<L: DispatchLink>(
    link: &mut L,
    workspace: Uuid,
    given: &str,
) -> Result<String, Box<dyn Error>> {
    let word = given.trim().to_lowercase();
    let mut found = crate::tasks::tasks_with_key(link, None, &word).await?;
    if found.is_empty() && is_id(&word) {
        let wanted = word.replace('-', "");
        found = board(link, workspace).await?.into_iter().filter(|t| uuid_of(&t.id).simple().to_string().ends_with(&wanted)).collect();
    }
    // Two boards from before prefixes can each have a `-3`: this board's.
    if found.len() > 1 {
        found.retain(|t| t.workspace_id.as_ref() == workspace.as_bytes().as_slice());
        if found.len() != 1 {
            return Err(format!("{given:?} names more than one ticket. use its key").into());
        }
    }
    let Some(task) = found.pop() else { return Ok(given.to_string()) };
    if task.key == given {
        return Ok(task.key);
    }
    let snapshot = crate::workflow::read_snapshot(link, workspace, false).await?;
    let state = &snapshot["state"];
    let holds = |name: &str| ["items", "archive"].iter().any(|part| state[part].get(name).is_some());
    Ok(if !holds(&task.key) && holds(given) { given.to_string() } else { task.key })
}

/// Every ticket on `workspace`'s board.
async fn board<L: DispatchLink>(link: &mut L, workspace: Uuid) -> Result<Vec<pb::Task>, Box<dyn Error>> {
    let all = crate::workspaces::workspaces_on(link, None).await?;
    let Some(own) = all.into_iter().find(|w| uuid_of(&w.id) == workspace) else { return Ok(Vec::new()) };
    let board = crate::tasks::Board { repository: uuid_of(&own.repository_id), workspace: Some(own), has_workspaces: true };
    Ok(crate::tasks::board_in(link, &board, None, None).await?.items)
}

#[cfg(test)]
#[path = "names_tests.rs"]
mod tests;
