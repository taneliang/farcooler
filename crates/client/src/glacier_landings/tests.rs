use super::*;

fn entry(id: &str, phase: &str, state: &str) -> Value {
    json!({
        "id": id, "title": "Landing", "summary": "The dead hold", "state": state, "state_since": 1_000, "phase": phase, "phase_since": 1_000,
        "landed_at": null, "pushed_sha": null, "day": "2026-12-16", "clock": "14:32", "version": 3,
        "commits": [{ "task": "t1", "key": "ov-1", "sha": "0123456789abcdef", "title": "Runner: the dead hold" }],
        "steps": [
            { "id": "base", "kind": "AwaitBase", "progress": "done" }, { "id": "fold", "kind": "Fold", "progress": "done" },
            { "id": "gate-0", "kind": "Run", "progress": "active" }, { "id": "push", "kind": "Push", "progress": "unstarted" },
            { "id": "ci", "kind": "AwaitCi", "progress": "unstarted" },
        ],
    })
}

fn project(entries: Vec<Value>) -> Value {
    landings(&json!({ "workspace": "w", "today": "2026-12-16", "landings": entries }))["changes"].clone()
}

fn row(entry: Value) -> Value { project(vec![entry])["landingRow"]["put"][0].clone() }

#[test]
fn each_phase_has_its_group_and_a_dropped_landing_has_none() {
    for (phase, group, title, glyph) in [
        ("waiting_for_main", "gate", "In the gate", "run"), ("integrating", "gate", "In the gate", "run"),
        ("gating_locally", "gate", "In the gate", "run"), ("waiting_for_ci", "gate", "In the gate", "run"),
        ("waiting_for_previous_landing", "waiting", "Waiting to land", "todo"), ("waiting_for_tickets", "waiting", "Waiting to land", "todo"),
        ("ready_to_land", "waiting", "Waiting to land", "ask"),
        ("ci_failed", "failed", "Failed", "fail"), ("stalled", "failed", "Failed", "fail"),
        ("landed", "day:2026-12-16", "Today", "done"),
    ] {
        let row = row(entry("a", phase, "open"));
        assert_eq!((row["group"].as_str(), row["groupTitle"].as_str(), row["glyph"].as_str()), (Some(group), Some(title), Some(glyph)), "{phase}");
    }
    let gone = project(vec![entry("a", "dropped", "dropped")]);
    assert_eq!((&gone["landingRow"]["put"], &gone["landingRow"]["drop"], &gone["landing"]["drop"]), (&json!([]), &json!(["a"]), &json!(["a"])));
    let mut old = entry("a", "", "red");
    old["phase"] = Value::Null;
    assert_eq!(row(old)["group"], "failed", "a runner that derives no phase");
}

#[test]
fn the_groups_come_in_the_pages_order() {
    let order = |phase: &str, day: &str| {
        let mut e = entry("a", phase, "open");
        e["day"] = json!(day);
        row(e)["groupOrder"].as_i64().unwrap()
    };
    let places = [order("integrating", ""), order("waiting_for_previous_landing", ""), order("stalled", ""),
        order("landed", "2026-12-16"), order("landed", "2026-12-15"), order("landed", "2025-12-31")];
    assert!(places.windows(2).all(|w| w[0] < w[1]), "{places:?}");
}

#[test]
fn the_gate_card_has_the_landings_five_steps() {
    let row = row(entry("a", "gating_locally", "gating"));
    let steps: Vec<_> = row["steps"].as_array().unwrap().iter()
        .map(|s| (s["title"].as_str().unwrap(), s["glyph"].as_str().unwrap(), s["now"].as_bool().unwrap())).collect();
    assert_eq!(steps, [("Base", "done", false), ("Rebase", "done", false), ("Tests", "run", true), ("Merge", "todo", false), ("CI", "todo", false)]);
    assert_eq!(row["progress"], 0.4);
    assert_eq!(row["repairs"], true);
    assert!(row.get("retry").is_none());
}

#[test]
fn neighbouring_steps_with_one_word_are_one() {
    let mut e = entry("a", "waiting_for_ci", "gating");
    e["steps"] = json!([
        { "id": "gate-0", "kind": "Run", "progress": "done" }, { "id": "gate-1", "kind": "Run", "progress": "unstarted" },
        { "id": "candidate", "kind": "PushCandidate", "progress": "done" }, { "id": "ci", "kind": "AwaitCi", "progress": "done" },
        { "id": "sign-off", "kind": "Action", "progress": "unstarted" },
    ]);
    let row = row(e);
    let steps: Vec<_> = row["steps"].as_array().unwrap().iter().map(|s| (s["title"].as_str().unwrap(), s["glyph"].as_str().unwrap())).collect();
    assert_eq!(steps, [("Tests", "run"), ("CI", "done"), ("Sign off", "todo")]);
}

