//! Web sessions over WebRTC, as this daemon runs them (ov-1535).
//!
//! `farcooler_rtc` does the work: the relay link, the offer, the splice to
//! sshd. What this daemon adds is who may come in and where sshd is.
//!
//! **Who.** An offer names the device's key fingerprints. It is answered only
//! when one of them is on an `authorized_keys` line of ours (a non-empty
//! `client_id`), read fresh from the file every time, so a revoke reaches the
//! next offer and, through the door's re-check, a session already up. A
//! foreign line, one without a `client_id`, never admits anyone here, which is
//! the same rule `allowlist::from_entries` applies to the tunnel.
//!
//! **Where.** sshd on loopback, at `Service::ssh_port`, exactly where the
//! Tailcat tunnel delivers today. SSH runs inside unchanged: sshd still checks
//! the device's key, and the browser still checks the pinned host key.
//!
//! **As whom.** The daemon token in `push.json`, the one `farcooler join`
//! saves, read again before every dial. A runner with no pairing dials
//! nothing.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use farcooler_fence::Entry;
use farcooler_rtc::link::Pairing;
use farcooler_rtc::{Config, Door};

/// The enrolled device among `fingerprints`, by its `client_id`.
pub fn enrolled_in(entries: &[Entry], fingerprints: &[String]) -> Option<String> {
    entries
        .iter()
        .find(|e| !e.client_id.is_empty() && !e.fingerprint.is_empty() && fingerprints.iter().any(|f| f == &e.fingerprint))
        .map(|e| e.client_id.clone())
}

/// `authorized_keys`, read on the blocking pool for every question.
pub struct FenceEnrollment {
    pub authorized_keys: PathBuf,
}

#[async_trait::async_trait]
impl farcooler_rtc::Enrollment for FenceEnrollment {
    async fn enrolled(&self, fingerprints: &[String]) -> Option<String> {
        let path = self.authorized_keys.clone();
        let fingerprints = fingerprints.to_vec();
        let read = tokio::task::spawn_blocking(move || farcooler_fence::read(&path, farcooler_fence::AUTHORIZED_KEYS)).await;
        match read {
            Ok(Ok(entries)) => enrolled_in(&entries, &fingerprints),
            // A file that cannot be read is a file that cannot be checked: admit nobody.
            Ok(Err(error)) => {
                tracing::warn!(%error, "authorized_keys could not be read; refusing the web session");
                None
            }
            Err(_) => None,
        }
    }
}

/// Overrides which STUN and TURN hosts the relay may point web sessions at:
/// a comma-separated list of names or addresses. There is no wildcard; a `*`
/// is dropped (ov-1558).
pub const ICE_HOSTS_VAR: &str = "FARCOOLER_RTC_ICE_HOSTS";

/// The status the relay last refused this runner's token with, 0 while it
/// hasn't (ov-1582). `Host.web_link_refused` carries it to the apps.
static REFUSED: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);

pub fn refused() -> u32 {
    REFUSED.load(std::sync::atomic::Ordering::Relaxed).into()
}

/// The door this daemon runs, and its relay link.
pub struct WebDoor {
    door: Door,
    link: tokio::task::JoinHandle<()>,
}

impl WebDoor {
    /// The runner is stopping (ov-1674): refuse every new offer, end every
    /// live session, and wait for the link to send those ends and hang up.
    /// Called first thing when a stop begins, before anything that can be
    /// slow, so a web tab that reconnects by itself is told the runner is
    /// stopping instead of being served by it.
    pub async fn shut(self) {
        self.door.shut();
        if let Err(error) = self.link.await {
            tracing::warn!(%error, "the web session link did not join");
        }
    }
}

