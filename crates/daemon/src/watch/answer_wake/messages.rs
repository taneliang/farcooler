//! Messages between a workspace's orchestrator and its agents (ov-455,
//! ov-872).
//!
//! Delegated work must never stall: an agent that finishes, gets stuck or has
//! a question tells its orchestrator, and the orchestrator can steer any of
//! its agents, across Claude Code, Codex, Cursor and anything else, with no
//! person in between. A message is the answer wake's third kind
//! (`WakeKind::Message`): filed as a note on a card and queued in one write
//! (`Store::send_message`), then typed into the recipient's box by the same
//! pump, under the same gate and the same rules, as an answer. So it reaches
//! a claude pane idle or working (claude queues it), a codex pane between
//! turns; it is told once, in order, and survives a
//! restart. What is typed is one line, attributed to the agent and its
//! ticket: `[from the builder on ov-505] PR is up`.
//!
//! **Addressing** (`message_send`). Hub and spoke (R-46): an agent messages
//! its orchestrator and nobody else; the orchestrator, or the owner, messages
//! an agent by a ticket it works: the pane working the ticket, or for one no
//! pane works, the card's own agent. One runner (R-45): the board, its agents and its
//! orchestrator are all this runner's. A message to the orchestrator names no
//! terminal, and the workspace's live orchestrator is found when it's told,
//! so one restarted meanwhile still gets it.
//!
//! **The runner's own notice** (`agent_stopped`). When an agent ends a turn
//! without having reported (no note, move or message of its own since the
//! turn began), its turn fails, or it stops on a question, the runner
//! messages the orchestrator for it: `[Far Cooler] The builder on ov-505
//! ended its turn without reporting. It last said: "…"`. Only an agent's
//! transitions do this, never the orchestrator's (`task_link::task_of`), so a
//! notice never causes another; and one waits untold at most once per card.
//!
//! **People and reps** (ov-494, `crate::people`). A member's rep is an agent
//! like any other: it messages its orchestrator and nobody else, about its
//! person's desk card unless it names another, tagged `[from Alice's rep]`.
//! The orchestrator, or the lead, reaches it as `rep:<handle>`. A person's own
//! message (actor `user`) comes only from the workspace's lead, except to
//! their own rep; one from a member's device is tagged with their name, and
//! never claims to be an agent or the orchestrator. A person's message is
//! typed, as their own turn, and never goes by claude's mailbox (`route`,
//! R-78): a draft or a dialog in the way holds it, and its card says why.
//! A message for a rep that isn't running resumes it first, on its own
//! conversation (`wake_rep`), and is then told as any other: there's no idle
//! parking, so a rep comes back on demand (R-66). Only from someone who could
//! have started it (`people::may_start_rep`); anyone else's waits.
//!
//! **Safety.** Nobody messages themselves; a message is one line of at most
//! `LONGEST_TEXT` characters; at most `MOST_WAITING` wait for one recipient,
//! and one sender sends one recipient at most `MOST_PER_HOUR` an hour, so two
//! agents can't flood each other into a loop. The workspace's wake-on-answer
//! switch covers pane messages: it is what lets the runner type into a pane.
//! Explicit messages to live native engine agents use their hooks independently
//! of that preference, under the agent's admission lock.

use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1::{self as pb, AgentActivity, Request, request, result};
use farcooler_store::models::{Actor, Task, TaskStatus, Terminal, TerminalRole};
use farcooler_store::{PendingWake, WakeKind};
use uuid::Uuid;

use super::route::Kind;
use super::{Held, Pass, may_be_typed_to, nobody, one_line};
use crate::engine_steering::Delivery;
use crate::people::Person;
use crate::watch::{Watcher, now_millis};
use crate::watch::task_notice::AgentNews;

/// How long a message may wait to be told: long enough to outwait a long
/// turn in an agent that takes nothing mid-turn.
pub(crate) const GIVE_UP_AFTER_MS: i64 = 4 * 60 * 60 * 1_000;
/// The longest message, on one line, with room for its tag: short enough to
/// read back from a box as typed, never collapsed into a placeholder.
pub(crate) const LONGEST_TEXT: usize = 400;
/// The most messages that may wait for one recipient.
pub(crate) const MOST_WAITING: u32 = 20;
/// The most messages one sender may send one recipient in an hour.
pub(crate) const MOST_PER_HOUR: u32 = 30;
/// How far back a turn with no known start is read for a report.
const TURN_FALLBACK_MS: i64 = 30 * 60 * 1_000;
/// The widest an agent's last words or question are quoted in a notice.
const QUOTED: usize = 160;

