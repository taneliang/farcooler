//! What wakes the owner's browsers (ov-1904): an orchestrator's finished turn,
//! each needs-you item once, and a push the relay missed the first time.

use std::sync::Arc;

use farcooler_protocol::v1::AgentActivity;
use farcooler_store::models::{Actor, NoteKind, TaskStatus, TerminalRole};
use farcooler_store::plan::{NewTheme, ThemeUpdate};
use farcooler_store::ticket_lines::{LineUpdate, Stage};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc::UnboundedReceiver;
use uuid::Uuid;

use super::super::{Quoted, Tapped, now_millis};
use super::*;
use crate::service::Service;

/// A Main workspace with its orchestrator, on a daemon that started an hour
/// ago, so whatever a test makes is new.
async fn a_runner() -> (crate::test_support::ScratchDir, Arc<Service>, Arc<Watcher>, Uuid, Uuid) {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let main = svc.store.ensure_main_workspace(repo).unwrap();
    let rows = svc.store.list_worktrees_for_repository(repo).unwrap();
    let checkout = rows.iter().find(|w| w.is_main_checkout).unwrap();
    let pane = svc.store.create_terminal_for_test(checkout.id, main.id);
    svc.store.set_terminal_role(pane, TerminalRole::Orchestrator).unwrap();
    let watcher = Watcher::new(svc.clone());
    watcher.web_wakes.started_at(now_millis() - 60 * 60 * 1000);
    (dir, svc, watcher, main.id, pane)
}

/// The fixture's pane is no orchestrator: it was never confirmed, which reads as one starting, not one ended.
fn unseat(svc: &Service, pane: Uuid) {
    svc.store.set_terminal_role(pane, TerminalRole::Agent).unwrap();
}

fn finished() -> Quoted<'static> {
    Quoted { worktree: "main", question: None, said: Some("Both landed.") }
}

/// A card in Needs Decision as the engine leaves one: no notice window, only
/// the list moving.
fn engine_asks(svc: &Service, workspace: Uuid, title: &str) -> Uuid {
    let task = svc.store.create_task(workspace, title, Actor::Runner).unwrap();
    svc.store.set_task_status(task.id, TaskStatus::NeedsDecision, Actor::Runner).unwrap();
    task.id
}

async fn next(taps: &mut UnboundedReceiver<Tapped>) -> Option<Tapped> {
    tokio::time::timeout(std::time::Duration::from_secs(30), taps.recv()).await.ok().flatten()
}

async fn news(watcher: &Watcher) -> News {
    watcher.web_news(&watcher.needs_you_read().await.unwrap())
}

const WAKE: News = News { wake: true, later: false };
const LATER: News = News { wake: false, later: true };
const NONE: News = News { wake: false, later: false };

#[tokio::test]
async fn an_orchestrators_finished_turn_wakes_browsers_and_a_failed_one_does_not_say_finished() {
    let (_dir, svc, watcher, workspace, pane) = a_runner().await;
    let mut taps = watcher.tap_notices();
    watcher.announce_transition(pane, AgentActivity::Done, "claude", finished(), false, None);
    let sent = next(&mut taps).await.expect("the finish is sent");
    assert_eq!((sent.title.as_str(), sent.web), ("Main Orchestrator finished", Some("finished")));

    watcher.announce_transition(pane, AgentActivity::Done, "claude", finished(), true, None);
    assert_eq!(next(&mut taps).await.expect("the failure is sent").web, None, "a failed turn is an item");

    // Another agent finishing is not the orchestrator's news.
    let checkout = svc.store.get_terminal(pane).unwrap().worktree_id;
    let agent = svc.store.create_terminal_for_test(checkout, workspace);
    watcher.announce_transition(agent, AgentActivity::Done, "claude", finished(), false, None);
    assert_eq!(next(&mut taps).await.expect("the agent's finish is sent").web, None);
}

/// The sealed count goes on the phone's icon (ov-2210), so it is what the
/// app's Needs you shows: a theme's ask is in the runner's count and not there.
#[tokio::test]
async fn the_sealed_count_leaves_out_what_needs_you_does_not_list() {
    let (_dir, svc, watcher, workspace, _) = a_runner().await;
    engine_asks(&svc, workspace, "The landing failed");
    let new = NewTheme { name: "Visual language".into(), outcome: "One look".into() };
    let asking = svc.store.create_theme(workspace, &new, &[], Actor::Manager).unwrap();
    let ask = ThemeUpdate { owner_ask: Some("Pick the accent".into()), ..ThemeUpdate::default() };
    svc.store.update_theme(asking.id, &ask, Actor::Manager).unwrap();
    let read = watcher.needs_you_read().await.unwrap();
    assert_eq!((read.count, watcher.needs_summary(&read).count), (2, 1));
}

/// The gap itself: the engine moves a card and only the count says so. Two
/// items are two wakes though the first was answered, and a change that adds
/// none is no wake.
#[tokio::test]
async fn each_item_only_the_count_tells_of_wakes_browsers_once() {
    let (_dir, svc, watcher, workspace, _) = a_runner().await;
    let mut taps = watcher.tap_notices();
    tokio::time::pause();
    let first = engine_asks(&svc, workspace, "The landing failed");
    watcher.announce_needs_you();
    let sent = next(&mut taps).await.expect("a count notice");
    assert_eq!((sent.kind, sent.needs_you, sent.web), (Some("count"), Some(1), Some("needs")));

    // One goes, one comes: the same count, and still news.
    svc.store.set_task_status(first, TaskStatus::Done, Actor::Runner).unwrap();
    let second = engine_asks(&svc, workspace, "Another one");
    watcher.announce_needs_you();
    let sent = next(&mut taps).await.expect("the second item is news though the count is the same");
    assert_eq!((sent.needs_you, sent.web), (Some(1), Some("needs")));

    svc.store.set_task_status(second, TaskStatus::Done, Actor::Runner).unwrap();
    watcher.announce_needs_you();
    assert_eq!(next(&mut taps).await.expect("the count moved").web, None, "an item leaving wakes nobody");
}

