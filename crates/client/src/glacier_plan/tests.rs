use super::*;

fn ticket(key: &str, with: Value) -> Value {
    let mut t = json!({
        "task": format!("id-{key}"), "key": key, "title": format!("Title of {key}"), "since": 1_000, "status": "todo", "run": null,
        "step": 0, "steps": 0, "stepId": "", "landing": false, "checking": "", "stepSince": 0, "role": "unspecified", "doing": "",
        "after": [], "asks": false, "question": "", "forSlot": false,
    });
    for (k, v) in with.as_object().unwrap() { t[k] = v.clone() }
    t
}
fn run(phase: &str, stage: Value) -> Value { json!({ "phase": phase, "stage": stage.to_string(), "gate": "", "principal": "", "reason": null }) }
fn why(with: Value) -> (&'static str, String) { waiting(&ticket("ov-1", with)) }
fn now(with: Value) -> (&'static str, String) { running(&ticket("ov-1", with)) }
fn ids(out: &Value, kind: &str) -> Vec<String> {
    out["changes"][kind]["put"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap().to_string()).collect()
}

#[test]
fn a_running_ticket_says_who_is_at_which_step_and_what_they_do() {
    assert_eq!(now(json!({ "run": run("Running", json!("Build")), "step": 3, "steps": 8, "doing": "drawing the question card" })),
        ("run", "Builder · step 3 of 8, drawing the question card".into()));
    assert_eq!(now(json!({ "run": run("Running", json!({ "Review": "Agent" })), "step": 4, "steps": 8 })), ("run", "Reviewer · step 4 of 8, review".into()));
    assert_eq!(now(json!({ "run": run("Running", json!("AwaitCi")), "step": 4, "steps": 5, "landing": true })), ("run", "Lander · in the gate, CI".into()));
    assert_eq!(now(json!({ "run": run("Running", json!("Run")), "landing": true, "checking": "Web tests" })), ("run", "Lander · in the gate, web tests".into()));
    assert_eq!(now(json!({ "run": run("Running", json!("OpenPr")), "stepId": "open-pr", "step": 2, "steps": 4 })), ("run", "Step 2 of 4, open pr".into()));
    assert_eq!(now(json!({ "role": "builder" })), ("run", "Builder · at work".into()));
    assert_eq!(now(json!({ "run": run("WaitingQuestion", json!("Build")) })), ("ask", "Builder · waits on your answer".into()));
}

#[test]
fn each_next_ticket_says_why_it_waits() {
    let gate = |phase: &str, gate: &str| { let mut r = run(phase, json!("Build")); r["gate"] = json!(gate); r };
    let because = |phase: &str, reason: &str| { let mut r = run(phase, json!("Build")); r["reason"] = json!(reason); r };
    let cases = [
        (json!({ "asks": true, "question": "run the test 50 times?", "status": "needs_decision" }), "ask", "Waits on you: run the test 50 times?"),
        (json!({ "asks": true, "run": gate("WaitingReview", "review") }), "ask", "Waits on your review"),
        (json!({ "asks": true, "run": gate("WaitingApproval", "approval") }), "ask", "Waits on your approval"),
        (json!({ "run": gate("WaitingReview", "review") }), "todo", "Waits on the orchestrator’s review"),
        (json!({ "after": ["ov-1741"] }), "todo", "Starts when ov-1741 lands"),
        (json!({ "after": ["ov-1", "ov-2"] }), "todo", "Starts when ov-1 and ov-2 land"),
        (json!({ "forSlot": true, "step": 1, "run": because("WaitingSlot", "Every agent place is in use (4 of 4).") }), "todo", "Starts when a slot frees"),
        (json!({ "forSlot": true, "step": 3, "run": because("WaitingSlot", "x") }), "todo", "Goes on when a slot frees"),
        (json!({ "run": because("WaitingSlot", "The build disk is low.") }), "todo", "The build disk is low."),
        (json!({ "run": because("Failed", "gate: rust-tests timed out") }), "fail", "Failed: gate: rust-tests timed out"),
        (json!({ "run": run("Held", json!("Build")) }), "todo", "On hold until someone resumes it"),
        (json!({ "landing": true, "run": run("Joined", json!("Build")) }), "todo", "Waits to land"),
        (json!({}), "todo", "Ready to start"),
        (json!({ "status": "in_progress" }), "todo", "In progress, with no agent on it"),
        (json!({ "status": "in_review" }), "todo", "Waits for review"),
    ];
    for (with, glyph, words) in cases { assert_eq!(why(with.clone()), (glyph, words.into()), "{with}"); }
}

fn whole() -> Value {
    json!({
        "workspace": "w", "edit": true, "keep": true, "reorder": true,
        "running": { "used": 3, "slots": 4, "tickets": [ticket("ov-1", json!({ "run": run("Running", json!("Build")), "step": 3, "steps": 8 }))] },
        "next": { "total": 70, "tickets": [ticket("ov-2", json!({})), ticket("ov-3", json!({}))] },
        "initiatives": { "initiatives": [
            { "id": "a", "name": "Calm UI", "outcome": "Quiet.", "next": "ov-1742, the shell", "ask": "", "paused": false, "done": 4, "total": 9 },
            { "id": "b", "name": "The gate", "outcome": "", "next": "more", "ask": "ov-1747's run", "paused": false, "done": 7, "total": 10 },
            { "id": "c", "name": "Over", "outcome": "", "next": "", "ask": "", "paused": false, "done": 3, "total": 3 },
        ] },
        "rulings": { "total": 5, "rulings": [{ "id": "r", "number": 12, "decision": "Lucide", "why": "ISC.", "reversal": "A day.", "at": 9, "keys": [] }] },
    })
}

#[test]
fn the_four_sections_in_order_with_their_counts() {
    let out = plan(&whole());
    let sections = out["changes"]["planSection"]["put"].as_array().unwrap();
    let said: Vec<_> = sections.iter().map(|s| (s["title"].as_str().unwrap(), s["note"].as_str().unwrap())).collect();
    assert_eq!(said, [("Running now", "3 of 4 agent slots"), ("Next, in order", "70"), ("Initiatives", "2"), ("Decided for you", "5")]);
    assert_eq!(sections[3]["keepAll"], true);
    assert_eq!(ids(&out, "planRow"), ["id-ov-1", "id-ov-2", "id-ov-3", "a", "b", "r"]);
    let rows = out["changes"]["planRow"]["put"].as_array().unwrap();
    assert_eq!(rows[0]["progress"], 0.38);
    assert_eq!((rows[3]["sub"].as_str(), rows[3]["meta"].as_str(), rows[3]["edit"].as_str()), (Some("Next: ov-1742, the shell"), Some("4 of 9"), Some("ov-1742, the shell")));
    assert_eq!(rows[4]["sub"], "Waiting on you: ov-1747's run");
    assert_eq!((rows[5]["key"].as_str(), rows[5]["more"].as_str()), (Some("R-12"), Some("To reverse it: A day.")));
}

#[test]
fn a_theme_naming_closed_tickets_says_which_words_are_stale() {
    let row = |next: Value, story: Value, at: usize| {
        let mut request = whole();
        request["initiatives"]["initiatives"][at]["closedNext"] = next;
        request["initiatives"]["initiatives"][at]["closedStory"] = story;
        let out = plan(&request);
        out["changes"]["planRow"]["put"].as_array().unwrap().iter().find(|r| r["id"] == ["a", "b", "c"][at]).cloned()
    };
    let stale = |next, story| row(next, story, 0).unwrap()["stale"].as_str().unwrap().to_string();
    assert_eq!(stale(json!(["ov-5"]), json!([])), "Stale: the Next line names closed ov-5");
    assert_eq!(stale(json!([]), json!(["ov-5", "ov-6"])), "Stale: the story names closed ov-5 and ov-6");
    assert_eq!(stale(json!(["ov-5"]), json!(["ov-5", "ov-6"])), "Stale: the Next line and story name closed ov-5 and ov-6");
    assert_eq!(stale(json!(["ov-1", "ov-2"]), json!(["ov-3", "ov-4"])), "Stale: the Next line and story name closed ov-1, ov-2 and 2 more");
    // The ask and the Next line are said as they are without it, on their own line.
    let asked = row(json!(["ov-5"]), json!([]), 1).unwrap();
    assert_eq!(asked["sub"], "Waiting on you: ov-1747's run");
    assert_eq!(row(json!(["ov-5"]), json!([]), 0).unwrap()["sub"], "Next: ov-1742, the shell");
    // A theme whose tickets are all done is left out, unless its words are stale.
    assert_eq!(row(json!([]), json!([]), 2), None);
    assert_eq!(row(json!([]), json!(["ov-5"]), 2).unwrap()["sub"], "No next step yet");
    assert!(row(json!([]), json!([]), 0).unwrap().get("stale").is_none());
}

#[test]
fn only_the_row_that_changed_gets_another_version() {
    let before = plan(&whole());
    let mut moved = whole();
    moved["next"]["tickets"][1]["after"] = json!(["ov-9"]);
    let after = plan(&moved);
    let rows = |out: &Value| out["changes"]["planRow"]["put"].as_array().unwrap().clone();
    let changed: Vec<_> = rows(&before).iter().zip(rows(&after)).filter(|(a, b)| a["v"] != b["v"]).map(|(a, _)| a["key"].clone()).collect();
    assert_eq!(changed, ["ov-3"]);
    assert_eq!(before["changes"]["planSection"], after["changes"]["planSection"]);
}

#[test]
fn an_empty_board_and_an_old_runner_say_so_and_a_reader_is_offered_nothing() {
    let out = plan(&json!({ "workspace": "w" }));
    assert_eq!(ids(&out, "planSection"), ["w:running", "w:next"]);
    assert!(out["changes"]["planSection"]["put"][0]["empty"].is_string());
    let old = plan(&json!({ "workspace": "w", "old": true }));
    assert_eq!(ids(&old, "planSection"), ["w:old"]);
    let mut reader = whole();
    for may in ["edit", "keep", "reorder"] { reader[may] = json!(false) }
    let out = plan(&reader);
    assert_eq!(out["changes"]["planSection"]["put"][0]["reorder"], false);
    assert_eq!(out["changes"]["planSection"]["put"][3]["keepAll"], false);
    let rows = out["changes"]["planRow"]["put"].as_array().unwrap();
    assert!(rows[3]["edit"].is_null() && rows[5]["keep"] == false);
}

#[test]
fn next_offers_more_while_the_runner_holds_more_than_it_sent() {
    let more = |total: u64, sent: usize| {
        let mut request = whole();
        request["next"] = json!({ "total": total, "tickets": (0..sent).map(|n| ticket(&format!("ov-{n}"), json!({}))).collect::<Vec<_>>() });
        plan(&request)["changes"]["planSection"]["put"][1]["more"] == true
    };
    assert!(more(70, 50));
    assert!(!more(50, 50));
    // A runner never answers more than this, so a button there would do nothing.
    assert!(!more(5_000, NEXT_MAX));
}

#[test]
fn a_time_the_runner_does_not_know_is_left_out() {
    let mut request = whole();
    let row = |request: &Value| plan(request)["changes"]["planRow"]["put"][0].clone();
    assert_eq!(row(&request)["since"], 1_000);
    request["running"]["tickets"][0]["since"] = json!(0);
    assert!(row(&request).get("since").is_none());
}

/// One step up or down is the core's (ov-2074): a ticket that is next stays in its rank of the line, an initiative takes
/// the shown neighbour's place on its side of the paused ones, and a browser that may not is offered neither.
#[test]
fn a_step_up_or_down_stays_in_its_rank_and_a_reader_has_none() {
    let mut request = whole();
    request["themes"] = json!(true);
    request["next"]["tickets"] = json!([
        ticket("ov-1", json!({ "asks": true })), ticket("ov-2", json!({ "status": "in_review" })),
        ticket("ov-3", json!({})), ticket("ov-4", json!({})),
    ]);
    // Over's place (3) is between the two shown, so a step passes it.
    for (i, place) in [(0, 2), (1, 4), (2, 3)] { request["initiatives"]["initiatives"][i]["place"] = json!(place) }
    let steps = |request: &Value| -> Vec<(String, Option<String>, Option<String>)> {
        plan(request)["changes"]["planRow"]["put"].as_array().unwrap().iter()
            .map(|r| (r["id"].as_str().unwrap().to_string(), r["up"].as_str().map(str::to_string), r["down"].as_str().map(str::to_string)))
            .filter(|(id, ..)| id != "id-ov-1" || request["reorder"] == true)
            .collect()
    };
    let said = steps(&request);
    let of = |id: &str| said.iter().find(|r| r.0 == id).map(|r| (r.1.as_deref(), r.2.as_deref())).unwrap();
    assert_eq!(of("id-ov-1"), (None, None), "the only one that asks, and the running one of its key is not next");
    assert_eq!(of("id-ov-3"), (None, Some("id-ov-4")));
    assert_eq!(of("id-ov-4"), (Some("id-ov-3"), None));
    assert_eq!(of("a"), (None, Some("4")));
    assert_eq!(of("b"), (Some("2"), None));
    assert_eq!(of("r"), (None, None));

    request["initiatives"]["initiatives"][1]["paused"] = json!(true);
    assert!(steps(&request).iter().filter(|r| r.0 == "a" || r.0 == "b").all(|r| r.1.is_none() && r.2.is_none()));

    request["reorder"] = json!(false);
    request["themes"] = json!(false);
    assert!(steps(&request).iter().all(|r| r.1.is_none() && r.2.is_none()));
}
