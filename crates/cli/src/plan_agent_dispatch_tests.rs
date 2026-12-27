//! `agent dispatch` (ov-962), against a fake runner.

use clap::Parser;
use farcooler_protocol::capability;
use farcooler_protocol::v1::result;
use farcooler_transport::ClientError;
use serde_json::json;
use uuid::Uuid;

use super::super::{AgentCmd, Session, run_in};
use super::*;
use crate::id_bytes;

const REPO: Uuid = Uuid::from_u128(0x0101);
const WORKSPACE: Uuid = Uuid::from_u128(0x0202);

fn task(n: u128, key: &str, status: pb::TaskStatus) -> pb::Task {
    pb::Task {
        id: id_bytes(Uuid::from_u128(0x1000 + n)),
        key: key.into(),
        title: format!("Title of {key}"),
        status: status as i32,
        workspace_id: id_bytes(WORKSPACE),
        repository_id: id_bytes(REPO),
        ..Default::default()
    }
}

/// A runner with three cards, the first done; it answers a dispatch's reads
/// and records what it was sent.
struct Runner {
    capabilities: Vec<String>,
    sent: Vec<pb::Request>,
    /// What the engine holds, as `workflow get` answers it: `None` is a runner with no engine.
    engine: Option<serde_json::Value>,
    /// The engine's answer to a start: `None` accepts it.
    refuse_start: Option<serde_json::Value>,
    /// `workflow get` fails, as for a seat the engine turns away.
    engine_unanswered: bool,
    /// `workflow.start` fails with this code, as the runner refuses a taken branch or name (ov-967).
    start_error: Option<pb::ErrorCode>,
    /// The `what` a refused Start names.
    start_word: &'static str,
}

fn runner() -> Runner {
    let caps = ["workstreams", "tasks", capability::BOARD_PLAN, capability::BOARD_LINE];
    Runner { capabilities: caps.map(String::from).to_vec(), sent: Vec::new(), engine: None, refuse_start: None, engine_unanswered: false, start_error: None, start_word: "" }
}

fn items() -> Vec<pb::Task> {
    vec![task(1, "ov-1", pb::TaskStatus::Done), task(2, "ov-2", pb::TaskStatus::Todo), task(3, "ov-3", pb::TaskStatus::Backlog)]
}

impl DispatchLink for Runner {
    fn capabilities(&self) -> Vec<String> {
        self.capabilities.clone()
    }
    async fn call(&mut self, req: pb::Request) -> Result<pb::Result, ClientError> {
        let (method, payload) = (req.method.clone(), req.payload.clone());
        self.sent.push(req);
        if method == "workflow.get" && self.engine_unanswered {
            return Err(ClientError::Closed);
        }
        if let Some(code) = self.start_error.filter(|_| method == "workflow.start") {
            return Err(ClientError::Daemon { code: code as i32, retryable: false, message: String::new(), what: self.start_word.into() });
        }
        let value = match (method.as_str(), payload) {
            ("workflow.get", _) => result::Value::WorkflowReply(pb::WorkflowReply {
                schema: 1,
                json: self.engine.clone().expect("the engine was asked about").to_string(),
            }),
            ("workflow.start", _) => result::Value::WorkflowReply(pb::WorkflowReply {
                schema: 1,
                json: match &self.refuse_start {
                    Some(why) => json!({"schema":1,"receipt":{"result":{"Err":why}}}),
                    None => json!({"schema":1,"receipt":{"result":{"Ok":null}}}),
                }
                .to_string(),
            }),
            ("task.list", _) => result::Value::TaskList(pb::TaskList { next_page_after: None, items: items(), reads: None, ..Default::default() }),
            ("task.get_by_key", _) => result::Value::TaskList(pb::TaskList { next_page_after: None, items: vec![], reads: None, ..Default::default() }),
            ("repository.list", _) => result::Value::RepositoryList(pb::RepositoryList {
                items: vec![pb::Repository { id: id_bytes(REPO), display_name: "overnight".into(), ..Default::default() }],
            }),
            (other, _) => panic!("agent dispatch sent {other}, which this fake doesn't expect"),
        };
        Ok(pb::Result { value: Some(value) })
    }
}

impl Runner {
    fn methods(&self) -> Vec<&str> {
        self.sent.iter().map(|r| r.method.as_str()).collect()
    }
}

