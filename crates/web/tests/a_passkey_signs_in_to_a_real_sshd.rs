//! The browser's passkey login, through this crate's own SSH client and
//! signer, against a real sshd (ov-767 acceptance 1).
//!
//! The in-process russh server the other tests use can't verify a
//! `webauthn-sk` signature, and only sshd's verdict counts anyway: it rebuilds
//! the signed data and the RP ID hash on its own and logs the key type it
//! accepted. So this stands up `/usr/sbin/sshd` on a loopback port, as
//! `crates/daemon/tests/it/real_sshd` does, with an `authorized_keys` holding the
//! line `passkey::public_line` makes, and signs in with `ssh::connect` and
//! `passkey::PasskeySigner` over a software passkey (`soft_passkey`).
//!
//! What the line looks like once the fence writes it, forced command and all,
//! is ov-765's test (`a_real_sshd_admits_a_passkey.rs`). What this adds is the
//! browser's half: the key line and the signature this crate makes are ones
//! sshd takes, at one touch per connection, and a false one is refused.

mod soft_passkey;
#[path = "support/real_sshd.rs"]
mod real_sshd;

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::sync::atomic::Ordering;

use farcooler_web::error::WebError;
use farcooler_web::passkey::{self, Assertion, Authenticate, PasskeySigner};
use farcooler_web::ssh::{self, SignError};
use russh::keys::HashAlg;
use real_sshd::{Sshd, user};
use soft_passkey::{SoftPasskey, Tamper};

async fn sign_in(sshd: &Sshd, passkey: &SoftPasskey, line: &str) -> Result<ssh::Connection, WebError> {
    let stream = tokio::net::TcpStream::connect(("127.0.0.1", sshd.port)).await.unwrap();
    let mut signer = PasskeySigner(passkey.authenticator());
    ssh::connect(stream, &sshd.host_key, &user(), line, &mut signer).await
}

/// A fresh passkey's line admits it, sshd logs it as `ECDSA-SK`, and each of
/// eight more connections costs exactly one touch.
#[tokio::test(flavor = "current_thread")]
async fn a_passkey_signs_in_once_per_connection_and_sshd_logs_ecdsa_sk() {
    let passkey = SoftPasskey::new();
    let line = passkey::public_line(&passkey.spki(), "farcooler-web").unwrap();
    assert!(line.starts_with("sk-ecdsa-sha2-nistp256@openssh.com "), "{line}");
    let sshd = Sshd::start(&line, "ok");

    let first = sign_in(&sshd, &passkey, &line).await.expect("sshd admits the passkey");
    drop(first);
    let log = sshd.log_saying("ECDSA-SK").await;
    assert!(
        log.lines().any(|l| l.contains("Accepted publickey") && l.contains("ECDSA-SK")),
        "sshd did not log an ECDSA-SK login:\n{log}"
    );
    assert_eq!(passkey.touches.load(Ordering::SeqCst), 1, "the first connection cost more than one touch");

    for reconnect in 1..=8 {
        let connection = sign_in(&sshd, &passkey, &line).await.expect("a reconnect");
        drop(connection);
        assert_eq!(passkey.touches.load(Ordering::SeqCst), 1 + reconnect, "reconnect {reconnect}");
    }
}

/// A signature with one bit of `s` flipped passes every check the browser
/// can make, and sshd refuses it: the success above is sshd's verdict, not a
/// line that admits anything.
#[tokio::test(flavor = "current_thread")]
async fn a_false_signature_is_refused_by_sshd() {
    let passkey = SoftPasskey::with(Tamper::FlipS);
    let line = passkey::public_line(&passkey.spki(), "farcooler-web").unwrap();
    let sshd = Sshd::start(&line, "flip");
    match sign_in(&sshd, &passkey, &line).await {
        Err(WebError::KeyRejected) => {}
        other => panic!("a false signature was not refused by sshd: {:?}", other.map(|_| ())),
    }
    let log = sshd.log_saying("Failed publickey").await;
    assert!(log.contains("Failed publickey"), "sshd did not log the refusal:\n{log}");
}

