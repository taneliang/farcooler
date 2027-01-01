//! Step-up on the runner (ov-856, slice 3): a signature that covers exactly
//! one request, once, from a key a person approved. Every test goes through
//! `Rpc` the way a phone's connection does, except the clock tests, which
//! call `admit` with the time they want.

use std::sync::Arc;

use farcooler_protocol::v1::{self as pb, Request, Scope, request, result};
use p256::ecdsa::signature::hazmat::PrehashSigner;
use p256::ecdsa::{Signature, SigningKey};
use sha2::{Digest, Sha256};

use super::*;
use crate::step_up_rpc::now_ms;
use farcooler_store::access::Access;
use crate::rpc_people::tests::set;
pub(crate) use crate::rpc_people::tests::{call, factory};

thread_local! {
    /// `proto/android-apps.json` as [`app_origins`] reads it on this test's
    /// thread, in place of the shipped list ([`listing`]).
    pub(crate) static LISTED: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

/// The Android apps list reads as `json` on this thread until the guard drops.
pub(crate) fn listing(json: String) -> impl Drop {
    struct Unlisted;
    impl Drop for Unlisted {
        fn drop(&mut self) {
            LISTED.with(|listed| listed.borrow_mut().take());
        }
    }
    LISTED.with(|listed| *listed.borrow_mut() = Some(json));
    Unlisted
}

pub(crate) fn key(n: u8) -> String {
    use ssh_key::public::{Ed25519PublicKey, KeyData};
    ssh_key::PublicKey::new(KeyData::Ed25519(Ed25519PublicKey([n; 32])), "x").to_openssh().unwrap()
}

pub(crate) fn asking(n: u8, id: &str, scope: Scope) -> pb::ClientEnroll {
    pb::ClientEnroll {
        model: String::new(),
        public_key: key(n),
        label: id.into(),
        client_id: id.into(),
        scope: scope as i32,
        shell_access: false,
        for_teammate: false,
        step_up_key: None,
        teammate: None,
    }
}

/// A device's key, in software, as a Secure Enclave's would sign.
pub(crate) struct Device {
    pub(crate) id: &'static str,
    key: SigningKey,
}

impl Device {
    pub(crate) fn new(id: &'static str, n: u8) -> Device {
        Device { id, key: SigningKey::from_bytes(&[n; 32].into()).unwrap() }
    }

    pub(crate) fn public(&self) -> Vec<u8> {
        self.key.verifying_key().to_sec1_point(false).as_bytes().to_vec()
    }

    pub(crate) fn wire_key(&self, alg: &str) -> pb::StepUpKey {
        pb::StepUpKey { alg: alg.into(), public_key: self.public().into() }
    }

    pub(crate) fn sign(&self, statement: &[u8]) -> Vec<u8> {
        let signature: Signature = self.key.sign_prehash(&Sha256::digest(statement)).unwrap();
        signature.to_der().as_bytes().to_vec()
    }

    /// `req`, carrying a `p256-sha256` step-up made with `nonce`.
    pub(crate) fn step(&self, pin: &str, req: Request, nonce: &[u8]) -> Request {
        let bytes = action_bytes(&req);
        let statement = farcooler_protocol::step_up_statement(pin, self.id, &Sha256::digest(&bytes).into(), nonce);
        let step_up = pb::StepUp {
            action_bytes: bytes.into(),
            alg: ALG_DEVICE.into(),
            nonce: nonce.to_vec().into(),
            host_pin: pin.into(),
            signature: self.sign(&statement).into(),
            ..Default::default()
        };
        Request { step_up: Some(step_up), ..req }
    }

    /// `req`, carrying a passkey's assertion: `flags` the authenticator's,
    /// `count` its counter, `origin` the page's.
    pub(crate) fn assert(&self, pin: &str, req: Request, nonce: &[u8], flags: u8, count: u32, origin: &str) -> Request {
        let bytes = action_bytes(&req);
        let statement = farcooler_protocol::step_up_statement(pin, self.id, &Sha256::digest(&bytes).into(), nonce);
        let challenge = Base64UrlUnpadded::encode_string(&Sha256::digest(&statement));
        let client_data = format!(r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{origin}"}}"#).into_bytes();
        let mut auth = Sha256::digest(farcooler_fence::app_host().as_bytes()).to_vec();
        auth.push(flags);
        auth.extend_from_slice(&count.to_be_bytes());
        let mut signed = auth.clone();
        signed.extend_from_slice(&Sha256::digest(&client_data));
        let step_up = pb::StepUp {
            action_bytes: bytes.into(),
            alg: ALG_WEBAUTHN.into(),
            nonce: nonce.to_vec().into(),
            host_pin: pin.into(),
            signature: self.sign(&signed).into(),
            authenticator_data: auth.into(),
            client_data_json: client_data.into(),
            ..Default::default()
        };
        Request { step_up: Some(step_up), ..req }
    }
}

const UP_UV: u8 = 0x05;

pub(crate) struct Runner {
    pub(crate) _dir: tempfile::TempDir,
    pub(crate) svc: Arc<Service>,
    pub(crate) pin: String,
}

impl Runner {
    pub(crate) fn socket(&self) -> crate::rpc::RpcFactory {
        factory(&self.svc, None, Scope::HostAdmin)
    }

    /// A connection as `id`'s line makes it: `control`.
    pub(crate) fn conn(&self, id: &str) -> crate::rpc::RpcFactory {
        factory(&self.svc, Some(id), Scope::Control)
    }

    /// The device's key, trusted as the socket would.
    pub(crate) fn trust(&self, device: &Device, alg: &str) {
        self.svc.store.put_step_up_key(device.id, alg, &device.public(), true, now_ms()).unwrap();
    }
}

pub(crate) async fn nonce(conn: &crate::rpc::RpcFactory) -> Vec<u8> {
    match call(conn, Request { method: "auth.challenge".into(), ..Default::default() }).await.expect("a challenge") {
        result::Value::AuthChallenge(c) => c.nonce.to_vec(),
        other => panic!("{other:?}"),
    }
}

/// The owner has a control phone and an iPad and a browser; Bob is a Member
/// with a phone and a pad; Carol a Viewer; Dan an Admin with a control phone.
pub(crate) async fn runner() -> Runner {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    std::fs::create_dir_all(&state).unwrap();
    let ssh = dir.path().join("home").join(".ssh");
    std::fs::create_dir_all(&ssh).unwrap();
    std::fs::set_permissions(&ssh, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
    let hostkeys = dir.path().join("etc-ssh");
    std::fs::create_dir_all(&hostkeys).unwrap();
    std::fs::write(hostkeys.join("ssh_host_ed25519_key.pub"), key(90)).unwrap();
    let mut svc = Service::open_in(state).await.unwrap().enrolling_into(ssh.join("authorized_keys"));
    svc.ssh_host_dir = hostkeys;
    let svc = Arc::new(svc);
    crate::access_migration::migrate_at_start(&svc).await;
    for (n, id, scope) in [
        (1, "phone-o", Scope::Control),
        (2, "ipad-o", Scope::Read),
        (3, "web-o", Scope::Control),
        (4, "phone-b", Scope::Control),
        (5, "pad-b", Scope::Read),
        (6, "tv-c", Scope::Read),
        (7, "phone-d", Scope::Control),
        (8, "pad-d", Scope::Control),
    ] {
        crate::enrollment::enroll(&svc, &asking(n, id, scope)).await.unwrap_or_else(|e| panic!("{id}: {e:?}"));
    }
    let socket = factory(&svc, None, Scope::HostAdmin);
    for (handle, devices) in [("bob", &["phone-b", "pad-b"][..]), ("carol", &["tv-c"]), ("dan", &["phone-d", "pad-d"])] {
        call(&socket, set(handle, devices, "", "")).await.unwrap_or_else(|e| panic!("{handle}: {e}"));
    }
    crate::person_access::set_access(&svc, "carol", Access::Viewer, || ()).await.unwrap();
    crate::person_access::set_access(&svc, "dan", Access::Admin, || ()).await.unwrap();
    let pin = host_pins(&svc.ssh_host_dir).remove(0);
    Runner { _dir: dir, svc, pin }
}

pub(crate) fn revoke_req(device: &str, with_added: bool) -> Request {
    Request {
        method: "client.revoke".into(),
        payload: Some(request::Payload::ClientRevoke(pb::ClientRevoke { client_id: device.into(), with_added })),
        ..Default::default()
    }
}

fn remove_req(handle: &str) -> Request {
    Request {
        method: "member.remove".into(),
        payload: Some(request::Payload::MemberRemove(pb::MemberRemove { handle: handle.into() })),
        ..Default::default()
    }
}

pub(crate) fn enroll_req(n: u8, id: &str, scope: Scope, shell: bool, key: Option<pb::StepUpKey>) -> Request {
    let p = pb::ClientEnroll { shell_access: shell, step_up_key: key, ..asking(n, id, scope) };
    Request { method: "client.enroll".into(), payload: Some(request::Payload::ClientEnroll(p)), ..Default::default() }
}

pub(crate) fn lines(r: &Runner) -> Vec<String> {
    farcooler_fence::read(r.svc.authorized_keys(), farcooler_fence::AUTHORIZED_KEYS).unwrap().into_iter().map(|e| e.client_id).collect()
}

pub(crate) fn word(result: std::result::Result<result::Value, String>) -> String {
    result.err().unwrap_or_else(|| "(served)".into())
}

// MARK: - The happy path, and what it does not turn into

/// The owner's `control` phone, with a trusted key, revokes another device
/// with one signed request. The line it holds is `control` throughout: the
/// same phone's unsigned `daemon.shutdown` is refused, and its signed one is
/// refused for taking no step-up (B2: step-up is not `host_admin`).
#[tokio::test]
async fn a_signed_revoke_from_a_control_phone_is_served_and_widens_nothing() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    r.trust(&phone, ALG_DEVICE);
    let conn = r.conn("phone-o");
    let nonce = nonce(&conn).await;
    call(&conn, phone.step(&r.pin, revoke_req("pad-b", false), &nonce)).await.expect("a signed revoke");
    assert!(!lines(&r).contains(&"pad-b".to_string()), "the line is gone");

    let shutdown = Request { method: "daemon.shutdown".into(), ..Default::default() };
    assert!(word(call(&conn, shutdown.clone()).await).starts_with("scope-denied"), "unsigned, still a control line");
    let nonce = self::nonce(&conn).await;
    let stepped = word(call(&conn, phone.step(&r.pin, shutdown, &nonce)).await);
    assert!(stepped.ends_with("step_up_unneeded"), "{stepped}: step-up on a method that takes none");
}

/// A device with a trusted key that doesn't step up for an admin method is
/// refused `step_up_needed`; an owner's device with none keeps what it had.
#[tokio::test]
async fn a_device_with_a_trusted_key_must_step_up() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    r.trust(&phone, ALG_DEVICE);
    let with_key = word(call(&r.conn("phone-o"), revoke_req("pad-b", false)).await);
    assert!(with_key.ends_with("step_up_needed"), "{with_key}");
    // Without a key it is today's rule: revoke is `host_admin`'s, and a
    // control line is refused at the gate.
    let without = word(call(&r.conn("ipad-o"), revoke_req("pad-b", false)).await);
    assert!(without.starts_with("scope-denied"), "{without}");
    assert!(lines(&r).contains(&"pad-b".to_string()));
}

// MARK: - One assertion, one action

/// An assertion is spent by the request it came with: the same request again
/// is refused, and the line it removed stays removed.
#[tokio::test]
async fn a_replayed_assertion_is_refused() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    r.trust(&phone, ALG_DEVICE);
    let conn = r.conn("phone-o");
    let nonce = nonce(&conn).await;
    let signed = phone.step(&r.pin, revoke_req("pad-b", false), &nonce);
    call(&conn, signed.clone()).await.expect("the first");
    // The same bytes to the same connection, and to another one.
    assert!(word(call(&conn, signed.clone()).await).ends_with("challenge_expired"));
    assert!(word(call(&r.conn("phone-o"), signed).await).ends_with("challenge_expired"));
}

