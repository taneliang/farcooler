//! Which connections this daemon is serving, and how to end the ones that
//! belong to a device.
//!
//! Only revocation needs this, and revocation is the reason it exists: sshd
//! reads `authorized_keys` at authentication and never again, so deleting a
//! device's line stops the NEXT login and does nothing whatsoever to the
//! session that device is holding right now. Something has to be able to find
//! that session, and a connection could not be attributed to a device at all
//! until `Peer` carried the forced command's `--client` the whole way here.
//!
//! Indexed by nothing. A `HashMap<client_id, …>` is the obvious shape and the
//! wrong one: a device may hold several connections at once (the control
//! channel, a stream, a relayed session), most connections belong to no device,
//! and revocation is a rare, human-driven ceremony. A linear sweep of a handful
//! of live connections costs nothing and cannot get its index out of step with
//! what is actually open.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use farcooler_protocol::v1::Scope;
use farcooler_transport::{Peer, SessionPreamble};

use farcooler_fence::scope_from_word;

/// What one connection is, as this runner's `authorized_keys` describes it.
///
/// `None` for a preamble is not "unknown": it is a caller that named no device,
/// which is every local socket client. See the call site in `main.rs` for why
/// those hold `host_admin`, and `Peer::client_id` for why they can never be the
/// target of a revocation.
///
/// `None` for the whole answer refuses the connection: a preamble that IS a
/// preamble but names a scope word this daemon does not have is a mistake — a
/// typo in a forced command — and a mistake must never be rounded up to a scope.
pub fn peer_from_preamble(preamble: Option<&SessionPreamble>) -> Option<Peer> {
    match preamble {
        None => Some(Peer { client_id: None, scope: Scope::HostAdmin }),
        Some(said) => Some(Peer {
            client_id: said.client.clone(),
            scope: scope_from_word(&said.scope)?,
        }),
    }
}

/// [`peer_from_preamble`], admitting a device only as it proved itself.
///
/// Any local process can write a preamble. One that names a device is taken
/// only from that device's relay, `farcoolerd --stdio` under root's sshd with
/// that `--client` and `--scope` on its own command line, read from the
/// kernel by the socket's `pid` (ov-1950, `relay_proof`); any other caller,
/// a pane or an agent writing a phone's name, is refused. Its scope is then
/// no more than the device's line in `authorized_keys` grants, read in the
/// same read that places it, so a relay can't be talked past its line either.
///
/// And a device must have a record (ov-980): a line naming it, Key A or Key
/// B, however its options were edited (`farcooler_fence::names_client`), or,
/// once it's gone, a revoked mark (so it still hears its farewell, ov-820) or
/// a release (so it learns it was released, ov-758). Those with only a mark
/// are served at read, which is enough to be told. A preamble naming no
/// record is refused, like one with a scope word this daemon doesn't have.
/// A file that can't be read refuses nobody (sshd reads the same file, and a
/// device must never be locked out by a read this daemon couldn't make), but
/// serves it at read.
///
/// A preamble naming no device (`control -`) only lowers what the local
/// socket already has, so it needs no proof.
pub fn admit_preamble(svc: &crate::service::Service, preamble: Option<&SessionPreamble>, pid: Option<i32>) -> Option<Peer> {
    admit_preamble_with(svc, preamble, pid, &crate::relay_proof::Live, crate::service::test_stub_agents())
}

/// [`admit_preamble`] on a process table `procs`; `any_sshd` for a test
/// daemon, whose sshd isn't root's (`relay_proof::proves`).
pub(crate) fn admit_preamble_with(
    svc: &crate::service::Service,
    preamble: Option<&SessionPreamble>,
    pid: Option<i32>,
    procs: &dyn crate::relay_proof::Procs,
    any_sshd: bool,
) -> Option<Peer> {
    let peer = peer_from_preamble(preamble)?;
    let (Some(device), Some(said)) = (peer.client_id.as_deref(), preamble) else { return Some(peer) };
    if !crate::relay_proof::proves(said, pid, procs, any_sshd) {
        tracing::warn!(device, ?pid, "refused: a session naming a device from a caller that isn't its relay under sshd");
        return None;
    }
    let Some(granted) = device_grant(svc, device) else {
        tracing::warn!(device, "refused: a session naming a device this runner has no record of");
        return None;
    };
    let scope = crate::access_migration::lower(peer.scope, held_to(svc, said, device, granted));
    if scope != peer.scope {
        tracing::warn!(device, said = ?peer.scope, granted = ?granted, "a session asked for more than its device's line grants; served at its line");
    }
    if scope == Scope::Unspecified {
        return None;
    }
    Some(Peer { scope, ..peer })
}

