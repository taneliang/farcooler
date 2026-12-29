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

/// A name to move a server's socket to, in the same directory. Shorter than
/// the socket's own name, so the server can still be reached to be ended: macOS
/// takes 103 bytes of socket path and Linux 107, and adding to the name went
/// over the first (ov-2225).
fn aside_name() -> String {
    format!("a-{}", Uuid::now_v7())
}

/// End the server whose socket was moved to `aside`, the only name it has left.
fn end_at(aside: &std::path::Path) -> bool {
    let killed = std::process::Command::new("tmux").arg("-S").arg(aside).arg("kill-server").status();
    let _ = std::fs::remove_file(aside);
    killed.is_ok_and(|s| s.success())
}

/// A server whose socket file is taken away lives on, the client with it, and
/// the next window starts another server at the same path.
#[tokio::test]
async fn a_server_that_lost_its_socket_is_not_read_for_the_one_that_replaced_it() {
    let (server, dir) = private("channel-replaced");
    let tmux = &server.0;
    open(tmux, &dir, Uuid::now_v7()).await;
    assert_eq!(tmux.list_tagged_panes().await.unwrap().len(), 1);
    let path = socket_of(tmux).await;
    let aside = path.with_file_name(aside_name());
    std::fs::rename(&path, &aside).unwrap();

    let terminal = Uuid::now_v7();
    open(tmux, &dir, terminal).await;
    let read = tmux.list_tagged_panes().await;
    let ended = end_at(&aside);
    assert_eq!(read.unwrap().iter().map(|p| p.terminal_id).collect::<Vec<_>>(), [terminal]);
    assert_eq!(spawned(tmux, "attach-session"), 2, "the new server is read over a client");
    assert!(ended, "the first server was left running");
}

async fn socket_of(tmux: &TmuxServer) -> std::path::PathBuf {
    let path = tmux.run(&["display-message", "-p", "#{socket_path}"]).await.unwrap().stdout;
    std::path::PathBuf::from(path.trim_end())
}

#[tokio::test]
async fn a_live_server_whose_socket_was_only_removed_still_reads_its_panes() {
    let (server, dir) = private("channel-removed");
    let tmux = &server.0;
    let terminal = Uuid::now_v7();
    open(tmux, &dir, terminal).await;
    assert_eq!(tmux.list_tagged_panes().await.unwrap().len(), 1);
    let path = socket_of(tmux).await;
    let aside = path.with_file_name(aside_name());
    let listed = spawned(tmux, "list-panes");
    // Moved rather than unlinked, so the server can be reached to be reaped.
    std::fs::rename(&path, &aside).unwrap();

    let read = tmux.list_tagged_panes().await;
    std::fs::rename(&aside, &path).unwrap();
    assert_eq!(read.unwrap().iter().map(|p| p.terminal_id).collect::<Vec<_>>(), [terminal]);
    assert_eq!(spawned(tmux, "list-panes"), listed, "the live server was not read over its client");
}

/// The socket is replaced after the client connected and before it is known
/// which file it came through. The wrapper does that as the path is checked.
#[tokio::test]
async fn a_client_is_not_kept_when_its_socket_is_replaced_while_it_attaches() {
    let (server, dir) = private("channel-raced");
    let plain = &server.0;
    let flag = dir.join("replace");
    let wrapper = dir.join("tmux.sh");
    let path = dir.join("socket-path");
    let name = aside_name();
    let script = format!(
        "case \"$*\" in *'#{{pid}}'*) if [ -e '{flag}' ]; then rm '{flag}'; p=$(cat '{path}'); \
         mv \"$p\" \"$(dirname \"$p\")/{name}\"; tmux \"$1\" \"$2\" \"$3\" \"$4\" new-session -d -s farcooler 'sleep 600'; fi;; esac\n\
         exec tmux \"$@\"\n",
        flag = flag.display(),
        path = path.display(),
    );
    std::fs::write(&wrapper, script).unwrap();
    let tmux = plain.clone().with_program(wrapper).patient();
    open(&tmux, &dir, Uuid::now_v7()).await;
    let socket = socket_of(&tmux).await;
    std::fs::write(&path, socket.to_str().unwrap()).unwrap();
    std::fs::write(&flag, "").unwrap();

    let read = tmux.list_tagged_panes().await;
    let aside = socket.with_file_name(name);
    let replaced = aside.exists();
    let ended = end_at(&aside);
    assert!(replaced, "the socket was not replaced");
    let read = read.unwrap();
    assert!(read.is_empty(), "read the server that lost the path: {read:?}");
    assert!(ended, "the first server was left running");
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