/// The line a message waits in: its recipient (its pane, or its workspace's
/// orchestrator) and its route. `None` for anything that isn't a message.
/// The pump tells a line's messages in the order sent: one still waiting
/// holds back every later one in its line in that pass. A person's words
/// and agents' text are two lines (`route`): a person's message held by a
/// draft in the box never stalls the lanes' reports behind it.
pub(super) fn in_line(store: &farcooler_store::Store, wake: &PendingWake, route: Kind) -> Option<(Option<Uuid>, Uuid, Kind)> {
    if wake.kind != WakeKind::Message {
        return None;
    }
    let workspace = store.get_task(wake.task).map(|t| t.workspace_id).unwrap_or_default();
    Some((wake.to, workspace, route))
}

/// Notes a test holds waiting, as an agent too busy to be typed to would.
#[cfg(test)]
static HELD_FOR_TESTS: std::sync::Mutex<Vec<Uuid>> = std::sync::Mutex::new(Vec::new());

/// Whether a test holds `note` waiting (`hold_for_tests`).
#[cfg(test)]
pub(super) fn held_for_tests(note: Uuid) -> bool {
    HELD_FOR_TESTS.lock().unwrap_or_else(|e| e.into_inner()).contains(&note)
}

/// Hold `note` waiting on every pass, until `release_for_tests`.
#[cfg(test)]
pub(super) fn hold_for_tests(note: Uuid) {
    HELD_FOR_TESTS.lock().unwrap_or_else(|e| e.into_inner()).push(note);
}

/// Let `note` be told again.
#[cfg(test)]
pub(super) fn release_for_tests(note: Uuid) {
    HELD_FOR_TESTS.lock().unwrap_or_else(|e| e.into_inner()).retain(|n| *n != note);
}

/// Whom a message is for, once resolved: a pane, or the orchestrator.
struct Recipient {
    native: bool,
    terminal: Option<Uuid>,
    /// As a person reads it: "the orchestrator", "the lane mac-ux".
    said: String,
}

/// `sender`, unless the inbox route is switched off: `FARCOOLER_CLAUDE_INBOX`
/// (`switch`) is `0`.
pub(super) fn mail_sender_of<T>(switch: Option<&str>, sender: Option<T>) -> Option<T> {
    if switch == Some("0") { None } else { sender }
}

impl Watcher {
    /// `message.send`: file a message and queue it. See this module's docs.
    ///
    /// **Who sent it is the caller's word.** `actor` comes from the CLI, which
    /// reads it from the pane's `FARCOOLER_ACTOR`, and anything that can run
    /// a command in a pane can set that variable. So the hub rule below, and
    /// the tag a message is typed with, are a guardrail against an agent's
    /// mistake, not a security boundary: `message.send` needs Control scope,
    /// which can already type into any pane (`terminal.write`). The CLI
    /// refuses `--actor` in an agent's pane, so a mistake can't name another
    /// sender, and no message is ever tagged as the owner's (`message_text`).
    ///
    /// `person` is who the connection is (`people::person_of`), which a member's
    /// device can't choose: the lead rule and a person's tag come from it.
    ///
    /// Whether this message may also wake a stopped rep is `person`'s too
    /// (`people::may_start_rep`).
    #[cfg(test)]
    pub(crate) async fn message_send(&self, req: Request, person: Person) -> Result<result::Value> {
        self.message_send_from(req, person, crate::caller_seat::Seat::Person).await
    }