/// `granted`, the highest of `device`'s lines, and for a session key no more
/// than its passkey's: a build that can't read a phone's kept key (ov-2167)
/// demotes the device and leaves that line. With no passkey's line, read.
pub(crate) fn held_to(svc: &crate::service::Service, said: &SessionPreamble, device: &str, granted: Scope) -> Scope {
    if said.session_key.is_none() {
        return granted;
    }
    let entries = farcooler_fence::read(svc.authorized_keys(), farcooler_fence::AUTHORIZED_KEYS).unwrap_or_default();
    let passkeys = entries.iter().find(|e| e.client_id == device && farcooler_fence::passkey_point(e).is_some()).map_or(Scope::Read, |e| e.scope);
    crate::access_migration::lower(granted, passkeys)
}

/// Whether `device` is one this runner has a record of: see [`admit_preamble`].
pub fn is_known_device(svc: &crate::service::Service, device: &str) -> bool {
    device_grant(svc, device).is_some()
}

/// The most `device` may be served at, or `None` with no record of it: see
/// [`admit_preamble`].
fn device_grant(svc: &crate::service::Service, device: &str) -> Option<Scope> {
    match std::fs::read_to_string(svc.authorized_keys()) {
        Ok(text) => {
            if let Some(granted) = farcooler_fence::granted_to(&text, device) {
                return Some(granted);
            }
            // Named, but in no way `granted_to` reads: never more than read.
            if farcooler_fence::names_client(&text, device) {
                return Some(Scope::Read);
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            tracing::warn!(device, error = %err, "couldn't read authorized_keys to place a device; serving it at read");
            return Some(Scope::Read);
        }
    }
    (svc.sessions().is_marked(device) || svc.store.device_released(device).unwrap_or(true)).then_some(Scope::Read)
}

/// Every connection this daemon is currently serving.
///
/// One per `Service`, because that is the unit a runner's live state belongs
/// to. SSH relays and local socket clients share the same registry on the
/// runner they connect to.
#[derive(Default)]
pub struct Sessions {
    live: Mutex<HashMap<u64, Live>>,
    pub(crate) terminal_writers: crate::terminal_writers::TerminalWriters,
    /// Devices revoked, until each is enrolled again (ov-820 review B1),
    /// kept in the store across a restart when [`Sessions::persisted`]. A connection one of them opens later, a new
    /// channel on an ssh transport the revoke hasn't severed yet, starts
    /// closed: it is told its farewell and served nothing.
    revoked: Mutex<std::collections::HashSet<String>>,
    /// How many times each device has been marked revoked since this daemon
    /// started, never lowered, not even by `readmit` (ov-826). A session
    /// keeps the count it opened under, so a request it was already running
    /// can tell that its device was revoked after it began, even once the
    /// device is enrolled again. One number per revoked id.
    revocations: Mutex<HashMap<String, u64>>,
    /// Handed out in order and never reused, so a session that ends while a
    /// sweep is deciding cannot have its slot taken by a new one.
    next: AtomicU64,
    /// Where `revoked` is kept across a restart (ov-832, the ov-826 review's
    /// S2), or nowhere for a bare registry in a test.
    kept: Option<Arc<farcooler_store::Store>>,
    /// The admin actions a Mac is waiting on an iPhone to approve (ov-858).
    pub(crate) approvals: crate::approvals::Approvals,
}

struct Live {
    client_id: Option<String>,
    gate: Arc<tokio::sync::Semaphore>,
    /// Closed because its person's access changed, not because the device was
    /// revoked: it says no `device_released` and just reconnects (ov-856).
    quiet: Arc<AtomicBool>,
    /// The browser session key it logged in with (ov-1899), as its line names it.
    session_key: Option<String>,
}

impl Sessions {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// A registry whose revoked marks outlive the daemon (ov-832): loaded
    /// from `store` now, each new one written there, and each lifted one
    /// taken out. Without this a restart forgot every mark, so a revoked
    /// Mac's still-open ssh master could open a fresh, unmarked session and
    /// enroll its own line back. A store that can't be read refuses to open.
    pub fn persisted(store: Arc<farcooler_store::Store>) -> farcooler_core::Result<Arc<Self>> {
        let marked = store.revoked_marks()?;
        Ok(Arc::new(Self { revoked: Mutex::new(marked.into_iter().collect()), kept: Some(store), ..Self::default() }))
    }

    /// Register a connection for as long as the returned handle is held.
    pub fn open(self: &Arc<Self>, client_id: Option<String>) -> Arc<Session> {
        // Zero permits: `acquire` on it can only ever finish by the semaphore
        // being CLOSED, which makes this a one-way switch rather than a counter.
        // Chosen over a `Notify` because it has no lost-wakeup edge — a waiter
        // that arrives after the close is failed immediately rather than parked
        // forever, so a connection cannot survive by being registered a moment
        // too late.
        let gate = Arc::new(tokio::sync::Semaphore::new(0));
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        // Checked and registered under `live`'s lock, the one `close` holds
        // while it records the device, so no connection slips between them.
        let mut live = self.live.lock().unwrap();
        if client_id.as_ref().is_some_and(|id| self.revoked.lock().unwrap().contains(id)) {
            gate.close();
        }
        let revocations_at_open = client_id.as_deref().map_or(0, |id| self.revocations_of(id));
        let quiet = Arc::new(AtomicBool::new(false));
        live.insert(id, Live { client_id: client_id.clone(), gate: gate.clone(), quiet: quiet.clone(), session_key: None });
        drop(live);
        Arc::new(Session { sessions: self.clone(), id, client_id, revocations_at_open, gate, quiet, challenges: Default::default(), writer_instance: Default::default(), track_writers: Default::default(), writer_terminals: Default::default(), displaced_terminals: Default::default(), session_key: Default::default(), key_refused: Default::default() })
    }

    /// Close the connections `client_id`'s session key `word` logged in, and
    /// no other the device holds (ov-1899). Quietly: the device is still
    /// welcome, and comes back with its passkey. Answers with how many.
    pub fn close_session_key(&self, client_id: &str, word: &str) -> usize {
        self.close_quietly(client_id, |_, session| session.session_key.as_deref() == Some(word))
    }

    /// [`close_session_key`](Self::close_session_key) for a key somebody
    /// revoked, and the connections `client_id`'s passkey logged in but
    /// `caller`'s. One of those enrolled the key, and the browser that holds it
    /// may keep it across reloads for as long as the SSH connection lives
    /// (ov-1898), so until it ends that browser needs neither key nor passkey.
    /// Which one isn't known here. Another browser of the same passkey comes
    /// back with its own session key, at no touch.
    ///
    /// `caller`'s own, when the key logged it in, closes `ANSWER_WAIT` later:
    /// closed at once it would never hear that the key is gone, and Sign Out
    /// (ov-2144) couldn't tell that from a runner it didn't reach.
    pub fn close_revoked_key(&self, client_id: &str, word: &str, caller: &Session) -> usize {
        let closed = self.close_quietly(client_id, |id, session| id != caller.id && session.session_key.as_deref().is_none_or(|key| key == word));
        if caller.client_id.as_deref() != Some(client_id) || caller.session_key.get().map(String::as_str) != Some(word) {
            return closed;
        }
        let (gate, quiet) = (caller.gate.clone(), caller.quiet.clone());
        tokio::spawn(async move {
            tokio::time::sleep(ANSWER_WAIT).await;
            quiet.store(true, Ordering::SeqCst);
            gate.close();
        });
        closed + 1
    }

    fn close_quietly(&self, client_id: &str, which: impl Fn(u64, &Live) -> bool) -> usize {
        let live = self.live.lock().unwrap();
        let mut closed = 0;
        for (_, session) in live.iter().filter(|(id, s)| s.client_id.as_deref() == Some(client_id) && which(**id, s)) {
            session.quiet.store(true, Ordering::SeqCst);
            session.gate.close();
            closed += 1;
        }
        closed
    }

    /// Close every connection this device is holding. Answers with how many.
    ///
    /// Synchronous, and finished when it returns: closing a gate is what makes
    /// the connection's next poll return, and no caller has to await anything
    /// for that to have been decided. Revocation depends on exactly this — it
    /// answers a person only after this call has come back.
    ///
    /// A connection with no client id is never matched, whatever is asked for.
    /// Those are the local callers, including the one doing the revoking.
    ///
    /// It marks nothing (ov-832, the ov-826 review's N2): every caller has
    /// already marked the device with [`mark_revoked`](Self::mark_revoked), so
    /// a connection it opens from then on starts closed (review B1). Marking
    /// here too, after the revoke's write and outside the fence lock, could
    /// land just after a real re-enrollment and shut that device out, now past
    /// a restart.
    pub fn close(&self, client_id: &str) -> usize {
        let live = self.live.lock().unwrap();
        let mut closed = 0;
        for session in live.values().filter(|s| s.client_id.as_deref() == Some(client_id)) {
            session.gate.close();
            closed += 1;
        }
        closed
    }

    /// Close every connection this device is holding because its person's
    /// access changed (ov-856, `access_changed`): no farewell, since the device
    /// isn't released, and it reconnects at the scope its line now carries.
    /// Answers with how many. Marks nothing revoked.
    pub fn reconnect(&self, client_id: &str) -> usize {
        self.close_quietly(client_id, |_, _| true)
    }
}

impl Sessions {
    /// This device is revoked: every connection it opens from now on starts
    /// closed, until [`readmit`](Self::readmit). Called by a revoke under the
    /// fence lock, before its write lands (ov-820 review S4).
    ///
    /// Kept in the store too (ov-832), so a restart doesn't forget it. A
    /// store that can't be written is logged and the revoke goes on: taking
    /// the line out matters more than remembering the mark.
    pub fn mark_revoked(&self, client_id: &str) {
        {
            let _live = self.live.lock().unwrap();
            self.mark(client_id);
        }
        if let Some(store) = &self.kept
            && let Err(e) = store.keep_revoked_mark(client_id)
        {
            tracing::error!(client = %client_id, error = %e.what(), "a revoked mark wasn't kept; a restart would forget it");
        }
    }

    /// The mark, and one more revocation counted. With `live` held, so the
    /// locks are always taken `live`, `revoked`, `revocations`.
    fn mark(&self, client_id: &str) {
        self.revoked.lock().unwrap().insert(client_id.to_string());
        *self.revocations.lock().unwrap().entry(client_id.to_string()).or_default() += 1;
    }

    /// Whether `client_id` is marked revoked now, and not enrolled again since.
    pub fn is_marked(&self, client_id: &str) -> bool {
        self.revoked.lock().unwrap().contains(client_id)
    }

    fn revocations_of(&self, client_id: &str) -> u64 {
        self.revocations.lock().unwrap().get(client_id).copied().unwrap_or(0)
    }

    /// This device was enrolled again: its connections are served again.
    /// Only for a real enrollment write of this id, under the fence lock.
    ///
    /// The kept mark goes first (ov-832): when the store can't take it out,
    /// this fails and the device stays marked, and the enroll writes nothing.
    pub fn readmit(&self, client_id: &str) -> farcooler_core::Result<()> {
        if let Some(store) = &self.kept {
            store.lift_revoked_mark(client_id)?;
        }
        self.revoked.lock().unwrap().remove(client_id);
        Ok(())
    }
}

/// How long a connection that revoked its own session key stays open, for the
/// answer to reach it.
const ANSWER_WAIT: std::time::Duration = std::time::Duration::from_millis(500);

/// How often an open connection's session key is noted as in use.
const NOTE_USE_SECS: i64 = 10 * 60;

fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

/// What a closed connection says last (ov-820): `device_released`.
///
/// A session is closed loudly only by revocation ([`Sessions::close`]), so this is
/// said only to a device whose access was just taken away, on its own
/// connection, which already knows who it is: it tells nobody anything they
/// couldn't read before.
pub fn farewell() -> farcooler_protocol::v1::Event {
    farcooler_protocol::v1::Event {
        event_id: bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()),
        sequence: 0,
        payload: Some(farcooler_protocol::v1::event::Payload::DeviceReleased(farcooler_protocol::v1::Empty {})),
    }
}

