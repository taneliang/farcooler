use std::collections::VecDeque;

use serde_json::{Value, json};

use super::*;

/// A relay that answers from a script, in order, and keeps what it was sent
/// and how long it was asked to wait.
struct Scripted {
    answers: VecDeque<(&'static str, u16, Value)>,
    sent: Vec<(String, Value)>,
    slept: Vec<u64>,
    now: u64,
}

impl Scripted {
    fn new(answers: Vec<(&'static str, u16, Value)>) -> Self {
        Scripted { answers: answers.into(), sent: Vec::new(), slept: Vec::new(), now: 1_790_000_000_000 }
    }
    fn routes(&self) -> Vec<&str> {
        self.sent.iter().map(|(route, _)| route.as_str()).collect()
    }
}

impl Relay for Scripted {
    async fn post(&mut self, route: &str, body: &Value) -> Result<(u16, Value), String> {
        self.sent.push((route.to_string(), body.clone()));
        let (expected, status, answer) = self.answers.pop_front().unwrap_or_else(|| panic!("nothing scripted for {route}"));
        assert_eq!(expected, route, "the command called {route} where the script expected {expected}");
        Ok((status, answer))
    }
    async fn sleep(&mut self, seconds: u64) {
        self.slept.push(seconds);
        self.now += seconds * 1000;
    }
    fn now_ms(&self) -> u64 {
        self.now
    }
}

const SECRET: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RUNNER: Runner<'static> = Runner { install: "install-1", name: "studio", key_line: "ssh-ed25519 AAAA runner", host: "studio.local" };

fn started() -> (&'static str, u16, Value) {
    ("start", 200, json!({ "secret": SECRET, "code": "WDJB-MJHT", "url": "https://app.farcooler.com/connect", "expiresAt": 0, "interval": 5 }))
}
fn waiting() -> (&'static str, u16, Value) {
    ("poll", 409, json!({ "error": "waiting" }))
}
fn confirmed() -> (&'static str, u16, Value) {
    ("poll", 200, json!({ "account": "acct-alice", "team": "team-alice", "email": "alice@example.com" }))
}
fn finished() -> (&'static str, u16, Value) {
    ("finish", 200, json!({ "runner": "r1", "team": "team-alice", "token": "t".repeat(64) }))
}

/// Run a connect against `relay`, answering every question with `answer`.
/// Returns the outcome, the questions asked, the actions signed and what was
/// printed.
async fn run(relay: &mut Scripted, yes: bool, claim: bool, answer: bool) -> (Result<Connected, String>, Vec<String>, Vec<String>, String) {
    let mut asked = Vec::new();
    let signed = std::cell::RefCell::new(Vec::new());
    let mut out = Vec::new();
    let result = connect_with(
        relay,
        &RUNNER,
        yes,
        claim,
        |q: &str| {
            asked.push(q.to_string());
            answer
        },
        |action, account, team, _| {
            signed.borrow_mut().push(format!("{action:?} {account} {team}"));
            Ok("PROOF".to_string())
        },
        &mut out,
    )
    .await;
    (result, asked, signed.into_inner(), String::from_utf8(out).unwrap())
}

#[tokio::test]
async fn shows_the_code_names_the_account_and_finishes_on_y() {
    let mut relay = Scripted::new(vec![started(), waiting(), confirmed(), finished()]);
    let (result, asked, signed, printed) = run(&mut relay, false, false, true).await;
    assert_eq!(result, Ok(Connected::Token { token: "t".repeat(64), account: "alice@example.com's account".into() }));
    assert_eq!(relay.routes(), ["start", "poll", "poll", "finish"]);
    assert_eq!(relay.sent[0].1, json!({ "install": "install-1", "name": "studio", "runnerKey": "ssh-ed25519 AAAA runner" }));
    // The code is shown on its own line; the page is the bare /connect.
    assert!(printed.contains("\n    WDJB-MJHT\n"), "{printed}");
    assert!(printed.contains("\n    https://app.farcooler.com/connect\n"), "{printed}");
    assert!(!printed.contains("connect?"), "{printed}");
    assert!(printed.contains("alice@example.com confirmed it."), "{printed}");
    assert_eq!(asked, ["Connect studio to that account? [y/N] "]);
    assert_eq!(signed, ["Register acct-alice team-alice"]);
    let finish = &relay.sent[3].1;
    assert_eq!(finish["secret"], SECRET);
    assert_eq!(finish["claim"], false);
    assert_eq!(finish["proof"], "PROOF");
    assert_eq!(finish["runnerKey"], "ssh-ed25519 AAAA runner");
    assert_eq!(finish["install"], "install-1");
    // The host name, for the account page (ov-1719).
    assert_eq!(finish["host"], "studio.local");
    // It waited the relay's interval before each ask.
    assert_eq!(relay.slept, [5, 5]);
}

#[tokio::test]
async fn an_account_with_no_email_is_named_by_id_in_whole_sentences() {
    let bare = ("poll", 200, json!({ "account": "acct-alice", "team": "team-alice" }));
    let mut relay = Scripted::new(vec![started(), bare, finished()]);
    let (result, _, _, printed) = run(&mut relay, true, false, false).await;
    assert!(printed.contains("\nThe account acct-alice confirmed it."), "{printed}");
    let Ok(Connected::Token { account, .. }) = result else { panic!("{result:?}") };
    assert!(connected_words("studio", &account).starts_with("Connected. studio is in the account acct-alice now"), "{account}");
}

#[tokio::test]
async fn anything_but_y_sends_no_finish() {
    let mut relay = Scripted::new(vec![started(), confirmed()]);
    let (result, asked, signed, _) = run(&mut relay, false, false, false).await;
    let refused = result.unwrap_err();
    assert!(refused.starts_with("Nothing was connected."), "{refused}");
    assert!(refused.contains("alice@example.com"), "{refused}");
    assert_eq!(asked.len(), 1);
    assert!(signed.is_empty());
    assert_eq!(relay.routes(), ["start", "poll"]);
}

#[tokio::test]
async fn yes_skips_the_question() {
    let mut relay = Scripted::new(vec![started(), confirmed(), finished()]);
    let (result, asked, _, printed) = run(&mut relay, true, false, false).await;
    assert!(matches!(result, Ok(Connected::Token { .. })));
    assert!(asked.is_empty());
    // It still says whose account it went to.
    assert!(printed.contains("alice@example.com confirmed it."), "{printed}");
}

#[tokio::test]
async fn claim_signs_a_claim_and_asks_to_move_it() {
    let mut relay = Scripted::new(vec![started(), confirmed(), finished()]);
    let (result, asked, signed, _) = run(&mut relay, false, true, true).await;
    assert!(result.is_ok());
    assert_eq!(asked, ["Move studio to that account? Whoever has it now loses it. [y/N] "]);
    assert_eq!(signed, ["Claim acct-alice team-alice"]);
    assert_eq!(relay.sent[2].1["claim"], true);
}

#[tokio::test]
async fn slows_down_when_told_and_gives_up_when_the_code_expires() {
    let slow = ("poll", 429, json!({ "error": "slow_down" }));
    let gone = ("poll", 404, json!({ "error": "not found" }));
    let mut relay = Scripted::new(vec![started(), waiting(), slow, waiting(), gone]);
    let (result, _, signed, _) = run(&mut relay, false, false, true).await;
    let expired = result.unwrap_err();
    assert!(expired.starts_with("The code expired. Run `"), "{expired}");
    assert!(expired.ends_with(" runner connect` again."), "{expired}");
    assert_eq!(relay.slept, [5, 5, 10, 10]);
    assert!(signed.is_empty());
    assert!(!relay.routes().contains(&"finish"));
}

#[tokio::test]
async fn gives_up_on_its_own_clock_when_the_relay_never_answers() {
    let mut answers = vec![started()];
    answers.extend(std::iter::repeat_with(waiting).take(200));
    let mut relay = Scripted::new(answers);
    let (result, ..) = run(&mut relay, false, false, true).await;
    assert!(result.unwrap_err().starts_with("The code expired."));
    // About eleven minutes of five-second waits, and no more.
    assert!(relay.slept.len() <= 133, "{}", relay.slept.len());
}

#[tokio::test]
async fn a_runner_another_account_has_points_at_claim() {
    let registered = ("finish", 409, json!({ "error": "registered" }));
    let mut relay = Scripted::new(vec![started(), confirmed(), registered]);
    let (result, ..) = run(&mut relay, false, false, true).await;
    let refused = result.unwrap_err();
    assert!(refused.contains("Another account has studio"), "{refused}");
    assert!(refused.contains("runner connect --claim"), "{refused}");

    let in_team = ("finish", 409, json!({ "error": "in_team" }));
    let mut relay = Scripted::new(vec![started(), confirmed(), in_team]);
    assert_eq!(run(&mut relay, false, false, true).await.0, Ok(Connected::AlreadyListed));
}

#[tokio::test]
async fn a_y_after_the_code_expired_is_told_so() {
    let gone = ("finish", 404, json!({ "error": "not found" }));
    let mut relay = Scripted::new(vec![started(), confirmed(), gone]);
    assert!(run(&mut relay, false, false, true).await.0.unwrap_err().starts_with("The code expired."));
}

#[tokio::test]
async fn refuses_a_code_of_the_wrong_shape_from_the_relay() {
    let odd = ("start", 200, json!({ "secret": SECRET, "code": "AEIO-1234", "interval": 5 }));
    let mut relay = Scripted::new(vec![odd]);
    assert!(run(&mut relay, false, false, true).await.0.unwrap_err().starts_with("The relay couldn't start a connect"));
}

#[test]
fn the_code_is_eight_letters_from_the_alphabet() {
    assert_eq!(shown_code("WDJB-MJHT").as_deref(), Some("WDJB-MJHT"));
    for bad in ["WDJBMJHT", "WDJB-MJH", "WDJB-MJHA", "wdjb-mjht", "WDJB-MJH1", "WDJB--MJHT", ""] {
        assert_eq!(shown_code(bad), None, "{bad}");
    }
}

#[test]
fn the_page_never_carries_the_code() {
    assert_eq!(connect_page(Some("https://app.canary.farcooler.com/connect")), "https://app.canary.farcooler.com/connect");
    // A link with a query, a fragment or no TLS is not used: this build's own page is.
    let own = format!("https://{}/connect", farcooler_fence::app_host());
    for odd in ["https://app.farcooler.com/connect?code=WDJB-MJHT", "https://app.farcooler.com/connect#WDJB", "http://app.farcooler.com/connect", "nope"] {
        assert_eq!(connect_page(Some(odd)), own, "{odd}");
    }
    assert_eq!(connect_page(None), own);
}

#[test]
fn the_relay_must_be_https() {
    assert!(join_relay::relay_origin("http://relay.farcooler.com").is_err());
    assert!(join_relay::relay_origin("https://relay.farcooler.com").is_ok());
}

#[test]
fn says_how_to_add_a_browser_and_why() {
    let words = connected_words("studio", "alice@example.com's account");
    assert!(words.starts_with("Connected. studio is in alice@example.com's account now"), "{words}");
    assert!(words.contains("choose studio. It shows one command to run here"), "{words}");
    assert!(words.contains("You added studio once"), "{words}");
    assert!(words.contains("Connecting lets no browser in"), "{words}");
}

#[test]
fn a_runner_already_in_the_account_stops_with_the_way_to_open_it_elsewhere() {
    let words = already_words(&json!({ "account": "u1", "email": "alice@example.com", "runner": "carson" })).unwrap();
    let (cli, host) = (crate::runner_install::cli_name(), farcooler_fence::app_host());
    assert_eq!(
        words,
        format!(
            "carson is already in alice@example.com's account, so there's nothing to connect.\n\n\
             To open it in another browser, go to https://{host} in that browser\nand choose carson. It shows one command to run here.\n\n\
             To connect it again anyway, run {cli} runner connect --again."
        )
    );
    let unnamed = already_words(&json!({ "account": "u1", "email": null, "runner": "carson" })).unwrap();
    assert!(unnamed.starts_with("carson is already in the account u1,"), "{unnamed}");
    // Paired, but the account lists no runner: connect goes on.
    assert_eq!(already_words(&json!({ "account": "u1", "email": "a@b.c", "runner": null })), None);
}

/// The install id the account page lists beside a runner is the relay's
/// `shortInstall`, cut from the same hash (ov-1719).
#[test]
fn the_short_install_id_is_the_relays() {
    assert_eq!(short_install("install-1"), "05a8fbf3");
    assert_eq!(machine_words("studio.local", "install-1"), "On Account, this runner shows On studio.local · Install 05a8fbf3.");
    assert_eq!(machine_words("", "install-1"), "On Account, this runner shows Install 05a8fbf3.");
}

// ov-1907: the question a paired runner asks before it makes a code, over real
// HTTP on loopback: with its own token, and only of the relay it paired with.
#[tokio::test]
async fn a_paired_runner_asks_its_own_relay_whether_it_is_listed() {
    use std::io::{Read, Write as _};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let asked = std::thread::spawn(move || {
        let mut requests = Vec::new();
        for (status, body) in [("200 OK", r#"{"account":"a","email":"a@example.com","runner":"studio"}"#), ("404 Not Found", "{}")] {
            let (mut stream, _) = listener.accept().unwrap();
            let mut read = Vec::new();
            let mut chunk = [0; 4096];
            // The head and then the body, which ends the JSON with a brace.
            while !(read.ends_with(b"}") && read.windows(4).any(|w| w == b"\r\n\r\n")) {
                let n = stream.read(&mut chunk).unwrap();
                assert!(n > 0, "the request ended early");
                read.extend_from_slice(&chunk[..n]);
            }
            requests.push(String::from_utf8(read).unwrap());
            write!(stream, "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).unwrap();
        }
        requests
    });
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(already_connected(&origin, dir.path(), "ssh-ed25519 K").await, None, "an unpaired runner asks nobody");
    farcooler_daemon::push::Pairing { relay: origin.clone(), token: "t0ken".into() }.save_in(dir.path()).unwrap();
    assert_eq!(already_connected("https://relay.example.com", dir.path(), "ssh-ed25519 K").await, None, "another relay isn't asked");
    let words = already_connected(&origin, dir.path(), "ssh-ed25519 K").await.unwrap();
    assert!(words.starts_with("studio is already in a@example.com's account"), "{words}");
    assert_eq!(already_connected(&origin, dir.path(), "ssh-ed25519 K").await, None, "a refused token goes on to connect");
    let requests = asked.join().unwrap();
    assert!(requests[0].starts_with("POST /v1/runner/account "), "{}", requests[0]);
    assert!(requests[0].to_lowercase().contains("authorization: bearer t0ken"), "{}", requests[0]);
    assert!(requests[0].contains(r#"{"runnerKey":"ssh-ed25519 K"}"#), "{}", requests[0]);
}

#[test]
fn again_and_claim_connect_without_asking_whether_it_is_listed() {
    assert!(asks_first(false, false));
    for (again, claim) in [(true, false), (false, true), (true, true)] {
        assert!(!asks_first(again, claim), "again {again}, claim {claim}");
    }
}