/// A signature made for one action doesn't carry another: a different
/// target, a different flag, and a different envelope field are each refused
/// and nothing runs.
#[tokio::test]
async fn an_assertion_is_for_that_action_and_those_arguments() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    r.trust(&phone, ALG_DEVICE);
    let conn = r.conn("phone-o");

    // Signed for pad-b, sent as tv-c.
    let n = nonce(&conn).await;
    let mut swapped = phone.step(&r.pin, revoke_req("pad-b", false), &n);
    swapped.payload = revoke_req("tv-c", false).payload;
    assert!(word(call(&conn, swapped).await).ends_with("step_up_failed"), "wrong action target");

    // Signed without `with_added`, sent with it.
    let n = nonce(&conn).await;
    let mut wider = phone.step(&r.pin, revoke_req("pad-b", false), &n);
    wider.payload = revoke_req("pad-b", true).payload;
    assert!(word(call(&conn, wider).await).ends_with("step_up_failed"), "wrong arguments");

    // Signed for another request's bytes under this one's statement.
    let n = nonce(&conn).await;
    let mut other_bytes = phone.step(&r.pin, revoke_req("pad-b", false), &n);
    let theirs = action_bytes(&revoke_req("tv-c", false));
    other_bytes.step_up.as_mut().unwrap().action_bytes = theirs.into();
    other_bytes.payload = revoke_req("tv-c", false).payload;
    assert!(word(call(&conn, other_bytes).await).ends_with("step_up_failed"), "a signature over other bytes");

    // The envelope is signed too: a precondition added afterwards.
    let n = nonce(&conn).await;
    let mut envelope = phone.step(&r.pin, revoke_req("pad-b", false), &n);
    envelope.idempotency_key = Some("another".into());
    assert!(word(call(&conn, envelope).await).ends_with("step_up_failed"), "the envelope");

    // A field this runner doesn't know, appended to the signed bytes.
    let n = nonce(&conn).await;
    let mut unknown = phone.step(&r.pin, revoke_req("pad-b", false), &n);
    let mut bytes = action_bytes(&revoke_req("pad-b", false));
    bytes.extend_from_slice(&[0x78, 0x01]);
    let statement = farcooler_protocol::step_up_statement(&r.pin, "phone-o", &Sha256::digest(&bytes).into(), &n);
    let step_up = unknown.step_up.as_mut().unwrap();
    step_up.signature = phone.sign(&statement).into();
    step_up.action_bytes = bytes.into();
    assert!(word(call(&conn, unknown).await).ends_with("step_up_failed"), "an unknown field");

    for line in ["pad-b", "tv-c"] {
        assert!(lines(&r).contains(&line.to_string()), "{line} was revoked");
    }
}

/// The host-key pin must be one of this runner's, a nonce must be this
/// session's, and a signature by another device's key is no signature.
#[tokio::test]
async fn the_pin_the_session_and_the_signer_must_all_be_right() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    r.trust(&phone, ALG_DEVICE);
    let conn = r.conn("phone-o");

    let n = nonce(&conn).await;
    let elsewhere = phone.step("SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", revoke_req("pad-b", false), &n);
    assert!(word(call(&conn, elsewhere).await).ends_with("host_pin_mismatch"), "another runner's pin");

    let theirs = nonce(&r.conn("phone-o")).await;
    let borrowed = phone.step(&r.pin, revoke_req("pad-b", false), &theirs);
    assert!(word(call(&conn, borrowed).await).ends_with("challenge_expired"), "a nonce another session asked for");

    let n = nonce(&conn).await;
    let thief = Device::new("phone-o", 12);
    assert!(word(call(&conn, thief.step(&r.pin, revoke_req("pad-b", false), &n)).await).ends_with("step_up_failed"), "another key");

    // A statement for another device id, signed by the right key.
    let n = nonce(&conn).await;
    let other_id = Device { id: "phone-b", key: phone.key.clone() };
    assert!(word(call(&conn, other_id.step(&r.pin, revoke_req("pad-b", false), &n)).await).ends_with("step_up_failed"), "another client id");
    assert!(lines(&r).contains(&"pad-b".to_string()));
}

