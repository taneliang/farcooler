use std::sync::Arc;
use std::time::Duration;

use farcooler_protocol::v1::{self as pb, AgentActivity, Scope, request, response, result};
use farcooler_store::models::{Terminal, TaskStatus};
use farcooler_transport::{Handler as _, Peer, request as call};
use uuid::Uuid;

use super::*;
use crate::rpc::RpcFactory;
use crate::watch::chat_words::LINE_CHARS;
use crate::test_support::ScratchDir;

struct Runner {
    _dir: ScratchDir,
    svc: Arc<Service>,
    watcher: Arc<Watcher>,
    repository: Uuid,
    workspace: Uuid,
    orchestrator: Terminal,
}

async fn runner() -> Runner {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    crate::reconcile::repository(&svc, repo).await.unwrap();
    let workspace = svc.store.ensure_main_workspace(repo).unwrap().id;
    let orchestrator = svc.start_orchestrator(workspace, "claude", false, None).await.expect("an orchestrator");
    svc.store.set_member("bob", "Bob", &["phone-b".to_string()]).unwrap();
    let watcher = Watcher::new(svc.clone());
    Runner { _dir: dir, svc, watcher, repository: repo, workspace, orchestrator }
}

impl Runner {
    fn factory(&self, device: Option<&str>, scope: Scope) -> RpcFactory {
        let peer = Peer { client_id: device.map(str::to_string), scope };
        RpcFactory::new(self.svc.clone(), self.watcher.clone(), Arc::new(tokio::sync::Notify::new()), peer)
    }
}

async fn chats(f: &RpcFactory, have: &[&pb::WorkspaceChatRow], wait_ms: u32) -> pb::WorkspaceChats {
    let mut req = call("workspace.chats");
    let have = have.iter().map(|r| pb::WorkspaceChatHeld { workspace_id: r.workspace_id.clone(), version: r.version }).collect();
    req.payload = Some(request::Payload::WorkspaceChats(pb::WorkspaceChatsRequest { have, wait_ms }));
    match f.handle(req).await.outcome {
        Some(response::Outcome::Result(r)) => match r.value {
            Some(result::Value::WorkspaceChats(c)) => c,
            other => panic!("wrong result: {other:?}"),
        },
        other => panic!("refused: {other:?}"),
    }
}

async fn mark(f: &RpcFactory, row: &pb::WorkspaceChatRow) -> Option<String> {
    let mut req = call("workspace.chat_read");
    req.payload = Some(request::Payload::WorkspaceChatRead(pb::WorkspaceChatRead { workspace_id: row.workspace_id.clone(), at_ms: row.at_ms }));
    match f.handle(req).await.outcome {
        Some(response::Outcome::Result(_)) => None,
        Some(response::Outcome::Error(e)) => Some(e.what),
        other => panic!("no outcome: {other:?}"),
    }
}

fn row_of(answer: &pb::WorkspaceChats, workspace: Uuid) -> &pb::WorkspaceChatRow {
    answer.rows.iter().find(|r| parse_id(&r.workspace_id) == Some(workspace)).expect("the workspace's row")
}

#[tokio::test]
async fn a_row_has_the_words_what_it_is_doing_and_what_needs_the_person() {
    let r = runner().await;
    let second = r.svc.store.create_workspace(r.repository, "Second idea", "sec").unwrap().id;
    r.watcher.keep_chat_words(r.workspace, "Landed the fix.\n\nNext: the phone.");
    let task = r.svc.store.create_task(second, "Ship it", farcooler_store::models::Actor::User).unwrap();
    r.svc.store.set_task_status(task.id, TaskStatus::InReview, farcooler_store::models::Actor::User).unwrap();
    let asking = crate::needs_you::Observation {
        activity: AgentActivity::Blocked,
        blocked_question: Some("Run the deploy?".into()),
        state_since: 1,
        ..Default::default()
    };
    r.watcher.observe_for_tests(r.orchestrator.id, asking).await;

    let answer = chats(&r.factory(None, Scope::HostAdmin), &[], 0).await;
    assert_eq!(answer.rows.len(), 2);
    let main = row_of(&answer, r.workspace);
    assert_eq!(main.words, "Landed the fix. Next: the phone.");
    assert_eq!(main.step, "Run the deploy?");
    assert_eq!(main.activity(), AgentActivity::Blocked);
    assert!(main.unread && main.at_ms > 0);
    assert_eq!(main.orchestrator_terminal_id.as_deref(), Some(r.orchestrator.id.as_bytes().as_slice()));
    assert_eq!((main.needs_you, main.problem.as_str()), (1, ""));
    let other = row_of(&answer, second);
    assert_eq!((other.name.as_str(), other.needs_you, other.words.as_str()), ("Second idea", 1, ""));
    assert!(!other.unread && other.orchestrator_terminal_id.is_none());

    // Below Control the question, which can carry a command, isn't sent.
    let viewer = chats(&r.factory(Some("phone-v"), Scope::Read), &[], 0).await;
    assert_eq!(row_of(&viewer, r.workspace).step, "");
}

