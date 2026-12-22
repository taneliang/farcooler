//! What a Web Push is about, sealed to the owner's browsers (ov-1926).
//!
//! A Web Push carries nothing, and the relay must never hold runner content,
//! so until now a browser could only say "Something needs your attention".
//! With its session key (ov-1899) a browser now enrolls a notice key: a P-256
//! ECDH key whose private half WebCrypto made non-extractable and keeps in
//! IndexedDB, where its service worker can use it. This runner seals a short
//! summary of each wake to every such key; the relay keeps the ciphertext
//! beside the account's notice, and the worker opens it.
//!
//! - **Who it is sealed to** is `enrollment::notice_keys`: the owner's
//!   browsers, each only while its session key lives.
//! - **The seal** (`v1`): an ephemeral P-256 key E, the shared x of E and the
//!   browser's key, and `SHA-256("farcooler-notice-v1" ‖ x ‖ E ‖ R)` as an
//!   AES-256-GCM key, R being the browser's point. On the wire,
//!   base64url(E ‖ nonce ‖ ciphertext ‖ tag), named by the fingerprint.

use std::io::Read as _;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64ct::{Base64UrlUnpadded, Encoding};
use p256::PublicKey;
use p256::elliptic_curve::sec1::ToSec1Point;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::service::Service;

/// The most browsers one wake is sealed to: the relay keeps no more.
pub const MOST: usize = 8;

/// What is sealed: the summary's JSON, at most this long.
const LONGEST: usize = 2048;

const CONTEXT: &[u8] = b"farcooler-notice-v1";

/// One browser's copy of a summary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Sealed {
    /// The session key's fingerprint, which the browser keeps its notice key by.
    pub k: String,
    pub c: String,
}

#[cfg(test)]
use crate::enrollment::notice_keys::point_of;

/// The notice keys to seal a wake to: the owner's live session keys' own.
fn recipients(svc: &Service) -> Vec<(String, PublicKey)> {
    crate::enrollment::notice_keys::recipients(svc.root_dir(), &svc.store, svc.authorized_keys(), MOST)
}

fn random<const N: usize>() -> Option<[u8; N]> {
    let mut bytes = [0u8; N];
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut bytes)).ok()?;
    Some(bytes)
}

/// The AES key for a seal from `ephemeral` to `to`, with their shared `x`.
fn key_of(x: &[u8], ephemeral: &[u8], to: &[u8]) -> [u8; 32] {
    Sha256::new().chain_update(CONTEXT).chain_update(x).chain_update(ephemeral).chain_update(to).finalize().into()
}

/// `plain`, sealed to `to` (see the module's comment).
pub fn seal(to: &PublicKey, plain: &[u8]) -> Option<String> {
    let secret = loop {
        if let Ok(secret) = p256::SecretKey::from_slice(&random::<32>()?) {
            break secret;
        }
    };
    let ephemeral = secret.public_key().to_sec1_point(false);
    let recipient = to.to_sec1_point(false);
    let shared = p256::ecdh::diffie_hellman(secret.to_nonzero_scalar(), to.as_affine());
    let key = key_of(shared.raw_secret_bytes(), ephemeral.as_bytes(), recipient.as_bytes());
    let nonce = random::<12>()?;
    let sealed = Aes256Gcm::new_from_slice(&key).ok()?.encrypt(&Nonce::from(nonce), plain).ok()?;
    let mut out = ephemeral.as_bytes().to_vec();
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    Some(Base64UrlUnpadded::encode_string(&out))
}

/// One thing a wake is about, as the browser shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Line {
    /// The needs-you item's id (`NeedsYouItem.id`), which the page withdraws
    /// the notification by once the item has left the list.
    pub id: String,
    /// "ov-1899 needs your decision".
    pub line: String,
    /// "7-day session keys": the ticket's title, or the ask's question.
    pub about: String,
    /// What a tap opens: the ticket, else the pane.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticket: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
    /// Its workspace, so the tap lands on that workspace's Board.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
}

/// What a wake is about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Summary {
    pub v: u8,
    /// `needs`, `finished`, `landed`, `main_red` or `resumed`.
    pub kind: &'static str,
    /// How many things need the owner; `lines` may hold fewer.
    pub count: u32,
    pub lines: Vec<Line>,
}

/// The most lines a summary names.
pub const LINES: usize = 5;

fn short(text: &str, most: usize) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match text.char_indices().nth(most) {
        Some((at, _)) => format!("{}…", text[..at].trim_end()),
        None => text,
    }
}

impl Summary {
    pub fn new(kind: &'static str, count: u32, lines: Vec<Line>) -> Summary {
        let lines = lines
            .into_iter()
            .take(LINES)
            .map(|l| Line { line: short(&l.line, 80), about: short(&l.about, 120), ..l })
            .collect();
        Summary { v: 1, kind, count, lines }
    }
}

/// `summary`, sealed to each of the owner's browsers that holds a notice key.
pub fn sealed_for(svc: &Service, summary: &Summary) -> Vec<Sealed> {
    let recipients = recipients(svc);
    if recipients.is_empty() {
        return Vec::new();
    }
    let mut summary = summary.clone();
    let mut plain = serde_json::to_vec(&summary).unwrap_or_default();
    while plain.len() > LONGEST && summary.lines.pop().is_some() {
        plain = serde_json::to_vec(&summary).unwrap_or_default();
    }
    recipients.into_iter().filter_map(|(k, to)| Some(Sealed { k, c: seal(&to, &plain)? })).collect()
}

#[cfg(test)]
#[path = "notice_seal_tests.rs"]
pub(crate) mod tests;