#[tokio::test]
async fn what_is_not_news_wakes_nobody() {
    let (_dir, svc, watcher, workspace, pane) = a_runner().await;
    // Older than the daemon.
    watcher.web_wakes.started_at(now_millis() + 60_000);
    engine_asks(&svc, workspace, "Asked before the restart");
    assert_eq!(news(&watcher).await, NONE);
    watcher.web_wakes.started_at(now_millis() - 60 * 60 * 1000);
    assert_eq!(news(&watcher).await, NONE, "and stays old");

    // The owner's own move.
    let own = svc.store.create_task(workspace, "Mine", Actor::User).unwrap();
    let own = svc.store.set_task_status(own.id, TaskStatus::InReview, Actor::User).unwrap();
    watcher.task_event(&own, super::super::task_notice::TaskEvent::Moved { to: TaskStatus::InReview }, Actor::User);
    assert_eq!(news(&watcher).await, NONE);

    // A pane the owner is looking at, and still once they look away.
    let blocked = crate::needs_you::Observation {
        activity: AgentActivity::Blocked,
        state_since: now_millis(),
        command: "claude".into(),
        ..Default::default()
    };
    watcher.observe_for_tests(pane, blocked).await;
    watcher.report_watching("browser", None, vec![pane]);
    assert_eq!(news(&watcher).await, NONE);
    watcher.report_watching("browser", None, Vec::new());
    assert_eq!(news(&watcher).await, NONE);

    // A card whose own notice is about to say it.
    let asked = engine_asks(&svc, workspace, "The manager asks");
    watcher.task_notices.lock().unwrap().insert(asked, super::super::task_notice::Pending::new(tokio::time::Instant::now()));
    assert_eq!(news(&watcher).await, LATER);
    watcher.task_notices.lock().unwrap().clear();
    assert_eq!(news(&watcher).await, WAKE, "its window closed without telling anyone");
}

/// An item that flickers in and out wakes once, not every five seconds; one
/// that is back after the wait is news.
#[tokio::test]
async fn an_item_that_comes_straight_back_waits() {
    let (_dir, svc, watcher, workspace, _) = a_runner().await;
    let task = engine_asks(&svc, workspace, "Flickers");
    let read = watcher.needs_you_read().await.unwrap();
    assert_eq!(watcher.web_news(&read), WAKE);
    let telling = watcher.web_telling(&read);
    assert_eq!(news(&watcher).await, NONE, "not again while it is being sent");
    watcher.web_untold(&telling);
    assert_eq!(news(&watcher).await, WAKE, "it never landed");
    watcher.web_telling(&read);
    assert_eq!(news(&watcher).await, NONE);

    svc.store.set_task_status(task, TaskStatus::InProgress, Actor::Runner).unwrap();
    assert_eq!(news(&watcher).await, NONE);
    svc.store.set_task_status(task, TaskStatus::NeedsDecision, Actor::Runner).unwrap();
    assert_eq!(news(&watcher).await, LATER);
    for entry in watcher.web_wakes.told.lock().unwrap().items.values_mut() {
        entry.at_ms -= AGAIN_AFTER_MS;
    }
    assert_eq!(news(&watcher).await, WAKE);
}

/// A card moved to Done the way the engine does it, landed or only closed.
fn done(svc: &Service, workspace: Uuid, title: &str, by: Actor, stage: Option<Stage>) -> farcooler_store::BoardMove {
    let task = svc.store.create_task(workspace, title, Actor::Runner).unwrap();
    if let Some(stage) = stage {
        svc.store.ensure_on_line(task.id, Actor::Runner).unwrap();
        for stage in [Stage::Building, Stage::Reviewing, stage] {
            svc.store.update_line(task.id, &LineUpdate { stage: Some(stage), ..Default::default() }, Actor::Runner).unwrap();
        }
    }
    svc.store.set_task_status(task.id, TaskStatus::Done, by).unwrap();
    farcooler_store::BoardMove { task: task.id, from: Some(TaskStatus::InReview), to: TaskStatus::Done, asked: false }
}

/// What landed in one window is one wake that names each (ov-1926), and what
/// closed without landing, or by the owner's own hand, is none.
#[tokio::test]
async fn what_landed_wakes_browsers_once_and_by_name() {
    let (_dir, svc, watcher, workspace, _) = a_runner().await;
    let mut taps = watcher.tap_notices();
    tokio::time::pause();
    let landed = |title| done(&svc, workspace, title, Actor::Runner, Some(Stage::Landed));
    let key = |m: &farcooler_store::BoardMove| svc.store.get_task(m.task).unwrap().key;
    let (first, second) = (landed("iPhone passkey fix"), landed("7-day session keys"));
    watcher.web_landed(&[first, done(&svc, workspace, "Closed", Actor::Runner, None), done(&svc, workspace, "By hand", Actor::User, Some(Stage::Landed))]);
    watcher.web_landed(&[second]);
    let sent = next(&mut taps).await.expect("the landings are sent");
    assert_eq!((sent.kind, sent.web, sent.needs_you), (Some("count"), Some("landed"), None));
    assert_eq!(sent.subtitle, format!("{} / iPhone passkey fix\n{} / 7-day session keys", key(&first), key(&second)));
    assert!(next(&mut taps).await.is_none(), "one wake for both");
}