/// Per person: a read on one device clears it on their others, and on nobody
/// else's. A released device sees no workspace at all.
#[tokio::test]
async fn unread_is_the_persons_on_every_device() {
    let r = runner().await;
    r.svc.store.set_member("carol", "Carol", &["phone-c".to_string(), "mac-c".to_string()]).unwrap();
    r.watcher.keep_chat_words(r.workspace, "Done.");
    let owner = r.factory(None, Scope::HostAdmin);
    let (phone, mac) = (r.factory(Some("phone-c"), Scope::Control), r.factory(Some("mac-c"), Scope::Control));

    let first = chats(&mac, &[], 0).await;
    let row = row_of(&first, r.workspace);
    assert!(row.unread);
    assert_eq!(mark(&phone, row).await, None);

    let after = chats(&mac, &[row], 0).await;
    assert!(!row_of(&after, r.workspace).unread, "read on the phone, read on the Mac");
    assert!(row_of(&chats(&owner, &[], 0).await, r.workspace).unread, "the owner's own");
    let bob = r.factory(Some("phone-b"), Scope::Control);
    assert!(row_of(&chats(&bob, &[], 0).await, r.workspace).unread, "Bob's own");

    // New words are unread again, and a mark for the old ones doesn't cover them.
    r.watcher.keep_chat_words(r.workspace, "One more thing.");
    assert_eq!(mark(&phone, row).await, None);
    assert!(row_of(&chats(&mac, &[], 0).await, r.workspace).unread);

    // Read scope can't write a read mark.
    assert!(mark(&r.factory(Some("phone-v"), Scope::Read), row).await.is_some());

    // A removed member's device is nobody's: no rows, not even an empty read.
    r.svc.store.remove_member("carol").unwrap();
    let mut req = call("workspace.chats");
    req.payload = Some(request::Payload::WorkspaceChats(Default::default()));
    assert!(matches!(mac.handle(req).await.outcome, Some(response::Outcome::Error(_))));
    assert!(rows(&r.svc, &r.watcher, &Person::Released, true).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_follow_waits_and_sends_only_the_row_that_changed() {
    let r = runner().await;
    let second = r.svc.store.create_workspace(r.repository, "Second", "sec").unwrap().id;
    let owner = r.factory(None, Scope::HostAdmin);
    let first = chats(&owner, &[], 25_000).await;
    assert_eq!(first.rows.len(), 2, "a first call answers at once");
    let held: Vec<_> = first.rows.iter().collect();

    let started = Instant::now();
    let quiet = chats(&owner, &held, 700).await;
    assert!(quiet.rows.is_empty() && quiet.removed.is_empty());
    assert!(started.elapsed() >= Duration::from_millis(700));

    let watcher = r.watcher.clone();
    let later = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        watcher.keep_chat_words(second, "Here's the plan.");
    });
    let started = Instant::now();
    let moved = chats(&owner, &held, 20_000).await;
    later.await.unwrap();
    assert!(started.elapsed() < LOOK_AGAIN, "woken by the change, not the next look: {:?}", started.elapsed());
    assert_eq!(moved.rows.len(), 1);
    assert_eq!(row_of(&moved, second).words, "Here's the plan.");

    r.svc.store.delete_workspace(second).unwrap();
    let gone = chats(&owner, &held, 0).await;
    assert_eq!(gone.removed, vec![id_bytes(second)]);
}

