//! Step-up on the runner (ov-856, slice 3 of `reports/ov-856/design.md`
//! sections 3 and 6, with the security review's B2 and B3 and S1, S6 and S9).
//!
//! An admin action from a remote device carries a signature, made with the
//! person's own user verification, over exactly that action. This module is
//! the runner's half: the challenges, the verifiers and the admission of one
//! request. The app's half is a later slice.
//!
//! - **Step-up is not scope.** [`admit`] hands the dispatcher a [`Stepped`]
//!   next to the request; the connection's [`Peer`] keeps the scope its line
//!   has, so every `== HostAdmin` test still means "this line is
//!   `host_admin`" (B2). [`may_admin`] is the one predicate that lets a
//!   `control` line past an admin method's gate, and it names the method.
//! - **Step-up never writes a shell line.** `client.enroll` refuses
//!   `shell_access` and `host_admin` from any remote device, stepped up or not
//!   (`person_access::enroll`).
//! - **A request is signed as the runner will run it** (S1). `action_bytes` is
//!   the request with `request_id` and `step_up` cleared; the runner decodes
//!   the request it executes from those bytes, and refuses it unless they
//!   re-encode to themselves (an unknown field is dropped by decoding, so it
//!   would not) and the outer request, so cleared, is the same message.
//! - **A challenge is one assertion** (S9): 32 random bytes, tied to the
//!   session that asked, good for [`CHALLENGE_MS`], at most [`LIVE_CHALLENGES`]
//!   live at once. It is spent before the signature is checked, and stays
//!   spent when the action then fails.
//! - **Two verifiers.** `p256-sha256`: an ECDSA P-256 signature (DER) over the
//!   statement, from a Secure Enclave or Keystore key. `webauthn-es256`: a
//!   passkey's assertion, whose client data must name this app's origin, a
//!   challenge that is the statement's hash, and whose authenticator data must
//!   carry this app's RP ID hash and the user-presence and user-verification
//!   flags.
//! - **Only a trusted key signs** (B3), and a browser's key (WebAuthn) only
//!   for the defensive actions in [`DEFENSIVE`] (owner's decision 2).
//! - **A browser may approve a browser** (ov-1490), the one exception to the
//!   line above: `client.enroll` signed with the passkey on its own line
//!   ([`ALG_PASSKEY_LINE`]), person verified, and only for another passkey at
//!   `control` or below. The same signature serves `client.revoke`.
//! - **A browser's session key is asked for the same way** (ov-1948, the
//!   ov-1927 review's S-1 and W-2): `client.enroll_session` runs only signed
//!   by the passkey on the browser's own line, the person verified, over that
//!   exact request ([`SIGNED_BY_LINE`]). A page that logs in with a touch
//!   can't add a key without asking the person again. The login itself may be
//!   that asking (ov-1968): an SSH login the passkey signed with the person
//!   verified, naming this very key (ov-2148), spent once
//!   ([`ALG_PASSKEY_LOGIN`]).
//! - **A key must be asked for.** A device that holds a trusted key and is the
//!   owner's or an Admin's must step up for the methods in [`METHODS`]
//!   ([`needs_step_up`]); one with no trusted key keeps what it had, and
//!   gains nothing new.

use std::collections::VecDeque;
use std::sync::Mutex;

use base64ct::{Base64UrlUnpadded, Encoding};
use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{Request, StepUp};
use farcooler_store::Store;
use farcooler_store::access::Access;
use farcooler_transport::Peer;
use p256::ecdsa::signature::hazmat::PrehashVerifier;
use p256::ecdsa::{Signature, VerifyingKey};
use prost::Message;
use sha2::{Digest, Sha256};

use crate::people::{Person, person_of_device};
use crate::service::Service;
use crate::sessions::Session;

/// A device key (Secure Enclave, Keystore): ECDSA P-256 over SHA-256 of the
/// statement, DER.
pub const ALG_DEVICE: &str = "p256-sha256";
/// A browser's passkey (WebAuthn, ES256).
pub const ALG_WEBAUTHN: &str = "webauthn-es256";
/// A browser's assertion checked against the passkey on its own
/// `authorized_keys` line, not against a step-up key it registered: it can
/// register none. It is good for one thing, approving another browser
/// (ov-1490), and for nothing else.
pub const ALG_PASSKEY_LINE: &str = "webauthn-line-es256";
/// A browser's SSH login, made by the passkey on its own line with the person
/// verified, offered as the signature for a session key (ov-1968): the one
/// touch that signs in after a key expired or was revoked also enrolls the
/// next. Good for `client.enroll_session` only ([`admit_passkey_login`]).
pub const ALG_PASSKEY_LOGIN: &str = "webauthn-login-es256";

/// The methods that take a step-up from a remote device. `step_up` on any
/// other is refused (S9).
pub const METHODS: [&str; 9] = [
    "client.revoke", "client.enroll", "member.set", "member.remove", "member.set_role", "client.approve_step_up",
    "member.set_access", "client.set_cap", "ceremony.authority",
];

