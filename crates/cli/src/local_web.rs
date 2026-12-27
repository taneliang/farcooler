//! `farcooler web`: this computer's own core in a plain browser (ov-1471).
//!
//! A same-origin loopback bridge, the design ov-1447 weighed and the owner
//! chose on Nov 26: the web client's built files and the core's protocol from
//! one `http://127.0.0.1:<port>` origin, with no hosted account, no relay and
//! no SSH. It listens on the loopback address only.
//!
//! - **The page** is services/web's build, served as the Worker serves it
//!   (hashed files under `/a/`, the shell's narrow policy), with one `<meta>`
//!   that says it is local so the page skips sign-in.
//! - **The protocol** is a WebSocket per channel at `/wire`, each spliced to
//!   the daemon's own socket as `farcoolerd --stdio` splices an SSH channel.
//!   The daemon's framing, replay and writer lease are unchanged: the bridge
//!   reads no frame.
//! - **Who may use it.** Any process on this computer can open a loopback
//!   port, another OS user's included, and any page can try. So every request
//!   names this host (`Host`, against DNS rebinding), every WebSocket and POST
//!   comes from this origin (`Origin`), and every WebSocket carries a session
//!   token. A token is had only by trading a single-use launch token, which
//!   this command prints and opens for the person who ran it. Tokens are kept
//!   hashed, in a `0600` file beside the daemon's socket.
//! - **A token isn't enough from an engine step.** The browser is opened on a
//!   redirect file, so the launch token is in no process's arguments
//!   (local_web_open.rs), and a client that runs in a step's view gets no
//!   session and no channel, whatever it holds (local_web_peer.rs).
//! - **The origin is only ours while we hold the port.** While no bridge
//!   holds it, another OS user can, and serve their own page on this same
//!   origin: it reads whatever the page kept in storage, and can register a
//!   service worker there. So:
//!   - every token dies with the run that gave it (local_web_store.rs), and a
//!     token read during an outage opens nothing on the next run;
//!   - each run serves on a port no earlier run served on, so no page ever
//!     kept anything, and no squatter ever planted a worker, on its origin;
//!   - a second `farcooler web` mints a launch link for a running bridge only
//!     once that bridge proves it holds the run's secret, which is in the
//!     `0700` runtime directory and no other user can read. A server that
//!     can't is never sent a launch token or opened in the browser.
//!
//! A session is the owner's: the daemon admits the bridge's socket connection
//! as it admits the CLI's, so the page holds what a terminal here holds.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::protocol::{Message, Role};

use crate::Fallible;
use crate::local_web_open::{open_browser, page_path};
use crate::local_web_store::{SessionStore, hex_digest};

/// The subprotocol the page asks for, beside its `fc.<token>` entry.
const PROTOCOL: &str = "farcooler.v1";
/// The most a request's head may be, and a session request's body.
const MAX_HEAD: usize = 16 * 1024;
const MAX_BODY: usize = 4 * 1024;

#[derive(clap::Args)]
pub struct Args {
    /// The built web client: services/web's dist folder.
    #[arg(long)]
    assets: Option<PathBuf>,
    /// Print the address without opening a browser.
    #[arg(long)]
    no_open: bool,
}

/// How many free ports to try for one no earlier run served on.
const PORT_TRIES: usize = 64;

/// What the bridge serves, and to whom.
pub struct Bridge {
    pub port: u16,
    pub assets: PathBuf,
    pub files: ShellFiles,
    pub label: String,
    pub socket: PathBuf,
    pub store: SessionStore,
    /// This run's secret, which `/local/hello` proves it holds.
    pub secret: String,
    /// The redirect page the browser was opened on, removed once a launch
    /// token is used.
    pub page: PathBuf,
    /// Whether a pid is in an engine step's view.
    pub in_a_view: fn(i32) -> bool,
}

/// The shell's three named files, from the build's version.json.
#[derive(Clone, Debug, PartialEq)]
pub struct ShellFiles {
    pub script: String,
    pub style: String,
    pub manifest: String,
}

