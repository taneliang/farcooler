//! Android Key Attestation, by Google's rules, and stricter in one: a
//! certificate that has lapsed is refused even where Google would take one
//! installed at the factory. That phone keeps its seven days.

use std::collections::BTreeMap;

use farcooler_protocol::android_apps::{AndroidApp, cert_digest};
use x509_parser::asn1_rs::{Any, FromDer, Tag};
use x509_parser::der_parser::oid;

use super::chain::{certificate, ends_at, has_key_of};
use super::{DOMAIN, Unproven};

/// Google's two roots. Newer phones' chains end at the second. A third is for
/// post-quantum keys, which a session key isn't.
const ROOTS: [&str; 2] = [include_str!("roots/android_rsa.pem"), include_str!("roots/android_p384.pem")];

const MALFORMED: Unproven = Unproven("not a key description");

/// `chain`'s phone id, and its certificates' serials for the revocation list,
/// if it shows the key at `point` was made in secure hardware by one of `apps`.
pub fn check(chain: &[Vec<u8>], point: &[u8], apps: &[AndroidApp], now_secs: i64) -> Result<([u8; 16], Vec<String>), Unproven> {
    check_to(&ROOTS, chain, point, apps, now_secs)
}

fn check_to(roots: &[&str], chain: &[Vec<u8>], point: &[u8], apps: &[AndroidApp], now_secs: i64) -> Result<([u8; 16], Vec<String>), Unproven> {
    let (said, serials) = described(roots, chain, point, now_secs)?;
    said.a_signing_key_made_there()?;
    said.by_one_of(apps)?;
    let phone = said.challenge.strip_prefix(DOMAIN).and_then(|id| id.try_into().ok()).ok_or(Unproven("no phone id"))?;
    Ok((phone, serials))
}

/// What the Keystore says of the key at `point`, if Google's root vouches for it.
fn described<'a>(roots: &[&str], chain: &'a [Vec<u8>], point: &[u8], now_secs: i64) -> Result<(Description<'a>, Vec<String>), Unproven> {
    let certs = chain.iter().map(|der| certificate(der)).collect::<Result<Vec<_>, _>>()?;
    let [signed @ .., last] = certs.as_slice() else { return Err(Unproven("no certificates")) };
    let root = roots.iter().find(|root| has_key_of(last, root)).ok_or(Unproven("not Google's root"))?;
    let [leaf, signers @ ..] = signed else { return Err(Unproven("no certificates")) };
    ends_at(signed, root, now_secs)?;
    if *leaf.public_key().subject_public_key.data != *point {
        return Err(Unproven("another key's"));
    }
    // An attested key can sign a certificate of its own, with any description
    // it likes, below its real one. So only the leaf may have one.
    let description = oid!(1.3.6.1.4.1.11129.2.1.17);
    if signers.iter().any(|c| c.extensions().iter().any(|e| e.oid == description)) {
        return Err(Unproven("signed by an attested key"));
    }
    // Where a certificate says how it was provisioned, it is the key's signer.
    let provisioned = oid!(1.3.6.1.4.1.11129.2.1.30);
    if signers.iter().skip(1).any(|c| c.extensions().iter().any(|e| e.oid == provisioned)) {
        return Err(Unproven("signed below its provisioned key"));
    }
    let said = leaf.get_extension_unique(&description).ok().flatten().ok_or(Unproven("no key description"))?;
    // The leaf's serial is 1 on every phone.
    Ok((Description::read(said.value)?, signers.iter().map(|c| serial(c.raw_serial())).collect()))
}

/// As Google's list writes one: lower-case hex, no leading zeros.
fn serial(raw: &[u8]) -> String {
    let hex: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    hex.trim_start_matches('0').to_string()
}

type Tagged<'a> = BTreeMap<u32, Any<'a>>;

/// The attestation extension's `KeyDescription`.
#[derive(Debug)]
struct Description<'a> {
    attested_in: u32,
    kept_in: u32,
    challenge: &'a [u8],
    /// What Android says, which is as good as its verified boot.
    software: Tagged<'a>,
    /// What the hardware says.
    hardware: Tagged<'a>,
}

impl<'a> Description<'a> {
    fn read(der: &'a [u8]) -> Result<Self, Unproven> {
        let parts = items(&one(der, Tag::Sequence)?)?;
        let [_, attested_in, _, kept_in, challenge, _, software, hardware] = parts.as_slice() else { return Err(MALFORMED) };
        Ok(Description {
            attested_in: number(attested_in, Tag::Enumerated)?,
            kept_in: number(kept_in, Tag::Enumerated)?,
            challenge: content(challenge, Tag::OctetString)?,
            software: tagged(software)?,
            hardware: tagged(hardware)?,
        })
    }

