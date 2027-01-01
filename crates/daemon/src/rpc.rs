//! Method dispatch: the seam where a `Request` becomes domain work.
//!
//! The transport owns framing, the handshake, request correlation and
//! backpressure. This owns exactly three things and nothing else:
//!
//! 1. **Scope.** Every method declares the scope it needs, in one table, and
//!    the check happens before the payload is even read. A method that forgets
//!    to declare one does not exist.
//! 2. **Method to service call.** A thin mapping. Business rules live in
//!    `service`, so a second transport cannot acquire different behavior.
//! 3. **Errors to wire codes.** Through `DomainError::wire()`, which is
//!    exhaustively matched, so an unmapped variant fails the build rather than
//!    reaching a phone as a generic failure at the moment the user needs to
//!    know what actually went wrong.

mod engine_caller;
mod enroll;
mod watch;
mod error_response;
mod screen_revision;
mod runner_settings;
mod scope;
mod status_work;
mod task_create;
mod terminal_view;
mod wait_answer;
mod workflow_command;
mod dispatch_terminal;
mod dispatch_worktree;
mod dispatch_workspace;
mod dispatch_changes;

/// A family link's last arm: the request back, for `dispatch_families` to hand
/// to the next link. The `Err` is never seen: `unclaimed` being set is the answer.
fn unclaimed(req: Request, into: &mut Option<Request>) -> Result<result::Value> {
    *into = Some(req);
    Err(DomainError::NotFound)
}

use error_response::error_response;
use scope::{satisfies, scope_name};
#[cfg(test)]
use screen_revision::screen_revision;

use std::sync::Arc;

use farcooler_core::{DomainError, Result};
use farcooler_protocol::method::Method;
use farcooler_protocol::v1::{
    Empty, Error as WireError, Request, Response, Result as WireResult, Scope, request, response,
    result,
};
use farcooler_transport::{Handler, Peer};
use uuid::Uuid;

use crate::service::Service;
use crate::wire;

/// One connection's terminal stream, ended when nothing holds it any more.
///
/// A guard rather than a bare `JoinHandle`, so the abort cannot be forgotten by
/// one of the two things that must cause it: a second `terminal.attach`, which
/// replaces this, and the connection ending, which drops the last `Rpc` and the
/// factory that built them and takes this with it.
///
/// Dropping the push receiver already ends the stream — `Runtime::attach` stops
/// the moment a send fails — but only on the NEXT byte, and a pane sitting at a
/// shell prompt may not write one for hours. Until then the task waits in `read`
/// on the fanout, and a fanout with a watcher that will never leave keeps the
/// pane's `pipe-pane` alive for nobody. Two of those were once found still
/// running from sessions whose app had been relaunched; see `Runtime::stream`.
struct Attachment(tokio::task::JoinHandle<()>);

impl Drop for Attachment {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub struct Rpc {
    workflow: Option<crate::workflow_runtime::CommandHandle>,
    pub(crate) service: Arc<Service>,
    pub(crate) watcher: Arc<crate::watch::Watcher>,
    /// Where `terminal.attach` sends this connection's terminal bytes.
    ///
    /// Per connection, not per runner: an attachment is the answer to one
    /// session's request, and the broadcast every connection subscribes to is
    /// the wrong shape for it twice over — it would hand a pane's output to
    /// clients that never asked, and it drops frames from a slow reader, which
    /// for terminal bytes is an escape sequence cut in half. See
    /// `Handler::pushes`.
    push: farcooler_transport::PushSender,
    /// The attachment this connection is currently serving, so a second
    /// `terminal.attach` can end the first rather than interleave with it.
    attachment: Arc<std::sync::Mutex<Option<Attachment>>>,
    /// Who this request's connection belongs to: its scope, and which enrolled
    /// device it is.
    ///
    /// Both halves of one fact, from one place. The scope used to be copied
    /// from the connection into here and separately into the handshake, which
    /// is how a session could be TOLD it held `read` and then be permitted
    /// everything.
    peer: Peer,
    /// The connection's registration, which `client.enroll` asks under the
    /// fence lock whether its device was revoked meanwhile (ov-826).
    session: Arc<crate::sessions::Session>,
    daemon_version: String,
    /// Fired by `daemon.shutdown`; the process's own stop signal, from inside.
    stop: Arc<tokio::sync::Notify>,
    /// The local caller's pid, as the kernel says (`RpcFactory::with_caller_pid`).
    caller_pid: Option<i32>,
    /// The pane that pid runs in, once found (`RpcFactory::caller_pane`).
    caller_pane: Arc<std::sync::OnceLock<Uuid>>,
    /// The caller is an engine step's process (`RpcFactory::in_a_view`).
    pub(crate) in_a_view: bool,
    /// The step-up this request carried, once checked (ov-856); never `peer`'s scope (B2).
    stepped: std::sync::OnceLock<crate::step_up::Stepped>,
}

impl Rpc {
    /// Private, and it has to be: the attachment guard it takes is this
    /// module's own, and `RpcFactory` is the only thing that should be building
    /// one anyway — a handler constructed anywhere else is a connection
    /// revocation cannot find.
    fn new(
        service: Arc<Service>,
        watcher: Arc<crate::watch::Watcher>,
        peer: Peer,
        session: Arc<crate::sessions::Session>,
        stop: Arc<tokio::sync::Notify>,
        push: farcooler_transport::PushSender,
        attachment: Arc<std::sync::Mutex<Option<Attachment>>>,
    ) -> Self {
        Self {
            workflow: service.workflow_handle(),
            service,
            watcher,
            peer,
            session,
            daemon_version: farcooler_protocol::BUILD.to_string(),
            stop,
            push,
            attachment,
            caller_pid: None,
            caller_pane: Arc::default(),
            in_a_view: false,
            stepped: std::sync::OnceLock::new(),
        }
    }

    /// Which device made this call, for a log line that has to name one.
    ///
    /// A device id, never a key or a secret: it is the name this runner's own
    /// `authorized_keys` gave the entry, and it is already written in that file
    /// in plain text. `-` rather than an empty field for a local caller, so an
    /// audit line reads the same shape whoever made the call.
    fn who(&self) -> &str {
        self.peer.client_id.as_deref().unwrap_or("-")
    }

    /// Whose this call is (`caller_person`, ov-747): its device's person, or
    /// on the local socket its pane's, walked once for the connection.
    pub(crate) fn caller(&self) -> Result<crate::people::Person> {
        crate::caller_person::caller_person(&self.service, &self.peer, self.caller_pid, &self.caller_pane)
    }

