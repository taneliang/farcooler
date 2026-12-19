//! The web client's commands with a key somebody may choose, and which page a browser may restore.
//!
//! What a command does is here; drawing the Keyboard Shortcuts dialog and doing the effect is the page's.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Page {
    Needs,
    Board,
    Plan,
    Landings,
    Ticket,
    Terminal,
    Workflow,
}

#[derive(Deserialize)]
struct WorkAction {
    label: String,
    /// Why it's off. A command that is off isn't offered.
    #[serde(default)]
    disabled: Option<String>,
}

/// The terminal whose own page is open.
#[derive(Deserialize)]
struct Terminal {
    rename: Option<WorkAction>,
    close: Option<WorkAction>,
    recover: Option<WorkAction>,
}

#[derive(Deserialize)]
struct Context {
    page: Page,
    workspace: bool,
    start_work: Option<String>,
    /// A terminal's screen is being drawn, on its own page or a ticket's Terminal tab.
    #[serde(default)]
    screen: bool,
    #[serde(default)]
    terminal: Option<Terminal>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
enum Command {
    Shortcuts,
    Needs,
    Board,
    Plan,
    Workflow,
    ClosePage,
    StartWork,
    RenameTerminal,
    CloseTerminal,
    RecoverTerminal,
    Tickets,
}

impl Command {
    fn label(self) -> &'static str {
        match self {
            Self::Shortcuts => "Keyboard Shortcuts",
            Self::Needs => "Needs You",
            Self::Board => "Board",
            Self::Plan => "Plan",
            Self::Workflow => "Workflow Runs",
            Self::ClosePage => "Close Page",
            Self::StartWork => "New Terminal",
            Self::RenameTerminal => "Rename Terminal",
            Self::CloseTerminal => "Close Terminal",
            Self::RecoverTerminal => "Recover Terminal",
            Self::Tickets => "Tickets on Screen",
        }
    }

