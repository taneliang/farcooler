//! Durable row shapes.
//!
//! Every struct here mirrors a table exactly. `Terminal` in particular has no
//! field that could encode whether the process is alive right now: that is
//! `farcooler_core::derive`'s job, computed fresh against tmux on every read,
//! never stored. See the crate root docs and `store::tests::terminals_table_has_no_runtime_state_column`.

use rusqlite::Row;
use rusqlite::types::Type;
use uuid::Uuid;

use farcooler_protocol::v1::TerminalIntent;

pub(crate) fn uuid_blob(id: Uuid) -> Vec<u8> {
    id.as_bytes().to_vec()
}

pub(crate) fn get_uuid(row: &Row, idx: usize) -> rusqlite::Result<Uuid> {
    let bytes: Vec<u8> = row.get(idx)?;
    Uuid::from_slice(&bytes)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(idx, Type::Blob, Box::new(e)))
}

pub(crate) fn get_intent(row: &Row, idx: usize) -> rusqlite::Result<TerminalIntent> {
    let raw: i32 = row.get(idx)?;
    TerminalIntent::try_from(raw)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(idx, Type::Integer, Box::new(e)))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryRoot {
    pub id: Uuid,
    pub host_id: Uuid,
    pub path: String,
    /// Unix milliseconds.
    pub created_at: i64,
    pub resource_version: u64,
}