/// A hashed path under `/a/` of kind `ext`, as the Worker's `HASHED` allows:
/// a name, a hash of 8 to 64 hex digits, and a known extension. Nothing
/// that could climb out of `a/` or end a CSP source passes.
pub fn hashed(path: &str, ext: Option<&str>) -> bool {
    let Some(name) = path.strip_prefix("/a/") else { return false };
    let parts: Vec<&str> = name.split('.').collect();
    let [stem, hash, kind] = parts[..] else { return false };
    let known = ["js", "css", "wasm", "woff2", "svg", "png", "webp", "webmanifest"];
    !stem.is_empty()
        && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && (8..=64).contains(&hash.len())
        && hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        && known.contains(&kind)
        && ext.is_none_or(|e| e == kind)
}

/// The shell's files from version.json's text, or `None` when any is missing
/// or isn't a hashed path.
pub fn shell_files(text: &str) -> Option<ShellFiles> {
    let parsed: serde_json::Value = serde_json::from_str(text).ok()?;
    let files = parsed.get("files")?;
    let get = |name: &str, ext: &str| files.get(name)?.as_str().filter(|p| hashed(p, Some(ext))).map(str::to_string);
    Some(ShellFiles { script: get("app.js", "js")?, style: get("app.css", "css")?, manifest: get("app.webmanifest", "webmanifest")? })
}

/// The shell's policy: the hosted one (services/web/src/headers.ts) on this
/// origin, with no sign-in service to post to and no service worker.
pub fn shell_csp(origin: &str, files: &ShellFiles) -> String {
    [
        "default-src 'none'".to_string(),
        format!("script-src {origin}{} 'wasm-unsafe-eval'", files.script),
        format!("style-src {origin}{}", files.style),
        format!("img-src {origin}/a/ blob:"),
        "connect-src 'self'".into(),
        "worker-src 'none'".into(),
        format!("manifest-src {origin}{}", files.manifest),
        "object-src 'none'".into(),
        "form-action 'self'".into(),
        "frame-ancestors 'none'".into(),
        "base-uri 'none'".into(),
        "require-trusted-types-for 'script'".into(),
        "trusted-types fc".into(),
        "report-to csp".into(),
        "report-uri /csp".into(),
    ]
    .join("; ")
}

/// The page, marked local for this computer's `label`.
pub fn local_index(html: &str, label: &str) -> Option<String> {
    let escaped: String = label
        .chars()
        .map(|c| match c {
            '&' => "&amp;".into(),
            '<' => "&lt;".into(),
            '>' => "&gt;".into(),
            '"' => "&quot;".into(),
            c => c.to_string(),
        })
        .collect();
    let at = html.find("<head>")? + "<head>".len();
    Some(format!("{}<meta name=\"farcooler-local\" content=\"{escaped}\">{}", &html[..at], &html[at..]))
}

/// What `/local/hello` answers for `nonce`: proof of the run's secret that
/// doesn't give the secret away.
pub fn proof(secret: &str, nonce: &str) -> String {
    hex_digest(format!("farcooler-web hello {secret} {nonce}").as_bytes())
}

/// The address the person opens: the page, with a launch token in its
/// fragment, which never reaches a server's log or a Referer.
pub fn launch_url(port: u16, token: &str) -> String {
    format!("http://127.0.0.1:{port}/#launch={token}")
}

pub async fn web(remote: Option<&str>, args: Args) -> Fallible {
    if remote.is_some() {
        return Err("Run farcooler web on the computer whose core it opens.".into());
    }
    let assets = match args.assets {
        Some(dir) => dir,
        None => default_assets().ok_or("Far Cooler’s web files aren’t installed. Pass --assets with the built web client.")?,
    };
    let version = std::fs::read_to_string(assets.join("version.json"))
        .map_err(|e| format!("Can’t read the web client in {}: {e}", assets.display()))?;
    let files = shell_files(&version).ok_or("The web client’s version.json doesn’t name its files.")?;
    let runtime = farcooler_daemon_contracts::paths::ensure_runtime_dir()?;
    let store = SessionStore::new(runtime.join("web-sessions.json"));
    let page = page_path(&runtime);

    if let Some(port) = running_bridge(&store).await {
        let url = launch_url(port, &store.mint_launch()?);
        eprintln!("Far Cooler is already open on this computer.");
        println!("{url}");
        if !args.no_open {
            open_browser(&page, &url);
        }
        return Ok(());
    }
    let listener = unserved_listener(&store).await?;
    let port = listener.local_addr()?.port();
    let secret = store.begin(port)?;

    // The core first, so the page's first channel finds it.
    drop(crate::daemon_link::connect().await?);
    let bridge = Arc::new(Bridge {
        port,
        assets,
        files,
        label: host_label(),
        socket: farcooler_daemon_contracts::paths::socket_path()?,
        store,
        secret,
        page,
        in_a_view: farcooler_daemon::step_caller::in_a_view,
    });
    let url = launch_url(port, &bridge.store.mint_launch()?);
    eprintln!("Far Cooler is open at http://127.0.0.1:{port}. Keep this running while you use it.");
    println!("{url}");
    if !args.no_open {
        open_browser(&bridge.page, &url);
    }
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let bridge = bridge.clone();
                tokio::spawn(async move {
                    let _ = handle(bridge, stream).await;
                });
            }
            _ = tokio::signal::ctrl_c() => break,
            _ = terminate.recv() => break,
        }
    }
    // The port is anyone's from here, so nothing this run gave opens anything.
    // A run that dies without this is ended by the next one's begin.
    drop(listener);
    let _ = std::fs::remove_file(&bridge.page);
    bridge.store.end(&bridge.secret)?;
    Ok(())
}

