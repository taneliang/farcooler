//! The runner's protocol, through the client core every phone runs
//! (`farcooler_client::session::Session`, ov-768).
//!
//! This file used to be a protocol client of its own, laid out as
//! `crates/client/src/session.rs` lays one out: a control session on one
//! channel, and a second session per pane. Now it is that `Session`, built
//! for the browser (`farcooler-client`'s `web` feature) over the connection
//! `ssh::connect` authenticated with the passkey. What a phone reads, the page
//! reads in the same shapes: `needs_you_json` and `plan_json`.
//!
//! The layout is the session's: calls on the control channel, a pane's bytes
//! on a channel of their own, both running `~/.local/bin/<daemon> --stdio`.
//! A pane's bytes never queue behind a call's answer, and a call's answer
//! never waits behind a pane's backlog: SSH gives each channel its own window.
//!
//! What is left here is the page's: its shapes for a terminal list, a pane
//! that hands its bytes to callbacks, and the words a failure crosses as.

use std::cell::RefCell;
use std::collections::HashMap;
use std::future::Future;
use std::rc::Rc;
use std::sync::Arc;

use farcooler_client::session::{Session, SessionError};
use farcooler_client::ssh::SshError;
use farcooler_protocol::{capability, link_ending, link_opening};
use farcooler_protocol::v1::{ErrorCode, TerminalResize, TerminalWrite, event::Payload, request, terminal_writer_request::Action};
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use crate::error::WebError;
use crate::passkey::Assertion;
use crate::ssh::SignError;

/// Whether `assertion`'s authenticator data says the person was verified (a
/// face, fingerprint or PIN), which a session key needs (ov-1948).
fn verified(assertion: &Assertion) -> bool {
    const USER_VERIFIED: u8 = 0x04;
    assertion.authenticator_data.get(32).is_some_and(|flags| flags & USER_VERIFIED != 0)
}

/// The runner's name for a browser's assertion checked against its own line
/// (`farcooler_daemon::step_up::ALG_PASSKEY_LINE`).
pub const ALG_PASSKEY_LINE: &str = "webauthn-line-es256";
use crate::liveness::Link;
use crate::ssh::Connection;

/// The name this client gives in its hello, so a runner's log says which
/// client connected.
pub const CLIENT_NAME: &str = "farcooler-web";

/// Run a task on this thread.
pub(crate) fn spawn(task: impl Future<Output = ()> + 'static) {
    #[cfg(target_arch = "wasm32")]
    wasm_bindgen_futures::spawn_local(task);
    #[cfg(not(target_arch = "wasm32"))]
    {
        tokio::task::spawn_local(task);
    }
}

/// A session's failure, as the page's word.
///
/// Each is the nearest word the page already had, so its sentences are
/// unchanged: a link that ended is `closed` however it ended, and a refusal
/// keeps the runner's own code's name.
impl From<SessionError> for WebError {
    fn from(e: SessionError) -> Self {
        match e {
            SessionError::Ssh(SshError::Exec(why)) => WebError::Exec(why),
            SessionError::Ssh(other) => WebError::Handshake(other.to_string()),
            // `--stdio` never said hello: the daemon is not there to start.
            missing @ SessionError::DaemonMissing { .. } => WebError::Exec(missing.to_string()),
            // A call the runner is too old for, said as such, so the page can
            // tell its person to update the runner rather than "refused".
            SessionError::Refused { code, message, .. } if code == ErrorCode::CapabilityUnsupported as i32 => {
                WebError::Capability(message)
            }
            SessionError::Refused { code, what, .. } => WebError::Refused {
                code: ErrorCode::try_from(code)
                    .map(|c| c.as_str_name().trim_start_matches("ERROR_CODE_").to_ascii_lowercase().replace('_', "-"))
                    .unwrap_or_else(|_| "unspecified".into()),
                what,
            },
            SessionError::Disconnected(_) | SessionError::NotSent(_) => WebError::Closed,
            SessionError::TimedOut { .. } => WebError::TimedOut,
            other => WebError::Protocol(other.to_string()),
        }
    }
}

