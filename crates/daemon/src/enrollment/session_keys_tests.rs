//! A browser's session key, end to end against a service with a real
//! `authorized_keys` in a temporary directory (ov-1899).

use base64ct::{Base64, Encoding};
use farcooler_protocol::v1::{self as pb, Request, request, result};
use farcooler_transport::SessionPreamble;

use super::*;
use crate::rpc::RpcFactory;
use crate::step_up::tests::{Runner, call, enroll_req, factory, revoke_req, runner, word as refusal};

pub(crate) const WEB: &str = "web-o";

/// This runner offering `session_keys`, for as long as the guard lives.
pub(crate) async fn offering() -> tokio::sync::MutexGuard<'static, ()> {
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

pub(crate) fn browser_key(n: u8) -> String {
    format!("ecdsa-sha2-nistp256 {}", blob(&[b"ecdsa-sha2-nistp256", b"nistp256", &point(n)]))
}

pub(crate) fn entries(r: &Runner) -> Vec<Entry> {
    fence::read(r.svc.authorized_keys(), fence::AUTHORIZED_KEYS).unwrap()
}

pub(crate) fn write(r: &Runner, lines: &[String]) {
    fence::write(r.svc.authorized_keys(), fence::AUTHORIZED_KEYS, lines, &[], fence::Placement::Last).unwrap();
}

/// `id`'s line made a passkey's, as an approved browser's is.
fn browser_line(r: &Runner, id: &str, n: u8) {
    let line = fence::render(&passkey(n), "Browser", id, Scope::Control, fence::Grant::FarCooler).unwrap();
    let lines: Vec<String> = entries(r).into_iter().map(|e| if e.client_id == id { line.clone() } else { e.line }).collect();
    write(r, &lines);
}

pub(crate) async fn browser() -> Runner {
    let r = runner().await;
    browser_line(&r, WEB, 15);
    r
}

/// The owner's browser on `svc`, whose session key has the notice key of the
/// secret `n`: written as an enrollment leaves them, for a test of what is sent.
pub(crate) fn a_browser_with_a_notice_key(svc: &crate::service::Service, n: u8) {
    browsers_with_notice_keys(svc, &[(WEB, n)]);
}

/// As above, for several people's browsers: each device's id and secret.
pub(crate) fn browsers_with_notice_keys(svc: &crate::service::Service, browsers: &[(&str, u8)]) {
    use base64ct::Base64UrlUnpadded;
    let expires = i64::try_from(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()).unwrap() + 24 * 60 * 60;
    let lines: Vec<String> = browsers
        .iter()
        .flat_map(|(device, n)| {
            [
                fence::render(&passkey(15 + n), "Browser", device, Scope::Control, fence::Grant::FarCooler).unwrap(),
                fence::render_session_key(&browser_key(40 + n), "Browser", device, Scope::Control, expires).unwrap(),
            ]
        })
        .collect();
    fence::write(svc.authorized_keys(), fence::AUTHORIZED_KEYS, &lines, &[], fence::Placement::Last).unwrap();
    for (_, n) in browsers {
        let key = ssh_key::PublicKey::from_openssh(&browser_key(40 + n)).unwrap().fingerprint(ssh_key::HashAlg::Sha256).to_string();
        super::super::notice_keys::remember(svc.root_dir(), &svc.store, svc.authorized_keys(), &key, &Base64UrlUnpadded::encode_string(&point(*n))).unwrap();
    }
}

pub(crate) fn session_lines(r: &Runner) -> Vec<Entry> {
    entries(r).into_iter().filter(fence::is_session_key_line).collect()
}

fn enroll(public_key: &str, replaces: &str) -> Request {
    Request {
        method: "client.enroll_session".into(),
        payload: Some(request::Payload::ClientEnrollSession(ClientEnrollSession {
            public_key: public_key.into(),
            label: "Chrome".into(),
            replaces: replaces.into(),
            ..Default::default()
        })),
        ..Default::default()
    }
}

pub(crate) fn revoke(client_id: &str, fingerprint: &str) -> Request {
    Request {
        method: "client.revoke_session".into(),
        payload: Some(request::Payload::ClientRevokeSession(ClientRevokeSession { client_id: client_id.into(), fingerprint: fingerprint.into() })),
        ..Default::default()
    }
}

