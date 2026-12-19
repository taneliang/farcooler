#[test]
fn a_span_is_said_in_a_timers_format() {
    let say = |ms: i64| -> serde_json::Value { serde_json::from_str::<serde_json::Value>(&super::json(&serde_json::json!({ "schema": 1, "span": ms }).to_string())).unwrap()["span"].clone() };
    assert_eq!([say(-5), say(4_000), say(65_000), say(7_384_000)], ["0:00", "0:04", "1:05", "2:03:04"]);
    let bad: serde_json::Value = serde_json::from_str(&super::json(r#"{"schema":2,"span":1}"#)).unwrap();
    assert_eq!(bad["error"], "invalid");
}
