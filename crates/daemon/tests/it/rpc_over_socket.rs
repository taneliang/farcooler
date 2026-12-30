//! The daemon as a client actually meets it: a real Unix socket, the real
//! dispatch table, the real store.
//!
//! The unit tests around `rpc` prove the scope table in isolation. This proves
//! the thing those tests cannot: that a request crossing the wire reaches the
//! service, that a result comes back shaped as the client expects, and that a
//! refusal arrives as a specific code rather than a dropped connection.
//!
//! tmux is not required. Every method here reads or writes durable intent; the
//! ones that need a live pane are covered by `crates/tmux`'s live tests.

use std::sync::Arc;

use farcooler_daemon::{rpc::RpcFactory, service::Service};
use farcooler_protocol::v1::{ErrorCode, Scope, request, result};
use farcooler_transport::{Client, ClientError, HandshakeConfig, Peer, UnixListenerServer, request};

/// A daemon on a private socket with a private database.
///
/// The service is opened at an EXPLICIT directory, never through
/// `FARCOOLER_HOME`. The environment is process-global and these tests run in
/// parallel, so routing through it would have each test reading whichever
/// database the most recent `start()` happened to point at — which is exactly
/// the failure this harness produced the first time it was written.
struct Harness {
    _dir: tempfile::TempDir,
    socket: std::path::PathBuf,
    /// Held for the test's life. See `TMUX_SERVERS`.
    _permit: tokio::sync::OwnedSemaphorePermit,
    /// The private tmux socket this harness started a server on.
    tmux_socket: String,
    /// Held so a test can subscribe to what the RPC layer broadcasts.
    ///
    /// The harness server does not stream events to clients, so a test that
    /// cares whether a mutation ANNOUNCED — rather than merely succeeding —
    /// listens here instead.
    watcher: Arc<farcooler_daemon::watch::Watcher>,
    /// The scratch `authorized_keys` this harness's daemon enrolls into.
    ///
    /// Per harness, and never the real one. `client.enroll` writes SSH keys, so
    /// a test that reached the developer's own file would be a test that can
    /// lock them out of their own machine — and an environment variable would
    /// not help, because the environment is process-global and these tests run
    /// in parallel.
    authorized_keys: std::path::PathBuf,
}

/// Take the tmux server down with the test that started it.
///
/// Every harness starts its own server and nothing used to stop it, so a suite
/// run left one behind per tmux-using test. They accumulate across runs — a few
/// hundred after an afternoon — and eventually new ones stop starting, at which
/// point `terminal.create` fails with `tmux is unavailable` and the suite appears
/// to have broken in whichever test drew the short straw.
///
/// Synchronous because `Drop` is: it is one `kill-server` against a socket
/// nothing else uses.
impl Drop for Harness {
    fn drop(&mut self) {
        farcooler_tmux::reap_server(&self.tmux_socket);
    }
}

/// How many of these tests may own a live tmux server at once.
///
/// Every harness starts its OWN server, on its own socket, which is what keeps
/// them isolated. Starting twenty at the same instant is a different matter: the
/// ones that lose the race get `tmux is unavailable` from a server that has not
/// finished coming up, and the failure lands on whichever test happened to be
/// unlucky — so the suite failed somewhere different every run and looked like a
/// bug in the code under test.
///
/// Four is enough to keep the suite quick and few enough that none of them
/// starve.
static TMUX_SERVERS: std::sync::LazyLock<Arc<tokio::sync::Semaphore>> =
    std::sync::LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(4)));

/// How long a test waits for something the daemon or a pane does: an event,
/// a screen. Each wait returns the moment it happens; this bounds a loaded
/// machine, where a few seconds failed tests whose tmux was merely slow
/// (ov-547).
const PATIENCE: std::time::Duration = std::time::Duration::from_secs(60);

async fn start(scope: Scope) -> Harness {
    let permit = TMUX_SERVERS.clone().acquire_owned().await.expect("permit");
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("farcoolerd.sock");
    // The `.ssh` inside it is created by the write itself, at 0700 — what is
    // needed here is the directory ABOVE it, which the writer anchors to.
    let home = dir.path().join("home");
    std::fs::create_dir(&home).unwrap();
    let authorized_keys = home.join(".ssh").join("authorized_keys");
    // The daemon's library, without cfg(test): stub every agent launch and
    // refuse a real one (`agent_program`).
    farcooler_daemon::service::stub_agents_in_this_process();
    let service = Arc::new(
        Service::open_in(dir.path().to_path_buf())
            .await
            .expect("service")
            .enrolling_into(authorized_keys.clone()),
    );
    let tmux_socket = service.tmux.socket().to_string();
    let server = UnixListenerServer::bind(&socket).expect("bind");

    // The watcher is constructed but not run: these tests are about dispatch,
    // and a sampling loop would make them race a tmux that may not be there.
    let watcher = farcooler_daemon::watch::Watcher::new(service.clone());

    let observed = watcher.clone();
    tokio::spawn(async move {
        // Every connection to this harness gets the scope the test asked for,
        // and names no device — which is what a local caller is. Nothing here
        // sends a preamble; that is the stdio relay's business, and
        // `a_relayed_session_keeps_its_scope.rs` and
        // `revocation_closes_what_it_revoked.rs` cover it.
        //
        // The daemon's own `RpcFactory`, not a stand-in: a second handler here
        // would be a second answer about what a connection is, and these tests
        // would stop covering the one the daemon actually serves.
        let _ = server
            .serve(move |_| {
                Some((
                    HandshakeConfig { daemon_version: "test".into() },
                    // Nothing waits on this stop signal: the test server has no
                    // process to end, and `daemon.shutdown` is exercised where
                    // it matters — against a real daemon, by `daemon ensure`.
                    RpcFactory::new(
                        service.clone(),
                        watcher.clone(),
                        Arc::new(tokio::sync::Notify::new()),
                        Peer { client_id: None, scope },
                    ),
                ))
            })
            .await;
    });

    // The listener is bound before serve() is spawned, so a connect cannot race
    // it — but give the task a turn so the first accept is already pending.
    tokio::task::yield_now().await;
    Harness { _dir: dir, socket, _permit: permit, tmux_socket, watcher: observed, authorized_keys }
}

async fn connect(h: &Harness) -> Client<
    tokio::net::unix::OwnedReadHalf,
    tokio::net::unix::OwnedWriteHalf,
> {
    Client::connect(&h.socket, "test-client", "0.0.0").await.expect("connect")
}

/// A registered repository with one empty commit, ready to branch from.
///
/// The `TempDir` comes back with it and must be held: dropping it deletes the
/// repository out from under the daemon, which turns a later assertion into a
/// confusing `worktree_missing` rather than the thing being tested.
async fn registered_repository(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
) -> (tempfile::TempDir, bytes::Bytes) {
    let dir = tempfile::tempdir().unwrap();
    let repo_path = dir.path().join("demo");
    std::fs::create_dir(&repo_path).unwrap();
    for args in [
        vec!["init", "-q", "."],
        vec!["config", "user.email", "t@example.com"],
        vec!["config", "user.name", "t"],
        vec!["config", "commit.gpgsign", "false"],
        vec!["commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo_path)
            .status()
            .unwrap();
    }

    let mut add = request("repository_root.add");
    add.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: dir.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    client.call(add).await.expect("repository_root.add");

    let mut register = request("repository.register");
    register.payload = Some(request::Payload::RepositoryRegister(
        farcooler_protocol::v1::RepositoryRegister {
            relative_path: repo_path.to_string_lossy().into_owned(),
        },
    ));
    let result = client.call(register).await.expect("repository.register");
    let Some(result::Value::Repository(repository)) = result.value else {
        panic!("wrong result")
    };
    (dir, repository.id)
}

/// Every terminal the daemon knows about, whichever worktree it belongs to.
///
/// `Worktree` carries no terminals of its own — they are a separate list — so
/// asserting that a worktree opened with one means asking for them.
async fn terminals(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
) -> Vec<farcooler_protocol::v1::Terminal> {
    let result = client.call(request("terminal.list")).await.expect("terminal.list");
    let Some(result::Value::TerminalList(list)) = result.value else { panic!("wrong result") };
    list.items
}

/// Every worktree the daemon knows about, in the order it lists them.
async fn worktrees(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
) -> Vec<farcooler_protocol::v1::Worktree> {
    let result = client.call(request("worktree.list")).await.expect("worktree.list");
    let Some(result::Value::WorktreeList(list)) = result.value else { panic!("wrong result") };
    list.items
}

/// Create a worktree, asking for `preset` in its opening terminal.
async fn create_worktree(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    repository: bytes::Bytes,
    task: &str,
    branch: &str,
    preset: &str,
) -> farcooler_protocol::v1::Worktree {
    let mut create = request("worktree.create");
    create.target_resource_id = Some(repository);
    create.payload = Some(request::Payload::WorktreeCreate(
        farcooler_protocol::v1::WorktreeCreate {
            task_name: task.into(),
            branch: branch.into(),
            base_revision: "HEAD".into(),
            terminal_preset: preset.into(),
            adopt_existing: false,
            fork_only: false,
            workspace_id: None,
        },
    ));
    let result = client.call(create).await.expect("worktree.create");
    let Some(result::Value::Worktree(ws)) = result.value else { panic!("wrong result") };
    ws
}

/// The order the daemon lists worktrees in is the order the user put them in,
/// it comes back over the wire, and it does not move on its own.
///
/// Over the socket rather than against the store, because what is being
/// guarded is the whole path: the query, the `ordinal` on the wire message, the
/// dispatch arm, and the announce that tells everybody else. Any one of those
/// missing leaves a drag that works until the next refresh.
#[tokio::test]
async fn worktrees_come_back_in_the_order_somebody_dragged_them_into() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository) = registered_repository(&mut client).await;

    // Created out of alphabetical order on purpose. Anything that fell back to
    // sorting by name — or to whatever the query plan yielded — would not
    // produce this sequence.
    let zebra =
        create_worktree(&mut client, repository.clone(), "zebra", "feat/zebra", "").await;
    let apple =
        create_worktree(&mut client, repository.clone(), "apple", "feat/apple", "").await;
    let mango = create_worktree(&mut client, repository, "mango", "feat/mango", "").await;

    let items = worktrees(&mut client).await;
    // The repository's own checkout is adopted by registration, so it is here
    // too; the three created after it follow in creation order.
    let names: Vec<_> = items.iter().map(|w| w.task_name.clone()).collect();
    let created: Vec<_> =
        names.iter().filter(|n| ["zebra", "apple", "mango"].contains(&n.as_str())).collect();
    assert_eq!(created, ["zebra", "apple", "mango"], "a new worktree lands at the end");

    // Ranks are on the wire, distinct, and ascending down the list.
    let ranks: Vec<u32> = items.iter().map(|w| w.ordinal).collect();
    assert!(
        ranks.windows(2).all(|w| w[0] < w[1]),
        "every card has its own rank and the list is in it: {ranks:?}"
    );

    // Drag: mango to the front of the three, zebra to the back.
    let mut reorder = request("worktree.reorder");
    reorder.payload = Some(request::Payload::WorktreeReorder(
        farcooler_protocol::v1::WorktreeReorder {
            worktree_ids: vec![mango.id.clone(), apple.id.clone(), zebra.id.clone()],
        },
    ));
    let mut events = h.watcher.subscribe();
    client.call(reorder).await.expect("worktree.reorder");

    let names: Vec<_> = worktrees(&mut client)
        .await
        .into_iter()
        .map(|w| w.task_name)
        .filter(|n| ["zebra", "apple", "mango"].contains(&n.as_str()))
        .collect();
    assert_eq!(names, ["mango", "apple", "zebra"], "the runner kept the order it was given");

    // And said so, which is the half a client cannot see in its own reply:
    // without this every OTHER connected client draws the old order until the
    // reconciler's next backstop pass, five minutes later.
    let announced = tokio::time::timeout(PATIENCE, async {
        loop {
            let event = events.recv().await.expect("the watcher is alive");
            if matches!(
                event.payload,
                Some(farcooler_protocol::v1::event::Payload::FleetChanged(_))
            ) {
                return;
            }
        }
    })
    .await;
    assert!(announced.is_ok(), "a reorder nobody is told about is a reorder only one client has");
}

/// Nonsense is refused with a code a client can act on, and nothing moves.
#[tokio::test]
async fn a_reorder_naming_something_that_is_not_a_worktree_is_refused_whole() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository) = registered_repository(&mut client).await;

    let one = create_worktree(&mut client, repository.clone(), "one", "feat/one", "").await;
    let two = create_worktree(&mut client, repository, "two", "feat/two", "").await;

    let mut reorder = request("worktree.reorder");
    reorder.payload = Some(request::Payload::WorktreeReorder(
        farcooler_protocol::v1::WorktreeReorder {
            worktree_ids: vec![
                two.id.clone(),
                one.id.clone(),
                bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()),
            ],
        },
    ));
    match client.call(reorder).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::NotFound as i32),
        other => panic!("expected NOT_FOUND, got {other:?}"),
    }

    let names: Vec<_> = worktrees(&mut client)
        .await
        .into_iter()
        .map(|w| w.task_name)
        .filter(|n| ["one", "two"].contains(&n.as_str()))
        .collect();
    assert_eq!(names, ["one", "two"], "half a reorder is a layout nobody chose");
}

#[tokio::test]
async fn creating_a_worktree_with_a_preset_opens_a_terminal_in_it() {
    // The review: "When a new worktree is created, it should just open a
    // terminal as well." Done here rather than in each client, because a
    // worktree with nothing running in it is a directory, and a rule
    // implemented three times is a rule three clients can disagree about.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository) = registered_repository(&mut client).await;

    let ws = create_worktree(&mut client, repository, "add auth", "feat/add-auth", "shell").await;

    let opened: Vec<_> =
        terminals(&mut client).await.into_iter().filter(|t| t.worktree_id == ws.id).collect();
    assert_eq!(opened.len(), 1, "the worktree came with a terminal");
    assert_eq!(opened[0].title, "shell", "titled after the preset, as the CLI does");
}

#[tokio::test]
async fn creating_a_worktree_with_no_preset_opens_nothing() {
    // Empty means none, which is what keeps every existing caller's behavior
    // unchanged and gives `--no-terminal` something to mean: the task flow
    // creates its own agent terminal a moment later and must not also get a
    // shell it never asked for.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository) = registered_repository(&mut client).await;

    let ws = create_worktree(&mut client, repository, "add auth", "feat/add-auth", "").await;
    assert!(
        terminals(&mut client).await.iter().all(|t| t.worktree_id != ws.id),
        "nothing was asked for, so nothing was opened"
    );
}

#[tokio::test]
async fn removing_a_worktree_closes_the_terminals_in_it() {
    // The review: "Deleting a worktree should just automatically close existing
    // terminals." It used to refuse with RunningProcesses, and the Mac app
    // rendered that as "Stop the terminals in this workspace before removing
    // it" — telling the user to go and do by hand the thing they had asked for.
    //
    // The worktree here is clean, so no typed confirmation is needed. That a
    // DIRTY one still demands its name is covered by
    // `service::remove_worktree_tests::a_dirty_worktree_demands_the_name`.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository) = registered_repository(&mut client).await;

    let ws = create_worktree(&mut client, repository, "doomed", "feat/doomed", "shell").await;
    assert_eq!(
        terminals(&mut client).await.iter().filter(|t| t.worktree_id == ws.id).count(),
        1,
        "there has to be something to close for this to prove anything"
    );

    let mut remove = request("worktree.remove");
    remove.target_resource_id = Some(ws.id.clone());
    client.call(remove).await.expect("removal closes the terminals rather than refusing");

    assert!(
        terminals(&mut client).await.iter().all(|t| t.worktree_id != ws.id),
        "the terminal records went with the worktree"
    );
}

#[tokio::test]
async fn a_client_can_ask_the_daemon_what_it_is() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    assert_eq!(client.server_hello().daemon_version, "test");

    let result = client.call(request("daemon.version")).await.expect("daemon.version");
    let Some(result::Value::DaemonVersion(v)) = result.value else {
        panic!("expected a DaemonVersion, got {:?}", result.value);
    };
    assert!(v.protocol_versions.contains(&farcooler_protocol::PROTOCOL_VERSION));
    assert!(!v.capabilities.is_empty());
}

#[tokio::test]
async fn host_get_carries_this_machines_settings() {
    // The client applies the branch prefix — the composer shows you the branch
    // it is about to create, so a daemon-side prefix would make that preview a
    // lie — which means the client has to be told what it is. It rides
    // `host.get` rather than a call of its own because every client already
    // makes this one.
    //
    // Asserts the field is POPULATED, not what it contains. `load_branch_prefix`
    // reads the real `$HOME`, and this harness deliberately avoids
    // process-global environment (see `start`) because these tests run in
    // parallel. What the value should be for a given file is covered
    // hermetically by `config::branch_prefix_from`'s own tests.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let result = client.call(request("host.get")).await.expect("host.get");
    let Some(result::Value::Host(host)) = result.value else {
        panic!("expected a Host, got {:?}", result.value);
    };
    assert!(host.settings.is_some(), "a client cannot apply a prefix it was never sent");
    // And its database, so a client can tell that installing its own build
    // here would be a downgrade (ov-143). A fresh store is at this build's
    // schema and says how far back it can be read.
    assert_eq!(host.schema_version, farcooler_store::DatabaseSchema::here());
    assert!(host.compatible_down_to > 0 && host.compatible_down_to <= host.schema_version, "{host:?}");
}

#[tokio::test]
async fn listing_an_empty_host_returns_empty_lists_rather_than_an_error() {
    // A fresh install is not a failure, and a client that has to distinguish
    // "no worktrees" from "the call broke" will get it wrong.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let result = client.call(request("worktree.list")).await.expect("worktree.list");
    let Some(result::Value::WorktreeList(list)) = result.value else { panic!("wrong result") };
    assert!(list.items.is_empty());

    let result = client.call(request("terminal.list")).await.expect("terminal.list");
    let Some(result::Value::TerminalList(list)) = result.value else { panic!("wrong result") };
    assert!(list.items.is_empty());
}

#[tokio::test]
async fn a_read_scoped_client_is_refused_a_mutation_with_a_specific_code() {
    // The point of the scope table: the refusal must be actionable, not a
    // closed socket or a generic failure.
    let h = start(Scope::Read).await;
    let mut client = connect(&h).await;

    let mut req = request("repository.register");
    req.payload = Some(request::Payload::RepositoryRegister(
        farcooler_protocol::v1::RepositoryRegister { relative_path: "/".into() },
    ));

    match client.call(req).await {
        Err(ClientError::Daemon { code, retryable, .. }) => {
            assert_eq!(code, ErrorCode::ScopeDenied as i32);
            assert!(!retryable, "retrying a scope denial can never succeed");
        }
        other => panic!("expected a scope denial, got {other:?}"),
    }

    // And the connection survives it, so the client can carry on.
    assert!(client.call(request("daemon.version")).await.is_ok());
}

#[tokio::test]
async fn a_read_scoped_client_is_refused_the_admin_reads_too() {
    // Repository roots carry paths, so listing them is host_admin even though
    // it is a read.
    let h = start(Scope::Read).await;
    let mut client = connect(&h).await;

    match client.call(request("repository_root.list")).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::ScopeDenied as i32)
        }
        other => panic!("expected a scope denial, got {other:?}"),
    }
}

#[tokio::test]
async fn an_unknown_method_is_refused_rather_than_hanging() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    // `terminal.write` deliberately does not exist: terminal input is a frame
    // on the terminal channel, not a request. A client that tries it must find
    // out, not block.
    match client.call(request("terminal.write")).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::NotFound as i32),
        other => panic!("expected NOT_FOUND, got {other:?}"),
    }
}

#[tokio::test]
async fn a_mutation_without_its_target_is_refused() {
    // Every single-resource mutation is addressed by the envelope's target. A
    // missing one must not be treated as "any" or "the first".
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    match client.call(request("worktree.hide")).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::NotFound as i32),
        other => panic!("expected NOT_FOUND, got {other:?}"),
    }
}

#[tokio::test]
async fn adding_a_repository_root_persists_and_is_listed_back() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let repo = tempfile::tempdir().unwrap();
    let mut req = request("repository_root.add");
    req.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: repo.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));

    let result = client.call(req).await.expect("repository_root.add");
    let Some(result::Value::RepositoryRoot(root)) = result.value else { panic!("wrong result") };
    assert!(!root.id.is_empty());
    // host_admin, so the path comes back.
    assert!(root.display_path.is_some());

    let result = client.call(request("repository_root.list")).await.expect("list");
    let Some(result::Value::RepositoryRootList(list)) = result.value else { panic!("wrong result") };
    assert_eq!(list.items.len(), 1);
    assert_eq!(list.items[0].id, root.id);
}

#[tokio::test]
async fn a_second_client_sees_what_the_first_one_wrote() {
    // The reason the daemon exists: one owner of durable state, many clients.
    let h = start(Scope::HostAdmin).await;
    let mut first = connect(&h).await;

    let repo = tempfile::tempdir().unwrap();
    let mut req = request("repository_root.add");
    req.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: repo.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    first.call(req).await.expect("add");

    let mut second = connect(&h).await;
    let result = second.call(request("repository_root.list")).await.expect("list");
    let Some(result::Value::RepositoryRootList(list)) = result.value else { panic!("wrong result") };
    assert_eq!(list.items.len(), 1, "a separate connection must see the same state");
}

#[tokio::test]
async fn a_root_is_removed_only_with_its_exact_name() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let repo = tempfile::tempdir().unwrap();
    let name = repo.path().file_name().unwrap().to_string_lossy().into_owned();

    let mut add = request("repository_root.add");
    add.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: repo.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    let result = client.call(add).await.expect("add");
    let Some(result::Value::RepositoryRoot(root)) = result.value else { panic!("wrong result") };

    // The wrong name is refused. Removing a root revokes access to a whole
    // tree, so a near-miss must not go through.
    let mut wrong = request("repository_root.remove");
    wrong.target_resource_id = Some(root.id.clone());
    wrong.payload = Some(request::Payload::TypedConfirmation(
        farcooler_protocol::v1::TypedConfirmation { typed_confirmation: "nope".into() },
    ));
    match client.call(wrong).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::ConfirmationRequired as i32)
        }
        other => panic!("expected a confirmation refusal, got {other:?}"),
    }

    // Still there.
    let result = client.call(request("repository_root.list")).await.expect("list");
    let Some(result::Value::RepositoryRootList(list)) = result.value else { panic!("wrong result") };
    assert_eq!(list.items.len(), 1);

    let mut right = request("repository_root.remove");
    right.target_resource_id = Some(root.id.clone());
    right.payload = Some(request::Payload::TypedConfirmation(
        farcooler_protocol::v1::TypedConfirmation { typed_confirmation: name },
    ));
    client.call(right).await.expect("remove");

    let result = client.call(request("repository_root.list")).await.expect("list");
    let Some(result::Value::RepositoryRootList(list)) = result.value else { panic!("wrong result") };
    assert!(list.items.is_empty());

    // Nothing on disk was touched.
    assert!(repo.path().exists(), "removing a root must not delete anything");
}

