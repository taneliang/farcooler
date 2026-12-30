//! `agent.rows` and `agent.rows_follow` (ov-366) against a real `farcoolerd`,
//! on the transports it serves, across a restart.
//!
//! - **The socket**: what the CLI speaks.
//! - **`--stdio`, relayed into the running daemon**: what a phone's ssh
//!   session lands on.
//!
//! Each pages back through a claude pane's rows, follows a record appended to
//! its transcript, and after the daemon is killed and started again finds
//! the same rows by id, rebuilt from the file, in a new epoch that tells a
//! follower from before to page again.
//!
//! The daemon runs as a runner does, with no projector flag (ov-830): each
//! pane's projector opens because the test asks for its rows. Its
//! `CLAUDE_CONFIG_DIR` is in the test's own directory: nothing here reads
//! `~/.claude`.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use farcooler_protocol::v1::{self as pb, request, result, AgentRowChangeKind};
use farcooler_transport::{request as call_named, Client};
use serde_json::json;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::common;
use common::{listening_daemon_with_env, spawn, DaemonChild};

type Socket = Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>;

fn env(dir: &Path) -> Vec<(&'static str, String)> {
    vec![("CLAUDE_CONFIG_DIR", dir.join("claude").to_string_lossy().into_owned())]
}

async fn daemon(dir: &Path) -> DaemonChild {
    let env = env(dir);
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    listening_daemon_with_env(dir, &env).await
}

async fn socket(dir: &Path) -> Socket {
    Client::connect(dir.join("farcoolerd.sock"), "test", "0.0.0").await.expect("socket handshake")
}

async fn call<R, W>(client: &Client<R, W>, method: &str, payload: request::Payload) -> result::Value
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let mut req = call_named(method);
    req.payload = Some(payload);
    let answer = client.call_with(req, Default::default()).await.unwrap_or_else(|e| panic!("{method}: {e:?}"));
    answer.value.unwrap_or_else(|| panic!("{method} returned nothing"))
}

