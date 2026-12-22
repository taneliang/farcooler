//! The three calls step-up adds (ov-856, slice 3): `auth.challenge`,
//! `client.set_step_up_key` and `client.approve_step_up`. The checks of a
//! signature are `step_up`'s; this is who may put a key on a device, and who
//! may trust it (B3).
//!
//! - **A key is a proposal until a person says otherwise.** A device may
//!   propose its own, never a browser (decision 2), and a proposal signs
//!   nothing. The runner's own socket, outside a pane, proposes one for any
//!   device: no more, since the process walk is all it knows of its caller
//!   (ov-980). An enroll stepped up by a trusted key writes the new device's
//!   trusted (`person_access::enroll`).
//! - **An approval names the key, and needs someone present** (ov-980). It
//!   carries the six digits the proposing device shows (`step_up::code_of`),
//!   so the person approves the key in their hand, not a label the proposer
//!   chose. It comes from the Mac app on the socket, with Touch ID or the
//!   login password over this approval, or from another trusted device of
//!   the same person, with its own step-up. Anything else on the socket, the
//!   CLI's `people approve` included, is refused `presence_needed`. A
//!   proposal older than ten minutes is refused.
//! - **Or the first-key code** (ov-988), on a runner with no Mac app: a
//!   device approving its own key, signed by that key, with the code the
//!   installer showed on another computer (`first_key`).
//! - **A vouch says the owner was there** (ov-974): an approval by the Mac
//!   app with Touch ID, or by a device of the owner's already vouched for,
//!   also vouches for the key ([`vouch_of`]).

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_transport::Peer;

use crate::people::person_of_device;
use crate::service::Service;
use crate::sessions::Session;
use crate::step_up::{self, Stepped};

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// `auth.challenge`: a nonce for this connection's next step-up.
pub fn challenge(session: &Session) -> Result<result::Value> {
    Ok(result::Value::AuthChallenge(pb::AuthChallenge { nonce: session.challenges().issue(now_ms())?.to_vec().into() }))
}

fn state(device: &str, key: &farcooler_store::step_up::StepUpKeyRow) -> result::Value {
    result::Value::StepUpKeyState(pb::StepUpKeyState {
        client_id: device.to_string(),
        state: if key.trusted { "trusted" } else { "proposed" }.to_string(),
        code: step_up::code_of(&key.alg, &key.public_key),
    })
}

/// Whether the device behind `peer` holds a Key A line that isn't an SSH key
/// of ours: a passkey, which is a browser's (decision 2).
pub(crate) fn is_browser(svc: &Service, device: &str) -> Result<bool> {
    let entries = farcooler_fence::read(svc.authorized_keys(), farcooler_fence::AUTHORIZED_KEYS).map_err(|_| DomainError::OperationFailed)?;
    Ok(entries.iter().any(|e| e.client_id == device && !e.shell_access && !farcooler_fence::holds_ed25519(e)))
}

/// `client.set_step_up_key`.
pub async fn set_key(svc: &Service, peer: &Peer, caller_pid: Option<i32>, p: pb::ClientSetStepUpKey) -> Result<result::Value> {
    let key = p.key.ok_or(DomainError::InvalidArgument { what: "step_up_key" })?;
    step_up::check_key(&key.alg, &key.public_key)?;
    let (device, trusted) = match peer.client_id.as_deref() {
        // The Mac app's own key (ov-974): only the app, by its code
        // signature, never the walk, and it may replace its own. Its code
        // makes only a Secure Enclave key that needs Touch ID or the login
        // password, so a replacement is as good as the first.
        None if p.client_id.trim() == step_up::LOCAL_APP => {
            if key.alg != step_up::ALG_DEVICE || !caller_pid.is_some_and(crate::caller_seat::is_own_app) {
                tracing::warn!("refused: the Mac app's step-up key from something that isn't the app");
                return Err(DomainError::NotYours { what: "not_yours" });
            }
            svc.store.replace_step_up_key(step_up::LOCAL_APP, &key.alg, &key.public_key, now_ms())?;
            let row = svc.store.step_up_key(step_up::LOCAL_APP)?.ok_or(DomainError::OperationFailed)?;
            tracing::info!("recorded the Mac app's step-up key");
            return Ok(state(step_up::LOCAL_APP, &row));
        }
        // The runner's own socket, outside a pane: a proposal, like any
        // other (ov-980). The walk is all the socket knows of its caller, and
        // `script` or `ssh localhost` gets past it, so a key is trusted only
        // by an approval with someone present.
        None => {
            crate::person_access::refuse_admin_from_pane(svc, caller_pid).await?;
            (p.client_id.trim().to_string(), false)
        }
        // A device proposes its own, and only its own.
        Some(own) => {
            if !p.client_id.trim().is_empty() && p.client_id.trim() != own {
                return Err(DomainError::NotYours { what: "not_yours" });
            }
            if key.alg == step_up::ALG_WEBAUTHN || is_browser(svc, own)? {
                tracing::warn!(device = own, "refused: a browser proposing a step-up key");
                return Err(DomainError::Conflict { what: "defensive_only" });
            }
            (own.to_string(), false)
        }
    };
    if device.is_empty() {
        return Err(DomainError::InvalidArgument { what: "device" });
    }
    svc.store.put_step_up_key(&device, &key.alg, &key.public_key, trusted, now_ms())?;
    let row = svc.store.step_up_key(&device)?.ok_or(DomainError::OperationFailed)?;
    tracing::info!(device = %device, trusted, "recorded a step-up key");
    Ok(state(&device, &row))
}