/// The methods a browser runs only signed by the passkey on its own line,
/// whoever the person is (ov-1948): adding a key of its own. Not in
/// [`METHODS`], which are admin actions: any browser may keep a session key
/// for the line it has, at that line's scope, so the signature is checked
/// against the line and not against the person's rank.
pub const SIGNED_BY_LINE: [&str; 1] = ["client.enroll_session"];

/// The methods that may carry a step-up and never need one (ov-974): a
/// person's answer may be signed on their phone. Unsigned, it is the same
/// answer.
pub const OPTIONAL: [&str; 1] = ["task.note"];

/// The Mac app's own key on the runner's socket (ov-974): a Secure Enclave
/// key that asks for Touch ID or the login password each time it signs. It
/// signs only a [`LOCAL_SIGNED`] method, and only the app puts it here
/// (`step_up_rpc::set_key`, by the app's code signature). Not a client id: a
/// device's never holds a `:` (`farcooler_fence`), so no line can be it.
pub const LOCAL_APP: &str = "local:app";
/// What the Mac app's key signs on the socket: the owner's grant, and an
/// approval of a device's key, which then vouches for it (ov-974, B1).
pub const LOCAL_SIGNED: [&str; 2] = ["task.note", "client.approve_step_up"];
/// The host pin a [`LOCAL_APP`] statement names: the socket has no host key
/// to pin, and the key is this runner's alone.
pub const LOCAL_PIN: &str = "local";

/// What a browser's key may do (decision 2): take access away. Never add,
/// bind, raise, propose or approve a key.
pub const DEFENSIVE: [&str; 2] = ["client.revoke", "member.remove"];

/// Whether a phone or Mac with no trusted key still does admin actions
/// without a step-up: the transition. The apps (slice 4: the Mac, the iPhone
/// and Android) can now register a key, so for a device it ends by itself the
/// moment its key is trusted ([`needs_step_up`] asks for a signature from then
/// on, whatever this says). What this constant decides is the rest: a device
/// that has registered nothing. Left true, such a device keeps the admin it
/// has; false, a remote device with no trusted key gets no admin
/// (`reports/ov-856/slice3-review.md` section 1). Which release flips it, and
/// whether it follows a minimum app version, is the coordinator's call, not a
/// slice's. A browser is never in this transition: it can't hold a key to ask
/// for, see [`browser_refused`].
///
/// **On a runner with no Mac app** (a Linux box, a Mac reached over ssh):
/// flipping this ends admin there for every keyless phone, and nothing on
/// the runner can give it back, because since ov-980 a key is trusted only
/// with someone present and the runner's own socket is no proof of that.
/// What gives it back is a key trusted one of two ways: by a device of the
/// owner's already trusted, or, for the owner's first, with the first-key
/// code `runner install` showed on the computer it ran on (`first_key`,
/// ov-988). A runner installed before ov-988 has no code until its owner runs
/// the installer once from another computer, and until then anything running
/// as the runner's Unix user can keep a code of its own there (`runner
/// keep-first-key`, the ov-988 review's B2, the owner's to rule on). So flip
/// it only once the phones that take a code have shipped, and those owners
/// have been told to make one: else they are locked out of remote admin
/// until they do.
pub const KEYLESS_PHONES_ALLOWED: bool = true;

/// How long a challenge lives.
pub const CHALLENGE_MS: i64 = 60_000;

/// How many challenges one session may hold; the oldest goes first.
pub const LIVE_CHALLENGES: usize = 4;

impl Service {
    /// A service that reads its sshd host keys from `dir`, for a test: a
    /// step-up's statement names one of their fingerprints ([`host_pins`]),
    /// and `/etc/ssh` is no place for a test to depend on.
    pub fn with_ssh_host_dir(mut self, dir: std::path::PathBuf) -> Self {
        self.ssh_host_dir = dir;
        self
    }

    /// Where this runner's sshd host keys are read from.
    pub fn ssh_host_dir(&self) -> &std::path::Path {
        &self.ssh_host_dir
    }
}

/// One session's live challenges.
#[derive(Default)]
pub struct Challenges(Mutex<VecDeque<([u8; 32], i64)>>);

impl Challenges {
    /// A fresh challenge, issued at `now_ms`.
    pub fn issue(&self, now_ms: i64) -> Result<[u8; 32]> {
        self.issue_with(fresh_nonce()?, now_ms)
    }

    pub(crate) fn issue_with(&self, nonce: [u8; 32], now_ms: i64) -> Result<[u8; 32]> {
        let mut live = self.0.lock().unwrap();
        live.retain(|(_, at)| now_ms - at <= CHALLENGE_MS);
        while live.len() >= LIVE_CHALLENGES {
            live.pop_front();
        }
        live.push_back((nonce, now_ms));
        Ok(nonce)
    }

    /// Spend `nonce`: true once, and only within [`CHALLENGE_MS`] of its issue.
    pub fn take(&self, nonce: &[u8], now_ms: i64) -> bool {
        let mut live = self.0.lock().unwrap();
        let Some(at) = live.iter().position(|(n, _)| n.as_slice() == nonce) else { return false };
        let (_, issued) = live.remove(at).expect("position is in range");
        now_ms - issued <= CHALLENGE_MS
    }
}

