//! A browser's session keys (ov-1899): `client.enroll_session` and
//! `client.revoke_session`.
//!
//! A browser logs in with its passkey, at one touch. On that connection it
//! enrolls a key it made itself, and for seven days its logins use that key,
//! with no touch. `fence::session_key` has the line's shape.
//!
//! ## What the runner holds to
//!
//! - **Only the person enrolls one** (ov-1948, the ov-1927 review's S-1). The
//!   request must carry the passkey's own signature over it, made with the
//!   person verified (`step_up::SIGNED_BY_LINE`): the login's touch, which
//!   verifies nobody, is not enough, and neither is page script that has a
//!   logged-in connection. A login that did verify them stands for the one key
//!   it names, and no other (ov-2148).
//! - **Only a touch's connection enrolls one.** The connection must have logged in on the
//!   passkey's own line. One a session key logged in carries that key's name
//!   from the forced command (`Session::by_session_key`) and is refused, so a
//!   session key can't enroll another, renew itself or outlive its seven days,
//!   but for a phone's, which can show its hardware holds it (`keep`, ov-2167).
//!   `client.enroll` already asks any browser for its passkey's signature over
//!   the request (`step_up`, ov-1490), whichever key logged it in.
//! - **The request names only a key.** The device is the connection's, the
//!   scope is the passkey line's, and the expiry is this runner's clock plus
//!   `SESSION_KEY_LIFE_SECS`.
//! - **It ends with its passkey.** It shares the device's client id, so
//!   `client.revoke` takes it in the same write, and a demotion lowers it.
//!
//! - **They Match may enroll the first** (ov-2036): `farcooler join` brings
//!   the passkey's signature from that touch over the runner's own socket, for
//!   the browser it is letting in (`join_vouch`).
//!
//! - **Unused, it ends sooner** (ov-2144). A login with one nobody used for
//!   `SESSION_KEY_IDLE_SECS` is refused and its line removed
//!   (`Session::logged_in_with`), and a browser that signs out revokes its own.
//!
//! - **Its notice key goes with it** (ov-1926): `notify_key`, kept by this
//!   key's fingerprint (`notice_keys`) and sealed to only while this
//!   line lives.
//!
//! **What this doesn't stop.** Script running in the page can still put a key
//! of its own choosing behind a prompt the person answers, as a page can ask
//! the passkey for anything. Each new key is pushed to the owner's phones
//! (`push::key_notice`, sent from `rpc`), so it isn't silent either.

use std::sync::Arc;

use farcooler_core::{DomainError, Result};
use farcooler_fence::{self as fence, Entry};
use farcooler_protocol::capability::{self, SESSION_KEYS};
use farcooler_protocol::v1::{BrowserSessionKey, ClientEnrollSession, ClientEnrollSessionResult, ClientList, ClientRevokeSession, EnrolledClient, Scope};
use farcooler_transport::Peer;

use super::{Refusal, attributed, blocking, listing, now_millis, read, read_back, refused, sorted};
use crate::person_access::{Authority, may_manage};
use crate::service::Service;
use crate::sessions::Session;
use crate::step_up::Stepped;

/// The most session keys one device keeps here. A passkey synced between
/// browsers is one device with a key in each; past this, the one nearest its
/// end makes room. A phone's kept keys (`keep::HELD`) are counted apart, and
/// never make room.
pub const KEPT: usize = 16;

/// The word a session key's line and preamble name it by.
pub(super) fn word(fingerprint: &str) -> &str {
    fingerprint.strip_prefix("SHA256:").unwrap_or(fingerprint)
}

pub(super) fn on_the_wire(key: &fence::SessionKey, label: &str) -> BrowserSessionKey {
    BrowserSessionKey {
        fingerprint: key.fingerprint.clone(),
        expires_at: key.expires_at * 1000,
        label: label.to_string(),
        created_at: key.since() * 1000,
        last_used_at: 0,
        held_by: key.held.map_or(String::new(), |h| h.platform.word().to_string()),
        phone: key.held.map_or(String::new(), |h| h.phone_word()),
    }
}

