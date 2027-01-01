//! Nothing a person or an agent wrote reaches the relay unsealed (ov-2105).
//!
//! Every kind of notice is sent the way the runner sends it, to a relay that
//! keeps each request's whole body. Each body is held to `keys_of` and `known`,
//! the only keys and values one may have outside `sealed`, so a new field with words in
//! it fails here whatever it is called; and is searched for the words the
//! notices were made from. What was sealed is opened as the owner's browser
//! would, to see that the words did go.

use super::*;
use crate::push::key_notice::{Added, tell_owner};
use crate::push::{MemberKind, notify_member, sealed_about_runner};
use farcooler_store::models::NoteKind;
use serde_json::Value;

const TITLE: &str = "Acquire Initech";
const QUESTION: &str = "Which bidder wins";
const OPTION: &str = "Outbid Globex";
const SAID: &str = "Lumbergh signed off";
const AGENT: &str = "samir";
const BOARD: &str = "Penetrode";
const BRANCH: &str = "red-stapler";
const TOOL: &str = "mcp__payroll__read";
const WORDS: [&str; 8] = [TITLE, QUESTION, OPTION, SAID, AGENT, BOARD, BRANCH, TOOL];

fn is_uuid(v: &Value) -> bool {
    v.as_str().is_some_and(|s| Uuid::parse_str(s).is_ok())
}

fn one_of(v: &Value, of: &[&str]) -> bool {
    v.as_str().is_some_and(|s| of.contains(&s))
}

/// The keys a body may have, by the route it is for.
fn keys_of(body: &Value) -> &'static [&'static str] {
    if body.get("terminals").is_some() {
        &["terminals"]
    } else if body.get("account").is_some() {
        &["account", "kind", "event", "sealed"]
    } else if one_of(&body["kind"], &["device", "session_key"]) {
        &["kind", "event", "sealed"]
    } else {
        &[
            "kind", "status", "failed", "event", "terminal", "install", "needsYou", "reviews", "prReviews", "startedAt", "insertions",
            "deletions", "commits", "trace", "traceAnchor", "ask", "alert", "web", "sealed", "version",
        ]
    }
}

/// Whether `v` is all a body may say under `key`.
fn known(key: &str, v: &Value) -> bool {
    match key {
        "kind" => one_of(v, &["task", "count", "ask", "device", "session_key", "login", "needs_you", "approval"]),
        "status" => one_of(v, &["working", "blocked", "done"]),
        "event" => one_of(v, &["decision", "review", "blocked", "done", "new"]) || v.as_str().is_some_and(|s| s.len() >= 32 && s.bytes().all(|b| b.is_ascii_hexdigit())),
        "web" => one_of(v, &["needs", "finished", "landed", "main_red", "main_green", "resumed"]),
        "alert" => v == &Value::Bool(false),
        "failed" => v.is_boolean(),
        "needsYou" | "reviews" | "prReviews" | "startedAt" | "insertions" | "deletions" | "commits" | "traceAnchor" => v.is_i64(),
        "trace" => v.as_str().is_some_and(|s| farcooler_core::base64::decode(s).is_some_and(|b| b.len() == farcooler_core::trace::ENCODED_LEN)),
        "terminal" | "install" => is_uuid(v),
        "version" => v == farcooler_protocol::BUILD,
        "ask" => {
            let ask = v.as_object().unwrap();
            ask.len() == 2 && ask["until"].is_i64() && ask["id"].as_str().and_then(|id| id.strip_prefix("hook-ask-")).is_some_and(|id| Uuid::parse_str(id).is_ok())
        }
        "sealed" => v.as_array().unwrap().iter().all(|s| {
            let s = s.as_object().unwrap();
            let url_safe = |c: &str| c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
            s.len() == 2 && s["k"].as_str().is_some_and(|k| k.starts_with("SHA256:")) && s["c"].as_str().is_some_and(url_safe)
        }),
        "terminals" => v.as_array().unwrap().iter().all(is_uuid),
        // A member's push alone: whom.
        "account" => v == "user_member",
        _ => false,
    }
}