pub(crate) fn fresh_nonce() -> Result<[u8; 32]> {
    use std::io::Read as _;
    let mut nonce = [0u8; 32];
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut nonce)).map_err(|_| DomainError::OperationFailed)?;
    Ok(nonce)
}

/// A request a person approved with a gesture: the method, the digest of the
/// bytes signed, and who signed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stepped {
    pub method: String,
    pub digest: [u8; 32],
    pub device: String,
    /// The key was a browser's passkey.
    pub browser: bool,
    /// The public key the signature was checked against, as it was then
    /// (ov-988, B1): what an approval of that key may trust, and nothing a
    /// proposal swapped in since. Empty for a phone's approval, which no key
    /// of this device signed.
    pub key: Vec<u8>,
}

/// Whether the person behind `peer`'s device, stepped up for `method`, may
/// take an admin action on a `control` line (B2): the line is at least
/// `control`, the person is the owner or an Admin, and the step-up is for
/// exactly this method. Who the action touches is the handler's
/// (`person_access::may_manage`).
pub fn may_admin(store: &Store, peer: &Peer, stepped: Option<&Stepped>, method: &str) -> Result<bool> {
    let Some(stepped) = stepped.filter(|s| s.method == method) else { return Ok(false) };
    if peer.client_id.as_deref() != Some(stepped.device.as_str()) || crate::access_migration::rank(peer.scope) < crate::access_migration::rank(farcooler_protocol::v1::Scope::Control) {
        return Ok(false);
    }
    // Approving a key is every trusted device's own business, an admin or not.
    Ok(method == "client.approve_step_up" || is_admin(store, &stepped.device)?)
}

pub(crate) fn is_admin(store: &Store, device: &str) -> Result<bool> {
    Ok(match person_of_device(store, Some(device))? {
        Person::Owner => true,
        Person::Member(handle) => store.member_access(&handle)? == Some(Access::Admin),
        Person::Released => false,
    })
}

/// Whether `device` must step up for `method`: it is a remote owner's or
/// Admin's with a trusted key. A device with none keeps what it had.
pub fn needs_step_up(store: &Store, device: &str, method: &str) -> Result<bool> {
    if !METHODS.contains(&method) {
        return Ok(false);
    }
    Ok(store.step_up_key(device)?.is_some_and(|k| k.trusted) && (method == "client.approve_step_up" || is_admin(store, device)?))
}

/// Whether `device` is a browser's and `method` an admin action that is not
/// defensive. A browser can never register a key, so unlike a phone it has no
/// transition: without a WebAuthn step-up it may only revoke or remove.
pub fn browser_refused(svc: &Service, device: &str, method: &str) -> Result<bool> {
    if !METHODS.contains(&method) || DEFENSIVE.contains(&method) {
        return Ok(false);
    }
    crate::step_up_rpc::is_browser(svc, device)
}

/// The six digits a proposing device shows and an approver checks: derived
/// from the key, so an approval names the key it trusts and not a label.
pub fn code_of(alg: &str, public_key: &[u8]) -> String {
    let digest = Sha256::new().chain_update(b"farcooler-step-up-code-v1").chain_update(alg.as_bytes()).chain_update([0]).chain_update(public_key).finalize();
    format!("{:06}", u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) % 1_000_000)
}

/// A key as the runner will hold it: a known algorithm and a P-256 point.
pub fn check_key(alg: &str, public_key: &[u8]) -> Result<()> {
    if alg != ALG_DEVICE && alg != ALG_WEBAUTHN {
        return Err(DomainError::InvalidArgument { what: "step_up_key" });
    }
    verifying_key(public_key).map(|_| ()).map_err(|_| DomainError::InvalidArgument { what: "step_up_key" })
}

fn verifying_key(public_key: &[u8]) -> std::result::Result<VerifyingKey, ()> {
    if public_key.len() != 65 || public_key[0] != 4 {
        return Err(());
    }
    VerifyingKey::from_sec1_bytes(public_key).map_err(|_| ())
}

/// The fingerprints (`SHA256:...`) of the sshd host keys in `dir`, which a
/// step-up's statement must name one of (S1). Empty when none can be read; a
/// step-up is then refused rather than guessed. Ed25519 keys only, the kind
/// the daemon's `ssh-key` reads.
pub fn host_pins(dir: &std::path::Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut pins: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("ssh_host_") && e.file_name().to_string_lossy().ends_with("_key.pub"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|text| ssh_key::PublicKey::from_openssh(text.trim()).ok())
        .map(|key| key.fingerprint(ssh_key::HashAlg::Sha256).to_string())
        .collect();
    pins.sort();
    pins
}

fn failed() -> DomainError {
    DomainError::Conflict { what: "step_up_failed" }
}

/// What the runner needs to check one assertion.
pub struct Context<'a> {
    pub client_id: &'a str,
    /// The runner's own sshd host-key fingerprints; the statement must name one.
    pub host_pins: &'a [String],
    /// The app host a passkey signs for (`fence::passkey::app_host`).
    pub app_host: &'a str,
    /// The origins an assertion for it may come from: its page, and the
    /// Android builds its `assetlinks.json` names
    /// (`farcooler_protocol::android_apps::passkey_origins`, ov-1965).
    pub origins: &'a [String],
}