/// A git repository under a root, and a worktree of it, through the socket.
async fn a_worktree(client: &mut Socket, dir: &Path) -> pb::Worktree {
    let repo = dir.join("repos").join("demo");
    std::fs::create_dir_all(&repo).unwrap();
    for args in [
        vec!["init", "-q", "."],
        vec!["config", "user.email", "t@example.com"],
        vec!["config", "user.name", "t"],
        vec!["config", "commit.gpgsign", "false"],
        vec!["commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        assert!(std::process::Command::new("git").args(&args).current_dir(&repo).status().unwrap().success());
    }
    let root = call(client, "repository_root.add", request::Payload::RepositoryRootAdd(pb::RepositoryRootAdd {
        absolute_path: dir.join("repos").to_string_lossy().into_owned(),
        typed_confirmation: String::new(),
    }))
    .await;
    assert!(matches!(root, result::Value::RepositoryRoot(_)), "{root:?}");
    let result::Value::Repository(repository) = call(client, "repository.register", request::Payload::RepositoryRegister(pb::RepositoryRegister {
        relative_path: repo.to_string_lossy().into_owned(),
    }))
    .await
    else {
        panic!("register")
    };
    let mut create = call_named("worktree.create");
    create.target_resource_id = Some(repository.id.clone());
    create.payload = Some(request::Payload::WorktreeCreate(pb::WorktreeCreate {
        task_name: "rows".into(),
        branch: "feat/rows".into(),
        base_revision: "HEAD".into(),
        ..Default::default()
    }));
    let Some(result::Value::Worktree(worktree)) = client.call(create).await.expect("worktree.create").value else { panic!("worktree") };
    worktree
}

/// A claude pane (the stub runs in it), which declares its session id.
async fn a_claude_pane(client: &mut Socket, worktree: &pb::Worktree) -> pb::Terminal {
    let mut create = call_named("terminal.create");
    create.target_resource_id = Some(worktree.id.clone());
    create.payload = Some(request::Payload::TerminalCreate(pb::TerminalCreate {
        title: "claude".into(),
        command_preset: "claude".into(),
        join_active_group: false,
        prompt: None,
        task_key: None,
        agent: None,
    }));
    let Some(result::Value::Terminal(terminal)) = client.call(create).await.expect("terminal.create").value else { panic!("terminal") };
    assert!(terminal.agent_session_id.is_some(), "a claude pane declares its session");
    terminal
}

fn prompt(id: &str, text: &str) -> serde_json::Value {
    json!({"type":"user","promptId":id,"promptSource":"typed","uuid":format!("u-{id}"),"timestamp":"2026-10-06T10:00:00Z","message":{"role":"user","content":text}})
}

fn reply(uuid: &str, text: &str) -> serde_json::Value {
    json!({"type":"assistant","uuid":uuid,"timestamp":"2026-10-06T10:00:01Z","message":{"content":[{"type":"text","text":text}],"stop_reason":"end_turn"}})
}

fn append(path: &Path, line: serde_json::Value) {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
    writeln!(file, "{line}").unwrap();
}

/// Where claude would write the pane's transcript: its config dir's project
/// directory for the worktree. A runtime with an explicit root reads the config
/// dir under its own `home`, not `CLAUDE_CONFIG_DIR` (ov-937).
fn transcript(dir: &Path, worktree: &pb::Worktree, terminal: &pb::Terminal) -> PathBuf {
    let path = std::fs::canonicalize(worktree.worktree_path.as_deref().expect("host_admin sees paths")).unwrap();
    let slug = farcooler_core::session_log::claude_slug(&path.to_string_lossy());
    let project = dir.join("home/.claude/projects").join(slug);
    std::fs::create_dir_all(&project).unwrap();
    project.join(format!("{}.jsonl", terminal.agent_session_id.as_deref().unwrap()))
}

async fn page<R, W>(client: &Client<R, W>, terminal: &pb::Terminal, before: Option<u64>, limit: u32) -> pb::AgentRowPage
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let payload = request::Payload::AgentRowsPage(pb::AgentRowsPage { terminal_id: terminal.id.clone(), before, limit, hint_rows: true, agent_id: String::new() });
    let result::Value::AgentRowPage(page) = call(client, "agent.rows", payload).await else { panic!("agent.rows") };
    page
}

async fn follow<R, W>(client: &Client<R, W>, terminal: &pb::Terminal, epoch: u64, after_rev: u64, wait_ms: u32) -> pb::AgentRowChanges
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let payload = request::Payload::AgentRowsFollow(pb::AgentRowsFollow { terminal_id: terminal.id.clone(), epoch, after_rev, wait_ms, hint_rows: true, agent_id: String::new() });
    let result::Value::AgentRowChanges(changes) = call(client, "agent.rows_follow", payload).await else { panic!("agent.rows_follow") };
    changes
}

fn ids(page: &pb::AgentRowPage) -> Vec<String> {
    page.rows.iter().map(|r| r.id.clone()).collect()
}