#[tokio::test]
async fn removing_a_root_leaves_no_orphaned_repositories() {
    // A repository exists only as a member of a root. Leaving one behind would
    // strand a row pointing at a tree Far Cooler may no longer touch.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let dir = tempfile::tempdir().unwrap();
    let name = dir.path().file_name().unwrap().to_string_lossy().into_owned();
    let repo_path = dir.path().join("demo");
    std::fs::create_dir(&repo_path).unwrap();
    std::process::Command::new("git")
        .args(["init", "-q", "."])
        .current_dir(&repo_path)
        .status()
        .unwrap();

    let mut add = request("repository_root.add");
    add.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: dir.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    let result = client.call(add).await.expect("add");
    let Some(result::Value::RepositoryRoot(root)) = result.value else { panic!("wrong result") };

    let mut register = request("repository.register");
    register.payload = Some(request::Payload::RepositoryRegister(
        farcooler_protocol::v1::RepositoryRegister {
            relative_path: repo_path.to_string_lossy().into_owned(),
        },
    ));
    client.call(register).await.expect("register");

    let mut remove = request("repository_root.remove");
    remove.target_resource_id = Some(root.id.clone());
    remove.payload = Some(request::Payload::TypedConfirmation(
        farcooler_protocol::v1::TypedConfirmation { typed_confirmation: name },
    ));
    client.call(remove).await.expect("remove");

    let result = client.call(request("repository.list")).await.expect("list");
    let Some(result::Value::RepositoryList(list)) = result.value else { panic!("wrong result") };
    assert!(list.items.is_empty(), "the repository must go with its root");
}

#[tokio::test]
async fn a_root_with_worktrees_under_it_is_refused_with_an_actionable_reason() {
    // Not RUNNING_PROCESSES: nothing is running. The distinction matters
    // because the two have different remedies, and a client can only say
    // "remove the worktrees first" if it is told that is the problem.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let dir = tempfile::tempdir().unwrap();
    let name = dir.path().file_name().unwrap().to_string_lossy().into_owned();
    let repo_path = dir.path().join("demo");
    std::fs::create_dir(&repo_path).unwrap();
    for args in [
        vec!["init", "-q", "."],
        vec!["config", "user.email", "t@example.com"],
            vec!["config", "commit.gpgsign", "false"],
        vec!["config", "user.name", "t"],
        vec!["commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo_path)
            .status()
            .unwrap();
    }

    let mut add = request("repository_root.add");
    add.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: dir.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    let result = client.call(add).await.expect("add");
    let Some(result::Value::RepositoryRoot(root)) = result.value else { panic!("wrong result") };

    let mut register = request("repository.register");
    register.payload = Some(request::Payload::RepositoryRegister(
        farcooler_protocol::v1::RepositoryRegister {
            relative_path: repo_path.to_string_lossy().into_owned(),
        },
    ));
    let result = client.call(register).await.expect("register");
    let Some(result::Value::Repository(repository)) = result.value else { panic!("wrong result") };

    let mut create = request("worktree.create");
    create.target_resource_id = Some(repository.id.clone());
    create.payload = Some(request::Payload::WorktreeCreate(
        farcooler_protocol::v1::WorktreeCreate {
            task_name: "a task".into(),
            branch: "feat/x".into(),
            base_revision: "HEAD".into(),
            terminal_preset: String::new(),
            adopt_existing: false,
            fork_only: false,
            workspace_id: None,
        },
    ));
    client.call(create).await.expect("worktree.create");

    let mut remove = request("repository_root.remove");
    remove.target_resource_id = Some(root.id.clone());
    remove.payload = Some(request::Payload::TypedConfirmation(
        farcooler_protocol::v1::TypedConfirmation { typed_confirmation: name },
    ));
    match client.call(remove).await {
        Err(ClientError::Daemon { code, retryable, .. }) => {
            assert_eq!(code, ErrorCode::WorktreesExist as i32);
            assert!(!retryable, "retrying cannot help; the user has to act");
        }
        other => panic!("expected WORKTREES_EXIST, got {other:?}"),
    }
}

/// Regression for a bug the first cut of the reconciler introduced: since
/// registering a repository now auto-adopts its main checkout as a worktree
/// (see `crates/daemon/src/reconcile.rs`), that row's `is_main_checkout` flag
/// exempts it from `WorktreesExist` -- otherwise no root could ever be
/// removed again, because `worktree.remove_worktree` refuses the main
/// checkout on purpose. But the row still existed, and `terminals.worktree_id`
/// carries a foreign key with no `ON DELETE CASCADE`, so deleting the
/// repository underneath a surviving terminal row failed with a `ResourceConflict`
/// ("resource version is stale") -- a misleading error for what was actually a
/// constraint violation, and one that left the root permanently unremovable.
/// A dead terminal record -- created, then stopped -- must not be able to do
/// that: `remove_root` has to clear it along with everything else.
#[tokio::test]
async fn removing_a_root_survives_a_stopped_terminal_in_the_main_checkout() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let dir = tempfile::tempdir().unwrap();
    let name = dir.path().file_name().unwrap().to_string_lossy().into_owned();
    let repo_path = dir.path().join("demo");
    std::fs::create_dir(&repo_path).unwrap();
    for args in [
        vec!["init", "-q", "."],
        vec!["config", "user.email", "t@example.com"],
            vec!["config", "commit.gpgsign", "false"],
        vec!["config", "user.name", "t"],
        vec!["commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        std::process::Command::new("git").args(&args).current_dir(&repo_path).status().unwrap();
    }

    let mut add = request("repository_root.add");
    add.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: dir.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    let result = client.call(add).await.expect("add");
    let Some(result::Value::RepositoryRoot(root)) = result.value else { panic!("wrong result") };

    let mut register = request("repository.register");
    register.payload = Some(request::Payload::RepositoryRegister(
        farcooler_protocol::v1::RepositoryRegister {
            relative_path: repo_path.to_string_lossy().into_owned(),
        },
    ));
    let result = client.call(register).await.expect("register");
    let Some(result::Value::Repository(repository)) = result.value else { panic!("wrong result") };

    // `worktree.main` is gone -- the reconciler adopted the main checkout
    // the moment `repository.register` ran, synchronously. Find that row by
    // its worktree path rather than by a method that no longer exists; the
    // wire `Worktree` carries no `is_main_checkout` flag, only the path.
    let result = client.call(request("worktree.list")).await.expect("worktree.list");
    let Some(result::Value::WorktreeList(list)) = result.value else { panic!("wrong result") };
    let canonical_repo_path = repo_path.canonicalize().unwrap().to_string_lossy().into_owned();
    let worktree = list
        .items
        .into_iter()
        .find(|w| {
            w.worktree_path.as_deref() == Some(canonical_repo_path.as_str())
                && w.repository_id == repository.id
        })
        .expect("the reconciler must have adopted the main checkout");

    let terminal = a_terminal(&mut client, &worktree.id, "shell").await;
    let mut stop = request("terminal.stop");
    stop.target_resource_id = Some(terminal.id.clone());
    client.call(stop).await.expect("terminal.stop");

    let mut remove = request("repository_root.remove");
    remove.target_resource_id = Some(root.id.clone());
    remove.payload = Some(request::Payload::TypedConfirmation(
        farcooler_protocol::v1::TypedConfirmation { typed_confirmation: name },
    ));
    client.call(remove).await.expect("a stopped terminal's record must not block this");

    let result = client.call(request("repository.list")).await.expect("list");
    let Some(result::Value::RepositoryList(list)) = result.value else { panic!("wrong result") };
    assert!(
        list.items.is_empty(),
        "the repository, its main checkout and its terminal all go with the root"
    );
}

/// The other half of the fix above: a LIVE terminal is still somebody's work,
/// and must refuse the removal cleanly rather than either deleting its only
/// record or failing with the same unactionable `ResourceConflict` a dead one
/// used to produce. `RunningProcesses` is the existing vocabulary for exactly
/// this situation in `remove_terminal` and `remove_worktree`.
#[tokio::test]
async fn removing_a_root_is_refused_while_a_terminal_is_actually_running() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let dir = tempfile::tempdir().unwrap();
    let name = dir.path().file_name().unwrap().to_string_lossy().into_owned();
    let repo_path = dir.path().join("demo");
    std::fs::create_dir(&repo_path).unwrap();
    for args in [
        vec!["init", "-q", "."],
        vec!["config", "user.email", "t@example.com"],
            vec!["config", "commit.gpgsign", "false"],
        vec!["config", "user.name", "t"],
        vec!["commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        std::process::Command::new("git").args(&args).current_dir(&repo_path).status().unwrap();
    }

    let mut add = request("repository_root.add");
    add.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: dir.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    let result = client.call(add).await.expect("add");
    let Some(result::Value::RepositoryRoot(root)) = result.value else { panic!("wrong result") };

    let mut register = request("repository.register");
    register.payload = Some(request::Payload::RepositoryRegister(
        farcooler_protocol::v1::RepositoryRegister {
            relative_path: repo_path.to_string_lossy().into_owned(),
        },
    ));
    let result = client.call(register).await.expect("register");
    let Some(result::Value::Repository(repository)) = result.value else { panic!("wrong result") };

    // `worktree.main` is gone -- the reconciler adopted the main checkout
    // the moment `repository.register` ran, synchronously. Find that row by
    // its worktree path rather than by a method that no longer exists; the
    // wire `Worktree` carries no `is_main_checkout` flag, only the path.
    let result = client.call(request("worktree.list")).await.expect("worktree.list");
    let Some(result::Value::WorktreeList(list)) = result.value else { panic!("wrong result") };
    let canonical_repo_path = repo_path.canonicalize().unwrap().to_string_lossy().into_owned();
    let worktree = list
        .items
        .into_iter()
        .find(|w| {
            w.worktree_path.as_deref() == Some(canonical_repo_path.as_str())
                && w.repository_id == repository.id
        })
        .expect("the reconciler must have adopted the main checkout");

    // Left running -- never stopped.
    let _terminal = a_terminal(&mut client, &worktree.id, "shell").await;

    let mut remove = request("repository_root.remove");
    remove.target_resource_id = Some(root.id.clone());
    remove.payload = Some(request::Payload::TypedConfirmation(
        farcooler_protocol::v1::TypedConfirmation { typed_confirmation: name },
    ));
    match client.call(remove).await {
        Err(ClientError::Daemon { code, retryable, .. }) => {
            assert_eq!(code, ErrorCode::RunningProcesses as i32);
            assert!(!retryable, "stopping the terminal is the remedy, not a retry");
        }
        other => panic!("expected RUNNING_PROCESSES, got {other:?}"),
    }

    // Still there afterwards: a refusal must not have half-applied anything.
    let result = client.call(request("repository.list")).await.expect("list");
    let Some(result::Value::RepositoryList(list)) = result.value else { panic!("wrong result") };
    assert_eq!(list.items.len(), 1, "a refused removal changes nothing");
}

/// A worktree, over the wire, ready to have things tiled in it.
async fn a_worktree(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    dir: &std::path::Path,
) -> farcooler_protocol::v1::Worktree {
    a_worktree_named(client, dir, "demo", "tiling").await
}

/// `a_worktree`, in a repository called `repository` on a branch named for
/// `task`: two of them on one daemon need two names.
async fn a_worktree_named(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    dir: &std::path::Path,
    repository: &str,
    task: &str,
) -> farcooler_protocol::v1::Worktree {
    let repo_path = dir.join(repository);
    std::fs::create_dir(&repo_path).unwrap();
    for args in [
        vec!["init", "-q", "."],
        vec!["config", "user.email", "t@example.com"],
            vec!["config", "commit.gpgsign", "false"],
        vec!["config", "user.name", "t"],
        vec!["commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo_path)
            .status()
            .unwrap();
    }

    let mut add = request("repository_root.add");
    add.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: dir.to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    client.call(add).await.expect("add root");

    let mut register = request("repository.register");
    register.payload = Some(request::Payload::RepositoryRegister(
        farcooler_protocol::v1::RepositoryRegister {
            relative_path: repo_path.to_string_lossy().into_owned(),
        },
    ));
    let result = client.call(register).await.expect("register");
    let Some(result::Value::Repository(repository)) = result.value else { panic!("wrong result") };

    let mut create = request("worktree.create");
    create.target_resource_id = Some(repository.id.clone());
    create.payload = Some(request::Payload::WorktreeCreate(
        farcooler_protocol::v1::WorktreeCreate {
            task_name: task.into(),
            branch: format!("feat/{task}"),
            base_revision: "HEAD".into(),
            terminal_preset: String::new(),
            adopt_existing: false,
            fork_only: false,
            workspace_id: None,
        },
    ));
    let result = client.call(create).await.expect("worktree.create");
    let Some(result::Value::Worktree(worktree)) = result.value else { panic!("wrong result") };
    worktree
}

async fn layout_call(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    method: &str,
    worktree: &bytes::Bytes,
    update: farcooler_protocol::v1::LayoutUpdate,
) -> farcooler_protocol::v1::PaneGroupList {
    let mut req = request(method);
    req.target_resource_id = Some(worktree.clone());
    req.payload = Some(request::Payload::LayoutUpdate(update));
    let result = client.call(req).await.unwrap_or_else(|e| panic!("{method}: {e:?}"));
    let Some(result::Value::PaneGroupList(list)) = result.value else {
        panic!("{method} returned the wrong resource")
    };
    list
}

#[tokio::test]
async fn a_worktree_starts_with_nothing_tiled() {
    // The stated case is four agents with three on screen, and it only works if
    // membership is something you opt into rather than something that happens.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;

    let mut list = request("layout.list");
    list.target_resource_id = Some(worktree.id.clone());
    let result = client.call(list).await.expect("layout.list");
    let Some(result::Value::PaneGroupList(groups)) = result.value else { panic!("wrong result") };
    assert!(groups.items.is_empty(), "nothing tiles until asked");
}

#[tokio::test]
async fn zoom_follows_focus_so_four_agents_can_be_read_one_at_a_time() {
    // The deliberate divergence from tmux, and the reason zoom is useful with
    // more than one agent: moving on keeps you zoomed instead of dropping you
    // back into the grid.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;

    // Two terminals in ONE layout means creating one and splitting it. Creating
    // twice would make two layouts, because a terminal is a pane and a fresh
    // terminal gets a window of its own.
    let mut create = request("terminal.create");
    create.target_resource_id = Some(worktree.id.clone());
    create.payload = Some(request::Payload::TerminalCreate(
        farcooler_protocol::v1::TerminalCreate {
            title: "one".into(),
            command_preset: "shell".into(),
            join_active_group: false,
            prompt: None,
            task_key: None,
            agent: None,
        },
    ));
    let result = client.call(create).await.expect("terminal.create");
    let Some(result::Value::Terminal(one)) = result.value else { panic!("wrong result") };

    let list = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate {
            target: Some(one.id.clone()),
            side: farcooler_protocol::v1::SplitSide::Right as i32,
            command_preset: "shell".into(),
            ..Default::default()
        },
    )
    .await;
    let first = one.id.clone();
    let second = list.items[0]
        .panes
        .iter()
        .find(|p| p.terminal_id != first)
        .expect("the split pane")
        .terminal_id
        .clone();

    // Zoom whatever is focused, then check the FOCUSED pane is the zoomed one.
    let zoomed = layout_call(
        &mut client,
        "layout.zoom",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate { zoom: Some(first.clone()), ..Default::default() },
    )
    .await;
    let pane = zoomed.items[0].panes.iter().find(|p| p.terminal_id == first).expect("first");
    assert!(pane.zoomed && pane.focused);

    let moved = layout_call(
        &mut client,
        "layout.focus",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate { step: Some(1), ..Default::default() },
    )
    .await;
    let now = moved.items[0].panes.iter().find(|p| p.terminal_id == second).expect("second");
    assert!(now.focused, "focus moved");
    assert!(now.zoomed, "and the zoom came along, which tmux alone would not do");

    let out = layout_call(&mut client, "layout.zoom", &worktree.id, Default::default()).await;
    assert!(!out.items[0].panes.iter().any(|p| p.zoomed), "prefix z is still the way out");
}

#[tokio::test]
async fn tiling_needs_control_and_reading_a_layout_does_not() {
    // An agent has to be able to place its own panes: none of this touches a
    // file or stops a process, so gating it behind host_admin would have made
    // the feature unautomatable for no safety gained.
    let h = start(Scope::Read).await;
    let mut client = connect(&h).await;

    let mut list = request("layout.list");
    list.target_resource_id = Some(bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()));
    // Read scope reaches the method; the worktree simply does not exist.
    match client.call(list).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_ne!(code, ErrorCode::ScopeDenied as i32, "read must be enough to look");
        }
        Ok(_) => {}
        other => panic!("unexpected {other:?}"),
    }

    let mut tile = request("layout.split");
    tile.target_resource_id =
        Some(bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()));
    tile.payload = Some(request::Payload::LayoutUpdate(Default::default()));
    match client.call(tile).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::ScopeDenied as i32);
        }
        other => panic!("expected SCOPE_DENIED, got {other:?}"),
    }
}

/// One terminal, made the ordinary way, and where it ends up.
async fn a_terminal(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    worktree: &bytes::Bytes,
    title: &str,
) -> farcooler_protocol::v1::Terminal {
    let mut create = request("terminal.create");
    create.target_resource_id = Some(worktree.clone());
    create.payload = Some(request::Payload::TerminalCreate(
        farcooler_protocol::v1::TerminalCreate {
            title: title.into(),
            command_preset: "shell".into(),
            join_active_group: false,
            prompt: None,
            task_key: None,
            agent: None,
        },
    ));
    let result = client.call(create).await.expect("terminal.create");
    let Some(result::Value::Terminal(terminal)) = result.value else { panic!("wrong result") };

    // Fix the window's size before anything is asserted about geometry.
    //
    // A window inherits the session's dimensions, and under a parallel test run
    // that arrived late often enough to make the split assertions flaky — a
    // narrow window splits into panes whose left edges tie, and `fresh.left <
    // original.left` is then false for a split that in fact worked. Stating the
    // size makes the arithmetic deterministic rather than dependent on when tmux
    // got round to it.
    let mut viewport = request("layout.viewport");
    viewport.target_resource_id = Some(worktree.clone());
    viewport.payload = Some(request::Payload::LayoutUpdate(
        farcooler_protocol::v1::LayoutUpdate {
            columns: Some(120),
            rows: Some(40),
            ..Default::default()
        },
    ));
    client.call(viewport).await.expect("layout.viewport");
    terminal
}

fn split(target: &bytes::Bytes, side: farcooler_protocol::v1::SplitSide) -> farcooler_protocol::v1::LayoutUpdate {
    farcooler_protocol::v1::LayoutUpdate {
        target: Some(target.clone()),
        side: side as i32,
        command_preset: "shell".into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn a_terminal_is_a_pane_in_a_layout_from_the_moment_it_exists() {
    // There is no untiled state any more, and that is the point: an untiled
    // terminal was one no navigation command could reach. A terminal IS a tmux
    // pane, and a pane is always in some window.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_terminal(&mut client, &worktree.id, "one").await;

    let list = layout_call(&mut client, "layout.list", &worktree.id, Default::default()).await;
    assert_eq!(list.items.len(), 1, "one terminal, one layout");
    let group = &list.items[0];
    assert_eq!(group.panes.len(), 1);
    assert_eq!(group.panes[0].terminal_id, terminal.id);
    assert!(group.panes[0].focused, "the only pane holds the keyboard");
    // Geometry that came from tmux rather than from a default.
    assert!(group.columns > 0 && group.rows > 0, "tmux reported a size: {group:?}");
}

#[tokio::test]
async fn splitting_right_puts_the_new_pane_on_the_right() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let first = a_terminal(&mut client, &worktree.id, "one").await;

    let after = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        split(&first.id, farcooler_protocol::v1::SplitSide::Right),
    )
    .await;

    assert_eq!(after.items.len(), 1, "a split stays in the same layout");
    let group = &after.items[0];
    assert_eq!(group.panes.len(), 2, "{group:?}");
    let original = group.panes.iter().find(|p| p.terminal_id == first.id).expect("original");
    let fresh = group.panes.iter().find(|p| p.terminal_id != first.id).expect("new pane");
    assert!(fresh.left > original.left, "to the right: {group:?}");
    assert_eq!(fresh.top, original.top, "and on the same row");
    assert!(fresh.focused, "you split in order to type in the new pane");
}

#[tokio::test]
async fn splitting_left_puts_the_new_pane_on_the_left() {
    // The `-b` half of the vocabulary, and the reason four drop edges need only
    // two axes: left is right with the new pane placed first.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let first = a_terminal(&mut client, &worktree.id, "one").await;

    let after = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        split(&first.id, farcooler_protocol::v1::SplitSide::Left),
    )
    .await;
    let group = &after.items[0];
    let original = group.panes.iter().find(|p| p.terminal_id == first.id).expect("original");
    let fresh = group.panes.iter().find(|p| p.terminal_id != first.id).expect("new pane");
    assert!(fresh.left < original.left, "to the left: {group:?}");
}

#[tokio::test]
async fn splitting_downwards_stacks_rather_than_sitting_beside() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let first = a_terminal(&mut client, &worktree.id, "one").await;

    let after = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        split(&first.id, farcooler_protocol::v1::SplitSide::Bottom),
    )
    .await;
    let group = &after.items[0];
    let original = group.panes.iter().find(|p| p.terminal_id == first.id).expect("original");
    let fresh = group.panes.iter().find(|p| p.terminal_id != first.id).expect("new pane");
    assert!(fresh.top > original.top, "below: {group:?}");
    assert_eq!(fresh.left, original.left, "and in the same column");
}

#[tokio::test]
async fn a_pane_splits_at_any_depth() {
    // The claim the old preset model could not make. Splitting a pane that is
    // itself half of a split has to nest, not flatten — which it does, because
    // tmux keeps the tree and Far Cooler does not.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let first = a_terminal(&mut client, &worktree.id, "one").await;

    let after = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        split(&first.id, farcooler_protocol::v1::SplitSide::Right),
    )
    .await;
    let second = after.items[0]
        .panes
        .iter()
        .find(|p| p.terminal_id != first.id)
        .expect("second")
        .terminal_id
        .clone();

    // Split the RIGHT-hand pane downwards: three panes, and the two on the right
    // share a column that the left one does not.
    let after = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        split(&second, farcooler_protocol::v1::SplitSide::Bottom),
    )
    .await;

    let group = &after.items[0];
    assert_eq!(group.panes.len(), 3, "{group:?}");
    let left = group.panes.iter().find(|p| p.terminal_id == first.id).expect("left");
    let upper = group.panes.iter().find(|p| p.terminal_id == second).expect("upper right");
    let lower = group
        .panes
        .iter()
        .find(|p| p.terminal_id != first.id && p.terminal_id != second)
        .expect("lower right");

    assert_eq!(upper.left, lower.left, "the two on the right share a column");
    assert!(upper.left > left.left, "and that column is right of the first pane");
    assert!(lower.top > upper.top, "the new one is below the pane it split");
    assert_eq!(left.rows, group.rows, "the left pane still spans the full height");
}