    /// `message_send`, from a caller at `seat` (`caller_seat`). A `user`
    /// message from an agent (a claude in a shell pane has no
    /// `FARCOOLER_ACTOR`, so its CLI claims `user` by default) goes as that
    /// agent's own, tagged with its lane and card, or as the orchestrator's
    /// from its pane, and marked said from a pane (`extra.message.in_pane`):
    /// an agent message (`Watcher::route_of`, review 1, B1 and N1). One from a
    /// caller not known to be a person is refused `in_pane`, never sent
    /// another way.
    pub(crate) async fn message_send_from(&self, req: Request, person: Person, seat: crate::caller_seat::Seat) -> Result<result::Value> {
        let Some(request::Payload::MessageSend(p)) = req.payload else {
            return Err(DomainError::InvalidArgument { what: "payload" });
        };
        let store = &self.service.store;
        let actor = crate::task_ops::actor_from_wire(&p.actor)?;
        let text = one_line(&p.text, usize::MAX);
        if text.is_empty() {
            return Err(DomainError::InvalidArgument { what: "text" });
        }
        if text.chars().count() > LONGEST_TEXT {
            return Err(DomainError::Conflict { what: "too_long" });
        }
        // A member's device speaks as that person, never as a pane or the orchestrator.
        if person.is_someone_else() && !actor.is_person() {
            return Err(DomainError::InvalidArgument { what: "actor" });
        }
        let sender = match actor {
            Actor::Agent { terminal } => store.get_terminal(terminal).ok(),
            _ => None,
        };
        let rep = match &sender {
            Some(pane) => store.rep_of_terminal(pane.id)?,
            None => None,
        };
        let workspace = match (Uuid::from_slice(&p.workspace_id).ok(), sender.as_ref().and_then(|t| t.workspace_id)) {
            (Some(named), _) => named,
            (None, Some(own)) => own,
            (None, None) => return Err(DomainError::InvalidArgument { what: "workspace" }),
        };
        // A rep speaks only on its own board, and only to its orchestrator
        // (ov-527): the runner holds it to its gate's grammar too.
        if rep.as_ref().is_some_and(|r| r.workspace != workspace || !p.to.trim().eq_ignore_ascii_case("orchestrator")) {
            return Err(DomainError::Conflict { what: "rep_messenger" });
        }
        let board = store.get_workspace(workspace)?;
        let to = p.to.trim();
        let to_rep = to.strip_prefix("rep:").map(str::trim);
        // Only the lead, and the owner (R-54), talk to the orchestrator and its
        // lanes as a person (ov-479 D1); anyone may message their own rep.
        if actor.is_person() {
            let own = matches!((&person, to_rep), (Person::Member(me), Some(handle)) if me == handle);
            if !own && !crate::people::talks_to_orchestrator(store, &person, workspace)? {
                return Err(DomainError::NotYours { what: "not_lead" });
            }
        }
        let (task, recipient) = if to.eq_ignore_ascii_case("orchestrator") {
            if actor == Actor::Manager || sender.as_ref().is_some_and(|t| t.role == TerminalRole::Orchestrator) {
                return Err(DomainError::Conflict { what: "self" });
            }
            let task = match (&rep, sender.as_ref().and_then(|t| crate::task_link::task_of(store, t))) {
                (Some(rep), _) => self.rep_card(&board, &rep.handle, p.task.trim())?,
                (None, Some(task)) => task,
                (None, None) => {
                    self.card_named(&board, p.task.trim())?.ok_or(DomainError::Conflict { what: "no_task" })?
                }
            };
            (task, Recipient { native:false, terminal: None, said: "the orchestrator".into() })
        } else if let Some(handle) = to_rep {
            if matches!(actor, Actor::Agent { .. }) {
                return Err(DomainError::Conflict { what: "hub" });
            }
            self.rep_named(&board, handle, p.task.trim())?
        } else {
            // Hub and spoke (R-46): an agent talks to its orchestrator only.
            if matches!(actor, Actor::Agent { .. }) {
                return Err(DomainError::Conflict { what: "hub" });
            }
            self.ticket_recipient(&board, to).await?
        };
        if task.workspace_id != workspace {
            return Err(DomainError::InvalidArgument { what: "to" });
        }
        let hour_ago = now_millis() - 60 * 60 * 1_000;
        if store.messages_waiting(workspace, recipient.terminal)? >= MOST_WAITING
            || store.messages_sent_since(workspace, actor, recipient.terminal, hour_ago)? >= MOST_PER_HOUR
        {
            return Err(DomainError::Conflict { what: "flood" });
        }
        // Only a sender who could have started the rep wakes it (`rep.start`'s
        // rule); anyone else's message waits for its next start.
        // A rep never wakes one.
        if let (Some(handle), Some(pane), None) = (to_rep, recipient.terminal, &rep)
            && crate::people::may_start_rep(&person, handle)
        {
            self.wake_rep(pane).await;
        }
        let mut extra = serde_json::json!({ "message": { "to": recipient.said } });
        if let Some(from) = self.author(&person, actor, rep.as_ref()) {
            extra["message"]["from"] = serde_json::Value::String(from);
        }
        let actor = match (actor, seat) {
            (Actor::User, crate::caller_seat::Seat::Unreadable) => return Err(DomainError::Conflict { what: "in_pane" }),
            (Actor::User, crate::caller_seat::Seat::Agent(pane)) => {
                extra["message"]["in_pane"] = serde_json::Value::Bool(true);
                match pane.map(|pane| (pane, store.get_terminal(pane))) {
                    Some((_, Ok(t))) if t.role == TerminalRole::Orchestrator => Actor::Manager,
                    Some((pane, _)) => Actor::Agent { terminal: pane },
                    // In no pane of this runner: still an agent message,
                    // from one nobody can name, never the person.
                    None => Actor::Unknown,
                }
            }
            (actor, _) => actor,
        };
        let (note, engine) = if recipient.native {
            let id = recipient.terminal.expect("native recipient");
            let (note, sent) = crate::engine_steering::queue_message(id, || {
                let note = store.send_native_message(task.id, actor, &text, id, extra)?;
                let sent = crate::engine_steering::sent(note.id);
                Ok((note, sent))
            })?;
            (note, Some((id, sent)))
        } else { (store.send_manual_message(task.id, actor, &text, recipient.terminal, extra)?, None) };
        self.announce_task_changed(&task, None, actor);
        self.message_queued();
        let (delivery, detail) = match engine {
            Some((id, sent)) => match crate::engine_steering::delivery(id, sent).await {
                Delivery::Queued => (pb::MessageDelivery::Queued, ""),
                Delivery::Delivered => (pb::MessageDelivery::Delivered, ""),
                Delivery::Waiting(why) => (pb::MessageDelivery::Waiting, why),
                Delivery::Failed(why) => (pb::MessageDelivery::Failed, why),
            },
            None => (pb::MessageDelivery::Unspecified, ""),
        };
        Ok(result::Value::MessageSent(pb::MessageSent {
            note_id: bytes::Bytes::copy_from_slice(note.id.as_bytes()),
            task_key: task.key.clone(),
            recipient: recipient.said,
            delivery: delivery as i32,
            detail: detail.into(),
        }))
    }

