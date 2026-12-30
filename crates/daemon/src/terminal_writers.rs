//! Terminal input leases shared by connections from one app instance.
//! The same per-pane lock covers the lease check and delivery, so a takeover
//! cannot overtake an admitted write.
//!
//! **Viewing isn't writing** (ov-1718). `Watch` gives a viewer an empty lease,
//! so a browser can type the moment its page is up. Until it does, that lease
//! keeps nobody out: another client's write with no generation of its own (a
//! `terminal tell`, a composed message, `terminal send`) passes it, under the
//! same lock, and the viewer still holds it after. Typing makes it the
//! viewer's own; what its terminal sends by itself (focus and mouse reports,
//! `runtime::typed`) doesn't. A client that wrote past a viewer and then
//! watches is a page a person sends from, and takes the lease from the viewer
//! as the first writer would.
//!
//! **A message isn't typing** (ov-2235). `pass` lets a person's message, and
//! the read of the box it goes over, past whoever holds the lease, who keeps
//! it: on Dec 30 a phone's message was refused for the lease of its own last
//! connection, held 15 minutes for the page to move. The message goes in
//! between the holder's keys, under the same lock, and past its own gate for
//! one just typed (`Rpc::typist`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};

use farcooler_core::{DomainError, Result, preconditions::check_input_lease};
use farcooler_protocol::v1::{
    Event, TerminalWriterChanged, TerminalWriterLost, TerminalWriterState, event, terminal_writer_request::Action,
};
use farcooler_transport::PushSender;
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};
use uuid::Uuid;

use crate::sessions::Session;

#[derive(Default)]
pub(crate) struct TerminalWriters {
    terminals: Mutex<HashMap<Uuid, Arc<AsyncMutex<Slot>>>>,
    next_generation: AtomicU64,
}

pub(crate) struct WriteGuard {
    lease: OwnedMutexGuard<Slot>,
}

#[derive(Default)]
struct Slot {
    writer: Option<Writer>,
    watching: Vec<WriterConnection>,
    /// Connections that wrote past a viewer's lease and hold none.
    passed: Vec<Weak<Session>>,
}

impl Slot {
    fn prune(&mut self, id: Uuid) {
        self.watching.retain(|watcher| watcher.live_session().is_some());
        self.passed.retain(|session| session.upgrade().is_some_and(|session| !session.is_closed()));
        if self.writer.as_mut().is_some_and(|writer| !writer.keep_live_connections()) {
            self.writer = None;
            self.changed(id, None);
        }
    }

    fn changed(&self, id: Uuid, except: Option<&Arc<Session>>) {
        let event = Event {
            payload: Some(event::Payload::TerminalWriterChanged(TerminalWriterChanged {
                terminal_id: bytes::Bytes::copy_from_slice(id.as_bytes()),
            })),
            ..Default::default()
        };
        for watcher in &self.watching {
            if let Some(session) = watcher.live_session()
                && !except.is_some_and(|except| Arc::ptr_eq(except, &session))
            {
                watcher.push.push(event.clone());
            }
        }
    }
}

struct Writer {
    connections: Vec<WriterConnection>,
    generation: u64,
    /// Given by `Watch`, and nothing typed under it since.
    viewing: bool,
}

struct WriterConnection {
    session: Weak<Session>,
    push: PushSender,
}

impl WriterConnection {
    fn live_session(&self) -> Option<Arc<Session>> {
        self.session
            .upgrade()
            .filter(|session| !session.is_closed())
    }
}

impl TerminalWriters {
    fn slot(&self, id: Uuid) -> Arc<AsyncMutex<Slot>> {
        let mut terminals = self.terminals.lock().unwrap();
        if let Some(slot) = terminals.get(&id) {
            return slot.clone();
        }
        // Keep occupied locks and locks used by an in-flight call. An idle
        // slot can be replaced because generations are unique across slots.
        terminals.retain(|_, slot| {
            Arc::strong_count(slot) > 1
                || slot.try_lock().map_or(true, |mut slot| {
                    !slot.watching.is_empty() || slot.writer.as_mut().is_some_and(Writer::keep_live_connections)
                })
        });
        terminals.entry(id).or_default().clone()
    }