#[tokio::test]
async fn breaking_a_pane_out_makes_a_layout_and_dropping_it_back_puts_it_where_asked() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let first = a_terminal(&mut client, &worktree.id, "one").await;

    let after = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        split(&first.id, farcooler_protocol::v1::SplitSide::Right),
    )
    .await;
    let second = after.items[0]
        .panes
        .iter()
        .find(|p| p.terminal_id != first.id)
        .expect("second")
        .terminal_id
        .clone();

    let broken = layout_call(
        &mut client,
        "layout.break",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate {
            target: Some(second.clone()),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(broken.items.len(), 2, "a pane pulled out is a layout of its own");

    // And dragged back, onto the left edge of the first — which is the whole of
    // drag and drop: one command, and the pane leaves the layout it was in.
    let rejoined = layout_call(
        &mut client,
        "layout.move",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate {
            terminals: vec![second.clone()],
            target: Some(first.id.clone()),
            side: farcooler_protocol::v1::SplitSide::Left as i32,
            ..Default::default()
        },
    )
    .await;
    assert_eq!(rejoined.items.len(), 1, "joining leaves one layout");
    let group = &rejoined.items[0];
    let moved = group.panes.iter().find(|p| p.terminal_id == second).expect("moved");
    let anchor = group.panes.iter().find(|p| p.terminal_id == first.id).expect("anchor");
    assert!(moved.left < anchor.left, "dropped left, so it is on the left: {group:?}");
}

#[tokio::test]
async fn moving_a_pane_that_is_alone_in_its_window_keeps_its_identity() {
    // The bug this test exists for: a terminal's id can rest on its WINDOW rather
    // than its pane — which is what every terminal created before identity moved
    // to the pane looks like, and the only arrangement possible while a window
    // held exactly one pane. Joining that pane to another window makes it inherit
    // the destination's options instead, so the id vanishes, the record derives as
    // `lost`, and its worktree as `error`.
    //
    // Two terminals in separate layouts, then one dragged onto the other, is the
    // ordinary drag-and-drop path — so this was reachable by dragging almost any
    // real terminal.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;

    let first = a_terminal(&mut client, &worktree.id, "one").await;
    let second = a_terminal(&mut client, &worktree.id, "two").await;

    let before = layout_call(&mut client, "layout.list", &worktree.id, Default::default()).await;
    assert_eq!(before.items.len(), 2, "two terminals, two layouts");

    let after = layout_call(
        &mut client,
        "layout.move",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate {
            terminals: vec![second.id.clone()],
            target: Some(first.id.clone()),
            side: farcooler_protocol::v1::SplitSide::Bottom as i32,
            ..Default::default()
        },
    )
    .await;

    assert_eq!(after.items.len(), 1, "the emptied window is gone");
    let group = &after.items[0];
    assert_eq!(group.panes.len(), 2, "both terminals are panes of it: {group:?}");
    assert!(
        group.panes.iter().any(|p| p.terminal_id == second.id),
        "the moved terminal still knows which terminal it is: {group:?}"
    );

    // And the record agrees: still running, not lost.
    let mut list = request("terminal.list");
    list.target_resource_id = Some(worktree.id.clone());
    let result = client.call(list).await.expect("terminal.list");
    let Some(result::Value::TerminalList(terminals)) = result.value else { panic!("wrong result") };
    let moved = terminals.items.iter().find(|t| t.id == second.id).expect("moved terminal");
    assert_eq!(
        moved.state(),
        farcooler_protocol::v1::TerminalState::Running,
        "a moved terminal is running, not lost"
    );
}

#[tokio::test]
async fn a_terminal_reports_its_pane_mode_to_a_client() {
    // Clients render pane mode; they must never infer it from a command line.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_terminal(&mut client, &worktree.id, "claude").await;

    assert_eq!(terminal.pane_mode, farcooler_protocol::v1::PaneMode::Terminal as i32);
}

#[tokio::test]
async fn a_pane_split_with_the_changes_preset_is_a_changes_pane() {
    // The whole reason the diff stopped being a client-side tile: it is a pane
    // like any other, made by the same verb, and it says so on the wire. A
    // client that had to infer it from a command line would be back to guessing
    // what a pane is for, which is what `pane_mode` exists to end.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let original = a_terminal(&mut client, &worktree.id, "one").await;

    let list = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate {
            target: Some(original.id.clone()),
            side: farcooler_protocol::v1::SplitSide::Right as i32,
            command_preset: "changes".into(),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(list.items.len(), 1, "the diff joins the layout, it does not open its own");
    assert_eq!(list.items[0].panes.len(), 2, "two panes: the terminal and the diff");

    let mut terminals = request("terminal.list");
    terminals.target_resource_id = Some(worktree.id.clone());
    let result = client.call(terminals).await.expect("terminal.list");
    let Some(result::Value::TerminalList(terminals)) = result.value else { panic!("wrong result") };
    let changes = terminals
        .items
        .iter()
        .find(|t| t.id != original.id)
        .expect("the pane the split created");
    assert_eq!(
        changes.pane_mode,
        farcooler_protocol::v1::PaneMode::Changes as i32,
        "the preset it was created with is what the pane IS"
    );
    assert_eq!(
        changes.state(),
        farcooler_protocol::v1::TerminalState::Running,
        "something is holding the rectangle, or tmux would have collapsed it \
         (running: {:?}, exit: {:?}) — a changes pane runs this channel's CLI by \
         name, so a machine without it on PATH gets a pane that dies instantly",
        changes.current_command,
        changes.exit_status,
    );
}

/// The real case `hiding_does_not_consult_terminal_state`
/// (`crates/daemon/src/service.rs`) cannot manufacture: a terminal whose
/// derived state is genuinely `Running`, which needs a live tmux pane behind
/// it rather than just a `TerminalIntent::Running` row with nothing backing
/// it. `a_terminal` spawns a real pane, so this is the scenario the old
/// `archive_workspace` guard (`== TerminalState::Running`) actually refused,
/// and hiding must allow it unconditionally.
#[tokio::test]
async fn hiding_succeeds_while_a_terminal_is_genuinely_running() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_terminal(&mut client, &worktree.id, "agent").await;

    let mut list = request("terminal.list");
    list.target_resource_id = Some(worktree.id.clone());
    let result = client.call(list).await.expect("terminal.list");
    let Some(result::Value::TerminalList(terminals)) = result.value else { panic!("wrong result") };
    let live = terminals.items.iter().find(|t| t.id == terminal.id).expect("its own terminal");
    assert_eq!(
        live.state(),
        farcooler_protocol::v1::TerminalState::Running,
        "this test needs a genuinely running terminal to mean anything: {live:?}"
    );

    let mut hide = request("worktree.hide");
    hide.target_resource_id = Some(worktree.id.clone());
    let result =
        client.call(hide).await.expect("worktree.hide must not refuse a running terminal");
    let Some(result::Value::Worktree(hidden)) = result.value else { panic!("wrong result") };
    assert_eq!(hidden.state(), farcooler_protocol::v1::WorktreeState::Hidden);

    let mut unhide = request("worktree.unhide");
    unhide.target_resource_id = Some(worktree.id.clone());
    let result = client.call(unhide).await.expect("worktree.unhide");
    let Some(result::Value::Worktree(back)) = result.value else { panic!("wrong result") };
    assert_eq!(
        back.state(),
        farcooler_protocol::v1::WorktreeState::Active,
        "the terminal is still running, so unhiding must not hide that"
    );
}

#[tokio::test]
async fn an_agent_subscribe_from_a_cursor_is_accepted() {
    // A client attaches to a PANE, not to a session: subscribing before any
    // agent has ever run there must be accepted, with nothing to replay,
    // rather than refused.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let terminal = a_terminal(&mut client, &worktree.id, "claude").await;

    let mut req = request("terminal.agent_subscribe");
    req.payload = Some(request::Payload::AgentSubscribe(farcooler_protocol::v1::AgentSubscribe {
        epoch: 0,
        terminal_id: terminal.id.clone(),
        from_seq: 0,
    }));
    let result = client.call(req).await;
    assert!(result.is_ok(), "subscribe must be accepted even before a session exists: {result:?}");

    let Some(result::Value::AgentEventBatch(batch)) = result.unwrap().value else {
        panic!("wrong result")
    };
    assert!(batch.events.is_empty(), "nothing has happened on this pane yet");
}

/// Chat mode's methods are gone (ov-377), and so are lanes' and trains'
/// (ov-872): a runner refuses each as retired, saying what took its place.
#[tokio::test]
async fn chat_modes_methods_are_refused_over_the_socket() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    for &method in farcooler_protocol::capability::RETIRED_METHODS {
        // Its own refusal, not "update this runner", which an app from before
        // ov-377 would otherwise say: a newer runner has the method even less.
        match client.call(request(method)).await {
            Err(ClientError::Daemon { code, retryable, message, .. }) => {
                assert_eq!(code, ErrorCode::MethodRetired as i32, "{method}");
                assert!(!retryable, "{method}");
                let replaced = method.starts_with("lane.") || method.starts_with("train.") || method == "plan.set";
                let said = if method.starts_with("landing.") {
                    "engine lands"
                } else if matches!(method, "worktree.discover" | "stack.set_parent") {
                    "view was retired"
                } else if replaced {
                    "agents and landings"
                } else {
                    "conversation view"
                };
                assert!(message.contains(said), "{method}: {message}");
            }
            other => panic!("{method} was not refused as retired: {other:?}"),
        }
    }
    // A method nobody ever had is still a feature this runner predates.
    match client.call(request("terminal.from_the_future")).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::CapabilityUnsupported as i32),
        other => panic!("an unknown method: {other:?}"),
    }
}

/// A minimal but real PNG: an 8-byte signature and enough filler to be worth
/// chunking. Nothing decodes it — the daemon sniffs its header and the test
/// compares its bytes.
fn png(len: usize) -> Vec<u8> {
    let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    b.resize(len, 0x5a);
    b
}

#[tokio::test]
async fn an_image_pasted_in_chunks_lands_as_one_file_and_is_typed_into_the_pane() {
    // The whole feature end to end: bytes cross a real socket in several
    // chunks, become one file on the host, and the pane is told where it is.
    // A unit test can prove the assembly; only this can prove that a client
    // pasting an image ends up with an agent able to open it.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_repo_dir, repository) = registered_repository(&mut client).await;
    let ws = create_worktree(&mut client, repository, "look at this", "feat/look", "shell").await;
    let terminal = terminals(&mut client)
        .await
        .into_iter()
        .find(|t| t.worktree_id == ws.id)
        .expect("the worktree opened a terminal");

    // Three chunks, so the offset bookkeeping is exercised rather than assumed.
    let image = png(300);
    let transfer = farcooler_protocol::ids::new_id();
    let mut stored = 0u64;
    let mut landed = None;
    for chunk in image.chunks(128) {
        let mut req = request("terminal.paste_file");
        req.target_resource_id = Some(terminal.id.clone());
        req.payload = Some(request::Payload::TerminalFilePut(
            farcooler_protocol::v1::TerminalFilePut {
                terminal_id: terminal.id.clone(),
                transfer_id: transfer.clone(),
                mime: "image/png".into(),
                name: "shot.png".into(),
                stage: false,
                total_size: image.len() as u64,
                offset: stored,
                chunk: bytes::Bytes::copy_from_slice(chunk),
            },
        ));
        let result = client.call(req).await.expect("terminal.paste_file");
        let Some(result::Value::TerminalFilePut(r)) = result.value else { panic!("wrong result") };
        stored = r.stored;
        landed = r.path.or(landed);
    }

    let path = landed.expect("the last chunk named the file");
    assert_eq!(stored, image.len() as u64);
    assert_eq!(std::fs::read(&path).expect("the file exists"), image, "the bytes survived chunking");
    assert!(
        path.starts_with(h._dir.path().to_str().expect("utf-8")),
        "a paste belongs to the daemon's own directory, not the user's real one: {path}"
    );

    // And the pane was told. The shell echoes what was typed into it, so the
    // path appears on the screen without anything being run.
    let quoted = farcooler_daemon::pastes::quote_for_paste(&path);
    let seen = tokio::time::timeout(PATIENCE, async {
        loop {
            let mut req = request("terminal.screen");
            req.target_resource_id = Some(terminal.id.clone());
            req.payload = Some(request::Payload::TerminalScreenRequest(
                farcooler_protocol::v1::TerminalScreenRequest { known_revision: 0, history_lines: 0 },
            ));
            if let Ok(result) = client.call(req).await {
                if let Some(result::Value::TerminalScreen(s)) = result.value {
                    // The pane wraps the line wherever the prompt's length
                    // puts the edge, the filename included (ov-547: it broke
                    // `shot.p|ng` under `/bin/sh`'s longer prompt), so the
                    // rows are joined back up and the whole path looked for.
                    let text = String::from_utf8_lossy(&s.contents).replace('\n', "");
                    if text.contains(&quoted) {
                        return true;
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    })
    .await;
    assert_eq!(seen, Ok(true), "the path was never typed into the pane (quoted: {quoted})");
}

#[tokio::test]
async fn a_paste_whose_offset_does_not_match_is_refused_over_the_wire() {
    // The unit test proves the rule; this proves it survives the dispatch
    // layer as a refusal rather than a dropped connection.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_repo_dir, repository) = registered_repository(&mut client).await;
    let ws = create_worktree(&mut client, repository, "look", "feat/look2", "shell").await;
    let terminal = terminals(&mut client)
        .await
        .into_iter()
        .find(|t| t.worktree_id == ws.id)
        .expect("terminal");

    let image = png(300);
    let transfer = farcooler_protocol::ids::new_id();
    let mut first = request("terminal.paste_file");
    first.target_resource_id = Some(terminal.id.clone());
    first.payload = Some(request::Payload::TerminalFilePut(
        farcooler_protocol::v1::TerminalFilePut {
            terminal_id: terminal.id.clone(),
            transfer_id: transfer.clone(),
            mime: "image/png".into(),
            name: "shot.png".into(),
            stage: false,
            total_size: image.len() as u64,
            offset: 0,
            chunk: bytes::Bytes::copy_from_slice(&image[..128]),
        },
    ));
    client.call(first).await.expect("the first chunk is accepted");

    // A gap. Accepting it would produce a file that sniffs as a PNG and
    // decodes to garbage.
    let mut gap = request("terminal.paste_file");
    gap.target_resource_id = Some(terminal.id.clone());
    gap.payload = Some(request::Payload::TerminalFilePut(
        farcooler_protocol::v1::TerminalFilePut {
            terminal_id: terminal.id.clone(),
            transfer_id: transfer.clone(),
            mime: "image/png".into(),
            name: "shot.png".into(),
            stage: false,
            total_size: image.len() as u64,
            offset: 256,
            chunk: bytes::Bytes::copy_from_slice(&image[256..]),
        },
    ));
    let err = client.call(gap).await.expect_err("refused");
    assert!(
        matches!(err, ClientError::Daemon { code, .. } if code == ErrorCode::InvalidArgument as i32),
        "expected a specific refusal, got {err:?}"
    );
}

#[tokio::test]
async fn the_handshake_says_what_this_machine_can_do() {
    // The whole drift mechanism: a client learns what a machine supports BY
    // NAME, in the handshake, before its first request. Nothing here compares
    // version strings, which is the point — `PROTOCOL_VERSION` is reserved for
    // a framing break and is expected never to move.
    let h = start(Scope::HostAdmin).await;
    let client = connect(&h).await;

    let advertised = &client.server_hello().capabilities;
    assert!(!advertised.is_empty(), "a daemon that advertises nothing can be asked for nothing");
    for floor in
        [farcooler_protocol::capability::WORKTREES, farcooler_protocol::capability::TERMINALS]
    {
        assert!(advertised.iter().any(|c| c == floor), "{floor} is the floor; every daemon has it");
    }
}

#[tokio::test]
async fn the_two_capability_lists_cannot_disagree() {
    // `ServerHello` and `daemon.version` answer the same question, so they are
    // built from the same table. A second copy is the drift the table exists to
    // prevent.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let hello = client.server_hello().capabilities.clone();

    let value = client.call(request("daemon.version")).await.expect("version");
    let Some(farcooler_protocol::v1::result::Value::DaemonVersion(v)) = value.value else {
        panic!("expected a daemon version");
    };
    assert_eq!(hello, v.capabilities);
}

#[tokio::test]
async fn a_capability_this_machine_lacks_is_refused_before_anything_runs() {
    // The case negotiation alone cannot catch: a NEW FIELD on an existing
    // payload, which an older daemon drops as an unknown proto3 field while
    // doing the old thing. The client names the capability that field belongs
    // to, and the refusal replaces the silence.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let mut req = request("worktree.list");
    req.required_capabilities = vec!["time-travel".into()];

    match client.call(req).await {
        Err(ClientError::Daemon { code, retryable, .. }) => {
            assert_eq!(code, ErrorCode::CapabilityUnsupported as i32);
            assert!(!retryable, "no amount of retrying updates the other side");
        }
        other => panic!("expected a capability refusal, got {other:?}"),
    }

    // And the connection survives it, so a client can degrade and carry on
    // rather than reconnecting.
    assert!(client.call(request("daemon.version")).await.is_ok());
}

#[tokio::test]
async fn a_capability_this_machine_has_is_not_refused() {
    // The other half: naming a capability that IS advertised must change
    // nothing. A check that refused everything would pass the test above while
    // breaking every real call.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let mut req = request("worktree.list");
    req.required_capabilities = vec![farcooler_protocol::capability::WORKTREES.into()];
    assert!(client.call(req).await.is_ok());
}

#[tokio::test]
async fn a_terminal_that_starts_on_a_prompt_names_its_capability_and_is_served() {
    // `TerminalCreate.prompt` is a field, so a client that sends one names
    // `launch_prompt` — and this daemon, which has it, must serve the request
    // rather than refuse it. A shell preset takes no prompt, so this starts
    // nothing that would act on one.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;

    let mut create = request("terminal.create");
    create.target_resource_id = Some(worktree.id.clone());
    create.required_capabilities = vec![farcooler_protocol::capability::LAUNCH_PROMPT.into()];
    create.payload = Some(request::Payload::TerminalCreate(
        farcooler_protocol::v1::TerminalCreate {
            title: "one".into(),
            command_preset: "shell".into(),
            join_active_group: false,
            prompt: Some("start here".into()),
            task_key: None,
            agent: None,
        },
    ));
    let result = client.call(create).await.expect("a daemon with launch_prompt serves it");
    assert!(matches!(result.value, Some(result::Value::Terminal(_))));
}

/// `WorktreeCreate.fork_only` reaches the daemon and holds: a name only a
/// remote carries, which a plain create at `HEAD` checks out, is refused with
/// `BRANCH_EXISTS` and nothing is made. With the capability it needs named,
/// which this daemon serves rather than refuses.
#[tokio::test]
async fn a_fork_only_create_refuses_a_branch_a_remote_already_has() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (dir, repository) = registered_repository(&mut client).await;
    let repo = dir.path().join("demo");

    let upstream = tempfile::tempdir().unwrap();
    let git = |dir: &std::path::Path, args: &[&str]| {
        let status = std::process::Command::new("git").args(args).current_dir(dir).status().unwrap();
        assert!(status.success(), "git {args:?} in {}", dir.display());
    };
    for args in [
        &["init", "-q", "."][..],
        &["config", "user.email", "t@example.com"],
        &["config", "user.name", "t"],
        &["config", "commit.gpgsign", "false"],
        &["checkout", "-q", "-b", "theirs"],
        &["commit", "-q", "--allow-empty", "-m", "their work"],
    ] {
        git(upstream.path(), args);
    }
    git(&repo, &["remote", "add", "origin", upstream.path().to_str().unwrap()]);
    git(&repo, &["fetch", "-q", "origin"]);

    let before = worktrees(&mut client).await.len();
    let mut create = request("worktree.create");
    create.target_resource_id = Some(repository);
    create.required_capabilities =
        vec![farcooler_protocol::capability::WORKTREE_FORK_ONLY.into()];
    create.payload = Some(request::Payload::WorktreeCreate(
        farcooler_protocol::v1::WorktreeCreate {
            task_name: "theirs".into(),
            branch: "theirs".into(),
            base_revision: "HEAD".into(),
            terminal_preset: String::new(),
            adopt_existing: false,
            fork_only: true,
            workspace_id: None,
        },
    ));
    match client.call(create).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::BranchExists as i32),
        other => panic!("expected BRANCH_EXISTS, got {other:?}"),
    }
    assert_eq!(worktrees(&mut client).await.len(), before, "nothing was made");
}

/// `terminal.create` for a task, named by key, with the capability that
/// field needs. `fcprobe` is an agent preset by name (a plain identifier that
/// isn't `shell` or `changes`) whose program this runner doesn't have, so the
/// pane exports the key and nothing real is started.
fn a_terminal_for(worktree: &bytes::Bytes, key: &str) -> farcooler_protocol::v1::Request {
    let mut create = request("terminal.create");
    create.target_resource_id = Some(worktree.clone());
    create.required_capabilities = vec![farcooler_protocol::capability::TERMINAL_TASK.into()];
    create.payload = Some(request::Payload::TerminalCreate(
        farcooler_protocol::v1::TerminalCreate {
            title: "worker".into(),
            command_preset: "fcprobe".into(),
            join_active_group: false,
            prompt: None,
            task_key: Some(key.into()),
            agent: None,
        },
    ));
    create
}

/// What tmux was told to run in every pane on this harness's server.
fn start_commands(h: &Harness) -> Vec<String> {
    let out = std::process::Command::new("tmux")
        .args(["-L", &h.tmux_socket, "list-panes", "-a", "-F", "#{pane_start_command}"])
        .output()
        .expect("tmux");
    String::from_utf8_lossy(&out.stdout).lines().map(str::to_string).collect()
}

/// A task is dispatched only to an agent that is told it: claude, codex or
/// cursor (`farcooler_core::pane_env::TASK_AGENTS`). Anything else, a typo
/// included, is refused and names the argument, and nothing is opened.
///
/// The terminal that IS opened for a task is tested in `rpc.rs`'s own tests,
/// where a stub stands in for the agent: this harness would start the real
/// one, with a first message telling it to work the task.
#[tokio::test]
async fn a_task_is_only_opened_with_an_agent_that_is_told_it() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let task = create_task(&mut client, worktree.repository_id.clone(), "the work").await;
    let before = terminals(&mut client).await.len();

    for preset in ["cluade", "gemini", "bash", "fcprobe", "shell"] {
        let mut create = a_terminal_for(&worktree.id, &task.key);
        let Some(request::Payload::TerminalCreate(ref mut p)) = create.payload else { panic!("payload") };
        p.command_preset = preset.into();
        match client.call(create).await {
            Err(ClientError::Daemon { code, what, .. }) => {
                assert_eq!(code, ErrorCode::InvalidArgument as i32, "{preset}");
                assert_eq!(what, "command_preset", "{preset}");
            }
            other => panic!("{preset} must be refused for a task: {other:?}"),
        }
    }
    assert_eq!(terminals(&mut client).await.len(), before, "nothing was opened");
    assert!(start_commands(&h).is_empty(), "no pane: {:?}", start_commands(&h));
}

