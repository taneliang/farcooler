//! Steering capabilities exist only for the lifetime of a native effect. They never advance a
//! workflow, change its candidate, or touch landing. Watching remains a separate read-only path.
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use farcooler_core::{DomainError, Result};
use farcooler_protocol::v1 as pb;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

#[derive(Clone, Copy, Debug)]
pub(crate) enum Control { Pause, Resume, Stop }
pub(crate) type Order = (Control, oneshot::Sender<Result<()>>);
#[derive(Clone)]
struct Live {
    workspace: String,
    item: String,
    tickets: Vec<String>,
    row: pb::Agent,
    send: mpsc::Sender<Order>,
    accepting_messages: bool,
    reach: Reach,
    /// A turn is being read, so `reach` is kept up to date.
    watched: bool,
    /// A message came since the turn's reader last looked at the agent.
    look: bool,
    /// A landing gate holds it stopped (ov-2237).
    held: bool,
}
/// Whether a message can get to the agent now, as its turn's reader last found it (ov-1749).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reach {
    /// It takes a message at its next tool call, or when its turn ends.
    Working,
    /// Its turn is over: a message is typed at its prompt.
    AtPrompt,
    /// Its turn is over, and this keeps a message from being typed.
    Held(&'static str),
}
/// What became of a message by the time its sender is answered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Delivery {
    Queued,
    Delivered,
    /// Still queued, with this in the way.
    Waiting(&'static str),
    /// Never tried again.
    Failed(&'static str),
}
pub(crate) const UNCONFIRMED: &str = "Far Cooler couldn't confirm the agent got it";
pub(crate) const STEP_ENDED: &str = "its step ended first. Send it again to the ticket's current agent";
/// How long a sender waits to hear about a message to an agent at its prompt: under the minute one is typed in, and
/// longer than a slow process read or two.
#[cfg(not(test))]
const ANSWER_WITHIN: std::time::Duration = std::time::Duration::from_secs(45);
#[cfg(test)]
const ANSWER_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

type Settled = oneshot::Sender<Option<&'static str>>;
/// The senders still waiting to hear, by their message's note. Locked inside `LIVE`, never around it.
static SENDERS: LazyLock<Mutex<HashMap<Uuid, Settled>>> = LazyLock::new(Default::default);
/// A sender waiting to hear what became of its message.
pub(crate) struct Sent { note: Uuid, answer: oneshot::Receiver<Option<&'static str>> }
impl Drop for Sent {
    fn drop(&mut self) { SENDERS.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.note); }
}
/// Wait on `note`. Called where it's queued, inside `queue_message`, so nothing settles it first.
pub(crate) fn sent(note: Uuid) -> Sent {
    let (send, answer) = oneshot::channel();
    SENDERS.lock().unwrap_or_else(|e| e.into_inner()).insert(note, send);
    Sent { note, answer }
}
/// `note` was handed to its agent, or wasn't, for this reason.
pub(crate) fn settled(note: Uuid, failure: Option<&'static str>) {
    if let Some(sender) = SENDERS.lock().unwrap_or_else(|e| e.into_inner()).remove(&note) { let _ = sender.send(failure); }
}
pub(crate) fn reached(id: Uuid, reach: Reach) {
    if let Some(agent) = LIVE.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id) {
        (agent.reach, agent.watched, agent.look) = (reach, true, false);
    }
}
/// What the turn's reader last said of the agent: a test sends on this, not on the screen, which a hook that gave up
/// waiting lets the agent draw before the engine has read its turn's end.
#[cfg(test)]
pub(crate) fn reach_now(id: Uuid) -> Option<Reach> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).get(&id).map(|agent| agent.reach)
}
/// Whether a message came that the agent hasn't been looked at for.
pub(crate) fn look_wanted(id: Uuid) -> bool {
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).get(&id).is_some_and(|agent| agent.look)
}
/// What became of a queued message to `id`: at once if the agent is working or takes it, else once that is known or
/// `ANSWER_WITHIN` has passed. "Queued" was once said of every message, delivered or not (ov-1749).
pub(crate) async fn delivery(id: Uuid, mut sent: Sent) -> Delivery {
    let until = tokio::time::Instant::now() + ANSWER_WITHIN;
    loop {
        match sent.answer.try_recv() {
            Ok(None) => return Delivery::Delivered,
            Ok(Some(why)) => return Delivery::Failed(why),
            Err(_) => {}
        }
        let now = LIVE.lock().unwrap_or_else(|e| e.into_inner()).get(&id).map(|a| (a.reach, a.look, a.row.working));
        let late = tokio::time::Instant::now() >= until;
        match now {
            // Unlisted: the step's end settled it just before, unless the store refused the write.
            None => return match sent.answer.try_recv() { Ok(None) => Delivery::Delivered, _ => Delivery::Failed(STEP_ENDED) },
            Some((_, _, false)) => return Delivery::Waiting("it's paused"),
            Some((Reach::Working, false, _)) => return Delivery::Queued,
            Some((Reach::Held(why), ..)) if late => return Delivery::Waiting(why),
            Some(_) if late => return Delivery::Waiting("the runner is busy and hasn't got to its prompt yet"),
            Some(_) => tokio::time::sleep(std::time::Duration::from_millis(50)).await,
        }
    }
}
static LIVE: LazyLock<Mutex<HashMap<Uuid, Live>>> = LazyLock::new(Default::default);

