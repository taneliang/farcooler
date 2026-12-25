//! `client.enroll_session` and `client.revoke_session` (ov-1899): the key a
//! browser logs in with for seven days after one passkey touch.
//!
//! The runner decides everything about the line but the key on it; see
//! `enrollment::session_keys` in `crates/daemon`. A runner that doesn't offer
//! `session_keys` (older, or its sshd is older than OpenSSH 9.1) is refused
//! here before anything is sent, and its browser touches the passkey each time.

use farcooler_protocol::capability::{NOTICE_KEYS, PHONE_KEYS, SESSION_KEYS};
use farcooler_protocol::v1::{self as pb, request, result};
use serde_json::{Value, json};

use super::results::wrong;
use super::{Session, SessionError, enrolled_json, require};

/// The runner's name for a session key vouched for by the SSH login that made
/// the connection (`farcooler_daemon::step_up::ALG_PASSKEY_LOGIN`).
const ALG_PASSKEY_LOGIN: &str = "webauthn-login-es256";

/// One session key, as `enrolled_client_json` lists it.
pub(super) fn key_json(key: &pb::BrowserSessionKey) -> Value {
    json!({ "fingerprint": key.fingerprint, "expiresAt": key.expires_at, "label": key.label, "createdAt": key.created_at, "lastUsedAt": key.last_used_at, "heldBy": key.held_by, "phone": key.phone })
}

impl Session {
    /// Whether this runner takes session keys.
    pub fn takes_session_keys(&self) -> bool {
        self.capabilities().iter().any(|c| c == SESSION_KEYS)
    }

    /// Whether this runner takes a notice key with a session key (ov-1926).
    pub fn takes_notice_keys(&self) -> bool {
        self.capabilities().iter().any(|c| c == NOTICE_KEYS)
    }

    /// Whether this runner keeps a phone's key until it is revoked (ov-2167).
    pub fn takes_phone_keys(&self) -> bool {
        self.capabilities().iter().any(|c| c == PHONE_KEYS)
    }

    /// Have the session key `fingerprint` kept until it is revoked (ov-2167),
    /// by `proof` that a phone's secure hardware holds it: `platform` is `ios`
    /// or `android`, and `phone` an iPhone's id, which its proof covers.
    pub async fn keep_session_key(&self, fingerprint: &str, platform: &str, proof: Vec<Vec<u8>>, phone: Vec<u8>) -> Result<pb::BrowserSessionKey, SessionError> {
        const METHOD: &str = "client.keep_session";
        require(self.capabilities(), PHONE_KEYS, METHOD)?;
        let payload = request::Payload::ClientKeepSession(pb::ClientKeepSession {
            fingerprint: fingerprint.to_string(),
            platform: platform.to_string(),
            proof: proof.into_iter().map(Into::into).collect(),
            phone: phone.into(),
        });
        match self.value(METHOD, None, Some(payload)).await? {
            result::Value::ClientKeepSession(key) => Ok(key),
            other => Err(wrong("client_keep_session", &other)),
        }
    }

    /// `notify_key` if this runner takes notice keys (ov-1926), else empty:
    /// one that doesn't would refuse the signed request's unknown field.
    pub fn notice_key<'a>(&self, notify_key: &'a str) -> &'a str {
        if self.takes_notice_keys() { notify_key } else { "" }
    }

    /// The arguments `client.enroll_session` is signed over (`step_up_begin`,
    /// ov-1948): the runner enrolls a session key only with the passkey's
    /// signature over exactly this request, the person verified. `notify_key`
    /// is left out when empty ([`Session::notice_key`]).
    pub fn enroll_session_args(public_key: &str, label: &str, replaces: &str, notify_key: &str) -> Value {
        let mut args = json!({ "publicKey": public_key, "label": label, "replaces": replaces });
        if !notify_key.is_empty() {
            args["notifyKey"] = json!(notify_key);
        }
        args
    }

    /// Whether `value`, a signed call's answer, is an enrolled session key.
    pub fn enrolled_session_key(value: result::Value) -> Result<pb::BrowserSessionKey, SessionError> {
        match value {
            result::Value::ClientEnrollSession(pb::ClientEnrollSessionResult { key: Some(key) }) => Ok(key),
            other => Err(wrong("client_enroll_session", &other)),
        }
    }

    /// Enroll a session key with this connection's own SSH login as its
    /// signature (ov-1968): the passkey's assertion that logged in, made with
    /// the person verified and naming this key
    /// (`farcooler_protocol::login_name`, ov-2148), so the touch that signed in
    /// is the only prompt.
    /// `login` is that assertion's authenticator data, client data and DER
    /// signature, as the browser gave them. A runner that refuses it (one from
    /// before ov-1968, or a login nobody was verified for or that names another
    /// key) still takes
    /// [`Session::enroll_session_args`] signed the ov-1948 way.
    pub async fn enroll_session_key_by_login(
        &self,
        public_key: &str,
        label: &str,
        replaces: &str,
        notify_key: &str,
        login: (Vec<u8>, Vec<u8>, Vec<u8>),
    ) -> Result<pb::BrowserSessionKey, SessionError> {
        const METHOD: &str = "client.enroll_session";
        self.may_enroll_session_key()?;
        let mut request = super::step_up::build(METHOD, &Self::enroll_session_args(public_key, label, replaces, self.notice_key(notify_key)))?;
        let (authenticator_data, client_data_json, signature) = login;
        request.step_up = Some(pb::StepUp {
            alg: ALG_PASSKEY_LOGIN.to_string(),
            authenticator_data: authenticator_data.into(),
            client_data_json: client_data_json.into(),
            signature: signature.into(),
            ..Default::default()
        });
        let answer = self.client.send(request, crate::deadlines::for_method(METHOD))?;
        Self::enrolled_session_key(super::Pending { answer, method: METHOD.to_string() }.value().await?)
    }

    /// Whether this runner may be asked for one at all.
    pub fn may_enroll_session_key(&self) -> Result<(), SessionError> {
        require(self.capabilities(), SESSION_KEYS, "client.enroll_session")
    }

    /// Remove one of `client_id`'s session keys. Answers with the devices
    /// left, as `enrolled_clients` does.
    pub async fn revoke_session_key(&self, client_id: &str, fingerprint: &str) -> Result<Value, SessionError> {
        const METHOD: &str = "client.revoke_session";
        require(self.capabilities(), SESSION_KEYS, METHOD)?;
        let payload = request::Payload::ClientRevokeSession(pb::ClientRevokeSession {
            client_id: client_id.to_string(),
            fingerprint: fingerprint.to_string(),
        });
        match self.value(METHOD, None, Some(payload)).await? {
            result::Value::ClientList(l) => Ok(enrolled_json(&l.items)),
            other => Err(wrong("client_list", &other)),
        }
    }
}
