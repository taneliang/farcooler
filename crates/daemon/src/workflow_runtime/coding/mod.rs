//! Coding runs: the pinned configuration, the steps, their dispatch and review.
use super::*;
pub use pinned_config::*;
#[cfg(test)]
#[macro_use]
pub(super) mod test_waits;
pub(crate) mod execution;
pub(super) mod background_task;
pub(super) mod dispatch;
pub(super) mod scheduling;
pub(super) mod news_facts;
pub(super) mod waiting_join;
pub(super) mod adapters;
pub(super) mod process_logs;
pub(super) mod script_hooks;
pub(super) mod pinned_config;
pub(super) mod coding_review_policy;
pub(super) mod coding_execute;
pub(super) mod gate_failure;
pub(super) mod verdict_shots;
pub(super) mod command_runner;
pub(super) mod ticket_brief;
pub(super) mod failure_reason;
pub(super) mod coding_verbs;
pub(super) mod coding_settle;
#[cfg(test)]
pub(super) mod test_support;
pub(super) mod coding_pr;
pub(super) mod review_agent;
pub(super) mod remote_wait;
pub(super) mod spotlight;
pub(super) mod agent_github;
pub(super) mod agent_view;
pub(super) mod verdict_key;
pub(super) mod review_shell;
#[cfg(test)]
pub(super) mod review_tests;
#[cfg(test)]
pub(super) mod decider_tests;
#[cfg(test)]
pub(super) mod tests;
#[cfg(test)]
pub(super) mod coding_tests;
#[cfg(test)]
pub(super) mod scripted_adapter;
#[cfg(test)]
pub(super) mod scripted_agent;
#[cfg(test)]
pub(super) mod template_repo;
#[cfg(test)]
#[path = "../../../tests/fixtures/coding_config.rs"]
pub(super) mod coding_config;
#[cfg(test)]
pub(super) mod concurrency_tests;
#[cfg(test)]
pub(super) mod start_time_tests;
#[cfg(test)]
pub(super) mod coding_verbs_tests;
#[cfg(test)]
pub(super) mod coding_pr_tests;
#[cfg(test)]
pub(super) mod design_review_tests;
#[cfg(test)]
pub(super) mod arch_security_review_tests;
#[cfg(test)]
pub(super) mod light_review_tests;
#[cfg(test)]
mod guard_route_tests;
#[cfg(test)]
pub(super) mod send_back_tests;
#[cfg(test)]
pub(super) mod script_hooks_tests;
#[cfg(test)]
pub(crate) mod read_perf_tests;
