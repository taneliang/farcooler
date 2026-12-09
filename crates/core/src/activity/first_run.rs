//! The prompts claude draws before its first turn, which everything waits behind (ov-493, ov-1705): whether to
//! trust the folder (`trust`), whether to add a folder passed with `--add-dir` to the session (ov-1774), and whether
//! to use the person's Chrome browser.
//!
//! Each is a menu of two options over `Enter to confirm · Esc to …` (2.1.341 writes it lowercase). None is answered
//! by Far Cooler on its own, and the add-dir prompt is never offered as a one-tap answer either: it's a trust
//! question about a folder, which is the owner's to grant. When a person picks an answer, `toward` says which way their option lies from the cursor, the runner
//! moves there, and presses Enter only once a fresh screen shows the cursor on it. Where an option sits is read
//! off the screen every time: 2.1.337 put `No, exit` first, with the cursor, where earlier claudes put Yes.
//!
//! **Matched by shape, from the bottom up** (ov-493 review, B1): the footer is the last line; the two lines above
//! it, adjacent and under a blank one, are exactly the prompt's two options; its title is above them; and nothing
//! of a permission dialog is anywhere in the window.
//!
//! The Chrome prompt has no real capture (`captures/README.md`): its title and options are the 2.1.337 binary's.

use super::{footer_lines, trust};

/// What a Needs You row calls the Chrome prompt.
pub const CHROME_QUESTION: &str = "Use your Chrome browser?";
/// Its title and options, as claude 2.1.337 words them.
const CHROME_TITLE: &str = "Claude in Chrome extension detected";
const CHROME_YES: &str = "Yes, use my browser";
const CHROME_NO: &str = "No, keep browser tools off";

/// What a Needs You row calls claude's prompt to add a folder to the session (ov-1774).
pub const ADD_DIR_QUESTION: &str = "Add this folder to the session?";
/// Its title, as claude 2.1.341 words it: `captures/claude-add-dir-gate-2026-12.txt`.
const ADD_DIR_TITLE: &str = "Adding a new directory:";

/// How far up a prompt's title may be: its explanation wraps in a narrow pane, and a path can be long.
const WINDOW: usize = 30;

/// Anything of a permission dialog. Its presence anywhere in the window rules a first-run prompt out.
const PERMISSION: [&str; 5] = ["Do you want", "Tab to amend", "Bash command", "Edit file", "Write file"];

/// Which prompt a screen shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Trust,
    /// A folder passed with `--add-dir` that the session hasn't worked in (ov-1774).
    AddDir,
    Chrome,
}

impl Kind {
    /// What a row calls it.
    pub fn question(self) -> &'static str {
        match self {
            Kind::Trust => trust::QUESTION,
            Kind::AddDir => ADD_DIR_QUESTION,
            Kind::Chrome => CHROME_QUESTION,
        }
    }
}

/// An answer a person can pick.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Choice {
    TrustFolder,
    UseBrowser,
    KeepBrowserOff,
}

/// The way from the cursor to an option.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Move {
    /// The cursor is on it: Enter chooses it.
    Here,
    Up,
    Down,
}

/// The two-option menu at the bottom of a screen.
pub(super) struct Menu {
    /// The window's lines, bare, and whether each is under the cursor.
    pub lines: Vec<(String, bool)>,
    /// The line of the first option; the second is the next.
    pub first: usize,
    /// The two options' words, without any number.
    pub options: [String; 2],
    /// The option under the cursor, when exactly one is.
    pub cursor: Option<usize>,
}

impl Menu {
    /// Which option reads `is`, if exactly one does.
    pub fn at(&self, is: impl Fn(&str) -> bool) -> Option<usize> {
        match (is(&self.options[0]), is(&self.options[1])) {
            (true, false) => Some(0),
            (false, true) => Some(1),
            _ => None,
        }
    }
}

/// One line of the window, with the box an older claude drew around it and the cursor taken off: (text, under the
/// cursor).
fn bare(line: &str) -> (String, bool) {
    let t = line.trim().trim_matches(|c| matches!(c, '│' | '╭' | '╮' | '╰' | '╯' | '─')).trim();
    match t.strip_prefix('❯') {
        Some(rest) => (rest.trim().to_string(), true),
        None => (t.to_string(), false),
    }
}

