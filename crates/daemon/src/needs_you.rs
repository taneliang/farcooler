//! The needs-you rollup: everything on this runner a person has to act on.
//!
//! One definition, computed here and nowhere else, because only the daemon
//! holds all four facts it needs: held asks with their ids and options, chat
//! permissions, agent activity, and the tasks. Each runner computes its own
//! list; a client merges runners by `rank`. See spec §2 of
//! `docs/superpowers/specs/2026-09-28-workspace-ui-design.md`.
//!
//! **Six kinds, in rank order:** an ask (a permission with an id and
//! options), a block (an agent blocked with no answerable ask, or whose last
//! turn failed), a decision (a task in Needs Decision whose latest question
//! has no later answer), a PR thread (such a decision about a review thread
//! the agent could not settle), a PR review (an open pull request that wants
//! this runner's `gh` login as a reviewer, ov-315) and a review (a task in In
//! Review that no run has: an agent's review or a landing is nobody's to act
//! on, ov-2204). A thread outranks a review request because it blocks a teammate
//! who is waiting on the answer (ov-305 section 4.2).
//!
//! **One item per subject.** A signal whose terminal has a task is about the
//! task; an orchestrator's are about its own terminal. When a subject has
//! several signals the most urgent wins and the rest go in `also`.
//!
//! `assemble` is pure: `gather` reads the daemon's state into `Inputs`, and
//! everything after that is a function of those inputs and a clock, which is
//! what the tests here pin.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use farcooler_agent_core::event::PermissionOption;
use farcooler_protocol::v1::{self as pb, AgentActivity, NeedsYouKind};
use farcooler_store::models::{self, TaskStatus};
use farcooler_store::TaskScope;
pub(crate) use farcooler_store::wait_line::waiting_question;
use uuid::Uuid;

use crate::wire::{id_bytes, pane_mode, terminal_role, timestamp};

pub(crate) mod concern;
mod engine;
pub(crate) mod kept;
pub(crate) mod login;
pub(crate) mod pr;
pub(crate) mod stops;

/// One tier's width on the rank scale: `Terminal.rank`'s, so an item and a
/// terminal read on one scale. `farcooler_core::feed`'s constant is private;
/// `ranks_share_the_terminal_scale` pins that the two agree.
const TIER_SPAN: u32 = 100_000_000;

/// What the watcher last decided about one terminal.
#[derive(Debug, Clone, Default)]
pub struct Observation {
    pub activity: AgentActivity,
    /// Unix milliseconds, from when `activity` began.
    pub state_since: i64,
    pub blocked_question: Option<String>,
    pub turn_failed: bool,
    /// What is running in the pane: `claude`, `codex`. What a notice calls
    /// the agent, and so what an item does.
    pub command: String,
    /// Its screen shows claude's folder-trust prompt (ov-493): the item
    /// offers Trust Folder, which `terminal.agent_answer` presses
    /// (`watch::lane_start`). Never pressed on the owner's behalf.
    pub trust_prompt: bool,
    /// The folder the trust prompt names, as its screen prints it: what a
    /// tap grants, shown on the row.
    pub trust_folder: Option<String>,
    /// Its screen shows claude's Chrome prompt (ov-1705): the item offers
    /// both of its answers, and the owner picks.
    pub chrome_prompt: bool,
    /// Why an agent opened for a task hasn't begun its first turn, once the
    /// watcher has said so (`watch::lane_start`).
    pub not_started: Option<NotStarted>,
}

/// Why an agent opened for a task hasn't begun its first turn (ov-493).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotStarted {
    /// claude is asking whether to trust its folder.
    TrustPrompt,
    /// claude is asking whether to use the person's Chrome browser.
    ChromePrompt,
    /// It stopped on another prompt, with the question when the screen says.
    Prompt(Option<String>),
    /// Nothing asks anything, and no turn began within the window.
    NoTurn,
    /// Its pane exited.
    Exited,
}

/// What an item says of an agent that hasn't started and asks nothing, with
/// why: body text, so a client draws it as a sentence.
pub fn not_started_line(why: &NotStarted) -> Option<&'static str> {
    match why {
        NotStarted::NoTurn => Some("Hasn’t started: nothing happened in the minute after it opened."),
        NotStarted::Exited => Some("Hasn’t started: it exited before its first turn."),
        NotStarted::TrustPrompt | NotStarted::ChromePrompt | NotStarted::Prompt(_) => None,
    }
}

/// The trust prompt's row: the question, and why it matters, as one
/// sentence. The folder goes in `detail`, which clients draw monospaced.
pub const TRUST_LINE: &str = "Trust this folder? Claude Code won’t start until you answer.";