type WriterListener = Rc<dyn Fn(Option<Uuid>)>;

#[derive(Default)]
struct WriterAccess {
    supported: Option<bool>,
    watching: Option<bool>,
    listener: Option<WriterListener>,
    generations: HashMap<Uuid, u64>,
}

type EventListener = Rc<dyn Fn(&serde_json::Value)>;

/// The page's subscription to the runner's events (ov-1762).
#[derive(Default)]
struct Feed {
    listener: Option<EventListener>,
    /// No more events will come: the stream ended or the link was given up on.
    over: bool,
}

/// Hand `news` to whoever is subscribed, with nothing borrowed while it runs.
fn tell(feed: &RefCell<Feed>, news: &serde_json::Value) {
    let listener = feed.borrow().listener.clone();
    if let Some(listener) = listener {
        listener(news);
    }
}

/// What a subscriber is told when no more events will come. Not an `Event`:
/// the runner can't say it. The events themselves are `event_json`'s.
fn lost_news() -> serde_json::Value {
    serde_json::json!({ "kind": "lost" })
}

/// A connected runner: the client core's session over one SSH connection.
pub struct Runner {
    pub(crate) session: Rc<Session>,
    writer_access: Rc<RefCell<WriterAccess>>,
    feed: Rc<RefCell<Feed>>,
    /// What this connection has heard, when it is watched (`start_watched`).
    link: Option<Arc<Link>>,
    /// Dropped with the runner, which is what stops the watching task.
    _watching: Option<futures::channel::oneshot::Sender<()>>,
    _events: futures::channel::oneshot::Sender<()>,
}

impl Runner {
    /// Send `method`, signed by this browser's passkey, which the runner checks
    /// against the line this connection logged in with (ov-1490). `assert` is
    /// given the statement, whose SHA-256 is its WebAuthn challenge, and must
    /// verify the person, not only a touch.
    pub async fn passkey_approved<F, Fut>(
        &self,
        method: &str,
        args: &serde_json::Value,
        key_line: &str,
        host_key: &str,
        assert: F,
    ) -> Result<farcooler_protocol::v1::result::Value, WebError>
    where
        F: FnOnce(Vec<u8>) -> Fut,
        Fut: Future<Output = Result<Assertion, SignError>>,
    {
        let client_id = farcooler_ceremony::client_id(key_line).ok_or_else(|| WebError::Signer("this browser's passkey has no id".into()))?;
        let (token, statement) = self.session.step_up_begin(method, args, &client_id, host_key).await?;
        let assertion = assert(statement).await.map_err(|e| match e {
            SignError::Declined => WebError::PasskeyDeclined,
            SignError::Sign(why) => WebError::Signer(why),
            other => WebError::Signer(format!("{other:?}")),
        })?;
        Ok(self
            .session
            .step_up_finish_assertion(&token, ALG_PASSKEY_LINE, assertion.signature, assertion.authenticator_data, assertion.client_data_json)
            .await?)
    }

    /// Add the browser `offer` names to this runner, approved with this
    /// browser's passkey. The new browser reaches it through the relay.
    pub async fn approve_browser<F, Fut>(&self, offer: &farcooler_ceremony::Offer, key_line: &str, host_key: &str, assert: F) -> Result<(), WebError>
    where
        F: FnOnce(Vec<u8>) -> Fut,
        Fut: Future<Output = Result<Assertion, SignError>>,
    {
        let args = crate::approve::enroll_args(offer);
        match self.passkey_approved("client.enroll", &args, key_line, host_key, assert).await? {
            farcooler_protocol::v1::result::Value::ClientEnroll(_) => Ok(()),
            _ => Err(WebError::Protocol("the runner answered another call".into())),
        }
    }

