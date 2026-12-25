//! `client.keep_session` against a service with a real `authorized_keys`. What
//! a proof must be is `attest`'s, and tested there: here the reader of it is
//! played, but for the one test that brings none.

use farcooler_protocol::v1::{Request, Scope, request, result};

use super::super::session_keys::tests::{WEB, browser, by_key, enrolled, entries, list, offering, revoke, session_lines, web_row, write};
use super::*;
use crate::rpc::RpcFactory;
use crate::step_up::tests::{Runner, call, factory, revoke_req, word as refusal};

const PHONE: [u8; 16] = [0xa1; 16];

/// `conn` asking for `fingerprint` to be kept, on the phone `phone`, if its proof reads.
async fn keep_on(r: &Runner, conn: &RpcFactory, fingerprint: &str, proof: std::result::Result<[u8; 16], attest::Unproven>) -> Result<BrowserSessionKey> {
    let request = ClientKeepSession { fingerprint: fingerprint.into(), platform: "ios".into(), ..Default::default() };
    keep_proven(&r.svc, conn.peer(), conn.session(), &request, Platform::Ios, async |point: Vec<u8>| {
        assert_eq!((point.len(), point[0]), (65, 4), "the line's own key");
        proof
    })
    .await
}

fn is(refused: Result<BrowserSessionKey>, wanted: &DomainError) {
    assert_eq!(format!("{:?}", refused.unwrap_err()), format!("{wanted:?}"));
}

/// Acceptance: a phone's key lasts until it is revoked, with no prompt after
/// the one that enrolled it. Its own connection asks, as at the next one of a
/// phone already set up.
#[tokio::test]
async fn a_proven_key_lasts_until_it_is_revoked_and_its_own_connection_may_ask() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let conn = by_key(&r, &key);
    let kept = keep_on(&r, &conn, &key.fingerprint, Ok(PHONE)).await.unwrap();
    assert_eq!((kept.fingerprint.as_str(), kept.held_by.as_str(), kept.phone.as_str()), (key.fingerprint.as_str(), "ios", "a1".repeat(16).as_str()));
    assert!(kept.expires_at > key.expires_at + 90 * 365 * 24 * 60 * 60 * 1000, "no end an old client would act on");
    let lines = session_lines(&r);
    assert_eq!(lines.len(), 1);
    assert!(!lines[0].line.contains("expiry-time"), "{}", lines[0].line);

    // Served, listed with when it was used, and asked for again it stays as it was.
    let conn = by_key(&r, &key);
    assert_eq!(refusal(call(&conn, list()).await), "(served)");
    let listed = web_row(&conn).await.remove(0).session_keys.remove(0);
    assert!(listed.last_used_at > 0);
    assert_eq!(BrowserSessionKey { last_used_at: 0, ..listed }, kept);
    assert_eq!(keep_on(&r, &conn, &key.fingerprint, Err(attest::Unproven("unread"))).await.unwrap(), kept);

    // It enrolls no other key, and Revoke ends it.
    call(&r.conn("phone-o"), revoke(WEB, &key.fingerprint)).await.expect("from another device");
    assert_ne!(refusal(call(&conn, list()).await), "(served)");
    assert_ne!(refusal(call(&by_key(&r, &key), list()).await), "(served)");
    is(keep_on(&r, &r.conn(WEB), &key.fingerprint, Ok(PHONE)).await, &DomainError::NotFound);
    assert!(session_lines(&r).is_empty(), "and a proof made before brings nothing back");
}

/// ov-2144's idle end is a browser's: a kept key nobody used for a year is
/// served, and noted as used. One that went idle before it was kept has ended,
/// and no proof brings it back.
#[tokio::test]
async fn a_kept_key_never_goes_idle_and_an_idle_key_is_not_kept() {
    let _offer = offering().await;
    let r = browser().await;
    let now = now_millis() / 1000;
    let ago = now - 365 * 24 * 60 * 60;
    let ends = now - fence::SESSION_KEY_IDLE_SECS - 60 + fence::SESSION_KEY_LIFE_SECS;
    let line = |n| fence::render_session_key(&super::super::session_keys::tests::browser_key(n), "Phone", WEB, Scope::Control, ends).unwrap();
    let kept = fence::hold_session_key(&read_back(&line(40)).unwrap(), Scope::Control, Held { platform: Platform::Ios, since: ago, phone: PHONE }).unwrap();
    let print = |line: &str| read_back(line).unwrap().fingerprint;
    let mut lines: Vec<String> = entries(&r).into_iter().map(|e| e.line).collect();
    lines.extend([kept.clone(), line(41)]);
    write(&r, &lines);
    let name = crate::client_last_used::key_name(WEB, &print(&kept));
    crate::client_last_used::note(r.svc.root_dir(), &name, ago * 1000);

    let admitted = factory(&r.svc, Some(WEB), Scope::Control).admit_session_key(Some(word(&print(&kept)).into()));
    assert_eq!(refusal(call(&admitted.expect("not idle"), list()).await), "(served)");
    assert!(crate::client_last_used::all(r.svc.root_dir())[&name] >= now * 1000, "Devices says when");
    super::super::remove_idle_key(r.svc.authorized_keys(), r.svc.root_dir(), WEB, &print(&kept));
    assert_eq!(session_lines(&r).len(), 2, "nor is its line taken for an idle one's");

    is(keep_on(&r, &r.conn(WEB), &print(&line(41)), Ok([9; 16])).await, &DomainError::NotFound);
}

