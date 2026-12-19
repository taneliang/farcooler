//! The closed tickets a theme's words still name (ov-2028). A Next line or a
//! story that names a `done` or `cancelled` ticket has gone stale, and every
//! read of the plan says so.

use std::collections::HashMap;

use crate::models::TaskStatus;

/// Each key of the board in lower case, with its key as written and its status.
#[derive(Default)]
pub(crate) struct Keys(HashMap<String, (String, TaskStatus)>);

impl Keys {
    pub(crate) fn add(&mut self, key: &str, status: TaskStatus) {
        self.0.insert(key.to_ascii_lowercase(), (key.to_string(), status));
    }

    /// The closed tickets `texts` name, each once, in the order first named.
    pub(crate) fn closed_in(&self, texts: &[&str]) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let words = texts.iter().flat_map(|t| t.split(|c: char| !c.is_ascii_alphanumeric() && c != '-'));
        for word in words {
            let Some((key, status)) = self.0.get(&word.trim_matches('-').to_ascii_lowercase()) else { continue };
            if status.is_closed() && !out.contains(key) {
                out.push(key.clone());
            }
        }
        out
    }
}
