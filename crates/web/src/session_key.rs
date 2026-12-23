//! The key this browser signs in with between passkey touches (ov-1899).
//!
//! After a passkey login the page makes a P-256 key in WebCrypto, whose
//! private half no script can read out, and the runner enrolls it for seven
//! days (`client.enroll_session`, crates/daemon `enrollment::session_keys`).
//! Until then a login is signed here, with no touch. It is the page's to keep
//! and to ask; this module writes its OpenSSH line and turns WebCrypto's
//! signature into the one sshd reads.

use std::future::Future;
use std::pin::Pin;

use russh::keys::agent::AgentIdentity;
use russh::keys::{HashAlg, PublicKey, ssh_key};
use serde::Serialize;

use crate::error::WebError;
use crate::passkey::{mpint, string};
use crate::ssh::SignError;

/// The algorithm of the key and of every signature it makes.
pub const ALGORITHM: &str = "ecdsa-sha2-nistp256";

/// The key's OpenSSH line, from its public point as WebCrypto's `raw` export
/// gives it: 65 bytes, uncompressed.
pub fn public_line(point: &[u8]) -> Result<String, WebError> {
    if point.len() != 65 || point[0] != 0x04 {
        return Err(WebError::Signer("the session key is not an uncompressed P-256 point".into()));
    }
    let point = ssh_key::public::EcdsaPublicKey::from_sec1_bytes(point).map_err(|e| WebError::Signer(e.to_string()))?;
    PublicKey::new(ssh_key::public::KeyData::Ecdsa(point), "").to_openssh().map_err(|e| WebError::Signer(e.to_string()))
}

/// WebCrypto's ECDSA signature (r then s, 32 bytes each) as SSH's (RFC 5656).
pub fn signature_blob(raw: &[u8]) -> Result<Vec<u8>, String> {
    if raw.len() != 64 {
        return Err(format!("the session key's signature is {} bytes, not 64", raw.len()));
    }
    let mut inner = Vec::new();
    mpint(&mut inner, &raw[..32]);
    mpint(&mut inner, &raw[32..]);
    let mut out = Vec::new();
    string(&mut out, ALGORITHM.as_bytes());
    string(&mut out, &inner);
    Ok(out)
}

/// r and s of 1: well formed, and no key's signature of anything.
const REFUSED: [u8; 64] = {
    let mut raw = [0; 64];
    raw[31] = 1;
    raw[63] = 1;
    raw
};

/// Signs with the session key: ECDSA over P-256 with SHA-256, as r then s. In
/// a browser that is `crypto.subtle.sign`; in the tests a key in memory.
pub trait Sign {
    fn sign(&mut self, data: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, SignError>> + Send>>;
}

/// A login to try before the passkey's.
pub struct Login {
    /// The key's line ([`public_line`]).
    pub line: String,
    pub signer: Box<dyn Sign>,
}

/// A [`Sign`] presented to russh.
pub(crate) struct SessionSigner<'a>(pub &'a mut dyn Sign);

impl russh::Signer for SessionSigner<'_> {
    type Error = SignError;

    fn auth_sign(&mut self, _key: &AgentIdentity, _hash_alg: Option<HashAlg>, to_sign: Vec<u8>) -> impl Future<Output = Result<Vec<u8>, SignError>> + Send {
        let signing = self.0.sign(to_sign.clone());
        async move {
            let made = signing.await.ok().and_then(|raw| signature_blob(&raw).ok());
            // russh waits for a signature forever once it has asked for one, so
            // a key that can't sign answers with one sshd refuses (r and s of
            // 1), and the passkey is next.
            let blob = match made {
                Some(blob) => blob,
                None => signature_blob(&REFUSED).map_err(SignError::Sign)?,
            };
            let mut signed = to_sign;
            string(&mut signed, &blob);
            Ok(signed)
        }
    }
}

/// One session key on a runner, as the Devices sheet lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    /// The device whose passkey enrolled it, to revoke it by.
    pub client_id: String,
    pub fingerprint: String,
    /// The browser's name, as it gave it.
    pub label: String,
    /// The name its device was approved under (ov-2037).
    pub device: String,
    /// Milliseconds since the epoch.
    pub expires_at: i64,
    /// When it was enrolled, ms; 0 from a runner that doesn't say (ov-1944).
    pub created_at: i64,
    /// When it last signed in, ms; 0 for none noted.
    pub last_used_at: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_signature_is_two_mpints_under_the_algorithms_name() {
        // r has its top bit set, so it is padded; s starts with zero bytes,
        // which go.
        let mut raw = [0u8; 64];
        raw[0] = 0x80;
        raw[62] = 0x01;
        raw[63] = 0x02;
        let blob = signature_blob(&raw).unwrap();
        let mut want = vec![0, 0, 0, 19];
        want.extend(ALGORITHM.as_bytes());
        want.extend([0, 0, 0, 4 + 33 + 4 + 2, 0, 0, 0, 33, 0, 0x80]);
        want.extend([0; 31]);
        want.extend([0, 0, 0, 2, 1, 2]);
        assert_eq!(blob, want);
        assert!(signature_blob(&raw[..63]).is_err());
    }

    #[test]
    fn only_an_uncompressed_point_has_a_line() {
        assert!(public_line(&[4; 64]).is_err());
        assert!(public_line(&[2; 65]).is_err());
    }
}
