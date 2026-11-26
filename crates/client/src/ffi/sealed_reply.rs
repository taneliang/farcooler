//! The reply, sealed for a device that can't scan it, over the C boundary
//! (ov-770).
//!
//! A browser has no camera, so when its offer names a `reply_key` the
//! granting phone seals the reply it built to that key and posts it to the
//! relay, and both screens show a six-character code for the person to
//! match. The seal and the code are `crate::ceremony`'s (`seal.rs`); an app
//! hands over the two strings it already holds and posts what comes back.
//! Neither Swift nor Kotlin computes either.
//!
//! The buffer contract and the refusal-as-a-word rule are `ffi.rs`'s.

use std::ffi::c_char;
use std::time::Duration;

use farcooler_ffi_guard::guarded;
use serde_json::json;

use super::{read_str, refusal, spill};
use crate::ceremony::{CeremonyError, Manifest, decode_offer, seal_reply, still_fresh};

/// Seal a reply for the relay. Leg two, the trusted device's side, once the
/// reply is built.
///
/// `offer_json` is what `farcooler_client_ceremony_scan` returned and
/// `manifest_json` what `farcooler_client_ceremony_reply` returned for it.
/// `held_ms` is how long ago this device scanned, by its own clock: a phone
/// posts only for an offer it read inside the freshness window, judged here
/// and first, as the scan judges it.
///
/// Writes `{"sealed": "<base64url>", "code": "<six characters>"}`. The code
/// is drawn from this seal's HPKE exporter secret, so it is the one the
/// browser shows for this reply and nothing but this seal predicts it. A refusal is a word, as everywhere: `stale`, or
/// `malformed` for an offer that asked for no sealed reply, a reply key that
/// is not a key, or a manifest that answers another offer. Nothing is posted
/// on a refusal; the reply's QR code is still on screen.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn farcooler_client_ceremony_seal(
    offer_json: *const c_char,
    manifest_json: *const c_char,
    held_ms: u64,
    out: *mut u8,
    capacity: usize,
) -> usize {
    guarded(0, || {
        let malformed = |what: &str| refusal(&CeremonyError::Malformed(what.to_string()));
        let Some(offer_json) = (unsafe { read_str(offer_json) }) else {
            return spill(&malformed("no offer"), out, capacity);
        };
        let Some(manifest_json) = (unsafe { read_str(manifest_json) }) else {
            return spill(&malformed("no reply"), out, capacity);
        };
        let answer = still_fresh(Duration::from_millis(held_ms))
            .and_then(|()| decode_offer(&offer_json))
            .and_then(|offer| {
                let manifest: Manifest = serde_json::from_str(&manifest_json)
                    .map_err(|_| CeremonyError::Malformed("the reply is not a reply".into()))?;
                let (sealed, code) = seal_reply(&offer, &manifest)?;
                Ok(json!({ "sealed": sealed, "code": code }).to_string())
            });
        spill(&answer.unwrap_or_else(|e| refusal(&e)), out, capacity)
    })
}