    /// Run when a participating connection closes, even if nobody reads or
    /// writes the pane again. Each pane is reconciled under its input lock.
    pub(crate) async fn prune_closed(&self, ids: std::collections::HashSet<Uuid>) {
        let slots: Vec<_> = {
            let terminals = self.terminals.lock().unwrap();
            ids.into_iter().filter_map(|id| Some((id, terminals.get(&id)?.clone()))).collect()
        };
        for (id, slot) in slots {
            slot.lock().await.prune(id);
        }
    }

    async fn current(
        &self,
        id: Uuid,
        session: &Session,
    ) -> Result<OwnedMutexGuard<Slot>> {
        let mut lease = self.slot(id).lock_owned().await;
        if session.is_closed() {
            return Err(DomainError::AuthRequired);
        }
        lease.prune(id);
        Ok(lease)
    }

    fn grant(&self, id: Uuid, session: &Arc<Session>, push: &PushSender) -> Writer {
        let mut writer = Writer {
            connections: Vec::new(),
            generation: self.next_generation.fetch_add(1, Ordering::Relaxed) + 1,
            viewing: false,
        };
        writer.join(id, session, push);
        writer
    }

    pub(crate) async fn access(
        &self,
        id: Uuid,
        session: &Arc<Session>,
        push: &PushSender,
        action: Action,
        expected: Option<u64>,
    ) -> Result<TerminalWriterState> {
        let mut lease = self.current(id, session).await?;
        if matches!(action, Action::Watch | Action::Release) {
            let weak = Arc::downgrade(session);
            lease.watching.retain(|watcher| !watcher.session.ptr_eq(&weak));
            if action == Action::Watch {
                session.track_terminal_writer(id);
                lease.watching.push(WriterConnection { session: weak, push: push.clone() });
            }
        }
        let ours = lease.writer.as_ref().is_some_and(|w| w.is_ours(session));
        if ours
            && matches!(action, Action::Claim | Action::TakeOver)
            && let Some(writer) = lease.writer.as_mut()
        {
            writer.viewing = false;
        }
        let over_a_viewer = action == Action::Watch
            && !ours
            && lease.writer.as_ref().is_some_and(|writer| writer.viewing)
            && lease.passed.iter().any(|passed| passed.ptr_eq(&Arc::downgrade(session)));
        let changed = match action {
            Action::Claim | Action::Watch if lease.writer.is_none() => {
                let mut writer = self.grant(id, session, push);
                writer.viewing = action == Action::Watch;
                lease.writer = Some(writer);
                true
            }
            Action::TakeOver | Action::Watch if over_a_viewer || (action == Action::TakeOver && !ours) => {
                if let Some(previous) = lease.writer.replace(self.grant(id, session, push)) {
                    previous.displace(id);
                }
                true
            }
            Action::Release if ours && lease.writer.as_ref().map(|w| w.generation) == expected => {
                lease.writer = None;
                true
            }
            _ => false,
        };
        if changed {
            let weak = Arc::downgrade(session);
            lease.passed.retain(|passed| !passed.ptr_eq(&weak));
            lease.changed(id, Some(session));
        }
        let generation = lease.writer.as_mut().filter(|w| w.is_ours(session)).map(|w| {
            w.join(id, session, push);
            w.generation
        });
        let reason = if generation.is_some() {
            ""
        } else if session.displaced_terminals.lock().unwrap().contains(&id) {
            "writer_taken_over"
        } else if lease.writer.is_some() {
            "writer_busy"
        } else {
            "writer_available"
        };
        Ok(TerminalWriterState {
            generation,
            reason: reason.into(),
            occupied: lease.writer.is_some(),
        })
    }

    /// Admit a write, and claim an empty lease for it. `typed` is false for
    /// bytes a terminal sent by itself, which leave a viewer a viewer.
    pub(crate) async fn write(
        &self,
        id: Uuid,
        session: &Arc<Session>,
        push: &PushSender,
        generation: Option<u64>,
        typed: bool,
    ) -> Result<WriteGuard> {
        let lease = self.current(id, session).await?;
        if generation.is_none() && lease.writer.as_ref().is_some_and(|w| w.viewing && !w.is_ours(session)) {
            return Ok(Self::past(id, session, lease));
        }
        self.claim(id, session, push, generation, typed, lease)
    }

    /// Admit a message: past another's lease, and otherwise as `write` does.
    pub(crate) async fn pass(&self, id: Uuid, session: &Arc<Session>, push: &PushSender) -> Result<WriteGuard> {
        let lease = self.current(id, session).await?;
        if lease.writer.as_ref().is_some_and(|w| !w.is_ours(session)) {
            // Its message goes, so nobody has it only watching.
            session.displaced_terminals.lock().unwrap().remove(&id);
            return Ok(Self::past(id, session, lease));
        }
        self.claim(id, session, push, None, true, lease)
    }