/// A challenge lives 60 seconds, is spent when taken, and a session holds
/// four: the oldest goes when a fifth is asked.
#[tokio::test]
async fn a_challenge_expires_and_a_session_holds_four() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    r.trust(&phone, ALG_DEVICE);
    let peer = Peer { client_id: Some("phone-o".into()), scope: Scope::Control };
    let session = r.svc.sessions().open(Some("phone-o".into()));
    let t0 = 1_000_000_000_i64;

    let n = session.challenges().issue(t0).unwrap();
    let stale = phone.step(&r.pin, revoke_req("pad-b", false), &n);
    let late = admit(&r.svc, &peer, &session, stale, t0 + CHALLENGE_MS + 1).await;
    assert!(matches!(late, Err(DomainError::Conflict { what: "challenge_expired" })), "{late:?}");

    let n = session.challenges().issue(t0).unwrap();
    let on_time = phone.step(&r.pin, revoke_req("pad-b", false), &n);
    let (executed, stepped) = admit(&r.svc, &peer, &session, on_time, t0 + CHALLENGE_MS).await.expect("at the last moment");
    assert_eq!(executed.method, "client.revoke");
    assert_eq!(stepped.unwrap().device, "phone-o");

    let first = session.challenges().issue(t0).unwrap();
    for _ in 0..LIVE_CHALLENGES {
        session.challenges().issue(t0).unwrap();
    }
    assert!(!session.challenges().take(&first, t0), "the fifth ask dropped the oldest");
}

// MARK: - Keys: trusted, proposed, approved

/// A device proposes its own key and it signs nothing until a person
/// approves it with the six digits the device shows.
#[tokio::test]
async fn a_proposed_key_signs_nothing_until_it_is_approved() {
    let r = runner().await;
    let dan = Device::new("phone-d", 21);
    let conn = r.conn("phone-d");
    let propose = Request {
        method: "client.set_step_up_key".into(),
        payload: Some(request::Payload::ClientSetStepUpKey(pb::ClientSetStepUpKey { client_id: String::new(), key: Some(dan.wire_key(ALG_DEVICE)) })),
        ..Default::default()
    };
    let code = match call(&conn, propose.clone()).await.expect("a proposal") {
        result::Value::StepUpKeyState(s) => {
            assert_eq!(s.state, "proposed");
            s.code
        }
        other => panic!("{other:?}"),
    };
    assert_eq!(code, code_of(ALG_DEVICE, &dan.public()), "the code the device shows is the key's");
    // A proposal signs nothing, so asking again replaces it (and changes its code).
    let again = Request {
        method: "client.set_step_up_key".into(),
        payload: Some(request::Payload::ClientSetStepUpKey(pb::ClientSetStepUpKey { client_id: String::new(), key: Some(Device::new("phone-d", 22).wire_key(ALG_DEVICE)) })),
        ..Default::default()
    };
    match call(&conn, again).await.expect("a second proposal") {
        result::Value::StepUpKeyState(s) => assert_ne!(s.code, code, "a new key, a new code"),
        other => panic!("{other:?}"),
    }
    match call(&conn, propose).await.expect("the first key again") {
        result::Value::StepUpKeyState(s) => assert_eq!(s.code, code),
        other => panic!("{other:?}"),
    }

    let n = nonce(&conn).await;
    let proposed = word(call(&conn, dan.step(&r.pin, remove_req("carol"), &n)).await);
    assert!(proposed.ends_with("key_untrusted"), "{proposed}");
    assert!(r.svc.store.member("carol").is_ok());

    let approve = |code: &str| Request {
        method: "client.approve_step_up".into(),
        payload: Some(request::Payload::ClientApproveStepUp(pb::ClientApproveStepUp { client_id: "phone-d".into(), code: code.into() })),
        ..Default::default()
    };
    // Dan's own other trusted device approves it, stepped up for it.
    let pad = Device::new("pad-d", 23);
    r.trust(&pad, ALG_DEVICE);
    let by_pad = r.conn("pad-d");
    let n = nonce(&by_pad).await;
    assert!(word(call(&by_pad, pad.step(&r.pin, approve("000000"), &n)).await).ends_with("wrong_code"), "the wrong digits");
    assert!(!r.svc.store.step_up_key("phone-d").unwrap().unwrap().trusted);
    let n = nonce(&by_pad).await;
    call(&by_pad, pad.step(&r.pin, approve(&code), &n)).await.expect("Dan's trusted pad approves");

    let n = nonce(&conn).await;
    call(&conn, dan.step(&r.pin, remove_req("carol"), &n)).await.expect("an Admin removes a Viewer with a trusted key");
    assert!(r.svc.store.member("carol").is_err());
}

/// An approval comes from the person's own other trusted device and from no
/// one else's, and a proposal is good for ten minutes.
#[tokio::test]
async fn only_the_same_persons_trusted_device_approves_and_a_proposal_expires() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    r.trust(&phone, ALG_DEVICE);
    let ipad = Device::new("ipad-o", 13);
    let bob = Device::new("pad-b", 14);
    let now = now_ms();
    r.svc.store.put_step_up_key("ipad-o", ALG_DEVICE, &ipad.public(), false, now).unwrap();
    r.svc.store.put_step_up_key("pad-b", ALG_DEVICE, &bob.public(), false, now).unwrap();
    let conn = r.conn("phone-o");
    let approve = |device: &str, key: &Device| Request {
        method: "client.approve_step_up".into(),
        payload: Some(request::Payload::ClientApproveStepUp(pb::ClientApproveStepUp {
            client_id: device.into(),
            code: code_of(ALG_DEVICE, &key.public()),
        })),
        ..Default::default()
    };

    // Unsigned: the owner's phone has a trusted key, so it must step up.
    let unsigned = word(call(&conn, approve("ipad-o", &ipad)).await);
    assert!(unsigned.ends_with("step_up_needed"), "{unsigned}");
    // Bob's pad is another person's.
    let n = nonce(&conn).await;
    let theirs = word(call(&conn, phone.step(&r.pin, approve("pad-b", &bob), &n)).await);
    assert!(theirs.contains("not_yours"), "{theirs}");
    assert!(!r.svc.store.step_up_key("pad-b").unwrap().unwrap().trusted);
    // The owner's iPad is the owner's own.
    let n = nonce(&conn).await;
    call(&conn, phone.step(&r.pin, approve("ipad-o", &ipad), &n)).await.expect("the same person's");
    assert!(r.svc.store.step_up_key("ipad-o").unwrap().unwrap().trusted);

    // Eleven minutes old.
    let web = Device::new("web-o", 15);
    r.svc.store.put_step_up_key("web-o", ALG_DEVICE, &web.public(), false, now - 11 * 60 * 1000).unwrap();
    let n = nonce(&conn).await;
    let old = word(call(&conn, phone.step(&r.pin, approve("web-o", &web), &n)).await);
    assert!(old.ends_with("proposal_expired"), "{old}");
}