/// One connection's registration, alive as long as the connection is.
///
/// Held by the connection's `Handler` and dropped with it, so nothing has to
/// remember to deregister on each of the ways a connection can end — a clean
/// close, a codec error, a peer that vanished, or this.
pub struct Session {
    sessions: Arc<Sessions>,
    id: u64,
    client_id: Option<String>,
    /// [`Sessions::revocations`] for this device when the session opened.
    revocations_at_open: u64,
    gate: Arc<tokio::sync::Semaphore>,
    quiet: Arc<AtomicBool>,
    /// The step-up challenges this connection asked for (ov-856, S9): never
    /// shared with another connection, so one session's nonce is no other's.
    challenges: crate::step_up::Challenges,
    track_writers: std::sync::OnceLock<()>,
    writer_terminals: Arc<Mutex<std::collections::HashSet<uuid::Uuid>>>,
    pub(crate) writer_instance: std::sync::OnceLock<uuid::Uuid>,
    pub(crate) displaced_terminals: Mutex<std::collections::HashSet<uuid::Uuid>>,
    /// See [`Session::by_session_key`].
    session_key: std::sync::OnceLock<String>,
    /// See [`Session::key_refused`].
    key_refused: AtomicBool,
}

impl Session {
    /// Whether a browser's session key logged this connection in, and not its
    /// passkey (ov-1899): nobody touched anything for it, so it enrolls no key.
    pub fn by_session_key(&self) -> bool {
        self.session_key.get().is_some()
    }

