//! The app's half of step-up (ov-856, slice 4): ask the runner for a nonce,
//! build the exact request an admin action will send, hand the app the
//! statement to sign with its device key, and send the request with the
//! signature. The key and the face are the app's; every byte that is signed
//! is spelled here, once, for the Mac, the iPhone and Android.
//!
//! - **Two calls, one action.** [`Session::step_up_begin`] fetches a nonce,
//!   builds the request and answers the statement. [`Session::step_up_finish`]
//!   sends that same request with the signature. The runner decodes the
//!   request it executes from the signed `action_bytes`, so what is built at
//!   `begin` is what runs.
//! - **One prompt is one action.** A nonce is spent by its signature, and a
//!   prepared action is taken by `finish`: a second `finish` on a token is
//!   refused, and at most [`KEPT`] actions wait at once.
//! - **The pin is the app's.** `host_pin` is the app's own pinned fingerprint
//!   of the runner's host key (never something this session heard from the
//!   runner), and `client_id` is this device's own: both go into the
//!   statement, which is why the runner can tell a relayed signature.

use farcooler_protocol::v1::{StepUp, request};
use prost::Message;
use sha2::{Digest, Sha256};

use super::*;

/// How many prepared actions wait for a signature; the oldest is dropped.
pub(super) const KEPT: usize = 4;

/// The algorithm a Secure Enclave or Keystore key signs with.
pub const ALG: &str = "p256-sha256";

/// An admin action built and waiting for its signature.
pub(super) struct Prepared {
    pub(super) token: String,
    pub(super) request: farcooler_protocol::v1::Request,
    pub(super) action_bytes: Vec<u8>,
    pub(super) nonce: Vec<u8>,
    pub(super) host_pin: String,
}

/// The request for `method` with `args`, or the refusal for a method that
/// takes no step-up from an app. The arguments are the ones the plain call
/// takes, camelCase, so an app changes only which function it calls.
pub(super) fn build(method: &str, args: &serde_json::Value) -> Result<farcooler_protocol::v1::Request, SessionError> {
    let text = |key: &str| args.get(key).and_then(|v| v.as_str()).map(str::trim).unwrap_or_default().to_string();
    let flag = |key: &str| args.get(key).and_then(|v| v.as_bool()).unwrap_or(false);
    let need = |key: &str| match text(key) {
        value if value.is_empty() => Err(SessionError::Protocol(format!("{method} needs a {key}"))),
        value => Ok(value),
    };
    let mut target = None;
    let payload = match method {
        "ceremony.authority" => request::Payload::CeremonyAuthority(farcooler_protocol::v1::CeremonyAuthorityRequest { offer: need("offer")? }),
        "client.revoke" => request::Payload::ClientRevoke(farcooler_protocol::v1::ClientRevoke {
            client_id: need("clientId")?,
            with_added: flag("withAdded"),
        }),
        "client.enroll" => enroll_payload(
            &need("publicKey")?,
            &text("label"),
            &need("clientId")?,
            &need("scope")?,
            flag("shellAccess"),
            flag("forTeammate"),
            teammate_bind(args),
            &text("model"),
        )?,
        // A browser's own session key (ov-1899), signed by its passkey with
        // the person verified (ov-1948): the runner takes it no other way.
        "client.enroll_session" => request::Payload::ClientEnrollSession(farcooler_protocol::v1::ClientEnrollSession {
            public_key: need("publicKey")?,
            label: text("label"),
            replaces: text("replaces"),
        }),
        "member.set_access" => request::Payload::MemberSetAccess(farcooler_protocol::v1::MemberSetAccess {
            handle: need("handle")?,
            access: need("access")?,
        }),
        "client.set_cap" => request::Payload::ClientSetCap(farcooler_protocol::v1::ClientSetCap {
            client_id: need("clientId")?,
            // Empty lifts the limit.
            cap: text("cap"),
        }),
        "client.approve_step_up" => {
            request::Payload::ClientApproveStepUp(farcooler_protocol::v1::ClientApproveStepUp { client_id: need("clientId")?, code: need("code")? })
        }
        "member.set_role" => {
            request::Payload::MemberSetRole(farcooler_protocol::v1::MemberSetRole { handle: need("handle")?, role: need("role")? })
        }
        // The owner's answer, signed so it says they were there (ov-974): an
        // answer only, built as the plain one is (`ffi::task_note_of`).
        "task.note" => {
            let task = need("task")?.parse::<uuid::Uuid>().map_err(|_| SessionError::Protocol("task.note needs a task".into()))?;
            if text("kind") != "answer" {
                return Err(SessionError::Protocol("a signed task.note is an answer, and only an answer".into()));
            }
            need("body")?;
            let body = args.get("body").and_then(|v| v.as_str()).unwrap_or_default();
            target = Some(task);
            request::Payload::TaskNoteAppend(crate::session::task_note_append(task, farcooler_protocol::v1::TaskNoteKind::Answer, body))
        }
        other => return Err(SessionError::Protocol(format!("{other} takes no step-up from an app"))),
    };
    let mut built = farcooler_transport::request(method);
    if let Some(task) = target {
        built.target_resource_id = Some(bytes::Bytes::copy_from_slice(task.as_bytes()));
    }
    built.required_capabilities = vec![farcooler_protocol::capability::STEP_UP.to_string()];
    if matches!(method, "member.set_access" | "client.set_cap") || args.get("teammate").is_some() {
        built.required_capabilities.push(farcooler_protocol::capability::PERSON_ACCESS.to_string());
    }
    if method == "client.enroll_session" {
        built.required_capabilities.push(farcooler_protocol::capability::SESSION_KEYS.to_string());
    }
    built.payload = Some(payload);
    Ok(built)
}