/// Start answering web sessions for this runner. Never fails: a runner with
/// no pairing simply dials nothing until it has one.
pub fn start(service: &crate::service::Service) -> WebDoor {
    let sshd = SocketAddr::from(([127, 0, 0, 1], service.ssh_port()));
    let enrollment = Arc::new(FenceEnrollment { authorized_keys: service.authorized_keys().to_path_buf() });
    let (out_tx, out_rx) = tokio::sync::mpsc::channel(256);
    let mut config = Config::new(sshd);
    // Cloudflare's STUN and TURN hosts unless the owner names others, for a
    // relay that hands out its own servers (comma-separated, each by name).
    if let Ok(hosts) = std::env::var(ICE_HOSTS_VAR) {
        if hosts.contains('*') {
            tracing::warn!("{ICE_HOSTS_VAR} names a wildcard; it is ignored, and only the hosts it names are used");
        }
        config.ice_hosts = farcooler_rtc::ice::Hosts::parse(&hosts);
        tracing::info!(hosts = ?config.ice_hosts, "web sessions use the ICE servers named in {ICE_HOSTS_VAR}");
    }
    let door = Door::new(config, enrollment, out_tx);
    let door_for_link = door.clone();
    let runtime = crate::paths::runtime_dir().ok();
    let pairing = move || {
        let p = crate::push::Pairing::load_in(runtime.as_deref()?)?;
        Some(Pairing { relay: p.relay, token: p.token })
    };
    let link = tokio::spawn(async move { farcooler_rtc::link::run(pairing, door_for_link, out_rx, &REFUSED).await });
    WebDoor { door, link }
}

#[cfg(test)]
mod tests {
    use super::FenceEnrollment;
    use std::path::PathBuf;
    use farcooler_fence::{Grant, Placement};
    use farcooler_protocol::v1::Scope;

    fn keygen(dir: &std::path::Path, name: &str) -> String {
        let path = dir.join(name);
        let ok = std::process::Command::new("ssh-keygen").args(["-q", "-t", "ed25519", "-N", "", "-C", name, "-f"]).arg(&path).status().unwrap().success();
        assert!(ok);
        std::fs::read_to_string(path.with_extension("pub")).unwrap()
    }

    fn fingerprint(public: &str) -> String {
        ssh_key::PublicKey::from_openssh(public.trim()).unwrap().fingerprint(ssh_key::HashAlg::Sha256).to_string()
    }

    /// Real lines, written by the fence writer and read back by the fence
    /// reader, so the fingerprints compared are the ones the daemon computes
    /// and the relay's `ssh-keygen -lf` form.
    #[tokio::test]
    async fn only_a_line_of_ours_admits_and_a_revoke_reaches_the_next_check() {
        let dir = tempfile::tempdir().unwrap();
        let ours = keygen(dir.path(), "ours");
        let foreign = keygen(dir.path(), "foreign");
        let line = farcooler_fence::render(ours.trim(), "Laptop", "dev-ours", Scope::Read, Grant::FarCooler, None).unwrap();
        let path = dir.path().join("authorized_keys");
        std::fs::write(&path, foreign.trim()).unwrap();
        farcooler_fence::write(&path, farcooler_fence::AUTHORIZED_KEYS, std::slice::from_ref(&line), &[], Placement::Last).unwrap();

        let ssh_keygen = std::process::Command::new("ssh-keygen").arg("-lf").arg(dir.path().join("ours.pub")).output().unwrap();
        let printed = String::from_utf8_lossy(&ssh_keygen.stdout).split_whitespace().nth(1).unwrap().to_string();
        assert_eq!(printed, fingerprint(&ours), "the fence and ssh-keygen disagree on the fingerprint's form");

        let e = FenceEnrollment { authorized_keys: path.clone() };
        use farcooler_rtc::Enrollment as _;
        assert_eq!(e.enrolled(std::slice::from_ref(&printed)).await.as_deref(), Some("dev-ours"));
        assert_eq!(e.enrolled(&[fingerprint(&foreign)]).await, None, "a foreign line admitted a web session");
        assert_eq!(e.enrolled(&["SHA256:nobody".into()]).await, None);

        farcooler_fence::write(&path, farcooler_fence::AUTHORIZED_KEYS, &[], &[], Placement::Last).unwrap();
        assert_eq!(e.enrolled(&[printed]).await, None, "a revoked line still admitted a web session");
    }

    #[tokio::test]
    async fn an_unreadable_file_admits_nobody() {
        let e = FenceEnrollment { authorized_keys: PathBuf::from("/nonexistent/authorized_keys") };
        use farcooler_rtc::Enrollment as _;
        assert_eq!(e.enrolled(&["SHA256:x".into()]).await, None);
    }
}