    /// Hold off every write while the box is read for a message.
    pub(crate) async fn look(&self, id: Uuid, session: &Session) -> Result<WriteGuard> {
        Ok(WriteGuard { lease: self.current(id, session).await? })
    }

    /// The device of the other connection that has typed in `id` and holds
    /// its lease: `Some(None)` for one on the local socket.
    pub(crate) async fn held_elsewhere(&self, id: Uuid, session: &Arc<Session>) -> Result<Option<Option<String>>> {
        let lease = self.current(id, session).await?;
        let other = lease.writer.as_ref().filter(|w| !w.viewing && !w.is_ours(session));
        Ok(other.and_then(|w| w.connections.iter().find_map(WriterConnection::live_session)).map(|s| s.client_id().map(str::to_string)))
    }

    fn past(id: Uuid, session: &Arc<Session>, mut lease: OwnedMutexGuard<Slot>) -> WriteGuard {
        let weak = Arc::downgrade(session);
        if !lease.passed.iter().any(|passed| passed.ptr_eq(&weak)) {
            session.track_terminal_writer(id);
            lease.passed.push(weak);
        }
        WriteGuard { lease }
    }

    fn claim(
        &self,
        id: Uuid,
        session: &Arc<Session>,
        push: &PushSender,
        generation: Option<u64>,
        typed: bool,
        lease: OwnedMutexGuard<Slot>,
    ) -> Result<WriteGuard> {
        let mut guard = Self::admit(id, session, generation, lease)?;
        if let Some(writer) = guard.lease.writer.as_mut() {
            writer.viewing &= !typed;
            writer.join(id, session, push);
        } else {
            guard.lease.writer = Some(self.grant(id, session, push));
            guard.lease.changed(id, Some(session));
        }
        Ok(guard)
    }

    /// Geometry and draft reads respect the current writer without claiming
    /// an empty lease.
    pub(crate) async fn check(
        &self,
        id: Uuid,
        session: &Arc<Session>,
        generation: Option<u64>,
    ) -> Result<WriteGuard> {
        let lease = self.current(id, session).await?;
        Self::admit(id, session, generation, lease)
    }

    fn admit(
        id: Uuid,
        session: &Arc<Session>,
        generation: Option<u64>,
        lease: OwnedMutexGuard<Slot>,
    ) -> Result<WriteGuard> {
        match lease.writer.as_ref() {
            Some(w) if w.is_ours(session) => {
                if let Some(generation) = generation {
                    check_input_lease(w.generation, generation).map_err(|_| {
                        DomainError::Conflict {
                            what: "writer_taken_over",
                        }
                    })?;
                }
            }
            Some(_) => {
                let displaced = session.displaced_terminals.lock().unwrap().contains(&id);
                return Err(DomainError::Conflict {
                    what: if displaced {
                        "writer_taken_over"
                    } else {
                        "writer_busy"
                    },
                });
            }
            None if generation.is_some() => {
                return Err(DomainError::Conflict {
                    what: "writer_taken_over",
                });
            }
            None => {}
        }
        Ok(WriteGuard { lease })
    }
}

impl Writer {
    fn keep_live_connections(&mut self) -> bool {
        self.connections
            .retain(|connection| connection.live_session().is_some());
        !self.connections.is_empty()
    }

    fn is_ours(&self, session: &Arc<Session>) -> bool {
        self.connections
            .iter()
            .filter_map(WriterConnection::live_session)
            .any(|owner| {
                Arc::ptr_eq(&owner, session)
                    || (session.writer_instance.get().is_some()
                        && session.writer_instance.get() == owner.writer_instance.get()
                        && session.client_id() == owner.client_id())
            })
    }

    // A native action may claim the lease before the terminal input connection
    // learns its generation. Both connections participate in the same lease.
    fn join(&mut self, id: Uuid, session: &Arc<Session>, push: &PushSender) {
        let weak = Arc::downgrade(session);
        if self
            .connections
            .iter()
            .any(|connection| connection.session.ptr_eq(&weak))
        {
            return;
        }
        session.track_terminal_writer(id);
        session.displaced_terminals.lock().unwrap().remove(&id);
        self.connections.push(WriterConnection {
            session: weak,
            push: push.clone(),
        });
    }

