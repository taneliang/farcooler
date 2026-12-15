//! `farcooler workspace` — workstreams: a board of their own, a task prefix
//! of their own, and at most one orchestrator, inside one repository.
//!
//! A workspace is NOT a directory. The directories are worktrees (`farcooler
//! worktree`), and a workspace owns some of them: the ones it made, the ones
//! its agents were seen working in, and the ones assigned to it by hand
//! (`farcooler worktree assign`). Every repository has a Main, which can be
//! renamed but not deleted.
//!
//! **Naming one.** A workspace is named the way a person knows it: by its
//! name, then by its task prefix, then by the end of its id. A name is looked
//! for in one repository: `--repo`, or the only repository, or the one the
//! pane's own workspace (`FARCOOLER_WORKSPACE`) is in. Otherwise every
//! repository is searched, and a name two of them use is refused with both
//! listed rather than picked from, the way `resolve_repository` refuses.
//!
//! **Refusals** are said in this CLI's sentence for the word the runner sent
//! (`tasks::said_about`, in clap's style), or the runner's own
//! (`farcooler_core::error::sentence`) for a word newer than this build;
//! never the word itself. See `workspace_refused`.

use std::error::Error;

use clap::{Args, Subcommand, ValueEnum};
use farcooler_client::workspaces_json;
use farcooler_protocol::capability;
use farcooler_protocol::v1::{self as pb, request, result};
use farcooler_transport::ClientError;
use uuid::Uuid;

use crate::tasks::{DispatchLink, Refused, refusal, said_about};
use crate::workspace_settings::SettingsArgs;

#[path = "check_in_words.rs"]
mod check_in_words;
#[path = "workspace_charter.rs"]
pub(crate) mod charter;
use crate::{
    Fallible, Link, connect_to, expect_value, id_bytes, list_worktrees, req, req_for, resolve,
    resolve_repository, short_bytes, truncate, uuid_of, with,
};

/// The workspace a pane Far Cooler launched belongs to, as a uuid. See
/// `farcooler_core::pane_env::WORKSPACE`, which is where both ends read the
/// name from.
pub(crate) const WORKSPACE_ENV: &str = farcooler_core::pane_env::WORKSPACE;

/// What a runner without workspaces is told. Local, and never a `code:` line:
/// nothing was sent.
pub(crate) const NO_WORKSPACES: &str =
    "this runner's Far Cooler has no workspaces yet. update it and try again";

