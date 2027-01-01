use rcgen::{BasicConstraints, CertificateParams, CustomExtension, DnType, IsCa, Issuer, KeyPair, PKCS_ECDSA_P256_SHA256};
use x509_parser::pem::Pem;

use super::*;

const NOW: i64 = 1_800_000_000;
const DESCRIPTION: [u64; 10] = [1, 3, 6, 1, 4, 1, 11129, 2, 1, 17];
const PROVISIONED: [u64; 10] = [1, 3, 6, 1, 4, 1, 11129, 2, 1, 30];

/// Two real phones' chains, from Google's `android/keyattestation` (Apache 2.0):
/// one certified at the factory under the RSA root, one provisioned since under
/// the P-384 root.
const FACTORY: &str = include_str!("testdata/android_factory_rsa.pem");
const PROVISIONED_P384: &str = include_str!("testdata/android_rkp_p384.pem");

fn ders(pem: &str) -> Vec<Vec<u8>> {
    Pem::iter_from_buffer(pem.as_bytes()).map(|p| p.unwrap().contents).collect()
}

fn point_of(der: &[u8]) -> Vec<u8> {
    certificate(der).unwrap().public_key().subject_public_key.data.to_vec()
}

#[test]
fn real_phones_chains_read_to_both_of_googles_roots() {
    // January and late February 2026, while each chain was good.
    for (pem, at, level, signs_only) in [(FACTORY, 1_768_000_000, 1, true), (PROVISIONED_P384, 1_772_000_000, 2, false)] {
        let chain = ders(pem);
        let point = point_of(&chain[0]);
        let (said, serials) = described(&ROOTS, &chain, &point, at).unwrap();
        assert_eq!((said.attested_in, said.kept_in, serials.len()), (level, level, chain.len() - 2));
        // The second also verifies, which a session key never does.
        assert_eq!(said.a_signing_key_made_there().is_ok(), signs_only);
        assert_eq!(said.by_one_of(&[app()]), Err(Unproven("another app")));
        assert!(described(&ROOTS, &chain, &[4; 65], at).is_err(), "another key's");
        assert!(described(&ROOTS, &chain, &point, NOW).is_err(), "lapsed");
        assert!(described(&ROOTS, &chain[..chain.len() - 1], &point, at).is_err(), "no root");
        assert!(described(&ROOTS, &chain[1..], &point, at).is_err(), "no leaf");
        for cert in 0..chain.len() {
            for byte in (0..chain[cert].len()).step_by(7) {
                let mut changed = chain.clone();
                changed[cert][byte] ^= 1;
                // Of the root only its key is read. Elsewhere the kind of signature is said twice, once unsigned.
                let signed = |c: &[Vec<u8>]| certificate(&c[cert]).map(|c| (c.tbs_certificate.as_ref().to_vec(), c.signature_value.data.to_vec())).ok();
                let same = signed(&changed) == signed(&chain);
                assert!(same || cert == chain.len() - 1 || described(&ROOTS, &changed, &point, at).is_err(), "certificate {cert}, byte {byte}");
            }
        }
    }
    let vending = AndroidApp { package: "com.android.vending".into(), sha256_cert_fingerprints: vec!["F0:FD:6C:5B:41:0F:25:CB:25:C3:B5:33:46:C8:97:2F:AE:30:F8:EE:74:11:DF:91:04:80:AD:6B:2D:60:DB:83".into()] };
    let chain = ders(FACTORY);
    assert_eq!(described(&ROOTS, &chain, &point_of(&chain[0]), 1_768_000_000).unwrap().0.by_one_of(&[vending]), Ok(()));
}

#[test]
fn a_serial_is_written_as_googles_list_writes_it() {
    assert_eq!(serial(&[0x00, 0x0c, 0x35, 0xff]), "c35ff");
}

fn app() -> AndroidApp {
    AndroidApp { package: "com.example.app".into(), sha256_cert_fingerprints: vec![["AB"; 32].join(":")] }
}

fn der(tag: &[u8], content: &[u8]) -> Vec<u8> {
    let len = content.len();
    let size = if len < 128 { vec![u8::try_from(len).unwrap()] } else { vec![0x82, u8::try_from(len >> 8).unwrap(), (len & 0xff) as u8] };
    [tag, &size, content].concat()
}
fn seq(parts: &[Vec<u8>]) -> Vec<u8> {
    der(&[0x30], &parts.concat())
}
fn set(parts: &[Vec<u8>]) -> Vec<u8> {
    der(&[0x31], &parts.concat())
}
fn int(n: u8) -> Vec<u8> {
    der(&[2], &[n])
}
fn octets(b: &[u8]) -> Vec<u8> {
    der(&[4], b)
}
/// `[tag] EXPLICIT`.
fn at(tag: u16, value: Vec<u8>) -> Vec<u8> {
    if tag < 31 { der(&[0xa0 | tag as u8], &value) } else { der(&[0xbf, 0x80 | (tag >> 7) as u8, (tag & 0x7f) as u8], &value) }
}