/// One transport's whole contract: page back, follow an append (with a
/// second call answered while the follow is held), and return the epoch.
async fn the_contract<R, W>(name: &str, client: &Client<R, W>, terminal: &pb::Terminal, path: &Path, n: u32) -> u64
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let newest = page(client, terminal, None, 2).await;
    assert_eq!(newest.rows.len(), 2, "{name}: {newest:?}");
    assert!(newest.more_before, "{name}");
    let older = page(client, terminal, Some(newest.rows[0].ord), 100).await;
    assert!(!older.rows.is_empty() && !older.more_before, "{name}: {older:?}");
    assert_eq!(older.rows.last().unwrap().ord + 1, newest.rows[0].ord, "{name}: pages abut");
    let row: serde_json::Value = serde_json::from_str(&older.rows[0].row_json).unwrap();
    assert_eq!(row["id"], "turn:p1", "{name}: the oldest row is the first prompt: {row}");
    assert_eq!(row["kind"]["Turn"]["prompt"], "Tidy the parser.", "{name}");

    // A follow held with nothing to say holds only itself: a page, and
    // another pane's follow, answer meanwhile (ov-372 review: one held
    // follow used to stall every untargeted call on the connection).
    let lonely = async {
        let nothing = follow(client, terminal, newest.epoch, newest.rev, 3_000).await;
        (nothing, Instant::now())
    };
    let beside = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let started = Instant::now();
        let again = page(client, terminal, None, 1).await;
        let other = follow(client, terminal, newest.epoch, 0, 0).await;
        assert_eq!(again.rows.len(), 1);
        assert!(!other.changes.is_empty(), "{name}: {other:?}");
        (started.elapsed(), Instant::now())
    };
    let held_since = Instant::now();
    let ((nothing, follow_returned), (quick, beside_returned)) = tokio::join!(lonely, beside);
    assert!(nothing.changes.is_empty(), "{name}: {nothing:?}");
    assert!(held_since.elapsed() >= Duration::from_millis(2_500), "{name}: the follow wasn't held");
    // Measured against the held follow's own return, not a wall-clock
    // budget: a busy machine slows both, but only a stall puts the beside
    // calls after the follow (ov-665).
    assert!(beside_returned < follow_returned, "{name}: a page and a follow waited behind a held follow: took {quick:?}, finished {:?} after the follow returned", beside_returned.saturating_duration_since(follow_returned));

    let id = format!("p-{name}-{n}");
    let writer = {
        let (path, id) = (path.to_path_buf(), id.clone());
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            append(&path, prompt(&id, "And the lexer."));
        })
    };
    // The longest hold the daemon grants (`rpc_rows::MAX_WAIT`). FSEvents
    // drops whole writes in spells under load (ov-666), and then the follow
    // reads the file itself within `CATCH_UP`, 1 s (ov-674); before that, the
    // pane's watcher tick was the only reader, up to 19 s apart under a full
    // parallel run. Which path woke it is session_projectors' follow tests'
    // to say. A follow that is never woken returns nothing at its deadline,
    // and fails below.
    let held = follow(client, terminal, newest.epoch, newest.rev, 25_000);
    // The connection is not held up by a follow waiting on it.
    let meanwhile = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let started = Instant::now();
        let again = page(client, terminal, None, 1).await;
        assert_eq!(again.rows.len(), 1);
        started.elapsed()
    };
    let (changes, quick) = tokio::join!(held, meanwhile);
    assert!(quick < Duration::from_secs(2), "{name}: a page waited behind the follow: {quick:?}");
    writer.await.unwrap();
    assert!(!changes.reset, "{name}: {changes:?}");
    let insert = changes.changes.iter().find(|c| c.id == format!("turn:{id}")).unwrap_or_else(|| panic!("{name}: {changes:?}"));
    assert_eq!(insert.kind, AgentRowChangeKind::Insert as i32);
    assert!(insert.row.is_some());
    assert!(changes.rev > newest.rev);
    newest.epoch
}

