use super::*;
use crate::local_web_store::SessionStore;

fn head(method: &str, path: &str, headers: &[(&str, &str)]) -> Head {
    Head {
        method: method.into(),
        path: path.into(),
        headers: headers.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect(),
    }
}

#[test]
fn only_this_hosts_own_name_is_served() {
    let page = head("GET", "/", &[("Host", "127.0.0.1:4000")]);
    assert_eq!(judge(&page, 4000), Verdict::Allowed);
    // Another name pointed at 127.0.0.1 is a rebinding page, refused before
    // anything is read.
    assert_eq!(judge(&head("GET", "/", &[("Host", "attacker.example:4000")]), 4000), Verdict::WrongHost);
    assert_eq!(judge(&head("GET", "/", &[("Host", "127.0.0.1:4001")]), 4000), Verdict::WrongHost);
    assert_eq!(judge(&head("GET", "/", &[]), 4000), Verdict::WrongHost);
    assert_eq!(
        judge(&head("GET", "/?terminal=1", &[("Host", "localhost:4000")]), 4000),
        Verdict::Redirect("http://127.0.0.1:4000/?terminal=1".into())
    );
}

#[test]
fn a_websocket_or_a_post_from_another_origin_is_refused() {
    let host = ("Host", "127.0.0.1:4000");
    let ws = |origin: Option<&str>| {
        let mut headers = vec![host, ("Upgrade", "websocket")];
        headers.extend(origin.map(|o| ("Origin", o)));
        judge(&head("GET", "/wire", &headers), 4000)
    };
    assert_eq!(ws(Some("http://127.0.0.1:4000")), Verdict::Allowed);
    assert_eq!(ws(Some("https://evil.example")), Verdict::WrongOrigin);
    assert_eq!(ws(Some("http://localhost:4000")), Verdict::WrongOrigin);
    assert_eq!(ws(None), Verdict::WrongOrigin);
    assert_eq!(judge(&head("POST", "/local/session", &[host, ("Origin", "null")]), 4000), Verdict::WrongOrigin);
    assert_eq!(judge(&head("POST", "/local/session", &[host, ("Origin", "http://127.0.0.1:4000")]), 4000), Verdict::Allowed);
}

#[test]
fn the_session_token_rides_beside_the_protocol() {
    let ws = |protocols: &str| offered_token(&head("GET", "/wire", &[("Sec-WebSocket-Protocol", protocols)]));
    assert_eq!(ws("farcooler.v1, fc.abc"), Some("abc".into()));
    assert_eq!(ws("fc.abc"), None, "the protocol must be asked for too");
    assert_eq!(ws("farcooler.v1, fc."), None);
    assert_eq!(offered_token(&head("GET", "/wire", &[])), None);
}

#[test]
fn only_a_hashed_file_under_a_is_served() {
    assert!(hashed("/a/app.0123abcd.js", Some("js")));
    assert!(hashed("/a/farcooler_web.0123abcdef.wasm", None));
    assert!(!hashed("/a/app.0123abcd.js", Some("css")));
    assert!(!hashed("/a/../index.0123abcd.js", None));
    assert!(!hashed("/a/app.0123ABCD.js", None));
    assert!(!hashed("/a/app.0123.js", None));
    assert!(!hashed("/index.html", None));
    assert!(!hashed("/a/app.0123abcd.html", None));
}