fn holds_no_words(body: &Value) {
    let text = body.to_string();
    for (key, value) in body.as_object().expect("a body is an object") {
        assert!(keys_of(body).contains(&key.as_str()), "`{key}` has no place in this body: {text}");
        assert!(known(key, value), "`{key}` says {value}, which the relay may not be told: {text}");
    }
    for word in WORDS {
        assert!(!text.contains(word), "{word} reached the relay: {text}");
    }
}

/// The next body that `is` what the test sent. Every one on the way is checked.
async fn heard(relay: &mut UnboundedReceiver<Value>, what: &str, is: impl Fn(&Value) -> bool) -> Value {
    let hear = async {
        loop {
            let body = relay.recv().await.unwrap();
            holds_no_words(&body);
            if is(&body) {
                return body;
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), hear).await.unwrap_or_else(|_| panic!("{what} was never sent"))
}

/// Whatever else was sent, checked too.
async fn and_the_rest(relay: &mut UnboundedReceiver<Value>) {
    while let Ok(Some(body)) = tokio::time::timeout(std::time::Duration::from_millis(300), relay.recv()).await {
        holds_no_words(&body);
    }
}

/// What the owner's browser reads in `body`, whole.
fn opened(body: &Value) -> String {
    opened_by(7, body)
}

/// What the browser of the secret `n` reads in `body`, whole.
fn opened_by(n: u8, body: &Value) -> String {
    let (mine, _) = notice_seal::tests::browser(n);
    let sealed = body["sealed"][0]["c"].as_str().unwrap_or_else(|| panic!("nothing sealed: {body}"));
    String::from_utf8(notice_seal::tests::open(&mine, sealed).expect("this browser's")).unwrap()
}

/// A runner whose names are all words to look for, its owner's browser, and a
/// relay that takes everything. The first pane is the board's orchestrator.
async fn a_wordy_runner() -> (crate::test_support::ScratchDir, Arc<Service>, Arc<Watcher>, Uuid, [Uuid; 2], UnboundedReceiver<Value>) {
    let (dir, svc, watcher, main, _) = a_runner().await;
    notice_seal::tests::a_browser_with_a_notice_key(&svc, 7);
    watcher.with_timing(|t| t.count_notice_every = std::time::Duration::from_millis(1));
    let repo = svc.store.get_workspace(main).unwrap().repository_id;
    let board = svc.store.create_workspace(repo, BOARD, "pnt").unwrap().id;
    let checkout = svc.store.list_worktrees_for_repository(repo).unwrap().into_iter().find(|w| w.is_main_checkout).unwrap().id;
    let panes = [(); 2].map(|_| svc.store.create_terminal_for_test(checkout, board));
    svc.store.set_terminal_role(panes[0], TerminalRole::Orchestrator).unwrap();
    let relay = a_relay(&svc, vec![Some("200 OK")]).await;
    (dir, svc, watcher, board, panes, relay)
}

fn quoted() -> Quoted<'static> {
    Quoted { worktree: BRANCH, question: Some(QUESTION), said: Some(SAID) }
}

#[tokio::test]
async fn an_agents_notices_say_what_happened_only_sealed() {
    let (_dir, svc, watcher, _, [orchestrator, agent], mut relay) = a_wordy_runner().await;
    let status = |status: &'static str, failed: bool| move |b: &Value| b["status"] == status && b["failed"] == failed;

    watcher.announce_transition(agent, AgentActivity::Working, AGENT, quoted(), false, Some(now_millis()));
    heard(&mut relay, "a working card", status("working", false)).await;

    let blocked = crate::needs_you::Observation { activity: AgentActivity::Blocked, state_since: now_millis(), command: AGENT.into(), ..Default::default() };
    watcher.observe_for_tests(agent, blocked).await;
    let asks = svc.hooks().asks().clone();
    let (id, _held) = asks.hold_for(agent, Some(TOOL), std::time::Duration::from_secs(60));
    let offered = farcooler_agent_core::event::AgentEvent::Permission {
        id: id.clone(),
        tool_call: QUESTION.into(),
        options: vec![farcooler_agent_core::event::PermissionOption { id: "allow".into(), name: OPTION.into(), kind: "allow_once".into() }],
    };
    assert!(asks.offer(agent, &id, offered));
    watcher.announce_transition(agent, AgentActivity::Blocked, AGENT, quoted(), false, None);
    let body = heard(&mut relay, "a blocked agent", status("blocked", false)).await;
    assert_eq!(body["ask"]["id"], id.as_str(), "{body}");
    assert!(opened(&body).contains(&format!("{AGENT} is waiting for you")), "{}", opened(&body));

    // The ask ends with the pane still blocked, which is a notice of its own.
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        while !watcher.asks_told.lock().unwrap().contains_key(&agent) { tokio::time::sleep(std::time::Duration::from_millis(2)).await }
    })
    .await
    .expect("the ask is followed");
    asks.withdraw(agent, &id);
    watcher.sync_asks(Some(agent), true).await;
    heard(&mut relay, "an ask that ended", |b| b["kind"] == "ask").await;

    watcher.announce_transition(agent, AgentActivity::Done, AGENT, quoted(), true, None);
    heard(&mut relay, "a failed turn", status("done", true)).await;

    watcher.announce_transition(orchestrator, AgentActivity::Done, AGENT, quoted(), false, None);
    let body = heard(&mut relay, "an orchestrator's finish", |b| b["web"] == "finished").await;
    let said = opened(&body);
    assert!(said.contains(&format!("{AGENT} is waiting for you")) && said.contains(SAID), "{said}");
    and_the_rest(&mut relay).await;
}

