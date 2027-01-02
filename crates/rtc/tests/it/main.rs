//! farcooler-rtc's integration tests, one module a file, linked once (ov-1884).
//! A new file here needs its `mod` line below, or nothing in it is built or run.

mod common;
mod a_browser_logs_in_through_the_channel;
mod a_burst_waits_to_be_read;
mod a_forged_relay_message;
mod a_network_change_restarts_ice;
mod a_page_that_leaves;
mod a_reloaded_page_keeps_its_connection;
mod a_signed_runner_binary;
mod a_stopping_runner;
mod cloudflare_turn;
mod direct_paths;
mod relayed_paths;
mod session_limits;
mod the_relay_link;
mod what_the_runner_listens_on;
mod who_ended_it;