/// What a captured login is worth in another session: nothing. The passkey
/// signed the first session's user-auth data, which starts with that
/// session's id. Offered again in a second session, the browser's encoder
/// refuses it before sending (its challenge isn't this login's), and sent
/// anyway, as an attacker would, sshd refuses it.
#[tokio::test(flavor = "current_thread")]
async fn a_captured_assertion_is_refused_in_another_session() {
    let passkey = SoftPasskey::new();
    let line = passkey::public_line(&passkey.spki(), "farcooler-web").unwrap();
    let sshd = Sshd::start(&line, "replay");

    // Session one, signed in, with what the passkey handed back kept.
    let captured: Kept = Arc::default();
    let stream = tokio::net::TcpStream::connect(("127.0.0.1", sshd.port)).await.unwrap();
    let mut capturing = PasskeySigner(Capture { passkey: passkey.authenticator(), kept: captured.clone() });
    drop(ssh::connect(stream, &sshd.host_key, &user(), &line, &mut capturing).await.expect("the first session"));
    let (data, assertion) = captured.lock().unwrap().clone().expect("an assertion was made");

    // Session two, through the browser's signer: refused before it is sent.
    let stream = tokio::net::TcpStream::connect(("127.0.0.1", sshd.port)).await.unwrap();
    let mut replaying = PasskeySigner(Replay(assertion.clone()));
    match ssh::connect(stream, &sshd.host_key, &user(), &line, &mut replaying).await {
        Err(WebError::Signer(why)) => assert!(why.contains("other than this login"), "{why}"),
        other => panic!("a replayed assertion was not refused by the browser: {:?}", other.map(|_| ())),
    }

    // Session two again, the captured signature sent as is: sshd refuses it.
    let blob = passkey::signature_blob(&data, &assertion).unwrap();
    let stream = tokio::net::TcpStream::connect(("127.0.0.1", sshd.port)).await.unwrap();
    match ssh::connect(stream, &sshd.host_key, &user(), &line, &mut Raw(blob)).await {
        Err(WebError::KeyRejected) => {}
        other => panic!("sshd took a replayed signature: {:?}", other.map(|_| ())),
    }
    let log = sshd.log_saying("Failed publickey").await;
    assert!(log.contains("Failed publickey"), "sshd did not log the refusal:\n{log}");
}

/// The data a passkey was asked to sign, and what it answered.
type Kept = Arc<Mutex<Option<(Vec<u8>, Assertion)>>>;

/// An authenticator that keeps what it was asked and what it answered.
struct Capture {
    passkey: soft_passkey::Soft,
    kept: Kept,
}

impl Authenticate for Capture {
    fn assert(&mut self, challenge: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Assertion, SignError>> + Send>> {
        let asking = self.passkey.assert(challenge.clone());
        let kept = self.kept.clone();
        Box::pin(async move {
            let assertion = asking.await?;
            *kept.lock().unwrap() = Some((challenge, assertion.clone()));
            Ok(assertion)
        })
    }
}

/// An authenticator that answers every ask with one captured assertion.
struct Replay(Assertion);

impl Authenticate for Replay {
    fn assert(&mut self, _challenge: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Assertion, SignError>> + Send>> {
        let assertion = self.0.clone();
        Box::pin(async move { Ok(assertion) })
    }
}

/// russh's signer sending a fixed signature blob after whatever it is asked
/// to sign, as an attacker holding a captured one would.
struct Raw(Vec<u8>);

impl russh::Signer for Raw {
    type Error = SignError;

    fn auth_sign(
        &mut self,
        _key: &russh::keys::agent::AgentIdentity,
        _hash_alg: Option<HashAlg>,
        mut to_sign: Vec<u8>,
    ) -> impl Future<Output = Result<Vec<u8>, SignError>> + Send {
        to_sign.extend_from_slice(&(self.0.len() as u32).to_be_bytes());
        to_sign.extend_from_slice(&self.0);
        async move { Ok(to_sign) }
    }
}