/// `client.approve_step_up`: trust `p.client_id`'s proposed key, given its code.
pub async fn approve(svc: &Service, peer: &Peer, caller_pid: Option<i32>, stepped: Option<&Stepped>, p: pb::ClientApproveStepUp) -> Result<result::Value> {
    let target = p.client_id.trim();
    let vouched = vouch_of(&svc.store, peer, caller_pid, stepped, &crate::caller_seat::is_own_app)?;
    match peer.client_id.as_deref() {
        // On the socket only the Mac app approves, with its own key's step-up
        // over this approval: Touch ID or the login password (ov-980). The
        // CLI's `people approve` passes the walk alone, and is refused.
        None => {
            crate::person_access::refuse_admin_from_pane(svc, caller_pid).await?;
            if vouched.is_none() {
                tracing::warn!(device = target, "refused: an approval on the socket with nobody present");
                return Err(DomainError::Conflict { what: "presence_needed" });
            }
        }
        // A device's own key, with the first-key code the installer showed
        // (ov-988): for an owner whose runner has no Mac app.
        Some(approver) if approver == target => {
            crate::first_key::trust(svc, target, stepped, &p.code).await?;
            let row = svc.store.step_up_key(target)?.ok_or(DomainError::OperationFailed)?;
            return Ok(state(target, &row));
        }
        Some(approver) => {
            // Another trusted device of the same person, stepped up for this.
            if !step_up::may_admin(&svc.store, peer, stepped, "client.approve_step_up")? || approver == target {
                return Err(DomainError::Conflict { what: "step_up_needed" });
            }
            let theirs = person_of_device(&svc.store, Some(approver))?;
            if theirs == crate::people::Person::Released || theirs != person_of_device(&svc.store, Some(target))? {
                tracing::warn!(approver, target, "refused: an approval for another person's key");
                return Err(DomainError::NotYours { what: "not_yours" });
            }
        }
    }
    let row = svc.store.step_up_key(target)?.ok_or(DomainError::NotFound)?;
    if step_up::code_of(&row.alg, &row.public_key) != p.code.trim() {
        return Err(DomainError::Conflict { what: "wrong_code" });
    }
    // The key whose code was checked, and no proposal swapped in since
    // (ov-988 review B1).
    svc.store.trust_step_up_key_if(target, &row.public_key, now_ms())?;
    if let Some(by) = vouched {
        svc.store.vouch_step_up_key(target, &by)?;
        tracing::info!(device = target, by = %by, "a step-up key was vouched for with its owner present");
    }
    let row = svc.store.step_up_key(target)?.ok_or(DomainError::OperationFailed)?;
    tracing::info!(device = target, "a step-up key was approved");
    Ok(state(target, &row))
}

/// Whether `device` is the owner's by the positive binding, and its key is
/// one the owner vouched for with presence: a key trusted from the socket on
/// the process walk alone never vouches for another, and nor does a device
/// nobody bound ("unknown, so the owner's").
pub(crate) fn owners_vouched_device(store: &farcooler_store::Store, device: &str) -> bool {
    let owners = crate::people::person_of_device(store, Some(device)).is_ok_and(|p| p == crate::people::Person::Owner);
    owners && store.is_confirmed_owner_device(device).unwrap_or(false) && store.step_up_vouched_by(device).ok().flatten().is_some()
}

/// Who vouches, with the owner present, for the key an approval trusts
/// (ov-974, B1).
///
/// - On the socket, the Mac app, by its code signature and its own key's
///   step-up over this approval, which asks for Touch ID or the login
///   password. Nothing else on the socket approves at all (ov-980).
/// - On a device's line, a device bound to the owner whose own key is
///   vouched for, stepped up for this approval.
///
/// Approving a key that is trusted already, with its code, vouches for it.
pub(crate) fn vouch_of(
    store: &farcooler_store::Store, peer: &Peer, caller_pid: Option<i32>, stepped: Option<&Stepped>, is_app: &dyn Fn(i32) -> bool,
) -> Result<Option<String>> {
    let Some(stepped) = stepped.filter(|s| s.method == "client.approve_step_up" && !s.browser) else { return Ok(None) };
    Ok(match peer.client_id.as_deref() {
        None => (stepped.device == step_up::LOCAL_APP && caller_pid.is_some_and(is_app)).then(|| step_up::LOCAL_APP.to_string()),
        Some(approver) => {
            (stepped.device == approver && owners_vouched_device(store, approver)).then(|| approver.to_string())
        }
    })
}

/// The three calls, and phone approval's five (ov-858), as the dispatcher runs them.
pub async fn dispatch(svc: &Service, peer: &Peer, caller_pid: Option<i32>, session: &Session, stepped: Option<&Stepped>, req: pb::Request) -> Result<result::Value> {
    if req.method.starts_with("approval.") {
        return crate::approvals::dispatch(svc, peer, req).await;
    }
    match req.method.as_str() {
        "auth.challenge" => challenge(session),
        "client.set_step_up_key" => {
            let p = payload(|p| if let request::Payload::ClientSetStepUpKey(p) = p { Some(p) } else { None }, req)?;
            set_key(svc, peer, caller_pid, p).await
        }
        _ => {
            let p = payload(|p| if let request::Payload::ClientApproveStepUp(p) = p { Some(p) } else { None }, req)?;
            approve(svc, peer, caller_pid, stepped, p).await
        }
    }
}

/// The payload of `req` as `p`, or the refusal for one that isn't.
pub fn payload<T>(extract: impl FnOnce(request::Payload) -> Option<T>, req: pb::Request) -> Result<T> {
    req.payload.and_then(extract).ok_or(DomainError::InvalidArgument { what: "payload" })
}