#[test]
fn the_shell_policy_names_this_origin_and_the_builds_files() {
    let files = shell_files(r#"{"files":{"app.js":"/a/app.0123abcd.js","app.css":"/a/app.0123abcd.css","app.webmanifest":"/a/app.0123abcd.webmanifest"}}"#)
        .expect("a build's files");
    let csp = shell_csp("http://127.0.0.1:4000", &files);
    assert!(csp.contains("script-src http://127.0.0.1:4000/a/app.0123abcd.js 'wasm-unsafe-eval'"));
    assert!(csp.contains("connect-src 'self'"));
    assert!(!csp.contains("workos"), "no hosted sign-in from a local page");
    assert!(shell_files(r#"{"files":{"app.js":"https://x/app.js","app.css":"/a/app.0123abcd.css","app.webmanifest":"/a/app.0123abcd.webmanifest"}}"#).is_none());
}

#[test]
fn the_page_is_marked_local_with_an_escaped_label() {
    let page = local_index("<html><head><title>x</title></head></html>", "a\"<b>").unwrap();
    assert!(page.starts_with("<html><head><meta name=\"farcooler-local\" content=\"a&quot;&lt;b&gt;\"><title>"));
    assert!(local_index("<html></html>", "x").is_none());
}

#[test]
fn a_launch_token_is_good_once_and_kept_only_as_a_digest() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("web-sessions.json");
    let store = SessionStore::new(path.clone());
    let launch = store.mint_launch().unwrap();
    assert_eq!(launch.len(), 64);
    assert!(!std::fs::read_to_string(&path).unwrap().contains(&launch), "the file holds no token");
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);

    assert!(!store.redeem_launch("not-a-token"));
    assert!(store.redeem_launch(&launch));
    assert!(!store.redeem_launch(&launch), "a launch token is used up");

    let session = store.add_session().unwrap();
    assert!(store.session_ok(&session));
    assert!(!store.session_ok(&launch));
    // Another bridge on the same core reads the same file.
    assert!(SessionStore::new(path).session_ok(&session));
}

#[test]
fn a_target_that_isnt_a_path_is_refused_before_any_redirect() {
    let local = |path: &str| judge(&head("GET", path, &[("Host", "localhost:4000")]), 4000);
    assert_eq!(local("/"), Verdict::Redirect("http://127.0.0.1:4000/".into()));
    // As a Location these would name another host.
    assert_eq!(local("@evil.example/"), Verdict::NotAPath);
    assert_eq!(local("http://evil.example/"), Verdict::NotAPath);
    assert_eq!(local("*"), Verdict::NotAPath);
    assert_eq!(judge(&head("GET", "http://127.0.0.1:4000/", &[("Host", "127.0.0.1:4000")]), 4000), Verdict::NotAPath);
}

/// A squatter read a session token from the page while the bridge was down.
/// The next run refuses it, as it refuses every token an earlier run gave,
/// and never serves on a port an earlier run did.
#[test]
fn every_token_dies_with_its_run() {
    let dir = tempfile::tempdir().unwrap();
    let store = SessionStore::new(dir.path().join("web-sessions.json"));
    let first = store.begin(4000).unwrap();
    let kept = store.add_session().unwrap();
    let launch = store.mint_launch().unwrap();
    assert!(store.session_ok(&kept));
    assert_eq!(store.running().map(|r| r.port), Some(4000));

    // The bridge died without ending its run: the next one ends it.
    let second = store.begin(4001).unwrap();
    assert_ne!(first, second);
    assert!(!store.session_ok(&kept), "a session from an earlier run opens nothing");
    assert!(!store.redeem_launch(&launch), "nor does an earlier run's launch token");
    assert!(store.served_on(4000) && store.served_on(4001) && !store.served_on(4002));

    // An ended run leaves nothing that opens anything.
    let now = store.add_session().unwrap();
    store.end(&first).unwrap();
    assert!(store.session_ok(&now), "an old run's end leaves the run after it alone");
    store.end(&second).unwrap();
    assert!(!store.session_ok(&now));
    assert!(store.running().is_none());
    assert!(store.served_on(4001), "ports are remembered past a run's end");
}

/// A server on the port the store names, answering as a bridge would but
/// without the run's secret: what another user squatting the port can do.
async fn impostor() -> u16 {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else { return };
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf).await;
            let body = serde_json::json!({ "app": "farcooler-web", "home": "0123456789abcdef", "proof": "00".repeat(32) }).to_string();
            let _ = stream
                .write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes())
                .await;
        }
    });
    port
}

#[tokio::test]
async fn only_the_bridge_holding_the_runs_secret_is_sent_a_launch() {
    let dir = tempfile::tempdir().unwrap();
    let store = SessionStore::new(dir.path().join("web-sessions.json"));

    // A squatter on the port of a run that died without ending.
    let squatted = impostor().await;
    store.begin(squatted).unwrap();
    assert_eq!(running_bridge(&store).await, None, "a server that can't prove the secret is never sent a launch token");

    // Nothing on the port at all.
    let free = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let gone = free.local_addr().unwrap().port();
    drop(free);
    store.begin(gone).unwrap();
    assert_eq!(running_bridge(&store).await, None);

    // The real bridge, which proves its run's secret.
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let secret = store.begin(port).unwrap();
    let bridge = Arc::new(Bridge {
        port,
        assets: dir.path().into(),
        files: ShellFiles { script: String::new(), style: String::new(), manifest: String::new() },
        label: "test".into(),
        socket: dir.path().join("no-socket"),
        store: SessionStore::new(dir.path().join("web-sessions.json")),
        secret,
        page: dir.path().join("page.html"),
        in_a_view: |_| false,
    });
    serve(listener, bridge);
    assert_eq!(running_bridge(&store).await, Some(port));
    assert!(!hello(port, "not-the-secret").await, "the proof is of this run's secret");
}

fn serve(listener: tokio::net::TcpListener, bridge: Arc<Bridge>) {
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { return };
            tokio::spawn(handle(bridge.clone(), stream));
        }
    });
}

#[cfg(target_os = "linux")]
/// A bridge on a port of its own, keeping its tokens in `dir`.
async fn bridge_in(dir: &std::path::Path, in_a_view: fn(i32) -> bool) -> Arc<Bridge> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let store = SessionStore::new(dir.join("web-sessions.json"));
    let secret = store.begin(port).unwrap();
    let bridge = Arc::new(Bridge {
        port,
        assets: dir.into(),
        files: ShellFiles { script: String::new(), style: String::new(), manifest: String::new() },
        label: "test".into(),
        socket: dir.join("no-socket"),
        store,
        secret,
        page: dir.join("page.html"),
        in_a_view,
    });
    serve(listener, bridge.clone());
    bridge
}