pub(crate) fn row_to_repository_root(row: &Row) -> rusqlite::Result<RepositoryRoot> {
    Ok(RepositoryRoot {
        id: get_uuid(row, 0)?,
        host_id: get_uuid(row, 1)?,
        path: row.get(2)?,
        created_at: row.get(3)?,
        resource_version: row.get::<_, i64>(4)? as u64,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Repository {
    pub id: Uuid,
    pub host_id: Uuid,
    pub repository_root_id: Uuid,
    pub display_name: String,
    pub canonical_git_dir: String,
    pub remote_summary: String,
    pub resource_version: u64,
    // No task key prefix: that is a workspace's now (`Workspace::task_prefix`).
    // The `repositories.task_key_prefix` column is still in the table, because
    // migrations 0010 and 0012 write it, and nothing reads it after 0015.
}

pub(crate) fn row_to_repository(row: &Row) -> rusqlite::Result<Repository> {
    Ok(Repository {
        id: get_uuid(row, 0)?,
        host_id: get_uuid(row, 1)?,
        repository_root_id: get_uuid(row, 2)?,
        display_name: row.get(3)?,
        canonical_git_dir: row.get(4)?,
        remote_summary: row.get(5)?,
        resource_version: row.get::<_, i64>(6)? as u64,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Worktree {
    pub id: Uuid,
    pub repository_id: Uuid,
    pub branch: String,
    pub worktree_path: String,
    /// The user asked not to see it. Never touches git.
    pub hidden: bool,
    pub creation_failed: bool,
    /// The repository's own checkout, as git reports it. Never removable.
    pub is_main_checkout: bool,
    /// git no longer lists this worktree, but the row carries terminals worth
    /// keeping. Set by the reconciler; cleared if the worktree comes back.
    pub worktree_missing: bool,
    /// Where this worktree sits in the list, across the whole runner.
    ///
    /// The user's, and nothing else's. It is set once when the row is created —
    /// after every row that already exists — and after that only a reorder ever
    /// moves it. Deliberately not derived from anything about the work: a rank
    /// that answered to activity or attention would rearrange the layout under
    /// someone who is reading it, which is the one thing this must never do.
    pub ordinal: u32,
    pub resource_version: u64,
    /// The workspace that owns it. `None` is unclaimed: git lists it and
    /// nothing has yet said whose work it is.
    pub workspace_id: Option<Uuid>,
    /// Which signal made the claim, so a wrong one can be diagnosed. Set
    /// exactly when `workspace_id` is.
    pub claim_source: Option<ClaimSource>,
}

impl Worktree {
    /// What this worktree is called.
    ///
    /// Derived from the worktree path on every read rather than stored, for the
    /// same reason no terminal stores whether it is running: a second copy of a
    /// fact someone else owns is a copy that can be wrong. There is deliberately
    /// no column a stale name could occupy. See `farcooler_core::names`.
    pub fn name(&self) -> String {
        farcooler_core::names::display(&self.worktree_path)
    }
}

pub(crate) fn row_to_worktree(row: &Row) -> rusqlite::Result<Worktree> {
    Ok(Worktree {
        id: get_uuid(row, 0)?,
        repository_id: get_uuid(row, 1)?,
        branch: row.get(2)?,
        worktree_path: row.get(3)?,
        hidden: row.get(4)?,
        creation_failed: row.get(5)?,
        resource_version: row.get::<_, i64>(6)? as u64,
        is_main_checkout: row.get(7)?,
        worktree_missing: row.get(8)?,
        ordinal: row.get::<_, i64>(9)? as u32,
        workspace_id: get_optional_uuid(row, 10)?,
        claim_source: get_claim_source(row, 11)?,
    })
}

/// How a worktree came to belong to its workspace, strongest signal first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimSource {
    /// Somebody named the workspace: `worktree create`, `worktree assign`, a
    /// dispatch. The only source that overrides an existing claim.
    Explicit,
    /// An agent's hook reported a working directory inside it.
    Hook,
    /// A pane's process tree was seen working inside it.
    Process,
    /// It existed before workspaces did, and migration 0015 gave it to Main.
    Migration,
}

impl ClaimSource {
    pub fn as_str(self) -> &'static str {
        match self {
            ClaimSource::Explicit => "explicit",
            ClaimSource::Hook => "hook",
            ClaimSource::Process => "process",
            ClaimSource::Migration => "migration",
        }
    }

    pub fn parse(raw: &str) -> Option<ClaimSource> {
        Some(match raw {
            "explicit" => ClaimSource::Explicit,
            "hook" => ClaimSource::Hook,
            "process" => ClaimSource::Process,
            "migration" => ClaimSource::Migration,
            _ => return None,
        })
    }
}

/// Strict, like a task's status: only this crate writes the column, so a
/// value it cannot read was written by something else, and saying which
/// signal made a claim is the column's whole purpose.
fn get_claim_source(row: &Row, idx: usize) -> rusqlite::Result<Option<ClaimSource>> {
    let raw: Option<String> = row.get(idx)?;
    raw.map(|raw| {
        ClaimSource::parse(&raw).ok_or_else(|| decode_failure(idx, format!("unknown claim source {raw:?}")))
    })
    .transpose()
}

/// A workstream: a name, a task prefix, a board, and the worktrees it owns.
///
/// Every repository has one called Main, made with the repository and never
/// deleted; the others are split off it. The home and charter live on disk,
/// keyed by `id`, so nothing about them is stored here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Workspace {
    pub id: Uuid,
    pub repository_id: Uuid,
    /// The user's. `Main` for the first.
    pub name: String,
    /// What new task keys start with: `bil` mints `bil-1`. Unique on the
    /// runner ignoring case, because a key must resolve without naming its
    /// workspace. Changing it affects only tasks created afterwards.
    pub task_prefix: String,
    pub is_main: bool,
    /// Order within the repository. Main is 0.
    pub ordinal: u32,
    pub resource_version: u64,
    /// Whether answering one of this board's decisions types the answer
    /// into the agent waiting on it. On unless somebody turned it off.
    pub wake_on_answer: bool,
    /// Prefixes it had before that no workspace has taken since, newest
    /// first (`former_prefixes.rs`).
    pub former_prefixes: Vec<String>,
}

pub(crate) fn row_to_workspace(row: &Row) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        id: get_uuid(row, 0)?,
        repository_id: get_uuid(row, 1)?,
        name: row.get(2)?,
        task_prefix: row.get(3)?,
        is_main: row.get(4)?,
        ordinal: row.get::<_, i64>(5)? as u32,
        resource_version: row.get::<_, i64>(6)? as u64,
        wake_on_answer: row.get(7)?,
        former_prefixes: serde_json::from_str(&row.get::<_, String>(8)?).unwrap_or_default(),
    })
}

/// What a terminal is to its workspace.
///
/// Stored as 0, 1, 2. The wire's `TerminalRole` has an `UNSPECIFIED` at 0, so
/// the two numberings are one apart: map between them by name, never by
/// number.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalRole {
    Shell,
    /// The default: anything running an agent, or anything not known to be a
    /// shell.
    Agent,
    /// The workspace's orchestrator. At most one live per workspace.
    Orchestrator,
}

