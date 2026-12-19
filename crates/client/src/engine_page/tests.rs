use super::*;

#[test]
fn a_receipt_says_what_the_runner_did() {
    let receipt = |result: serde_json::Value| serde_json::json!({ "receipt": { "result": result } });
    assert!(receipt_outcome(Kind::Cancel, &receipt(serde_json::json!({ "Ok": null }))).ok);
    assert_eq!(receipt_outcome(Kind::Cancel, &receipt(serde_json::json!({ "Err": "Stale" }))).message, CHANGED);
    let settle = receipt_outcome(Kind::SettleLanded, &receipt(serde_json::json!({ "Err": "the remote disagrees" })));
    assert_eq!((settle.ok, settle.detail.as_deref()), (false, Some("the remote disagrees")));
    assert!(!settle.message.contains("remote disagrees"), "the runner's words stay apart from ours");
    assert!(!receipt_outcome(Kind::Resolve, &serde_json::json!({})).ok, "an unreadable answer is no success");
}

#[test]
fn a_cancellation_is_resolved_only_with_the_persons_reason() {
    let selection = |reason: Option<&str>| Selection { item: "ov-1".into(), kind: Kind::ResolveCancellation,
        guard: String::new(), reason: reason.map(str::to_owned) };
    for reason in [None, Some("   "), Some("bell\u{7}")] {
        assert!(missing_reason(&selection(reason)).is_some(), "{reason:?}");
    }
    assert!(missing_reason(&selection(Some("I checked."))).is_none());
}