/// The runner's own socket from inside a pane is an agent, not a person: it
/// proposes and approves no key.
#[tokio::test]
async fn a_pane_writes_and_approves_no_key() {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    crate::reconcile::repository(&svc, repo).await.unwrap();
    let worktree = svc.store.list_worktrees_for_repository(repo).unwrap().remove(0);
    let agent = svc.create_terminal(worktree.id, "Agent 2", "claude").await.expect("an agent");
    let snapshot = svc.inventory.refresh().await;
    let pid = snapshot.claimants(agent.id).into_iter().next().expect("the agent's pane").stamp.pid as i32;
    let device = Device::new("phone-x", 31);
    let in_pane = factory(&svc, None, Scope::HostAdmin).with_caller_pid(Some(pid));
    let set_key = Request {
        method: "client.set_step_up_key".into(),
        payload: Some(request::Payload::ClientSetStepUpKey(pb::ClientSetStepUpKey { client_id: "phone-x".into(), key: Some(device.wire_key(ALG_DEVICE)) })),
        ..Default::default()
    };
    assert!(word(call(&in_pane, set_key.clone()).await).ends_with("person_only"), "a key from a pane");
    assert!(svc.store.step_up_key("phone-x").unwrap().is_none());
    let person = crate::test_support::Outside::a_person(dir.path(), 6592);
    let outside = factory(&svc, None, Scope::HostAdmin).with_caller_pid(Some(person.pid));
    call(&outside, set_key).await.expect("a person at the socket");
    assert!(!svc.store.step_up_key("phone-x").unwrap().unwrap().trusted, "the socket's key is a proposal (ov-980)");
    let approve = Request {
        method: "client.approve_step_up".into(),
        payload: Some(request::Payload::ClientApproveStepUp(pb::ClientApproveStepUp { client_id: "phone-x".into(), code: code_of(ALG_DEVICE, &device.public()) })),
        ..Default::default()
    };
    assert!(word(call(&in_pane, approve).await).ends_with("person_only"), "an approval from a pane");
}

/// ov-980: a caller the walk takes for a person, on the runner's socket,
/// trusts no key. Its key for another device is a proposal, its approval is
/// refused `presence_needed` (only the Mac app with Touch ID, or a trusted
/// device, approves), and a key its enroll carries is a proposal too. So the
/// ov-974 review's chain ends with no trusted key: a made-up id, its own key
/// and a preamble it wrote by hand take no admin action.
#[tokio::test]
async fn a_walk_only_caller_trusts_no_key() {
    let r = runner().await;
    let socket = r.socket();
    let set_key = |id: &str, device: &Device| Request {
        method: "client.set_step_up_key".into(),
        payload: Some(request::Payload::ClientSetStepUpKey(pb::ClientSetStepUpKey { client_id: id.into(), key: Some(device.wire_key(ALG_DEVICE)) })),
        ..Default::default()
    };
    let approve = |id: &str, device: &Device| Request {
        method: "client.approve_step_up".into(),
        payload: Some(request::Payload::ClientApproveStepUp(pb::ClientApproveStepUp { client_id: id.into(), code: code_of(ALG_DEVICE, &device.public()) })),
        ..Default::default()
    };

    // The owner's own iPad, and an id nobody enrolled.
    let ipad = Device::new("ipad-o", 41);
    let made_up = Device::new("made-up-1", 42);
    for device in [&ipad, &made_up] {
        match call(&socket, set_key(device.id, device)).await.expect("a key from the socket") {
            result::Value::StepUpKeyState(s) => assert_eq!(s.state, "proposed", "{}", device.id),
            other => panic!("{other:?}"),
        }
        let refused = word(call(&socket, approve(device.id, device)).await);
        assert!(refused.ends_with("presence_needed"), "{}: {refused}", device.id);
        assert!(!r.svc.store.step_up_key(device.id).unwrap().unwrap().trusted, "{}", device.id);
    }

    // An enroll from the socket carrying a key: the line, and a proposal.
    let fresh = Device::new("new-o", 43);
    call(&socket, enroll_req(61, "new-o", Scope::Control, false, Some(fresh.wire_key(ALG_DEVICE)))).await.expect("the socket enrolls");
    assert!(!r.svc.store.step_up_key("new-o").unwrap().unwrap().trusted, "an enroll's key from the socket");

    // The chain: the made-up id's own connection, served as if its preamble
    // were admitted (it isn't: `an_unknown_device_gets_no_session`). Its key
    // is a proposal, and signs nothing.
    let conn = r.conn(made_up.id);
    let n = nonce(&conn).await;
    let untrusted = word(call(&conn, made_up.step(&r.pin, revoke_req("pad-b", false), &n)).await);
    assert!(untrusted.ends_with("key_untrusted"), "{untrusted}");
    assert!(lines(&r).contains(&"pad-b".to_string()), "Bob's pad is still there");
}

/// ov-980: a session whose preamble names a device id this runner has no
/// record of is refused, so a made-up id is never anyone's, the owner's
/// least. A real device always has one: a line of ours, Key A or Key B (a
/// Mac's plain line, which the access migration doesn't bind), or, once its
/// line is gone, a revoked mark (it hears its farewell) or a release (it
/// learns it was released). The local socket names no device, and is served.
#[tokio::test]
async fn an_unknown_device_gets_no_session() {
    use farcooler_transport::SessionPreamble;
    let r = runner().await;
    let said = |id: &str| SessionPreamble { scope: "host_admin".into(), client: Some(id.into()), session_key: None };
    // Each from its own relay under sshd (ov-1950), so only the record decides.
    let admitted = |id: &str| {
        let relay = crate::relay_proof::tests::Table::relay(&format!("--client {id} --scope host_admin"));
        crate::sessions::admit_preamble_with(&r.svc, Some(&said(id)), Some(crate::relay_proof::tests::RELAY), &relay, false).map(|p| p.client_id)
    };
    assert_eq!(admitted("made-up-1"), None, "an id nobody enrolled");
    assert_eq!(admitted("phone-o"), Some(Some("phone-o".into())), "the owner's phone, by its line");
    assert!(crate::sessions::admit_preamble(&r.svc, None, None).is_some_and(|p| p.client_id.is_none()), "the local socket");

    // A Mac's plain line, which the access migration leaves unbound.
    call(&r.socket(), enroll_req(62, "mac-o", Scope::HostAdmin, true, None)).await.expect("a Key B line");
    assert_eq!(admitted("mac-o"), Some(Some("mac-o".into())), "a Mac by its plain line");
    // Revoked: its line is gone and it still hears its farewell.
    call(&r.socket(), revoke_req("pad-b", false)).await.expect("revoked");
    assert!(!lines(&r).contains(&"pad-b".to_string()));
    assert_eq!(admitted("pad-b"), Some(Some("pad-b".into())), "a revoked device, to hear its farewell");
    // Released with no line: it learns it was.
    r.svc.store.set_member("erin", "Erin", &["phone-e".into()]).unwrap();
    r.svc.store.remove_member("erin").unwrap();
    assert_eq!(admitted("phone-e"), Some(Some("phone-e".into())), "a released device, to learn it was");
}

/// ov-1950 (the ov-1927 review's M-3): a connection's device and scope are
/// what it proved, not what it wrote. A local caller, this test process,
/// that writes the owner's phone at host_admin is refused: it is no relay
/// under root's sshd. A real relay is served at no more than its device's
/// line, however its own command line asked.
#[tokio::test]
async fn a_socket_claiming_another_device_is_refused() {
    use crate::relay_proof::tests::{RELAY, Table};
    use farcooler_transport::SessionPreamble;
    let r = runner().await;
    let said = |scope: &str, id: &str| SessionPreamble { scope: scope.into(), client: Some(id.into()), session_key: None };

    // The review's path, on the live process table: this process writes the
    // owner's phone. Refused, and so is every other device and scope.
    let me = Some(std::process::id() as i32);
    for (scope, id) in [("host_admin", "phone-o"), ("control", "phone-o"), ("read", "ipad-o"), ("read", "phone-b")] {
        assert!(crate::sessions::admit_preamble(&r.svc, Some(&said(scope, id)), me).is_none(), "{scope} {id} from a local caller");
    }
    assert!(crate::sessions::admit_preamble(&r.svc, Some(&said("read", "phone-o")), None).is_none(), "a caller the kernel wouldn't name");
    // Naming no device is the local socket's own, lowered.
    let local = crate::sessions::admit_preamble(&r.svc, Some(&SessionPreamble { scope: "read".into(), client: None, session_key: None }), me);
    assert!(local.is_some_and(|p| p.client_id.is_none() && p.scope == Scope::Read));

    // phone-o's own relay, with host_admin on a command line its line doesn't
    // carry: served at its line's control.
    let relay = Table::relay("--client phone-o --scope host_admin");
    let peer = crate::sessions::admit_preamble_with(&r.svc, Some(&said("host_admin", "phone-o")), Some(RELAY), &relay, false).expect("its relay");
    assert_eq!((peer.client_id.as_deref(), peer.scope), (Some("phone-o"), Scope::Control));
    // ipad-o's relay can't speak for phone-o.
    let relay = Table::relay("--client ipad-o --scope read");
    assert!(crate::sessions::admit_preamble_with(&r.svc, Some(&said("read", "phone-o")), Some(RELAY), &relay, false).is_none());
    let peer = crate::sessions::admit_preamble_with(&r.svc, Some(&said("read", "ipad-o")), Some(RELAY), &relay, false).expect("as itself");
    assert_eq!((peer.client_id.as_deref(), peer.scope), (Some("ipad-o"), Scope::Read));
}

