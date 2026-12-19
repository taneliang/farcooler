//! What a landing is doing, in one word every surface reads (ov-503, ov-872).
//!
//! The engine's landing groups say it from their item's phase and step
//! (`workflow_overlay.rs`, ov-958).

/// An agent with no move for this long is stalled.
pub const STALLED_AFTER_MS: i64 = 2 * 60 * 60_000;

/// What a landing is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LandingPhase {
    /// The collecting landing, while the landing ahead is still on its way.
    WaitingForPreviousLanding,
    /// The collecting landing, with a ticket ready and nothing ahead, while
    /// main's CI is red.
    WaitingForMain,
    WaitingForTickets,
    Integrating,
    GatingLocally,
    WaitingForCi,
    CiFailed,
    /// Green, and not (yet) landed: a pull-request workspace's landing, which
    /// the orchestrator lands by hand.
    ReadyToLand,
    Landed,
    Stalled,
    Dropped,
}
