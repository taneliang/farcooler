//! The part of `plan.get`'s answer the CLI words from here.

use serde::Deserialize;

/// The processes that hold the engine's agents on this runner, as the runner last counted them (ov-1816).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct AgentHolds {
    pub count: u64,
    /// All of them together over the last minute, in percent of one core; `None` where it isn't known.
    pub cpu_percent: Option<f64>,
    /// Those whose run is over.
    pub orphans: u64,
    /// Exited processes under them that nothing has reaped; `None` where it isn't known.
    pub zombies: Option<u64>,
}

impl AgentHolds {
    /// "3 agent holds" and what they use and leave: the count apart, so a screen can draw it strong.
    pub fn words(&self) -> (String, String) {
        let mut rest = String::from(if self.count == 1 { " agent hold" } else { " agent holds" });
        if let Some(cpu) = self.cpu_percent { rest.push_str(&format!(", {cpu:.1}% CPU")); }
        rest.push_str(&format!(", {} orphaned", self.orphans));
        if let Some(zombies) = self.zombies { rest.push_str(&format!(", {zombies} zombie{}", if zombies == 1 { "" } else { "s" })); }
        (self.count.to_string(), rest)
    }
}