/// The port of this core's bridge, if one is running and proves it: a server
/// on the port the store names that can't answer for the run's secret is
/// someone else's, and is never sent a launch token.
pub async fn running_bridge(store: &SessionStore) -> Option<u16> {
    let run = store.running()?;
    hello(run.port, &run.secret).await.then_some(run.port)
}

/// A loopback listener on a free port no earlier run served on.
async fn unserved_listener(store: &SessionStore) -> Result<TcpListener, Box<dyn std::error::Error>> {
    for _ in 0..PORT_TRIES {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("Can’t listen on 127.0.0.1: {e}"))?;
        if !store.served_on(listener.local_addr()?.port()) {
            return Ok(listener);
        }
    }
    Err("Can’t find a free port on 127.0.0.1 that Far Cooler hasn’t used before.".into())
}

/// The installed web client: `share/farcooler-web` beside this binary's
/// `bin`, which is where scripts/local-web.sh puts it.
fn default_assets() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("FARCOOLER_WEB_ASSETS") {
        return Some(PathBuf::from(dir));
    }
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.parent()?.join("share").join("farcooler-web");
    dir.join("version.json").is_file().then_some(dir)
}

fn host_label() -> String {
    let mut buf = [0u8; 256];
    // SAFETY: a buffer of the length passed, which gethostname fills and
    // NUL-terminates when the name fits.
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len()) };
    let name = if rc == 0 { String::from_utf8_lossy(buf.split(|b| *b == 0).next().unwrap_or(&[])).into_owned() } else { String::new() };
    let short = name.split('.').next().unwrap_or("").trim().to_string();
    if short.is_empty() { "This Computer".into() } else { short }
}