impl TerminalRole {
    pub fn as_i64(self) -> i64 {
        match self {
            TerminalRole::Shell => 0,
            TerminalRole::Agent => 1,
            TerminalRole::Orchestrator => 2,
        }
    }

    pub fn from_i64(raw: i64) -> Self {
        match raw {
            0 => TerminalRole::Shell,
            2 => TerminalRole::Orchestrator,
            // Never promote an unknown value to orchestrator, and never demote
            // one to a shell that nothing would wake.
            _ => TerminalRole::Agent,
        }
    }

    /// The role a new terminal starts with, from its preset: the same rule
    /// migration 0015 applied to every terminal that already existed.
    pub fn for_preset(command_preset: &str) -> Self {
        if command_preset == "shell" { TerminalRole::Shell } else { TerminalRole::Agent }
    }
}

/// What a terminal's pane is hosting.
///
/// Distinct from a terminal's VT `mode` and from the ACP `agent_mode`. Three
/// unrelated things would otherwise all be called "mode" in one pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaneMode {
    /// A TUI, exactly as before this feature existed. The default.
    Terminal,
    /// `farcooler agent-host`, bridging an ACP agent.
    Agent,
    /// `farcooler pane-host`, holding the rectangle a client draws this
    /// worktree's diff into.
    ///
    /// Set when the pane is created and never changed: unlike the two above
    /// there is no TUI underneath to switch back to, so this is what the pane
    /// IS rather than a posture it is currently in.
    Changes,
    /// `farcooler pane-host --kind web`, holding the rectangle a client draws
    /// a web page into (ov-435). Set at creation and never changed, as
    /// `Changes` is: `Terminal::web_url` says where it opened.
    Web,
}

impl PaneMode {
    pub fn as_i64(self) -> i64 {
        match self {
            PaneMode::Terminal => 0,
            PaneMode::Agent => 1,
            PaneMode::Changes => 2,
            PaneMode::Web => 3,
        }
    }

    /// Whether the client draws this pane's contents, so its process only
    /// holds the rectangle: a changes or a web pane. Nothing types into one,
    /// nothing reads its screen, and closing it leaves no record behind.
    pub fn is_client_drawn(self) -> bool {
        matches!(self, PaneMode::Changes | PaneMode::Web)
    }

    pub fn from_i64(raw: i64) -> Self {
        match raw {
            1 => PaneMode::Agent,
            2 => PaneMode::Changes,
            3 => PaneMode::Web,
            // Anything unrecognized is the mode that always works.
            _ => PaneMode::Terminal,
        }
    }
}

/// The durable half of a terminal. Deliberately has no runtime-state field:
/// see the crate root docs for why that omission is the whole point.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Terminal {
    pub id: Uuid,
    pub worktree_id: Uuid,
    pub title: String,
    pub command_preset: String,
    pub intent: TerminalIntent,
    pub runtime_confirmed: bool,
    pub exit_code: Option<i32>,
    pub exit_signal: Option<i32>,
    pub lease_generation: u64,
    pub epoch: u64,
    pub columns: u32,
    pub rows: u32,
    pub resource_version: u64,
    pub pane_mode: PaneMode,
    pub agent_session_id: Option<String>,
    /// The task this terminal was opened for, if it was opened for one. Set
    /// at creation and never moved; `None` again if the task is deleted.
    pub task_id: Option<Uuid>,
    /// Whose work it is. Usually the owner of its worktree, and set from it
    /// at creation, but not always: an orchestrator for Billing may run in
    /// the main checkout, which Main owns. `None` while its worktree is
    /// unclaimed and nothing has said otherwise.
    pub workspace_id: Option<Uuid>,
    pub role: TerminalRole,
    /// The terminal this one was split from, when a split made it
    /// (`Store::create_split_terminal`). `None` for a terminal opened in a
    /// window of its own, and for one from before this was recorded: the two
    /// are not told apart, because nothing reads them differently. Set at
    /// creation and never moved; may name a terminal since removed.
    pub split_of: Option<Uuid>,
    /// Whether `split_of` was the orchestrator when the split was made. `None`
    /// whenever `split_of` is, and for a split from before this was recorded:
    /// not known. Set at creation and never moved; later role changes on
    /// either terminal leave it as it was, which is the point.
    pub split_of_orchestrator: Option<bool>,
    /// The page a web pane opened on (ov-435), checked http or https. `None`
    /// for every other pane. Set once, by `Store::set_web_url`.
    pub web_url: Option<String>,
}

