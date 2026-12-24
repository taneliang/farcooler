//! When each enrolled device last opened a connection to this runner (ov-1911).
//!
//! The fence cannot say it (`authorized_keys` records no time) and sshd's own
//! log is not the daemon's to read, so the daemon notes it as the device's
//! connection is accepted: `client.list` then answers it beside each line, and
//! a person can tell a passkey that signs in from one that never does.
//!
//! One small JSON file in the runner's root, client id to milliseconds. Not
//! the store: a lost or unreadable file only means "never seen" again. One thing
//! is decided by it (ov-2144): a session key unused for
//! `fence::SESSION_KEY_IDLE_SECS` is refused. A lost note there counts from the
//! key's enrollment, so it can end a key early and never late. A device is written at most
//! once a minute, so a busy device costs one write a minute.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FILE: &str = "client-last-used.json";
const EVERY_MS: i64 = 60_000;

static NOTED: Mutex<Option<HashMap<PathBuf, HashMap<String, i64>>>> = Mutex::new(None);

fn read(root: &Path) -> HashMap<String, i64> {
    std::fs::read(root.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Milliseconds since the epoch, now.
pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// The name a session key's own use is noted under: its device's id and the
/// key's fingerprint (ov-1944). A client id has no `#`, so it can't be a device's.
pub fn key_name(client_id: &str, fingerprint: &str) -> String {
    format!("{client_id}#{}", fingerprint.strip_prefix("SHA256:").unwrap_or(fingerprint))
}

/// A live session key's login (ov-1944), noted under [`key_name`].
pub fn note_key(root: &Path, client_id: Option<&str>, word: &str) {
    if let Some(id) = client_id {
        note(root, &key_name(id, word), now());
    }
}

/// When the session key `word` was last in use, in seconds, or 0 for never.
pub fn key_used_secs(root: &Path, client_id: &str, word: &str) -> i64 {
    all(root).get(&key_name(client_id, word)).copied().unwrap_or(0) / 1000
}

/// `client_id` connected at `at`. Cheap when it was noted within the minute.
pub fn note(root: &Path, client_id: &str, at: i64) {
    let mut noted = NOTED.lock().unwrap();
    let all = noted.get_or_insert_with(HashMap::new).entry(root.to_path_buf()).or_insert_with(|| read(root));
    if all.get(client_id).is_some_and(|last| at - last < EVERY_MS) {
        return;
    }
    all.insert(client_id.to_string(), at);
    let Ok(bytes) = serde_json::to_vec(&*all) else { return };
    let tmp = root.join(format!("{FILE}.tmp"));
    if std::fs::write(&tmp, bytes).and_then(|()| std::fs::rename(&tmp, root.join(FILE))).is_err() {
        tracing::debug!("a device's last use couldn't be written; the list says never");
    }
}

/// Every noted device's last connection, by client id, in milliseconds.
pub fn all(root: &Path) -> HashMap<String, i64> {
    let noted = NOTED.lock().unwrap();
    noted.as_ref().and_then(|m| m.get(root)).cloned().unwrap_or_else(|| read(root))
}

#[cfg(test)]
mod tests {
    use super::{all, note, read};

    #[test]
    fn a_connection_is_noted_once_a_minute_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        note(dir.path(), "phone", 1_000_000);
        note(dir.path(), "phone", 1_030_000);
        assert_eq!(all(dir.path()).get("phone"), Some(&1_000_000), "within the minute, nothing is rewritten");
        note(dir.path(), "phone", 1_070_000);
        assert_eq!(read(dir.path()).get("phone"), Some(&1_070_000), "and it is on disk");
        assert_eq!(all(dir.path()).get("laptop"), None);
    }
}