fn has_passkey(entries: &[Entry], client_id: &str) -> bool {
    entries.iter().any(|e| e.client_id == client_id && fence::passkey_point(e).is_some())
}

/// `entries` without the session keys of a device whose passkey has no line.
pub(super) fn without_orphans(entries: Vec<Entry>) -> Vec<Entry> {
    let kept: Vec<bool> = entries.iter().map(|e| !fence::is_session_key_line(e) || has_passkey(&entries, &e.client_id)).collect();
    entries.into_iter().zip(kept).filter_map(|(entry, keep)| keep.then_some(entry)).collect()
}

/// The fence as `client.list` tells it: each line a row, and each session key
/// under its passkey's. An expired one is left out. One that stands for no
/// passkey here, or that somebody edited, admits nobody and is a row of its
/// own, so a person can still see it and remove the device. `row` makes a
/// line's row: the wire's shape is the caller's to name, not this module's.
pub(super) fn listed(entries: &[Entry], now_secs: i64, row: impl Fn(&Entry) -> EnrolledClient) -> Vec<EnrolledClient> {
    let mut rows: Vec<EnrolledClient> = Vec::new();
    let mut keys: Vec<(&Entry, fence::SessionKey)> = Vec::new();
    for entry in entries {
        match fence::session_key(entry) {
            Some(key) if key.expired(now_secs) => {}
            Some(key) if has_passkey(entries, &entry.client_id) => keys.push((entry, key)),
            _ => rows.push(row(entry)),
        }
    }
    for (entry, key) in keys {
        if let Some(row) = rows.iter_mut().find(|row| row.passkey && row.client_id == entry.client_id) {
            row.session_keys.push(on_the_wire(&key, &entry.label));
        }
    }
    rows
}

/// `client.enroll_session`.
/// `stepped` is the request's admission (`step_up::admit`): it must be the
/// passkey's signature, on this device's line, over this method.
pub async fn enroll_session_key(
    svc: &Service,
    peer: &Peer,
    session: &Arc<Session>,
    stepped: Option<&Stepped>,
    request: &ClientEnrollSession,
) -> Result<ClientEnrollSessionResult> {
    let signed = stepped.is_some_and(|s| s.browser && s.method == "client.enroll_session" && Some(s.device.as_str()) == peer.client_id.as_deref());
    if !signed {
        tracing::warn!(client = ?peer.client_id, "refused: a session key without its passkey's signature");
        return Err(DomainError::Conflict { what: "step_up_needed" });
    }
    enroll_held(svc, peer, session, request, || ()).await
}

/// [`enroll_session_key`], running `held` just before it takes the fence
/// lock: where a test parks it while a revoke runs.
async fn enroll_held(
    svc: &Service,
    peer: &Peer,
    session: &Arc<Session>,
    request: &ClientEnrollSession,
    held: impl FnOnce() + Send + 'static,
) -> Result<ClientEnrollSessionResult> {
    // A local caller has no passkey's line to stand beside.
    let Some(device) = peer.client_id.clone() else {
        return Err(DomainError::InvalidArgument { what: "client_id" });
    };
    if session.by_session_key() {
        tracing::warn!(client = %device, "refused: a session key enrolling another");
        return Err(DomainError::Conflict { what: "passkey_needed" });
    }
    write_key(svc, device.clone(), Some(device), session, request, held).await
}