pub(crate) fn row_to_terminal(row: &Row) -> rusqlite::Result<Terminal> {
    Ok(Terminal {
        id: get_uuid(row, 0)?,
        worktree_id: get_uuid(row, 1)?,
        title: row.get(2)?,
        command_preset: row.get(3)?,
        intent: get_intent(row, 4)?,
        runtime_confirmed: row.get(5)?,
        exit_code: row.get(6)?,
        exit_signal: row.get(7)?,
        lease_generation: row.get::<_, i64>(8)? as u64,
        epoch: row.get::<_, i64>(9)? as u64,
        columns: row.get::<_, i64>(10)? as u32,
        rows: row.get::<_, i64>(11)? as u32,
        resource_version: row.get::<_, i64>(12)? as u64,
        pane_mode: PaneMode::from_i64(row.get(13)?),
        agent_session_id: row.get(14)?,
        task_id: get_optional_uuid(row, 15)?,
        workspace_id: get_optional_uuid(row, 16)?,
        role: TerminalRole::from_i64(row.get(17)?),
        split_of: get_optional_uuid(row, 18)?,
        split_of_orchestrator: row.get(19)?,
        web_url: row.get(20)?,
    })
}

/// Every field of `Terminal` a caller may legitimately change in place. `id`,
/// `worktree_id`, and `resource_version` are excluded: identity never moves
/// and the version is the store's own bookkeeping, not an input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalUpdate {
    pub title: String,
    pub command_preset: String,
    pub intent: TerminalIntent,
    pub runtime_confirmed: bool,
    pub exit_code: Option<i32>,
    pub exit_signal: Option<i32>,
    pub lease_generation: u64,
    pub epoch: u64,
    pub columns: u32,
    pub rows: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdempotencyRecord {
    pub key: String,
    pub client_id: Uuid,
    pub request_hash: String,
    /// Unix milliseconds.
    pub created_at: i64,
}

// ---- the board ----
//
// The split this whole surface rests on: `Task` is current understanding and
// every field of it may be revised, while `TaskNote` is the record of how that
// understanding was reached and no field of any note may ever change. There is
// deliberately no `TaskNoteUpdate` here, and `task_notes` has a trigger that
// refuses one anyway. Correcting the record is a new note carrying
// `supersedes`.

/// Where a task sits, in the order work moves through the board.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskStatus {
    Backlog,
    Todo,
    /// Waiting on a person. A `Question` note puts a task here and the
    /// `Answer` takes it back out.
    NeedsDecision,
    InProgress,
    InReview,
    Done,
    Cancelled,
}

impl TaskStatus {
    /// Done or cancelled: nothing more is coming.
    pub fn is_closed(self) -> bool {
        matches!(self, TaskStatus::Done | TaskStatus::Cancelled)
    }

    /// The stored form, which is also the form a `StatusChange` note's `from`
    /// and `to` carry. One vocabulary, so a note reads the same as the column
    /// it describes.
    pub fn as_str(self) -> &'static str {
        match self {
            TaskStatus::Backlog => "backlog",
            TaskStatus::Todo => "todo",
            TaskStatus::NeedsDecision => "needs_decision",
            TaskStatus::InProgress => "in_progress",
            TaskStatus::InReview => "in_review",
            TaskStatus::Done => "done",
            TaskStatus::Cancelled => "cancelled",
        }
    }

    pub fn parse(raw: &str) -> Option<TaskStatus> {
        Some(match raw {
            "backlog" => TaskStatus::Backlog,
            "todo" => TaskStatus::Todo,
            "needs_decision" => TaskStatus::NeedsDecision,
            "in_progress" => TaskStatus::InProgress,
            "in_review" => TaskStatus::InReview,
            "done" => TaskStatus::Done,
            "cancelled" => TaskStatus::Cancelled,
            _ => return None,
        })
    }
}