    /// This connection's caller, admitted to a workspace as the workflow commands admit them.
    pub(crate) async fn admit(&self, ws: Uuid) -> Result<crate::workflow_runtime::Admission> { crate::workflow_runtime::Admission::capture(
        self.service.clone(), self.peer.clone(), self.session.clone(), self.caller_pid, self.caller_pane.clone(), ws).await.map(|admission| admission.held_to_a_step(self.in_a_view)) }
}

/// One `Rpc` per request, over one shared `Service`, for one connection.
///
/// In the library rather than beside the socket loop in `main.rs`, because it
/// is the only thing that knows a connection is a live session: it registers
/// one when it is built and holds it until the connection ends. A second copy
/// of that wiring — in a test harness, or in the stdio path — is a connection
/// that revocation cannot find, which fails silently and only for the device it
/// was supposed to contain.
///
/// The scope belongs to the connection; the service does not, and must not — a
/// second `Service` would mean a second SQLite handle and a second, divergent
/// view of the tmux inventory.
#[derive(Clone)]
pub struct RpcFactory {
    workflow: Option<crate::workflow_runtime::CommandHandle>,
    service: Arc<Service>,
    watcher: Arc<crate::watch::Watcher>,
    /// Shared with whatever is waiting to stop this process. See `daemon.shutdown`.
    stop: Arc<tokio::sync::Notify>,
    /// Who this connection is, for its whole life. Copied into every `Rpc` this
    /// builds, so the dispatcher's scope check and the handshake's advertised
    /// scope are the same value and not two that happen to agree.
    peer: Peer,
    /// This connection's registration, which ends when this does.
    ///
    /// An `Arc` because this struct is `Clone`: the session lasts until the last
    /// clone is gone, rather than until whichever clone happened to be dropped
    /// first.
    session: Arc<crate::sessions::Session>,
    /// This connection's own push channel, for `terminal.attach`.
    ///
    /// Built here rather than by the attach handler because `serve_connection`
    /// asks for the receiving half once, before the first request — a handler
    /// that only had one after somebody attached would have nothing to hand it.
    ///
    /// Bounded at `resync::TERMINAL_BACKLOG_BYTES`. See `resync::TerminalSink`
    /// for what happens at the bound.
    push: farcooler_transport::PushSender,
    /// The receiving half, until `Handler::pushes` takes it.
    ///
    /// A `std::sync::Mutex` and not a `tokio` one: it is locked once, held for
    /// the length of an `Option::take`, and `pushes` is not async. `Option`
    /// because a receiver can only be taken once — a second
    /// `serve_connection` on the same handler gets `None` and pushes nothing,
    /// rather than half of every attachment's bytes.
    pushes: Arc<std::sync::Mutex<Option<farcooler_transport::PushReceiver>>>,
    /// The attachment this connection is serving, so a second attach can end
    /// the first. Shared with every `Rpc` this builds, for the reason `session`
    /// is: the clones are one connection, not several.
    attachment: Arc<std::sync::Mutex<Option<Attachment>>>,
    /// The connecting process's pid, for a local caller (ov-494).
    caller_pid: Option<i32>,
    /// The pane `caller_pid` runs in, kept once a call that asks whose it is
    /// finds it (`caller_person`, ov-744, ov-747); a walk that finds none is
    /// made again. Shared by the clones, which are one connection; new with
    /// a new pid.
    caller_pane: Arc<std::sync::OnceLock<Uuid>>,
    /// Set once a caller naming a device is known for a person (ov-1288,
    /// `refuse_a_device_named_from_a_pane`); new with a new pid.
    device_vouched: Arc<std::sync::OnceLock<()>>,
    client_name: Arc<std::sync::OnceLock<String>>,
    /// The caller is an engine step's process, which gets no more than a step may ask (`step_caller`, ov-2140).
    in_a_view: bool,
    /// Requests run on threads of their own (`request_executor`). Off in this crate's own tests, whose stand-ins are
    /// kept per thread, unless one asks for it.
    on_threads: bool,
    /// The places its requests take there. Shared by the clones, which are one connection.
    turns: Arc<crate::request_executor::Turns>,
}

impl RpcFactory {
    /// Serve as the daemon does, in a test of this crate.
    #[cfg(test)]
    pub(crate) fn on_threads(mut self) -> Self {
        self.on_threads = true;
        self
    }

    /// Explicit fixture embedding only; ordinary daemon construction never calls this.
    pub fn with_workflow_fixture(mut self, handle: crate::workflow_runtime::CommandHandle) -> Self {
        self.workflow = Some(handle);
        self
    }
    /// This connection's process, as the kernel named it at accept: what
    /// `people::gate` reads to tell a rep's pane from the owner (ov-494).
    pub fn with_caller_pid(mut self, pid: Option<i32>) -> Self {
        self.caller_pid = pid;
        self.caller_pane = Arc::default();
        self.device_vouched = Arc::default();
        self.turns = Arc::default();
        self
    }

    /// The pane this connection's caller was found in, once found.
    #[cfg(test)]
    pub(crate) fn caller_pane_for_tests(&self) -> Option<Uuid> {
        self.caller_pane.get().copied()
    }

    /// A caller on the local socket, its pid as the kernel said it: one it
    /// wouldn't say is `caller_seat::UNKNOWN_PID`, never a person. `None`
    /// stays the in-process `--stdio` session's alone (ov-649).
    pub fn with_socket_caller(self, pid: Option<i32>) -> Self {
        // One the kernel wouldn't name could be anyone, so it gets the least.
        let in_a_view = pid.map_or(cfg!(target_os = "linux"), crate::step_caller::in_a_view);
        Self { in_a_view, ..self.with_caller_pid(Some(pid.unwrap_or(crate::caller_seat::UNKNOWN_PID))) }
    }

    /// This caller, held to be an engine step's process.
    #[cfg(test)]
    pub(crate) fn held_to_a_step(self) -> Self { Self { in_a_view: true, ..self } }

    /// Who this connection is.
    #[cfg(test)]
    pub(crate) fn peer(&self) -> &Peer {
        &self.peer
    }

    #[cfg(test)]
    pub(crate) fn session(&self) -> &Arc<crate::sessions::Session> {
        &self.session
    }

    /// A login with a browser's session key (ov-1899), as the preamble named it,
    /// or `None` for one that is refused: the caller drops the connection, with
    /// no hello (`Session::key_refused`). Without a key, any login.
    pub fn admit_session_key(self, word: Option<String>) -> Option<Self> {
        let login = self.with_session_key(word);
        (!login.session.key_refused()).then_some(login)
    }

    /// [`admit_session_key`](Self::admit_session_key), refused or not.
    pub(crate) fn with_session_key(self, word: Option<String>) -> Self {
        if let Some(word) = word {
            self.session.logged_in_with(&word, self.service.authorized_keys(), self.service.root_dir());
        }
        self
    }

    /// The handler for one accepted connection, registered as a live session.
    ///
    /// Registration happens HERE rather than at the call sites so it cannot be
    /// forgotten by one of them. A connection that was never registered is one
    /// `client.revoke` will report closing and quietly leave open.
    pub fn new(
        service: Arc<Service>,
        watcher: Arc<crate::watch::Watcher>,
        stop: Arc<tokio::sync::Notify>,
        peer: Peer,
    ) -> Self {
        let session = service.sessions().open(peer.client_id.clone());
        if let Some(id) = peer.client_id.as_deref() {
            crate::client_last_used::note(service.root_dir(), id, crate::client_last_used::now());
        }
        let (push, pushes) = farcooler_transport::push_queue(crate::resync::TERMINAL_BACKLOG_BYTES);
        Self {
            workflow: service.workflow_handle(),
            service,
            watcher,
            stop,
            peer,
            session,
            push,
            pushes: Arc::new(std::sync::Mutex::new(Some(pushes))),
            attachment: Arc::new(std::sync::Mutex::new(None)),
            in_a_view: false,
            caller_pid: None,
            caller_pane: Arc::default(),
            device_vouched: Arc::default(),
            client_name: Arc::default(),
            on_threads: !cfg!(test),
            turns: Arc::default(),
        }
    }