    /// Enroll `line` as this browser's session key (ov-1899), signed by this
    /// browser's passkey with the person verified (ov-1948).
    ///
    /// `login` is the assertion that signed this connection in, if the
    /// passkey did (ov-1968). When it verified the person and named `line`
    /// (`ssh::login_name`, ov-2148), it is the signature, and the touch that
    /// signed in is the only one. When it didn't, or the runner refuses it
    /// (one from before ov-1968), `assert`
    /// asks the person again, over this request. `notify_key` goes with it
    /// to a runner that takes one (ov-1926).
    #[allow(clippy::too_many_arguments)]
    pub async fn enroll_session_key<F, Fut>(
        &self,
        line: &str,
        label: &str,
        replaces: &str,
        notify_key: &str,
        key_line: &str,
        host_key: &str,
        login: Option<Assertion>,
        assert: F,
    ) -> Result<farcooler_protocol::v1::BrowserSessionKey, WebError>
    where
        F: FnOnce(Vec<u8>) -> Fut,
        Fut: Future<Output = Result<Assertion, SignError>>,
    {
        self.session.may_enroll_session_key()?;
        if let Some(login) = login.filter(verified) {
            let signed = (login.authenticator_data, login.client_data_json, login.signature);
            // Refused, the ov-1948 prompt below still enrolls it.
            if let Ok(key) = self.session.enroll_session_key_by_login(line, label, replaces, notify_key, signed).await {
                return Ok(key);
            }
        }
        let args = Session::enroll_session_args(line, label, replaces, self.session.notice_key(notify_key));
        let answer = self.passkey_approved("client.enroll_session", &args, key_line, host_key, assert).await?;
        Ok(Session::enrolled_session_key(answer)?)
    }

    /// Take `device` off this runner, approved with this browser's passkey.
    pub async fn remove_device<F, Fut>(&self, device: &str, key_line: &str, host_key: &str, assert: F) -> Result<(), WebError>
    where
        F: FnOnce(Vec<u8>) -> Fut,
        Fut: Future<Output = Result<Assertion, SignError>>,
    {
        let args = serde_json::json!({ "clientId": device });
        self.passkey_approved("client.revoke", &args, key_line, host_key, assert).await?;
        Ok(())
    }

    /// Every device that may log in to this runner, as `client.list` answers.
    pub async fn clients(&self) -> Result<serde_json::Value, WebError> {
        Ok(self.session.enrolled_clients().await?)
    }

    /// Start the control session on an authenticated connection.
    pub async fn start(conn: Connection) -> Result<Runner, WebError> {
        let session = Rc::new(Session::over_ssh(conn, CLIENT_NAME, None).await?);
        Ok(Self::with_session(session, None, None))
    }

    /// Start the control session and watch the connection (ov-772).
    ///
    /// `link` is the one whose [`Link::tap`] wrapped the stream `conn` runs
    /// over, so it hears every byte. A quiet connection is probed, and one
    /// that stays quiet past `Liveness::TUNNEL`'s allowance is given up on:
    /// `on_lost` is called once, and every pane's `ended` runs with it. The
    /// watching stops when the runner is dropped, and then `on_lost` is not
    /// called.
    pub async fn start_watched(
        conn: Connection,
        link: Arc<Link>,
        writer_instance: Option<Uuid>,
        on_lost: impl FnOnce() + 'static,
    ) -> Result<Runner, WebError> {
        let session = Rc::new(Session::over_ssh(conn, CLIENT_NAME, writer_instance).await?);
        Ok(Self::watch(session, link, on_lost))
    }

    /// Start the control session on a local core through its loopback bridge
    /// (ov-1471), watched as `start_watched` watches a tunnel. Every channel
    /// `local` opens is tapped by `link`, as every SSH channel rides the one
    /// tapped stream.
    pub async fn start_local(
        local: crate::local::LocalLink,
        link: Arc<Link>,
        writer_instance: Option<Uuid>,
        on_lost: impl FnOnce() + 'static,
    ) -> Result<Runner, WebError> {
        let session = Rc::new(Session::over_exec(Box::new(local), CLIENT_NAME, writer_instance).await?);
        Ok(Self::watch(session, link, on_lost))
    }

