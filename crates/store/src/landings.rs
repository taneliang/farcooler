//! Landings (ov-872): how finished tickets went into the product before the
//! workflow engine landed them.
//!
//! The old landing code is gone (ov-960). The engine lands now (its groups
//! draw as landings, `workflow_overlay.rs`). The old rows stay in the tables
//! and nothing reads them (ov-2004); this file keeps the landing's shape.
//!
//! Not to be confused with `landing.rs`, which keeps how each workspace lands
//! (`workspace_landing`).
//!
//! The tables are made by `line_migration.rs`.

use uuid::Uuid;

/// How a ticket gets into the product.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// Fold onto the base, gate, push, and land on green CI.
    Push,
    /// A pull request per ticket, which a human merges.
    PullRequest,
    /// Needs you: it pushes once you tap Land.
    Ask,
}

impl Route {
    /// The stored word.
    pub fn as_str(self) -> &'static str {
        match self {
            Route::Push => "push",
            Route::PullRequest => "pull_request",
            Route::Ask => "ask",
        }
    }

    /// The route a stored word names.
    pub fn parse(raw: &str) -> Option<Route> {
        Some(match raw {
            "push" => Route::Push,
            "pull_request" => Route::PullRequest,
            "ask" => Route::Ask,
            _ => return None,
        })
    }
}

/// Where a landing stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LandingState {
    /// Taking tickets.
    Open,
    /// Its gate is running.
    Gating,
    /// A SHA is out and CI hasn't finished on it.
    Pushed,
    /// CI passed on the pushed SHA.
    Green,
    /// CI failed on the pushed SHA.
    Red,
    /// In the product.
    Landed,
    /// Given up; its tickets wait to land another way.
    Dropped,
}

impl LandingState {
    /// Every state's stored word, in order.
    pub const WORDS: [&'static str; 7] = ["open", "gating", "pushed", "green", "red", "landed", "dropped"];

    /// The stored word.
    pub fn as_str(self) -> &'static str {
        match self {
            LandingState::Open => "open",
            LandingState::Gating => "gating",
            LandingState::Pushed => "pushed",
            LandingState::Green => "green",
            LandingState::Red => "red",
            LandingState::Landed => "landed",
            LandingState::Dropped => "dropped",
        }
    }

    /// The state a stored word names.
    pub fn parse(raw: &str) -> Option<LandingState> {
        Some(match raw {
            "open" => LandingState::Open,
            "gating" => LandingState::Gating,
            "pushed" => LandingState::Pushed,
            "green" => LandingState::Green,
            "red" => LandingState::Red,
            "landed" => LandingState::Landed,
            "dropped" => LandingState::Dropped,
            _ => return None,
        })
    }

    /// Landed or dropped: nothing moves it again.
    pub fn is_settled(self) -> bool {
        matches!(self, LandingState::Landed | LandingState::Dropped)
    }
}

/// One landing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Landing {
    pub id: Uuid,
    pub workspace_id: Uuid,
    /// What a person calls it: Landing 12. Counts up per board.
    pub number: u32,
    pub route: Route,
    /// What it was cut from: `origin/main`, or a SHA.
    pub base: String,
    pub pushed_sha: Option<String>,
    pub state: LandingState,
    pub state_since: i64,
    /// The agent that lands it, when one was started.
    pub lander_id: Option<Uuid>,
    pub title: String,
    /// It was the board's collecting landing, which ready tickets joined.
    pub collecting: bool,
    /// Who started it, in `task_notes.actor`'s words.
    pub actor: String,
    pub created_at: i64,
    pub landed_at: Option<i64>,
    pub resource_version: u64,
    /// Its tickets, in the order they joined.
    pub tickets: Vec<Uuid>,
}

/// "Landing 12", or the title the orchestrator wrote.
pub fn landing_title(landing: &Landing) -> String {
    if landing.title.is_empty() { format!("Landing {}", landing.number) } else { landing.title.clone() }
}

impl Landing {
    /// The CI subject its pushed SHA is read under, once it has one.
    pub fn ci_subject(&self) -> Option<String> {
        self.pushed_sha.as_deref().map(crate::board_ci::sha_subject)
    }
}

#[cfg(test)]
#[path = "landings_tests.rs"]
mod tests;
