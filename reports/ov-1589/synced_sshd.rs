//! ov-1589 research: does a runner's sshd admit browser B, which has only the
//! synced copy of the passkey browser A enrolled? Not part of CI: copy it to
//! crates/web/tests/, copy synced.mjs into services/web/ (so it finds
//! playwright-core), and from crates/web run
//!
//!   OV1589_STATE=<state.json> OV1589_HARNESS=<services/web/synced.mjs> CHROME_PATH=<chromium> \
//!     cargo test --test ov1589_synced_sshd -- --nocapture
//!
//! after `node synced.mjs make <state.json> app.canary.farcooler.com`. Put an
//! arm64 `node` first on PATH: the test spawns `node`, and an x86_64 one fails
//! there with "Bad CPU type in executable". The authorized_keys line
//! is made from profile A's SPKI, exactly as an enrollment writes it; every
//! signature comes from Chromium's WebAuthn stack in profile B.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Command;
use std::time::{Duration, Instant};

use base64ct::{Base64, Base64UrlUnpadded, Encoding as _};
use farcooler_web::passkey::{self, Assertion, Authenticate, PasskeySigner};
use farcooler_web::ssh::{self, SignError};
use russh::keys::{HashAlg, PublicKey};

struct Sshd { pid: i32, port: u16, host_key: String, log: PathBuf, dir: PathBuf }

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = Command::new("/bin/kill").arg(self.pid.to_string()).status();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn user() -> String {
    String::from_utf8(Command::new("/usr/bin/id").arg("-un").output().unwrap().stdout).unwrap().trim().to_string()
}

impl Sshd {
    fn start(line: &str) -> Sshd {
        let dir = std::env::temp_dir().join(format!("fc1589-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(Command::new("/usr/bin/ssh-keygen").args(["-q", "-t", "ed25519", "-N", "", "-C", "host", "-f"]).arg(dir.join("host")).status().unwrap().success());
        let host_line = std::fs::read_to_string(dir.join("host.pub")).unwrap();
        let host_key = PublicKey::from_openssh(host_line.trim()).unwrap().fingerprint(HashAlg::Sha256).to_string();
        let keys = dir.join("authorized_keys");
        std::fs::write(&keys, format!("restrict,command=\"echo passkey\" {line}\n")).unwrap();
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let (log, pid_file, config) = (dir.join("sshd.log"), dir.join("sshd.pid"), dir.join("sshd_config"));
        std::fs::write(&config, format!(
            "Port {port}\nListenAddress 127.0.0.1\nHostKey {}\nAuthorizedKeysFile {}\nPidFile {}\nStrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nLogLevel DEBUG1\n",
            dir.join("host").display(), keys.display(), pid_file.display())).unwrap();
        assert!(Command::new(Path::new("/usr/sbin/sshd")).arg("-f").arg(&config).arg("-E").arg(&log).status().unwrap().success());
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if let Some(pid) = std::fs::read_to_string(&pid_file).ok().and_then(|t| t.trim().parse::<i32>().ok()) {
                if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
                    return Sshd { pid, port, host_key, log, dir };
                }
            }
            assert!(Instant::now() < deadline, "sshd never listened");
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

/// Profile B, through the harness: one Chromium launch per touch.
struct ProfileB { state: String, harness: String }

impl Authenticate for ProfileB {
    fn assert(&mut self, challenge: Vec<u8>) -> Pin<Box<dyn Future<Output = Result<Assertion, SignError>> + Send>> {
        let out = Command::new("node").arg(&self.harness).arg("assert").arg(&self.state).arg(Base64UrlUnpadded::encode_string(&challenge)).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        eprintln!("profile B answered PRF: {}", v["prf"]);
        let field = |k: &str| Base64::decode_vec(v[k].as_str().unwrap()).unwrap();
        let assertion = Assertion { authenticator_data: field("authenticatorData"), client_data_json: field("clientDataJSON"), signature: field("signature") };
        let ad = &assertion.authenticator_data;
        eprintln!("profile B flags {:08b} counter {}", ad[32], u32::from_be_bytes(ad[33..37].try_into().unwrap()));
        Box::pin(async move { Ok(assertion) })
    }
}

#[tokio::test(flavor = "current_thread")]
async fn ov1589_profile_b_signs_in_with_the_line_profile_a_enrolled() {
    let state_file = std::env::var("OV1589_STATE").expect("OV1589_STATE");
    let state: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&state_file).unwrap()).unwrap();
    assert_eq!(state["rpId"].as_str(), Some(passkey::rp_id()), "make the passkey for this build's RP ID");
    let spki = Base64::decode_vec(state["spki"].as_str().unwrap()).unwrap();
    let line = passkey::public_line(&spki, "profile-a").unwrap();
    eprintln!("enrolled line (profile A): {line}");
    let sshd = Sshd::start(&line);
    let mut signer = PasskeySigner(ProfileB { state: state_file, harness: std::env::var("OV1589_HARNESS").unwrap() });
    let stream = tokio::net::TcpStream::connect(("127.0.0.1", sshd.port)).await.unwrap();
    let connected = ssh::connect(stream, &sshd.host_key, &user(), &line, &mut signer).await;
    std::thread::sleep(Duration::from_millis(500));
    let log = std::fs::read_to_string(&sshd.log).unwrap_or_default();
    for l in log.lines().filter(|l| l.contains("publickey")) {
        eprintln!("sshd: {l}");
    }
    assert!(connected.is_ok(), "sshd refused profile B: {:?}", connected.err());
    assert!(log.lines().any(|l| l.contains("Accepted publickey") && l.contains("ECDSA-SK")), "no ECDSA-SK accept in the log");
}
