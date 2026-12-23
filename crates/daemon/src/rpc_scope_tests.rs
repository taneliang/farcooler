//! The scope each method needs, and who may call what: moved out of
//! `rpc.rs` to keep it inside its size budget.

use super::*;

#[test]
fn scope_is_ordered_so_admin_can_do_everything() {
    assert!(satisfies(Scope::HostAdmin, Scope::Read));
    assert!(satisfies(Scope::HostAdmin, Scope::Control));
    assert!(satisfies(Scope::Control, Scope::Read));
    assert!(satisfies(Scope::Read, Scope::Read));
}

#[test]
fn a_lower_scope_cannot_reach_a_higher_method() {
    assert!(!satisfies(Scope::Read, Scope::Control));
    assert!(!satisfies(Scope::Control, Scope::HostAdmin));
    // An unnegotiated scope reaches nothing at all.
    assert!(!satisfies(Scope::Unspecified, Scope::Read));
}

/// Every method on the wire has a scope, so none of them is refused as a
/// method this runner does not know.
///
/// Enumerates `Method::ALL` rather than a list of names typed here, which
/// is what let the agent queue's three slip: they were in the protocol's
/// table and the hand-typed list below, which checked it, never named them.
#[test]
fn every_method_has_a_scope() {
    let unscoped: Vec<_> = farcooler_protocol::method::Method::ALL
        .iter()
        .filter(|m| required_scope(m.name()).is_none())
        .collect();
    assert!(unscoped.is_empty(), "refused as unknown by every runner: {unscoped:?}");
}

#[test]
fn an_unknown_method_is_refused_rather_than_defaulted() {
    // Deliberately a name nothing will ever take: this used to be
    // `terminal.write`, which became real, and a test asserting a method does
    // not exist has to name one that cannot.
    assert_eq!(required_scope("terminal.telepathy"), None);
    // The `layout.` handler arm is prefix-matched, so an unlisted layout
    // method must still be stopped by the table before it gets there.
    assert_eq!(required_scope("layout.nonsense"), None);
    assert_eq!(required_scope(""), None);
    assert_eq!(required_scope("host.get "), None, "no fuzzy matching");
}

#[test]
fn the_dangerous_methods_require_host_admin() {
    // Adding a repository root grants access to a directory tree, and
    // removing a worktree deletes files. Neither is a `control` action.
    assert_eq!(required_scope("repository_root.add"), Some(Scope::HostAdmin));
    assert_eq!(required_scope("worktree.remove"), Some(Scope::HostAdmin));
    assert_eq!(required_scope("repository_root.remove"), Some(Scope::HostAdmin));
    // Paths live behind the same gate, so listing roots is admin too.
    assert_eq!(required_scope("repository_root.list"), Some(Scope::HostAdmin));
}

#[test]
fn every_runner_setting_method_requires_host_admin() {
    // Writes, because they touch a file in the user's home directory on a
    // runner that may not be the one asking.
    for method in [
        "settings.set_branch_prefix",
        "settings.set_projector",
        "theme.upsert",
        "theme.delete",
    ] {
        assert_eq!(required_scope(method), Some(Scope::HostAdmin), "{method}");
    }
    // A color is not a secret.
    assert_eq!(required_scope("theme.list"), Some(Scope::Read));
    // The adapter family went with chat mode (ov-377): refused, not
    // defaulted to a scope.
    for method in ["adapter.list", "adapter.upsert", "adapter.delete", "adapter.test"] {
        assert_eq!(required_scope(method), None, "{method}");
    }
}

#[test]
fn enrolling_a_device_requires_control_and_looking_does_not() {
    // Revoking decides who may log in here at all. Enrolling is `control` at
    // the gate so the owner's phone can add a browser (ov-828), and
    // `enrollment::may_grant` keeps a control caller to grants no wider than
    // its own (`enrollment/grant_tests.rs`).
    assert_eq!(required_scope("client.enroll"), Some(Scope::Control));
    assert_eq!(required_scope("client.revoke"), Some(Scope::HostAdmin));
    // Reading is the shape of the fleet: no path, and a public key's
    // fingerprint is published by design.
    assert_eq!(required_scope("client.list"), Some(Scope::Read));
}