    /// Resume the rep in `pane` when it isn't running, so the message about
    /// to be queued for it is told (`Service::resume_rep`). One that can't be
    /// resumed is logged, and the message waits for its next start, as it
    /// always did.
    async fn wake_rep(&self, pane: Uuid) {
        let Ok(row) = self.service.store.get_terminal(pane) else { return };
        self.service.inventory.refresh().await;
        if self.service.is_running(&row) {
            return;
        }
        if let Err(e) = self.service.resume_rep(pane).await {
            tracing::warn!(terminal = %pane, error = %e, "couldn't resume a rep for its message");
            // A member who has signed out is asked to sign in (`resume_rep`):
            // their devices see that now, not at the next read.
            self.announce_needs_you();
        }
    }

    /// A message was queued: have the pump look.
    pub(crate) fn message_queued(&self) {
        self.wakes_hint.store(true, std::sync::atomic::Ordering::SeqCst);
        self.spawn_wake_pump();
    }

    /// The card `key` names on `board`, if a key was given.
    fn card_named(&self, board: &farcooler_store::models::Workspace, key: &str) -> Result<Option<Task>> {
        if key.is_empty() {
            return Ok(None);
        }
        let found = self.service.store.tasks_with_key(Some(board.repository_id), key)?;
        Ok(found.into_iter().find(|t| t.workspace_id == board.id))
    }