#[tokio::test]
async fn a_tasks_notices_and_the_count_say_which_only_sealed() {
    let (_dir, svc, watcher, board, _, mut relay) = a_wordy_runner().await;
    let task = svc.store.create_task(board, TITLE, Actor::User).unwrap();
    svc.store.add_note(task.id, NoteKind::Question, Actor::Manager, QUESTION, serde_json::json!({ "options": [OPTION] })).unwrap();
    let decide = farcooler_protocol::v1::TaskSetStatus {
        task_id: crate::wire::id_bytes(task.id),
        status: farcooler_protocol::v1::TaskStatus::NeedsDecision as i32,
        actor: "manager".into(),
    };
    crate::task_ops::set_status(&svc, &watcher, &decide).unwrap();
    let body = heard(&mut relay, "a decision", |b| b["event"] == "decision").await;
    assert_eq!((&body["kind"], &body["needsYou"]), (&"task".into(), &1.into()), "{body}");
    let said = opened(&body);
    assert!(said.contains(QUESTION) && said.contains(&format!("{} needs your decision", task.key)), "{said}");
    assert!(said.contains(r#""count":1"#), "the count sealed is the count sent: {said}");

    watcher.announce_pr_review(2).await;
    heard(&mut relay, "a pull request's review", |b| b["event"] == "review").await;

    engine_asks(&svc, board, TITLE);
    watcher.announce_needs_you();
    let body = heard(&mut relay, "the count", |b| b["kind"] == "count" && b["web"] == "needs").await;
    let said = opened(&body);
    assert!(said.contains(TITLE) && said.contains(&format!(r#""count":{}"#, body["needsYou"])), "{said}: {body}");
    and_the_rest(&mut relay).await;
}

#[tokio::test]
async fn news_says_what_landed_broke_or_resumed_only_sealed() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_verdict};
    use farcooler_workflow::LandingCi;
    let (_dir, svc, watcher, board, panes, mut relay) = a_wordy_runner().await;
    unseat(&svc, panes[0]);
    watcher.with_timing(|t| t.resumed_after = std::time::Duration::from_millis(1));
    let web = |web: &'static str| move |b: &Value| b["web"] == web;

    watcher.web_landed(&[done(&svc, board, TITLE, Actor::Runner, Some(Stage::Landed))]);
    let body = heard(&mut relay, "a landing", web("landed")).await;
    assert!(opened(&body).contains(TITLE), "{}", opened(&body));

    watcher.web_main();
    let tasks = seed_landing_groups(&svc.store, board, 1);
    let verdict = |ci| {
        seed_landing_verdict(&svc.store, board, "group-000", &"0".repeat(40), ci);
        watcher.tell_landings_changed(board);
    };
    verdict(LandingCi::Red { observed_ms: now_millis(), origin: None, inherited: vec![] });
    let body = heard(&mut relay, "main red", web("main_red")).await;
    assert!(opened(&body).contains(&tasks[0].key), "{}", opened(&body));
    verdict(LandingCi::Green { observed_ms: now_millis() });
    heard(&mut relay, "main green", web("main_green")).await;

    let mut runs = Limited::new(Uuid::now_v7().to_string());
    let effect = runs.start(&svc, "ov-1");
    runs.stop(&svc, effect);
    let (again, _) = runs.resume(&svc, "ov-1");
    watcher.web_resumed(&[again]);
    let body = heard(&mut relay, "work that resumed", web("resumed")).await;
    assert!(opened(&body).contains("Started again: ov-1"), "{}", opened(&body));
    and_the_rest(&mut relay).await;
}

#[tokio::test]
async fn a_new_keys_and_a_members_notices_name_the_runner_only_sealed() {
    let (_dir, svc, watcher, board, panes, mut relay) = a_wordy_runner().await;
    let directory = farcooler_store::people::Directory { account: "user_member", email: "bob@example.com" };
    svc.store.set_member_in("bob", "Bob Okafor", &["bob-web".into()], directory).unwrap();
    notice_seal::tests::browsers_with_notice_keys(&svc, &[("owner-web", 7), ("bob-web", 9)]);
    let named = |kind: &'static str| notice_seal::Summary::about_runner(kind).unwrap().lines[0].line.clone();

    // `push::key_notice` is handed no label, so neither the relay nor what is sealed has it.
    for (added, wire, kind) in [(Added::Device, "device", "device_added"), (Added::SessionKey, "session_key", "session_key_added")] {
        tell_owner(&svc, added, "sealed-only-2105");
        let body = heard(&mut relay, "a new key", |b| b["kind"] == wire).await;
        assert_eq!(body["sealed"].as_array().unwrap().len(), 1, "the owner's browser alone: {body}");
        let said = opened(&body);
        assert!(said.contains(&named(kind)) && said.contains(&format!(r#""kind":"{kind}""#)) && !said.contains("sealed-only-2105"), "{said}");
        assert!(said.contains(&notice_seal::key_id("sealed-only-2105")), "which key, by its hash (ov-2206): {said}");
    }

    let pairing = Pairing::load_in(svc.root_dir()).unwrap();
    let event = crate::push::needs_you_event_id("bob", QUESTION, 7);
    for kind in [MemberKind::Login, MemberKind::Approval] {
        let sealed = sealed_about_runner(&svc, "bob", kind);
        notify_member(&reqwest::Client::new(), &pairing, "user_member", kind, &event, &sealed).await;
        let body = heard(&mut relay, "a member's notice", |b| b["account"] == "user_member").await;
        assert_eq!(body["sealed"].as_array().unwrap().len(), 1, "Bob's browser alone: {body}");
        assert!(opened_by(9, &body).contains(&named(kind.word())), "{body}");
    }

    // Bob's own decision is sealed to him, without the owner's beside it.
    let decide = |title: &str, on: &str| {
        let task = svc.store.create_task(board, title, Actor::User).unwrap();
        svc.store.set_rep_desk(board, on, task.id).unwrap();
        let to = farcooler_protocol::v1::TaskSetStatus {
            task_id: crate::wire::id_bytes(task.id),
            status: farcooler_protocol::v1::TaskStatus::NeedsDecision as i32,
            actor: "manager".into(),
        };
        crate::task_ops::set_status(&svc, &watcher, &to).unwrap();
        task
    };
    let owners = svc.store.create_task(board, OPTION, Actor::User).unwrap();
    svc.store.set_task_status(owners.id, farcooler_store::models::TaskStatus::NeedsDecision, Actor::Manager).unwrap();
    let bobs = decide(TITLE, "bob");
    let body = heard(&mut relay, "Bob's decision", |b| b["kind"] == "needs_you").await;
    let said = opened_by(9, &body);
    assert!(said.contains(TITLE) && said.contains(&bobs.key) && said.contains(r#""count":1"#), "{said}");
    assert!(!said.contains(OPTION), "the owner's item is not Bob's to read: {said}");
    let (owner, _) = notice_seal::tests::browser(7);
    assert_eq!(notice_seal::tests::open(&owner, body["sealed"][0]["c"].as_str().unwrap()), None);

    crate::push::retire(&reqwest::Client::new(), &pairing, &panes.map(|p| p.to_string())).await;
    heard(&mut relay, "a pane that ended", |b| b.get("terminals").is_some()).await;
    and_the_rest(&mut relay).await;
}
