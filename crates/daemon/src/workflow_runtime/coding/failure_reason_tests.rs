//! A failed build says why (ov-1593): one test per cause, each read where the orchestrator reads it.
use super::super::Runtime;
use super::super::coding_tests::configured;
use super::super::tests::{enqueue, finish};
use farcooler_workflow::Phase;
use farcooler_agent_core::event::{EndReason, FailureKind};

/// The failed item's reason, as `workflow get` shows it and the card is drawn from.
fn get_reason(runtime: &Runtime) -> String {
    runtime.read_get("w").unwrap()["state"]["items"]["one"]["reason"].as_str().unwrap_or_default().to_owned()
}

#[tokio::test]
async fn a_build_that_exits_nonzero_names_its_code_and_last_lines() {
    let (_dir, mut runtime) = configured(false, "build-crash").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    let state = finish(&mut runtime, "w").await;
    assert_eq!(state.items["one"].phase, Phase::Failed);
    let reason = get_reason(&runtime);
    assert!(reason.contains("The agent exited with code 3."), "{reason}");
    assert!(reason.contains("build line 19") && reason.contains("panicked: the last words"), "{reason}");
    assert!(!reason.contains("build line 0 "), "only the last lines: {reason}");
    assert!(!reason.contains('\u{1b}'), "no terminal escapes: {reason}");
    assert!(!reason.contains("failed before completing"), "{reason}");
}

#[tokio::test]
async fn a_build_printing_wide_characters_still_names_its_code() {
    // Eight quoted lines of 200 characters, seven of them three bytes each, is 4600 bytes: past the reason's 4096-byte
    // cap, and a reason past the cap was dropped for the bare "failed before completing" (ov-1593).
    let (_dir, mut runtime) = configured(false, "build-wide").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Failed);
    let reason = get_reason(&runtime);
    assert!(reason.contains("The agent exited with code 4."), "{reason}");
    assert!(reason.contains("\u{2500}\u{2500}") && reason.contains("\u{e9}\u{e9}"), "{reason}");
    assert!(!reason.contains("failed before completing"), "{reason}");
}

#[tokio::test]
async fn a_build_past_its_time_limit_says_so() {
    let (_dir, mut runtime) = configured(false, "build-timeout").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    runtime.pump(2).await.unwrap();
    runtime.pump(3).await.unwrap();
    assert_eq!(runtime.state("w").unwrap().unwrap().items["one"].phase, Phase::Failed);
    let reason = get_reason(&runtime);
    assert!(reason.contains("ran past the step's") && reason.contains("time limit"), "{reason}");
}

#[test]
fn a_turn_that_ends_other_than_by_finishing_says_how() {
    assert_eq!(super::turn_end(&EndReason::EndTurn), None);
    let refused = super::turn_end(&EndReason::Refusal).unwrap();
    assert!(refused.contains("refused"), "{refused}");
    let long = super::turn_end(&EndReason::MaxTokens).unwrap();
    assert!(long.contains("output limit"), "{long}");
    let auth = super::turn_end(&EndReason::Failed { kind: FailureKind::Auth, detail: "401 \u{1b}[0mbad key".into() }).unwrap();
    assert!(auth.contains("signed in") && auth.contains("401") && !auth.contains('\u{1b}'), "{auth}");
    let down = super::turn_end(&EndReason::Failed { kind: FailureKind::Overloaded, detail: String::new() }).unwrap();
    assert!(down.contains("overloaded"), "{down}");
    for reason in [refused, long, auth, down] {
        assert!(farcooler_workflow::valid_rework_reason(&reason), "{reason}");
        assert!(crate::provider_limit::parse(&reason).is_none(), "not read back as a usage limit: {reason}");
    }
}

#[tokio::test]
async fn a_cited_receipt_can_be_read_by_its_id() {
    let (_dir, mut runtime) = configured(false, "build-crash").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    finish(&mut runtime, "w").await;
    let reason = get_reason(&runtime);
    let cited = reason.rsplit_once("(receipt ").and_then(|(_, rest)| rest.strip_suffix(')')).expect(&reason).to_owned();
    let read = runtime.read_receipt("w", &cited).unwrap();
    assert_eq!(read["id"], cited.as_str());
    assert!(read["receipt"].is_object(), "{read}");
    // A store receipt, as a refusal before launch cites, reads the same way.
    let store_id = runtime.store.workflow_events("w").unwrap().into_iter().next().map(|e| e.id).unwrap();
    assert_eq!(runtime.read_receipt("w", &store_id).unwrap()["id"], store_id.as_str());
    // Another workspace's receipt, and anything shaped like a path, is not found.
    assert!(runtime.read_receipt("other", &cited).is_err());
    for bad in ["../w.json", "a/b.json", "", ".json"] { assert!(runtime.read_receipt("w", bad).is_err(), "{bad}"); }
}

#[tokio::test]
async fn a_native_turn_that_fails_says_how_in_workflow_get() {
    let (_dir, mut runtime, _fake) = super::super::coding_native::tests::native("failed").await;
    let definition = runtime.configured_definition().unwrap();
    enqueue(&mut runtime, "w", "one", definition);
    assert_eq!(finish(&mut runtime, "w").await.items["one"].phase, Phase::Failed);
    let reason = get_reason(&runtime);
    assert!(reason.contains("The agent's turn failed: the agent isn't signed in") && reason.contains("authentication_failed"), "{reason}");
    assert!(!reason.contains("failed before completing"), "{reason}");
}

#[test]
fn a_quote_fits_its_byte_budget_on_a_character_boundary() {
    let wide = format!("{}\n", "\u{2500}".repeat(300)).repeat(20);
    let quoted = super::last_lines(&wide, 1000);
    assert!(quoted.len() <= 1000 && quoted.lines().count() == 1, "only whole newest lines that fit: {quoted}");
    let cut = super::last_lines(&wide, 101);
    assert!(cut.len() <= 101 && cut.starts_with("| \u{2500}"), "{cut}");
    assert_eq!(super::last_lines("a\nb\nc", 7), "| b\n| c", "the newest lines are the ones kept");
}