#[test]
fn tiling_is_control_not_admin() {
    // An agent has to be able to place its own panes, and none of this
    // touches a file or stops a process.
    for method in ["layout.split", "layout.zoom", "layout.move"] {
        assert_eq!(required_scope(method), Some(Scope::Control), "{method}");
    }
    assert_eq!(required_scope("layout.list"), Some(Scope::Read));
}

// `every_method_is_dispatched_and_every_dispatched_route_is_a_method` is
// `tests/it/every_method_is_dispatched.rs` (ov-171): it parses this file, so
// it reads the arms rather than the text.

/// The board and workspace routes are split the way the scope table's
/// comments say they are, which no set comparison can see.
#[test]
fn the_board_reads_are_read_and_its_writes_are_control() {
    for method in ["task.list", "task.get", "task.get_by_key", "task.search", "task.notes"] {
        assert_eq!(required_scope(method), Some(Scope::Read), "{method}");
    }
    for method in
        ["task.create", "task.update", "task.set_status", "task.note", "task.block"]
    {
        assert_eq!(required_scope(method), Some(Scope::Control), "{method}");
    }
    assert_eq!(required_scope("workspace.list"), Some(Scope::Read));
    assert_eq!(required_scope("workspace.check_in_show"), Some(Scope::Read));
    assert_eq!(required_scope("workspace.check_in_enable"), Some(Scope::Control));
    assert_eq!(required_scope("workspace.check_in_disable"), Some(Scope::Control));
    assert_eq!(required_scope("workspace.check_in_holds"), Some(Scope::Control));
    assert_eq!(required_scope("workspace.check_in_resolve_hold"), Some(Scope::Control));
    assert_eq!(required_scope("report.get"), Some(Scope::Read), "a report only reads");
    for method in [
        "workspace.create",
        "workspace.rename",
        "workspace.set_prefix",
        "workspace.set_settings",
        "workspace.delete",
        "task.move",
        "workspace.mark_read",
        "worktree.assign",
        "terminal.set_role",
        "workspace.start_orchestrator",
    ] {
        assert_eq!(required_scope(method), Some(Scope::Control), "{method}");
    }
    // The one route that must never exist. Notes are append-only: the
    // store has a `BEFORE UPDATE` trigger that refuses unconditionally, so
    // a route here would fail on a caller's data rather than at review.
    assert_eq!(required_scope("task.note_update"), None);
    assert_eq!(required_scope("task.note_edit"), None);
}

#[test]
fn reads_never_require_more_than_read() {
    for method in ["host.get", "daemon.version", "worktree.list", "terminal.list"] {
        assert_eq!(required_scope(method), Some(Scope::Read), "{method}");
    }
}

/// Guard the removal seam too: read-only workflow checks alone missed this scan.
#[test]
fn removal_status_scan_runs_on_a_worker() {
    let source = include_str!("rpc/dispatch_worktree.rs");
    let removal = source.split("\"worktree.remove\" => {").nth(1).unwrap()
        .split("\n            \"").next().unwrap();
    assert!(!removal.contains("svc.removal_needs_confirmation"), "RPC must not run the status scan");
    assert!(removal.contains("status_work::needs_confirmation"), "removal must still check for uncommitted work");
    let worker = include_str!("rpc/status_work.rs");
    assert!(worker.contains("spawn_blocking(move || runtime.block_on(work(svc)))"));
}

