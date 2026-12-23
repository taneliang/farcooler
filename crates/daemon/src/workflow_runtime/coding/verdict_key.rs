//! An agent review's verdict comes from the reviewer agent alone (ov-1947, from ov-1927's H-1).
//!
//! The reviewer's brief reaches it on its command line, and every process it starts inherits its environment, so
//! neither may hold what lets a verdict count. Instead the step keeps a key for each review and gives it only in its
//! answer to the reviewer's first tool call. No process the reviewer starts can exist before that answer, since a tool
//! call's hook is answered before its tool runs. The socket and the session are no secret, and every field of a hook's
//! line is its sender's to write, so the step answers only a line whose sender the kernel says was started under the
//! agent this launch put in its pane (`Exec::launched_agent`): a process an earlier launch left behind is given no key
//! and gives no verdict, whatever it sends and whenever. The reviewer gives its verdict as a tool call naming the key,
//! and the step takes it from that call's hook and stops the call, so the key never reaches a process's argv or
//! environment.
//! The step writes the receipt itself and seals it with the key, and the first verdict stands.
//!
//! The key is in the reviewer's transcript, so no process the reviewer starts may read that: every shell command its
//! Claude spawns but the engine's own hooks runs where Claude's files and the engine's root are out of sight
//! (`review_shell`), and that hides the sockets too (reports/ov-1947/report.md).
use std::fs::File;
use std::path::{Path, PathBuf};
use farcooler_workflow::{EffectKind, Reviewer, StageKind, digest};
use super::{AGENT_REVIEWER, Binding, Error, Exec, Result, durable};
use super::coding_execute::{CodingReviewReceipt, verdict_words};
use farcooler_agent_hooks::{Agent, wire::HookLine};

/// How a key is told apart from the rest of a tool call: 64 hex digits, and no other run in a call is that long.
const KEY_LEN: usize = 64;

impl Exec {
    /// Where the key's digest is kept. The key itself is kept nowhere but in the reviewer's conversation: reading
    /// this file gives nothing a verdict can be given with. Present means the key has been given.
    fn verdict_key_path(&self, binding: &Binding) -> PathBuf {
        self.root.join("receipts").join(format!("{}.verdict-key", digest(&binding.effect)))
    }
    fn verdict_key_digest(&self, binding: &Binding) -> Option<String> {
        let held = String::from_utf8(self.bytes(&self.verdict_key_path(binding)).ok()?).ok()?;
        // As `held` writes it: `digest`'s `wf1:` and 64 hex digits.
        held.strip_prefix("wf1:").is_some_and(|hex| hex.len() == KEY_LEN && hex.bytes().all(|b| b.is_ascii_hexdigit()))
            .then_some(held)
    }
    pub(in crate::workflow_runtime) fn is_agent_review(binding: &Binding) -> bool {
        matches!(binding.effect.kind, EffectKind::Execute(StageKind::Review(Reviewer::Agent)))
    }

    /// Make the review's key and keep its digest, once: `None` when it was given already. The one caller outside tests
    /// is the answer to the reviewer's first tool call, so that is the only place the key goes.
    pub(in crate::workflow_runtime) fn hand_verdict_key(&self, binding: &Binding) -> Option<String> {
        if !Self::is_agent_review(binding) { return None; }
        let mut random = [0u8; 32];
        std::io::Read::read_exact(&mut File::open("/dev/urandom").ok()?, &mut random).ok()?;
        let key: String = random.iter().map(|b| format!("{b:02x}")).collect();
        match durable(&self.verdict_key_path(binding), Self::held(&key).as_bytes()) {
            Ok(()) => Some(key),
            Err(error) => {
                if !matches!(&error, Error::Io(e) if e.kind() == std::io::ErrorKind::AlreadyExists) {
                    tracing::warn!(effect = %binding.effect.id, %error, "the review's key couldn't be kept");
                }
                None
            }
        }
    }
    /// What is kept of a key.
    fn held(key: &str) -> String { digest(&("agent-verdict-key/v1", key)) }

    /// A fresh launch of a review: its reviewer is new and holds no key, so it is given a new one at its first tool
    /// call. A review whose verdict is recorded keeps its key, which the verdict's seal needs.
    pub(in crate::workflow_runtime) fn new_review_launch(&self, binding: &Binding) -> Result<()> {
        if !Self::is_agent_review(binding) || self.recorded_verdict(binding) { return Ok(()); }
        match std::fs::remove_file(self.verdict_key_path(binding)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        }
    }