// MARK: - Who may step up

/// An Admin steps up for what they manage and no further; a Member's key,
/// however trusted, signs no admin action.
#[tokio::test]
async fn an_admin_manages_members_and_a_member_is_no_admin() {
    let r = runner().await;
    let dan = Device::new("phone-d", 21);
    r.trust(&dan, ALG_DEVICE);
    let conn = r.conn("phone-d");
    let n = nonce(&conn).await;
    let owners = word(call(&conn, dan.step(&r.pin, revoke_req("phone-o", false), &n)).await);
    assert!(owners.contains("not_yours"), "{owners}");
    assert!(lines(&r).contains(&"phone-o".to_string()));
    let n = nonce(&conn).await;
    call(&conn, dan.step(&r.pin, revoke_req("pad-b", false), &n)).await.expect("Bob's pad");

    let bob = Device::new("phone-b", 22);
    r.trust(&bob, ALG_DEVICE);
    let conn = r.conn("phone-b");
    let n = nonce(&conn).await;
    let member = word(call(&conn, bob.step(&r.pin, remove_req("carol"), &n)).await);
    assert!(member.contains("not_admin"), "{member}");
    assert!(r.svc.store.member("carol").is_ok());
}

/// B2: a remote device writes no shell line and no `host_admin` line, stepped
/// up or not; its stepped-up enroll of a `control` line trusts the new
/// device's key, and an unsigned one stores it as a proposal (B3).
#[tokio::test]
async fn a_remote_device_writes_no_shell_line_and_trusts_only_what_it_signed_for() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    r.trust(&phone, ALG_DEVICE);
    let conn = r.conn("phone-o");
    let fresh = Device::new("new-o", 41);

    for (what, req) in [
        ("a shell line", enroll_req(50, "shell-o", Scope::HostAdmin, true, None)),
        ("a host_admin line", enroll_req(51, "admin-x", Scope::HostAdmin, false, None)),
    ] {
        let n = nonce(&conn).await;
        let signed = word(call(&conn, phone.step(&r.pin, req.clone(), &n)).await);
        assert!(signed.starts_with("scope-denied"), "{what} signed, from a control line: {signed}");
    }
    // An older Admin phone whose line is `host_admin` is refused too, signed
    // or not (the owner's, in the socket's words: `people_enrolled_tests`).
    let legacy = Device::new("phone-d", 21);
    r.trust(&legacy, ALG_DEVICE);
    let old = factory(&r.svc, Some("phone-d"), Scope::HostAdmin);
    for req in [enroll_req(55, "shell-d", Scope::HostAdmin, true, None), enroll_req(56, "admin-d", Scope::HostAdmin, false, None)] {
        let n = nonce(&old).await;
        let signed = word(call(&old, legacy.step(&r.pin, req, &n)).await);
        assert!(signed.starts_with("not-yours"), "{signed}");
    }
    assert!(!lines(&r).iter().any(|l| ["shell-o", "admin-x", "shell-d", "admin-d"].contains(&l.as_str())));
    // The socket still writes them.
    call(&r.socket(), enroll_req(52, "mac-o", Scope::HostAdmin, true, None)).await.expect("the socket's shell line");

    let n = nonce(&conn).await;
    call(&conn, phone.step(&r.pin, enroll_req(53, "new-o", Scope::Control, false, Some(fresh.wire_key(ALG_DEVICE))), &n)).await.expect("a stepped-up enroll");
    assert!(r.svc.store.step_up_key("new-o").unwrap().unwrap().trusted, "signed for, by the same person");

    // A Member's own enroll needs no step-up, and its key waits.
    let member = factory(&r.svc, Some("phone-b"), Scope::Control);
    let bobs = Device::new("new-b", 42);
    call(&member, enroll_req(54, "new-b", Scope::Control, false, Some(bobs.wire_key(ALG_DEVICE)))).await.expect("a member's own device");
    let row = r.svc.store.step_up_key("new-b").unwrap().unwrap();
    assert!(!row.trusted, "an un-stepped enroll proposes");
    let n = nonce(&member).await;
    let signed = word(call(&member, bobs.step(&r.pin, remove_req("carol"), &n)).await);
    assert!(signed.ends_with("key_untrusted"), "{signed}");
}

/// The runner's own socket takes no step-up.
#[tokio::test]
async fn the_socket_needs_and_takes_no_step_up() {
    let r = runner().await;
    let phone = Device::new("phone-o", 11);
    let socket = r.socket();
    let n = nonce(&socket).await;
    assert!(word(call(&socket, phone.step(&r.pin, revoke_req("pad-b", false), &n)).await).ends_with("step_up_unneeded"));
    call(&socket, revoke_req("pad-b", false)).await.expect("the socket revokes");
}

// MARK: - A browser's passkey

/// A passkey's assertion needs this app's origin and RP ID, a challenge that
/// is the statement's hash, and user presence and verification; a counter may
/// not go back.
#[tokio::test]
async fn a_passkey_assertion_must_be_this_apps_and_verified() {
    let r = runner().await;
    let web = Device::new("web-o", 15);
    r.trust(&web, ALG_WEBAUTHN);
    let conn = r.conn("web-o");
    let host = farcooler_fence::app_host();
    let origin = format!("https://{host}");

    for (what, flags, origin) in [
        ("no user verification", 0x01, origin.as_str()),
        ("no user presence", 0x04, origin.as_str()),
        ("another origin", UP_UV, "https://evil.example"),
    ] {
        let n = nonce(&conn).await;
        let refused = word(call(&conn, web.assert(&r.pin, revoke_req("pad-b", false), &n, flags, 1, origin)).await);
        assert!(refused.ends_with("step_up_failed"), "{what}: {refused}");
    }
    assert!(lines(&r).contains(&"pad-b".to_string()));

    let n = nonce(&conn).await;
    call(&conn, web.assert(&r.pin, revoke_req("pad-b", false), &n, UP_UV, 7, &origin)).await.expect("a verified assertion");
    // The counter went back, and stood still.
    for count in [3, 7] {
        let n = nonce(&conn).await;
        let cloned = word(call(&conn, web.assert(&r.pin, revoke_req("tv-c", false), &n, UP_UV, count, &origin)).await);
        assert!(cloned.ends_with("step_up_replayed"), "counter {count}: {cloned}");
    }
    assert!(lines(&r).contains(&"tv-c".to_string()));
}