/// Main red is told once, with the commit and tickets it went red at; what
/// inherits it is not news, and green ends it.
#[tokio::test]
async fn main_turning_red_wakes_browsers_once_until_it_is_green() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_verdict};
    use farcooler_workflow::LandingCi;
    let (_dir, svc, watcher, workspace, pane) = a_runner().await;
    unseat(&svc, pane);
    let tasks = seed_landing_groups(&svc.store, workspace, 3);
    let mut taps = watcher.tap_notices();
    let red = |observed_ms| LandingCi::Red { observed_ms, origin: None, inherited: vec![] };
    let verdict = |group: usize, ci| {
        seed_landing_verdict(&svc.store, workspace, &format!("group-{group:03}"), &format!("{group}").repeat(40), ci);
        watcher.tell_landings_changed(workspace);
    };
    // Red since before this daemon started: old, though its end is still told.
    verdict(0, red(now_millis() - 2 * 60 * 60 * 1000));
    verdict(0, LandingCi::Green { observed_ms: now_millis() });
    let sent = next(&mut taps).await.expect("main is green again");
    assert_eq!((sent.web, sent.subtitle.as_str()), (Some("main_green"), ""));

    verdict(1, red(now_millis()));
    let sent = next(&mut taps).await.expect("main went red");
    assert_eq!((sent.kind, sent.web), (Some("count"), Some("main_red")));
    assert_eq!(sent.subtitle, format!("Main is red / CI failed at 1111111, after {} landed.", tasks[1].key));

    verdict(2, red(now_millis()));
    verdict(2, LandingCi::Green { observed_ms: now_millis() });
    assert_eq!(next(&mut taps).await.expect("green").web, Some("main_green"), "the landing that inherited it was not news");
}

/// Neither is sent where no browser could read it: the relay has no words for
/// them.
#[tokio::test]
async fn a_landing_is_not_sent_with_no_browser_to_read_it() {
    let (_dir, svc, watcher, workspace, _) = a_runner().await;
    watcher.with_timing(|t| t.count_notice_every = std::time::Duration::from_millis(1));
    let mut taps = watcher.tap_notices();
    let mut relay = a_relay(&svc, vec![Some("200 OK")]).await;
    watcher.web_landed(&[done(&svc, workspace, "Quiet", Actor::Runner, Some(Stage::Landed))]);
    assert_eq!(next(&mut taps).await.unwrap().web, Some("landed"));
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    while let Ok(body) = relay.try_recv() {
        assert_ne!(body["web"], "landed", "{body}");
    }
}

/// What the browser holding secret `7` reads in `body`, as (what it is about, each line).
fn read(body: &serde_json::Value) -> (String, Vec<String>) {
    let (mine, _) = notice_seal::tests::browser(7);
    let plain = notice_seal::tests::open(&mine, body["sealed"][0]["c"].as_str().expect("sealed")).expect("this browser's");
    let said: serde_json::Value = serde_json::from_slice(&plain).unwrap();
    let lines = said["lines"].as_array().unwrap().iter().map(|l| format!("{} / {}", l["line"].as_str().unwrap(), l["about"].as_str().unwrap())).collect();
    (body["web"].as_str().unwrap().to_string(), lines)
}

/// The next of `relay`'s bodies that is a landing's or main's.
async fn next_news(relay: &mut UnboundedReceiver<serde_json::Value>) -> serde_json::Value {
    let heard = async {
        loop {
            let body = relay.recv().await.unwrap();
            if matches!(body["web"].as_str(), Some("landed" | "main_red" | "main_green")) {
                return body;
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), heard).await.expect("the relay is sent news")
}

/// Wait until no sender is at it, which is after the relay has the body.
async fn settled(watcher: &Watcher) {
    let busy = || watcher.web_wakes.untold.busy();
    tokio::time::timeout(std::time::Duration::from_secs(30), async { while busy() { tokio::time::sleep(std::time::Duration::from_millis(2)).await } }).await.expect("the sender ends");
}

/// A runner with a browser that can read it, quick to try and to give up.
async fn an_outage() -> (crate::test_support::ScratchDir, Arc<Service>, Arc<Watcher>, Uuid) {
    let (dir, svc, watcher, workspace, pane) = a_runner().await;
    unseat(&svc, pane);
    notice_seal::tests::a_browser_with_a_notice_key(&svc, 7);
    watcher.with_timing(|t| {
        t.push_retry = std::time::Duration::from_millis(1);
        t.count_notice_every = std::time::Duration::from_millis(1);
    });
    (dir, svc, watcher, workspace)
}

/// The relay was away for every try of a landing: it is told once the relay
/// is back, with what landed meanwhile, and then never again.
#[tokio::test]
async fn a_landing_the_relay_missed_is_told_when_it_is_back() {
    let (_dir, svc, watcher, workspace) = an_outage().await;
    let mut relay = a_relay(&svc, vec![None, None, None, None, Some("200 OK")]).await;
    let first = done(&svc, workspace, "iPhone passkey fix", Actor::Runner, Some(Stage::Landed));
    watcher.web_landed(&[first]);
    let line = format!("{} / iPhone passkey fix", svc.store.get_task(first.task).unwrap().key);
    for _ in 0..4 {
        assert_eq!(read(&next_news(&mut relay).await), ("landed".into(), vec![line.clone()]));
    }
    settled(&watcher).await;
    assert!(watcher.beat().await, "the relay is back");
    assert_eq!(read(&next_news(&mut relay).await), ("landed".into(), vec![line.clone()]), "told after all");
    settled(&watcher).await;

    let second = done(&svc, workspace, "7-day session keys", Actor::Runner, Some(Stage::Landed));
    watcher.web_landed(&[second]);
    let line = format!("{} / 7-day session keys", svc.store.get_task(second.task).unwrap().key);
    assert_eq!(read(&next_news(&mut relay).await), ("landed".into(), vec![line]), "the first is not told twice");
}

/// The same for main: red is owed until the relay takes it, or until it is
/// green; and a green the relay missed is owed too, or a phone that was off
/// would still hear of the red.
#[tokio::test]
async fn main_red_and_green_the_relay_missed_are_told_when_it_is_back() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_verdict};
    use farcooler_workflow::LandingCi;
    let (_dir, svc, watcher, workspace) = an_outage().await;
    seed_landing_groups(&svc.store, workspace, 2);
    let gone = [None; 4];
    let answers = [&gone[..], &[Some("200 OK")], &gone[..], &[Some("200 OK")]].concat();
    let mut relay = a_relay(&svc, answers).await;
    let verdict = |group: usize, ci| {
        seed_landing_verdict(&svc.store, workspace, &format!("group-{group:03}"), &format!("{group}").repeat(40), ci);
        watcher.tell_landings_changed(workspace);
    };
    watcher.web_main();
    verdict(1, LandingCi::Red { observed_ms: now_millis(), origin: None, inherited: vec![] });
    for _ in 0..4 {
        assert_eq!(read(&next_news(&mut relay).await).0, "main_red");
    }
    settled(&watcher).await;
    // `beat`, without the count notice it also owes, which would take an answer.
    watcher.web_news_again();
    let (web, lines) = read(&next_news(&mut relay).await);
    assert_eq!((web.as_str(), lines.len()), ("main_red", 1));
    assert!(lines[0].starts_with("Main is red / CI failed at 1111111"), "{lines:?}");
    settled(&watcher).await;
    watcher.tell_landings_changed(workspace);
    settled(&watcher).await;
    assert!(relay.try_recv().is_err(), "red is told once");

    verdict(1, LandingCi::Green { observed_ms: now_millis() });
    for _ in 0..4 {
        assert_eq!(next_news(&mut relay).await["web"], "main_green");
    }
    settled(&watcher).await;
    watcher.web_news_again();
    assert_eq!(next_news(&mut relay).await["web"], "main_green");
    settled(&watcher).await;
    watcher.web_news_again();
    settled(&watcher).await;
    assert!(relay.try_recv().is_err(), "green is told once");
}

