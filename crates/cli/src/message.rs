//! `farcooler message <to> <text>` (ov-455, ov-872): an agent tells its
//! orchestrator, and the orchestrator tells the agent working a ticket.
//!
//! The runner queues the message and types it into the recipient's box when
//! it's safe, tagged with who it's from (`[from the builder on ov-505] PR is
//! up`): a claude
//! working takes it into its own queue, a codex between turns. It is told
//! once, in order, and waits through a restart. See
//! `farcooler_daemon::watch::answer_wake::messages`.
//!
//! The sender is the pane's `FARCOOLER_ACTOR`, its card `FARCOOLER_TASK`, and
//! its board `FARCOOLER_WORKSPACE`, so an agent Far Cooler started needs no
//! flag: `farcooler message orchestrator "PR is up: #123"`.

use clap::Args;
use farcooler_protocol::capability;
use farcooler_protocol::v1::{self as pb, request, result};

use crate::tasks::{self, actor_for, board_for};
use crate::workspaces::WORKSPACE_ENV;
use crate::{Fallible, connect_to, expect_value, req, with};

/// `farcooler message`'s arguments.
#[derive(Debug, Clone, Args)]
pub(crate) struct MessageArgs {
    /// Who it's for: `orchestrator`, a ticket by its card's key (the agent
    /// working it), or a person's rep as `rep:<handle>`. An agent may only
    /// message its orchestrator.
    to: String,
    /// The message, one line of at most 400 characters. Put `--` before one
    /// that starts with a dash.
    text: String,
    /// Which board the names are on: a workspace by name or task prefix. Read
    /// from FARCOOLER_WORKSPACE in a pane.
    #[arg(long)]
    workspace: Option<String>,
    /// Which repository's board, when two have the workspace's name.
    #[arg(long)]
    repo: Option<String>,
    /// The card this message is about, for a sender with no pane: read from
    /// FARCOOLER_TASK when not given.
    #[arg(long)]
    task: Option<String>,
    /// Who this is from: `user`, `manager`, or `agent:<terminal id>`. Read
    /// from FARCOOLER_ACTOR when not given, and `user` when neither says.
    #[arg(long)]
    actor: Option<String>,
}

/// `farcooler message`, on a connected runner.
pub(crate) async fn message(runner: Option<&str>, args: MessageArgs, json: bool) -> Fallible {
    let mut link = connect_to(runner).await?;
    let var = |name: &str| std::env::var(name).ok();
    let pane = Pane { actor: var(ACTOR_ENV), workspace: var(WORKSPACE_ENV), task: var(farcooler_core::pane_env::TASK) };
    let sent = send(&mut link, args, pane).await?;
    // JSON is printed whatever became of it. One that wasn't delivered still fails the command.
    if json { println!("{}", sent_json(&sent)); }
    let line = sent_line(&sent)?;
    if !json { println!("{line}"); }
    Ok(())
}

/// What the pane the CLI runs in says about it: `FARCOOLER_ACTOR`,
/// `FARCOOLER_WORKSPACE` and `FARCOOLER_TASK`.
pub(crate) struct Pane {
    pub(crate) actor: Option<String>,
    pub(crate) workspace: Option<String>,
    pub(crate) task: Option<String>,
}

const ACTOR_ENV: &str = farcooler_core::pane_env::ACTOR;

