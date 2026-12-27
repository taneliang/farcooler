//! They Match enrolls the browser's first session key (ov-2036), and nothing
//! else does it that way.

use farcooler_protocol::v1::{self as pb, Request, request, result};

use super::*;
use crate::enrollment::session_keys::tests::{WEB, browser, browser_key, offering, passkey_of, session_lines};
use crate::step_up::tests::{Device, Runner, call, word};

const CEREMONY: &str = "00112233445566778899aabbccddeeff";

/// What the page signs at They Match, each part a test may change.
pub(crate) struct Page {
    pub(crate) ceremony: String,
    pub(crate) host_key: String,
    pub(crate) issued: i64,
    pub(crate) flags: u8,
    pub(crate) origin: String,
    pub(crate) rp: String,
    pub(crate) version: &'static str,
    /// Which of `browser_key`'s the request is for.
    pub(crate) key: u8,
}

impl Page {
    pub(crate) fn on(r: &Runner) -> Page {
        Page {
            ceremony: CEREMONY.into(),
            host_key: r.pin.clone(),
            issued: now_millis(),
            flags: 0x05,
            origin: format!("https://{}", farcooler_fence::app_host()),
            rp: farcooler_fence::app_host().into(),
            version: STATEMENT,
            key: 40,
        }
    }

    pub(crate) fn vouch(&self, signer: &Device) -> JoinVouch {
        let request = serde_json::json!({
            "v": REQUEST, "ceremony": self.ceremony, "host_key": self.host_key,
            "key": browser_key(self.key), "label": "Chrome", "notify_key": "",
        })
        .to_string();
        let session = Base64UrlUnpadded::encode_string(&Sha256::digest(request.as_bytes()));
        let statement = serde_json::json!({ "v": self.version, "rp": self.rp, "issued": self.issued, "session": session, "runners": [] }).to_string();
        let challenge = Base64UrlUnpadded::encode_string(&Sha256::digest(statement.as_bytes()));
        let client_data = format!(r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{}"}}"#, self.origin).into_bytes();
        let mut auth = Sha256::digest(farcooler_fence::app_host().as_bytes()).to_vec();
        auth.push(self.flags);
        auth.extend_from_slice(&0u32.to_be_bytes());
        let mut signed = auth.clone();
        signed.extend_from_slice(&Sha256::digest(&client_data));
        JoinVouch {
            client_id: WEB.into(),
            ceremony: CEREMONY.into(),
            request,
            statement,
            authenticator_data: auth.into(),
            client_data_json: client_data.into(),
            signature: signer.sign(&signed).into(),
        }
    }
}

pub(crate) fn joining(vouch: JoinVouch) -> Request {
    Request {
        method: "client.enroll_session".into(),
        payload: Some(request::Payload::ClientEnrollSession(pb::ClientEnrollSession { vouch: Some(vouch), ..Default::default() })),
        ..Default::default()
    }
}

#[tokio::test]
async fn the_touch_at_they_match_enrolls_the_browsers_session_key() {
    let _offer = offering().await;
    let r = browser().await;
    let done = call(&r.socket(), joining(Page::on(&r).vouch(&passkey_of(WEB)))).await.expect("the key");
    let result::Value::ClientEnrollSession(done) = done else { panic!("{done:?}") };
    let key = done.key.expect("the key");
    let lines = session_lines(&r);
    assert_eq!(lines.len(), 1);
    assert_eq!((lines[0].client_id.as_str(), lines[0].scope), (WEB, Scope::Control));
    assert_eq!(farcooler_fence::session_key(&lines[0]).expect("a session key").fingerprint, key.fingerprint);
    assert!(key.expires_at > now_millis());
}

/// ov-1948's rule, for this way in too: nothing the passkey didn't sign for
/// this runner and this command, the person verified, adds a key.
#[tokio::test]
async fn nothing_but_that_touch_for_this_runner_and_command_adds_one() {
    let _offer = offering().await;
    let r = browser().await;
    let mine = passkey_of(WEB);
    let refused = |vouch: JoinVouch| {
        let socket = r.socket();
        async move { word(call(&socket, joining(vouch)).await).rsplit(':').next().unwrap_or_default().to_owned() }
    };
    let page = || Page::on(&r);

    assert_eq!(refused(Page { flags: 0x01, ..page() }.vouch(&mine)).await, "step_up_failed", "a touch that verified nobody");
    assert_eq!(refused(page().vouch(&Device::new(WEB, 77))).await, "step_up_failed", "another passkey");
    assert_eq!(refused(Page { origin: "https://evil.example".into(), ..page() }.vouch(&mine)).await, "step_up_failed", "another page");
    assert_eq!(refused(Page { rp: "evil.example".into(), ..page() }.vouch(&mine)).await, "step_up_failed", "another build's statement");
    assert_eq!(refused(Page { version: "farcooler-pin-v2", ..page() }.vouch(&mine)).await, "step_up_failed", "another statement");
    assert_eq!(refused(Page { ceremony: "f".repeat(32), ..page() }.vouch(&mine)).await, "step_up_failed", "another command's");
    assert_eq!(refused(Page { host_key: "SHA256:another".into(), ..page() }.vouch(&mine)).await, "host_pin_mismatch", "another runner's");
    for off in [-WINDOW_MS - 60_000, WINDOW_MS + 60_000] {
        assert_eq!(refused(Page { issued: now_millis() + off, ..page() }.vouch(&mine)).await, "challenge_expired", "an old one");
    }

    // The relay puts a key of its own in the request.
    let mut swapped = page().vouch(&mine);
    swapped.request = swapped.request.replace(&browser_key(40), &browser_key(41));
    assert_eq!(refused(swapped).await, "step_up_failed", "a swapped key");
    // Nor does a statement with no request in it, as each before ov-2036.
    let mut bare = page().vouch(&mine);
    bare.request.clear();
    assert_eq!(refused(bare).await, "step_up_failed", "no request");
    // A device with no passkey here.
    let nobody = JoinVouch { client_id: "phone-o".into(), ..page().vouch(&mine) };
    assert_eq!(refused(nobody).await, "key_untrusted");
    // The browser's own connection signs the runner's challenge instead.
    assert_eq!(word(call(&r.conn(WEB), joining(page().vouch(&mine))).await), "resource-conflict:step_up_needed", "a device");

    assert!(session_lines(&r).is_empty());
}
