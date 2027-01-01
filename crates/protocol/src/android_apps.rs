//! The Android builds a passkey may sign for (ov-1965, ov-1945's plan item 6).
//!
//! A browser's assertion says where it came from as `https://<app host>`. One
//! made through Android's Credential Manager for an app says
//! `android:apk-key-hash:<hash>`, the base64url SHA-256 of the certificate the
//! app is signed with, and Play services makes one for the app host's RP ID
//! only if that host's `/.well-known/assetlinks.json` names the app and its
//! certificate (`delegate_permission/common.get_login_creds`).
//!
//! **One list, two readers**: `proto/android-apps.json`. The app host serves
//! it as `assetlinks.json` (services/web, `assetlinks.ts`), and a runner takes
//! an assertion from an Android origin only for a certificate it lists
//! ([`passkey_origins`]). So the runner never admits an app the host didn't
//! delegate to, and taking an app back out is one edit. sshd checks no
//! origin at all (crates/web `passkey.rs`), so this is the runner's own check
//! and the client's, not sshd's.
//!
//! **Only the owner's release certificates.** Never a debug keystore's: the
//! one React Native's template ships is public, so any app signed with it
//! could ask the passkey to sign. The list starts empty, and then no Android
//! build signs in and the host serves no file at all.

use serde::Deserialize;

/// `proto/android-apps.json`, as this build was compiled with it.
pub const APPS_JSON: &str = include_str!("../../../proto/android-apps.json");

/// One Android build, as `assetlinks.json` names its target.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct AndroidApp {
    /// The application id, `dev.farcooler.…`.
    pub package: String,
    /// The signing certificates' SHA-256, as `keytool -list` prints it:
    /// 32 bytes as upper-case hex pairs joined by colons.
    pub sha256_cert_fingerprints: Vec<String>,
}

#[derive(Deserialize)]
struct Apps {
    hosts: std::collections::BTreeMap<String, Vec<AndroidApp>>,
}

/// The apps `json` lists for `app_host`. Refused whole, with why, when any
/// entry is malformed: a half-read list is a list nobody checked.
pub fn apps_in(json: &str, app_host: &str) -> Result<Vec<AndroidApp>, String> {
    let apps: Apps = serde_json::from_str(json).map_err(|e| format!("android-apps.json: {e}"))?;
    for (host, list) in &apps.hosts {
        for app in list {
            let named = !app.package.is_empty()
                && app.package.split('.').count() >= 2
                && app.package.split('.').all(|part| part.starts_with(|c: char| c.is_ascii_alphabetic()) && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
            if !named {
                return Err(format!("android-apps.json: {host}: {:?} is not an application id", app.package));
            }
            if app.sha256_cert_fingerprints.is_empty() {
                return Err(format!("android-apps.json: {host}: {} names no certificate", app.package));
            }
            for print in &app.sha256_cert_fingerprints {
                cert_digest(print).ok_or_else(|| format!("android-apps.json: {host}: {print:?} is not a SHA-256 fingerprint"))?;
            }
        }
    }
    Ok(apps.hosts.get(app_host).cloned().unwrap_or_default())
}

/// The 32 bytes of `AA:BB:…`, upper-case hex pairs and colons only.
pub fn cert_digest(print: &str) -> Option<[u8; 32]> {
    let pairs: Vec<&str> = print.split(':').collect();
    if pairs.len() != 32 {
        return None;
    }
    let mut out = [0u8; 32];
    for (at, pair) in pairs.iter().enumerate() {
        if pair.len() != 2 || !pair.bytes().all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F')) {
            return None;
        }
        out[at] = u8::from_str_radix(pair, 16).ok()?;
    }
    Some(out)
}

/// The origin Credential Manager writes in clientDataJSON for an app signed
/// with the certificate whose SHA-256 is `print`.
pub fn android_origin(print: &str) -> Option<String> {
    cert_digest(print).map(|digest| format!("android:apk-key-hash:{}", base64url(&digest)))
}

/// Every origin an assertion for `app_host` may come from, in `json`: the
/// host's own page, then each listed certificate's app.
pub fn passkey_origins_in(json: &str, app_host: &str) -> Result<Vec<String>, String> {
    let mut origins = vec![format!("https://{app_host}")];
    for app in apps_in(json, app_host)? {
        origins.extend(app.sha256_cert_fingerprints.iter().filter_map(|print| android_origin(print)));
    }
    Ok(origins)
}