/// `args.teammate`, when Add Teammate names a person and an access: the
/// runner binds the new device to them in the same write, so the signature
/// covers the person, the access and the device together.
fn teammate_bind(args: &serde_json::Value) -> Option<farcooler_protocol::v1::TeammateBind> {
    let t = args.get("teammate")?;
    let text = |key: &str| t.get(key).and_then(|v| v.as_str()).map(str::trim).unwrap_or_default().to_string();
    Some(farcooler_protocol::v1::TeammateBind {
        handle: text("handle"),
        name: text("name"),
        account: text("account"),
        email: text("email"),
        access: text("access"),
    })
}

/// The request as it is signed: `request_id` and `step_up` cleared.
pub(super) fn action_bytes(built: &farcooler_protocol::v1::Request) -> Vec<u8> {
    farcooler_protocol::v1::Request { request_id: Default::default(), step_up: None, ..built.clone() }.encode_to_vec()
}

/// What the key signs for `action_bytes`, as the runner rebuilds it.
pub(super) fn statement(host_pin: &str, client_id: &str, action_bytes: &[u8], nonce: &[u8]) -> Vec<u8> {
    let digest: [u8; 32] = Sha256::digest(action_bytes).into();
    farcooler_protocol::step_up_statement(host_pin, client_id, &digest, nonce)
}