/// An assertion made through Android's Credential Manager (ov-1965) says it
/// came from `android:apk-key-hash:<the app's certificate>`, with the app's
/// package after it, as Play services writes it. The runner takes that origin
/// only when the app host's list names the certificate, and every other check
/// still holds.
#[test]
fn an_android_apps_assertion_counts_only_for_a_listed_certificate() {
    let web = Device::new("phone-a", 16);
    let host = farcooler_fence::app_host();
    let print = (0u8..32).map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":");
    let android = farcooler_protocol::android_apps::android_origin(&print).unwrap();
    let listed = vec![format!("https://{host}"), android.clone()];
    let page_only = vec![format!("https://{host}")];
    let pins = vec!["SHA256:pin".to_string()];
    let assertion = |origin: &str, flags: u8| {
        let req = web.assert("SHA256:pin", revoke_req("pad-b", false), &[3; 32], flags, 1, origin);
        let mut step_up = req.step_up.unwrap();
        // Play services' shape: its own key after the origin, signed over.
        let json = String::from_utf8(step_up.client_data_json.to_vec()).unwrap().replace("\"}", "\",\"androidPackageName\":\"dev.farcooler.app\"}");
        let mut signed = step_up.authenticator_data.to_vec();
        signed.extend_from_slice(&Sha256::digest(json.as_bytes()));
        step_up.signature = web.sign(&signed).into();
        step_up.client_data_json = json.into_bytes().into();
        step_up
    };
    let check = |step_up: &pb::StepUp, origins: &[String]| {
        verify(ALG_WEBAUTHN, &web.public(), step_up, &Context { client_id: "phone-a", host_pins: &pins, app_host: host, origins })
    };
    assert_eq!(check(&assertion(&android, UP_UV), &listed).unwrap(), Some(1), "a listed app's verified assertion");
    assert!(check(&assertion(&android, UP_UV), &page_only).is_err(), "an app the host didn't list");
    assert!(check(&assertion(&android, 0x01), &listed).is_err(), "a listed app's, nobody verified");
    let other = farcooler_protocol::android_apps::android_origin(&print.replace("00:", "FF:")).unwrap();
    assert!(check(&assertion(&other, UP_UV), &listed).is_err(), "another certificate");
    // What this build lists: the page, then only what proto/android-apps.json names.
    assert_eq!(app_origins()[0], format!("https://{host}"));

    // The shipped list (ov-2324): a canary runner takes Play's certificate, and
    // neither another certificate nor anything on the production host.
    let shipped = |channel: farcooler_protocol::Channel| farcooler_protocol::android_apps::passkey_origins(channel.app_host());
    let play = farcooler_protocol::android_apps::android_origin(
        "10:F8:66:59:08:06:6C:C4:B8:95:4F:37:E1:A0:33:10:51:AA:3F:61:27:DA:D8:0F:58:AD:3F:D1:FF:E6:C9:70",
    )
    .unwrap();
    let canary = shipped(farcooler_protocol::Channel::Canary);
    assert_eq!(check(&assertion(&play, UP_UV), &canary).unwrap(), Some(1), "the canary app");
    assert!(check(&assertion(&android, UP_UV), &canary).is_err(), "another certificate");
    assert!(check(&assertion(&play, UP_UV), &shipped(farcooler_protocol::Channel::Stable)).is_err(), "the production host");
}

/// Decision 2: a browser's passkey takes access away and adds none. It
/// revokes and removes; it enrolls, approves and proposes nothing, and its
/// refusal leaves everything where it was.
#[tokio::test]
async fn a_browser_attempts_only_defensive_actions() {
    let r = runner().await;
    let web = Device::new("web-o", 15);
    r.trust(&web, ALG_WEBAUTHN);
    let conn = r.conn("web-o");
    let origin = format!("https://{}", farcooler_fence::app_host());
    let before = lines(&r);
    let fresh = Device::new("evil-o", 43);
    let approve = Request {
        method: "client.approve_step_up".into(),
        payload: Some(request::Payload::ClientApproveStepUp(pb::ClientApproveStepUp { client_id: "ipad-o".into(), code: "000000".into() })),
        ..Default::default()
    };
    let mut count = 0;
    for (what, req) in [
        ("an enroll", enroll_req(60, "evil-o", Scope::Control, false, Some(fresh.wire_key(ALG_DEVICE)))),
        ("an approval", approve),
        ("a member's change", set("dan", &["pad-b"], "", "")),
    ] {
        count += 1;
        let n = nonce(&conn).await;
        let refused = word(call(&conn, web.assert(&r.pin, req, &n, UP_UV, count, &origin)).await);
        assert!(refused.ends_with("defensive_only"), "{what}: {refused}");
    }
    assert_eq!(lines(&r), before, "nothing was written");
    assert!(r.svc.store.step_up_key("evil-o").unwrap().is_none());

    // And it can't propose a key either.
    let propose = Request {
        method: "client.set_step_up_key".into(),
        payload: Some(request::Payload::ClientSetStepUpKey(pb::ClientSetStepUpKey { client_id: String::new(), key: Some(web.wire_key(ALG_WEBAUTHN)) })),
        ..Default::default()
    };
    let refused = word(call(&conn, propose).await);
    assert!(refused.ends_with("defensive_only") || refused.ends_with("key_exists"), "{refused}");

    // What it may do.
    let n = nonce(&conn).await;
    call(&conn, web.assert(&r.pin, remove_req("carol"), &n, UP_UV, 99, &origin)).await.expect("a browser removes a person");
    assert!(r.svc.store.member("carol").is_err());
}

/// Makes `id`'s line a browser's passkey line on a `host_admin` Key A line, as
/// `fence::render` writes it.
pub(crate) fn make_browser(r: &Runner, id: &str) {
    let blob = if farcooler_fence::app_host() == "app.farcooler.com" {
        "AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTZAb3BlbnNzaC5jb20AAAAIbmlzdHAyNTYAAABBBGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfUAAAARYXBwLmZhcmNvb2xlci5jb20="
    } else {
        "AAAAInNrLWVjZHNhLXNoYTItbmlzdHAyNTZAb3BlbnNzaC5jb20AAAAIbmlzdHAyNTYAAABBBGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfUAAAAYYXBwLmNhbmFyeS5mYXJjb29sZXIuY29t"
    };
    let passkey = farcooler_fence::render(&format!("sk-ecdsa-sha2-nistp256@openssh.com {blob} webauthn@browser"), "Browser", id, Scope::HostAdmin, farcooler_fence::Grant::FarCooler).expect("a passkey line");
    let path = r.svc.authorized_keys();
    let kept: Vec<String> = farcooler_fence::read(path, farcooler_fence::AUTHORIZED_KEYS).unwrap().into_iter().map(|e| if e.client_id == id { passkey.clone() } else { e.line }).collect();
    farcooler_fence::write(path, farcooler_fence::AUTHORIZED_KEYS, &kept, &[], farcooler_fence::Placement::Last).unwrap();
    r.svc.store.set_device_cap(id, None).unwrap(); // the owner's line, held to nothing below `host_admin`
}

/// A browser has no key to ask for and can never register one, so it has no
/// transition: with no step-up it is refused every admin action that isn't
/// defensive, and allowed the ones that are. A phone with no key is not.
#[tokio::test]
async fn a_keyless_browser_may_only_take_access_away() {
    let r = runner().await;
    make_browser(&r, "web-o");
    // A `host_admin` line is where a keyless device does admin today.
    let conn = factory(&r.svc, Some("web-o"), Scope::HostAdmin);
    let before = lines(&r);
    let refused = word(call(&conn, enroll_req(61, "new-o", Scope::Control, false, None)).await);
    assert!(refused.ends_with("defensive_only"), "{refused}");
    let refused = word(call(&conn, set("dan", &["pad-b"], "", "")).await);
    assert!(refused.ends_with("defensive_only"), "{refused}");
    assert_eq!(lines(&r), before, "nothing was written");

    call(&conn, revoke_req("pad-b", false)).await.expect("a keyless browser revokes");
    assert!(!lines(&r).contains(&"pad-b".to_string()));
    call(&conn, remove_req("carol")).await.expect("a keyless browser removes a person");
}

/// A browser with a valid passkey step-up for the exact action is served.
#[tokio::test]
async fn a_browser_with_a_step_up_for_that_action_is_served() {
    let r = runner().await;
    make_browser(&r, "web-o");
    let web = Device::new("web-o", 15);
    r.trust(&web, ALG_WEBAUTHN);
    let conn = r.conn("web-o");
    let origin = format!("https://{}", farcooler_fence::app_host());
    let n = nonce(&conn).await;
    call(&conn, web.assert(&r.pin, revoke_req("pad-b", false), &n, UP_UV, 1, &origin)).await.expect("a stepped-up browser");
    assert!(!lines(&r).contains(&"pad-b".to_string()));
}

