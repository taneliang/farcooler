//! A real sshd in front of nothing, for the tests of what only sshd checks:
//! a passkey's signature and a session key's, and a line's expiry.

// Each test binary uses a different subset of this.
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use russh::keys::{HashAlg, PublicKey};

/// A real sshd on a loopback port, admitting one key line, killed by pid.
pub struct Sshd {
    pid: i32,
    pub port: u16,
    pub host_key: String,
    log: PathBuf,
    dir: PathBuf,
}

impl Drop for Sshd {
    fn drop(&mut self) {
        // By pid, never by pattern: this machine runs other sshds.
        let _ = Command::new("/bin/kill").arg(self.pid.to_string()).status();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub fn user() -> String {
    let out = Command::new("/usr/bin/id").arg("-un").output().expect("id -un");
    String::from_utf8(out.stdout).unwrap().trim().to_string()
}

fn free_port() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}

impl Sshd {
    pub fn start(line: &str, name: &str) -> Sshd {
        let binary = Path::new("/usr/sbin/sshd");
        // Fails loudly rather than skipping: an "ok" from a machine where
        // nothing ran would read as a pass.
        assert!(binary.exists(), "no /usr/sbin/sshd here, so nothing was tested");
        // leak-exempt: crates/web is its own workspace without farcooler-core; Drop removes it.
        let dir = std::env::temp_dir().join(format!("fcw-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let status = Command::new("/usr/bin/ssh-keygen")
            .args(["-q", "-t", "ed25519", "-N", "", "-C", "host", "-f"])
            .arg(dir.join("host"))
            .status()
            .unwrap();
        assert!(status.success());
        let host_line = std::fs::read_to_string(dir.join("host.pub")).unwrap();
        let host_key = PublicKey::from_openssh(host_line.trim()).unwrap().fingerprint(HashAlg::Sha256).to_string();

        let keys = dir.join("authorized_keys");
        // `restrict` and a forced command, as every Key A line has.
        std::fs::write(&keys, format!("restrict,command=\"echo passkey\" {line}\n")).unwrap();
        let port = free_port();
        let (log, pid_file, config) = (dir.join("sshd.log"), dir.join("sshd.pid"), dir.join("sshd_config"));
        std::fs::write(
            &config,
            format!(
                "Port {port}\nListenAddress 127.0.0.1\nHostKey {host}\nAuthorizedKeysFile {keys}\nPidFile {pid}\n\
                 StrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nLogLevel DEBUG1\n",
                host = dir.join("host").display(),
                keys = keys.display(),
                pid = pid_file.display(),
            ),
        )
        .unwrap();
        let checked = Command::new(binary).arg("-t").arg("-f").arg(&config).output().unwrap();
        assert!(checked.status.success(), "sshd refused the config: {}", String::from_utf8_lossy(&checked.stderr));
        let started = Command::new(binary).arg("-f").arg(&config).arg("-E").arg(&log).status().unwrap();
        assert!(started.success(), "sshd did not start");

        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let pid = std::fs::read_to_string(&pid_file).ok().and_then(|t| t.trim().parse::<i32>().ok());
            if let Some(pid) = pid {
                if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
                    return Sshd { pid, port, host_key, log, dir };
                }
            }
            assert!(Instant::now() < deadline, "sshd never listened; see {}", log.display());
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// The log, once it says `want` (sshd writes it from a child process).
    pub async fn log_saying(&self, want: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let log = std::fs::read_to_string(&self.log).unwrap_or_default();
            if log.contains(want) || Instant::now() > deadline {
                return log;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    /// Its `authorized_keys`, which it reads at each login.
    pub fn keys(&self) -> PathBuf {
        self.dir.join("authorized_keys")
    }
}
