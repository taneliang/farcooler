//! A browser's session key, end to end against a service with a real
//! `authorized_keys` in a temporary directory (ov-1899).

use base64ct::{Base64, Encoding};
use farcooler_protocol::v1::{self as pb, Request, request, result};
use farcooler_transport::SessionPreamble;

use super::*;
use crate::rpc::RpcFactory;
use crate::step_up::tests::{Runner, call, enroll_req, factory, revoke_req, runner, word as refusal};

const WEB: &str = "web-o";

/// This runner offering `session_keys`, for as long as the guard lives.
async fn offering() -> tokio::sync::MutexGuard<'static, ()> {
    let turn = crate::sshd_version::OFFER_TESTS.lock().await;
    capability::offer(SESSION_KEYS);
    turn
}

fn blob(fields: &[&[u8]]) -> String {
    let mut out = Vec::new();
    for field in fields {
        out.extend_from_slice(&(field.len() as u32).to_be_bytes());
        out.extend_from_slice(field);
    }
    Base64::encode_string(&out)
}

/// A point on P-256: the secret key `n`'s, so two numbers are two keys.
fn point(n: u8) -> Vec<u8> {
    let secret = p256::SecretKey::from_slice(&[n; 32]).unwrap();
    use p256::elliptic_curve::sec1::ToSec1Point as _;
    secret.public_key().to_sec1_point(false).as_bytes().to_vec()
}

fn passkey(n: u8) -> String {
    let name = "sk-ecdsa-sha2-nistp256@openssh.com";
    format!("{name} {} webauthn", blob(&[name.as_bytes(), b"nistp256", &point(n), fence::app_host().as_bytes()]))
}

fn browser_key(n: u8) -> String {
    format!("ecdsa-sha2-nistp256 {}", blob(&[b"ecdsa-sha2-nistp256", b"nistp256", &point(n)]))
}

fn entries(r: &Runner) -> Vec<Entry> {
    fence::read(r.svc.authorized_keys(), fence::AUTHORIZED_KEYS).unwrap()
}

fn write(r: &Runner, lines: &[String]) {
    fence::write(r.svc.authorized_keys(), fence::AUTHORIZED_KEYS, lines, &[], fence::Placement::Last).unwrap();
}

/// `id`'s line made a passkey's, as an approved browser's is.
fn browser_line(r: &Runner, id: &str, n: u8) {
    let line = fence::render(&passkey(n), "Browser", id, Scope::Control, fence::Grant::FarCooler).unwrap();
    let lines: Vec<String> = entries(r).into_iter().map(|e| if e.client_id == id { line.clone() } else { e.line }).collect();
    write(r, &lines);
}

async fn browser() -> Runner {
    let r = runner().await;
    browser_line(&r, WEB, 15);
    r
}

fn session_lines(r: &Runner) -> Vec<Entry> {
    entries(r).into_iter().filter(fence::is_session_key_line).collect()
}

fn enroll(public_key: &str, replaces: &str) -> Request {
    Request {
        method: "client.enroll_session".into(),
        payload: Some(request::Payload::ClientEnrollSession(ClientEnrollSession {
            public_key: public_key.into(),
            label: "Chrome".into(),
            replaces: replaces.into(),
        })),
        ..Default::default()
    }
}

fn revoke(client_id: &str, fingerprint: &str) -> Request {
    Request {
        method: "client.revoke_session".into(),
        payload: Some(request::Payload::ClientRevokeSession(ClientRevokeSession { client_id: client_id.into(), fingerprint: fingerprint.into() })),
        ..Default::default()
    }
}

/// The passkey each browser here holds: `browser_line`'s number for it.
fn passkey_of(id: &str) -> crate::step_up::tests::Device {
    use crate::step_up::tests::Device;
    match id {
        WEB => Device::new(WEB, 15),
        "phone-o" => Device::new("phone-o", 16),
        "pad-d" => Device::new("pad-d", 17),
        "pad-b" => Device::new("pad-b", 18),
        other => panic!("no passkey for {other}"),
    }
}

/// `req` signed by the passkey of `conn`'s device, the person verified, over
/// a challenge `conn` asked for (ov-1948): what the page sends.
async fn signed(r: &Runner, conn: &RpcFactory, req: Request) -> Request {
    signed_with(r, conn, req, 0x05).await
}