    fn watch(session: Rc<Session>, link: Arc<Link>, on_lost: impl FnOnce() + 'static) -> Runner {
        let (stop, stopped) = futures::channel::oneshot::channel::<()>();
        let (watched, watching) = (session.clone(), link.clone());
        spawn(async move {
            let probe = {
                let session = watched.clone();
                move || {
                    let session = session.clone();
                    spawn(async move {
                        let _ = session.ping_within(farcooler_client::deadlines::PROBE).await;
                    });
                }
            };
            let run = std::pin::pin!(watching.run(probe, || watched.link_ended()));
            // Only the link's own verdict calls `on_lost`: a runner dropped
            // by the page (the sender going away) is not a loss.
            if let futures::future::Either::Left(_) = futures::future::select(run, stopped).await {
                // The runner is told why, if it can still be reached; over a
                // closed connection there is nothing to tell it with.
                if let Some(ended) = watching.ended()
                    && ended.cause != link_ending::SOCKET_CLOSE
                {
                    watched.say_ending(ended.cause, ended.idle_ms);
                }
                on_lost();
            }
        });
        Self::with_session(session, Some(link), Some(stop))
    }

    fn with_session(
        session: Rc<Session>,
        link: Option<Arc<Link>>,
        watching: Option<futures::channel::oneshot::Sender<()>>,
    ) -> Self {
        let writer_access = Rc::new(RefCell::new(WriterAccess::default()));
        let (stop, stopped) = futures::channel::oneshot::channel();
        let control = session.clone();
        let access = writer_access.clone();
        let feed = Rc::new(RefCell::new(Feed::default()));
        let news = feed.clone();
        let watched = link.clone();
        spawn(async move {
            let listen = async {
                while let Ok(event) = control.next_control_event().await {
                    if let Some(json) = farcooler_client::event_json::event_json(&event) {
                        tell(&news, &json);
                    }
                    let terminal = match event.payload {
                        Some(Payload::TerminalWriterChanged(changed)) => Uuid::from_slice(&changed.terminal_id).ok(),
                        // A runner predating Watch still tells a displaced writer.
                        Some(Payload::TerminalWriterLost(lost)) if access.borrow().watching != Some(true) =>
                            Uuid::from_slice(&lost.terminal_id).ok(),
                        Some(Payload::EventsMissed(_)) => None,
                        _ => continue,
                    };
                    let listener = access.borrow().listener.clone();
                    if let Some(listener) = listener {
                        listener(terminal);
                    }
                }
            };
            // A link given up on for silence never ends its reader, so the
            // verdict ends the listening too.
            let gone = async {
                match &watched {
                    Some(link) => link.lost().await,
                    None => std::future::pending().await,
                }
            };
            let (listen, gone) = (std::pin::pin!(listen), std::pin::pin!(gone));
            let over = futures::future::select(listen, gone);
            // A runner the page dropped (`stopped`) is not a loss.
            if let futures::future::Either::Right(_) = futures::future::select(stopped, over).await {
                news.borrow_mut().over = true;
                tell(&news, &lost_news());
            }
        });
        Self { session, writer_access, feed, link, _watching: watching, _events: stop }
    }

