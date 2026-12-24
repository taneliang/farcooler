//! Transport adapters over the wire framing in `farcooler-protocol`.
//!
//! Rule 1: the daemon accepts no unauthenticated connection, and binds no port
//! on any interface. There are two entry points and they share one codec: a
//! mode-0600 Unix socket (`listener.rs`), and a process launched by sshd
//! speaking the identical framing over stdio (`stdio.rs`). A browser's WebRTC
//! data channel (`crates/rtc`) carries it to this runner's own sshd on
//! loopback, which then launches that same stdio process, so nothing skips
//! sshd.
//!
//! Both sit on the same `codec.rs` and `connection.rs`, so the wire behavior
//! cannot drift between them.

pub mod client;
pub mod codec;
// The daemon's side: a socket, a process's stdio, and the connections they
// serve. `native` because a browser serves nothing (ov-768); the client above
// and `rt` are all a browser builds.
#[cfg(feature = "native")]
pub mod connection;
#[cfg(feature = "native")]
pub mod listener;
pub mod push;
pub mod rt;
#[cfg(feature = "native")]
pub mod stdio;

pub use client::{Answer, CallOptions, Client, ClientError, request};
pub use codec::{CodecError, FrameReader, FrameWriter};
#[cfg(feature = "native")]
pub use connection::{
    Connection, ConnectionError, HandshakeConfig, TOO_SLOW_DISCONNECT, refuse, serve_connection,
};
#[cfg(feature = "native")]
pub use listener::{SessionPreamble, UnixListenerServer};
pub use push::{PushReceiver, PushSender, Pushed, push_queue};
#[cfg(feature = "native")]
pub use stdio::{refuse_stdio, serve_stdio};

use farcooler_protocol::v1::{Request, Response, Scope};

/// Who is on the other end, for the whole life of one connection.
///
/// A connection is a principal, not a series of unrelated requests: sshd proved
/// who this is once, at authentication, and nothing later in the conversation
/// can add to it or take from it. So this is answered once by the handler that
/// was built for this connection rather than carried on each `Request`, where a
/// client could vary it between calls and the daemon would have to decide which
/// answer to believe.
///
/// Scope and identity travel together because they are one fact with two
/// halves, decided at one moment by one file on this runner. Keeping the scope
/// somewhere else — it used to be on the handshake config, with the dispatcher
/// holding its own copy — is how a session came to be advertised `read` and
/// permitted everything.
#[derive(Debug, Clone)]
pub struct Peer {
    /// Which enrolled device this is, as this runner's own `authorized_keys`
    /// says rather than as the connection claims.
    ///
    /// `None` is a caller that named no device — every local socket client, and
    /// every key enrolled before forced commands carried an id. It is not an
    /// unknown device: it is a caller that revocation by device id can never
    /// match, which is exactly right for the owning user's own Mac app.
    pub client_id: Option<String>,
    /// What this connection may do. The one copy: `ServerHello` advertises it
    /// and the dispatcher enforces it, both from here.
    pub scope: Scope,
}

