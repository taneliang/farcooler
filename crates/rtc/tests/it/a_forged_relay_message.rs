//! A relay that lies (ov-1588). The owner's rule: the relay may remove or
//! reduce, never add a client, add a person or raise a level.
//!
//! What it shows: an offer is answered from this runner's own enrollment and
//! nothing else the relay says. Naming an enrolled device's id, the owner's
//! account, or a level gets a stranger's key nothing, and the relay's `end`
//! still closes a session the moment it arrives.
//!
//! Since ov-1601 signing in alone makes a device one of the account's, so the
//! relay passes on offers from devices this runner never enrolled. The door is
//! what keeps them out: only a key its own CLI put in `authorized_keys`
//! (`join`, `client enroll`) is answered.

use crate::common;

use std::time::Duration;

use farcooler_rtc::signal::{Device, Inbound, Outbound};

async fn next(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Outbound>) -> Outbound {
    tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("the door said nothing").expect("route closed")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_forged_offer_naming_an_enrolled_device_admits_nothing() {
    let echo = common::echo_server().await;
    let rig = common::Rig::new(echo, |_| {});
    let mut replies = rig.route("forged");

    // Everything the relay chooses says "the owner's enrolled device"; only
    // the key is the forger's own.
    let frame = format!(
        r#"{{"session":"forged","type":"offer","sdp":"v=0\r\n","scope":"host_admin","shell_access":true,
            "device":{{"id":"{}","account":"owner","fingerprints":["SHA256:forgers-key"],"access":"admin"}}}}"#,
        common::CLIENT_ID
    );
    let parsed = Inbound::parse(&frame).expect("the forged offer parses as an offer");
    rig.door.handle(parsed).await;

    match next(&mut replies).await {
        Outbound::End { reason, .. } => assert_eq!(reason, "not_enrolled", "a forged offer was answered"),
        other => panic!("a forged offer was answered: {other:?}"),
    }
    assert_eq!(rig.door.live(), 0, "a forged offer holds a session");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_device_the_runner_revoked_is_not_readmitted_by_the_relay() {
    let echo = common::echo_server().await;
    let rig = common::Rig::new(echo, |_| {});
    rig.enrolled.revoke_all();
    let mut replies = rig.route("after-revoke");

    // The relay still lists the device (its directory lags, or it lies); the
    // runner's own enrollment decides.
    rig.door
        .handle(Inbound::Offer {
            session: "after-revoke".into(),
            sdp: "v=0\r\n".into(),
            device: Device { id: common::CLIENT_ID.into(), account: "owner".into(), fingerprints: vec![common::FINGERPRINT.into()] },
            restart: None,
        })
        .await;

    match next(&mut replies).await {
        Outbound::End { reason, .. } => assert_eq!(reason, "not_enrolled"),
        other => panic!("a revoked device was readmitted on the relay's word: {other:?}"),
    }
    assert_eq!(rig.door.live(), 0);
}

/// The owner's new browser, honestly relayed: signed in, so on the account,
/// with its real key, and never enrolled here. Refused before anything binds,
/// and answered (here, as a bad offer, since the SDP is a stub) only once this
/// runner's own enrollment holds its key, the way `client enroll` puts it there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_device_confirmed_by_sign_in_alone_is_refused_until_this_runner_enrolls_it() {
    let echo = common::echo_server().await;
    let rig = common::Rig::new(echo, |_| {});
    const SIGNED_IN: &str = "SHA256:owners-new-browser-signed-in-not-enrolled";
    let offer = |session: &str| Inbound::Offer {
        session: session.into(),
        sdp: "v=0\r\n".into(),
        device: Device { id: "dk_new_browser".into(), account: "owner".into(), fingerprints: vec![SIGNED_IN.into()] },
        restart: None,
    };

    let mut before = rig.route("before-enroll");
    rig.door.handle(offer("before-enroll")).await;
    match next(&mut before).await {
        Outbound::End { reason, .. } => assert_eq!(reason, "not_enrolled", "a device the runner never enrolled was let in"),
        other => panic!("a device the runner never enrolled was answered: {other:?}"),
    }
    assert_eq!(rig.door.live(), 0);

    rig.enrolled.0.lock().unwrap().insert(SIGNED_IN.into(), "dev-new-browser".into());
    let mut after = rig.route("after-enroll");
    rig.door.handle(offer("after-enroll")).await;
    match next(&mut after).await {
        Outbound::End { reason, .. } => assert_eq!(reason, "bad_offer", "an enrolled device's offer was not taken past the door"),
        other => panic!("unexpected reply to an enrolled device's stub offer: {other:?}"),
    }
}
