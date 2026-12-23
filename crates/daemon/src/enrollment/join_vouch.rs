//! A browser's first session key, asked for at They Match (ov-2036).
//!
//! A browser that `farcooler join` lets in used to need two touches in a row:
//! They Match's, which signs its pin statement (ov-1597), and its first
//! login's, which enrolled its session key (ov-1899). The one touch now does
//! both. The pin statement carries the hash of a request for a session key;
//! the relay hands request, statement and assertion to the waiting
//! `farcooler join`, which gives them to this runner over its own socket once
//! it has written the browser's line.
//!
//! The rule of ov-1948 holds: **only the person enrolls a key.** The touch is
//! the passkey's on the device's own line, the person verified, from this
//! build's page. What it signed names this runner by its host key, and the
//! ceremony of the command that was run here, so a relay can neither make one
//! up nor use one runner's, or an earlier command's, on another. A touch that
//! verified nobody enrolls nothing, and the browser's first login asks as it
//! did before.

use base64ct::{Base64UrlUnpadded, Encoding};
use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{ClientEnrollSession, ClientEnrollSessionResult, JoinVouch, Scope, StepUp};
use farcooler_transport::Peer;
use sha2::{Digest, Sha256};
use std::sync::Arc;

use super::now_millis;
use crate::service::Service;
use crate::sessions::Session;
use crate::step_up;

/// services/web `src/client/join-session.ts`.
const REQUEST: &str = "farcooler-join-session-v1";
/// services/web `src/client/pins.ts`.
const STATEMENT: &str = "farcooler-pin-v1";
/// How far the statement's time may be from this runner's clock. A command and
/// its approval are over in five minutes.
const WINDOW_MS: i64 = 10 * 60 * 1000;

#[derive(serde::Deserialize)]
struct Asked {
    v: String,
    ceremony: String,
    host_key: String,
    key: String,
    label: String,
    #[serde(default)]
    notify_key: String,
}

#[derive(serde::Deserialize)]
struct Statement {
    v: String,
    rp: String,
    issued: i64,
    session: String,
}

fn failed() -> DomainError {
    DomainError::Conflict { what: "step_up_failed" }
}

/// The key `vouch` asks for, once the passkey `point` signed for it here and
/// now. Reads neither the store nor the clock.
fn asked(vouch: &JoinVouch, point: &[u8], host_pins: &[String], app_host: &str, origins: &[String], now_ms: i64) -> Result<Asked> {
    let signed = StepUp {
        authenticator_data: vouch.authenticator_data.clone(),
        client_data_json: vouch.client_data_json.clone(),
        signature: vouch.signature.clone(),
        ..Default::default()
    };
    step_up::verify_passkey_over(point, vouch.statement.as_bytes(), &signed, app_host, origins)?;
    let statement: Statement = serde_json::from_str(&vouch.statement).map_err(|_| failed())?;
    let covers = statement.v == STATEMENT
        && statement.rp == app_host
        && statement.session == Base64UrlUnpadded::encode_string(&Sha256::digest(vouch.request.as_bytes()));
    if !covers {
        return Err(failed());
    }
    if now_ms.abs_diff(statement.issued) > WINDOW_MS.unsigned_abs() {
        return Err(DomainError::Conflict { what: "challenge_expired" });
    }
    let asked: Asked = serde_json::from_str(&vouch.request).map_err(|_| failed())?;
    if asked.v != REQUEST || vouch.ceremony.is_empty() || asked.ceremony != vouch.ceremony {
        return Err(failed());
    }
    if !host_pins.contains(&asked.host_key) {
        return Err(DomainError::Conflict { what: "host_pin_mismatch" });
    }
    Ok(asked)
}

/// `client.enroll_session` with a `vouch`: the key written, and the browser's
/// name for itself.
pub async fn enroll(svc: &Service, peer: &Peer, session: &Arc<Session>, vouch: &JoinVouch) -> Result<(ClientEnrollSessionResult, String)> {
    // `farcooler join`'s, on the runner itself. A device signs for itself on
    // its own connection.
    if peer.client_id.is_some() || peer.scope != Scope::HostAdmin {
        tracing::warn!(by = ?peer.client_id, "refused: a join's session key from a device");
        return Err(DomainError::NotYours { what: "socket_only" });
    }
    let point = step_up::line_passkey(svc, &vouch.client_id)?;
    let pins = step_up::host_pins(svc.ssh_host_dir());
    let asked = asked(vouch, &point, &pins, farcooler_fence::app_host(), &step_up::app_origins(), now_millis())
        .inspect_err(|_| tracing::warn!(client = %vouch.client_id, "refused: a join's session key that its passkey didn't sign for here"))?;
    let request = ClientEnrollSession { public_key: asked.key, label: asked.label, notify_key: asked.notify_key, ..Default::default() };
    let done = super::session_keys::write_key(svc, vouch.client_id.clone(), None, session, &request, || ()).await?;
    Ok((done, request.label))
}

#[cfg(test)]
#[path = "join_vouch_tests.rs"]
mod tests;
