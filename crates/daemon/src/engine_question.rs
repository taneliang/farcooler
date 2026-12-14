//! A builder's question on its screen: read it, show it, and answer it in the same session (ov-1580).
//!
//! Claude draws its `AskUserQuestion` as a box of numbered options above the footer
//! `Enter to select · ↑/↓ to navigate · Esc to cancel` (`captures/claude-asking.txt`). An engine builder that
//! asks one waits there for good: its turn never ends, so a queued message never lands, and the engine used to
//! report it only as stalled once ten quiet minutes had passed. `read` takes the question and its options off
//! the whole screen, however tall the box is, so the run can say what it waits on; `plan` turns an answer, an
//! option's number or words of one's own, into the keys a person would press.
//!
//! Only that box is answered. A trust or permission prompt has no `↑/↓ to navigate` in its footer
//! (`captures/claude-blocked.txt`), and a plan's approval is refused by its words, so neither is ever answered
//! for the owner here.
use farcooler_core::activity::{footer_lines, trust};

/// The part of the question box's footer that no other prompt draws.
const FOOTER: &str = "↑/↓ to navigate";
/// The option a person picks to answer in their own words.
const TYPED: &str = "Type something";
/// How far above the bottom the footer may sit: the box is the last thing drawn.
const FOOTER_DEPTH: usize = 3;
/// Claude's plan approval, which is the owner's to give, like a permission.
const PLAN_APPROVAL: &str = "Would you like to proceed";
/// The longest answer typed into the box.
pub(crate) const LONGEST_ANSWER: usize = 2000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Choice {
    pub(crate) number: u32,
    pub(crate) label: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Question {
    /// The tab's short name over the question (`☐ Indentation`), when there is one.
    pub(crate) header: Option<String>,
    pub(crate) text: String,
    pub(crate) choices: Vec<Choice>,
    /// The index into `choices` of the row the cursor (`❯`) is on.
    pub(crate) cursor: usize,
}

/// The option line `❯ 1. Spaces` or `2. Tabs`: whether the cursor is on it, its number and label.
pub(crate) fn option(line: &str) -> Option<(bool, u32, &str)> {
    let (marked, rest) = match line.strip_prefix('❯').or_else(|| line.strip_prefix('›')) {
        Some(rest) => (true, rest.trim_start()),
        None => (false, line),
    };
    let (number, label) = rest.split_once(". ")?;
    if number.is_empty() || number.len() > 2 || !number.bytes().all(|b| b.is_ascii_digit()) { return None; }
    Some((marked, number.parse().ok()?, label.trim()))
}

fn rule(line: &str) -> bool {
    !line.is_empty() && line.chars().all(|c| matches!(c, '─' | '━' | '╌' | '-' | ' '))
}

/// A tab bar's names: `☐ Indentation`, `← ☒ Name ☐ Indentation ✔ Submit →`.
fn tab_bar(line: &str) -> bool {
    line.contains('☐') || line.contains('☒') || line.starts_with('←')
}

/// The question box on `screen`, if it is the last thing drawn there.
pub(crate) fn read(screen: &str) -> Option<Question> {
    if trust::shown(screen) { return None; }
    let lines = footer_lines(screen, usize::MAX);
    let bottom = lines.iter().rposition(|l| !l.is_empty())?;
    let footer = lines.iter().rposition(|l| l.contains(FOOTER))?;
    if lines[footer..=bottom].iter().filter(|l| !l.is_empty()).count() > FOOTER_DEPTH { return None; }

    // Upward from the footer: options, the lines describing them, and rules, down to option 1.
    let mut choices = Vec::new();
    let mut cursor = None;
    let mut at = footer;
    while at > 0 {
        at -= 1;
        let line = lines[at].as_str();
        if let Some((marked, number, label)) = option(line) {
            // Numbered from the bottom up, each one less than the last; anything else is not this box.
            if choices.last().is_some_and(|c: &Choice| c.number != number + 1) { return None; }
            if marked { cursor = Some(choices.len()); }
            choices.push(Choice { number, label: label.to_owned() });
            if number == 1 { break; }
        }
    }
    if choices.last()?.number != 1 { return None; }
    choices.reverse();
    let cursor = cursor.map_or(0, |c| choices.len() - 1 - c);

    // Above option 1: the question, which may wrap, then perhaps the tab bar.
    while at > 0 && lines[at - 1].is_empty() { at -= 1; }
    let mut words = Vec::new();
    while at > 0 && !lines[at - 1].is_empty() && !rule(&lines[at - 1]) && !tab_bar(&lines[at - 1]) {
        at -= 1;
        words.push(lines[at].as_str());
    }
    words.reverse();
    let text = words.join(" ");
    while at > 0 && lines[at - 1].is_empty() { at -= 1; }
    let header = (at > 0 && tab_bar(&lines[at - 1])).then(|| {
        lines[at - 1].trim_matches(|c: char| matches!(c, '←' | '→' | ' ')).to_owned()
    });
    if text.starts_with(PLAN_APPROVAL) { return None; }
    Some(Question { header, text, choices, cursor })
}

impl Question {
    fn typed(&self) -> Option<usize> {
        self.choices.iter().position(|c| c.label.starts_with(TYPED))
    }

    /// What the run reads while it waits: the question, its options, and how to answer.
    pub(crate) fn describe(&self, workspace: &str, item: &str) -> String {
        let mut out = String::from("The builder is waiting on a question in its terminal");
        match &self.header {
            Some(header) if !header.is_empty() => out.push_str(&format!(" ({header}):\n")),
            _ => out.push_str(":\n"),
        }
        out.push_str(if self.text.is_empty() { "(The question has no text of its own.)" } else { &self.text });
        for choice in &self.choices {
            out.push_str(&format!("\n  {}. {}", choice.number, choice.label));
        }
        out.push_str(&format!("\nAnswer with `farcooler workflow answer {workspace} {item} <number>`"));
        if self.typed().is_some() { out.push_str(", or with your own words in quotes in place of the number"); }
        out.push_str(". The builder carries on in the same session.");
        out
    }

    /// The keys that give `answer`: move to its option, type any words, press Enter.
    pub(crate) fn plan(&self, answer: &str) -> Result<Keys, Refused> {
        let answer = answer.trim();
        if answer.is_empty() { return Err(Refused::Empty); }
        let (target, words) = match answer.parse::<u32>() {
            Ok(number) => {
                let at = self.choices.iter().position(|c| c.number == number).ok_or(Refused::NoSuchOption)?;
                if Some(at) == self.typed() { return Err(Refused::WordsWanted); }
                (at, None)
            }
            Err(_) => {
                if answer.chars().count() > LONGEST_ANSWER || answer.chars().any(char::is_control) { return Err(Refused::BadWords); }
                (self.typed().ok_or(Refused::OptionsOnly)?, Some(answer.to_owned()))
            }
        };
        let (key, count) = if target >= self.cursor { (DOWN, target - self.cursor) } else { (UP, self.cursor - target) };
        Ok(Keys { moves: vec![key; count], words, label: self.choices[target].label.clone() })
    }
}

pub(crate) const DOWN: &str = "1b5b42";
pub(crate) const UP: &str = "1b5b41";
pub(crate) const ENTER: &str = "0d";

/// What answering presses, in order: arrow keys (as hex), then the words, then Enter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Keys {
    pub(crate) moves: Vec<&'static str>,
    pub(crate) words: Option<String>,
    /// The option chosen, for the reply.
    pub(crate) label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refused {
    Empty,
    NoSuchOption,
    /// The number of the option for one's own words: give the words instead.
    WordsWanted,
    /// No option takes words; give a number.
    OptionsOnly,
    BadWords,
}
impl Refused {
    pub(crate) fn what(self) -> &'static str {
        match self {
            Self::Empty => "answer",
            Self::NoSuchOption => "option",
            Self::WordsWanted => "words_wanted",
            Self::OptionsOnly => "options_only",
            Self::BadWords => "answer_words",
        }
    }
}