/// [`passkey_origins_in`] for this build's list. A list that doesn't read
/// (a test holds the shipped one to reading) admits the page alone.
pub fn passkey_origins(app_host: &str) -> Vec<String> {
    passkey_origins_in(APPS_JSON, app_host).unwrap_or_else(|_| vec![format!("https://{app_host}")])
}

/// Base64url without padding, as WebAuthn writes a hash.
fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..=chunk.len() {
            out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A made-up certificate's fingerprint: 00, 01, … 1F.
    fn print() -> String {
        (0u8..32).map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":")
    }

    fn listing(host: &str, entry: &str) -> String {
        format!(r#"{{"hosts":{{"{host}":[{entry}]}}}}"#)
    }

    #[test]
    fn the_shipped_list_reads_and_names_both_hosts() {
        for host in [crate::Channel::Stable.app_host(), crate::Channel::Canary.app_host()] {
            apps_in(APPS_JSON, host).expect("proto/android-apps.json reads");
            assert!(APPS_JSON.contains(&format!("\"{host}\"")), "{host} is not in the list");
        }
        // No debug keystore, ever: React Native's template's is public.
        assert!(!APPS_JSON.contains("FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C"));
    }

    /// ov-2324: the canary host lists Play's app signing certificate for the
    /// canary app and nothing else, and the production host lists nothing.
    #[test]
    fn the_shipped_list_names_the_canary_app_alone() {
        const PLAY: &str = "10:F8:66:59:08:06:6C:C4:B8:95:4F:37:E1:A0:33:10:51:AA:3F:61:27:DA:D8:0F:58:AD:3F:D1:FF:E6:C9:70";
        let canary = crate::Channel::Canary.app_host();
        let stable = crate::Channel::Stable.app_host();
        assert_eq!(
            apps_in(APPS_JSON, canary).unwrap(),
            vec![AndroidApp { package: "com.farcooler.android.canary".into(), sha256_cert_fingerprints: vec![PLAY.into()] }]
        );
        assert_eq!(apps_in(APPS_JSON, stable).unwrap(), vec![]);
        assert_eq!(passkey_origins(canary), vec![format!("https://{canary}"), android_origin(PLAY).unwrap()]);
        assert_eq!(passkey_origins(stable), vec![format!("https://{stable}")]);
    }

    #[test]
    fn an_origin_is_the_certificates_hash_in_base64url() {
        // base64url of 00..1F, as WebAuthn writes it: no padding.
        assert_eq!(android_origin(&print()).unwrap(), "android:apk-key-hash:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8");
        let mut lower = print();
        lower.replace_range(0..2, "0a");
        assert!(android_origin(&lower).is_none(), "lower case");
        assert!(android_origin(&print()[3..]).is_none(), "31 bytes");
        assert!(android_origin(&print().replace(':', "")).is_none(), "no colons");
    }

    #[test]
    fn the_page_comes_first_and_each_listed_app_after() {
        let host = "app.canary.farcooler.com";
        let json = listing(host, &format!(r#"{{"package":"dev.farcooler.app","sha256_cert_fingerprints":["{}"]}}"#, print()));
        assert_eq!(
            passkey_origins_in(&json, host).unwrap(),
            vec!["https://app.canary.farcooler.com".to_string(), android_origin(&print()).unwrap()]
        );
        // Another host's apps are not this host's.
        assert_eq!(passkey_origins_in(&json, "app.farcooler.com").unwrap(), vec!["https://app.farcooler.com".to_string()]);
        // The empty list admits the page alone.
        assert_eq!(passkey_origins_in(r#"{"hosts":{}}"#, host).unwrap(), vec![format!("https://{host}")]);
    }

    #[test]
    fn a_malformed_entry_refuses_the_whole_list() {
        let host = "app.farcooler.com";
        for entry in [
            format!(r#"{{"package":"","sha256_cert_fingerprints":["{}"]}}"#, print()),
            format!(r#"{{"package":"nodots","sha256_cert_fingerprints":["{}"]}}"#, print()),
            format!(r#"{{"package":"dev.1farcooler","sha256_cert_fingerprints":["{}"]}}"#, print()),
            r#"{"package":"dev.farcooler.app","sha256_cert_fingerprints":[]}"#.to_string(),
            r#"{"package":"dev.farcooler.app","sha256_cert_fingerprints":["AB:CD"]}"#.to_string(),
        ] {
            assert!(passkey_origins_in(&listing(host, &entry), "app.canary.farcooler.com").is_err(), "{entry}");
        }
    }
}
