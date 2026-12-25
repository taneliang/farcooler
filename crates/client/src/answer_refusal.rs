//! What a person reads when the runner didn't take their answer (ov-1781;
//! R-112), for the browser's Needs you and the orchestrator pane's question
//! card. The same sentences as AgentKit's `PhoneAnswer.refusal`, so a browser
//! and a phone say the same thing; the runner's words (`scope-denied`) never
//! reach the screen.
//!
//! The request is `{"schema":1,"answer_refusal":{word, code, what, runner,
//! agent}}`: `word` is how the call failed (`refused` when the runner said no),
//! `code` and `what` are the runner's where it named them, `runner` and `agent`
//! the names to say. The answer is `{schema, answer_refusal}`, a sentence.

use serde::Deserialize;
use serde_json::json;

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Failure {
    pub word: String,
    pub code: Option<String>,
    pub what: Option<String>,
    pub runner: String,
    pub agent: String,
}

/// Why an answer to a run waiting on a person did nothing (the runner's `wait_answer`, ov-2171).
const GATE: [&str; 8] = ["gate_newer_commit", "gate_branch_moved", "gate_branch_ahead", "gate_moved_on", "gate_not_yours", "gate_ends_run", "gate_no_commit", "gate_refused"];

/// The sentences for `GATE` by the runner's word, for an app that holds its words rather than asking for each.
pub fn gate_sentences() -> serde_json::Value {
    GATE.iter().map(|what| (what.to_string(), farcooler_core::error::sentence(what).unwrap_or_default().into())).collect::<serde_json::Map<_, _>>().into()
}

/// By the runner's `what` where it named one, else by its code. `not_held` is
/// an ask nothing holds any more (someone got there first); `not_delivered` is
/// one still held that the agent didn't take, so trying again can work. Both
/// are one code on the wire.
pub fn sentence(failure: &Failure) -> String {
    let runner = Some(failure.runner.as_str()).filter(|r| !r.is_empty()).unwrap_or("the runner");
    let agent = Some(failure.agent.as_str()).filter(|a| !a.is_empty()).unwrap_or("the agent");
    match failure.what.as_deref() {
        // A run's own stop, whose answer runs the engine or does nothing (ov-2171): the runner's sentence says which.
        Some(what) if GATE.contains(&what) => return farcooler_core::error::sentence(what).unwrap_or_default().to_string(),
        Some("not_held") => return farcooler_core::error::sentence("not_held").unwrap_or_default().to_string(),
        Some("not_delivered") => return format!("Couldn’t reach {agent}. Try again."),
        Some("too_soon") => return "An answer was just sent. Check the terminal before answering again.".into(),
        Some("unconfirmed") => return format!("Sent, but {agent} hasn’t moved on yet. Check the terminal before answering again."),
        Some("not_on_yes") => return "The prompt’s cursor didn’t reach your answer, so nothing was confirmed. Answer it in the terminal.".into(),
        _ => {}
    }
    if failure.word != "refused" {
        // The connection, not the runner, said no.
        return if matches!(failure.word.as_str(), "closed" | "no_answer") {
            format!("{runner} didn’t answer. Your answer may not have arrived. Check the terminal, then try again.")
        } else {
            "Your answer may not have reached the runner. Try again.".into()
        };
    }
    match failure.code.as_deref() {
        Some("scope-denied") => format!("This browser can only look at {runner}. Answering needs control, which is granted from a device that already has it."),
        Some("capability-unsupported") => format!("Far Cooler on {runner} is too old for this. Update it there, then try again."),
        Some("not-found") => "It isn’t on the runner anymore. Something else removed it while this was open.".into(),
        _ => format!("{runner} didn’t take your answer. Try again."),
    }
}

/// The bridge's answer for an `answer_refusal` request, or None for another.
pub fn json(request: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Request {
        schema: u32,
        answer_refusal: Failure,
    }
    let asked: Request = serde_json::from_str(request).ok()?;
    Some(match asked.schema {
        1 => json!({ "schema": 1, "answer_refusal": sentence(&asked.answer_refusal) }),
        _ => json!({ "schema": 1, "error": "invalid" }),
    }.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_why_by_what_then_code_then_the_connections_word() {
        let say = |word: &str, code: Option<&str>, what: Option<&str>| {
            sentence(&Failure { word: word.into(), code: code.map(Into::into), what: what.map(Into::into), runner: "studio".into(), agent: "claude".into() })
        };
        assert_eq!(say("refused", Some("resource-conflict"), Some("not_held")), "Someone already answered this.");
        assert_eq!(say("refused", None, Some("not_delivered")), "Couldn’t reach claude. Try again.");
        assert_eq!(say("refused", Some("capability-unsupported"), None), "Far Cooler on studio is too old for this. Update it there, then try again.");
        assert_eq!(say("refused", Some("something-new"), None), "studio didn’t take your answer. Try again.");
        assert_eq!(say("refused", Some("resource-conflict"), Some("gate_newer_commit")),
            "There's a newer commit than the one you answered, so nothing was done. Look at the new one, then answer again.");
        for (what, said) in gate_sentences().as_object().unwrap() {
            assert!(said.as_str().unwrap().ends_with('.'), "{what} has no sentence");
            assert_eq!(say("refused", None, Some(what)), *said, "{what}");
        }
        assert!(say("closed", None, None).starts_with("studio didn’t answer."));
        assert_eq!(say("unsupported", None, None), "Your answer may not have reached the runner. Try again.");
    }

    #[test]
    fn answers_only_its_own_request_and_needs_no_names() {
        assert_eq!(json(r#"{"schema":1,"needs_you":[]}"#), None);
        assert_eq!(
            json(r#"{"schema":1,"answer_refusal":{"word":"refused","what":"not_delivered"}}"#).unwrap(),
            r#"{"answer_refusal":"Couldn’t reach the agent. Try again.","schema":1}"#
        );
    }
}
