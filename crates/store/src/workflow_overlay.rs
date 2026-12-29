//! ov-958: a landing group shown as a Landing (ov-950, lane 7). Read-time only: the group item
//! in the engine's state is the one truth, and nothing here is stored. A live group renders as
//! the board's `Landing` and its current verb maps to a `LandingPhase`, so the Mac, the phones
//! and the CLI need no change. Old landing rows stay as history.
//!
//! | The group is at | Phase |
//! |---|---|
//! | Blocked, the target's turn not yet its own | Waiting for the earlier landing |
//! | `await-base` | Waiting for main |
//! | `fold` | Integrating |
//! | `run`, `push` | Gating locally |
//! | `await-ci` | Waiting for CI (CI failed, when the SHA's read says so) |
//! | A wait on a person | Ready to land |
//! | Failed after a push, CI's read of that commit failed | CI failed |
//! | Any other failure, or uncertain | Stalled |
//!
//! A group that landed leaves live state on the next step but keeps an archive entry (name,
//! tickets, pushed commit, time), so it stays drawn as Landed until its tickets leave the board.
//! A ticket draws in one group only: a live group wins, then the newest finished one.
use std::collections::BTreeMap;

use rusqlite::{OptionalExtension, params};
use uuid::Uuid;

use farcooler_core::Result;
use farcooler_workflow::{Item, LandingCi, Phase, State, StageKind, digest};

use crate::board_ci::{CiRead, CiStatus, sha_subject};
use crate::error::map_err;
use crate::landing_phase::LandingPhase;
use crate::landings::{Landing, LandingState, Route};
use crate::models::{TaskStatus, get_uuid};
use crate::store::Store;

/// A live group as the board draws it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupLanding {
    /// The group's item id in the engine.
    pub group: String,
    /// Its name in the definition ("landing").
    pub name: String,
    /// The tickets it holds, in the order they joined.
    pub tickets: Vec<Uuid>,
    /// The commit it pushed, once a push has passed. `await-ci` follows this.
    pub pushed_sha: Option<String>,
    pub since: i64,
    pub reason: Option<String>,
    phase: Phase,
    /// It waits at its provider's usage limit (ov-2052).
    at_limit: bool,
    verb: Option<StageKind>,
    after_push: bool,
    /// The group's steps, as its definition lists them, each with where the group is in it.
    /// Empty for a group that landed and left live state: the archive keeps no definition.
    pub steps: Vec<GroupStep>,
    /// Each member ticket with the commit it joined with.
    pub commits: Vec<(Uuid, String)>,
    /// It had tickets and a later or live group took every one of them.
    pub superseded: bool,
    /// The item's fence: it rises with every move, so it makes a floor for a landing's version (ov-1765).
    pub fence: u64,
}

/// One step of a group, and where the group is in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupStep {
    pub id: String,
    pub kind: String,
    pub progress: StepProgress,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StepProgress { Done, Active, Waiting, Failed, Pending }

impl GroupLanding {
    /// Landed, failed or cancelled: it will not move again.
    pub fn is_finished(&self) -> bool { matches!(self.phase, Phase::Done | Phase::Failed | Phase::Cancelled) }

    /// What it is doing, given what CI says of its pushed commit.
    pub fn phase(&self, ci: Option<&CiRead>) -> LandingPhase {
        match (&self.phase, &self.verb) {
            (Phase::Done, _) => LandingPhase::Landed,
            (Phase::Cancelled, _) => LandingPhase::Dropped,
            (Phase::Failed, _) if self.after_push && ci.is_some_and(|c| c.status == CiStatus::Failed) => LandingPhase::CiFailed,
            (Phase::Failed | Phase::Uncertain, _) => LandingPhase::Stalled,
            (Phase::Blocked, _) if self.at_limit => LandingPhase::Stalled,
            (Phase::Blocked, _) => LandingPhase::WaitingForPreviousLanding,
            (Phase::WaitingApproval | Phase::WaitingReview, _) => LandingPhase::ReadyToLand,
            (_, Some(StageKind::AwaitBase)) => LandingPhase::WaitingForMain,
            (_, Some(StageKind::Fold)) => LandingPhase::Integrating,
            (_, Some(StageKind::AwaitCi)) if ci.is_some_and(|c| c.status == CiStatus::Failed) => LandingPhase::CiFailed,
            (_, Some(StageKind::AwaitCi)) => LandingPhase::WaitingForCi,
            _ => LandingPhase::GatingLocally,
        }
    }