/// Whether clientDataJSON's `origin` is one of `origins`.
fn origin_in(origin: Option<&str>, origins: &[String]) -> bool {
    origin.is_some_and(|origin| origins.iter().any(|o| o == origin))
}

/// This build's origins for its app host.
pub fn app_origins() -> Vec<String> {
    // A test's own list, which names a made-up build (ov-1965): the shipped
    // one names none, so only this lets an Android sign-in through `admit`.
    #[cfg(test)]
    if let Some(json) = tests::LISTED.with(|listed| listed.borrow().clone()) {
        return farcooler_protocol::android_apps::passkey_origins_in(&json, farcooler_fence::app_host()).expect("the test's list reads");
    }
    farcooler_protocol::android_apps::passkey_origins(farcooler_fence::app_host())
}

/// The signature of `step_up` against `key`, over what `step_up` and `context`
/// say it is for. A WebAuthn assertion answers its counter, for the caller to
/// record. Nothing here reads the store or the clock.
pub fn verify(alg: &str, public_key: &[u8], step_up: &StepUp, context: &Context) -> Result<Option<u32>> {
    if step_up.alg != alg {
        return Err(failed());
    }
    if !context.host_pins.contains(&step_up.host_pin) {
        return Err(DomainError::Conflict { what: "host_pin_mismatch" });
    }
    let key = verifying_key(public_key).map_err(|_| failed())?;
    let digest: [u8; 32] = Sha256::digest(&step_up.action_bytes).into();
    let statement = farcooler_protocol::step_up_statement(&step_up.host_pin, context.client_id, &digest, &step_up.nonce);
    let signature = Signature::from_der(&step_up.signature).map_err(|_| failed())?;
    match alg {
        ALG_DEVICE => {
            key.verify_prehash(&Sha256::digest(&statement), &signature).map_err(|_| failed())?;
            Ok(None)
        }
        ALG_WEBAUTHN | ALG_PASSKEY_LINE => {
            let count = webauthn_checks(step_up, &statement, context.app_host, context.origins)?;
            let mut signed = step_up.authenticator_data.to_vec();
            signed.extend_from_slice(&Sha256::digest(&step_up.client_data_json));
            key.verify_prehash(&Sha256::digest(&signed), &signature).map_err(|_| failed())?;
            Ok(Some(count))
        }
        _ => Err(failed()),
    }
}

/// What a passkey's assertion must say before its signature means anything
/// (S6): answers the counter.
fn webauthn_checks(step_up: &StepUp, statement: &[u8], app_host: &str, origins: &[String]) -> Result<u32> {
    let data: serde_json::Value = serde_json::from_slice(&step_up.client_data_json).map_err(|_| failed())?;
    let field = |name: &str| data.get(name).and_then(|v| v.as_str());
    let challenge = Base64UrlUnpadded::encode_string(&Sha256::digest(statement));
    let from_here = field("type") == Some("webauthn.get")
        && origin_in(field("origin"), origins)
        && field("challenge") == Some(challenge.as_str())
        && data.get("topOrigin").is_none()
        && data.get("crossOrigin").is_none_or(|v| v == &serde_json::Value::Bool(false));
    let auth = &step_up.authenticator_data;
    // rpIdHash (32), flags (1), signCount (4); extensions may follow.
    if !from_here || auth.len() < 37 || auth[..32] != Sha256::digest(app_host.as_bytes())[..] {
        return Err(failed());
    }
    const USER_PRESENT: u8 = 0x01;
    const USER_VERIFIED: u8 = 0x04;
    if auth[32] & USER_PRESENT == 0 || auth[32] & USER_VERIFIED == 0 {
        return Err(failed());
    }
    Ok(u32::from_be_bytes([auth[33], auth[34], auth[35], auth[36]]))
}

/// The passkey `point`'s assertion over `statement` itself, the person
/// verified, from this build's page: what `farcooler join` brings from They
/// Match (`enrollment::join_vouch`, ov-2036). What the statement says is the
/// caller's to check.
pub(crate) fn verify_passkey_over(point: &[u8], statement: &[u8], signed: &StepUp, app_host: &str, origins: &[String]) -> Result<()> {
    let key = verifying_key(point).map_err(|_| failed())?;
    let signature = Signature::from_der(&signed.signature).map_err(|_| failed())?;
    webauthn_checks(signed, statement, app_host, origins)?;
    let mut bytes = signed.authenticator_data.to_vec();
    bytes.extend_from_slice(&Sha256::digest(&signed.client_data_json));
    key.verify_prehash(&Sha256::digest(&bytes), &signature).map_err(|_| failed())
}

/// `request` as it is signed: the request with its `request_id` and `step_up`
/// cleared, serialized.
pub fn action_bytes(request: &Request) -> Vec<u8> {
    Request { request_id: Default::default(), step_up: None, ..request.clone() }.encode_to_vec()
}

