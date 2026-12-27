//! Every route that writes a key, and that each one tells the owner (ov-2153).
//!
//! Two halves. [`ROUTES`] are the ways a key that opens this runner gets
//! written, and each is driven here against a stand-in relay. [`WRITERS`] are
//! the places in the source that write `authorized_keys` or a step-up key at
//! all, so a new one fails until someone says here what it is.

use std::collections::BTreeMap;
use std::path::Path;

use farcooler_protocol::v1::{ClientKeepSession, Scope, result};

use super::enroll::tell_of_kept;
use crate::enrollment::join_vouch::tests::{Page, joining};
use crate::enrollment::keep_proven;
use crate::enrollment::session_keys::tests::{WEB, browser, enrolled, offering, passkey_of};
use crate::push::Pairing;
use crate::push::tests::one_request;
use crate::step_up::tests::{Runner, call, enroll_req};

/// Each route that writes a key, and the kind of notice it sends.
const ROUTES: &[(&str, &str)] = &[
    // A device's line: a ceremony, `farcooler client enroll`, `farcooler join`
    // and a browser's approval all end here.
    ("client.enroll", "device"),
    // A browser's session key, signed for over its passkey login.
    ("client.enroll_session", "session_key"),
    // The same, carried in by the join command at They Match.
    ("client.enroll_session with a vouch", "session_key"),
    // A phone's session key, rewritten to last until revoked.
    ("client.keep_session", "session_key"),
];

/// Each file of a runner's, outside `fence` and `store`, that writes a key, or calls one of
/// the functions that add one, how many times, and what those are. A count
/// that moves means one was added or taken away: if it puts a new login key in,
/// or makes one last longer, it needs a row in [`ROUTES`].
///
/// **Step-up keys open nothing and send no notice of their own.** A step-up key
/// signs admin actions on a device that already logs in. A proposal signs
/// nothing; trusting one takes a person there to approve it; and any login key
/// it goes on to add is told of by the route that adds it.
const WRITERS: &[(&str, usize, &str)] = &[
    ("daemon/src/access_migration.rs", 1, "lowers or raises the scope of lines already there"),
    ("daemon/src/enrollment.rs", 8, "client.enroll's line and its step-up key, and the functions that reach it; the rest revoke"),
    ("daemon/src/enrollment/keep.rs", 1, "client.keep_session"),
    ("daemon/src/enrollment/node_keys.rs", 1, "drops a dead flag from lines already there"),
    ("daemon/src/enrollment/session_keys.rs", 4, "client.enroll_session; the rest revoke"),
    ("daemon/src/first_key.rs", 2, "the owner's first step-up key, trusted with the installer's code"),
    ("daemon/src/person_access.rs", 4, "client.enroll's rules; people's bindings and scopes, on lines already there"),
    ("daemon/src/rpc/enroll.rs", 3, "where client.enroll and client.enroll_session tell; client.keep_session tells here too"),
    ("daemon/src/step_up_rpc.rs", 3, "client.set_step_up_key's proposal, and client.approve_step_up's trust"),
];

const WRITES: &[&str] = &[
    "fence::update(",
    "fence::update_then(",
    "fence::write(",
    "put_step_up_key(",
    "trust_step_up_key(",
    "trust_step_up_key_if(",
    "vouch_step_up_key(",
    // The ways to the writes that don't tell the owner themselves.
    "enrollment::enroll(",
    "enroll_as(",
    "enroll_bound(",
    "person_access::enroll(",
    "enroll_session_key(",
    "join_vouch::enroll(",
];