/// Whether `t` is listed: a live terminal, or one whose agent exited before
/// its first turn, which says so until the pane is closed.
fn listed(t: &models::Terminal, observed: &HashMap<Uuid, Observation>) -> bool {
    !crate::wire::has_ended(t) || observed.get(&t.id).is_some_and(|o| o.not_started == Some(NotStarted::Exited))
}

/// The trust prompt's one answer: the option a client sends back.
pub const TRUST_OPTION: &str = "trust";

/// What every trust prompt's ask id starts with, so `terminal.agent_answer`
/// can tell one from a held hook's (`HOOK_ASK_PREFIX`).
pub const TRUST_ASK_PREFIX: &str = "trust-prompt-";

/// The ask id of the trust prompt up on `terminal` since `since_ms`: a new
/// prompt is a new id, so an answer to an old one can't press the next.
pub fn trust_ask_id(terminal: Uuid, since_ms: i64) -> String {
    format!("{TRUST_ASK_PREFIX}{}-{since_ms}", terminal.simple())
}

/// The Chrome prompt's row (ov-1705).
pub const CHROME_LINE: &str = "Use your Chrome browser? Claude Code won’t start until you answer.";

/// The Chrome prompt's two answers.
pub const CHROME_ON_OPTION: &str = "chrome-on";
pub const CHROME_OFF_OPTION: &str = "chrome-off";

/// What every Chrome prompt's ask id starts with.
pub const CHROME_ASK_PREFIX: &str = "chrome-prompt-";

/// The ask id of the Chrome prompt up on `terminal` since `since_ms`. Its own
/// prefix: it can follow the trust prompt with the pane never leaving Blocked.
pub fn chrome_ask_id(terminal: Uuid, since_ms: i64) -> String {
    format!("{CHROME_ASK_PREFIX}{}-{since_ms}", terminal.simple())
}

/// A worktree, and its `+N -M` when the watch loop has measured it.
#[derive(Debug, Clone)]
pub struct WorktreeFacts {
    pub worktree: models::Worktree,
    pub counts: Option<(u32, u32)>,
}

/// Everything `assemble` reads. Filled by `gather`; built by hand in tests.
#[derive(Debug, Clone, Default)]
pub struct Inputs {
    /// The watcher's view of every terminal it has sampled.
    pub observed: HashMap<Uuid, Observation>,
    /// Every terminal row. Ended ones are skipped here, not by the caller.
    pub terminals: Vec<models::Terminal>,
    /// `HookAsks::open`: every held, offered hook ask.
    pub hook_asks: Vec<(Uuid, String, SystemTime)>,
    /// `AgentSupervisor::open_permission`, per terminal that has one.
    pub permissions: HashMap<Uuid, (String, Vec<PermissionOption>, SystemTime)>,
    /// Every task in Needs Decision or In Review, and every task a live
    /// terminal was opened for.
    pub tasks: Vec<models::Task>,
    /// The tasks in In Review that a run has: its agents' review or its landing, which no person owes anything
    /// (ov-2204). A run that stops for a person is in Needs Decision.
    pub with_run: std::collections::HashSet<Uuid>,
    /// The task each live agent works for, by `task_link::task_of`: its own,
    /// else its lane's one open task. Every value is in `tasks`. Computed in
    /// `gather` so `assemble` stays a pure function of its inputs (ov-112).
    pub task_of: HashMap<Uuid, Uuid>,
    /// The QUESTION and ANSWER notes of each task in Needs Decision, in the
    /// order they were appended.
    pub notes: HashMap<Uuid, Vec<models::TaskNote>>,
    /// The workspaces with an orchestrator running: their engine stops are its before the owner's (`stops`).
    pub orchestrated: std::collections::HashSet<Uuid>,
    /// When somebody last acted on each engine stop, by the card that says it (`stops::judge`).
    pub acted: HashMap<Uuid, i64>,
    /// The cards whose engine stop is said on another card of their run, so they say nothing of it.
    pub folded: std::collections::HashSet<Uuid>,
    /// The stopped landings with no card that an orchestrator takes, by (workspace, item): when somebody last acted,
    /// or `None` while its question about one is the owner's (`stops::acted_without_card`).
    pub landings: HashMap<(String, String), Option<i64>>,
    pub worktrees: HashMap<Uuid, WorktreeFacts>,
    /// Workspace names, by id.
    pub workspaces: HashMap<Uuid, String>,
    /// The open pull requests that want this runner's `gh` login as a
    /// reviewer, as last read and still fresh (`pr_review::Cache::current`).
    /// Empty when the runner has no board that lands through pull requests,
    /// and when `gh` could not say: absent, never an error.
    pub pr_requests: Vec<crate::pr_review::ReviewRequest>,
    /// The engine builds stopped on a question or never heard from (`engine_stuck`, ov-1077).
    pub engine_stuck: Vec<crate::engine_stuck::Stuck>,
    /// The cards of runs stopped at a provider's limit: one item per provider speaks for them (ov-1515).
    pub at_limit: std::collections::HashSet<Uuid>,
    /// The hosts of a repository's own git remotes, lowercased, for each
    /// repository that has a task waiting on a question that names a review
    /// thread: the Enterprise hosts a thread's link may have (ov-315).
    pub remote_hosts: HashMap<Uuid, Vec<String>>,
    /// The members whose Claude login someone has to act on (ov-587).
    pub logins: Vec<crate::claude_login_renewal::LoginNeed>,
    /// What this runner calls itself, for a login's item (`push::runner_name`).
    pub runner: String,
    /// What members kept lately, for the lead's FYI (`kept`, ov-756).
    pub kept: Vec<kept::Kept>,
    /// Who is reading the list. A member's login item is theirs and the
    /// owner's alone (`login`), so a reader with no viewer (the runner-wide
    /// count) gets none.
    pub viewer: Option<crate::people::Person>,
    /// Whose each pane, lane and desk is, and who may answer on each pane
    /// (ov-633). Read for a reader (`with_people`), never for the runner-wide
    /// count, which has no reader to file items for.
    pub people: Option<concern::People>,
}