/// The request to execute, decoded from the signed bytes (S1). Refused unless
/// the bytes are the way this runner would write that request, which an
/// unknown field or another spelling is not, and unless the outer request,
/// cleared the same way, is that same message.
fn signed_request(outer: &Request, bytes: &[u8]) -> Result<Request> {
    let inner = Request::decode(bytes).map_err(|_| failed())?;
    if inner.encode_to_vec() != bytes || !inner.request_id.is_empty() || inner.step_up.is_some() {
        tracing::warn!(method = %outer.method, "refused a step-up whose bytes aren't a plain request");
        return Err(failed());
    }
    let cleared = Request { request_id: Default::default(), step_up: None, ..outer.clone() };
    if cleared != inner {
        tracing::warn!(method = %outer.method, "refused a step-up that signed another request");
        return Err(failed());
    }
    Ok(Request { request_id: outer.request_id.clone(), ..inner })
}

/// One request's admission. Without a `step_up`, `req` is as it came, unless
/// its device must step up for it (`step_up_needed`). With one: the method must
/// take it, the device must hold a trusted key and be an owner's or an Admin
/// (approving a key excepted), the challenge is spent, the signature is
/// checked, and the request returned is the one the signature covers.
pub async fn admit(svc: &Service, peer: &Peer, session: &Session, req: Request, now_ms: i64) -> Result<(Request, Option<Stepped>)> {
    let Some(step_up) = req.step_up.as_ref() else {
        if let Some(device) = peer.client_id.as_deref() {
            if SIGNED_BY_LINE.contains(&req.method.as_str()) {
                tracing::warn!(device, method = %req.method, "refused: a key asked for without the passkey's signature over it");
                return Err(DomainError::Conflict { what: "step_up_needed" });
            }
            if needs_step_up(&svc.store, device, &req.method)? {
                tracing::info!(method = %req.method, "refused: this device must step up for that");
                return Err(DomainError::Conflict { what: "step_up_needed" });
            }
            if browser_refused(svc, device, &req.method)? {
                tracing::warn!(method = %req.method, "refused: a browser without a step-up for an action that isn't defensive");
                return Err(DomainError::Conflict { what: "defensive_only" });
            }
            if !KEYLESS_PHONES_ALLOWED && METHODS.contains(&req.method.as_str()) && is_admin(&svc.store, device)? {
                return Err(DomainError::Conflict { what: "step_up_needed" });
            }
        }
        return Ok((req, None));
    };
    let by_line = SIGNED_BY_LINE.contains(&req.method.as_str());
    if !METHODS.contains(&req.method.as_str()) && !OPTIONAL.contains(&req.method.as_str()) && !by_line {
        tracing::info!(method = %req.method, "refused: a step-up on a method that takes none");
        return Err(DomainError::Conflict { what: "step_up_unneeded" });
    }
    // The runner's own socket needs none, save the Mac app's signed answer;
    // and a device that is named in a preamble is that device (S4).
    let Some(device) = peer.client_id.as_deref() else {
        if LOCAL_SIGNED.contains(&req.method.as_str()) && step_up.alg == ALG_DEVICE {
            return admit_local(svc, session, req, now_ms);
        }
        return Err(DomainError::Conflict { what: "step_up_unneeded" });
    };
    if step_up.alg == crate::approvals::ALG_APPROVAL {
        if OPTIONAL.contains(&req.method.as_str()) { return Err(DomainError::Conflict { what: "step_up_unneeded" }); }
        return admit_approved(svc, peer, req, device, now_ms);
    }
    if step_up.alg == ALG_PASSKEY_LINE {
        return admit_passkey_line(svc, peer, session, req, device, now_ms);
    }
    if by_line && step_up.alg == ALG_PASSKEY_LOGIN {
        return admit_passkey_login(svc, session, req, device);
    }
    // Only the passkey on the line vouches for a key beside it: no phone's
    // approval and no registered key.
    if by_line {
        tracing::warn!(device, method = %req.method, alg = %step_up.alg, "refused: a session key vouched for by something other than its passkey");
        return Err(DomainError::Conflict { what: "step_up_failed" });
    }
    // A device approving its own key signs with that key while it is still a
    // proposal: the first-key code's route (ov-988). What it may do with the
    // signature is `first_key::trust`'s to say, and nothing else reads it.
    let own_approval = req.method == "client.approve_step_up"
        && matches!(&req.payload, Some(farcooler_protocol::v1::request::Payload::ClientApproveStepUp(p)) if p.client_id.trim() == device);
    let key = svc.store.step_up_key(device)?.filter(|k| k.trusted || own_approval).ok_or(DomainError::Conflict { what: "key_untrusted" })?;
    // The nonce is spent before the signature is looked at, and stays spent.
    if !session.challenges().take(&step_up.nonce, now_ms) {
        tracing::info!(method = %req.method, "refused: a step-up with a challenge that is spent, expired or not this session's");
        return Err(DomainError::Conflict { what: "challenge_expired" });
    }
    let executed = signed_request(&req, &step_up.action_bytes)?;
    let pins = host_pins(&svc.ssh_host_dir);
    if pins.is_empty() {
        return Err(DomainError::Conflict { what: "step_up_unavailable" });
    }
    let origins = app_origins();
    let context = Context { client_id: device, host_pins: &pins, app_host: farcooler_fence::app_host(), origins: &origins };
    let counter = verify(&key.alg, &key.public_key, step_up, &context).inspect_err(|_| tracing::warn!(device, method = %req.method, "refused: a step-up that didn't verify"))?;
    let browser = key.alg == ALG_WEBAUTHN;
    if browser && !DEFENSIVE.contains(&req.method.as_str()) {
        tracing::warn!(device, method = %req.method, "refused: a browser's passkey for an action that isn't defensive");
        return Err(DomainError::Conflict { what: "defensive_only" });
    }
    if let Some(count) = counter {
        svc.store.use_sign_count(device, count)?;
    }
    let digest: [u8; 32] = Sha256::digest(&step_up.action_bytes).into();
    let stepped = Stepped { method: req.method.clone(), digest, device: device.to_string(), browser, key: key.public_key.clone() };
    if !may_admin(&svc.store, peer, Some(&stepped), &req.method)? {
        return Err(DomainError::NotYours { what: "not_admin" });
    }
    Ok((executed, Some(stepped)))
}

