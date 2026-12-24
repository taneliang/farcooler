//! A new key on the runner reaches the owner's phones (ov-1948).

use super::*;
use crate::push::tests::one_request;
use crate::step_up::tests::{call, enroll_req, runner};
use farcooler_protocol::v1::Scope;

#[test]
fn a_notice_names_the_kind_and_nothing_else_in_the_clear() {
    let sent = notice(Added::SessionKey, "web-o", vec![], 1_000);
    assert_eq!(sent.kind, "session_key");
    let body = serde_json::to_value(&sent).unwrap();
    let mut keys: Vec<&str> = body.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, ["event", "kind"], "no runner, no label, no device id and no key cross");
    assert_eq!(sent.event.len(), 32);
    // Another moment, device or kind is another event.
    for other in [
        notice(Added::SessionKey, "web-o", vec![], 1_001),
        notice(Added::SessionKey, "web-x", vec![], 1_000),
        notice(Added::Device, "web-o", vec![], 1_000),
    ] {
        assert_ne!(other.event, sent.event);
    }
}

#[test]
fn one_devices_keys_a_moment_apart_are_one_notice() {
    let recent = Recent::default();
    assert!(recent.fresh("mac-o", Added::Device, 0));
    assert!(!recent.fresh("mac-o", Added::Device, 5_000), "a Mac's second key");
    assert!(recent.fresh("mac-o", Added::SessionKey, 5_000), "another kind");
    assert!(recent.fresh("phone-o", Added::Device, 5_000), "another device");
    assert!(recent.fresh("mac-o", Added::Device, QUIET_MS), "later, news again");
}

#[tokio::test]
async fn a_notice_is_posted_with_the_runners_token() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let pairing = Pairing { relay: format!("http://{}/", listener.local_addr().unwrap()), token: "t".into() };
    let relay = tokio::spawn(one_request(listener, "200 OK"));
    let body = notice(Added::Device, "pad-x", vec![], 7);
    assert!(send(&reqwest::Client::new(), &pairing, &body).await);
    let (line, got) = relay.await.unwrap();
    assert!(line.starts_with("POST /v1/notify/key "), "{line}");
    assert_eq!(got, serde_json::to_value(&body).unwrap());
}

#[tokio::test]
async fn a_relay_without_the_route_is_logged_not_retried() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let pairing = Pairing { relay: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() };
    let relay = tokio::spawn(one_request(listener, "404 Not Found"));
    assert!(!send(&reqwest::Client::new(), &pairing, &notice(Added::Device, "pad-y", vec![], 7)).await);
    relay.await.unwrap();
}

/// Every new device's line, by any route, is pushed: here the runner's own
/// socket, as `farcooler clients add` writes one.
#[tokio::test]
async fn a_new_device_on_a_paired_runner_tells_the_owner() {
    let r = runner().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    Pairing { relay: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() }.save_in(r.svc.root_dir()).unwrap();
    let relay = tokio::spawn(one_request(listener, "200 OK"));
    call(&r.socket(), enroll_req(70, "notice-new-1948", Scope::Read, false, None)).await.expect("enrolled");
    let (line, body) = tokio::time::timeout(std::time::Duration::from_secs(10), relay).await.expect("the relay was told").unwrap();
    assert!(line.starts_with("POST /v1/notify/key "), "{line}");
    assert_eq!(body["kind"], "device");
    assert_eq!(body.as_object().unwrap().len(), 2, "kind and event, with nobody to seal to: {body}");
}

/// Each new session key is pushed to the owner's phones (ov-1948), and the
/// label the browser gave stays here (ov-2105).
#[tokio::test]
async fn a_new_session_key_tells_the_owner() {
    use crate::enrollment::session_keys::tests::{WEB, browser, enrolled, offering};
    let _offer = offering().await;
    let r = browser().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    Pairing { relay: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() }.save_in(r.svc.root_dir()).unwrap();
    let relay = tokio::spawn(one_request(listener, "200 OK"));
    enrolled(&r, &r.conn(WEB), 40, "").await;
    let (line, body) = tokio::time::timeout(std::time::Duration::from_secs(10), relay).await.expect("the relay was told").unwrap();
    assert!(line.starts_with("POST /v1/notify/key "), "{line}");
    assert_eq!(body["kind"], "session_key", "{body}");
    assert!(!body.to_string().contains("Chrome"), "{body}");

    // Another on the same passkey a moment later is news too, not the first one's echo.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    Pairing { relay: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() }.save_in(r.svc.root_dir()).unwrap();
    let relay = tokio::spawn(one_request(listener, "200 OK"));
    enrolled(&r, &r.conn(WEB), 41, "").await;
    let (_, second) = tokio::time::timeout(std::time::Duration::from_secs(10), relay).await.expect("the relay was told again").unwrap();
    assert!(second["kind"] == "session_key" && second["event"] != body["event"], "{second}");
}