    /// A P-256 key made in the TEE or StrongBox, that only signs, on a phone
    /// that is locked and booted what its maker signed.
    fn a_signing_key_made_there(&self) -> Result<(), Unproven> {
        const TEE: u32 = 1;
        const STRONGBOX: u32 = 2;
        if ![self.attested_in, self.kept_in].iter().all(|at| [TEE, STRONGBOX].contains(at)) {
            return Err(Unproven("not in secure hardware"));
        }
        let hardware = |tag: u32| self.hardware.get(&tag).ok_or(Unproven("the hardware doesn't say"));
        let purposes = members(hardware(1)?)?;
        let [purpose] = purposes.as_slice() else { return Err(Unproven("not only for signing")) };
        for (value, wanted, why) in [
            (purpose, 2, "not only for signing"),
            (hardware(2)?, 3, "not an elliptic curve key"),
            (hardware(10)?, 1, "not P-256"),
            (hardware(702)?, 0, "not made in the hardware"),
        ] {
            if number(value, Tag::Integer)? != wanted {
                return Err(Unproven(why));
            }
        }
        let boot = items(hardware(704)?)?;
        let [_, locked, state, ..] = boot.as_slice() else { return Err(MALFORMED) };
        // DER's true is FF, and Verified is 0.
        if content(locked, Tag::Boolean)? != [0xff] || number(state, Tag::Enumerated)? != 0 {
            return Err(Unproven("the phone is unlocked, or didn't verify what it booted"));
        }
        Ok(())
    }

    /// The key is one app's alone, and that app is listed.
    fn by_one_of(&self, apps: &[AndroidApp]) -> Result<(), Unproven> {
        if [&self.software, &self.hardware].iter().any(|list| list.contains_key(&600)) {
            return Err(Unproven("any app's"));
        }
        let id = content(self.software.get(&709).ok_or(Unproven("no app"))?, Tag::OctetString)?;
        let id = items(&one(id, Tag::Sequence)?)?;
        let [packages, signers] = id.as_slice() else { return Err(MALFORMED) };
        let (packages, signers) = (members(packages)?, members(signers)?);
        let ([package], [signer]) = (packages.as_slice(), signers.as_slice()) else { return Err(Unproven("more than one app")) };
        let name = content(items(package)?.first().ok_or(MALFORMED)?, Tag::OctetString)?;
        let signer = content(signer, Tag::OctetString)?;
        let listed = |app: &AndroidApp| app.package.as_bytes() == name && app.sha256_cert_fingerprints.iter().any(|p| cert_digest(p).is_some_and(|d| d == *signer));
        if apps.iter().any(listed) { Ok(()) } else { Err(Unproven("another app")) }
    }
}

/// The one value in `der`, which must be `tag`'s.
fn one(der: &[u8], tag: Tag) -> Result<Any<'_>, Unproven> {
    match Any::from_der(der) {
        Ok(([], any)) if any.tag() == tag => Ok(any),
        _ => Err(MALFORMED),
    }
}

fn content<'a>(any: &Any<'a>, tag: Tag) -> Result<&'a [u8], Unproven> {
    if any.tag() == tag && any.class() == x509_parser::asn1_rs::Class::Universal { Ok(any.data) } else { Err(MALFORMED) }
}

fn number(any: &Any<'_>, tag: Tag) -> Result<u32, Unproven> {
    let bytes = content(any, tag)?;
    if bytes.is_empty() || bytes.len() > 4 || bytes[0] & 0x80 != 0 {
        return Err(MALFORMED);
    }
    Ok(bytes.iter().fold(0, |n, b| n << 8 | u32::from(*b)))
}

/// What a sequence holds.
fn items<'a>(any: &Any<'a>) -> Result<Vec<Any<'a>>, Unproven> {
    within(content(any, Tag::Sequence)?)
}

/// What a set holds.
fn members<'a>(any: &Any<'a>) -> Result<Vec<Any<'a>>, Unproven> {
    within(content(any, Tag::Set)?)
}

fn within(mut left: &[u8]) -> Result<Vec<Any<'_>>, Unproven> {
    let mut out = Vec::new();
    while !left.is_empty() {
        let (rest, any) = Any::from_der(left).map_err(|_| MALFORMED)?;
        out.push(any);
        left = rest;
    }
    Ok(out)
}

/// An `AuthorizationList`: each value under its tag, and none twice.
fn tagged<'a>(any: &Any<'a>) -> Result<Tagged<'a>, Unproven> {
    let mut out = Tagged::new();
    for item in items(any)? {
        let inner = match Any::from_der(item.data) {
            Ok(([], inner)) if item.class() == x509_parser::asn1_rs::Class::ContextSpecific => inner,
            _ => return Err(MALFORMED),
        };
        if out.insert(item.tag().0, inner).is_some() {
            return Err(MALFORMED);
        }
    }
    Ok(out)
}

#[cfg(test)]
#[path = "android_tests.rs"]
mod tests;
