//! The runner's real end of a web session, for the browser walk that checks it
//! against the page's own client (services/web/test/browser/tabs-part.mjs
//! `--door`, ov-1898): `door <relay url> <sshd port>`, with the runner's token
//! on stdin. Every fingerprint is an enrolled device: the stub relay it dials
//! is the test's own.

use std::io::BufRead;
use std::sync::Arc;
use std::sync::atomic::AtomicU16;

use farcooler_rtc::link::{Pairing, run};
use farcooler_rtc::{Config, Door, Enrollment, Network};

struct Anyone;

#[async_trait::async_trait]
impl Enrollment for Anyone {
    async fn enrolled(&self, fingerprints: &[String]) -> Option<String> {
        fingerprints.first().cloned()
    }
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt().with_writer(std::io::stderr).init();
    let mut args = std::env::args().skip(1);
    let relay = args.next().expect("the relay's URL");
    let port: u16 = args.next().and_then(|p| p.parse().ok()).expect("sshd's port");
    let mut token = String::new();
    std::io::stdin().lock().read_line(&mut token).expect("the token on stdin");
    let (tx, rx) = tokio::sync::mpsc::channel(64);
    let mut config = Config::new(([127, 0, 0, 1], port).into());
    config.network = Network::Loopback;
    let door = Door::new(config, Arc::new(Anyone), tx);
    let pairing = Pairing { relay, token: token.trim().into() };
    run(|| Some(pairing.clone()), door, rx, &AtomicU16::new(0)).await;
}