    /// The stored-state word a landing in that phase would carry.
    pub fn state(&self, ci: Option<&CiRead>) -> LandingState {
        match self.phase(ci) {
            LandingPhase::Landed => LandingState::Landed,
            LandingPhase::Dropped => LandingState::Dropped,
            LandingPhase::CiFailed => LandingState::Red,
            // CI on the candidate's branch, before the push (ov-1269): still checking, nothing pushed to the target.
            LandingPhase::WaitingForCi if self.pushed_sha.is_none() => LandingState::Gating,
            LandingPhase::WaitingForCi if ci.is_some_and(|c| c.status == CiStatus::Passed) => LandingState::Green,
            LandingPhase::WaitingForCi => LandingState::Pushed,
            LandingPhase::GatingLocally => LandingState::Gating,
            _ => LandingState::Open,
        }
    }

    /// The `Landing` row it renders as. Its id is stable for the group, and its number is 0:
    /// the title is what a person reads.
    pub fn landing(&self, workspace: Uuid, ci: Option<&CiRead>) -> Landing {
        let id = Uuid::parse_str(&farcooler_workflow::group_landing_id(&workspace.to_string(), &self.group)).unwrap_or_else(|_| Uuid::nil());
        Landing {
            id, workspace_id: workspace, number: 0, route: Route::Push, base: String::new(),
            pushed_sha: self.pushed_sha.clone(), state: self.state(ci), state_since: self.since,
            lander_id: None, title: title_of(&self.name), collecting: false, actor: "runner".into(),
            created_at: self.since, landed_at: None, resource_version: 0, tickets: self.tickets.clone(),
        }
    }
}

/// "landing" reads as "Landing"; a longer name keeps its words.
fn title_of(name: &str) -> String {
    let words = name.replace(['-', '_'], " ");
    let mut chars = words.chars();
    chars.next().map_or_else(|| "Landing".to_string(), |c| c.to_uppercase().chain(chars).collect())
}

fn is_group(item: &Item) -> bool { item.group_of.is_some() }

/// The commit a group has pushed: its candidate, once a push step is behind it.
fn pushed(item: &Item) -> Option<String> {
    let push = item.definition.stages.iter().position(|s| s.kind == StageKind::Push)?;
    (item.stage > push).then(|| item.candidate.clone()).flatten()
}