/// [`signed`] with the authenticator's `flags`.
async fn signed_with(r: &Runner, conn: &RpcFactory, req: Request, flags: u8) -> Request {
    let id = conn.peer().client_id.clone().expect("a device's connection");
    let nonce = crate::step_up::tests::nonce(conn).await;
    let mut req = passkey_of(&id).assert(&r.pin, req, &nonce, flags, 0, &format!("https://{}", fence::app_host()));
    req.step_up.as_mut().unwrap().alg = crate::step_up::ALG_PASSKEY_LINE.into();
    req
}

async fn enrolled(r: &Runner, conn: &RpcFactory, n: u8, replaces: &str) -> BrowserSessionKey {
    let req = signed(r, conn, enroll(&browser_key(n), replaces)).await;
    match call(conn, req).await.expect("a session key enrolled over a passkey login") {
        result::Value::ClientEnrollSession(done) => done.key.expect("the key"),
        other => panic!("{other:?}"),
    }
}

/// A connection as the forced command on `key`'s line makes it: what it says
/// goes through the preamble's own reader.
fn by_key(r: &Runner, key: &BrowserSessionKey) -> RpcFactory {
    let said = SessionPreamble { scope: "control".into(), client: Some(WEB.into()), session_key: Some(word(&key.fingerprint).into()) };
    let peer = crate::sessions::peer_from_preamble(Some(&said)).expect("a peer");
    factory(&r.svc, peer.client_id.as_deref(), peer.scope).with_session_key(said.session_key)
}

fn list() -> Request {
    Request { method: "client.list".into(), ..Default::default() }
}

