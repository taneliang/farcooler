//! App Attest, checked as Apple's "Validating apps that connect to your server"
//! asks, but for the one-time challenge: the proof is of a key and stays true,
//! and the caller must already have that key's line.

use sha2::{Digest, Sha256};
use x509_parser::der_parser::oid;

use super::chain::{certificate, ends_at};
use super::{DOMAIN, Unproven};

const ROOT: &str = include_str!("roots/apple_app_attest.pem");

/// The environment every TestFlight and App Store build is in.
const PRODUCTION: &[u8; 16] = b"appattest\0\0\0\0\0\0\0";

/// `[1026] OCTET STRING "iphoneos"`, which an iPad says too.
const IPHONE: &[u8] = b"\xbf\x88\x02\x0a\x04\x08iphoneos";

/// How Apple says the app was distributed, where iOS is new enough to say.
const TESTFLIGHT: [u8; 4] = 2u32.to_le_bytes();
const APP_STORE: [u8; 4] = 4u32.to_le_bytes();

/// Whether `object` attests the key at `point` on the phone `phone`, by one of
/// `app_ids` (`<team>.<bundle id>`).
pub fn check(object: &[u8], point: &[u8], phone: &[u8; 16], app_ids: &[String], now_secs: i64) -> Result<(), Unproven> {
    check_to(ROOT, object, point, phone, app_ids, now_secs)
}

fn check_to(root: &str, object: &[u8], point: &[u8], phone: &[u8; 16], app_ids: &[String], now_secs: i64) -> Result<(), Unproven> {
    let mut asked = Sha256::new();
    for part in [DOMAIN, point, phone] {
        asked.update(part);
    }
    let found = attested(root, object, &asked.finalize(), now_secs)?;
    if !app_ids.iter().any(|id| Sha256::digest(id.as_bytes())[..] == found.app[..]) {
        return Err(Unproven("another app"));
    }
    // An older iOS says nothing here. The gap is a build our own team signed.
    if found.category.is_some_and(|c| c != TESTFLIGHT && c != APP_STORE) {
        return Err(Unproven("not from TestFlight or the App Store"));
    }
    tracing::info!(build = found.build.as_deref().unwrap_or("unsaid"), "an iPhone's app attested a session key");
    Ok(())
}

/// What a genuine attestation says.
#[derive(Debug)]
struct Attested {
    /// SHA-256 of the app id.
    app: [u8; 32],
    category: Option<[u8; 4]>,
    build: Option<String>,
}

/// `object`, if Apple made it in production for `asked`.
fn attested(root: &str, object: &[u8], asked: &[u8], now_secs: i64) -> Result<Attested, Unproven> {
    const CBOR: Unproven = Unproven("not an attestation object");
    let object = Cbor::whole(object).ok_or(CBOR)?;
    if object.get("fmt").and_then(Cbor::text) != Some("apple-appattest") {
        return Err(CBOR);
    }
    let Some(Cbor::List(x5c)) = object.get("attStmt").and_then(|s| s.get("x5c")) else { return Err(CBOR) };
    let auth = object.get("authData").and_then(Cbor::bytes).ok_or(CBOR)?;

    let chain = x5c.iter().map(|c| certificate(c.bytes().ok_or(CBOR)?)).collect::<Result<Vec<_>, _>>()?;
    let [leaf, rest @ ..] = chain.as_slice() else { return Err(CBOR) };
    if rest.is_empty() || !rest.iter().all(|c| c.is_ca()) {
        return Err(Unproven("no certificate authority"));
    }
    ends_at(&chain, root, now_secs)?;
    let now = x509_parser::time::ASN1Time::from_timestamp(now_secs).map_err(|_| Unproven("no time"))?;
    if !leaf.validity().is_valid_at(now) {
        return Err(Unproven("the attestation has lapsed"));
    }
    // No Mac app of ours asks, and a Mac's has an access rule to check too. An
    // iPhone's has that rule from about iOS 27, and by then its platform's name.
    let extension = |oid| leaf.get_extension_unique(&oid).map_err(|_| Unproven("said twice"));
    let ruled = extension(oid!(1.2.840.113635.100.8.6))?.is_some();
    let named = extension(oid!(1.2.840.113635.100.8.7))?.is_some_and(|e| e.value.windows(IPHONE.len()).any(|w| w == IPHONE));
    if ruled && !named {
        return Err(Unproven("a Mac's"));
    }

    // SEQUENCE { [1] { OCTET STRING } }, whose string is what was asked for.
    let nonce = Sha256::new().chain_update(auth).chain_update(asked).finalize();
    let said = extension(oid!(1.2.840.113635.100.8.2))?.ok_or(Unproven("no nonce"))?;
    if said.value.strip_prefix(&[0x30, 0x24, 0xa1, 0x22, 0x04, 0x20]) != Some(&nonce[..]) {
        return Err(Unproven("for another key"));
    }

    // rpIdHash 32, flags 1, counter 4, aaguid 16, length 2, id, key, then more.
    const AUTH: Unproven = Unproven("the authenticator data is short");
    let (head, rest) = auth.split_at_checked(55).ok_or(AUTH)?;
    let id_len = usize::from(u16::from_be_bytes([head[53], head[54]]));
    let (id, rest) = rest.split_at_checked(id_len).ok_or(AUTH)?;
    if head[33..37] != [0; 4] {
        return Err(Unproven("used before"));
    }
    if &head[37..53] != PRODUCTION {
        return Err(Unproven("not made in production"));
    }
    if Sha256::digest(&leaf.public_key().subject_public_key.data)[..] != *id {
        return Err(Unproven("the credential isn't the certificate's"));
    }
    let mut left = rest;
    Cbor::read(&mut left, 0).ok_or(AUTH)?;
    let more = if left.is_empty() { Cbor::Map(Vec::new()) } else { Cbor::whole(left).ok_or(AUTH)? };
    let category = match more.get("apple_validation_category_01") {
        Some(said) => Some(said.bytes().and_then(|b| b.try_into().ok()).ok_or(AUTH)?),
        None => None,
    };
    let build = more.get("apple_bundle_version_01").and_then(Cbor::text).map(|b| b.chars().filter(char::is_ascii_graphic).take(32).collect());
    let mut app = [0; 32];
    app.copy_from_slice(&head[..32]);
    Ok(Attested { app, category, build })
}