/// `farcooler message` on `link`, from `pane`: what the runner answered.
pub(crate) async fn send<L: tasks::DispatchLink>(
    link: &mut L,
    args: MessageArgs,
    pane: Pane,
) -> Result<pb::MessageSent, Box<dyn std::error::Error>> {
    if !link.capabilities().iter().any(|c| c == capability::AGENT_MESSAGES) {
        return Err("this runner's Far Cooler can't pass messages yet. update it and try again".into());
    }
    let actor = actor_for(sender(args.actor.as_deref(), pane.actor.as_deref())?.or(pane.actor.as_deref()))?;
    let board = board_for(link, args.repo.as_deref(), args.workspace.as_deref(), pane.workspace).await?;
    let task = args.task.or(pane.task).unwrap_or_default();
    let mut r = with(
        req("message.send"),
        request::Payload::MessageSend(pb::MessageSend {
            to: args.to.trim().to_string(),
            text: args.text,
            actor: actor.to_string(),
            task,
            workspace_id: workspace_of(link, &board).await?,
        }),
    );
    r.required_capabilities.push(capability::AGENT_MESSAGES.to_string());
    let answer = link.call(r).await.map_err(refused)?;
    let result::Value::MessageSent(sent) = expect_value(answer.value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    Ok(sent)
}

/// The board's workspace, or with none named, its repository's Main, as
/// `task create` and `plan` take it: an orchestrator outside its pane names
/// only `--repo`.
pub(crate) async fn workspace_of<L: tasks::DispatchLink>(link: &mut L, board: &tasks::Board) -> Result<bytes::Bytes, Box<dyn std::error::Error>> {
    if let Some(ws) = &board.workspace {
        return Ok(ws.id.clone());
    }
    let main = crate::workspaces::workspaces_on(link, Some(board.repository)).await?.into_iter().find(|w| w.is_main);
    Ok(main.map(|w| w.id).unwrap_or_default())
}

/// Who a message is from: `--actor`, unless this is an agent's pane
/// (`FARCOOLER_ACTOR=agent:…`), where only the pane's own name is taken. An
/// agent that names another sender, the orchestrator to get past the hub
/// rule, or a person, is refused rather than believed. A guardrail against
/// a mistake, not a boundary: the variable itself can be set by anything in
/// the pane (`message_send` in the daemon says the same).
pub(crate) fn sender<'a>(given: Option<&'a str>, pane: Option<&'a str>) -> Result<Option<&'a str>, Box<dyn std::error::Error>> {
    match (given, pane) {
        (Some(named), Some(own)) if own.starts_with("agent:") && named != own => {
            Err("an agent's pane messages as itself: leave out --actor".into())
        }
        (Some(named), _) => Ok(Some(named)),
        (None, _) => Ok(None),
    }
}

/// What's printed once it's sent: `Err` for one that wasn't delivered, so the command fails too (ov-1749).
pub(crate) fn sent_line(sent: &pb::MessageSent) -> Result<String, String> {
    use pb::MessageDelivery as Delivery;
    let (to, on) = (&sent.recipient, &sent.task_key);
    match sent.delivery() {
        Delivery::Delivered => return Ok(format!("delivered to {to}, on {on}")),
        Delivery::Waiting => return Err(format!(
            "not delivered to {to}, on {on}, yet: {}. it's kept, and goes in if that changes, so don't send it again", sent.detail)),
        Delivery::Failed => return Err(format!("not delivered to {to}, on {on}: {}", sent.detail)),
        Delivery::Queued | Delivery::Unspecified => {}
    }
    Ok(if sent.recipient.ends_with("'s engine agent") {
        format!("queued for {to}, on {on}. it receives this before its next tool where supported, or when it's next at its prompt. undelivered direction is recorded on the ticket")
    } else {
        format!("queued for {to}, on {on}. it's typed in when it's ready")
    })
}

/// What `--json` prints once it's sent: what became of it in `delivery`, and why in `detail`.
pub(crate) fn sent_json(sent: &pb::MessageSent) -> serde_json::Value {
    use pb::MessageDelivery as Delivery;
    let mut said = serde_json::json!({ "task": sent.task_key, "to": sent.recipient });
    let word = match sent.delivery() {
        Delivery::Unspecified => None,
        Delivery::Queued => Some("queued"),
        Delivery::Delivered => Some("delivered"),
        Delivery::Waiting => Some("waiting"),
        Delivery::Failed => Some("failed"),
    };
    if let Some(word) = word { said["delivery"] = word.into(); }
    if !sent.detail.is_empty() { said["detail"] = sent.detail.as_str().into(); }
    said
}

/// This CLI's line for a refusal the runner named, in clap's style.
pub(crate) fn said_about(what: &str) -> Option<&'static str> {
    Some(match what {
        "hub" => "an agent messages its orchestrator, not another agent: send it to `orchestrator`",
        "self" => "that's you. message the agent on a ticket by its key",
        "nobody" => "no agent is working that ticket. start one with `farcooler workflow start`",
        "to" => "there's no ticket with that key on this board",
        "in_pane" => "couldn't tell whether a person or an agent ran this in its pane, so nothing was sent. run it from outside Far Cooler's panes, or from far cooler in your browser",
        "no_task" => "this pane works no card, so there's nowhere to file the message. name one with --task",
        "too_long" => "that message is over 400 characters. put the detail in a note or a report, and send its path",
        "flood" => "too many messages are waiting for them, or you've sent them 30 in the last hour. wait for an answer",
        "typing_off" => "this board doesn't let Far Cooler type into panes. turn on waking agents in its settings",
        "workspace" => "say which board with --workspace",
        "text" => "the message is empty",
        "not_lead" => "only this board's lead talks to its orchestrator. go through your rep: `farcooler message rep:<your handle> \"…\"`",
        "no_rep" => "they have no rep running on this board. start one with `farcooler rep <handle>`",
        "actor" => "a person's device sends as that person: leave out --actor",
        _ => return None,
    })
}