/// Every group in `state` worth drawing, with tickets resolved by `task_of`: the live ones, any
/// that failed and wait to be cancelled, and the ones that landed (kept in the archive). A ticket
/// draws in one group only: a live group first, then the newest finished one, so a rejected
/// ticket that rebuilt shows on its new group and not on the stale one. A finished group with
/// no ticket left, or none it can name, is not drawn.
pub fn groups_in(state: &State, task_of: &dyn Fn(&str) -> Option<Uuid>, since: &dyn Fn(&str) -> i64) -> Vec<GroupLanding> {
    let mut all: Vec<GroupLanding> = state.items.iter().filter(|(_, i)| is_group(i)).map(|(id, item)| {
        let name = item.group_of.as_ref().map(|g| g.name.clone()).unwrap_or_default();
        let sha = pushed(item);
        let ended = matches!(item.phase, Phase::Done);
        let steps = item.definition.stages.iter().enumerate().map(|(i, stage)| GroupStep {
            id: stage.id.clone(),
            kind: serde_json::to_value(&stage.kind).ok().and_then(|v| match v {
                serde_json::Value::String(s) => Some(s),
                serde_json::Value::Object(o) => o.keys().next().cloned(),
                _ => None,
            }).unwrap_or_else(|| stage.id.clone()),
            progress: if ended || i < item.stage { StepProgress::Done } else if i > item.stage { StepProgress::Pending } else {
                match item.phase {
                    Phase::Failed | Phase::Uncertain | Phase::Cancelled => StepProgress::Failed,
                    Phase::Blocked | Phase::WaitingApproval | Phase::WaitingReview => StepProgress::Waiting,
                    _ => StepProgress::Active,
                }
            },
        }).collect();
        let by_ticket: BTreeMap<&str, &str> = item.members.iter().map(|m| (m.item.as_str(), m.candidate.as_str())).collect();
        let commits = item.members.iter().map(|m| &m.item).chain(&item.handed).filter_map(|i| {
            Some((task_of(i)?, by_ticket.get(i.as_str()).map(|c| (*c).to_owned()).unwrap_or_default()))
        }).collect();
        GroupLanding {
            steps, commits, superseded: false, fence: item.fence,
            group: id.clone(), name,
            tickets: item.members.iter().map(|m| &m.item).chain(&item.handed).filter_map(|i| task_of(i)).collect(),
            after_push: sha.is_some(), pushed_sha: sha, since: if item.since_ms > 0 { item.since_ms } else { since(id) },
            reason: item.failed_reason().or_else(|| item.landing_hold().map(str::to_owned))
                .or_else(|| item.landing_ci.as_ref().and_then(LandingCi::note)), phase: item.phase.clone(), at_limit: item.at_limit() || item.outage_wait().is_some() || item.self_test_wait().is_some(), verb: item.definition.stages.get(item.stage).map(|s| s.kind.clone()),
        }
    }).collect();
    // A group that landed has left live state; its archive entry keeps what the board draws.
    for (id, archived) in &state.archive {
        let (Phase::Done, Some(group)) = (&archived.phase, &archived.group) else { continue };
        all.push(GroupLanding {
            steps: Vec::new(), superseded: false, fence: 0,
            commits: group.tickets.iter().filter_map(|i| Some((task_of(i)?, group.pushed.clone().unwrap_or_default()))).collect(),
            group: id.clone(), name: group.name.clone(),
            tickets: group.tickets.iter().filter_map(|i| task_of(i)).collect(),
            pushed_sha: group.pushed.clone(), after_push: group.pushed.is_some(),
            since: if group.since_ms > 0 { group.since_ms } else { since(id) },
            reason: group.landing_ci.as_ref().and_then(LandingCi::note), phase: Phase::Done, at_limit: false, verb: None,
        });
    }
    let finished = GroupLanding::is_finished;
    let mut order: Vec<usize> = (0..all.len()).collect();
    order.sort_by_key(|&i| (finished(&all[i]), std::cmp::Reverse(all[i].since)));
    let mut claimed = std::collections::BTreeSet::new();
    let mut keep = vec![true; all.len()];
    for i in order {
        let held = !all[i].tickets.is_empty();
        all[i].tickets.retain(|t| claimed.insert(*t));
        all[i].superseded = held && all[i].tickets.is_empty();
        // Commits follow the tickets kept, so a ticket shows on one landing only.
        let kept = all[i].tickets.clone();
        all[i].commits.retain(|(t, _)| kept.contains(t));
        keep[i] = !(finished(&all[i]) && all[i].tickets.is_empty());
    }
    all.into_iter().zip(keep).filter_map(|(g, k)| k.then_some(g)).collect()
}

pub(crate) struct MainLandingCi {
    pub sha: String,
    pub since: i64,
    pub result: LandingCi,
}

/// Preserve the current main verdict even if every ticket it carried left the board.
fn main_ci_in(state: &State) -> Option<MainLandingCi> {
    let live = state.items.iter().filter(|(_, i)| is_group(i) && matches!(i.phase, Phase::Done | Phase::Failed | Phase::Cancelled))
        .filter_map(|(id, i)| Some((id, i.pushed.as_ref()?, i.landing_ci.as_ref()?)));
    let archived = state.archive.iter().filter_map(|(id, a)| {
        let group = a.group.as_ref()?;
        Some((id, group.pushed.as_ref()?, group.landing_ci.as_ref()?))
    });
    live.chain(archived).max_by_key(|(id, _, ci)| (ci.observed_ms(), *id))
        .map(|(_, sha, result)| MainLandingCi { since: result.observed_ms(), sha: sha.clone(), result: result.clone() })
}