/// A key that exists, but on another repository's board, is refused and names
/// the argument. Resolved across every board, it would open a pane here
/// working another repository's ticket.
#[tokio::test]
async fn a_terminal_for_a_task_on_another_board_is_refused() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let here_dir = tempfile::tempdir().unwrap();
    let there_dir = tempfile::tempdir().unwrap();
    let here = a_worktree(&mut client, here_dir.path()).await;
    let there = a_worktree_named(&mut client, there_dir.path(), "yonder", "elsewhere").await;
    let elsewhere = create_task(&mut client, there.repository_id.clone(), "not here").await;
    let before = terminals(&mut client).await.len();

    match client.call(a_terminal_for(&here.id, &elsewhere.key)).await {
        Err(ClientError::Daemon { code, what, .. }) => {
            assert_eq!(code, ErrorCode::InvalidArgument as i32);
            assert_eq!(what, "task_key");
        }
        other => panic!("a task on another board must be refused: {other:?}"),
    }
    assert_eq!(terminals(&mut client).await.len(), before, "and nothing was opened");
}

#[tokio::test]
async fn an_unknown_key_is_refused_and_no_pane_is_opened() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let before = terminals(&mut client).await.len();

    match client.call(a_terminal_for(&worktree.id, "de-404")).await {
        Err(ClientError::Daemon { code, what, .. }) => {
            assert_eq!(code, ErrorCode::InvalidArgument as i32);
            assert_eq!(what, "task_key");
        }
        other => panic!("an unknown key must be refused: {other:?}"),
    }
    assert_eq!(terminals(&mut client).await.len(), before, "no pane, no record");
    assert!(start_commands(&h).iter().all(|c| !c.contains("fcprobe")), "no pane");
}

/// Empty is proto3's "unset", and what every older client sends.
#[tokio::test]
async fn an_empty_task_key_is_an_ordinary_terminal() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;

    client.call(a_terminal_for(&worktree.id, "")).await.expect("an ordinary terminal");
    let commands = start_commands(&h);
    assert!(commands.iter().any(|c| c.contains("fcprobe")), "{commands:?}");
    assert!(commands.iter().all(|c| !c.contains("FARCOOLER_TASK")), "{commands:?}");
}

#[tokio::test]
async fn a_method_this_daemon_never_heard_of_says_so_precisely() {
    // Not NOT_FOUND, which this used to be. To a newer app asking for a feature
    // this build predates, "no such method" and "no such worktree" were the
    // same code — so it could neither dim the control nor say anything a person
    // could act on.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    match client.call(request("workspace.teleport")).await {
        Err(ClientError::Daemon { code, message, .. }) => {
            assert_eq!(code, ErrorCode::CapabilityUnsupported as i32);
            assert!(
                message.to_lowercase().contains("older"),
                "the message has to tell a person what to do: {message}"
            );
        }
        other => panic!("expected a capability refusal, got {other:?}"),
    }
}

/// The names an app built before the worktree rename still sends.
///
/// The rename moved these on purpose and kept no aliases: every app and the
/// runner update together. What an older app meets is the refusal above, not
/// an empty success that would read as a runner with no worktrees on it.
///
/// `workspace.list` and `workspace.create` are names again, for workspaces as
/// workstreams (see the spec's CLI section). An old app's `workspace.create`
/// is still told apart by its payload, a `WorktreeCreate`, and refused the
/// same way; its `workspace.list` now answers with a `WorkspaceList`, which
/// that app decodes as a result it doesn't know rather than as no worktrees.
#[tokio::test]
async fn a_method_retired_by_the_worktree_rename_is_refused_not_answered() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let mut old_create = request("workspace.create");
    old_create.target_resource_id = Some(bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()));
    old_create.payload = Some(request::Payload::WorktreeCreate(farcooler_protocol::v1::WorktreeCreate {
        task_name: "old".into(),
        branch: "old".into(),
        ..Default::default()
    }));
    match client.call(old_create).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::CapabilityUnsupported as i32, "an old app's worktree create")
        }
        other => panic!("an old app's workspace.create must be refused, got {other:?}"),
    }

    for method in [
        "workspace.hide",
        "workspace.unhide",
        "workspace.reorder",
        "workspace.remove_worktree",
    ] {
        match client.call(request(method)).await {
            Err(ClientError::Daemon { code, retryable, .. }) => {
                assert_eq!(code, ErrorCode::CapabilityUnsupported as i32, "{method}");
                assert!(!retryable, "{method}: no retry brings the old name back");
            }
            other => panic!("{method} must be refused, got {other:?}"),
        }
    }
}

// ---------------------------------------------------------------------------
// Device enrollment
//
// `client.enroll` writes a line into the one file whose corruption costs
// somebody SSH access to their own runner, so these run against a scratch
// `authorized_keys` per harness and assert what actually landed in it — not
// merely that a call returned Ok.
// ---------------------------------------------------------------------------

/// A valid ed25519 public key, chosen for being obviously synthetic.
///
/// Real bytes rather than a plausible-looking string: `from_openssh` decodes the
/// base64 and checks the length the blob declares, so a fixture that is merely
/// the right shape is refused as unparseable, and every assertion here would be
/// testing the refusal path instead.
const KEY: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA phone";

/// A second one, so a test can tell two devices apart.
const OTHER_KEY: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBERERERERERERERERERERERERERERERERERERERERER laptop";

/// The enrollment request, written out field by field on purpose.
///
/// Exhaustive — no `..Default::default()`, and the one literal every helper here
/// goes through. Adding a field to `ClientEnroll` stops this compiling, which is
/// the point: no field may ever carry BYTES for the file — options, a forced
/// command, or a key to be written as it arrived — and the review that catches it
/// should be the build failing rather than somebody noticing.
fn enrollment_of(
    public_key: &str,
    label: &str,
    client_id: &str,
    scope: Scope,
    shell_access: bool,
) -> farcooler_protocol::v1::Request {
    let mut req = request("client.enroll");
    req.payload = Some(request::Payload::ClientEnroll(farcooler_protocol::v1::ClientEnroll {
        model: String::new(),
        public_key: public_key.into(),
        label: label.into(),
        client_id: client_id.into(),
        scope: scope as i32,
        shell_access,
        for_teammate: false,
        step_up_key: None,
        teammate: None,
    }));
    req
}

/// Key A: the restricted line, which is what a phone gets and all it gets.
fn enrollment(
    public_key: &str,
    label: &str,
    client_id: &str,
    scope: Scope,
) -> farcooler_protocol::v1::Request {
    enrollment_of(public_key, label, client_id, scope, false)
}

/// Key B: the plain line Zed, git and Terminal use, at the only scope it has.
fn shell_enrollment(
    public_key: &str,
    label: &str,
    client_id: &str,
) -> farcooler_protocol::v1::Request {
    enrollment_of(public_key, label, client_id, Scope::HostAdmin, true)
}

async fn enrolled(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
) -> Vec<farcooler_protocol::v1::EnrolledClient> {
    let result = client.call(request("client.list")).await.expect("client.list");
    let Some(result::Value::ClientList(list)) = result.value else { panic!("wrong result") };
    list.items
}

#[test]
fn the_enrollment_request_cannot_ask_for_a_line_far_cooler_did_not_render() {
    // An assertion about the SHAPE of the API, not about a flag being rejected.
    //
    // This test used to say the request could not ask for an unrestricted line
    // at all. **It can now** — `shell_access` asks for one — because a Mac needs
    // an ordinary SSH key for Zed, git and Terminal, and the rule it was
    // enforcing ("only a shell can grant a shell") was never a boundary: a
    // `control` device drives a terminal and a terminal appends to
    // `authorized_keys` by itself.
    //
    // What survives is the part that was doing real work. A request selects
    // between two SHAPES this daemon renders; it never carries bytes that reach
    // the file. A field that carried options, a forced command, or a key to be
    // written as it arrived could be refused today and un-refused by one line in
    // a dispatch arm tomorrow, so there must be nothing to ask with.
    //
    // prost derives `Debug` over every field of a message, so the printed form
    // IS the field list — a new field shows up here without this test being
    // edited.
    let printed = format!(
        "{:?}",
        farcooler_protocol::v1::ClientEnroll {
            model: String::new(),
            public_key: KEY.into(),
            label: "iPhone".into(),
            client_id: "c1".into(),
            scope: Scope::Control as i32,
            shell_access: false,
            for_teammate: false,
            step_up_key: None,
            teammate: None,
        }
    );
    for forbidden in ["restrict", "unrestricted", "raw", "options", "command", "force", "line"] {
        assert!(
            !printed.contains(forbidden),
            "ClientEnroll grew a way to ask for a line Far Cooler did not render: {printed}"
        );
    }
}

#[tokio::test]
async fn a_read_client_cannot_enroll() {
    // Enrolling grants a device the right to log in to this runner. `read` is
    // the scope handed to something that should only see the shape of the
    // fleet, and a client that can widen its own access is not read-only.
    let h = start(Scope::Read).await;
    let mut client = connect(&h).await;

    match client.call(enrollment(KEY, "iPhone", "c1", Scope::Read)).await {
        Err(ClientError::Daemon { code, retryable, .. }) => {
            assert_eq!(code, ErrorCode::ScopeDenied as i32);
            assert!(!retryable, "retrying a scope denial can never succeed");
        }
        other => panic!("expected a scope denial, got {other:?}"),
    }
    let mut revoke = request("client.revoke");
    revoke.payload = Some(request::Payload::ClientRevoke(farcooler_protocol::v1::ClientRevoke {
        client_id: "c1".into(),
        with_added: false,
    }));
    match client.call(revoke).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::ScopeDenied as i32),
        other => panic!("expected a scope denial, got {other:?}"),
    }

    // Nothing was written, which is the assertion that matters: a refusal that
    // still touched the file would be a refusal in name only.
    assert!(!h.authorized_keys.exists(), "a refused enrollment created the file");

    // And LOOKING is `read`, because a phone showing which devices are enrolled
    // is showing the shape of the fleet.
    assert!(enrolled(&mut client).await.is_empty());
}

#[tokio::test]
async fn enrolling_writes_a_restricted_line_and_lists_it_back() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let result =
        client.call(enrollment(KEY, "iPhone 17", "c1", Scope::Control)).await.expect("enroll");
    let Some(result::Value::ClientEnroll(outcome)) = result.value else { panic!("wrong result") };
    assert!(!outcome.already_enrolled, "nothing was enrolled before this");
    let device = outcome.client.expect("an enrollment describes what it enrolled");
    assert_eq!(device.client_id, "c1");
    assert_eq!(device.scope, Scope::Control as i32);
    assert!(device.fingerprint.starts_with("SHA256:"), "{}", device.fingerprint);

    // What LANDED, rather than what came back. The line is the boundary; the
    // reply is only a description of it.
    let written = std::fs::read_to_string(&h.authorized_keys).expect("the file was written");
    let line =
        written.lines().find(|line| line.contains("ssh-ed25519")).expect("a key reached the file");
    assert!(line.starts_with("restrict,command=\""), "not restricted: {line}");
    assert!(line.contains("--client c1"), "no client id: {line}");
    assert!(line.contains("--scope control"), "no scope: {line}");
    // The comment is ours, not the one the device sent.
    assert!(line.contains("farcooler-iPhone-17-"), "label not ours: {line}");
    assert!(!line.ends_with(" phone"), "their comment survived: {line}");

    let listed = enrolled(&mut client).await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].client_id, "c1");
    assert!(!listed[0].foreign);
    assert_eq!(listed[0].fingerprint, device.fingerprint);
}

#[tokio::test]
async fn enrolling_twice_reports_already_present_rather_than_failing() {
    // The ordinary case, not an edge one: a Mac enrolling itself usually
    // already has its own shell key in that file, and a ceremony offered a
    // runner the device can already reach has to report the grant it has rather
    // than write a second line for the same key.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    client.call(enrollment(KEY, "iPhone", "c1", Scope::Control)).await.expect("first");
    // A second attempt at a DIFFERENT scope under a different name, so this
    // cannot pass by the two requests being identical.
    let result = client
        .call(enrollment(KEY, "iPhone again", "c2", Scope::Read))
        .await
        .expect("an already-enrolled key is a report, not a failure");
    let Some(result::Value::ClientEnroll(again)) = result.value else { panic!("wrong result") };
    assert!(again.already_enrolled, "the second enrollment claimed to be the first");

    // The grant it ALREADY has, not the one that was asked for. Reporting the
    // requested scope would tell a person their phone is read-only while the
    // file still says control.
    let existing = again.client.expect("an already-present report names the grant");
    assert_eq!(existing.client_id, "c1");
    assert_eq!(existing.scope, Scope::Control as i32);

    let listed = enrolled(&mut client).await;
    assert_eq!(listed.len(), 1, "a second line was written for one key: {listed:?}");
}

// ---------------------------------------------------------------------------
// Key B: the plain line
//
// A Mac needs two keys. `ClientEnroll::shell_access` asks for the second one —
// an ordinary SSH key, no forced command — because Zed opens a worktree as
// `ssh://{host}{path}` and a forced command leaves sshd no shell to give it.
// These assert the two things that make that safe to offer: the caller is a
// `host_admin` one saying so, and the line lands INSIDE the fence, where it is
// listed and revoked like any other.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn neither_a_read_nor_a_control_client_can_ask_for_a_shell_key() {
    // `control` is shell-equivalent by another route — it drives a terminal, and
    // a terminal appends to `authorized_keys` — so this gate is not what stops a
    // determined control client from getting a shell. It is what stops one from
    // getting a MANAGED shell key without the runner recording who asked, and it
    // keeps `client.enroll` at one scope rather than two.
    for scope in [Scope::Read, Scope::Control] {
        let h = start(scope).await;
        let mut client = connect(&h).await;
        match client.call(shell_enrollment(KEY, "MacBook Air", "mac-1")).await {
            Err(ClientError::Daemon { code, retryable, .. }) => {
                assert_eq!(code, ErrorCode::ScopeDenied as i32, "at {scope:?}");
                assert!(!retryable, "retrying a scope denial can never succeed");
            }
            other => panic!("expected a scope denial at {scope:?}, got {other:?}"),
        }
        assert!(!h.authorized_keys.exists(), "a refused enrollment created the file");
    }
}

#[tokio::test]
async fn a_shell_key_asked_for_below_host_admin_is_refused_even_from_an_admin() {
    // The request has to agree with itself. A plain line is a shell on this
    // account, which is every power the account has, so `scope: control` beside
    // `shell_access: true` is a caller passing through the scope it uses for
    // Key A — and the coherent reading of that is a mistake, not a request for
    // three quarters of a shell.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    for scope in [Scope::Read, Scope::Control, Scope::Unspecified] {
        let request = enrollment_of(KEY, "MacBook Air", "mac-1", scope, true);
        match client.call(request).await {
            Err(ClientError::Daemon { code, message, .. }) => {
                assert_eq!(code, ErrorCode::InvalidArgument as i32, "at {scope:?}");
                // The field to change, and never the parser's own words.
                assert!(message.contains("scope"), "which field? {message}");
            }
            other => panic!("expected INVALID_ARGUMENT at {scope:?}, got {other:?}"),
        }
    }
    assert!(!h.authorized_keys.exists(), "a refused enrollment created the file");
}

#[tokio::test]
async fn enrolling_a_mac_writes_two_lines_under_one_id_and_lists_them_apart() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    // The same device, twice, with the same id — which is the shape a Mac has.
    client.call(enrollment(KEY, "MacBook Air", "mac-1", Scope::Control)).await.expect("key A");
    let result = client.call(shell_enrollment(OTHER_KEY, "MacBook Air", "mac-1")).await.expect("B");
    let Some(result::Value::ClientEnroll(outcome)) = result.value else { panic!("wrong result") };
    assert!(!outcome.already_enrolled, "the same id in the other shape read as a duplicate");
    let key_b = outcome.client.expect("an enrollment describes what it enrolled");
    assert!(key_b.shell_access, "the plain line was not reported as shell access");
    assert_eq!(key_b.client_id, "mac-1", "the plain line lost the device it belongs to");
    // No scope, because it grants none of this daemon's: nothing arrives on it.
    assert_eq!(key_b.scope, Scope::Unspecified as i32);

    // What LANDED. The plain line is the whole point, so it is asserted byte for
    // byte in the ways that matter: no options field at all, and a comment this
    // runner chose rather than the one the device sent.
    let written = std::fs::read_to_string(&h.authorized_keys).expect("the file was written");
    let plain = written
        .lines()
        .find(|line| line.starts_with("ssh-ed25519 "))
        .expect("a plain line reached the file");
    assert!(!plain.contains("restrict"), "the shell key was restricted: {plain}");
    assert!(!plain.contains("command="), "the shell key carried a forced command: {plain}");
    assert!(plain.contains("farcooler-shell-"), "nothing says we wrote it: {plain}");
    assert!(plain.ends_with(".mac-1"), "the device is not named on it: {plain}");
    assert!(!plain.ends_with(" laptop"), "their comment survived: {plain}");
    assert!(
        written.lines().any(|line| line.starts_with("restrict,command=\"")),
        "the restricted line went missing: {written}"
    );

    // Two rows for one Mac, which an app shows as "Far Cooler access" and
    // "shell access". Neither is foreign: Far Cooler wrote both.
    let listed = enrolled(&mut client).await;
    assert_eq!(listed.len(), 2, "{listed:?}");
    assert!(listed.iter().all(|c| c.client_id == "mac-1" && !c.foreign));
    assert_eq!(listed.iter().filter(|c| c.shell_access).count(), 1, "{listed:?}");
}

#[tokio::test]
async fn a_macs_two_enrollments_may_land_at_the_same_moment() {
    // The Mac app used to be required to make these two calls one after the
    // other, and the requirement was written down in a comment rather than
    // enforced anywhere: `enrollment` read the fence, then asked `fence::write`
    // to take the lock, so two enrollments in the same instant each rebuilt the
    // block from a snapshot taken before the other's write and one key was
    // silently dropped — a Mac the app says is enrolled that has no shell, or no
    // Far Cooler access at all. `fence::update` holds the lock across the read
    // now, and this is that promise at the door a device actually knocks on.
    //
    // Two connections, because one client's calls are answered in order and
    // would prove nothing about two arriving together.
    let h = start(Scope::HostAdmin).await;
    let (mut a, mut b) = (connect(&h).await, connect(&h).await);

    let (first, second) = tokio::join!(
        a.call(enrollment(KEY, "MacBook Air", "mac-1", Scope::Control)),
        b.call(shell_enrollment(OTHER_KEY, "MacBook Air", "mac-1")),
    );
    first.expect("key A");
    second.expect("key B");

    // The file is the authority, so the file is what is asserted — both lines,
    // one id, and the plain one still plain.
    let written = std::fs::read_to_string(&h.authorized_keys).expect("the file was written");
    assert!(
        written.lines().any(|line| line.contains("--client mac-1")),
        "the restricted line was lost to the other enrollment: {written}"
    );
    assert!(
        written.lines().any(|line| line.starts_with("ssh-ed25519 ") && line.ends_with(".mac-1")),
        "the shell line was lost to the other enrollment: {written}"
    );
    let listed = enrolled(&mut a).await;
    assert_eq!(listed.len(), 2, "an enrollment was lost: {listed:?}");
    assert_eq!(listed.iter().filter(|c| c.shell_access).count(), 1, "{listed:?}");
}

#[tokio::test]
async fn one_key_is_one_line_whichever_shape_came_first() {
    // The decided answer to "what if the same key is enrolled plain and then
    // restricted": it is already enrolled, and nothing is written.
    //
    // Not a symmetry for its own sake. sshd matches a key against the file and
    // takes the FIRST line that matches, so one key in both shapes makes "does
    // this device get a shell" a question about line order in a text file — and
    // makes Far Cooler's own identity assertion depend on the same. A Mac's two
    // keys are two different keys, which is why it has two.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    client.call(shell_enrollment(KEY, "MacBook Air", "mac-1")).await.expect("plain first");
    let result = client
        .call(enrollment(KEY, "MacBook Air", "mac-1", Scope::Control))
        .await
        .expect("an already-enrolled key is a report, not a failure");
    let Some(result::Value::ClientEnroll(again)) = result.value else { panic!("wrong result") };
    assert!(again.already_enrolled, "one key was about to become two lines");
    // The grant it HAS, and `shell_access` is how a caller sees which shape that
    // is — the same reason the reply carries the scope it has rather than the one
    // that was asked for.
    assert!(again.client.expect("a report names the grant").shell_access);

    // And the other way round, with the other key.
    client
        .call(enrollment(OTHER_KEY, "work-mini", "mini-1", Scope::Control))
        .await
        .expect("restricted first");
    let result = client.call(shell_enrollment(OTHER_KEY, "work-mini", "mini-1")).await.expect("b");
    let Some(result::Value::ClientEnroll(again)) = result.value else { panic!("wrong result") };
    assert!(again.already_enrolled, "one key was about to become two lines");
    assert!(!again.client.expect("a report names the grant").shell_access);

    assert_eq!(enrolled(&mut client).await.len(), 2, "one key became two lines");
}

#[tokio::test]
async fn client_list_reports_a_foreign_line_as_foreign() {
    // A line somebody added inside the fence by hand. Dropping it would mean
    // the next enrollment deleted a key Far Cooler did not write, so it is
    // carried through and reported — visibly, as not ours.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    farcooler_core::scratch::private_file(
        &h.authorized_keys,
        format!(
            "{}\n{OTHER_KEY}\n{}\n",
            farcooler_fence::BEGIN,
            farcooler_fence::END
        ),
    );

    let listed = enrolled(&mut client).await;
    assert_eq!(listed.len(), 1);
    assert!(listed[0].foreign, "a hand-added line was reported as ours");
    assert!(listed[0].client_id.is_empty(), "a foreign line claimed a client id");
    // A plain line somebody added by hand looks exactly like a Key B of ours
    // apart from its comment, and the comment is what has to be believed here:
    // reporting this one as `shell_access` would put it inside the set
    // `client.revoke` deletes.
    assert!(!listed[0].shell_access, "a hand-added plain line was claimed as managed");
    assert!(listed[0].fingerprint.starts_with("SHA256:"), "reported by fingerprint at least");

    // And it survives an enrollment beside it.
    client.call(enrollment(KEY, "iPhone", "c1", Scope::Control)).await.expect("enroll");
    let written = std::fs::read_to_string(&h.authorized_keys).unwrap();
    assert!(written.contains(OTHER_KEY), "the hand-added key was deleted: {written}");
    assert_eq!(enrolled(&mut client).await.len(), 2);
}

#[tokio::test]
async fn revoking_removes_the_line_and_leaves_everything_else() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    // A stranger's key ABOVE the fence: the ordinary case, and the one where a
    // botched rewrite costs somebody their own access.
    farcooler_core::scratch::private_file(&h.authorized_keys, format!("{OTHER_KEY}\n"));

    client.call(enrollment(KEY, "iPhone", "c1", Scope::Control)).await.expect("enroll");
    assert_eq!(enrolled(&mut client).await.len(), 1);

    let mut revoke = request("client.revoke");
    revoke.payload = Some(request::Payload::ClientRevoke(farcooler_protocol::v1::ClientRevoke {
        client_id: "c1".into(),
        with_added: false,
    }));
    let result = client.call(revoke).await.expect("client.revoke");
    let Some(result::Value::ClientList(remaining)) = result.value else { panic!("wrong result") };
    assert!(remaining.items.is_empty(), "the revoked device is still listed");

    let written = std::fs::read_to_string(&h.authorized_keys).unwrap();
    assert!(written.starts_with(OTHER_KEY), "somebody else's key went with it: {written}");
    assert!(!written.contains("--client c1"), "the line survived revocation: {written}");
}

