//! What the engine did about processes a build left (ov-2083), in everything that says what needs the owner: the list the
//! web, the app and the CLI read, and the count and wake a push carries.

use std::sync::Arc;

use farcooler_protocol::v1::{Request, Scope, response, result};
use farcooler_store::models::{Actor, NoteKind};
use farcooler_store::process_cleanups::{CleanupLeft, LeftProcess};
use farcooler_transport::{Handler as _, Peer};

use super::*;
use crate::rpc::RpcFactory;
use crate::service::Service;

const STOPPED: &str = "The engine stopped processes the agent left running: sleep 60 (PID 7).";

/// The questions on the list a client reads.
async fn asked(svc: &Arc<Service>, watcher: &Arc<Watcher>) -> Vec<String> {
    let peer = Peer { client_id: None, scope: Scope::HostAdmin };
    let rpc = RpcFactory::new(svc.clone(), watcher.clone(), Arc::new(tokio::sync::Notify::new()), peer);
    let answer = rpc.handle(Request { method: "needs_you.list".into(), ..Default::default() }).await;
    match answer.outcome {
        Some(response::Outcome::Result(farcooler_protocol::v1::Result { value: Some(result::Value::NeedsYouList(list)) })) =>
            list.items.into_iter().map(|item| item.question).collect(),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn only_a_cleanup_the_engine_could_not_finish_is_listed_counted_and_pushed_until_it_is_done() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let watcher = Watcher::new(svc.clone());
    watcher.web_wakes.started_at(now_millis() - 60 * 60 * 1000);
    let mut taps = watcher.tap_notices();
    let card = |title: &str| {
        let task = svc.store.create_task(workspace, title, Actor::Runner).unwrap();
        farcooler_store::testing::own_by_engine(&svc.store, &task);
        task
    };
    let board = workspace.to_string();
    let (finished, unfinished) = (card("Cleaned up"), card("Still running"));

    assert!(svc.store.workflow_record_process_cleanup(&board, &finished.key, "e1", STOPPED, &[]).unwrap());
    assert_eq!(asked(&svc, &watcher).await, [""; 0]);
    let read = watcher.needs_you_read().await.unwrap();
    assert_eq!((read.count, watcher.web_news(&read)), (0, News::default()), "nobody is woken for it");
    let notes = svc.store.notes_for(finished.id, Some(NoteKind::Finding)).unwrap();
    assert_eq!(notes.iter().map(|note| note.body.as_str()).collect::<Vec<_>>(), [STOPPED], "the ticket's Activity has it");

    let mut child = std::process::Command::new("/bin/sleep").arg("600").spawn().unwrap();
    let pid = child.id() as i32;
    let left = CleanupLeft { text: format!("Still running: sleep 600 (PID {pid}). To stop it, run: kill {pid}"),
        processes: vec![sleeping(pid)] };
    let said = format!("{STOPPED} {}", left.text);
    assert!(svc.store.workflow_record_process_cleanup(&board, &unfinished.key, "e2", &said, std::slice::from_ref(&left)).unwrap());
    watcher.announce_needs_you();
    let listed = asked(&svc, &watcher).await;
    let sent = tokio::time::timeout(std::time::Duration::from_secs(20), taps.recv()).await;

    // Someone runs the command. Nothing else tells the runner.
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(listed, [left.text], "only what to do, without what was finished");
    let sent = sent.unwrap().unwrap();
    assert_eq!((sent.needs_you, sent.web), (Some(1), Some("needs")));
    let sent = tokio::time::timeout(std::time::Duration::from_secs(20), taps.recv()).await.unwrap().unwrap();
    assert_eq!((sent.needs_you, sent.web), (Some(0), None), "the badge goes by itself");
    assert_eq!(asked(&svc, &watcher).await, [""; 0]);
}

/// Two are listed, the second after the runner began to look for the first's end. The second ends first: the count still
/// follows the list, while the first runs on, whether or not a client read the list in between.
#[tokio::test]
async fn a_cleanup_listed_later_leaves_the_badge_while_an_earlier_one_still_runs() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let watcher = Watcher::new(svc.clone());
    let mut taps = watcher.tap_notices();
    let left_running = |title: &str| {
        let task = svc.store.create_task(workspace, title, Actor::Runner).unwrap();
        farcooler_store::testing::own_by_engine(&svc.store, &task);
        let child = Killed(std::process::Command::new("/bin/sleep").arg("600").spawn().unwrap());
        let pid = child.0.id() as i32;
        let left = CleanupLeft { text: format!("{title} (PID {pid})"), processes: vec![sleeping(pid)] };
        assert!(svc.store.workflow_record_process_cleanup(&workspace.to_string(), &task.key, title, &left.text,
            std::slice::from_ref(&left)).unwrap());
        watcher.announce_needs_you();
        (child, left.text)
    };
    let mut count = async || tokio::time::timeout(std::time::Duration::from_secs(20), taps.recv()).await
        .expect("the badge was pushed").unwrap().needs_you;

    let (first, first_said) = left_running("First");
    assert_eq!(count().await, Some(1));
    let (second, _) = left_running("Second");
    assert_eq!(count().await, Some(2));
    drop(second);
    // A client that reads the list before the runner's next look must not hide the end from the badge.
    assert_eq!(asked(&svc, &watcher).await, [first_said]);
    assert_eq!(count().await, Some(1), "the badge follows the list");
    drop(first);
    assert_eq!(count().await, Some(0));
    assert_eq!(asked(&svc, &watcher).await, [""; 0]);
}