impl Store {
    /// The live landing groups on `workspace`, drawn as landings.
    pub fn workflow_groups(&self, workspace: Uuid) -> Result<Vec<GroupLanding>> {
        Ok(self.workflow_groups_and_main_ci(workspace)?.0)
    }

    pub(crate) fn workflow_groups_and_main_ci(&self, workspace: Uuid) -> Result<(Vec<GroupLanding>, Option<MainLandingCi>)> {
        let name = workspace.to_string();
        let Some(state) = self.workflow_state(&name).map_err(|e| { tracing::warn!(error = %e, "workflow state unreadable"); farcooler_core::DomainError::OperationFailed })? else {
            return Ok((Vec::new(), None));
        };
        if !state.items.values().any(is_group) && !state.archive.values().any(|a| a.group.is_some()) { return Ok((Vec::new(), None)); }
        let conn = self.read();
        let owned: BTreeMap<String, Uuid> = {
            let mut stmt = conn
                .prepare("SELECT item, task_id FROM workflow_owned_items WHERE workspace = ?1 AND task_id IS NOT NULL")
                .map_err(map_err)?;
            let rows = stmt.query_map(params![name], |r| Ok((r.get::<_, String>(0)?, get_uuid(r, 1)?))).map_err(map_err)?;
            rows.collect::<rusqlite::Result<_>>().map_err(map_err)?
        };
        let moved = |group: &str| -> i64 {
            // The newest event that changed the group: its notice line names it.
            let found: Option<String> = conn
                .query_row(
                    "SELECT payload FROM workflow_events WHERE workspace = ?1 AND notices LIKE ?2
                      ORDER BY revision DESC LIMIT 1",
                    params![name, format!("%\"{group}:%")], |r| r.get(0),
                )
                .optional()
                .ok()
                .flatten();
            found
                .and_then(|p| serde_json::from_str::<serde_json::Value>(&p).ok())
                .and_then(|v| v.get("now_ms").and_then(serde_json::Value::as_i64))
                .unwrap_or(0)
        };
        let main = crate::workflow::landing_ci::verdicts(&conn, Some(&state.workspace), None)
            .map_err(|e| { tracing::warn!(error = %e, "landing CI verdict unreadable"); farcooler_core::DomainError::OperationFailed })?.into_iter().next()
            .map(|v| MainLandingCi { sha: v.sha, since: v.ci.observed_ms(), result: v.ci })
            .or_else(|| main_ci_in(&state));
        Ok((groups_in(&state, &|item| owned.get(item).copied(), &moved), main))
    }