async fn web_row(conn: &RpcFactory) -> Vec<EnrolledClient> {
    match call(conn, list()).await.expect("the list") {
        result::Value::ClientList(l) => l.items.into_iter().filter(|c| c.client_id == WEB).collect(),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_passkey_login_enrolls_a_session_key_at_its_own_scope_for_seven_days() {
    let _offer = offering().await;
    let r = browser().await;
    let conn = r.conn(WEB);
    let before = now_millis() / 1000;
    let key = enrolled(&r, &conn, 40, "").await;

    let lines = session_lines(&r);
    assert_eq!(lines.len(), 1);
    let line = &lines[0];
    assert!(line.line.starts_with("restrict,expiry-time=\""), "{}", line.line);
    assert_eq!((line.client_id.as_str(), line.scope), (WEB, Scope::Control));
    let written = fence::session_key(line).expect("a line this build reads as a session key");
    assert_eq!(written.fingerprint, key.fingerprint);
    assert_eq!(written.expires_at * 1000, key.expires_at);
    let week = 7 * 24 * 60 * 60;
    assert!((before + week..=now_millis() / 1000 + week).contains(&written.expires_at), "{}", written.expires_at);

    // One row a device, with the key under it.
    let rows = web_row(&conn).await;
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert!(rows[0].passkey);
    assert_eq!(rows[0].session_keys, vec![key]);
}

#[tokio::test]
async fn a_session_key_enrolls_no_key_and_renews_none() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let conn = by_key(&r, &key);
    assert_eq!(web_row(&conn).await.len(), 1, "a session key's connection is served");

    let before: Vec<String> = entries(&r).into_iter().map(|e| e.line).collect();
    for (what, req) in [
        ("another key", enroll(&browser_key(41), "")),
        ("another in its place", enroll(&browser_key(41), &key.fingerprint)),
        ("itself again", enroll(&browser_key(40), "")),
    ] {
        // Signed with the passkey, the person verified: still a session key's
        // connection, which a key never comes from.
        let refused = refusal(call(&conn, signed(&r, &conn, req.clone()).await).await);
        assert!(refused.ends_with("passkey_needed"), "{what}: {refused}");
        let refused = refusal(call(&conn, req).await);
        assert!(refused.ends_with("step_up_needed"), "{what}, unsigned: {refused}");
    }
    // A device, unsigned, is refused a browser at any scope (ov-1490).
    for scope in [Scope::Control, Scope::HostAdmin] {
        let conn = factory(&r.svc, Some(WEB), scope).with_session_key(Some(word(&key.fingerprint).into()));
        let refused = refusal(call(&conn, enroll_req(60, "new", Scope::Read, false, None)).await);
        assert!(refused.ends_with("defensive_only"), "{refused}");
    }
    assert_eq!(entries(&r).into_iter().map(|e| e.line).collect::<Vec<_>>(), before, "nothing was written");
}

#[tokio::test]
async fn only_a_device_with_a_passkey_here_enrolls_one_and_only_its_own_kind_of_key() {
    let _offer = offering().await;
    let r = browser().await;
    // The phone's line holds no passkey to sign with.
    let phone = r.conn("phone-o");
    let refused = refusal(call(&phone, signed(&r, &phone, enroll(&browser_key(40), "")).await).await);
    assert!(refused.ends_with("key_untrusted"), "{refused}");
    assert_ne!(refusal(call(&r.socket(), enroll(&browser_key(40), "")).await), "(served)", "the socket stands for no browser");
    let web = r.conn(WEB);
    assert_ne!(refusal(call(&web, signed(&r, &web, enroll(&passkey(41), "")).await).await), "(served)", "a passkey is not a session key");
    assert!(session_lines(&r).is_empty());

    // A key another device's session key already has.
    enrolled(&r, &r.conn(WEB), 40, "").await;
    browser_line(&r, "phone-o", 16);
    let phone = r.conn("phone-o");
    let taken = refusal(call(&phone, signed(&r, &phone, enroll(&browser_key(40), "")).await).await);
    assert!(taken.ends_with("device_taken"), "{taken}");
}

#[tokio::test]
async fn an_sshd_too_old_for_the_expiry_is_never_given_the_line() {
    let _turn = crate::sshd_version::OFFER_TESTS.lock().await;
    capability::withhold(SESSION_KEYS);
    let r = browser().await;
    let web = r.conn(WEB);
    assert_ne!(refusal(call(&web, signed(&r, &web, enroll(&browser_key(40), "")).await).await), "(served)");
    assert!(session_lines(&r).is_empty());
}

#[tokio::test]
async fn a_renewal_takes_the_old_keys_place_and_ends_its_connections() {
    let _offer = offering().await;
    let r = browser().await;
    let old = enrolled(&r, &r.conn(WEB), 40, "").await;
    let stale = by_key(&r, &old);
    let touched = r.conn(WEB);
    let new = enrolled(&r, &touched, 41, &old.fingerprint).await;
    assert_eq!(session_lines(&r).iter().map(|e| e.fingerprint.clone()).collect::<Vec<_>>(), [new.fingerprint]);
    assert_ne!(refusal(call(&stale, list()).await), "(served)", "the old key's connection ended");
    assert_eq!(refusal(call(&touched, list()).await), "(served)");

    // `replaces` names only this device's session keys: not its passkey, nor
    // another device's line.
    let phone = entries(&r).into_iter().find(|e| e.client_id == "phone-o").unwrap().fingerprint;
    let passkey = entries(&r).into_iter().find(|e| e.client_id == WEB && !fence::is_session_key_line(e)).unwrap().fingerprint;
    for (n, other) in [(42, phone), (43, passkey)] {
        enrolled(&r, &touched, n, &other).await;
        assert!(entries(&r).iter().any(|e| e.fingerprint == other));
    }
}

#[tokio::test]
async fn a_revoked_key_is_gone_with_its_connections_and_the_passkeys_but_no_other_keys() {
    let _offer = offering().await;
    let r = browser().await;
    let (a, b) = (enrolled(&r, &r.conn(WEB), 40, "").await, enrolled(&r, &r.conn(WEB), 41, "").await);
    let (on_a, on_b, touched) = (by_key(&r, &a), by_key(&r, &b), r.conn(WEB));
    let result::Value::ClientList(left) = call(&on_b, revoke(WEB, &a.fingerprint)).await.expect("its own device's key") else { panic!() };
    let row = left.items.iter().find(|c| c.client_id == WEB).unwrap();
    assert_eq!(row.session_keys, vec![b.clone()]);
    assert_ne!(refusal(call(&on_a, list()).await), "(served)");
    assert_eq!(refusal(call(&on_b, list()).await), "(served)");
    // A browser may hold its passkey's connection across reloads (ov-1898).
    assert_ne!(refusal(call(&touched, list()).await), "(served)", "the passkey's connection, which may have enrolled it");
    // A login that was already under way when it was revoked.
    assert_ne!(refusal(call(&by_key(&r, &a), list()).await), "(served)");
    // Gone is gone, and a passkey's line isn't this call's to remove.
    assert_ne!(refusal(call(&on_b, revoke(WEB, &a.fingerprint)).await), "(served)");
    assert_ne!(refusal(call(&on_b, revoke(WEB, &row.fingerprint)).await), "(served)");
    // Whoever revokes one over a passkey's connection keeps it, and so does
    // every other device.
    let (caller, phone) = (r.conn(WEB), r.conn("phone-o"));
    call(&caller, revoke(WEB, &b.fingerprint)).await.expect("its own device's key");
    assert_ne!(refusal(call(&on_b, list()).await), "(served)");
    assert_eq!(refusal(call(&caller, list()).await), "(served)");
    assert_eq!(refusal(call(&phone, list()).await), "(served)");
}

#[tokio::test]
async fn another_devices_key_needs_control_and_a_person_who_manages_it() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let read = factory(&r.svc, Some("ipad-o"), Scope::Read);
    let refused = refusal(call(&read, revoke(WEB, &key.fingerprint)).await);
    assert!(refused.starts_with("scope-denied"), "{refused}");
    // Bob is a Member, and the browser is the owner's.
    let refused = refusal(call(&r.conn("phone-b"), revoke(WEB, &key.fingerprint)).await);
    assert_ne!(refused, "(served)");
    assert_eq!(session_lines(&r).len(), 1);
    call(&r.conn("phone-o"), revoke(WEB, &key.fingerprint)).await.expect("the owner's phone");
    assert!(session_lines(&r).is_empty());
}