    /// `answer`, run by `request_executor`. Boxed here, in a frame of its own: an unoptimized build gives `handle` a
    /// stack slot for each future it moves, and with this one's in it a deep call overflowed a test's 2 MiB thread.
    fn in_steps(self, req: Request) -> std::pin::Pin<Box<dyn std::future::Future<Output = Response> + Send>> {
        let (method, turns, device) = (req.method.clone(), self.turns.clone(), self.peer.client_id.clone());
        let asked = self.clone();
        let work = Box::pin(async move { self.answer(req).await });
        Box::pin(async move {
            crate::request_executor::request(&turns, &method, device.as_deref(), move || asked.whose_share(), work).await
        })
    }

    /// The person this connection's requests are counted under (`request_executor`). It permits nothing.
    fn whose_share(&self) -> String {
        use crate::people::Person;
        match crate::caller_person::caller_person(&self.service, &self.peer, self.caller_pid, &self.caller_pane) {
            Ok(Person::Owner) => "owner".into(),
            Ok(Person::Member(handle)) => format!("@{handle}"),
            Ok(Person::Released) => "released".into(),
            Err(_) => "unread".into(),
        }
    }

    async fn answer(&self, req: Request) -> Response {
        let session = self.session.clone();
        let compose_log = (req.method == "terminal.compose").then(|| crate::compose_log::ComposeLog::begin(
            self.client_name.get().map(String::as_str), self.peer.client_id.as_deref()));
        let response = async {
            let _request = crate::request_watchdog::Request::begin(&req.method);
            let mut rpc = Rpc::new(self.service.clone(), self.watcher.clone(), crate::person_access::live_peer(&self.service.store, &self.peer), session.clone(), self.stop.clone(), self.push.clone(), self.attachment.clone());
            rpc.workflow = self.workflow.clone();
            rpc.caller_pid = self.caller_pid;
            rpc.in_a_view = self.in_a_view;
            rpc.caller_pane = self.caller_pane.clone();
            let vouched = self.device_vouched.clone();
            // The one request a closed connection could still serve.
            //
            // `serve_connection` returns the moment a session is closed and
            // dispatches nothing after that, so this only ever catches a
            // request that was ALREADY in flight when the close landed —
            // microseconds, and exactly the microseconds in which somebody is
            // revoking a device they no longer trust. Answering it would be a
            // call served by a device whose access had already been withdrawn.
            if session.is_closed() {
                return error_response(req.request_id, DomainError::AuthRequired);
            }
            // Before whom it says it is: a device it names, or a pane, is only its word.
            if let Err(err) = crate::step_caller::admit(self.in_a_view, &req.method, required_scope(&req.method) == Some(Scope::Read)) {
                return error_response(req.request_id, err);
            }
            if let Err(err) = crate::person_access::refuse_a_device_named_from_a_pane(&rpc.service, &rpc.peer, rpc.caller_pid, &req.method, &vouched).await {
                return error_response(req.request_id, err);
            }
            rpc.handle(req).await
        }.await;
        if let Some(log) = compose_log {
            log.answered(&response);
        }
        response
    }
}

impl Handler for RpcFactory {
    fn peer(&self) -> Peer {
        self.peer.clone()
    }

    fn client_hello(&self, hello: &farcooler_protocol::v1::ClientHello) {
        let _ = self.client_name.set(hello.client_name.chars().take(64).collect());
        if let Ok(instance) = Uuid::from_slice(&hello.writer_client_instance)
            && instance.get_version_num() == 4
        {
            let _ = self.session.writer_instance.set(instance);
        }
    }

    /// On a thread whenever it isn't waiting, so a store read, a commit or a process walk in one request holds up no
    /// other connection's (ov-2162).
    fn handle(&self, req: Request) -> impl std::future::Future<Output = Response> + Send {
        let this = self.clone();
        async move {
            if this.on_threads {
                this.in_steps(req).await
            } else {
                this.answer(req).await
            }
        }
    }

    /// `admits` and `shape` read the store, so they are asked where they may wait.
    fn told(&self, event: farcooler_protocol::v1::Event) -> impl std::future::Future<Output = Option<farcooler_protocol::v1::Event>> + Send {
        let this = self.clone();
        async move {
            let ask = move |this: &Self| this.admits(&event).then(|| this.shape(event));
            if this.on_threads {
                crate::request_executor::on_a_thread(async move { ask(&this) }).await
            } else {
                ask(&this)
            }
        }
    }

    /// The manager and the phone ask for the workflow again once an ask of theirs has timed out, so an answer to
    /// the first is work for nobody (ov-2162). It changes nothing: `workflow_command` gives it no other action.
    fn ends_with_its_caller(&self, method: &str) -> bool {
        matches!(method, "workflow.get" | "workspace.chats")
    }

    /// Every connection is subscribed to the push stream.
    ///
    /// No opt-in request: a client that connected wants to know when something
    /// changes, and making it ask would just be a round trip before the first
    /// event. Cost is zero on a quiet runner, because only changes are sent.
    fn events(&self) -> Option<tokio::sync::broadcast::Receiver<farcooler_protocol::v1::Event>> {
        Some(self.watcher.subscribe())
    }

    /// A task notice only to the people it concerns (ov-705,
    /// `notice_audience`): this connection's person as Needs You reads it
    /// (`caller_person`, walked once for the connection).
    /// And a board's read state only to the person whose it is (ov-740,
    /// `admits_reads`), by the same rule `workspace.mark_read` files it by.
    /// And nothing to a released device (ov-758, `admits_device`).
    fn admits(&self, event: &farcooler_protocol::v1::Event) -> bool {
        crate::notice_audience::admits_device(&self.service.store, &self.peer)
            && crate::notice_audience::admits_reads(event, || crate::caller_person::caller_person(&self.service, &self.peer, self.caller_pid, &self.caller_pane))
            && crate::notice_audience::admits_event(event, || crate::caller_person::caller_person(&self.service, &self.peer, self.caller_pid, &self.caller_pane))
    }

    /// A pane's row as this connection's person reads it (ov-740,
    /// `Watcher::shape_event`). Nobody is looked up for a pane nobody's look
    /// is written down for, which on a runner with no members is every pane.
    fn shape(&self, event: farcooler_protocol::v1::Event) -> farcooler_protocol::v1::Event {
        self.watcher.shape_event(event, || crate::caller_person::caller_person(&self.service, &self.peer, self.caller_pid, &self.caller_pane))
    }

    /// This connection's own channel, taken once. See the field.
    fn pushes(&self) -> Option<farcooler_transport::PushReceiver> {
        self.pushes.lock().ok().and_then(|mut held| held.take())
    }

    fn closed(&self) -> impl std::future::Future<Output = ()> + Send {
        let session = self.session.clone();
        async move { session.closed().await }
    }