    /// Every board's pushed group commits, for the CI watch to read (`ci_watch::wanted`).
    pub fn workflow_ci_subjects(&self) -> Result<Vec<(Uuid, String)>> {
        let mut out = Vec::new();
        for name in self.workflow_workspaces().map_err(|e| { tracing::warn!(error = %e, "workflow state unreadable"); farcooler_core::DomainError::OperationFailed })? {
            let Ok(workspace) = Uuid::parse_str(&name) else { continue };
            let (groups, main) = self.workflow_groups_and_main_ci(workspace)?;
            let mut subjects: std::collections::BTreeSet<_> = groups.into_iter().filter(|g| g.phase != Phase::Done)
                .filter_map(|g| g.pushed_sha).collect();
            if let Some(main) = main.filter(|ci| matches!(ci.result, LandingCi::Red { .. })) {
                subjects.insert(main.sha);
            }
            out.extend(subjects.iter().map(|sha| (workspace, sha_subject(sha))));
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests;

/// A landing as the Landings page reads it (ov-1765): the landing, its steps and its commits, with
/// a version that rises whenever any of them changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LandingEntry {
    pub view: crate::plan_read::LandingView,
    pub version: u64,
    pub steps: Vec<GroupStep>,
    /// Each ticket's key, with the commit it joined with, its title, and how many review rounds it took (ov-1978).
    pub commits: Vec<(Uuid, String, String, String, u32)>,
}

/// Where `landing.list` stopped: the `since` and id of the last landing it returned.
pub fn landing_cursor(entry: &LandingEntry) -> String {
    format!("{}:{}", entry.view.landing.state_since, entry.view.landing.id)
}

fn parse_cursor(cursor: &str) -> Option<(i64, Uuid)> {
    let (since, id) = cursor.split_once(':')?;
    Some((since.parse().ok()?, Uuid::parse_str(id).ok()?))
}

/// Each ticket a landing draws, by id, with its key, title and review rounds.
type TicketKeys = std::collections::HashMap<Uuid, (String, String, u32)>;

/// What one watcher pass found: every landing's fingerprint, and the entries that changed.
pub type LandingChanges = (Vec<(Uuid, u64)>, Vec<LandingEntry>);

impl Store {
    /// Every landing on `workspace`, newest first by when it last changed step or phase, with
    /// the summary filled from its tickets' titles. The keys and titles of every ticket drawn are
    /// read in one pass on one connection, not a read per ticket, so a board with hundreds of
    /// landings in its history stays cheap to read (ov-1765). The second answer is each ticket's
    /// key, for `landing_entry_of`.
    fn landing_entries(&self, workspace: Uuid) -> Result<(Vec<(GroupLanding, crate::plan_read::LandingView)>, TicketKeys)> {
        let (groups, _) = self.workflow_groups_and_main_ci(workspace)?;
        let (ci, names) = {
            let conn = self.read();
            let ci = crate::board_ci::ci_of(&conn, workspace)?;
            let mut stmt = conn.prepare_cached(&format!("SELECT key, title, status, ({}) FROM tasks WHERE id = ?1",
                crate::review_rounds::ROUNDS_OF_TASK)).map_err(map_err)?;
            let mut names: std::collections::HashMap<Uuid, (String, String, String, u32)> = std::collections::HashMap::new();
            for id in groups.iter().flat_map(|g| g.tickets.iter().chain(g.commits.iter().map(|(t, _)| t))) {
                if names.contains_key(id) { continue; }
                let row = stmt.query_row(params![crate::models::uuid_blob(*id)], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, u32>(3)?)))
                    .optional().map_err(map_err)?;
                if let Some(row) = row { names.insert(*id, row); }
            }
            (ci, names)
        };
        let mut out: Vec<_> = groups.into_iter().map(|group| {
            let read = group.pushed_sha.as_deref().map(sha_subject).and_then(|s| ci.iter().find(|c| c.subject == s));
            let landing = group.landing(workspace, read);
            let summary = group.tickets.iter().filter_map(|t| names.get(t))
                .map(|(_, title, _, _)| crate::plan_read::sentence(title)).collect::<Vec<_>>().join("; ");
            let view = crate::plan_read::LandingView {
                title: crate::landings::landing_title(&landing), landing, summary, spend: Default::default(),
                phase: group.phase(read), phase_since: group.since, reason: group.reason.clone(),
            };
            (group, view)
        }).collect();
        let closures = self.landing_closures_on(workspace)?;
        for (group, view) in &mut out {
            let done = !view.landing.tickets.is_empty() && view.landing.tickets.iter().all(|t| {
                names.get(t).and_then(|(_, _, status, _)| TaskStatus::parse(status)).is_some_and(TaskStatus::is_closed)
            });
            crate::landing_closures::settle(view, &closures, done, group.superseded);
        }
        out.sort_by_key(|e| std::cmp::Reverse((e.1.landing.state_since, e.1.landing.id)));
        Ok((out, names.into_iter().map(|(id, (key, title, _, rounds))| (id, (key, title, rounds))).collect()))
    }

