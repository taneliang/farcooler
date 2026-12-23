//! Adding a device's line or a browser's session key, and telling the owner.
//!
//! Every new device and session key is pushed to the owner's phones (ov-1948,
//! the ov-1927 review's S-1): only the owner can tell theirs from one a page or
//! a stolen session added. Every route that writes such a line comes through
//! one of these two.

use farcooler_protocol::v1::{ClientEnroll, ClientEnrollResult, ClientEnrollSession, result};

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
            tell_owner(svc, Added::Device, &added.label, &added.client_id);
        }
        done
    }

    /// `client.enroll_session` (ov-1899): `enrollment::session_keys` has the
    /// rules. The owner hears of each one by the label the browser gave, not
    /// the line's comment.
    pub(super) async fn client_enroll_session(&self, svc: &Service, p: ClientEnrollSession) -> Result<result::Value> {
        if let Some(vouch) = &p.vouch {
            crate::person_access::refuse_admin_from_pane(svc, self.caller_pid).await?;
            let (key, label) = crate::enrollment::join_vouch::enroll(svc, &self.peer, &self.session, vouch).await?;
            tell_owner(svc, Added::SessionKey, &label, &vouch.client_id);
            return Ok(result::Value::ClientEnrollSession(key));
        }
        let key = crate::enrollment::enroll_session_key(svc, &self.peer, &self.session, self.stepped.get(), &p).await?;
        if let Some(device) = self.peer.client_id.as_deref() {
            tell_owner(svc, Added::SessionKey, &p.label, device);
        }
        Ok(result::Value::ClientEnrollSession(key))
    }
}