/// What a browser may sign with the passkey on its own line (ov-1490):
/// approving a browser, and removing a device; and since ov-1948, adding a
/// session key of its own ([`SIGNED_BY_LINE`]).
pub const PASSKEY_LINE_METHODS: [&str; 3] = ["client.enroll", "client.revoke", "client.enroll_session"];

/// A browser approving another browser, or removing a device (ov-1490):
/// `client.enroll` or `client.revoke` signed by
/// the passkey on this browser's own line, with the person verified (a
/// fingerprint, face or PIN, not only a touch). The passkey is the browser's
/// only key (ov-767), so this is the person at a device this runner already
/// trusts. Removing is a [`DEFENSIVE`] action a browser was always meant to
/// have, and had no way to sign. Nothing else may be signed this way, and what
/// such a request may enroll is `person_access::enroll`'s to hold narrow.
fn admit_passkey_line(svc: &Service, peer: &Peer, session: &Session, req: Request, device: &str, now_ms: i64) -> Result<(Request, Option<Stepped>)> {
    let step_up = req.step_up.as_ref().expect("the caller saw a step_up");
    if !PASSKEY_LINE_METHODS.contains(&req.method.as_str()) {
        tracing::warn!(device, method = %req.method, "refused: a browser's passkey for something other than approving or removing a device");
        return Err(DomainError::Conflict { what: "defensive_only" });
    }
    let point = line_passkey(svc, device)?;
    // The nonce is spent before the signature is looked at, and stays spent.
    if !session.challenges().take(&step_up.nonce, now_ms) {
        tracing::info!(device, "refused: an approval with a challenge that is spent, expired or not this session's");
        return Err(DomainError::Conflict { what: "challenge_expired" });
    }
    let executed = signed_request(&req, &step_up.action_bytes)?;
    let pins = host_pins(&svc.ssh_host_dir);
    if pins.is_empty() {
        return Err(DomainError::Conflict { what: "step_up_unavailable" });
    }
    let origins = app_origins();
    let context = Context { client_id: device, host_pins: &pins, app_host: farcooler_fence::app_host(), origins: &origins };
    // The counter isn't kept: a synced passkey sends none, sshd keeps none for
    // this line, and the spent nonce is what refuses a replay.
    verify(ALG_PASSKEY_LINE, &point, step_up, &context).inspect_err(|_| tracing::warn!(device, "refused: a browser's approval that didn't verify"))?;
    let digest: [u8; 32] = Sha256::digest(&step_up.action_bytes).into();
    let stepped = Stepped { method: req.method.clone(), digest, device: device.to_string(), browser: true, key: point };
    // A session key is the line's own business, at the line's scope, for
    // anyone the line is: the signature is the person at it (ov-1948).
    if SIGNED_BY_LINE.contains(&req.method.as_str()) {
        return Ok((executed, Some(stepped)));
    }
    if !may_admin(&svc.store, peer, Some(&stepped), &req.method)? {
        return Err(DomainError::NotYours { what: "not_admin" });
    }
    Ok((executed, Some(stepped)))
}

/// The passkey on `device`'s own line: the only key a browser signs with.
pub(crate) fn line_passkey(svc: &Service, device: &str) -> Result<Vec<u8>> {
    let entries = farcooler_fence::read(svc.authorized_keys(), farcooler_fence::AUTHORIZED_KEYS).map_err(|_| DomainError::OperationFailed)?;
    entries
        .iter()
        .filter(|e| e.client_id == device && !e.shell_access)
        .find_map(farcooler_fence::passkey_point)
        .ok_or(DomainError::Conflict { what: "key_untrusted" })
}

