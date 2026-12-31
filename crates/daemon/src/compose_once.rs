//! A composed message with a key is typed once (ov-2239).
//!
//! A phone sends a message again, under the same `idempotency_key`, when its
//! link went before the answer arrived. The first try may have arrived, so the
//! runner answers the second from what the first came to, and types nothing:
//!
//! - still going: the second waits for it;
//! - taken: the second gets the same answer;
//! - refused before anything was typed: forgotten, so the second is a new try
//!   (a refusal after a paste went in, or after `codex queue` started, is
//!   not one, whatever its word);
//! - anything else (it may have been typed, it was dropped part way, or an
//!   earlier daemon had it): the second is refused `unconfirmed`, which the app
//!   words as "may have been sent".
//!
//! Keys are one device's. The store keeps each across a restart; what each came
//! to is this process's.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

use farcooler_core::DomainError;
use farcooler_store::Store;
use sha2::{Digest, Sha256};
use tokio::sync::watch;
use uuid::Uuid;

use crate::watch::answer_wake::route::pasted;

/// How long what a message came to is kept: the store keeps its key a day.
const KEPT: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Clone)]
enum State {
    Going(watch::Receiver<()>),
    Taken { queued: bool },
    Unknown,
}

struct Entry {
    hash: String,
    state: State,
    at: Instant,
}

type Map = Arc<Mutex<HashMap<String, Entry>>>;

static SENT: LazyLock<Map> = LazyLock::new(Map::default);

/// What a keyed compose is to do.
pub(crate) enum Claim {
    /// Type it, and say what came of it.
    Go(Ticket),
    /// Already had: answer this, type nothing.
    Had(Result<bool, DomainError>),
}

/// The one typing of a key. Dropped with nothing said, the message may or may
/// not have been typed.
pub(crate) struct Ticket {
    map: Map,
    store: Arc<Store>,
    key: String,
    done: bool,
    _going: watch::Sender<()>,
}

impl Ticket {
    /// What the typing came to. Said inside `route::watched`.
    pub(crate) fn came_to(mut self, came: &Result<bool, DomainError>) {
        self.done = true;
        let mut map = self.map.lock().unwrap_or_else(PoisonError::into_inner);
        let state = match came {
            Ok(queued) => State::Taken { queued: *queued },
            // A paste may have been submitted from the terminal since, and
            // `codex queue` may have taken it before it failed or ran long.
            Err(e) if pasted() || may_have_typed(e) => State::Unknown,
            Err(_) => {
                map.remove(&self.key);
                if let Err(error) = self.store.forget_idempotency(&self.key, Uuid::nil()) {
                    tracing::warn!(%error, "a refused message's key was not forgotten");
                }
                return;
            }
        };
        if let Some(entry) = map.get_mut(&self.key) {
            entry.state = state;
        }
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        if !self.done
            && let Some(entry) = self.map.lock().unwrap_or_else(PoisonError::into_inner).get_mut(&self.key)
        {
            entry.state = State::Unknown;
        }
    }
}

/// The refusals after which text may be in the agent's box, or past it: the
/// app's own list (glacier-core's `mayHaveArrived`), and the words said once
/// something is pasted.
fn may_have_typed(e: &DomainError) -> bool {
    matches!(
        e,
        DomainError::OperationFailed
            | DomainError::TmuxTimedOut
            | DomainError::TmuxUnavailable
            | DomainError::Conflict { what: "unconfirmed" | "paste_left" | "left_at_shell" | "process_unreadable" }
    )
}

/// Claim `key` from `device` for the message `text` to `terminal`.
pub(crate) async fn claim(store: &Arc<Store>, device: &str, key: &str, terminal: Uuid, text: &str) -> Result<Claim, DomainError> {
    claim_in(&SENT, store, device, key, terminal, text).await
}

async fn claim_in(map: &Map, store: &Arc<Store>, device: &str, key: &str, terminal: Uuid, text: &str) -> Result<Claim, DomainError> {
    if key.is_empty() || key.len() > 128 {
        return Err(DomainError::InvalidArgument { what: "idempotency_key" });
    }
    let full = format!("compose:{device}:{key}");
    let hash = format!("{:x}", Sha256::new().chain_update(terminal.as_bytes()).chain_update(text.as_bytes()).finalize());
    loop {
        let mut going = {
            let mut held = map.lock().unwrap_or_else(PoisonError::into_inner);
            held.retain(|_, e| matches!(e.state, State::Going(_)) || e.at.elapsed() < KEPT);
            match held.get(&full) {
                Some(e) if e.hash != hash => return Err(DomainError::InvalidArgument { what: "idempotency_key" }),
                Some(Entry { state: State::Taken { queued }, .. }) => return Ok(Claim::Had(Ok(*queued))),
                Some(Entry { state: State::Unknown, .. }) => return Ok(Claim::Had(Err(unconfirmed()))),
                Some(Entry { state: State::Going(going), .. }) => going.clone(),
                None => {
                    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
                    // The only writer of this table lets the old keys go as it takes a new one.
                    store.prune_idempotency(now)?;
                    if store.check_idempotency(&full, Uuid::nil(), &hash, now)? {
                        return Ok(Claim::Had(Err(unconfirmed())));
                    }
                    let (sender, receiver) = watch::channel(());
                    held.insert(full.clone(), Entry { hash, state: State::Going(receiver), at: Instant::now() });
                    return Ok(Claim::Go(Ticket { map: map.clone(), store: store.clone(), key: full, done: false, _going: sender }));
                }
            }
        };
        // Resolves when the ticket is gone, which is after it has said.
        while going.changed().await.is_ok() {}
    }
}

fn unconfirmed() -> DomainError {
    DomainError::Conflict { what: "unconfirmed" }
}

#[cfg(test)]
#[path = "compose_once_tests.rs"]
mod tests;
