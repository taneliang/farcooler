//! A runner in this process: `farcoolerd`'s `Service`, watcher, hook socket
//! and RPC dispatch behind a private Unix socket, for client tests that don't
//! need the binary (ov-1801). Shared by `#[path]`, as `daemon_binary.rs` is.
//!
//! The service is opened as `farcoolerd` opens one for an explicit
//! `FARCOOLER_HOME`: a private runtime whose `ssh/` and `home/` are under the
//! root. It takes no daemon lock and runs none of the CI, PR or landing
//! watches. What only the binary does (reading its environment and config,
//! dying) stays with a test that spawns it.
//!
//! Agent launches run the daemon's stub and a real agent is refused, as under
//! `FARCOOLER_TEST_STUB_AGENTS`; a binary that wants a stand-in instead names
//! it in `FARCOOLER_STAND_IN_AGENT` before its first runner.

use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use farcooler_daemon::{rpc::RpcFactory, service::Service, sessions::admit_preamble, watch::Watcher};
use farcooler_transport::{HandshakeConfig, UnixListenerServer};

/// A test run from inside one of Far Cooler's own panes inherits that pane's
/// hook socket and workflow names, which the panes started here would inherit
/// in turn: a held hook then reports to the outer runner and never arrives.
static OUTSIDE_ANY_PANE: LazyLock<()> = LazyLock::new(|| {
    let inherited: Vec<_> = std::env::vars_os()
        .map(|(name, _)| name)
        .filter(|name| {
            let name = name.to_string_lossy();
            name.starts_with("FARCOOLER_NATIVE_") || name == "FARCOOLER_WORKSPACE"
        })
        .collect();
    for name in inherited {
        // SAFETY: once, before any runner here has started a thread or a child
        // that reads these; nothing in a test binary writes them.
        unsafe { std::env::remove_var(name) };
    }
});

pub struct InProcess {
    pub socket: PathBuf,
    server: tokio::task::JoinHandle<()>,
    watching: tokio::task::JoinHandle<()>,
    tmux_socket: String,
}

/// Stop serving and end this runner's tmux server, which nothing else can
/// name once its directory is gone.
impl Drop for InProcess {
    fn drop(&mut self) {
        self.server.abort();
        self.watching.abort();
        farcooler_tmux::reap_server(&self.tmux_socket);
    }
}

/// Open the runtime at `root` and serve it. Opening `root` a second time is
/// not a restarted runner: the daemon keeps its projectors, epochs and other
/// process-wide state, so a test of a restart spawns the binary.
pub async fn serve(root: &Path) -> InProcess {
    LazyLock::force(&OUTSIDE_ANY_PANE);
    farcooler_daemon::service::stub_agents_in_this_process();
    let service = Arc::new(Service::open_in(root.to_path_buf()).await.expect("service"));
    service.resume_agent_listeners();
    let tmux_socket = service.tmux.socket().to_string();
    let watcher = Watcher::new(service.clone());
    let watching = tokio::spawn(watcher.clone().run());
    let shutdown = Arc::new(tokio::sync::Notify::new());
    let socket = root.join("farcoolerd.sock");
    let listener = UnixListenerServer::bind(&socket).expect("bind the runner's socket");
    let server = tokio::spawn(async move {
        listener
            .serve_with_pid(move |preamble, pid| {
                let peer = admit_preamble(&service, preamble.as_ref(), pid)?;
                Some((
                    HandshakeConfig { daemon_version: farcooler_protocol::BUILD.to_string() },
                    RpcFactory::new(service.clone(), watcher.clone(), shutdown.clone(), peer).with_socket_caller(pid),
                ))
            })
            .await
            .expect("serve the runner's socket");
    });
    InProcess { socket, server, watching, tmux_socket }
}