    fn landing_entry_of(&self, keys: &TicketKeys, group: GroupLanding, view: crate::plan_read::LandingView) -> LandingEntry {
        let commits = group.commits.iter().map(|(task, sha)| {
            let (key, title, rounds) = keys.get(task).cloned().unwrap_or_default();
            (*task, key, sha.clone(), title, rounds)
        }).collect();
        // The base is the group's fence, not a scan of the workflow events for the group's name:
        // that scan cost tens of ms a landing on a board with a long history. A change the fence
        // misses still raises the version through the fingerprint (see `landing_version`).
        let base = group.fence.max(1);
        let version = self.landing_version(view.landing.id, landing_fingerprint(&group, &view), base);
        LandingEntry { version, steps: group.steps, commits, view }
    }

    /// Up to `limit` landings older than `before` (the cursor an earlier page ended with), newest
    /// first. A page also ends when adding another landing would pass `byte_budget` by `size`'s
    /// measure, so a page's size is bounded however long a landing's steps and commits run; it holds
    /// at least one. The second answer is the cursor of the next page, absent at the end.
    pub fn landing_page(
        &self, workspace: Uuid, before: Option<&str>, limit: usize, byte_budget: usize, size: &dyn Fn(&LandingEntry) -> usize,
    ) -> Result<(Vec<LandingEntry>, Option<String>)> {
        self.page_of_landings(workspace, before, limit, byte_budget, size, false)
    }

    /// The newest page, and after it the landings older than it that are still open or stuck
    /// (ov-1759), newest first, at most `limit` of them and within the same `byte_budget`: the page
    /// shows those above its history, so it must not have to scroll to find them. The cursor is the
    /// page's own, so a later page names them again.
    pub fn landing_first_page(
        &self, workspace: Uuid, limit: usize, byte_budget: usize, size: &dyn Fn(&LandingEntry) -> usize,
    ) -> Result<(Vec<LandingEntry>, Option<String>)> {
        self.page_of_landings(workspace, None, limit, byte_budget, size, true)
    }

    fn page_of_landings(
        &self, workspace: Uuid, before: Option<&str>, limit: usize, byte_budget: usize, size: &dyn Fn(&LandingEntry) -> usize, open: bool,
    ) -> Result<(Vec<LandingEntry>, Option<String>)> {
        let before = match before {
            Some(text) => Some(parse_cursor(text).ok_or(farcooler_core::DomainError::InvalidArgument { what: "before" })?),
            None => None,
        };
        let (entries, keys) = self.landing_entries(workspace)?;
        let rest = entries.into_iter()
            .filter(|(_, v)| before.is_none_or(|(since, id)| (v.landing.state_since, v.landing.id) < (since, id)));
        let (mut page, mut bytes) = (Vec::new(), 0);
        // The cursor, once the page is full: the rest are older than it.
        let mut next = None;
        let mut kept = 0;
        for (group, view) in rest {
            if next.is_some() && matches!(view.phase, LandingPhase::Landed | LandingPhase::Dropped) { continue; }
            if next.is_none() && page.len() >= limit.max(1) {
                next = page.last().map(landing_cursor);
                if !open { break; }
                if matches!(view.phase, LandingPhase::Landed | LandingPhase::Dropped) { continue; }
            }
            if kept >= limit { break; }
            let entry = self.landing_entry_of(&keys, group, view);
            let n = size(&entry);
            if !page.is_empty() && bytes + n > byte_budget {
                // Out of room, for the page or for what comes after it.
                if next.is_none() { next = page.last().map(landing_cursor); }
                break;
            }
            bytes += n;
            kept += usize::from(next.is_some());
            page.push(entry);
        }
        Ok((page, next))
    }

    /// One landing by its id, as the page reads it; none once it has left the board.
    pub fn landing_entry(&self, workspace: Uuid, id: Uuid) -> Result<Option<LandingEntry>> {
        let (entries, keys) = self.landing_entries(workspace)?;
        Ok(entries.into_iter().find(|(_, v)| v.landing.id == id).map(|(group, view)| self.landing_entry_of(&keys, group, view)))
    }

