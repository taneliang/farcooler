//! A browser reaches the runner's sshd through the data channel and logs in
//! for real, with the host key pinned (ov-1535, first acceptance item).
//!
//! A real loopback sshd, unprivileged, serving the user running the test with
//! a throwaway host key and a throwaway user key. The "browser" is a second
//! webrtc-rs peer (`common::Browser`); a real OpenSSH `ssh` client dials it
//! through a loopback port spliced to its data channel, so every byte of the
//! login crosses ICE, DTLS and SCTP to the door, and the door's splice to
//! sshd. `StrictHostKeyChecking yes` with a one-line known_hosts is the pin:
//! the second test swaps that line for another key and the login must fail.
//!
//! Like `crates/daemon/tests/it/a_real_sshd_forces_the_scope.rs`, a missing
//! `/usr/sbin/sshd` fails loudly rather than skipping; CI installs one.

use crate::common;

use std::net::SocketAddr;
use std::path::Path;
use std::time::{Duration, Instant};

use common::{Browser, Rig};

struct Sshd {
    pid: i32,
    port: u16,
    dir: tempfile::TempDir,
}

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = std::process::Command::new("kill").arg(self.pid.to_string()).status();
    }
}

impl Sshd {
    fn root(&self) -> &Path {
        self.dir.path()
    }
    fn addr(&self) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], self.port))
    }
}

fn keygen(path: &Path, comment: &str) {
    let ok = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-C", comment, "-f"])
        .arg(path)
        .status()
        .expect("run ssh-keygen")
        .success();
    assert!(ok, "ssh-keygen did not write {}", path.display());
}

async fn start_sshd() -> Sshd {
    let sshd = Path::new("/usr/sbin/sshd");
    assert!(sshd.exists(), "no /usr/sbin/sshd on this machine, so nothing here was tested");
    let dir = tempfile::Builder::new().prefix("rtc-sshd").tempdir().unwrap();
    let root = dir.path().to_path_buf();
    keygen(&root.join("host"), "host");
    keygen(&root.join("user"), "user");
    keygen(&root.join("other_host"), "other");
    std::fs::copy(root.join("user.pub"), root.join("authorized_keys")).unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let config = root.join("sshd_config");
    std::fs::write(
        &config,
        format!(
            "Port {port}\nListenAddress 127.0.0.1\nHostKey {r}/host\nAuthorizedKeysFile {r}/authorized_keys\n\
             PidFile {r}/sshd.pid\nStrictModes no\nUsePAM no\nPasswordAuthentication no\n\
             KbdInteractiveAuthentication no\nLogLevel VERBOSE\n",
            r = root.display()
        ),
    )
    .unwrap();
    let ok = std::process::Command::new(sshd).arg("-f").arg(&config).arg("-E").arg(root.join("sshd.log")).status().unwrap().success();
    assert!(ok, "sshd did not start");
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let pid = std::fs::read_to_string(root.join("sshd.pid")).ok().and_then(|t| t.trim().parse::<i32>().ok());
        if let Some(pid) = pid {
            if common::answers(SocketAddr::from(([127, 0, 0, 1], port))).await {
                return Sshd { pid, port, dir };
            }
        }
        assert!(Instant::now() < deadline, "sshd never listened; see {}", root.join("sshd.log").display());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// `ssh` through `port`, pinned to the key in `known_host_key`, running `echo`.
fn ssh(root: &Path, port: u16, known_host_key: &Path) -> std::process::Output {
    let key = std::fs::read_to_string(known_host_key).unwrap();
    let mut fields = key.split_whitespace();
    let line = format!("runner {} {}\n", fields.next().unwrap(), fields.next().unwrap());
    let known = root.join("known_hosts");
    std::fs::write(&known, line).unwrap();
    let user = std::env::var("USER").or_else(|_| std::env::var("LOGNAME")).expect("the user running the test");
    std::process::Command::new("ssh")
        .args(["-F", "/dev/null", "-T", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes", "-o", "HostKeyAlias=runner", "-o", "ConnectTimeout=20"])
        .arg("-o")
        .arg(format!("UserKnownHostsFile={}", known.display()))
        .arg("-i")
        .arg(root.join("user"))
        .arg("-p")
        .arg(port.to_string())
        .arg(format!("{user}@127.0.0.1"))
        .arg("echo logged-in-over-webrtc")
        .output()
        .expect("run ssh")
}

fn sshd_log(root: &Path) -> String {
    std::fs::read_to_string(root.join("sshd.log")).unwrap_or_default()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_browser_logs_in_to_a_real_sshd_with_the_pinned_host_key() {
    let sshd = start_sshd().await;
    let mut rig = Rig::new(sshd.addr(), |_| {});
    let mut browser = Browser::new(vec![], false).await;
    let opened = browser.connect(&rig, "login", Duration::from_secs(20)).await.expect("the data channel opens");
    let path = rig.path("login").await;
    assert_eq!(path.kind, "host", "two loopback peers meet on host candidates: {path:?}");

    let port = browser.tcp_port().await;
    let root = sshd.root().to_path_buf();
    let out = tokio::task::spawn_blocking(move || ssh(&root, port, &root.join("host.pub"))).await.unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success() && stdout.trim() == "logged-in-over-webrtc",
        "ssh through the channel did not log in: status {:?}\nstdout {stdout}\nstderr {}\nsshd log:\n{}",
        out.status,
        String::from_utf8_lossy(&out.stderr),
        sshd_log(sshd.root())
    );
    assert!(sshd_log(sshd.root()).contains("Accepted publickey"), "sshd did not record the key login");
    eprintln!("channel open in {} ms, path {path:?}", opened.as_millis());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_host_key_other_than_the_pinned_one_is_refused() {
    let sshd = start_sshd().await;
    let rig = Rig::new(sshd.addr(), |_| {});
    let mut browser = Browser::new(vec![], false).await;
    browser.connect(&rig, "pinned", Duration::from_secs(20)).await.expect("the data channel opens");
    let port = browser.tcp_port().await;
    let root = sshd.root().to_path_buf();
    let out = tokio::task::spawn_blocking(move || ssh(&root, port, &root.join("other_host.pub"))).await.unwrap();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(!out.status.success(), "ssh logged in against a host key it was not pinned to");
    assert!(stderr.contains("Host key verification failed"), "refused, but not by the pin: {stderr}");
}