/// Dropped before the private server is reaped, so a stale id can never steer a replacement step.
pub(crate) struct Listed(Uuid);
impl Drop for Listed {
    fn drop(&mut self) {
        let board = workspace(self.0);
        if let Ok(mut live) = LIVE.lock() { live.remove(&self.0); }
        told(board);
    }
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn publish(workspace: &str, item: &str, id: Uuid, harness: &str, model: Option<String>,
    review: bool, tickets: Vec<String>, send: mpsc::Sender<Order>) -> Listed {
    let row = pb::Agent { id: crate::wire::id_bytes(id), terminal_id: Some(crate::wire::id_bytes(id)),
        role: if review { pb::AgentRole::Reviewer } else { pb::AgentRole::Builder } as i32,
        harness: harness.into(), model: model.unwrap_or_default(), title: format!("Engine: {item}"),
        started_at: now_ms(), working: true, ..Default::default() };
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).insert(id, Live { workspace:workspace.into(),item:item.into(),tickets,row,send,accepting_messages:true,reach:Reach::Working,watched:false,look:false,held:false });
    told(workspace.parse().ok());
    Listed(id)
}
/// Who is at work moved: what lists the engine's steps reads them again (ov-2237).
fn told(board: Option<Uuid>) {
    if let Some(board) = board { crate::engine_stuck::announce_agents_moved(board); }
}
pub(crate) fn workspace(id: Uuid) -> Option<Uuid> {
    LIVE.lock().ok()?.get(&id)?.workspace.parse().ok()
}
pub(crate) fn row(id: Uuid) -> Option<pb::Agent> { LIVE.lock().ok()?.get(&id).map(|a| a.row.clone()) }
pub(crate) fn find(workspace: Uuid, item: &str) -> Option<Uuid> {
    LIVE.lock().ok()?.iter().find(|(_, a)| a.workspace == workspace.to_string() && (a.item == item || a.tickets.iter().any(|t| t == item))).map(|(id, _)| *id)
}
/// Serialize queue insertion with the host's last queue check. Keep the live row for watching and
/// controls during quiescence, but never accept a message once that check handed the step off.
pub(crate) fn inbox<T>(id: Uuid, action: impl FnOnce(&mut bool) -> Result<T>) -> Result<T> {
    let mut live = LIVE.lock().unwrap_or_else(|e| e.into_inner());
    let agent = live.get_mut(&id).ok_or(DomainError::Conflict { what:"nobody" })?;
    action(&mut agent.accepting_messages)
}
pub(crate) fn queue_message<T>(id: Uuid, append: impl FnOnce() -> Result<T>) -> Result<T> {
    let queued = inbox(id, |open| {
        if !*open { return Err(DomainError::Conflict { what:"nobody" }); }
        append()
    })?;
    if let Some(agent) = LIVE.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id) { agent.look = agent.watched; }
    Ok(queued)
}
pub(crate) async fn control(id: Uuid, op: Control) -> Result<()> {
    let sender = LIVE.lock().ok().and_then(|live| live.get(&id).map(|a| a.send.clone())).ok_or(DomainError::NotFound)?;
    let (reply, answer) = oneshot::channel();
    sender.send((op, reply)).await.map_err(|_| DomainError::NotFound)?;
    answer.await.map_err(|_| DomainError::OperationFailed)?
}
pub(crate) fn paused(id: Uuid, paused: bool) {
    if let Ok(mut live) = LIVE.lock() && let Some(agent) = live.get_mut(&id) {
        agent.row.working = !paused;
        agent.row.doing_now = if paused { farcooler_protocol::engine_step::PAUSED.into() } else { String::new() };
    }
    told(workspace(id));
}
/// A landing gate stopped, or continued, the agents on `item`: their rows say so (ov-2237).
pub(crate) fn held_for_landing(workspace: &str, item: &str, held: bool) {
    let mut moved = false;
    if let Ok(mut live) = LIVE.lock() {
        for agent in live.values_mut().filter(|a| a.workspace == workspace && a.item == item && a.held != held) {
            agent.held = held;
            moved = true;
        }
    }
    if moved { told(workspace.parse().ok()); }
}
/// A step's row as the plan says it (ov-2237): one the engine lists in Needs You waits on the person, held or not;
/// else one a landing gate holds is paused.
fn shown(agent: &Live, stuck: &[crate::engine_stuck::Stuck]) -> pb::Agent {
    use farcooler_protocol::engine_step;
    let mut row = agent.row.clone();
    if stuck.iter().any(|s| s.workspace == agent.workspace && s.item == agent.item) {
        row.doing_now = engine_step::NEEDS_YOU.into();
    } else if agent.held {
        row.working = false;
        row.doing_now = engine_step::PAUSED_FOR_LANDING.into();
    }
    row
}
/// Add current native agents and the cards needed to resolve their keys. Runtime facts are never stored.
pub(crate) fn annotate(store: &farcooler_store::Store, workspace: Uuid, plan: &mut pb::Plan) -> Result<()> {
    let mut agents: Vec<_> = LIVE.lock().map(|live| live.values().filter(|a| a.workspace == workspace.to_string()).cloned().collect()).unwrap_or_default();
    // No step, no ticket to name: `plan.agents` is asked often (ov-2237).
    if agents.is_empty() { return Ok(()); }
    agents.sort_by_key(|a| (a.row.started_at, a.row.id.clone()));
    let board = store.get_workspace(workspace)?;
    let tasks = store.list_tasks(farcooler_store::TaskScope::Workspace(board.id), None)?;
    let stuck = crate::engine_stuck::list();
    for mut a in agents {
        a.row = shown(&a, &stuck);
        for key in &a.tickets {
            let Some(task) = tasks.iter().find(|t| &t.key == key) else { continue };
            a.row.tickets.push(pb::AgentTicket { task_id:crate::wire::id_bytes(task.id),
                role: if a.row.role == pb::AgentRole::Reviewer as i32 { pb::WorkRole::Review } else { pb::WorkRole::Build } as i32,
                started_at:a.row.started_at });
            if !plan.cards.iter().any(|c| c.task_id.as_ref() == task.id.as_bytes()) {
                plan.cards.push(pb::PlanCard { task_id:crate::wire::id_bytes(task.id),key:task.key.clone(),title:task.title.clone(),
                    status:crate::rpc_plan::pb_status(task.status) });
            }
        }
        plan.agents.push(a.row);
    }
    Ok(())
}