fn the_board() -> Board {
    Board {
        repository: REPO,
        workspace: Some(pb::Workspace { id: id_bytes(WORKSPACE), repository_id: id_bytes(REPO), ..Default::default() }),
        has_workspaces: true,
    }
}

fn parsed(args: &str) -> AgentCmd {
    let argv = format!("farcooler agent dispatch {args} --workspace main");
    let cmd = crate::Cli::try_parse_from(argv.split_whitespace().map(String::from).collect::<Vec<_>>())
        .map(|cli| match cli.command {
            crate::Command::Agent(a) => a.cmd,
            _ => panic!("not agent"),
        })
        .unwrap_or_else(|e| panic!("{argv}: {e}"));
    assert!(matches!(cmd, AgentCmd::Dispatch(_)));
    cmd
}

async fn say(link: &mut Runner, args: &str) -> Result<String, Failed> {
    run_in(link, &the_board(), parsed(args), "manager", false, &Session::default()).await
}

/// What `workflow get` says of a board whose cards are `held` (key, source, phase).
fn engine(held: &[(&str, &str, &str)]) -> serde_json::Value {
    let items: serde_json::Map<String, serde_json::Value> = held
        .iter()
        .map(|(key, source, phase)| {
            (key.to_string(), json!({"definition": {"source": source}, "phase": phase, "run": format!("run-{key}"), "pin": format!("pin-{key}")}))
        })
        .collect();
    json!({"schema":1,"configuration":{"pin":"wf1:published"},"state":{"revision":7,"epoch":1,"items":items}})
}

fn with_engine(held: &[(&str, &str, &str)]) -> Runner {
    let mut link = runner();
    link.capabilities.push(capability::WORKFLOW_COMMANDS.into());
    link.engine = Some(engine(held));
    link
}

fn starts(link: &Runner) -> Vec<serde_json::Value> {
    link.sent
        .iter()
        .filter(|r| r.method == "workflow.start")
        .map(|r| {
            let Some(farcooler_protocol::v1::request::Payload::WorkflowCommand(c)) = &r.payload else { panic!("no payload") };
            serde_json::from_str(&c.json).unwrap()
        })
        .collect()
}

/// A builder on tracked tickets is one Start, under the published pin and the first item's own run and pin, with
/// the rest following it (ov-970): one agent, one branch, one pull request. No worktree is made and no pane is
/// opened: the engine hands the tickets to a worker.
#[tokio::test]
async fn a_builder_on_tracked_tickets_goes_through_one_start() {
    let held = [("ov-2", "ticket/v1", "WaitingApproval"), ("ov-3", "ticket/v1", "WaitingApproval")];
    let mut link = with_engine(&held);
    let said = say(&mut link, "--role builder --ticket ov-2 --ticket ov-3").await.unwrap();
    let sent = starts(&link);
    assert_eq!(sent.len(), 1, "{:?}", link.methods());
    assert_eq!((sent[0]["item"].as_str(), sent[0]["run"].as_str(), sent[0]["pin"].as_str(), sent[0]["start_pin"].as_str()), (Some("ov-2"), Some("run-ov-2"), Some("pin-ov-2"), Some("wf1:published")));
    assert_eq!((sent[0]["mutation"]["revision"].as_u64(), sent[0]["mutation"]["epoch"].as_u64()), (Some(7), Some(1)));
    assert_eq!(sent[0]["with"], json!(["ov-3"]));
    for method in ["terminal.create", "worktree.create", "task.update", "task.set_status"] {
        assert!(!link.methods().contains(&method), "{method} was sent: {:?}", link.methods());
    }
    assert!(said.starts_with("The engine is starting ov-2 and ov-3 together, as one run."), "{said}");
    // One ticket is a run of its own, and says nothing of followers.
    let mut link = with_engine(&held[..1]);
    say(&mut link, "--role builder --ticket ov-2").await.unwrap();
    assert!(starts(&link)[0].get("with").is_none());
    // A ticket already following a run isn't free to start, and a closed one is pointed at reopen (ov-968).
    let mut link = with_engine(&held);
    link.engine.as_mut().unwrap()["state"]["items"]["ov-3"]["follows"] = json!("ov-9");
    let said = say(&mut link, "--role builder --ticket ov-2 --ticket ov-3").await.unwrap_err().to_string();
    // It names the run it follows and what to do about it there (ov-970 review).
    assert!(said.starts_with("ov-3 follows ov-9's run, so it can't be dispatched."), "{said}");
    assert!(said.contains("farcooler workflow send-back ") && said.contains(" ov-9 ") && said.contains("farcooler workflow cancel "), "{said}");
    // A refusal that one of several tickets caused is said of all of them, so the orchestrator looks at each.
    let mut link = with_engine(&held);
    link.refuse_start = Some(json!("Resource"));
    let said = say(&mut link, "--role builder --ticket ov-2 --ticket ov-3").await.unwrap_err().to_string();
    assert!(said.starts_with("The engine didn't start ov-2 and ov-3: "), "{said}");
    assert!(said.contains("`farcooler task block ov-2 --on <key> --clear`") && said.contains("`farcooler task block ov-3 --on <key> --clear`"), "{said}");
    let mut link = with_engine(&[("ov-2", "ticket/v1", "Done")]);
    let said = say(&mut link, "--role builder --ticket ov-2").await.unwrap_err().to_string();
    assert!(said.contains("Reopen it with `farcooler workflow reopen "), "{said}");
}

