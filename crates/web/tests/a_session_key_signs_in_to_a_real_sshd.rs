//! This browser's session key (ov-1899) against a real sshd: it signs in with
//! no touch, and one that expired or was removed costs one touch, on the same
//! connection. Only sshd verifies the signature and reads `expiry-time`.
//!
//! The daemon's half, which also writes the line, is crates/daemon's
//! `a_real_sshd_ends_a_session_key`.

#[path = "soft_passkey/mod.rs"]
mod soft_passkey;
#[path = "support/real_sshd.rs"]
mod real_sshd;

use std::pin::Pin;
use std::sync::atomic::Ordering;

use farcooler_web::error::WebError;
use farcooler_web::passkey::{self, PasskeySigner};
use farcooler_web::session_key::{self, Login, Sign};
use farcooler_web::ssh::{self, LoggedInWith, SignError};
use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{Signature, SigningKey};
use real_sshd::{Sshd, user};
use soft_passkey::SoftPasskey;

/// WebCrypto's half: a P-256 key that answers r then s.
#[derive(Clone)]
struct SoftKey(SigningKey);

impl SoftKey {
    fn new(n: u8) -> SoftKey {
        SoftKey(SigningKey::from_slice(&[n; 32]).unwrap())
    }

    fn line(&self) -> String {
        session_key::public_line(self.0.verifying_key().to_sec1_point(false).as_bytes()).unwrap()
    }

    fn login(&self) -> Login {
        Login { line: self.line(), signer: Box::new(self.clone()) }
    }
}

impl Sign for SoftKey {
    fn sign(&mut self, data: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, SignError>> + Send>> {
        let signature: Signature = self.0.sign(&data);
        Box::pin(async move { Ok(signature.to_bytes().to_vec()) })
    }
}

/// A key whose signature the page could not make.
struct Broken;

impl Sign for Broken {
    fn sign(&mut self, _data: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, SignError>> + Send>> {
        Box::pin(async { Err(SignError::Sign("the key is gone".into())) })
    }
}

struct Browser {
    passkey: SoftPasskey,
    line: String,
}

impl Browser {
    fn new() -> Browser {
        let passkey = SoftPasskey::new();
        let line = passkey::public_line(&passkey.spki(), "farcooler-web").unwrap();
        Browser { passkey, line }
    }

    fn touches(&self) -> usize {
        self.passkey.touches.load(Ordering::SeqCst)
    }

    /// As the page signs in: every login names the key it would enroll
    /// (ov-2148), which sshd must take from each kind of key. One whose
    /// fingerprint has a `/`, which Ubuntu's refuses in a name as it is.
    async fn sign_in(&self, sshd: &Sshd, mut login: Login) -> Result<LoggedInWith, WebError> {
        let stream = tokio::net::TcpStream::connect(("127.0.0.1", sshd.port)).await.unwrap();
        let mut signer = PasskeySigner(self.passkey.authenticator());
        let next = (1..).map(SoftKey::new).map(|key| key.line()).find(|line| farcooler_ceremony::fingerprint(line).unwrap().contains('/')).unwrap();
        let name = ssh::login_name(user(), Some(&next));
        assert!(name.starts_with(&format!("{}:SHA256:", user())), "{name}");
        ssh::connect_with(stream, &sshd.host_key, &name, Some(&mut login), &self.line, &mut signer).await.map(|(_, with)| with)
    }
}

/// The key's line, good until `expiry` (UTC), as the fence writes one.
fn until(expiry: &str, key: &SoftKey) -> String {
    format!("restrict,expiry-time=\"{expiry}\",command=\"echo session\" {}\n", key.line())
}

#[tokio::test(flavor = "current_thread")]
async fn a_session_key_signs_in_with_no_touch_until_it_expires_or_is_removed() {
    let browser = Browser::new();
    let sshd = Sshd::start(&browser.line, "session-key");
    let passkey_line = std::fs::read_to_string(sshd.keys()).unwrap();
    // Several keys, so a signature whose r or s needs padding, or doesn't, is
    // among them.
    for n in 1..=8 {
        let key = SoftKey::new(n);
        std::fs::write(sshd.keys(), format!("{passkey_line}{}", until("20990101000000Z", &key))).unwrap();
        for _ in 0..3 {
            assert_eq!(browser.sign_in(&sshd, key.login()).await.unwrap(), LoggedInWith::SessionKey, "key {n}");
        }
    }
    assert_eq!(browser.touches(), 0);

    let key = SoftKey::new(1);
    std::fs::write(sshd.keys(), format!("{passkey_line}{}", until("20200101000000Z", &key))).unwrap();
    assert_eq!(browser.sign_in(&sshd, key.login()).await.unwrap(), LoggedInWith::Passkey, "an expired key");
    assert_eq!(browser.touches(), 1);

    std::fs::write(sshd.keys(), &passkey_line).unwrap();
    assert_eq!(browser.sign_in(&sshd, key.login()).await.unwrap(), LoggedInWith::Passkey, "a removed key");
    assert_eq!(browser.touches(), 2);

    // A key the page can't sign with any more, though the runner takes it.
    std::fs::write(sshd.keys(), format!("{passkey_line}{}", until("20990101000000Z", &key))).unwrap();
    let broken = Login { line: key.line(), signer: Box::new(Broken) };
    assert_eq!(browser.sign_in(&sshd, broken).await.unwrap(), LoggedInWith::Passkey, "a key that can't sign");
    assert_eq!(browser.touches(), 3);
}