/// Whether the server on `port` is the bridge holding `secret`: it answers a
/// fresh nonce with [`proof`] of the secret.
pub async fn hello(port: u16, secret: &str) -> bool {
    let Ok(nonce) = crate::local_web_store::new_token() else { return false };
    let work = async {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.ok()?;
        let ask = format!("GET /local/hello?nonce={nonce} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
        stream.write_all(ask.as_bytes()).await.ok()?;
        let mut answer = Vec::new();
        (&mut stream).take(MAX_BODY as u64).read_to_end(&mut answer).await.ok()?;
        let text = String::from_utf8_lossy(&answer);
        let body = text.split("\r\n\r\n").nth(1)?;
        let json: serde_json::Value = serde_json::from_str(body).ok()?;
        json["proof"].as_str().map(str::to_string)
    };
    let answered = tokio::time::timeout(Duration::from_secs(2), work).await.ok().flatten();
    answered.is_some_and(|p| p == proof(secret, &nonce))
}

/// The nonce a `/local/hello` asks to be answered for.
fn hello_nonce(path: &str) -> Option<&str> {
    let nonce = path.strip_prefix("/local/hello?nonce=")?;
    ((32..=128).contains(&nonce.len()) && nonce.bytes().all(|b| b.is_ascii_hexdigit())).then_some(nonce)
}

/// One parsed request head.
pub struct Head {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
}

impl Head {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

/// Parse a complete head, or `None` for one that isn't HTTP/1.1.
pub fn parse_head(bytes: &[u8]) -> Option<(Head, usize)> {
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut req = httparse::Request::new(&mut headers);
    let httparse::Status::Complete(used) = req.parse(bytes).ok()? else { return None };
    let head = Head {
        method: req.method?.to_string(),
        path: req.path?.to_string(),
        headers: req
            .headers
            .iter()
            .map(|h| (h.name.to_string(), String::from_utf8_lossy(h.value).into_owned()))
            .collect(),
    };
    Some((head, used))
}

/// What a request may do, before anything is read from disk or the core.
#[derive(Debug, PartialEq)]
pub enum Verdict {
    /// Not for this host: another name pointed at 127.0.0.1 (DNS rebinding),
    /// or no Host at all.
    WrongHost,
    /// `localhost`: the same page at the one origin the page's storage is in.
    Redirect(String),
    /// A request target that isn't a path: absolute-form, or `*`.
    NotAPath,
    /// A WebSocket or a POST from another origin.
    WrongOrigin,
    Allowed,
}

pub fn judge(head: &Head, port: u16) -> Verdict {
    let origin = format!("http://127.0.0.1:{port}");
    // A redirect's Location is this origin and the target: one that doesn't
    // start with `/` could name another host (`@evil.example/`).
    if !head.path.starts_with('/') {
        return Verdict::NotAPath;
    }
    match head.header("host") {
        Some(host) if host == format!("127.0.0.1:{port}") => {}
        Some(host) if host == format!("localhost:{port}") && head.method == "GET" && head.header("upgrade").is_none() => {
            return Verdict::Redirect(format!("{origin}{}", head.path));
        }
        _ => return Verdict::WrongHost,
    }
    // A browser's violation report may carry no Origin, and is only logged.
    let unsafe_method = !matches!(head.method.as_str(), "GET" | "HEAD") && head.path != "/csp";
    let upgrade = head.header("upgrade").is_some();
    if (unsafe_method || upgrade) && head.header("origin") != Some(origin.as_str()) {
        return Verdict::WrongOrigin;
    }
    Verdict::Allowed
}

/// The session token a WebSocket offers among its subprotocols.
pub fn offered_token(head: &Head) -> Option<String> {
    let offered = head.header("sec-websocket-protocol")?;
    let list: Vec<&str> = offered.split(',').map(str::trim).collect();
    if !list.contains(&PROTOCOL) {
        return None;
    }
    list.iter().find_map(|p| p.strip_prefix("fc.")).filter(|t| !t.is_empty()).map(str::to_string)
}

async fn handle(bridge: Arc<Bridge>, mut stream: TcpStream) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(2048);
    let parsed = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(found) = parse_head(&buf) {
                return Ok::<_, std::io::Error>(Some(found));
            }
            if buf.len() > MAX_HEAD {
                return Ok(None);
            }
            let mut chunk = [0u8; 4096];
            let n = stream.read(&mut chunk).await?;
            if n == 0 {
                return Ok(None);
            }
            buf.extend_from_slice(&chunk[..n]);
        }
    })
    .await
    .unwrap_or(Ok(None))?;
    let Some((head, used)) = parsed else { return Ok(()) };
    let rest = buf[used..].to_vec();

    match judge(&head, bridge.port) {
        Verdict::NotAPath => return respond(&mut stream, 400, &[], b"").await,
        Verdict::WrongHost => return respond(&mut stream, 421, &[], b"").await,
        Verdict::WrongOrigin => return respond(&mut stream, 403, &[], b"").await,
        Verdict::Redirect(to) => return respond(&mut stream, 308, &[("location", &to)], b"").await,
        Verdict::Allowed => {}
    }
    let path = head.path.split('?').next().unwrap_or("").to_string();
    match (head.method.as_str(), path.as_str()) {
        ("GET", "/wire") => wire(bridge, stream, head, rest).await,
        ("POST", "/local/session") => session(&bridge, stream, &head, rest).await,
        ("POST", "/csp") => {
            let body = read_body(&mut stream, &head, rest).await.unwrap_or_default();
            eprintln!("farcooler web: the page reported a policy violation: {}", String::from_utf8_lossy(&body));
            respond(&mut stream, 204, &[], b"").await
        }
        ("GET", "/local/hello") => match hello_nonce(&head.path) {
            Some(nonce) => {
                let body = serde_json::json!({ "app": "farcooler-web", "proof": proof(&bridge.secret, nonce) }).to_string();
                respond(&mut stream, 200, &[("content-type", "application/json"), ("cache-control", "no-store")], body.as_bytes()).await
            }
            None => respond(&mut stream, 400, &[], b"").await,
        },
        ("GET" | "HEAD", "/") => {
            let origin = format!("http://127.0.0.1:{}", bridge.port);
            let html = std::fs::read_to_string(bridge.assets.join("index.html")).ok().and_then(|h| local_index(&h, &bridge.label));
            let Some(html) = html else { return respond(&mut stream, 503, &[], b"").await };
            let csp = shell_csp(&origin, &bridge.files);
            let body = if head.method == "HEAD" { &b""[..] } else { html.as_bytes() };
            respond(&mut stream, 200, &[
                ("content-type", "text/html; charset=utf-8"),
                ("cache-control", "no-store"),
                ("content-security-policy", &csp),
                ("reporting-endpoints", "csp=\"/csp\""),
                ("x-frame-options", "DENY"),
            ], body).await
        }
        ("GET" | "HEAD", "/version.json") => match std::fs::read(bridge.assets.join("version.json")) {
            Ok(bytes) => respond(&mut stream, 200, &[("content-type", "application/json"), ("cache-control", "no-store")], &bytes).await,
            Err(_) => respond(&mut stream, 404, &[], b"").await,
        },
        ("GET" | "HEAD", p) if hashed(p, None) => asset(&bridge.assets, &mut stream, p, head.method == "HEAD").await,
        ("GET" | "HEAD", _) => respond(&mut stream, 404, &[("cache-control", "no-store")], b"").await,
        _ => respond(&mut stream, 405, &[], b"").await,
    }
}

