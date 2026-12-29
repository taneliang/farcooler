//! The seal a browser opens (ov-1926): opened here the way the service worker
//! does (`services/web/src/web-push-worker.ts`), and by no other key.

use super::*;
use aes_gcm::aead::Aead;

/// For the watcher's tests, which may not reach into enrollment themselves.
pub(crate) use crate::enrollment::session_keys::tests::{a_browser_with_a_notice_key, browsers_with_notice_keys};

/// What the worker does: ECDH with its own key, the same SHA-256, AES-GCM.
pub(crate) fn open(mine: &p256::SecretKey, sealed: &str) -> Option<Vec<u8>> {
    let bytes = Base64UrlUnpadded::decode_vec(sealed).ok()?;
    let (ephemeral, rest) = bytes.split_at(65);
    let (nonce, body) = rest.split_at(12);
    let from = PublicKey::from_sec1_bytes(ephemeral).ok()?;
    let shared = p256::ecdh::diffie_hellman(mine.to_nonzero_scalar(), from.as_affine());
    let key = key_of(shared.raw_secret_bytes(), ephemeral, mine.public_key().to_sec1_point(false).as_bytes());
    let nonce: [u8; 12] = nonce.try_into().ok()?;
    Aes256Gcm::new_from_slice(&key).ok()?.decrypt(&Nonce::from(nonce), body).ok()
}

pub(crate) fn browser(n: u8) -> (p256::SecretKey, String) {
    let secret = p256::SecretKey::from_slice(&[n; 32]).unwrap();
    let point = Base64UrlUnpadded::encode_string(secret.public_key().to_sec1_point(false).as_bytes());
    (secret, point)
}

#[test]
fn only_the_browsers_key_opens_a_seal() {
    let (mine, point) = browser(7);
    let (other, _) = browser(9);
    let to = point_of(&point).expect("a P-256 point");
    let plain = br#"{"v":1,"kind":"needs","count":1,"lines":[]}"#;
    let sealed = seal(&to, plain).expect("sealed");
    assert_eq!(open(&mine, &sealed).as_deref(), Some(&plain[..]));
    assert_eq!(open(&other, &sealed), None);
    // A new ephemeral key and nonce each time: two seals of one summary differ.
    assert_ne!(seal(&to, plain).unwrap(), sealed);
    assert!(!String::from_utf8_lossy(&Base64UrlUnpadded::decode_vec(&sealed).unwrap()).contains("needs"));
}

/// What is sealed to a person opens on their devices alone (ov-2130), and a
/// device of someone removed is sealed nothing.
#[tokio::test]
async fn each_persons_notices_are_sealed_to_their_own_devices() {
    let (_dir, svc, _) = crate::test_support::fixture().await;
    svc.store.set_member("alice", "Alice Chen", &["alice-web".into()]).unwrap();
    svc.store.set_member("bob", "Bob Okafor", &["bob-web".into()]).unwrap();
    browsers_with_notice_keys(&svc, &[("owner-web", 7), ("alice-web", 8), ("bob-web", 9)]);
    let to = |person: &Person| {
        let sealed = sealed_for(&svc, person, &Summary::about_runner("login").unwrap());
        sealed.iter().map(|s| [7, 8, 9].into_iter().filter(|n| open(&browser(*n).0, &s.c).is_some()).collect::<Vec<u8>>()).collect::<Vec<_>>()
    };
    assert_eq!(to(&Person::Owner), [[7]]);
    assert_eq!(to(&Person::Member("alice".into())), [[8]]);
    assert_eq!(to(&Person::Member("bob".into())), [[9]]);
    svc.store.remove_member("bob").unwrap();
    assert!(to(&Person::Member("bob".into())).is_empty() && to(&Person::Released).is_empty());
    assert_eq!(to(&Person::Owner), [[7]], "Bob's device is not the owner's now");
}

/// Every kind about the runner names it, and whole: none is cut short.
#[test]
fn a_notice_about_the_runner_names_it() {
    for kind in ["device_added", "session_key_added", "login", "approval"] {
        let s = Summary::about_runner(kind).unwrap();
        assert_eq!((s.kind, s.count, s.lines.len()), (kind, 1, 1));
        assert!(s.lines[0].line.contains(&runner_name()), "{s:?}");
        assert!(!s.lines[0].about.ends_with('…'), "{s:?}");
    }
    assert_eq!(Summary::about_runner("needs"), None);
}