/// Main went green while its red was still being tried: the red is not sent
/// after the green, which is all the relay hears.
#[tokio::test]
async fn a_red_that_is_over_is_never_sent_after_its_green() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_verdict};
    use farcooler_workflow::LandingCi;
    let (_dir, svc, watcher, workspace) = an_outage().await;
    watcher.with_timing(|t| t.push_retry = std::time::Duration::from_millis(300));
    seed_landing_groups(&svc.store, workspace, 1);
    let mut relay = a_relay(&svc, vec![None, Some("200 OK")]).await;
    let verdict = |ci| {
        seed_landing_verdict(&svc.store, workspace, "group-000", &"0".repeat(40), ci);
        watcher.tell_landings_changed(workspace);
    };
    watcher.web_main();
    verdict(LandingCi::Red { observed_ms: now_millis(), origin: None, inherited: vec![] });
    assert_eq!(next_news(&mut relay).await["web"], "main_red");
    verdict(LandingCi::Green { observed_ms: now_millis() });
    assert_eq!(next_news(&mut relay).await["web"], "main_green");
    settled(&watcher).await;
    assert!(relay.try_recv().is_err());
}

/// A relay that answers each `/v1/notify` with the next of `answers`, the last
/// for good; `None` closes the connection without one.
async fn a_relay(svc: &Service, answers: Vec<Option<&'static str>>) -> UnboundedReceiver<serde_json::Value> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    Pairing { relay: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() }.save_in(svc.root_dir()).unwrap();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut answers = answers.into_iter().peekable();
        while let Ok((mut socket, _)) = listener.accept().await {
            let (mut seen, mut buf) = (Vec::new(), [0u8; 8192]);
            let body = loop {
                let Ok(n) = socket.read(&mut buf).await else { break None };
                if n == 0 {
                    break None;
                }
                seen.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&seen);
                let Some(end) = text.find("\r\n\r\n") else { continue };
                if let Ok(body) = serde_json::from_slice::<serde_json::Value>(&seen[end + 4..]) {
                    break Some(body);
                }
            };
            let Some(body) = body else { continue };
            let answer = if answers.len() > 1 { answers.next().unwrap() } else { *answers.peek().unwrap() };
            if let Some(status) = answer {
                let reply = format!("HTTP/1.1 {status}\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}");
                let _ = socket.write_all(reply.as_bytes()).await;
            }
            let _ = tx.send(body);
        }
    });
    rx
}

/// What happened at 16:03Z on Dec 17: one send got no answer, and nobody was
/// told. Now it is sent again until the relay takes it.
#[tokio::test]
async fn a_push_the_relay_never_answered_is_sent_again() {
    let (_dir, svc, watcher, _, pane) = a_runner().await;
    watcher.with_timing(|t| t.push_retry = std::time::Duration::from_millis(5));
    let mut relay = a_relay(&svc, vec![None, Some("503 Service Unavailable"), Some("200 OK")]).await;
    watcher.announce_transition(pane, AgentActivity::Done, "claude", finished(), false, None);
    for attempt in 1..=3 {
        let body = tokio::time::timeout(std::time::Duration::from_secs(30), relay.recv()).await.unwrap().unwrap();
        assert_eq!((&body["status"], &body["web"]), (&"done".into(), &"finished".into()), "attempt {attempt}");
    }
}