#[tokio::test]
async fn revoking_a_mac_removes_both_of_its_keys_and_nothing_else() {
    // What makes the removal copy true: "Removing this Mac also removes the key
    // it shares with Terminal and git. That Mac will lose SSH access to box
    // entirely, not only to Far Cooler." One call, one write, both lines — two
    // calls could half fail and leave a device that is gone from the app and
    // still holds a shell.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    // A stranger's key above the fence: the ordinary case, and the one where a
    // botched rewrite costs somebody their own access.
    farcooler_core::scratch::private_file(&h.authorized_keys, format!("{OTHER_KEY}\n"));

    let mac_a = "ssh-ed25519 \
                 AAAAC3NzaC1lZDI1NTE5AAAAICIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIi mac-a";
    let mac_b = "ssh-ed25519 \
                 AAAAC3NzaC1lZDI1NTE5AAAAIDMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMz mac-b";
    client.call(enrollment(mac_a, "MacBook Air", "mac-1", Scope::Control)).await.expect("key A");
    client.call(shell_enrollment(mac_b, "MacBook Air", "mac-1")).await.expect("key B");
    // A second device, so this cannot pass by removing everything in the block.
    client.call(enrollment(KEY, "iPhone", "phone-1", Scope::Read)).await.expect("the phone");
    assert_eq!(enrolled(&mut client).await.len(), 3);

    let mut revoke = request("client.revoke");
    revoke.payload = Some(request::Payload::ClientRevoke(farcooler_protocol::v1::ClientRevoke {
        client_id: "mac-1".into(),
        with_added: false,
    }));
    let result = client.call(revoke).await.expect("client.revoke");
    let Some(result::Value::ClientList(remaining)) = result.value else { panic!("wrong result") };
    let items = remaining.items;
    assert_eq!(items.len(), 1, "the Mac's two lines were not both removed: {items:?}");
    assert_eq!(items[0].client_id, "phone-1", "the wrong device went");

    let written = std::fs::read_to_string(&h.authorized_keys).unwrap();
    assert!(written.starts_with(OTHER_KEY), "somebody else's key went with it: {written}");
    assert!(!written.contains("--client mac-1"), "the restricted line survived: {written}");
    assert!(!written.contains(".mac-1"), "the shell key survived: {written}");
    assert!(written.contains("--client phone-1"), "the phone lost its access: {written}");
}

#[tokio::test]
async fn revoking_something_nobody_enrolled_says_so() {
    // NOT_FOUND rather than a cheerful success: "revoked" from a runner that
    // revoked nothing is the one answer a person must never be given about a
    // device they are trying to cut off.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    let mut revoke = request("client.revoke");
    revoke.payload = Some(request::Payload::ClientRevoke(farcooler_protocol::v1::ClientRevoke {
        client_id: "never-enrolled".into(),
        with_added: false,
    }));
    match client.call(revoke).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::NotFound as i32),
        other => panic!("expected NOT_FOUND, got {other:?}"),
    }
}

#[tokio::test]
async fn a_key_that_is_not_ed25519_is_refused_with_something_a_form_can_show() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;

    // A real, tiny, valid RSA key: what is refused is its ALGORITHM, and a
    // malformed fixture would pass this assertion for the wrong reason.
    let rsa =
        "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAIH+rq6urq6urq6urq6urq6urq6urq6urq6urq6urq6sB me";
    match client.call(enrollment(rsa, "laptop", "c1", Scope::Control)).await {
        Err(ClientError::Daemon { code, message, .. }) => {
            assert_eq!(code, ErrorCode::InvalidArgument as i32);
            // Never the parser's own words: they are built from bytes off the
            // wire, and this string is rendered in Settings.
            assert!(!message.contains("ssh-rsa"), "the key reached the message: {message}");
        }
        other => panic!("expected INVALID_ARGUMENT, got {other:?}"),
    }
    assert!(!h.authorized_keys.exists(), "a refused key created the file");
}

#[tokio::test]
async fn this_runner_names_itself_so_a_device_can_record_what_it_enrolled_on() {
    // `host.get` gains the runner id rather than getting a call of its own: the
    // app records a grant per runner, and it already makes this call.
    let h = start(Scope::Read).await;
    let mut client = connect(&h).await;

    let result = client.call(request("host.get")).await.expect("host.get");
    let Some(result::Value::Host(host)) = result.value else { panic!("wrong result") };
    assert!(!host.runner_id.is_empty());
    // The same identity the message already carries in bytes, as text — not a
    // second identifier that could disagree with the first.
    assert_eq!(host.runner_id, uuid::Uuid::from_slice(&host.id).unwrap().to_string());
}

/// Ask a pane for a screen, optionally with `history_lines` of scrollback.
async fn screen_of(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    terminal: &bytes::Bytes,
    history_lines: u32,
) -> farcooler_protocol::v1::TerminalScreen {
    let mut req = request("terminal.screen");
    req.target_resource_id = Some(terminal.clone());
    req.payload = Some(request::Payload::TerminalScreenRequest(
        farcooler_protocol::v1::TerminalScreenRequest { known_revision: 0, history_lines },
    ));
    let result = client.call(req).await.expect("terminal.screen");
    let Some(result::Value::TerminalScreen(s)) = result.value else { panic!("wrong result") };
    s
}

/// A shell pane with two hundred numbered lines behind it, which is more than
/// the pane is tall, so most of them are scrollback by the time this returns.
///
/// The lines are printed by a pipeline rather than a loop because the pane runs
/// the developer's own login shell — `preset_command` in
/// `crates/daemon/src/service.rs` — and a `for` loop is spelled differently in
/// fish than in bash. A pipeline is the same sentence in all of them.
///
/// The `TempDir` comes back to be held, for the reason `registered_repository`
/// gives: dropping it deletes the worktree out from under the running pane.
async fn pane_with_scrollback(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
) -> (tempfile::TempDir, bytes::Bytes) {
    let (repo_dir, repository) = registered_repository(client).await;
    let ws = create_worktree(client, repository, "scroll", "feat/scroll", "shell").await;
    let terminal = terminals(client)
        .await
        .into_iter()
        .find(|t| t.worktree_id == ws.id)
        .expect("terminal");

    let mut write = request("terminal.write");
    write.target_resource_id = Some(terminal.id.clone());
    write.payload = Some(request::Payload::TerminalWrite(
        farcooler_protocol::v1::TerminalWrite {
            payload: bytes::Bytes::from_static(b"seq 1 200 | sed 's/.*/L&-END/'\n"),
        },
    ));
    client.call(write).await.expect("terminal.write");

    // Wait for the last line rather than sleeping: a login shell's startup is
    // whatever this developer's rc files do, and a fixed wait is either flaky
    // or slow.
    let printed = tokio::time::timeout(std::time::Duration::from_secs(15), async {
        loop {
            let s = screen_of(client, &terminal.id, 0).await;
            if String::from_utf8_lossy(&s.contents).contains("L200-END") {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    })
    .await;
    assert_eq!(printed, Ok(true), "the pane never printed the lines this test scrolls through");

    // And then wait for it to stop moving.
    //
    // The shell draws its prompt AFTER the last line of output, so a screen
    // caught the instant `L200-END` appears is a screen that is about to
    // change again. A caller comparing two screens across that moment sees
    // them differ for reasons that have nothing to do with what it is testing
    // — which is how `an_unchanged_screen_still_carries_the_history_that_was_asked_for`
    // failed its own precondition rather than its assertion.
    //
    // Several identical revisions in a row is the pane at rest, and waiting
    // for that beats sleeping for a number: what is being waited on is
    // somebody's login shell finishing whatever their rc files do. Two reads
    // were not enough under load, where a starved shell can sit silent for
    // longer than one poll and then draw its prompt.
    let settled = tokio::time::timeout(std::time::Duration::from_secs(30), async {
        let mut previous = 0u64;
        let mut steady = 0u32;
        loop {
            let now = screen_of(client, &terminal.id, 0).await.revision;
            steady = if now != 0 && now == previous { steady + 1 } else { 0 };
            if steady >= 5 {
                return true;
            }
            previous = now;
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    })
    .await;
    assert_eq!(settled, Ok(true), "the pane never stopped repainting");

    (repo_dir, terminal.id)
}

/// The point of the whole field: a client that asks gets lines it can no longer
/// see.
///
/// Asserting on a line that is NOT in `contents`, not merely on a non-empty
/// `history`. tmux answers the history question for an alternate screen with a
/// copy of the visible screen, and a test that only checked for bytes would
/// pass on exactly that duplicate — which is the failure this field exists to
/// avoid, not one it can be allowed to ship.
#[tokio::test]
async fn a_screen_can_carry_the_scrollback_that_scrolled_off_it() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_repo_dir, terminal) = pane_with_scrollback(&mut client).await;

    let s = screen_of(&mut client, &terminal, 400).await;
    let history = String::from_utf8_lossy(&s.history).to_string();
    let contents = String::from_utf8_lossy(&s.contents).to_string();

    assert!(!history.is_empty(), "the scrollback was asked for and did not arrive");
    assert!(
        !contents.contains("L1-END"),
        "the first line is still on the screen, so this test proves nothing: {contents}"
    );
    assert!(
        history.contains("L1-END"),
        "the history is not the history — it carries no line that left the screen"
    );
    // Ready to feed, not a raw capture: a client writes these bytes straight
    // into an emulator, and a bare LF there is a staircase.
    assert!(!s.history.windows(2).any(|w| w[0] != b'\r' && w[1] == b'\n'), "a bare LF survived");
    assert!(s.history.ends_with(b"\x1b[m\r\n"), "the color the history ended in was left set");
}

/// The ordinary poll, which is nearly every call this method serves.
///
/// The same pane as above, so an empty `history` here is the daemon declining
/// to capture rather than a pane with nothing to capture — the second capture
/// is guarded by this number, and a phone polls several times a second.
#[tokio::test]
async fn a_poll_that_asks_for_no_scrollback_is_sent_none() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_repo_dir, terminal) = pane_with_scrollback(&mut client).await;

    let asked = screen_of(&mut client, &terminal, 400).await;
    assert!(!asked.history.is_empty(), "this pane does have scrollback to decline");

    let polled = screen_of(&mut client, &terminal, 0).await;
    assert!(polled.history.is_empty(), "a poll paid for a capture it did not ask for");
}

/// A client that already holds the screen still needs the scrollback it asked
/// for. "Your screen has not moved" is not an answer to "give me your history".
#[tokio::test]
async fn an_unchanged_screen_still_carries_the_history_that_was_asked_for() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_repo_dir, terminal) = pane_with_scrollback(&mut client).await;

    // Ask until the pane holds still across the pair of calls: under load a
    // late repaint can land between them, and that call answers with a fresh
    // screen instead of the branch under test. Only that is retried; the
    // assertions below run on the first pair that exercised the branch.
    let again = tokio::time::timeout(std::time::Duration::from_secs(30), async {
        loop {
            let first = screen_of(&mut client, &terminal, 0).await;
            let mut req = request("terminal.screen");
            req.target_resource_id = Some(terminal.clone());
            req.payload = Some(request::Payload::TerminalScreenRequest(
                farcooler_protocol::v1::TerminalScreenRequest {
                    known_revision: first.revision,
                    history_lines: 400,
                },
            ));
            let result = client.call(req).await.expect("terminal.screen");
            let Some(result::Value::TerminalScreen(again)) = result.value else {
                panic!("wrong result")
            };
            if again.unchanged {
                return again;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("the pane never held still long enough to exercise the unchanged branch");

    // The screen did not move — nothing was typed into the pane between the two
    // calls — so this is the branch under test rather than a fresh screen.
    assert!(again.unchanged, "the pane changed under the test; the branch was not exercised");
    assert!(again.contents.is_empty(), "an unchanged screen still resent its contents");
    assert!(
        String::from_utf8_lossy(&again.history).contains("L1-END"),
        "the history was withheld because the screen happened to be current"
    );
}

/// The activity trace reaches a client, on both the row and the fleet.
///
/// The failure this exists for is the one this repository keeps finding: a
/// field declared in the proto, generated into the Rust struct, and then never
/// assigned — which compiles, ships, and shows up as a widget that draws
/// nothing. So this asserts on bytes that came back over a real unix socket
/// from the daemon's own `RpcFactory`, not on anything the test put there.
#[tokio::test]
async fn a_terminal_list_carries_the_activity_trace_and_the_fleet_sum() {
    use farcooler_core::trace::{BUCKETS, ENCODED_LEN, Sample};

    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository) = registered_repository(&mut client).await;
    create_worktree(&mut client, repository, "add auth", "feat/add-auth", "shell").await;

    // The terminal the daemon actually opened, by the id the daemon gave it.
    let opened = terminals(&mut client).await;
    assert_eq!(opened.len(), 1, "the worktree came with a terminal");
    let id = uuid::Uuid::from_slice(&opened[0].id).expect("a terminal id");
    assert!(
        opened[0].activity_trace.is_empty(),
        "a terminal that has done nothing must send no trace at all, not 66 zero bytes"
    );

    // Put a known count into the watcher's ring, the way the sampling loop
    // does. The loop itself is not running here — see `start` — so this is the
    // only thing standing in for it, and everything past this point is the real
    // daemon.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs() as i64;
    let worktree = uuid::Uuid::from_slice(&opened[0].worktree_id).expect("a worktree id");
    h.watcher.tick_traces(&std::collections::HashMap::from([(id, worktree)]), now);
    h.watcher.record_trace(id, now, Sample { output: 9, code: 4, commits: 0 });

    let listed = terminals(&mut client).await;
    let trace = &listed[0].activity_trace;
    assert_eq!(trace.len(), ENCODED_LEN, "the row's trace never reached the wire");
    // The newest bucket is the last of the thirteen, in each half.
    let newest_code = u16::from_le_bytes([trace[1 + (BUCKETS - 1) * 2], trace[2 + (BUCKETS - 1) * 2]]);
    let output_at = 1 + BUCKETS * 2;
    let newest_output =
        u16::from_le_bytes([trace[output_at + (BUCKETS - 1) * 2], trace[output_at + 1 + (BUCKETS - 1) * 2]]);
    assert_eq!(newest_code, 4, "the upper half did not survive the wire");
    assert_eq!(newest_output, 9, "the lower half did not survive the wire");

    // The anchor beside it: the newest bucket's absolute index, at the width
    // byte 0 declares (five minutes, for a trace this young). Bounded by the
    // clock on either side of the call rather than equal to one reading, so a
    // five-minute boundary crossed mid-test cannot make this flaky.
    let after = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs() as i64;
    assert_eq!(trace[0] & 0x0f, 0, "a trace this young is on the five-minute width");
    let anchor = listed[0].activity_trace_anchor.expect("the row's anchor never reached the wire");
    assert!(
        (now / 300..=after / 300).contains(&anchor),
        "{anchor} is not the newest five-minute bucket between {now} and {after}"
    );
    assert_eq!(
        opened[0].activity_trace_anchor, None,
        "a terminal with no trace has nothing for an anchor to place"
    );
    // And the push path's copy, which is what the relay is sent: the same
    // number off the same ring, or the card and the app would place one
    // terminal's history in two different columns.
    //
    // The clock is read again AFTER the call, so the range is exactly the
    // buckets `card_stats` could have been in: an anchor one bucket ahead of
    // its bytes — the one-column error this exists to remove — falls outside
    // it, away from a boundary.
    let stats = h.watcher.card_stats(id);
    let later = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs() as i64;
    assert_eq!(stats.trace.len(), ENCODED_LEN);
    let pushed = stats.trace_anchor.expect("the notice's anchor is missing");
    assert!(
        (now / 300..=later / 300).contains(&pushed),
        "{pushed} is not the newest five-minute bucket between {now} and {later}"
    );

    // And the fleet sum on the same reply, with its own anchor on the same
    // terms: the newest bucket at the width its byte 0 declares.
    let result = client.call(request("terminal.list")).await.expect("terminal.list");
    let last = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs() as i64;
    let Some(result::Value::TerminalList(list)) = result.value else { panic!("wrong result") };
    assert_eq!(list.fleet_trace.len(), ENCODED_LEN, "the fleet trace never reached the wire");
    assert_eq!(list.fleet_trace[0] & 0x0f, 0, "a fleet this young is on the five-minute width");
    let fleet_anchor = list.fleet_trace_anchor.expect("the fleet trace's anchor never reached the wire");
    assert!(
        (now / 300..=last / 300).contains(&fleet_anchor),
        "{fleet_anchor} is not the newest five-minute bucket between {now} and {last}"
    );
    let fleet_output = u16::from_le_bytes([
        list.fleet_trace[output_at + (BUCKETS - 1) * 2],
        list.fleet_trace[output_at + 1 + (BUCKETS - 1) * 2],
    ]);
    assert_eq!(fleet_output, 9, "the fleet sum lost the only agent in it");
}

// ---------------------------------------------------------------------------
// The board
//
// What these prove that the store's own tests cannot: that a board request
// crossing the wire reaches the store, that the reply is shaped as a client
// expects, that the scope table gates the writes, and that every write says so
// to everybody else. The split the whole design rests on — mutable
// understanding on the row, an append-only record in notes — is asserted here
// too, because the wire is where a route that collapsed the two would appear.
// ---------------------------------------------------------------------------

/// A registered repository whose name yields a DISTINCTIVE task key prefix.
///
/// Three words, so `derive_prefix` produces `afb` — not the two-letter prefix
/// of a one-word name, and not the `t` fallback. That matters: an assertion
/// that a key starts with the repository's prefix proves nothing if the prefix
/// under test is the one anything returning a constant would also produce.
///
/// Returns the prefix beside the id rather than letting a test spell it out,
/// so the fixture and the expectation cannot drift apart.
async fn board_repository(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
) -> (tempfile::TempDir, bytes::Bytes, String) {
    let dir = tempfile::tempdir().unwrap();
    let repo_path = dir.path().join("agent-factory-board");
    std::fs::create_dir(&repo_path).unwrap();
    for args in [
        vec!["init", "-q", "."],
        vec!["config", "user.email", "t@example.com"],
        vec!["config", "user.name", "t"],
        vec!["config", "commit.gpgsign", "false"],
        vec!["commit", "-q", "--allow-empty", "-m", "base"],
    ] {
        std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo_path)
            .status()
            .unwrap();
    }

    let mut add = request("repository_root.add");
    add.payload = Some(request::Payload::RepositoryRootAdd(
        farcooler_protocol::v1::RepositoryRootAdd {
            absolute_path: dir.path().to_string_lossy().into_owned(),
            typed_confirmation: String::new(),
        },
    ));
    client.call(add).await.expect("repository_root.add");

    let mut register = request("repository.register");
    register.payload = Some(request::Payload::RepositoryRegister(
        farcooler_protocol::v1::RepositoryRegister {
            relative_path: repo_path.to_string_lossy().into_owned(),
        },
    ));
    let result = client.call(register).await.expect("repository.register");
    let Some(result::Value::Repository(repository)) = result.value else {
        panic!("wrong result")
    };
    // The initials of `agent-factory-board`, from the store's own rule.
    (dir, repository.id, "afb".to_string())
}

fn into_task(result: farcooler_protocol::v1::Result) -> farcooler_protocol::v1::Task {
    let Some(result::Value::Task(task)) = result.value else { panic!("wrong result") };
    task
}

/// Create a task over the wire, with just a title.
async fn create_task(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    repository: bytes::Bytes,
    title: &str,
) -> farcooler_protocol::v1::Task {
    let mut req = request("task.create");
    req.payload = Some(request::Payload::TaskCreate(farcooler_protocol::v1::TaskCreate {
        repository_id: repository,
        title: title.to_string(),
        ..Default::default()
    }));
    into_task(client.call(req).await.expect("task.create"))
}

/// One task, its record and its blocks, in the shape `task.get` answers with.
async fn task_detail(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    task_id: bytes::Bytes,
) -> farcooler_protocol::v1::TaskDetail {
    let mut req = request("task.get");
    req.payload = Some(request::Payload::TaskGet(farcooler_protocol::v1::TaskGetRequest {
        task_id,
        note_kind: 0,
        notes_limit: None,
    }));
    let result = client.call(req).await.expect("task.get");
    let Some(result::Value::TaskDetail(detail)) = result.value else { panic!("wrong result") };
    detail
}

/// Wait for a `task_changed` naming this task, or give up.
///
/// Returns the actor the event carried, which is the half a client cannot see
/// in its own reply and the half that says whose work it was.
async fn announced_actor(
    events: &mut tokio::sync::broadcast::Receiver<farcooler_protocol::v1::Event>,
    task_id: &bytes::Bytes,
) -> Option<String> {
    tokio::time::timeout(PATIENCE, async {
        loop {
            let event = events.recv().await.expect("the watcher is alive");
            if let Some(farcooler_protocol::v1::event::Payload::TaskChanged(changed)) =
                event.payload
                && changed.task_id == task_id
            {
                return changed.actor;
            }
        }
    })
    .await
    .ok()
}

#[tokio::test]
async fn a_task_created_over_the_wire_comes_back_with_a_key() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, prefix) = board_repository(&mut client).await;

    let mut req = request("task.create");
    req.payload = Some(request::Payload::TaskCreate(farcooler_protocol::v1::TaskCreate {
        repository_id: repository.clone(),
        title: "fix the thing".to_string(),
        intent: "it is broken".to_string(),
        ..Default::default()
    }));
    let task = into_task(client.call(req).await.expect("create"));

    assert!(
        task.key.starts_with(&format!("{prefix}-")),
        "keys are the repository's: {} is not under {prefix}-",
        task.key
    );
    assert_eq!(
        task.status,
        farcooler_protocol::v1::TaskStatus::Backlog as i32,
        "a new task starts in the backlog"
    );
    // The one round trip carried the intent too, so a client never has to show
    // a card that exists with nothing on it.
    assert_eq!(task.intent, "it is broken");
    assert_eq!(task.title, "fix the thing");
    assert_eq!(task.repository_id, repository);

    // And it is on the board, by the read a client actually uses.
    let mut list = request("task.list");
    list.payload = Some(request::Payload::TaskList(
        farcooler_protocol::v1::TaskListRequest {
            repository_id: repository,
            status: 0,
            stale_after_millis: None,
            workspace_id: None,
            page_after: None,
            ..Default::default()
        },
    ));
    let result = client.call(list).await.expect("task.list");
    let Some(result::Value::TaskList(board)) = result.value else { panic!("wrong result") };
    assert_eq!(board.items.len(), 1);
    assert_eq!(board.items[0].key, task.key);
}

