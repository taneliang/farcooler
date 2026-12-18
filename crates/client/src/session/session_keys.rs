//! `client.enroll_session` and `client.revoke_session` (ov-1899): the key a
//! browser logs in with for seven days after one passkey touch.
//!
//! The runner decides everything about the line but the key on it; see
//! `enrollment::session_keys` in `crates/daemon`. A runner that doesn't offer
//! `session_keys` (older, or its sshd is older than OpenSSH 9.1) is refused
//! here before anything is sent, and its browser touches the passkey each time.

use farcooler_protocol::capability::SESSION_KEYS;
use farcooler_protocol::v1::{self as pb, request, result};
use serde_json::{Value, json};

use super::results::wrong;
use super::{Session, SessionError, enrolled_json, require};

/// One session key, as `enrolled_client_json` lists it.
pub(super) fn key_json(key: &pb::BrowserSessionKey) -> Value {
    json!({ "fingerprint": key.fingerprint, "expiresAt": key.expires_at, "label": key.label })
}

impl Session {
    /// Whether this runner takes session keys.
    pub fn takes_session_keys(&self) -> bool {
        self.capabilities().iter().any(|c| c == SESSION_KEYS)
    }

    /// The arguments `client.enroll_session` is signed over (`step_up_begin`,
    /// ov-1948): the runner enrolls a session key only with the passkey's
    /// signature over exactly this request, the person verified.
    pub fn enroll_session_args(public_key: &str, label: &str, replaces: &str) -> Value {
        json!({ "publicKey": public_key, "label": label, "replaces": replaces })
    }

    /// Whether `value`, a signed call's answer, is an enrolled session key.
    pub fn enrolled_session_key(value: result::Value) -> Result<pb::BrowserSessionKey, SessionError> {
        match value {
            result::Value::ClientEnrollSession(pb::ClientEnrollSessionResult { key: Some(key) }) => Ok(key),
            other => Err(wrong("client_enroll_session", &other)),
        }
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
