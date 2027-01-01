//! What the page calls: the wasm-bindgen surface, and nothing else.
//!
//! Every failure reaches the page as an `Error` whose `message` is one stable
//! word ([`WebError::word`], or the ceremony's own `CeremonyError::code`) and
//! whose `detail` is this crate's description, for the console only. The page
//! owns the sentence a person reads.

use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};

use js_sys::{Function, Promise, Reflect, Uint8Array};
use sha2::{Digest as _, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use uuid::Uuid;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;

use farcooler_ceremony::Liveness;
use farcooler_client::terminal_input::{self, BufferedKeys, RawKey, WriterInput};

use crate::enroll;
use crate::error::WebError;
use crate::handshake;
use crate::liveness::{Link, PageClock};
use crate::passkey::{self, Assertion, Authenticate, PasskeySigner};
use crate::register;
use crate::ssh::SignError;
use crate::wire::{self, Pane, Runner, spawn};

fn failure(word: &str, detail: &str) -> JsValue {
    let error = js_sys::Error::new(word);
    let _ = Reflect::set(&error, &"detail".into(), &detail.into());
    error.into()
}

fn web_failure(e: WebError) -> JsValue {
    let error = failure(e.word(), &e.to_string());
    // A refusal also carries what the runner said it was, for the page to word.
    if let Some((code, what)) = e.refusal() {
        let _ = Reflect::set(&error, &"code".into(), &code.into());
        let _ = Reflect::set(&error, &"what".into(), &what.into());
    }
    error
}

fn writer_input(input: &str) -> Result<WriterInput, JsValue> {
    match input {
        "claiming" => Ok(WriterInput::Claiming),
        "writable" => Ok(WriterInput::Writable),
        "viewing" => Ok(WriterInput::Viewing),
        _ => Err(failure("invalid_input", "unknown writer input state")),
    }
}

/// The ticket keys in `lines` (a JSON array of strings) that `index`
/// (`ticketIndex`) holds, as JSON (`ticket_keys::Index::find`).
#[wasm_bindgen(js_name = ticketHits)]
pub fn ticket_hits(index: &str, lines: &str, workspace: Option<String>) -> Result<String, JsValue> {
    let index: farcooler_client::ticket_keys::Index =
        serde_json::from_str(index).map_err(|e| failure("json", &e.to_string()))?;
    let lines: Vec<String> = serde_json::from_str(lines).map_err(|e| failure("json", &e.to_string()))?;
    Ok(index.find(&lines, workspace.as_deref()).to_string())
}

#[wasm_bindgen(js_name = ticketWords)]
pub fn ticket_words() -> String {
    farcooler_client::ticket_keys::words().to_string()
}

#[wasm_bindgen(js_name = terminalInputChange)]
pub fn terminal_input_change(previous: &str, next: &str, buffered: bool) -> Result<String, JsValue> {
    let action = terminal_input::writer_changed(writer_input(previous)?, writer_input(next)?, buffered);
    let decision = serde_json::json!({
        "changed": !matches!(action, BufferedKeys::Keep),
        "flush": matches!(action, BufferedKeys::Flush),
        "discard": matches!(action, BufferedKeys::Clear | BufferedKeys::Refused),
        "problem": matches!(action, BufferedKeys::Refused).then_some("writer_keys_refused"),
    });
    Ok(decision.to_string())
}

#[wasm_bindgen(js_name = terminalKeyAction)]
pub fn terminal_key_action(input: &str, attaching: bool, buffered_bytes: usize, key_bytes: usize) -> Result<String, JsValue> {
    let action = match terminal_input::raw_key(writer_input(input)?, attaching, buffered_bytes, key_bytes) {
        RawKey::Ignore => "ignore",
        RawKey::Buffer => "buffer",
        RawKey::BufferFull => "still_attaching",
        RawKey::Write => "write",
    };
    Ok(action.into())
}

/// A browser future is not `Send`, and russh's signer must return one that is.
/// The page has one thread, so nothing can ever move it to another; this says
/// so to the compiler and nothing more.
struct AssertSend<F>(F);
// SAFETY: wasm32-unknown-unknown without threads has exactly one thread.
unsafe impl<F> Send for AssertSend<F> {}
impl<F: Future> Future for AssertSend<F> {
    type Output = F::Output;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<F::Output> {
        // SAFETY: a projection to the only field, which is never moved out.
        unsafe { self.map_unchecked_mut(|s| &mut s.0) }.poll(cx)
    }
}

/// `assert(challenge: Uint8Array) → Promise<{authenticatorData,
/// clientDataJSON, signature}>`: `navigator.credentials.get` with this
/// browser's passkey, each field an `ArrayBuffer` as the browser gave it. It
/// rejects with an Error whose message is `declined` when the person dismissed
/// the prompt or the browser wouldn't show one.
struct JsAuthenticator(Function);

impl Authenticate for JsAuthenticator {
    fn assert(&mut self, challenge: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Assertion, SignError>> + Send>> {
        self.ask(challenge, JsValue::UNDEFINED)
    }
}

/// The WebAuthn challenge for an action's statement: its SHA-256.
fn challenge_of(statement: &[u8]) -> Vec<u8> {
    Sha256::digest(statement).to_vec()
}

impl JsAuthenticator {
    /// The passkey over an action's `statement`, whose SHA-256 is the challenge. The statement goes beside it, so
    /// that whoever holds the passkey can read what it signs (the native app's `removal.ts`, ov-2206).
    fn approve(&mut self, statement: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Assertion, SignError>> + Send>> {
        self.ask(challenge_of(&statement), Uint8Array::from(&statement[..]).into())
    }

    fn ask(&mut self, challenge: Vec<u8>, statement: JsValue) -> Pin<Box<dyn Future<Output = Result<Assertion, SignError>> + Send>> {
        let assert = self.0.clone();
        Box::pin(AssertSend(async move {
            let promise = assert
                .call2(&JsValue::NULL, &Uint8Array::from(&challenge[..]), &statement)
                .map_err(|_| SignError::Sign("the passkey call threw".into()))?;
            let answer = JsFuture::from(Promise::from(promise)).await.map_err(|e| {
                match e.dyn_ref::<js_sys::Error>().map(|e| String::from(e.message())) {
                    Some(word) if word == "declined" => SignError::Declined,
                    _ => SignError::Sign("the passkey refused".into()),
                }
            })?;
            assertion_of(&answer)
        }))
    }
}

/// `{authenticatorData, clientDataJSON, signature}`, each an `ArrayBuffer` or
/// a `Uint8Array`, as an [`Assertion`].
fn assertion_of(answer: &JsValue) -> Result<Assertion, SignError> {
    let field = |name: &str| -> Result<Vec<u8>, SignError> {
        let value = Reflect::get(answer, &name.into()).map_err(|_| SignError::Sign(format!("no {name}")))?;
        if !value.is_instance_of::<js_sys::ArrayBuffer>() && !value.is_instance_of::<Uint8Array>() {
            return Err(SignError::Sign(format!("{name} is not bytes")));
        }
        Ok(Uint8Array::new(&value).to_vec())
    };
    Ok(Assertion {
        authenticator_data: field("authenticatorData")?,
        client_data_json: field("clientDataJSON")?,
        signature: field("signature")?,
    })
}

/// `sign(data: Uint8Array) → Promise<ArrayBuffer>`: this browser's session key
/// for the runner, through `crypto.subtle.sign`.
struct JsSessionKey(Function);

impl crate::session_key::Sign for JsSessionKey {
    fn sign(&mut self, data: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, SignError>> + Send>> {
        let sign = self.0.clone();
        Box::pin(AssertSend(async move {
            let failed = |_| SignError::Sign("the session key did not sign".into());
            let promise = sign.call1(&JsValue::NULL, &Uint8Array::from(&data[..])).map_err(failed)?;
            let signature = JsFuture::from(Promise::from(promise)).await.map_err(failed)?;
            Ok(Uint8Array::new(&signature).to_vec())
        }))
    }
}

fn session_login(line: Option<String>, sign: Option<Function>) -> Option<crate::session_key::Login> {
    line.zip(sign).map(|(line, sign)| crate::session_key::Login { line, signer: Box::new(JsSessionKey(sign)) })
}

/// The SSH stream over a connection the page dialed (a WebRTC data channel to
/// a runner, or a WebSocket to the local bridge):
/// `{read() → Promise<Uint8Array | null>, write(bytes), close()}`.
///
/// Two local tasks copy between it and one end of an in-memory pipe; russh
/// reads and writes the other end. Either side ending ends both.
fn bridge(conn: JsValue) -> Result<DuplexStream, JsValue> {
    let method = |name: &str| -> Result<Function, JsValue> {
        Reflect::get(&conn, &name.into())?.dyn_into::<Function>().map_err(|_| failure("io", "not a connection"))
    };
    let (read, write, close) = (method("read")?, method("write")?, method("close")?);
    let (ssh_side, page_side) = tokio::io::duplex(1 << 16);
    let (mut from_ssh, mut to_ssh) = tokio::io::split(page_side);

    let (reader, writer) = (conn.clone(), conn.clone());
    let closer = close.clone();
    spawn(async move {
        loop {
            let Ok(promise) = read.call0(&reader) else { break };
            let Ok(bytes) = JsFuture::from(Promise::from(promise)).await else { break };
            if bytes.is_null() || bytes.is_undefined() {
                break;
            }
            if to_ssh.write_all(&Uint8Array::new(&bytes).to_vec()).await.is_err() {
                break;
            }
        }
        let _ = to_ssh.shutdown().await;
        let _ = closer.call0(&reader);
    });
    spawn(async move {
        let mut buf = vec![0u8; 1 << 15];
        loop {
            match from_ssh.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if write.call1(&writer, &Uint8Array::from(&buf[..n])).is_err() {
                        break;
                    }
                }
            }
        }
        let _ = close.call0(&writer);
    });
    Ok(ssh_side)
}

/// A new ceremony's reply key, as its secret half: the page keeps it for the
/// life of the code on screen (in `sessionStorage`, never IndexedDB) and gives
/// it back to [`make_offer`] and [`open_reply`].
#[wasm_bindgen(js_name = newReplySecret)]
pub fn new_reply_secret() -> String {
    enroll::new_reply_secret()
}

/// The offer this browser shows, as the JSON its QR code carries. It names the
/// public half of `reply_secret`, so a phone can post a sealed reply.
#[wasm_bindgen(js_name = makeOffer)]
pub fn make_offer(name: &str, account: &str, key_a: &str, reply_secret: &str) -> Result<String, JsValue> {
    let offer = enroll::offer(name, account, key_a, reply_secret).map_err(|e| failure(e.code(), &e.to_string()))?;
    Ok(farcooler_ceremony::encode_offer(&offer))
}

/// Open the offer's own account's reply in the relay's answer to a read
/// (`{replies:[{sealed, posted_by}]}`), or the earliest teammate's when there is
/// none, with this ceremony's key, and judge it
/// as every device does. Answers a JSON list of `{code, granted_by, runners}`,
/// best first (the account's own reply alone, else every teammate's that passes), or
/// refuses with the ceremony's word (`unopened` for a reply that doesn't open
/// with this key, `stale` past the window).
///
/// The code is this browser's own, from its own open. Nothing is kept: the
/// page holds the answer until the person says the code matches their phone's.
/// "Now" is read here, not passed in, so the page cannot leave the window out.
#[wasm_bindgen(js_name = openReply)]
pub fn open_reply(
    relay_answer: &str,
    offer: &str,
    reply_secret: &str,
    already_taken: bool,
    shown_at_ms: f64,
) -> Result<String, JsValue> {
    let offer = farcooler_ceremony::decode_offer(offer).map_err(|e| failure(e.code(), &e.to_string()))?;
    let opened = enroll::open_all(relay_answer, &offer, reply_secret, already_taken, shown_at_ms, js_sys::Date::now())
        .map_err(|e| failure(e.code(), &e.to_string()))?;
    serde_json::to_string(&opened).map_err(|e| failure("malformed", &e.to_string()))
}

/// Open a reply transferred directly from the runner's CLI.
#[wasm_bindgen(js_name = openCliReply)]
pub fn open_cli_reply(sealed: &str, offer: &str, reply_secret: &str, shown_at_ms: f64) -> Result<String, JsValue> {
    let offer = farcooler_ceremony::decode_offer(offer).map_err(|e| failure(e.code(), &e.to_string()))?;
    let (manifest, code) = enroll::open(sealed.trim(), &offer, reply_secret, false, shown_at_ms, js_sys::Date::now())
        .map_err(|e| failure(e.code(), &e.to_string()))?;
    serde_json::to_string(&enroll::Opened { code, taken: enroll::taken(&manifest) })
        .map_err(|e| failure("malformed", &e.to_string()))
}

#[wasm_bindgen(js_name = mergeRunnerGrants)]
pub fn merge_runner_grants(known: &str, added: &str) -> Result<String, JsValue> {
    let parse = |grants: &str| serde_json::from_str(grants).map_err(|e| failure("protocol", &e.to_string()));
    serde_json::to_string(&enroll::merge_grants(parse(known)?, parse(added)?))
        .map_err(|e| failure("protocol", &e.to_string()))
}

/// The bytes this browser's passkey signs a challenge of, to register `key_line`
/// for `account` with the directory against the relay's `challenge`.
#[wasm_bindgen(js_name = registrationData)]
pub fn registration_data(account: &str, challenge: &str, key_line: &str) -> Result<Uint8Array, JsValue> {
    let data = register::signed_data(account, challenge, key_line).map_err(|e| failure(e.word(), &e.to_string()))?;
    Ok(Uint8Array::from(&data[..]))
}

/// The armored proof `devices/register` takes, from the passkey's answer to
/// [`registration_data`]. Refused unless the answer is a touch, for this
/// build's host, over exactly that data.
#[wasm_bindgen(js_name = registrationProof)]
pub fn registration_proof(
    account: &str,
    challenge: &str,
    key_line: &str,
    authenticator_data: &[u8],
    client_data_json: &[u8],
    signature: &[u8],
) -> Result<String, JsValue> {
    let assertion = Assertion {
        authenticator_data: authenticator_data.to_vec(),
        client_data_json: client_data_json.to_vec(),
        signature: signature.to_vec(),
    };
    register::proof(account, challenge, key_line, &assertion).map_err(|e| failure(e.word(), &e.to_string()))
}

/// The bytes this browser's passkey signs to make one account change
/// (ov-1549): `action` as the relay names it, `subject` the id it is to, or
/// empty for signing out everywhere.
#[wasm_bindgen(js_name = accountChangeData)]
pub fn account_change_data(account: &str, challenge: &str, key_line: &str, action: &str, subject: &str) -> Result<Uint8Array, JsValue> {
    let subject = (!subject.is_empty()).then_some(subject);
    let data = register::change_signed_data(account, challenge, key_line, action, subject).map_err(|e| failure(e.word(), &e.to_string()))?;
    Ok(Uint8Array::from(&data[..]))
}

/// The armored proof an account change carries, from the passkey's answer
/// to [`account_change_data`].
#[wasm_bindgen(js_name = accountChangeProof)]
#[allow(clippy::too_many_arguments)]
pub fn account_change_proof(
    account: &str,
    challenge: &str,
    key_line: &str,
    action: &str,
    subject: &str,
    authenticator_data: &[u8],
    client_data_json: &[u8],
    signature: &[u8],
) -> Result<String, JsValue> {
    let assertion = Assertion {
        authenticator_data: authenticator_data.to_vec(),
        client_data_json: client_data_json.to_vec(),
        signature: signature.to_vec(),
    };
    let subject = (!subject.is_empty()).then_some(subject);
    register::change_proof(account, challenge, key_line, action, subject, &assertion).map_err(|e| failure(e.word(), &e.to_string()))
}

/// The command a door shows for the offer on screen, the relay's ticket
/// and its team: one line a person copies to the runner's terminal.
#[wasm_bindgen(js_name = joinCommand)]
pub fn join_command(offer: &str, ticket: &str, team: &str) -> Result<String, JsValue> {
    let code = farcooler_ceremony::JoinCode::new(offer, ticket, team).map_err(|e| failure(e.code(), &e.to_string()))?;
    Ok(farcooler_ceremony::join_command(&code))
}

/// A new browser's code, checked: `{clientId, name, fingerprint}`, or the ceremony's
/// word (`wrong_account`, `not_a_browser`, `wrong_target` for this browser's
/// own).
#[wasm_bindgen(js_name = approvalAsking)]
pub fn approval_asking(code: &str, account: &str, own_key_line: &str) -> Result<String, JsValue> {
    let (_, asking) = crate::approve::asking(code, account, own_key_line).map_err(|e| failure(e.code(), &e.to_string()))?;
    serde_json::to_string(&asking).map_err(|e| failure("malformed", &e.to_string()))
}

/// The sealed reply granting `runners` (a JSON list of `{id, label, user,
/// host_key}`) to the browser `code` names, as `{sealed, compare,
/// ceremony}`. Each is granted through the relay.
#[wasm_bindgen(js_name = sealApproval)]
pub fn seal_approval(code: &str, account: &str, own_key_line: &str, runners: &str) -> Result<String, JsValue> {
    let (offer, _) = crate::approve::asking(code, account, own_key_line).map_err(|e| failure(e.code(), &e.to_string()))?;
    let granted: Vec<enroll::Granted> = serde_json::from_str(runners).map_err(|e| failure("protocol", &e.to_string()))?;
    let entries = granted.iter().map(|g| farcooler_ceremony::relayed_runner(&g.id, &g.label, &g.user, &g.host_key)).collect();
    let (sealed, compare) = crate::approve::seal(&offer, entries).map_err(|e| failure(e.code(), &e.to_string()))?;
    Ok(serde_json::json!({ "sealed": sealed, "compare": compare, "ceremony": offer.ceremony }).to_string())
}

/// What the doors, approval and Devices say (`enroll_view::Say` as JSON).
#[wasm_bindgen(js_name = enrollWords)]
pub fn enroll_words(say: &str) -> Result<String, JsValue> {
    let say = serde_json::from_str(say).map_err(|e| failure("protocol", &e.to_string()))?;
    Ok(farcooler_client::enroll_view::words(say))
}

/// What the Devices sheet calls each session key it lists (`keys`, a JSON list
/// of `enroll_view::KeyToName`), as a JSON list in the same order.
#[wasm_bindgen(js_name = sessionKeyNames)]
pub fn session_key_names(keys: &str, now: f64, utc_offset_minutes: f64) -> Result<String, JsValue> {
    let keys: Vec<farcooler_client::enroll_view::KeyToName> = serde_json::from_str(keys).map_err(|e| failure("protocol", &e.to_string()))?;
    Ok(serde_json::json!(farcooler_client::enroll_view::session_key_names(&keys, now as i64, utc_offset_minutes as i64)).to_string())
}

/// The runners the account has that this browser can't open:
/// `[{name, lastSeenAt}]`.
#[wasm_bindgen(js_name = unenrolledRunners)]
pub fn unenrolled_runners(teams: &str, account: &str, grants: &str) -> Result<String, JsValue> {
    let grants: Vec<enroll::Granted> = serde_json::from_str(grants).map_err(|e| failure("protocol", &e.to_string()))?;
    let listed = crate::approve::unenrolled(teams, account, &grants).map_err(|e| failure("protocol", &e.to_string()))?;
    serde_json::to_string(&listed).map_err(|e| failure("protocol", &e.to_string()))
}

/// The ceremony's window in milliseconds, so the page can retire a code on
/// time without a second spelling of the number.
#[wasm_bindgen(js_name = freshnessMs)]
pub fn freshness_ms() -> f64 {
    farcooler_ceremony::FRESHNESS.as_millis() as f64
}

/// Whether a code shown at `shown_at_ms` is past the ceremony's window.
#[wasm_bindgen(js_name = offerIsStale)]
pub fn offer_is_stale(shown_at_ms: f64) -> bool {
    enroll::offer_is_stale(shown_at_ms, js_sys::Date::now())
}

/// This build's CLI, as a person types it on a runner (`farcooler`, or the
/// channel's own, `farcooler-canary`), for the commands the page shows:
/// `runner connect` on /connect (ov-1612).
#[wasm_bindgen(js_name = cliName)]
pub fn cli_name() -> String {
    farcooler_protocol::CHANNEL.cli_binary_name().to_string()
}

/// The RP ID this build makes and signs with its passkey for: its channel's
/// app host, never the page's location.
#[wasm_bindgen(js_name = rpId)]
pub fn rp_id() -> String {
    passkey::rp_id().to_string()
}

/// A new passkey's public key (`getPublicKey()`'s SPKI) as the OpenSSH line an
/// offer carries.
#[wasm_bindgen(js_name = passkeyKeyLine)]
pub fn passkey_key_line(spki: &[u8], comment: &str) -> Result<String, JsValue> {
    passkey::public_line(spki, comment).map_err(web_failure)
}

/// A new session key's public point (WebCrypto's `raw` export) as its OpenSSH
/// line (ov-1899).
#[wasm_bindgen(js_name = sessionKeyLine)]
pub fn session_key_line(point: &[u8]) -> Result<String, JsValue> {
    crate::session_key::public_line(point).map_err(web_failure)
}

/// The `SHA256:` fingerprint the phone shows beside this browser's name.
#[wasm_bindgen]
pub fn fingerprint(public_key: &str) -> Option<String> {
    farcooler_ceremony::fingerprint(public_key)
}

/// A connected runner.
#[wasm_bindgen]
pub struct WebRunner(std::rc::Rc<Runner>);

/// One attached pane.
#[wasm_bindgen]
pub struct WebPane(std::rc::Rc<std::cell::RefCell<Pane>>);

/// Keep the tab’s writer identity when its connection is replaced.
#[wasm_bindgen(js_name = newWriterKey)]
pub fn new_writer_key() -> String {
    Uuid::new_v4().to_string()
}

/// SSH to a runner over a dialed data channel, refusing any host key but
/// `host_key`, signing in with the passkey `key_a` through `assert` (one
/// touch), and start its control session. `session_line` and `session_sign`,
/// when the page has a session key for this runner, are tried first, with no
/// touch (ov-1899). `enrolls` is the line of the session key the page will
/// enroll if the passkey signs, which that signature then commits to
/// (ov-2148).
///
/// The connection is watched from the moment it is up (ov-772):
/// `on_lost(cause, idle_ms)` is called once if the channel goes quiet for
/// `Liveness::TUNNEL`'s allowance (nine seconds), the connection closes, or a
/// `check` finds it dead. `cause` is `farcooler_protocol::link_ending`'s word
/// and `idle_ms` how long nothing had arrived. Dropping the runner stops the
/// watching without calling it.
#[wasm_bindgen]
pub async fn connect(
    conn: JsValue,
    host_key: String,
    user: String,
    key_a: String,
    assert: Function,
    on_lost: Function,
    writer_key: Option<String>,
    session_line: Option<String>,
    session_sign: Option<Function>,
    enrolls: Option<String>,
) -> Result<WebRunner, JsValue> {
    let user = crate::ssh::login_name(user, enrolls.as_deref());
    let clock: std::sync::Arc<dyn crate::liveness::Clock> = std::sync::Arc::new(PageClock);
    let link = Link::new(clock.clone(), Liveness::TUNNEL);
    let stream = link.tap(bridge(conn)?);
    let signer = PasskeySigner(JsAuthenticator(assert));
    let session = session_login(session_line, session_sign);
    let writer_instance = writer_key.and_then(|key| Uuid::parse_str(&key).ok());
    let watched = link.clone();
    let runner = handshake::sign_in(clock, handshake::HANDSHAKE, stream, &host_key, &user, session, &key_a, signer, link, writer_instance, move || {
        let (cause, idle_ms) = watched.ended().map_or(("", 0), |e| (e.cause, e.idle_ms));
        let _ = on_lost.call2(&JsValue::NULL, &cause.into(), &(idle_ms as f64).into());
    })
    .await
    .map_err(web_failure)?;
    Ok(WebRunner(std::rc::Rc::new(runner)))
}

/// Start the control session on this computer's own core, served by
/// `farcooler web` (ov-1471): `conn` is a WebSocket the page dialed to the
/// bridge, shaped as a data channel is, and `open()` answers a promise
/// of another for each channel the session opens next (a pane's stream).
/// There is no SSH and no passkey: the bridge admitted the page's session
/// token at each WebSocket's upgrade. `on_lost` is `connect`'s.
#[wasm_bindgen(js_name = connectLocal)]
pub async fn connect_local(conn: JsValue, open: Function, on_lost: Function, writer_key: Option<String>) -> Result<WebRunner, JsValue> {
    let clock: std::sync::Arc<dyn crate::liveness::Clock> = std::sync::Arc::new(PageClock);
    let link = Link::new(clock.clone(), Liveness::TUNNEL);
    let first = bridge(conn)?;
    let opener = move || {
        let open = open.clone();
        async move {
            let promise = open.call0(&JsValue::NULL).map_err(|_| "the page could not open a channel".to_string())?;
            let conn = JsFuture::from(Promise::from(promise)).await.map_err(|e| e.as_string().unwrap_or_else(|| "closed".into()))?;
            bridge(conn).map_err(|_| "not a connection".to_string())
        }
    };
    let local = crate::local::local_link(Some(first), opener, link.clone());
    let writer_instance = writer_key.and_then(|key| Uuid::parse_str(&key).ok());
    let watched = link.clone();
    let budget = handshake::Budget::new(clock, handshake::HANDSHAKE);
    let starting = Runner::start_local(local, link, writer_instance, move || {
        let (cause, idle_ms) = watched.ended().map_or(("", 0), |e| (e.cause, e.idle_ms));
        let _ = on_lost.call2(&JsValue::NULL, &cause.into(), &(idle_ms as f64).into());
    });
    let runner = budget.run(starting).await.unwrap_or(Err(WebError::NoAnswer)).map_err(web_failure)?;
    Ok(WebRunner(std::rc::Rc::new(runner)))
}

/// An SSH login every tab shares (`share`, ov-1898): the SharedWorker's.
#[wasm_bindgen]
pub struct WebLink(std::rc::Rc<crate::ssh::Connection>);

/// Log in to a runner as `connect` does, with the same pin and the same one
/// touch through `assert`, or none with a session key, and start no session.
/// `enrolls` is `connect`'s.
#[wasm_bindgen(js_name = openLink)]
pub async fn open_link(
    conn: JsValue,
    host_key: String,
    user: String,
    key_a: String,
    assert: Function,
    session_line: Option<String>,
    session_sign: Option<Function>,
    enrolls: Option<String>,
) -> Result<WebLink, JsValue> {
    let user = crate::ssh::login_name(user, enrolls.as_deref());
    let signer = PasskeySigner(JsAuthenticator(assert));
    let session = session_login(session_line, session_sign);
    let connection = handshake::log_in(std::sync::Arc::new(PageClock), handshake::HANDSHAKE, bridge(conn)?, &host_key, &user, session, &key_a, signer)
        .await
        .map_err(web_failure)?;
    Ok(WebLink(std::rc::Rc::new(connection)))
}

#[wasm_bindgen]
impl WebLink {
    /// Carry `conn`, a tab's stream, on a channel of its own. Resolves once
    /// the runner has taken the channel; `conn.close()` is called when it ends.
    pub fn channel(&self, conn: JsValue) -> Promise {
        let connection = self.0.clone();
        wasm_bindgen_futures::future_to_promise(async move {
            let channel = crate::share::channel(&connection).await.map_err(web_failure)?;
            let stream = bridge(conn)?;
            spawn(crate::share::carry(channel, stream));
            Ok(JsValue::UNDEFINED)
        })
    }

    /// How many more channels the runner takes, up to `want`.
    pub fn room(&self, want: u32) -> Promise {
        let connection = self.0.clone();
        wasm_bindgen_futures::future_to_promise(async move { Ok(JsValue::from(crate::share::room(&connection, want as usize).await as u32)) })
    }
}

#[wasm_bindgen]
impl WebRunner {
    /// The devices that may log in here, as `[{clientId, label, here}]`.
    pub async fn devices(&self, key_a: String) -> Result<String, JsValue> {
        let runner = self.0.clone();
        let listed = runner.clients().await.map_err(web_failure)?;
        let rows = crate::approve::devices(&listed.to_string(), &key_a).map_err(|e| failure("protocol", &e.to_string()))?;
        serde_json::to_string(&rows).map_err(|e| failure("protocol", &e.to_string()))
    }

    /// Whether this runner enrolls session keys (ov-1899).
    #[wasm_bindgen(getter, js_name = takesSessionKeys)]
    pub fn takes_session_keys(&self) -> bool {
        self.0.session.takes_session_keys()
    }

    /// Whether it keeps a notice key beside one (ov-1926). `enrollSessionKey` leaves it out for one that doesn't.
    #[wasm_bindgen(getter, js_name = takesNoticeKeys)]
    pub fn takes_notice_keys(&self) -> bool {
        self.0.session.takes_notice_keys()
    }

    /// Whether this runner keeps a phone's key until it is revoked (ov-2167).
    #[wasm_bindgen(getter, js_name = takesPhoneKeys)]
    pub fn takes_phone_keys(&self) -> bool {
        self.0.session.takes_phone_keys()
    }

    /// Have this phone's session key `fingerprint` kept until it is revoked (ov-2167), by what the phone's own
    /// module says of it (`modules/fc-device`, `provePhoneKey`): `{platform, proof: [base64], phone: base64}` as
    /// JSON. Answers `{fingerprint, heldBy}`.
    #[wasm_bindgen(js_name = keepSessionKey)]
    pub async fn keep_session_key(&self, fingerprint: String, proof: String) -> Result<String, JsValue> {
        let runner = self.0.clone();
        let proof = crate::session_key::PhoneProof::read(&proof).ok_or_else(|| failure("invalid", "not a phone's proof"))?;
        let key = runner.session.keep_session_key(&fingerprint, &proof.platform, proof.parts, proof.phone).await.map_err(|e| web_failure(e.into()))?;
        Ok(serde_json::json!({ "fingerprint": key.fingerprint, "heldBy": key.held_by }).to_string())
    }

    /// Enroll `line` as this browser's session key, in place of `replaces`:
    /// `{fingerprint, expiresAt}`. Signed by the passkey on `key_a`'s line,
    /// the person verified (ov-1948): by `login`, the assertion that signed
    /// this connection in, when it verified the person (ov-1968) and named
    /// this key (`connect`'s `enrolls`, ov-2148), and else
    /// through `assert`, a second prompt. The runner takes a key no other way.
    /// `notify_key` is this browser's notice key (ov-1926), or empty.
    #[wasm_bindgen(js_name = enrollSessionKey)]
    #[allow(clippy::too_many_arguments)]
    pub async fn enroll_session_key(
        &self,
        line: String,
        label: String,
        replaces: String,
        key_a: String,
        host_key: String,
        assert: Function,
        login: JsValue,
        notify_key: String,
    ) -> Result<String, JsValue> {
        let runner = self.0.clone();
        let mut signer = JsAuthenticator(assert);
        let login = if login.is_object() { assertion_of(&login).ok() } else { None };
        let key = runner
            .enroll_session_key(&line, &label, &replaces, &notify_key, &key_a, &host_key, login, |statement| signer.assert(challenge_of(&statement)))
            .await
            .map_err(web_failure)?;
        Ok(serde_json::json!({ "fingerprint": key.fingerprint, "expiresAt": key.expires_at }).to_string())
    }

    /// The session keys on this runner, as `[{clientId, fingerprint, label, device, expiresAt, …}]`.
    #[wasm_bindgen(js_name = sessionKeys)]
    pub async fn session_keys(&self) -> Result<String, JsValue> {
        let runner = self.0.clone();
        let listed = runner.clients().await.map_err(web_failure)?;
        let rows = crate::approve::session_keys(&listed.to_string()).map_err(|e| failure("protocol", &e.to_string()))?;
        serde_json::to_string(&rows).map_err(|e| failure("protocol", &e.to_string()))
    }

    /// Send the runner one crash's signature, as JSON (ov-2103): refused
    /// `not_yours`, with nothing sent, unless this device is the runner's
    /// owner's. Answers `{count, task}`.
    #[wasm_bindgen(js_name = crashReport)]
    pub async fn crash_report(&self, report: String) -> Result<String, JsValue> {
        let runner = self.0.clone();
        let report = serde_json::from_str(&report).map_err(|_| failure("invalid", "not JSON"))?;
        Ok(runner.session.crash_report(&report).await.map_err(|e| web_failure(e.into()))?.to_string())
    }

    /// Take one session key off this runner and end what it logged in.
    #[wasm_bindgen(js_name = revokeSessionKey)]
    pub async fn revoke_session_key(&self, device: String, fingerprint: String) -> Result<(), JsValue> {
        let runner = self.0.clone();
        runner.session.revoke_session_key(&device, &fingerprint).await.map(|_| ()).map_err(|e| web_failure(e.into()))
    }

    /// Add the browser `code` names to this runner: one passkey prompt that
    /// verifies the person (`assert`, as `connect` takes it).
    #[wasm_bindgen(js_name = approveBrowser)]
    pub async fn approve_browser(&self, code: String, account: String, key_a: String, host_key: String, assert: Function) -> Result<(), JsValue> {
        let runner = self.0.clone();
        let (offer, _) = crate::approve::asking(&code, &account, &key_a).map_err(|e| failure(e.code(), &e.to_string()))?;
        let mut signer = JsAuthenticator(assert);
        runner.approve_browser(&offer, &key_a, &host_key, |statement| signer.assert(challenge_of(&statement))).await.map_err(web_failure)
    }

    /// Take `device` off this runner, verified by the same passkey prompt.
    /// `assert` is given the challenge, and the statement it is the SHA-256 of.
    #[wasm_bindgen(js_name = removeDevice)]
    pub async fn remove_device(&self, device: String, key_a: String, host_key: String, assert: Function) -> Result<(), JsValue> {
        let runner = self.0.clone();
        let mut signer = JsAuthenticator(assert);
        runner.remove_device(&device, &key_a, &host_key, |statement| signer.approve(statement)).await.map_err(web_failure)
    }

    /// Look at the quiet-link rule now, from the app's clock (ov-2239).
    pub fn look(&self) {
        self.0.look()
    }

    /// Whether the runner answers right now. The page asks when the tab comes
    /// back and when the browser comes online; false means the connection is
    /// over and `on_lost` is called.
    ///
    /// A promise made by hand rather than an `async fn` on `&self`: that would
    /// hold a borrow of this object until the answer, and the page frees the
    /// runner from inside `on_lost`, which a failed check itself causes.
    pub fn check(&self) -> Promise {
        let runner = self.0.clone();
        wasm_bindgen_futures::future_to_promise(async move { Ok(JsValue::from_bool(runner.check().await)) })
    }

    /// Say that the person is signing out: the runner is told, and the answer
    /// is how many milliseconds this link had been quiet, for the page's log.
    pub fn signing_out(&self) -> f64 {
        self.0.signing_out() as f64
    }

    /// Say why the page is letting this link go (`page-leave`, `replaced`):
    /// the runner is told, and the answer is how many milliseconds the link
    /// had been quiet, for the page's log (ov-1623).
    pub fn ending(&self, cause: String) -> f64 {
        self.0.ending(&cause) as f64
    }

    /// Say why the page opened this link, and how its last one ended (empty
    /// for none), for the runner's log (ov-1623).
    pub fn opening(&self, why: String, after: String) {
        self.0.opening(&why, &after)
    }

    /// Hold the nine-second silence rule off while the page moves this
    /// connection to a new network path (an ICE restart, ov-1653), or let it
    /// go again. A closed connection still ends it at once.
    pub fn hold(&self, on: bool) {
        self.0.hold(on)
    }

    /// Whether the connection has been given up on.
    #[wasm_bindgen(getter)]
    pub fn lost(&self) -> bool {
        self.0.lost()
    }

    /// Subscribe to the runner's events (ov-1762): `listener(json)` for each,
    /// as `event_json` writes it, and `{"kind":"lost"}` when no more will
    /// come. Nothing unsubscribes. See `wire::Runner::subscribe`.
    pub fn subscribe(&self, listener: Option<Function>) {
        self.0.subscribe(listener.map(|listener| {
            std::rc::Rc::new(move |news: &serde_json::Value| {
                let _ = listener.call1(&JsValue::NULL, &news.to_string().into());
            }) as std::rc::Rc<dyn Fn(&serde_json::Value)>
        }));
    }

    pub fn terminal_writer_supported(&self) -> bool {
        self.0.terminal_writer_supported()
    }

    pub fn on_terminal_writer_change(&self, listener: Option<Function>) {
        self.0.on_terminal_writer_change(listener.map(|listener| {
            std::rc::Rc::new(move |terminal: Option<Uuid>| {
                let id = terminal.map_or(JsValue::NULL, |id| JsValue::from_str(&id.to_string()));
                let _ = listener.call1(&JsValue::NULL, &id);
            }) as std::rc::Rc<dyn Fn(Option<Uuid>)>
        }));
    }

    pub fn terminal_writer(&self, terminal: String, action: String) -> Promise {
        let runner = self.0.clone();
        wasm_bindgen_futures::future_to_promise(async move {
            use farcooler_protocol::v1::terminal_writer_request::Action;
            let id = Uuid::parse_str(&terminal).map_err(|_| failure("protocol", "invalid terminal id"))?;
            let action = match action.as_str() {
                "status" => Action::Status,
                "watch" => Action::Watch,
                "claim" => Action::Claim,
                "take-over" => Action::TakeOver,
                "release" => Action::Release,
                _ => return Err(failure("protocol", "invalid writer action")),
            };
            Ok(JsValue::from_str(&runner.terminal_writer(id, action).await.map_err(web_failure)?.to_string()))
        })
    }

    /// Whether this browser's grant may start and restart terminals (Control).
    pub fn may_operate(&self) -> bool {
        matches!(self.0.session.granted_scope(), "control" | "host_admin")
    }

    pub async fn work_inventory(&self) -> Result<String, JsValue> {
        let inventory = self.0.session.work_inventory().await.map_err(|e| web_failure(e.into()))?;
        serde_json::to_string(&inventory).map_err(|e| failure("protocol", &e.to_string()))
    }

    pub async fn work_intent(&self, intent: &str) -> Result<Option<String>, JsValue> {
        let intent = serde_json::from_str(intent).map_err(|e| failure("protocol", &e.to_string()))?;
        let id = self.0.session.work_intent(intent).await.map_err(|e| web_failure(e.into()))?;
        Ok(id.map(|id| id.to_string()))
    }

    /// Glacier's ticket page (ov-1757): `{changes: {page, note}, more}` with the newest notes, as JSON. `front`: this
    /// runner is the one in front, whose terminals and source the page can open.
    #[wasm_bindgen(js_name = glacierTicket)]
    pub async fn glacier_ticket(&self, task: String, front: bool) -> Result<String, JsValue> {
        // A link's key that named no ticket (`ticketByKey`): there is none to read.
        let task = Uuid::parse_str(&task).map_err(|_| failure("not-found", "no ticket has that key"))?;
        Ok(self.0.session.glacier_ticket(task, front).await.map_err(|e| web_failure(e.into()))?.to_string())
    }

    /// The notes older than note `before`: `{changes: {note}, more}` as JSON.
    #[wasm_bindgen(js_name = glacierNotes)]
    pub async fn glacier_notes(&self, task: String, before: String) -> Result<String, JsValue> {
        let (task, before) = (board_id(&task)?, board_id(&before)?);
        Ok(self.0.session.glacier_notes(task, before).await.map_err(|e| web_failure(e.into()))?.to_string())
    }

    /// How many files `worktree` changes for `task`: `{changes: {changed}}` as JSON.
    #[wasm_bindgen(js_name = glacierChanged)]
    pub async fn glacier_changed(&self, task: String, worktree: String) -> Result<String, JsValue> {
        let (task, worktree) = (board_id(&task)?, board_id(&worktree)?);
        Ok(self.0.session.glacier_changed(task, worktree).await.map_err(|e| web_failure(e.into()))?.to_string())
    }

    /// The ticket a link names by key: `{id, key, workspace}` as JSON, or null.
    #[wasm_bindgen(js_name = ticketByKey)]
    pub async fn ticket_by_key(&self, key: &str) -> Result<String, JsValue> {
        Ok(self.0.session.web_ticket_by_key(key).await.map_err(|e| web_failure(e.into()))?.to_string())
    }

    pub async fn board_intent(&self, workspace: &str, intent: &str) -> Result<(), JsValue> {
        let workspace = board_id(workspace)?;
        let intent = serde_json::from_str(intent).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.session.web_board_intent(workspace, intent).await.map_err(|e| web_failure(e.into()))
    }

    pub async fn web_review(&self, workspace: &str, ticket: &str, request: &str) -> Result<String, JsValue> {
        let (workspace, ticket) = (board_id(workspace)?, board_id(ticket)?);
        let request = serde_json::from_str(request).map_err(|e| failure("protocol", &e.to_string()))?;
        Ok(self.0.session.web_review(workspace, ticket, request).await.map_err(|e| web_failure(e.into()))?.to_string())
    }

    /// Every ticket on the runner's boards, by key, as JSON for
    /// `ticketHits` (`ticket_keys::Index`).
    #[wasm_bindgen(js_name = ticketIndex)]
    pub async fn ticket_index(&self) -> Result<String, JsValue> {
        let index = self.0.session.web_ticket_index().await.map_err(|e| web_failure(e.into()))?;
        serde_json::to_string(&index).map_err(|e| failure("protocol", &e.to_string()))
    }

    /// `terminal.list`, as JSON (`work_view::Terminal`).
    pub async fn terminals(&self) -> Result<String, JsValue> {
        let list = self.0.terminals().await.map_err(web_failure)?;
        serde_json::to_string(&list).map_err(|e| failure("protocol", &e.to_string()))
    }

    /// Authenticated workflow routes using the shared Session JSON contract.
    pub async fn workflow_call(&self, method: String, args: String) -> Result<String, JsValue> {
        let args = serde_json::from_str(&args).map_err(|e| failure("invalid", &e.to_string()))?;
        Ok(self.0.workflow_call(&method, args).await.map_err(web_failure)?.to_string())
    }

    /// Glacier's Board read (ov-1756): `read` as JSON (`{status, since,
    /// pageSize, pageAfter, omitFinished}`, each optional), the answer as
    /// `{summaries, revision, next, removed, readAgain}`.
    #[wasm_bindgen(js_name = boardSummary)]
    pub async fn board_summary(&self, workspace: String, read: String) -> Result<String, JsValue> {
        let workspace = board_id(&workspace)?;
        let read = serde_json::from_str(&read).map_err(|e| failure("protocol", &e.to_string()))?;
        Ok(self.0.session.web_board_summary(workspace, read).await.map_err(|e| web_failure(e.into()))?.to_string())
    }

    /// `needs_you.list`, as JSON in the phones' shape (`needs_you_json`).
    #[wasm_bindgen(js_name = needsYou)]
    pub async fn needs_you(&self) -> Result<String, JsValue> {
        let value = self.0.needs_you().await.map_err(web_failure)?;
        Ok(value.to_string())
    }

    /// Answer an ask Needs You lists: its `ask_id` and the action's `id`, for
    /// the terminal it is about. Rejects with `refused` and the runner's `code`
    /// and `what` when it does not take the answer.
    pub async fn answer(&self, terminal: String, ask: String, option: String) -> Result<(), JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.answer_ask(id, &ask, &option).await.map_err(web_failure)
    }

    /// Answer a decision Needs You lists, with the option's text, on its task.
    #[wasm_bindgen(js_name = answerDecision)]
    pub async fn answer_decision(&self, task: String, body: String) -> Result<(), JsValue> {
        let id = Uuid::parse_str(&task).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.answer_decision(id, &body).await.map_err(web_failure)
    }

    /// JSON `{ words, alert }`.
    pub async fn runtime_health(&self) -> Result<String, JsValue> {
        let host = self.0.session.host().await.map_err(|e| web_failure(e.into()))?;
        let words = farcooler_client::workday::runtime_health(&host);
        Ok(serde_json::json!({ "words": words, "alert": farcooler_client::workday::runtime_alert(&host) }).to_string())
    }

    /// A workspace's plan, as JSON in the phones' shape (`plan_json`).
    /// `since` is the revision the page holds (`revision` of a plan it read
    /// or of a `plan_changed`), for what moved after it (ov-1764).
    pub async fn plan(&self, workspace: String, since: Option<f64>) -> Result<String, JsValue> {
        let id = Uuid::parse_str(&workspace).map_err(|e| failure("protocol", &e.to_string()))?;
        Ok(self.0.plan(id, since.map(|held| held as u64)).await.map_err(web_failure)?.to_string())
    }

    #[wasm_bindgen(js_name = boardOrder)]
    pub async fn board_order(&self, workspace: String) -> Result<Option<String>, JsValue> {
        let id = Uuid::parse_str(&workspace).map_err(|e| failure("protocol", &e.to_string()))?;
        Ok(self.0.board_order(id).await.map_err(web_failure)?.map(|view| view.to_string()))
    }

    #[wasm_bindgen(js_name = boardOrderLabel)]
    pub fn board_order_label(&self) -> Option<String> {
        self.0.board_order_label().map(str::to_owned)
    }

    #[wasm_bindgen(js_name = reorderTask)]
    pub async fn reorder_task(&self, task: String, anchor: String, after: bool) -> Result<(), JsValue> {
        let id = Uuid::parse_str(&task).map_err(|e| failure("protocol", &e.to_string()))?;
        let anchor = Uuid::parse_str(&anchor).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.reorder_task(id, anchor, after).await.map_err(web_failure)
    }

    /// `workspace.list`, as JSON in the phones' shape (`workspace_json`), each with its `label`.
    pub async fn workspaces(&self) -> Result<String, JsValue> {
        Ok(self.0.workspaces().await.map_err(web_failure)?.to_string())
    }

    /// The workspaces as chats (`workspace.chats`, ov-2246): `{changes, after}` of the rows that differ from those `after`
    /// names, held up to `wait_ms` while none does. Rejects with `runner_too_old` on a runner from before it.
    #[wasm_bindgen(js_name = glacierChats)]
    pub async fn glacier_chats(&self, after: String, wait_ms: u32) -> Result<String, JsValue> {
        Ok(self.0.session.glacier_chats(&after, wait_ms).await.map_err(|e| web_failure(e.into()))?.to_string())
    }

    /// The person has read a workspace's words up to `at_ms`, its row's own (`workspace.chat_read`).
    #[wasm_bindgen(js_name = chatRead)]
    pub async fn chat_read(&self, workspace: String, at_ms: f64) -> Result<(), JsValue> {
        let id = Uuid::parse_str(&workspace).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.session.chat_read(id, at_ms as i64).await.map_err(|e| web_failure(e.into()))
    }

    /// Write a theme's Next line (`board_theme.update`). Rejects with
    /// `refused` and the runner's `code` and `what` when its gate says no.
    #[wasm_bindgen(js_name = setThemeNext)]
    pub async fn set_theme_next(&self, theme: String, next: String) -> Result<(), JsValue> {
        let id = Uuid::parse_str(&theme).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.set_theme_next(id, &next).await.map_err(web_failure)
    }

    /// Keep one open ruling (`ruling.set`).
    #[wasm_bindgen(js_name = keepRuling)]
    pub async fn keep_ruling(&self, ruling: String) -> Result<(), JsValue> {
        let id = Uuid::parse_str(&ruling).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.keep_ruling(id).await.map_err(web_failure)
    }

    /// Keep every open ruling on a board (`ruling.keep_all`); how many it kept.
    #[wasm_bindgen(js_name = keepAllRulings)]
    pub async fn keep_all_rulings(&self, workspace: String) -> Result<u32, JsValue> {
        let id = Uuid::parse_str(&workspace).map_err(|e| failure("protocol", &e.to_string()))?;
        Ok(self.0.keep_all_rulings(id).await.map_err(web_failure)? as u32)
    }

    /// An agent's newest rows, or up to `limit` before row `before`, as JSON
    /// in the apps' shape (`rows_json::rows_page_json`). Epochs and revisions are
    /// numbers here: an epoch is the daemon's start in milliseconds times a
    /// thousand, inside a double's exact integers until the year 2255.
    #[wasm_bindgen(js_name = agentRows)]
    pub async fn agent_rows(&self, terminal: String, before: Option<f64>, limit: u32, agent: Option<String>) -> Result<String, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        Ok(self.0.agent_rows(id, before.map(|b| b as u64), limit, agent.as_deref()).await.map_err(web_failure)?.to_string())
    }

    /// What changed in an agent's rows after `after_rev` of projection
    /// `epoch`, held up to `wait_ms` while nothing has, as JSON in the apps'
    /// shape (`rows_json::changes_json`).
    #[wasm_bindgen(js_name = agentRowsFollow)]
    pub async fn agent_rows_follow(&self, terminal: String, epoch: f64, after_rev: f64, wait_ms: u32, agent: Option<String>) -> Result<String, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        let changes = self.0.agent_rows_follow(id, epoch as u64, after_rev as u64, wait_ms, agent.as_deref()).await.map_err(web_failure)?;
        Ok(changes.to_string())
    }

    /// File `index` of the send on tool row `row`, as a `Uint8Array`
    /// (`agent.file`). With `agent`, a subagent's own row.
    #[wasm_bindgen(js_name = agentFile)]
    pub async fn agent_file(&self, terminal: String, row: String, index: u32, agent: Option<String>) -> Result<Uint8Array, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        let bytes = self.0.agent_file(id, &row, index, agent.as_deref()).await.map_err(web_failure)?;
        Ok(Uint8Array::from(&bytes[..]))
    }

    /// Image `index` of the prompt on turn row `row`, as a `Uint8Array`.
    #[wasm_bindgen(js_name = agentImage)]
    pub async fn agent_image(&self, terminal: String, row: String, index: u32) -> Result<Uint8Array, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        let bytes = self.0.agent_image(id, &row, index).await.map_err(web_failure)?;
        Ok(Uint8Array::from(&bytes[..]))
    }

    /// Send `text` to an agent as the person's message. True when the agent
    /// was busy and the message waits in its queue.
    pub async fn compose(&self, terminal: String, text: String, pasted: Vec<String>, key: Option<String>) -> Result<bool, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.compose_keyed(id, &text, &[], &[], &pasted, key.as_deref()).await.map_err(web_failure)
    }

    /// Send `text` and `images` to an agent as the person's message, with
    /// `files` of any kind beside them. `images` is an array of `{mime, data}`
    /// and `files` of `{name, data}`, `data` a `Uint8Array`. True when the
    /// agent was busy and it waits in its queue. A refusal for size rejects
    /// with `refused` and `what` of `image_too_large`, `images_too_large`,
    /// `file_too_large` or `files_too_large`.
    #[wasm_bindgen(js_name = composeImages)]
    pub async fn compose_images(&self, terminal: String, text: String, images: js_sys::Array, pasted: Vec<String>, files: Option<js_sys::Array>, key: Option<String>) -> Result<bool, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        let images = attachments(&images, "mime")?;
        let files = files.map_or(Ok(Vec::new()), |files| attachments(&files, "name"))?;
        self.0.compose_keyed(id, &text, &images, &files, &pasted, key.as_deref()).await.map_err(web_failure)
    }

    /// `composeImages` in place of the draft a person left in the agent's
    /// box (ov-2235): `expected` is that draft as `boxDraft` gave it, and
    /// undefined one it couldn't, which claude itself puts aside.
    #[wasm_bindgen(js_name = composeOver)]
    #[allow(clippy::too_many_arguments)]
    pub async fn compose_over(&self, terminal: String, text: String, images: js_sys::Array, pasted: Vec<String>, files: js_sys::Array, expected: Option<String>, key: Option<String>) -> Result<bool, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        let images = attachments(&images, "mime")?;
        let files = attachments(&files, "name")?;
        self.0.compose_over(id, &text, &images, &files, &pasted, expected, key.as_deref()).await.map_err(web_failure)
    }

    /// The words a person left in the agent's box, unsent. Empty for none.
    #[wasm_bindgen(js_name = boxDraft)]
    pub async fn box_draft(&self, terminal: String) -> Result<String, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.box_draft(id).await.map_err(web_failure)
    }

    /// What the composer may send, as JSON: `{images, once, files, over, each, total}`.
    #[wasm_bindgen(js_name = composeLimits)]
    pub fn compose_limits(&self) -> String {
        serde_json::to_string(&self.0.compose_limits()).unwrap_or_default()
    }

    /// One task with its record, as JSON in `task show --json`'s shape.
    pub async fn task(&self, task: String) -> Result<String, JsValue> {
        let id = Uuid::parse_str(&task).map_err(|e| failure("protocol", &e.to_string()))?;
        Ok(self.0.task(id).await.map_err(web_failure)?.to_string())
    }

    /// Add a note to a task as the person's.
    #[wasm_bindgen(js_name = addNote)]
    pub async fn add_note(&self, task: String, body: String) -> Result<(), JsValue> {
        let id = Uuid::parse_str(&task).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.comment_on_task(id, &body).await.map_err(web_failure)
    }

    /// Stop the turn an agent is working on.
    pub async fn interrupt(&self, terminal: String) -> Result<(), JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        self.0.interrupt(id).await.map_err(web_failure)
    }

    /// Attach a pane: `output(Uint8Array)` for every byte, `ended()` once.
    pub async fn attach(&self, terminal: String, output: Function, ended: Function) -> Result<WebPane, JsValue> {
        let id = Uuid::parse_str(&terminal).map_err(|e| failure("protocol", &e.to_string()))?;
        let pane = self
            .0
            .attach(
                id,
                move |bytes| {
                    let _ = output.call1(&JsValue::NULL, &Uint8Array::from(bytes));
                },
                move || {
                    let _ = ended.call0(&JsValue::NULL);
                },
            )
            .await
            .map_err(web_failure)?;
        Ok(WebPane(std::rc::Rc::new(std::cell::RefCell::new(pane))))
    }
}

