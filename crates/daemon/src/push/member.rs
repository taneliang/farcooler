//! A member's own browsers and phone hear that their Claude login stopped working
//! (ov-646), or that something on the runner needs them (ov-633). Its own
//! file to keep `push.rs` small.

use sha2::{Digest, Sha256};

use super::Pairing;
use super::notice_seal::{Sealed, Summary, sealed_to_member};
use crate::service::Service;

/// The id of one stoppage: the same login stopping at the same moment is the
/// same event, so a retry sends nothing new. Hex of `sha256(login_id ‖ at)`.
pub fn member_event_id(login_id: &str, stopped_at: i64) -> String {
    let mut hash = Sha256::new();
    hash.update(login_id.as_bytes());
    hash.update(stopped_at.to_string().as_bytes());
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// The id of one push about a Needs You item (ov-633): who, what, and when,
/// so two pushes are never one event and the relay's throttle alone decides.
pub fn needs_you_event_id(handle: &str, about: &str, at_ms: i64) -> String {
    let mut hash = Sha256::new();
    for part in [handle, about, &at_ms.to_string()] {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// What a member push is about: the relay picks its words by it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemberKind {
    /// Their Claude login stopped working (ov-646).
    Login,
    /// Something on the runner that is theirs needs them (ov-633), of a
    /// task notice's class (`decision`, `blocked` or `review`).
    NeedsYou(&'static str),
    /// A Mac is waiting for this person's phone to approve an admin action (ov-858).
    Approval,
}

impl MemberKind {
    /// The wire's `kind`.
    pub fn word(self) -> &'static str {
        match self {
            MemberKind::Login => "login",
            MemberKind::NeedsYou(_) => "needs_you",
            MemberKind::Approval => "approval",
        }
    }

    /// A Needs You push's class, which stays here.
    pub fn class(self) -> Option<&'static str> {
        match self {
            MemberKind::Login | MemberKind::Approval => None,
            MemberKind::NeedsYou(class) => Some(class),
        }
    }
}

/// What the relay is told: whom, what about, and which event. The words it
/// says in the clear are its own, fixed for each kind, and name nothing. What
/// it is about is `sealed` to the member's own devices (ov-2130).
#[derive(Debug, serde::Serialize)]
struct MemberNotice<'a> {
    account: &'a str,
    kind: &'static str,
    event: &'a str,
    #[serde(skip_serializing_if = "<[_]>::is_empty")]
    sealed: &'a [Sealed],
}

/// `handle`'s login or approval, naming this runner, sealed to their devices.
pub fn sealed_about_runner(svc: &Service, handle: &str, kind: MemberKind) -> Vec<Sealed> {
    Summary::about_runner(kind.word()).map(|s| sealed_to_member(svc, handle, &s)).unwrap_or_default()
}

/// Ask the relay to push `account` about `kind` on this runner, with what it
/// is about `sealed` to their devices.
///
/// The relay checks the account is in this runner's team and not its owner,
/// limits it per member, runner and kind (six hours for a login, two minutes
/// for Needs You), and answers 200
/// whatever it did, so a `true` here means "accepted or quietly refused".
/// For a Needs You push, `true` only when the relay also says `"sent": true`:
/// it reached one of the member's browsers or phones, now or within the window.
/// Any other answer is `false`, and the owner is buzzed instead: a member with
/// nothing subscribed, a refusal, and a relay older than the kind or the size
/// of `sealed` (a 400) or than `sent` (no field).
/// A 400 is a malformed request from this side and a 401 a token the relay
/// does not hold: both are logged as refusals.
/// Failure is logged and swallowed, as `notify` does; a relay too old to
/// know the route answers 404 and the member sees the item when their app
/// next refreshes.
pub async fn notify_member(
    client: &reqwest::Client,
    pairing: &Pairing,
    account: &str,
    kind: MemberKind,
    event: &str,
    sealed: &[Sealed],
) -> bool {
    let url = format!("{}/v1/notify/member", pairing.relay.trim_end_matches('/'));
    let body = MemberNotice { account, kind: kind.word(), event, sealed };
    match client.post(&url).bearer_auth(&pairing.token).json(&body).send().await {
        Ok(response) if response.status().is_success() => match kind {
            MemberKind::Login | MemberKind::Approval => true,
            MemberKind::NeedsYou(_) => {
                let answer: serde_json::Value = response.json().await.unwrap_or_default();
                answer.get("sent").and_then(serde_json::Value::as_bool).unwrap_or(false)
            }
        },
        Ok(response) => {
            tracing::warn!(status = %response.status(), "relay refused a member's notification");
            false
        }
        Err(e) => {
            tracing::warn!(error = %e, "could not reach the relay");
            false
        }
    }
}