/// The number of a cleanup's process went to one whose command line can't be read, as a kernel thread's can't. The
/// cleanup stays out of the list and the count, and nobody is told to stop the other process.
#[tokio::test]
async fn an_ended_cleanup_stays_gone_when_an_unreadable_process_has_its_number() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let watcher = Watcher::new(svc.clone());
    // Ended and not reaped: it still has its number and a start time, and no command line.
    let other = Killed(std::process::Command::new("/bin/sh").args(["-c", "exit 0"]).spawn().unwrap());
    let pid = other.0.id() as i32;
    let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while crate::process_reads::command_of(pid).is_some() && std::time::Instant::now() < until {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    assert_eq!(crate::process_reads::command_of(pid), None);
    let started = crate::process_reads::owner_start_micros(pid).expect("its start can be read");
    for (title, started) in [("Known start", Some(started - 3_600_000_000)), ("No start", None)] {
        let task = svc.store.create_task(workspace, title, Actor::Runner).unwrap();
        farcooler_store::testing::own_by_engine(&svc.store, &task);
        let left = CleanupLeft { text: format!("To stop it, run: kill {pid}"),
            processes: vec![LeftProcess { pid, command: "/bin/sleep 600".into(), started }] };
        assert!(svc.store.workflow_record_process_cleanup(&workspace.to_string(), &task.key, title, &left.text, std::slice::from_ref(&left)).unwrap());
    }
    assert_eq!(asked(&svc, &watcher).await, [""; 0]);
    assert_eq!(watcher.needs_you_read().await.unwrap().count, 0);
}

/// A look the host doesn't answer in time changes nothing: what is listed stays, and what isn't is neither listed nor
/// pushed until a look finds it running.
#[tokio::test]
async fn a_look_that_is_not_answered_leaves_the_list_as_it_was() {
    let (_dir, svc, repo) = crate::test_support::fixture().await;
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let watcher = Watcher::new(svc.clone());
    let mut taps = watcher.tap_notices();
    let unread = |pid: i32, on: bool| {
        let mut pids = crate::native_hold::UNREAD.lock().unwrap();
        pids.retain(|&other| other != pid);
        if on { pids.push(pid); }
    };
    let task = svc.store.create_task(workspace, "Busy host", Actor::Runner).unwrap();
    farcooler_store::testing::own_by_engine(&svc.store, &task);
    let child = Killed(std::process::Command::new("/bin/sleep").arg("600").spawn().unwrap());
    let pid = child.0.id() as i32;
    let left = CleanupLeft { text: format!("Still running (PID {pid})"), processes: vec![sleeping(pid)] };
    unread(pid, true);
    assert!(svc.store.workflow_record_process_cleanup(&workspace.to_string(), &task.key, "e1", &left.text, std::slice::from_ref(&left)).unwrap());
    assert_eq!(asked(&svc, &watcher).await, [""; 0]);
    // Several of the runner's own looks.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(asked(&svc, &watcher).await, [""; 0]);
    assert!(taps.try_recv().is_err(), "nothing is pushed");

    let mut count = async || tokio::time::timeout(std::time::Duration::from_secs(20), taps.recv()).await
        .expect("the badge was pushed").unwrap().needs_you;
    unread(pid, false);
    assert_eq!(count().await, Some(1), "found running, so it is said without anyone reading the list");
    assert_eq!(asked(&svc, &watcher).await, [left.text.as_str()]);
    unread(pid, true);
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(asked(&svc, &watcher).await, [left.text.as_str()], "it stays");
    drop(child);
    unread(pid, false);
    assert_eq!(count().await, Some(0));
    unread(pid, true);
    assert_eq!(asked(&svc, &watcher).await, [""; 0], "an ended one doesn't come back");
    unread(pid, false);
}

