//! Claude Code's folder-trust prompt (ov-493): the first screen claude draws
//! in a folder it hasn't been told to trust, and everything waits behind it.
//!
//! Far Cooler makes a lane's worktree under its own runtime directory, which
//! no person opened claude in, so a lane's agent can open on this prompt and
//! sit there. This names it, so the runner can offer the owner a one-tap
//! answer and say why a lane hasn't started. It's a security prompt: Far
//! Cooler never answers it on its own, and a tap presses Enter, so this must
//! never mistake another dialog for it (ov-493 review, B1).
//!
//! Its shape is `first_run`'s two-option menu, never words anywhere on the
//! screen (a permission dialog's command or diff can quote any words at all):
//!
//! - one option is `No, exit` and the other `Yes, …` naming trust (or `Yes,
//!   proceed`), **in either order, numbered or not**;
//! - above them, its title: `Accessing workspace:` or `Do you trust …?`,
//!   followed by the folder's path, which a row shows.
//!
//! Real screens: `captures/claude-trust-gate-2026-12.txt` (claude 2.1.337:
//! `No, exit` first, no numbers) and `captures/claude-trust-gate.txt`
//! (2.1.233: `1. Yes` first). Earlier claudes asked "Do you trust the files
//! in this folder?" over `1. Yes, proceed`, inside a box.

use super::first_run;

/// What a Needs You row and a lane notice call the prompt.
pub const QUESTION: &str = "Trust this folder?";

/// The prompt as read off one screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prompt {
    /// The cursor is on Yes, so one Enter trusts the folder.
    pub yes_selected: bool,
    /// The folder it asks about, as the screen prints it.
    pub folder: Option<String>,
    /// Which of the two options has the cursor, when one does.
    pub(super) cursor: Option<usize>,
    /// Which of the two options is Yes.
    pub(super) yes_at: usize,
}

/// Yes, tolerating its words: a short `Yes, …` that grants trust. 2.1.341's is
/// `Yes, I trust this folder and its repository`, 43 bytes: under a 40-byte cap
/// it went unread, and a build waited out its startup timeout (ov-1774).
fn is_yes(text: &str) -> bool {
    text.len() <= 60
        && text.starts_with("Yes")
        && (text.to_lowercase().contains("trust") || text == "Yes, proceed")
}

/// Claude's folder-trust prompt, if `screen` is it. See this module's docs.
pub fn read(screen: &str) -> Option<Prompt> {
    let menu = first_run::menu(screen)?;
    let yes_at = menu.at(is_yes)?;
    if menu.options[1 - yes_at] != "No, exit" {
        return None;
    }
    let lines = &menu.lines;
    let title = (0..menu.first).rev().find(|&i| {
        let t = &lines[i].0;
        t == "Accessing workspace:" || (t.starts_with("Do you trust") && t.ends_with('?'))
    })?;
    // The path: the lines after the title up to a blank one, rejoined where
    // the pane wrapped it.
    let folder: String = lines[title + 1..menu.first]
        .iter()
        .skip_while(|(t, _)| t.is_empty())
        .take_while(|(t, _)| !t.is_empty())
        .map(|(t, _)| t.as_str())
        .collect();
    let folder = (folder.starts_with('/') || folder.starts_with('~')).then_some(folder);
    Some(Prompt { yes_selected: menu.cursor == Some(yes_at), folder, cursor: menu.cursor, yes_at })
}

/// Whether `screen` is claude's folder-trust prompt.
pub fn shown(screen: &str) -> bool {
    read(screen).is_some()
}

