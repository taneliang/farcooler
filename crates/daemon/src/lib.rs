//! Daemon composition: git worktree transactions, domain services, lifecycle.
#[cfg(any(test, debug_assertions))]
#[path = "../../../test/daemon_binary.rs"]
mod test_binary;

pub(crate) mod activity_source;
pub(crate) mod chats;
pub(crate) mod clock;
pub mod code_identity;
mod compose_log;
mod compose_once;
mod terminal_writers;
mod attest;
pub mod answered_for;
pub mod agent_supervisor;
pub mod chat_migration;
pub(crate) mod beneath;
pub(crate) mod worktree_removal;
pub(crate) mod boot_session;
mod check_in_target;
pub mod change_set;
pub mod claims;
pub mod claude_key_exports;
pub mod claude_login_renewal;
pub mod claude_login_wire;
pub mod claude_logins;
pub mod claude_sign_in;
pub mod claude_mailbox;
pub mod claude_registry;
pub mod codex_trust;
pub mod client_last_used;
pub mod enrollment;
pub mod fanout;
pub mod file_diff;
pub mod foreground;
pub mod running_agent;
pub mod fs_watch;
pub mod gh_inert;
pub mod git;
pub(crate) mod change_events;
pub mod git_capped;
pub mod git_exclude;
pub mod git_guard;
pub mod git_launch;
pub mod git_lfs;
pub mod git_sandbox;
pub mod git_writes;
pub mod session_agent;
pub mod hook_asks;
pub mod hostwalk;
pub mod join_relay;
pub mod hook_ingress;
pub mod hook_install;
mod by_hand;
pub mod layout;
pub mod lead_change;
pub mod native_hold;
pub mod log_join;
pub mod log_watch;
pub mod member_removal;
pub mod needs_you;
pub(crate) mod notice_audience;
pub mod opening;
pub mod orchestrator;
// The process table and freezing serve the fake and the contract suite until the hold moves onto the runner (ov-1858).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) mod pane_runner;
pub mod paste_mode;
pub mod pastes;
pub mod tmp_sweep;
pub mod own_cpu;
pub mod paths;
pub mod landing_update;
pub mod daemon_log;
pub mod caller_person;
pub mod caller_seat;
pub mod people;
pub mod runner_key;
pub mod runner_move;
pub mod plan_glance;
pub mod landing_pb;
pub mod proc_cwd;
pub mod proc_table;
pub mod relay_proof;
mod process_reads;
pub mod request_executor;
pub mod request_watchdog;
pub mod push;
pub mod read_only_folders;
pub mod reconcile;
pub mod refusal;
pub mod access_migration;
pub mod person_access;
mod person_access_change;
mod teammate_bind;
pub mod first_key;
pub mod step_up;
pub mod step_caller;
pub mod review_shells;
mod view_check;
pub use workflow_runtime::ask_the_shell_where_no_sign_in_shows;
mod step_up_rpc;
mod approvals;
pub mod release_sweep;
pub mod registry_binding;
pub mod resync;
pub mod report;
pub mod rep_gate;
pub mod repo_grep;
pub mod reps;
pub mod rpc;
pub mod review;
pub mod review_ops;
pub mod runtime;
pub mod workflow_runtime;
mod effect_runner;
mod yielding;
mod stream_end;
pub mod service;
pub mod sessions;
pub mod shutdown;
pub mod web_door;
pub mod shared_logins;
pub mod session_projectors;
pub mod stack;
pub mod session_discovery;
pub mod skill_install;
pub mod sshd_version;
pub mod task_link;
pub(crate) mod rpc_board;
mod rpc_task_summaries;
pub mod rpc_people;
pub(crate) mod rpc_agent_answer;
pub mod rpc_claude_sign_in;
pub mod rpc_rows;
pub(crate) mod rpc_rows_join;
pub mod subagent_rows;
pub(crate) mod rpc_plan;
pub(crate) mod rpc_agent_stop;
pub(crate) mod rpc_rulings;
pub(crate) mod rpc_landings;
pub mod ci_canary;
pub mod ci_watch;
pub(crate) mod pr_stage;
pub(crate) mod plan_run;
pub(crate) mod plan_stage;
pub mod pr_review;
pub mod pr_nudge;
pub mod pr_suggest;
pub mod pr_timing;
pub(crate) mod pr_timing_read;
pub(crate) mod pr_actions;
pub mod pr_watch;
pub mod landing;
pub mod landing_templates;
pub mod workflow_summary;
pub mod workflow_drafts;
pub mod workflow_starter;
pub(crate) mod workflow_deciders;
pub mod path_routes;
pub mod review_agent;
pub mod landing_read;
pub mod charter_draft;
pub mod survey;
pub mod survey_ops;
pub mod charter_read;
pub mod crash_reports;
pub mod charter_write;
pub mod survey_read;
pub(crate) mod board_reads_ops;
pub(crate) mod lfs_ops;
pub mod task_ops;
mod engine_moves;
pub mod engine_stuck;
mod engine_question;
mod engine_auto_mode;
mod provider_limit;
pub mod task_starts;
pub mod usage;
#[cfg(test)]
pub(crate) mod test_support;
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) mod tmux_runner;
pub mod transcript_tail;
pub mod watch;
pub mod watch_view;
mod engine_steering;
pub mod web_pane;
pub mod wire;
pub mod worker_seen;
pub mod workspace_home;
pub mod workspace_ops;
pub mod worktree_files;

/// This machine's name, for rejecting it as a pane title.
///
/// A plain shell leaves the hostname in the title, and a row called
/// `Mac.attlocal.net` says nothing about the pane.
///
/// Read through libc rather than by spawning `hostname`: this is wanted once
/// per sample tick, and a process spawn a second to learn a string that has not
/// changed since boot is a poor trade.
pub fn hostname() -> String {
    let mut buf = vec![0u8; 256];
    // SAFETY: `gethostname` writes at most `len` bytes into the buffer it is
    // given, and the buffer outlives the call.
    let ok = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len()) } == 0;
    if !ok {
        return String::new();
    }
    // Truncation leaves the result unterminated, so the NUL is not assumed.
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..end]).trim().to_string()
}

#[cfg(test)]
mod tests {
    /// Against the program it replaced.
    ///
    /// An empty or wrong answer here is silent: `title::parse` would stop
    /// recognizing the hostname a plain shell leaves in its title, and every
    /// such pane would be named after the machine instead of what it runs.
    #[test]
    fn this_machine_knows_its_own_name() {
        let expected = std::process::Command::new("hostname")
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        assert_eq!(super::hostname(), expected);
        assert!(!expected.is_empty(), "a machine with no name would break title matching");
    }
}

pub mod workflow_service;
pub mod ticket_moves;
mod workflow_notices;