    /// Whether the session key it logged in with was refused as it came. It is
    /// then dropped before the daemon says hello (ov-2144): a browser that got
    /// a hello would take itself for signed in, and show the first call's
    /// failure instead of connecting again for its passkey.
    pub fn key_refused(&self) -> bool {
        self.key_refused.load(Ordering::SeqCst)
    }

    fn refuse_key(&self) {
        self.key_refused.store(true, Ordering::SeqCst);
        self.close_quietly();
    }

    /// Which one, as its line's `--session-key` names it.
    pub(crate) fn session_key(&self) -> Option<&str> {
        self.session_key.get().map(String::as_str)
    }

    /// This connection logged in with the session key `word` (ov-1899), which
    /// `authorized_keys` in `keys` must still hold, live, beside its passkey's
    /// line. One it doesn't is closed before it serves anything, and one it
    /// does is closed when the key expires: sshd checks `expiry-time` at login
    /// and never again.
    ///
    /// Marked first and the file read after, so a revoke on either side of the
    /// read is seen: it takes the line out, then closes what is marked.
    ///
    /// One unused for `SESSION_KEY_IDLE_SECS` is refused too (ov-2144), by the
    /// last use `client_last_used` keeps in `root`, and its line goes, so that
    /// sshd refuses it next time and the browser is asked for its passkey on
    /// that same connection. Only a login ends an idle key: until one comes,
    /// notices are still sealed to its phone (`enrollment::notice_keys`).
    ///
    /// A phone's kept key (ov-2167) neither expires nor goes idle: it ends only
    /// by its line going. Its uses are noted all the same, for Devices.
    pub(crate) fn logged_in_with(&self, word: &str, keys: &std::path::Path, root: &std::path::Path) {
        if let Some(live) = self.sessions.live.lock().unwrap().get_mut(&self.id) {
            live.session_key = Some(word.to_string());
        }
        let _ = self.session_key.set(word.to_string());
        let device = self.client_id.as_deref().unwrap_or("");
        let entries = farcooler_fence::read(keys, farcooler_fence::AUTHORIZED_KEYS).unwrap_or_else(|err| {
            tracing::warn!(device, error = %err, "couldn't read authorized_keys to check a session key; refusing it");
            Vec::new()
        });
        let Some(key) = farcooler_fence::live_session_key(&entries, device, word, now_secs()) else {
            tracing::warn!(device, "refused: a login with a session key that isn't on this runner, or has expired");
            self.refuse_key();
            return;
        };
        if key.idle(crate::client_last_used::key_used_secs(root, device, word), now_secs()) {
            tracing::warn!(device, key = %key.fingerprint, "refused: a login with a session key that went unused too long");
            self.refuse_key();
            let (keys, root, device) = (keys.to_path_buf(), root.to_path_buf(), device.to_string());
            tokio::task::spawn_blocking(move || crate::enrollment::remove_idle_key(&keys, &root, &device, &key.fingerprint));
            return;
        }
        let used = {
            let (root, device, word) = (root.to_path_buf(), device.to_string(), word.to_string());
            move || crate::client_last_used::note_key(&root, Some(&device), &word)
        };
        used();
        let (gate, quiet) = (self.gate.clone(), self.quiet.clone());
        tokio::spawn(async move {
            // The wall clock is read again each minute, since a runner that
            // slept has a timer that didn't count it. An open connection is a
            // use of the key: noted as it goes on, in case the daemon stops,
            // and as it ends.
            let mut noted = now_secs();
            loop {
                let now = now_secs();
                if key.expired(now) {
                    quiet.store(true, Ordering::SeqCst);
                    gate.close();
                    return;
                }
                let wait = std::time::Duration::from_secs((key.expires_at - now).clamp(1, 60) as u64);
                // Finishes only by the gate closing: the connection ended.
                if tokio::time::timeout(wait, gate.acquire()).await.is_ok() {
                    return used();
                }
                if now_secs() - noted >= NOTE_USE_SECS {
                    noted = now_secs();
                    used();
                }
            }
        });
    }