    fn default_key(self) -> Option<&'static str> {
        match self {
            Self::Tickets => Some("j"),
            _ => None,
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Intent {
    #[default]
    Present,
    Run { command: Command },
    Key { key: String, alt: bool, shift: bool, ctrl: bool, meta: bool, editing: bool, terminal: bool, modal: bool },
    Bind { command: Command, key: Option<String> },
}

#[derive(Deserialize)]
struct Request {
    context: Context,
    /// By command name, as saved; a name this build no longer has is dropped.
    #[serde(default)]
    bindings: BTreeMap<String, Option<String>>,
    #[serde(default)]
    intent: Intent,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Effect {
    None,
    Navigate { page: Page },
    Shortcuts,
    ClosePage,
    Work { command: Command },
    Tickets,
}

#[derive(Serialize)]
struct Action<'a> {
    id: Command,
    label: &'a str,
    key: Option<String>,
    enabled: bool,
}

const COMMANDS: [Command; 11] = [
    Command::Shortcuts, Command::Needs, Command::Board, Command::Plan, Command::Workflow, Command::ClosePage,
    Command::StartWork, Command::RenameTerminal, Command::CloseTerminal, Command::RecoverTerminal, Command::Tickets,
];

impl Context {
    fn work_label(&self, command: Command) -> Option<&str> {
        let terminal = self.terminal.as_ref();
        match command {
            Command::StartWork => return self.start_work.as_deref(),
            Command::RenameTerminal => terminal?.rename.as_ref(),
            Command::CloseTerminal => terminal?.close.as_ref(),
            Command::RecoverTerminal => terminal?.recover.as_ref(),
            _ => None,
        }.filter(|action| action.disabled.is_none()).map(|action| action.label.as_str())
    }

    fn allowed(&self, command: Command) -> bool {
        match command {
            Command::Board | Command::Workflow => self.workspace,
            Command::Tickets => self.screen,
            Command::StartWork | Command::RenameTerminal | Command::CloseTerminal | Command::RecoverTerminal =>
                self.work_label(command).is_some(),
            Command::ClosePage => matches!(self.page, Page::Ticket | Page::Workflow),
            _ => true,
        }
    }

    fn run(&self, command: Command) -> Effect {
        if !self.allowed(command) {
            return Effect::None;
        }
        match command {
            Command::Shortcuts => Effect::Shortcuts,
            Command::Needs => Effect::Navigate { page: Page::Needs },
            Command::Board => Effect::Navigate { page: Page::Board },
            Command::Plan => Effect::Navigate { page: Page::Plan },
            Command::Workflow => Effect::Navigate { page: Page::Workflow },
            Command::ClosePage => Effect::ClosePage,
            Command::Tickets => Effect::Tickets,
            Command::StartWork | Command::RenameTerminal | Command::CloseTerminal | Command::RecoverTerminal =>
                Effect::Work { command },
        }
    }
}

fn binding(bindings: &BTreeMap<Command, Option<String>>, command: Command) -> Option<&str> {
    // A default gives way to a key somebody already gave another command.
    let free = |key: &&str| !bindings.values().any(|taken| taken.as_deref() == Some(*key));
    bindings.get(&command).map_or_else(|| command.default_key().filter(free), |key| key.as_deref())
}

fn valid_key(key: &str) -> bool {
    key.len() == 1 && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

pub fn json(request: &str) -> String {
    let Ok(request) = serde_json::from_str::<Request>(request) else { return "{}".into() };
    let context = &request.context;
    let mut bindings: BTreeMap<Command, Option<String>> = request.bindings.into_iter()
        .filter(|(_, key)| key.as_deref().is_none_or(valid_key))
        .filter_map(|(name, key)| Some((serde_json::from_value(Value::String(name)).ok()?, key)))
        .collect();
    let mut problem = "";
    let mut handled = false;
    let effect = match request.intent {
        Intent::Present => Effect::None,
        Intent::Run { command } => context.run(command),
        Intent::Key { key, alt, shift, ctrl, meta, editing, terminal, modal } => {
            let key = key.to_ascii_lowercase();
            if alt && shift && !ctrl && !meta && !modal {
                // A terminal and a text field keep their keys, but for the one
                // command that reads the terminal itself. Its hidden text field
                // is why `editing` is true there too.
                COMMANDS.into_iter().find(|c| binding(&bindings, *c) == Some(&key) &&
                    (if terminal { *c == Command::Tickets } else { !editing }) &&
                    context.allowed(*c))
                    .map_or(Effect::None, |c| {
                        handled = true;
                        context.run(c)
                    })
            } else { Effect::None }
        }
        Intent::Bind { command, key } => {
            let key = key.map(|key| key.trim().to_ascii_lowercase()).filter(|key| !key.is_empty());
            if key.as_deref().is_some_and(|key| !valid_key(key)) {
                problem = "Enter one letter or digit, or clear the field to remove the shortcut.";
            } else if key.as_deref().is_some_and(|key| COMMANDS.into_iter().any(|c| c != command && binding(&bindings, c) == Some(key))) {
                problem = "That shortcut is already assigned.";
            } else {
                bindings.insert(command, key);
            }
            Effect::None
        }
    };
    let actions: Vec<_> = COMMANDS.into_iter().map(|id| Action {
        id, label: context.work_label(id).unwrap_or_else(|| id.label()), key: binding(&bindings, id).map(str::to_owned),
        enabled: context.allowed(id),
    }).collect();
    serde_json::json!({
        "bindings": bindings, "effect": effect, "handled": handled, "problem": problem, "actions": actions,
        "close_label": "Close", "shortcut_prefix": "Alt+Shift+",
        "shortcut_help": "Shortcuts work outside terminals and text fields. Tickets on Screen also works inside a terminal.",
    }).to_string()
}

/// Restore a page when its workspace or ticket can still be read.
pub fn page_available(page: &str, workspace: bool, ticket: bool) -> bool {
    match page {
        "board" | "landings" | "workflow" => workspace,
        "ticket" => ticket,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::{json, page_available};
    use serde_json::{Value, json as value};

    fn context(page: &str) -> Value {
        value!({ "page": page, "workspace": true, "start_work": "New Terminal", "screen": page == "terminal",
            "terminal": if page == "terminal" { value!({"rename": {"label": "Rename Terminal"}, "close": {"label": "Close Terminal"}}) } else { Value::Null } })
    }

    fn step(bindings: &Value, context: &Value, intent: Value) -> Value {
        serde_json::from_str(&json(&value!({ "context": context, "bindings": bindings, "intent": intent }).to_string())).unwrap()
    }

    fn run(context: &Value, command: &str) -> Value {
        step(&value!({}), context, value!({"kind": "run", "command": command}))["effect"].clone()
    }

    fn key(key: &str, terminal: bool, editing: bool, modal: bool) -> Value {
        value!({"kind": "key", "key": key, "alt": true, "shift": true, "ctrl": false, "meta": false, "terminal": terminal, "editing": editing, "modal": modal})
    }

    #[test]
    fn pages_come_back_only_when_their_workspace_or_ticket_can_be_read() {
        assert!(!page_available("workflow", false, true));
        assert!(!page_available("landings", false, true) && page_available("landings", true, false));
        assert!(!page_available("board", false, false) && page_available("board", true, false));
        assert!(!page_available("ticket", true, false));
        assert!(page_available("plan", false, false) && page_available("terminal", false, false));
    }

    #[test]
    fn a_terminals_commands_are_offered_only_when_its_page_has_them() {
        let page = context("terminal");
        assert_eq!(run(&page, "rename_terminal"), value!({"kind": "work", "command": "rename_terminal"}));
        assert_eq!(run(&page, "recover_terminal")["kind"], "none");
        let mut off = page.clone();
        off["terminal"]["recover"] = value!({"label": "Restart", "disabled": "Read only"});
        assert_eq!(run(&off, "recover_terminal")["kind"], "none");
        assert_eq!(run(&context("board"), "rename_terminal")["kind"], "none");
        let mut none = page.clone();
        none["start_work"] = Value::Null;
        assert_eq!(run(&none, "start_work")["kind"], "none");
        assert_eq!(run(&context("board"), "close_page")["kind"], "none");
        assert_eq!(run(&context("workflow"), "close_page")["kind"], "close_page");
    }

    #[test]
    fn shortcuts_respect_editors_and_terminals_and_reject_conflicts() {
        let page = context("ticket");
        let configured = step(&value!({}), &page, value!({"kind": "bind", "command": "board", "key": " D "}));
        assert_eq!(configured["bindings"]["board"], "d");
        let conflict = step(&configured["bindings"], &page, value!({"kind": "bind", "command": "plan", "key": "d"}));
        assert!(conflict["bindings"]["plan"].is_null());
        assert_ne!(conflict["problem"], "");
        for ignored in [key("D", true, false, false), key("D", false, true, false), key("D", false, false, true)] {
            assert_eq!(step(&configured["bindings"], &page, ignored)["handled"], false);
        }
        assert_eq!(step(&configured["bindings"], &page, key("D", false, false, false))["effect"], value!({"kind": "navigate", "page": "board"}));
    }

    #[test]
    fn tickets_on_screen_is_the_one_shortcut_a_terminal_gives_up() {
        let page = context("terminal");
        for inside in [true, false] {
            let asked = step(&value!({}), &page, key("J", inside, inside, false));
            assert_eq!(asked["handled"], true);
            assert_eq!(asked["effect"], value!({"kind": "tickets"}));
        }
        assert_eq!(step(&value!({}), &page, key("J", true, true, true))["handled"], false);
        // No terminal on screen, nothing to read.
        assert_eq!(step(&value!({}), &context("plan"), key("J", false, false, false))["handled"], false);
        // A key somebody gave another command before this one had it stays theirs.
        let bound = value!({"needs": "j"});
        assert_eq!(step(&bound, &page, key("J", true, true, false))["handled"], false);
        assert_eq!(step(&bound, &page, key("J", false, false, false))["effect"]["kind"], "navigate");
    }

    #[test]
    fn a_binding_saved_for_a_command_that_is_gone_is_dropped() {
        let kept = step(&value!({"split": "s", "tickets": "t"}), &context("terminal"), value!({"kind": "present"}));
        assert!(kept["bindings"].get("split").is_none());
        assert_eq!(kept["bindings"]["tickets"], "t");
        assert_eq!(step(&value!({"split": "s"}), &context("board"), value!({"kind": "bind", "command": "plan", "key": "s"}))["problem"], "");
    }
}