#[tokio::test]
async fn revoking_the_device_takes_its_session_keys_and_ends_their_connections() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let conn = by_key(&r, &key);
    call(&r.socket(), revoke_req(WEB, false)).await.expect("the socket revokes the browser");
    assert!(entries(&r).iter().all(|e| e.client_id != WEB));
    assert_ne!(refusal(call(&conn, list()).await), "(served)");
}

#[tokio::test]
async fn an_expired_edited_or_orphaned_key_serves_nothing() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let good: Vec<String> = entries(&r).into_iter().map(|e| e.line).collect();
    assert_eq!(refusal(call(&by_key(&r, &key), list()).await), "(served)");

    let now = now_millis() / 1000;
    let expired = fence::render_session_key(&browser_key(40), "Chrome", WEB, Scope::Control, now - 1).unwrap();
    let with = |line: &str| -> Vec<String> { good.iter().map(|l| if l.contains("--session-key") { line.to_string() } else { l.clone() }).collect() };
    write(&r, &with(&expired));
    assert_ne!(refusal(call(&by_key(&r, &key), list()).await), "(served)", "expired");
    assert!(web_row(&r.conn(WEB)).await[0].session_keys.is_empty(), "an expired key isn't listed");

    let mine = good.iter().find(|l| l.contains("--session-key")).unwrap();
    write(&r, &with(&mine.replacen("restrict,", "restrict,pty,", 1)));
    assert_ne!(refusal(call(&by_key(&r, &key), list()).await), "(served)", "edited");

    let orphaned: Vec<String> = good.iter().filter(|l| !l.contains("sk-ecdsa")).cloned().collect();
    write(&r, &orphaned);
    assert_ne!(refusal(call(&by_key(&r, &key), list()).await), "(served)", "its passkey's line is gone");

    write(&r, &good);
    assert_eq!(refusal(call(&by_key(&r, &key), list()).await), "(served)");
}

/// sshd reads `expiry-time` at login and never again, so the daemon ends what
/// the key opened.
#[tokio::test]
async fn a_connection_ends_when_its_key_expires() {
    let _offer = offering().await;
    let r = browser().await;
    let line = fence::render_session_key(&browser_key(40), "Chrome", WEB, Scope::Control, now_millis() / 1000 + 2).unwrap();
    let mut lines: Vec<String> = entries(&r).into_iter().map(|e| e.line).collect();
    lines.push(line.clone());
    write(&r, &lines);
    let key = BrowserSessionKey { fingerprint: read_back(&line).unwrap().fingerprint, ..Default::default() };
    let conn = by_key(&r, &key);
    assert_eq!(refusal(call(&conn, list()).await), "(served)");
    tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
    assert_ne!(refusal(call(&conn, list()).await), "(served)");
}

