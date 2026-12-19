//! The JSON bridge for the words the clients share (ov-1016): the plan's fixed
//! phrases, an agent conversation's words, a span, a task's spend, the task
//! board and Needs You. Pure: no I/O, no clock and no authority.

use serde::{Deserialize, Serialize};

pub mod input;
pub mod words;

pub use words::Style;

pub const SCHEMA: u32 = 1;

#[derive(Serialize)]
struct Response {
    schema: u32,
    words: Option<words::Words>,
    error: Option<&'static str>,
}

/// `{"schema":1,"words":{"style":"apple"}}`: the phrases other screens share with the plan.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WordsRequest {
    schema: u32,
    words: WordsStyle,
}

/// `{"schema":1,"engine_words":{"style":"apple"}}`: Engine labels and messages before a runner read.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EngineWordsRequest {
    schema: u32,
    engine_words: WordsStyle,
}

/// `{"schema":1,"conversation":{"agent":"Claude"}}`: an agent conversation's words (`conversation_words`).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConversationRequest {
    schema: u32,
    conversation: crate::conversation_words::Request,
}

/// `{"schema":1,"span":65000}`: a span of milliseconds in a timer's format, "1:05" (ov-1062).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SpanAsked {
    schema: u32,
    span: i64,
}

/// `{"schema":1,"usage":{…}}`: a task's spend with the lines it says
/// (`usage_json`), for a harness that fakes `usage.task` (ov-1048).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UsageRequest {
    schema: u32,
    usage: farcooler_core::usage_words::TaskSpend,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WordsStyle {
    #[serde(default)]
    style: words::Style,
}

/// The JSON bridge every platform calls: a request in, its answer or
/// `{schema, error: "invalid"}` out.
pub fn json(request: &str) -> String {
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(request) {
        if value.get("task_board").is_some() {
            let view = crate::task_board_view::project(&value);
            let error = view.is_none().then_some("invalid");
            return serde_json::json!({ "schema": SCHEMA, "task_board": view, "error": error }).to_string();
        }
        if value.get("needs_you").is_some() || value.get("answer_refusal").is_some() {
            return crate::needs_you_view::json(request);
        }
    }
    if let Ok(asked) = serde_json::from_str::<ConversationRequest>(request) {
        let words = (asked.schema == SCHEMA).then(|| crate::conversation_words::words(asked.conversation.style, &asked.conversation.agent));
        let error = words.is_none().then_some("invalid");
        return serde_json::json!({ "schema": SCHEMA, "conversation": words, "error": error }).to_string();
    }
    if let Ok(asked) = serde_json::from_str::<SpanAsked>(request) {
        let span = (asked.schema == SCHEMA).then(|| farcooler_core::session_log::projector::words::short(asked.span));
        let error = span.is_none().then_some("invalid");
        return serde_json::json!({ "schema": SCHEMA, "span": span, "error": error }).to_string();
    }
    if let Ok(asked) = serde_json::from_str::<UsageRequest>(request) {
        let error = (asked.schema != SCHEMA).then_some("invalid");
        let shown = error.is_none().then(|| crate::usage_json::Shown { said: crate::usage_json::said(&asked.usage), spend: asked.usage });
        return serde_json::json!({ "schema": SCHEMA, "usage": shown, "error": error }).to_string();
    }
    if let Ok(asked) = serde_json::from_str::<WordsRequest>(request) {
        let words = (asked.schema == SCHEMA).then(|| words::Words::new(asked.words.style));
        let error = words.is_none().then_some("invalid");
        return serde_json::to_string(&Response { schema: SCHEMA, words, error }).expect("plan view types serialize");
    }
    if let Ok(asked) = serde_json::from_str::<EngineWordsRequest>(request) {
        let words = (asked.schema == SCHEMA).then(|| crate::engine_view::interface_words(asked.engine_words.style));
        let error = words.is_none().then_some("invalid");
        return serde_json::json!({ "schema": SCHEMA, "words": words, "error": error }).to_string();
    }
    serde_json::to_string(&Response { schema: SCHEMA, words: None, error: Some("invalid") }).expect("plan view types serialize")
}