/// The key a person types, resolved over the wire in one small reply.
///
/// The read this route exists for: `fc-42` had no route at all, so a client
/// turned one into an id by listing every registered board and comparing every
/// row's key -- intent, acceptance, constraints and all -- and `task block`
/// paid it twice, once per end of the edge.
///
/// Driven through a real socket rather than through `task_ops::get_by_key`,
/// because what is being pinned is the WIRING: the payload arm in `dispatch`,
/// the row in the scope table, and the capability that says an older runner
/// cannot serve this. A unit test on the store function notices none of them.
#[tokio::test]
async fn a_typed_key_resolves_to_its_task_over_the_wire() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, _prefix) = board_repository(&mut client).await;

    let made = create_task(&mut client, repository.clone(), "fix the thing").await;
    create_task(&mut client, repository.clone(), "and the other thing").await;

    let by_key = |key: &str, repo: bytes::Bytes| {
        let mut req = request("task.get_by_key");
        req.payload = Some(request::Payload::TaskGetByKey(
            farcooler_protocol::v1::TaskGetByKeyRequest { repository_id: repo, key: key.to_string() },
        ));
        req
    };

    let result = client.call(by_key(&made.key, repository.clone())).await.expect("get_by_key");
    let Some(result::Value::TaskList(found)) = result.value else { panic!("wrong result") };
    assert_eq!(found.items.len(), 1, "one key, one task: {:?}", found.items);
    assert_eq!(found.items[0].id, made.id);
    // The whole row, so a caller that resolved a key has the task and does not
    // need a second round trip to read it.
    assert_eq!(found.items[0].title, "fix the thing");

    // No board named: every board on the runner, which is what a client asking
    // on somebody's behalf has to be able to do.
    let result = client.call(by_key(&made.key, bytes::Bytes::new())).await.expect("get_by_key");
    let Some(result::Value::TaskList(anywhere)) = result.value else { panic!("wrong result") };
    assert_eq!(anywhere.items.len(), 1);
    assert_eq!(anywhere.items[0].id, made.id);

    // A key nothing carries is an empty list, not a refusal: "which tasks are
    // called this" has a true answer of none, and the caller owns the sentence.
    let result = client.call(by_key("fc-9999", bytes::Bytes::new())).await.expect("get_by_key");
    let Some(result::Value::TaskList(none)) = result.value else { panic!("wrong result") };
    assert!(none.items.is_empty(), "{:?}", none.items);

    // An empty key IS refused. `WHERE key = ''` matches nothing, so answering
    // it would be a confident "no such task" for a caller that forgot a field.
    match client.call(by_key("", bytes::Bytes::new())).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::InvalidArgument as i32, "an empty key is a bug, not a miss")
        }
        other => panic!("expected an empty key to be refused, got {other:?}"),
    }
}

/// The scope table is the security boundary, and a route missing from it is
/// the failure this pins. `rpc.rs` matches on method name, so a new method
/// that nobody added to the table takes whatever the fallback gives it.
#[tokio::test]
async fn a_read_only_device_can_list_tasks_and_cannot_write_one() {
    let h = start(Scope::Read).await;
    let mut client = connect(&h).await;

    let mut list = request("task.list");
    list.payload = Some(request::Payload::TaskList(
        farcooler_protocol::v1::TaskListRequest {
            repository_id: bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()),
            status: 0,
            stale_after_millis: None,
            workspace_id: None,
            page_after: None,
            ..Default::default()
        },
    ));
    client.call(list).await.expect("reading is allowed");

    // A task id that names nothing, deliberately: the scope check happens
    // before the payload is read, so a refusal here is the TABLE refusing and
    // not the store failing to find a row.
    let mut write = request("task.set_status");
    write.payload = Some(request::Payload::TaskSetStatus(
        farcooler_protocol::v1::TaskSetStatus {
            task_id: bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()),
            status: farcooler_protocol::v1::TaskStatus::Done as i32,
            ..Default::default()
        },
    ));
    match client.call(write).await {
        Err(ClientError::Daemon { code, retryable, .. }) => {
            assert_eq!(code, ErrorCode::ScopeDenied as i32);
            assert!(!retryable, "retrying a scope denial can never succeed");
        }
        other => panic!("expected a scope denial, got {other:?}"),
    }

    // Every other write behind the same gate, so a route added at `read` by
    // mistake is caught here rather than in review.
    for method in ["task.create", "task.update", "task.note", "task.block"] {
        match client.call(request(method)).await {
            Err(ClientError::Daemon { code, .. }) => {
                assert_eq!(code, ErrorCode::ScopeDenied as i32, "{method} is not gated")
            }
            other => panic!("expected {method} to be denied, got {other:?}"),
        }
    }
    // And the reads are not, which is what makes the split worth having: a
    // phone that can see the fleet can see what it is working on.
    for method in ["task.get", "task.get_by_key", "task.search"] {
        match client.call(request(method)).await {
            Err(ClientError::Daemon { code, .. }) => assert_ne!(
                code,
                ErrorCode::ScopeDenied as i32,
                "{method} is a read and must not need more than read"
            ),
            other => panic!("expected {method} to fail on its payload, got {other:?}"),
        }
    }
}

/// Understanding is revised on the row; the record is appended to and never
/// edited. The whole design, asserted over the wire.
#[tokio::test]
async fn revising_a_task_rewrites_the_row_and_correcting_the_record_appends_to_it() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, _prefix) = board_repository(&mut client).await;
    let task = create_task(&mut client, repository, "fix the thing").await;

    // A creation writes exactly one note, and it is the `Created` entry — who
    // made this, which is history and so is not a column on the row.
    let before = task_detail(&mut client, task.id.clone()).await;
    assert_eq!(before.notes.len(), 1);
    assert_eq!(
        before.notes[0].kind,
        farcooler_protocol::v1::TaskNoteKind::Created as i32,
        "a task comes into being in its own record"
    );

    // Revise the row. Every field, because this is a whole revision.
    let mut update = request("task.update");
    update.payload = Some(request::Payload::TaskUpdate(farcooler_protocol::v1::TaskUpdate {
        task_id: task.id.clone(),
        expected_version: task.resource_version,
        title: "fix the thing properly".into(),
        intent: "it is broken in two places".into(),
        constraints: vec!["no migration".into()],
        ..Default::default()
    }));
    let revised = into_task(client.call(update).await.expect("task.update"));
    assert_eq!(revised.intent, "it is broken in two places");
    assert_eq!(revised.constraints, ["no migration"]);
    assert!(revised.resource_version > task.resource_version, "a revision moves the version");

    // And wrote NO note. This is the half the design is most easily lost from:
    // a log entry per wording change buries the reasoning the record exists to
    // keep.
    let after = task_detail(&mut client, task.id.clone()).await;
    assert_eq!(after.notes.len(), 1, "revising understanding is not an entry in the record");

    // A stale version is refused rather than merged, so two clients revising
    // the same fields cannot both believe they won.
    let mut stale = request("task.update");
    stale.payload = Some(request::Payload::TaskUpdate(farcooler_protocol::v1::TaskUpdate {
        task_id: task.id.clone(),
        expected_version: task.resource_version,
        title: "something else entirely".into(),
        ..Default::default()
    }));
    match client.call(stale).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::ResourceConflict as i32)
        }
        other => panic!("expected a version conflict, got {other:?}"),
    }

    // Now the record. A decision, then a better one that names it.
    let mut decide = request("task.note");
    decide.payload = Some(request::Payload::TaskNoteAppend(
        farcooler_protocol::v1::TaskNoteAppend {
            task_id: task.id.clone(),
            kind: farcooler_protocol::v1::TaskNoteKind::Decision as i32,
            body: "use sqlite".into(),
            extra_json: r#"{"rejected":["files"]}"#.into(),
            ..Default::default()
        },
    ));
    let result = client.call(decide).await.expect("task.note");
    let Some(result::Value::TaskNote(first)) = result.value else { panic!("wrong result") };
    assert_eq!(first.extra_json, r#"{"rejected":["files"]}"#);

    let mut correct = request("task.note");
    correct.payload = Some(request::Payload::TaskNoteAppend(
        farcooler_protocol::v1::TaskNoteAppend {
            task_id: task.id.clone(),
            kind: farcooler_protocol::v1::TaskNoteKind::Decision as i32,
            body: "use files after all".into(),
            supersedes: Some(first.id.clone()),
            ..Default::default()
        },
    ));
    let result = client.call(correct).await.expect("the correcting note");
    let Some(result::Value::TaskNote(second)) = result.value else { panic!("wrong result") };
    assert_eq!(second.supersedes, Some(first.id.clone()));

    // BOTH are still there, in the order they were written. "We decided X,
    // then learned better and decided Y" is the thing a reader in three weeks
    // needs to see, and an edit would have shown them only Y.
    let record = task_detail(&mut client, task.id.clone()).await;
    let bodies: Vec<_> = record.notes.iter().map(|n| n.body.clone()).collect();
    assert_eq!(bodies, ["fix the thing", "use sqlite", "use files after all"]);

    // There is no route that edits one, and there must never be one: the store
    // has a `BEFORE UPDATE` trigger that refuses unconditionally, so such a
    // route would fail on a caller's data rather than at review.
    for invented in ["task.note_update", "task.note_edit", "task.edit_note"] {
        match client.call(request(invented)).await {
            Err(ClientError::Daemon { code, .. }) => assert_eq!(
                code,
                ErrorCode::CapabilityUnsupported as i32,
                "{invented} exists, and the record is no longer append-only"
            ),
            other => panic!("expected {invented} not to exist, got {other:?}"),
        }
    }

    // And the search that makes the record worth keeping finds both, flagging
    // the one that was retracted.
    let mut search = request("task.search");
    search.payload = Some(request::Payload::TaskSearch(
        farcooler_protocol::v1::TaskSearchRequest {
            repository_id: record.task.expect("a task").repository_id,
            query: "use".into(),
            kind: farcooler_protocol::v1::TaskNoteKind::Decision as i32,
        },
    ));
    let result = client.call(search).await.expect("task.search");
    let Some(result::Value::TaskNoteHitList(hits)) = result.value else { panic!("wrong result") };
    let found: Vec<_> =
        hits.items.iter().map(|h| (h.note.as_ref().unwrap().body.clone(), h.superseded)).collect();
    assert_eq!(found, [("use sqlite".into(), true), ("use files after all".into(), false)]);
}

/// Every write says so, naming who caused it.
///
/// The half a client cannot see in its own reply. Without it every OTHER
/// connected client draws the old board until something unrelated happens —
/// and for a status move there is not even a version bump to notice, because
/// `Store::set_task_status` deliberately does not make one.
#[tokio::test]
async fn every_board_write_announces_and_says_whose_work_it_was() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, _prefix) = board_repository(&mut client).await;

    let mut events = h.watcher.subscribe();
    let mut req = request("task.create");
    req.payload = Some(request::Payload::TaskCreate(farcooler_protocol::v1::TaskCreate {
        repository_id: repository.clone(),
        title: "fix the thing".to_string(),
        actor: "manager".to_string(),
        ..Default::default()
    }));
    let task = into_task(client.call(req).await.expect("task.create"));
    assert_eq!(
        announced_actor(&mut events, &task.id).await.as_deref(),
        Some("manager"),
        "a creation nobody is told about is a card only one client has"
    );

    // A second task to block on, and a terminal-shaped actor for the writes
    // that follow — an entry saying an agent decided something is only useful
    // if you can go and see which pane said it.
    let other = create_task(&mut client, repository, "the other thing").await;
    let terminal = uuid::Uuid::now_v7();
    let agent = format!("agent:{terminal}");

    let mut mv = request("task.set_status");
    mv.payload = Some(request::Payload::TaskSetStatus(
        farcooler_protocol::v1::TaskSetStatus {
            task_id: task.id.clone(),
            status: farcooler_protocol::v1::TaskStatus::InProgress as i32,
            actor: agent.clone(),
        },
    ));
    let moved = into_task(client.call(mv).await.expect("task.set_status"));
    assert_eq!(moved.status, farcooler_protocol::v1::TaskStatus::InProgress as i32);
    assert_eq!(
        announced_actor(&mut events, &task.id).await.as_deref(),
        Some(agent.as_str()),
        "a move announces, and it is the only signal a move produces"
    );

    let mut note = request("task.note");
    note.payload = Some(request::Payload::TaskNoteAppend(
        farcooler_protocol::v1::TaskNoteAppend {
            task_id: task.id.clone(),
            kind: farcooler_protocol::v1::TaskNoteKind::Finding as i32,
            body: "the parser eats the escape".into(),
            actor: agent.clone(),
            ..Default::default()
        },
    ));
    client.call(note).await.expect("task.note");
    assert_eq!(announced_actor(&mut events, &task.id).await.as_deref(), Some(agent.as_str()));

    let mut update = request("task.update");
    update.payload = Some(request::Payload::TaskUpdate(farcooler_protocol::v1::TaskUpdate {
        task_id: task.id.clone(),
        expected_version: moved.resource_version,
        title: "fix the thing properly".into(),
        actor: agent.clone(),
        ..Default::default()
    }));
    client.call(update).await.expect("task.update");
    assert_eq!(announced_actor(&mut events, &task.id).await.as_deref(), Some(agent.as_str()));

    let mut block = request("task.block");
    block.payload = Some(request::Payload::TaskBlockSet(
        farcooler_protocol::v1::TaskBlockSet {
            task_id: task.id.clone(),
            blocked_by: other.id.clone(),
            reason: Some("waiting on the parser".into()),
            clear: false,
            actor: agent.clone(),
        },
    ));
    let result = client.call(block).await.expect("task.block");
    let Some(result::Value::TaskBlockList(blocks)) = result.value else { panic!("wrong result") };
    assert_eq!(blocks.items.len(), 1);
    assert_eq!(blocks.items[0].blocked_by, other.id);
    assert_eq!(blocks.items[0].reason, "waiting on the parser");
    assert_eq!(announced_actor(&mut events, &task.id).await.as_deref(), Some(agent.as_str()));

    // Re-asserting the same edge with no `reason` on the wire leaves the reason
    // alone, all the way through the route rather than only in the store.
    //
    // This layer is where the data loss actually lived: the store took a
    // `&str`, so `block` had to produce one, and `&req.reason` on an
    // implicit-presence field produced `""` for every caller who had not
    // mentioned a reason -- which the upsert then wrote over words somebody
    // had taken the trouble to type. Any `unwrap_or_default()` put back here
    // fails this assertion; the store's own tests would not notice, because
    // the store would be doing exactly what it was told.
    let mut again = request("task.block");
    again.payload = Some(request::Payload::TaskBlockSet(
        farcooler_protocol::v1::TaskBlockSet {
            task_id: task.id.clone(),
            blocked_by: other.id.clone(),
            reason: None,
            clear: false,
            actor: agent.clone(),
        },
    ));
    let result = client.call(again).await.expect("task.block again");
    let Some(result::Value::TaskBlockList(blocks)) = result.value else { panic!("wrong result") };
    // The count holds at one under every way of getting the reason wrong, so
    // it cannot fire first and leave the line below it unproven.
    assert_eq!(blocks.items.len(), 1, "re-asserting an edge writes no second one");
    assert_eq!(
        blocks.items[0].reason, "waiting on the parser",
        "saying nothing about the reason is not the same as saying it is nothing"
    );
    assert_eq!(announced_actor(&mut events, &task.id).await.as_deref(), Some(agent.as_str()));

    // Clearing it is the same route in the other direction, and announces too.
    let mut clear = request("task.block");
    clear.payload = Some(request::Payload::TaskBlockSet(
        farcooler_protocol::v1::TaskBlockSet {
            task_id: task.id.clone(),
            blocked_by: other.id.clone(),
            reason: None,
            clear: true,
            actor: agent.clone(),
        },
    ));
    let result = client.call(clear).await.expect("task.block clear");
    let Some(result::Value::TaskBlockList(blocks)) = result.value else { panic!("wrong result") };
    assert!(blocks.items.is_empty(), "the edge is gone and the reply says so");
    assert_eq!(announced_actor(&mut events, &task.id).await.as_deref(), Some(agent.as_str()));

    // A cycle is refused rather than written. A deadlock the manager never
    // resolves presents as a queue that quietly stopped moving.
    let mut cycle = request("task.block");
    cycle.payload = Some(request::Payload::TaskBlockSet(
        farcooler_protocol::v1::TaskBlockSet {
            task_id: task.id.clone(),
            blocked_by: task.id.clone(),
            reason: Some("itself".into()),
            clear: false,
            actor: agent,
        },
    ));
    match client.call(cycle).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::InvalidArgument as i32)
        }
        other => panic!("expected a cycle to be refused, got {other:?}"),
    }
}

/// Four different `INVALID_ARGUMENT` refusals, told apart by a real client.
///
/// The failure this ends: the code was the whole answer, so a cycle, a blocker
/// naming no task, a bad actor and a missing title all arrived as the bare word
/// `invalid-argument`. A client had to guess which producer fired from the call
/// it had just made -- `farcooler task block` guessed "those two tasks would end
/// up waiting on each other" for every one of them -- and a wrong guess is a
/// confident, wrong sentence in front of somebody.
///
/// Asserted here rather than in `core`, because this is the WORD as it comes
/// off a socket: `DomainError::what` returning the right string proves nothing
/// about whether either place that builds an `Error` frame put it in. And the
/// exact words are pinned, not merely their difference -- the CLI switches on
/// them, so renaming one on this side without the other is a sentence that
/// silently reverts to the guess.
#[tokio::test]
async fn a_refusal_names_which_argument_it_refused() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, _prefix) = board_repository(&mut client).await;

    let task = create_task(&mut client, repository.clone(), "fix the thing").await;

    /// The `what` a refusal carried, or a panic naming what came back instead.
    fn argument(outcome: Result<farcooler_protocol::v1::Result, ClientError>) -> String {
        match outcome {
            Err(ClientError::Daemon { code, what, .. }) => {
                assert_eq!(
                    code,
                    ErrorCode::InvalidArgument as i32,
                    "this test is about telling invalid arguments apart"
                );
                what
            }
            other => panic!("expected a refusal, got {other:?}"),
        }
    }

    // A title that is nothing at all.
    let mut blank = request("task.create");
    blank.payload = Some(request::Payload::TaskCreate(farcooler_protocol::v1::TaskCreate {
        repository_id: repository.clone(),
        title: "   ".into(),
        ..Default::default()
    }));
    assert_eq!(argument(client.call(blank).await), "title");

    // A word that is not an actor. Deliberately not empty, which means `user`.
    let mut who = request("task.set_status");
    who.payload = Some(request::Payload::TaskSetStatus(
        farcooler_protocol::v1::TaskSetStatus {
            task_id: task.id.clone(),
            status: farcooler_protocol::v1::TaskStatus::Done as i32,
            actor: "agent:not-a-uuid".into(),
        },
    ));
    assert_eq!(argument(client.call(who).await), "actor");

    // A task waiting on itself.
    let mut cycle = request("task.block");
    cycle.payload = Some(request::Payload::TaskBlockSet(
        farcooler_protocol::v1::TaskBlockSet {
            task_id: task.id.clone(),
            blocked_by: task.id.clone(),
            reason: Some("itself".into()),
            clear: false,
            ..Default::default()
        },
    ));
    assert_eq!(argument(client.call(cycle).await), "cycle");

    // A task waiting on one that is not there. The same code as the cycle
    // above and a different fix, which is the entire point of this field.
    let mut ghost = request("task.block");
    ghost.payload = Some(request::Payload::TaskBlockSet(
        farcooler_protocol::v1::TaskBlockSet {
            task_id: task.id.clone(),
            blocked_by: bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()),
            reason: Some("a ghost".into()),
            clear: false,
            ..Default::default()
        },
    ));
    assert_eq!(argument(client.call(ghost).await), "blocked_by");

    // And a code that is its own whole answer carries no argument, so a client
    // cannot start switching on a word that was never promised.
    let mut missing = request("task.get");
    missing.payload = Some(request::Payload::TaskGet(farcooler_protocol::v1::TaskGetRequest {
        task_id: bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes()),
        note_kind: 0,
        notes_limit: None,
    }));
    match client.call(missing).await {
        Err(ClientError::Daemon { code, what, .. }) => {
            assert_eq!(code, ErrorCode::NotFound as i32);
            assert_eq!(what, "", "a code that says it all carries nothing else");
        }
        other => panic!("expected a not-found, got {other:?}"),
    }
}

/// Blocking a task on one that does not exist, from a client that did not
/// resolve the blocker first.
///
/// `farcooler task block` cannot reach this -- it resolves both ends through
/// `find_task` before it sends -- and anything else that speaks the protocol
/// can, which is the whole reason the check lives in the store. Until it did,
/// `blocked_by` fell through to the foreign key, came back
/// `RESOURCE_CONFLICT`, and rendered as "this task changed while you were
/// reading it. read it again and reapply the change": advice that fails
/// identically however many times it is followed, because nothing had changed.
#[tokio::test]
async fn blocking_a_task_on_one_that_does_not_exist_is_refused_followably() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, _prefix) = board_repository(&mut client).await;

    let task = create_task(&mut client, repository.clone(), "fix the thing").await;
    let ghost = bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes());

    let mut block = request("task.block");
    block.payload = Some(request::Payload::TaskBlockSet(
        farcooler_protocol::v1::TaskBlockSet {
            task_id: task.id.clone(),
            blocked_by: ghost,
            reason: Some("waiting on a ghost".into()),
            clear: false,
            ..Default::default()
        },
    ));
    match client.call(block).await {
        Err(ClientError::Daemon { code, retryable, .. }) => {
            assert_ne!(
                code,
                ErrorCode::ResourceConflict as i32,
                "a conflict tells the caller to re-read and retry, which never ends here"
            );
            assert_eq!(code, ErrorCode::InvalidArgument as i32, "the argument is what is wrong");
            assert!(!retryable, "no amount of retrying makes that id name a task");
        }
        other => panic!("expected the blocker to be refused, got {other:?}"),
    }

    // And nothing was written, read back over the wire rather than assumed
    // from the refusal. A task left waiting on a row that does not exist is a
    // queue that stops moving with nothing anywhere saying why.
    //
    // As in the store's own test, this sees a refusal that lands below the
    // commit rather than above it. A refusal inside the transaction rolls its
    // work back, which leaves the board identical to a correct refusal --
    // there is nothing there to tell apart, because nothing happened.
    let detail = task_detail(&mut client, task.id.clone()).await;
    assert!(detail.blocks.is_empty(), "a refused block leaves no edge: {:?}", detail.blocks);
}