#[tokio::test]
async fn rows_page_follow_and_survive_a_restart_on_every_transport() {
    let dir = tempfile::tempdir().unwrap();
    let mut first = daemon(dir.path()).await;
    let mut client = socket(dir.path()).await;
    assert!(client.server_hello().capabilities.iter().any(|c| c == "agent_rows"), "offered where served");
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_claude_pane(&mut client, &worktree).await;
    let path = transcript(dir.path(), &worktree, &terminal);
    append(&path, prompt("p1", "Tidy the parser."));
    append(&path, reply("a1", "Tidied."));
    append(&path, prompt("p2", "Now the tests."));
    append(&path, reply("a2", "Green."));

    let socket_epoch = the_contract("socket", &client, &terminal, &path, 1).await;
    let (_relay, relayed) = spawn(dir.path()).await;
    let relayed_epoch = the_contract("stdio", &relayed, &terminal, &path, 1).await;
    assert_eq!(socket_epoch, relayed_epoch, "one projection, whichever way it is reached");
    let before = page(&client, &terminal, None, 100).await;
    drop((client, relayed));

    // The daemon goes; its tmux server and the pane stay, as in an upgrade.
    first.child.kill().await.unwrap();
    let _second = daemon(dir.path()).await;
    let client = socket(dir.path()).await;
    let after = page(&client, &terminal, None, 100).await;
    assert_eq!(ids(&after), ids(&before), "the same rows by id, rebuilt from the file");
    assert_ne!(after.epoch, before.epoch, "a new projection");
    let stale = follow(&client, &terminal, before.epoch, before.rev, 0).await;
    assert!(stale.reset, "a follower from before the restart pages again: {stale:?}");

    the_contract("socket after restart", &client, &terminal, &path, 2).await;
    let (_relay, relayed) = spawn(dir.path()).await;
    the_contract("stdio after restart", &relayed, &terminal, &path, 2).await;
}

/// A subagent's own rows (ov-453): its file beside the pane's, read as a
/// conversation of its own, paged and followed by its `agentId`, and an id
/// that would reach outside that folder refused.
#[tokio::test]
async fn a_subagents_own_rows_page_and_follow_by_its_id() {
    let dir = tempfile::tempdir().unwrap();
    let _daemon = daemon(dir.path()).await;
    let mut client = socket(dir.path()).await;
    assert!(client.server_hello().capabilities.iter().any(|c| c == "subagent_rows"), "offered with agent_rows");
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_claude_pane(&mut client, &worktree).await;
    let path = transcript(dir.path(), &worktree, &terminal);
    append(&path, prompt("p1", "Look into it."));
    let session = path.file_stem().unwrap().to_string_lossy().into_owned();
    let subs = path.with_file_name(&session).join("subagents");
    std::fs::create_dir_all(&subs).unwrap();
    let own = subs.join("agent-a1.jsonl");
    append(&own, prompt("s1", "Find the parser."));

    let ask = |agent: &str, before: Option<u64>| {
        request::Payload::AgentRowsPage(pb::AgentRowsPage { terminal_id: terminal.id.clone(), before, limit: 0, hint_rows: true, agent_id: agent.into() })
    };
    let result::Value::AgentRowPage(page) = call(&client, "agent.rows", ask("a1", None)).await else { panic!("agent.rows") };
    let first: serde_json::Value = serde_json::from_str(&page.rows[0].row_json).unwrap();
    assert_eq!(first["kind"]["Turn"]["prompt"], "Find the parser.", "the agent's task, not the pane's prompt: {first}");

    let writer = {
        let own = own.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            append(&own, reply("r1", "Found it."));
        })
    };
    let payload = request::Payload::AgentRowsFollow(pb::AgentRowsFollow {
        terminal_id: terminal.id.clone(),
        epoch: page.epoch,
        after_rev: page.rev,
        wait_ms: 10_000,
        hint_rows: true,
        agent_id: "a1".into(),
    });
    let result::Value::AgentRowChanges(changes) = call(&client, "agent.rows_follow", payload).await else { panic!("follow") };
    writer.await.unwrap();
    assert!(changes.changes.iter().any(|c| c.id.starts_with("prose:r1")), "{changes:?}");

    let mut req = call_named("agent.rows");
    req.payload = Some(ask("../../x", None));
    match client.call_with(req, Default::default()).await {
        Err(farcooler_transport::ClientError::Daemon { code, .. }) => assert_eq!(code, pb::ErrorCode::InvalidArgument as i32),
        other => panic!("{other:?}"),
    }
}

