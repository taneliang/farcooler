//! The local web bridge's tokens (ov-1471): single-use launch tokens, and the
//! session tokens a page trades them for.
//!
//! Only SHA-256 digests are kept, in a `0600` file beside the daemon's socket,
//! so a second `farcooler web` can mint a launch token for the bridge already
//! running. A launch token is good for ten minutes and once.
//!
//! **Every token dies with the bridge's run.** A bridge's origin is
//! `http://127.0.0.1:<port>`, and while no bridge holds that port any local
//! user can, and serve a page on that same origin that reads what the page
//! kept there. So nothing a page kept may still open anything once its run is
//! over: [`SessionStore::begin`] drops every token of an earlier run, and
//! [`SessionStore::end`] drops this run's. The file also names the running
//! bridge's port and a secret only this user can read, which is how a second
//! `farcooler web` tells its own bridge from a squatter on that port, and the
//! ports earlier runs served on, so no run serves on an origin a page was
//! ever kept on (see local_web.rs).

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const LAUNCH_FOR: Duration = Duration::from_secs(10 * 60);
/// A run's session lasts as long as the run, up to this.
pub const SESSION_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// How many earlier runs' ports are remembered, newest kept.
pub const PORTS_KEPT: usize = 4096;

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    #[serde(default)]
    launch: Vec<Entry>,
    #[serde(default)]
    sessions: Vec<Entry>,
    /// The bridge serving now, if one is.
    #[serde(default)]
    run: Option<Run>,
    /// Every port a run has served on, oldest first.
    #[serde(default)]
    ports: Vec<u16>,
}

/// The running bridge: its port, and the secret it proves itself with.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Run {
    pub port: u16,
    pub secret: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    digest: String,
    /// Seconds since the epoch.
    until: u64,
}

pub struct SessionStore {
    path: PathBuf,
    lock: Mutex<()>,
}

pub fn hex_digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// 256 bits from the kernel, as hex.
pub fn new_token() -> std::io::Result<String> {
    use std::io::Read;
    let mut bytes = [0u8; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

impl SessionStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path, lock: Mutex::new(()) }
    }

    fn read(&self) -> Kept {
        let mut kept: Kept = std::fs::read(&self.path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let now = now();
        kept.launch.retain(|e| e.until > now);
        kept.sessions.retain(|e| e.until > now);
        kept
    }

    fn write(&self, kept: &Kept) -> std::io::Result<()> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let temporary = self.path.with_extension("json.new");
        let _ = std::fs::remove_file(&temporary);
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temporary)?;
        file.write_all(&serde_json::to_vec(kept)?)?;
        file.sync_all()?;
        std::fs::rename(&temporary, &self.path)
    }

    fn change<T>(&self, change: impl FnOnce(&mut Kept) -> T) -> std::io::Result<T> {
        let _held = self.lock.lock().unwrap_or_else(|p| p.into_inner());
        let mut kept = self.read();
        let answer = change(&mut kept);
        self.write(&kept)?;
        Ok(answer)
    }

    /// Start a run on `port`: every earlier token is dropped, and `port` is
    /// remembered as served on. Answers the run's secret.
    pub fn begin(&self, port: u16) -> std::io::Result<String> {
        let secret = new_token()?;
        let run = Run { port, secret: secret.clone() };
        self.change(|kept| {
            let mut ports = std::mem::take(&mut kept.ports);
            ports.retain(|p| *p != port);
            ports.push(port);
            let over = ports.len().saturating_sub(PORTS_KEPT);
            ports.drain(..over);
            *kept = Kept { ports, run: Some(run), ..Kept::default() };
        })?;
        Ok(secret)
    }

    /// End the run whose secret is `secret`, and every token it gave. A run
    /// another bridge began since is left alone.
    pub fn end(&self, secret: &str) -> std::io::Result<()> {
        self.change(|kept| {
            if kept.run.as_ref().is_some_and(|r| r.secret == secret) {
                kept.run = None;
                kept.launch.clear();
                kept.sessions.clear();
            }
        })
    }

    /// The run the file names, which may have stopped without ending.
    pub fn running(&self) -> Option<Run> {
        let _held = self.lock.lock().unwrap_or_else(|p| p.into_inner());
        self.read().run
    }

    /// Whether an earlier run served on `port`.
    pub fn served_on(&self, port: u16) -> bool {
        let _held = self.lock.lock().unwrap_or_else(|p| p.into_inner());
        self.read().ports.contains(&port)
    }

    /// A launch token for the person who ran the command.
    pub fn mint_launch(&self) -> std::io::Result<String> {
        let token = new_token()?;
        let entry = Entry { digest: hex_digest(token.as_bytes()), until: now() + LAUNCH_FOR.as_secs() };
        self.change(|kept| kept.launch.push(entry))?;
        Ok(token)
    }

    /// Use up `token`: true once, for a token minted here and not expired.
    pub fn redeem_launch(&self, token: &str) -> bool {
        let digest = hex_digest(token.as_bytes());
        self.change(|kept| {
            let before = kept.launch.len();
            kept.launch.retain(|e| e.digest != digest);
            kept.launch.len() != before
        })
        .unwrap_or(false)
    }

    pub fn add_session(&self) -> std::io::Result<String> {
        let token = new_token()?;
        let entry = Entry { digest: hex_digest(token.as_bytes()), until: now() + SESSION_FOR.as_secs() };
        self.change(|kept| kept.sessions.push(entry))?;
        Ok(token)
    }

    pub fn session_ok(&self, token: &str) -> bool {
        let digest = hex_digest(token.as_bytes());
        let _held = self.lock.lock().unwrap_or_else(|p| p.into_inner());
        self.read().sessions.iter().any(|e| e.digest == digest)
    }
}