async fn asset(assets: &Path, stream: &mut TcpStream, path: &str, head_only: bool) -> std::io::Result<()> {
    let kind = path.rsplit('.').next().unwrap_or("");
    let content_type = match kind {
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "wasm" => "application/wasm",
        "woff2" => "font/woff2",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "application/manifest+json",
    };
    // A wasm module is kept only as the build's brotli file, as the Worker
    // serves it.
    let stored = if kind == "wasm" { format!("{}.br", &path[1..]) } else { path[1..].to_string() };
    let Ok(bytes) = std::fs::read(assets.join(stored)) else { return respond(stream, 404, &[], b"").await };
    let mut headers = vec![
        ("content-type", content_type),
        ("cache-control", "public, max-age=31536000, immutable"),
        ("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    ];
    if kind == "wasm" {
        headers.push(("content-encoding", "br"));
    }
    respond(stream, 200, &headers, if head_only { b"" } else { &bytes }).await
}

async fn read_body(stream: &mut TcpStream, head: &Head, mut body: Vec<u8>) -> Option<Vec<u8>> {
    let length: usize = head.header("content-length")?.trim().parse().ok()?;
    if length > MAX_BODY {
        return None;
    }
    while body.len() < length {
        let mut chunk = [0u8; 1024];
        let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut chunk)).await.ok()?.ok()?;
        if n == 0 {
            return None;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(length);
    Some(body)
}

/// Whether the client on `stream` is one no token admits (local_web_peer.rs).
async fn from_a_step(bridge: &Bridge, stream: &TcpStream) -> bool {
    let (Ok(client), Ok(server)) = (stream.peer_addr(), stream.local_addr()) else { return true };
    let in_a_view = bridge.in_a_view;
    let refused = tokio::task::spawn_blocking(move || crate::local_web_peer::refused(client, server, in_a_view))
        .await
        .unwrap_or(true);
    if refused {
        eprintln!(
            "farcooler web: refused a client that runs in its own user namespace or can’t be seen: an engine step, \
             a sandboxed browser such as Flatpak’s, or an ssh forward."
        );
    }
    refused
}

/// Trade a launch token for a session token, or say whether a kept session
/// token still holds. JSON only, so a form on another page can't send it.
async fn session(bridge: &Bridge, mut stream: TcpStream, head: &Head, rest: Vec<u8>) -> std::io::Result<()> {
    if !head.header("content-type").is_some_and(|t| t.starts_with("application/json")) {
        return respond(&mut stream, 415, &[], b"").await;
    }
    let Some(body) = read_body(&mut stream, head, rest).await else { return respond(&mut stream, 400, &[], b"").await };
    // Before the token is looked at, so a step uses up nothing.
    if from_a_step(bridge, &stream).await {
        return respond(&mut stream, 403, &[], b"").await;
    }
    let asked: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    let granted = if let Some(launch) = asked["launch"].as_str() {
        if bridge.store.redeem_launch(launch) {
            let _ = std::fs::remove_file(&bridge.page);
            bridge.store.add_session().ok()
        } else {
            None
        }
    } else if let Some(kept) = asked["session"].as_str() {
        bridge.store.session_ok(kept).then(|| kept.to_string())
    } else {
        None
    };
    let json = [("content-type", "application/json"), ("cache-control", "no-store")];
    match granted {
        Some(token) => respond(&mut stream, 200, &json, serde_json::json!({ "session": token }).to_string().as_bytes()).await,
        None => respond(&mut stream, 403, &json, br#"{"error":"expired"}"#).await,
    }
}

/// A WebSocket at `/wire`: admitted by its session token, then spliced to
/// the daemon's socket byte for byte, both ways, until either side ends.
async fn wire(bridge: Arc<Bridge>, mut stream: TcpStream, head: Head, rest: Vec<u8>) -> std::io::Result<()> {
    let key = head.header("sec-websocket-key").map(str::to_string);
    let is_ws = head.header("upgrade").is_some_and(|u| u.eq_ignore_ascii_case("websocket"))
        && head.header("sec-websocket-version") == Some("13");
    let (Some(key), true) = (key, is_ws) else { return respond(&mut stream, 400, &[], b"").await };
    match offered_token(&head) {
        Some(token) if bridge.store.session_ok(&token) => {}
        _ => return respond(&mut stream, 403, &[], b"").await,
    }
    if from_a_step(&bridge, &stream).await {
        return respond(&mut stream, 403, &[], b"").await;
    }
    let accept = tokio_tungstenite::tungstenite::handshake::derive_accept_key(key.as_bytes());
    let upgraded = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\nSec-WebSocket-Protocol: {PROTOCOL}\r\n\r\n"
    );
    stream.write_all(upgraded.as_bytes()).await?;
    let ws = tokio_tungstenite::WebSocketStream::from_partially_read(stream, rest, Role::Server, None).await;
    let (mut to_page, mut from_page) = ws.split();

    let core = match tokio::net::UnixStream::connect(&bridge.socket).await {
        Ok(core) => core,
        // The core stopped since the page last used it: started again, as
        // any CLI command starts it, and the page's reconnect finds it.
        Err(_) => {
            let started = crate::daemon_link::connect().await.is_ok();
            match (started, tokio::net::UnixStream::connect(&bridge.socket).await) {
                (true, Ok(core)) => core,
                _ => {
                    let _ = to_page.send(Message::Close(None)).await;
                    return Ok(());
                }
            }
        }
    };
    let (mut core_read, mut core_write) = core.into_split();
    let up = async {
        while let Some(message) = from_page.next().await {
            match message {
                Ok(Message::Binary(bytes)) => {
                    if core_write.write_all(&bytes).await.is_err() {
                        break;
                    }
                }
                Ok(Message::Close(_)) | Err(_) => break,
                Ok(_) => {}
            }
        }
        let _ = core_write.shutdown().await;
    };
    let down = async {
        let mut buf = vec![0u8; 1 << 15];
        loop {
            match core_read.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if to_page.send(Message::Binary(buf[..n].to_vec().into())).await.is_err() {
                        break;
                    }
                }
            }
        }
        let _ = to_page.send(Message::Close(None)).await;
    };
    tokio::select! {
        _ = up => {}
        _ = down => {}
    }
    Ok(())
}

async fn respond(stream: &mut TcpStream, status: u16, headers: &[(&str, &str)], body: &[u8]) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        308 => "Permanent Redirect",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        415 => "Unsupported Media Type",
        421 => "Misdirected Request",
        _ => "Service Unavailable",
    };
    let mut out = format!("HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
    // The hosted shell's base headers, but HSTS: this origin is plain HTTP.
    for (name, value) in [
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-resource-policy", "same-origin"),
        ("permissions-policy", "camera=(), microphone=(), geolocation=()"),
        ("referrer-policy", "same-origin"),
        ("x-content-type-options", "nosniff"),
    ]
    .iter()
    .chain(headers.iter())
    {
        out.push_str(&format!("{name}: {value}\r\n"));
    }
    out.push_str("\r\n");
    stream.write_all(out.as_bytes()).await?;
    stream.write_all(body).await?;
    stream.shutdown().await
}

#[cfg(test)]
#[path = "local_web_tests.rs"]
mod tests;
