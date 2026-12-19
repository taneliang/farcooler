//! A runner served in process, for the tests that need the daemon's own
//! `RpcFactory` at one scope: a real service, one agent pane, a socket.
//! Moved here from the deleted C ABI's `phone_path_tests` (ov-1999).

use std::sync::Arc;

use farcooler_daemon::{rpc::RpcFactory, service::Service, watch::Watcher};
use farcooler_protocol::v1::{Scope, TerminalIntent};
use farcooler_transport::{HandshakeConfig, Peer, UnixListenerServer};


/// A runner whose every connection is at one scope, with one agent pane.
pub(crate) struct Runner {
    _dir: farcooler_core::scratch::Scratch,
    pub(crate) socket: std::path::PathBuf,
    pub(crate) service: Arc<Service>,
    /// The runner's own `authorized_keys`, in its scratch home.
    pub(crate) authorized_keys: std::path::PathBuf,
}

/// Take down any tmux server the service started, as the daemon's own
/// harnesses do and for their reason: nothing else ever will.
///
/// A rep started here runs a real `claude` whose command line names the scratch
/// directory (`CLAUDE_CONFIG_DIR=<dir>`). The tmux server going does not end it
/// at once, and a straggler writes its config back after the directory and the
/// process-wide root are gone, which the leak check reports (ov-1562). So the
/// processes that name the directory, and what they started, are ended too.
impl Drop for Runner {
    fn drop(&mut self) {
        let stragglers = processes_naming(self._dir.path());
        farcooler_tmux::reap_server(self.service.tmux.socket());
        end_processes(&stragglers);
    }
}

/// The ids of the processes whose command line names `dir`, and of everything under them.
fn processes_naming(dir: &std::path::Path) -> Vec<i32> {
    fn lines(args: &[&str]) -> Vec<i32> {
        let out = std::process::Command::new("pgrep").args(args).output();
        out.map(|out| String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.trim().parse().ok()).collect()).unwrap_or_default()
    }
    let mut found = lines(&["-f", "--", &dir.to_string_lossy()]);
    let mut next = 0;
    while next < found.len() {
        let children = lines(&["-P", &found[next].to_string()]);
        for pid in children {
            if !found.contains(&pid) { found.push(pid); }
        }
        next += 1;
    }
    found
}

/// Kill what is still alive of `pids` and wait, for no more than three seconds, for them to go.
fn end_processes(pids: &[i32]) {
    let alive = |pid: i32| unsafe { libc::kill(pid, 0) == 0 };
    for &pid in pids {
        // SAFETY: a signal to a process this runner started.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while pids.iter().any(|&pid| alive(pid)) && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

pub(crate) async fn a_runner(scope: Scope) -> Runner {
    a_runner_for(scope, None).await
}

/// `a_runner`, with the connection made as the enrolled device `client_id`
/// (a member's, once the store binds it to one), not the owner's.
pub(crate) async fn a_runner_for(scope: Scope, client_id: Option<&str>) -> Runner {
    a_runner_with(scope, client_id, |service, _| service).await
}

/// `a_runner_for`, with `shape` applied to the service before it is shared. It
/// is given the runner's scratch directory, which goes with the runner.
pub(crate) async fn a_runner_with(scope: Scope, client_id: Option<&str>, shape: impl FnOnce(Service, &std::path::Path) -> Service) -> Runner {
    let client_id = client_id.map(str::to_string);
    // A rep started here runs the stub, never the claude on this machine, which
    // also leaves folders of its own in TMPDIR.
    farcooler_daemon::service::stub_agents_in_this_process();
    // Short, because the agent socket lives in it and macOS caps a socket path
    // at 104 bytes. The system temporary directory alone is most of that.
    let dir = farcooler_core::scratch::temp("p");
    let socket = dir.path().join("d.sock");
    let home = dir.path().join("home");
    std::fs::create_dir(&home).unwrap();
    // The runner's Claude account, in the scratch home, never the real one (ov-508).
    std::fs::write(home.join(".claude.json"), r#"{"oauthAccount":{"emailAddress":"owner@example.com"}}"#).unwrap();
    let service = Arc::new(shape(
        Service::open_in(dir.path().to_path_buf())
            .await
            .expect("service")
            .enrolling_into(home.join(".ssh").join("authorized_keys"))
            .reading_claude_account_from(home.join(".claude.json"))
            // A member's launch meets the claude floor on a claimed version,
            // never by asking the claude on this machine (ov-583).
            .claiming_claude_version(Some(farcooler_daemon::claude_logins::MIN_MEMBER_CLAUDE)),
        dir.path(),
    ));

    // A repository, its checkout and a claude pane, made in the store: nothing
    // here needs git or tmux, only a pane id the daemon can find.
    let store = &service.store;
    let host = uuid::Uuid::now_v7();
    let root = store.create_repository_root(host, "/repos/phone", 1_000).unwrap();
    let repo = store.create_repository(host, root.id, "repo", "/repos/phone/.git", "").unwrap();
    let main = store.ensure_main_workspace(repo.id).unwrap();
    let worktree = store.create_worktree(repo.id, "main", "/repos/phone", true).unwrap();
    store.assign_worktree(worktree.id, main.id).unwrap();
    store.create_terminal_for_task(worktree.id, "pane", "claude", TerminalIntent::Running, 80, 24, None).unwrap();

    let server = UnixListenerServer::bind(&socket).expect("bind");
    let (svc, watcher) = (service.clone(), Watcher::new(service.clone()));
    tokio::spawn(async move {
        let _ = server
            .serve(move |_| {
                Some((
                    HandshakeConfig { daemon_version: "test".into() },
                    RpcFactory::new(
                        svc.clone(),
                        watcher.clone(),
                        Arc::new(tokio::sync::Notify::new()),
                        Peer { client_id: client_id.clone(), scope },
                    ),
                ))
            })
            .await;
    });
    tokio::task::yield_now().await;
    Runner { _dir: dir, socket, service, authorized_keys: home.join(".ssh").join("authorized_keys") }
}