/// Nothing starts when any ticket can't: a mix, a ticket with a run, a closed one, a reviewer, no
/// published workflow, and the engine's own refusal (which names what already started).
#[tokio::test]
async fn nothing_starts_that_the_engine_cannot_take() {
    let mixed = [("ov-2", "ticket/v1", "WaitingApproval")];
    let mut link = with_engine(&mixed);
    let said = say(&mut link, "--role builder --ticket ov-2 --ticket ov-3").await.unwrap_err().to_string();
    assert!(said.starts_with("ov-3 isn't tracked by the engine"), "{said}");
    let mut link = with_engine(&[("ov-2", "configured-coding/v1", "Running")]);
    let said = say(&mut link, "--role builder --ticket ov-2").await.unwrap_err().to_string();
    assert!(said.starts_with("ov-2 already has a run under the engine"), "{said}");
    let mut link = with_engine(&[("ov-2", "ticket/v1", "Done")]);
    let said = say(&mut link, "--role builder --ticket ov-2").await.unwrap_err().to_string();
    assert!(said.starts_with("ov-2 has closed under the engine"), "{said}");
    let mut link = with_engine(&mixed);
    let said = say(&mut link, "--role reviewer --ticket ov-2").await.unwrap_err().to_string();
    assert!(said.starts_with("A reviewer can't be dispatched on a tracked ticket"), "{said}");
    let mut link = with_engine(&mixed);
    link.engine.as_mut().unwrap()["configuration"] = serde_json::Value::Null;
    let said = say(&mut link, "--role builder --ticket ov-2").await.unwrap_err().to_string();
    assert!(said.starts_with("This board has no published workflow"), "{said}");
    let mut link = with_engine(&mixed);
    link.refuse_start = Some(json!("Resource"));
    let said = say(&mut link, "--role builder --ticket ov-2").await.unwrap_err().to_string();
    assert!(said.starts_with("The engine didn't start ov-2: something else holds what it needs, or a subagent still works it or it has a block."), "{said}");
    // What to do about the second (ov-965): the commands that settle each.
    assert!(said.contains("`farcooler agent end <agent> --verdict stopped`") && said.contains("`farcooler task block ov-2 --on <key> --clear`"), "{said}");
    for m in ["terminal.create", "worktree.create"] {
        assert!(!link.methods().contains(&m), "{:?}", link.methods());
    }
    // A runner that knows what holds it says so, and that sentence is what's shown (ov-1220).
    let mut link = with_engine(&mixed);
    link.refuse_start = Some(json!({"Held": "A run would hold these for good, so it waits until they're settled: ov-2 waits on ov-1; \
        clear that with `farcooler task block ov-2 --on ov-1 --clear`. Then start it again."}));
    let said = say(&mut link, "--role builder --ticket ov-2").await.unwrap_err().to_string();
    assert_eq!(said, "The engine didn't start ov-2. A run would hold these for good, so it waits until they're settled: ov-2 waits on ov-1; \
        clear that with `farcooler task block ov-2 --on ov-1 --clear`. Then start it again.");
}

/// A flag a start can't honor is named and refused, not dropped with an exit of 0 (ov-962 B3). Nothing starts.
#[tokio::test]
async fn a_flag_the_engine_would_drop_is_named() {
    let held = [("ov-2", "ticket/v1", "WaitingApproval")];
    let mut link = with_engine(&held);
    let said = say(&mut link, "--role builder --ticket ov-2 --worktree lane --title Phones").await.unwrap_err().to_string();
    assert!(said.contains("--worktree and --title would be ignored"), "{said}");
    assert!(said.ends_with("Leave them out and dispatch again."), "{said}");
    assert!(starts(&link).is_empty(), "{:?}", link.methods());
    let mut link = with_engine(&held);
    let said = say(&mut link, "--role builder --ticket ov-2 --new lane --branch b --base main").await.unwrap_err().to_string();
    assert!(said.contains("so --base would be ignored. Leave it out"), "{said}");
}