/// The menu on `screen`, if it is the last thing drawn there.
pub(super) fn menu(screen: &str) -> Option<Menu> {
    let lines: Vec<(String, bool)> = footer_lines(screen, WINDOW).iter().map(|l| bare(l)).collect();
    if lines.iter().any(|(t, _)| PERMISSION.iter().any(|p| t.contains(p)) || t.starts_with("3.")) {
        return None;
    }
    let shown: Vec<usize> = (0..lines.len()).filter(|&i| !lines[i].0.is_empty()).collect();
    let [.., first, second, footer] = shown.as_slice() else { return None };
    let (first, second) = (*first, *second);
    if !lines[*footer].0.to_lowercase().starts_with("enter to confirm · esc to") {
        return None;
    }
    // Adjacent, and a blank line above: a third option would sit there.
    if second != first + 1 || first == 0 || !lines[first - 1].0.is_empty() {
        return None;
    }
    // Numbered both, in order, or neither.
    let (a, b) = (lines[first].0.as_str(), lines[second].0.as_str());
    let options = match (a.strip_prefix("1. "), b.strip_prefix("2. ")) {
        (Some(a), Some(b)) => [a.to_string(), b.to_string()],
        (None, None) => [a.to_string(), b.to_string()],
        _ => return None,
    };
    let cursor = match (lines[first].1, lines[second].1) {
        (true, false) => Some(0),
        (false, true) => Some(1),
        _ => None,
    };
    Some(Menu { lines, first, options, cursor })
}

/// The Chrome prompt's menu, and where Yes is in it.
fn chrome(screen: &str) -> Option<(Menu, usize)> {
    let menu = menu(screen)?;
    let yes = menu.at(|o| o == CHROME_YES)?;
    menu.at(|o| o == CHROME_NO)?;
    menu.lines[..menu.first].iter().any(|(t, _)| t == CHROME_TITLE).then_some((menu, yes))
}

/// Claude's prompt to add a folder to the session, as read off one screen (ov-1774).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddDir {
    /// The folder it asks about, as the screen prints it.
    pub folder: Option<String>,
    /// What it says, from its title down to its options: one line a paragraph, a wrapped path rejoined.
    pub text: String,
}

/// The add-dir prompt, if `screen` is it: `No, exit` and `Yes, add …` in either order, under `Adding a new directory:`
/// and the folder's path.
pub fn add_dir(screen: &str) -> Option<AddDir> {
    let menu = menu(screen)?;
    let yes = menu.at(|o| o.starts_with("Yes, add") && o.len() <= 40)?;
    if menu.options[1 - yes] != "No, exit" {
        return None;
    }
    let lines = &menu.lines[..menu.first];
    let title = (0..lines.len()).rev().find(|&i| lines[i].0 == ADD_DIR_TITLE)?;
    // Paragraphs after the title: the path first, rejoined where the pane wrapped it; the rest joined by spaces.
    let mut paragraphs: Vec<Vec<&str>> = Vec::new();
    let mut open = false;
    for (text, _) in &lines[title + 1..] {
        if text.is_empty() { open = false; continue; }
        if !open { paragraphs.push(Vec::new()); open = true; }
        if let Some(last) = paragraphs.last_mut() { last.push(text); }
    }
    let folder = paragraphs.first().map(|p| p.concat()).filter(|f| f.starts_with('/') || f.starts_with('~'));
    let mut text = vec![match &folder { Some(f) => format!("{ADD_DIR_TITLE} {f}"), None => ADD_DIR_TITLE.to_string() }];
    text.extend(paragraphs.iter().skip(usize::from(folder.is_some())).map(|p| p.join(" ")));
    Some(AddDir { folder, text: text.join("\n") })
}

/// The first-run prompt `screen` shows, if it shows one.
pub fn kind(screen: &str) -> Option<Kind> {
    if trust::shown(screen) {
        Some(Kind::Trust)
    } else if add_dir(screen).is_some() {
        Some(Kind::AddDir)
    } else {
        chrome(screen).map(|_| Kind::Chrome)
    }
}

