//! What an engine step may ask of the daemon (ov-2140).
//!
//! A step's processes run where none of the owner's sign-ins are in sight (`workflow_runtime::coding::agent_view`). The
//! daemon runs outside that view, as the owner, and a local caller holds every scope. So a step that asked it for a
//! shell pane, or typed into one, would read `~/.config/gh` through it. `caller_seat` can't be what stops that: it is a
//! guardrail an agent set on it can walk around, as its own docs say.
//!
//! This one it can't. A view has a user namespace of its own, a process can never return to the one it left, and the
//! kernel says which a caller is in. So a caller in another namespace than the daemon's gets the reads and the board's
//! writes, which run nothing, and is refused the rest. A caller that can't be read is treated as one: it hung up before
//! it was looked at, which no client that waits for its answer does.
use farcooler_core::error::DomainError;
use farcooler_protocol::method::Method;

/// What a refused caller is told.
const SAID: &str = "An engine step can't do this. It would run or type something outside the step's own view, where the \
    owner's sign-ins are. Ask the orchestrator, or do it from your own terminal.";

/// Whether the process `pid`, on the other end of a local connection, is in a view.
#[cfg(target_os = "linux")]
pub(crate) fn in_a_view(pid: i32) -> bool {
    let namespace = |of: &str| std::fs::read_link(format!("/proc/{of}/ns/user")).ok();
    // Without the daemon's own, there is nothing to tell a caller by.
    let Some(own) = namespace("self") else { return false };
    match namespace(&pid.to_string()) {
        Some(theirs) => theirs != own,
        // Root's process can't be read, and nothing in a view is root's.
        None => crate::proc_table::uid_of(pid) != Some(0),
    }
}
/// There is no view on macOS.
#[cfg(not(target_os = "linux"))]
pub(crate) fn in_a_view(_pid: i32) -> bool { false }

/// Whether this process is in a view the runner at `selected` made.
pub fn in_a_view_of(selected: &crate::paths::RuntimeSelection) -> bool {
    std::env::var_os(crate::workflow_runtime::VIEW_ENV).is_some_and(|runner| {
        std::fs::canonicalize(selected.root()).is_ok_and(|root| root == std::path::Path::new(&runner))
    })
}

/// Refuse a caller in a view what a step may not do.
pub(crate) fn admit(in_a_view: bool, method: &str) -> Result<(), DomainError> {
    // A name this build doesn't know is refused for that, by its own words.
    if !in_a_view || Method::parse(method).is_none_or(a_step_may) { return Ok(()); }
    tracing::warn!(method, "refused: an engine step asked for something outside its view");
    Err(DomainError::Denied { said: SAID.into() })
}

/// The reads, the board's and the plan's writes, and the engine's verbs on tickets, whose steps all run in views. What
/// isn't named is refused, so a new method is until someone decides. Not here, though they look alike: publishing or
/// approving a workflow, whose CI look runs outside a view with the owner's login; and what reads a file in a worktree,
/// which a step can do itself, and which it could have the daemon do through a link it put in the worktree's place.
fn a_step_may(method: Method) -> bool {
    use Method as M;
    crate::rpc::scope_of(method) == farcooler_protocol::v1::Scope::Read && !matches!(method, M::ClaudeSignIn | M::ClaudeSignInFinish
        | M::ClaudeSignInCancel | M::ClaudeSignOut | M::ClientRekey | M::ClientEnrollSession | M::ClientRevokeSession
        | M::WorktreeListDir | M::WorktreeReadFile | M::WorktreeGrep | M::WorktreeFileSearch | M::ChangesFileDiff)
        || matches!(method,
            M::TaskCreate | M::TaskUpdate | M::TaskSetStatus | M::TaskReorder | M::TaskNote | M::TaskBlock | M::TaskSetWait | M::TaskSetLine
            | M::TaskWorker | M::TaskMove | M::LineOrder | M::LineSet | M::BoardThemeCreate | M::BoardThemeUpdate | M::BoardThemeCards
            | M::BoardThemeMove | M::AgentRecord | M::AgentWork | M::AgentEnd | M::RulingAdd | M::RulingSet | M::RulingKeepAll
            | M::LandingClose | M::MessageSend | M::RepositoryLanding | M::WorkspaceMarkRead
            | M::ChangesChangeSet | M::ChangesCommitFiles | M::ChangesSetBase | M::ChangesMarkRead | M::AgentRows | M::AgentRowsFollow
            | M::WorkflowGet | M::WorkflowDrafts | M::WorkflowPropose | M::WorkflowEnqueue | M::WorkflowStart | M::WorkflowCancel
            | M::WorkflowResolve | M::WorkflowResolveCancellation | M::WorkflowRetry | M::WorkflowHold | M::WorkflowResumeTicket
            | M::WorkflowQueue | M::WorkflowLeave | M::WorkflowSettle | M::WorkflowTrack | M::WorkflowMove | M::WorkflowSendBack
            | M::WorkflowSetModel | M::WorkflowClose | M::WorkflowLanded | M::WorkflowReopen | M::WorkflowReview | M::WorkflowPause
            | M::WorkflowResume | M::WorkflowAnswer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_step_reads_and_writes_the_board_and_starts_nothing_outside_its_view() {
        for allowed in ["task.get", "task.note", "task.create", "plan.get", "workflow.get", "workflow.propose"] {
            assert!(admit(true, allowed).is_ok(), "{allowed}");
        }
        for refused in ["terminal.create", "terminal.write", "terminal.restart", "terminal.tell", "terminal.paste_file", "terminal.compose",
            "terminal.agent_answer", "layout.split", "workspace.start_orchestrator", "workspace.set_workflow", "workflow.approve", "rep.start",
            "client.enroll", "approval.grant", "daemon.shutdown", "repository_root.add", "repository.register", "worktree.create", "worktree.read_file", "worktree.list_dir", "worktree.grep",
            "changes.file_diff"] {
            assert!(Method::parse(refused).is_some(), "{refused} is no method");
            assert!(matches!(admit(true, refused), Err(DomainError::Denied { .. })), "{refused}");
            assert!(admit(false, refused).is_ok(), "{refused}");
        }
    }

    /// The kernel's answer, not the caller's: this process is in the daemon's namespace, one in a bwrap isn't, and one
    /// that is gone is taken for a step's.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_caller_in_a_view_is_known_by_its_namespace() {
        assert!(!in_a_view(std::process::id() as i32));
        assert!(in_a_view(i32::MAX));
        let Ok(mut child) = std::process::Command::new("bwrap").args(["--dev-bind", "/", "/", "--", "/bin/sh", "-c", "echo; exec sleep 20"])
            .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn() else { eprintln!("no bwrap here; skipped"); return };
        use std::io::Read;
        if child.stdout.as_mut().unwrap().read_exact(&mut [0u8; 1]).is_err() { eprintln!("bwrap can't run here; skipped"); return }
        let inside = std::fs::read_to_string(format!("/proc/{0}/task/{0}/children", child.id())).unwrap();
        let inside: i32 = inside.split_whitespace().next().unwrap().parse().unwrap();
        let seen = in_a_view(inside);
        // SAFETY: a plain signal to the sleep this test started, whose parent is unreaped.
        unsafe { libc::kill(inside, libc::SIGKILL); }
        let _ = child.wait();
        assert!(seen, "a process in a bwrap is in a view");
    }
}