#[test]
fn a_failed_landing_says_why_and_offers_retry_only_before_its_push() {
    let mut e = entry("a", "stalled", "open");
    e["reason"] = json!("gate-0: rust-tests: timed out (receipt wf1:abc)");
    let failed = row(e.clone());
    assert_eq!((failed["note"].as_str(), failed["retry"].as_bool()), (Some("gate-0: rust-tests: timed out"), Some(true)));
    let line = project(vec![e.clone()])["landing"]["put"][0].clone();
    assert_eq!((line["text"].as_str(), line["failed"].as_bool()), (Some("ov-1 failed to land"), Some(true)));
    e["pushed_sha"] = json!("abc");
    assert!(row(e.clone()).get("retry").is_none());
    e["phase"] = json!("ci_failed");
    assert!(row(e).get("retry").is_none());
}

#[test]
fn a_landed_row_has_its_clock_its_commits_and_a_line_in_the_thread() {
    let mut e = entry("a", "landed", "landed");
    let one = row(e.clone());
    assert_eq!((one["time"].as_str(), one["title"].as_str(), one["key"].as_str()), (Some("14:32"), Some("Runner: the dead hold"), Some("ov-1")));
    assert_eq!(one["commits"][0], json!({ "task": "t1", "key": "ov-1", "sha": "0123456", "title": "Runner: the dead hold" }));
    assert!(one.get("repairs").is_none() && one.get("meta").is_none() && one.get("note").is_none());
    let line = project(vec![e.clone()])["landing"]["put"][0].clone();
    assert_eq!((line["text"].as_str(), line["at"].as_i64(), line["ticket"].as_str()), (Some("ov-1 landed on main"), Some(1_000), Some("ov-1")));
    // Several tickets, from a runner that names no titles.
    e["commits"] = json!([{ "task": "t1", "key": "ov-1", "sha": "a" }, { "task": "t2", "key": "ov-2", "sha": "a" }]);
    e["summary"] = json!("One; Two");
    let two = row(e);
    assert_eq!((two["title"].as_str(), two["meta"].as_str(), two["commits"][1]["title"].as_str()), (Some("One; Two"), Some("2 tickets"), Some("ov-2")));
}

#[test]
fn the_version_moves_only_with_what_the_row_says() {
    let e = entry("a", "gating_locally", "gating");
    let mut same = e.clone();
    same["version"] = json!(9);
    assert_eq!(row(e.clone())["v"], row(same)["v"], "the runner's version is the link's to read");
    let mut moved = e.clone();
    moved["steps"][2]["progress"] = json!("done");
    assert_ne!(row(e)["v"], row(moved)["v"]);
}

#[test]
fn days_are_named_from_today() {
    let title = |day: &str| day_title(day, "2026-12-16");
    assert_eq!(title("2026-12-16"), "Today");
    assert_eq!(title("2026-12-17"), "Today", "a runner's clock ahead of the viewer's");
    assert_eq!(title("2026-12-15"), "Yesterday");
    assert_eq!(title("2026-12-14"), "Monday");
    assert_eq!(title("2026-12-10"), "Thursday");
    assert_eq!(title("2026-12-09"), "Wed, Dec 9");
    assert_eq!(title("2025-12-31"), "Wed, Dec 31, 2025");
    assert_eq!(day_title("2026-02-28", "2026-03-01"), "Yesterday");
    assert_eq!(day_title("2024-02-29", "2024-03-01"), "Yesterday", "a leap year");
    assert_eq!(title("soon"), "soon");
}

#[test]
fn bad_input_is_nothing() {
    assert_eq!(landings_json("nope"), r#"{"changes":{}}"#);
    assert_eq!(project(vec![json!({}), json!({ "id": "", "phase": "landed" })])["landingRow"]["put"], json!([]));
}

/// ov-1978: a ticket's review rounds are on its commit; a landing of one ticket says them on its row.
#[test]
fn a_tickets_review_rounds_are_on_its_commit_and_a_lone_tickets_row() {
    let mut one = entry("a", "landed", "landed");
    one["commits"][0]["review_rounds"] = json!(3);
    let lone = row(one);
    assert_eq!((lone["rounds"].as_str(), lone["commits"][0]["rounds"].as_str()), (Some("3 review rounds"), Some("3 review rounds")));
    let mut two = entry("b", "landed", "landed");
    two["commits"] = json!([
        { "task": "t1", "key": "ov-1", "sha": "0123456789abcdef", "title": "One", "review_rounds": 1 },
        { "task": "t2", "key": "ov-2", "sha": "fedcba9876543210", "title": "Two", "review_rounds": 0 },
    ]);
    let pair = row(two);
    assert_eq!((pair["meta"].as_str(), pair.get("rounds")), (Some("2 tickets"), None));
    assert_eq!((pair["commits"][0]["rounds"].as_str(), pair["commits"][1].get("rounds")), (Some("1 review round"), None));
    let none = row(entry("c", "landed", "landed"));
    assert!(none.get("meta").is_none() && none.get("rounds").is_none() && none["commits"][0].get("rounds").is_none(), "{none}");
}
