use base64ct::{Base64, Encoding};
use rcgen::{BasicConstraints, CertificateParams, CustomExtension, DnType, IsCa, Issuer, KeyPair, PKCS_ECDSA_P256_SHA256};

use super::*;

const NOW: i64 = 1_800_000_000;
const APP: &str = "TEAM.com.example.app";
const PHONE: [u8; 16] = [7; 16];

/// An attestation as Apple's page prints one, by their own root.
const SAMPLE: &str = include_str!("testdata/apple_sample.b64");
/// 2026-04-21, inside the three days it was good for.
const SAMPLE_NOW: i64 = 1_776_772_800;

#[test]
fn apples_own_sample_reads_and_only_for_what_it_was_asked() {
    let object = Base64::decode_vec(SAMPLE.trim()).unwrap();
    // Their sample was asked for these bytes as they are, not for their hash.
    let asked = b"example_server_challenge";
    let said = attested(ROOT, &object, asked, SAMPLE_NOW).unwrap();
    assert_eq!(said.app[..], Sha256::digest(b"1234567890.com.example.myapp")[..]);
    assert_eq!((said.category, said.build.as_deref()), (Some([1, 0, 0, 0]), Some("1")));
    assert_eq!(attested(ROOT, &object, &[0; 32], SAMPLE_NOW).unwrap_err(), Unproven("for another key"));
    for late in [SAMPLE_NOW - 5 * 86_400, SAMPLE_NOW + 5 * 86_400] {
        assert!(attested(ROOT, &object, asked, late).is_err(), "outside its days");
    }
    // Any byte of it changed, and it is refused, never a panic.
    for at in 0..object.len() {
        let mut changed = object.clone();
        changed[at] ^= 0x01;
        let read = attested(ROOT, &changed, asked, SAMPLE_NOW);
        // The receipt is for Apple's servers, and nothing here reads it.
        let receipt = object.windows(7).position(|w| w == b"receipt").unwrap();
        let auth = object.windows(8).position(|w| w == b"authData").unwrap();
        // A certificate says its signature's kind twice, once unsigned, and that one's tag is read loosely.
        let kind = object[at..].starts_with(&[0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03]);
        assert!(read.is_err() || kind || (receipt..auth).contains(&at), "byte {at}");
        assert!(attested(ROOT, &object[..at], asked, SAMPLE_NOW).is_err(), "cut at {at}");
    }
}

fn head(kind: u8, len: usize) -> Vec<u8> {
    let mut out = vec![kind << 5 | 25];
    out.extend_from_slice(&u16::try_from(len).unwrap().to_be_bytes());
    out
}
fn bytes(b: &[u8]) -> Vec<u8> {
    [head(2, b.len()), b.to_vec()].concat()
}
fn text(t: &str) -> Vec<u8> {
    [head(3, t.len()), t.as_bytes().to_vec()].concat()
}
fn map(pairs: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut out = head(5, pairs.len());
    for (key, value) in pairs {
        out.extend(text(key));
        out.extend_from_slice(value);
    }
    out
}

/// Everything a made-up attestation can get wrong.
struct Made {
    app: &'static str,
    point: Vec<u8>,
    phone: [u8; 16],
    aaguid: [u8; 16],
    counter: u8,
    category: Option<u32>,
    /// What `…100.8.7` says, beside the access rule.
    ruled: Option<&'static [u8]>,
    fmt: &'static str,
    credential: Option<Vec<u8>>,
    lapsed: bool,
    ca: bool,
}

fn made() -> Made {
    Made { app: APP, point: vec![4; 65], phone: PHONE, aaguid: *PRODUCTION, counter: 0, category: Some(2), ruled: None, fmt: "apple-appattest", credential: None, lapsed: false, ca: true }
}

fn authority(name: &str, ca: bool) -> (CertificateParams, KeyPair) {
    let mut params = CertificateParams::default();
    params.distinguished_name.push(DnType::CommonName, name);
    if ca {
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    }
    (params, KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap())
}