/// Acceptance: a browser's key, and a phone's with no proof, keep their end.
#[tokio::test]
async fn without_a_proof_the_key_keeps_its_seven_days() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let before = session_lines(&r)[0].line.clone();
    is(keep_on(&r, &r.conn(WEB), &key.fingerprint, Err(attest::Unproven("no"))).await, &DomainError::Conflict { what: "phone_unproven" });
    // The whole call, with what a browser could send.
    for (platform, proof, wanted) in [("ios", vec![], "phone_unproven"), ("ios", vec![vec![0xa0]], "phone_unproven"), ("ios", vec![vec![0; attest::MAX_PROOF + 1]], "phone_unproven"), ("android", vec![vec![0x30, 0]], "phone_unproven"), ("web", vec![], "platform")] {
        let req = Request {
            method: "client.keep_session".into(),
            payload: Some(request::Payload::ClientKeepSession(ClientKeepSession { fingerprint: key.fingerprint.clone(), platform: platform.into(), proof: proof.into_iter().map(Into::into).collect(), phone: vec![1; 16].into() })),
            ..Default::default()
        };
        let refused = refusal(call(&r.conn(WEB), req).await);
        assert!(refused.ends_with(wanted), "{platform}: {refused}");
    }
    assert_eq!(session_lines(&r)[0].line, before);
}

#[tokio::test]
async fn a_session_key_keeps_only_itself_and_a_device_only_its_own() {
    let _offer = offering().await;
    let r = browser().await;
    let (a, b) = (enrolled(&r, &r.conn(WEB), 40, "").await, enrolled(&r, &r.conn(WEB), 41, "").await);
    is(keep_on(&r, &by_key(&r, &a), &b.fingerprint, Ok(PHONE)).await, &DomainError::Conflict { what: "passkey_needed" });
    is(keep_on(&r, &r.conn("phone-o"), &a.fingerprint, Ok(PHONE)).await, &DomainError::NotFound);
    is(keep_on(&r, &r.socket(), &a.fingerprint, Ok(PHONE)).await, &DomainError::InvalidArgument { what: "client_id" });
    let passkey = entries(&r).into_iter().find(|e| e.client_id == WEB && !fence::is_session_key_line(e)).unwrap().fingerprint;
    is(keep_on(&r, &r.conn(WEB), &passkey, Ok(PHONE)).await, &DomainError::NotFound);
    assert!(session_lines(&r).iter().all(|e| e.line.contains("expiry-time")));
    keep_on(&r, &r.conn(WEB), &b.fingerprint, Ok(PHONE)).await.expect("the passkey's connection, its device's");
}

/// A revoke, a removal or a demotion while the proof is being read wins.
#[tokio::test]
async fn what_changes_while_the_proof_is_read_is_what_counts() {
    let _offer = offering().await;
    let r = browser().await;
    let request = |key: &BrowserSessionKey| ClientKeepSession { fingerprint: key.fingerprint.clone(), platform: "ios".into(), ..Default::default() };

    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let conn = r.conn(WEB);
    let asked = request(&key);
    let kept = keep_proven(&r.svc, conn.peer(), conn.session(), &asked, Platform::Ios, async |_| {
        call(&conn, revoke(WEB, &key.fingerprint)).await.expect("revoked");
        Ok(PHONE)
    });
    is(kept.await, &DomainError::NotFound);
    assert!(session_lines(&r).is_empty());

    let key = enrolled(&r, &r.conn(WEB), 41, "").await;
    let conn = r.conn(WEB);
    let asked = request(&key);
    let kept = keep_proven(&r.svc, conn.peer(), conn.session(), &asked, Platform::Ios, async |_| {
        call(&r.socket(), revoke_req(WEB, false)).await.expect("removed");
        Ok(PHONE)
    });
    is(kept.await, &DomainError::AuthRequired);
    assert!(entries(&r).iter().all(|e| e.client_id != WEB));
}