/// Where `choice` lies from the cursor. `None` when its prompt isn't up; `Some(None)` when it is, but the screen
/// shows the cursor on neither option or both.
pub fn toward(screen: &str, choice: Choice) -> Option<Option<Move>> {
    let (cursor, wanted) = match choice {
        Choice::TrustFolder => {
            let prompt = trust::read(screen)?;
            (prompt.cursor, prompt.yes_at)
        }
        Choice::UseBrowser | Choice::KeepBrowserOff => {
            let (menu, yes) = chrome(screen)?;
            (menu.cursor, if choice == Choice::UseBrowser { yes } else { 1 - yes })
        }
    };
    Some(cursor.map(|at| match wanted.cmp(&at) {
        std::cmp::Ordering::Equal => Move::Here,
        std::cmp::Ordering::Less => Move::Up,
        std::cmp::Ordering::Greater => Move::Down,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::activity::Registry;
    use farcooler_protocol::v1::AgentActivity;

    /// Not a capture: the Chrome prompt drawn from the 2.1.337 binary's strings, in the trust prompt's layout.
    const CHROME: &str = include_str!("../../fixtures/chrome_prompt_reconstructed.txt");

    /// The Chrome prompt is a block with its own question, however the pane's process is named, and each answer is
    /// found where the screen has it.
    #[test]
    fn the_chrome_prompt_is_named_and_each_answer_found() {
        assert_eq!(kind(CHROME), Some(Kind::Chrome));
        let r = Registry::built_in();
        for command in ["claude", "2.1.337"] {
            assert_eq!(r.classify(command, CHROME), AgentActivity::Blocked, "{command}");
            assert_eq!(r.blocked_question(command, CHROME).as_deref(), Some(CHROME_QUESTION), "{command}");
        }
        assert_eq!(toward(CHROME, Choice::KeepBrowserOff), Some(Some(Move::Here)));
        assert_eq!(toward(CHROME, Choice::UseBrowser), Some(Some(Move::Down)));
        assert_eq!(toward(CHROME, Choice::TrustFolder), None, "not the trust prompt");
        let swapped = CHROME.replace(" ❯ No, keep browser tools off\n   Yes, use my browser", "   Yes, use my browser\n ❯ No, keep browser tools off");
        assert_eq!(toward(&swapped, Choice::UseBrowser), Some(Some(Move::Up)));
        let uncursored = CHROME.replace('❯', " ");
        assert_eq!(toward(&uncursored, Choice::UseBrowser), Some(None));
    }

    /// claude 2.1.341's real prompt for a folder passed with `--add-dir` (ov-1774): its own kind and question, its
    /// folder and words read off the screen, and never an answer the runner can move toward.
    const ADD_DIR: &str = include_str!("../../captures/claude-add-dir-gate-2026-12.txt");

    #[test]
    fn the_add_dir_prompt_is_named_with_its_folder_and_text() {
        assert_eq!(kind(ADD_DIR), Some(Kind::AddDir));
        let prompt = add_dir(ADD_DIR).expect("the add-dir prompt");
        assert_eq!(prompt.folder.as_deref(), Some("/home/u/.cache/farcooler-builds/farcooler-build-5f1c0d2a9e3b7a41"));
        assert!(prompt.text.starts_with("Adding a new directory: /home/u/.cache/farcooler-builds/farcooler-build-5f1c0d2a9e3b7a41\n\
            This session hasn't worked here before. Is this a directory you created or one you trust? Claude Code'll"), "{}", prompt.text);
        assert!(prompt.text.ends_with("\nSecurity guide"), "{}", prompt.text);
        let r = Registry::built_in();
        assert_eq!(r.classify("claude", ADD_DIR), AgentActivity::Blocked);
        assert_eq!(r.blocked_question("claude", ADD_DIR).as_deref(), Some(ADD_DIR_QUESTION));
        assert!(!trust::shown(ADD_DIR), "not the folder-trust prompt, which a person can answer with one tap");
        for choice in [Choice::TrustFolder, Choice::UseBrowser, Choice::KeepBrowserOff] {
            assert_eq!(toward(ADD_DIR, choice), None, "{choice:?}");
        }
        let swapped = ADD_DIR.replace(" ❯ No, exit\n   Yes, add it", " ❯ Yes, add it\n   No, exit");
        assert_eq!(kind(&swapped), Some(Kind::AddDir));
        let wrapped = ADD_DIR.replace("farcooler-builds/farcooler-build-", "farcooler-builds/\n farcooler-build-");
        assert_eq!(add_dir(&wrapped).and_then(|p| p.folder).as_deref(), Some("/home/u/.cache/farcooler-builds/farcooler-build-5f1c0d2a9e3b7a41"));
    }

    /// Quoted above an idle prompt, with a third option, or with another title, it isn't the add-dir prompt.
    #[test]
    fn a_quote_of_the_add_dir_prompt_is_not_it() {
        let idle = include_str!("../../captures/claude-idle-fresh.txt").trim_end();
        assert_eq!(kind(&format!("{ADD_DIR}{idle}\n")), None);
        assert_eq!(kind(&ADD_DIR.replace("\n ❯ No, exit", "\n   Maybe\n ❯ No, exit")), None);
        assert_eq!(kind(&ADD_DIR.replace("Adding a new directory:", "Adding a new file:")), None);
    }

    /// A screen that only quotes it, or adds a third option, isn't it.
    #[test]
    fn a_quote_of_the_chrome_prompt_is_not_it() {
        let idle = include_str!("../../captures/claude-idle-fresh.txt").trim_end();
        assert_eq!(kind(&format!("{CHROME}{idle}\n")), None);
        let third = CHROME.replace("\n ❯ No, keep", "\n   Ask me later\n ❯ No, keep");
        assert_eq!(kind(&third), None);
        let permission = CHROME.replace(" Turn browser tools off", " Do you want to proceed?");
        assert_eq!(kind(&permission), None);
    }
}