    fn close_quietly(&self) {
        self.quiet.store(true, Ordering::SeqCst);
        self.gate.close();
    }

    /// Revocation generation captured at authentication; stable across ordinary reconnects.
    pub(crate) fn workflow_auth_generation(&self) -> u64 { self.revocations_at_open }

    /// This connection's step-up challenges.
    pub fn challenges(&self) -> &crate::step_up::Challenges {
        &self.challenges
    }

    /// Whether this session was closed for an access change, so it says no
    /// farewell: the device is still welcome and reconnects at its new scope.
    pub fn closed_quietly(&self) -> bool {
        self.quiet.load(Ordering::SeqCst)
    }

    /// Resolves once this session has been closed, and never otherwise.
    pub async fn closed(&self) {
        // The error IS the signal: `acquire` on a zero-permit semaphore can
        // finish no other way.
        let _ = self.gate.acquire().await;
    }

    /// Wake lease viewers when this connection is revoked or goes away.
    pub(crate) fn track_terminal_writer(&self, id: uuid::Uuid) {
        self.writer_terminals.lock().unwrap().insert(id);
        self.track_writers.get_or_init(|| {
            let gate = self.gate.clone();
            let sessions = Arc::downgrade(&self.sessions);
            let terminals = self.writer_terminals.clone();
            tokio::spawn(async move {
                let _ = gate.acquire().await;
                if let Some(sessions) = sessions.upgrade() {
                    let ids = std::mem::take(&mut *terminals.lock().unwrap());
                    sessions.terminal_writers.prune_closed(ids).await;
                }
            });
        });
    }