    /// Subscribe to what the runner says changed (ov-1762), or stop, with
    /// `None`. One subscriber: a second replaces the first.
    ///
    /// The listener gets every `Event` this connection receives from now on,
    /// as `event_json` writes it. The runner's own `events_missed` says some
    /// were dropped. `{"kind": "lost"}` says no more will come, and is said at
    /// once to a subscriber that arrives after the stream was lost. Events
    /// from before the call are not kept: subscribe, then read.
    pub fn subscribe(&self, listener: Option<EventListener>) {
        let over = {
            let mut feed = self.feed.borrow_mut();
            feed.listener = listener;
            feed.over
        };
        if over {
            tell(&self.feed, &lost_news());
        }
    }

    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))] // the bindings call it
    pub(crate) fn on_terminal_writer_change(&self, listener: Option<WriterListener>) {
        self.writer_access.borrow_mut().listener = listener;
    }

    /// Whether the connection answers, right now: the foreground probe
    /// (`Session::ping_within`, ov-613), on the page's own allowance. Called when the
    /// tab comes back and when the browser says it is online.
    ///
    /// A closed connection ends the link at once. Silence ends it only after
    /// [`WEB_PROBE`] and one more try of the same length (ov-1513): a busy
    /// runner or a slow tunnel is not a dead link, and a page that decides
    /// wrongly costs a passkey touch. And a link that delivered anything at all
    /// while the two tries waited is not silent, whatever their answers did.
    /// The quiet-link rule holds off while this decides (`Link::checking`).
    ///
    /// [`WEB_PROBE`]: farcooler_client::deadlines::WEB_PROBE
    pub async fn check(&self) -> bool {
        if self.lost() {
            return false;
        }
        let _checking = self.link.as_ref().map(|link| link.checking());
        let heard = || self.link.as_ref().map_or(0, |link| link.heard_count());
        let heard_before = heard();
        for _ in 0..2 {
            if self.lost() {
                return false;
            }
            if self.session.link_ended() {
                return self.give_up(link_ending::SOCKET_CLOSE);
            }
            match self.session.ping_within(farcooler_client::deadlines::WEB_PROBE).await {
                Ok(()) => return true,
                Err(SessionError::TimedOut { .. }) => {}
                Err(e) if e.is_disconnect() => return self.give_up(link_ending::SOCKET_CLOSE),
                // A refusal is an answer.
                Err(_) => return true,
            }
        }
        if heard() != heard_before {
            return true;
        }
        self.give_up(link_ending::PROBE_TIMEOUT)
    }

    fn give_up(&self, cause: &'static str) -> bool {
        if let Some(link) = &self.link {
            link.lose(cause);
        }
        false
    }

    /// Why this connection was given up on, once it has been.
    pub fn ended(&self) -> Option<crate::liveness::Ended> {
        self.link.as_ref().and_then(|l| l.ended())
    }

    /// Tell the runner the person is signing out, so its log says so, and
    /// answer with how long this link had been quiet (ov-1513).
    pub fn signing_out(&self) -> u64 {
        self.ending(link_ending::SIGN_OUT)
    }

    /// Tell the runner why the page is letting this link go (a
    /// `link_ending` word: `page-leave`, `replaced`, `sign-out`), and answer
    /// with how long the link had been quiet (ov-1623). A word this build
    /// doesn't know tells the runner nothing.
    pub fn ending(&self, cause: &str) -> u64 {
        let idle_ms = self.link.as_ref().map_or(0, |l| l.idle_ms());
        if let Some(cause) = link_ending::known(cause) {
            self.session.say_ending(cause, idle_ms);
        }
        idle_ms
    }

    /// Tell the runner why the page opened this link and how the page's last
    /// one ended (ov-1623): `why` a `link_opening` word, `after` a
    /// `link_ending` word or empty. Words this build doesn't know are not sent.
    pub fn opening(&self, why: &str, after: &str) {
        let Some(why) = link_opening::known(why) else { return };
        self.session.say_opening(why, link_ending::known(after).unwrap_or(""));
    }

    /// Hold the quiet-link rule off while the page restarts ICE under this
    /// connection, or let it go again (`Link::hold`, ov-1653).
    pub fn hold(&self, on: bool) {
        if let Some(link) = &self.link {
            link.hold(on);
        }
    }

    /// Look at the quiet-link rule now (`Link::look`).
    pub fn look(&self) {
        if let Some(link) = &self.link {
            link.look();
        }
    }

    /// Whether the watch has given up on this connection.
    pub fn lost(&self) -> bool {
        self.link.as_ref().is_some_and(|l| l.is_lost())
    }

    /// Shared authenticated workflow routes, with the native Session contract.
    pub async fn workflow_call(&self, method: &str, args: serde_json::Value) -> Result<serde_json::Value, WebError> {
        Ok(self.session.workflow_call(method, args).await?)
    }

    pub fn capabilities(&self) -> &[String] {
        self.session.capabilities()
    }

    pub fn terminal_writer_supported(&self) -> bool {
        matches!(self.session.granted_scope(), "control" | "host_admin")
    }

    pub async fn terminal_writer(&self, terminal: Uuid, action: Action) -> Result<serde_json::Value, WebError> {
        if self.writer_access.borrow().supported == Some(false) {
            return Ok(serde_json::Value::Null);
        }
        let probe_watch = action == Action::Watch && self.writer_access.borrow().watching != Some(false);
        let action = if action == Action::Watch && !probe_watch { Action::Claim } else { action };
        let generation = if action == Action::Release {
            self.writer_access.borrow().generations.get(&terminal).copied()
        } else {
            None
        };
        let mut response = self.session.terminal_writer(terminal, action, generation).await;
        if probe_watch {
            match &response {
                Ok(_) => self.writer_access.borrow_mut().watching = Some(true),
                Err(SessionError::Refused { code, what, .. })
                    if *code == ErrorCode::InvalidArgument as i32 && what == "action" =>
                {
                    self.writer_access.borrow_mut().watching = Some(false);
                    response = self.session.terminal_writer(terminal, Action::Claim, None).await;
                }
                _ => {}
            }
        }
        let state = match response {
            Ok(state) => state,
            Err(SessionError::Refused { code, .. }) if code == ErrorCode::CapabilityUnsupported as i32 => {
                self.writer_access.borrow_mut().supported = Some(false);
                return Ok(serde_json::Value::Null);
            }
            Err(e) => return Err(e.into()),
        };
        let mut access = self.writer_access.borrow_mut();
        access.supported = Some(true);
        if let Some(generation) = state.generation {
            access.generations.insert(terminal, generation);
        } else {
            access.generations.remove(&terminal);
        }
        let writable = state.generation.is_some();
        Ok(serde_json::json!({
            "writable": writable,
            "label": if writable { "Writer" } else { "Viewer" },
            "why": state.reason,
            "reason": if writable { "" } else { farcooler_client::work_view::failure("", "", &state.reason) },
            "action": if writable { serde_json::Value::Null }
                else if state.occupied { serde_json::json!({"label": farcooler_client::work_view::TAKE_OVER_TERMINAL, "intent": "take-over"}) }
                else { serde_json::json!({"label": "Request Input", "intent": "claim"}) },
        }))
    }

    /// Terminal dimensions for the pane renderer.
    pub async fn terminals(&self) -> Result<Vec<farcooler_client::work_view::Terminal>, WebError> {
        Ok(self.session.terminals().await?.into_iter().filter_map(farcooler_client::work_view::terminal).collect())
    }

    /// What needs this person, in the phones' shape (`needs_you_json`).
    pub async fn needs_you(&self) -> Result<serde_json::Value, WebError> {
        Ok(self.session.needs_you().await?)
    }

    /// Answer an ask Needs You lists, as the person at this browser
    /// (`terminal.agent_answer`, the call a phone's Allow makes). `ask` is the
    /// item's `ask_id` and `option` the action's `id`.
    ///
    /// Sent the moment it is called and answered when the runner has taken it,
    /// which is when the runner drops the item from every device's list.
    pub async fn answer_ask(&self, terminal: Uuid, ask: &str, option: &str) -> Result<(), WebError> {
        self.session.agent_answer(terminal, ask, option, Default::default()).await?;
        Ok(())
    }

    /// Answer a decision Needs You lists with the option's text, as a note on
    /// its task (`task.note`, the call a phone's answer makes).
    pub async fn answer_decision(&self, task: Uuid, body: &str) -> Result<(), WebError> {
        self.session.task_note(farcooler_client::session::task_note_append(task, farcooler_protocol::v1::TaskNoteKind::Answer, body)).await?;
        Ok(())
    }

    /// A workspace's plan, in the phones' shape (`plan_json`).
    /// With `since`, the revision the page holds (ov-1764): what moved after
    /// it, or `since.reread`, instead of the whole plan.
    pub async fn plan(&self, workspace: Uuid, since: Option<u64>) -> Result<serde_json::Value, WebError> {
        Ok(match since {
            Some(held) => self.session.plan_with_workflow_since(workspace, held).await?,
            None => self.session.plan_with_workflow(workspace).await?,
        })
    }

    pub async fn board_order(&self, workspace: Uuid) -> Result<Option<serde_json::Value>, WebError> {
        Ok(self.session.board_order_view(workspace).await?)
    }

    pub fn board_order_label(&self) -> Option<&'static str> {
        self.session.board_order_label()
    }

    pub async fn reorder_task(&self, task: Uuid, anchor: Uuid, after: bool) -> Result<(), WebError> {
        Ok(self.session.reorder_task(task, anchor, after).await?)
    }

    /// The runner's workspaces, in the shape the phones and the Mac read
    /// (`workspace_json`): the page picks the board whose plan it shows. Each
    /// has a `label` too, the web switcher's (`workspace_labels`), which tells
    /// two called Main apart. A runner that won't name its repositories still
    /// lists its workspaces, told apart by their ticket prefixes.
    pub async fn workspaces(&self) -> Result<serde_json::Value, WebError> {
        use farcooler_client::{work_view, workspaces_json::workspace_json};
        let (workspaces, repositories) = futures::future::join(self.session.workspaces(), self.session.repositories()).await;
        let workspaces = workspaces?;
        let mut rows: Vec<_> = workspaces.iter().map(workspace_json).collect();
        let named = work_view::inventory("", workspaces, repositories.unwrap_or_default(), Vec::new(), Vec::new());
        let labels = work_view::workspace_labels(&named.workspaces, &named.repositories);
        for (w, (_, label)) in named.workspaces.iter().zip(labels) {
            if let Some(row) = rows.iter_mut().find(|row| row["id"] == *w.id) { row["label"] = label.into(); }
        }
        Ok(rows.into())
    }

    /// One task with its record, in the shape `farcooler task show --json`
    /// prints (`detail_json`): what a Needs You item or a plan card opens.
    pub async fn task(&self, task: Uuid) -> Result<serde_json::Value, WebError> {
        Ok(self.session.task(task).await?)
    }

    /// Add a note to a task as the person at this browser (`task.note`, a
    /// comment, the call a phone's Add Note makes).
    pub async fn comment_on_task(&self, task: Uuid, body: &str) -> Result<(), WebError> {
        self.session.task_note(farcooler_client::session::task_note_append(task, farcooler_protocol::v1::TaskNoteKind::Comment, body)).await?;
        Ok(())
    }

    /// Write a theme's Next line (`board_theme.update`).
    pub async fn set_theme_next(&self, theme: Uuid, next: &str) -> Result<(), WebError> {
        Ok(self.session.set_theme_next(theme, next).await?)
    }

    /// Keep one open ruling (`ruling.set`, as a person).
    pub async fn keep_ruling(&self, ruling: Uuid) -> Result<(), WebError> {
        Ok(self.session.keep_ruling(ruling).await?)
    }

    /// Keep every open ruling on a board (`ruling.keep_all`); how many it kept.
    pub async fn keep_all_rulings(&self, workspace: Uuid) -> Result<usize, WebError> {
        Ok(self.session.keep_all_rulings(workspace).await?)
    }

    /// Attach a pane: a second channel carrying the terminal's bytes.
    ///
    /// `output` gets every byte the terminal prints, starting with the replay
    /// the runner sends on attach; `ended` is called once when the stream
    /// stops, for any reason. Answers once the runner has accepted the attach,
    /// so "this terminal is not running" is an error here rather than a pane
    /// that opens and immediately ends looking like one that finished.
    pub async fn attach(
        &self,
        terminal: Uuid,
        mut output: impl FnMut(&[u8]) + 'static,
        ended: impl FnOnce() + 'static,
    ) -> Result<Pane, WebError> {
        // Asked first: on a runner without it the session falls back to an
        // exec that a browser's forced-command key never sees answered.
        if !self.session.can(capability::TERMINAL_STREAM) {
            return Err(WebError::Capability(capability::TERMINAL_STREAM.into()));
        }
        let mut stream = self.session.open_stream(terminal).await?;
        let link = self.link.clone();
        let (close, mut closing) = futures::channel::oneshot::channel::<()>();
        spawn(async move {
            let mut buf = vec![0u8; 1 << 15];
            loop {
                // A stream over a dead link never ends by itself, so the
                // link's loss ends it.
                let gone = async {
                    match &link {
                        Some(link) => link.lost().await,
                        None => std::future::pending().await,
                    }
                };
                let read = std::pin::pin!(stream.read(&mut buf));
                let gone = std::pin::pin!(gone);
                match futures::future::select(futures::future::select(read, gone), &mut closing).await {
                    futures::future::Either::Left((futures::future::Either::Left((Ok(n), _)), _)) if n > 0 => {
                        output(&buf[..n])
                    }
                    // The end of the stream, a failed read, the link's loss,
                    // or `close`. The
                    // stream is dropped with this task, which is what tells
                    // the runner nobody is watching.
                    _ => break,
                }
            }
            ended();
        });
        Ok(Pane {
            terminal, session: self.session.clone(), writer_access: self.writer_access.clone(), close: Some(close),
        })
    }
}

