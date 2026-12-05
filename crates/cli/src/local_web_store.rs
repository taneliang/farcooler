//! The local web bridge's tokens (ov-1471): single-use launch tokens, and the
//! session tokens a page trades them for.
//!
//! Only SHA-256 digests are kept, in a `0600` file beside the daemon's socket,
//! so a second `farcooler web` can mint a launch token for the bridge already
//! running and a session outlives a restart of the bridge. A launch token is
//! good for ten minutes and once; a session for thirty days.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const LAUNCH_FOR: Duration = Duration::from_secs(10 * 60);
pub const SESSION_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    #[serde(default)]
    launch: Vec<Entry>,
    #[serde(default)]
    sessions: Vec<Entry>,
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
fn new_token() -> std::io::Result<String> {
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