/// A tap opens the orchestrator whose turn ended, so the notice says whose workspace it is in (ov-2113).
#[tokio::test]
async fn a_finished_turn_names_its_workspace_and_its_pane() {
    let (_dir, svc, watcher, workspace, pane) = a_runner().await;
    notice_seal::tests::a_browser_with_a_notice_key(&svc, 7);
    let mut relay = a_relay(&svc, vec![Some("200 OK")]).await;
    watcher.announce_transition(pane, AgentActivity::Done, "claude", finished(), false, None);
    let body = tokio::time::timeout(std::time::Duration::from_secs(30), relay.recv()).await.unwrap().unwrap();
    let (mine, _) = notice_seal::tests::browser(7);
    let plain = notice_seal::tests::open(&mine, body["sealed"][0]["c"].as_str().expect("sealed")).expect("this browser's");
    let said: serde_json::Value = serde_json::from_slice(&plain).unwrap();
    let line = &said["lines"][0];
    assert_eq!((&line["workspace"], &line["terminal"]), (&workspace.to_string().into(), &pane.to_string().into()));
}

/// A refusal isn't sent again, and a push given up is owed: the next beat that
/// lands sends the item it never told.
#[tokio::test]
async fn a_push_given_up_is_made_good_when_the_relay_is_back() {
    let (_dir, svc, watcher, workspace, _) = a_runner().await;
    watcher.with_timing(|t| {
        t.push_retry = std::time::Duration::from_millis(1);
        t.count_notice_every = std::time::Duration::from_millis(50);
    });
    let count = || Outgoing { kind: Some("count"), needs_you: Some(1), web: Some("needs"), ..Outgoing::default() };
    let mut relay = a_relay(&svc, vec![Some("401 Unauthorized"), None, None, None, None, Some("200 OK")]).await;
    let pairing = || Pairing::load_in(svc.root_dir());
    assert!(!watcher.deliver_push(pairing(), count()).await);
    relay.recv().await.unwrap();
    assert!(relay.try_recv().is_err(), "a refusal is not asked again");
    assert!(!watcher.web_wakes.lost.load(Ordering::SeqCst));

    engine_asks(&svc, workspace, "The landing failed");
    assert!(!watcher.deliver_push(pairing(), count()).await);
    for _ in 0..4 {
        relay.recv().await.unwrap();
    }
    assert!(watcher.beat().await, "the relay is back");
    let heard = async {
        loop {
            let body = relay.recv().await.unwrap();
            if body["kind"] == "count" {
                return body;
            }
        }
    };
    let body = tokio::time::timeout(std::time::Duration::from_secs(30), heard).await.expect("the item is sent after all");
    assert_eq!((&body["needsYou"], &body["web"]), (&1.into(), &"needs".into()), "{body}");
}

/// The daemon's half of `services/relay/test/e2e/push-walk.mjs`, which runs
/// this against the real relay code on this machine and reads what a browser
/// would show. Never a deployed relay: only a loopback one is taken.
#[tokio::test]
#[ignore = "needs the relay push-walk.mjs starts"]
async fn push_walk() {
    let (relay, token) = (std::env::var("PUSH_WALK_RELAY").unwrap(), std::env::var("PUSH_WALK_TOKEN").unwrap());
    assert!(relay.starts_with("http://127.0.0.1:"), "a test pushes to nobody's real devices: {relay}");
    let _ = tracing_subscriber::fmt().with_env_filter("farcooler_daemon::push=info").with_ansi(false).try_init();
    let (_dir, svc, watcher, workspace, pane) = a_runner().await;
    Pairing { relay, token }.save_in(svc.root_dir()).unwrap();
    let landed = async |what: &str| {
        // The line the walk waits for before it reads the browser.
        println!("SENT {what}");
        // Off this thread, which the push itself runs on.
        tokio::task::spawn_blocking(|| std::io::stdin().read_line(&mut String::new()).unwrap()).await.unwrap();
    };
    watcher.announce_transition(pane, AgentActivity::Done, "claude", finished(), false, None);
    landed("finished").await;
    engine_asks(&svc, workspace, "The landing failed");
    watcher.announce_needs_you();
    landed("needs").await;
}

/// A run on `workspace`, for a test that stops it at Claude's limit and starts it again as the engine does.
struct Limited { workspace: String, n: u64, state: farcooler_workflow::State }

impl Limited {
    fn new(workspace: String) -> Limited {
        Limited { state: farcooler_workflow::State::empty(workspace.clone(), 1), workspace, n: 0 }
    }
    fn apply(&mut self, svc: &Service, command: farcooler_workflow::Command, grant: farcooler_workflow::Grant) -> Vec<farcooler_workflow::Effect> {
        use farcooler_workflow::*;
        self.n += 1;
        let input = Input { schema: 1, id: format!("{}-{}", self.workspace, self.n), workspace: self.workspace.clone(), expected_revision: self.state.revision,
            epoch: 1, source: "t".into(), source_sequence: self.n, now_ms: now_millis(), grant, command,
            landing_holds: Default::default(), busy_resources: Default::default() };
        let done = step(&self.state, &input).unwrap();
        svc.store.workflow_apply(&input).unwrap().result.unwrap();
        self.state = done.state;
        done.effects
    }
    /// Stop `effect` at the limit.
    fn stop(&mut self, svc: &Service, effect: farcooler_workflow::Effect) {
        use farcooler_workflow::*;
        // The store takes a result only from a step that was started.
        let now = now_millis();
        let claim = svc.store.workflow_claim_effect(&self.workspace, &effect.id, "test", self.state.revision, self.state.epoch, now, now + 60_000).unwrap().unwrap();
        assert!(svc.store.workflow_admit_effect(&claim, now).unwrap());
        let grant = Grant::Operation { effect: effect.id.clone(), run: effect.run.clone(), fence: effect.fence };
        self.apply(svc, Command::Observe { item: effect.item, effect: effect.id, run: effect.run, fence: effect.fence, outcome: Outcome::UsageLimit {
            harness: "claude".into(), reason: "usage limit until 4am (UTC) (Claude)".into(), lifts_ms: Some(now_millis()) } }, grant);
    }
    fn start(&mut self, svc: &Service, item: &str) -> farcooler_workflow::Effect {
        use farcooler_workflow::*;
        let mut definition = Definition::coding();
        definition.stages = definition.stages[1..2].to_vec();
        definition.max_reworks = 0;
        definition.rework_target = None;
        self.apply(svc, Command::Enqueue { item: item.into(), definition, policy_pin: "p".into(), resource: format!("r-{item}"),
            dependencies: Default::default(), initial_candidate: None }, Grant::Controller).remove(0)
    }
    /// Start `item` again, as the runner does once the limit lifts.
    fn resume(&mut self, svc: &Service, item: &str) -> (crate::engine_stuck::Resumed, farcooler_workflow::Effect) {
        use farcooler_workflow::*;
        let stopped_ms = self.state.items[item].limit_stop.as_ref().unwrap().since_ms;
        let effect = self.apply(svc, Command::Retry { item: item.into() }, Grant::Controller).remove(0);
        (crate::engine_stuck::Resumed { workspace: self.workspace.clone(), item: item.into(), harness: "claude".into(), stopped_ms }, effect)
    }
}