/// The CBOR an attestation is written in: definite lengths, and no floats,
/// tags or simple values.
#[derive(Debug, PartialEq)]
enum Cbor<'a> {
    Number,
    Bytes(&'a [u8]),
    Text(&'a str),
    List(Vec<Cbor<'a>>),
    Map(Vec<(Cbor<'a>, Cbor<'a>)>),
}

impl<'a> Cbor<'a> {
    fn whole(mut from: &'a [u8]) -> Option<Self> {
        let value = Self::read(&mut from, 0)?;
        from.is_empty().then_some(value)
    }

    fn read(from: &mut &'a [u8], depth: usize) -> Option<Self> {
        if depth > 8 {
            return None;
        }
        let first = take(from, 1)?[0];
        let size = match first & 0x1f {
            small @ 0..=23 => u64::from(small),
            code @ 24..=27 => take(from, 1 << (code - 24))?.iter().fold(0, |n, b| n << 8 | u64::from(*b)),
            _ => return None,
        };
        let size = usize::try_from(size).ok();
        // Grown as it is read: a length says nothing of what is there.
        match first >> 5 {
            0 | 1 => Some(Cbor::Number),
            2 => take(from, size?).map(Cbor::Bytes),
            3 => std::str::from_utf8(take(from, size?)?).ok().map(Cbor::Text),
            4 => (0..size?).map(|_| Self::read(from, depth + 1)).collect::<Option<_>>().map(Cbor::List),
            5 => (0..size?).map(|_| Some((Self::read(from, depth + 1)?, Self::read(from, depth + 1)?))).collect::<Option<_>>().map(Cbor::Map),
            _ => None,
        }
    }

    /// The one value named `key`; none if there are two.
    fn get(&self, key: &str) -> Option<&Cbor<'a>> {
        let Cbor::Map(pairs) = self else { return None };
        let mut found = pairs.iter().filter(|(k, _)| k.text() == Some(key));
        found.next().filter(|_| found.next().is_none()).map(|(_, value)| value)
    }

    fn text(&self) -> Option<&'a str> {
        if let Cbor::Text(text) = self { Some(text) } else { None }
    }

    fn bytes(&self) -> Option<&'a [u8]> {
        if let Cbor::Bytes(bytes) = self { Some(bytes) } else { None }
    }
}

/// The next `n` bytes of `from`, which goes on after them.
fn take<'a>(from: &mut &'a [u8], n: usize) -> Option<&'a [u8]> {
    let (head, rest) = from.split_at_checked(n)?;
    *from = rest;
    Some(head)
}

#[cfg(test)]
#[path = "apple_tests.rs"]
mod tests;