/// Whether the prompt is up with its cursor on Yes, so that one Enter
/// trusts the folder and nothing else.
pub fn yes_selected(screen: &str) -> bool {
    read(screen).is_some_and(|p| p.yes_selected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::activity::Registry;
    use crate::activity::first_run::{Choice, Move};
    use farcooler_protocol::v1::AgentActivity;

    const GATE: &str = include_str!("../../captures/claude-trust-gate.txt");

    /// The real screen is the prompt, with Yes under the cursor, the folder
    /// it asks about, and the one question a row can show.
    #[test]
    fn the_real_trust_gate_is_named() {
        let read = read(GATE).expect("the trust prompt");
        assert!(read.yes_selected);
        assert_eq!(
            read.folder.as_deref(),
            Some("/private/tmp/claude-502/-Users-e-liang-Dev-overnight/9dd767ba-acbf-4124-87b3-c7d8662f60e7/scratchpad/probe") // tmp-exempt: recorded in the capture
        );
        let r = Registry::built_in();
        assert_eq!(r.classify("claude", GATE), AgentActivity::Blocked);
        assert_eq!(r.blocked_question("claude", GATE).as_deref(), Some(QUESTION));
    }

    const GATE_2026_12: &str = include_str!("../../captures/claude-trust-gate-2026-12.txt");

    /// 2.1.337's screen: `No, exit` first and under the cursor, so an Enter
    /// would exit, and Yes is one Down from there (ov-1705).
    #[test]
    fn the_2026_12_trust_gate_is_named_with_yes_below_the_cursor() {
        let prompt = read(GATE_2026_12).expect("the trust prompt");
        assert!(!prompt.yes_selected);
        assert!(prompt.folder.as_deref().is_some_and(|f| f.ends_with("/probe")), "{:?}", prompt.folder);
        let r = Registry::built_in();
        for command in ["claude", "2.1.337"] {
            assert_eq!(r.classify(command, GATE_2026_12), AgentActivity::Blocked, "{command}");
            assert_eq!(r.blocked_question(command, GATE_2026_12).as_deref(), Some(QUESTION), "{command}");
        }
        assert_eq!(first_run::toward(GATE_2026_12, Choice::TrustFolder), Some(Some(Move::Down)));
        let moved = GATE_2026_12.replace(" ❯ No, exit", "   No, exit").replace("   Yes, I trust", " ❯ Yes, I trust");
        assert!(yes_selected(&moved));
        assert_eq!(first_run::toward(&moved, Choice::TrustFolder), Some(Some(Move::Here)));
        assert_eq!(first_run::toward(GATE, Choice::TrustFolder), Some(Some(Move::Here)), "the older order");
    }

    /// 2.1.341 trusts the folder's whole repository, and says so in a longer
    /// Yes and a paragraph naming the repository (ov-1774).
    #[test]
    fn the_2_1_341_trust_gate_naming_the_repository_is_the_prompt() {
        let screen = include_str!("../../captures/claude-trust-gate-2.1.341.txt");
        let prompt = read(screen).expect("the trust prompt");
        assert!(!prompt.yes_selected);
        assert!(prompt.folder.as_deref().is_some_and(|f| f.ends_with("/tree-wf1-972314410397fe5794ff8cc074508a0703da7b020b8ccfc7a4807af8ae2c4543")), "{:?}", prompt.folder);
        assert_eq!(first_run::kind(screen), Some(first_run::Kind::Trust));
        assert_eq!(Registry::built_in().blocked_question("claude", screen).as_deref(), Some(QUESTION));
        assert_eq!(first_run::toward(screen, Choice::TrustFolder), Some(Some(Move::Down)));
    }

    /// The cursor moved to No: still the prompt, but Enter would exit, so
    /// it isn't offered as a yes.
    #[test]
    fn a_cursor_on_no_is_not_a_yes() {
        let moved = GATE.replace(" ❯ 1. Yes, I trust this folder", "   1. Yes, I trust this folder").replace("   2. No, exit", " ❯ 2. No, exit");
        assert!(shown(&moved));
        assert!(!yes_selected(&moved));
    }

    /// Earlier claude's wording, in its box, is the same prompt; and so is a
    /// small change of words in the slots that may move.
    #[test]
    fn small_changes_of_wording_are_the_same_prompt() {
        let older = "╭──────────────╮\n│ Do you trust the files in this folder? │\n│                │\n│ /fixture/x         │\n│                │\n│ ❯ 1. Yes, proceed │\n│   2. No, exit  │\n╰──────────────╯\n   Enter to confirm · Esc to exit\n";
        assert_eq!(read(older), Some(Prompt { yes_selected: true, folder: Some("/fixture/x".into()), cursor: Some(0), yes_at: 0 }));
        let reworded = GATE.replace("1. Yes, I trust this folder", "1. Yes, trust this folder").replace("Esc to cancel", "Esc to exit");
        assert!(yes_selected(&reworded));
    }

    /// A permission dialog whose command, or whose diff, quotes the prompt's
    /// every line, kept within the window, is never the prompt: its own
    /// footer and options are what's at the bottom.
    #[test]
    fn a_permission_dialog_quoting_the_prompt_is_not_it() {
        let quoting = [
            " Bash command",
            "",
            "   grep -rn \"Accessing workspace:\\|1. Yes, I trust this folder\\|2. No, exit\\|Enter to confirm · Esc to cancel\" crates/",
            "   Search for the trust prompt",
            "",
            " Do you want to proceed?",
            " ❯ 1. Yes",
            "   2. Yes, and don't ask again for grep commands in /repo",
            "   3. No, and tell Claude what to do differently (esc)",
            "",
            " Esc to cancel · Tab to amend",
        ]
        .join("\n");
        assert!(!shown(&quoting), "a command quoting it");
        let diff = [
            " Edit file",
            " crates/core/captures/claude-trust-gate.txt",
            " Accessing workspace:",
            "",
            " /repo",
            "",
            " ❯ 1. Yes, I trust this folder",
            "   2. No, exit",
            "",
            " Enter to confirm · Esc to cancel",
            " Do you want to make this edit to claude-trust-gate.txt?",
            " ❯ 1. Yes",
            "   2. No, exit",
            "",
            " Enter to confirm · Esc to cancel",
        ]
        .join("\n");
        assert!(!shown(&diff), "a diff of it, ending in its own footer even");
        let r = Registry::built_in();
        assert_ne!(r.blocked_question("claude", &quoting).as_deref(), Some(QUESTION));
    }

    /// Every other real screen isn't it, and neither is a transcript quoting
    /// the prompt right above an idle box.
    #[test]
    fn no_other_screen_is_the_trust_prompt() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/captures");
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            if !name.ends_with(".txt") || name.starts_with("claude-trust-gate") {
                continue;
            }
            let screen = std::fs::read_to_string(&path).unwrap();
            assert!(!shown(&screen), "{name} read as claude's trust prompt");
        }
        let idle = include_str!("../../captures/claude-idle-fresh.txt").trim_end();
        let quoted = format!("⏺ It said:\n Accessing workspace:\n\n /x\n\n ❯ 1. Yes, I trust this folder\n   2. No, exit\n\n Enter to confirm · Esc to cancel\n{idle}\n");
        assert!(!shown(&quoted));
    }
}