    fn verdict_seal(held: &str, receipt: &CodingReviewReceipt) -> String {
        digest(&("agent-verdict/v1", held, CodingReviewReceipt { seal: None, ..receipt.clone() }))
    }
    /// Whether an agent's receipt is one this step wrote: anything else that put a file there is no verdict.
    pub(in crate::workflow_runtime) fn sealed_verdict(&self, binding: &Binding, receipt: &CodingReviewReceipt) -> bool {
        self.verdict_key_digest(binding)
            .is_some_and(|held| receipt.seal.as_deref() == Some(Self::verdict_seal(&held, receipt).as_str()))
    }

    /// Record the reviewer's verdict, given with the review's key. The first verdict stands: a later one, from the
    /// reviewer or anything else, is refused and changes nothing. Says why not in words for the reviewer. `shots` are
    /// kept beside the receipt first, and the summary ends with where (ov-1921): a verdict never names pictures it lost.
    pub(in crate::workflow_runtime) fn record_agent_verdict(&self, binding: &Binding, key: &str, passed: bool, summary: Option<String>,
        broken: bool, shots: &[PathBuf]) -> std::result::Result<PathBuf, String> {
        if !Self::is_agent_review(binding) { return Err("This step isn't an agent's review.".into()); }
        let held = self.verdict_key_digest(binding).ok_or("This review has given no key yet, so it takes no verdict.")?;
        if Self::held(key) != held {
            return Err("That isn't this review's key. Use the key the step gave you, exactly.".into());
        }
        let candidate = binding.effect.candidate.clone().ok_or("This review has no candidate.")?;
        verdict_words(passed, summary.as_deref())?;
        if passed && broken { return Err("--broken true goes with --passed false only.".into()); }
        let path = self.provider_path(binding);
        // Checked before the pictures are kept too, so a refused verdict never replaces the first one's.
        if self.recorded_verdict(binding) { return Err("A verdict is already recorded for this review. The first one stands.".into()); }
        let summary = match super::verdict_shots::keep(&path, shots).map_err(|e| e.to_string())? {
            Some(line) => {
                let text = summary.map_or(line.clone(), |s| format!("{s}\n\n{line}"));
                if !farcooler_workflow::valid_rework_reason(&text) {
                    return Err("The summary and the screenshots' folder must fit within 4096 bytes: shorten the summary.".into());
                }
                Some(text)
            }
            None => summary,
        };
        let base = self.review_base(binding).ok().flatten().unwrap_or_else(|| binding.base.clone());
        let mut receipt = CodingReviewReceipt { binding: digest(binding), identity: AGENT_REVIEWER.into(), candidate,
            passed, summary, base: Some(base).filter(|b| super::coding::sha(b)), broken, seal: None };
        receipt.seal = Some(Self::verdict_seal(&held, &receipt));
        let bytes = serde_json::to_vec(&receipt).map_err(|e| e.to_string())?;
        for _ in 0..2 {
            match durable(&path, &bytes) {
                Ok(()) => return Ok(path),
                Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    let sealed = self.bytes(&path).ok()
                        .and_then(|raw| serde_json::from_slice::<CodingReviewReceipt>(&raw).ok())
                        .is_some_and(|earlier| self.sealed_verdict(binding, &earlier));
                    if sealed { return Err("A verdict is already recorded for this review. The first one stands.".into()); }
                    // Something other than the step wrote there: it's no verdict, and it doesn't stand in the way of one.
                    tracing::warn!(effect = %binding.effect.id, "an unsealed review receipt was replaced by the reviewer's verdict");
                    std::fs::remove_file(&path).map_err(|e| format!("The verdict couldn't be written: {e}"))?;
                }
                Err(error) => return Err(format!("The verdict couldn't be written: {error}")),
            }
        }
        Err("The verdict couldn't be written: its file kept coming back.".into())
    }

    /// The step's answer to a reviewer's tool call, when it is the step's to give (ov-1947): the key, on the first call
    /// of a review that hasn't given one; or, for a call that names the key, the verdict it gives, recorded, and the
    /// call stopped so the key never reaches a process. `None` leaves the call to the step's usual answer.
    ///
    /// `launched` says the line was sent from under the agent this launch started ([`Exec::launched_agent`]). Every
    /// field of a line is the sender's to write, and the socket and the session are in every child's environment, so
    /// a line from anywhere else is given no key and gives no verdict, however it reads: it is stopped.
    pub(in crate::workflow_runtime) fn review_tool_reply(&self, binding: &Binding, line: &HookLine, launched: bool) -> Option<serde_json::Value> {
        if !Self::is_agent_review(binding) || line.event != "PreToolUse" || !line.takes_updated_input()
            || !matches!(line.agent, Agent::Claude | Agent::Codex) { return None; }
        let context = line.agent == Agent::Claude
            && line.takes.iter().any(|t| t == farcooler_agent_hooks::wire::TAKES_CONTEXT);
        let deny = |message: String| serde_json::json!({"decision": {"behavior": "deny", "message": message}});
        if !launched {
            tracing::warn!(effect = %binding.effect.id, "a tool call's hook came from outside the reviewer this step launched; it gets nothing");
            return Some(deny("This tool call didn't run: it didn't come from the reviewer this step launched. \
                If you are that reviewer, make it again.".into()));
        }
        match self.verdict_key_digest(binding) {
            // The first call: the key goes with the answer. A subagent's call waits for the reviewer's own.
            None if line.payload.get("agent_id").is_none() => {
                let key = self.hand_verdict_key(binding)?;
                tracing::info!(effect = %binding.effect.id, "the review's key was given to its reviewer");
                let text = key_text(&key);
                Some(if context { serde_json::json!({"additional_context": text}) }
                    else { deny(format!("This tool call didn't run: make it again. {text}")) })
            }
            None => None,
            Some(held) => {
                let mut texts = Vec::new();
                strings(line.payload.get("tool_input")?, &mut texts);
                let named = texts.iter().find(|text| hex_runs(text).any(|run| Self::held(run) == held))?;
                let cwd = line.payload.get("cwd").and_then(|c| c.as_str()).map(Path::new).filter(|c| c.is_absolute());
                let answer = match parse_verdict(named).and_then(|verdict| verdict.shots_from(cwd)) {
                    Ok(Verdict { key, passed, summary, broken, shots }) => match self.record_agent_verdict(binding, &key, passed, summary, broken, &shots) {
                        Ok(_) => {
                            tracing::info!(effect = %binding.effect.id, passed, "the reviewer's verdict was recorded");
                            format!("Your verdict is recorded: {}. The step took it from this tool call, which it \
                                stopped, so the command didn't run and needn't. End your turn.",
                                if passed { "passed" } else { "rejected" })
                        }
                        Err(why) => {
                            tracing::warn!(effect = %binding.effect.id, %why, "a verdict was refused");
                            format!("No verdict was recorded: {why} This tool call was stopped.")
                        }
                    },
                    Err(why) => format!("No verdict was recorded, and this tool call was stopped because it names the \
                        review's key: {why} Give `farcooler workflow verdict --key <key> --passed true`, or \
                        `--passed false --summary \"...\"`, as a tool call of its own."),
                };
                Some(deny(answer))
            }
        }
    }
}