/// A browser's session key, vouched for by the SSH login that made this
/// connection (ov-1968): after a key expired or was revoked, signing in costs
/// a touch, and ov-1948's signature over the enrollment would cost a second.
/// The login's own assertion stands in for it when it says all of this:
///
/// - **It is the passkey on this device's line**, which signed it, for this
///   build's RP ID and origin in a top-level page, the person present *and
///   verified* (a face, fingerprint or PIN). sshd checks only presence; the
///   page asks for verification on a sign-in that will enroll a key.
/// - **It is an SSH login for that passkey** (RFC 4252 section 7's signed
///   data, PROTOCOL.u2f's key), and nothing else the passkey ever signed: not
///   a vault prompt, nor a step-up statement.
/// - **It names the key it enrolls** (ov-2148, the ov-1953 review's S-1a). The
///   login name in the signed data carries the key's fingerprint
///   (`farcooler_protocol::login_name`), so a login signed for one key, or for
///   none, enrolls no other.
/// - **It is spent once, forever** (`Store::spend_login_proof`, by its session
///   id, which every SSH connection draws fresh). The runner can't see which
///   session sshd let this connection in on, so a login is good for one key
///   whoever presents it, and the page presents each one as it signs in.
/// - **Only on a connection the passkey made**: a session key's connection is
///   refused, as it is for the signed route (`enrollment::session_keys`).
///
/// What it doesn't cover: the rest of the request (the label, the key it
/// replaces, the notice key). And script in the page could have the login name
/// its own key before the prompt, as it could behind ov-1948's; the person was
/// asked either way, and the owner's phone hears of every key.
fn admit_passkey_login(svc: &Service, session: &Session, req: Request, device: &str) -> Result<(Request, Option<Stepped>)> {
    let step_up = req.step_up.as_ref().expect("the caller saw a step_up");
    if session.by_session_key() {
        tracing::warn!(device, "refused: a login proof on a session key's connection");
        return Err(DomainError::Conflict { what: "passkey_needed" });
    }
    // A login proof carries no statement: anything that says it has one is
    // something else.
    if !step_up.action_bytes.is_empty() || !step_up.nonce.is_empty() || !step_up.approval_id.is_empty() {
        return Err(failed());
    }
    // The key as `enrollment::session_keys` will read it, off the same text.
    let Some(farcooler_protocol::v1::request::Payload::ClientEnrollSession(asked)) = &req.payload else { return Err(failed()) };
    let key = ssh_key::PublicKey::from_openssh(&asked.public_key).map_err(|_| failed())?.fingerprint(ssh_key::HashAlg::Sha256).to_string();
    let point = line_passkey(svc, device)?;
    let session_id = login_proof(&point, step_up, &key, farcooler_fence::app_host(), &app_origins())
        .inspect_err(|_| tracing::warn!(device, "refused: a login proof that didn't verify"))?;
    if !svc.store.spend_login_proof(device, &session_id)? {
        tracing::warn!(device, "refused: a login proof already spent");
        return Err(DomainError::Conflict { what: "challenge_expired" });
    }
    let executed = Request { step_up: None, ..req };
    let digest: [u8; 32] = Sha256::digest(action_bytes(&executed)).into();
    let stepped = Stepped { method: executed.method.clone(), digest, device: device.to_string(), browser: true, key: point };
    Ok((executed, Some(stepped)))
}

/// The SSH session id of the login `step_up` carries, once its assertion is
/// the passkey `point`'s, verified, over an SSH login for that same passkey
/// that names the session key `enrolls`, a `SHA256:` fingerprint
/// ([`admit_passkey_login`]). Reads neither the store nor the clock.
pub fn login_proof(point: &[u8], step_up: &StepUp, enrolls: &str, app_host: &str, origins: &[String]) -> Result<Vec<u8>> {
    let key = verifying_key(point).map_err(|_| failed())?;
    let data: serde_json::Value = serde_json::from_slice(&step_up.client_data_json).map_err(|_| failed())?;
    let field = |name: &str| data.get(name).and_then(|v| v.as_str());
    let from_here = field("type") == Some("webauthn.get")
        && origin_in(field("origin"), origins)
        && data.get("topOrigin").is_none()
        && data.get("crossOrigin").is_none_or(|v| v == &serde_json::Value::Bool(false));
    let signed_data = field("challenge").and_then(|c| Base64UrlUnpadded::decode_vec(c).ok());
    let auth = &step_up.authenticator_data;
    let (true, Some(signed_data)) = (from_here, signed_data) else { return Err(failed()) };
    if auth.len() < 37 || auth[..32] != Sha256::digest(app_host.as_bytes())[..] {
        return Err(failed());
    }
    const USER_PRESENT: u8 = 0x01;
    const USER_VERIFIED: u8 = 0x04;
    if auth[32] & USER_PRESENT == 0 || auth[32] & USER_VERIFIED == 0 {
        return Err(failed());
    }
    let signature = Signature::from_der(&step_up.signature).map_err(|_| failed())?;
    let mut signed = auth.to_vec();
    signed.extend_from_slice(&Sha256::digest(&step_up.client_data_json));
    key.verify_prehash(&Sha256::digest(&signed), &signature).map_err(|_| failed())?;
    ssh_login_session(&signed_data, point, enrolls, app_host).ok_or_else(failed)
}

/// A passkey's SSH key type, which a login names as its algorithm too: the
/// signature's own name (`webauthn-sk-ecdsa-...`) is never in the signed data.
const LOGIN_KEY: &[u8] = b"sk-ecdsa-sha2-nistp256@openssh.com";

