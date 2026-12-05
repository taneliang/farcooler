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