/// With no flag and nothing in config.toml the capability is offered, over
/// the socket and the relayed stdio, and the methods are served (ov-830):
/// a terminal the runner doesn't have is not found, not unsupported.
#[tokio::test]
async fn with_no_flag_rows_are_offered_and_served() {
    let dir = tempfile::tempdir().unwrap();
    // Its own config.toml, which says nothing: this Mac's may still hold
    // the old `[agents] projector` (ov-372), which nothing reads now.
    let config = dir.path().join("config.toml").to_string_lossy().into_owned();
    let _daemon = common::listening_daemon_with_env(dir.path(), &[("FARCOOLER_CONFIG", &config)]).await;
    let client = socket(dir.path()).await;
    assert!(client.server_hello().capabilities.iter().any(|c| c == "agent_rows"), "offered");
    assert!(client.server_hello().capabilities.iter().any(|c| c == "subagent_rows"), "and a subagent's");
    let (_relay, relayed) = spawn(dir.path()).await;
    assert!(relayed.server_hello().capabilities.iter().any(|c| c == "agent_rows"));
    let mut req = call_named("agent.rows");
    req.payload = Some(request::Payload::AgentRowsPage(pb::AgentRowsPage { terminal_id: uuid::Uuid::now_v7().as_bytes().to_vec().into(), before: None, limit: 0, hint_rows: false, agent_id: String::new() }));
    match client.call_with(req, Default::default()).await {
        Err(farcooler_transport::ClientError::Daemon { code, .. }) => assert_eq!(code, pb::ErrorCode::NotFound as i32),
        other => panic!("{other:?}"),
    }
}

/// Measured, not asserted (`--ignored`): record-to-follow latency over 100
/// appends on the socket, and the cost of attaching to a 50,000-row session.
#[tokio::test]
#[ignore = "a measurement; run with --ignored --nocapture"]
async fn measure_follow_latency_and_attach_cost() {
    let dir = tempfile::tempdir().unwrap();
    let _daemon = daemon(dir.path()).await;
    let mut client = socket(dir.path()).await;
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_claude_pane(&mut client, &worktree).await;
    let path = transcript(dir.path(), &worktree, &terminal);
    append(&path, prompt("p0", "Start."));
    let first = page(&client, &terminal, None, 100).await;
    let (epoch, mut rev) = (first.epoch, first.rev);
    let mut lat = Vec::new();
    for n in 0..100 {
        let id = format!("m{n}");
        let writer = {
            let (path, id) = (path.clone(), id.clone());
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                append(&path, prompt(&id, "next"));
                Instant::now()
            })
        };
        let mut found = None;
        while found.is_none() {
            let changes = follow(&client, &terminal, epoch, rev, 5_000).await;
            rev = changes.rev.max(rev);
            if changes.changes.iter().any(|c| c.id == format!("turn:{id}")) {
                found = Some(Instant::now());
            }
        }
        lat.push(found.unwrap().duration_since(writer.await.unwrap()));
    }
    lat.sort();
    println!("record-to-follow over 100 appends: p50 {:?}, p95 {:?}, max {:?}", lat[49], lat[94], lat[99]);

    // 25,000 turns of a prompt and a reply: 50,000 rows.
    let other = a_claude_pane(&mut client, &worktree).await;
    let big = transcript(dir.path(), &worktree, &other);
    let mut text = String::new();
    for n in 0..25_000 {
        text.push_str(&format!("{}\n{}\n", prompt(&format!("b{n}"), "Another small change, please."), reply(&format!("r{n}"), "Done: one line moved.")));
    }
    std::fs::write(&big, &text).unwrap();
    let started = Instant::now();
    let attach = page(&client, &other, None, 0).await;
    let cold = started.elapsed();
    let started = Instant::now();
    let warm_page = page(&client, &other, None, 0).await;
    let warm = started.elapsed();
    let bytes: usize = warm_page.rows.iter().map(|r| r.row_json.len()).sum();
    println!(
        "attach to a 50,000-row session ({} MB): first page {:?} (rebuild), then {:?}; {} rows, {} bytes of rows",
        text.len() / 1_000_000,
        cold,
        warm,
        attach.rows.len(),
        bytes
    );
}