/// Steering belongs to a person who controls the run, or their orchestrator, never a builder or rep.
pub(crate) async fn authorize(svc: &crate::service::Service, peer: &farcooler_transport::Peer,
    pid: Option<i32>, workspace: Uuid) -> Result<()> {
    let person = crate::people::person_of(&svc.store, peer)?;
    if !crate::people::acts_on_runs(&svc.store, &person, workspace)? {
        return Err(DomainError::NotYours { what:"not_lead" });
    }
    match crate::caller_seat::caller_seat(svc, pid).await {
        crate::caller_seat::Seat::Person => Ok(()),
        crate::caller_seat::Seat::Agent(Some(id)) if svc.store.get_terminal(id).is_ok_and(|t|
            t.role == farcooler_store::models::TerminalRole::Orchestrator && t.workspace_id == Some(workspace)) => Ok(()),
        _ => Err(DomainError::ScopeDenied { needed:"orchestrator" }),
    }
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use farcooler_store::models::Actor;
    use farcooler_transport::Handler;
    use std::sync::Arc;

    /// What a sender is told follows what is known of the agent (ov-1749).
    #[tokio::test]
    async fn a_sender_hears_what_became_of_its_message() {
        let id = Uuid::now_v7();
        let (send, _orders) = mpsc::channel(8);
        let listed = publish("w", "ov-1", id, "claude", None, false, vec!["ov-1".into()], send);
        let queue = || queue_message(id, || Ok(sent(Uuid::now_v7()))).unwrap();
        reached(id, Reach::Working);
        let first = queue();
        assert!(look_wanted(id), "a message asks for a look");
        // Until the look is taken, nothing says it's working.
        let (told, ()) = tokio::join!(delivery(id, first), async {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            reached(id, Reach::Working);
        });
        assert_eq!(told, Delivery::Queued);
        for (why, expected) in [(None, Delivery::Delivered), (Some(UNCONFIRMED), Delivery::Failed(UNCONFIRMED))] {
            reached(id, Reach::AtPrompt);
            let next = queue();
            let to = next.note;
            let (told, ()) = tokio::join!(delivery(id, next), async {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                settled(to, why);
            });
            assert_eq!(told, expected);
        }
        let held = queue();
        reached(id, Reach::Held("there's a draft in its box"));
        assert_eq!(delivery(id, held).await, Delivery::Waiting("there's a draft in its box"));
        paused(id, true);
        assert_eq!(delivery(id, queue()).await, Delivery::Waiting("it's paused"));
        paused(id, false);
        let last = queue();
        settled(last.note, Some(STEP_ENDED));
        drop(listed);
        assert_eq!(delivery(id, last).await, Delivery::Failed(STEP_ENDED));
    }

    /// ov-2237: a step's row in the plan says that it waits on the person, as the runner lists it in Needs You with no
    /// terminal, and that a landing gate holds it.
    #[tokio::test]
    async fn engine_rows_say_when_a_step_waits_or_a_landing_check_holds_it() {
        use farcooler_protocol::engine_step;
        let (_dir, svc, repo) = crate::test_support::fixture().await;
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        let task = svc.store.create_task(workspace, "Watch this build", Actor::User).unwrap();
        let id = Uuid::now_v7();
        let (send, _orders) = mpsc::channel(8);
        let _listed = publish(&workspace.to_string(), &task.key, id, "claude", None, false, vec![task.key.clone()], send);
        let watcher = crate::watch::Watcher::new(svc.clone());
        let row = async || {
            let plan = crate::rpc_plan::read_plan(&svc, &watcher, workspace, i64::MIN, true, true).await.unwrap();
            let a = plan.agents.into_iter().find(|a| a.id.as_ref() == id.as_bytes()).unwrap();
            (a.working, a.doing_now)
        };
        let yielding = crate::yielding::Yielding::default();
        // No hold listens here, so stopping and continuing it signals nothing.
        let builder = yielding.builder(crate::yielding::Target::Hold("/nonexistent/row.hold.sock".into()));
        let startup = crate::engine_stuck::Startup::new(&workspace.to_string(), &task.key, "claude");
        startup.observe(true, Some(&builder), None, false, None);
        assert_eq!(row().await, (true, String::new()));

        let gate = yielding.gate();
        startup.observe(true, Some(&builder), None, false, None);
        assert_eq!(row().await, (false, engine_step::PAUSED_FOR_LANDING.into()));
        drop(gate);
        startup.observe(true, Some(&builder), None, false, None);
        assert_eq!(row().await, (true, String::new()));

        startup.observe(true, Some(&builder), Some("Do you want to allow this?"), false, None);
        assert_eq!(row().await, (true, engine_step::NEEDS_YOU.into()));
        startup.observe(true, Some(&builder), None, false, None);
        assert_eq!(row().await, (true, String::new()));

        paused(id, true);
        assert_eq!(row().await, (false, engine_step::PAUSED.into()));

        // `plan.agents` answers the steps alone, and an unchanged answer is only its digest.
        let peer = farcooler_transport::Peer { client_id: None, scope: pb::Scope::Read };
        let rpc = crate::rpc::RpcFactory::new(svc.clone(), watcher.clone(), Arc::new(tokio::sync::Notify::new()), peer);
        let read = async |digest: u64| {
            let request = pb::Request { method: "plan.agents".into(), payload: Some(pb::request::Payload::PlanAgents(
                pb::PlanAgentsRequest { workspace_id: crate::wire::id_bytes(workspace), digest })), ..Default::default() };
            match rpc.handle(request).await.outcome {
                Some(pb::response::Outcome::Result(pb::Result { value: Some(pb::result::Value::PlanAgents(a)) })) => a,
                other => panic!("{other:?}"),
            }
        };
        let first = read(0).await;
        assert_eq!((first.agents.len(), &first.cards[0].key), (1, &task.key));
        let same = read(first.digest).await;
        assert_eq!(same, pb::PlanAgents { digest: first.digest, ..Default::default() });
        assert!(prost::Message::encoded_len(&same) <= 9);
        paused(id, false);
        let moved = read(first.digest).await;
        assert_ne!(moved.digest, first.digest);
        assert!(moved.agents[0].working);
    }

    #[tokio::test]
    async fn engine_rows_name_the_ticket_and_stop_uses_the_live_step_capability() {
        let (_dir, svc, repo) = crate::test_support::fixture().await;
        let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
        let task = svc.store.create_task(workspace, "Steer this build", Actor::User).unwrap();
        let id = Uuid::now_v7();
        let (send, mut inbox) = mpsc::channel(8);
        let listed = publish(&workspace.to_string(), &task.key, id, "codex", Some("codex:test".into()), false, vec![task.key.clone()], send);
        let watcher = crate::watch::Watcher::new(svc.clone());
        let plan = crate::rpc_plan::read_plan(&svc, &watcher, workspace, i64::MIN, true, true).await.unwrap();
        let agent = plan.agents.iter().find(|a| a.id.as_ref() == id.as_bytes()).unwrap();
        assert_eq!(agent.tickets[0].task_id.as_ref(), task.id.as_bytes());
        assert!(plan.cards.iter().any(|c| c.key == task.key));
        let peer = farcooler_transport::Peer { client_id:None, scope:pb::Scope::HostAdmin };
        let request = pb::Request { method:"agent.stop".into(), payload:Some(pb::request::Payload::AgentStop(pb::AgentStop {
            agent_id:crate::wire::id_bytes(id), reason:None, actor:"manager".into() })), ..Default::default() };
        let rpc = crate::rpc::RpcFactory::new(svc.clone(), watcher.clone(), Arc::new(tokio::sync::Notify::new()), peer.clone());
        let steering_request = |method: &str| pb::Request { method:method.into(), target_resource_id:Some(crate::wire::id_bytes(workspace)),
            payload:Some(pb::request::Payload::WorkflowCommand(pb::WorkflowCommand { schema:1,json:serde_json::json!({"item":task.key}).to_string() })),
            ..Default::default() };
        let changing = async {
            for method in ["workflow.pause", "workflow.resume"] {
                let reply = rpc.handle(steering_request(method)).await;
                assert!(matches!(reply.outcome, Some(pb::response::Outcome::Result(_))), "{reply:?}");
            }
        };
        let receiving = async {
            for expected in [Control::Pause, Control::Resume] {
                let (op, reply) = inbox.recv().await.unwrap();
                assert_eq!(std::mem::discriminant(&op), std::mem::discriminant(&expected));
                reply.send(Ok(())).unwrap();
            }
        };
        tokio::join!(changing, receiving);
        let read = crate::rpc::RpcFactory::new(svc.clone(), watcher.clone(), Arc::new(tokio::sync::Notify::new()),
            farcooler_transport::Peer { scope:pb::Scope::Read, ..peer.clone() });
        assert!(matches!(read.handle(steering_request("workflow.pause")).await.outcome, Some(pb::response::Outcome::Error(_))));
        let stopping = crate::rpc_agent_stop::dispatch(&svc, &watcher, &peer, None, request);
        let consume = async {
            let (op, reply) = inbox.recv().await.unwrap();
            assert!(matches!(op, Control::Stop));
            reply.send(Ok(())).unwrap();
        };
        let (result, ()) = tokio::join!(stopping, consume);
        assert!(matches!(result.unwrap(), pb::result::Value::Agent(a) if !a.working && a.stop_asked_at.is_some()));
        // A member who doesn't control this workspace, and a read-only connection, cannot steer it.
        svc.store.set_member("alice", "Alice", &["alice-phone".into()]).unwrap();
        let peer = farcooler_transport::Peer { client_id:Some("alice-phone".into()),scope:pb::Scope::Control };
        assert!(authorize(&svc, &peer, None, workspace).await.is_err());
        drop(listed);
        let mut plan = pb::Plan::default();
        annotate(&svc.store, workspace, &mut plan).unwrap();
        assert!(plan.agents.is_empty());
        assert!(control(id, Control::Resume).await.is_err(), "a stale step cannot reach a replacement");
        let second = svc.store.create_task(workspace, "Another group member", Actor::User).unwrap();
        let (send, _inbox) = mpsc::channel(8);
        let group = Uuid::now_v7();
        let _group = publish(&workspace.to_string(), "group-gate", group, "claude", None, true,
            vec![task.key, second.key.clone()], send);
        let mut plan = pb::Plan::default();
        annotate(&svc.store, workspace, &mut plan).unwrap();
        assert_eq!(plan.agents[0].tickets.len(), 2);
        assert_eq!(find(workspace, &second.key), Some(group));
        assert_eq!(plan.agents[0].role, pb::AgentRole::Reviewer as i32);
    }
}
