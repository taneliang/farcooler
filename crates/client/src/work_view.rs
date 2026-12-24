//! Presentation for starting and recovering work on a paired runner.
use farcooler_protocol::v1::{self as wire, AgentActivity, TerminalRole, TerminalState, WorktreeState};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    pub scope: String,
    pub workspaces: Vec<Workspace>,
    pub repositories: Vec<Choice>,
    pub worktrees: Vec<Worktree>,
    pub terminals: Vec<Terminal>,
    /// `Host.agents_found`; `None` from a runner that didn't say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub is_main: bool,
    pub repository: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orchestrator: Option<String>,
    /// Its task prefix, and the ones it had before that are still its own:
    /// what a link calls it (ov-1885). Empty from an older runner.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub prefix: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub former: Vec<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Choice {
    pub id: String,
    pub label: String,
}

#[derive(Serialize, Deserialize)]
pub struct Worktree {
    pub id: String,
    /// The name it was given, which a link calls it by (ov-1885).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    pub label: String,
    pub repository: String,
    pub workspace: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Terminal {
    pub id: String,
    pub title: String,
    pub worktree: String,
    pub workspace: Option<String>,
    pub agent: bool,
    #[serde(default)]
    pub orchestrator: bool,
    pub state: String,
    pub columns: u32,
    pub rows: u32,
    /// `Terminal.restart_refusal`: the runner's word against this caller.
    #[serde(default, rename = "restartRefusal", skip_serializing_if = "Option::is_none")]
    pub restart_refusal: Option<String>,
    /// The ticket this agent was opened for, by id (ov-1757): what opens its page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    /// Its own task list, where the runner can read one: how many are done, of how many.
    #[serde(default, rename = "planDone", skip_serializing_if = "Option::is_none")]
    pub plan_done: Option<u32>,
    #[serde(default, rename = "planTotal", skip_serializing_if = "Option::is_none")]
    pub plan_total: Option<u32>,
    /// The agent and the model it was launched with, as a tooltip names them ("Claude Code · opus").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
}

/// The agent a launch command runs and the model it names, or None for a shell.
fn harness(command: &str) -> Option<String> {
    let words: Vec<&str> = command.split_whitespace().collect();
    let program = words.first()?.rsplit('/').next()?;
    let agent = Preset::ALL.into_iter().filter(|p| !matches!(p, Preset::Shell))
        .find(|p| program == p.command() || program.strip_suffix("-agent") == Some(p.command()))?;
    let model = words.iter().enumerate().find_map(|(i, word)| match *word {
        "--model" | "-m" => words.get(i + 1).copied(),
        other => other.strip_prefix("--model="),
    });
    Some(match model { Some(model) => format!("{} · {model}", agent.label()), None => agent.label().into() })
}

#[derive(Default, Deserialize)]
#[serde(default)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub workspace: Option<String>,
    pub preferred_workspace: Option<String>,
    pub repository: Option<String>,
    pub worktree: Option<String>,
    pub terminal: Option<String>,
    pub stream_ended: bool,
    /// The visible terminal this browser watches without the writer lease.
    pub viewing: Option<Viewing>,
}

#[derive(Deserialize)]
pub struct Viewing {
    pub terminal: String,
    pub reason: String,
}