/// Read `inputs.people` for a list someone will read.
pub fn with_people(store: &farcooler_store::Store, inputs: &mut Inputs) -> farcooler_core::Result<()> {
    let listed: Vec<models::Terminal> = inputs.terminals.iter().filter(|t| listed(t, &inputs.observed)).cloned().collect();
    inputs.people = Some(concern::People::read(store, &listed, &inputs.task_of)?);
    Ok(())
}

/// Read the daemon's state into `Inputs`.
pub async fn gather(
    svc: &crate::service::Service,
    watcher: &crate::watch::Watcher,
) -> farcooler_core::Result<Inputs> {
    gather_with(svc, watcher, true).await
}

/// `gather` without asking git anything, for a count that must not wait on a
/// repository's folder (ov-2245). A remote's host only tells a PR thread from
/// a decision: either is one item.
pub(crate) async fn gather_to_count(
    svc: &crate::service::Service,
    watcher: &crate::watch::Watcher,
) -> farcooler_core::Result<Inputs> {
    gather_with(svc, watcher, false).await
}

async fn gather_with(
    svc: &crate::service::Service,
    watcher: &crate::watch::Watcher,
    ask_git: bool,
) -> farcooler_core::Result<Inputs> {
    let mut inputs = Inputs { observed: watcher.observed_snapshot().await, ..Inputs::default() };

    for worktree in svc.store.list_all_worktrees()? {
        inputs.terminals.extend(svc.store.list_terminals_for_worktree(worktree.id)?);
        let counts = match svc.review_cache.counts(worktree.id) {
            crate::review::Counts::Known(_, ins, del) => Some((ins, del)),
            _ => None,
        };
        inputs.worktrees.insert(worktree.id, WorktreeFacts { worktree, counts });
    }

    inputs.hook_asks = svc.hooks().asks().open();
    for t in &inputs.terminals {
        if let Some(open) = svc.agents().open_permission(t.id) {
            inputs.permissions.insert(t.id, open);
        }
    }

    let mut tasks: HashMap<Uuid, models::Task> = HashMap::new();
    for workspace in svc.store.list_workspaces(None)? {
        for status in [TaskStatus::NeedsDecision, TaskStatus::InReview] {
            for task in svc.store.list_tasks(TaskScope::Workspace(workspace.id), Some(status))? {
                tasks.insert(task.id, task);
            }
        }
        if stops::orchestrated(svc, workspace.id) {
            inputs.orchestrated.insert(workspace.id);
        }
        inputs.workspaces.insert(workspace.id, workspace.name);
    }
    // The runner's one rule for which task an agent works for, so an agent is
    // filed under the same task its notices fold into (ov-112).
    for t in inputs.terminals.iter().filter(|t| listed(t, &inputs.observed)) {
        if let Some(task) = crate::task_link::task_of(&svc.store, t) {
            inputs.task_of.insert(t.id, task.id);
            tasks.entry(task.id).or_insert(task);
        }
    }
    for task in tasks.values().filter(|t| t.status == TaskStatus::InReview) {
        if svc.store.task_has_run(task.id)? {
            inputs.with_run.insert(task.id);
        }
    }
    // The cards whose engine stop an orchestrator takes, passed on or not.
    let mut taken = std::collections::HashSet::new();
    let mut runs = HashMap::new();
    for task in tasks.values().filter(|t| t.status == TaskStatus::NeedsDecision) {
        let notes = svc.store.questions_and_answers(task.id)?;
        if let Some(question) = waiting_question(task.status_since, &notes).flatten() {
            if inputs.orchestrated.contains(&task.workspace_id) && notes.iter().any(stops::is_orchestrators) {
                taken.insert(task.id);
            }
            if stops::is_orchestrators(question) {
                let runs = runs.entry(task.workspace_id).or_insert_with(|| stops::shared_runs(svc, task.workspace_id));
                match stops::judge(svc, runs, task) {
                    Some(judged) if judged.shows => { inputs.acted.insert(task.id, judged.acted_ms); }
                    Some(_) => { inputs.folded.insert(task.id); }
                    None => {}
                }
            }
        }
        inputs.notes.insert(task.id, notes);
    }
    for task in tasks.values().filter(|t| t.status == TaskStatus::NeedsDecision) {
        let escalates = inputs.notes.get(&task.id).is_some_and(|n| n.iter().any(|n| n.extra.get("thread").is_some()));
        if ask_git && escalates && !inputs.remote_hosts.contains_key(&task.repository_id) {
            let hosts = pr::remote_hosts(svc, task.repository_id).await;
            inputs.remote_hosts.insert(task.repository_id, hosts);
        }
    }
    inputs.tasks = tasks.into_values().collect();
    inputs.pr_requests = svc.pr_requests.current(millis(SystemTime::now()));
    inputs.engine_stuck = crate::engine_stuck::list();
    // An uncertain run is one stop, and its card says it: the orchestrator's, or in its words, never the raw block.
    inputs.engine_stuck.extend(crate::engine_stuck::persisted_blocks_but(&svc.store, &taken));
    for (stuck, cards) in crate::engine_stuck::uncertain_landings(&svc.store) {
        if Uuid::parse_str(&stuck.workspace).is_ok_and(|w| inputs.orchestrated.contains(&w)) {
            let acted = stops::acted_without_card(svc, &stuck.workspace, &stuck.item, stuck.since_ms, &cards);
            inputs.landings.insert((stuck.workspace, stuck.item), acted);
        }
    }
    crate::engine_stuck::include_refusals(&svc.store, &mut inputs.engine_stuck);
    crate::engine_stuck::include_process_cleanups(&svc.store, &mut inputs.engine_stuck);
    inputs.at_limit = crate::engine_stuck::include_limits(&svc.store, &mut inputs.engine_stuck);
    inputs.engine_stuck.extend(crate::engine_stuck::process_limit(farcooler_core::process_limit::recent().as_ref(),
        farcooler_core::process_limit::user_limit()));
    inputs.logins = svc.login_needs();
    inputs.runner = crate::push::runner_name().to_string();
    let since = millis(SystemTime::now()) - kept::WINDOW_MS;
    inputs.kept = kept::group(
        // A failed read (the plan layer off, a busy database) must not take
        // the whole list down for a quiet notice: log it, send no FYI.
        svc.store.member_kept_rulings_since(since).unwrap_or_else(|e| {
            tracing::debug!(error = %e, "kept rulings unreadable; no FYI this read");
            Vec::new()
        }),
        |workspace| svc.store.workspace_lead(workspace).ok().flatten(),
        |handle| svc.store.member_name(handle).ok().flatten(),
    );
    Ok(inputs)
}

