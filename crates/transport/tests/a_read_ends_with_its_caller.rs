//! A read nobody is waiting for any more is dropped (ov-2162), and nothing
//! else is: a request that changes something is finished whoever is listening.
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use farcooler_protocol::v1::{ClientHello, Request, Response, Scope, WireEnvelope, wire_envelope};
use farcooler_protocol::{PROTOCOL_VERSION, ids};
use farcooler_transport::{Client, Handler, HandshakeConfig, Peer, UnixListenerServer};
use tokio::sync::Notify;

/// Answers nothing until `go`, and counts what started, finished and was dropped.
#[derive(Default, Clone)]
struct Slow {
    started: Arc<AtomicUsize>,
    finished: Arc<AtomicUsize>,
    dropped: Arc<AtomicUsize>,
    go: Arc<Notify>,
}

struct Running(Slow, bool);
impl Drop for Running {
    fn drop(&mut self) {
        let ended = if self.1 { &self.0.finished } else { &self.0.dropped };
        ended.fetch_add(1, Ordering::SeqCst);
    }
}

impl Handler for Slow {
    fn peer(&self) -> Peer {
        Peer { client_id: None, scope: Scope::Control }
    }
    async fn handle(&self, _request: Request) -> Response {
        let mut running = Running(self.clone(), false);
        self.started.fetch_add(1, Ordering::SeqCst);
        self.go.notified().await;
        running.1 = true;
        Response { outcome: Some(farcooler_protocol::v1::response::Outcome::Result(Default::default())), ..Default::default() }
    }
    fn ends_with_its_caller(&self, method: &str) -> bool {
        method == "workflow.get"
    }
}

async fn until(what: &str, count: &AtomicUsize) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while count.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }).await.unwrap_or_else(|_| panic!("{what}"));
}

async fn serve(slow: Slow) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.sock");
    let server = UnixListenerServer::bind(&path).unwrap();
    tokio::spawn(async move {
        server.serve(move |_| Some((HandshakeConfig { daemon_version: "t".into() }, slow.clone()))).await
    });
    (dir, path)
}

async fn call_and_leave(method: &str) -> Slow {
    let slow = Slow::default();
    let (_dir, path) = serve(slow.clone()).await;
    let caller = tokio::spawn({
        let method = method.to_string();
        async move {
            let mut client = Client::connect(&path, "t", "0").await.unwrap();
            let _ = client.call(Request { method, ..Default::default() }).await;
        }
    });
    until("the request started", &slow.started).await;
    caller.abort();
    let _ = caller.await;
    slow
}

#[tokio::test]
async fn a_read_is_dropped_once_its_caller_has_gone() {
    let slow = call_and_leave("workflow.get").await;
    until("the read was dropped", &slow.dropped).await;
    assert_eq!(slow.finished.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_request_that_changes_something_is_finished_without_its_caller() {
    let slow = call_and_leave("task.create").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(slow.dropped.load(Ordering::SeqCst), 0);
    slow.go.notify_one();
    until("it finished", &slow.finished).await;
}

/// A client that only finished sending is still there, and still gets its answer.
#[tokio::test]
async fn a_caller_that_closed_its_write_half_still_gets_its_read() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let slow = Slow::default();
    let (_dir, path) = serve(slow.clone()).await;
    let mut stream = tokio::net::UnixStream::connect(&path).await.unwrap();
    let frame = |body| {
        use prost::Message;
        let bytes = WireEnvelope { protocol_version: PROTOCOL_VERSION, message_id: ids::new_id(), body: Some(body) }.encode_to_vec();
        [(bytes.len() as u32).to_be_bytes().to_vec(), bytes].concat()
    };
    stream.write_all(&frame(wire_envelope::Body::ClientHello(ClientHello {
        supported_protocol_versions: vec![PROTOCOL_VERSION], ..Default::default()
    }))).await.unwrap();
    stream.write_all(&frame(wire_envelope::Body::Request(Request {
        request_id: ids::new_id(), method: "workflow.get".into(), ..Default::default()
    }))).await.unwrap();
    stream.shutdown().await.unwrap();
    until("the request started", &slow.started).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(slow.dropped.load(Ordering::SeqCst), 0);
    slow.go.notify_one();
    let mut answered = Vec::new();
    tokio::time::timeout(Duration::from_secs(10), stream.read_to_end(&mut answered)).await.unwrap().unwrap();
    assert_eq!(slow.finished.load(Ordering::SeqCst), 1);
    // The hello's answer, and the request's after it.
    let first = u32::from_be_bytes(answered[..4].try_into().unwrap()) as usize + 4;
    assert!(answered.len() > first, "the read was answered");
}