/// Write `device`'s session key line, for `caller` (`None` is the runner's own
/// socket), whose right to ask was settled above.
pub(super) async fn write_key(
    svc: &Service,
    device: String,
    caller: Option<String>,
    session: &Arc<Session>,
    request: &ClientEnrollSession,
    held: impl FnOnce() + Send + 'static,
) -> Result<ClientEnrollSessionResult> {
    // On an sshd that can't read the line's expiry the key would never log in.
    if !capability::offered(SESSION_KEYS) {
        return Err(DomainError::InvalidArgument { what: "public_key algorithm" });
    }
    let now = now_millis() / 1000;
    let expires_at = now + fence::SESSION_KEY_LIFE_SECS;
    // Rendered once before the file is opened, so a key that could never have
    // a line is refused without touching it.
    fence::render_session_key(&request.public_key, &request.label, &device, Scope::Read, expires_at).map_err(refused)?;
    if !request.notify_key.is_empty() && super::notice_keys::point_of(&request.notify_key).is_none() {
        return Err(DomainError::InvalidArgument { what: "notify_key" });
    }
    let authority = Authority::read(&svc.store, caller.as_deref())?;
    let notify_key = request.notify_key.clone();
    let (store, session, request) = (svc.store.clone(), session.clone(), request.clone());
    let path = svc.authorized_keys().to_path_buf();
    let client = device.clone();
    let (key, replaced) = blocking(move || {
        held();
        fence::update(&path, fence::AUTHORIZED_KEYS, fence::Placement::Last, |entries| {
            // The device is still welcome, and still who it was, where the
            // write is (ov-826, ov-856), as in `enroll_held` above.
            if session.revoked_since_open() || session.is_closed() {
                return Err(Refusal(DomainError::AuthRequired));
            }
            authority.recheck(&store, caller.as_deref()).map_err(Refusal)?;
            let entries = attributed(entries);
            let Some(passkey) = entries.iter().find(|e| e.client_id == device && fence::passkey_point(e).is_some()) else {
                tracing::warn!(client = %device, "refused: a session key for a device with no passkey here");
                return Err(Refusal(DomainError::Conflict { what: "passkey_needed" }));
            };
            let line = fence::render_session_key(&request.public_key, &request.label, &device, passkey.scope, expires_at).map_err(|r| Refusal(refused(r)))?;
            let mine = read_back(&line).ok_or(Refusal(DomainError::OperationFailed))?;
            let key = fence::session_key(&mine).ok_or(Refusal(DomainError::OperationFailed))?;
            // One key, one line: sshd takes the first that matches. The same
            // key asked for again (an answer lost on the way back) is written
            // afresh; on any other line, it isn't this browser's to have.
            let own = |e: &Entry| e.client_id == device && fence::is_session_key_line(e);
            if entries.iter().any(|e| e.fingerprint == mine.fingerprint && !own(e)) {
                return Err(Refusal(DomainError::Conflict { what: "device_taken" }));
            }
            let replaced: Vec<String> = entries
                .iter()
                .filter(|e| own(e) && !request.replaces.is_empty() && e.fingerprint == request.replaces && e.fingerprint != mine.fingerprint)
                .map(|e| e.fingerprint.clone())
                .collect();
            let mut kept: Vec<Entry> = entries
                .iter()
                .filter(|e| fence::session_key(e).is_none_or(|k| !k.expired(now)))
                .filter(|e| !(own(e) && (e.fingerprint == mine.fingerprint || replaced.contains(&e.fingerprint))))
                .cloned()
                .collect();
            // Room for this one: the nearest its end goes first, an edited
            // line, which admits nobody, before any.
            let ends = |e: &Entry| fence::session_key(e).map_or(i64::MIN, |k| k.expires_at);
            let ending = |e: &Entry| own(e) && fence::session_key(e).is_none_or(|k| k.held.is_none());
            while kept.iter().filter(|e| ending(e)).count() >= KEPT {
                let Some(at) = (0..kept.len()).filter(|at| ending(&kept[*at])).min_by_key(|at| ends(&kept[*at])) else { break };
                kept.remove(at);
            }
            let (mut ours, foreign) = sorted(&kept);
            ours.push(line);
            Ok((fence::Change::Write { entries: ours, foreign }, (on_the_wire(&key, &mine.label), replaced)))
        })
    })
    .await?;
    for old in &replaced {
        svc.sessions().close_session_key(&client, word(old));
    }
    if !notify_key.is_empty() {
        // The key is enrolled either way: without its notice key this browser
        // hears the generic line, as before.
        if let Err(e) = super::notice_keys::remember(svc.root_dir(), &svc.store, svc.authorized_keys(), &key.fingerprint, &notify_key) {
            tracing::warn!(client = %client, error = %e, "couldn't keep a browser's notice key");
        }
    }
    tracing::info!(client = %client, key = %key.fingerprint, expires_at = key.expires_at, "enrolled a browser's session key");
    Ok(ClientEnrollSessionResult { key: Some(key) })
}