// MARK: - The verifiers alone

/// A challenge is 32 random bytes, and two are never alike.
#[test]
fn challenges_are_random() {
    let c = Challenges::default();
    let (a, b) = (c.issue(0).unwrap(), c.issue(0).unwrap());
    assert_ne!(a, b);
    assert_ne!(a, [0; 32]);
}

/// A key is a P-256 point in a known algorithm and nothing else.
#[test]
fn only_a_p256_point_in_a_known_algorithm_is_a_key() {
    let good = Device::new("x", 5).public();
    assert!(check_key(ALG_DEVICE, &good).is_ok());
    assert!(check_key(ALG_WEBAUTHN, &good).is_ok());
    assert!(check_key("rsa", &good).is_err());
    assert!(check_key(ALG_DEVICE, &good[..64]).is_err());
    assert!(check_key(ALG_DEVICE, &[4; 65]).is_err(), "not on the curve");
    assert_eq!(code_of(ALG_DEVICE, &good).len(), 6);
    assert_ne!(code_of(ALG_DEVICE, &good), code_of(ALG_WEBAUTHN, &good), "the algorithm is part of the key");
}

/// ov-982: each enrollment records how it was paired, and the owner's list
/// says so with when. The socket's enroll that isn't the app is `terminal`;
/// a device's own enroll is `device`, naming it; the app's own pairing is
/// `app` (its code signature can't be had in a test, so its caller is built
/// here); a device paired before any of this says nothing.
#[tokio::test]
async fn each_device_says_how_and_when_it_was_paired() {
    use farcooler_store::device_added_by::PairedVia;
    let r = runner().await;
    call(&r.socket(), enroll_req(63, "cli-o", Scope::Control, false, None)).await.expect("from a terminal");
    let phone = Device::new("phone-o", 64);
    r.trust(&phone, ALG_DEVICE);
    let conn = r.conn("phone-o");
    let n = nonce(&conn).await;
    call(&conn, phone.step(&r.pin, enroll_req(65, "pad-o", Scope::Control, false, None), &n)).await.expect("by the owner's phone");
    // An owner device from before any enroller was recorded.
    r.svc.store.bind_owner_device("old-o", None).unwrap();

    let rows = crate::access_migration::device_access(&r.svc.store, None, now_ms()).unwrap();
    let row = |id: &str| rows.iter().find(|d| d.client_id == id).unwrap_or_else(|| panic!("{id}")).clone();
    let (cli, pad, old) = (row("cli-o"), row("pad-o"), row("old-o"));
    assert_eq!((cli.paired_via.as_str(), cli.paired_by.as_str()), ("terminal", ""));
    assert!(cli.paired_at > 0);
    assert_eq!((pad.paired_via.as_str(), pad.paired_by.as_str()), ("device", "phone-o"));
    assert!(pad.paired_at >= cli.paired_at);
    assert_eq!((old.paired_via.as_str(), old.paired_at), ("", 0), "paired before it was recorded");

    let session = r.svc.sessions().open(None);
    let local = crate::enrollment::Caller::new(session, Scope::HostAdmin);
    assert_eq!(crate::enrollment::Caller::paired_via(Some(&local)), PairedVia::Terminal);
    assert_eq!(crate::enrollment::Caller::paired_via(Some(&local.clone().with_via_app(true))), PairedVia::App);
    assert_eq!(crate::enrollment::Caller::paired_via(None), PairedVia::Terminal, "in-process");
}

/// ov-989: the model a device said at pairing is kept beside it, cleaned to one short printable line, and
/// the owner's list carries it. Key B's call, which says none, leaves what Key A's said; a device that
/// never said has none.
#[tokio::test]
async fn the_model_a_device_said_at_pairing_reaches_the_owners_list() {
    let r = runner().await;
    let said = |n: u8, id: &str, model: &str| {
        let mut req = enroll_req(n, id, Scope::Control, false, None);
        if let Some(request::Payload::ClientEnroll(p)) = req.payload.as_mut() {
            p.model = model.into();
        }
        req
    };
    call(&r.socket(), said(71, "pad-m", "iPhone 17 Pro")).await.expect("a phone that says its model");
    call(&r.socket(), said(72, "odd-m", "Pixel\n  9\u{202e}Pro")).await.expect("one that says something odd");
    call(&r.socket(), said(73, "mute-m", "")).await.expect("one that says none");

    let rows = crate::access_migration::device_access(&r.svc.store, None, now_ms()).unwrap();
    let model = |id: &str| rows.iter().find(|d| d.client_id == id).unwrap_or_else(|| panic!("{id}")).model.clone();
    assert_eq!(model("pad-m"), "iPhone 17 Pro");
    assert_eq!(model("odd-m"), "Pixel 9Pro", "no line break, no reordering");
    assert_eq!(model("mute-m"), "");
}

// MARK: - A first key on a runner with no Mac app (ov-988)

/// ov-988: on a runner with no Mac app, the owner's phone trusts its own key
/// with the first-key code the installer showed on another computer. Only the
/// owner's own enrolled device, signing with the key it proposed, with the
/// code, and only once: a made-up device, the socket, a wrong code, a second
/// use and a runner that already trusts a key of the owner's are refused.
#[tokio::test]
async fn a_first_key_code_trusts_the_owners_phone_once() {
    let r = runner().await;
    let code = crate::first_key::code();
    assert_eq!(crate::first_key::keep(r.svc.root_dir(), &crate::first_key::hash_of(&code)).unwrap(), crate::first_key::Kept::Kept);
    let first = |id: &str, code: &str| Request {
        method: "client.approve_step_up".into(),
        payload: Some(request::Payload::ClientApproveStepUp(pb::ClientApproveStepUp { client_id: id.into(), code: code.into() })),
        ..Default::default()
    };
    let propose = |device: &Device| Request {
        method: "client.set_step_up_key".into(),
        payload: Some(request::Payload::ClientSetStepUpKey(pb::ClientSetStepUpKey { client_id: String::new(), key: Some(device.wire_key(ALG_DEVICE)) })),
        ..Default::default()
    };

    // A made-up device, served as if its preamble were admitted, with the
    // right code and its own key: it has no line, so it is nobody's phone.
    let made_up = Device::new("made-up-2", 51);
    let conn = r.conn(made_up.id);
    call(&conn, propose(&made_up)).await.expect("a proposal");
    let n = nonce(&conn).await;
    let refused = word(call(&conn, made_up.step(&r.pin, first(made_up.id, &code), &n)).await);
    assert!(refused.contains("not_yours"), "a made-up device: {refused}");
    assert!(!r.svc.store.step_up_key(made_up.id).unwrap().unwrap().trusted);

    // The socket, with the code: nobody is present there.
    let phone = Device::new("phone-o", 52);
    let conn = r.conn("phone-o");
    call(&conn, propose(&phone)).await.expect("the phone proposes its key");
    let socket = word(call(&r.socket(), first("phone-o", &code)).await);
    assert!(socket.ends_with("presence_needed"), "the socket: {socket}");

    // A Member's phone is not the owner's.
    let bob = Device::new("phone-b", 53);
    let by_bob = r.conn("phone-b");
    call(&by_bob, propose(&bob)).await.expect("Bob proposes");
    let n = nonce(&by_bob).await;
    let member = word(call(&by_bob, bob.step(&r.pin, first("phone-b", &code), &n)).await);
    assert!(member.contains("not_yours"), "a Member's phone: {member}");

    // Unsigned, and signed by another key: the code alone trusts nothing.
    let unsigned = word(call(&conn, first("phone-o", &code)).await);
    assert!(unsigned.ends_with("step_up_needed"), "unsigned: {unsigned}");
    let n = nonce(&conn).await;
    let forged = word(call(&conn, Device::new("phone-o", 54).step(&r.pin, first("phone-o", &code), &n)).await);
    assert!(forged.ends_with("step_up_failed"), "another key's signature: {forged}");

    // A wrong code.
    let n = nonce(&conn).await;
    let wrong = word(call(&conn, phone.step(&r.pin, first("phone-o", &crate::first_key::code()), &n)).await);
    assert!(wrong.ends_with("first_key_wrong"), "a wrong code: {wrong}");
    assert!(!r.svc.store.step_up_key("phone-o").unwrap().unwrap().trusted);

    // The owner's phone, its own key, the code, typed as a person would.
    let typed = code.to_lowercase().replace('-', " ");
    let n = nonce(&conn).await;
    call(&conn, phone.step(&r.pin, first("phone-o", &typed), &n)).await.expect("the owner's phone with the code");
    assert!(r.svc.store.step_up_key("phone-o").unwrap().unwrap().trusted);
    assert_eq!(r.svc.store.step_up_vouched_by("phone-o").unwrap().as_deref(), Some(crate::first_key::VOUCHER), "the owner was there");

    // A second device with the same code: a key of the owner's is trusted now.
    let other = Device::new("web-o", 55);
    let by_other = r.conn("web-o");
    call(&by_other, propose(&other)).await.expect("the owner's other device proposes");
    let n = nonce(&by_other).await;
    let taken = word(call(&by_other, other.step(&r.pin, first("web-o", &code), &n)).await);
    assert!(taken.ends_with("first_key_taken"), "once a key is trusted: {taken}");

    // And with that key gone, the code is still spent.
    call(&r.socket(), revoke_req("phone-o", false)).await.expect("the phone is revoked");
    assert!(r.svc.store.step_up_key("phone-o").unwrap().is_none());
    let n = nonce(&by_other).await;
    let spent = word(call(&by_other, other.step(&r.pin, first("web-o", &code), &n)).await);
    assert!(spent.ends_with("first_key_wrong"), "a second use: {spent}");
    assert!(!r.svc.store.step_up_key("web-o").unwrap().unwrap().trusted);
    assert_eq!(crate::first_key::keep(r.svc.root_dir(), &crate::first_key::hash_of(&crate::first_key::code())).unwrap(), crate::first_key::Kept::Used, "a spent code is never replaced");
}