pub fn inventory(
    scope: &str,
    workspaces: Vec<wire::Workspace>,
    repositories: Vec<wire::Repository>,
    worktrees: Vec<wire::Worktree>,
    terminals: Vec<wire::Terminal>,
) -> Inventory {
    // The runner reports Error for a checkout with an unresolved lost pane,
    // even when the checkout itself is sound. Keep that checkout selectable.
    let with_lost_pane: std::collections::HashSet<&[u8]> = terminals.iter()
        .filter(|terminal| terminal.state == TerminalState::Lost as i32)
        .map(|terminal| terminal.worktree_id.as_ref())
        .collect();
    Inventory {
        scope: scope.into(),
        workspaces: workspaces.into_iter().filter_map(|w| Some(Workspace {
            id: id(&w.id)?,
            name: w.name,
            is_main: w.is_main,
            repository: id(&w.repository_id)?,
            orchestrator: w.orchestrator_terminal_id.as_deref().and_then(id),
            prefix: w.task_prefix,
            former: w.former_prefixes,
        })).collect(),
        repositories: repositories.into_iter().filter_map(|r| Some(Choice {
            id: id(&r.id)?,
            label: r.display_name,
        })).collect(),
        worktrees: worktrees.into_iter().filter(|w| {
            match WorktreeState::try_from(w.state) {
                Ok(WorktreeState::Ready | WorktreeState::Active) => true,
                Ok(WorktreeState::Error) => with_lost_pane.contains(w.id.as_ref()),
                _ => false,
            }
        }).filter_map(|w| Some(Worktree {
            id: id(&w.id)?,
            name: w.task_name.clone(),
            label: if w.branch.is_empty() || w.branch == w.task_name { w.task_name } else { format!("{} · {}", w.task_name, w.branch) },
            repository: id(&w.repository_id)?,
            workspace: w.workspace_id.as_deref().and_then(id),
        })).collect(),
        terminals: terminals.into_iter().filter_map(terminal).collect(),
        agents: None,
    }
}

/// Each workspace's name, and the label a list of them shows: the name with its repository's, since most are "Main".
/// Repositories can share a name too (two clones), and then the ticket prefix, which is the runner's only one, follows.
pub fn workspace_labels(workspaces: &[Workspace], repositories: &[Choice]) -> Vec<(String, String)> {
    let mut rows: Vec<(String, String)> = workspaces.iter().map(|w| {
        // One with no name of its own goes by its repository's, never by its id (ov-2035).
        let repository = repositories.iter().map(|r| (&r.id, r.label.trim())).find(|(id, label)| **id == w.repository && !label.is_empty()).map(|(_, label)| label);
        match (w.name.trim(), repository) {
            ("", repository) => { let name = repository.unwrap_or("Workspace"); (name.into(), name.into()) }
            (name, Some(repository)) => (name.into(), format!("{name} · {repository}")),
            (name, None) => (name.into(), name.into()),
        }
    }).collect();
    let mut seen = std::collections::HashMap::<String, usize>::new();
    for (_, label) in &rows { *seen.entry(label.clone()).or_default() += 1; }
    for (w, (_, label)) in workspaces.iter().zip(&mut rows) {
        if seen[label.as_str()] > 1 && !w.prefix.is_empty() { *label = format!("{label} · {}", w.prefix); }
    }
    rows
}

fn id(bytes: &[u8]) -> Option<String> {
    Uuid::from_slice(bytes).ok().map(|u| u.to_string())
}

pub fn terminal(t: wire::Terminal) -> Option<Terminal> {
    let orchestrator = t.role == TerminalRole::Orchestrator as i32;
    let agent = matches!(TerminalRole::try_from(t.role), Ok(TerminalRole::Agent | TerminalRole::Orchestrator))
        || !matches!(AgentActivity::try_from(t.activity), Ok(AgentActivity::None | AgentActivity::Unspecified) | Err(_));
    Some(Terminal {
        id: id(&t.id)?,
        worktree: id(&t.worktree_id).unwrap_or_default(),
        title: if t.title.is_empty() { "Terminal".into() } else { t.title },
        workspace: t.workspace_id.as_deref().and_then(id),
        state: TerminalState::try_from(t.state).map(|s| s.as_str_name().trim_start_matches("TERMINAL_STATE_").to_ascii_lowercase()).unwrap_or_else(|_| "unknown".into()),
        columns: t.columns,
        rows: t.rows,
        agent,
        orchestrator,
        restart_refusal: t.restart_refusal,
        task: t.task_id.as_deref().and_then(id).filter(|_| !orchestrator),
        plan_done: t.plan_done,
        plan_total: t.plan_total,
        harness: harness(&t.command_preset),
    })
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Intent {
    Create { repository: Uuid, workspace: Option<Uuid>, name: String, branch: String },
    Start {
        worktree: Uuid,
        preset: Preset,
        /// One of the preset's models, or empty for the agent's own default.
        #[serde(default)]
        model: String,
    },
    Rename { terminal: Uuid, name: String },
    Close { terminal: Uuid },
    /// Bring back a terminal whose process exited, failed or was lost.
    Restart { terminal: Uuid },
    /// Restart a workspace's orchestrator, running or not.
    RestartOrchestrator { terminal: Uuid },
    /// Open an agent on a ticket (ov-2033), in the ticket's worktree or in one made and named for it.
    StartOnTicket { ticket: Uuid, preset: Preset },
    /// Open an orchestrator for a workspace that has none running (ov-1896), with this agent.
    StartOrchestrator { workspace: Uuid, harness: Preset },
}

/// What New Terminal can open. The agents and their models are the Mac
/// app's (`Agents.all` in Composer.swift; a test holds the two together).
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    Shell,
    Claude,
    Codex,
    Cursor,
}