#[tokio::test]
async fn a_device_keeps_a_bounded_number_and_the_expired_are_swept() {
    let _offer = offering().await;
    let r = browser().await;
    let now = now_millis() / 1000;
    let mut lines: Vec<String> = entries(&r).into_iter().map(|e| e.line).collect();
    lines.push(fence::render_session_key(&browser_key(39), "Old", WEB, Scope::Control, now - 60).unwrap());
    for n in 0..KEPT as u8 {
        lines.push(fence::render_session_key(&browser_key(40 + n), "Chrome", WEB, Scope::Control, now + 1000 + i64::from(n)).unwrap());
    }
    write(&r, &lines);
    let nearest = fence::session_key(&session_lines(&r)[1]).unwrap();
    let new = enrolled(&r, &r.conn(WEB), 90, "").await;
    let left = session_lines(&r);
    assert_eq!(left.len(), KEPT);
    assert!(left.iter().any(|e| e.fingerprint == new.fingerprint));
    assert!(!left.iter().any(|e| e.fingerprint == nearest.fingerprint), "the one nearest its end made room");
    assert!(left.iter().all(|e| !fence::session_key(e).unwrap().expired(now)));
}

/// The ov-1927 review's S-1 and W-2 (ov-1948): a page that has a logged-in
/// connection, and so a touch, still adds no key unless the person verified
/// a passkey prompt made for exactly that request.
#[tokio::test]
async fn a_silent_page_adds_no_session_key() {
    let _offer = offering().await;
    let r = browser().await;
    let conn = r.conn(WEB);
    let origin = format!("https://{}", fence::app_host());
    let mine = enroll(&browser_key(40), "");

    let unsigned = refusal(call(&conn, mine.clone()).await);
    assert!(unsigned.ends_with("step_up_needed"), "no signature: {unsigned}");
    let touched = refusal(call(&conn, signed_with(&r, &conn, mine.clone(), 0x01).await).await);
    assert!(touched.ends_with("step_up_failed"), "a touch with nobody verified: {touched}");

    // Signed for one key, sent with the page's own.
    let mut swapped = signed(&r, &conn, mine.clone()).await;
    let Some(request::Payload::ClientEnrollSession(p)) = swapped.payload.as_mut() else { unreachable!() };
    p.public_key = browser_key(41);
    let refused = refusal(call(&conn, swapped).await);
    assert!(refused.ends_with("step_up_failed"), "another key: {refused}");

    // Signed for removing a device, sent as this.
    let mut other = signed(&r, &conn, revoke_req("ipad-o", false)).await;
    other.method = "client.enroll_session".into();
    other.payload = mine.payload.clone();
    let refused = refusal(call(&conn, other).await);
    assert!(refused.ends_with("step_up_failed"), "another request: {refused}");

    // Another page's prompt, and a challenge this connection never got.
    let nonce = crate::step_up::tests::nonce(&conn).await;
    let mut elsewhere = passkey_of(WEB).assert(&r.pin, mine.clone(), &nonce, 0x05, 0, "https://evil.example");
    elsewhere.step_up.as_mut().unwrap().alg = crate::step_up::ALG_PASSKEY_LINE.into();
    let refused = refusal(call(&conn, elsewhere).await);
    assert!(refused.ends_with("step_up_failed"), "another origin: {refused}");
    let mut unasked = passkey_of(WEB).assert(&r.pin, mine.clone(), &[7u8; 32], 0x05, 0, &origin);
    unasked.step_up.as_mut().unwrap().alg = crate::step_up::ALG_PASSKEY_LINE.into();
    let refused = refusal(call(&conn, unasked).await);
    assert!(refused.ends_with("challenge_expired"), "an unasked challenge: {refused}");

    // Vouched for by anything but the passkey on the line: a registered key's
    // algorithm, though the same key signs.
    let nonce = crate::step_up::tests::nonce(&conn).await;
    let mut as_key = passkey_of(WEB).assert(&r.pin, mine.clone(), &nonce, 0x05, 0, &origin);
    as_key.step_up.as_mut().unwrap().alg = crate::step_up::ALG_WEBAUTHN.into();
    let refused = refusal(call(&conn, as_key).await);
    assert!(refused.ends_with("step_up_failed"), "a registered key's route: {refused}");
    assert!(session_lines(&r).is_empty(), "nothing was written");

    // Signed, the person verified: written, once.
    let good = signed(&r, &conn, mine).await;
    call(&conn, good.clone()).await.expect("the person's own request");
    assert_eq!(session_lines(&r).len(), 1);
    let again = refusal(call(&conn, good).await);
    assert!(again.ends_with("challenge_expired"), "a replay: {again}");
}