/// What an item is about: a task, or a terminal with no task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Subject {
    Task(Uuid),
    Terminal(Uuid),
    /// A pull request waiting on this login: its place in `Inputs::pr_requests`.
    Request(usize),
    /// An engine build that is stuck: its place in `Inputs::engine_stuck` (ov-1077).
    Engine(usize),
}

/// One reason a subject needs somebody, before signals are folded into items.
struct Signal {
    kind: NeedsYouKind,
    id: String,
    since_ms: i64,
    subject: Subject,
    terminal: Option<Uuid>,
    question: String,
    detail: Option<String>,
    ask_id: Option<String>,
    actions: Vec<pb::NeedsYouAction>,
    /// A pull request's or a review thread's github.com URL.
    link: Option<String>,
}

fn tier(kind: NeedsYouKind) -> u32 {
    match kind {
        NeedsYouKind::Ask => 0,
        NeedsYouKind::Blocked | NeedsYouKind::ClaudeLogin => 1,
        NeedsYouKind::Decision => 2,
        NeedsYouKind::PrThread => 3,
        NeedsYouKind::PrReview => 4,
        NeedsYouKind::Review | NeedsYouKind::Unspecified => 5,
        NeedsYouKind::Fyi => 6,
    }
}

/// `Terminal.rank`'s rule: the tier dominates, and within it the older sorts
/// first. A duration, never a clock reading, so two runners' items merge by
/// rank without comparing clocks.
fn rank(kind: NeedsYouKind, since_ms: i64, now_ms: i64) -> u32 {
    let age_secs = (now_ms.saturating_sub(since_ms).max(0) / 1000).min(i64::from(TIER_SPAN) - 1) as u32;
    tier(kind) * TIER_SPAN + (TIER_SPAN - 1 - age_secs)
}