/// What a note is.
///
/// The list is a guess at what a manager needs and the guess will be wrong;
/// adding a kind is a line here and an arm below, never a migration, which is
/// why `extra` is JSON rather than columns.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoteKind {
    /// What was decided, why, and what was rejected. The reason the board is
    /// worth keeping.
    Decision,
    /// Something learned about the code or the problem.
    Finding,
    /// Something only the user can answer.
    Question,
    /// The answer to a question.
    Answer,
    /// What a dispatched agent is doing. High volume; the one kind a reader
    /// usually wants to skip.
    Progress,
    /// A person talking.
    Comment,
    /// A task moved. Recorded rather than inferred, so history reads without
    /// a join.
    StatusChange,
    /// A task came into being, and who made it.
    Created,
    /// When a task will start changed: put in a line, held, parked, or let
    /// go (ov-212). Written only by the store's own writes, like
    /// `StatusChange`.
    Wait,
    /// A subagent started, ended or resumed on a task (ov-213). Written only
    /// by the store's own writes.
    Worker,
    /// A kind a newer build wrote that this one doesn't know. Read, never
    /// written: a reader shows it generically or skips it, so one note from
    /// a newer build can't fail a whole card, search, list or report.
    Unknown,
}

impl NoteKind {
    pub fn as_str(self) -> &'static str {
        match self {
            NoteKind::Decision => "decision",
            NoteKind::Finding => "finding",
            NoteKind::Question => "question",
            NoteKind::Answer => "answer",
            NoteKind::Progress => "progress",
            NoteKind::Comment => "comment",
            NoteKind::StatusChange => "status_change",
            NoteKind::Created => "created",
            NoteKind::Wait => "wait",
            NoteKind::Worker => "worker",
            NoteKind::Unknown => "unknown",
        }
    }

    pub fn parse(raw: &str) -> Option<NoteKind> {
        Some(match raw {
            "decision" => NoteKind::Decision,
            "finding" => NoteKind::Finding,
            "question" => NoteKind::Question,
            "answer" => NoteKind::Answer,
            "progress" => NoteKind::Progress,
            "comment" => NoteKind::Comment,
            "status_change" => NoteKind::StatusChange,
            "created" => NoteKind::Created,
            "wait" => NoteKind::Wait,
            "worker" => NoteKind::Worker,
            _ => return None,
        })
    }
}

/// Who did something.
///
/// `Agent` carries the terminal rather than a name because that is the thing
/// you can open and read: an entry saying an agent decided something is only
/// useful if you can go and see which pane said it.
///
/// One string column (`user`, `manager`, `agent:<uuid>`, `member:<handle>`)
/// rather than a kind plus a nullable id, because two columns are two things
/// that can disagree -- a row claiming `manager` with a terminal attached has
/// no meaning, and nothing would stop one being written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Actor {
    /// The runner's owner: the local socket, a device bound to nobody, and
    /// every row written before members had a word of their own (ov-707).
    User,
    /// A member, by handle (ov-707): written only by the daemon, from the
    /// device a member's write came from (`people::stamp_member`), never
    /// taken from what a caller says.
    Member { handle: Handle },
    Manager,
    Agent { terminal: Uuid },
    /// The runner itself, saying what it did on its own: "Told Agent 2
    /// about the decision". Never taken from a caller (`task_ops`
    /// refuses it on the wire): nobody but the daemon speaks as it.
    Runner,
    /// Someone the runner can't name: a word a newer build wrote that this
    /// one can't read, or an agent whose pane it could not place (`task.note`
    /// and `message.send` write it, ov-630). `Actor::parse` never answers it,
    /// so a stored `unknown` reads back through the fallbacks as this.
    Unknown,
}

impl std::fmt::Display for Actor {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Actor::User => f.write_str("user"),
            Actor::Member { handle } => write!(f, "member:{handle}"),
            Actor::Manager => f.write_str("manager"),
            Actor::Agent { terminal } => write!(f, "agent:{terminal}"),
            Actor::Runner => f.write_str("runner"),
            Actor::Unknown => f.write_str("unknown"),
        }
    }
}

impl Actor {
    /// Whether a person wrote it, the owner or a member, rather than an
    /// agent, the orchestrator or the runner: what closes a question, and
    /// what an agent is told as its person's turn.
    pub fn is_person(&self) -> bool {
        matches!(self, Actor::User | Actor::Member { .. })
    }

    pub fn parse(raw: &str) -> Option<Actor> {
        match raw {
            "user" => Some(Actor::User),
            "manager" => Some(Actor::Manager),
            "runner" => Some(Actor::Runner),
            _ => match raw.strip_prefix("member:") {
                Some(handle) => Handle::new(handle).map(|handle| Actor::Member { handle }),
                None => raw
                    .strip_prefix("agent:")
                    .and_then(|id| Uuid::parse_str(id).ok())
                    .map(|terminal| Actor::Agent { terminal }),
            },
        }
    }
}