impl Preset {
    pub const ALL: [Preset; 4] = [Self::Shell, Self::Claude, Self::Codex, Self::Cursor];

    pub fn label(self) -> &'static str {
        match self { Self::Shell => "Shell", Self::Codex => "Codex", Self::Claude => "Claude Code", Self::Cursor => "Cursor" }
    }

    pub fn command(self) -> &'static str {
        match self { Self::Shell => "shell", Self::Codex => "codex", Self::Claude => "claude", Self::Cursor => "cursor" }
    }

    /// A short list, not an exhaustive one; the empty model is the agent's
    /// own default.
    pub fn models(self) -> &'static [&'static str] {
        match self {
            Self::Shell => &[],
            Self::Claude => &["opus", "sonnet", "haiku"],
            Self::Codex => &["gpt-5.6-sol", "gpt-5.6-sol-high"],
            Self::Cursor => &["auto", "sonnet-4.5", "gpt-5"],
        }
    }

    /// The program `Host.agents_found` names it by.
    fn program(self) -> Option<&'static str> {
        match self { Self::Shell => None, Self::Cursor => Some("cursor-agent"), _ => Some(self.command()) }
    }

    /// The `command_preset` the runner launches, `agent` or `agent:model`;
    /// `None` for a model this agent doesn't list.
    pub fn launch(self, model: &str) -> Option<String> {
        match model {
            "" => Some(self.command().into()),
            model if self.models().contains(&model) => Some(format!("{}:{model}", self.command())),
            _ => None,
        }
    }

    /// Whether the runner said which agents it has (`Host.agents_found`), and this isn't one.
    pub fn missing(self, found: Option<&[String]>) -> bool {
        self.program().is_some_and(|program| found.is_some_and(|f| !f.iter().any(|p| p == program)))
    }

    /// Its label in a picker, saying when it isn't installed.
    pub fn offered(self, found: Option<&[String]>) -> String {
        if self.missing(found) { format!("{} · Not Installed", self.label()) } else { self.label().into() }
    }

    fn choice(self, found: Option<&[String]>) -> Value {
        let models: Vec<Value> = if self.models().is_empty() { Vec::new() } else {
            std::iter::once(json!({"id": "", "label": "Default Model"}))
                .chain(self.models().iter().map(|m| json!({"id": m, "label": crate::plan_view::words::model(m)})))
                .collect()
        };
        json!({"id": self.command(), "label": self.offered(found), "unavailable": self.missing(found), "models": models})
    }
}

const RESTART_ORCHESTRATOR: &str = "Restart Orchestrator";

pub const TAKE_OVER_TERMINAL: &str = "Take Over";

pub const READ_ONLY: &str = "This browser has read-only access to the runner. A device with control access can open the terminal and make changes.";

/// Why no agent is started by hand on a ticket of a workspace that runs a workflow (`by_hand` in the daemon).
pub const WORKFLOW_STARTS: &str = "This workspace’s workflow starts the agents on its tickets.";

const NOT_YOURS: &str = "Your account can’t manage this terminal on the runner.";
const NOT_LEAD: &str = "Only this workspace’s lead or the runner’s owner can restart its orchestrator.";