/// The root's PEM and an attestation under it.
fn attest(made: &Made) -> (String, Vec<u8>) {
    let (root, root_key) = authority("root", true);
    let root_pem = root.self_signed(&root_key).unwrap().pem();
    let root = Issuer::new(root, root_key);
    let (middle, middle_key) = authority("middle", made.ca);
    let middle_der = middle.signed_by(&middle_key, &root).unwrap().der().to_vec();
    let middle = Issuer::new(middle, middle_key);

    let (mut leaf, leaf_key) = authority("leaf", false);
    let credential = made.credential.clone().unwrap_or_else(|| Sha256::digest(leaf_key.public_key_raw()).to_vec());
    let mut auth = Sha256::digest(made.app.as_bytes()).to_vec();
    auth.extend_from_slice(&[0x40, 0, 0, 0, made.counter]);
    auth.extend_from_slice(&made.aaguid);
    auth.extend_from_slice(&u16::try_from(credential.len()).unwrap().to_be_bytes());
    auth.extend_from_slice(&credential);
    auth.extend(map(&[]));
    if let Some(category) = made.category {
        auth.extend(map(&[("apple_validation_category_01", bytes(&category.to_le_bytes())), ("apple_bundle_version_01", text("42"))]));
    }
    let asked = Sha256::new().chain_update(DOMAIN).chain_update(&made.point).chain_update(made.phone).finalize();
    let nonce = Sha256::new().chain_update(&auth).chain_update(asked).finalize();
    let said = [&[0x30, 0x24, 0xa1, 0x22, 0x04, 0x20][..], &nonce].concat();
    leaf.custom_extensions.push(CustomExtension::from_oid_content(&[1, 2, 840, 113635, 100, 8, 2], said));
    if let Some(platform) = made.ruled {
        leaf.custom_extensions.push(CustomExtension::from_oid_content(&[1, 2, 840, 113635, 100, 8, 6], vec![0x30, 0]));
        leaf.custom_extensions.push(CustomExtension::from_oid_content(&[1, 2, 840, 113635, 100, 8, 7], platform.to_vec()));
    }
    if made.lapsed {
        leaf.not_after = rcgen::date_time_ymd(2020, 1, 1);
    }
    let leaf = leaf.signed_by(&leaf_key, &middle).unwrap().der().to_vec();
    let x5c = [head(4, 2), bytes(&leaf), bytes(&middle_der)].concat();
    (root_pem, map(&[("fmt", text(made.fmt)), ("attStmt", map(&[("x5c", x5c), ("receipt", bytes(&[0]))])), ("authData", bytes(&auth))]))
}

fn checked(made: &Made) -> Result<(), Unproven> {
    let (root, object) = attest(made);
    check_to(&root, &object, &[4; 65], &PHONE, &[APP.to_string()], NOW)
}

#[test]
fn our_app_on_a_real_phone_is_taken_from_testflight_the_store_or_an_ios_that_does_not_say() {
    for category in [Some(2), Some(4), None] {
        assert_eq!(checked(&Made { category, ..made() }), Ok(()), "{category:?}");
    }
    assert_eq!(checked(&Made { ruled: Some(IPHONE), ..made() }), Ok(()), "a newer iPhone, which has the access rule too");
    let (_, object) = attest(&made());
    assert!(check(&object, &[4; 65], &PHONE, &[APP.to_string()], NOW).is_err(), "a root of somebody's own");
}

#[test]
fn anything_else_is_refused_for_its_own_reason() {
    let cases = [
        (Made { app: "TEAM.com.example.other", ..made() }, "another app"),
        (Made { point: vec![5; 65], ..made() }, "for another key"),
        (Made { phone: [8; 16], ..made() }, "for another key"),
        (Made { aaguid: *b"appattestdevelop", ..made() }, "not made in production"),
        (Made { counter: 1, ..made() }, "used before"),
        (Made { category: Some(1), ..made() }, "not from TestFlight or the App Store"),
        (Made { category: Some(3), ..made() }, "not from TestFlight or the App Store"),
        (Made { category: Some(5), ..made() }, "not from TestFlight or the App Store"),
        (Made { ruled: Some(b"\xbf\x88\x02\x08\x04\x06macosx"), ..made() }, "a Mac's"),
        (Made { fmt: "packed", ..made() }, "not an attestation object"),
        (Made { credential: Some(vec![1; 32]), ..made() }, "the credential isn't the certificate's"),
        (Made { lapsed: true, ..made() }, "the attestation has lapsed"),
        (Made { ca: false, ..made() }, "no certificate authority"),
    ];
    for (made, why) in cases {
        assert_eq!(checked(&made), Err(Unproven(why)));
    }
}

#[test]
fn cbor_that_lies_about_its_size_or_nests_for_ever_is_refused() {
    for bad in [&[0x5b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff][..], &[0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], &[0x81; 64], &[0x5f], &[0xf5], &[0xc0, 0], &[], &[0, 0]] {
        assert_eq!(Cbor::whole(bad), None, "{bad:x?}");
    }
    assert_eq!(Cbor::whole(&map(&[("a", bytes(&[1])), ("a", bytes(&[2]))])).unwrap().get("a"), None, "named twice");
}