    /// Who a message is from, as the runner tags it, when its own records
    /// say: a rep by its member's name, or a member's own device by theirs.
    /// `None` for everyone else, who is tagged as before (`message_text`).
    fn author(&self, person: &Person, actor: Actor, rep: Option<&farcooler_store::people::Rep>) -> Option<String> {
        let name = |handle: &str| self.service.store.member(handle).ok().map(|m| m.name);
        match (rep, person, actor) {
            (Some(rep), _, _) => name(&rep.handle).map(|n| format!("{n}'s rep")),
            (None, Person::Member(handle), actor) if actor.is_person() => name(handle),
            _ => None,
        }
    }

    /// The card a message for or from `handle`'s rep is filed on: `key` when
    /// it names one on `board`, else their desk.
    fn rep_card(&self, board: &farcooler_store::models::Workspace, handle: &str, key: &str) -> Result<Task> {
        if let Some(card) = self.card_named(board, key)? {
            return Ok(card);
        }
        let desk = self.service.store.rep_desk(board.id, handle)?.ok_or(DomainError::Conflict { what: "no_task" })?;
        self.service.store.get_task(desk)
    }

    /// `handle`'s rep on `board`, for `rep:<handle>`: refused as `to` for
    /// nobody by that handle, and `no_rep` for a member with no rep there.
    fn rep_named(&self, board: &farcooler_store::models::Workspace, handle: &str, key: &str) -> Result<(Task, Recipient)> {
        let store = &self.service.store;
        let member = store.member(handle).map_err(|_| DomainError::InvalidArgument { what: "to" })?;
        let rep = store.rep_for(board.id, handle)?.ok_or(DomainError::Conflict { what: "no_rep" })?;
        let task = self.rep_card(board, handle, key)?;
        Ok((task, Recipient { native:false, terminal: Some(rep.terminal), said: format!("{}'s rep", member.name) }))
    }

    /// `to` as a ticket's key: the pane working it, or for a ticket no pane
    /// works its card's own agent. Refused as `nobody` when no agent is
    /// working it, and `to` when it names nothing on the board.
    async fn ticket_recipient(&self, board: &farcooler_store::models::Workspace, to: &str) -> Result<(Task, Recipient)> {
        let store = &self.service.store;
        let nobody = DomainError::Conflict { what: "nobody" };
        let card = self.card_named(board, to)?.ok_or(DomainError::InvalidArgument { what: "to" })?;
        if let Some(id) = crate::engine_steering::find(board.id, &card.key) {
            let said = format!("{}'s engine agent", card.key);
            return Ok((card, Recipient { native:true, terminal: Some(id), said }));
        }
        if let Some((_, pane)) = crate::watch_view::lookup(&board.id.to_string(), &card.key) {
            let said = format!("{}'s engine agent", card.key);
            return Ok((card, Recipient { native:false, terminal: Some(pane.terminal_id), said }));
        }
        if let Some(pane) = store.pane_of_ticket(card.id)? {
            let row = store.get_terminal(pane).map_err(|_| nobody.clone())?;
            // A pane since made the orchestrator is the sender itself.
            if row.role == TerminalRole::Orchestrator {
                return Err(DomainError::Conflict { what: "self" });
            }
            let said = format!("the {} on {}", role_of_pane(store, pane), card.key);
            return Ok((card, Recipient { native:false, terminal: Some(pane), said }));
        }
        let agent = self.recipient(&card).await.filter(|t| t.role != TerminalRole::Orchestrator).ok_or(nobody)?;
        let said = format!("{}'s agent", card.key);
        Ok((card, Recipient { native:false, terminal: Some(agent.id), said }))
    }

    /// Whom a queued message goes to now: its pane, or the workspace's live
    /// orchestrator. One gone for good settles it; one not running yet, or
    /// no orchestrator yet, waits.
    pub(super) async fn message_recipient(&self, wake: &PendingWake, task: &Task) -> std::result::Result<Terminal, Pass> {
        let store = &self.service.store;
        let typable = |t: &Terminal| {
            !t.pane_mode.is_client_drawn()
                && may_be_typed_to(&t.command_preset, t.role)
                && self.service.is_running(t)
        };
        let found = match wake.to {
            Some(id) => match store.get_terminal(id) {
                Ok(t) => Some(t),
                Err(DomainError::NotFound) => {
                    return Err(self.settle(wake, Some(task), farcooler_store::Delivery::NotTold, Some(nobody(WakeKind::Message))));
                }
                Err(_) => None,
            },
            None => self.service.live_orchestrator(task.workspace_id).ok().flatten(),
        };
        found.filter(typable).ok_or(Pass::Waiting(Held::NotAnAgent))
    }

