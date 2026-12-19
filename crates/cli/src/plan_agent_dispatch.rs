//! `farcooler agent dispatch` (ov-457, ov-872): start a builder on its tickets. The engine does it
//! (`plan_agent_start.rs`); a ticket it doesn't track is refused and pointed at `workflow start`.

use clap::Args;
use farcooler_protocol::v1 as pb;

use super::{Failed, RoleArg, board_in, card};
use crate::tasks::{Board, DispatchLink};

/// `agent dispatch`'s arguments.
#[derive(Debug, Clone, Args)]
pub(crate) struct AgentDispatchArgs {
    /// Builder, reviewer, lander or orchestrator.
    #[arg(long, value_enum)]
    role: RoleArg,
    /// A ticket it works, by key, in order: the first leads the run. Repeat for more.
    #[arg(long = "ticket", value_name = "KEY", required = true)]
    tickets: Vec<String>,
    /// The worktree to work in, by name or id.
    #[arg(long, conflicts_with = "new")]
    worktree: Option<String>,
    /// Make a new worktree with this name for it.
    #[arg(long, requires = "branch")]
    new: Option<String>,
    /// The new worktree's branch.
    #[arg(long, requires = "new")]
    branch: Option<String>,
    /// On a tracked ticket: --branch exists with work on it, and the run carries on from it, in the worktree that
    /// already has it checked out or in a new one named --new (ov-968).
    #[arg(long, requires = "branch")]
    adopt: bool,
    /// What the new worktree's branch starts from.
    #[arg(long, default_value = "HEAD")]
    base: String,
    /// The agent to start: claude, codex or cursor, with an optional `:model`. Claude when left out. On tracked
    /// tickets it picks the build step's model from the ones the published workflow lists (ov-966).
    #[arg(long)]
    harness: Option<String>,
    /// What it's for, for people: "Phones show the plan".
    #[arg(long)]
    title: Option<String>,
    /// Refused: the engine starts one run per ticket.
    #[arg(long)]
    again: bool,
}

/// `agent dispatch`, answering what to print.
pub(super) async fn dispatch<L: DispatchLink>(
    link: &mut L,
    board: &Board,
    args: AgentDispatchArgs,
    json: bool,
) -> Result<String, Failed> {
    let items = board_in(link, board, None, None).await?.items;
    let mut tickets: Vec<pb::Task> = Vec::new();
    for key in &args.tickets {
        let task = card(link, board, &items, key).await?;
        if !tickets.iter().any(|t| t.id == task.id) {
            tickets.push(task);
        }
    }
        let role_name = super::role_word(args.role.wire() as i32);
    // The flags a start can't honor, named if the tickets are tracked (`--base` counts when changed): a run
    // makes its own worktree from main as it is at Start, so it can't take one that exists (ov-967).
    let dropped: Vec<&str> = [
        ("--worktree", args.worktree.is_some()), ("--base", args.base != "HEAD"), ("--title", args.title.is_some()), ("--again", args.again),
    ].into_iter().filter(|(_, given)| *given).map(|(flag, _)| flag).collect();
    let named = args.new.clone().zip(args.branch.clone()).map(|(name, branch)| farcooler_protocol::workflow_commands::NamedTree { name, branch, adopt: args.adopt });
    let asked = super::start::Asked { builder: args.role.wire() == pb::AgentRole::Builder, role: &role_name.to_lowercase(), dropped: &dropped,
        harness: args.harness.as_deref(), worktree: named.as_ref() };
    super::start::through_engine(link, &tickets, asked, json).await
}

#[cfg(test)]
#[path = "plan_agent_dispatch_tests.rs"]
mod tests;