/// One attached terminal. Input and resizes go through the runner's control
/// session; the pane's own channel only ever carries output.
pub struct Pane {
    terminal: Uuid,
    session: Rc<Session>,
    writer_access: Rc<RefCell<WriterAccess>>,
    /// Sent, or dropped with the pane, to stop reading: see `close`.
    close: Option<futures::channel::oneshot::Sender<()>>,
}

impl Pane {
    fn generation(&self) -> Option<u64> {
        let access = self.writer_access.borrow();
        (access.supported == Some(true)).then(|| {
            // Zero is never granted. The runner refuses input without a
            // lease even if a stale browser event reaches this path.
            access.generations.get(&self.terminal).copied().unwrap_or(0)
        })
    }

    /// Type into the terminal.
    ///
    /// The write is queued before this returns, so two writes made one after the other reach
    /// the runner in that order however their answers are awaited. Keystrokes
    /// depend on it.
    pub fn write(&self, bytes: &[u8]) -> impl Future<Output = Result<(), WebError>> + 'static {
        let payload = request::Payload::TerminalWrite(TerminalWrite { payload: bytes.to_vec().into() });
        let queued = self.session.start_terminal_input("terminal.write", self.terminal, payload, self.generation());
        async move { Ok(queued?.value().await.map(|_| ())?) }
    }

    /// Tell the runner this pane's size. Queued as `write` is.
    pub fn resize(&self, columns: u32, rows: u32) -> impl Future<Output = Result<(), WebError>> + 'static {
        let payload = request::Payload::TerminalResize(TerminalResize { columns, rows, view_activity_id: 0 });
        let queued = self.session.start_terminal_input("terminal.resize", self.terminal, payload, self.generation());
        async move { Ok(queued?.value().await.map(|_| ())?) }
    }

    /// Stop watching. The terminal keeps running on the runner.
    pub fn close(&mut self) -> impl Future<Output = ()> + 'static {
        if let Some(close) = self.close.take() {
            let _ = close.send(());
        }
        async {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A call that ran out of time is neither an answer that couldn't be read
    /// nor a refusal: only a refusal's code says a report will never be taken
    /// (services/native `src/faults/send.ts`, ov-2103).
    #[test]
    fn a_late_answer_is_its_own_word() {
        let late = SessionError::TimedOut { method: "crash.report".into(), after: std::time::Duration::from_secs(30) };
        let late = WebError::from(late);
        assert_eq!((late.word(), late.refusal()), ("timed_out", None));

        let refused = SessionError::Refused { code: ErrorCode::InvalidArgument as i32, retryable: false, message: String::new(), what: "report".into() };
        assert_eq!(WebError::from(refused).refusal(), Some(("invalid-argument", "report")));
    }
}