/// The passkey each browser here holds: `browser_line`'s number for it.
pub(crate) fn passkey_of(id: &str) -> crate::step_up::tests::Device {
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

pub(crate) async fn enrolled(r: &Runner, conn: &RpcFactory, n: u8, replaces: &str) -> BrowserSessionKey {
    let req = signed(r, conn, enroll(&browser_key(n), replaces)).await;
    match call(conn, req).await.expect("a session key enrolled over a passkey login") {
        result::Value::ClientEnrollSession(done) => done.key.expect("the key"),
        other => panic!("{other:?}"),
    }
}

/// A connection as the forced command on `key`'s line makes it: what it says
/// goes through the preamble's own reader.
pub(crate) fn by_key(r: &Runner, key: &BrowserSessionKey) -> RpcFactory {
    let said = SessionPreamble { scope: "control".into(), client: Some(WEB.into()), session_key: Some(word(&key.fingerprint).into()) };
    let peer = crate::sessions::peer_from_preamble(Some(&said)).expect("a peer");
    factory(&r.svc, peer.client_id.as_deref(), peer.scope).with_session_key(said.session_key)
}

pub(crate) fn list() -> Request {
    Request { method: "client.list".into(), ..Default::default() }
}

pub(crate) async fn web_row(conn: &RpcFactory) -> Vec<EnrolledClient> {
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

/// ov-1957: a passkey's row says when it last opened this runner, and a runner
/// it is admitted to but never opened says 0, whatever it did elsewhere.
#[tokio::test]
async fn the_list_says_when_a_passkey_was_last_used_on_this_runner_alone() {
    let (used, unused) = (browser().await, browser().await);
    let before = now_millis();
    let conn = used.conn(WEB);
    let rows = web_row(&conn).await;
    assert!((before..=now_millis()).contains(&rows[0].last_used_at), "{rows:?}");

    let elsewhere = crate::enrollment::list(&unused.svc).await.unwrap();
    let row = elsewhere.items.iter().find(|c| c.client_id == WEB).expect("admitted there too");
    assert!(row.passkey);
    assert_eq!(row.last_used_at, 0);
}

/// ov-1944: the list says when each key was made and when it last logged in,
/// and a revoked key is refused on the next connection while its sibling and
/// the passkey go on.
#[tokio::test]
async fn the_list_says_when_each_key_was_made_and_used_and_a_revoked_one_is_refused_next_time() {
    let _offer = offering().await;
    let r = browser().await;
    let conn = r.conn(WEB);
    let (a, b) = (enrolled(&r, &conn, 40, "").await, enrolled(&r, &conn, 41, "").await);
    let week = 7 * 24 * 60 * 60 * 1000;
    assert_eq!((a.created_at, b.created_at), (a.expires_at - week, b.expires_at - week));

    // Only `a` has logged in.
    let on_a = by_key(&r, &a);
    let rows = web_row(&conn).await;
    let listed = |fp: &str| rows[0].session_keys.iter().find(|k| k.fingerprint == fp).cloned().expect("listed");
    assert!(listed(&a.fingerprint).last_used_at > 0);
    assert_eq!(listed(&b.fingerprint).last_used_at, 0, "b never logged in");
    assert_eq!(refusal(call(&on_a, list()).await), "(served)");

    // Revoked on one browser: that key's next connection is refused, the other's isn't.
    call(&conn, revoke(WEB, &a.fingerprint)).await.expect("revoked");
    assert_ne!(refusal(call(&by_key(&r, &a), list()).await), "(served)");
    assert_eq!(refusal(call(&by_key(&r, &b), list()).await), "(served)");
    let rows = web_row(&conn).await;
    assert_eq!(rows[0].session_keys.iter().map(|k| k.fingerprint.clone()).collect::<Vec<_>>(), vec![b.fingerprint.clone()]);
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

/// ov-2144: a key nobody used for `SESSION_KEY_IDLE_SECS` is refused, counted
/// from the last use kept in `client-last-used.json`, or from its enrollment.
/// Its line goes, so the next login is refused by sshd and asks the passkey.
#[tokio::test]
async fn a_key_unused_too_long_is_refused_and_its_line_goes() {
    let _offer = offering().await;
    let (hour, idle) = (60 * 60, fence::SESSION_KEY_IDLE_SECS);
    // Hours since its enrollment, and since its last use, if it had one.
    for (enrolled_ago, used_ago, served) in [
        (idle - hour, None, true),
        (idle + hour, None, false),
        (5 * 24 * hour, Some(idle - hour), true),
        (5 * 24 * hour, Some(idle + hour), false),
    ] {
        let what = format!("enrolled {enrolled_ago} s ago, used {used_ago:?} s ago");
        let r = browser().await;
        let now = now_millis() / 1000;
        let line = fence::render_session_key(&browser_key(40), "Chrome", WEB, Scope::Control, now - enrolled_ago + fence::SESSION_KEY_LIFE_SECS).unwrap();
        let mut lines: Vec<String> = entries(&r).into_iter().map(|e| e.line).collect();
        lines.push(line.clone());
        write(&r, &lines);
        let key = BrowserSessionKey { fingerprint: read_back(&line).unwrap().fingerprint, ..Default::default() };
        let name = crate::client_last_used::key_name(WEB, &key.fingerprint);
        if let Some(ago) = used_ago {
            crate::client_last_used::note(r.svc.root_dir(), &name, (now - ago) * 1000);
        }
        let conn = by_key(&r, &key);
        assert_eq!(refusal(call(&conn, list()).await) == "(served)", served, "{what}");
        let admitted = factory(&r.svc, Some(WEB), Scope::Control).admit_session_key(Some(word(&key.fingerprint).into())).is_some();
        assert_eq!(admitted, served, "{what}: a refused login gets no hello");
        let noted = crate::client_last_used::all(r.svc.root_dir()).get(&name).copied().unwrap_or(0);
        if served {
            assert!(noted >= now * 1000, "{what}: served, and noted as a use");
            assert_eq!(session_lines(&r).len(), 1, "{what}");
            continue;
        }
        assert!(noted < now * 1000, "{what}: a refused login isn't a use");
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !session_lines(&r).is_empty() && std::time::Instant::now() < until {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(session_lines(&r).is_empty(), "{what}: its line went");
        assert_eq!(refusal(call(&r.conn(WEB), list()).await), "(served)", "{what}: the passkey still opens it");
    }
}

/// ov-2144: Sign Out revokes over the connection the key logged in, which
/// closes after the answer and not before it.
#[tokio::test]
async fn a_key_that_revokes_itself_hears_so_and_then_its_connection_closes() {
    let _offer = offering().await;
    let r = browser().await;
    let key = enrolled(&r, &r.conn(WEB), 40, "").await;
    let (conn, other) = (by_key(&r, &key), by_key(&r, &key));
    call(&conn, revoke(WEB, &key.fingerprint)).await.expect("its own key");
    assert!(session_lines(&r).is_empty());
    assert_ne!(refusal(call(&other, list()).await), "(served)", "the key's other connection closes at once");
    use farcooler_transport::Handler as _;
    assert!(tokio::time::timeout(std::time::Duration::from_millis(50), conn.closed()).await.is_err(), "open for the answer");
    tokio::time::timeout(std::time::Duration::from_secs(10), conn.closed()).await.expect("closed after it");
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
    // In use until now, so it isn't its idle time that ends it.
    crate::client_last_used::note(r.svc.root_dir(), &crate::client_last_used::key_name(WEB, &key.fingerprint), now_millis() - 60_000);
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
    let request = ClientEnrollSession { public_key: browser_key(40), label: "Chrome".into(), replaces: String::new(), notify_key: String::new(), vouch: None };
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

/// What an SSH client signs to log in as `user` with the passkey whose point
/// is `point` (RFC 4252 section 7, PROTOCOL.u2f), on session `session_id`.
fn ssh_login(session_id: &[u8], user: &str, point: &[u8]) -> Vec<u8> {
    let mut key = Vec::new();
    for field in [&b"sk-ecdsa-sha2-nistp256@openssh.com"[..], b"nistp256", point, fence::app_host().as_bytes()] {
        key.extend_from_slice(&(field.len() as u32).to_be_bytes());
        key.extend_from_slice(field);
    }
    let mut out = Vec::new();
    let string = |out: &mut Vec<u8>, field: &[u8]| {
        out.extend_from_slice(&(field.len() as u32).to_be_bytes());
        out.extend_from_slice(field);
    };
    string(&mut out, session_id);
    out.push(50);
    string(&mut out, user.as_bytes());
    string(&mut out, b"ssh-connection");
    string(&mut out, b"publickey");
    out.push(1);
    // As russh and OpenSSH name it: the key's type, not the signature's.
    string(&mut out, b"sk-ecdsa-sha2-nistp256@openssh.com");
    string(&mut out, &key);
    out
}

/// `req` carrying, as its signature, `signer`'s WebAuthn assertion over
/// `data` (ov-1968): the page's sign-in, as the browser answered it.
fn with_login(req: Request, signer: &crate::step_up::tests::Device, data: &[u8], flags: u8, origin: &str) -> Request {
    let challenge = base64ct::Base64UrlUnpadded::encode_string(data);
    let client_data = format!(r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{origin}","crossOrigin":false}}"#).into_bytes();
    let mut auth = {
        use sha2::Digest as _;
        sha2::Sha256::digest(fence::app_host().as_bytes()).to_vec()
    };
    auth.push(flags);
    auth.extend_from_slice(&0u32.to_be_bytes());
    let mut signed = auth.clone();
    {
        use sha2::Digest as _;
        signed.extend_from_slice(&sha2::Sha256::digest(&client_data));
    }
    let step_up = pb::StepUp {
        alg: crate::step_up::ALG_PASSKEY_LOGIN.into(),
        signature: signer.sign(&signed).into(),
        authenticator_data: auth.into(),
        client_data_json: client_data.into(),
        ..Default::default()
    };
    Request { step_up: Some(step_up), ..req }
}

/// ov-1968: the one touch that signs in after a key expired or was revoked
/// also enrolls the next, when the person was verified for it. ov-1948 still
/// holds: nothing without a verified prompt, and each prompt is one key.
#[tokio::test]
async fn a_verified_login_enrolls_the_next_key_with_no_second_prompt() {
    let _offer = offering().await;
    let r = browser().await;
    let conn = r.conn(WEB);
    let origin = format!("https://{}", fence::app_host());
    let me = passkey_of(WEB);
    let naming = |n: u8| farcooler_protocol::login_name("me", &fingerprint_of(&browser_key(n)));
    let login = ssh_login(&[9; 32], &naming(40), &me.public());
    let mine = enroll(&browser_key(40), "");

    // A touch with nobody verified, which is all sshd asks of a login.
    let refused = refusal(call(&conn, with_login(mine.clone(), &me, &login, 0x01, &origin)).await);
    assert!(refused.ends_with("step_up_failed"), "a touch: {refused}");
    // Another page's prompt.
    let refused = refusal(call(&conn, with_login(mine.clone(), &me, &login, 0x05, "https://evil.example")).await);
    assert!(refused.ends_with("step_up_failed"), "another origin: {refused}");
    // Something else the passkey signed verified: a vault prompt's random
    // challenge, or a login with another key's blob.
    let refused = refusal(call(&conn, with_login(mine.clone(), &me, &[7; 32], 0x05, &origin)).await);
    assert!(refused.ends_with("step_up_failed"), "not a login: {refused}");
    let theirs = ssh_login(&[9; 32], &naming(40), &passkey_of("phone-o").public());
    let refused = refusal(call(&conn, with_login(mine.clone(), &me, &theirs, 0x05, &origin)).await);
    assert!(refused.ends_with("step_up_failed"), "another passkey's login: {refused}");
    // Another passkey's signature over this one's login.
    let refused = refusal(call(&conn, with_login(mine.clone(), &passkey_of("phone-o"), &login, 0x05, &origin)).await);
    assert!(refused.ends_with("step_up_failed"), "another signer: {refused}");
    // A login proof claiming a statement too is something else.
    let mut mixed = with_login(mine.clone(), &me, &login, 0x05, &origin);
    mixed.step_up.as_mut().unwrap().nonce = vec![1; 32].into();
    let refused = refusal(call(&conn, mixed).await);
    assert!(refused.ends_with("step_up_failed"), "a statement besides: {refused}");
    // Only for a session key: never for approving a device.
    let refused = refusal(call(&conn, with_login(enroll_req(60, "new", Scope::Read, false, None), &me, &login, 0x05, &origin)).await);
    assert_ne!(refused, "(served)", "a device approved by a login: {refused}");
    assert!(session_lines(&r).is_empty(), "nothing was written");

    // The person verified at sign-in: the key is written, and the login is spent.
    let good = with_login(mine, &me, &login, 0x05, &origin);
    let result::Value::ClientEnrollSession(done) = call(&conn, good.clone()).await.expect("a verified login's key") else { panic!() };
    let key = done.key.expect("the key");
    assert_eq!(session_lines(&r).len(), 1);
    let again = refusal(call(&r.conn(WEB), with_login(enroll(&browser_key(41), ""), &me, &login, 0x05, &origin)).await);
    assert!(again.ends_with("step_up_failed"), "a replay, for another key: {again}");
    let again = refusal(call(&r.conn(WEB), good).await);
    assert!(again.ends_with("challenge_expired"), "a replay: {again}");
    assert_eq!(session_lines(&r).len(), 1);

    // A session key's connection never enrolls one, with a fresh login or not.
    let fresh = ssh_login(&[10; 32], &naming(42), &me.public());
    let refused = refusal(call(&by_key(&r, &key), with_login(enroll(&browser_key(42), ""), &me, &fresh, 0x05, &origin)).await);
    assert!(refused.ends_with("passkey_needed"), "{refused}");
    // A new login renews it.
    let renewed = call(&r.conn(WEB), with_login(enroll(&browser_key(42), &key.fingerprint), &me, &fresh, 0x05, &origin)).await;
    assert!(matches!(renewed, Ok(result::Value::ClientEnrollSession(_))), "{renewed:?}");
    assert_eq!(session_lines(&r).iter().map(|e| e.fingerprint.clone()).collect::<Vec<_>>().len(), 1);
}

/// ov-2148 (the ov-1953 review's S-1a): a verified login enrolls the key it
/// names and no other. A page that waits for one ordinary Connect can't have
/// that signature enroll a key of its own.
#[tokio::test]
async fn a_login_proof_presented_with_another_key_is_refused() {
    let _offer = offering().await;
    let r = browser().await;
    let conn = r.conn(WEB);
    let origin = format!("https://{}", fence::app_host());
    let me = passkey_of(WEB);
    let (mine, theirs) = (browser_key(40), browser_key(41));
    let named = fingerprint_of(&mine);
    let login = ssh_login(&[9; 32], &farcooler_protocol::login_name("me", &named), &me.public());

    let refused = refusal(call(&conn, with_login(enroll(&theirs, ""), &me, &login, 0x05, &origin)).await);
    assert!(refused.ends_with("step_up_failed"), "another key: {refused}");
    // A login that names no key, or doesn't name this one whole, enrolls none.
    let name = farcooler_protocol::login_name("me", &named);
    let others = ["me".to_string(), "me:".into(), name[2..].into(), name[3..].into(), format!("{name}x"), name.replacen(':', ":x:", 1), name[..name.len() - 1].into()];
    for name in others {
        let plain = ssh_login(&[9; 32], &name, &me.public());
        let refused = refusal(call(&conn, with_login(enroll(&mine, ""), &me, &plain, 0x05, &origin)).await);
        assert!(refused.ends_with("step_up_failed"), "a login as {name}: {refused}");
    }
    assert!(session_lines(&r).is_empty(), "nothing was written");

    // None of that spent the login: the key it names is still its to enroll.
    let done = call(&conn, with_login(enroll(&mine, ""), &me, &login, 0x05, &origin)).await;
    assert!(matches!(done, Ok(result::Value::ClientEnrollSession(_))), "{done:?}");
    assert_eq!(session_lines(&r).iter().map(|e| e.fingerprint.clone()).collect::<Vec<_>>(), [named]);
}

fn fingerprint_of(line: &str) -> String {
    ssh_key::PublicKey::from_openssh(line).unwrap().fingerprint(ssh_key::HashAlg::Sha256).to_string()
}

/// What the Android app's sign-in code made (ov-1965): its passkey's line, a
/// verified assertion from `android:apk-key-hash:<its certificate>` over an
/// SSH login for that passkey, its Keystore session key's line, and that
/// key's signature over a reconnect. The app's own test replays the file
/// (services/native/test/signin-fixture.test.mjs), so it is what that code
/// makes today; crates/web reads the same file.
const ANDROID: &str = include_str!("../../../../services/native/test/fixtures/android-signin.json");

/// The same from an iPhone (ov-2053): iOS's client data, whose origin is the
/// app host's own, and a Secure Enclave session key.
const IPHONE: &str = include_str!("../../../../services/native/test/fixtures/ios-signin.json");

/// The fixture's sign-in for this build's app host, and the list that names
/// the fixture's build for it.
fn android() -> (serde_json::Value, String) {
    let all: serde_json::Value = serde_json::from_str(ANDROID).unwrap();
    let case = all["hosts"][fence::app_host()].clone();
    let list = serde_json::json!({ "hosts": { fence::app_host(): [{ "package": all["package"], "sha256_cert_fingerprints": [all["cert"]] }] } });
    (case, list.to_string())
}

fn fixture_bytes(v: &serde_json::Value) -> Vec<u8> {
    Base64::decode_vec(v.as_str().expect("base64")).unwrap()
}

/// The app's login as ov-1968's login proof: `req` carrying its assertion.
fn app_login(req: Request, app: &serde_json::Value) -> Request {
    let step_up = pb::StepUp {
        alg: crate::step_up::ALG_PASSKEY_LOGIN.into(),
        signature: fixture_bytes(&app["signature"]).into(),
        authenticator_data: fixture_bytes(&app["authenticator_data"]).into(),
        client_data_json: fixture_bytes(&app["client_data_json"]).into(),
        ..Default::default()
    };
    Request { step_up: Some(step_up), ..req }
}

/// The app's real output through the runner's own code: `login_proof` reads
/// its assertion as an SSH login for its passkey, and `client.enroll_session`
/// with that login writes its Keystore key beside the passkey's line, once,
/// only while the host lists the app; the key then verifies the app's
/// reconnect signature.
#[tokio::test]
async fn the_android_apps_login_enrolls_its_keystore_key() {
    let _offer = offering().await;
    let (case, list) = android();
    let app = &case["app"];
    let r = runner().await;
    pair_app(&r, app, "Pixel");
    let point = fixture_bytes(&app["passkey_spki"])[26..].to_vec();

    // The proof alone: the session id of the login the app's assertion signed.
    let origins = farcooler_protocol::android_apps::passkey_origins_in(&list, fence::app_host()).unwrap();
    let step_up = app_login(Request::default(), app).step_up.unwrap();
    let named = fingerprint_of(app["session_line"].as_str().unwrap());
    let session_id = crate::step_up::login_proof(&point, &step_up, &named, fence::app_host(), &origins).expect("the app's login proof");
    assert_eq!(session_id, fixture_bytes(&case["inputs"]["session_id"]));
    assert!(crate::step_up::login_proof(&point, &step_up, &named, fence::app_host(), &crate::step_up::app_origins()).is_err(), "the shipped list names no build");

    let session_line = app["session_line"].as_str().unwrap();
    let mine = enroll(session_line, "");
    // The shipped list names no Android build: refused, nothing written.
    let refused = refusal(call(&r.conn(WEB), app_login(mine.clone(), app)).await);
    assert!(refused.ends_with("step_up_failed"), "an unlisted build: {refused}");
    assert!(session_lines(&r).is_empty());

    let _listed = crate::step_up::tests::listing(list);
    enrolls_once_and_reconnects(&r, &case, mine).await;
}

/// The same for an iPhone (ov-2053). iOS writes the app host's own origin, so
/// the runner takes it with no list, exactly as this build shipped; which app
/// may ask is iOS's check alone (services/web `apple-apps.json`).
#[tokio::test]
async fn an_iphones_login_enrolls_its_secure_enclave_key_with_nothing_listed() {
    let _offer = offering().await;
    let all: serde_json::Value = serde_json::from_str(IPHONE).unwrap();
    let case = &all["hosts"][fence::app_host()];
    let app = &case["app"];
    let r = runner().await;
    pair_app(&r, app, "iPhone");
    let point = fixture_bytes(&app["passkey_spki"])[26..].to_vec();
    let step_up = app_login(Request::default(), app).step_up.unwrap();
    let session_id = crate::step_up::login_proof(&point, &step_up, &fingerprint_of(app["session_line"].as_str().unwrap()), fence::app_host(), &crate::step_up::app_origins()).expect("the app's login proof");
    assert_eq!(session_id, fixture_bytes(&case["inputs"]["session_id"]));
    enrolls_once_and_reconnects(&r, case, enroll(app["session_line"].as_str().unwrap(), "")).await;
}

/// Puts the app's passkey on `r` as the web client's line, named `name`.
fn pair_app(r: &Runner, app: &serde_json::Value, name: &str) {
    let line = fence::render(app["passkey_line"].as_str().unwrap(), name, WEB, Scope::Control, fence::Grant::FarCooler).unwrap();
    let lines: Vec<String> = entries(r).into_iter().map(|e| if e.client_id == WEB { line.clone() } else { e.line }).collect();
    write(r, &lines);
}

/// `mine`, carrying the app's login, enrolls the app's session key once, and
/// that key verifies the app's reconnect.
async fn enrolls_once_and_reconnects(r: &Runner, case: &serde_json::Value, mine: Request) {
    use p256::ecdsa::signature::Verifier as _;
    let app = &case["app"];
    let session_line = app["session_line"].as_str().unwrap();
    let done = call(&r.conn(WEB), app_login(mine.clone(), app)).await.expect("the app's login enrolls its key");
    let result::Value::ClientEnrollSession(done) = done else { panic!("{done:?}") };
    let key = done.key.expect("the key");
    let written = session_lines(r);
    assert_eq!(written.len(), 1);
    let expected = fingerprint_of(session_line);
    assert_eq!((written[0].fingerprint.as_str(), key.fingerprint.as_str()), (expected.as_str(), expected.as_str()), "the app's own key");
    assert_eq!(written[0].scope, Scope::Control);
    // Once, and only that key: the same login enrolls nothing more.
    let other = refusal(call(&r.conn(WEB), app_login(enroll(&browser_key(41), ""), app)).await);
    assert!(other.ends_with("step_up_failed"), "another key: {other}");
    let again = refusal(call(&r.conn(WEB), app_login(mine, app)).await);
    assert!(again.ends_with("challenge_expired"), "a replay: {again}");

    // That key (crates/web checks the line is this point's) verifies the
    // app's reconnect: its r then s, as the Keystore's DER became in the app.
    let verifier = p256::ecdsa::VerifyingKey::from_sec1_bytes(&fixture_bytes(&app["session_point"])).unwrap();
    let raw = fixture_bytes(&app["reconnect_signature"]);
    let signature = p256::ecdsa::Signature::from_slice(&raw).unwrap();
    verifier.verify(&fixture_bytes(&case["inputs"]["reconnect"]), &signature).expect("the app's reconnect signature");
}

/// ov-1926: the notice key enrolled beside a session key is what this runner
/// seals a wake's summary to (`push::notice_seal`, whose tests show only that
/// key opens it), and only while the session key lives.
#[tokio::test]
async fn a_notice_key_is_sealed_to_while_its_session_key_lives() {
    let _offer = offering().await;
    let r = browser().await;
    let conn = r.conn(WEB);
    use p256::elliptic_curve::sec1::ToSec1Point as _;
    let mine = p256::SecretKey::from_slice(&[3; 32]).unwrap();
    let point = base64ct::Base64UrlUnpadded::encode_string(mine.public_key().to_sec1_point(false).as_bytes());
    let recipients = || super::super::notice_keys::recipients(r.svc.root_dir(), &r.svc.store, r.svc.authorized_keys(), &crate::people::Person::Owner, 8);
    let mut req = enroll(&browser_key(40), "");
    let Some(request::Payload::ClientEnrollSession(p)) = req.payload.as_mut() else { unreachable!() };
    p.notify_key = point.clone();
    let result::Value::ClientEnrollSession(done) = call(&conn, signed(&r, &conn, req).await).await.expect("enrolled") else { panic!() };
    let key = done.key.expect("the key");

    assert_eq!(recipients(), vec![(key.fingerprint.clone(), mine.public_key())]);

    // A notice key that isn't a P-256 point is refused with its session key.
    let mut bad = enroll(&browser_key(41), "");
    let Some(request::Payload::ClientEnrollSession(p)) = bad.payload.as_mut() else { unreachable!() };
    p.notify_key = "AAAA".into();
    assert!(call(&conn, signed(&r, &conn, bad).await).await.is_err());

    // Revoked: nothing is sealed to it any more.
    call(&conn, revoke(WEB, &key.fingerprint)).await.expect("revoked");
    assert!(recipients().is_empty());
}
