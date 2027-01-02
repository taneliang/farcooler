//! The runner's line for an ended session says who ended it (ov-2382): the
//! phone, the phone's silence, sshd, or the hold's end. One `closed` used to
//! be the first and the third.

use crate::common;

use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{Browser, Rig, go_quiet, quick, until};
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;

/// What the door logs, whichever thread its session runs on. This process's
/// other tests log here too, so each session below has a name of its own.
#[derive(Clone, Default)]
struct Log(Arc<Mutex<Vec<u8>>>);

impl Write for Log {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The `ended_by` of `session`'s line.
async fn ended_by(log: &Log, session: &str) -> String {
    let mut by = None;
    let named = format!("session={session} ");
    until(&format!("{session} ended"), Duration::from_secs(10), || {
        let text = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
        by = text
            .lines()
            .find(|l| l.contains("web session ended") && l.contains(&named))
            .and_then(|l| l.split("ended_by=\"").nth(1)?.split('"').next().map(str::to_string));
        by.is_some()
    })
    .await;
    by.unwrap()
}

/// An sshd that hangs up at the first byte it hears.
async fn hangs_up() -> std::net::SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut tcp, _)) = listener.accept().await {
            let _ = tcp.read(&mut [0; 16]).await;
        }
    });
    addr
}

#[test]
fn the_line_tells_the_phone_its_silence_sshd_and_the_hold_apart() {
    let log = Log::default();
    let writer = log.clone();
    let logs = tracing_subscriber::fmt().with_ansi(false).with_writer(move || writer.clone()).finish();
    // One thread, so the subscriber set for it hears every task.
    let _guard = tracing::subscriber::set_default(logs);
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(async {
        let open = Duration::from_secs(10);
        let echo = common::echo_server().await;

        // It said so, in its own word.
        let rig = Rig::new(echo, quick(Duration::from_secs(1)));
        let mut phone = Browser::new(vec![], false).await;
        phone.connect(&rig, "said-so", open).await.expect("the channel opens");
        rig.end("said-so").await;
        assert_eq!(ended_by(&log, "said-so").await, "phone");

        // It closed its end, as one whose relay session is long over does.
        let mut phone = Browser::new(vec![], false).await;
        phone.connect(&rig, "closed-it", open).await.expect("the channel opens");
        let _ = phone.echoes(1).await;
        phone.dc.close().await.unwrap();
        assert_eq!(ended_by(&log, "closed-it").await, "phone");

        // It went, and didn't come back in time.
        let mut phone = Browser::new(vec![], false).await;
        phone.connect(&rig, "held", open).await.expect("the channel opens");
        let _ = phone.echoes(1).await;
        go_quiet(&phone).await;
        assert_eq!(ended_by(&log, "held").await, "hold-over");

        // It went, and nothing is held.
        let none = Rig::new(echo, quick(Duration::ZERO));
        let mut phone = Browser::new(vec![], false).await;
        phone.connect(&none, "not-held", open).await.expect("the channel opens");
        let _ = phone.echoes(1).await;
        go_quiet(&phone).await;
        assert_eq!(ended_by(&log, "not-held").await, "phone-silent");

        // sshd did it.
        let rig = Rig::new(hangs_up().await, |_| {});
        let mut phone = Browser::new(vec![], false).await;
        phone.connect(&rig, "by-sshd", open).await.expect("the channel opens");
        phone.dc.send(bytes::BytesMut::from(&b"x"[..])).await.unwrap();
        assert_eq!(ended_by(&log, "by-sshd").await, "sshd");
    });
}
