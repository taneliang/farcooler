//! Telling the owner's phones that this runner let in a new key (ov-1948, the
//! ov-1927 review's S-1).
//!
//! Whoever deploys the web page can have it ask the passkey for a key of its
//! own choosing: the runner now asks the person to verify for each one, and a
//! page can still word that prompt as it likes. What closes the gap is that
//! the owner hears of every key, as the relay already tells them of every
//! device on their account (`services/relay/src/directory/notices.ts`): a new
//! device's line, from any route, and a browser's session key.
//!
//! The relay picks the words (`POST /v1/notify/key`): no text of the runner's
//! crosses but the device's label, which it quotes the way it quotes a device
//! label. It goes to every install on the account that paired this runner,
//! whatever its notification settings. Best effort: the record is the
//! runner's own list of devices, which every app shows.

use std::collections::HashMap;
use std::sync::Mutex;

use sha2::{Digest, Sha256};

use super::Pairing;
use crate::service::Service;

/// What was added.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Added {
    /// A device's line (`client.enroll`, by any route).
    Device,
    /// A browser's seven-day session key (`client.enroll_session`, ov-1899).
    SessionKey,
}

impl Added {
    /// The wire's `kind`.
    pub fn word(self) -> &'static str {
        match self {
            Added::Device => "device",
            Added::SessionKey => "session_key",
        }
    }
}

/// How long one device's keys of one kind are one notice: a Mac enrolls its
/// two keys a moment apart, and that is one device added.
pub const QUIET_MS: i64 = 60_000;

/// What the relay is told.
#[derive(Debug, serde::Serialize, PartialEq, Eq)]
pub struct KeyNotice {
    pub kind: &'static str,
    /// This notice's id, so a retry sends nothing new.
    pub event: String,
    /// The device's label, as its line says.
    pub label: String,
    /// This runner as a phone knows it (`Host.runner_id`), so a tap opens it.
    pub runner: String,
}

/// The notices sent lately, by device and kind: [`QUIET_MS`] apart at most.
#[derive(Default)]
pub struct Recent(Mutex<HashMap<(String, Added), i64>>);

impl Recent {
    /// Whether `device`'s `added` is news at `now_ms`, noting it when it is.
    pub fn fresh(&self, device: &str, added: Added, now_ms: i64) -> bool {
        let mut seen = self.0.lock().unwrap();
        seen.retain(|_, at| now_ms - *at < QUIET_MS);
        match seen.get(&(device.to_string(), added)) {
            Some(_) => false,
            None => {
                seen.insert((device.to_string(), added), now_ms);
                true
            }
        }
    }
}

fn recent() -> &'static Recent {
    static RECENT: std::sync::OnceLock<Recent> = std::sync::OnceLock::new();
    RECENT.get_or_init(Recent::default)
}

/// The notice for `device`'s `added` labelled `label` on `runner`, at `at_ms`.
pub fn notice(added: Added, label: &str, device: &str, runner: &str, at_ms: i64) -> KeyNotice {
    let mut hash = Sha256::new();
    for part in [added.word(), device, &at_ms.to_string()] {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    let event = hash.finalize()[..16].iter().map(|b| format!("{b:02x}")).collect();
    KeyNotice { kind: added.word(), event, label: label.to_string(), runner: runner.to_string() }
}

/// Push the owner that `device` added a key labelled `label`. Returns at
/// once: the push runs on its own task, and nothing waits for it. Nothing is
/// sent from a runner that isn't paired, outside a runtime, or for the same
/// device and kind within [`QUIET_MS`].
pub fn tell_owner(svc: &Service, added: Added, label: &str, device: &str) {
    let Some(pairing) = Pairing::load_in(svc.root_dir()) else { return };
    let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
    let now = crate::step_up_rpc::now_ms();
    if !recent().fresh(device, added, now) {
        return;
    }
    let runner = crate::service::stable_host_id(svc.install_id()).to_string();
    let body = notice(added, label, device, &runner, now);
    tracing::info!(client = %device, kind = body.kind, "telling the owner a key was added");
    runtime.spawn(async move {
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build().unwrap_or_default();
        send(&client, &pairing, &body).await;
    });
}

/// `POST /v1/notify/key`: true on any 2xx. A relay older than the route
/// answers 404, which is logged and dropped.
pub async fn send(client: &reqwest::Client, pairing: &Pairing, body: &KeyNotice) -> bool {
    let url = format!("{}/v1/notify/key", pairing.relay.trim_end_matches('/'));
    match client.post(&url).bearer_auth(&pairing.token).json(body).send().await {
        Ok(response) if response.status().is_success() => true,
        Ok(response) => {
            tracing::warn!(status = %response.status(), "relay refused a new key's notice");
            false
        }
        Err(e) => {
            tracing::warn!(error = %e, "could not reach the relay");
            false
        }
    }
}

#[cfg(test)]
#[path = "key_notice_tests.rs"]
mod tests;