fn millis(at: SystemTime) -> i64 {
    at.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or_default()
}

fn action(id: &str, title: &str, destructive: bool, primary: bool) -> pb::NeedsYouAction {
    pb::NeedsYouAction { id: id.to_string(), title: title.to_string(), destructive, primary }
}

fn open_action() -> pb::NeedsYouAction {
    action("open", "Open", false, false)
}

/// What a row calls a terminal: the agent the watcher recognized in it
/// (`claude`), as a notice does. Until it recognizes one, `describe` reports
/// the placeholder `shell`, which must not outrank what the pane was opened
/// as, so the pane's preset then its title answer instead.
fn label(t: &models::Terminal, observed: Option<&Observation>) -> String {
    observed
        .map(|o| o.command.trim().to_string())
        .filter(|c| !c.is_empty() && c != "shell")
        .or_else(|| Some(t.command_preset.trim().to_string()).filter(|p| !p.is_empty()))
        .or_else(|| Some(t.title.clone()).filter(|t| !t.is_empty()))
        .unwrap_or_else(|| "shell".to_string())
}

/// The terminal's signal, if it has one: an ask, else a block, else a failed
/// turn.
fn terminal_signal(t: &models::Terminal, inputs: &Inputs, subject: Subject) -> Option<Signal> {
    let observed = inputs.observed.get(&t.id);
    let who = label(t, observed);
    if let Some((id, options, at)) = inputs.permissions.get(&t.id) {
        // A hook ask counts only while the hook is still holding it: its
        // `Permission` can outlive the hold in the ring, and an answer to it
        // would be refused.
        let held = if id.starts_with(crate::hook_asks::HOOK_ASK_PREFIX) {
            inputs.hook_asks.iter().find(|(terminal, held, _)| *terminal == t.id && held == id).map(|h| h.2)
        } else {
            // A chat's ask ends with its `Resolved` (recorded by
            // `terminal.agent_answer`), its turn ending, or the shim starting
            // over: `open_permission` already stops there. Not by the agent's
            // activity, which a sibling subagent's work folds to Working while
            // this ask still waits.
            Some(*at)
        };
        if let Some(since) = held {
            let question = options
                .iter()
                .find(|o| o.kind.starts_with("allow"))
                .map(|o| o.name.clone())
                .unwrap_or_else(|| format!("{who} is asking to use a tool"));
            return Some(Signal {
                kind: NeedsYouKind::Ask,
                id: format!("ask:{id}"),
                since_ms: millis(since),
                subject,
                terminal: Some(t.id),
                question,
                detail: None,
                ask_id: Some(id.clone()),
                link: None,
                actions: options
                    .iter()
                    .map(|o| action(&o.id, &o.name, o.kind.starts_with("reject"), o.kind.starts_with("allow")))
                    .collect(),
            });
        }
    }
    let observed = observed?;
    if observed.trust_prompt && observed.activity == AgentActivity::Blocked {
        let ask = trust_ask_id(t.id, observed.state_since);
        return Some(Signal {
            kind: NeedsYouKind::Ask,
            id: format!("ask:{ask}"),
            since_ms: observed.state_since,
            subject,
            terminal: Some(t.id),
            question: TRUST_LINE.to_string(),
            // What a tap grants: the folder on the prompt, else the pane's worktree.
            detail: observed.trust_folder.clone().or_else(|| {
                inputs.worktrees.get(&t.worktree_id).map(|w| w.worktree.worktree_path.clone())
            }),
            ask_id: Some(ask),
            link: None,
            actions: vec![action(TRUST_OPTION, "Trust Folder", false, true)],
        });
    }
    if observed.chrome_prompt && observed.activity == AgentActivity::Blocked {
        let ask = chrome_ask_id(t.id, observed.state_since);
        return Some(Signal {
            kind: NeedsYouKind::Ask,
            id: format!("ask:{ask}"),
            since_ms: observed.state_since,
            subject,
            terminal: Some(t.id),
            question: CHROME_LINE.to_string(),
            detail: None,
            ask_id: Some(ask),
            link: None,
            // Neither is the primary one: it is the owner's own browser.
            actions: vec![
                action(CHROME_OFF_OPTION, "Keep Browser Off", false, false),
                action(CHROME_ON_OPTION, "Use My Browser", false, false),
            ],
        });
    }
    let question = match observed.activity {
        AgentActivity::Blocked => observed.blocked_question.clone().unwrap_or_else(|| format!("{who} needs you")),
        _ if let Some(line) = observed.not_started.as_ref().and_then(not_started_line) => line.to_string(),
        // A finished turn is not an item, for anybody; a failed one is.
        AgentActivity::Done if observed.turn_failed => "Its last turn didn’t finish".to_string(),
        _ => return None,
    };
    Some(Signal {
        kind: NeedsYouKind::Blocked,
        id: format!("blocked:{}", t.id),
        since_ms: observed.state_since,
        subject,
        terminal: Some(t.id),
        question,
        detail: None,
        ask_id: None,
        link: None,
        actions: vec![open_action()],
    })
}