/// `/bin/sleep 600` at `pid`, as the engine records it.
fn sleeping(pid: i32) -> LeftProcess {
    LeftProcess { pid, command: "/bin/sleep 600".into(), started: crate::process_reads::owner_start_micros(pid) }
}

/// A child that is killed and reaped when dropped.
struct Killed(std::process::Child);
impl Drop for Killed {
    fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); }
}

/// A copy of a real runner's database, before and after ov-2083. `FARCOOLER_DB_COPY` is a folder with nothing in it but
/// that copy, as `farcooler.db`: a service is opened there, and no engine or watch loop is started.
#[tokio::test]
#[ignore = "reads a copy of a live database, named by FARCOOLER_DB_COPY"]
async fn on_a_copy_of_a_live_database_only_finished_cleanups_leave() {
    let folder = std::path::PathBuf::from(std::env::var_os("FARCOOLER_DB_COPY").expect("FARCOOLER_DB_COPY names a folder"));
    let database = folder.join("farcooler.db");
    let svc = Service::open_in(folder).await.unwrap();
    let watcher = Watcher::new(svc.into());
    let svc = &watcher.service;
    let inputs = crate::needs_you::gather(svc, &watcher).await.unwrap();

    // What the list held before: each note of the last day, unless the ticket was listed for something else.
    let since = now_millis() - 24 * 60 * 60 * 1000;
    let before_query = "SELECT i.workspace, t.key, n.at, n.body FROM workflow_owned_items i JOIN tasks t ON t.id=i.task_id
        JOIN task_notes n ON n.task_id=t.id WHERE n.kind='finding' AND n.actor='runner' AND n.at>=?1
        AND json_type(n.extra, '$.builder_cleanup')='text' ORDER BY n.at DESC LIMIT 100";
    let mut before = inputs.clone();
    let left = svc.store.workflow_unfinished_cleanups(since).unwrap();
    before.engine_stuck.retain(|s| !left.iter().any(|l| l.workspace == s.workspace && l.item == s.item));
    for (workspace, item, since_ms, question) in farcooler_store::testing::rows4(&database, before_query, since) {
        if before.engine_stuck.iter().any(|s| s.workspace == workspace && s.item == item) { continue; }
        before.engine_stuck.push(crate::engine_stuck::Stuck { workspace, item, since_ms, question });
    }

    // Each item's ticket and question, by id.
    let list = |inputs: &crate::needs_you::Inputs| -> std::collections::BTreeMap<String, (String, String)> {
        crate::needs_you::assemble(inputs, std::time::SystemTime::now()).into_iter()
            .map(|item| (item.id, (item.task.map(|t| t.key).or(item.detail).unwrap_or_default(), item.question))).collect()
    };
    let (before, after) = (list(&before), list(&inputs));
    let gone: Vec<_> = before.iter().filter(|(id, _)| !after.contains_key(*id)).map(|(_, said)| said).collect();
    println!("before: {}, after: {}, left the list: {}", before.len(), after.len(), gone.len());
    for (ticket, said) in &gone { println!("  gone: {ticket} {}", said.chars().take(100).collect::<String>()); }
    for (id, (ticket, said)) in &after {
        let joined = if before.contains_key(id) { "kept" } else { "shown again" };
        println!("  {joined}: {ticket} {}", said.chars().take(100).collect::<String>());
    }
    assert!(!gone.is_empty(), "the copy has no finished cleanup from the last day");
    assert!(gone.iter().all(|(_, said)| said.contains("The engine stopped processes the agent left running: ")
        || said.contains("The engine ended builder processes still running after SIGTERM: ")));
    assert!(gone.iter().all(|(_, said)| !said.contains("To stop")));
    // A ticket has one item, and a cleanup outranked its review: what it hid is shown again, and nothing else joins.
    assert!(after.iter().filter(|(id, _)| !before.contains_key(*id)).all(|(_, (ticket, _))| gone.iter().any(|(left, _)| left == ticket)));
    assert_eq!(watcher.needs_you_read().await.unwrap().count, after.len() as u32 + svc.store.theme_asks().unwrap().values().sum::<u32>());
}