    /// What a message is typed as: its tag, then its text, on one line.
    pub(super) fn message_text(&self, wake: &PendingWake, task: &Task) -> String {
        // Who the runner said it's from, when it said (ov-494): a rep, a member.
        if let Ok(Some(from)) = self.service.store.message_from(wake.note) {
            return format!("[from {from}] {}", one_line(&wake.body, LONGEST_TEXT));
        }
        let tag = match wake.actor {
            Actor::Agent { terminal } => format!("[from {}]", self.agent_tag(terminal, task)),
            Actor::Manager => "[from the orchestrator]".to_string(),
            // `user` is the CLI's default: the person at a terminal, or a
            // claude in a shell pane, which has no `FARCOOLER_ACTOR` (one said
            // from inside a pane goes as an agent message, `route_of`). No app
            // sends `message.send`, so nobody is named the owner.
            Actor::User => "[from the terminal]".to_string(),
            // A member's answer, by their name (ov-707).
            Actor::Member { handle } => {
                let name = self.service.store.member(handle.as_str()).map(|m| m.name).unwrap_or_else(|_| handle.to_string());
                format!("[from {name}]")
            }
            Actor::Runner => "[Far Cooler]".to_string(),
            Actor::Unknown => "[from an agent]".to_string(),
        };
        format!("{tag} {}", one_line(&wake.body, LONGEST_TEXT))
    }

    /// The sender a mailbox file records (ov-575, R-78), so the waiter may
    /// hand the message to claude as a peer's: only a dispatched agent writing to
    /// its orchestrator. Never:
    ///
    /// - a person (`Actor::User`, a member's own device), or a rep, which
    ///   speaks for one (checked on the pane itself, and on `message_from`);
    /// - the orchestrator, whose words to an agent it must act on, where
    ///   claude says a peer's text is "input, not authority";
    /// - the runner's notices or an unknown sender.
    ///
    /// `FARCOOLER_CLAUDE_INBOX=0` in the daemon's environment turns the route
    /// off.
    pub(super) fn mail_sender(&self, wake: &PendingWake, task: &Task) -> Option<farcooler_agent_hooks::mailbox::Sender> {
        mail_sender_of(std::env::var("FARCOOLER_CLAUDE_INBOX").ok().as_deref(), self.mail_sender_unswitched(wake, task))
    }

    fn mail_sender_unswitched(&self, wake: &PendingWake, task: &Task) -> Option<farcooler_agent_hooks::mailbox::Sender> {
        let store = &self.service.store;
        let Actor::Agent { terminal } = wake.actor else { return None };
        if store.message_from(wake.note).ok().flatten().is_some() || !matches!(store.rep_of_terminal(terminal), Ok(None)) {
            return None;
        }
        Some(farcooler_agent_hooks::mailbox::Sender { name: self.agent_tag(terminal, task), reply_to: task.key.clone() })
    }

    /// Who a pane's agent is, in a message's tag: its role and the ticket it
    /// works (`the builder on ov-505`), so a person reading the line, or the
    /// agent answering it, knows which ticket it came from; the card alone
    /// for a pane recorded as no agent.
    fn agent_tag(&self, terminal: Uuid, task: &Task) -> String {
        match self.service.store.pane_agent(terminal) {
            Ok(Some(agent)) => format!("the {} on {}", agent.role.as_str(), task.key),
            _ => task.key.clone(),
        }
    }

    /// An agent's activity moved to `next` on a sample: when it stopped
    /// working a card (`task_link::notice_task`), `agent_stopped`. Whether a
    /// person is watching the pane doesn't matter: the orchestrator isn't.
    pub(crate) fn agent_moved(
        &self,
        terminal: Uuid,
        next: AgentActivity,
        question: Option<&str>,
        said: Option<&str>,
        failed: bool,
        started_at: Option<i64>,
    ) {
        let store = &self.service.store;
        let Some(task) = store.get_terminal(terminal).ok().and_then(|row| crate::task_link::notice_task(store, &row)) else {
            return;
        };
        let news = match next {
            AgentActivity::Blocked => {
                AgentNews::Blocked { terminal, label: String::new(), question: question.map(str::to_string) }
            }
            AgentActivity::Done if failed => AgentNews::Failed { label: String::new() },
            AgentActivity::Done => AgentNews::Finished { label: String::new(), said: said.map(str::to_string) },
            _ => return,
        };
        self.agent_stopped(terminal, &task, &news, started_at);
    }

