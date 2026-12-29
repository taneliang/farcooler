use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::server::TmuxServer;

struct Private(TmuxServer);
impl Drop for Private {
    fn drop(&mut self) {
        crate::reap_server(self.0.socket());
    }
}

fn private(name: &str) -> (Private, std::path::PathBuf) {
    let dir = farcooler_core::scratch::dir(name);
    let id = Uuid::now_v7();
    let tmux = TmuxServer::in_dir(&format!("{name}-{id}"), id, &dir).with_plain_shell();
    tmux.enable_read_channel();
    (Private(tmux), dir)
}

fn spawned(tmux: &TmuxServer, verb: &str) -> u64 {
    tmux.call_counts().get(verb).copied().unwrap_or(0)
}

async fn open(tmux: &TmuxServer, dir: &std::path::Path, terminal: Uuid) -> String {
    tmux.create_terminal_window(Uuid::now_v7(), terminal, "t", dir.to_str().unwrap(), "exec sleep 600")
        .await
        .expect("a window")
        .pane_id
}

/// Wait until nothing answers on the socket. `kill-server` returns while the
/// server is still shutting down, and a `list-panes` that reaches it then
/// fails with "server exited unexpectedly", which is rightly an error and not
/// an empty runner (ov-2221).
async fn gone(tmux: &TmuxServer) {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let out = tmux.run(&["list-panes", "-a"]).await.unwrap();
        if crate::pane_read::silent_socket(&out.stderr).is_some() {
            return;
        }
        assert!(Instant::now() < until, "the server did not go: {out:?}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn reads_after_the_first_spawn_no_process_and_see_every_change() {
    let (server, dir) = private("channel-reads");
    let tmux = &server.0;
    let (first, second) = (Uuid::now_v7(), Uuid::now_v7());
    open(tmux, &dir, first).await;
    let before = tmux.list_tagged_panes().await.unwrap();
    assert_eq!(before.iter().map(|p| p.terminal_id).collect::<Vec<_>>(), [first]);
    let listed = spawned(tmux, "list-panes");

    // A window opened by another client is in the next read.
    let pane = open(tmux, &dir, second).await;
    let after = tmux.list_tagged_panes().await.unwrap();
    assert_eq!(after.len(), 2, "{after:?}");
    // The attached client has no say in the window's size.
    assert_eq!((after[0].columns, after[0].rows), (before[0].columns, before[0].rows));
    tmux.run(&["select-pane", "-t", &pane, "-T", "a title"]).await.unwrap();
    let titled = tmux.list_tagged_panes().await.unwrap();
    assert!(titled.iter().any(|p| p.title == "a title"), "{titled:?}");
    assert_eq!(spawned(tmux, "list-panes"), listed, "a read spawned a list-panes");
    assert_eq!(spawned(tmux, "attach-session"), 1);
}

#[tokio::test]
async fn a_server_that_went_reads_empty_and_the_next_one_is_attached_to() {
    let (server, dir) = private("channel-restart");
    let tmux = &server.0;
    open(tmux, &dir, Uuid::now_v7()).await;
    assert_eq!(tmux.list_tagged_panes().await.unwrap().len(), 1);
    tmux.kill_server().await.unwrap();
    gone(tmux).await;
    assert!(tmux.list_tagged_panes().await.unwrap().is_empty());

    let terminal = Uuid::now_v7();
    open(tmux, &dir, terminal).await;
    let back = tmux.list_tagged_panes().await.unwrap();
    assert_eq!(back.iter().map(|p| p.terminal_id).collect::<Vec<_>>(), [terminal]);
    let listed = spawned(tmux, "list-panes");
    tmux.list_tagged_panes().await.unwrap();
    assert_eq!(spawned(tmux, "list-panes"), listed, "the new server is not read over a client");
}

/// A server whose socket file is taken away lives on, the client with it, and
/// the next window starts another server at the same path.
#[tokio::test]
async fn a_server_that_lost_its_socket_is_not_read_for_the_one_that_replaced_it() {
    let (server, dir) = private("channel-replaced");
    let tmux = &server.0;
    open(tmux, &dir, Uuid::now_v7()).await;
    assert_eq!(tmux.list_tagged_panes().await.unwrap().len(), 1);
    let path = tmux.run(&["display-message", "-p", "#{socket_path}"]).await.unwrap().stdout;
    let path = std::path::PathBuf::from(path.trim_end());
    let aside = path.with_extension("aside");
    std::fs::rename(&path, &aside).unwrap();

    let terminal = Uuid::now_v7();
    open(tmux, &dir, terminal).await;
    let read = tmux.list_tagged_panes().await;
    // The old server is reachable only by the name it was moved to.
    let killed = std::process::Command::new("tmux").arg("-S").arg(&aside).arg("kill-server").status();
    let _ = std::fs::remove_file(&aside);
    assert!(killed.unwrap().success(), "the first server was left running");
    assert_eq!(read.unwrap().iter().map(|p| p.terminal_id).collect::<Vec<_>>(), [terminal]);
    assert_eq!(spawned(tmux, "attach-session"), 2, "the new server is read over a client");
}

#[tokio::test]
async fn with_no_server_nothing_is_started_and_no_client_is_retried_at_once() {
    let (server, _dir) = private("channel-none");
    let tmux = &server.0;
    for _ in 0..3 {
        assert!(tmux.list_tagged_panes().await.unwrap().is_empty());
    }
    assert!(!tmux.is_running().await);
    assert!(spawned(tmux, "attach-session") <= 1);
}