/// As Verdela's and lovubot's folders on carson: the repository is registered
/// and its folder isn't there.
#[tokio::test]
async fn a_repository_folder_that_is_gone_says_so_and_holds_up_nothing() {
    let r = runner().await;
    let elsewhere = farcooler_core::scratch::short("g");
    for args in [
        vec!["init", "-q", "-b", "main", "."],
        vec!["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        crate::git::git(elsewhere.path(), &args).await.unwrap();
    }
    r.svc.add_root(elsewhere.path()).await.unwrap();
    let gone = r.svc.register_repository(elsewhere.path()).await.unwrap().id;
    let lost = r.svc.store.ensure_main_workspace(gone).unwrap().id;
    std::fs::remove_dir_all(elsewhere.path()).unwrap();
    r.watcher.keep_chat_words(r.workspace, "Still here.");

    let started = Instant::now();
    let answer = chats(&r.factory(None, Scope::HostAdmin), &[], 0).await;
    assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    assert_eq!(row_of(&answer, lost).problem, "Its repository folder is gone.");
    assert_eq!(row_of(&answer, r.workspace).problem, "");
    assert_eq!(row_of(&answer, r.workspace).words, "Still here.");
}

#[tokio::test]
async fn a_folder_that_hangs_costs_half_a_second_and_one_thread() {
    fn look(path: &Path) -> Folder {
        if path.ends_with("hung-2245") {
            std::thread::sleep(Duration::from_secs(3));
        }
        Folder::There
    }
    let (hung, fine) = (Uuid::now_v7(), Uuid::now_v7());
    let paths = HashMap::from([(hung, PathBuf::from("/nowhere/hung-2245")), (fine, PathBuf::from("/nowhere/fine-2245"))]);
    for _ in 0..2 {
        let started = Instant::now();
        let found = folders(paths.clone(), look).await;
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        assert_eq!((found[&hung], found[&fine]), (Folder::Unanswering, Folder::There));
        assert_eq!(PROBES.lock().unwrap().keys().filter(|p| p.ends_with("hung-2245")).count(), 1);
    }
}

#[test]
fn words_are_one_redacted_line_and_cut() {
    assert_eq!(one_line("a\n\n  b\tc\u{7}"), "a b c");
    assert!(!one_line("export TOKEN=abcdef1234567890abcdef").contains("abcdef1234567890"));
    assert!(!one_line("run with --token\n\u{1}abcdef1234567890abcdef").contains("abcdef1234567890"));
    let long = one_line(&"é".repeat(900));
    assert_eq!(long.chars().count(), LINE_CHARS);
    assert!(long.ends_with('…'));
}

/// What a phone pays. Twenty workspaces, each with a full line of words.
#[tokio::test]
async fn the_read_is_small_and_a_quiet_follow_is_nothing() {
    let r = runner().await;
    let words = "word ".repeat(100);
    r.watcher.keep_chat_words(r.workspace, &words);
    for n in 0..19 {
        let id = r.svc.store.create_workspace(r.repository, &format!("Workspace {n}"), &format!("w{n}")).unwrap().id;
        r.watcher.keep_chat_words(id, &words);
    }
    let owner = r.factory(None, Scope::HostAdmin);
    let started = Instant::now();
    let all = chats(&owner, &[], 0).await;
    let took = started.elapsed();
    let held: Vec<_> = all.rows.iter().collect();
    let started = Instant::now();
    let again = chats(&owner, &held, 0).await;
    println!("a later read in {:?}", started.elapsed());
    let asked = pb::WorkspaceChatsRequest {
        have: held.iter().map(|r| pb::WorkspaceChatHeld { workspace_id: r.workspace_id.clone(), version: r.version }).collect(),
        wait_ms: 25_000,
    };
    println!(
        "20 workspaces: first read {} bytes in {took:?}, quiet answer {} bytes, follow ask {} bytes",
        all.encoded_len(),
        again.encoded_len(),
        asked.encoded_len(),
    );
    assert_eq!(all.rows.len(), 20);
    assert!(all.encoded_len() < 20 * 300, "{}", all.encoded_len());
    assert_eq!(again.encoded_len(), 0);
    assert!(asked.encoded_len() < 20 * 32, "{}", asked.encoded_len());
    assert!(took < Duration::from_secs(2), "{took:?}");
}

#[derive(Clone, Default)]
struct Sink(Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for Sink {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Everything here runs on this one thread, so the capture hears all of it
/// but the folder probes, which hold no words.
#[tokio::test]
async fn words_never_reach_a_log() {
    let sink = Sink::default();
    let writer = sink.clone();
    let subscriber = tracing_subscriber::fmt().with_writer(move || writer.clone()).with_ansi(false).with_max_level(tracing::Level::TRACE).finish();
    let _capture = tracing::subscriber::set_default(subscriber);
    let r = runner().await;
    r.watcher.keep_chat_words(r.workspace, "quokka-words-2245");
    let asking = crate::needs_you::Observation { activity: AgentActivity::Blocked, blocked_question: Some("quokka-question-2245".into()), ..Default::default() };
    r.watcher.observe_for_tests(r.orchestrator.id, asking).await;
    let owner = r.factory(None, Scope::HostAdmin);
    let all = chats(&owner, &[], 0).await;
    let row = row_of(&all, r.workspace);
    assert_eq!((row.words.as_str(), row.step.as_str()), ("quokka-words-2245", "quokka-question-2245"));
    assert_eq!(mark(&owner, row).await, None);
    tracing::info!("the capture hears this");
    let logged = String::from_utf8(sink.0.lock().unwrap().clone()).unwrap();
    assert!(logged.contains("the capture hears this"));
    assert!(!logged.contains("quokka"), "{logged}");
}
