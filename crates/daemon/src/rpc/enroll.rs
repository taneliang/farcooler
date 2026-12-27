//! Adding a device's line or a browser's session key, and telling the owner.
//!
//! Every new device and session key is pushed to the owner's phones (ov-1948,
//! the ov-1927 review's S-1): only the owner can tell theirs from one a page or
//! a stolen session added. `key_routes_tests.rs` lists every route
//! that writes one, and checks that each tells.

use farcooler_protocol::v1::{BrowserSessionKey, ClientEnroll, ClientEnrollResult, ClientEnrollSession, ClientEnrollSessionResult, ClientKeepSession, result};

use std::sync::Arc;

use super::{Result, Rpc, Service};
use crate::push::key_notice::{Added, tell_owner};

impl Rpc {
    /// `client.enroll`. Who granted access to whom is logged in `handle`, asked
    /// and answered, by `enrollment::Attempt` (ov-828). Who MAY grant, and to
    /// whom the new line is bound, is `person_access::enroll`.
    pub(super) async fn client_enroll(&self, svc: &Arc<Service>, p: ClientEnroll) -> Result<result::Value> {
        let done = crate::person_access::enroll(svc, &self.peer, self.caller_pid, &self.session, self.stepped.get(), p).await;
        if let Ok(result::Value::ClientEnroll(ClientEnrollResult { client: Some(added), already_enrolled: false, .. })) = &done {
            tell_owner(svc, Added::Device, &added.client_id);
        }
        done
    }

    /// `client.enroll_session` (ov-1899): `enrollment::session_keys` has the
    /// rules. The owner hears of each one.
    pub(super) async fn client_enroll_session(&self, svc: &Service, p: ClientEnrollSession) -> Result<result::Value> {
        if let Some(vouch) = &p.vouch {
            crate::person_access::refuse_admin_from_pane(svc, self.caller_pid).await?;
            let key = crate::enrollment::join_vouch::enroll(svc, &self.peer, &self.session, vouch).await?;
            tell_of_session_key(svc, &key);
            return Ok(result::Value::ClientEnrollSession(key));
        }
        let key = crate::enrollment::enroll_session_key(svc, &self.peer, &self.session, self.stepped.get(), &p).await?;
        tell_of_session_key(svc, &key);
        Ok(result::Value::ClientEnrollSession(key))
    }

    /// `client.keep_session` (ov-2167): `enrollment::keep` has the rules.
    pub(super) async fn client_keep_session(&self, svc: &Service, p: ClientKeepSession) -> Result<result::Value> {
        let keeping = crate::enrollment::keep_session_key(svc, &self.peer, &self.session, &p);
        Ok(result::Value::ClientKeepSession(tell_of_kept(svc, keeping).await?))
    }
}

/// The kept key's line no longer ends, so the owner hears of it, unless the
/// key's own notice went out this minute. Around the keeping, so a test with no
/// phone to prove one tells by this too.
pub(super) async fn tell_of_kept(svc: &Service, keeping: impl Future<Output = Result<BrowserSessionKey>>) -> Result<BrowserSessionKey> {
    let key = keeping.await?;
    tell_owner(svc, Added::SessionKey, &key.fingerprint);
    Ok(key)
}

/// By the key and not its device: a second one on the same passkey a moment
/// later, which may be a page's own, is told of too (ov-2130).
fn tell_of_session_key(svc: &Service, enrolled: &ClientEnrollSessionResult) {
    if let Some(key) = &enrolled.key {
        tell_owner(svc, Added::SessionKey, &key.fingerprint);
    }
}