    /// An agent stopped (`agent_moved`): tell its orchestrator when it didn't
    /// report. See this module's docs.
    pub(crate) fn agent_stopped(&self, terminal: Uuid, task: &Task, news: &AgentNews, started_at: Option<i64>) {
        let store = &self.service.store;
        if !self.may_tell_orchestrator(terminal, task) {
            return;
        }
        let me = Actor::Agent { terminal };
        let since = started_at.unwrap_or_else(|| now_millis() - TURN_FALLBACK_MS);
        // A notice already waiting says enough; an agent that wrote on its
        // card this turn has reported, unless it is stuck now.
        let waiting = self.notice_waiting(task);
        let reported = store.reported_since(task.id, me, since).unwrap_or(true);
        let who = self.agent_named(terminal, task);
        let quoted = |text: &str| one_line(text, QUOTED);
        let body = match news {
            AgentNews::Finished { said, .. } if !waiting && !reported => match said.as_deref().map(quoted) {
                Some(said) if !said.is_empty() => format!("{who} ended its turn without reporting. It last said: “{said}”"),
                _ => format!("{who} ended its turn without reporting."),
            },
            AgentNews::Failed { .. } if !waiting => format!("{who} stopped: its turn failed."),
            AgentNews::Blocked { question, .. } if !waiting => match question.as_deref().map(quoted) {
                Some(q) if !q.is_empty() => format!("{who} is stopped on a question: “{q}”"),
                _ => format!("{who} is stopped on a question or a permission prompt."),
            },
            _ => return,
        };
        self.queue_notice(terminal, task, &body);
    }

    /// Whether the runner tells an orchestrator about `terminal`: an agent's
    /// pane, on an open card, in a workspace whose orchestrator is running.
    pub(crate) fn may_tell_orchestrator(&self, terminal: Uuid, task: &Task) -> bool {
        let Ok(row) = self.service.store.get_terminal(terminal) else { return false };
        row.role == TerminalRole::Agent
            && !matches!(task.status, TaskStatus::Done | TaskStatus::Cancelled)
            && self.service.live_orchestrator(task.workspace_id).ok().flatten().is_some_and(|o| self.service.is_running(&o))
    }

    /// Whether a runner notice about `task` waits untold: it says enough.
    pub(crate) fn notice_waiting(&self, task: &Task) -> bool {
        self.service.store.reported_since(task.id, Actor::Runner, i64::MAX).unwrap_or(true)
    }

    /// How a notice names `terminal`'s agent: by its role and ticket, or by
    /// its card.
    pub(crate) fn agent_named(&self, terminal: Uuid, task: &Task) -> String {
        match self.service.store.pane_agent(terminal) {
            Ok(Some(agent)) => format!("The {} on {}", agent.role.as_str(), task.key),
            _ => format!("{}'s agent", task.key),
        }
    }

    /// File the runner's `body` about `terminal` on `task`, for the
    /// orchestrator, and have the pump tell it.
    pub(crate) fn queue_notice(&self, terminal: Uuid, task: &Task, body: &str) {
        let extra = serde_json::json!({ "message": { "to": "the orchestrator", "about": terminal.to_string() } });
        match self.service.store.send_message(task.id, Actor::Runner, body, None, extra) {
            Ok(_) => {
                self.announce_task_changed(task, None, Actor::Runner);
                self.message_queued();
            }
            Err(DomainError::Conflict { what: "typing_off" }) => {}
            Err(e) => tracing::warn!(%terminal, error = %e, "couldn't tell the orchestrator about an agent"),
        }
    }
}

/// The role word of the agent in pane `terminal`, or `agent` for a pane
/// recorded as none.
fn role_of_pane(store: &farcooler_store::Store, terminal: Uuid) -> &'static str {
    match store.pane_agent(terminal) {
        Ok(Some(agent)) => agent.role.as_str(),
        _ => "agent",
    }
}