    /// `device_released` (ov-820): see `sessions::farewell`.
    fn farewell(&self) -> Option<farcooler_protocol::v1::Event> {
        (!self.session.closed_quietly()).then(crate::sessions::farewell)
    }
}

/// `Host.agents_found` for this runner, now.
///
/// On a blocking thread: `programs::find` asks the login shell about a program
/// it hasn't found, which can take up to its five-second deadline, and a
/// missing agent is asked about again once a minute. Never on a runtime worker.
/// A lookup that panicked reports no agents rather than failing `host.get`,
/// whose other facts a client needs more.
async fn agents_found_now() -> Vec<String> {
    let stand_in = crate::service::stand_in_agent().is_some() || crate::service::test_stub_agents();
    tokio::task::spawn_blocking(move || wire::agents_found(stand_in, farcooler_core::programs::find))
        .await
        .unwrap_or_else(|e| {
            tracing::warn!(error = %e, "could not look for the agents on this runner");
            Vec::new()
        })
}

/// The scope a method requires, by its wire name, or `None` for a name this
/// build does not know, which `handle` refuses as a capability it lacks.
pub(crate) fn required_scope(method: &str) -> Option<Scope> {
    Method::parse(method).map(scope_of)
}

/// The scope each method requires.
///
/// Exhaustive by construction: a match on `Method` with no wildcard, so a
/// method added to the protocol's table does not compile here until it has a
/// scope. An unknown name never reaches this; `required_scope` refuses it
/// rather than defaulting it.
fn scope_of(method: Method) -> Scope {
    match method {
        Method::WorkspaceSetWorkflow | Method::WorkflowEnqueue | Method::WorkflowGet | Method::WorkflowApprove | Method::WorkflowResolveCancellation | Method::WorkflowCancel | Method::WorkflowResolve | Method::WorkflowRetry | Method::WorkflowHold | Method::WorkflowResumeTicket | Method::WorkflowSetRedMainFix | Method::WorkflowQueue | Method::WorkflowLeave | Method::WorkflowSettle | Method::WorkflowTrack | Method::WorkflowMove | Method::WorkflowStart | Method::WorkflowSendBack | Method::WorkflowSetModel | Method::WorkflowClose | Method::WorkflowLanded | Method::WorkflowReopen | Method::WorkflowPropose | Method::WorkflowDrafts | Method::WorkflowReview | Method::WorkflowWatch | Method::WorkflowPause | Method::WorkflowResume | Method::WorkflowAnswer => Scope::Control,
        // Themes are what a client paints with. Read, not Control: naming a
        // color changes nothing on the runner, and a phone connected in a
        // read-only capacity should still be able to render itself properly.
        Method::HostGet | Method::HostHealth | Method::DaemonVersion | Method::ThemeList => Scope::Read,
        // Stopping the daemon stops nothing a user is watching — terminals are
        // tmux's — but it is the one method that ends the process, so it sits
        // at the highest scope. A local caller already holds it; a remote one
        // gets it only where ssh has proved who they are.
        Method::DaemonShutdown => Scope::HostAdmin,
        Method::RepositoryList | Method::WorktreeList | Method::TerminalList | Method::BranchList => Scope::Read,
        Method::LayoutList => Scope::Read,
        // Discovery reveals paths, which live behind the same gate as every
        // other path in this protocol.
        Method::RepositoryRegister
        | Method::WorktreeCreate
        | Method::WorktreeHide
        | Method::WorktreeUnhide
        // Dragging a card is a preference about a list, the same weight as
        // hiding one. It writes no git data and reveals no path, so it sits
        // where hide and unhide sit rather than behind `host_admin`.
        | Method::WorktreeReorder
        // Writes the worktree's own large files and reveals no path.
        | Method::WorktreeHydrateLfs
        | Method::TerminalCreate
        | Method::TerminalResize
        | Method::TerminalStop
        | Method::TerminalDismissLost
        | Method::TerminalRestart
        | Method::TerminalSeen
        // Saying what is on your screen sits at the same scope as saying you
        // have read it, and for the same reason: both change what this runner
        // tells the owner. `read` is the scope handed to something that should
        // only see the SHAPE of the fleet, and a read-scoped client that could
        // assert attention could hold a terminal silent — which is a way of
        // withholding a notification, not a way of looking at one.
        | Method::TerminalWatching
        | Method::TerminalRemove
        // Reading a screen is `control`, not `read`.
        //
        // A screen is the most sensitive thing this protocol carries — it is
        // whatever the agent has on it, which routinely includes source, paths
        // and tokens — and `read` is the scope handed to something that should
        // only see the shape of the fleet.
        | Method::TerminalScreen
        // And a stream is that same screen, continuously, plus every byte
        // between one screen and the next. Anything looser than `terminal.screen`
        // would hand a read-scoped client strictly more than one call of it
        // already gives — so this sits here rather than reasoning from "watching
        // is not writing", which is not the axis this table splits on.
        | Method::TerminalAttach
        // Pasting a file writes bytes to a pane and a file to the runner.
        //
        // The bytes are the same privilege as `terminal.write`, and so is the
        // file: anything that can type into a shell can already create a file
        // of its choosing. That is why this accepts any type rather than only
        // images — the restriction protected nothing and cost the case people
        // actually want, which is dropping a PDF or a log on a pane.
        | Method::TerminalPasteFile
        | Method::TerminalWrite | Method::TerminalWriter => Scope::Control,
        // A pane's agent channel is exactly as sensitive as its screen — it is
        // the same conversation, just structured — so it sits at the same
        // scope rather than behind `host_admin`. Search returns
        // worktree-relative paths only, never a runner path, so it belongs here
        // too rather than beside the host-admin paths.
        Method::TerminalAgentSubscribe
        // Types into a TUI pane like `terminal.write`, but never Enter, and
        // only past the answer wake's gate (`Watcher::draft_into`).
        | Method::TerminalDraftPrompt
        // Only ends a held draft: it types nothing (ov-385).
        | Method::TerminalDraftWithdraw
        // Types into the orchestrator's TUI and presses Enter, past the same
        // gate (`Watcher::tell_into`, ov-214).
        | Method::TerminalTell | Method::TerminalCompose | Method::MessageSend
        // One Esc, or claude's ctrl+x ctrl+s, past the same gate (ov-368).
        | Method::TerminalInterrupt | Method::TerminalSendNow
        // Bring Here (ov-369): clears what a person typed in claude's box.
        | Method::TerminalBringDraft
        | Method::TerminalAgentAnswer
        | Method::WorktreeFileSearch | Method::AgentRows | Method::AgentRowsFollow | Method::AgentImage | Method::AgentFile => Scope::Control,
        // Review is `control`, and for exactly the reason the screen above is.
        //
        // A diff IS source. `read` is the scope handed to something that should
        // only see the shape of the fleet, and serving file content there would
        // quietly redefine what every already-enrolled read-only client is
        // allowed to see — a change of security posture made as a side effect of
        // adding a feature. `Scope` is runner-wide (there is no per-repository
        // authorization to reach for), so the honest answer is the scope that
        // can already read a terminal screen, which already shows source.
        Method::ChangesChangeSet
        | Method::ChangesCommitFiles
        | Method::ChangesFileDiff
        | Method::ChangesSetBase
        | Method::ChangesMarkRead
        | Method::PrRefresh | Method::PrReady | Method::PrThreadReply
        | Method::RepositoryLanding
        // The survey names files and reviewers, and spends the owner's gh;
        // writing a charter is a workspace write (ov-519).
        | Method::RepositorySurvey
        | Method::WorkspaceWriteCharter
        // A file is source, the same as a diff (ov-189).
        | Method::WorktreeListDir
        | Method::WorktreeReadFile
        // A rep's search of its own checkout: source, like a file (ov-555).
        | Method::WorktreeGrep => Scope::Control,
        // Metadata about work, not the work. Counts, +/-, PR state and the
        // needs-you badge let a read-scoped phone triage the fleet without being
        // able to read a line of the code.
        Method::ChangesInbox | Method::StackGet => Scope::Read,
        // The shape of the work, like `changes.inbox`: what is waiting on a
        // person and where. Below `control` the converter drops what an ask's
        // option names carry, which is the raw command or path
        // (`needs_you::redact_below_control`).
        Method::NeedsYouList => Scope::Read,
        // Counts, durations, and the keys and titles of tasks: what the board
        // reads below already show a read-scoped phone.
        Method::ReportGet => Scope::Read,
        // Counts, times and dollars about work, not the work (ov-194).
        Method::UsageReport | Method::UsageTask => Scope::Read,
        // The board reads. A task's title, intent and record are metadata about
        // work, not the work: no path, no diff, no terminal byte — the same
        // ground `changes.inbox` stands on, and a read-scoped phone has to be
        // able to see what the fleet is doing to be worth carrying.
        Method::TaskList | Method::TaskGet | Method::TaskGetByKey | Method::TaskSearch | Method::TaskNotes => Scope::Read,
        // The board writes, at the scope `worktree.create` and
        // `terminal.create` already sit at: a write that touches no git data
        // and reveals no path.
        //
        // Not `host_admin`, because an agent has to be able to move its own
        // card and file its own findings for any of this to be automatable —
        // and `host_admin` is the scope that decides who may log in. Not
        // `read`, because `read` is what a client gets when it should only see
        // the SHAPE of the fleet, and a client that could append notes could
        // write a decision the record then claims a person made.
        Method::TaskCreate
        | Method::TaskUpdate
        | Method::TaskSetStatus
        | Method::TaskReorder
        | Method::TaskNote
        | Method::TaskBlock
        | Method::TaskSetWait
        | Method::TaskSetLine
        | Method::TaskWorker => Scope::Control,
        // The plan layer (ov-268). Reading it is metadata about work, as the
        // board reads are; a ticket's worktree path is withheld below
        // `host_admin` (`rpc_plan::pb_line`). Its writes sit with the board
        // writes, for the same reason: an orchestrator has to be able to write
        // its own plan, and they touch no git data.
        Method::PlanGet | Method::PlanEvents | Method::BoardThemeList | Method::LandingList | Method::PlanSections | Method::PlanAgents => Scope::Read,
        Method::LineOrder
        | Method::BoardThemeCreate
        | Method::BoardThemeUpdate
        | Method::BoardThemeCards
        | Method::BoardThemeMove
        | Method::LineSet
        | Method::AgentRecord
        | Method::AgentWork
        | Method::AgentEnd | Method::AgentStop
        | Method::RulingAdd
        | Method::RulingSet
        | Method::RulingKeepAll
        | Method::LandingClose => Scope::Control,
        // Workspaces: the list is the shape of the fleet, like
        // `worktree.list`; paths in it are redacted below `host_admin` by the
        // converter, as everywhere.
        Method::WorkspaceList | Method::WorkspaceCheckInShow => Scope::Read,
        // The chat list (ov-2245): the words are those `terminal.list` sends.
        Method::WorkspaceChats => Scope::Read,
        // The charter's text: the team's rules, which every member reads
        // (ov-755). Whose to read is the gate's (`Ruling::Reads`).
        Method::WorkspaceCharter => Scope::Read,
        Method::WorkspaceSetCharter => Scope::Control, // its lead's, a Maintainer's (ov-757)
        // The writes sit with the board writes and `worktree.create`: they
        // touch no git data and reveal no path, and an orchestrator has to
        // be able to split its own workstream for any of this to be
        // automatable. `terminal.set_role` decides which terminal a wake-up
        // reaches, the same weight as saying you have read one. Starting an
        // orchestrator opens an agent pane, which is `terminal.create`'s
        // weight.
        Method::WorkspaceCreate
        | Method::WorkspaceRename
        | Method::WorkspaceSetPrefix
        | Method::WorkspaceSetSettings
        | Method::WorkspaceCheckInEnable
        | Method::WorkspaceCheckInDisable
        | Method::WorkspaceCheckInHolds
        | Method::WorkspaceCheckInResolveHold
        | Method::WorkspaceDelete
        | Method::WorkspaceStartOrchestrator
        | Method::TaskMove
        | Method::WorktreeAssign
        // Saying you have read a board sits with `terminal.seen` and for its
        // reason: it changes what this runner tells the owner, and the state
        // is shared by every device, so a read-scoped client that could write
        // it could silence Unread on the owner's others.
        | Method::WorkspaceMarkRead
        | Method::WorkspaceChatRead
        | Method::TerminalSetRole
        // A label, kept in the runner's store: the weight of `terminal.set_role`.
        | Method::TerminalRename => Scope::Control,
        // Tiling is `control`, not `host_admin`. It touches no files and stops
        // no process — the worst a wrong one does is show you the wrong pane —
        // and it has to be reachable by an agent for any of this to be
        // automatable.
        Method::LayoutSplit
        | Method::LayoutMove
        | Method::LayoutResize
        | Method::LayoutBreak
        | Method::LayoutRename
        | Method::LayoutViewport
        | Method::LayoutPreset
        | Method::LayoutCycle
        | Method::LayoutFocus
        | Method::LayoutZoom
        | Method::LayoutSwap
        | Method::LayoutGroupSelect => Scope::Control,
        Method::RepositoryRootList
        | Method::RepositoryRootAdd
        | Method::RepositoryRootRemove
        | Method::WorktreeRemove => Scope::HostAdmin,
        // Runner settings, reads included.
        //
        // These write a file in the user's home directory on a runner that may
        // not be the one asking, which is `host_admin` by the same rule paths
        // are. `adapter.list` is a READ and still belongs here: it reports
        // `program`, `args` and `env`, which is local paths and, for an agent
        // that needs one, an API key. `Scope::Read` is for the shape of the
        // fleet, not for its secrets.
        // Which devices may log in here.
        //
        // Reading is `read`: a list of enrolled devices is the shape of the
        // fleet, carries no path and no secret — a public key's fingerprint is
        // published by design — and a phone that can see the fleet should be
        // able to see who else can.
        //
        // Revoking is `host_admin`: it decides who may log in here at all.
        // Enrolling is `control` at the gate so the owner's phone can add a
        // browser (ov-828), and `enrollment::may_grant` holds a `control`
        // caller to no shell line, no scope above its own, and the owner's
        // devices alone, so no client widens its own access.
        Method::ClientList => Scope::Read,
        Method::ClientEnroll => Scope::Control,
        // A nonce and a key are a device's own business (ov-856): the calls
        // check who may do what themselves, and a step-up carries the rest.
        // So are a Mac's ask for its phone to approve and the phone's answer (ov-858).
        Method::ClientSetStepUpKey | Method::ClientApproveStepUp | Method::ApprovalAsk | Method::ApprovalList | Method::ApprovalGrant | Method::ApprovalStatus | Method::ApprovalDeny => Scope::Control,
        // A nonce grants nothing; each method that spends one holds its own
        // rank (`step_up::may_admin`). Read, so a Viewer's browser can sign
        // its own session key, which takes one (ov-1948).
        Method::AuthChallenge => Scope::Read,
        Method::ClientRevoke | Method::CeremonyAuthority => Scope::HostAdmin,
        // Who is on the runner, as the device list is; saying so is who may log
        // in's weight. A rep opens an agent pane: `host_admin`, or its member's
        // own device, checked in `rpc_people` (ov-494).
        Method::MemberList | Method::ClaudeSignIn | Method::ClaudeSignInFinish | Method::ClaudeSignInCancel | Method::ClaudeSignOut => Scope::Read, // sign-in: theirs alone (`may_sign_in`, ov-584)
        Method::MemberSet | Method::MemberRemove | Method::MemberSetRole | Method::MemberSetAccess | Method::ClientSetCap => Scope::HostAdmin, // a role, an access, a cap: the owner's alone (ov-757, ov-856)
        // A crash's signature from the owner's own phone (ov-797): a board
        // write in the runner's own words, at the board writes' scope. The
        // owner's alone (`people_rulings`).
        Method::CrashReport => Scope::Control,
        Method::MemberEvents => Scope::Read,
        // Whether members may run on the owner's own logins: the owner's
        // account to lend, so the runner's admins' say alone (ov-652).
        Method::MemberSetOwnLogin => Scope::HostAdmin,
        Method::RepStart | Method::MemberConnectors => Scope::Control, // a rep's connectors too (ov-586)
        Method::ClientEnrollSession | Method::ClientRevokeSession | Method::ClientKeepSession => Scope::Read, // its own device's; another's needs `control` (`enrollment::session_keys`)
        Method::SettingsSetBranchPrefix
        | Method::SettingsSetProjector
        | Method::ThemeUpsert
        | Method::ThemeDelete => Scope::HostAdmin,
    }
}

impl Handler for Rpc {
    /// One `Rpc` is built per request from its connection's peer, so this is
    /// that connection's answer. Nothing serves a connection with an `Rpc`
    /// directly — `RpcFactory` does — so this exists for the tests that dispatch
    /// against one without a socket in front of it.
    fn peer(&self) -> Peer {
        self.peer.clone()
    }