    fn displace(self, id: Uuid) {
        let lost = Event {
            payload: Some(event::Payload::TerminalWriterLost(TerminalWriterLost {
                terminal_id: bytes::Bytes::copy_from_slice(id.as_bytes()),
                generation: self.generation,
            })),
            ..Default::default()
        };
        for connection in self.connections {
            if let Some(session) = connection.live_session() {
                session.displaced_terminals.lock().unwrap().insert(id);
                connection.push.push(lost.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Action, Uuid, event};
    use crate::sessions::Sessions;
    use farcooler_transport::{PushReceiver, push_queue};
    use std::time::Duration;

    async fn changed(events: &mut PushReceiver, id: Uuid) {
        let event = tokio::time::timeout(Duration::from_secs(1), events.recv())
            .await.expect("a lease change was pushed").unwrap();
        assert!(matches!(event.payload, Some(event::Payload::TerminalWriterChanged(change))
            if change.terminal_id.as_ref() == id.as_bytes()));
    }

    #[tokio::test]
    async fn ov_1499_viewers_hear_release_claim_takeover_and_disconnect() {
        let sessions = Sessions::new();
        let leases = &sessions.terminal_writers;
        let owner = sessions.open(None);
        let viewer = sessions.open(None);
        let next = sessions.open(None);
        let (owner_push, _owner_events) = push_queue(1024);
        let (viewer_push, mut viewer_events) = push_queue(1024);
        let (next_push, _next_events) = push_queue(1024);
        let id = Uuid::now_v7();

        let grant = leases.access(id, &owner, &owner_push, Action::Claim, None).await.unwrap();
        let state = leases.access(id, &viewer, &viewer_push, Action::Watch, None).await.unwrap();
        assert_eq!((state.generation, state.reason.as_str()), (None, "writer_busy"));

        leases.access(id, &owner, &owner_push, Action::Release, grant.generation).await.unwrap();
        changed(&mut viewer_events, id).await;
        let idle = leases.access(id, &viewer, &viewer_push, Action::Status, None).await.unwrap();
        assert_eq!((idle.generation, idle.occupied), (None, false), "status stays read-only");

        drop(leases.write(id, &owner, &owner_push, None, true).await.unwrap());
        changed(&mut viewer_events, id).await;
        leases.access(id, &next, &next_push, Action::TakeOver, None).await.unwrap();
        changed(&mut viewer_events, id).await;
        drop(next);
        changed(&mut viewer_events, id).await;
        assert!(!leases.access(id, &viewer, &viewer_push, Action::Status, None).await.unwrap().occupied);

        leases.access(id, &viewer, &viewer_push, Action::Release, None).await.unwrap();
        leases.access(id, &owner, &owner_push, Action::Claim, None).await.unwrap();
        assert!(tokio::time::timeout(Duration::from_millis(20), viewer_events.recv()).await.is_err(),
            "a hidden pane no longer watches this lease");
    }

    /// A page that only shows a terminal doesn't keep another client's message
    /// out, and keeps its lease; once someone types in it, it does (ov-1718).
    #[tokio::test]
    async fn ov_1718_a_viewer_that_never_typed_blocks_no_message() {
        let sessions = Sessions::new();
        let leases = &sessions.terminal_writers;
        let (viewer, teller) = (sessions.open(None), sessions.open(None));
        let (viewer_push, mut viewer_events) = push_queue(1024);
        let (teller_push, _teller_events) = push_queue(1024);
        let id = Uuid::now_v7();
        let held = leases.access(id, &viewer, &viewer_push, Action::Watch, None).await.unwrap().generation;
        assert!(held.is_some(), "a viewer can type at once");

        for _ in 0..2 {
            drop(leases.write(id, &teller, &teller_push, None, true).await.expect("past a viewer"));
            // Focus and mouse reports go out with the page's generation.
            drop(leases.write(id, &viewer, &viewer_push, held, false).await.unwrap());
        }
        // A stale generation is still refused.
        assert!(leases.write(id, &teller, &teller_push, Some(99), true).await.is_err());
        let after = leases.access(id, &viewer, &viewer_push, Action::Status, None).await.unwrap();
        assert_eq!(after.generation, held, "the viewer's lease is untouched");
        assert!(tokio::time::timeout(Duration::from_millis(20), viewer_events.recv()).await.is_err(), "and it's told nothing");

        drop(leases.write(id, &viewer, &viewer_push, held, true).await.unwrap());
        let refused = leases.write(id, &teller, &teller_push, None, true).await.err().expect("someone typed there");
        assert_eq!(refused.what(), "writer_busy");
    }

    /// ov-2235: a message goes past the lease of someone who typed, theirs
    /// after as before; their next key too. A device another took it from
    /// isn't left as one that only watches.
    #[tokio::test]
    async fn a_message_goes_past_a_writer_who_keeps_the_lease() {
        let sessions = Sessions::new();
        let leases = &sessions.terminal_writers;
        let (typist, phone) = (sessions.open(Some("mac".into())), sessions.open(Some("phone".into())));
        let (typist_push, mut typist_events) = push_queue(1024);
        let (phone_push, _phone_events) = push_queue(1024);
        let id = Uuid::now_v7();
        drop(leases.write(id, &phone, &phone_push, None, true).await.unwrap());
        assert_eq!(leases.held_elsewhere(id, &phone).await.unwrap(), None, "its own");
        let held = leases.access(id, &typist, &typist_push, Action::TakeOver, None).await.unwrap().generation;
        let reason = async || leases.access(id, &phone, &phone_push, Action::Status, None).await.unwrap().reason;
        assert_eq!(reason().await, "writer_taken_over");
        assert_eq!(leases.held_elsewhere(id, &phone).await.unwrap(), Some(Some("mac".into())));

        drop(leases.look(id, &phone).await.unwrap());
        assert_eq!(reason().await, "writer_taken_over", "a look changes nothing");
        drop(leases.pass(id, &phone, &phone_push).await.expect("a message"));
        assert_eq!(reason().await, "writer_busy");
        assert!(leases.write(id, &phone, &phone_push, None, true).await.is_err(), "a key is still refused");
        drop(leases.write(id, &typist, &typist_push, held, true).await.expect("the writer types on"));
        assert!(tokio::time::timeout(Duration::from_millis(20), typist_events.recv()).await.is_err(), "and is told nothing");

        // An empty lease is the message's, as it was.
        leases.access(id, &typist, &typist_push, Action::Release, held).await.unwrap();
        drop(leases.pass(id, &phone, &phone_push).await.unwrap());
        assert_eq!(reason().await, "");
    }

    /// Asking for input is as good as typing.
    #[tokio::test]
    async fn ov_1718_a_claimed_lease_is_kept_from_others() {
        let sessions = Sessions::new();
        let leases = &sessions.terminal_writers;
        let (viewer, teller) = (sessions.open(None), sessions.open(None));
        let (push, _events) = push_queue(1024);
        for action in [Action::Claim, Action::TakeOver] {
            let id = Uuid::now_v7();
            leases.access(id, &viewer, &push, Action::Watch, None).await.unwrap();
            leases.access(id, &viewer, &push, action, None).await.unwrap();
            assert!(leases.write(id, &teller, &push, None, true).await.is_err(), "{action:?}");
        }
    }

    /// A page that sent a message past a viewer, and then watches, is the
    /// writer, not a viewer of a page nobody typed in. One that only watches
    /// takes nothing.
    #[tokio::test]
    async fn ov_1718_a_page_that_wrote_past_a_viewer_takes_its_lease_by_watching() {
        let sessions = Sessions::new();
        let leases = &sessions.terminal_writers;
        let (viewer, phone) = (sessions.open(None), sessions.open(None));
        let (viewer_push, mut viewer_events) = push_queue(1024);
        let (phone_push, _phone_events) = push_queue(1024);
        let id = Uuid::now_v7();
        leases.access(id, &viewer, &viewer_push, Action::Watch, None).await.unwrap();
        let only_watching = leases.access(id, &phone, &phone_push, Action::Watch, None).await.unwrap();
        assert_eq!((only_watching.generation, only_watching.reason.as_str()), (None, "writer_busy"));

        drop(leases.write(id, &phone, &phone_push, None, true).await.unwrap());
        let writer = leases.access(id, &phone, &phone_push, Action::Watch, None).await.unwrap();
        assert!(writer.generation.is_some());
        let lost = viewer_events.recv().await.unwrap();
        assert!(matches!(lost.payload, Some(event::Payload::TerminalWriterLost(_))), "{lost:?}");
        let state = leases.access(id, &viewer, &viewer_push, Action::Status, None).await.unwrap();
        assert_eq!((state.generation, state.reason.as_str()), (None, "writer_taken_over"));
    }
}