/// ov-2052: the limit is one notice when it stops work and one when work resumes, however many tickets and boards it
/// stopped, and a run that only meets it again is neither.
#[tokio::test]
async fn a_usage_limit_is_told_once_when_it_stops_work_and_once_when_work_resumes() {
    let (_dir, svc, watcher, one, _) = a_runner().await;
    watcher.with_timing(|t| t.resumed_after = std::time::Duration::from_millis(1));
    let mut taps = watcher.tap_notices();
    let (mut one, mut two) = (Limited::new(one.to_string()), Limited::new(Uuid::now_v7().to_string()));
    let told = async || watcher.web_telling(&watcher.needs_you_read().await.unwrap());

    let (a, b, c) = (one.start(&svc, "ov-1"), one.start(&svc, "ov-2"), two.start(&svc, "tw-1"));
    one.stop(&svc, a);
    assert_eq!(news(&watcher).await, WAKE);
    let read = watcher.needs_you_read().await.unwrap();
    let line = read.items.iter().find_map(|i| i.line.clone()).unwrap();
    assert_eq!(line.line, "Claude is at its usage limit");
    told().await;
    one.stop(&svc, b);
    two.stop(&svc, c);
    assert_eq!(news(&watcher).await, NONE, "another ticket, and another board, are the same limit");

    // Started again, one meets the limit at once: nothing resumed, and it isn't a new stop.
    let (again, effect) = one.resume(&svc, "ov-1");
    one.stop(&svc, effect);
    watcher.web_resumed(&[again]);
    resumes_settled(&watcher).await;
    assert!(taps.try_recv().is_err(), "nothing resumed");
    assert_eq!(news(&watcher).await, NONE);

    // Then all of them go on.
    let (a, first) = one.resume(&svc, "ov-1");
    let (b, _) = one.resume(&svc, "ov-2");
    let (c, _) = two.resume(&svc, "tw-1");
    watcher.web_resumed(&[a, b.clone()]);
    assert_eq!(news(&watcher).await, NONE, "the item is gone, and may yet be back");
    watcher.web_resumed(&[c]);
    let sent = next(&mut taps).await.expect("work resumed");
    assert_eq!((sent.kind, sent.web), (Some("count"), Some("resumed")));
    assert_eq!(sent.subtitle, "Work resumed / Claude's usage limit lifted. Started again: ov-1, ov-2, tw-1.");
    resumes_settled(&watcher).await;
    // One of the same stop that starts later is not news.
    watcher.web_resumed(&[b]);
    resumes_settled(&watcher).await;
    assert!(taps.try_recv().is_err(), "told once");

    // The next limit is.
    one.stop(&svc, first);
    assert_eq!(news(&watcher).await, WAKE);
}

async fn resumes_settled(watcher: &Watcher) {
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        while watcher.web_wakes.resumes.busy() { tokio::time::sleep(std::time::Duration::from_millis(2)).await }
    }).await.expect("the sender ends");
}

/// Every body whole, for a word that should have been sealed (ov-2105).
#[path = "sealed_only_tests.rs"]
mod sealed_only;

/// A red main is the orchestrator's first (ov-2244): the owner hears nothing while it is fresh, and after an hour
/// with nobody acting hears that too.
#[tokio::test]
async fn main_red_is_the_orchestrators_for_an_hour() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_verdict};
    use farcooler_workflow::LandingCi;
    let (_dir, svc, watcher, workspace, _) = a_runner().await;
    watcher.web_wakes.started_at(now_millis() - 3 * 60 * 60 * 1000);
    watcher.with_timing(|t| t.count_notice_every = std::time::Duration::from_millis(1));
    let tasks = seed_landing_groups(&svc.store, workspace, 2);
    let mut taps = watcher.tap_notices();
    let verdict = |group: usize, observed_ms| {
        let red = LandingCi::Red { observed_ms, origin: None, inherited: vec![] };
        seed_landing_verdict(&svc.store, workspace, &format!("group-{group:03}"), &format!("{group}").repeat(40), red);
        watcher.tell_landings_changed(workspace);
    };
    verdict(0, now_millis());
    settled(&watcher).await;
    assert!(taps.try_recv().is_err(), "the orchestrator's first");
    let told = svc.store.notes_for(tasks[0].id, None).unwrap().into_iter()
        .filter(|n| n.extra["message"]["to"] == "the orchestrator").count();
    assert_eq!(told, 1);

    verdict(0, now_millis() - 61 * 60 * 1000);
    let sent = next(&mut taps).await.expect("nobody acted");
    assert_eq!(sent.web, Some("main_red"));
    assert!(sent.subtitle.ends_with("No one has acted on it for an hour."), "{}", sent.subtitle);
}

