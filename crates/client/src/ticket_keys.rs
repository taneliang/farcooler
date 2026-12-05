//! Ticket keys in a terminal's text, and what each one is (ov-1613): the
//! browser's card for the key under the pointer, and its list of the keys on
//! screen.
//!
//! The rule for what reads as a key is the one the native apps used (ov-196),
//! held to the same cases in `test/fixtures/task-key-links.json`, with one thing
//! looser: the prefix may start with a digit or be any length, because a word
//! is only ever a key when a board holds a ticket under exactly that word, and
//! a runner can hold prefixes derived before today's rule (`3a`).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// A key found in text: where it starts, in UTF-16 code units (the unit the
/// page indexes strings by), and what it says.
#[derive(Debug, PartialEq)]
pub struct Match<'a> {
    pub start: usize,
    pub key: &'a str,
}

/// Whether a character beside a key joins it to a longer word.
fn joins(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '-'
}

/// Every key in `text` that `known` has, in order.
///
/// A key is `<letters and digits>-<digits>` with the text's edge, or anything
/// but a letter, a digit, `_` or `-`, on each side. A key followed by `.` and
/// a digit is a version, and a key in a whitespace-delimited word holding
/// `://` is that URL's path.
pub fn matches(text: &str, known: impl Fn(&str) -> bool) -> Vec<Match<'_>> {
    let bytes = text.as_bytes();
    let run = |from: usize, test: fn(&u8) -> bool| from + bytes[from..].iter().take_while(|b| test(b)).count();
    let mut found = Vec::new();
    // The byte and UTF-16 offsets walked so far.
    let (mut walked, mut units) = (0, 0);
    let mut at = 0;
    while at < bytes.len() {
        if !bytes[at].is_ascii_alphanumeric() || text[..at].chars().next_back().is_some_and(joins) {
            at += 1;
            continue;
        }
        let hyphen = run(at, u8::is_ascii_alphanumeric);
        if bytes.get(hyphen) != Some(&b'-') || !bytes.get(hyphen + 1).is_some_and(u8::is_ascii_digit) {
            at = hyphen;
            continue;
        }
        let end = run(hyphen + 1, u8::is_ascii_digit);
        let version = bytes.get(end) == Some(&b'.') && bytes.get(end + 1).is_some_and(u8::is_ascii_digit);
        if !version && !text[end..].chars().next().is_some_and(joins) && !in_url(text, at, end) {
            let key = &text[at..end];
            if known(key) {
                units += text[walked..at].encode_utf16().count();
                walked = at;
                found.push(Match { start: units, key });
            }
        }
        at = end;
    }
    found
}

/// Whether the whitespace-delimited word holding `text[from..to]` holds `://`.
fn in_url(text: &str, from: usize, to: usize) -> bool {
    let space = |c: char| matches!(c, '\t'..='\r' | ' ');
    let start = text[..from].rfind(space).map_or(0, |i| i + 1);
    let end = text[to..].find(space).map_or(text.len(), |i| to + i);
    text[start..end].contains("://")
}

/// One ticket, as its card draws it.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Card {
    pub title: String,
    /// The board's word for its status; absent for one this build doesn't know.
    pub status: Option<String>,
    pub workspace: String,
    pub task: String,
}

/// Every ticket on a runner's boards, by key. It crosses to the page as JSON
/// and comes back with each question, so the page holds nothing to free.
#[derive(Debug, Default, Deserialize, Serialize)]
pub struct Index {
    cards: HashMap<String, Vec<Card>>,
}

impl Index {
    /// From each workspace's board, in `task list --json`'s shape, in the
    /// runner's workspace order.
    pub fn from_boards(boards: impl IntoIterator<Item = (String, Value)>) -> Self {
        let mut cards: HashMap<String, Vec<Card>> = HashMap::new();
        for (workspace, board) in boards {
            for task in board["tasks"].as_array().into_iter().flatten() {
                let (Some(key), Some(id), Some(title)) = (task["key"].as_str(), task["id"].as_str(), task["title"].as_str()) else {
                    continue;
                };
                cards.entry(key.to_owned()).or_default().push(Card {
                    title: title.to_owned(),
                    status: task["status"].as_str().and_then(crate::status_title).map(str::to_owned),
                    workspace: workspace.clone(),
                    task: id.to_owned(),
                });
            }
        }
        Self { cards }
    }

    /// The keys in each of `lines` this index has a ticket for, as
    /// `[{line, start, length, key, title, status, workspace, task}]`. Where
    /// two boards hold a key, `preferred`'s ticket wins, else the first.
    pub fn find(&self, lines: &[String], preferred: Option<&str>) -> Value {
        let mut hits = Vec::new();
        for (line, text) in lines.iter().enumerate() {
            for found in matches(text, |key| self.cards.contains_key(key)) {
                let held = &self.cards[found.key];
                let Some(card) = held.iter().find(|c| Some(c.workspace.as_str()) == preferred).or_else(|| held.first()) else {
                    continue;
                };
                hits.push(json!({
                    "line": line, "start": found.start, "length": found.key.len(), "key": found.key,
                    "title": card.title, "status": card.status,
                    "workspace": card.workspace, "task": card.task,
                }));
            }
        }
        Value::from(hits)
    }
}

/// The words around a card.
pub fn words() -> Value {
    json!({
        "list": "Tickets on Screen",
        "card": "Ticket",
        "open": "Open Ticket",
        "close": "Close",
        "reading": "Reading tickets…",
        "empty": "No tickets on screen.",
        "failed": "Couldn’t read the runner’s tickets. Try again.",
    })
}

#[cfg(test)]
#[path = "ticket_keys_tests.rs"]
mod tests;