#[wasm_bindgen]
impl WebPane {
    /// Type into the terminal. Bytes reach the runner in call order whether or
    /// not the page awaits each answer.
    pub fn write(&self, bytes: &[u8]) -> Promise {
        let answer = self.0.borrow().write(bytes);
        wasm_bindgen_futures::future_to_promise(async move {
            answer.await.map(|_| JsValue::UNDEFINED).map_err(web_failure)
        })
    }

    pub fn resize(&self, columns: u32, rows: u32) -> Promise {
        let answer = self.0.borrow().resize(columns, rows);
        wasm_bindgen_futures::future_to_promise(async move {
            answer.await.map(|_| JsValue::UNDEFINED).map_err(web_failure)
        })
    }

    pub fn close(&self) {
        spawn(self.0.borrow_mut().close());
    }
}

/// The client's name and build, for the page's About line and the runner's log.
#[wasm_bindgen]
pub fn build() -> String {
    format!("{} {}", wire::CLIENT_NAME, farcooler_protocol::BUILD)
}

/// Pure projection of the runner inventory and the browser's destination.
#[wasm_bindgen(js_name = workView)]
pub fn work_view(inventory: &str, selection: &str) -> Result<String, JsValue> {
    let inventory = serde_json::from_str(inventory).map_err(|e| failure("protocol", &e.to_string()))?;
    let selection = serde_json::from_str(selection).map_err(|e| failure("protocol", &e.to_string()))?;
    Ok(farcooler_client::work_view::view(&inventory, &selection).to_string())
}

