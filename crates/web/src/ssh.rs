//! SSH to one runner over a byte stream, with its host key pinned.
//!
//! The stream is whatever carries the bytes: in a browser, a WebRTC data
//! channel the page dialed through the relay (see `js.rs`); in the tests, one
//! end of an in-memory pipe to an in-process server. Nothing here knows which.
//!
//! **The host key is pinned, never learned.** The enrollment reply carries each
//! runner's `SHA256:` fingerprint beside its route (`RunnerEntry.host_key`),
//! and the handshake is refused before authentication unless the key the
//! runner presents prints to exactly that string. That is the first key
//! exchange's key: russh 0.62 does not re-check a key a rekey presents, as the
//! native client's verifier doesn't either, so only the peer already
//! authenticated by the pin could change it. There is no first-use
//! acceptance and no prompt: a browser has no earlier connection to compare
//! with, and the reply is the only statement anybody made about this runner.

use std::future::Future;
use std::sync::{Arc, Mutex};

use russh::client::{self, Handle, Handler};
use russh::keys::agent::AgentIdentity;
use russh::keys::{HashAlg, PublicKey, PublicKeyOrCertificate};
use tokio::io::{AsyncRead, AsyncWrite};

use crate::error::WebError;

/// Why the signer failed. russh wants its own send error convertible into it.
#[derive(Debug)]
pub enum SignError {
    Send,
    /// The person dismissed the passkey prompt, or the browser refused to
    /// show one (Safari, without a click just before it).
    Declined,
    Sign(String),
}

impl From<russh::SendError> for SignError {
    fn from(_: russh::SendError) -> Self {
        SignError::Send
    }
}

/// Checks the runner's host key against the pin, and remembers what it saw.
pub struct Pinned {
    expected: String,
    seen: Arc<Mutex<Option<String>>>,
}

impl Handler for Pinned {
    type Error = russh::Error;

    fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> impl Future<Output = Result<bool, Self::Error>> + Send {
        // A pin is a plain host key's fingerprint; russh 0.65 also hands a host
        // certificate to this callback, which is refused (ov-1951).
        let PublicKeyOrCertificate::PublicKey { key, .. } = key else {
            return std::future::ready(Ok(false));
        };
        // OpenSSH's own format, so it compares with `ssh-keygen -lf` and with
        // the string `ceremony::RunnerEntry.host_key` carries.
        let actual = key.fingerprint(HashAlg::Sha256).to_string();
        let matches = actual == self.expected;
        *self.seen.lock().unwrap() = Some(actual);
        std::future::ready(Ok(matches))
    }
}

/// A signer that remembers whether it was asked. A runner that says "logged
/// in" to a public key alone has checked nothing, and nothing says it is the
/// runner this browser enrolled with (ov-2036): sshd never does it, so only
/// something in a runner's place would.
struct Asked<'a, G> {
    signer: &'a mut G,
    asked: bool,
}

impl<G> Asked<'_, G> {
    fn proven(&self) -> Result<(), WebError> {
        if self.asked { Ok(()) } else { Err(WebError::Handshake("the runner took a login nobody signed".into())) }
    }
}

impl<G: russh::Signer<Error = SignError>> russh::Signer for Asked<'_, G> {
    type Error = SignError;

    fn auth_sign(&mut self, key: &AgentIdentity, hash_alg: Option<HashAlg>, to_sign: Vec<u8>) -> impl Future<Output = Result<Vec<u8>, SignError>> + Send {
        self.asked = true;
        self.signer.auth_sign(key, hash_alg, to_sign)
    }
}

/// The name to log in to `user` with: one that names the session key whose
/// line is `enrolls`, so a passkey that signs the login signs for that key
/// (ov-2148). It is the name of every attempt on the connection, the current
/// session key's too: sshd holds a connection to the first it was given.
pub fn login_name(user: String, enrolls: Option<&str>) -> String {
    match enrolls.and_then(farcooler_ceremony::fingerprint) {
        Some(key) => farcooler_protocol::login_name(&user, &key),
        None => user,
    }
}

/// An authenticated SSH connection to one runner.
pub type Connection = Handle<Pinned>;

/// Which key a connection logged in with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoggedInWith {
    /// This browser's session key (ov-1899): no touch.
    SessionKey,
    Passkey,
}

/// Run SSH over `stream`, refuse any host key but `pinned_host_key`, and
/// authenticate as `user` with `public_key`, signed by `signer`: in a browser
/// the passkey's (`passkey::PasskeySigner`), and in the tests whatever key the
/// in-process server can verify.
///
/// The pin is checked before authentication is attempted, so a runner that is
/// not the pinned one never sees a signature from this key. A login that comes
/// back accepted with nothing signed is refused too.
pub async fn connect<S, G>(
    stream: S,
    pinned_host_key: &str,
    user: &str,
    public_key: &str,
    signer: &mut G,
) -> Result<Connection, WebError>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    G: russh::Signer<Error = SignError>,
{
    connect_with(stream, pinned_host_key, user, None, public_key, signer).await.map(|(handle, _)| handle)
}

/// [`connect`], trying this browser's session key first when it has one
/// (ov-1899). One the runner refuses (expired, revoked, never heard of), or
/// that can't sign, costs a round trip: the passkey is asked for next, on the
/// same connection.
pub async fn connect_with<S, G>(
    stream: S,
    pinned_host_key: &str,
    user: &str,
    session: Option<&mut crate::session_key::Login>,
    public_key: &str,
    signer: &mut G,
) -> Result<(Connection, LoggedInWith), WebError>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    G: russh::Signer<Error = SignError>,
{
    if pinned_host_key.is_empty() {
        return Err(WebError::HostKeyUnknown);
    }
    let public = PublicKey::from_openssh(public_key).map_err(|e| WebError::Signer(e.to_string()))?;

    let seen = Arc::new(Mutex::new(None));
    let handler = Pinned { expected: pinned_host_key.to_string(), seen: seen.clone() };
    // No keepalive and no inactivity timer: russh runs both on tokio's clock,
    // which a browser does not have, and a timer that cannot fire is worse
    // than none. A dead channel is noticed when a read or a write fails.
    let config = Arc::new(client::Config::default());
    let mut handle = match client::connect_stream(config, stream, handler).await {
        Ok(handle) => handle,
        Err(e) => {
            let actual = seen.lock().unwrap().clone();
            return Err(match actual {
                Some(actual) if actual != pinned_host_key => {
                    WebError::HostKeyChanged { expected: pinned_host_key.to_string(), actual }
                }
                _ => WebError::Handshake(e.to_string()),
            });
        }
    };

    if let Some(login) = session
        && let Ok(key) = PublicKey::from_openssh(&login.line)
    {
        let mut signer = crate::session_key::SessionSigner(login.signer.as_mut());
        let mut signer = Asked { signer: &mut signer, asked: false };
        match handle.authenticate_publickey_with(user, key, None, &mut signer).await {
            Ok(auth) if auth.success() => {
                signer.proven()?;
                return Ok((handle, LoggedInWith::SessionKey));
            }
            Err(SignError::Send) => return Err(WebError::Closed),
            _ => {}
        }
    }

    let mut signer = Asked { signer, asked: false };
    let auth = handle
        .authenticate_publickey_with(user, public, None, &mut signer)
        .await
        .map_err(|e| match e {
            SignError::Send => WebError::Closed,
            SignError::Declined => WebError::PasskeyDeclined,
            SignError::Sign(why) => WebError::Signer(why),
        })?;
    if !auth.success() {
        return Err(WebError::KeyRejected);
    }
    signer.proven()?;
    Ok((handle, LoggedInWith::Passkey))
}
