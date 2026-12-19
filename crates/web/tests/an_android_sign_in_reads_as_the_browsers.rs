//! The Android app's sign-in (ov-1965), read by this crate's own code.
//!
//! `services/native/test/fixtures/android-signin.json` holds what the app's
//! sign-in code (`services/native/src/signin`) made over a device module that
//! answers as Play services and the Keystore do; the app's own test replays
//! it, so the file is what that code makes today. The app hands fc-web two
//! signers in place of a browser's: `assert`, answering authenticatorData,
//! clientDataJSON and a DER signature, and a session key's `sign`, answering
//! r then s. Here those answers go through what a browser's go through:
//!
//! - the passkey's line from its SPKI ([`passkey::public_line_for`]) is the
//!   app's line, and its assertion over an SSH login becomes the signature
//!   sshd reads ([`passkey::signature_blob_from`]), from the listed build's
//!   `android:apk-key-hash:` origin and from no other;
//! - the session key's line ([`session_key::public_line`]) is the app's, and
//!   its r‖s becomes an SSH signature ([`session_key::signature_blob`]) that
//!   OpenSSH's key format verifies against that line.
//!
//! The daemon's half (its `login_proof` and `client.enroll_session`) reads
//! the same file, in crates/daemon `enrollment/session_keys_tests.rs`.

use base64ct::{Base64, Encoding as _};
use farcooler_protocol::android_apps;
use farcooler_web::passkey::{self, Assertion};
use farcooler_web::session_key;
use p256::ecdsa::signature::Verifier as _;
use russh::keys::{PublicKey, ssh_key};
use serde_json::Value;
use sha2::{Digest as _, Sha256};

const FIXTURE: &str = include_str!("../../../services/native/test/fixtures/android-signin.json");

fn fixture() -> Value {
    serde_json::from_str(FIXTURE).unwrap()
}

fn bytes(v: &Value) -> Vec<u8> {
    Base64::decode_vec(v.as_str().expect("a base64 string")).unwrap()
}

/// The list as it would read with the fixture's build listed for `host`.
fn listed(fixture: &Value, host: &str) -> Vec<String> {
    let json = serde_json::json!({ "hosts": { host: [{ "package": fixture["package"], "sha256_cert_fingerprints": [fixture["cert"]] }] } });
    android_apps::passkey_origins_in(&json.to_string(), host).unwrap()
}

fn assertion(app: &Value) -> Assertion {
    Assertion { authenticator_data: bytes(&app["authenticator_data"]), client_data_json: bytes(&app["client_data_json"]), signature: bytes(&app["signature"]) }
}

/// Reads SSH wire values off the front of a byte slice.
fn take<'a>(rest: &mut &'a [u8]) -> &'a [u8] {
    let len = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
    let field = &rest[4..4 + len];
    *rest = &rest[4 + len..];
    field
}

#[test]
fn the_apps_passkey_signs_an_ssh_login_as_a_browsers_does() {
    let fixture = fixture();
    for (host, case) in fixture["hosts"].as_object().unwrap() {
        let app = &case["app"];
        let spki = bytes(&app["passkey_spki"]);
        assert_eq!(passkey::public_line_for(host, &spki, "farcooler-app").unwrap(), app["passkey_line"].as_str().unwrap(), "{host}: the passkey's line");

        let login = bytes(&app["login"]);
        let origins = listed(&fixture, host);
        let origin = android_apps::android_origin(fixture["cert"].as_str().unwrap()).unwrap();
        assert!(origins.contains(&origin));
        let blob = passkey::signature_blob_from(host, &origins, &login, &assertion(app)).unwrap_or_else(|e| panic!("{host}: {e}"));

        // What sshd reads: the algorithm, r and s, the flags and counter, the
        // origin, the client data and extensions, and r and s verify over the
        // authenticator data and the client data's hash for the line's point.
        let mut rest = blob.as_slice();
        assert_eq!(take(&mut rest), passkey::SIGNATURE_ALGORITHM.as_bytes());
        let mut rs = take(&mut rest);
        let (r, s) = (take(&mut rs), take(&mut rs));
        let auth = bytes(&app["authenticator_data"]);
        assert_eq!(&rest[..5], &auth[32..37], "flags and counter");
        rest = &rest[5..];
        assert_eq!(take(&mut rest), origin.as_bytes());
        assert_eq!(take(&mut rest), bytes(&app["client_data_json"]).as_slice());
        assert_eq!(take(&mut rest), &auth[37..]);
        assert!(rest.is_empty());
        let fixed = |n: &[u8]| {
            let n = n.strip_prefix(&[0]).unwrap_or(n);
            let mut out = [0u8; 32];
            out[32 - n.len()..].copy_from_slice(n);
            out
        };
        let signature = p256::ecdsa::Signature::from_scalars(fixed(r), fixed(s)).unwrap();
        let key = p256::ecdsa::VerifyingKey::from_sec1_bytes(&spki[26..]).unwrap();
        let mut signed = auth.clone();
        signed.extend_from_slice(&Sha256::digest(bytes(&app["client_data_json"])));
        key.verify(&signed, &signature).unwrap_or_else(|e| panic!("{host}: the passkey's signature: {e}"));

        // The shipped list names no build: the same assertion is refused, as
        // it is for another build's certificate.
        let refused = passkey::signature_blob_from(host, &android_apps::passkey_origins(host), &login, &assertion(app)).unwrap_err();
        assert!(refused.contains("android:apk-key-hash:"), "{refused}");
        // And for any data but the login it signed.
        assert!(passkey::signature_blob_from(host, &origins, &login[1..], &assertion(app)).is_err());
    }
}

#[test]
fn the_apps_session_key_signs_as_webcryptos_does() {
    let fixture = fixture();
    for (host, case) in fixture["hosts"].as_object().unwrap() {
        let app = &case["app"];
        let line = app["session_line"].as_str().unwrap();
        assert_eq!(session_key::public_line(&bytes(&app["session_point"])).unwrap(), line, "{host}: the session key's line");

        let blob = session_key::signature_blob(&bytes(&app["reconnect_signature"])).unwrap();
        let key = PublicKey::from_openssh(line).unwrap();
        let signature = ssh_key::Signature::try_from(blob.as_slice()).unwrap();
        let reconnect = bytes(&case["inputs"]["reconnect"]);
        p256::ecdsa::signature::Verifier::verify(&key, &reconnect, &signature).unwrap_or_else(|e| panic!("{host}: the reconnect's signature: {e}"));
        assert!(p256::ecdsa::signature::Verifier::verify(&key, &reconnect[1..], &signature).is_err());
    }
}