/// Each new session key is pushed to the owner's phones, by the relay's words
/// around the key's label (ov-1948).
#[tokio::test]
async fn a_new_session_key_tells_the_owner() {
    let _offer = offering().await;
    let r = browser().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    crate::push::Pairing { relay: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() }.save_in(r.svc.root_dir()).unwrap();
    let relay = tokio::spawn(crate::push::tests::one_request(listener, "200 OK"));
    enrolled(&r, &r.conn(WEB), 40, "").await;
    let (line, body) = tokio::time::timeout(std::time::Duration::from_secs(10), relay).await.expect("the relay was told").unwrap();
    assert!(line.starts_with("POST /v1/notify/key "), "{line}");
    assert_eq!((body["kind"].as_str(), body["label"].as_str()), (Some("session_key"), Some("Chrome")), "{body}");
}

/// The signature is the person at their own line, not an admin's: a Member's
/// browser keeps a session key at the line's scope as before.
#[tokio::test]
async fn a_members_browser_signs_for_its_own_key() {
    let _offer = offering().await;
    let r = runner().await;
    browser_line(&r, "pad-b", 18);
    let conn = r.conn("pad-b");
    let key = enrolled(&r, &conn, 40, "").await;
    assert!(session_lines(&r).iter().any(|e| e.fingerprint == key.fingerprint && e.client_id == "pad-b"));
}

/// A revoke that lands while the enrollment waits for the lock: the line must
/// not come back for a device that is gone.
#[tokio::test]
async fn a_device_revoked_while_its_key_was_being_enrolled_gets_none() {
    let _offer = offering().await;
    let r = browser().await;
    let session = r.svc.sessions().open(Some(WEB.into()));
    let peer = Peer { client_id: Some(WEB.into()), scope: Scope::Control };
    let request = ClientEnrollSession { public_key: browser_key(40), label: "Chrome".into(), replaces: String::new() };
    let (parked, waiting) = std::sync::mpsc::channel::<()>();
    let (go, resume) = std::sync::mpsc::channel::<()>();
    let svc = r.svc.clone();
    let enrolling = tokio::spawn(async move {
        enroll_held(&svc, &peer, &session, &request, move || {
            parked.send(()).unwrap();
            resume.recv().unwrap();
        })
        .await
    });
    tokio::task::spawn_blocking(move || waiting.recv().unwrap()).await.unwrap();
    call(&r.socket(), revoke_req(WEB, false)).await.expect("revoked");
    go.send(()).unwrap();
    assert!(enrolling.await.unwrap().is_err());
    assert!(session_lines(&r).is_empty());
}

/// Lowering a person's access lowers what their session keys open, in the
/// same write as their passkey's line.
#[tokio::test]
async fn a_lower_scope_for_the_device_lowers_its_session_keys() {
    let _offer = offering().await;
    let r = runner().await;
    browser_line(&r, "pad-d", 17);
    let conn = r.conn("pad-d");
    enrolled(&r, &conn, 40, "").await;
    let lower = Request {
        method: "member.set_access".into(),
        payload: Some(request::Payload::MemberSetAccess(pb::MemberSetAccess { handle: "dan".into(), access: "viewer".into() })),
        ..Default::default()
    };
    call(&r.socket(), lower).await.expect("Dan made a Viewer");
    let dans: Vec<Scope> = entries(&r).into_iter().filter(|e| e.client_id == "pad-d").map(|e| e.scope).collect();
    assert_eq!(dans, [Scope::Read, Scope::Read], "the passkey's line and its session key's");
}