/// Over the wire, `terminal.tell` still reaches only an orchestrator, and
/// `terminal.compose` any claude pane (ov-372 review: the method check in
/// `rpc.rs` could open `tell` to workers with every test green). The stub
/// in the pane is no proven agent, so compose is refused by the gate,
/// which is past the check this pins.
#[tokio::test]
async fn tell_refuses_a_worker_and_compose_takes_it_to_the_gate() {
    let dir = tempfile::tempdir().unwrap();
    let _daemon = daemon(dir.path()).await;
    let mut client = socket(dir.path()).await;
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_claude_pane(&mut client, &worktree).await;
    let said = |method: &'static str| {
        let mut req = call_named(method);
        req.target_resource_id = Some(terminal.id.clone());
        req.payload = Some(request::Payload::AgentPrompt(pb::AgentPrompt {
            terminal_id: terminal.id.clone(),
            blocks: vec![pb::AgentPromptBlock { content: Some(pb::agent_prompt_block::Content::Text("carry on".into())) }],
            hold_behind_dialog: false,
            pastes: None, over_draft: None,
        }));
        let client = &client;
        async move {
            match client.call_with(req, Default::default()).await {
                Err(farcooler_transport::ClientError::Daemon { code, what, .. }) => (code, what),
                other => panic!("{method}: {other:?}"),
            }
        }
    };
    let (code, what) = said("terminal.tell").await;
    assert_eq!((code, what.as_str()), (pb::ErrorCode::InvalidArgument as i32, "terminal"), "tell to a worker");
    let (code, what) = said("terminal.compose").await;
    assert_ne!(what, "terminal", "compose refused as tell is: {code}");
    assert_eq!(code, pb::ErrorCode::ResourceConflict as i32, "compose reached the gate: {what}");
}

/// A prompt's images (ov-454): named on its turn row by type alone, and
/// served by `agent.image` a piece at a time from the transcript, over the
/// socket and relayed `--stdio` alike; and again after a restart, from the
/// projection rebuilt from the file.
#[tokio::test]
async fn a_prompts_image_comes_back_whole_in_pieces_on_every_transport() {
    let dir = tempfile::tempdir().unwrap();
    let mut first = daemon(dir.path()).await;
    let mut client = socket(dir.path()).await;
    assert!(client.server_hello().capabilities.iter().any(|c| c == "agent_images"), "offered where served");
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_claude_pane(&mut client, &worktree).await;
    let path = transcript(dir.path(), &worktree, &terminal);
    // Past two pieces, so the pieces are counted, not one answer.
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.extend((0..(farcooler_protocol::MAX_AGENT_IMAGE_CHUNK * 2 + 1234)).map(|i| (i % 251) as u8));
    let mut with_image = prompt("p1", "");
    with_image["imagePasteIds"] = json!([3]);
    with_image["message"]["content"] = json!([
        {"type":"text","text":"What's wrong here? [Image #3]"},
        {"type":"image","source":{"type":"base64","media_type":"image/png","data":farcooler_core::base64::encode(&png)}},
    ]);
    append(&path, prompt("p0", "First."));
    append(&path, with_image);
    append(&path, reply("a1", "A typo."));

    async fn whole<R, W>(client: &Client<R, W>, terminal: &pb::Terminal) -> (String, Vec<u8>, usize)
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        let page = page(client, terminal, None, 100).await;
        let row = page.rows.iter().find(|r| r.id == "turn:p1").expect("the turn");
        let row: serde_json::Value = serde_json::from_str(&row.row_json).unwrap();
        assert_eq!(row["kind"]["Turn"]["images"], json!([{ "mime": "image/png" }]), "{row}");
        let (mut bytes, mut pieces) = (Vec::new(), 0);
        loop {
            let ask = pb::AgentImageRequest { terminal_id: terminal.id.clone(), row_id: "turn:p1".into(), index: 0, offset: bytes.len() as u64 };
            let result::Value::AgentImage(piece) = call(client, "agent.image", request::Payload::AgentImage(ask)).await else { panic!("agent.image") };
            assert_eq!(piece.offset, bytes.len() as u64);
            assert!(piece.chunk.len() <= farcooler_protocol::MAX_AGENT_IMAGE_CHUNK);
            bytes.extend_from_slice(&piece.chunk);
            pieces += 1;
            if bytes.len() as u64 >= piece.total_size {
                return (piece.mime_type, bytes, pieces);
            }
        }
    }

    let (mime, bytes, pieces) = whole(&client, &terminal).await;
    assert_eq!((mime.as_str(), pieces), ("image/png", 3));
    assert!(bytes == png, "the same bytes");
    let (_relay, relayed) = spawn(dir.path()).await;
    assert!(whole(&relayed, &terminal).await.1 == png, "relayed");

    // No such image: refused, not an empty answer.
    let ask = pb::AgentImageRequest { terminal_id: terminal.id.clone(), row_id: "turn:p0".into(), index: 0, offset: 0 };
    let mut req = call_named("agent.image");
    req.payload = Some(request::Payload::AgentImage(ask));
    assert!(client.call_with(req, Default::default()).await.is_err(), "a prompt with no image");
    drop((client, relayed));

    first.child.kill().await.unwrap();
    let _second = daemon(dir.path()).await;
    let client = socket(dir.path()).await;
    assert!(whole(&client, &terminal).await.1 == png, "after a restart");
}

