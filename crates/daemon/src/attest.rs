//! Whether a session key is in a phone's secure hardware (ov-2167), by what
//! Apple or Google signed. `reports/ov-2167/design.md` has what each proves and
//! what it doesn't.
//!
//! - **iPhone** ([`apple`]): App Attest says a genuine copy of our app asked
//!   for these 32 bytes, and the app's native code makes them from a Secure
//!   Enclave key's point and the phone's id (`fc-device`, `PhoneKeys.swift`).
//! - **Android** ([`android`]): the Keystore's certificate for the key itself.
//!
//! Everything here is a client's bytes until the last signature is checked, so
//! what is read is small and of a fixed shape: see [`MAX_PROOF`].

mod android;
mod apple;
mod chain;
mod revoked;

use farcooler_fence::Platform;

/// The most bytes of proof read, all its parts together.
pub const MAX_PROOF: usize = 32 * 1024;
/// The most parts: an Android chain is four or five certificates.
pub const MAX_PARTS: usize = 8;

/// Opens what an iPhone's proof covers, and an Android key's challenge.
const DOMAIN: &[u8] = b"farcooler-phone-key-v1\0";

/// Why a proof was refused: for the runner's log, never a client.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unproven(pub &'static str);

/// A proof as `client.keep_session` brings it.
pub struct Proof<'a> {
    pub platform: Platform,
    pub parts: &'a [Vec<u8>],
    /// iOS: the phone's id, which the proof covers.
    pub phone: &'a [u8],
}

/// Whether `proof` shows that the key at `point` (65 bytes, uncompressed) is in
/// secure hardware, for an app of `app_host`'s, and which phone's.
pub async fn check(proof: &Proof<'_>, point: &[u8], app_host: &str, now_secs: i64) -> Result<[u8; 16], Unproven> {
    if proof.parts.len() > MAX_PARTS || proof.parts.iter().map(Vec::len).sum::<usize>() > MAX_PROOF {
        return Err(Unproven("too large"));
    }
    match proof.platform {
        Platform::Ios => {
            let [object] = proof.parts else { return Err(Unproven("not one attestation")) };
            let phone: [u8; 16] = proof.phone.try_into().map_err(|_| Unproven("no phone id"))?;
            apple::check(object, point, &phone, &farcooler_protocol::apple_apps::app_ids(app_host), now_secs)?;
            Ok(phone)
        }
        Platform::Android => {
            let apps = farcooler_protocol::android_apps::apps_in(farcooler_protocol::android_apps::APPS_JSON, app_host).unwrap_or_default();
            // Nothing below could pass, so nothing below is worth the work.
            if apps.is_empty() {
                return Err(Unproven("no Android app is listed"));
            }
            let (phone, serials) = android::check(proof.parts, point, &apps, now_secs)?;
            revoked::refuse(&serials).await?;
            Ok(phone)
        }
    }
}