/// A malformed request leaves NOTHING on the board.
///
/// The failure this pins is deterministic, not a rare interleaving: a client
/// sends an acceptance item whose id is not sixteen bytes of uuid, or a
/// malformed `worktree_id`, and if either is validated after `create_task` has
/// committed then a titled task with a `Created` note and no intent is sitting
/// on the board — with NO announce, so nothing tells any client it appeared.
/// The caller reads `InvalidArgument`, fixes its request, retries, and now
/// there are two, the first having burned a key number.
///
/// So this asserts on what the store HOLDS, read back over the wire, rather
/// than on the error the call returned. The error is identical whether the
/// validation ran before the write or after it, which is exactly why asserting
/// on it would pass against the broken ordering.
#[tokio::test]
async fn a_create_that_is_refused_leaves_no_task_behind_and_burns_no_key() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, prefix) = board_repository(&mut client).await;

    /// The board as the store holds it, not as any reply described it.
    async fn board(
        client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
        repository: bytes::Bytes,
    ) -> Vec<farcooler_protocol::v1::Task> {
        let mut list = request("task.list");
        list.payload = Some(request::Payload::TaskList(
            farcooler_protocol::v1::TaskListRequest {
                repository_id: repository,
                status: 0,
                stale_after_millis: None,
                workspace_id: None,
                page_after: None,
                ..Default::default()
            },
        ));
        let result = client.call(list).await.expect("task.list");
        let Some(result::Value::TaskList(board)) = result.value else { panic!("wrong result") };
        board.items
    }

    assert!(board(&mut client, repository.clone()).await.is_empty(), "the fixture starts empty");

    // Sixteen bytes short of a uuid, on an acceptance item.
    let mut bad_item = request("task.create");
    bad_item.payload = Some(request::Payload::TaskCreate(farcooler_protocol::v1::TaskCreate {
        repository_id: repository.clone(),
        title: "fix the thing".into(),
        acceptance: vec![farcooler_protocol::v1::TaskAcceptanceItem {
            id: bytes::Bytes::from_static(b"nope"),
            text: "the suite is green".into(),
            met: false,
        }],
        ..Default::default()
    }));
    match client.call(bad_item).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::InvalidArgument as i32)
        }
        other => panic!("expected a malformed acceptance id to be refused, got {other:?}"),
    }
    assert!(
        board(&mut client, repository.clone()).await.is_empty(),
        "a refused create wrote a task anyway, and announced nothing about it"
    );

    // And the other conversion that runs after the title: the lane id.
    let mut bad_lane = request("task.create");
    bad_lane.payload = Some(request::Payload::TaskCreate(farcooler_protocol::v1::TaskCreate {
        repository_id: repository.clone(),
        title: "fix the thing".into(),
        worktree_id: Some(bytes::Bytes::from_static(b"not a worktree")),
        ..Default::default()
    }));
    match client.call(bad_lane).await {
        Err(ClientError::Daemon { code, .. }) => {
            assert_eq!(code, ErrorCode::InvalidArgument as i32)
        }
        other => panic!("expected a malformed worktree_id to be refused, got {other:?}"),
    }
    assert!(
        board(&mut client, repository.clone()).await.is_empty(),
        "a refused create wrote a task anyway, and announced nothing about it"
    );

    // Nothing was written, so nothing was consumed either: the first task this
    // repository actually accepts is still number one. A create that had
    // committed and then failed would leave this at `afb-3`, and the two rows
    // it left behind would be invisible to every client until a refresh.
    let good = create_task(&mut client, repository.clone(), "fix the thing").await;
    assert_eq!(good.key, format!("{prefix}-1"), "a refused create burned a key number");
    assert_eq!(board(&mut client, repository).await.len(), 1);
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

type SocketClient = Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>;

/// Every workspace in a repository, Main first.
async fn workspaces_in(
    client: &mut SocketClient,
    repository: bytes::Bytes,
) -> Vec<farcooler_protocol::v1::Workspace> {
    let mut r = request("workspace.list");
    r.target_resource_id = Some(repository);
    let Some(result::Value::WorkspaceList(list)) = client.call(r).await.expect("workspace.list").value
    else {
        panic!("wrong result")
    };
    list.items
}

async fn main_workspace(
    client: &mut SocketClient,
    repository: bytes::Bytes,
) -> farcooler_protocol::v1::Workspace {
    let all = workspaces_in(client, repository).await;
    all.into_iter().find(|w| w.is_main).expect("every registered repository has a Main")
}

fn workspace_create(repository: bytes::Bytes, name: &str, prefix: &str) -> farcooler_protocol::v1::Request {
    let mut r = request("workspace.create");
    r.target_resource_id = Some(repository);
    r.payload = Some(request::Payload::WorkspaceCreate(farcooler_protocol::v1::WorkspaceCreate {
        name: name.into(),
        task_prefix: prefix.into(),
    }));
    r
}

async fn create_workspace(
    client: &mut SocketClient,
    repository: bytes::Bytes,
    name: &str,
    prefix: &str,
) -> farcooler_protocol::v1::Workspace {
    let result = client.call(workspace_create(repository, name, prefix)).await.expect("workspace.create");
    let Some(result::Value::Workspace(workspace)) = result.value else { panic!("wrong result") };
    workspace
}

/// A task filed on one board by naming the workspace alone.
async fn create_task_on(
    client: &mut SocketClient,
    workspace: bytes::Bytes,
    title: &str,
) -> farcooler_protocol::v1::Task {
    let mut req = request("task.create");
    req.required_capabilities = vec![farcooler_protocol::capability::WORKSTREAMS.into()];
    req.payload = Some(request::Payload::TaskCreate(farcooler_protocol::v1::TaskCreate {
        workspace_id: Some(workspace),
        title: title.to_string(),
        ..Default::default()
    }));
    into_task(client.call(req).await.expect("task.create"))
}

/// One board, by the workspace alone.
async fn list_tasks_on(
    client: &mut SocketClient,
    workspace: bytes::Bytes,
) -> Vec<farcooler_protocol::v1::Task> {
    let mut list = request("task.list");
    list.required_capabilities = vec![farcooler_protocol::capability::WORKSTREAMS.into()];
    list.payload = Some(request::Payload::TaskList(farcooler_protocol::v1::TaskListRequest {
        workspace_id: Some(workspace),
        ..Default::default()
    }));
    let result = client.call(list).await.expect("task.list");
    let Some(result::Value::TaskList(board)) = result.value else { panic!("wrong result") };
    board.items
}

/// Every board in a repository.
async fn list_tasks_in(
    client: &mut SocketClient,
    repository: bytes::Bytes,
) -> Vec<farcooler_protocol::v1::Task> {
    let mut list = request("task.list");
    list.payload = Some(request::Payload::TaskList(farcooler_protocol::v1::TaskListRequest {
        repository_id: repository,
        ..Default::default()
    }));
    let result = client.call(list).await.expect("task.list");
    let Some(result::Value::TaskList(board)) = result.value else { panic!("wrong result") };
    board.items
}

/// The next `task_changed` naming this task, or a panic after two seconds.
async fn next_task_changed(
    events: &mut tokio::sync::broadcast::Receiver<farcooler_protocol::v1::Event>,
    task_id: &bytes::Bytes,
) -> farcooler_protocol::v1::TaskChanged {
    tokio::time::timeout(PATIENCE, async {
        loop {
            let event = events.recv().await.expect("the watcher is alive");
            if let Some(farcooler_protocol::v1::event::Payload::TaskChanged(changed)) = event.payload
                && changed.task_id == task_id
            {
                return changed;
            }
        }
    })
    .await
    .expect("a task_changed for this task")
}

/// The refusal's `what` and `message`, or a panic naming what came back.
fn refusal(outcome: Result<farcooler_protocol::v1::Result, ClientError>) -> (String, String) {
    match outcome {
        Err(ClientError::Daemon { code, what, message, .. }) => {
            assert_eq!(code, ErrorCode::InvalidArgument as i32, "{what}: {message}");
            (what, message)
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// Registering a repository makes its Main, and Main owns the main checkout
/// from the start: claimed explicitly, not left for a signal to guess.
#[tokio::test]
async fn a_registered_repository_lists_its_main_workspace() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, prefix) = board_repository(&mut client).await;

    let list = workspaces_in(&mut client, repository.clone()).await;
    assert_eq!(list.len(), 1, "{list:?}");
    let main = &list[0];
    assert!(main.is_main);
    assert_eq!(main.name, "Main");
    assert_eq!(main.task_prefix, prefix);
    assert_eq!(main.repository_id, repository);
    assert!(
        main.home.as_deref().is_some_and(|home| home.ends_with(&uuid_of(&main.id).to_string())),
        "the home is keyed by id, for host_admin: {:?}",
        main.home
    );

    let checkout = worktrees(&mut client)
        .await
        .into_iter()
        .find(|w| w.is_main_checkout && w.repository_id == repository)
        .expect("registration adopts the main checkout");
    assert_eq!(checkout.workspace_id.as_ref(), Some(&main.id), "Main owns the main checkout");
    assert_eq!(checkout.claim_source.as_deref(), Some("explicit"));
}

fn uuid_of(bytes: &[u8]) -> uuid::Uuid {
    uuid::Uuid::from_slice(bytes).expect("a uuid")
}

#[tokio::test]
async fn a_task_created_on_a_workspace_is_announced_with_it() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, _prefix) = board_repository(&mut client).await;
    let billing = create_workspace(&mut client, repository.clone(), "Billing", "bil").await;
    assert!(!billing.is_main);
    assert_eq!(billing.ordinal, 1);

    let mut events = h.watcher.subscribe();
    let task = create_task_on(&mut client, billing.id.clone(), "t").await;
    assert_eq!(task.key, "bil-1", "the workspace's prefix, not the repository's");
    assert_eq!(task.workspace_id, billing.id);
    assert_eq!(task.repository_id, repository, "found from the workspace");
    let changed = next_task_changed(&mut events, &task.id).await;
    assert_eq!(changed.workspace_id.as_ref(), Some(&billing.id));
    assert_eq!(changed.from_workspace_id, None, "nothing moved");

    // A caller that names only the repository, as every client before
    // workspaces does, files on Main.
    let main = main_workspace(&mut client, repository.clone()).await;
    let old = create_task(&mut client, repository.clone(), "old").await;
    assert_eq!(old.workspace_id, main.id);
    assert_eq!(next_task_changed(&mut events, &old.id).await.workspace_id.as_ref(), Some(&main.id));

    // A workspace in another repository than the one named is refused.
    let (_other_dir, other) = registered_repository(&mut client).await;
    let mut req = request("task.create");
    req.payload = Some(request::Payload::TaskCreate(farcooler_protocol::v1::TaskCreate {
        repository_id: other,
        workspace_id: Some(billing.id.clone()),
        title: "t".into(),
        ..Default::default()
    }));
    assert_eq!(refusal(client.call(req).await).0, "other_repository");
}

#[tokio::test]
async fn moving_a_task_moves_its_board() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, prefix) = board_repository(&mut client).await;
    let main = main_workspace(&mut client, repository.clone()).await;
    let billing = create_workspace(&mut client, repository.clone(), "Billing", "bil").await;
    let task = create_task_on(&mut client, main.id.clone(), "t").await;
    assert_eq!(task.key, format!("{prefix}-1"));

    let mut events = h.watcher.subscribe();
    let mut r = request("task.move");
    r.payload = Some(request::Payload::TaskMove(farcooler_protocol::v1::TaskMove {
        task_ids: vec![task.id.clone()],
        workspace_id: billing.id.clone(),
        actor: "manager".into(),
    }));
    let Some(result::Value::TaskList(moved)) = client.call(r).await.expect("task.move").value else {
        panic!("wrong result")
    };
    assert_eq!(moved.items.len(), 1);
    assert_eq!(moved.items[0].workspace_id, billing.id);
    assert_eq!(moved.items[0].key, task.key, "a moved task keeps its key");

    let changed = next_task_changed(&mut events, &task.id).await;
    assert_eq!(changed.workspace_id.as_ref(), Some(&billing.id), "the board it arrived on");
    assert_eq!(changed.from_workspace_id.as_ref(), Some(&main.id), "and the board it left");
    assert_eq!(changed.actor, "manager");

    assert!(list_tasks_on(&mut client, main.id.clone()).await.is_empty());
    assert_eq!(list_tasks_on(&mut client, billing.id.clone()).await[0].key, task.key);
    // The whole repository still lists it, naming its board.
    let all = list_tasks_in(&mut client, repository).await;
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].workspace_id, billing.id);
}

#[tokio::test]
async fn read_scope_can_list_workspaces_and_cannot_change_one() {
    let h = start(Scope::Read).await;
    let mut client = connect(&h).await;
    let nowhere = bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes());

    // The scope check comes before the payload is read, so an id that names
    // nothing is enough to tell the table's answer from the store's.
    // No target lists every workspace on the runner, of which there are none.
    let Some(result::Value::WorkspaceList(all)) =
        client.call(request("workspace.list")).await.expect("listing is a read").value
    else {
        panic!("wrong result")
    };
    assert!(all.items.is_empty());

    let mut writes = vec![workspace_create(nowhere.clone(), "B", "b")];
    for method in [
        "workspace.rename",
        "workspace.set_prefix",
        "workspace.delete",
        "task.move",
        "worktree.assign",
        "terminal.set_role",
    ] {
        let mut r = request(method);
        r.target_resource_id = Some(nowhere.clone());
        writes.push(r);
    }
    for r in writes {
        let method = r.method.clone();
        match client.call(r).await {
            Err(ClientError::Daemon { code, .. }) => {
                assert_eq!(code, ErrorCode::ScopeDenied as i32, "{method} is not gated")
            }
            other => panic!("expected {method} to be denied, got {other:?}"),
        }
    }
}

/// Each workspace refusal names itself and says a sentence of its own.
#[tokio::test]
async fn a_workspace_refusal_says_which_and_says_it_in_words() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, prefix) = board_repository(&mut client).await;
    let main = main_workspace(&mut client, repository.clone()).await;
    let billing = create_workspace(&mut client, repository.clone(), "Billing", "bil").await;

    let mut said = std::collections::HashMap::new();
    let mut check = |(what, message): (String, String), expected: &str| {
        assert_eq!(what, expected);
        assert!(!message.contains("invalid argument"), "{what} reads as a Rust error: {message}");
        assert!(said.insert(message.clone(), what.clone()).is_none(), "{what} reads like another: {message}");
    };

    // Main's own prefix, in another case: taken, not malformed.
    let taken = workspace_create(repository.clone(), "Again", &prefix.to_uppercase());
    check(refusal(client.call(taken).await), "task_prefix_taken");
    check(refusal(client.call(workspace_create(repository.clone(), "Bad", "1x")).await), "task_prefix");
    check(refusal(client.call(workspace_create(repository.clone(), " ", "ok")).await), "name");

    let mut delete_main = request("workspace.delete");
    delete_main.target_resource_id = Some(main.id.clone());
    check(refusal(client.call(delete_main).await), "main_workspace");

    create_task_on(&mut client, billing.id.clone(), "holds it").await;
    let mut delete_billing = request("workspace.delete");
    delete_billing.target_resource_id = Some(billing.id.clone());
    check(refusal(client.call(delete_billing).await), "workspace_not_empty");

    let (_other_dir, other) = registered_repository(&mut client).await;
    let elsewhere = main_workspace(&mut client, other).await;
    let task = create_task_on(&mut client, main.id.clone(), "t").await;
    let mut away = request("task.move");
    away.payload = Some(request::Payload::TaskMove(farcooler_protocol::v1::TaskMove {
        task_ids: vec![task.id.clone()],
        workspace_id: elsewhere.id.clone(),
        actor: String::new(),
    }));
    check(refusal(client.call(away).await), "other_repository");

    let mut rename = request("workspace.rename");
    rename.target_resource_id = Some(billing.id.clone());
    rename.payload = Some(request::Payload::WorkspaceRename(farcooler_protocol::v1::WorkspaceRename {
        name: "Payments".into(),
        expected_version: Some(billing.resource_version),
    }));
    let Some(result::Value::Workspace(renamed)) = client.call(rename.clone()).await.expect("rename").value else {
        panic!("wrong result")
    };
    assert_eq!(renamed.name, "Payments");
    match client.call(rename).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::ResourceConflict as i32, "a stale version"),
        other => panic!("expected a conflict, got {other:?}"),
    }

    let mut set_prefix = request("workspace.set_prefix");
    set_prefix.target_resource_id = Some(billing.id.clone());
    set_prefix.payload = Some(request::Payload::WorkspaceSetPrefix(farcooler_protocol::v1::WorkspaceSetPrefix {
        task_prefix: "pay".into(),
        expected_version: None,
    }));
    let Some(result::Value::Workspace(repriced)) = client.call(set_prefix).await.expect("set_prefix").value else {
        panic!("wrong result")
    };
    assert_eq!(repriced.task_prefix, "pay");
    // Numbered under the new prefix from one; the task filed as `bil-1` keeps
    // its key.
    assert_eq!(create_task_on(&mut client, billing.id.clone(), "new").await.key, "pay-1");
    assert!(list_tasks_on(&mut client, billing.id.clone()).await.iter().any(|t| t.key == "bil-1"));
}

/// A worktree made for a workspace is claimed by it, its terminal does that
/// workspace's work, and an assignment moves the worktree and its agents
/// together, so no agent is left working for the old owner.
#[tokio::test]
async fn a_worktree_made_for_a_workspace_is_its_until_assigned_away() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, _prefix) = board_repository(&mut client).await;
    let main = main_workspace(&mut client, repository.clone()).await;
    let billing = create_workspace(&mut client, repository.clone(), "Billing", "bil").await;

    let mut create = request("worktree.create");
    create.target_resource_id = Some(repository.clone());
    create.required_capabilities = vec![farcooler_protocol::capability::WORKSTREAMS.into()];
    create.payload = Some(request::Payload::WorktreeCreate(farcooler_protocol::v1::WorktreeCreate {
        task_name: "invoices".into(),
        branch: "invoices".into(),
        base_revision: "HEAD".into(),
        terminal_preset: "shell".into(),
        workspace_id: Some(billing.id.clone()),
        ..Default::default()
    }));
    let Some(result::Value::Worktree(worktree)) = client.call(create).await.expect("worktree.create").value else {
        panic!("wrong result")
    };
    assert_eq!(worktree.workspace_id.as_ref(), Some(&billing.id));
    assert_eq!(worktree.claim_source.as_deref(), Some("explicit"));

    let terminal = terminals(&mut client)
        .await
        .into_iter()
        .find(|t| t.worktree_id == worktree.id)
        .expect("the worktree opened with a shell");
    assert_eq!(terminal.workspace_id.as_ref(), Some(&billing.id), "the owner's work");
    assert_eq!(terminal.role, farcooler_protocol::v1::TerminalRole::Shell as i32);

    let mut set_role = request("terminal.set_role");
    set_role.target_resource_id = Some(terminal.id.clone());
    set_role.payload = Some(request::Payload::TerminalSetRole(farcooler_protocol::v1::TerminalSetRole {
        role: farcooler_protocol::v1::TerminalRole::Agent as i32,
    }));
    let Some(result::Value::Terminal(agent)) = client.call(set_role).await.expect("set_role").value else {
        panic!("wrong result")
    };
    assert_eq!(agent.role, farcooler_protocol::v1::TerminalRole::Agent as i32);

    let mut assign = request("worktree.assign");
    assign.target_resource_id = Some(worktree.id.clone());
    assign.payload = Some(request::Payload::WorktreeAssign(farcooler_protocol::v1::WorktreeAssign {
        workspace_id: main.id.clone(),
    }));
    let Some(result::Value::Worktree(assigned)) = client.call(assign).await.expect("assign").value else {
        panic!("wrong result")
    };
    assert_eq!(assigned.workspace_id.as_ref(), Some(&main.id));
    assert!(
        assigned.foreign_writer_workspace_ids.is_empty(),
        "Billing's agent went with the worktree: {:?}",
        assigned.foreign_writer_workspace_ids
    );
    let moved = terminals(&mut client).await.into_iter().find(|t| t.id == terminal.id).expect("the agent");
    assert_eq!(moved.workspace_id.as_ref(), Some(&main.id), "the agent does Main's work now");

    let mut unspecified = request("terminal.set_role");
    unspecified.target_resource_id = Some(terminal.id.clone());
    unspecified.payload =
        Some(request::Payload::TerminalSetRole(farcooler_protocol::v1::TerminalSetRole { role: 0 }));
    assert_eq!(refusal(client.call(unspecified).await).0, "role");
}

#[tokio::test]
async fn closing_a_pane_announces_the_layout_it_left_behind() {
    // A pane closing changes its window's grid: the survivor grows into the
    // space. Nothing else prompts a client to re-read, so without this event
    // the Mac and the phones draw the old split until something unrelated
    // touches the layout.
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let first = a_terminal(&mut client, &worktree.id, "one").await;
    let split = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        split(&first.id, farcooler_protocol::v1::SplitSide::Right),
    )
    .await;
    let before = split.items[0].panes.iter().find(|p| p.terminal_id == first.id).expect("first");
    let second = split.items[0]
        .panes
        .iter()
        .find(|p| p.terminal_id != first.id)
        .expect("the split pane")
        .terminal_id
        .clone();
    assert!(before.columns < 120, "the split narrowed the first pane: {before:?}");

    let mut events = h.watcher.subscribe();
    let mut stop = request("terminal.stop");
    stop.target_resource_id = Some(second);
    client.call(stop).await.expect("terminal.stop");

    let announced = tokio::time::timeout(PATIENCE, async {
        loop {
            let event = events.recv().await.expect("the watcher is alive");
            if let Some(farcooler_protocol::v1::event::Payload::LayoutChanged(list)) = event.payload {
                return list;
            }
        }
    })
    .await
    .expect("closing a pane announced the window's new layout");
    assert_eq!(announced.worktree_id, worktree.id);
    let window = &announced.items[0];
    assert_eq!(window.panes.len(), 1, "one pane is left: {window:?}");
    let survivor = &window.panes[0];
    assert_eq!(survivor.terminal_id, first.id);
    assert_eq!(survivor.columns, 120, "the survivor took the whole window: {survivor:?}");
}

/// The terminals `worktree` has, from `terminal.list`.
async fn terminals_of(
    client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
    worktree: &bytes::Bytes,
) -> Vec<farcooler_protocol::v1::Terminal> {
    let mut list = request("terminal.list");
    list.target_resource_id = Some(worktree.clone());
    let result = client.call(list).await.expect("terminal.list");
    let Some(result::Value::TerminalList(terminals)) = result.value else { panic!("wrong result") };
    terminals.items
}

