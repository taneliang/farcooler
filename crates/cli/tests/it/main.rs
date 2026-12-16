//! farcooler-cli's integration tests, one module a file, linked once (ov-1884).
//! A new file here needs its `mod` line below, or nothing in it is built or run.

#[path = "../../../daemon/tests/it/support/in_process.rs"]
mod in_process;
mod a_hook_is_never_in_the_way;
mod a_hook_names_its_panes_launch;
mod a_native_hook_follows_its_private_socket;
mod a_remote_runner_is_reached_over_plain_ssh;
mod a_rep_gate_reads_its_connectors;
mod a_rep_gate_runs_the_pinned_git;
mod a_waiter_ends_with_its_builder;
mod a_waiter_hands_over_a_message;
mod an_agent_records_its_verdict;
mod enrolling_a_device_from_a_terminal;
mod landing_history_over_the_socket;
mod plan_json_carries_landing_groups;
mod plan_large_board;
mod removing_asks_for_its_name;
mod revoking_an_app_device;
mod runtime_selection;
mod the_old_host_flag_still_works;
mod the_runner_signs_for_the_account_it_is_told;
mod workflow_get_large_board;