#[cfg(target_os = "linux")]
fn session_request(port: u16, body: &str) -> String {
    format!(
        "POST /local/session HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

#[cfg(target_os = "linux")]
/// The status line the bridge answers `request` with.
async fn status(port: u16, request: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = [0u8; 12];
    stream.read_exact(&mut answer).await.unwrap();
    String::from_utf8_lossy(&answer).into_owned()
}

#[cfg(target_os = "linux")]
fn upgrade_request(port: u16, session: &str) -> String {
    format!(
        "GET /wire HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nUpgrade: websocket\r\n\
         Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
         Sec-WebSocket-Protocol: farcooler.v1, fc.{session}\r\n\r\n"
    )
}

/// A client in a step's view holds real tokens and gets nothing for them, and uses nothing up (ov-2186).
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_client_in_a_steps_view_is_refused_with_a_valid_token() {
    fn this_process(pid: i32) -> bool {
        pid == std::process::id() as i32
    }
    let dir = tempfile::tempdir().unwrap();
    let bridge = bridge_in(dir.path(), this_process).await;
    let port = bridge.port;
    let launch = bridge.store.mint_launch().unwrap();
    let session = bridge.store.add_session().unwrap();
    for body in [serde_json::json!({ "launch": launch }), serde_json::json!({ "session": session })] {
        assert_eq!(status(port, &session_request(port, &body.to_string())).await, "HTTP/1.1 403");
    }
    assert_eq!(status(port, &upgrade_request(port, &session)).await, "HTTP/1.1 403");
    assert!(bridge.store.redeem_launch(&launch), "a refused client used up nothing");

    // The same requests from outside a view are served, and a used launch takes its page with it.
    let outside = bridge_in(dir.path(), |_| false).await;
    let port = outside.port;
    let launch = outside.store.mint_launch().unwrap();
    std::fs::write(&outside.page, "page").unwrap();
    let body = serde_json::json!({ "launch": launch }).to_string();
    assert_eq!(status(port, &session_request(port, &body)).await, "HTTP/1.1 200");
    assert!(!outside.page.exists());
    let session = outside.store.add_session().unwrap();
    assert_eq!(status(port, &upgrade_request(port, &session)).await, "HTTP/1.1 101");
}

/// The same with a real view and the kernel's own answer. Skipped where bwrap can't make one.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_client_under_bwrap_is_refused_with_a_valid_token() {
    let works = std::process::Command::new("bwrap").args(["--unshare-user", "--dev-bind", "/", "/", "--", "/bin/true"]).output();
    if !works.is_ok_and(|out| out.status.success()) {
        eprintln!("bwrap can't run here; skipped");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let bridge = bridge_in(dir.path(), farcooler_daemon::step_caller::in_a_view).await;
    let port = bridge.port;
    let body = serde_json::json!({ "launch": bridge.store.mint_launch().unwrap() }).to_string();
    let script = format!("exec 3<>/dev/tcp/127.0.0.1/{port}; printf %s \"$0\" >&3; head -c 12 <&3");
    let request = session_request(port, &body);
    let asked = |command: Vec<String>| {
        let (script, request) = (script.clone(), request.clone());
        tokio::task::spawn_blocking(move || {
            let mut words = command.into_iter().chain(["/bin/bash".into(), "-c".into(), script, request]);
            let out = std::process::Command::new(words.next().unwrap()).args(words).output().unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        })
    };
    let view = ["bwrap", "--unshare-user", "--dev-bind", "/", "/", "--"].map(String::from).to_vec();
    assert_eq!(asked(view).await.unwrap(), "HTTP/1.1 403");
    assert_eq!(asked(vec!["/usr/bin/env".into()]).await.unwrap(), "HTTP/1.1 200");
}

/// The browser is given a file only its owner reads, and no program it is opened with is given the token.
#[test]
fn the_launch_token_is_in_no_arguments_or_environment() {
    use crate::local_web_open::{openers, page_path, write_page};
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let page = dir.path().join("web-open").join("page.html");
    let token = "ab".repeat(32);
    let url = launch_url(4000, &token);
    write_page(&page, "stale").unwrap();
    write_page(&page, &url).unwrap();
    assert!(std::fs::read_to_string(&page).unwrap().contains(&format!("content=\"0;url={url}\"")));
    assert_eq!(std::fs::metadata(&page).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(std::fs::metadata(page.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
    for (macos, wsl) in [(true, false), (false, true), (false, false)] {
        for command in openers(&page, macos, wsl) {
            let words = command.get_args().map(std::ffi::OsStr::to_os_string).chain(command.get_envs().filter_map(|(_, v)| v.map(Into::into)));
            assert!(words.into_iter().all(|word| !word.to_string_lossy().contains(&token)), "{command:?}");
        }
    }
    // Where a step's view shows nothing: the user's run folder, or the one the daemon hides.
    let chosen = page_path(dir.path());
    // SAFETY: takes nothing and returns this process's user.
    let run = std::path::PathBuf::from(format!("/run/user/{}", unsafe { libc::geteuid() }));
    assert!(chosen.parent() == Some(&run) || chosen.parent() == Some(&dir.path().join("web-open")), "{}", chosen.display());
}