/// A new key's notice says which by a hash the app finds in its own list
/// (services/native/test/devices.test.mjs has the same one, ov-2206).
#[test]
fn a_new_keys_notice_says_which_key_by_its_hash() {
    let s = Summary::about_key("device_added", "farcooler-f5e4d3c2b1a0").unwrap();
    assert_eq!(s.lines[0].id, "04c55e493d76719c3682ad5fa2e62bcd");
    assert_eq!(Summary { lines: vec![Line { id: "device_added".into(), ..s.lines[0].clone() }], ..s }, Summary::about_runner("device_added").unwrap());
    assert_eq!(Summary::about_key("needs", "farcooler-f5e4d3c2b1a0"), None);
}

#[test]
fn only_an_uncompressed_point_is_a_notice_key() {
    let (_, point) = browser(7);
    assert!(point_of(&point).is_some());
    let mut compressed = Base64UrlUnpadded::decode_vec(&point).unwrap();
    compressed.truncate(33);
    compressed[0] = 2;
    assert!(point_of(&Base64UrlUnpadded::encode_string(&compressed)).is_none());
    assert!(point_of("not base64 at all!").is_none());
    assert!(point_of(&Base64UrlUnpadded::encode_string(&[4; 65])).is_none());
}

#[test]
fn a_summary_keeps_its_lines_short_and_few() {
    let line = |n: usize| Line { id: format!("decision:{n}"), line: "ov-1 needs your decision".into(), about: "word ".repeat(100), ticket: None, terminal: None, workspace: None };
    let summary = Summary::new("needs", 9, (0..9).map(line).collect());
    assert_eq!(summary.count, 9);
    assert_eq!(summary.lines.len(), LINES);
    assert!(summary.lines[0].about.chars().count() <= 121 && summary.lines[0].about.ends_with('…'));
}

/// The seal the web worker's and the relay's tests open
/// (`test/fixtures/notice-seal.json`): made here, so all three agree on it.
/// `FC_WRITE_NOTICE_SEAL=1` writes it afresh.
#[test]
fn the_shared_fixture_is_this_runners_seal() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../test/fixtures/notice-seal.json");
    let (mine, point) = browser(7);
    let summary = Summary::new(
        "needs",
        3,
        vec![
            Line { id: "decision:6f1c0d1e-0000-4000-8000-000000001899".into(), line: "ov-1899 needs your decision".into(), about: "7-day session keys".into(), ticket: Some("6f1c0d1e-0000-4000-8000-000000001899".into()), terminal: None, workspace: Some("3c0ffee0-0000-4000-8000-0000000000a1".into()) },
            Line { id: "review:6f1c0d1e-0000-4000-8000-000000001903".into(), line: "ov-1903 is ready for your review".into(), about: "iPhone passkey fix".into(), ticket: Some("6f1c0d1e-0000-4000-8000-000000001903".into()), terminal: None, workspace: None },
            Line { id: "blocked:0a7e0000-0000-4000-8000-00000000000b".into(), line: "Overnight orchestrator is waiting for you".into(), about: "Approve the next batch?".into(), ticket: None, terminal: Some("0a7e0000-0000-4000-8000-00000000000b".into()), workspace: None },
        ],
    );
    let plain = serde_json::to_string(&summary).unwrap();
    if std::env::var_os("FC_WRITE_NOTICE_SEAL").is_some() {
        let sealed = seal(&point_of(&point).unwrap(), plain.as_bytes()).unwrap();
        let fixture = serde_json::json!({
            "about": "A summary sealed by crates/daemon push::notice_seal to the browser key below (P-256, d = 32 bytes of 7). Opened by the daemon's, the relay's and the web worker's tests.",
            "d": Base64UrlUnpadded::encode_string(&mine.to_bytes()),
            "point": point,
            "plain": plain,
            "sealed": sealed,
        });
        std::fs::write(&path, serde_json::to_string_pretty(&fixture).unwrap() + "\n").unwrap();
    }
    let fixture: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).expect("the fixture")).unwrap();
    assert_eq!(fixture["point"], point.as_str());
    assert_eq!(fixture["plain"], plain.as_str(), "the summary's shape moved: write the fixture again");
    let opened = open(&mine, fixture["sealed"].as_str().unwrap()).expect("this runner's seal");
    assert_eq!(String::from_utf8(opened).unwrap(), plain);
}