/// A member's handle, held inline so `Actor` stays `Copy`: at most 32
/// lowercase ASCII letters, digits and `-`, as `people::valid_handle` says,
/// and nothing else can be made into one.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Handle {
    len: u8,
    bytes: [u8; Handle::LONGEST],
}

impl Handle {
    const LONGEST: usize = 32;

    /// `raw` as a handle, or `None` when it isn't one a member could have.
    pub fn new(raw: &str) -> Option<Handle> {
        if !crate::people::valid_handle(raw) || raw.len() > Self::LONGEST {
            return None;
        }
        let mut bytes = [0; Self::LONGEST];
        bytes[..raw.len()].copy_from_slice(raw.as_bytes());
        Some(Handle { len: raw.len() as u8, bytes })
    }

    pub fn as_str(&self) -> &str {
        // Only `new` makes one, from a `&str` of ASCII.
        std::str::from_utf8(&self.bytes[..usize::from(self.len)]).unwrap_or_default()
    }
}

impl std::fmt::Display for Handle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl std::fmt::Debug for Handle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.as_str())
    }
}

/// One checkable thing, and whether it holds.
///
/// Structured rather than a markdown checklist inside `intent`, because a
/// dispatched agent is asked "are you done" and review is asked "is this
/// right", and both questions are answered item by item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcceptanceItem {
    pub id: Uuid,
    pub text: String,
    pub met: bool,
}

impl AcceptanceItem {
    fn to_json(&self) -> serde_json::Value {
        serde_json::json!({ "id": self.id.to_string(), "text": self.text, "met": self.met })
    }

    fn from_json(value: &serde_json::Value) -> Option<AcceptanceItem> {
        Some(AcceptanceItem {
            id: Uuid::parse_str(value.get("id")?.as_str()?).ok()?,
            text: value.get("text")?.as_str()?.to_string(),
            met: value.get("met")?.as_bool()?,
        })
    }
}

/// Current understanding, and nothing about how it was reached.
///
/// Every field here may be revised freely, bar the three clocks, which say
/// when things happened and are only ever written by the store; see
/// `TaskNote` for the half that may not be revised at all. The question the
/// board asks first is `status_since`; `created_at` and `updated_at` are the
/// quieter line every card carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Task {
    pub id: Uuid,
    /// Short and typeable, for a person and for a prompt: `fc-42`. Unique on
    /// the runner, and kept when the task moves to another workspace.
    pub key: String,
    pub repository_id: Uuid,
    /// The board it is on. Always in `repository_id`.
    pub workspace_id: Uuid,
    /// One line, for the board.
    pub title: String,
    pub status: TaskStatus,
    /// Unix milliseconds, from when the status last changed.
    ///
    /// Stored rather than derived from the note stream, because the board's
    /// most important column is "how long has this been sitting like this"
    /// and a list view must not read every task's history to render it.
    pub status_since: i64,
    /// Why this exists, in the user's terms. Revised as understanding
    /// improves; never a log.
    pub intent: String,
    /// How anyone knows it is finished.
    pub acceptance: Vec<AcceptanceItem>,
    /// What must hold. Separate from intent because constraints outlive the
    /// reason and are what a fix round most often violates.
    pub constraints: Vec<String>,
    /// The lane this task is using, when it has one. A task exists in
    /// `backlog` long before any worktree does.
    pub worktree_id: Option<Uuid>,
    pub labels: Vec<String>,
    pub resource_version: u64,
    /// Unix milliseconds, from when the task was filed.
    pub created_at: i64,
    /// Unix milliseconds, from the last time anything on the card changed: a
    /// status move, a note, or a revision that changed a field. Equal to
    /// `created_at` until one of those happens, which is how a board tells
    /// "Added" from "Updated".
    ///
    /// Derived on every read rather than stored (see `TASK_COLUMNS` in
    /// tasks.rs), so no write path can forget to move it. A block does not
    /// move it: a block is a fact about another card.
    pub updated_at: i64,
    /// When it will start, if anyone said and it still fits the status
    /// (ov-212; see `crate::waits`). A wait that doesn't fit, left by an
    /// older build that moved the task, reads as `None`.
    pub wait: Option<crate::waits::TaskWait>,
}