#[wasm_bindgen(js_name = workFailure)]
pub fn work_failure(word: &str, code: &str, what: &str) -> String {
    farcooler_client::work_view::failure(word, code, what).into()
}


/// The composer's images or files: an array of `{<named>, data}`, `data` a
/// `Uint8Array`, with `named` the MIME type's key or the name's.
fn attachments(items: &js_sys::Array, named: &str) -> Result<Vec<(String, Vec<u8>)>, JsValue> {
    let mut parsed = Vec::with_capacity(items.length() as usize);
    for item in items.iter() {
        let name = Reflect::get(&item, &named.into()).ok().and_then(|m| m.as_string());
        let data = Reflect::get(&item, &"data".into()).ok().filter(|d| d.is_instance_of::<Uint8Array>());
        let (Some(name), Some(data)) = (name, data) else { return Err(failure("protocol", "an attachment is {mime or name, data}")) };
        parsed.push((name, Uint8Array::from(data).to_vec()));
    }
    Ok(parsed)
}

fn board_id(id: &str) -> Result<Uuid, JsValue> {
    Uuid::parse_str(id).map_err(|e| failure("protocol", &e.to_string()))
}

#[wasm_bindgen(js_name = boardFailure)]
pub fn board_failure(word: &str, code: &str, what: &str) -> String {
    farcooler_client::web_board::failure(word, code, what).into()
}


#[wasm_bindgen(js_name = reviewFailure)]
pub fn review_failure(word: &str, code: &str, what: &str) -> String {
    farcooler_client::web_review::failure(word, code, what).into()
}

#[wasm_bindgen(js_name = reviewApprovalResult)]
pub fn review_approval_result(raw: &str) -> String {
    farcooler_client::web_review::approval_result(raw).into()
}

#[wasm_bindgen(js_name = runnerHealth)]
pub fn runner_health(runner: &str, connection: &str) -> Result<String, JsValue> {
    let connection = serde_json::from_str(connection).map_err(|e| failure("protocol", &e.to_string()))?;
    serde_json::to_string(&farcooler_client::workday::health(runner, connection))
        .map_err(|e| failure("protocol", &e.to_string()))
}