impl Session {
    /// Prepare `method` for a signature: the statement to sign, and a token
    /// to send it back with. Refused without a round trip on a runner that
    /// doesn't advertise `step_up`.
    pub async fn step_up_begin(
        &self,
        method: &str,
        args: &serde_json::Value,
        client_id: &str,
        host_pin: &str,
    ) -> Result<(String, Vec<u8>), SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::STEP_UP, "step_up")?;
        if client_id.is_empty() || host_pin.is_empty() {
            return Err(SessionError::Protocol("step_up needs this device's clientId and the runner's hostPin".into()));
        }
        let built = build(method, args)?;
        let nonce = match self.value("auth.challenge", None, None).await? {
            result::Value::AuthChallenge(c) => c.nonce.to_vec(),
            other => return Err(wrong("auth_challenge", &other)),
        };
        let bytes = action_bytes(&built);
        let to_sign = statement(host_pin, client_id, &bytes, &nonce);
        let token = uuid::Uuid::now_v7().to_string();
        let mut kept = self.step_ups.lock().unwrap();
        while kept.len() >= KEPT {
            kept.remove(0);
        }
        kept.push(Prepared { token: token.clone(), request: built, action_bytes: bytes, nonce, host_pin: host_pin.to_string() });
        Ok((token, to_sign))
    }

    /// Send the action `token` prepared, with `signature` (the DER ECDSA
    /// signature of the statement `step_up_begin` answered). The token is
    /// spent whatever the runner says: a nonce is good for one assertion.
    pub async fn step_up_finish(&self, token: &str, signature: Vec<u8>) -> Result<result::Value, SessionError> {
        self.step_up_send(token, StepUp { alg: ALG.to_string(), signature: signature.into(), ..Default::default() }).await
    }

    /// [`Session::step_up_finish`] for a browser, which signs with its passkey:
    /// `alg` is the runner's name for the check, and the assertion's three
    /// parts go as the browser gave them, over the SHA-256 of the statement.
    pub async fn step_up_finish_assertion(
        &self,
        token: &str,
        alg: &str,
        signature: Vec<u8>,
        authenticator_data: Vec<u8>,
        client_data_json: Vec<u8>,
    ) -> Result<result::Value, SessionError> {
        self.step_up_send(token, StepUp {
            alg: alg.to_string(),
            signature: signature.into(),
            authenticator_data: authenticator_data.into(),
            client_data_json: client_data_json.into(),
            ..Default::default()
        })
        .await
    }

    /// Send what `token` prepared, under `signed`'s algorithm and signature.
    async fn step_up_send(&self, token: &str, signed: StepUp) -> Result<result::Value, SessionError> {
        let prepared = {
            let mut kept = self.step_ups.lock().unwrap();
            let at = kept.iter().position(|p| p.token == token);
            at.map(|i| kept.remove(i))
        };
        let Some(Prepared { mut request, action_bytes, nonce, host_pin, .. }) = prepared else {
            return Err(SessionError::Protocol("that step-up was already used or has expired".into()));
        };
        let method = request.method.clone();
        request.step_up = Some(StepUp { action_bytes: action_bytes.into(), nonce: nonce.into(), host_pin, ..signed });
        let answer = self.client.send(request, crate::deadlines::for_method(&method))?;
        Pending { answer, method }.value().await
    }

    /// An admin action without a signature, in the one spelling a signed one
    /// uses: what a device with no trusted key sends while the transition
    /// lasts, and what a runner that wants a signature refuses.
    pub async fn admin_plain(&self, method: &str, args: &serde_json::Value) -> Result<result::Value, SessionError> {
        let built = build(method, args)?;
        self.value(method, None, built.payload).await
    }

    /// Propose this device's own step-up key (`client.set_step_up_key`):
    /// `public_key` is the 65-byte uncompressed P-256 point. Answers the key's
    /// state (`proposed`) and the six digits the device shows and an approver
    /// checks. A proposal signs nothing until a person approves it.
    pub async fn step_up_propose(&self, public_key: Vec<u8>) -> Result<farcooler_protocol::v1::StepUpKeyState, SessionError> {
        self.step_up_propose_as(public_key, "").await
    }

    /// `step_up_propose`, naming the id the key is for: empty is this
    /// device's own; `local:app` is the Mac app's key on its own runner's
    /// socket (ov-974), which the runner takes only from the app itself and
    /// trusts at once.
    pub async fn step_up_propose_as(&self, public_key: Vec<u8>, client_id: &str) -> Result<farcooler_protocol::v1::StepUpKeyState, SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::STEP_UP, "client.set_step_up_key")?;
        let required = vec![farcooler_protocol::capability::STEP_UP.to_string()];
        let payload = request::Payload::ClientSetStepUpKey(farcooler_protocol::v1::ClientSetStepUpKey {
            client_id: client_id.to_string(),
            key: Some(farcooler_protocol::v1::StepUpKey { alg: ALG.to_string(), public_key: public_key.into() }),
        });
        match self.value_requiring("client.set_step_up_key", None, Some(payload), required).await? {
            result::Value::StepUpKeyState(s) => Ok(s),
            other => Err(wrong("step_up_key_state", &other)),
        }
    }
}

/// A signed action's answer as an app reads it, in the shape the plain call
/// answers: the device list, an enrollment, the people, or a key's state.
pub(crate) fn value_json(value: &result::Value) -> Result<serde_json::Value, SessionError> {
    Ok(match value {
        result::Value::CeremonyAuthority(a) => json!({ "runner_key": a.runner_key, "device": a.device, "signature": a.signature }),
        result::Value::ClientList(l) => enrolled_json(&l.items),
        result::Value::ClientEnroll(r) => enroll_json(r),
        result::Value::MemberList(l) => crate::members_json::members_json(l),
        result::Value::StepUpKeyState(s) => key_state_json(s),
        result::Value::TaskNote(n) => crate::tasks_json::note_json(n),
        other => return Err(wrong("step_up_answer", other)),
    })
}

/// A key's state: `{clientId, state, code}`.
pub(crate) fn key_state_json(s: &farcooler_protocol::v1::StepUpKeyState) -> serde_json::Value {
    json!({ "clientId": s.client_id, "state": s.state, "code": s.code })
}