/// Implemented by the daemon crate. Transport owns envelope mechanics
/// (framing, the Hello handshake, request_id correlation, rule-4
/// backpressure); this trait is the one seam where a `Request` reaches
/// business logic and comes back as a `Response`.
///
/// One implementer per connection, which is what makes `peer` and `closed`
/// meaningful: the handler is where a connection's identity lives, and where
/// something outside it can reach in and end it.
///
/// Declared with an explicit `impl Future<..> + Send` return (RPITIT) rather
/// than plain `async fn` so the future is guaranteed `Send`: connections are
/// dispatched from tasks spawned onto a multi-threaded runtime, and a
/// non-Send future would fail to spawn.
pub trait Handler: Send + Sync + 'static {
    fn handle(&self, req: Request) -> impl std::future::Future<Output = Response> + Send;

    /// Whose connection this is. Read once, before the handshake it answers.
    ///
    /// Not defaulted. A default would be a guess about identity and privilege
    /// made on behalf of whoever forgot to write one, and the two guesses
    /// available — nobody, or the owning user — are respectively useless and
    /// dangerous.
    fn peer(&self) -> Peer;

    /// Observe client metadata after a successful protocol handshake. The peer
    /// remains the authenticated identity of the connection.
    fn client_hello(&self, _hello: &farcooler_protocol::v1::ClientHello) {}

    /// Events to push to this connection, if the handler produces any.
    ///
    /// Defaulted to none so a handler that only answers requests — a test, a
    /// one-shot stdio session — needs no change. Returning a receiver opts a
    /// connection into the push stream instead of leaving it to poll.
    fn events(&self) -> Option<tokio::sync::broadcast::Receiver<farcooler_protocol::v1::Event>> {
        None
    }

    /// Whether this connection is told `event`, of those `events` hands it.
    ///
    /// Defaulted to every one. The daemon narrows a task notice to the people
    /// it concerns (ov-705): fleet news is everyone's, but a notice is the
    /// banner a Mac posts, and one about another member's work isn't yours.
    fn admits(&self, _event: &farcooler_protocol::v1::Event) -> bool {
        true
    }

    /// `event` as this connection is told it, of those it `admits`.
    ///
    /// Defaulted to as it is. The daemon reads a pane's activity as the
    /// connection's person does (ov-740): a member's look at a pane ends
    /// their `Done`, and the owner's, the owner's.
    fn shape(&self, event: farcooler_protocol::v1::Event) -> farcooler_protocol::v1::Event {
        event
    }

    /// `event` as this connection is told it, or `None` when it isn't: what
    /// the connection's loop awaits, beside its requests.
    ///
    /// `admits` then `shape`, in place. A handler whose answer to either can
    /// wait on something slow overrides this to ask off the executor
    /// (ov-2162): in place, one slow answer stops every connection the thread
    /// serves.
    fn told(
        &self,
        event: farcooler_protocol::v1::Event,
    ) -> impl std::future::Future<Output = Option<farcooler_protocol::v1::Event>> + Send {
        async move { self.admits(&event).then(|| self.shape(event)) }
    }

    /// Whether a running request for `method` is dropped once its caller has
    /// gone (ov-2162). Only for a read: what was started is otherwise finished
    /// whoever is listening, so nothing is left half done.
    fn ends_with_its_caller(&self, _method: &str) -> bool {
        false
    }

    /// Events addressed to THIS connection, if the handler produces any.
    ///
    /// The pair to `events` above, and deliberately not the same channel. A
    /// broadcast is the right shape for fleet news — every connection wants it,
    /// and a receiver that falls behind may drop and reconcile, which
    /// `next_event` does on purpose. Neither holds for a terminal attachment:
    /// the bytes belong to the one connection that asked for them, and dropping
    /// some is not a stale screen but an escape sequence cut in half, which a
    /// client cannot detect or recover from.
    ///
    /// So this is a queue that never drops on its own, and bounded in bytes: see
    /// `push`. It used to be an unbounded mpsc, on the theory that rule 4's
    /// watchdog was the ceiling — but the watchdog only counts what has already
    /// been handed to `Connection::send`, so a backlog waiting here was counted
    /// nowhere. `serve_connection` now takes from this queue only while its own
    /// writer is below `PUSH_HIGH_WATER`, which keeps a stalled client's backlog
    /// HERE, where the sender can see it and decide what to drop.
    ///
    /// Taken once, before the first request, so a handler hands out its receiver
    /// exactly once and a second `serve_connection` on the same handler gets
    /// none rather than half the bytes.
    ///
    /// Defaulted to none, so a handler with nothing to push — a test, a one-shot
    /// session — needs no change.
    fn pushes(&self) -> Option<push::PushReceiver> {
        None
    }

    /// Resolves when this connection must stop being served.
    ///
    /// The seam revocation needs and could not otherwise have: removing a
    /// device's key stops the NEXT authentication and does nothing at all to
    /// the session it is holding right now, so something above this crate has
    /// to be able to end a connection it does not own. Transport keeps owning
    /// the socket; this is the only thing it is told.
    ///
    /// Defaulted to never, because a handler that has nothing which could
    /// revoke it — a test, a one-shot session — should not have to say so.
    fn closed(&self) -> impl std::future::Future<Output = ()> + Send {
        std::future::pending()
    }

    /// The last frame to send when `closed` ends this connection, if any.
    ///
    /// The daemon says `device_released` here (ov-820): without it a device
    /// whose access was taken away sees only a dropped link, so this frame is
    /// the one way it learns why. Sent to this
    /// connection alone, once `closed` resolves, within `FAREWELL_DEADLINE`.
    /// Never sent on any other ending.
    ///
    /// Defaulted to none, as `closed` is to never.
    fn farewell(&self) -> Option<farcooler_protocol::v1::Event> {
        None
    }

    /// The farewell was written, or couldn't be within the deadline.
    ///
    /// Called once, after `farewell`, on a `closed` ending only, whether or
    /// not there was one.
    fn farewell_said(&self) {}
}