/// Every field of `Task` a caller may legitimately revise in place.
///
/// `status` is deliberately absent: it moves through `Store::set_task_status`,
/// which is what writes the `StatusChange` note. A status settable here would
/// be a status that could move without the log noticing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskUpdate {
    pub title: String,
    pub intent: String,
    pub acceptance: Vec<AcceptanceItem>,
    pub constraints: Vec<String>,
    pub labels: Vec<String>,
    pub worktree_id: Option<Uuid>,
}

/// One entry in the record. Never edited, by this crate or by anything else:
/// `task_notes` carries triggers that refuse an UPDATE or a DELETE while the
/// note's task is still there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskNote {
    pub id: Uuid,
    pub task_id: Uuid,
    pub kind: NoteKind,
    pub actor: Actor,
    /// Unix milliseconds.
    pub at: i64,
    pub body: String,
    /// Kind-specific structure: a decision's rejected alternatives, a
    /// question's options, a status change's `from` and `to`.
    ///
    /// JSON and not columns, deliberately -- see `NoteKind`. The cost is that
    /// these fields are a convention rather than a constraint, which is the
    /// right trade this early and the wrong one later.
    pub extra: serde_json::Value,
    /// The note this replaces, when a later understanding replaced an earlier
    /// one. Superseding rather than editing is what makes "we changed our
    /// minds" legible: an edited decision is indistinguishable from a decision
    /// that was always that way.
    pub supersedes: Option<Uuid>,
}

/// One hit from `Store::search_notes`: a note, plus whether some other note
/// on the same task and kind supersedes it.
///
/// `supersedes` on `TaskNote` only ever points BACKWARD, at the note a given
/// note replaces -- there is no back-pointer, so a note has no way to say of
/// itself "something replaced me." `search_notes` computes that forward fact
/// cheaply, with one correlated `EXISTS` per row, over notes its own query
/// may never have returned -- which is exactly why it is worth flagging
/// here rather than leaving a caller to reconstruct it from a result set
/// that cannot always contain the note that would reveal it. See
/// `Store::search_notes`'s doc for exactly what this can and cannot resolve
/// on its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteHit {
    pub note: TaskNote,
    pub superseded: bool,
}

/// A column that should have decoded and did not.
///
/// Every one of these columns is written only by this crate, so reaching here
/// means the row was written by something else or by an older shape of this
/// code. Failing is the point: unlike `PaneMode::from_i64`, there is no status
/// or kind that "always works" -- defaulting an unreadable status to `Backlog`
/// would quietly move a finished task back onto the board.
fn decode_failure(idx: usize, what: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(idx, Type::Text, Box::new(std::io::Error::other(what)))
}

pub(crate) fn get_status(row: &Row, idx: usize) -> rusqlite::Result<TaskStatus> {
    let raw: String = row.get(idx)?;
    TaskStatus::parse(&raw).ok_or_else(|| decode_failure(idx, format!("unknown status {raw:?}")))
}

/// A note's kind, or `Unknown` for one a newer build wrote. Not a decode
/// failure, unlike a status: a failure here failed every read that met the
/// note, which is a whole card, a whole search, the Needs You list and the
/// report, for one entry nobody needs to understand to read the rest.
fn get_note_kind(row: &Row, idx: usize) -> rusqlite::Result<NoteKind> {
    let raw: String = row.get(idx)?;
    Ok(NoteKind::parse(&raw).unwrap_or(NoteKind::Unknown))
}

/// Who wrote a note, or `Unknown`, for `get_note_kind`'s reason.
fn get_actor(row: &Row, idx: usize) -> rusqlite::Result<Actor> {
    let raw: String = row.get(idx)?;
    Ok(Actor::parse(&raw).unwrap_or(Actor::Unknown))
}

pub(crate) fn get_optional_uuid(row: &Row, idx: usize) -> rusqlite::Result<Option<Uuid>> {
    let bytes: Option<Vec<u8>> = row.get(idx)?;
    bytes
        .map(|b| {
            Uuid::from_slice(&b).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(idx, Type::Blob, Box::new(e))
            })
        })
        .transpose()
}