/// A decision's text when its card holds no question.
pub(crate) const UNASKED: &str = "Needs a decision";

/// A task's signal from the board, if it has one.
fn task_signal(task: &models::Task, inputs: &Inputs, now_ms: i64) -> Option<Signal> {
    match task.status {
        TaskStatus::NeedsDecision => {
            let notes = inputs.notes.get(&task.id).map(Vec::as_slice).unwrap_or_default();
            let question = waiting_question(task.status_since, notes)?;
            // The provider's one item speaks for a run at its limit, and so for the engine's own wait line on it.
            let engines = question.is_none_or(|q| farcooler_store::wait_line::stop_of(q).is_some());
            if engines && inputs.at_limit.contains(&task.id) { return None; }
            if inputs.folded.contains(&task.id) && question.is_some_and(stops::is_orchestrators) { return None; }
            // The orchestrator's stop until it passes it on or an hour goes by (`stops`).
            let held = question.and_then(|q| {
                let acted = inputs.acted.get(&task.id).copied().unwrap_or(q.at);
                stops::hold(q, acted, inputs.orchestrated.contains(&task.workspace_id), now_ms)
            });
            let overdue = match held {
                Some(stops::Hold::Held | stops::Hold::Folded) => return None,
                Some(stops::Hold::Overdue { since_ms }) => Some(since_ms),
                None => None,
            };
            let hosts = inputs.remote_hosts.get(&task.repository_id).map(Vec::as_slice).unwrap_or_default();
            if let Some((note, thread)) = question.and_then(|q| Some((q, pr::thread_of(q, hosts)?))) {
                return Some(pr::thread_signal(task, note, thread, hosts));
            }
            Some(Signal {
                kind: NeedsYouKind::Decision,
                id: format!("decision:{}", task.id),
                since_ms: overdue.unwrap_or_else(|| question.map_or(task.status_since, |q| q.at)),
                subject: Subject::Task(task.id),
                terminal: None,
                // The wait line is the row's text (ov-1977): why, who decides, and between what.
                question: question
                    .map(|q| farcooler_store::wait_line::of_note(q).map_or_else(|| q.body.clone(), |line| line.row_text()))
                    .filter(|b| !b.trim().is_empty())
                    .map(|said| if overdue.is_some() { format!("{}{said}", stops::NOBODY_ACTED) } else { said })
                    .unwrap_or_else(|| UNASKED.to_string()),
                detail: None,
                ask_id: None,
                link: None,
                // An engine's stop is answered with its code, which its button carries (ov-2171).
                actions: question
                    .map(farcooler_store::wait_line::offered)
                    .unwrap_or_default()
                    .iter()
                    .map(|(id, title)| {
                        let ends = engines && farcooler_store::wait_line::ends_the_run(title);
                        action(id, title, ends, false)
                    })
                    .collect(),
            })
        }
        TaskStatus::InReview if !inputs.with_run.contains(&task.id) => Some(Signal {
            kind: NeedsYouKind::Review,
            id: format!("review:{}", task.id),
            since_ms: task.status_since,
            subject: Subject::Task(task.id),
            terminal: None,
            question: "Ready for review".to_string(),
            detail: task
                .worktree_id
                .and_then(|w| inputs.worktrees.get(&w))
                .and_then(|w| w.counts)
                .map(|(ins, del)| format!("+{ins} −{del}")),
            ask_id: None,
            link: None,
            actions: vec![open_action()],
        }),
        _ => None,
    }
}