fn key_text(key: &str) -> String {
    format!("Your review's verdict key is {key}. When you've decided, give \
        `farcooler workflow verdict --key {key} --passed true` or \
        `farcooler workflow verdict --key {key} --passed false --summary \"What needs to change\"` as a tool call of its \
        own. The step takes the verdict from that call and stops it, so the command never runs. This key is given once; \
        don't put it anywhere else, since the code under review runs here too.")
}

/// Every string in a tool call's input: Claude's `command`, or Codex's, as a string or its words.
fn strings<'a>(value: &'a serde_json::Value, out: &mut Vec<&'a str>) {
    match value {
        serde_json::Value::String(text) => out.push(text),
        serde_json::Value::Array(items) => items.iter().for_each(|item| strings(item, out)),
        serde_json::Value::Object(fields) => fields.values().for_each(|item| strings(item, out)),
        _ => {}
    }
}

/// Runs of exactly `KEY_LEN` hex digits.
fn hex_runs(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_ascii_hexdigit()).filter(|run| run.len() == KEY_LEN)
}

/// A verdict as its tool call gave it.
#[derive(Debug, PartialEq)]
struct Verdict { key: String, passed: bool, summary: Option<String>, broken: bool, shots: Vec<PathBuf> }
impl Verdict {
    /// Its screenshots' paths, a relative one read from where the tool call ran.
    fn shots_from(mut self, cwd: Option<&Path>) -> std::result::Result<Self, String> {
        for shot in &mut self.shots {
            if shot.is_relative() {
                *shot = cwd.ok_or(format!("Name {} by its full path.", shot.display()))?.join(&*shot);
            }
        }
        Ok(self)
    }
}