fn get_json(row: &Row, idx: usize) -> rusqlite::Result<serde_json::Value> {
    let raw: String = row.get(idx)?;
    serde_json::from_str(&raw).map_err(|e| decode_failure(idx, format!("{e}")))
}

/// A JSON text column holding an array, decoded strictly: an element of the
/// wrong shape fails the read rather than being dropped, so a caller never
/// silently receives fewer constraints than the row holds.
fn get_json_array(row: &Row, idx: usize) -> rusqlite::Result<Vec<serde_json::Value>> {
    match get_json(row, idx)? {
        serde_json::Value::Array(items) => Ok(items),
        other => Err(decode_failure(idx, format!("expected a JSON array, got {other}"))),
    }
}

fn get_strings(row: &Row, idx: usize) -> rusqlite::Result<Vec<String>> {
    get_json_array(row, idx)?
        .iter()
        .map(|item| {
            item.as_str()
                .map(str::to_string)
                .ok_or_else(|| decode_failure(idx, format!("expected a string, got {item}")))
        })
        .collect()
}

fn get_acceptance(row: &Row, idx: usize) -> rusqlite::Result<Vec<AcceptanceItem>> {
    get_json_array(row, idx)?
        .iter()
        .map(|item| {
            AcceptanceItem::from_json(item)
                .ok_or_else(|| decode_failure(idx, format!("unreadable acceptance item {item}")))
        })
        .collect()
}

pub(crate) fn strings_to_json(values: &[String]) -> String {
    serde_json::Value::Array(values.iter().map(|v| serde_json::Value::String(v.clone())).collect())
        .to_string()
}

pub(crate) fn acceptance_to_json(items: &[AcceptanceItem]) -> String {
    serde_json::Value::Array(items.iter().map(AcceptanceItem::to_json).collect()).to_string()
}

pub(crate) fn row_to_task(row: &Row) -> rusqlite::Result<Task> {
    let status = get_status(row, 4)?;
    Ok(Task {
        id: get_uuid(row, 0)?,
        repository_id: get_uuid(row, 1)?,
        key: row.get(2)?,
        title: row.get(3)?,
        status,
        status_since: row.get(5)?,
        intent: row.get(6)?,
        acceptance: get_acceptance(row, 7)?,
        constraints: get_strings(row, 8)?,
        labels: get_strings(row, 9)?,
        worktree_id: get_optional_uuid(row, 10)?,
        resource_version: row.get::<_, i64>(11)? as u64,
        created_at: row.get(12)?,
        workspace_id: get_uuid(row, 13)?,
        wait: crate::waits::read_wait(row, 14, status)?,
        updated_at: row.get(19)?,
    })
}

pub(crate) fn row_to_task_note(row: &Row) -> rusqlite::Result<TaskNote> {
    Ok(TaskNote {
        id: get_uuid(row, 0)?,
        task_id: get_uuid(row, 1)?,
        kind: get_note_kind(row, 2)?,
        actor: get_actor(row, 3)?,
        at: row.get(4)?,
        body: row.get(5)?,
        extra: get_json(row, 6)?,
        supersedes: get_optional_uuid(row, 7)?,
    })
}

/// `TaskNote`'s eight columns, in `row_to_task_note`'s order, plus one more:
/// column 8, an `EXISTS` the caller's query computes, not a column any table
/// actually has. `row_to_task_note` only ever reads indices 0-7, so calling
/// it here to build the `note` field is safe even though this row carries an
/// extra column it does not know about.
pub(crate) fn row_to_note_hit(row: &Row) -> rusqlite::Result<NoteHit> {
    Ok(NoteHit { note: row_to_task_note(row)?, superseded: row.get(8)? })
}

/// One edge in the block graph: `task_id` cannot proceed until `blocked_by`
/// does, and `reason` is why. Its own table rather than a column on `Task`,
/// because the reason matters and because a task blocks on more than one
/// thing -- see `farcooler_store::tasks::Store::set_block`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskBlock {
    pub task_id: Uuid,
    pub blocked_by: Uuid,
    pub reason: String,
}

pub(crate) fn row_to_task_block(row: &Row) -> rusqlite::Result<TaskBlock> {
    Ok(TaskBlock { task_id: get_uuid(row, 0)?, blocked_by: get_uuid(row, 1)?, reason: row.get(2)? })
}

#[cfg(test)]
#[path = "actor_tests.rs"]
mod actor_tests;