/// Every item on this runner, ranked: smaller `rank` first.
pub fn assemble(inputs: &Inputs, now: SystemTime) -> Vec<pb::NeedsYouItem> {
    let now_ms = millis(now);
    let tasks: HashMap<Uuid, &models::Task> = inputs.tasks.iter().map(|t| (t.id, t)).collect();
    let terminals: HashMap<Uuid, &models::Terminal> = inputs.terminals.iter().map(|t| (t.id, t)).collect();

    let mut signals: Vec<Signal> = Vec::new();
    for t in inputs.terminals.iter().filter(|t| listed(t, &inputs.observed)) {
        // An orchestrator is never a task's agent, so `task_of` has none for
        // it and its signals are about its own terminal.
        let subject = match inputs.task_of.get(&t.id).filter(|id| tasks.contains_key(id)).copied() {
            Some(task) => Subject::Task(task),
            None => Subject::Terminal(t.id),
        };
        signals.extend(terminal_signal(t, inputs, subject));
    }
    for task in &inputs.tasks {
        signals.extend(task_signal(task, inputs, now_ms));
    }
    signals.extend(inputs.pr_requests.iter().enumerate().map(|(i, r)| pr::request_signal(i, r)));
    signals.extend(inputs.engine_stuck.iter().enumerate()
        .filter_map(|(i, s)| stops::landing_signal(engine::signal(i, s, &inputs.tasks), s, inputs, now_ms)));
    let mut quiet = login::items(inputs, now_ms);
    quiet.extend(kept::items(inputs, now_ms));

    // One item per subject: the most urgent signal wins, the oldest within a
    // kind, and the others' kinds go in `also`.
    let mut by_subject: HashMap<Subject, Vec<Signal>> = HashMap::new();
    for s in signals {
        by_subject.entry(s.subject).or_default().push(s);
    }
    let mut items: Vec<pb::NeedsYouItem> = by_subject
        .into_values()
        .map(|mut group| {
            group.sort_by_key(|s| (tier(s.kind), s.since_ms));
            let mut rest = group.split_off(1);
            let winner = group.pop().expect("a group has a signal");
            let mut also: Vec<NeedsYouKind> = Vec::new();
            for s in &rest {
                if s.kind != winner.kind && !also.contains(&s.kind) {
                    also.push(s.kind);
                }
            }
            let terminal = winner.terminal.or_else(|| rest.iter_mut().find_map(|s| s.terminal));
            item(winner, also, terminal, &tasks, &terminals, inputs, now_ms)
        })
        .collect();
    items.extend(quiet);
    // The reader's own and nobody's first, then everyone else's (ov-633).
    items.sort_by(|a, b| {
        (concern::is_others(a), a.rank).cmp(&(concern::is_others(b), b.rank)).then_with(|| a.id.cmp(&b.id))
    });
    items
}

fn item(
    winner: Signal,
    also: Vec<NeedsYouKind>,
    terminal: Option<Uuid>,
    tasks: &HashMap<Uuid, &models::Task>,
    terminals: &HashMap<Uuid, &models::Terminal>,
    inputs: &Inputs,
    now_ms: i64,
) -> pb::NeedsYouItem {
    let task = match winner.subject {
        Subject::Task(id) => tasks.get(&id).copied(),
        Subject::Terminal(_) | Subject::Request(_) | Subject::Engine(_) => None,
    };
    let terminal = terminal.and_then(|id| terminals.get(&id).copied());
    let worktree = terminal
        .map(|t| t.worktree_id)
        .or_else(|| task.and_then(|t| t.worktree_id))
        .and_then(|id| inputs.worktrees.get(&id));
    // The task's board, then the terminal's workspace, then the worktree's
    // owner. None of the three is an Unclaimed item.
    let workspace = task
        .map(|t| t.workspace_id)
        .filter(|id| !id.is_nil())
        .or_else(|| match winner.subject {
            Subject::Engine(i) => inputs.engine_stuck.get(i).and_then(|s| Uuid::parse_str(&s.workspace).ok()),
            _ => None,
        })
        .or_else(|| terminal.and_then(|t| t.workspace_id))
        .or_else(|| worktree.and_then(|w| w.worktree.workspace_id));
    let repository = task.map(|t| t.repository_id).or_else(|| worktree.map(|w| w.worktree.repository_id));
    let concern = inputs.people.as_ref().and_then(|people| {
        let whose = match winner.subject {
            // The runner's `gh` login is its owner's.
            Subject::Request(_) | Subject::Engine(_) => Some(concern::Whose::Owner),
            _ => people.whose(terminal.map(|t| t.id), task.map(|t| t.id)),
        };
        concern::concern(whose.as_ref(), inputs.viewer.as_ref(), &people.names)
    });
    // Only what the gate would let this reader do (`people::gate`): an ask on
    // someone else's rep, or an orchestrator they don't lead, is Open alone.
    let (mut ask_id, mut actions) = (winner.ask_id, winner.actions);
    if winner.kind == NeedsYouKind::Ask
        && let (Some(people), Some(viewer), Some(t)) = (&inputs.people, &inputs.viewer, terminal)
        && !people.may_act(viewer, t.id)
    {
        (ask_id, actions) = (None, vec![open_action()]);
    }

    pb::NeedsYouItem {
        id: winner.id,
        kind: winner.kind as i32,
        also: also.into_iter().map(|k| k as i32).collect(),
        rank: rank(winner.kind, winner.since_ms, now_ms),
        since: Some(timestamp(winner.since_ms)),
        workspace_id: workspace.map(id_bytes).unwrap_or_default(),
        workspace_name: workspace.and_then(|w| inputs.workspaces.get(&w).cloned()).unwrap_or_default(),
        repository_id: repository.map(id_bytes).unwrap_or_default(),
        task: task.map(crate::wire::task_ref),
        terminal: terminal.map(|t| {
            let observed = inputs.observed.get(&t.id);
            pb::TerminalRef {
                id: id_bytes(t.id),
                worktree_id: id_bytes(t.worktree_id),
                label: label(t, observed),
                role: terminal_role(t.role),
                pane_mode: pane_mode(t.pane_mode),
            }
        }),
        worktree: worktree.map(|w| pb::WorktreeRef {
            id: id_bytes(w.worktree.id),
            name: w.worktree.name(),
            branch: w.worktree.branch.clone(),
            insertions: w.counts.map_or(0, |c| c.0),
            deletions: w.counts.map_or(0, |c| c.1),
        }),
        question: winner.question,
        detail: winner.detail,
        ask_id,
        actions,
        link: winner.link,
        concern,
    }
}