/// A refused message, in this CLI's words when the runner named why.
fn refused(e: farcooler_transport::ClientError) -> Box<dyn std::error::Error> {
    if let farcooler_transport::ClientError::Daemon { code, what, .. } = &e
        && let Some(said) = said_about(what)
    {
        return Box::new(tasks::Refused::naming(said.to_string(), *code, what.clone()));
    }
    Box::new(e)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_queued_message_says_where_it_went() {
        let sent = pb::MessageSent { note_id: Default::default(), task_key: "ov-4".into(), recipient: "the builder on ov-4".into(), ..Default::default() };
        assert_eq!(sent_line(&sent).unwrap(), "queued for the builder on ov-4, on ov-4. it's typed in when it's ready");
        assert_eq!(sent_json(&sent).to_string(), r#"{"task":"ov-4","to":"the builder on ov-4"}"#);
    }

    /// A message to an engine agent says what became of it, and only one that's really queued says "queued" (ov-1749).
    #[test]
    fn a_message_to_an_engine_agent_says_what_became_of_it() {
        let sent = |delivery: pb::MessageDelivery, detail: &str| pb::MessageSent { task_key: "ov-4".into(),
            recipient: "ov-4's engine agent".into(), delivery: delivery as i32, detail: detail.into(), ..Default::default() };
        let line = |delivery, detail| sent_line(&sent(delivery, detail));
        assert!(line(pb::MessageDelivery::Queued, "").unwrap().starts_with("queued for ov-4's engine agent, on ov-4"));
        assert_eq!(line(pb::MessageDelivery::Delivered, "").unwrap(), "delivered to ov-4's engine agent, on ov-4");
        let waiting = line(pb::MessageDelivery::Waiting, "there's a draft in its box").unwrap_err();
        assert!(waiting.starts_with("not delivered to ov-4's engine agent, on ov-4, yet: there's a draft in its box."), "{waiting}");
        let failed = line(pb::MessageDelivery::Failed, "its step ended first").unwrap_err();
        assert_eq!(failed, "not delivered to ov-4's engine agent, on ov-4: its step ended first");
        assert!(!waiting.contains("queued") && !failed.contains("queued"));
        let json = sent_json(&sent(pb::MessageDelivery::Failed, "its step ended first"));
        assert_eq!((&json["delivery"], &json["detail"]), (&"failed".into(), &"its step ended first".into()));
    }

    /// Every word the runner's `message_send` refuses with has a line here.
    #[test]
    fn every_refusal_has_a_line() {
        let people = ["not_lead", "no_rep", "actor"];
        for what in ["hub", "self", "nobody", "to", "no_task", "too_long", "flood", "typing_off", "workspace", "text", "in_pane"].into_iter().chain(people) {
            let said = said_about(what).unwrap_or_else(|| panic!("no line for {what}"));
            assert!(!said.ends_with('.') && said.chars().next().is_some_and(char::is_lowercase), "{said}");
        }
    }

    /// An answer refused `in_pane` (ov-630) says so, not that the card moved.
    #[test]
    fn an_answer_refused_in_pane_says_so() {
        let conflict = farcooler_transport::ClientError::Daemon {
            code: pb::ErrorCode::ResourceConflict as i32,
            retryable: false,
            message: String::new(),
            what: "in_pane".into(),
        };
        let said = tasks::refusal(conflict, "x").to_string();
        assert!(said.starts_with("couldn't tell whether a person or an agent ran this"), "{said}");
    }

    /// A rep's pane refused a write (`rep_messenger`, ov-527) is told so in
    /// plain words, by `plan`, `task` and `workspace` commands
    /// alike, never as a stale read; a bare conflict still reads as one.
    #[test]
    fn a_reps_refusal_is_said_plainly() {
        let conflict = |what: &str| farcooler_transport::ClientError::Daemon {
            code: pb::ErrorCode::ResourceConflict as i32,
            retryable: false,
            message: String::new(),
            what: what.into(),
        };
        let said = tasks::said_about("rep_messenger").expect("a line");
        assert!(said.starts_with("a rep only carries messages"), "{said}");
        assert_eq!(tasks::refusal(conflict("rep_messenger"), "x").to_string(), said);
        assert_eq!(crate::workspaces::workspace_refused(conflict("rep_messenger"), "x", "x").to_string(), said);
        assert!(tasks::refusal(conflict(""), "x").to_string().starts_with("this task changed"));
    }

    /// In an agent's pane `--actor` can't name anyone else: not the
    /// orchestrator, not a person. Its own name, or none, is taken; outside
    /// an agent's pane `--actor` is as given.
    #[test]
    fn an_agent_cannot_message_as_someone_else() {
        let pane = Some("agent:01a0dad0-afd0-7bd1-9d62-3d125ede9ae2");
        for other in ["manager", "user", "agent:01a0dad0-afd0-7bd1-9d62-000000000000"] {
            assert!(sender(Some(other), pane).is_err(), "{other}");
        }
        assert_eq!(sender(pane, pane).unwrap(), pane);
        assert_eq!(sender(None, pane).unwrap(), None);
        assert_eq!(sender(Some("manager"), Some("manager")).unwrap(), Some("manager"));
        assert_eq!(sender(Some("user"), None).unwrap(), Some("user"));
    }

    /// A runner that answers every read and records what it's sent.
    struct Runner(Vec<pb::Request>);

    impl tasks::DispatchLink for Runner {
        fn capabilities(&self) -> Vec<String> {
            ["workstreams", "tasks", capability::AGENT_MESSAGES].map(String::from).to_vec()
        }
        async fn call(&mut self, req: pb::Request) -> Result<pb::Result, farcooler_transport::ClientError> {
            let value = match req.method.as_str() {
                "workspace.list" => result::Value::WorkspaceList(pb::WorkspaceList {
                    items: vec![pb::Workspace { id: crate::id_bytes(WS), repository_id: crate::id_bytes(WS), is_main: true, ..Default::default() }],
                }),
                "message.send" => result::Value::MessageSent(pb::MessageSent::default()),
                other => panic!("message sent {other}, which this fake doesn't expect"),
            };
            self.0.push(req);
            Ok(pb::Result { value: Some(value) })
        }
    }

    const WS: uuid::Uuid = uuid::Uuid::from_u128(0x0202);

    fn args(line: &str) -> MessageArgs {
        use clap::Parser;
        let cli = crate::Cli::try_parse_from(line.split_whitespace()).unwrap();
        let crate::Command::Message(args) = cli.command else { panic!("not message") };
        args
    }

    /// The real command, in an agent's pane, with `--actor user`: refused,
    /// and nothing is sent to be queued. Its own name goes through.
    #[tokio::test]
    async fn the_command_in_an_agents_pane_refuses_another_actor() {
        let agent = "agent:01a0dad0-afd0-7bd1-9d62-3d125ede9ae2";
        let pane = || Pane { actor: Some(agent.into()), workspace: Some(WS.to_string()), task: Some("ov-1".into()) };
        let mut link = Runner(Vec::new());
        let refused = send(&mut link, args("farcooler message orchestrator hi --actor user"), pane()).await;
        assert!(refused.is_err(), "an agent sent as the owner");
        assert!(!link.0.iter().any(|r| r.method == "message.send"), "something was sent to be queued");
        send(&mut link, args("farcooler message orchestrator hi"), pane()).await.unwrap();
        let sent: Vec<_> = link.0.iter().filter_map(|r| match &r.payload {
            Some(request::Payload::MessageSend(m)) => Some(m.actor.clone()),
            _ => None,
        }).collect();
        assert_eq!(sent, [agent]);
    }

    /// The agent's own line parses: the destination and the text, in order.
    #[test]
    fn the_agents_line_parses() {
        use clap::Parser;
        let cli = crate::Cli::try_parse_from(["farcooler", "message", "orchestrator", "PR is up"]).unwrap();
        let crate::Command::Message(args) = cli.command else { panic!("not message") };
        assert_eq!((args.to.as_str(), args.text.as_str()), ("orchestrator", "PR is up"));
    }
}