    /// The device this session's line names, or `None` for a local caller.
    pub fn client_id(&self) -> Option<&str> {
        self.client_id.as_deref()
    }

    /// Whether this session has already been closed.
    ///
    /// Read synchronously, which is what lets a test assert the ORDER of a
    /// revocation rather than merely its effect.
    pub fn is_closed(&self) -> bool {
        self.gate.is_closed()
    }

    /// Whether this session's device has been revoked since the session
    /// opened, or is marked revoked now (ov-826). Never for a session that
    /// names no device.
    ///
    /// What a request the session was already running asks before it writes:
    /// a revoke closes the session only after its own write lands, so the
    /// closed gate alone can't stop an enroll that was waiting on the fence
    /// lock. The mark and the count are both set under that lock. The count
    /// is there for a device revoked and then enrolled again before the
    /// request gets its turn: `readmit` lifts the mark, never the count.
    pub fn revoked_since_open(&self) -> bool {
        let Some(id) = self.client_id.as_deref() else { return false };
        self.sessions.revoked.lock().unwrap().contains(id) || self.sessions.revocations_of(id) != self.revocations_at_open
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.gate.close();
        // A poisoned lock would mean a panic inside `close`, which does nothing
        // that can panic. Ignored rather than propagated so a connection ending
        // never becomes a second panic during unwind.
        if let Ok(mut live) = self.sessions.live.lock() {
            live.remove(&self.id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn closing_a_device_leaves_a_local_session_open() {
        // The over-broad close, at the smallest scale it can be shown: a local
        // caller carries no client id, and the connection asking for the
        // revocation is usually one of them. Matching `None` would close the
        // Mac app's own connection every time somebody revoked a phone.
        let sessions = Sessions::new();
        let local = sessions.open(None);
        let phone = sessions.open(Some("phone".into()));

        assert_eq!(sessions.close("phone"), 1);
        assert!(phone.is_closed());
        assert!(!local.is_closed(), "a connection naming no device was closed by a device's name");
    }

    #[tokio::test]
    async fn every_connection_a_device_holds_is_closed() {
        // Not one per device: a phone holds a control connection and can hold a
        // relayed session beside it, and revoking a device that keeps one of
        // them is a revocation that did not happen.
        let sessions = Sessions::new();
        let first = sessions.open(Some("phone".into()));
        let second = sessions.open(Some("phone".into()));
        let other = sessions.open(Some("laptop".into()));

        assert_eq!(sessions.close("phone"), 2);
        assert!(first.is_closed() && second.is_closed());
        assert!(!other.is_closed(), "another device's session was closed");
    }

    #[tokio::test]
    async fn a_session_that_ended_is_no_longer_there_to_close() {
        let sessions = Sessions::new();
        drop(sessions.open(Some("phone".into())));
        assert_eq!(sessions.close("phone"), 0, "a connection that ended was counted as closed");
    }

    #[tokio::test]
    async fn closed_resolves_for_a_waiter_that_arrives_late() {
        // The lost-wakeup edge, asserted rather than argued: a connection may
        // start awaiting this after the close has already happened, and it must
        // not park forever waiting for an event that is over.
        let sessions = Sessions::new();
        let phone = sessions.open(Some("phone".into()));
        sessions.close("phone");
        tokio::time::timeout(std::time::Duration::from_secs(1), phone.closed())
            .await
            .expect("a waiter that arrived after the close never woke");
    }

    #[tokio::test]
    async fn a_marked_device_opens_closed_until_it_is_readmitted() {
        // What a revoke records under the fence lock, and a written
        // enrollment lifts (ov-820 review S4).
        let sessions = Sessions::new();
        sessions.mark_revoked("phone");
        assert!(sessions.open(Some("phone".into())).is_closed(), "a revoked device's connection was served");
        assert!(!sessions.open(Some("laptop".into())).is_closed(), "another device was shut out");
        sessions.readmit("phone").unwrap();
        assert!(!sessions.open(Some("phone".into())).is_closed(), "a readmitted device stayed shut out");
    }

    #[tokio::test]
    async fn a_session_knows_its_device_was_revoked_after_it_opened() {
        // What an enroll in flight asks under the fence lock (ov-826): the
        // mark while it stands, and the count once a readmit has lifted it.
        let sessions = Sessions::new();
        let before = sessions.open(Some("phone".into()));
        let local = sessions.open(None);
        assert!(!before.revoked_since_open(), "a device nobody revoked reads as revoked");
        sessions.mark_revoked("phone");
        assert!(before.revoked_since_open(), "the mark went unseen");
        sessions.readmit("phone").unwrap();
        assert!(before.revoked_since_open(), "a readmit made an older session's revoke unhappen");
        assert!(!sessions.open(Some("phone".into())).revoked_since_open(), "a session opened after the readmit reads as revoked");
        assert!(!local.revoked_since_open(), "a local session was matched by a device's revoke");
    }

    #[test]
    fn a_caller_with_no_preamble_is_a_local_host_admin() {
        let peer = peer_from_preamble(None).expect("a local caller is never refused");
        assert_eq!(peer.scope, Scope::HostAdmin);
        assert!(peer.client_id.is_none(), "a local caller named a device");
    }

    #[test]
    fn a_preamble_carries_its_device_all_the_way_through() {
        let peer = peer_from_preamble(Some(&SessionPreamble {
            scope: "read".into(),
            client: Some("phone".into()),
            session_key: None,
        }))
        .expect("a well-formed preamble");
        assert_eq!(peer.scope, Scope::Read);
        assert_eq!(peer.client_id.as_deref(), Some("phone"));
    }

    #[test]
    fn a_scope_word_this_daemon_does_not_have_refuses_the_connection() {
        // A typo in a forced command must not become privilege escalation on
        // the quietest possible path.
        assert!(
            peer_from_preamble(Some(&SessionPreamble {
                scope: "admin".into(),
                client: Some("phone".into()),
                session_key: None,
            }))
            .is_none()
        );
    }
}