/// The typed name is the RPC's rule (`docs/test-owners.md`): a missing or wrong
/// one must preserve dirty files, and the worktree's own name removes it.
#[tokio::test]
async fn removal_rpc_preserves_the_dirty_worktree_confirmation() {
    let (dir, svc, repo) = crate::test_support::fixture().await;
    let side = dir.path().join("side");
    crate::git::git(&dir.path().join("repo"),
        &["worktree", "add", "-q", "-b", "feat/side", side.to_str().unwrap()]).await.unwrap();
    crate::reconcile::repository(&svc, repo).await.unwrap();
    let ws = svc.store.list_worktrees_for_repository(repo).unwrap().into_iter()
        .find(|w| !w.is_main_checkout).unwrap();
    let factory = RpcFactory::new(svc.clone(), crate::watch::Watcher::new(svc.clone()),
        Arc::new(tokio::sync::Notify::new()), Peer { client_id:None, scope:Scope::HostAdmin });
    let scratch = side.join("scratch.txt");
    std::fs::write(&scratch, "work in progress").unwrap();
    for name in [None, Some("wrong name")] {
        let reply = factory.handle(Request {
            method:"worktree.remove".into(), target_resource_id:Some(crate::wire::id_bytes(ws.id)),
            payload:name.map(|name| request::Payload::TypedConfirmation(
                farcooler_protocol::v1::TypedConfirmation { typed_confirmation:name.into() })),
            ..Default::default()
        }).await;
        let Some(response::Outcome::Error(error)) = reply.outcome else { panic!("{reply:?}") };
        assert_eq!(error.code, farcooler_protocol::v1::ErrorCode::ConfirmationRequired as i32);
        assert_eq!(std::fs::read_to_string(&scratch).unwrap(), "work in progress");
    }
    let reply = factory.handle(Request {
        method:"worktree.remove".into(), target_resource_id:Some(crate::wire::id_bytes(ws.id)),
        payload:Some(request::Payload::TypedConfirmation(
            farcooler_protocol::v1::TypedConfirmation { typed_confirmation:ws.name() })),
        ..Default::default()
    }).await;
    assert!(matches!(reply.outcome, Some(response::Outcome::Result(_))), "{reply:?}");
    assert!(!side.exists());
}

/// Explicit Changes reads can also miss their cache and scan the working tree.
#[test]
fn changes_status_scans_run_on_a_worker() {
    let source = [include_str!("rpc/dispatch_changes.rs"), include_str!("rpc/dispatch_worktree.rs")].join("\n");
    for method in ["changes.change_set", "changes.file_diff", "changes.set_base", "changes.mark_read", "worktree.create"] {
        let arm = source.split(&format!("\"{method}\" => {{")).nth(1).unwrap()
            .split("\n            \"").next().unwrap();
        assert!(arm.contains("status_work::run"), "{method} can run git status on a cache miss");
    }
}