/// A fix marked to jump the queue is somebody acting on the red, as of when it was marked: it holds the owner's word
/// of it for an hour and no longer, though the mark stays.
#[tokio::test]
async fn a_red_main_fix_mark_holds_the_red_for_an_hour_from_when_it_was_set() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_verdict, seed_red_main_fix_mark};
    use farcooler_workflow::LandingCi;
    let minutes = |m: i64| now_millis() - m * 60 * 1000;
    for (marked, told) in [(20, false), (61, true)] {
        let (_dir, svc, _, workspace, _) = a_runner().await;
        seed_landing_groups(&svc.store, workspace, 1);
        seed_red_main_fix_mark(&svc.store, workspace, "the-fix", minutes(marked));
        let red = LandingCi::Red { observed_ms: minutes(120), origin: None, inherited: vec![] };
        seed_landing_verdict(&svc.store, workspace, "group-000", &"0".repeat(40), red);
        assert!(svc.store.workflow_red_main_fix().unwrap().is_some(), "still marked");

        let watcher = Watcher::new(svc.clone());
        watcher.web_wakes.started_at(minutes(180));
        let mut taps = watcher.tap_notices();
        watcher.web_main();
        settled(&watcher).await;
        let sent: Vec<_> = std::iter::from_fn(|| taps.try_recv().ok()).filter_map(|t| t.web).collect();
        assert_eq!(sent.contains(&"main_red"), told, "marked {marked} minutes ago: {sent:?}");
    }
}

/// A red held for the orchestrator was told to nobody, so a restart doesn't make it old: it reaches the owner once
/// nobody has it, whether the orchestrator is gone or the hour ran out while the runner was down. One the owner was
/// told of is not told again.
#[tokio::test]
async fn a_red_main_held_for_the_orchestrator_is_still_owed_after_a_restart() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_verdict};
    use farcooler_workflow::LandingCi;
    let minutes = |m: i64| now_millis() - m * 60 * 1000;
    for gone in [true, false] {
        let (_dir, svc, _, workspace, pane) = a_runner().await;
        seed_landing_groups(&svc.store, workspace, 1);
        let red = |observed_ms| {
            let red = LandingCi::Red { observed_ms, origin: None, inherited: vec![] };
            seed_landing_verdict(&svc.store, workspace, "group-000", &"0".repeat(40), red);
        };
        let start = |started_ms| {
            let watcher = Watcher::new(svc.clone());
            watcher.web_wakes.started_at(started_ms);
            watcher
        };
        let before = start(minutes(180));
        let mut taps = before.tap_notices();
        red(minutes(20));
        before.web_main();
        settled(&before).await;
        assert!(taps.try_recv().is_err(), "the orchestrator's first");

        if gone {
            unseat(&svc, pane);
        } else {
            red(minutes(61));
        }
        let after = start(now_millis());
        let mut taps = after.tap_notices();
        after.web_main();
        assert_eq!(next(&mut taps).await.expect("still owed").web, Some("main_red"), "gone: {gone}");
        settled(&after).await;

        let again = start(now_millis());
        let mut taps = again.tap_notices();
        again.web_main();
        settled(&again).await;
        assert!(taps.try_recv().is_err(), "told once, gone: {gone}");
    }
}