    async fn handle(&self, req: Request) -> Response {
        let request_id = req.request_id.clone();
        // A step-up is checked first; what runs is the request it covers (ov-856, S1).
        let req = match self.admitted(req).await {
            Ok(req) => req,
            Err(err) => return error_response(request_id, err),
        };
        let enrolling = crate::enrollment::Attempt::of(&req, &self.peer); // logged asked and answered (ov-828)
        let sets_workflow = req.method == "workspace.set_workflow";
        let outcome = match required_scope(&req.method) {
            // A method this daemon does not implement.
            //
            // `CapabilityUnsupported`, not `NotFound`: to a newer client asking
            // for a feature this build predates, "no such method" and "no such
            // worktree" were the same code, so it could neither dim the
            // control nor say anything a person could act on.
            None if farcooler_protocol::capability::RETIRED_METHODS.contains(&req.method.as_str()) => {
                Err(DomainError::retired(&req.method))
            }
            None => Err(DomainError::CapabilityUnsupported {
                needed: farcooler_protocol::capability::for_method(&req.method).unwrap_or("a newer Far Cooler"),
            }),
            Some(required) if !satisfies(self.peer.scope, required) && !crate::step_up::may_admin(&self.service.store, &self.peer, self.stepped.get(), &req.method).unwrap_or(false) => Err(DomainError::ScopeDenied { needed: scope_name(required) }),
            // The envelope's capability precondition, checked here beside scope
            // and before any domain logic — the same rule the target id and
            // expected version follow, and for the same reason.
            //
            // This is what catches a NEW FIELD on an existing payload. An older
            // daemon drops one as an unknown proto3 field and does the old
            // thing, so the client believes it asked for something it did not
            // get. Naming the capability turns that silence into a refusal.
            Some(_) => match self.unsupported(&req.required_capabilities) {
                Some(needed) => Err(DomainError::CapabilityUnsupported { needed }),
                // Only a workspace's lead types into its orchestrator (ov-494).
                None => match crate::people::gate_rep(&self.service, &self.peer, self.caller_pid, &req).and_then(|rep| {
                    let req = crate::people::stamp_member(&self.service.store, &self.peer, req)?;
                    crate::people::stamp_rep(&self.service.store, rep, req)
                }) {
                    Ok(req) => crate::claude_logins::launching(self.peer.clone(), self.caller_pid, Box::pin(self.dispatch(req))).await,
                    // A member's device stops here, before the engine could say who publishes (ov-1703).
                    Err(refused) if sets_workflow => Err(crate::workflow_runtime::not_a_publisher(refused)),
                    Err(refused) => Err(refused),
                },
            },
        };

        if let Some(attempt) = enrolling { attempt.answered(&outcome) }
        match outcome {
            Ok(value) => Response {
                request_id,
                outcome: Some(response::Outcome::Result(WireResult { value: Some(value) })),
            },
            Err(err) => error_response(request_id, err),
        }
    }
}

impl Rpc {
    /// The request to run, once its step-up (if any) is checked (`step_up::admit`).
    async fn admitted(&self, req: Request) -> Result<Request> {
        let (req, stepped) = crate::step_up::admit(&self.service, &self.peer, &self.session, req, crate::step_up_rpc::now_ms()).await?;
        if let Some(stepped) = stepped {
            let _ = self.stepped.set(stepped);
        }
        Ok(req)
    }

