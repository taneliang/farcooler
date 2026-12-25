//! A browser's notice key, kept beside its session key (ov-1926).
//!
//! With its session key (ov-1899) a browser may enroll a notice key: a P-256
//! ECDH point whose private half WebCrypto made non-extractable. This file
//! keeps those points by session key fingerprint and says which are live;
//! `push::notice_seal` seals each wake's summary to them.
//!
//! - **It lives and dies with its session key.** Only a line the fence holds
//!   unexpired, under a passkey, names a recipient: revoking the key,
//!   removing the device or seven days passing ends it, with nothing more to
//!   do.
//! - **Each person's own.** The owner's notices are sealed to the owner's
//!   devices and a member's (ov-633, ov-2130) to that member's, never the
//!   other way. A released device is nobody's.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use base64ct::{Base64UrlUnpadded, Encoding};
use farcooler_fence as fence;
use farcooler_store::Store;
use p256::PublicKey;
use serde::{Deserialize, Serialize};

use crate::people::{Person, person_of_device};

/// Where the notice keys are kept, in the runner's own directory.
const FILE: &str = "notice-keys.json";

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    /// Session key fingerprint to the notice key's point, base64url.
    keys: BTreeMap<String, String>,
}

/// The notice key `text` names, if it is an uncompressed P-256 point.
pub fn point_of(text: &str) -> Option<PublicKey> {
    let bytes = Base64UrlUnpadded::decode_vec(text).ok()?;
    (bytes.len() == 65 && bytes[0] == 4).then_some(())?;
    PublicKey::from_sec1_bytes(&bytes).ok()
}

fn read_kept(root: &Path) -> Kept {
    std::fs::read(root.join(FILE)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// The fingerprints of the live session keys of each person `whose` says, newest first.
fn live(store: &Store, authorized_keys: &Path, whose: impl Fn(&Person) -> bool) -> Vec<String> {
    let Ok(entries) = fence::read(authorized_keys, fence::AUTHORIZED_KEYS) else { return Vec::new() };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let passkey = |id: &str| entries.iter().any(|e| e.client_id == id && fence::passkey_point(e).is_some());
    let mut keys: Vec<(i64, String)> = entries
        .iter()
        .filter_map(|e| fence::session_key(e).map(|k| (e, k)))
        .filter(|(e, k)| !k.expired(now) && passkey(&e.client_id))
        .filter(|(e, _)| person_of_device(store, Some(&e.client_id)).is_ok_and(|p| whose(&p)))
        // By when each came, so a phone's kept key, with no end, goes no further ahead than its age.
        .map(|(_, k)| (k.since(), k.fingerprint))
        .collect();
    keys.sort_by(|a, b| b.cmp(a));
    keys.into_iter().map(|(_, fingerprint)| fingerprint).collect()
}

/// Keep `notify_key` beside the session key `fingerprint`, and let go of any
/// whose session key is gone.
pub fn remember(root: &Path, store: &Store, authorized_keys: &Path, fingerprint: &str, notify_key: &str) -> std::io::Result<()> {
    if point_of(notify_key).is_none() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a P-256 point"));
    }
    let live = live(store, authorized_keys, |p| *p != Person::Released);
    let mut kept = read_kept(root);
    kept.keys.retain(|k, _| live.contains(k));
    kept.keys.insert(fingerprint.to_string(), notify_key.to_string());
    let file = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(&file, &kept)?;
    file.persist(root.join(FILE)).map_err(|e| e.error)?;
    Ok(())
}

/// The notice keys to seal `person`'s notice to, at most `most`: their live
/// session keys' own, by fingerprint, newest first.
pub fn recipients(root: &Path, store: &Store, authorized_keys: &Path, person: &Person, most: usize) -> Vec<(String, PublicKey)> {
    let kept = read_kept(root);
    if kept.keys.is_empty() {
        return Vec::new();
    }
    if *person == Person::Released {
        return Vec::new();
    }
    live(store, authorized_keys, |p| p == person)
        .into_iter()
        .filter_map(|fingerprint| kept.keys.get(&fingerprint).and_then(|k| point_of(k)).map(|point| (fingerprint, point)))
        .take(most)
        .collect()
}
