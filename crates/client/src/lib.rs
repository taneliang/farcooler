//! The shared client core.
//!
//! One implementation of "talk to a Far Cooler runner", used by every client
//! that is not the runner itself. The Mac app can shell out to `ssh` and the CLI;
//! iOS and Android cannot, so the transport, the protocol and the shape of the
//! answers all live here in Rust and each platform writes only a UI.
//!
//! This is the same bet as `crates/vt`: put the part that must not differ
//! between platforms in one place, and give the platforms a narrow boundary.

pub mod actions;
/// The enrollment ceremony, from its own crate so the browser runs the same
/// rules (ov-764). Re-exported under its old name, so no caller changed.
pub use farcooler_ceremony as ceremony;
pub mod deadlines;
#[cfg(feature = "native")]
pub mod device_keys;
pub mod changes_json;
pub mod conversation_words;
pub mod event_json;
/// The C ABI the phones and the Mac link: `native` only, as a browser calls
/// through crates/web's wasm-bindgen surface instead (ov-768).
#[cfg(feature = "native")]
pub mod ffi;
pub mod files_json;
pub mod glacier_board;
pub mod glacier_landings;
pub mod glacier_plan;
pub mod glacier_shell;
pub mod glacier_thread;
pub mod glacier_ticket;
pub mod members_json;
pub mod answer_refusal;
pub mod needs_you_json;
pub mod needs_you_view;
pub mod plan_json;
pub mod plan_pages;
pub mod plan_view;
pub mod workspace_layout;
pub mod rows_json;
pub mod runner_update_view;
pub mod session;
pub mod ssh;
pub mod task_starts_json;
mod task_board_view;
pub use task_board_view::{status_title, web as web_board};
pub mod tasks_json;
pub mod usage_json;
pub mod web_review;
pub mod terminal_input;
pub mod ticket_keys;
pub mod work_view;
pub mod workspaces_json;
pub mod workflow_presentation;
pub mod engine_view;
pub mod engine_page;
pub mod landing_repairs;
pub mod enroll_view;

pub mod recovery_view;
pub mod account_view;

pub mod workday;