    /// One pass over `workspace`'s landings for the watcher: the fingerprint of every landing, and
    /// the entry of each whose fingerprint differs from `known`. A finished group's entry (landed,
    /// failed or cancelled) is not built when `skip_finished` (a board never told of before), since
    /// only moving ones are sent; its fingerprint is kept, so a later change to it is told.
    /// A landing `known` has and the board no longer does (its group was cancelled, or a later one
    /// took its tickets) comes as Dropped with nothing but its id, so a page lets it go (ov-1759).
    /// Fails as a whole, so the caller records nothing as told.
    pub fn landing_changes(
        &self, workspace: Uuid, known: &std::collections::HashMap<Uuid, u64>, skip_finished: bool,
    ) -> Result<LandingChanges> {
        let (mut prints, mut changed) = (Vec::new(), Vec::new());
        let (entries, keys) = self.landing_entries(workspace)?;
        for (group, view) in entries {
            let print = landing_fingerprint(&group, &view);
            prints.push((view.landing.id, print));
            if known.get(&view.landing.id) == Some(&print) { continue; }
            // Finished is the group's own word (landed, failed or cancelled), not the landing's
            // state: a failed group draws as Open, and a board with hundreds of them would
            // otherwise tell them all on its first pass, past what the event channel holds.
            if skip_finished && group.is_finished() { continue; }
            changed.push(self.landing_entry_of(&keys, group, view));
        }
        let held: std::collections::HashSet<Uuid> = prints.iter().map(|(id, _)| *id).collect();
        for id in known.keys().filter(|id| !held.contains(id)) {
            changed.push(LandingEntry { version: self.landing_version(*id, 0, 1), steps: Vec::new(), commits: Vec::new(), view: gone(workspace, *id) });
        }
        Ok((prints, changed))
    }
}

/// A landing that left the board.
fn gone(workspace: Uuid, id: Uuid) -> crate::plan_read::LandingView {
    let landing = Landing {
        id, workspace_id: workspace, number: 0, route: Route::Push, base: String::new(), pushed_sha: None,
        state: LandingState::Dropped, state_since: 0, lander_id: None, title: String::new(), collecting: false,
        actor: "runner".into(), created_at: 0, landed_at: None, resource_version: 0, tickets: Vec::new(),
    };
    crate::plan_read::LandingView {
        title: String::new(), landing, summary: String::new(), spend: Default::default(),
        phase: LandingPhase::Dropped, phase_since: 0, reason: None,
    }
}

/// A fingerprint of a landing's content, steps and commits, without its version.
fn landing_fingerprint(group: &GroupLanding, view: &crate::plan_read::LandingView) -> u64 {
    let steps: Vec<_> = group.steps.iter().map(|s| format!("{}/{}/{:?}", s.id, s.kind, s.progress)).collect();
    let fingerprint = digest(&(&view.landing.state_since, view.landing.state as u8, &view.landing.pushed_sha,
        &view.landing.tickets, &view.summary, &view.reason, format!("{:?}", view.phase), view.phase_since, steps, &group.commits, group.fence));
    u64::from_str_radix(fingerprint.trim_start_matches("wf1:").get(..16).unwrap_or("0"), 16).unwrap_or(0)
}

impl Store {
    /// The version a landing carries now. It rises by at least one whenever the fingerprint
    /// differs from the one last read, so a change that moves no workflow event (a CI verdict, a
    /// ticket's title, an archived landing) still outranks the copy a client holds. A landing
    /// first read after a restart starts from the clock in seconds, which a bump of one per
    /// change cannot outrun, so a restart never lowers it below a copy a client kept.
    fn landing_version(&self, id: Uuid, fingerprint: u64, base: u64) -> u64 {
        let mut seen = self.landing_versions.lock().unwrap_or_else(|e| e.into_inner());
        let version = match seen.get(&id) {
            Some(&(print, version)) if print == fingerprint => return version,
            Some(&(_, version)) => (version + 1).max(base),
            None => base.max(crate::tasks::now_millis().max(0) as u64 / 1000),
        };
        seen.insert(id, (fingerprint, version));
        version
    }
}