#[derive(Clone, Default)]
struct Log(Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for Log {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

#[tokio::test]
async fn ov_1499_compose_logs_client_outcome_and_milliseconds() {
    use tracing::instrument::WithSubscriber;

    let dir = tempfile::tempdir().unwrap();
    let svc = Arc::new(Service::open_in(dir.path().to_path_buf()).await.unwrap());
    let watcher = crate::watch::Watcher::new(svc.clone());
    let log = Log::default();
    let subscriber = tracing_subscriber::fmt().with_ansi(false)
        .with_writer({ let log = log.clone(); move || log.clone() }).finish();

    async {
        for scope in [Scope::Read, Scope::HostAdmin] {
            let factory = RpcFactory::new(svc.clone(), watcher.clone(),
                Arc::new(tokio::sync::Notify::new()), Peer { client_id: None, scope });
            factory.client_hello(&farcooler_protocol::v1::ClientHello {
                client_name: "test-browser".into(),
                ..Default::default()
            });
            let answer = factory.handle(farcooler_transport::request("terminal.compose")).await;
            assert!(matches!(answer.outcome, Some(response::Outcome::Error(_))));
        }
    }.with_subscriber(subscriber).await;

    let logged = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
    let rows: Vec<_> = logged.lines().filter(|line| line.contains("terminal.compose")).collect();
    assert_eq!(rows.len(), 2, "{logged}");
    for (row, outcome) in rows.into_iter().zip(["scope-denied", "payload"]) {
        assert!(row.contains(&format!("outcome=\"{outcome}\"")), "{row}");
        assert!(row.contains("client=\"test-browser\""), "{row}");
        let elapsed = row.split("elapsed_ms=").nth(1).unwrap().split_whitespace().next().unwrap();
        assert!(elapsed.parse::<u64>().is_ok(), "{row}");
    }
}

/// A connection that ends abandons what is still running after its drain
/// deadline, by dropping it. A compose lost that way is still recorded.
#[tokio::test]
async fn ov_1499_an_abandoned_compose_is_logged() {
    use farcooler_protocol::v1::{AgentPrompt, TerminalIntent, request};
    use tracing::instrument::WithSubscriber;

    let dir = tempfile::tempdir().unwrap();
    let svc = Arc::new(Service::open_in(dir.path().to_path_buf()).await.unwrap());
    let host = uuid::Uuid::now_v7();
    let root = svc.store.create_repository_root(host, "/repos/asks", 1_000).unwrap();
    let repo = svc.store.create_repository(host, root.id, "repo", "/repos/asks/.git", "").unwrap();
    let tree = svc.store.create_worktree(repo.id, "main", "/repos/asks", true).unwrap();
    let terminal = svc.store.create_terminal(tree.id, "pane", "claude", TerminalIntent::Running, 80, 24).unwrap().id;
    // Another write holds the pane, so the compose is received and waits.
    let sessions = svc.sessions();
    let other = sessions.open(None);
    let (push, _events) = farcooler_transport::push_queue(1024);
    let _held = sessions.terminal_writers.write(terminal, &other, &push, None, true).await.unwrap();

    let factory = RpcFactory::new(svc.clone(), crate::watch::Watcher::new(svc.clone()),
        Arc::new(tokio::sync::Notify::new()), Peer { client_id: None, scope: Scope::HostAdmin });
    let mut request = farcooler_transport::request("terminal.compose");
    request.payload = Some(request::Payload::AgentPrompt(AgentPrompt {
        terminal_id: bytes::Bytes::copy_from_slice(terminal.as_bytes()),
        ..Default::default()
    }));
    let log = Log::default();
    let subscriber = tracing_subscriber::fmt().with_ansi(false)
        .with_writer({ let log = log.clone(); move || log.clone() }).finish();
    async {
        let waited = tokio::time::timeout(std::time::Duration::from_millis(200), factory.handle(request)).await;
        assert!(waited.is_err(), "the compose was still running when it was dropped");
    }.with_subscriber(subscriber).await;

    let logged = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
    let rows: Vec<_> = logged.lines().filter(|line| line.contains("terminal.compose")).collect();
    assert_eq!(rows.len(), 1, "{logged}");
    assert!(rows[0].contains("outcome=\"abandoned\""), "{logged}");
}

/// No family link awaits another (ov-2012): `dispatch_families` runs them one
/// after another. Nested, an unoptimized build stacked every link's poll frame
/// (300-400 KB each) and a `workflow.*` call overflowed a test thread's 2 MiB.
#[test]
fn family_links_never_nest() {
    for (name, source) in [
        ("dispatch_terminal", include_str!("rpc/dispatch_terminal.rs")),
        ("dispatch_worktree", include_str!("rpc/dispatch_worktree.rs")),
        ("dispatch_workspace", include_str!("rpc/dispatch_workspace.rs")),
        ("dispatch_changes", include_str!("rpc/dispatch_changes.rs")),
    ] {
        for link in ["dispatch_terminal(", "dispatch_worktree(", "dispatch_workspace(", "dispatch_changes("] {
            assert!(!source.contains(&format!("self.{link}")), "{name} calls {link}");
        }
    }
}