/// Everything a made-up description can get wrong.
#[derive(Clone)]
struct Made {
    level: u8,
    purposes: Vec<u8>,
    algorithm: u8,
    curve: u8,
    origin: u8,
    locked: u8,
    boot: u8,
    challenge: Vec<u8>,
    packages: Vec<&'static str>,
    signer: [u8; 32],
    /// Added to the software's list, and the hardware's.
    software: Vec<u8>,
    hardware: Vec<u8>,
}

fn made() -> Made {
    Made { level: 1, purposes: vec![2], algorithm: 3, curve: 1, origin: 0, locked: 0xff, boot: 0, challenge: [DOMAIN, &[9; 16]].concat(), packages: vec!["com.example.app"], signer: [0xab; 32], software: vec![], hardware: vec![] }
}

fn description(m: &Made) -> Vec<u8> {
    let id = seq(&[set(&m.packages.iter().map(|p| seq(&[octets(p.as_bytes()), int(1)])).collect::<Vec<_>>()), set(&[octets(&m.signer)])]);
    let boot = seq(&[octets(&[1; 32]), der(&[1], &[m.locked]), der(&[10], &[m.boot]), octets(&[2; 32])]);
    let hardware = [
        at(1, set(&m.purposes.iter().map(|p| int(*p)).collect::<Vec<_>>())), at(2, int(m.algorithm)), at(10, int(m.curve)), at(702, int(m.origin)), at(704, boot), m.hardware.clone(),
    ];
    let level = der(&[10], &[m.level]);
    seq(&[int(100), level.clone(), int(100), level, octets(&m.challenge), octets(&[]), seq(&[at(709, octets(&id)), m.software.clone()]), seq(&hardware)])
}

fn named(name: &str, ca: bool, extensions: &[(&[u64], Vec<u8>)]) -> (CertificateParams, KeyPair) {
    let mut params = CertificateParams::default();
    params.distinguished_name.push(DnType::CommonName, name);
    if ca {
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    }
    params.custom_extensions = extensions.iter().map(|(oid, value)| CustomExtension::from_oid_content(oid, value.clone())).collect();
    (params, KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap())
}

/// Certificates from the root down, each signed by the one before: the root's
/// PEM, and the chain leaf first.
fn issued(certs: Vec<(CertificateParams, KeyPair)>) -> (String, Vec<Vec<u8>>) {
    let mut chain = Vec::new();
    let mut root = String::new();
    let mut issuer: Option<Issuer<'static, KeyPair>> = None;
    for (params, key) in certs {
        let cert = match &issuer {
            None => params.self_signed(&key).unwrap(),
            Some(issuer) => params.signed_by(&key, issuer).unwrap(),
        };
        if root.is_empty() {
            root = cert.pem();
        }
        chain.insert(0, cert.der().to_vec());
        issuer = Some(Issuer::new(params, key));
    }
    (root, chain)
}

fn checked(root: &str, chain: &[Vec<u8>]) -> Result<[u8; 16], Unproven> {
    check_to(&[root], chain, &point_of(&chain[0]), &[app()], NOW).map(|(phone, _)| phone)
}

fn of(m: &Made) -> Result<[u8; 16], Unproven> {
    let (root, chain) = issued(vec![named("root", true, &[]), named("signer", true, &[]), named("key", false, &[(&DESCRIPTION, description(m))])]);
    checked(&root, &chain)
}

#[test]
fn a_key_our_app_made_in_hardware_is_taken_with_its_phones_id() {
    for level in [1, 2] {
        assert_eq!(of(&Made { level, ..made() }), Ok([9; 16]));
    }
    let (_, chain) = issued(vec![named("root", true, &[]), named("signer", true, &[]), named("key", false, &[(&DESCRIPTION, description(&made()))])]);
    assert_eq!(check(&chain, &point_of(&chain[0]), &[app()], NOW).unwrap_err(), Unproven("not Google's root"));
}

