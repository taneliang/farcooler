//! Domain core: resource models, state derivation, preconditions, errors.
//!
//! `core` never depends on `tmux`, `store`, or `transport`. It defines the
//! `RuntimeInventory` trait that `tmux` implements, so crate dependencies point
//! one way and the derivation rule stays testable with no tmux present.

pub mod activity;
pub mod base64;
pub mod claude_keys;
pub mod composer;
pub mod charter_landing;
pub mod config;
pub mod derive;
pub mod error;
pub mod feed;
pub mod inventory;
pub mod local_time;
pub mod names;
pub mod phrase;
pub mod ports;
pub mod preconditions;
/// Finding and starting programs on this machine: a runner's, never a
/// browser's (ov-768), which has no processes to start.
#[cfg(not(target_arch = "wasm32"))]
pub mod programs;
/// The per-user process limit: headroom before a build, and spawns it refused (ov-1501).
#[cfg(not(target_arch = "wasm32"))]
pub mod process_limit;
pub mod redact;
pub mod replay;
#[doc(hidden)]
pub mod scratch;
pub mod reviewers;
pub mod reviewers_git;
pub mod session_log;
pub mod shell;
pub mod theme;
pub mod thread_link;
pub mod title;
pub mod trace;
pub mod usage;
pub mod usage_words;
pub mod validate;

pub use error::{DomainError, Result};

/// The title of the Plan's landing entry saying main's checks fail. The runner
/// writes it and the shared Plan view finds the entry by it.
pub const MAIN_IS_RED: &str = "Main is red";

/// Schema version stamped onto every managed tmux object.
pub const SCHEMA_VERSION: u32 = 1;

/// tmux user-option keys. Names, indexes, and PIDs never establish identity.
pub mod tags {
    pub const DAEMON_ID: &str = "@farcooler_daemon_id";
    // Keeps the old word: live panes already carry this tag, and a new value
    // would untag every one of them.
    pub const WORKTREE_ID: &str = "@farcooler_workspace_id";
    pub const TERMINAL_ID: &str = "@farcooler_terminal_id";
    pub const SCHEMA_VERSION: &str = "@farcooler_schema_version";
}

/// The environment a dispatched pane carries, so a program running inside one
/// can say who it is and what it is working on without being told.
///
/// Two names, one contract, and it has two ends: the daemon exports them when
/// it launches a pane, and the CLI reads them when a command inside that pane
/// does not name an actor or a task on its own. They live here rather than as
/// a literal at each end because a contract spelled twice is a contract that
/// can drift, and the failure it drifts into is silent — a write filed under
/// the wrong name, which nothing downstream can tell from a right one.
pub mod pane_env {
    /// Who this pane is: `user`, `manager`, or `agent:<terminal id>` — the
    /// vocabulary `farcooler_store::models::Actor` parses, because it IS what
    /// parses it.
    ///
    /// `farcooler_daemon::service` exports it as `agent:<terminal id>` for
    /// every pane it launches to run an agent. A pane running a person's own
    /// shell is deliberately left without it: `user` is the honest answer for
    /// a pane somebody types into, and telling a person's write from an
    /// agent's is the only thing this field is for.
    pub const ACTOR: &str = "FARCOOLER_ACTOR";

    /// The ticket this pane is working, as a task key.
    ///
    /// `farcooler_daemon::service` exports it beside `ACTOR` for an agent
    /// pane opened for a task (`farcooler task dispatch`, or `terminal create
    /// --task`), on its first launch and on every relaunch after, reading the
    /// key off the terminal's record (`terminals.task_id`). A pane opened for
    /// no task gets nothing: a guessed key would file an agent's notes on
    /// somebody else's ticket.
    pub const TASK: &str = "FARCOOLER_TASK";

    /// Which launch of this pane the program in it is (ov-886): a fresh uuid
    /// for every launch of an agent into a pane, a restart included.
    ///
    /// `farcooler_daemon::service` exports it beside `ACTOR` and records it as
    /// the pane's current launch (`Store::begin_launch`); `farcooler hook`
    /// copies it into every frame it sends (`HookLine::launch`). Ingress then
    /// routes a frame only while its launch is still the pane's, so a late
    /// hook from the process a restart killed reaches nothing, even when the
    /// replacement resumed the same session. A correlation value, not a
    /// secret: anything running as this user can read it.
    pub const LAUNCH: &str = "FARCOOLER_LAUNCH";

    /// The role of the agent this pane is (ov-872): `orchestrator`,
    /// `builder`, `reviewer` or `lander`.
    ///
    /// `farcooler_daemon::agent_panes` exports it for a pane `agent dispatch`
    /// opened, on every launch while the pane's agent is open, read off the
    /// agent's record. `TASK` beside it names the ticket the pane started on.
    pub const ROLE: &str = "FARCOOLER_ROLE";

    /// The member this pane is the rep of (ov-494), by handle.
    ///
    /// `farcooler_daemon::reps` exports it for a pane the runner bound to a
    /// person, on every launch. The CLI reads it to refuse `--actor` naming
    /// anyone but the pane itself; the daemon refuses the same from the
    /// pane's process, whatever this says.
    pub const REP: &str = "FARCOOLER_REP";

    /// The workspace (workstream) this pane's work belongs to, as a uuid.
    ///
    /// `farcooler_daemon::service` exports it for EVERY pane whose terminal
    /// has a workspace (`terminals.workspace_id`), shells included, not only
    /// agent panes: a person typing `farcooler worktree create` in a pane
    /// that belongs to a workstream is working for that workstream too, and
    /// the CLI claims for it without a flag. A pane whose terminal has no
    /// workspace (its worktree was unclaimed when it opened) gets nothing.
    pub const WORKSPACE: &str = "FARCOOLER_WORKSPACE";

    /// The path of the charter an orchestrator pane works from:
    /// `<runtime dir>/workspaces/<workspace id>/charter.md`.
    ///
    /// Exported, beside `WORKSPACE`, for a pane whose terminal is its
    /// workspace's orchestrator (`TerminalRole::Orchestrator`), and for no
    /// other. The manager skill reads it first and re-reads it on every
    /// wake-up. The path can hold a space (`Application Support`), so the
    /// daemon quotes it.
    pub const CHARTER: &str = "FARCOOLER_CHARTER";

    /// The agents a pane can be opened FOR a task with: the three that take
    /// an initial prompt as their launch argument, so they are told the task
    /// on their first launch. Any other preset would export the key beside a
    /// program that never reads it, or a person's shell, and the board would
    /// say somebody is working a task nobody is.
    ///
    /// One list for both ends: the daemon refuses a task for anything else
    /// (`terminal.create`), and `farcooler task dispatch` refuses it before
    /// asking. The daemon's tests hold this list to the launch arms that
    /// really pass the prompt.
    pub const TASK_AGENTS: &[&str] = &["claude", "codex", "cursor"];

    /// Whether `preset` (`claude`, `codex:gpt-5`, …) is one of `TASK_AGENTS`.
    pub fn takes_a_task(preset: &str) -> bool {
        let head = preset.split_once(':').map_or(preset, |(agent, _)| agent);
        TASK_AGENTS.contains(&head)
    }
}
