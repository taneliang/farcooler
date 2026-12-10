//! Claude Code's auto mode setup dialog, answered with Not now (ov-1769).
//!
//! After the Max upgrade, claude draws a dialog before its first turn: `1. Yes` / `2. Not now` /
//! `3. Don't show again`. ov-1739 and ov-1764 sat at it until the stall report. The owner ruled: the runner
//! answers it, always with **Not now**. Yes changes the owner's setup and Don't show again writes to their
//! settings, so neither is ever pressed, and nothing here touches `~/.claude`.
//!
//! **Matched by its text only.** The dialog is the last thing drawn, save claude's input box below it when it comes
//! mid-session (ov-1777); its words above the options mention auto mode; its three options read Yes…, Not now and
//! Don't show again, in that order, and nothing else is numbered. The watch reads every look of the session, so the
//! dialog is answered whenever it appears, not only before the first turn.
//! Any other dialog is not this one: `unknown_dialog` words it for Needs You with all of its text.
use farcooler_core::activity::footer_lines;

use crate::engine_question::{Keys, DOWN, UP};

/// How far up the dialog's words may reach.
const WINDOW: usize = 30;
const NOT_NOW: &str = "Not now";

/// The dialog on screen, and where the cursor is in it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Dialog {
    /// The index (0..3) of the option under the cursor, when exactly one is.
    cursor: Option<usize>,
}

fn dont_show(label: &str) -> bool {
    let label = label.replace('’', "'");
    label.starts_with("Don't show again")
}

/// The numbered options in the window's last menu: (cursor on it, number, label, line).
fn options(lines: &[String]) -> Vec<(bool, u32, String, usize)> {
    let mut found: Vec<(bool, u32, String, usize)> = Vec::new();
    for (at, line) in lines.iter().enumerate() {
        let Some((marked, number, label)) = crate::engine_question::option(line) else { continue };
        if number == 1 { found.clear(); }
        found.push((marked, number, label.to_owned(), at));
    }
    found
}

fn rule(line: &str) -> bool {
    !line.is_empty() && line.chars().all(|c| matches!(c, '─' | '━'))
}

/// What follows the options: at most two lines of footer, then nothing, or claude's input box (ov-1777). Mid-session
/// the dialog is drawn above the box: a rule, the `❯` prompt with any draft, a rule, and up to three lines of status.
fn only_footer_then_input_box(after: &[String]) -> bool {
    let (footer, rest) = match after.iter().position(|l| rule(l)) {
        Some(at) => after.split_at(at),
        None => (after, &[][..]),
    };
    if footer.iter().filter(|l| !l.is_empty()).count() > 2 { return false; }
    let Some((_, inside)) = rest.split_first() else { return true };
    if !inside.first().is_some_and(|l| l.starts_with('❯')) { return false; }
    let Some(close) = inside.iter().position(|l| rule(l)) else { return false };
    inside[close + 1..].iter().filter(|l| !l.is_empty()).count() <= 3
}

/// The auto mode setup dialog on `screen`, if that is what it shows.
pub(crate) fn read(screen: &str) -> Option<Dialog> {
    let lines = footer_lines(screen, WINDOW);
    let menu = options(&lines);
    let [(_, 1, yes, first), (_, 2, not_now, _), (_, 3, never, last)] = menu.as_slice() else { return None };
    if !yes.starts_with("Yes") || not_now != NOT_NOW || !dont_show(never) { return None; }
    // The last thing drawn: only a footer or a description follows the options, then at most claude's input box.
    if !only_footer_then_input_box(&lines[*last + 1..]) { return None; }
    if !lines[..*first].join(" ").to_lowercase().contains("auto mode") { return None; }
    let on: Vec<usize> = menu.iter().enumerate().filter(|(_, o)| o.0).map(|(i, _)| i).collect();
    Some(Dialog { cursor: if let [one] = on.as_slice() { Some(*one) } else { None } })
}

impl Dialog {
    /// The keys that choose Not now: from the cursor to option 2, then Enter. `None` when the screen doesn't show
    /// where the cursor is: nothing is pressed blind.
    pub(crate) fn not_now(&self) -> Option<Keys> {
        let at = self.cursor?;
        let moves = if at <= 1 { vec![DOWN; 1 - at] } else { vec![UP; at - 1] };
        Some(Keys { moves, words: None, label: NOT_NOW.into() })
    }
}

/// What the ticket's log says once per dialog.
pub(crate) const LOGGED: &str = "Claude Code showed its auto mode setup dialog; the runner answered “Not now”.";

/// A dialog on screen that nothing here knows: a menu with a cursor on a numbered option, under a footer such as
/// `Enter to confirm · Esc to cancel`. Reported with all of its text, for the owner.
pub(crate) fn unknown_dialog(screen: &str) -> Option<String> {
    let lines = footer_lines(screen, WINDOW);
    let menu = options(&lines);
    if menu.len() < 2 || menu[0].1 != 1 || !menu.iter().any(|o| o.0) { return None; }
    let last = menu[menu.len() - 1].3;
    let footer = lines[last + 1..].iter().rev().find(|l| !l.is_empty())?;
    if !(footer.contains("Enter to") || footer.contains("Esc to")) { return None; }
    let text = lines.iter().filter(|l| !l.is_empty()).map(String::as_str).collect::<Vec<_>>().join("\n");
    Some(format!("Claude Code is showing a dialog the runner does not answer. Its text:\n{text}"))
}


#[cfg(test)]
#[path = "engine_auto_mode_tests.rs"]
pub(crate) mod tests;