#[test]
fn anything_else_is_refused_for_its_own_reason() {
    let boot = "the phone is unlocked, or didn't verify what it booted";
    let cases = [
        (Made { level: 0, ..made() }, "not in secure hardware"),
        (Made { purposes: vec![2, 3], ..made() }, "not only for signing"),
        (Made { purposes: vec![7], ..made() }, "not only for signing"),
        (Made { algorithm: 1, ..made() }, "not an elliptic curve key"),
        (Made { curve: 2, ..made() }, "not P-256"),
        (Made { origin: 2, ..made() }, "not made in the hardware"),
        (Made { locked: 0, ..made() }, boot),
        (Made { boot: 1, ..made() }, boot),
        (Made { boot: 2, ..made() }, boot),
        (Made { challenge: b"fc.session.r1".to_vec(), ..made() }, "no phone id"),
        (Made { challenge: [DOMAIN, &[9; 15]].concat(), ..made() }, "no phone id"),
        (Made { packages: vec!["com.example.other"], ..made() }, "another app"),
        (Made { packages: vec!["com.example.app", "com.example.other"], ..made() }, "more than one app"),
        (Made { signer: [0xac; 32], ..made() }, "another app"),
        (Made { software: at(600, der(&[5], &[])), ..made() }, "any app's"),
        (Made { hardware: at(600, der(&[5], &[])), ..made() }, "any app's"),
        (Made { hardware: at(702, int(0)), ..made() }, "not a key description"),
    ];
    for (made, why) in cases {
        assert_eq!(of(&made), Err(Unproven(why)));
    }
}

/// The shipped list (ov-2324): a canary runner keeps a key of the canary app as
/// Play signs it, and of no other package or certificate. The production host
/// lists no app, so there it keeps none.
#[test]
fn the_shipped_list_takes_the_canary_app_alone() {
    use farcooler_protocol::Channel;
    use farcooler_protocol::android_apps::{APPS_JSON, apps_in};
    let play = cert_digest("10:F8:66:59:08:06:6C:C4:B8:95:4F:37:E1:A0:33:10:51:AA:3F:61:27:DA:D8:0F:58:AD:3F:D1:FF:E6:C9:70").unwrap();
    let ours = || Made { packages: vec!["com.farcooler.android.canary"], signer: play, ..made() };
    let taken = |m: &Made, channel: Channel| {
        let (root, chain) = issued(vec![named("root", true, &[]), named("signer", true, &[]), named("key", false, &[(&DESCRIPTION, description(m))])]);
        let apps = apps_in(APPS_JSON, channel.app_host()).unwrap();
        check_to(&[&root], &chain, &point_of(&chain[0]), &apps, NOW).map(|(phone, _)| phone)
    };
    assert_eq!(taken(&ours(), Channel::Canary), Ok([9; 16]));
    let refused = Err(Unproven("another app"));
    assert_eq!(taken(&Made { packages: vec!["com.farcooler.android"], ..ours() }, Channel::Canary), refused, "another package");
    assert_eq!(taken(&Made { signer: [0xab; 32], ..ours() }, Channel::Canary), refused, "another certificate");
    assert_eq!(taken(&ours(), Channel::Stable), refused, "the production host");
}

/// A phone's own signing key can sign a certificate for a key made anywhere,
/// saying whatever it likes of it.
#[test]
fn a_certificate_an_attested_key_signed_is_refused() {
    let real = || named("key", true, &[(&DESCRIPTION, description(&made()))]);
    let (root, chain) = issued(vec![named("root", true, &[]), named("signer", true, &[]), real(), named("made up", false, &[(&DESCRIPTION, description(&made()))])]);
    assert_eq!(checked(&root, &chain), Err(Unproven("signed by an attested key")));
    // Without one of its own, it says nothing.
    let (root, chain) = issued(vec![named("root", true, &[]), named("signer", true, &[]), named("key", false, &[])]);
    assert_eq!(checked(&root, &chain), Err(Unproven("no key description")));
}

#[test]
fn a_chain_out_of_order_lapsed_or_provisioned_further_up_is_refused() {
    let leaf = || named("key", false, &[(&DESCRIPTION, description(&made()))]);
    let (root, mut chain) = issued(vec![named("root", true, &[]), named("upper", true, &[]), named("lower", true, &[(&PROVISIONED, vec![0xa0])]), leaf()]);
    assert_eq!(checked(&root, &chain), Ok([9; 16]), "its key's signer was provisioned");
    chain.swap(1, 2);
    assert_eq!(checked(&root, &chain), Err(Unproven("a certificate isn't the next one's")));

    let (root, chain) = issued(vec![named("root", true, &[]), named("upper", true, &[(&PROVISIONED, vec![0xa0])]), named("lower", true, &[]), leaf()]);
    assert_eq!(checked(&root, &chain), Err(Unproven("signed below its provisioned key")));

    let mut old = named("signer", true, &[]);
    old.0.not_after = rcgen::date_time_ymd(2020, 1, 1);
    let (root, chain) = issued(vec![named("root", true, &[]), old, leaf()]);
    assert_eq!(checked(&root, &chain), Err(Unproven("a certificate isn't valid now")));

    // Two roots of one name: the chain is by the other's key.
    let (_, chain) = issued(vec![named("root", true, &[]), named("signer", true, &[]), leaf()]);
    assert_eq!(checked(&root, &chain), Err(Unproven("not Google's root")));
}