/// Pairs `r` with a stand-in relay, runs `act`, and answers the kind it was told.
async fn told(r: &Runner, act: impl Future<Output = ()>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    Pairing { relay: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() }.save_in(r.svc.root_dir()).unwrap();
    let relay = tokio::spawn(one_request(listener, "200 OK"));
    act.await;
    let (line, body) = tokio::time::timeout(std::time::Duration::from_secs(10), relay).await.expect("the owner was told").unwrap();
    assert!(line.starts_with("POST /v1/notify/key "), "{line}");
    body["kind"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn every_route_that_writes_a_key_tells_the_owner() {
    let _offer = offering().await;
    let r = browser().await;
    let mut seen = Vec::new();

    let kind = told(&r, async {
        call(&r.socket(), enroll_req(71, "routes-device-2153", Scope::Read, false, None)).await.expect("enrolled");
    });
    seen.push(("client.enroll", kind.await));

    let kind = told(&r, async {
        enrolled(&r, &r.conn(WEB), 61, "").await;
    });
    seen.push(("client.enroll_session", kind.await));

    let kind = told(&r, async {
        let done = call(&r.socket(), joining(Page { key: 63, ..Page::on(&r) }.vouch(&passkey_of(WEB)))).await.expect("vouched");
        assert!(matches!(done, result::Value::ClientEnrollSession(_)), "{done:?}");
    });
    seen.push(("client.enroll_session with a vouch", kind.await));

    // Enrolled with nobody to tell, so what is heard is the keeping.
    Pairing::forget_in(r.svc.root_dir());
    let key = enrolled(&r, &r.conn(WEB), 62, "").await;
    let conn = r.conn(WEB);
    let request = ClientKeepSession { fingerprint: key.fingerprint, platform: "ios".into(), ..Default::default() };
    let kind = told(&r, async {
        let keeping = keep_proven(&r.svc, conn.peer(), conn.session(), &request, farcooler_fence::Platform::Ios, async |_| Ok([0xa1; 16]));
        tell_of_kept(&r.svc, keeping).await.expect("kept");
    });
    seen.push(("client.keep_session", kind.await));

    assert_eq!(seen.iter().map(|(route, kind)| (*route, kind.as_str())).collect::<Vec<_>>(), ROUTES);
}

/// `text` without its inline test modules: each `#[cfg(test)] mod … {` to the
/// brace that closes it at the margin. What follows one is still read.
fn without_tests(mut text: String) -> String {
    let mut from = 0;
    while let Some(at) = text[from..].find("#[cfg(test)]\n").map(|i| from + i) {
        let item = &text[at + "#[cfg(test)]\n".len()..];
        let head = item.lines().next().unwrap_or_default();
        let inline = (head.starts_with("mod ") || head.starts_with("pub(crate) mod ")) && head.ends_with('{');
        match item.find("\n}\n").filter(|_| inline) {
            Some(end) => {
                let close = at + "#[cfg(test)]\n".len() + end + "\n}\n".len();
                text.replace_range(at..close, "");
                from = at;
            }
            None => from = at + 1,
        }
    }
    text
}

/// Each `.rs` file under `dir` that isn't a test's, less its inline tests.
fn sources(dir: &Path, into: &mut Vec<(std::path::PathBuf, String)>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if path.is_dir() {
            sources(&path, into);
        } else if name.ends_with(".rs") && !name.ends_with("tests.rs") {
            let text = without_tests(std::fs::read_to_string(&path).unwrap());
            into.push((path, text));
        }
    }
}

#[test]
fn no_other_code_writes_a_key() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let mut files = Vec::new();
    for member in std::fs::read_dir(crates).unwrap() {
        let member = member.unwrap().path();
        // `fence` is the writer itself and `store` the step-up table's. `client`
        // and `web` are what a device runs: they ask a runner.
        if !["fence", "store", "client", "web"].iter().any(|not| member.ends_with(not)) && member.join("src").is_dir() {
            sources(&member.join("src"), &mut files);
        }
    }
    let found: BTreeMap<String, usize> = files
        .iter()
        .filter_map(|(path, text)| {
            let code = text.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
            let count: usize = WRITES.iter().map(|w| code.matches(w).count()).sum();
            (count > 0).then(|| (path.strip_prefix(crates).unwrap().to_string_lossy().into_owned(), count))
        })
        .collect();
    let listed: BTreeMap<String, usize> = WRITERS.iter().map(|(file, count, _)| (file.to_string(), *count)).collect();
    assert_eq!(found, listed, "a key is written somewhere this list doesn't say (see WRITERS)");
}
