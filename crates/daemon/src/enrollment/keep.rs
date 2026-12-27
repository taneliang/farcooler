//! `client.keep_session` (ov-2167): a phone's session key, kept until it is
//! revoked. `reports/ov-2167/design.md` has the reasons.
//!
//! - **It adds no key.** The line was enrolled by the passkey's signature
//!   (`session_keys`), and must be there, live and unedited, when this is
//!   decided. Only its end goes. One that went unused too long has ended
//!   (ov-2144), though its line is there until its next login.
//! - **The proof is of that line's own key** (`attest`), so a caller can keep
//!   only a key whose phone made the proof. A browser has none to bring.
//! - **Its own device's, and its own.** A connection a session key logged in
//!   may keep that key alone.
//! - **The proof is read before the fence's lock**, since it may wait on
//!   Google. What it was read against is looked at again under the lock, so a
//!   revoke in the meantime wins.
//! - **Which phone is in the proof**, never the caller's word: it takes away
//!   that phone's older kept keys, which a reinstall leaves behind.

use std::path::Path;
use std::sync::Arc;

use farcooler_core::{DomainError, Result};
use farcooler_fence::{self as fence, Entry, Held, Platform};
use farcooler_protocol::v1::{BrowserSessionKey, ClientKeepSession};
use farcooler_transport::Peer;

use super::session_keys::{on_the_wire, word};
use super::{Refusal, attributed, blocking, now_millis, read, read_back, refused, sorted};
use crate::attest;
use crate::person_access::Authority;
use crate::service::Service;
use crate::sessions::Session;

/// The most kept keys one device has here. Past it a key keeps its end.
pub const HELD: usize = 16;

/// How many proofs the runner reads at once.
static READING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

/// `client.keep_session`.
pub async fn keep_session_key(svc: &Service, peer: &Peer, session: &Arc<Session>, request: &ClientKeepSession) -> Result<BrowserSessionKey> {
    let platform = [Platform::Ios, Platform::Android].into_iter().find(|p| p.word() == request.platform).ok_or(DomainError::InvalidArgument { what: "platform" })?;
    keep_proven(svc, peer, session, request, platform, async |point: Vec<u8>| {
        let parts: Vec<Vec<u8>> = request.proof.iter().map(|p| p.to_vec()).collect();
        let proof = attest::Proof { platform, parts: &parts, phone: &request.phone };
        let _turn = READING.acquire().await;
        attest::check(&proof, &point, fence::app_host(), now_millis() / 1000).await
    })
    .await
}

/// [`keep_session_key`], with what reads the proof: a test has no phone.
pub(crate) async fn keep_proven(
    svc: &Service,
    peer: &Peer,
    session: &Arc<Session>,
    request: &ClientKeepSession,
    platform: Platform,
    prove: impl AsyncFnOnce(Vec<u8>) -> std::result::Result<[u8; 16], attest::Unproven>,
) -> Result<BrowserSessionKey> {
    let Some(device) = peer.client_id.clone() else {
        return Err(DomainError::InvalidArgument { what: "client_id" });
    };
    let fingerprint = request.fingerprint.clone();
    if session.session_key().is_some_and(|own| own != word(&fingerprint)) {
        tracing::warn!(client = %device, "refused: a session key keeping another");
        return Err(DomainError::Conflict { what: "passkey_needed" });
    }
    let authority = Authority::read(&svc.store, Some(&device))?;
    let (path, root) = (svc.authorized_keys().to_path_buf(), svc.root_dir().to_path_buf());
    let point = {
        let (path, root, device, fingerprint) = (path.clone(), root.clone(), device.clone(), fingerprint.clone());
        blocking(move || {
            let entries = read(&path)?;
            let (entry, key) = live(&entries, &root, &device, &fingerprint).ok_or(Refusal(DomainError::NotFound))?;
            // Asked again, as when an answer is lost: it is kept already.
            if key.held.is_some() {
                return Ok(Err(on_the_wire(&key, &entry.label)));
            }
            fence::session_key_point(entry).map(Ok).ok_or(Refusal(DomainError::NotFound))
        })
        .await?
    };
    let point = match point {
        Ok(point) => point,
        Err(kept) => return Ok(kept),
    };
    let phone = prove(point).await.map_err(|why| {
        tracing::warn!(client = %device, why = why.0, "refused: a session key's phone wasn't proven");
        DomainError::Conflict { what: "phone_unproven" }
    })?;

    let (store, session) = (svc.store.clone(), session.clone());
    let client = device.clone();
    let (key, replaced) = blocking(move || {
        fence::update(&path, fence::AUTHORIZED_KEYS, fence::Placement::Last, |entries| {
            if session.revoked_since_open() || session.is_closed() {
                return Err(Refusal(DomainError::AuthRequired));
            }
            authority.recheck(&store, Some(&device)).map_err(Refusal)?;
            let entries = attributed(entries);
            let (entry, _) = live(&entries, &root, &device, &fingerprint).ok_or(Refusal(DomainError::NotFound))?;
            let passkey = entries.iter().find(|e| e.client_id == device && fence::passkey_point(e).is_some()).ok_or(Refusal(DomainError::NotFound))?;
            let held = Held { platform, since: now_millis() / 1000, phone };
            let scope = crate::access_migration::lower(entry.scope, passkey.scope);
            let line = fence::hold_session_key(entry, scope, held).map_err(|r| Refusal(refused(r)))?;
            let mine = read_back(&line).ok_or(Refusal(DomainError::OperationFailed))?;
            let key = fence::session_key(&mine).ok_or(Refusal(DomainError::OperationFailed))?;

            let others = |e: &Entry| fence::session_key(e).filter(|_| e.client_id == device && e.fingerprint != fingerprint).and_then(|k| k.held);
            let replaced: Vec<String> = entries.iter().filter(|e| others(e).is_some_and(|h| h.phone == phone)).map(|e| e.fingerprint.clone()).collect();
            let gone = |e: &Entry| e.client_id == device && fence::is_session_key_line(e) && (e.fingerprint == fingerprint || replaced.contains(&e.fingerprint));
            let left: Vec<Entry> = entries.iter().filter(|e| !gone(e)).cloned().collect();
            if left.iter().filter(|e| others(e).is_some()).count() >= HELD {
                return Err(Refusal(DomainError::Conflict { what: "too_many_phones" }));
            }
            let (mut ours, foreign) = sorted(&left);
            ours.push(line);
            Ok((fence::Change::Write { entries: ours, foreign }, (on_the_wire(&key, &mine.label), replaced)))
        })
    })
    .await?;
    for old in &replaced {
        svc.sessions().close_session_key(&client, word(old));
    }
    tracing::info!(client = %client, key = %key.fingerprint, held_by = %key.held_by, replaced = replaced.len(), "a phone's session key lasts until it is revoked");
    Ok(key)
}

/// `device`'s session key `fingerprint`, live beside its passkey, and not gone idle.
fn live<'a>(entries: &'a [Entry], root: &Path, device: &str, fingerprint: &str) -> Option<(&'a Entry, fence::SessionKey)> {
    let now = now_millis() / 1000;
    let key = fence::live_session_key(entries, device, word(fingerprint), now)?;
    if key.idle(crate::client_last_used::key_used_secs(root, device, word(fingerprint)), now) {
        return None;
    }
    let entry = entries.iter().find(|e| e.client_id == device && e.fingerprint == fingerprint && fence::is_session_key_line(e))?;
    Some((entry, key))
}

#[cfg(test)]
#[path = "keep_tests.rs"]
mod tests;