pub fn failure(word: &str, code: &str, what: &str) -> &'static str {
    match (word, code, what) {
        (_, "scope-denied", _) => READ_ONLY,
        (_, "not-yours", "not_lead") => NOT_LEAD,
        (_, "not-yours", _) => NOT_YOURS,
        (_, "not-found", _) => "The selected worktree or terminal is no longer on the runner.",
        (_, "branch-exists", _) => "That branch already exists. Pick a different branch name or select its worktree.",
        (_, "worktree-exists", _) => "A worktree already uses that name. Choose it from the list or enter another name.",
        (_, _, "engine_dispatch") => WORKFLOW_STARTS,
        (_, _, "orchestrator_taken") => "This workspace already has a running orchestrator.",
        (_, "invalid-argument", "worktree_name") => "Enter a worktree name between 1 and 60 characters that includes a letter or number.",
        (_, "invalid-argument", "branch_name") => "Enter a valid Git branch name, such as feature/fix-build.",
        (_, "invalid-argument", _) => "Check the name or branch and try again.",
        (_, "running-processes", _) => "The terminal is running. Refresh its state before trying again.",
        (_, _, reason @ ("writer_busy" | "writer_taken_over" | "writer_available")) =>
            farcooler_core::error::sentence(reason).unwrap_or_default(),
        (_, _, "terminal_state_unknown" | "terminal_state_changed") => "The terminal’s state changed. Refresh it before trying again.",
        (_, "tmux-unavailable", _) => "The runner can’t open a terminal: tmux isn’t installed there, or isn’t running.",
        (_, "tmux-timed-out", _) => "tmux on the runner didn’t answer in time. Check whether the terminal opened before trying again.",
        ("writer_keys_refused", _, _) => "Keys typed while waiting for terminal input were not sent.",
        // Never sent: the page had no link, or another command still out.
        ("not_connected", _, _) => "Not sent. There’s no connection to the runner. Try again once it reconnects.",
        ("command_running", _, _) => "Not sent. Another command is still running. Try again when it finishes.",
        ("closed", _, _) => "The runner connection was lost. Reconnect and check whether the action finished before trying again.",
        ("runner_too_old", _, _) => "Update Far Cooler on the runner to use this action.",
        _ => "The runner couldn’t finish this action. Refresh the list and check its current state before trying again.",
    }
}

/// What a worktree made for a ticket is called, and its branch: the ticket's key, then its title, in lower case, cut
/// at a word to what a worktree's name holds. A title with no plain letters leaves the key.
pub fn ticket_worktree(key: &str, title: &str) -> String {
    const LONGEST: usize = 60;
    let whole = farcooler_core::names::slug(&format!("{key} {title}")).to_lowercase();
    if whole.len() <= LONGEST { return whole }
    // One past the end, so a word that just fits stays. A slug is ASCII.
    let end = whole[..=LONGEST].rfind('-').filter(|end| *end >= key.len()).unwrap_or(LONGEST);
    whole[..end].trim_end_matches('-').to_string()
}