/// ov-988 review B1: the code trusts the key that signed, never one swapped
/// in since. The socket replaces a proposal for any id, so between the
/// phone's signature being checked and its key being trusted an agent's key
/// could be what's stored. That's refused, nothing is trusted, and the code
/// isn't spent: the owner, asking again, is trusted.
#[tokio::test]
async fn a_first_key_code_trusts_only_the_key_that_signed() {
    let r = runner().await;
    let code = crate::first_key::code();
    crate::first_key::keep(r.svc.root_dir(), &crate::first_key::hash_of(&code)).unwrap();
    let phone = Device::new("phone-o", 57);
    let agent = Device::new("phone-o", 58);
    r.svc.store.put_step_up_key("phone-o", ALG_DEVICE, &phone.public(), false, now_ms()).unwrap();
    // The phone's signature was checked against its own key...
    let signed = Stepped { method: "client.approve_step_up".into(), digest: [0; 32], device: "phone-o".into(), browser: false, key: phone.public() };
    // ...and then the socket swapped the agent's in.
    r.svc.store.put_step_up_key("phone-o", ALG_DEVICE, &agent.public(), false, now_ms()).unwrap();
    let swapped = crate::first_key::trust(&r.svc, "phone-o", Some(&signed), &code).await;
    assert!(matches!(swapped, Err(DomainError::Conflict { what: "key_changed" })), "{swapped:?}");
    let stored = r.svc.store.step_up_key("phone-o").unwrap().unwrap();
    assert!(!stored.trusted, "the agent's key was trusted with the owner's code");
    assert!(r.svc.root_dir().join(crate::first_key::FILE).exists(), "the code wasn't spent on a refusal");

    // The phone proposes again, and the same code trusts its key.
    r.svc.store.put_step_up_key("phone-o", ALG_DEVICE, &phone.public(), false, now_ms()).unwrap();
    crate::first_key::trust(&r.svc, "phone-o", Some(&signed), &code).await.expect("the phone's own key");
    let stored = r.svc.store.step_up_key("phone-o").unwrap().unwrap();
    assert!(stored.trusted && stored.public_key == phone.public());
}

/// ov-988: with no code on the runner, the phone is told so.
#[tokio::test]
async fn with_no_first_key_code_a_phone_is_refused() {
    let r = runner().await;
    let phone = Device::new("phone-o", 56);
    let conn = r.conn("phone-o");
    call(&conn, Request {
        method: "client.set_step_up_key".into(),
        payload: Some(request::Payload::ClientSetStepUpKey(pb::ClientSetStepUpKey { client_id: String::new(), key: Some(phone.wire_key(ALG_DEVICE)) })),
        ..Default::default()
    }).await.expect("a proposal");
    let n = nonce(&conn).await;
    let req = Request {
        method: "client.approve_step_up".into(),
        payload: Some(request::Payload::ClientApproveStepUp(pb::ClientApproveStepUp { client_id: "phone-o".into(), code: crate::first_key::code() })),
        ..Default::default()
    };
    let none = word(call(&conn, phone.step(&r.pin, req, &n)).await);
    assert!(none.ends_with("first_key_wrong"), "{none}");
}

/// Ov-1020: a Control device cannot mint runner authority with the actual
/// dispatcher, and even an admin must perform the ceremony's own step-up.
#[tokio::test]
async fn ceremony_authority_requires_live_admin_and_attests_the_authenticated_key() {
    let r = runner().await;
    std::fs::set_permissions(r.svc.root_dir(), std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
    let secret = farcooler_ceremony::ReplyKey::generate();
    let mut offer = farcooler_ceremony::offer("Browser", "bob", &key(42), None);
    offer.reply_key = Some(secret.public().into());
    let req = Request { method: "ceremony.authority".into(), payload: Some(request::Payload::CeremonyAuthority(
        pb::CeremonyAuthorityRequest { offer: farcooler_ceremony::encode_offer(&offer) })), ..Default::default() };
    let conn = r.conn("phone-o");
    assert!(word(call(&conn, req.clone()).await).starts_with("scope-denied"));
    let phone = Device::new("phone-o", 51);
    r.trust(&phone, ALG_DEVICE);
    assert!(word(call(&conn, req.clone()).await).contains("step_up_needed"));
    let n = nonce(&conn).await;
    let result::Value::CeremonyAuthority(a) = call(&conn, phone.step(&r.pin, req.clone(), &n)).await.unwrap() else { panic!("authority") };
    assert_eq!(a.device, farcooler_ceremony::fingerprint(&key(1)).unwrap());
    let sig = ssh_key::SshSig::from_pem(a.signature).unwrap();
    ssh_key::PublicKey::from_openssh(&a.runner_key).unwrap().verify(
        farcooler_ceremony::signed::RUNNER_NAMESPACE,
        &farcooler_ceremony::signed::authority_statement(&offer, &a.device), &sig).unwrap();
    let member = Device::new("phone-b", 52);
    r.trust(&member, ALG_DEVICE);
    let conn = r.conn("phone-b");
    let n = nonce(&conn).await;
    assert!(call(&conn, member.step(&r.pin, req.clone(), &n)).await.is_err());
    // The socket cannot manufacture a named device's attestation.
    assert!(call(&r.socket(), req).await.is_err());
}

/// ov-2153: the Mac app is gone, so nothing registers its key any more. It was
/// the one way a trusted key was replaced with nobody told.
#[tokio::test]
async fn the_gone_mac_apps_key_is_not_registered() {
    let r = runner().await;
    let request = Request {
        method: "client.set_step_up_key".into(),
        payload: Some(request::Payload::ClientSetStepUpKey(pb::ClientSetStepUpKey {
            client_id: LOCAL_APP.into(),
            key: Some(Device::new(LOCAL_APP, 33).wire_key(ALG_DEVICE)),
        })),
        ..Default::default()
    };
    assert_eq!(word(call(&r.socket(), request).await), "not-yours:not_yours");
    assert!(r.svc.store.step_up_key(LOCAL_APP).unwrap().is_none(), "not even as a proposal");
}
