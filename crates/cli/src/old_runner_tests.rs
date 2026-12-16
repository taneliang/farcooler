//! What an old runner is told: a command it can't serve is refused here,
//! before anything is sent, in a sentence that says what to do (ov-1801).
//!
//! One row per command and missing capability. A row whose command an older
//! runner still serves names the request it must send instead, so a check
//! widened to it goes red too. Every failing row is reported, not the first.

use std::time::Duration;

use clap::Parser;
use farcooler_protocol::capability as cap;
use farcooler_protocol::v1 as pb;
use farcooler_transport::ClientError;
use uuid::Uuid;

use crate::tasks::{Board, DispatchLink, starts};
use crate::{Cli, Command};

/// A runner that says what it can do and answers nothing.
struct Old {
    offers: Vec<String>,
    sent: Vec<String>,
}

impl DispatchLink for Old {
    fn capabilities(&self) -> Vec<String> {
        self.offers.clone()
    }
    async fn call(&mut self, req: pb::Request) -> Result<pb::Result, ClientError> {
        self.sent.push(req.method);
        Err(ClientError::EmptyResult)
    }
    async fn pause(&mut self, _wait: Duration) {}
}

enum Then {
    /// Refused with exactly this sentence, with nothing sent. `true`: with
    /// the `code:` word a script switches on.
    Refused(&'static str, bool),
    /// Not refused: this request is sent.
    Sends(&'static str),
}

const PLAN: &str = "This runner needs an update to keep a plan.";
const LINE: &str = "This runner needs an update to keep tickets, agents and landings.";
const RULINGS: &str = "This runner needs an update to keep rulings.";
const ACTIONS: &str = "This runner needs an update to keep or reverse rulings.";
const STARTS: &str = "this runner needs an update to record when a task starts";

/// Everything a runner offers the board today.
const BOARD: &[&str] = &[
    "workstreams",
    "tasks",
    cap::BOARD_PLAN,
    cap::BOARD_LINE,
    cap::BOARD_RULINGS,
    cap::BOARD_COST,
    cap::BOARD_RULING_ACTIONS,
    cap::BOARD_THEME_MOVE,
    cap::AGENT_STOP,
];

fn board_without(gone: &[&str]) -> Vec<&'static str> {
    BOARD.iter().copied().filter(|c| !gone.contains(c)).collect()
}

/// `(what the runner offers, the command, who says it, what happens)`.
type Row = (Vec<&'static str>, &'static str, &'static str, Then);

fn rows() -> Vec<Row> {
    use Then::{Refused, Sends};
    let mut rows: Vec<Row> = Vec::new();
    let mut add = |offers: &[&'static str], command: &'static str, then: Then| {
        rows.push((offers.to_vec(), command, "manager", then));
    };

    let no_plan = board_without(&[cap::BOARD_PLAN]);
    for command in ["plan", "plan set ov-2", "plan theme list", "plan ticket show ov-1", "plan ticket set ov-2"] {
        add(&no_plan, command, Refused(PLAN, false));
    }
    let no_line = board_without(&[cap::BOARD_LINE]);
    for command in [
        "plan",
        "plan set ov-2",
        "plan ticket show ov-1",
        "plan ticket set ov-2 --stage building",
        "agent list",
        "agent end a002 --verdict finished",
        "agent record --role builder --subagent x",
        "agent dispatch --role builder --ticket ov-2 --worktree lane",
    ] {
        add(&no_line, command, Refused(LINE, false));
    }
    // Themes were kept before the line.
    add(&no_line, "plan theme list", Sends("plan.get"));

    let no_rulings = board_without(&[cap::BOARD_RULINGS]);
    for command in ["plan ruling list", "plan ruling add x --why y --reversal z", "plan ruling set R-2 --state confirmed"] {
        add(&no_rulings, command, Refused(RULINGS, false));
    }
    add(&board_without(&[cap::BOARD_RULINGS, cap::BOARD_PLAN]), "plan ruling list", Refused(PLAN, false));

    let no_actions = board_without(&[cap::BOARD_RULING_ACTIONS]);
    add(&no_actions, "plan ruling set R-2 --state reversed", Sends("plan.get"));

    let starts = &["tasks", "workstreams"];
    add(starts, "task wait ov-1 --park", Refused(STARTS, false));
    add(starts, "task line ov-1 ov-2", Refused(STARTS, false));
    add(starts, "task line --build", Refused(STARTS, false));
    add(starts, "task worker ov-1 --subagent a1", Refused("this runner needs an update to record subagents", false));

    let files = "this runner needs an update to show its extra folders";
    add(&[cap::WORKTREE_FILES], "files folder-ls logs", Refused(files, false));
    add(&[], "lfs", Refused(crate::worktree_lfs::NO_LFS, true));
    let reads = "this runner's Far Cooler is older than shared read state. update it and try again";
    add(&["workstreams"], "mark-read", Refused(reads, true));
    add(&["tasks"], "landing", Refused("This runner needs an update to read how it lands work.", true));
    let report = "this runner's Far Cooler is older than reports. update it and try again";
    add(&[], "report", Refused(report, true));
    for offers in [&["tasks"][..], &[]] {
        add(offers, "needs-you", Refused(crate::needs_you::NO_NEEDS_YOU, true));
    }
    let people = [cap::REPRESENTATIVES];
    let connectors = "this runner's Far Cooler can't give a rep connectors yet, so its reps use none. update it and try again";
    add(&people, "member connectors alice --allow Slack", Refused(connectors, false));
    let sign_in = "this runner's Far Cooler can't sign a member in to Claude yet. update it and try again";
    add(&people, "member claude-sign-in bob", Refused(sign_in, false));
    let no_accounts = "this runner's Far Cooler is too old to record a teammate's directory account, so they weren't added. update it and try again";
    add(&people, "member add bob --name Bob --device phone-b --account user_bob", Refused(no_accounts, false));
    let no_logins = "this runner's Far Cooler can't let members share its logins yet. update it and try again";
    add(&people, "member own-login cursor on", Refused(no_logins, false));
    let no_read = "this runner's Far Cooler can't check what you read before changing someone's devices. update it, or leave out --if-devices";
    add(&people, "member add bob --name Bob --device phone-b --if-devices=", Refused(no_read, false));
    add(&no_line, "landing list", Refused(LINE, false));
    add(&[], "member list", Refused("this runner's Far Cooler doesn't know its people yet. update it and try again", false));
    let no_access = "this runner hasn't recorded its people's access yet. update it, or ask its owner";
    add(&["person_access"], "people approve phone-b 418207", Refused(no_access, false));
    add(&board_without(&[cap::AGENT_STOP]), "agent stop a002", Refused("This runner needs an update to stop an agent.", false));

    // The owner's own words: a manager is refused these for who they are.
    for command in ["plan ruling keep R-2", "plan ruling keep --all", "plan ruling reverse R-2 --sha abcd"] {
        rows.push((no_actions.clone(), command, "user", Refused(ACTIONS, false)));
    }
    rows
}

fn the_board() -> Board {
    let repository = Uuid::from_u128(0x22);
    let workspace = pb::Workspace {
        id: bytes::Bytes::copy_from_slice(Uuid::from_u128(0x33).as_bytes()),
        repository_id: bytes::Bytes::copy_from_slice(repository.as_bytes()),
        ..Default::default()
    };
    Board { repository, workspace: Some(workspace), has_workspaces: true }
}

#[derive(Parser)]
struct Starts {
    #[command(subcommand)]
    cmd: starts::StartCmd,
}

/// Run `command` against `link` by the function the CLI runs it with, once it
/// has connected and found the board.
async fn run(link: &mut Old, command: &'static str, actor: &str) -> Result<(), Box<dyn std::error::Error>> {
    let words: Vec<&str> = command.split(' ').collect();
    match words[0] {
        "lfs" => crate::worktree_lfs::hydrate_lfs(link, Uuid::nil()).await.map(|_| ()),
        "mark-read" => crate::board_reads::mark_read(link, &the_board(), None, vec![(Uuid::nil(), 5)]).await.map(|_| ()),
        "landing" if words.len() == 1 => crate::repo_landing::read(link, None, None, false).await.map(|_| ()),
        "needs-you" => crate::needs_you::needs_you_read(link, false).await.map(|_| ()),
        "task" => {
            let cmd = Starts::try_parse_from(words).expect(command).cmd;
            starts::run(link, cmd, false, &starts::SessionEnv::default()).await.map(|_| ())
        }
        _ => {
            let mut argv = vec!["farcooler"];
            argv.extend(&words);
            if matches!(words[0], "plan" | "agent" | "landing") {
                argv.extend(["--workspace", "main"]);
            }
            match Cli::try_parse_from(argv).expect(command).command {
                command @ (Command::Plan(_) | Command::Agent(_) | Command::Landing(_)) => {
                    crate::plan::run_parsed(link, &the_board(), command, actor).await.map(|_| ())
                }
                Command::Files(cmd) => crate::files::files_over(link, cmd, true).await.map(|_| ()),
                Command::Report(args) => {
                    let period = crate::report::Period { since: 0, until: 1, label: None };
                    crate::report::report_read(link, &args, period, false).await.map(|_| ())
                }
                Command::People { command: Some(cmd) } => {
                    crate::people_access::change_on(link, cmd, false).await.map(|_| ())
                }
                Command::Member(cmd) => crate::people::member_on(link, cmd, false).await.map(|_| ()),
                _ => panic!("{command}: no runner for it"),
            }
        }
    }
}

#[tokio::test]
async fn an_old_runner_is_refused_before_anything_is_sent() {
    let mut wrong = Vec::new();
    for (offers, command, actor, then) in rows() {
        let mut link = Old { offers: offers.iter().map(|c| c.to_string()).collect(), sent: Vec::new() };
        let said = run(&mut link, command, actor).await;
        let problem = match (&then, &said) {
            (Then::Sends(method), _) => (!link.sent.iter().any(|m| m == method))
                .then(|| format!("meant to send {method}, sent {:?}, said {said:?}", link.sent)),
            (Then::Refused(..), Ok(())) => Some(format!("was not refused; sent {:?}", link.sent)),
            (Then::Refused(sentence, coded), Err(error)) => {
                let code = crate::error_code_lines(error.as_ref(), true);
                if error.to_string() != *sentence {
                    Some(format!("said {error}, not {sentence}"))
                } else if *coded && code != ["code: capability-unsupported"] {
                    Some(format!("the code a script reads was {code:?}"))
                } else if !link.sent.is_empty() {
                    Some(format!("sent {:?}", link.sent))
                } else {
                    None
                }
            }
        };
        if let Some(problem) = problem {
            wrong.push(format!("`{command}` with {offers:?}: {problem}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