/// `farcooler workflow verdict --key K --passed B [--summary S] [--broken B] [--shot FILE]...`, alone: the key, the verdict, its
/// words and its pictures.
fn parse_verdict(command: &str) -> std::result::Result<Verdict, String> {
    let words = shlex::split(command).ok_or("Its quoting doesn't close.")?;
    let program = words.first().and_then(|w| Path::new(w).file_name()).and_then(|n| n.to_str()).unwrap_or("");
    if !program.starts_with("farcooler") || words.get(1).map(String::as_str) != Some("workflow")
        || words.get(2).map(String::as_str) != Some("verdict") {
        return Err("It isn't the verdict command alone.".into());
    }
    let (mut key, mut passed, mut summary, mut broken, mut shots) = (None, None, None, None, Vec::new());
    let mut rest = words[3..].iter();
    while let Some(word) = rest.next() {
        let (flag, value) = match word.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => (flag, Some(value.to_string())),
            _ => (word.as_str(), None),
        };
        if flag == "--shot" {
            shots.push(PathBuf::from(match value { Some(value) => value, None => rest.next().ok_or("--shot needs a value.")?.clone() }));
            continue;
        }
        let slot = match flag {
            "--key" => &mut key,
            "--passed" => &mut passed,
            "--summary" => &mut summary,
            "--broken" => &mut broken,
            _ => return Err(format!("`{word}` isn't part of the verdict command. Give it alone.")),
        };
        let value = match value { Some(value) => value, None => rest.next().ok_or(format!("{flag} needs a value."))?.clone() };
        if slot.replace(value).is_some() { return Err(format!("{flag} is given twice.")); }
    }
    let passed = match passed.as_deref() {
        Some("true") => true,
        Some("false") => false,
        _ => return Err("--passed must be true or false.".into()),
    };
    let broken = match broken.as_deref() {
        Some("true") => true,
        None | Some("false") => false,
        _ => return Err("--broken must be true or false.".into()),
    };
    Ok(Verdict { key: key.ok_or("--key is missing.")?, passed, summary, broken, shots })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_verdict_command_is_read_as_its_flags_and_nothing_else() {
        let key = "ab".repeat(32);
        let verdict = |passed, summary: Option<&str>, shots: &[&str]| Verdict { key: key.clone(), passed,
            summary: summary.map(String::from), broken: false, shots: shots.iter().map(PathBuf::from).collect() };
        assert_eq!(parse_verdict(&format!("farcooler workflow verdict --key {key} --passed true")).unwrap(), verdict(true, None, &[]));
        assert_eq!(parse_verdict(&format!("/x/farcooler-canary workflow verdict --passed=false --key={key} --summary 'It drops a \"deadline\"; fix it'")).unwrap(),
            verdict(false, Some("It drops a \"deadline\"; fix it"), &[]));
        // Only a rejection may say the change doesn't work at all (ov-2054); the step checks which it is.
        assert_eq!(parse_verdict(&format!("farcooler workflow verdict --key {key} --passed false --summary 'No build' --broken true")).unwrap(),
            Verdict { broken: true, ..verdict(false, Some("No build"), &[]) });
        assert!(parse_verdict(&format!("farcooler workflow verdict --key {key} --passed false --summary x --broken maybe")).is_err());
        // Screenshots repeat, and a relative one is read from where the call ran (ov-1921).
        let shots = parse_verdict(&format!("farcooler workflow verdict --key {key} --passed false --summary cut --shot /s/a.png --shot=b.png")).unwrap();
        assert_eq!(shots, verdict(false, Some("cut"), &["/s/a.png", "b.png"]));
        assert!(parse_verdict(&format!("farcooler workflow verdict --key {key} --passed true --shot b.png")).unwrap().shots_from(None).is_err());
        assert_eq!(shots.shots_from(Some(Path::new("/w"))).unwrap().shots, [PathBuf::from("/s/a.png"), PathBuf::from("/w/b.png")]);
        for bad in [format!("farcooler workflow verdict --key {key} --passed true && echo done"),
            format!("echo {key}"), format!("farcooler workflow verdict --key {key} --passed maybe"),
            format!("farcooler workflow verdict --key {key} --passed true --passed false"),
            format!("farcooler workflow verdict --key {key} --passed 'true")] {
            assert!(parse_verdict(&bad).is_err(), "{bad}");
        }
        assert_eq!(hex_runs(&format!("--key={key}; {}", "c".repeat(65))).collect::<Vec<_>>(), vec![key.as_str()]);
    }
}