/// `client.revoke_session`: one session key's line, then the connections it
/// logged in and its device's passkey did (`Sessions::close_revoked_key`). No signature is asked: it takes a convenience away and no
/// access, since the browser still has its passkey.
pub async fn revoke_session_key(svc: &Service, peer: &Peer, session: &Session, request: &ClientRevokeSession) -> Result<ClientList> {
    let device = request.client_id.clone();
    if device.is_empty() || request.fingerprint.is_empty() {
        return Err(DomainError::InvalidArgument { what: "client_id" });
    }
    let own = peer.client_id.as_deref() == Some(device.as_str());
    if !own && matches!(peer.scope, Scope::Read | Scope::Unspecified) {
        return Err(DomainError::ScopeDenied { needed: "control" });
    }
    let (caller, fingerprint) = (peer.client_id.clone(), request.fingerprint.clone());
    let authority = Authority::read(&svc.store, caller.as_deref())?;
    let (store, path, request) = (svc.store.clone(), svc.authorized_keys().to_path_buf(), request.clone());
    let remaining = blocking(move || {
        fence::update(&path, fence::AUTHORIZED_KEYS, fence::Placement::Last, |entries| {
            authority.recheck(&store, caller.as_deref()).map_err(Refusal)?;
            if !own && !may_manage(&store, &authority.person, &request.client_id).map_err(Refusal)? {
                return Err(Refusal(DomainError::NotYours { what: "not_yours" }));
            }
            let gone = |e: &Entry| e.client_id == request.client_id && e.fingerprint == request.fingerprint && fence::is_session_key_line(e);
            if !entries.iter().any(gone) {
                return Err(Refusal(DomainError::NotFound));
            }
            let remaining: Vec<Entry> = entries.iter().filter(|e| !gone(e)).cloned().collect();
            let (ours, foreign) = sorted(&remaining);
            Ok((fence::Change::Write { entries: ours, foreign }, ()))
        })?;
        Ok(listing(&read(&path)?))
    })
    .await?;
    let closed = svc.sessions().close_revoked_key(&device, word(&fingerprint), session);
    tracing::info!(client = %device, closed, "revoked a browser's session key and closed its connections");
    Ok(super::added::with_added_by(svc, remaining))
}

/// Take `client_id`'s session key `fingerprint` off this runner, if it is
/// still idle under the lock: one enrolled again or used meanwhile stays.
/// Blocks, so it is called on the blocking pool.
pub(crate) fn remove_idle_key(keys: &std::path::Path, root: &std::path::Path, client_id: &str, fingerprint: &str) {
    let removed = fence::update(keys, fence::AUTHORIZED_KEYS, fence::Placement::Last, |entries| {
        let used = crate::client_last_used::key_used_secs(root, client_id, word(fingerprint));
        let idle = |e: &Entry| e.client_id == client_id && e.fingerprint == fingerprint && fence::session_key(e).is_some_and(|k| k.idle(used, now_millis() / 1000));
        let remaining: Vec<Entry> = entries.iter().filter(|e| !idle(e)).cloned().collect();
        if remaining.len() == entries.len() {
            return Err(Refusal(DomainError::NotFound));
        }
        let (ours, foreign) = sorted(&remaining);
        Ok((fence::Change::Write { entries: ours, foreign }, ()))
    });
    if let Err(Refusal(error)) = removed {
        tracing::warn!(client = client_id, %error, "an idle session key's line stays; its logins are still refused");
    }
}

#[cfg(test)]
#[path = "session_keys_tests.rs"]
pub(crate) mod tests;