pub fn view(inventory: &Inventory, selection: &Selection) -> Value {
    let Inventory { scope, workspaces, repositories, worktrees, terminals, agents } = inventory;
    // Control grants terminal operations. Input ownership comes from the
    // runner's separate terminal.writer response.
    let control = matches!(scope.as_str(), "control" | "host_admin");
    let readable = control || scope != "read";
    let requested = selection.terminal.as_deref().and_then(|id| terminals.iter().find(|t| t.id == id));
    let main = |repository: Option<&str>| {
        let in_repo = |w: &&Workspace| repository.is_none_or(|r| w.repository == r);
        workspaces.iter().filter(in_repo).find(|w| w.is_main)
            .or_else(|| workspaces.iter().find(in_repo))
    };
    let tree_for = |terminal: &Terminal| worktrees.iter().find(|w| w.id == terminal.worktree);
    let by_id = |id: &str| workspaces.iter().find(|w| w.id == id);
    let tree_owner = |tree: &Worktree| {
        tree.workspace.as_deref().and_then(by_id).or_else(|| main(Some(&tree.repository)))
    };
    let owner = |t: &Terminal| t.workspace.as_deref().and_then(by_id).or_else(|| tree_for(t).and_then(tree_owner));
    let requested_tree = selection.worktree.as_deref().and_then(|id| worktrees.iter().find(|tree| tree.id == id));
    let linked_workspace = requested.and_then(owner).or_else(|| requested_tree.and_then(tree_owner));
    let requested_workspace = selection.workspace.as_deref().and_then(|id| workspaces.iter().find(|w| w.id == id));
    let missing_workspace = selection.workspace.is_some() && requested_workspace.is_none() && linked_workspace.is_none();
    let workspace = if missing_workspace { None } else {
        linked_workspace.or(requested_workspace).or_else(|| {
            selection.preferred_workspace.as_deref()
                .and_then(|id| workspaces.iter().find(|w| w.id == id && selection.repository.as_ref().is_none_or(|r| w.repository == *r)))
        }).or_else(|| main(selection.repository.as_deref()))
    };
    let repository = workspace.map(|w| w.repository.as_str())
        .or(selection.repository.as_deref()).or_else(|| repositories.first().map(|r| r.id.as_str()));
    let owned_trees: Vec<_> = worktrees.iter().filter(|w| {
        let owner = tree_owner(w);
        !missing_workspace && Some(w.repository.as_str()) == repository
            && owner.map(|w| &w.id) == workspace.map(|w| &w.id)
    }).collect();
    let mut visible: Vec<_> = terminals.iter().filter(|t| {
        !missing_workspace && (workspaces.is_empty() || workspace.is_some_and(|w| owner(t).is_some_and(|o| o.id == w.id)))
    }).collect();
    let selected = requested.filter(|t| visible.iter().any(|row| row.id == t.id)).or_else(|| {
        if selection.terminal.is_some() { return None; }
        visible.iter().copied().find(|t| t.state == "running").or_else(|| visible.first().copied())
    });
    let chosen_tree = if selection.worktree.is_some() {
        requested_tree.filter(|w| owned_trees.iter().any(|owned| owned.id == w.id))
    } else {
        selected.and_then(tree_for).filter(|w| owned_trees.iter().any(|owned| owned.id == w.id))
            .or_else(|| owned_trees.first().copied())
    };

    let live = |t: &Terminal| matches!(t.state.as_str(), "running" | "starting");
    // The runner's seat wins. Older runners can identify it by role alone.
    let seat = workspace.and_then(|w| {
        visible.iter().copied().filter(|t| live(t)).find(|t| match &w.orchestrator {
            Some(id) => t.id == *id,
            None => t.orchestrator,
        })
    });
    visible.sort_by_key(|t| !seat.is_some_and(|s| s.id == t.id));
    let terminal_rows: Vec<_> = visible.into_iter().map(|t| {
        let running = t.state == "running";
        let is_seat = seat.is_some_and(|s| s.id == t.id);
        let stopped = matches!(t.state.as_str(), "exited" | "error" | "lost");
        // Why a restart is off for this person, here: their grant, then the
        // runner's own word on them.
        let refused: Option<String> = if !control {
            Some(READ_ONLY.into())
        } else {
            t.restart_refusal.as_deref().map(|what| failure("", "not-yours", what).into())
        };
        // The Mac's offers (`LostPane`, the orchestrator's menu): Restart for
        // a stopped terminal, and for the orchestrator while it runs.
        let recover = if t.state == "lost" {
            json!({
                "action": "restart", "label": "Recover Terminal",
                "sidebarLabel": "Recover", "sidebarName": format!("Recover {}", t.title),
                "disabled": refused,
            })
        } else if stopped {
            json!({
                "action": "restart", "label": if t.orchestrator { RESTART_ORCHESTRATOR } else { "Restart Terminal" },
                "disabled": refused,
            })
        } else if running && readable && selected.is_some_and(|s| s.id == t.id) && selection.stream_ended {
            json!({"action": "reattach", "label": "Reconnect Terminal"})
        } else if is_seat {
            // Another client writing to it would lose what runs under them.
            let watching = selection.viewing.as_ref().filter(|v| v.terminal == t.id)
                .map(|v| format!("{} Only the writer can restart it.", v.reason));
            json!({
                "action": "restart_orchestrator", "label": RESTART_ORCHESTRATOR,
                "confirm": "Restart the orchestrator? What it’s doing now stops. Claude Code and Codex return to their conversation.",
                "disabled": refused.or(watching),
            })
        } else {
            Value::Null
        };
        let state = match t.state.as_str() {
            "running" => "Running", "starting" => "Starting", "exited" => "Exited",
            "error" => "Error", "lost" => "Lost", _ => "State unknown",
        };
        let close = control && matches!(t.state.as_str(), "running" | "starting" | "exited" | "error" | "lost");
        json!({
            "id": t.id, "title": t.title, "agent": t.agent || is_seat, "state": state, "running": running,
            "live": live(t),
            "lost": t.state == "lost",
            "sidebarTitle": if is_seat && t.title.eq_ignore_ascii_case("orchestrator") { "" } else { &t.title },
            "sidebarBadge": if is_seat { Some("Orchestrator") } else if !running { Some(state) } else { None },
            "attach": readable && running,
            "attachNote": if !readable { READ_ONLY } else if t.state == "lost" {
                "This terminal’s process was lost. Recover it to continue."
            } else if t.state == "exited" {
                "This terminal’s process ended. Restart it to continue."
            } else if t.state == "error" {
                "The runner couldn’t start this terminal. Restart it to try again."
            } else if !running { "This terminal is currently unavailable." } else { "" },
            "access": if readable { "" } else { "Read-only" },
            "rename": control.then_some(json!({"label": "Rename Terminal"})),
            "close": close.then(|| json!({
                "label": "Close Terminal",
                "prompt": if matches!(t.state.as_str(), "running" | "starting") {
                    format!("Close “{}” and stop its running process?", t.title)
                } else { format!("Close “{}”?", t.title) },
            })),
            "recover": recover,
        })
    }).collect();

    // Every terminal here and the workspace it is in: Needs you lists every
    // workspace's items, so its Open can go to a terminal this view doesn't list.
    let places: serde_json::Map<String, Value> =
        terminals.iter().map(|t| (t.id.clone(), json!(owner(t).map(|w| &w.id)))).collect();

    // The ticket each agent works, whose page is where its terminal shows (ov-1757). Only those the Agents list
    // (`glacier_shell::agents`) has, for the page shows no other: a lost one keeps the page that recovers it.
    let tickets: serde_json::Map<String, Value> =
        terminals.iter().filter(|t| t.agent && !t.orchestrator && matches!(t.state.as_str(), "running" | "starting" | "exited" | "error"))
            .filter_map(|t| Some((t.id.clone(), json!(t.task.as_ref()?)))).collect();

    let notice = if missing_workspace {
        "This workspace is no longer on the runner."
    } else if selected.is_none() && selection.terminal.is_some() {
        "This terminal is no longer on the runner."
    } else if selection.worktree.is_some() && chosen_tree.is_none() {
        "This checkout is no longer available."
    } else if !readable {
        READ_ONLY
    } else if selection.stream_ended {
        "This terminal’s connection ended. Reconnect it to continue."
    } else if selected.is_none() {
        "No terminals here yet."
    } else {
        ""
    };
    let workspace_rows: Vec<_> = workspaces.iter().zip(workspace_labels(workspaces, repositories)).map(|(w, (name, label))| {
        json!({"id": w.id, "name": name, "isMain": w.is_main, "repository": w.repository, "label": label})
    }).collect();
    json!({
        "workspaces": workspace_rows, "repositories": repositories, "worktrees": owned_trees,
        "workspace": workspace.map(|w| &w.id), "repository": repository,
        "orchestrator": seat.map(|terminal| &terminal.id),
        "worktree": chosen_tree.map(|w| &w.id), "terminal": selected.map(|t| &t.id), "terminals": terminal_rows,
        "places": places, "tickets": tickets,
        "notice": notice,
        "missingTerminal": selected.is_none() && selection.terminal.is_some(),
        "labels": {
            "gone": "That terminal is gone.",
            "open": "New Terminal", "link": "Workspace Link", "repository": "Repository", "worktree": "Worktree",
            "close": "Done", "refresh": "Refresh", "emptyTree": "No worktrees available",
        },
        "create": (repository.is_some() && !missing_workspace).then(|| json!({
            "open": "New Worktree", "submit": "Create Worktree", "name": "Worktree Name", "branch": "Branch",
            "disabled": (!control).then_some(READ_ONLY),
        })),
        "start": chosen_tree.is_some().then(|| json!({
            "preset": "Terminal Type", "model": "Model", "submit": "Start Terminal",
            "presets": Preset::ALL.map(|preset| preset.choice(agents.as_deref())),
            "disabled": (!control).then_some(READ_ONLY),
        })),
    })
}

#[cfg(test)]
mod tests;