/// A ticket that has closed is in the engine's archive, not its items, from the step after it closes.
#[tokio::test]
async fn a_closed_ticket_in_the_archive_is_not_dispatched_to_a_pane() {
    let mut link = with_engine(&[("ov-9", "ticket/v1", "WaitingApproval")]);
    link.engine.as_mut().unwrap()["state"]["archive"] = json!({"ov-2": {"phase": "Done", "candidate": null}});
    let said = say(&mut link, "--role builder --ticket ov-2 --worktree lane").await.unwrap_err().to_string();
    assert!(said.starts_with("ov-2 has closed under the engine"), "{said}");
    assert!(!link.methods().contains(&"terminal.create"), "{:?}", link.methods());
}

/// A start the board moved under is read and sent once more, and a second miss is worded.
#[tokio::test]
async fn a_start_the_board_moved_under_is_sent_again_once() {
    let mut link = with_engine(&[("ov-2", "ticket/v1", "WaitingApproval")]);
    link.refuse_start = Some(json!("Stale"));
    let said = say(&mut link, "--role builder --ticket ov-2").await.unwrap_err().to_string();
    assert_eq!(starts(&link).len(), 2, "one retry");
    assert!(said.starts_with("The engine didn't start ov-2: the board moved while it was starting."), "{said}");
    // A runner with only an earlier read to give is not sent the same start again (ov-2162).
    let mut link = with_engine(&[("ov-2", "ticket/v1", "WaitingApproval")]);
    link.refuse_start = Some(json!("Stale"));
    link.engine.as_mut().unwrap()["age_ms"] = json!(600);
    let said = say(&mut link, "--role builder --ticket ov-2").await.unwrap_err().to_string();
    assert_eq!((said.as_str(), starts(&link).len()), (farcooler_client::plan_json::STILL_READING, 1));
}

/// ov-966: the published workflow with a build step that lists the models it may run with.
fn with_models(held: &[(&str, &str, &str)], models: serde_json::Value) -> Runner {
    let mut link = with_engine(held);
    link.engine.as_mut().unwrap()["configuration"]["definition"] = json!({"models": models});
    link
}

/// ov-966: `--harness` on tracked tickets is the orchestrator's model pick for the build step, sent with each
/// Start. Left out, nothing is picked and each run takes the step's default.
#[tokio::test]
async fn harness_on_tracked_tickets_picks_the_build_steps_model() {
    let held = [("ov-2", "ticket/v1", "WaitingApproval"), ("ov-3", "ticket/v1", "WaitingApproval")];
    let mut link = with_models(&held, json!({"build": ["claude:opus", "codex:gpt-5.5"]}));
    say(&mut link, "--role builder --ticket ov-2 --ticket ov-3 --harness codex:gpt-5.5").await.unwrap();
    let sent = starts(&link);
    assert_eq!(sent.len(), 1, "one run for both (ov-970)");
    assert_eq!(sent[0]["models"], json!({"build": "codex:gpt-5.5"}), "{sent:?}");
    let mut link = with_models(&held, json!({"build": ["claude:opus", "codex:gpt-5.5"]}));
    say(&mut link, "--role builder --ticket ov-2").await.unwrap();
    assert!(starts(&link)[0].get("models").is_none(), "no pick, the default: {:?}", starts(&link));
}

/// A pick the workflow can't take is refused before anything starts, with what to do instead.
#[tokio::test]
async fn a_harness_the_workflow_cannot_take_is_refused_with_what_to_do() {
    let held = [("ov-2", "ticket/v1", "WaitingApproval")];
    let cases = [
        (json!({"build": ["claude:opus", "codex:gpt-5.5"]}), "--harness cursor",
            "The published workflow's build step runs claude:opus or codex:gpt-5.5, not cursor. Pick one of those, or leave --harness out for claude:opus."),
        (serde_json::Value::Null, "--harness codex",
            "The published workflow doesn't let the orchestrator pick a model, so --harness would be ignored. Leave it out, or publish a workflow whose build step lists the models it may run with."),
        (json!({"build": ["claude:opus"], "fix": ["codex"]}), "--harness codex",
            "The published workflow lists models for more than one step (build and fix). Start each ticket with `farcooler workflow start --model <step>=<model>`."),
    ];
    for (models, flag, words) in cases {
        let mut link = with_models(&held, models);
        let said = say(&mut link, &format!("--role builder --ticket ov-2 {flag}")).await.unwrap_err().to_string();
        assert_eq!(said, words);
        assert!(starts(&link).is_empty(), "{:?}", link.methods());
    }
}