    /// The first capability this daemon does not have, if the request names one.
    ///
    /// Returns a `&'static str` from this build's own table rather than the
    /// caller's string, so nothing a client sends is ever echoed back into an
    /// error message.
    fn unsupported(&self, required: &[String]) -> Option<&'static str> {
        required.iter().find_map(|name| {
            farcooler_protocol::capability::ALL
                .iter()
                .find(|known| *known == name)
                .is_none()
                .then_some("a newer Far Cooler")
        })
    }

    /// The envelope's target, which every single-resource mutation needs.
    fn target(req: &Request) -> Result<Uuid> {
        req.target_resource_id
            .as_deref()
            .and_then(wire::parse_id)
            .ok_or(DomainError::NotFound)
    }

    async fn terminal_write_admission(
        &self, id: Uuid, generation: Option<u64>,
    ) -> Result<crate::terminal_writers::WriteGuard> {
        self.service.store.get_terminal(id)?;
        self.service.sessions().terminal_writers
            .write(id, &self.session, &self.push, generation, true).await
    }

    /// Who else is typing in `id` at this moment (ov-2235), by name: a
    /// person's message waits for them. The caller's own keys, from another
    /// device or a connection left behind, are waited out here, before the
    /// lease's lock, so they aren't held up; past `OWN_KEYS_WAIT` the
    /// message's own gate answers.
    async fn typist(&self, id: Uuid) -> Result<Option<String>> {
        use std::time::Duration;
        // As long as the gate counts keys as someone typing.
        const OWN_KEYS_WAIT: Duration = Duration::from_millis(crate::watch::answer_wake::QUIET_WATCHED_MS as u64 + 500);
        let svc = &self.service;
        svc.store.get_terminal(id)?;
        let until = tokio::time::Instant::now() + OWN_KEYS_WAIT;
        loop {
            if !self.watcher.typed_lately(id, crate::watch::now_millis()) {
                return Ok(None);
            }
            let Some(device) = svc.sessions().terminal_writers.held_elsewhere(id, &self.session).await? else { return Ok(None) };
            let person = crate::people::person_of_device(&svc.store, device.as_deref())?;
            if person != self.caller()? {
                return Ok(Some(match person {
                    crate::people::Person::Member(handle) => handle,
                    crate::people::Person::Owner => "The runner’s owner".into(),
                    crate::people::Person::Released => "Someone".into(),
                }));
            }
            if tokio::time::Instant::now() >= until {
                return Ok(None);
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    /// The family links, tried one after another (ov-2012). A link that awaited
    /// the next nested every link's poll inside the one before it, and an
    /// unoptimized build gives each poll one stack slot per temporary of every
    /// arm (dispatch_terminal's alone is about 390 KB on x86_64). Four deep, a
    /// `workflow.*` call overflowed a test's 2 MiB thread on Linux CI. In
    /// sequence, only one link's frame is ever on the stack.
    async fn dispatch_families(&self, req: Request) -> Result<result::Value> {
        let mut unclaimed = None;
        let answer = self.dispatch_terminal(req, &mut unclaimed).await;
        let Some(req) = unclaimed.take() else { return answer };
        let answer = self.dispatch_worktree(req, &mut unclaimed).await;
        let Some(req) = unclaimed.take() else { return answer };
        let answer = self.dispatch_workspace(req, &mut unclaimed).await;
        let Some(req) = unclaimed.take() else { return answer };
        self.dispatch_changes(req).await
    }

    async fn dispatch(&self, req: Request) -> Result<result::Value> {
        let svc = &self.service;
        let scope = self.peer.scope;

        match req.method.as_str() {
            // ---- reads ----
            "host.get" | "host.health" => {
                // Refresh before answering: a client asking about health wants
                // the answer now, not the one cached at connect time.
                svc.inventory.refresh().await;
                // Which key this caller came in with (ov-818): its own line's.
                let caller_key = match self.peer.client_id.as_deref() {
                    Some(id) => crate::enrollment::key_of(svc, id).await.unwrap_or_default(),
                    None => String::new(),
                };
                let mut host = wire::host(
                    &self.daemon_version,
                    svc.host_id,
                    &svc.inventory_snapshot(),
                    0,
                    crate::service::stand_in_agent(),
                    crate::push::Pairing::load_in(svc.root_dir()).is_some(),
                    svc.store.schema().ok(),
                    agents_found_now().await,
                    svc.read_only_folders(), scope,
                    svc.claude_key_exports_for(&self.peer),
                );
                host.caller_key_fingerprint = caller_key;
                host.web_link_refused = crate::web_door::refused();
                Ok(result::Value::Host(host))
            }

            // Stop, so a differently-built daemon can take over.
            //
            // The Mac app owns the local daemon's lifecycle: at launch it makes
            // sure the one answering this socket was built from the same source
            // as the app, and replaces it when it was not. Two components built
            // from different source behave like two different programs, and the
            // symptom is a bug you already fixed still happening.
            //
            // Scheduled rather than performed here, because this handler's
            // return value IS the reply: exiting before it is written would
            // leave every caller unable to tell "stopped" from "died". The
            // delay is the write, and nothing else depends on its length.
            //
            // Nothing is lost by stopping. Terminals are tmux windows, agent
            // shims reconnect on the next start (`resume_agent_listeners`), and
            // durable state is in SQLite, committed per call.
            "daemon.shutdown" => {
                let stop = self.stop.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    stop.notify_one();
                });
                Ok(result::Value::Empty(Empty {}))
            }

            "daemon.version" => Ok(result::Value::DaemonVersion(
                farcooler_protocol::v1::DaemonVersion {
                    daemon_version: self.daemon_version.clone(),
                    protocol_versions: vec![farcooler_protocol::PROTOCOL_VERSION],
                    // From the one table, exactly as `ServerHello` is, so the
                    // two cannot disagree about what this daemon can do.
                    capabilities: farcooler_protocol::capability::advertised(),
                },
            )),

            // What this runner defines in `[themes.<name>]`, read fresh.
            //
            // Read on each call rather than cached at startup, so editing the
            // file and reconnecting is enough to see the change — which is the
            // whole reason themes live in a hand-edited file. It is a few
            // hundred bytes of TOML parsed a handful of times per session, and
            // a file watcher on every runner would be a lot of machinery for
            // something that changes twice a year.
            "theme.list" => {
                let items = farcooler_core::config::load_themes()
                    .into_iter()
                    .map(|t| farcooler_protocol::v1::Theme {
                        name: t.name,
                        dark: t.dark,
                        background: t.background,
                        foreground: t.foreground,
                        cursor: t.cursor,
                        ansi: t.ansi.to_vec(),
                    })
                    .collect();
                Ok(result::Value::ThemeList(farcooler_protocol::v1::ThemeList { items }))
            }

            // MARK: - Runner settings
            //
            // Editing what `config.toml` holds, from a settings screen instead
            // of an ssh session and a text editor.
            //
            // Every write goes through `farcooler_core::config`, which is
            // format-preserving and atomic and refuses a malformed file — see
            // the module's own comment on why that matters for a file a
            // dotfiles repository tracks. Nothing here rewrites the whole
            // document, so a hand edit to another table survives a write here.
            //
            // `config_path()` rather than a path from the request: a client
            // naming the file it wanted written would be a client that could
            // name any file.
            "settings.set_branch_prefix" => {
                let Some(request::Payload::HostSettings(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let path =
                    farcooler_core::config::config_path().ok_or(DomainError::OperationFailed)?;
                farcooler_core::config::write_branch_prefix(&path, &p.branch_prefix)
                    .map_err(|e| Self::config_write_failed("the branch prefix", e))?;
                // Read back rather than echoing what was sent: the writer trims,
                // so what the file now says is not always what arrived.
                Ok(result::Value::Host(self.host_now(svc).await?))
            }

            "theme.upsert" => {
                let Some(request::Payload::Theme(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let theme = Self::theme_from_wire(&p)?;
                let path =
                    farcooler_core::config::config_path().ok_or(DomainError::OperationFailed)?;
                farcooler_core::config::write_theme(&path, &theme)
                    .map_err(|e| Self::config_write_failed("the theme", e))?;
                Ok(result::Value::ThemeList(Self::runner_themes()))
            }

            "theme.delete" => {
                // `TypedConfirmation` carries the NAME, not a confirmation of
                // intent: deleting a theme touches no files and is undone by
                // saving it again, so it needs no typed gate.
                let Some(request::Payload::TypedConfirmation(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                let path =
                    farcooler_core::config::config_path().ok_or(DomainError::OperationFailed)?;
                farcooler_core::config::delete_theme(&path, p.typed_confirmation.trim())
                    .map_err(|e| Self::config_write_failed("the theme", e))?;
                Ok(result::Value::ThemeList(Self::runner_themes()))
            }

            // MARK: - Device enrollment
            //
            // Every one of these reads or writes this runner's own
            // `~/.ssh/authorized_keys`, through `fence` and nothing else. The
            // rules live in `enrollment`, so a second transport cannot acquire
            // a different idea of what may be written into that file.
            "client.list" => Ok(result::Value::ClientList(crate::enrollment::list(svc).await?)),

            "client.enroll" => {
                let Some(request::Payload::ClientEnroll(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                self.client_enroll(svc, p).await
            }

            "ceremony.authority" => {
                let Some(request::Payload::CeremonyAuthority(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                // Never from a pane, as `client.revoke` (ov-1288). Any local process may write a preamble naming
                // a device this runner knows, as `host_admin`, and a keyless one is never asked to step up: an
                // agent could have the runner attest that device for an offer the agent wrote. That attestation
                // is half of a teammate reply, and the device's own signature over the reply is the other
                // (`farcooler_ceremony::signed::verify`), so it grants nothing alone; it's still the runner's
                // word, and only a person's device asks for it.
                crate::person_access::refuse_admin_from_pane(svc, self.caller_pid).await?;
                let device = self.peer.client_id.as_deref().ok_or(DomainError::AuthRequired)?;
                let fingerprint = crate::enrollment::key_of(svc, device).await.ok_or(DomainError::AuthRequired)?;
                let offer = farcooler_ceremony::decode_offer(&p.offer)
                    .map_err(|_| DomainError::InvalidArgument { what: "offer" })?;
                let key = crate::runner_key::RunnerKey::load_or_create_in(svc.root_dir())
                    .map_err(|_| DomainError::OperationFailed)?;
                let signature = key.ceremony_authority(&offer, &fingerprint)
                    .map_err(|_| DomainError::OperationFailed)?;
                Ok(result::Value::CeremonyAuthority(farcooler_protocol::v1::CeremonyAuthorityReply {
                    runner_key: key.public_line(), device: fingerprint, signature,
                }))
            }
            // Removes the line AND closes what the line let in — see
            // `enrollment::revoke` for exactly what that does and does not
            // contain.
            "client.revoke" => {
                let Some(request::Payload::ClientRevoke(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                // An admin request: never from a pane, as `member.remove` (S4, ov-1286). On the local socket an
                // agent is `host_admin`, and could otherwise revoke the owner's phone and every device it added.
                crate::person_access::refuse_admin_from_pane(svc, self.caller_pid).await?;
                tracing::info!(by = self.who(), client = %p.client_id, with_added = p.with_added, "revoking a device");
                Ok(result::Value::ClientList(crate::person_access::revoke_logged(svc, &self.peer, self.caller_pid, &p).await?))
            }

            // A browser's session keys (ov-1899): `enrollment::session_keys` has the rules.
            "client.enroll_session" => {
                let Some(request::Payload::ClientEnrollSession(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                self.client_enroll_session(svc, p).await
            }
            // A phone's, proven to be in its secure hardware (ov-2167): `enrollment::keep`.
            "client.keep_session" => {
                let Some(request::Payload::ClientKeepSession(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                self.client_keep_session(svc, p).await
            }
            "client.revoke_session" => {
                let Some(request::Payload::ClientRevokeSession(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                crate::person_access::refuse_admin_from_pane(svc, self.caller_pid).await?;
                Ok(result::Value::ClientList(crate::enrollment::revoke_session_key(svc, &self.peer, &self.session, &p).await?))
            }

            // ---- the board ----
            //
            // Thin for the reason the review arms above are, and one more:
            // every write here has to announce, and the announce lives at the
            // foot of the `task_ops` function rather than in this table, so a
            // route cannot be added with the call site left empty. See that
            // module's doc.
            //
            // There is no arm that edits a note, and there must not be one.
            // Current understanding is mutable and lives on the row —
            // `task.update` — while the record of how you got there is
            // append-only and lives in notes that can be superseded and never
            // edited. `task_notes` carries a `BEFORE UPDATE` trigger that
            // refuses unconditionally, so such an arm would fail on a caller's
            // data rather than at review.
            //
            // The arms live in `rpc_board`; every route is named here.
            "task.list" | "task.get" | "task.get_by_key" | "task.search" | "task.notes" | "task.update"
            | "task.set_status" | "task.reorder" | "task.block" | "task.set_wait" | "task.set_line"
            | "task.worker" | "workspace.mark_read" => crate::rpc_board::dispatch(svc, &self.watcher, &self.peer, (self.caller_pid, &self.caller_pane), req).await,
            "task.create" => task_create::dispatch(svc, &self.watcher, req).await,
            // A note is a board route; a person's answer on a workflow draft's card is also its approval (ov-971).
            // On a card its run waits with, it is the engine's action too (ov-2171), or it is refused.
            "task.note" => {
                if let Some(request::Payload::TaskNoteAppend(p)) = &req.payload
                    && let Some(note) = Box::pin(self.wait_answer(p)).await?
                {
                    return Ok(result::Value::TaskNote(note));
                }
                crate::workflow_drafts::note(self, crate::rpc_board::dispatch(svc, &self.watcher, &self.peer, (self.caller_pid, &self.caller_pane), req).await?).await
            }
            // The plan layer (ov-268); the arms live in `rpc_plan`.
            "plan.get" | "plan.sections" | "plan.agents" | "plan.events" | "landing.list" | "board_theme.list" | "board_theme.create" | "board_theme.update" | "board_theme.move"
            | "board_theme.cards" | "line.set" | "line.order" | "agent.record" | "agent.work" | "agent.end"
            | "ruling.add" | "ruling.set" | "ruling.keep_all" | "landing.close" => {
                crate::rpc_plan::dispatch(svc, &self.watcher, self.peer.scope, req).await
            }
            "agent.stop" => crate::rpc_agent_stop::dispatch(svc, &self.watcher, &self.peer, self.caller_pid, req).await, // ov-872: a pane by `terminal.stop`'s path and gate
            "message.send" => self.watcher.message_send_from(req, crate::people::person_of(&svc.store, &self.peer)?, crate::caller_seat::caller_seat(svc, self.caller_pid).await).await, // ov-455, ov-494, ov-620
            "member.list" | "member.set" | "member.remove" | "member.set_own_login" | "member.set_role" | "member.events" | "rep.start" | "member.connectors" | "claude.sign_in" | "claude.sign_in_finish" | "claude.sign_in_cancel" | "claude.sign_out" | "member.set_access" | "client.set_cap" => crate::rpc_people::dispatch(svc, &self.watcher, &self.peer, self.caller_pid, self.stepped.get(), req).await, // ov-494, ov-584
            // Step-up (ov-856): `step_up_rpc`.
            "auth.challenge" | "client.set_step_up_key" | "client.approve_step_up" | "approval.ask" | "approval.list" | "approval.grant" | "approval.status" | "approval.deny" => crate::step_up_rpc::dispatch(svc, &self.peer, self.caller_pid, &self.session, self.stepped.get(), req).await,
            "crash.report" => crate::crash_reports::handle(svc, &self.watcher, &self.peer, req), // ov-797, ov-2152
            "agent.rows" | "agent.rows_follow" | "settings.set_projector" => crate::rpc_rows::dispatch(svc, req).await, // ov-366, ov-372
            "agent.image" => crate::rpc_rows::image(svc, req).await, // ov-454
            "agent.file" => crate::rpc_rows::file(svc, req).await, // ov-1509

            "task.move" => {
                let Some(request::Payload::TaskMove(p)) = req.payload else {
                    return Err(DomainError::InvalidArgument { what: "payload" });
                };
                Ok(result::Value::TaskList(crate::workspace_ops::move_tasks(svc, &self.watcher, &p)?))
            }
            // The families' arms live beside this one, each handing back what it does
            // not own, so the last of them says what no arm did (ov-1995).
            _ => self.dispatch_families(req).await,
        }
    }

}

#[cfg(test)]
#[path = "rpc_scope_tests.rs"]
mod tests;

/// `terminal.create` for a task, through the daemon's own handler, with the
/// agent stubbed: a pane opened for a task starts on a message telling it to
/// work the task, so these can't run a real one (`service::test_agent`). The
/// socket harness in `tests/it/rpc_over_socket.rs` can't reach the stub, so the
/// refusals are tested there and the openings here.
#[cfg(test)]
#[path = "rpc_terminal_task_tests.rs"]
mod terminal_task_tests;

#[cfg(test)]
#[path = "rpc_revision_tests.rs"]
mod revision_tests;

#[cfg(test)]
#[path = "rpc_answer_tests.rs"]
mod answer_tests;

#[cfg(test)]
#[path = "rpc/idle_spawn_tests.rs"]
mod idle_spawn_tests;

#[cfg(test)]
#[path = "rpc/disk_tests.rs"]
mod disk_tests;

#[cfg(test)]
#[path = "rpc/key_routes_tests.rs"]
mod key_routes_tests;

#[cfg(test)]
#[path = "rpc/workflow_answer_tests.rs"]
mod workflow_answer_tests;

#[cfg(test)]
#[path = "rpc/step_revision_tests.rs"]
mod step_revision_tests;