/// A stop held for the orchestrator was told to nobody, so a restart doesn't make it old (ov-2244): it wakes the
/// owner once it is theirs, whether the orchestrator ends after the restart or the hour ran out while the runner was
/// down. One they were woken for is not told again.
#[tokio::test]
async fn a_stop_held_for_the_orchestrator_is_still_owed_after_a_restart() {
    use farcooler_store::testing::{age_card_for_tests, seed_landing_groups, seed_landing_self_test_hold,
        seed_landing_uncertain};
    // A card's stop, an uncertain landing, and one held for its check's self-test.
    let cases = [None, Some(false), Some(true)].into_iter().flat_map(|l| [(true, l), (false, l)]);
    for (gone, held) in cases {
        let landing = held.is_some();
        let case = format!("gone: {gone}, landing, self-test held: {held:?}");
        let (_dir, svc, _, workspace, pane) = a_runner().await;
        let before = Watcher::new(svc.clone());
        before.web_wakes.started_at(now_millis() - 3 * 60 * 60 * 1000);
        if landing {
            seed_landing_groups(&svc.store, workspace, 1);
        }
        let stop = |since| if held == Some(true) {
            seed_landing_self_test_hold(&svc.store, workspace, "group-000", since);
        } else {
            seed_landing_uncertain(&svc.store, workspace, "group-000", "The push was lost.", since);
        };
        let card = if landing {
            stop(now_millis());
            before.tell_orchestrator_of_landings();
            None
        } else {
            let card = crate::needs_you::stops_tests::stopped(&svc, workspace);
            before.tell_orchestrator_of_stop(&card);
            Some(card)
        };
        assert_eq!(news(&before).await, NONE, "the orchestrator's first, {case}");

        // The hour runs out while the runner is down, or the orchestrator ends after it is back.
        if !gone {
            match &card {
                Some(card) => age_card_for_tests(&svc.store, card.id, 61 * 60 * 1000),
                None => stop(now_millis() - 61 * 60 * 1000),
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let after = Watcher::new(svc.clone());
        after.web_wakes.started_at(now_millis());
        after.release_held_stops(now_millis());
        if gone {
            assert_eq!(news(&after).await, NONE, "still the orchestrator's, {case}");
            unseat(&svc, pane);
            after.release_held_stops(now_millis());
        }
        assert_eq!(news(&after).await, WAKE, "still owed, {case}");

        // Once the relay has taken it, it is paid.
        assert!(after.deliver_push(None, Outgoing { kind: Some("count"), web: Some("needs"), alert: true, ..Default::default() }).await);
        let again = Watcher::new(svc.clone());
        again.web_wakes.started_at(now_millis() + 60_000);
        assert_eq!(news(&again).await, NONE, "told once, {case}");
    }
}

/// A red main has no card to ask on: the orchestrator passes it on by asking on a card of its own that names the
/// commit, and then the owner has those words and no "nobody acted".
#[tokio::test]
async fn a_red_main_passed_on_is_not_told_as_unacted() {
    use farcooler_store::testing::{seed_landing_groups, seed_landing_verdict};
    use farcooler_workflow::LandingCi;
    let (_dir, svc, watcher, workspace, _) = a_runner().await;
    watcher.web_wakes.started_at(now_millis() - 3 * 60 * 60 * 1000);
    watcher.with_timing(|t| t.count_notice_every = std::time::Duration::from_millis(1));
    let tasks = seed_landing_groups(&svc.store, workspace, 1);
    let red = |observed_ms| {
        let red = LandingCi::Red { observed_ms, origin: None, inherited: vec![] };
        seed_landing_verdict(&svc.store, workspace, "group-000", &"a".repeat(40), red);
    };
    red(now_millis() - 20 * 60 * 1000);
    watcher.web_main();
    let told = svc.store.notes_for(tasks[0].id, None).unwrap().into_iter()
        .find(|n| n.extra["message"]["to"] == "the orchestrator").expect("told").body;
    for part in ["task create", "task ask", "--body", "--decider", "--option", "aaaaaaa"] {
        assert!(told.contains(part), "{part}: {told}");
    }

    let card = svc.store.create_task(workspace, "Main is red", Actor::Manager).unwrap();
    let extra = serde_json::json!({ "decider": "owner", "options": ["Revert", "Fix forward"] });
    svc.store.add_note(card.id, NoteKind::Question, Actor::Manager, "Main is red at aaaaaaa. Revert?", extra).unwrap();
    svc.store.set_task_status(card.id, TaskStatus::NeedsDecision, Actor::Manager).unwrap();
    let said = watcher.web_lines().await;
    assert_eq!(said.len(), 1);
    assert!(said[0].1.starts_with("Main is red at aaaaaaa. Revert?"), "{said:?}");

    // Past the hour, with the question still open.
    let mut taps = watcher.tap_notices();
    red(now_millis() - 61 * 60 * 1000);
    watcher.web_main();
    while let Ok(Some(sent)) = tokio::time::timeout(std::time::Duration::from_secs(1), taps.recv()).await {
        assert_ne!(sent.web, Some("main_red"), "nobody acted isn't so: {sent:?}");
    }
}

/// The orchestrator's question about a stopped landing or a red main is what the owner has of it only while the card
/// waits on that question. Once it is answered, or the card waits on something else (its run's stop, another question),
/// the hour counts from the last act and the owner is told.
#[tokio::test]
async fn a_card_waiting_on_something_else_doesnt_hold_a_landing_or_a_red_main() {
    use crate::needs_you::stops_tests::listed;
    use farcooler_store::testing::{age_card_for_tests, own_by_engine, seed_landing_groups, seed_landing_uncertain,
        seed_landing_verdict};
    use farcooler_workflow::LandingCi;
    use serde_json::json;
    let minutes = |m: i64| now_millis() - m * 60 * 1000;
    let sha = "a".repeat(40);
    let cases = [("the run's stop", true), ("the run's stop, unanswered", false), ("another question", true)];
    for (waits_on, answered) in cases {
        for landing in [true, false] {
            let case = format!("{waits_on}, landing: {landing}");
            let (_dir, svc, watcher, workspace, _) = a_runner().await;
            watcher.web_wakes.started_at(minutes(180));
            seed_landing_groups(&svc.store, workspace, 1);
            let name = if landing {
                seed_landing_uncertain(&svc.store, workspace, "group-000", "The push was lost.", minutes(120));
                "group-000"
            } else {
                let red = LandingCi::Red { observed_ms: minutes(120), origin: None, inherited: vec![] };
                seed_landing_verdict(&svc.store, workspace, "group-000", &sha, red);
                &sha[..7]
            };
            // A card with a run of its own, which the orchestrator asks its question on.
            let card = svc.store.create_task(workspace, "The fix", Actor::Manager).unwrap();
            svc.store.set_task_status(card.id, TaskStatus::NeedsDecision, Actor::Manager).unwrap();
            own_by_engine(&svc.store, &card);
            let ask = |actor: Actor, body: &str, extra| {
                svc.store.add_note(card.id, NoteKind::Question, actor, body, extra).unwrap();
            };
            let asks = || json!({ "decider": "owner", "options": ["Revert"] });
            ask(Actor::Manager, &format!("{name} stopped. Revert?"), asks());
            if answered {
                svc.store.add_note(card.id, NoteKind::Answer, Actor::User, "Fix forward", json!({})).unwrap();
            }
            if waits_on == "another question" {
                ask(Actor::Manager, "Which colour?", asks());
            } else {
                ask(Actor::Runner, "The run failed at build", json!({ "stop": "build", "options": ["Retry"] }));
            }
            age_card_for_tests(&svc.store, card.id, 61 * 60 * 1000);

            if landing {
                let items = listed(&svc, &watcher, std::time::SystemTime::now()).await;
                assert!(items.iter().any(|i| i.task.as_ref().is_none_or(|t| t.key != card.key)
                    && i.question.starts_with(crate::needs_you::stops::NOBODY_ACTED)), "{case}: {items:?}");
            } else {
                let mut taps = watcher.tap_notices();
                watcher.web_main();
                let sent = next(&mut taps).await.expect(&case);
                assert_eq!(sent.web, Some("main_red"), "{case}");
                assert!(sent.subtitle.ends_with("No one has acted on it for an hour."), "{case}: {}", sent.subtitle);
                settled(&watcher).await;
            }
        }
    }
}