/// A phone reinstalled, or signed in again, leaves a line no key is behind.
#[tokio::test]
async fn a_phones_new_key_takes_its_old_ones_place_and_no_other_phones() {
    let _offer = offering().await;
    let r = browser().await;
    let mut keys = Vec::new();
    for (n, phone) in [(40, PHONE), (41, [2; 16])] {
        let key = enrolled(&r, &r.conn(WEB), n, "").await;
        keep_on(&r, &r.conn(WEB), &key.fingerprint, Ok(phone)).await.unwrap();
        keys.push(key.fingerprint);
    }
    let browsers = enrolled(&r, &r.conn(WEB), 42, "").await.fingerprint;
    let stale = by_key(&r, &BrowserSessionKey { fingerprint: keys[0].clone(), ..Default::default() });
    let new = enrolled(&r, &r.conn(WEB), 43, "").await;
    keep_on(&r, &r.conn(WEB), &new.fingerprint, Ok(PHONE)).await.unwrap();
    let mut left: Vec<String> = session_lines(&r).into_iter().map(|e| e.fingerprint).collect();
    let mut wanted = vec![keys[1].clone(), browsers, new.fingerprint];
    left.sort();
    wanted.sort();
    assert_eq!(left, wanted);
    assert_ne!(refusal(call(&stale, list()).await), "(served)", "and the old one's connections end");
}

#[tokio::test]
async fn kept_keys_are_counted_apart_and_never_make_room() {
    let _offer = offering().await;
    let r = browser().await;
    let mut lines: Vec<String> = entries(&r).into_iter().map(|e| e.line).collect();
    let now = now_millis() / 1000;
    for n in 0..HELD as u8 {
        let ending = fence::render_session_key(&super::super::session_keys::tests::browser_key(40 + n), "Phone", WEB, Scope::Control, now + 1000).unwrap();
        lines.push(fence::hold_session_key(&read_back(&ending).unwrap(), Scope::Control, Held { platform: Platform::Ios, since: now, phone: [n; 16] }).unwrap());
    }
    write(&r, &lines);
    // A browser still enrolls, and every phone stays.
    let key = enrolled(&r, &r.conn(WEB), 90, "").await;
    assert_eq!(session_lines(&r).len(), HELD + 1);
    is(keep_on(&r, &r.conn(WEB), &key.fingerprint, Ok(PHONE)).await, &DomainError::Conflict { what: "too_many_phones" });
    keep_on(&r, &r.conn(WEB), &key.fingerprint, Ok([3; 16])).await.expect("one of the sixteen, again");
    assert_eq!(session_lines(&r).len(), HELD);
}

/// The review's S4: a build that can't read a kept line lowers the passkey's
/// and leaves it. It is kept, and served, at no more than the passkey's scope.
#[tokio::test]
async fn a_kept_key_is_no_more_than_its_passkey() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    keep_on(&r, &r.conn(WEB), &key.fingerprint, Ok(PHONE)).await.unwrap();
    let lowered: Vec<String> = entries(&r)
        .iter()
        .map(|e| if e.client_id == WEB && !fence::is_session_key_line(e) { fence::with_scope(e, Scope::Read).unwrap() } else { e.line.clone() })
        .collect();
    write(&r, &lowered);
    assert_eq!(session_lines(&r)[0].scope, Scope::Control);
    let said = |key: Option<&str>| farcooler_transport::SessionPreamble { scope: "control".into(), client: Some(WEB.into()), session_key: key.map(Into::into) };
    assert_eq!(crate::sessions::held_to(&r.svc, &said(Some(word(&key.fingerprint))), WEB, Scope::Control), Scope::Read);
    assert_eq!(crate::sessions::held_to(&r.svc, &said(None), WEB, Scope::Control), Scope::Control);
}

/// Acceptance: Devices' answer for a socket, and the scope a call needs.
#[tokio::test]
async fn a_viewers_phone_may_keep_its_key() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let read = factory(&r.svc, Some(WEB), Scope::Read).with_session_key(Some(word(&key.fingerprint).into()));
    let request = Request {
        method: "client.keep_session".into(),
        payload: Some(request::Payload::ClientKeepSession(ClientKeepSession { fingerprint: key.fingerprint, platform: "ios".into(), ..Default::default() })),
        ..Default::default()
    };
    let refused = refusal(call(&read, request).await);
    assert!(refused.ends_with("phone_unproven"), "not for its scope: {refused}");
    let result::Value::ClientList(all) = call(&r.socket(), list()).await.unwrap() else { panic!() };
    assert_eq!(all.items.iter().map(|c| c.session_keys.len()).sum::<usize>(), 1);
}