#[derive(Subcommand)]
pub enum WorkspaceCmd {
    /// Publish a bounded JSON workflow definition and immutable operation settings.
    SetWorkflow { workspace: String, #[arg(long)] repo: Option<String>, #[command(flatten)] publication: crate::workflow::Publication },
    /// The four ways to land, each a definition you can draft and publish.
    LandingTemplates,
    /// Draft one landing template for a workspace, with your gates. Prints a bundle for
    /// `workspace set-workflow`; nothing is published until you do that.
    LandingTemplate {
        workspace: String,
        /// batched-push, ticket-push, ticket-pr or batched-pr.
        name: String,
        /// A command gate, run with `sh -c`. Repeat for several; they run in order. This is the whole list: the
        /// draft replaces the gates the runner has now, so name the ones to keep.
        #[arg(long = "gate", value_name = "COMMAND")]
        gate: Vec<String>,
        /// Most tickets in one batch (the batched templates); 0 means unlimited (the default).
        #[arg(long)]
        batch: Option<u32>,
        #[command(flatten)]
        gates: crate::landing_templates::Gates,
        #[command(flatten)]
        routes: crate::landing_templates::Routes,
        #[command(flatten)]
        output: crate::landing_templates::Output,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Propose a workflow change. Drafts a landing template from your gates, files it, and asks a person on the
    /// board to approve it. Nothing is published until they do. Say why, in the requirement's own words.
    WorkflowDraft {
        workspace: String,
        /// batched-push, ticket-push, ticket-pr or batched-pr.
        #[arg(required_unless_present = "file", conflicts_with = "file")]
        name: Option<String>,
        /// A complete definition and adapter bundle, as JSON (or - for standard input).
        #[arg(long, conflicts_with_all = ["gate", "batch", "agent_gate", "orchestrator_gate", "person_gate", "gate_env", "route", "route_default"])]
        file: Option<String>,
        /// What the person asked for, in their words. They read it above the summary.
        #[arg(long, required_unless_present = "file")]
        reason: Option<String>,
        /// A command gate, run with `sh -c`. Repeat for several; this is the whole list.
        #[arg(long = "gate", value_name = "COMMAND")]
        gate: Vec<String>,
        /// Most tickets in one batch (the batched templates); 0 means unlimited (the default).
        #[arg(long)]
        batch: Option<u32>,
        #[command(flatten)]
        gates: crate::landing_templates::Gates,
        #[command(flatten)]
        routes: crate::landing_templates::Routes,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Re-pin the published workflow to its files as they are now: the same definition, with every pinned file's
    /// digest computed again by the runner and the engine's own hooks moved to this build's. Prints the bundle (or
    /// writes it with --out) for `workspace set-workflow`; with --propose, files it as a draft for a person instead.
    /// The orchestrator publishes a re-pin of the engine's own hooks itself; one that takes up another file's edit
    /// needs a person.
    /// Says so and changes nothing when every pin still holds.
    RePin {
        workspace: String,
        /// File the bundle as a workflow draft, which a person approves, instead of printing it.
        #[arg(long, conflicts_with = "out")]
        propose: bool,
        /// Why, for the draft's card. A plain re-pin needs none.
        #[arg(long, requires = "propose")]
        reason: Option<String>,
        #[command(flatten)]
        output: crate::landing_templates::Output,
        #[arg(long)]
        repo: Option<String>,
    },
    /// One workflow draft: what it does, and whether a person approved it.
    WorkflowDraftShow { workspace: String, draft: String, #[arg(long)] repo: Option<String> },
    /// Every workflow draft for a workspace, newest first, with where each stands.
    WorkflowDraftStatus { workspace: String, #[arg(long)] repo: Option<String> },
    /// Make a workstream: a board, a task prefix, and later an orchestrator.
    ///
    /// Its charter starts as a copy of Main's. It owns no worktree until one
    /// is made for it, claimed by its agents, or assigned to it.
    Create(CreateArgs),
    /// Every workspace, Main first, repository by repository.
    List {
        /// Only this repository's. Defaults to every repository.
        repo: Option<String>,
    },
    /// One workspace: its prefix, its orchestrator, and the worktrees it owns.
    Show {
        /// By name, task prefix, or the end of its id.
        workspace: String,
        /// Which repository the name is in. Only needed when two use it.
        #[arg(long)]
        repo: Option<String>,
    },
    /// Rename a workspace. Its tasks keep their keys.
    Rename {
        workspace: String,
        name: String,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Change the prefix new task keys get. Keys already given out stay as
    /// they are.
    ///
    /// A letter followed by up to seven letters or digits, unused by any
    /// other workspace on this runner.
    SetPrefix {
        workspace: String,
        prefix: String,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Change a workspace's settings. Each one given is set; the rest stay
    /// as they are.
    Set {
        workspace: String,
        /// Whether this workspace's orchestrator publishes its workflow: on unless reserved. off reserves publishing
        /// to a person. Only the owner in person can change it.
        #[arg(long, value_name="on|off")]
        orchestrator_publishes_workflow: Option<OnOff>,
        #[command(flatten)]
        settings: SettingsArgs,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Inspect, enable or disable this workspace's fixed hourly check-in.
    CheckIn {
        workspace: String,
        #[arg(long)]
        repo: Option<String>,
        #[command(subcommand)]
        action: CheckInAction,
    },
    /// Inspect unresolved target operations, including those with no workspace.
    CheckInHolds,
    /// Remove a hold only after its external operation was conclusively completed.
    CheckInResolveHold { token: Uuid },
    /// Delete a workspace that holds nothing. Main can't be deleted.
    ///
    /// Refused while any task, worktree or terminal still belongs to it: move
    /// them first (`task move`, `worktree assign`). Its charter stays on disk.
    Delete {
        workspace: String,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Start the workspace's orchestrator: an agent that runs its board.
    ///
    /// Claude Code and Cursor start in the workspace's home, beside its
    /// charter, pointed back at the repository; Codex starts in the
    /// repository. A workspace has at most one: a second is refused unless
    /// `--replace`, which closes the one running first. Its first message
    /// runs the manager skill.
    StartOrchestrator {
        workspace: String,
        /// claude, codex or cursor, with an optional `:model`.
        #[arg(long, default_value = "claude")]
        harness: String,
        /// Close the orchestrator already running, and start this one.
        #[arg(long)]
        replace: bool,
        /// A task on this workspace's board whose handoff note the new
        /// orchestrator reads first, such as the one a split wrote.
        #[arg(long, value_name = "TASK")]
        read: Option<String>,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Print the workspace's charter: the rules its work is done by. Anyone
    /// on the runner may read it.
    Charter {
        workspace: String,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Replace the workspace's charter with a file's text, or standard
    /// input's with `-` (ov-757). The owner, the workspace's lead and a
    /// Maintainer may. `--expect` is the `sha256` `workspace charter --json`
    /// gave, so an edit made since is never written over; leave it out only
    /// for a workspace with no charter yet.
    SetCharter {
        workspace: String,
        /// The new charter's file, or `-` for standard input.
        #[arg(long = "from")]
        from: String,
        /// The hash of the charter this edit was made to.
        #[arg(long)]
        expect: Option<String>,
        #[arg(long)]
        repo: Option<String>,
    },
    /// Write the workspace's charter from a survey of its repository (ov-519),
    /// or with `--draft` the draft its orchestrator goes through with you.
    /// A charter that exists is never replaced.
    WriteCharter(crate::repo_survey::WriteCharterArgs),
}

#[derive(Subcommand)]
pub enum CheckInAction {
    /// Show the schedule and its latest delivery evidence.
    Show,
    /// Enable the fixed reminder for an existing task on this board.
    Enable {
        #[arg(long)]
        task: String,
        /// Acknowledge an earlier attempt may already have reached the agent.
        #[arg(long)]
        acknowledge_uncertain: bool,
        /// Pin an acknowledged status to the generation the person saw.
        #[arg(long, requires = "acknowledge_uncertain")]
        expected_generation: Option<uuid::Uuid>,
        /// Pin the occurrence shown when acknowledgement was given.
        #[arg(long, requires = "expected_generation")]
        expected_occurrence: Option<uuid::Uuid>,
    },
    /// Disable future check-ins; an admitted key may still arrive.
    Disable,
}

fn check_in_enable_payload(task_id: bytes::Bytes, current_generation: bytes::Bytes, current_occurrence: bytes::Bytes, expected_generation: Option<uuid::Uuid>, expected_occurrence: Option<uuid::Uuid>, acknowledge_uncertain: bool) -> pb::CheckInEnable {
    pb::CheckInEnable {
        task_id,
        expected_generation: expected_generation.map(id_bytes).unwrap_or(current_generation),
        expected_occurrence: if acknowledge_uncertain { expected_occurrence.map(id_bytes).unwrap_or(current_occurrence) } else { Default::default() },
        acknowledge_uncertain,
    }
}

/// `workspace create`'s words, including the ones it used to take.
///
/// Until the rename, `workspace create <repo> <name> --branch <b>` made a
/// worktree. That spelling is in scripts and in shell history, and read now it
/// would make a workspace named after a branch. So the old flags and the old
/// second positional are still accepted, hidden, and only so `checked` can
/// refuse them by name and point at `worktree create`.
#[derive(Args, Debug)]
pub struct CreateArgs {
    /// Which repository. Defaults to the one `FARCOOLER_WORKSPACE` is in,
    /// then to the only one there is.
    repo: Option<String>,
    /// The repository, as a flag.
    #[arg(long = "repo", conflicts_with = "repo")]
    repo_flag: Option<String>,
    /// What to call it. Unique only in spirit: two may share a name.
    #[arg(long)]
    name: Option<String>,
    /// What its task keys start with: a letter followed by up to seven
    /// letters or digits, unused by any other workspace on this runner.
    #[arg(long)]
    prefix: Option<String>,
    // The old spelling, hidden. See the struct's doc.
    #[arg(hide = true)]
    rest: Vec<String>,
    #[arg(long, hide = true)]
    branch: Option<String>,
    #[arg(long, hide = true)]
    base: Option<String>,
    #[arg(long, hide = true)]
    terminal: Option<String>,
    #[arg(long, hide = true)]
    no_terminal: bool,
    #[arg(long, hide = true)]
    fork_only: bool,
}

/// A `workspace create` that can be sent: the repository as typed, if it
/// was, and the two words the workspace needs.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Creating<'a> {
    pub(crate) repo: Option<&'a str>,
    pub(crate) name: &'a str,
    pub(crate) prefix: &'a str,
}

impl CreateArgs {
    /// The create, or why it isn't one. Runs before anything is sent, so the
    /// old spelling can never reach the runner as a workspace.
    pub(crate) fn checked(&self) -> Result<Creating<'_>, String> {
        let repo = self.repo.as_deref().or(self.repo_flag.as_deref());
        let worktree_words = self.branch.is_some()
            || self.base.is_some()
            || self.terminal.is_some()
            || self.no_terminal
            || self.fork_only;
        if worktree_words {
            let name = self.rest.first().map_or("<name>", String::as_str);
            return Err(format!(
                "workspace create makes a workstream now. To make a worktree, run: farcooler \
                 worktree create {} {name} --branch {}",
                repo.unwrap_or("<repo>"),
                self.branch.as_deref().unwrap_or("<branch>"),
            ));
        }
        if !self.rest.is_empty() {
            return Err(format!(
                "name the workspace with --name: farcooler workspace create {}--name {} --prefix <prefix>",
                repo.map(|r| format!("{r} ")).unwrap_or_default(),
                self.rest.join(" "),
            ));
        }
        let name = self.name.as_deref().map(str::trim).filter(|n| !n.is_empty());
        let Some(name) = name else {
            return Err("name the workspace with --name".into());
        };
        let prefix = self.prefix.as_deref().map(str::trim).filter(|p| !p.is_empty());
        let Some(prefix) = prefix else {
            return Err("give the workspace a task prefix with --prefix, like --prefix bil".into());
        };
        Ok(Creating { repo, name, prefix })
    }
}

impl WorkspaceCmd {
    /// What can be refused without asking the runner. `run_parse_only`
    /// calls this for the whole command line, before anything connects.
    pub(crate) fn check(&self) -> Result<(), String> {
        match self {
            WorkspaceCmd::Create(args) => args.checked().map(drop),
            WorkspaceCmd::Set { settings, orchestrator_publishes_workflow:None, .. } if settings.is_empty() => {
                Err("name a setting to change, like --wake-on-answer off or --landing pull-requests".into())
            }
            WorkspaceCmd::Set { settings, orchestrator_publishes_workflow:Some(_), .. } if !settings.is_empty() => {
                Err("change the workflow publication grant on its own".into())
            }
            _ => Ok(()),
        }
    }
}

/// A switch, as `workspace set` takes one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum OnOff {
    On,
    Off,
}

/// A terminal's role, as `terminal set-role` takes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum Role {
    /// Runs its workspace's board. At most one per workspace.
    Orchestrator,
    /// Works a task.
    Agent,
    /// A person's shell.
    Shell,
}

impl Role {
    pub(crate) fn wire(self) -> pb::TerminalRole {
        match self {
            Role::Orchestrator => pb::TerminalRole::Orchestrator,
            Role::Agent => pb::TerminalRole::Agent,
            Role::Shell => pb::TerminalRole::Shell,
        }
    }
}

pub async fn workspace(runner: Option<&str>, cmd: WorkspaceCmd, json: bool) -> Fallible {
    workspace_via(cmd, json, connect_to(runner)).await
}

/// `workspace`, on the link `connecting` makes. `cmd.check()` refuses what
/// the command line alone can before `connecting` is ever awaited, so the old
/// spelling of `workspace create` never reaches a runner.
async fn workspace_via(
    cmd: WorkspaceCmd,
    json: bool,
    connecting: impl std::future::Future<Output = Result<Link, Box<dyn Error>>>,
) -> Fallible {
    cmd.check()?;
    let mut link = connecting.await?;
    require_workstreams(&link)?;
    let env = pane_workspace(std::env::var(WORKSPACE_ENV).ok());

    match cmd {
        WorkspaceCmd::SetWorkflow { workspace, repo, publication } => {
            let action = publication.action()?;
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let workspace = uuid_of(&ws.id);
            let restarts = crate::workflow::publication_restart_count(&mut link, workspace, &action).await?;
            eprintln!("Publishing this workflow will restart {restarts} running ticket{}.", if restarts == 1 { "" } else { "s" });
            crate::workflow::send(&mut link, workspace, action, json).await?;
        }
        WorkspaceCmd::Create(args) => {
            let asked = args.checked()?;
            let repositories = crate::list_repositories(&mut link).await?;
            let all = workspaces_on(&mut link, None).await?;
            let repository = repository_to_create_in(&repositories, &all, asked.repo, env)?;
            let r = link
                .call(with(
                    req_for("workspace.create", repository),
                    request::Payload::WorkspaceCreate(pb::WorkspaceCreate {
                        name: asked.name.to_string(),
                        task_prefix: asked.prefix.to_string(),
                    }),
                ))
                .await
                .map_err(|e| workspace_refused(e, "that repository isn't on this runner", "that workspace could not be made"))?;
            let result::Value::Workspace(made) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };
            if json {
                println!("{}", workspaces_json::workspace_json(&made));
                return Ok(());
            }
            println!("created workspace {}  {}  (tasks {}-1, {}-2, …)", short_bytes(&made.id), made.name, made.task_prefix, made.task_prefix);
        }

        WorkspaceCmd::List { repo } => {
            let repositories = crate::list_repositories(&mut link).await?;
            let only = match repo.as_deref() {
                Some(name) => Some(uuid_of(&resolve_repository(&repositories, name)?.id)),
                None => None,
            };
            let all = workspaces_on(&mut link, only).await?;
            if json {
                println!("{}", list_json(&all));
                return Ok(());
            }
            print!("{}", render_list(&all, &repositories));
        }

        WorkspaceCmd::Show { workspace, repo } => {
            let (ws, repositories) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            if json {
                println!("{}", workspaces_json::workspace_json(&ws));
                return Ok(());
            }
            let worktrees = list_worktrees(&mut link).await?;
            print!("{}", render_show(&ws, &repositories, &worktrees));
        }

        WorkspaceCmd::Rename { workspace, name, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let r = link
                .call(with(
                    req_for("workspace.rename", uuid_of(&ws.id)),
                    request::Payload::WorkspaceRename(pb::WorkspaceRename {
                        name: name.trim().to_string(),
                        expected_version: Some(ws.resource_version),
                    }),
                ))
                .await
                .map_err(|e| workspace_refused(e, GONE, "that workspace could not be renamed"))?;
            done(r.value, json, |w| format!("renamed {} to {}", ws.name, w.name))?;
        }

        WorkspaceCmd::SetPrefix { workspace, prefix, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let r = link
                .call(with(
                    req_for("workspace.set_prefix", uuid_of(&ws.id)),
                    request::Payload::WorkspaceSetPrefix(pb::WorkspaceSetPrefix {
                        task_prefix: prefix.trim().to_string(),
                        expected_version: Some(ws.resource_version),
                    }),
                ))
                .await
                .map_err(|e| workspace_refused(e, GONE, "that prefix could not be set"))?;
            done(r.value, json, |w| {
                format!("new tasks in {} are {}-N now. keys already given out stay as they are", w.name, w.task_prefix)
            })?;
        }

        WorkspaceCmd::Set { workspace, settings, repo, orchestrator_publishes_workflow } => {
            if let Some(enabled) = orchestrator_publishes_workflow {
                let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
                return crate::workflow::publication_change(&mut link,uuid_of(&ws.id),Some(enabled == OnOff::On),String::new(),json).await;
            }
            let has = |c: &str| link.daemon_capabilities().iter().any(|have| have == c);
            if settings.wake_on_answer.is_some() && !has(capability::WAKE_ON_ANSWER) {
                return Err("this runner's Far Cooler can't wake an agent when you answer yet. update it first".into());
            }
            if settings.touches_landing() && !has(capability::LANDING) {
                return Err("this runner's Far Cooler can't keep how a board lands its work yet. update it first".into());
            }
            if settings.touches_nudge() && !has(capability::PR_NUDGE) {
                return Err("this runner's Far Cooler can't nudge a pull request yet. update it first".into());
            }
            if settings.lead.is_some() && !has(capability::REPRESENTATIVES) {
                return Err("this runner's Far Cooler can't hand on a workspace's lead yet. update it first".into());
            }
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let r = link
                .call(settings.request(uuid_of(&ws.id), ws.resource_version))
                .await
                .map_err(|e| crate::workspace_settings::refused(e, settings.lead.is_some()))?;
            done(r.value, json, |w| settings.said(w))?;
        }

        WorkspaceCmd::CheckInHolds => {
            if !link.daemon_capabilities().iter().any(|c| c == capability::WORKSPACE_CHECK_IN) {
                return Err("this runner cannot inspect check-in holds yet. update it first".into());
            }
            let mut request = req("workspace.check_in_holds");
            request.required_capabilities.push(capability::WORKSPACE_CHECK_IN.to_string());
            let response = link.call(request).await.map_err(|e| check_in_refused(e, "check-in holds could not be read"))?;
            let result::Value::CheckInHoldList(holds) = expect_value(response.value)? else { return Err(crate::daemon_link::UNREADABLE.into()) };
            if json {
                let items: Vec<_> = holds.items.iter().map(|hold| serde_json::json!({
                    "token": uuid_of(&hold.token).to_string(),
                    "workspace": (!hold.workspace_id.is_empty()).then(|| uuid_of(&hold.workspace_id).to_string()),
                    "terminal": uuid_of(&hold.terminal_id).to_string(),
                    "operation": hold.operation, "phase": hold.phase,
                    "process_id": hold.process_id, "process_started": hold.process_started,
                    "created_at_ms": hold.created_at_ms,
                })).collect();
                println!("{}", serde_json::json!({ "holds": items }));
            } else if holds.items.is_empty() {
                println!("no check-in target holds");
            } else {
                for hold in holds.items {
                    println!("{}  terminal {}  {}  {}", uuid_of(&hold.token), uuid_of(&hold.terminal_id), hold.operation, hold.phase);
                    println!("  process {}  started {:?}  recorded {}", hold.process_id, hold.process_started, hold.created_at_ms);
                    if hold.phase != "completed" { println!("  outcome is unknown; this hold cannot be cleared automatically"); }
                }
            }
        }

        WorkspaceCmd::CheckInResolveHold { token } => {
            if !link.daemon_capabilities().iter().any(|c| c == capability::WORKSPACE_CHECK_IN) {
                return Err("this runner cannot reconcile check-in holds yet. update it first".into());
            }
            let mut request = with(req("workspace.check_in_resolve_hold"), request::Payload::CheckInHoldResolve(pb::CheckInHoldResolve { token: id_bytes(token) }));
            request.required_capabilities.push(capability::WORKSPACE_CHECK_IN.to_string());
            let response = link.call(request).await.map_err(|e| check_in_refused(e, "the hold could not be reconciled"))?;
            let result::Value::Empty(_) = expect_value(response.value)? else { return Err(crate::daemon_link::UNREADABLE.into()) };
            if json { println!("{}", serde_json::json!({ "resolved": token.to_string() })); }
            else { println!("cleared completed target hold {token}"); }
        }

        WorkspaceCmd::CheckIn { workspace, repo, action } => {
            if !link.daemon_capabilities().iter().any(|c| c == capability::WORKSPACE_CHECK_IN) {
                return Err("this runner cannot schedule workspace check-ins yet. update it first".into());
            }
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let id = uuid_of(&ws.id);
            let request_for = |method: &str| {
                let mut request = req_for(method, id);
                request.required_capabilities.push(capability::WORKSPACE_CHECK_IN.to_string());
                request
            };
            let shown = link.call(request_for("workspace.check_in_show")).await?;
            let result::Value::CheckInStatus(before) = expect_value(shown.value)? else { return Err(crate::daemon_link::UNREADABLE.into()) };
            let status = match action {
                CheckInAction::Show => before,
                CheckInAction::Enable { task, acknowledge_uncertain, expected_generation, expected_occurrence } => {
                    if acknowledge_uncertain && !link.daemon_capabilities().iter().any(|c| c == capability::CHECK_IN_OCCURRENCE_CAS) {
                        return Err("this runner cannot safely acknowledge a specific check-in yet. update it first".into());
                    }
                    if expected_generation.is_some() && expected_occurrence.is_none() {
                        return Err("the acknowledged occurrence is missing; refresh and try again".into());
                    }
                    let task = crate::tasks::find_task(&mut link, repo.as_deref(), &task).await?;
                    let mut request = with(request_for("workspace.check_in_enable"), request::Payload::CheckInEnable(check_in_enable_payload(
                        task.id, before.generation, before.occurrence_id, expected_generation, expected_occurrence, acknowledge_uncertain,
                    )));
                    if acknowledge_uncertain { request.required_capabilities.push(capability::CHECK_IN_OCCURRENCE_CAS.to_string()); }
                    let sent = link.call(request).await.map_err(|e| check_in_refused(e, "the check-in could not be enabled"))?;
                    let result::Value::CheckInStatus(status) = expect_value(sent.value)? else { return Err(crate::daemon_link::UNREADABLE.into()) };
                    status
                }
                CheckInAction::Disable => {
                    let sent = link.call(request_for("workspace.check_in_disable")).await.map_err(|e| check_in_refused(e, "the check-in could not be disabled"))?;
                    let result::Value::CheckInStatus(status) = expect_value(sent.value)? else { return Err(crate::daemon_link::UNREADABLE.into()) };
                    status
                }
            };
            if json {
                println!("{}", serde_json::json!({
                    "configured": status.configured, "workspace": id.to_string(),
                    "task": (!status.task_id.is_empty()).then(|| uuid_of(&status.task_id).to_string()),
                    "generation": (!status.generation.is_empty()).then(|| uuid_of(&status.generation).to_string()),
                    "state": status.state, "reason": status.reason, "next_due_ms": status.next_due_ms,
                    "scheduler_blocker": status.scheduler_blocker,
                    "problems": check_in_words::problems(&status, &workspace).iter()
                        .map(|p| serde_json::json!({ "why": p.why, "fix": p.fix })).collect::<Vec<_>>(),
                    "on": status.configured && status.state == "enabled",
                    "turned_on_by": status.configured.then(|| if status.authorizer_handle.is_empty() { "owner".to_string() } else { status.authorizer_handle.clone() }),
                    "turned_on_as": status.configured.then(|| status.authorizer_role.clone()),
                    "authorizer_source": status.authorizer_source, "authorized_at_ms": status.authorized_at_ms,
                    "occurrence": (!status.occurrence_id.is_empty()).then(|| uuid_of(&status.occurrence_id).to_string()),
                    "occurrence_state": status.occurrence_state, "occurrence_reason": status.occurrence_reason,
                    "terminal": (!status.terminal_id.is_empty()).then(|| uuid_of(&status.terminal_id).to_string()),
                    "thread": status.thread_id, "claimed_at_ms": status.claimed_at_ms, "admitted_at_ms": status.admitted_at_ms,
                    "submitted_at_ms": status.submitted_at_ms, "confirmed_at_ms": status.confirmed_at_ms,
                    "receipt_evidence": status.receipt_evidence,
                }));
            } else if !status.configured {
                println!("hourly check-in: off");
            } else {
                println!("hourly check-in: {}  next due: {}", status.state, status.next_due_ms);
                let who = if status.authorizer_handle.is_empty() { "the owner".to_string() } else { status.authorizer_handle.clone() };
                println!("  turned on by {who} as {} ({}) at {}", status.authorizer_role, status.authorizer_source, status.authorized_at_ms);
                for problem in check_in_words::problems(&status, &workspace) {
                    println!("  why: {}", problem.why);
                    println!("  fix: {}", problem.fix);
                }
                if !status.occurrence_id.is_empty() {
                    println!("  occurrence {}: {} {}", uuid_of(&status.occurrence_id), status.occurrence_state, status.occurrence_reason);
                }
                if matches!(status.occurrence_state.as_str(), "enter_admitted" | "submitted" | "uncertain" | "resolved_uncertain") {
                    println!("  an admitted or uncertain key may still arrive; a receipt confirms input, not completed work");
                }
                if !status.terminal_id.is_empty() {
                    println!("  target {}  thread {}", uuid_of(&status.terminal_id), status.thread_id);
                }
                if !status.receipt_evidence.is_empty() { println!("  receipt: {}", status.receipt_evidence); }
            }
        }

        WorkspaceCmd::Delete { workspace, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            link.call(req_for("workspace.delete", uuid_of(&ws.id)))
                .await
                .map_err(|e| workspace_refused(e, GONE, "that workspace could not be deleted"))?;
            if json {
                println!("{}", serde_json::json!({ "deleted": uuid_of(&ws.id).to_string() }));
            } else {
                println!("deleted workspace {}  {}  (its charter is still on disk)", short_bytes(&ws.id), ws.name);
            }
        }

        WorkspaceCmd::LandingTemplates => print!("{}", crate::landing_templates::list()),

        WorkspaceCmd::LandingTemplate { workspace, name, gate, batch, gates, routes, output, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let held = crate::landing_templates::held(&crate::workflow::get_for_draft(&mut link, uuid_of(&ws.id)).await?)?;
            let bundle = crate::landing_templates::template(&name, &held, &gate, &gates, &routes, batch)?;
            crate::landing_templates::deliver(&bundle, &[], &held, uuid_of(&ws.id), &output)?;
        }

        WorkspaceCmd::WorkflowDraft { workspace, name, file, reason, gate, batch, gates, routes, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let bundle = if let Some(path) = file {
                let text = if path == "-" { std::io::read_to_string(std::io::stdin())? } else {
                    std::fs::read_to_string(&path).map_err(|e| format!("couldn't read {path}: {e}"))?
                };
                serde_json::from_str(&text)?
            } else {
                let held = crate::landing_templates::held(&crate::workflow::get_for_draft(&mut link, uuid_of(&ws.id)).await?)?;
                let bundle = crate::landing_templates::template(name.as_deref().expect("clap requires a template or file"), &held, &gate, &gates, &routes, batch)?;
                if held.suggesting() { eprintln!("This workspace has no workflow yet, so the draft uses the settings this runner suggests. The card shows every one."); }
                bundle
            };
            let action = crate::landing_templates::propose_action(reason.as_deref().unwrap_or("Review this workflow definition."), bundle);
            let reply = crate::workflow::ask(&mut link, uuid_of(&ws.id), &action).await?;
            crate::landing_templates::print_draft(&reply, json)?;
        }

        WorkspaceCmd::RePin { workspace, propose, reason, output, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let get = crate::workflow::get_published(&mut link, uuid_of(&ws.id)).await?;
            let Some(repin) = crate::landing_templates::repinned(&get)? else {
                eprintln!("Every file the published workflow pins still matches. Nothing to re-pin.");
                return Ok(());
            };
            if propose {
                let action = crate::landing_templates::propose_action(reason.as_deref().unwrap_or(crate::landing_templates::REPIN_REASON), repin.bundle);
                let reply = crate::workflow::ask(&mut link, uuid_of(&ws.id), &action).await?;
                crate::landing_templates::print_draft(&reply, json)?;
            } else {
                let held = crate::landing_templates::held(&get)?;
                crate::landing_templates::deliver(&repin, &[], &held, uuid_of(&ws.id), &output)?;
            }
        }

        WorkspaceCmd::WorkflowDraftShow { workspace, draft, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let reply = crate::workflow::ask(&mut link, uuid_of(&ws.id), &farcooler_protocol::workflow_commands::Action::Drafts { draft: Some(draft) }).await?;
            crate::landing_templates::print_draft(&reply, json)?;
        }

        WorkspaceCmd::WorkflowDraftStatus { workspace, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let reply = crate::workflow::ask(&mut link, uuid_of(&ws.id), &farcooler_protocol::workflow_commands::Action::Drafts { draft: None }).await?;
            crate::landing_templates::print_drafts(&reply, json)?;
        }

        WorkspaceCmd::Charter { workspace, repo } => {
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            charter::show(&mut link, &ws, json).await?;
        }

        WorkspaceCmd::SetCharter { workspace, from, expect, repo } => {
            let text = match from.as_str() {
                "-" => std::io::read_to_string(std::io::stdin())?,
                path => std::fs::read_to_string(path).map_err(|e| format!("couldn't read {path}: {e}"))?,
            };
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            charter::set(&mut link, &ws, text, expect.as_deref().unwrap_or_default(), json).await?;
        }

        WorkspaceCmd::WriteCharter(args) => {
            let (ws, _) = named(&mut link, args.repo.as_deref(), &args.workspace, env).await?;
            crate::repo_survey::write_charter(&mut link, &ws, &args, json).await?;
        }

        WorkspaceCmd::StartOrchestrator { workspace, harness, replace, read, repo } => {
            if !farcooler_core::pane_env::takes_a_task(harness.trim()) {
                return Err(format!("--harness {harness:?} can't orchestrate. use claude, codex or cursor").into());
            }
            let read = read.as_deref().map(str::trim).filter(|k| !k.is_empty());
            if read.is_some() && !link.daemon_capabilities().iter().any(|c| c == capability::ORCHESTRATOR_HANDOFF) {
                return Err("this runner's Far Cooler can't point an orchestrator at a task yet. update it, \
                            or start without --read"
                    .into());
            }
            let (ws, _) = named(&mut link, repo.as_deref(), &workspace, env).await?;
            let r = link
                .call(start_orchestrator_request(uuid_of(&ws.id), harness.trim(), replace, read))
                .await
                .map_err(|e| {
                    workspace_refused(e, "that workspace, or its repository's main checkout, isn't on this runner", "the orchestrator could not be started")
                })?;
            let result::Value::Terminal(t) = expect_value(r.value)? else {
                return Err(crate::daemon_link::UNREADABLE.into());
            };
            if json {
                println!(
                    "{}",
                    serde_json::json!({
                        "id": uuid_of(&t.id).to_string(),
                        "short": short_bytes(&t.id),
                        "workspace": uuid_of(&ws.id).to_string(),
                    })
                );
            } else {
                println!("started the orchestrator for {}: terminal {}  {}", ws.name, short_bytes(&t.id), t.command_preset);
            }
        }
    }
    Ok(())
}

/// What a workspace command that changed one prints: the workspace under
/// `--json`, a line otherwise.
fn done(value: Option<result::Value>, json: bool, said: impl FnOnce(&pb::Workspace) -> String) -> Fallible {
    let result::Value::Workspace(w) = expect_value(value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    if json {
        println!("{}", workspaces_json::workspace_json(&w));
    } else {
        println!("{}", said(&w));
    }
    Ok(())
}

pub(crate) const GONE: &str = "that workspace isn't on this runner any more";

/// `farcooler worktree assign`: give a worktree to a workspace, whoever
/// claimed it before. The workspace is looked for in the worktree's own
/// repository.
pub(crate) async fn assign_worktree(link: &mut Link, worktree: &str, to: &str, json: bool) -> Fallible {
    require_workstreams(link)?;
    let worktrees = list_worktrees(link).await?;
    let wt = crate::find_worktree(&worktrees, worktree)?;
    let repository = uuid_of(&wt.repository_id);
    let repositories = crate::list_repositories(link).await?;
    let mine = workspaces_on(link, Some(repository)).await?;
    let ws = resolve_workspace(&mine, &repositories, to)?;
    let r = link
        .call(assign_request(uuid_of(&wt.id), uuid_of(&ws.id)))
        .await
        .map_err(|e| workspace_refused(e, "that worktree or workspace isn't on this runner any more", "that worktree could not be assigned"))?;
    let result::Value::Worktree(w) = expect_value(r.value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    if json {
        println!(
            "{}",
            serde_json::json!({
                "id": uuid_of(&w.id).to_string(),
                "short": short_bytes(&w.id),
                "workspace": workspaces_json::workspace_of(w.workspace_id.as_deref()),
                "claim_source": w.claim_source,
            })
        );
    } else {
        println!("{} belongs to {} now", w.task_name, ws.name);
    }
    Ok(())
}

/// `worktree.assign`, naming the capability without which an older runner
/// would not know the method.
pub(crate) fn assign_request(worktree: Uuid, workspace: Uuid) -> pb::Request {
    needs_workstreams(with(
        req_for("worktree.assign", worktree),
        request::Payload::WorktreeAssign(pb::WorktreeAssign { workspace_id: id_bytes(workspace) }),
    ))
}

/// `farcooler terminal set-role`.
pub(crate) async fn set_role(runner: Option<&str>, terminal: &str, role: Role, json: bool) -> Fallible {
    let mut link = connect_to(runner).await?;
    require_workstreams(&link)?;
    let terminals = crate::list_terminals(&mut link, None).await?;
    let t = resolve(&terminals, terminal, |t| &t.id, "terminal")?;
    let id = uuid_of(&t.id);
    let r = link
        .call(set_role_request(id, role))
        .await
        .map_err(|e| workspace_refused(e, "that terminal isn't on this runner any more", "that role could not be set"))?;
    let result::Value::Terminal(t) = expect_value(r.value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    if json {
        println!(
            "{}",
            serde_json::json!({
                "id": uuid_of(&t.id).to_string(),
                "short": short_bytes(&t.id),
                "role": workspaces_json::role_word(t.role),
                "workspace": workspaces_json::workspace_of(t.workspace_id.as_deref()),
            })
        );
    } else {
        let said = match workspaces_json::role_word(t.role) {
            Some("orchestrator") => "its workspace's orchestrator",
            Some("agent") => "an agent",
            Some("shell") => "a shell",
            _ => "a terminal of a role this Far Cooler doesn't know",
        };
        println!("terminal {} is {said} now", short_bytes(&t.id));
    }
    Ok(())
}

pub(crate) fn set_role_request(terminal: Uuid, role: Role) -> pb::Request {
    needs_workstreams(with(
        req_for("terminal.set_role", terminal),
        request::Payload::TerminalSetRole(pb::TerminalSetRole { role: role.wire() as i32 }),
    ))
}

/// `workspace.start_orchestrator`. A `read` names the capability without
/// which an older runner would drop it and start the orchestrator without
/// its handoff (`capability::ORCHESTRATOR_HANDOFF`).
pub(crate) fn start_orchestrator_request(
    workspace: Uuid,
    harness: &str,
    replace: bool,
    read: Option<&str>,
) -> pb::Request {
    let mut r = with(
        req_for("workspace.start_orchestrator", workspace),
        request::Payload::WorkspaceStartOrchestrator(pb::WorkspaceStartOrchestrator {
            harness: harness.to_string(),
            replace,
            handoff_task: read.unwrap_or_default().to_string(),
        }),
    );
    if read.is_some() {
        r.required_capabilities.push(capability::ORCHESTRATOR_HANDOFF.to_string());
    }
    r
}

/// `r`, refused by a runner too old to have workspaces rather than answered
/// with a field or method it doesn't know.
pub(crate) fn needs_workstreams(mut r: pb::Request) -> pb::Request {
    r.required_capabilities.push(capability::WORKSTREAMS.to_string());
    r
}

/// Whether the runner said it has workspaces, in its handshake.
pub(crate) fn has_workstreams(capabilities: &[String]) -> bool {
    capabilities.iter().any(|c| c == capability::WORKSTREAMS)
}

fn require_workstreams(link: &Link) -> Result<(), String> {
    if has_workstreams(link.daemon_capabilities()) { Ok(()) } else { Err(NO_WORKSPACES.to_string()) }
}

/// `FARCOOLER_WORKSPACE`, if it names a workspace at all. Empty, or not a
/// uuid, is no workspace: a shell that exported it empty is not in one.
pub(crate) fn pane_workspace(raw: Option<String>) -> Option<Uuid> {
    raw.as_deref().map(str::trim).filter(|s| !s.is_empty()).and_then(|s| Uuid::parse_str(s).ok())
}

/// Every workspace on the runner, or one repository's, Main first.
pub(crate) async fn workspaces_on<L: DispatchLink>(
    link: &mut L,
    repository: Option<Uuid>,
) -> Result<Vec<pb::Workspace>, Box<dyn Error>> {
    let envelope = match repository {
        Some(id) => req_for("workspace.list", id),
        None => req("workspace.list"),
    };
    let r = link
        .call(needs_workstreams(envelope))
        .await
        .map_err(|e| workspace_refused(e, "that repository isn't on this runner", "the workspaces could not be read"))?;
    let result::Value::WorkspaceList(l) = expect_value(r.value)? else {
        return Err(crate::daemon_link::UNREADABLE.into());
    };
    Ok(l.items)
}

/// One workspace by the name a person typed, and the repositories, for
/// saying which repository it is in.
async fn named(
    link: &mut Link,
    repo: Option<&str>,
    given: &str,
    env: Option<Uuid>,
) -> Result<(pb::Workspace, Vec<pb::Repository>), Box<dyn Error>> {
    let repositories = crate::list_repositories(link).await?;
    let all = workspaces_on(link, None).await?;
    let scoped = scope(&all, &repositories, repo, env)?;
    let ws = resolve_workspace(&scoped, &repositories, given)?.clone();
    Ok((ws, repositories))
}

/// The workspaces a bare name is looked for among: `--repo`'s, or the only
/// repository's, or those of the repository the pane's own workspace is in.
/// Failing all three, every one — and `resolve_workspace` refuses a name two
/// repositories share rather than picking.
pub(crate) fn scope(
    all: &[pb::Workspace],
    repositories: &[pb::Repository],
    repo: Option<&str>,
    env: Option<Uuid>,
) -> Result<Vec<pb::Workspace>, String> {
    let in_repository = |id: &[u8]| all.iter().filter(|w| w.repository_id.as_ref() == id).cloned().collect();
    if let Some(name) = repo {
        return Ok(in_repository(&resolve_repository(repositories, name)?.id));
    }
    if let [only] = repositories {
        return Ok(in_repository(&only.id));
    }
    if let Some(own) = env.and_then(|id| all.iter().find(|w| uuid_of(&w.id) == id)) {
        return Ok(in_repository(&own.repository_id));
    }
    Ok(all.to_vec())
}

/// A workspace by name, ignoring case, then by task prefix, then by the end
/// of its id. A name two workspaces share is refused with both named, and
/// the repository each is in.
pub(crate) fn resolve_workspace<'a>(
    workspaces: &'a [pb::Workspace],
    repositories: &[pb::Repository],
    given: &str,
) -> Result<&'a pb::Workspace, String> {
    let needle = given.trim().to_lowercase();
    let by_name: Vec<&pb::Workspace> = workspaces.iter().filter(|w| w.name.to_lowercase() == needle).collect();
    match by_name.as_slice() {
        [one] => return Ok(one),
        [] => {}
        several => {
            let listed: Vec<String> = several
                .iter()
                .map(|w| format!("{} ({}, in {})", w.name, w.task_prefix, repository_name(repositories, &w.repository_id)))
                .collect();
            return Err(format!(
                "{} workspaces are called \"{given}\": {}. name one by its prefix, or say which repository with --repo",
                several.len(),
                listed.join(", ")
            ));
        }
    }
    if let Some(w) = workspaces.iter().find(|w| w.task_prefix.to_lowercase() == needle) {
        return Ok(w);
    }
    resolve(workspaces, given, |w| &w.id, "workspace").map_err(String::from)
}

fn repository_name(repositories: &[pb::Repository], id: &[u8]) -> String {
    repositories.iter().find(|r| r.id.as_ref() == id).map_or_else(|| short_bytes(id), |r| r.display_name.clone())
}

/// The repository a new workspace goes in: the one named, then the one the
/// pane's own workspace is in, then the only one there is.
pub(crate) fn repository_to_create_in(
    repositories: &[pb::Repository],
    all: &[pb::Workspace],
    repo: Option<&str>,
    env: Option<Uuid>,
) -> Result<Uuid, String> {
    if let Some(name) = repo {
        return Ok(uuid_of(&resolve_repository(repositories, name)?.id));
    }
    if let Some(own) = env.and_then(|id| all.iter().find(|w| uuid_of(&w.id) == id)) {
        return Ok(uuid_of(&own.repository_id));
    }
    match repositories {
        [only] => Ok(uuid_of(&only.id)),
        [] => Err("no repository is registered here. add one with `farcooler repo register`".into()),
        several => Err(format!(
            "this runner has {} repositories. name one with --repo: {}",
            several.len(),
            several.iter().map(|r| r.display_name.as_str()).collect::<Vec<_>>().join(", ")
        )),
    }
}

/// `workspace list --json`: the objects `workspaces_json` builds, which are
/// the same ones `worktree list --json` carries in its envelope.
pub(crate) fn list_json(workspaces: &[pb::Workspace]) -> serde_json::Value {
    serde_json::json!({ "workspaces": workspaces.iter().map(workspaces_json::workspace_json).collect::<Vec<_>>() })
}

fn render_list(workspaces: &[pb::Workspace], repositories: &[pb::Repository]) -> String {
    if workspaces.is_empty() {
        return "no workspaces yet\n".into();
    }
    let mut out = String::new();
    for w in workspaces {
        let orchestrator = workspaces_json::workspace_json(w)["orchestrator"]
            .as_str()
            .map(|id| format!("  orchestrator {}", &id.replace('-', "")[24..]))
            .unwrap_or_default();
        let line = format!(
            "{}  {:20}  {:8}  {:16}{}{}",
            short_bytes(&w.id),
            truncate(&w.name, 20),
            w.task_prefix,
            truncate(&repository_name(repositories, &w.repository_id), 16),
            if w.is_main { "  main" } else { "" },
            orchestrator,
        );
        out.push_str(line.trim_end());
        out.push('\n');
    }
    out
}

fn render_show(ws: &pb::Workspace, repositories: &[pb::Repository], worktrees: &[pb::Worktree]) -> String {
    let json = workspaces_json::workspace_json(ws);
    let mut out = format!("{}  {}{}\n", short_bytes(&ws.id), ws.name, if ws.is_main { "  (main)" } else { "" });
    out.push_str(&format!("  repository    {}\n", repository_name(repositories, &ws.repository_id)));
    out.push_str(&format!("  task prefix   {}\n", ws.task_prefix));
    out.push_str(&format!("  orchestrator  {}\n", json["orchestrator"].as_str().unwrap_or("none running")));
    if let Some(lead) = &ws.lead {
        let name = ws.lead_name.as_deref().filter(|n| !n.is_empty());
        out.push_str(&format!("  lead          {}\n", name.map_or("the runner's owner".to_string(), |n| format!("{n} ({lead})"))));
    }
    if let Some(on) = ws.wake_on_answer {
        out.push_str(&format!("  wake agent    {}\n", if on { "on" } else { "off" }));
    }
    if let Some(charter) = json["charter"].as_str() {
        out.push_str(&format!("  charter       {charter}\n"));
    }
    let owned: Vec<&pb::Worktree> =
        worktrees.iter().filter(|w| w.workspace_id.as_deref() == Some(ws.id.as_ref())).collect();
    if owned.is_empty() {
        out.push_str("  worktrees     none yet\n");
    }
    for (n, w) in owned.iter().enumerate() {
        let label = if n == 0 { "worktrees" } else { "" };
        out.push_str(&format!("  {label:13} {}  {}\n", short_bytes(&w.id), w.task_name));
    }
    out
}

/// Name an admitted attempt distinctly from a stale schedule version.
fn check_in_refused(e: ClientError, fallback: &str) -> Refused {
    if let ClientError::Daemon { code, what, .. } = &e
        && *code == pb::ErrorCode::ResourceConflict as i32 && what.is_empty()
    {
        return Refused::naming(
            "the schedule changed or an admitted check-in is in flight; inspect it and try again".to_string(),
            *code, String::new(),
        );
    }
    if let ClientError::Daemon { what, code, .. } = &e
        && what == "not_yours" && fallback == "the check-in could not be enabled"
    {
        return Refused::naming(
            "only the runner's owner, this workspace's lead or a Maintainer can turn hourly check-ins on".to_string(),
            *code, what.clone(),
        );
    }
    workspace_refused(e, GONE, fallback)
}

/// A refusal of a workspace command, in words.
///
/// An `invalid-argument` is the runner's own sentence for the word it sent
/// (`farcooler_core::error::sentence`) — "That prefix is already used by
/// another workspace." — and never the word. `not-found` is `missing`, which
/// each command words for what it looked up. Anything else is the board's
/// `refusal`, with `fallback` for a word this build has no sentence for. The
/// runner's code rides along either way, for `--json`'s `code:` line.
pub(crate) fn workspace_refused(e: ClientError, missing: &str, fallback: &str) -> Refused {
    let (code, what) = match &e {
        ClientError::Daemon { code, what, .. } => (*code, what.as_str()),
        _ => return refusal(e, fallback),
    };
    let said = match farcooler_core::error::word_for(code) {
        "invalid-argument" if what == "command_preset" => "an orchestrator runs claude, codex or cursor".to_string(),
        "invalid-argument" => said_about(what)
            .or_else(|| farcooler_core::error::sentence(what))
            .unwrap_or(fallback)
            .to_string(),
        "not-found" => missing.to_string(),
        "resource-conflict" => said_about(what)
            .unwrap_or("that workspace changed while you were reading it. run the command again")
            .to_string(),
        "scope-denied" => "this client may read workspaces but not change them".to_string(),
        "capability-unsupported" => NO_WORKSPACES.to_string(),
        _ => return refusal(e, fallback),
    };
    Refused::naming(said, code, what.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn displayed_acknowledgement_survives_cli_parse_and_wire_after_reread() {
        use clap::Parser;
        use prost::Message;
        let displayed = uuid::Uuid::parse_str("00000000-0000-0000-0000-000000000001").unwrap();
        let current = uuid::Uuid::parse_str("00000000-0000-0000-0000-000000000002").unwrap();
        let occurrence_a = uuid::Uuid::parse_str("00000000-0000-0000-0000-000000000003").unwrap();
        let occurrence_b = uuid::Uuid::parse_str("00000000-0000-0000-0000-000000000004").unwrap();
        let argv = "farcooler workspace check-in WS --repo REPO enable --task KEY --acknowledge-uncertain --expected-generation 00000000-0000-0000-0000-000000000001 --expected-occurrence 00000000-0000-0000-0000-000000000003 --json";
        let crate::Command::Workspace(WorkspaceCmd::CheckIn { action: CheckInAction::Enable { task, acknowledge_uncertain, expected_generation, expected_occurrence }, .. }) =
            crate::Cli::try_parse_from(argv.split_whitespace()).unwrap().command else { panic!("enable") };
        assert_eq!(task, "KEY");
        let task_id = id(7);
        for fresh in [current, displayed] {
            let payload = check_in_enable_payload(task_id.clone(), id_bytes(fresh), id_bytes(occurrence_b), expected_generation, expected_occurrence, acknowledge_uncertain);
            let decoded = pb::CheckInEnable::decode(payload.encode_to_vec().as_slice()).unwrap();
            assert_eq!(decoded.expected_generation, id_bytes(displayed));
            assert_eq!(decoded.expected_occurrence, id_bytes(occurrence_a));
            assert_eq!(decoded.task_id, task_id);
            assert!(decoded.acknowledge_uncertain);
        }
        let ordinary = check_in_enable_payload(task_id, id_bytes(current), id_bytes(occurrence_b), None, None, true);
        assert_eq!(ordinary.expected_generation, id_bytes(current));
        assert_eq!(ordinary.expected_occurrence, id_bytes(occurrence_b));
    }

    /// A workspace refusal keeps the runner's `what`, so `--json` can say
    /// `what: orchestrator_taken` under its code, as the board's do.
    #[test]
    fn a_workspace_refusal_keeps_its_what() {
        let refused = workspace_refused(
            ClientError::Daemon {
                code: pb::ErrorCode::InvalidArgument as i32,
                retryable: false,
                message: "invalid argument: orchestrator_taken".into(),
                what: "orchestrator_taken".into(),
            },
            "gone",
            "fallback",
        );
        assert_eq!(refused.what(), Some("orchestrator_taken"));
        assert_eq!(refused.to_string(), "this workspace already has an orchestrator running");
    }

    fn id(n: u8) -> bytes::Bytes {
        bytes::Bytes::copy_from_slice(&[n; 16])
    }

    fn repository(n: u8, name: &str) -> pb::Repository {
        pb::Repository { id: id(n), display_name: name.into(), ..Default::default() }
    }

    fn workspace(n: u8, repository: u8, name: &str, prefix: &str) -> pb::Workspace {
        pb::Workspace {
            id: id(n),
            repository_id: id(repository),
            name: name.into(),
            task_prefix: prefix.into(),
            is_main: name == "Main",
            ..Default::default()
        }
    }

    /// Two repositories, each with a Main and a Billing.
    fn two_repositories() -> (Vec<pb::Repository>, Vec<pb::Workspace>) {
        (
            vec![repository(1, "api"), repository(2, "web")],
            vec![
                workspace(11, 1, "Main", "api"),
                workspace(12, 1, "Billing", "bil"),
                workspace(21, 2, "Main", "web"),
                workspace(22, 2, "Billing", "wbil"),
            ],
        )
    }

    /// Name, ignoring case, then prefix, then id; a name two workspaces share
    /// is refused, naming both and where they are.
    #[test]
    fn a_workspace_is_named_by_name_then_prefix_then_id() {
        let (repositories, all) = two_repositories();
        let api = scope(&all, &repositories, Some("api"), None).unwrap();
        assert_eq!(resolve_workspace(&api, &repositories, "billing").unwrap().id, id(12));
        assert_eq!(resolve_workspace(&all, &repositories, "WBIL").unwrap().id, id(22));
        let tail = &uuid_of(&id(21)).simple().to_string()[24..];
        assert_eq!(resolve_workspace(&all, &repositories, tail).unwrap().id, id(21));

        let refused = resolve_workspace(&all, &repositories, "Billing").unwrap_err();
        assert!(refused.contains("in api") && refused.contains("in web") && refused.contains("--repo"), "{refused}");
        assert!(resolve_workspace(&all, &repositories, "Payments").is_err());
    }

    /// A bare name is looked for in `--repo`, then the only repository, then
    /// the pane's own workspace's repository, and only then everywhere.
    #[test]
    fn a_bare_name_is_looked_for_in_the_panes_own_repository() {
        let (repositories, all) = two_repositories();
        let in_web = scope(&all, &repositories, None, Some(uuid_of(&id(21)))).unwrap();
        assert_eq!(resolve_workspace(&in_web, &repositories, "Billing").unwrap().id, id(22));
        assert_eq!(resolve_workspace(&in_web, &repositories, "main").unwrap().id, id(21));
        // `--repo` beats the pane.
        let in_api = scope(&all, &repositories, Some("api"), Some(uuid_of(&id(21)))).unwrap();
        assert_eq!(resolve_workspace(&in_api, &repositories, "Main").unwrap().id, id(11));
        // A pane whose workspace is gone is no hint at all.
        assert_eq!(scope(&all, &repositories, None, Some(Uuid::from_u128(9))).unwrap().len(), 4);
        // One repository needs no hint.
        let one = scope(&all[..2], &repositories[..1], None, None).unwrap();
        assert_eq!(resolve_workspace(&one, &repositories, "Billing").unwrap().id, id(12));
    }

    /// F50: `create`'s repository is optional. The pane's workspace's
    /// repository, then the only one, and otherwise a sentence naming
    /// `--repo`.
    #[test]
    fn a_new_workspace_goes_in_the_panes_repository_or_the_only_one() {
        let (repositories, all) = two_repositories();
        assert_eq!(repository_to_create_in(&repositories, &all, None, Some(uuid_of(&id(22)))), Ok(uuid_of(&id(2))));
        assert_eq!(repository_to_create_in(&repositories, &all, Some("api"), Some(uuid_of(&id(22)))), Ok(uuid_of(&id(1))));
        assert_eq!(repository_to_create_in(&repositories[..1], &all, None, None), Ok(uuid_of(&id(1))));
        let asked = repository_to_create_in(&repositories, &all, None, None).unwrap_err();
        assert!(asked.contains("--repo"), "{asked}");
    }

    #[test]
    fn a_pane_workspace_is_a_uuid_or_nothing() {
        let ws = Uuid::now_v7();
        assert_eq!(pane_workspace(Some(format!(" {ws} "))), Some(ws));
        assert_eq!(pane_workspace(Some(String::new())), None);
        assert_eq!(pane_workspace(Some("Billing".into())), None);
        assert_eq!(pane_workspace(None), None);
    }

    #[test]
    fn check_in_commands_require_a_task_for_enablement() {
        use clap::Parser;
        let parse = |line: &str| crate::Cli::try_parse_from(line.split_whitespace());
        assert!(parse("farcooler workspace check-in-holds").is_ok());
        assert!(parse("farcooler workspace check-in-resolve-hold 00000000-0000-0000-0000-000000000001").is_ok());
        assert!(parse("farcooler workspace check-in Main show").is_ok());
        assert!(parse("farcooler workspace check-in Main disable").is_ok());
        assert!(parse("farcooler workspace check-in Main enable --task ov-1").is_ok());
        assert!(parse("farcooler workspace check-in Main enable --task ov-1 --acknowledge-uncertain --expected-generation 00000000-0000-0000-0000-000000000001").is_ok());
        assert!(parse("farcooler workspace check-in Main enable --task ov-1 --expected-generation 00000000-0000-0000-0000-000000000001").is_err());
        assert!(parse("farcooler workspace check-in Main enable").is_err());
        assert!(parse("farcooler workspace check-in Main enable --task ov-1 --command whoami").is_err());
    }

    /// The spec's spelling works as written, and the repository may be a
    /// positional or `--repo`.
    #[test]
    fn create_takes_a_name_and_a_prefix_and_an_optional_repository() {
        use clap::Parser;
        let parsed = |line: &str| match crate::Cli::try_parse_from(line.split_whitespace()).expect(line).command {
            crate::Command::Workspace(WorkspaceCmd::Create(args)) => args,
            _ => panic!("{line}"),
        };
        let a = parsed("farcooler workspace create --name Billing --prefix bil");
        assert_eq!(a.checked(), Ok(Creating { repo: None, name: "Billing", prefix: "bil" }));
        let a = parsed("farcooler workspace create api --name Billing --prefix bil");
        assert_eq!(a.checked(), Ok(Creating { repo: Some("api"), name: "Billing", prefix: "bil" }));
        let a = parsed("farcooler workspace create --repo api --name Billing --prefix bil");
        assert_eq!(a.checked(), Ok(Creating { repo: Some("api"), name: "Billing", prefix: "bil" }));
        assert!(parsed("farcooler workspace create --name Billing").checked().is_err());
        assert!(parsed("farcooler workspace create --prefix bil").checked().is_err());
        // A name typed where the old spelling put one is asked for by flag,
        // not taken as a worktree.
        let said = parsed("farcooler workspace create api Billing --prefix bil").checked().unwrap_err();
        assert!(said.contains("--name Billing") && !said.contains("worktree"), "{said}");
    }

    /// `workspace` refuses the old spelling of `workspace create` before it
    /// connects to anything: the link it would have used is never awaited.
    #[tokio::test]
    async fn the_old_create_spelling_is_refused_before_connecting() {
        use clap::Parser;
        let argv = "farcooler workspace create repo fix-it --branch fix-it".split_whitespace();
        let crate::Command::Workspace(cmd) = crate::Cli::try_parse_from(argv).expect("parses").command else {
            panic!("workspace create")
        };
        let connecting = async { Err::<Link, Box<dyn Error>>("connected to a runner".into()) };
        let said = workspace_via(cmd, false, connecting).await.expect_err("refused").to_string();
        assert!(said.contains("farcooler worktree create repo fix-it --branch fix-it"), "{said}");
    }

    /// Every refusal the runner names a word for is this CLI's sentence for
    /// it, never the word, and keeps the code for `--json`.
    #[test]
    fn a_workspace_refusal_is_said_for_its_word_and_keeps_its_code() {
        for what in ["task_prefix_taken", "main_workspace", "workspace_not_empty", "orchestrator_taken", "other_repository"] {
            let refused = workspace_refused(
                ClientError::Daemon {
                    code: pb::ErrorCode::InvalidArgument as i32,
                    retryable: false,
                    message: format!("invalid argument: {what}"),
                    what: what.into(),
                },
                "missing",
                "fallback",
            );
            assert_eq!(refused.to_string(), said_about(what).unwrap(), "{what}");
            assert_eq!(refused.word(), Some("invalid-argument"));
        }
        let unknown = workspace_refused(
            ClientError::Daemon {
                code: pb::ErrorCode::InvalidArgument as i32,
                retryable: false,
                message: "invalid argument: some_future_field".into(),
                what: "some_future_field".into(),
            },
            "missing",
            "fallback",
        );
        assert_eq!(unknown.to_string(), "fallback");
    }

    /// Each write names the capability, so an older runner refuses rather
    /// than answering a method or field it doesn't know.
    #[test]
    fn every_workspace_write_names_the_capability_it_needs() {
        let a = assign_request(Uuid::from_u128(1), Uuid::from_u128(2));
        assert_eq!(a.required_capabilities, [capability::WORKSTREAMS]);
        assert_eq!(a.target_resource_id.as_deref(), Some(Uuid::from_u128(1).as_bytes().as_slice()));
        let Some(request::Payload::WorktreeAssign(p)) = a.payload else { panic!("payload") };
        assert_eq!(p.workspace_id.as_ref(), Uuid::from_u128(2).as_bytes());

        for (role, wire) in [
            (Role::Orchestrator, pb::TerminalRole::Orchestrator),
            (Role::Agent, pb::TerminalRole::Agent),
            (Role::Shell, pb::TerminalRole::Shell),
        ] {
            let r = set_role_request(Uuid::from_u128(3), role);
            assert_eq!(r.required_capabilities, [capability::WORKSTREAMS]);
            let Some(request::Payload::TerminalSetRole(p)) = r.payload else { panic!("payload") };
            assert_eq!(p.role, wire as i32, "{role:?}");
        }
    }

    /// `--read` goes on the wire as `handoff_task`, with the capability an
    /// older runner would refuse rather than drop it; without it, neither.
    #[test]
    fn a_handoff_names_its_capability() {
        let r = start_orchestrator_request(Uuid::from_u128(1), "codex", true, Some("bil-3"));
        assert_eq!(r.required_capabilities, [capability::ORCHESTRATOR_HANDOFF]);
        let Some(request::Payload::WorkspaceStartOrchestrator(p)) = r.payload else { panic!("payload") };
        assert_eq!((p.harness.as_str(), p.replace, p.handoff_task.as_str()), ("codex", true, "bil-3"));

        let r = start_orchestrator_request(Uuid::from_u128(1), "claude", false, None);
        assert!(r.required_capabilities.is_empty());
        let Some(request::Payload::WorkspaceStartOrchestrator(p)) = r.payload else { panic!("payload") };
        assert_eq!(p.handoff_task, "");
    }

    /// `workspace set <ws> --wake-on-answer on|off` goes on the wire as the
    /// one switch, at the version read, naming both capabilities; with no
    /// setting named it's refused before connecting.
    #[tokio::test]
    async fn set_sends_the_switch_it_was_given_and_nothing_else() {
        use clap::Parser;
        let parsed = |line: &str| match crate::Cli::try_parse_from(line.split_whitespace()).expect(line).command {
            crate::Command::Workspace(cmd) => cmd,
            _ => panic!("{line}"),
        };
        let WorkspaceCmd::Set { settings, .. } = parsed("farcooler workspace set Billing --wake-on-answer off") else {
            panic!("set")
        };
        assert_eq!(settings.wake_on_answer, Some(OnOff::Off));
        assert!(crate::Cli::try_parse_from(["farcooler", "workspace", "set", "Billing", "--wake-on-answer", "maybe"]).is_err());

        let r = settings.request(Uuid::from_u128(1), 7);
        assert_eq!(r.required_capabilities, [capability::WORKSTREAMS, capability::WAKE_ON_ANSWER]);
        assert_eq!(r.method, "workspace.set_settings");
        let Some(request::Payload::WorkspaceSetSettings(p)) = r.payload else { panic!("payload") };
        assert_eq!((p.wake_on_answer, p.expected_version), (Some(false), Some(7)));
        let WorkspaceCmd::Set { settings: on, .. } = parsed("farcooler workspace set Billing --wake-on-answer on") else {
            panic!("set")
        };
        let Some(request::Payload::WorkspaceSetSettings(p)) = on.request(Uuid::from_u128(1), 7).payload else {
            panic!("payload")
        };
        assert_eq!(p.wake_on_answer, Some(true));

        let connecting = async { Err::<Link, Box<dyn Error>>("connected to a runner".into()) };
        let said = workspace_via(parsed("farcooler workspace set Billing"), false, connecting)
            .await
            .expect_err("refused")
            .to_string();
        assert!(said.contains("--wake-on-answer") && said.contains("--landing"), "{said}");
    }
}

#[cfg(test)]
mod workflow_file_tests {
    use clap::Parser;
    #[test]
    fn file_draft_and_template_forms_are_exclusive() {
        assert!(crate::Cli::try_parse_from(["farcooler", "workspace", "workflow-draft", "main", "--file", "bundle.json"]).is_ok());
        assert!(crate::Cli::try_parse_from(["farcooler", "workspace", "workflow-draft", "main", "ticket-push", "--reason", "checks"]).is_ok());
        assert!(crate::Cli::try_parse_from(["farcooler", "workspace", "workflow-draft", "main", "ticket-push", "--file", "bundle.json"]).is_err());
        assert!(crate::Cli::try_parse_from(["farcooler", "workspace", "workflow-draft", "main", "--file", "bundle.json", "--gate", "true"]).is_err());
    }
}