/// A list as a peer below Control scope may see it: every item redacted
/// (`redact_below_control`), and no PR_REVIEW at all. A review request is not
/// the board's, it is the runner's GitHub login's, and what an item of it
/// keeps (an id that hashes the pull request's URL, and a `rank` and `since`
/// that carry its creation time) lets a peer who can guess a URL confirm that
/// this login was asked to review it (ov-315).
pub fn redact_list_below_control(items: Vec<pb::NeedsYouItem>) -> Vec<pb::NeedsYouItem> {
    items.into_iter().filter(|i| i.kind() != NeedsYouKind::PrReview).map(redact_below_control).collect()
}

/// The item a peer below Control scope may see.
///
/// An ask's option names carry the raw command or file path, which travels
/// otherwise only on the agent channel (Control). So below Control an item
/// keeps its id, kind, `also`, rank, `since`, workspace, task and terminal;
/// its question becomes a fixed sentence for its kind; and its detail, ask
/// id, actions and worktree go. One rule for every kind, though a decision's
/// question is a board note Read may already see.
///
/// The only place the Read shape is made.
pub fn redact_below_control(item: pb::NeedsYouItem) -> pb::NeedsYouItem {
    // A login item names a person, never a command or a path, and its button
    // is answered at any scope (`claude.sign_in`): nothing to take out.
    if matches!(item.kind(), NeedsYouKind::ClaudeLogin | NeedsYouKind::Fyi) {
        return item;
    }
    let agent = item
        .terminal
        .as_ref()
        .map(|t| t.label.trim().to_string())
        .filter(|l| !l.is_empty() && !l.contains('/'))
        .unwrap_or_else(|| "The agent".to_string());
    let question = match NeedsYouKind::try_from(item.kind).unwrap_or(NeedsYouKind::Unspecified) {
        NeedsYouKind::Ask => format!("{agent} is asking to use a tool"),
        NeedsYouKind::Blocked => format!("{agent} needs you"),
        NeedsYouKind::Decision => "Needs a decision".to_string(),
        NeedsYouKind::PrThread => "A review thread needs you".to_string(),
        NeedsYouKind::PrReview => "A pull request wants your review".to_string(),
        NeedsYouKind::ClaudeLogin | NeedsYouKind::Fyi => item.question.clone(),
        NeedsYouKind::Review | NeedsYouKind::Unspecified => "Ready for review".to_string(),
    };
    pb::NeedsYouItem {
        question,
        detail: None,
        ask_id: None,
        actions: Vec::new(),
        worktree: None,
        link: None,
        ..item
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "needs_you/run_tests.rs"]
pub(crate) mod run_tests;

#[cfg(test)]
#[path = "needs_you/stops_tests.rs"]
pub(crate) mod stops_tests;