/// A file the agent sent (ov-1509): named on its `SendUserFile` row without
/// its path, and served by `agent.file` a piece at a time, over the socket
/// and relayed `--stdio` alike. Only what was sent: nothing for a row that
/// sent nothing, an index past its files, or a file changed since.
#[tokio::test]
async fn a_sent_file_comes_back_whole_in_pieces_and_nothing_else_does() {
    let dir = tempfile::tempdir().unwrap();
    let _daemon = daemon(dir.path()).await;
    let mut client = socket(dir.path()).await;
    assert!(client.server_hello().capabilities.iter().any(|c| c == "agent_files"), "offered where served");
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_claude_pane(&mut client, &worktree).await;
    let path = transcript(dir.path(), &worktree, &terminal);
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.extend((0..(farcooler_protocol::MAX_AGENT_IMAGE_CHUNK * 2 + 1234)).map(|i| (i % 251) as u8));
    let capture = std::fs::canonicalize(dir.path()).unwrap().join("capture.png");
    std::fs::write(&capture, &png).unwrap();
    append(&path, prompt("p1", "Show me."));
    append(&path, json!({"type":"assistant","uuid":"a1","timestamp":"2026-11-27T10:00:01.000Z","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"t1","name":"SendUserFile","input":{"files":[capture]}}]}}));
    append(&path, json!({"type":"user","uuid":"r1","timestamp":"2026-11-27T10:00:02.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"1 file delivered to user."}]},
        "toolUseResult":{"attachments":[{"path":capture,"size":png.len(),"isImage":true}]}}));

    fn ask(terminal: &pb::Terminal, row: &str, index: u32, offset: u64) -> pb::Request {
        let mut req = call_named("agent.file");
        req.payload = Some(request::Payload::AgentFile(pb::AgentFileRequest { terminal_id: terminal.id.clone(), row_id: row.into(), index, offset, agent_id: String::new() }));
        req
    }
    async fn whole<R, W>(client: &Client<R, W>, terminal: &pb::Terminal) -> (String, Vec<u8>, usize)
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        let page = page(client, terminal, None, 100).await;
        let row = page.rows.iter().find(|r| r.id == "tool:t1").expect("the send");
        let row: serde_json::Value = serde_json::from_str(&row.row_json).unwrap();
        assert_eq!(row["kind"]["Tool"]["sent"]["files"][0]["name"], "capture.png", "{row}");
        assert!(row["kind"]["Tool"]["sent"]["files"][0].get("path").is_none(), "{row}");
        let (mut bytes, mut pieces) = (Vec::new(), 0);
        loop {
            let answer = client.call_with(ask(terminal, "tool:t1", 0, bytes.len() as u64), Default::default()).await.expect("agent.file");
            let Some(result::Value::AgentFile(piece)) = answer.value else { panic!("agent.file") };
            assert_eq!(piece.offset, bytes.len() as u64);
            assert!(piece.chunk.len() <= farcooler_protocol::MAX_AGENT_IMAGE_CHUNK);
            bytes.extend_from_slice(&piece.chunk);
            pieces += 1;
            if bytes.len() as u64 >= piece.total_size {
                return (piece.mime_type, bytes, pieces);
            }
        }
    }

    let (mime, bytes, pieces) = whole(&client, &terminal).await;
    assert_eq!((mime.as_str(), pieces), ("image/png", 3));
    assert!(bytes == png, "the same bytes");
    let (_relay, relayed) = spawn(dir.path()).await;
    assert!(whole(&relayed, &terminal).await.1 == png, "relayed");

    for (row, index) in [("tool:t1", 1), ("turn:p1", 0), ("tool:nothing", 0), ("/etc/passwd", 0)] {
        assert!(client.call_with(ask(&terminal, row, index, 0), Default::default()).await.is_err(), "{row} {index}");
    }
    std::fs::write(&capture, b"something else now").unwrap();
    assert!(client.call_with(ask(&terminal, "tool:t1", 0, 0), Default::default()).await.is_err(), "changed since it was sent");
}

/// The same as `a_device_holding_hundreds_of_follows_is_still_cut_off_at_once`,
/// against the daemon proper with its own runtimes (ov-2162). Whether this
/// caller may revoke isn't asked, only that it hears back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_follows_hold_up_no_other_connection_of_the_daemon() {
    let dir = tempfile::tempdir().unwrap();
    let _daemon = daemon(dir.path()).await;
    let mut client = socket(dir.path()).await;
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = std::sync::Arc::new(a_claude_pane(&mut client, &worktree).await);
    append(&transcript(dir.path(), &worktree, &terminal), prompt("p1", "Tidy the parser."));
    let newest = page(&client, &terminal, None, 1).await;

    // As many as one connection runs at once, on enough of them to pass every place there is.
    const IN_FLIGHT: usize = 32;
    let mut held = tokio::task::JoinSet::new();
    for _ in 0..14 {
        let follower = std::sync::Arc::new(socket(dir.path()).await);
        for _ in 0..IN_FLIGHT {
            let (follower, terminal) = (follower.clone(), terminal.clone());
            held.spawn(async move { follow(&follower, &terminal, newest.epoch, newest.rev, 25_000).await });
        }
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(held.try_join_next().is_none(), "the follows are held");

    let mut revoke = call_named("client.revoke");
    revoke.payload = Some(request::Payload::ClientRevoke(pb::ClientRevoke { client_id: "nobody".into(), with_added: false }));
    for req in [call_named("daemon.version"), call_named("worktree.list"), revoke] {
        let (method, asked) = (req.method.clone(), Instant::now());
        let other = socket(dir.path()).await;
        let answer = other.call_with(req, Default::default()).await;
        assert!(matches!(answer, Ok(_) | Err(farcooler_transport::ClientError::Daemon { .. })), "{method}: {answer:?}");
        assert!(asked.elapsed() < Duration::from_secs(1), "{method} took {:?}", asked.elapsed());
    }
    held.abort_all();
}