/// ov-967: `--new` and `--branch` on a tracked ticket name the worktree its run makes, which the app lists.
#[tokio::test]
async fn new_and_branch_on_a_tracked_ticket_name_its_runs_worktree() {
    let mut link = with_engine(&[("ov-2", "ticket/v1", "WaitingApproval")]);
    let said = say(&mut link, "--role builder --ticket ov-2 --new phones --branch e-liang/phones").await.unwrap();
    assert_eq!(starts(&link)[0]["worktree"], json!({"name": "phones", "branch": "e-liang/phones"}));
    assert!(said.contains("in the worktree phones, on the branch e-liang/phones"), "{said}");
    for m in ["worktree.create", "terminal.create"] { assert!(!link.methods().contains(&m), "the run makes it: {:?}", link.methods()); }
}

/// Several tickets are one run, so one name covers them all (ov-970); and a taken branch or name is said as
/// itself, not as an engine that didn't answer.
#[tokio::test]
async fn a_named_worktree_covers_the_run_and_a_taken_one_is_said() {
    let held = [("ov-2", "ticket/v1", "WaitingApproval"), ("ov-3", "ticket/v1", "WaitingApproval")];
    let mut link = with_engine(&held);
    say(&mut link, "--role builder --ticket ov-2 --ticket ov-3 --new phones --branch b").await.unwrap();
    let sent = starts(&link);
    assert_eq!((sent.len(), &sent[0]["worktree"]["name"], &sent[0]["with"]), (1, &json!("phones"), &json!(["ov-3"])));
    for (code, words) in [
        (pb::ErrorCode::BranchExists, "ov-2 wasn't started: the branch b already exists. Name a new one with --branch."),
        (pb::ErrorCode::WorktreeExists, "ov-2 wasn't started: a worktree named phones already exists. Name another with --new."),
    ] {
        let mut link = with_engine(&held[..1]);
        link.start_error = Some(code);
        let said = say(&mut link, "--role builder --ticket ov-2 --new phones --branch b").await.unwrap_err().to_string();
        assert_eq!(said, words);
    }
    // A branch the runner won't adopt says why, not that the name was bad (ov-968).
    let mut link = with_engine(&held[..1]);
    (link.start_error, link.start_word) = (Some(pb::ErrorCode::InvalidArgument), "adopt_protected");
    let said = say(&mut link, "--role builder --ticket ov-2 --new main --branch main --adopt").await.unwrap_err().to_string();
    assert!(said.starts_with("ov-2 wasn't started on main. That's the landing branch"), "{said}");
}

/// A ticket the engine doesn't hold gets one line pointing at `workflow start`, and nothing is sent that
/// would open a pane.
#[tokio::test]
async fn an_untracked_ticket_is_pointed_at_workflow_start() {
    let unpublished = || {
        let mut link = with_engine(&[]);
        link.engine = Some(json!({"schema":1,"configuration":null,"state":null}));
        link
    };
    for mut link in [runner(), unpublished(), with_engine(&[])] {
        let said = say(&mut link, "--role builder --ticket ov-2 --worktree lane").await.unwrap_err().to_string();
        assert!(said.contains("`farcooler workflow start`") && !said.contains('\n'), "{said}");
        for method in ["worktree.create", "terminal.create", "task.update", "task.set_status"] {
            assert!(!link.methods().contains(&method), "{method}: {:?}", link.methods());
        }
    }
}

/// `task dispatch` and `plan ticket set --stage` still parse, so that they can say where they went.
#[test]
fn the_old_verbs_still_parse_to_be_refused() {
    for line in [
        "farcooler task dispatch ov-2 --new n --branch b --again",
        "farcooler plan ticket set ov-2 --stage building --workspace main",
    ] {
        crate::Cli::try_parse_from(line.split_whitespace()).unwrap_or_else(|e| panic!("{line}: {e}"));
    }
}