/// The item and answer a `workflow.answer` names: `{"item": "<key>", "answer": "<number or words>"}`, nothing else.
pub(crate) fn ask_of(payload: &farcooler_protocol::v1::WorkflowCommand) -> Option<(String, String)> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Ask { item: String, answer: String }
    if payload.schema != 1 || payload.json.len() > 4 * LONGEST_ANSWER + 1024 { return None; }
    serde_json::from_str::<Ask>(&payload.json).ok().map(|a| (a.item, a.answer))
}

/// The `workflow.answer` reply: answer the question on `item`'s live `pane` and name the option chosen.
pub(crate) async fn reply(tmux: &farcooler_tmux::TmuxServer, pane: &str, item: &str, said: &str)
    -> farcooler_core::Result<farcooler_protocol::v1::WorkflowReply> {
    let chose = answer(tmux, pane, said).await?;
    Ok(farcooler_protocol::v1::WorkflowReply { schema: 1, json: serde_json::json!({ "item": item, "answered": chose }).to_string() })
}

/// Answer the question the agent in `pane` waits on. Refuses a screen with no question box, which is every trust
/// and permission prompt. Returns the option chosen.
pub(crate) async fn answer(tmux: &farcooler_tmux::TmuxServer, pane: &str, answer: &str) -> farcooler_core::Result<String> {
    use farcooler_core::DomainError;
    let screen = tmux.capture_screen(pane).await?;
    let question = read(&screen).ok_or(DomainError::Conflict { what: "no_question" })?;
    let keys = question.plan(answer).map_err(|r| DomainError::InvalidArgument { what: r.what() })?;
    let runner = crate::tmux_runner::TmuxRunner::unheld(tmux.clone());
    let pane = crate::pane_runner::Pane { id: pane.to_owned(), window: String::new(), terminal: uuid::Uuid::nil(), hold: None };
    press(&runner, &pane, &keys).await?;
    Ok(keys.label)
}

/// Press `keys` in `pane`, a beat apart, as a person would.
pub(crate) async fn press(runner: &dyn crate::pane_runner::PaneRunner, pane: &crate::pane_runner::Pane, keys: &Keys)
    -> farcooler_core::Result<()> {
    const BEAT: std::time::Duration = std::time::Duration::from_millis(40);
    for key in &keys.moves {
        runner.send_bytes(pane, &bytes(key)?).await?;
        tokio::time::sleep(BEAT).await;
    }
    if let Some(words) = &keys.words {
        runner.send_text(pane, words).await?;
        tokio::time::sleep(BEAT).await;
    }
    runner.send_bytes(pane, &bytes(ENTER)?).await
}

/// A key's bytes, from the hex a [`Keys`] keeps them in.
fn bytes(hex: &str) -> farcooler_core::Result<Vec<u8>> {
    if hex.len() % 2 != 0 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(farcooler_core::DomainError::InvalidArgument { what: "hex payload" });
    }
    (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16)
        .map_err(|_| farcooler_core::DomainError::InvalidArgument { what: "hex payload" })).collect()
}

#[cfg(test)]
#[path = "engine_question_tests.rs"]
pub(crate) mod tests;