/// `data`'s session id, when `data` is what an SSH client signs to log in
/// with the passkey `point`, naming the key `enrolls` (RFC 4252 section 7,
/// PROTOCOL.u2f):
///
/// ```text
/// string  session identifier
/// byte    SSH_MSG_USERAUTH_REQUEST (50)
/// string  user name and the key's fingerprint (`farcooler_protocol::login_name`)
/// string  "ssh-connection"
/// string  "publickey"
/// boolean TRUE
/// string  "sk-ecdsa-sha2-nistp256@openssh.com"
/// string  key: "sk-ecdsa-sha2-nistp256@openssh.com", "nistp256", Q, application
/// ```
fn ssh_login_session(data: &[u8], point: &[u8], enrolls: &str, app_host: &str) -> Option<Vec<u8>> {
    fn string<'a>(rest: &mut &'a [u8]) -> Option<&'a [u8]> {
        let len = u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let field = rest.get(4..4 + len)?;
        *rest = &rest[4 + len..];
        Some(field)
    }
    fn byte(rest: &mut &[u8]) -> Option<u8> {
        let (&b, tail) = rest.split_first()?;
        *rest = tail;
        Some(b)
    }
    let mut rest = data;
    // SHA-256 or SHA-512 key exchanges: a 32- or 64-byte exchange hash.
    let session_id = string(&mut rest).filter(|id| id.len() == 32 || id.len() == 64)?;
    let shaped = byte(&mut rest)? == 50
        && std::str::from_utf8(string(&mut rest)?).is_ok_and(|name| farcooler_protocol::login_name_enrolls(name, enrolls))
        && string(&mut rest)? == b"ssh-connection"
        && string(&mut rest)? == b"publickey"
        && byte(&mut rest)? == 1
        && string(&mut rest)? == LOGIN_KEY;
    let mut blob = string(&mut rest)?;
    let ours = string(&mut blob)? == LOGIN_KEY
        && string(&mut blob)? == b"nistp256"
        && string(&mut blob)? == point
        && string(&mut blob)? == app_host.as_bytes()
        && blob.is_empty();
    (shaped && ours && rest.is_empty()).then(|| session_id.to_vec())
}

/// A request on the runner's socket signed with the Mac app's key
/// ([`LOCAL_APP`]): its challenge spent once, the request run the one signed.
/// This says only that the key signed it, not that the caller is the app.
fn admit_local(svc: &Service, session: &Session, req: Request, now_ms: i64) -> Result<(Request, Option<Stepped>)> {
    let step_up = req.step_up.as_ref().expect("the caller saw a step_up");
    let key = svc.store.step_up_key(LOCAL_APP)?.filter(|k| k.trusted && k.alg == ALG_DEVICE).ok_or(DomainError::Conflict { what: "key_untrusted" })?;
    // The nonce is spent before the signature is looked at, and stays spent.
    if !session.challenges().take(&step_up.nonce, now_ms) {
        tracing::info!(method = %req.method, "refused: a step-up on the socket with a challenge that is spent, expired or not this session's");
        return Err(DomainError::Conflict { what: "challenge_expired" });
    }
    let executed = signed_request(&req, &step_up.action_bytes)?;
    let pins = [LOCAL_PIN.to_string()];
    let origins = app_origins();
    let context = Context { client_id: LOCAL_APP, host_pins: &pins, app_host: farcooler_fence::app_host(), origins: &origins };
    verify(&key.alg, &key.public_key, step_up, &context).inspect_err(|_| tracing::warn!(method = %req.method, "refused: the Mac app's step-up didn't verify"))?;
    let digest: [u8; 32] = Sha256::digest(&step_up.action_bytes).into();
    Ok((executed, Some(Stepped { method: req.method.clone(), digest, device: LOCAL_APP.to_string(), browser: false, key: key.public_key.clone() })))
}

/// A request the person's phone approved (ov-858): the approval is spent, once,
/// for this device and these exact action bytes, and the request run is the
/// one those bytes decode to.
fn admit_approved(svc: &Service, peer: &Peer, req: Request, device: &str, now_ms: i64) -> Result<(Request, Option<Stepped>)> {
    let step_up = req.step_up.as_ref().expect("the caller saw a step_up");
    let digest: [u8; 32] = Sha256::digest(&step_up.action_bytes).into();
    // Spent before the bytes are looked at again, and stays spent.
    if !svc.sessions().approvals.spend(&step_up.approval_id, device, &digest, now_ms) {
        tracing::warn!(device, method = %req.method, "refused: a phone approval that is spent, expired, unknown or for another action");
        return Err(DomainError::Conflict { what: "approval_expired" });
    }
    let executed = signed_request(&req, &step_up.action_bytes)?;
    // Defense in depth: `approval.ask` refuses these, and so does the spend.
    if !crate::approvals::ASKABLE.contains(&executed.method.as_str()) || crate::step_up_rpc::is_browser(svc, device)? {
        return Err(DomainError::Conflict { what: "defensive_only" });
    }
    let stepped = Stepped { method: req.method.clone(), digest, device: device.to_string(), browser: false, key: Vec::new() };
    if !may_admin(&svc.store, peer, Some(&stepped), &req.method)? {
        return Err(DomainError::NotYours { what: "not_admin" });
    }
    Ok((executed, Some(stepped)))
}

#[cfg(test)]
#[path = "step_up_tests.rs"]
pub(crate) mod tests;
#[cfg(test)]
#[path = "browser_approval_tests.rs"]
mod browser_approval_tests;