/// A web page opens as a pane beside the focused one (ov-435): a real pane in
/// the layout, in web mode, with its page on the record, held open by
/// `pane-host`, and not a mode anything switches to or from.
#[tokio::test]
async fn a_web_page_opens_as_a_pane_beside_the_focused_one() {
    let h = start(Scope::HostAdmin).await;
    // The pane runs the CLI's `pane-host`, which this harness finds where
    // cargo built it. Without it the pane runs a `farcooler` that isn't
    // there and exits, which is no answer about web panes. One that is there
    // may be stale, since this crate's tests don't rebuild the CLI; all this
    // asks of it is `pane-host`, unchanged since ov-435.
    let host = farcooler_daemon::service::cli_binary(std::env::current_exe().ok().as_deref());
    if !host.contains('/') {
        assert!(std::env::var_os("CI").is_none(), "CI builds the workspace, CLI included");
        eprintln!("SKIP: the farcooler CLI isn't built beside this test (cargo build -p farcooler-cli)");
        return;
    }
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let original = a_terminal(&mut client, &worktree.id, "one").await;

    let list = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate {
            command_preset: "web".into(),
            url: Some("https://github.com/".into()),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(list.items.len(), 1, "the page joins the layout");
    assert_eq!(list.items[0].panes.len(), 2, "two panes: the terminal and the page");

    let terminals = terminals_of(&mut client, &worktree.id).await;
    let web = terminals.iter().find(|t| t.id != original.id).expect("the pane the split created");
    assert_eq!(web.pane_mode, farcooler_protocol::v1::PaneMode::Web as i32, "{web:?}");
    assert_eq!(web.web_url.as_deref(), Some("https://github.com/"));
    assert_eq!(
        web.state(),
        farcooler_protocol::v1::TerminalState::Running,
        "pane-host holds the rectangle (running: {:?}, exit: {:?})",
        web.current_command,
        web.exit_status,
    );
    assert_eq!(original.web_url, None, "a shell has no page");

}

/// With nothing to split, the page opens in a window of its own, so an agent
/// needn't check for a layout first.
#[tokio::test]
async fn a_web_page_with_no_layout_opens_in_a_window_of_its_own() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;

    let list = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate {
            command_preset: "web".into(),
            url: Some("https://linear.app/".into()),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(list.items.len(), 1, "one layout: the page's own window");
    let terminals = terminals_of(&mut client, &worktree.id).await;
    assert_eq!(terminals.len(), 1, "{terminals:?}");
    assert_eq!(terminals[0].web_url.as_deref(), Some("https://linear.app/"));
    assert_eq!(terminals[0].pane_mode, farcooler_protocol::v1::PaneMode::Web as i32);
}

/// Anything but http and https is refused before anything is made, and so is
/// a URL on any other preset, or a web pane with none.
#[tokio::test]
async fn a_web_pane_refuses_anything_but_http_and_https() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    a_terminal(&mut client, &worktree.id, "one").await;

    for (preset, url) in [
        ("web", Some("file:///etc/passwd")),
        ("web", Some("javascript:alert(document.cookie)")),
        ("web", Some("https://")),
        ("web", None),
        ("shell", Some("https://github.com/")),
    ] {
        let mut req = request("layout.split");
        req.target_resource_id = Some(worktree.id.clone());
        req.payload = Some(request::Payload::LayoutUpdate(farcooler_protocol::v1::LayoutUpdate {
            command_preset: preset.into(),
            url: url.map(str::to_string),
            ..Default::default()
        }));
        match client.call(req).await {
            Err(ClientError::Daemon { code, .. }) => {
                assert_eq!(code, ErrorCode::InvalidArgument as i32, "{preset} {url:?}")
            }
            other => panic!("{preset} {url:?} was opened, or failed another way: {other:?}"),
        }
        assert_eq!(terminals_of(&mut client, &worktree.id).await.len(), 1, "{preset} {url:?} made a pane");
    }

    // Plain http to a public name only ever shows the system's error.
    let mut req = request("layout.split");
    req.target_resource_id = Some(worktree.id.clone());
    req.payload = Some(request::Payload::LayoutUpdate(farcooler_protocol::v1::LayoutUpdate {
        command_preset: "web".into(),
        url: Some("http://example.com/".into()),
        ..Default::default()
    }));
    assert!(client.call(req).await.is_err(), "http to a public name was opened");

    // L1: the web preset is `layout.split`'s, with a page; a pane made any
    // other way has no page and nothing can fill it in.
    for join_active_group in [false, true] {
        let mut create = request("terminal.create");
        create.target_resource_id = Some(worktree.id.clone());
        create.payload = Some(request::Payload::TerminalCreate(farcooler_protocol::v1::TerminalCreate {
            title: "page".into(),
            command_preset: "web".into(),
            join_active_group,
            prompt: None,
            task_key: None,
            agent: None,
        }));
        match client.call(create).await {
            Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::InvalidArgument as i32),
            other => panic!("terminal.create made a web pane with no page: {other:?}"),
        }
    }
    assert_eq!(terminals_of(&mut client, &worktree.id).await.len(), 1, "no pane was made");
}

/// H1: an agent's `open-url` must not take the owner's keyboard. The owner's
/// shell is the focused pane before the page opens and after, and the page
/// is not; a shell split beside it (the control) does take the keyboard, so
/// the test is about web panes and not about splits never focusing.
#[tokio::test]
async fn a_web_page_never_takes_the_keyboard() {
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let original = a_terminal(&mut client, &worktree.id, "one").await;

    let list = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate {
            command_preset: "web".into(),
            url: Some("https://github.com/".into()),
            ..Default::default()
        },
    )
    .await;
    let panes = &list.items[0].panes;
    assert_eq!(panes.len(), 2, "the page joined the layout");
    let focused: Vec<_> = panes.iter().filter(|p| p.focused).collect();
    assert_eq!(focused.len(), 1, "one pane holds the keyboard: {panes:?}");
    assert_eq!(focused[0].terminal_id, original.id, "the owner's shell kept it: {panes:?}");

    // Control: an ordinary split does take it.
    let list = layout_call(
        &mut client,
        "layout.split",
        &worktree.id,
        farcooler_protocol::v1::LayoutUpdate { command_preset: "shell".into(), ..Default::default() },
    )
    .await;
    let panes = &list.items[0].panes;
    let focused: Vec<_> = panes.iter().filter(|p| p.focused).collect();
    assert_eq!(focused.len(), 1);
    assert_ne!(focused[0].terminal_id, original.id, "a shell split takes the keyboard: {panes:?}");
}

/// L9: an agent that loops on `open-url` stops at the cap instead of tiling
/// the owner's screen with live pages, and the pane it was refused is not
/// made. Each page splits the last one, alternating sides, so eight fit in
/// the window.
#[tokio::test]
async fn a_worktree_holds_only_so_many_web_pages() {
    use farcooler_protocol::v1::SplitSide;
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let worktree = a_worktree(&mut client, dir.path()).await;
    let original = a_terminal(&mut client, &worktree.id, "one").await;

    let mut last = original.id.clone();
    for n in 0..farcooler_daemon::web_pane::MOST_PER_WORKTREE {
        let side = if n % 2 == 0 { SplitSide::Right } else { SplitSide::Bottom };
        layout_call(
            &mut client,
            "layout.split",
            &worktree.id,
            farcooler_protocol::v1::LayoutUpdate {
                command_preset: "web".into(),
                url: Some(format!("https://example.com/{n}")),
                target: Some(last.clone()),
                side: side as i32,
                ..Default::default()
            },
        )
        .await;
        let terminals = terminals_of(&mut client, &worktree.id).await;
        last = terminals.iter().find(|t| t.web_url.as_deref() == Some(&format!("https://example.com/{n}"))).unwrap().id.clone();
    }
    let mut req = request("layout.split");
    req.target_resource_id = Some(worktree.id.clone());
    req.payload = Some(request::Payload::LayoutUpdate(farcooler_protocol::v1::LayoutUpdate {
        command_preset: "web".into(),
        url: Some("https://example.com/one-too-many".into()),
        target: Some(last),
        ..Default::default()
    }));
    match client.call(req).await {
        Err(ClientError::Daemon { code, .. }) => assert_eq!(code, ErrorCode::InvalidArgument as i32),
        other => panic!("a ninth page was opened: {other:?}"),
    }
    let made = terminals_of(&mut client, &worktree.id).await;
    assert_eq!(made.len(), farcooler_daemon::web_pane::MOST_PER_WORKTREE + 1, "no ninth pane");
}

#[tokio::test]
async fn only_one_connection_can_type_into_a_terminal() {
    use farcooler_protocol::v1::{TerminalWriterRequest, event, terminal_writer_request::Action};

    let h = start(Scope::HostAdmin).await;
    let native_instance = uuid::Uuid::parse_str("26fc42db-7980-4d28-b2c7-234e3e608db3").unwrap();
    let native = || async {
        let (read, write) = tokio::net::UnixStream::connect(&h.socket).await.unwrap().into_split();
        Client::over_with_writer_instance(
            read, write, "farcooler-cli", "0.0.0", bytes::Bytes::copy_from_slice(native_instance.as_bytes()),
        ).await.unwrap()
    };
    let mut first = native().await;
    let (_repo, terminal) = pane_with_scrollback(&mut first).await;
    let mut second = connect(&h).await;
    let input = |generation, payload: &'static [u8]| {
        let mut req = request("terminal.write");
        req.target_resource_id = Some(terminal.clone());
        req.expected_lease_generation = generation;
        req.payload = Some(request::Payload::TerminalWrite(
            farcooler_protocol::v1::TerminalWrite { payload: bytes::Bytes::from_static(payload) },
        ));
        req
    };
    let access = |action, generation| {
        let mut req = request("terminal.writer");
        req.target_resource_id = Some(terminal.clone());
        req.expected_lease_generation = generation;
        req.payload = Some(request::Payload::TerminalWriter(TerminalWriterRequest { action: action as i32 }));
        req
    };
    let state = |reply: farcooler_protocol::v1::Result| match reply.value {
        Some(result::Value::TerminalWriter(state)) => state,
        other => panic!("expected writer state, got {other:?}"),
    };

    let reply = second.call(input(None, b"OV1454_BLOCKED")).await;
    assert!(matches!(&reply, Err(ClientError::Daemon { code, what, .. })
        if *code == ErrorCode::ResourceConflict as i32 && what == "writer_busy"),
        "expected the runner to refuse the second writer, got {reply:?}");
    let mut resize = request("terminal.resize");
    resize.target_resource_id = Some(terminal.clone());
    resize.payload = Some(request::Payload::TerminalResize(farcooler_protocol::v1::TerminalResize {
        columns: 100, rows: 30, view_activity_id: 0,
    }));
    // The app's geometry subprocess has its own RPC connection but the same
    // app instance. A different app or browser still cannot resize or type.
    native().await.call(resize.clone()).await.expect("native geometry");
    assert!(matches!(second.call(resize).await,
        Err(ClientError::Daemon { what, .. }) if what == "writer_busy"));
    let first_generation = state(first.call(access(Action::Status, None)).await.unwrap()).generation.unwrap();
    let viewer = state(second.call(access(Action::Claim, None)).await.unwrap());
    assert_eq!((viewer.generation, viewer.reason.as_str()), (None, "writer_busy"));

    let second_generation = state(second.call(access(Action::TakeOver, None)).await.unwrap()).generation.unwrap();
    assert_ne!(second_generation, first_generation);
    // Only the displaced connection receives the event. It also gets the
    // reason back on status, including if it missed the push.
    tokio::time::timeout(PATIENCE, async {
        loop {
            if let Some(event::Payload::TerminalWriterLost(lost)) = first.next_event().await.unwrap().payload {
                assert_eq!((lost.terminal_id, lost.generation), (terminal.clone(), first_generation));
                break;
            }
        }
    }).await.unwrap();
    let old = state(first.call(access(Action::Status, None)).await.unwrap());
    assert_eq!((old.generation, old.reason.as_str()), (None, "writer_taken_over"));
    assert!(matches!(first.call(input(Some(first_generation), b"OV1454_STALE")).await,
        Err(ClientError::Daemon { what, .. }) if what == "writer_taken_over"));
    assert!(matches!(second.call(input(Some(first_generation), b"OV1454_STALE")).await,
        Err(ClientError::Daemon { what, .. }) if what == "writer_taken_over"));
    second.call(input(Some(second_generation), b"OV1454_GRANTED")).await.unwrap();
    tokio::time::timeout(PATIENCE, async {
        loop {
            let screen = screen_of(&mut second, &terminal, 0).await;
            let text = String::from_utf8_lossy(&screen.contents);
            assert!(!text.contains("OV1454_BLOCKED") && !text.contains("OV1454_STALE"), "{text}");
            if text.contains("OV1454_GRANTED") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }).await.unwrap();

    // Even a delayed release can't clear a newer lease.
    let stale = state(second.call(access(Action::Release, Some(first_generation))).await.unwrap());
    assert_eq!(stale.generation, Some(second_generation));
    drop(second);
    let new_generation = tokio::time::timeout(PATIENCE, async {
        loop {
            let attempt = state(first.call(access(Action::Claim, None)).await.unwrap());
            if let Some(generation) = attempt.generation {
                break generation;
            }
            tokio::task::yield_now().await;
        }
    }).await.unwrap();
    assert_ne!(new_generation, first_generation);
    first.call(input(Some(new_generation), b"OV1454_REACQUIRED")).await.unwrap();
}

#[tokio::test]
async fn takeover_notifies_native_input_after_ffi_claimed_the_lease() {
    use farcooler_protocol::v1::{
        AgentPrompt, AgentPromptBlock, TerminalWrite, TerminalWriterRequest, agent_prompt_block,
        event, terminal_writer_request::Action,
    };

    let h = start(Scope::HostAdmin).await;
    let instance = uuid::Uuid::parse_str("26fc42db-7980-4d28-b2c7-234e3e608db3").unwrap();
    let native = |name: &'static str| {
        let socket = &h.socket;
        async move {
            let (read, write) = tokio::net::UnixStream::connect(socket)
                .await
                .unwrap()
                .into_split();
            Client::over_with_writer_instance(
                read,
                write,
                name,
                "0.0.0",
                bytes::Bytes::copy_from_slice(instance.as_bytes()),
            )
            .await
            .unwrap()
        }
    };
    let mut browser = connect(&h).await;
    let (_repo, repository) = registered_repository(&mut browser).await;
    let worktree = create_worktree(&mut browser, repository, "lease", "feat/lease", "shell").await;
    let terminal = terminals_of(&mut browser, &worktree.id).await.remove(0).id;
    let access = |action: Action| {
        let mut req = request("terminal.writer");
        req.target_resource_id = Some(terminal.clone());
        req.payload = Some(request::Payload::TerminalWriter(TerminalWriterRequest {
            action: action as i32,
        }));
        req
    };
    let state = |reply: farcooler_protocol::v1::Result| match reply.value {
        Some(result::Value::TerminalWriter(state)) => state,
        other => panic!("expected writer state, got {other:?}"),
    };

    let mut ffi = native("farcooler-mobile").await;
    let mut tell = request("terminal.tell");
    tell.target_resource_id = Some(terminal.clone());
    tell.payload = Some(request::Payload::AgentPrompt(AgentPrompt {
        terminal_id: terminal.clone(),
        blocks: vec![AgentPromptBlock {
            content: Some(agent_prompt_block::Content::Text("hello".into())),
        }],
        ..Default::default()
    }));
    // A shell rejects tell at the delivery gate, after writer admission.
    assert!(matches!(ffi.call(tell).await,
        Err(ClientError::Daemon { code, what, .. })
            if code == ErrorCode::InvalidArgument as i32 && what == "terminal"));
    let generation = state(ffi.call(access(Action::Status)).await.unwrap())
        .generation
        .unwrap();

    let mut input = native("farcooler-cli").await;
    let joined = state(input.call(access(Action::Claim)).await.unwrap());
    assert_eq!(joined.generation, Some(generation));
    let mut write = request("terminal.write");
    write.target_resource_id = Some(terminal.clone());
    write.expected_lease_generation = joined.generation;
    write.payload = Some(request::Payload::TerminalWrite(TerminalWrite {
        payload: bytes::Bytes::from_static(b"OV1454_NATIVE_INPUT"),
    }));
    input.call(write).await.unwrap();

    let takeover = state(browser.call(access(Action::TakeOver)).await.unwrap());
    assert!(takeover.generation.is_some_and(|new| new != generation));
    for (name, client) in [("FFI", &mut ffi), ("terminal input", &mut input)] {
        let lost = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                if let Some(event::Payload::TerminalWriterLost(lost)) =
                    client.next_event().await.unwrap().payload
                {
                    break lost;
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{name} missed the takeover before another write"));
        assert_eq!(
            (lost.terminal_id, lost.generation),
            (terminal.clone(), generation)
        );
        let old = state(client.call(access(Action::Status)).await.unwrap());
        assert_eq!(
            (old.generation, old.reason.as_str()),
            (None, "writer_taken_over")
        );
    }
}

#[tokio::test]
async fn every_terminal_input_route_claims_the_vacant_lease() {
    use farcooler_protocol::v1::{
        AgentAnswer, AgentCancel, AgentPrompt, AgentPromptBlock, BringDraft, TerminalFilePut,
        TerminalWriterRequest, agent_prompt_block, terminal_writer_request::Action,
    };

    let h = start(Scope::HostAdmin).await;
    let mut first = connect(&h).await;
    let mut second = connect(&h).await;
    let (_repo, repository) = registered_repository(&mut first).await;
    let worktree = create_worktree(&mut first, repository, "lease", "feat/lease", "shell").await;
    let terminal_id = terminals_of(&mut first, &worktree.id).await.remove(0).id;
    let prompt = request::Payload::AgentPrompt(AgentPrompt {
        terminal_id: terminal_id.clone(),
        blocks: vec![AgentPromptBlock {
            content: Some(agent_prompt_block::Content::Text("hello".into())),
        }],
        ..Default::default()
    });
    let key = request::Payload::AgentCancel(AgentCancel { terminal_id: terminal_id.clone() });
    let paste = request::Payload::TerminalFilePut(TerminalFilePut {
        terminal_id: terminal_id.clone(),
        transfer_id: farcooler_protocol::ids::new_id(),
        name: "lease.txt".into(),
        total_size: 5,
        chunk: bytes::Bytes::from_static(b"hello"),
        ..Default::default()
    });
    let clear = request::Payload::BringDraft(BringDraft {
        terminal_id: terminal_id.clone(),
        expected: "clear me".into(),
        theirs: false,
    });
    let trust = request::Payload::AgentAnswer(AgentAnswer {
        terminal_id: terminal_id.clone(),
        request_id: format!("{}test", farcooler_daemon::needs_you::TRUST_ASK_PREFIX),
        option_id: "allow".into(),
        ..Default::default()
    });
    let access = |action: Action, generation| {
        let mut req = request("terminal.writer");
        req.target_resource_id = Some(terminal_id.clone());
        req.expected_lease_generation = generation;
        req.payload = Some(request::Payload::TerminalWriter(TerminalWriterRequest { action: action as i32 }));
        req
    };
    let state = |reply: farcooler_protocol::v1::Result| match reply.value {
        Some(result::Value::TerminalWriter(state)) => state,
        other => panic!("expected writer state, got {other:?}"),
    };

    let mut failures = Vec::new();
    for (method, payload) in [
        ("terminal.paste_file", paste),
        ("terminal.tell", prompt.clone()),
        ("terminal.compose", prompt.clone()),
        ("terminal.draft_prompt", prompt),
        ("terminal.interrupt", key.clone()),
        ("terminal.send_now", key),
        ("terminal.bring_draft", clear),
        ("terminal.agent_answer", trust),
    ] {
        let mut req = request(method);
        req.target_resource_id = Some(terminal_id.clone());
        req.payload = Some(payload);
        // A shell accepts the file paste. Agent-only routes may refuse it at
        // their delivery gate, which is independent of writer admission.
        let admitted = first.call(req.clone()).await;
        if method == "terminal.paste_file" {
            admitted.expect("the first client can paste into a live shell");
        }
        let owner = state(first.call(access(Action::Status, None)).await.unwrap());
        let rival = second.call(req).await;
        // A message goes past the lease (ov-2235), and here meets the shell.
        let past = method == "terminal.compose" && matches!(&rival, Err(ClientError::Daemon { what, .. }) if what == "not_an_agent");
        if owner.generation.is_none()
            || !past && !matches!(&rival, Err(ClientError::Daemon { code, what, .. })
                if *code == ErrorCode::ResourceConflict as i32 && what == "writer_busy")
        {
            failures.push(format!("{method}: owner {owner:?}, rival {rival:?}"));
        }
        first.call(access(Action::Release, owner.generation)).await.unwrap();
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// ov-1766: a ticket with five hundred notes opens on its newest page, under
/// 32 KB; `task.notes` pages the rest, newest first, without skipping or
/// repeating one; and `task_changed` says which part moved.
#[tokio::test]
async fn a_ticket_with_five_hundred_notes_opens_on_a_page_and_pages_back() {
    use prost::Message;
    use farcooler_protocol::v1::{TaskNoteAppend, TaskNoteKind, TaskNotesRequest, TaskPart};
    let h = start(Scope::HostAdmin).await;
    let mut client = connect(&h).await;
    let (_dir, repository, _prefix) = board_repository(&mut client).await;
    let task = create_task(&mut client, repository, "a long-lived ticket").await;
    let mut events = h.watcher.subscribe();

    for n in 0..500 {
        if n == 1 {
            // Every append says `notes` and only `notes`.
            let said = next_task_changed(&mut events, &task.id).await;
            assert_eq!(said.parts, vec![TaskPart::Notes as i32]);
        }
        let mut note = request("task.note");
        note.payload = Some(request::Payload::TaskNoteAppend(TaskNoteAppend {
            task_id: task.id.clone(),
            kind: TaskNoteKind::Progress as i32,
            body: format!("note {n:03}: {}", "x".repeat(300)),
            ..Default::default()
        }));
        client.call(note).await.expect("task.note");
    }

    // Opening: the task and its newest page, not the whole record.
    let mut get = request("task.get");
    get.payload = Some(request::Payload::TaskGet(farcooler_protocol::v1::TaskGetRequest {
        task_id: task.id.clone(),
        note_kind: 0,
        notes_limit: Some(20),
    }));
    let result = client.call(get).await.expect("task.get");
    let Some(result::Value::TaskDetail(opened)) = result.value else { panic!("wrong result") };
    assert!(opened.encoded_len() < 32 * 1024, "{} bytes", opened.encoded_len());
    assert_eq!(opened.notes.len(), 20);
    assert!(opened.notes[19].body.starts_with("note 499"), "oldest first, ending on the newest");
    assert_eq!(opened.older_notes_before.as_deref(), Some(&opened.notes[0].id[..]));

    async fn page(
        client: &mut Client<tokio::net::unix::OwnedReadHalf, tokio::net::unix::OwnedWriteHalf>,
        task: &bytes::Bytes,
        before: Option<bytes::Bytes>,
        limit: u32,
    ) -> farcooler_protocol::v1::TaskNotesPage {
        let mut req = request("task.notes");
        req.payload = Some(request::Payload::TaskNotes(TaskNotesRequest {
            task_id: task.clone(),
            before,
            limit,
            note_kind: 0,
        }));
        let result = client.call(req).await.expect("task.notes");
        let Some(result::Value::TaskNotesPage(page)) = result.value else { panic!("wrong result") };
        page
    }

    // Paged to the end: 500 notes and the CREATED entry, newest first, once each.
    let mut seen = Vec::new();
    let mut cursor = None;
    loop {
        let got = page(&mut client, &task.id, cursor.clone(), 64).await;
        assert!(got.notes.len() <= 64);
        seen.extend(got.notes.iter().map(|n| n.body.clone()));
        match got.next_before {
            Some(next) => {
                assert_eq!(&next[..], &got.notes.last().unwrap().id[..], "the cursor is the oldest here");
                cursor = Some(next);
            }
            None => break,
        }
    }
    assert_eq!(seen.len(), 501, "{}", seen.len());
    assert!(seen[0].starts_with("note 499"), "newest first: {}", &seen[0][..12]);
    assert!(seen[499].starts_with("note 000"));
    let mut unique = seen.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), 501);

    // A cursor that is not this task's notes is refused, not read as the newest page.
    let mut bad = request("task.notes");
    bad.payload = Some(request::Payload::TaskNotes(TaskNotesRequest {
        task_id: task.id.clone(),
        before: Some(bytes::Bytes::copy_from_slice(uuid::Uuid::now_v7().as_bytes())),
        limit: 5,
        note_kind: 0,
    }));
    assert_eq!(refusal(client.call(bad).await).0, "before");

    // A brief edit says `brief`, and only that.
    let mut events = h.watcher.subscribe();
    let mut update = request("task.update");
    update.payload = Some(request::Payload::TaskUpdate(farcooler_protocol::v1::TaskUpdate {
        task_id: task.id.clone(),
        expected_version: task.resource_version,
        title: "a retitled ticket".into(),
        ..Default::default()
    }));
    client.call(update).await.expect("task.update");
    assert_eq!(next_task_changed(&mut events, &task.id).await.parts, vec![TaskPart::Brief as i32]);
}
