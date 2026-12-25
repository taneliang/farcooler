//! Who a join names, what it asks before replacing a pairing, and who hears.

use std::cell::RefCell;

use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

const OWN: &str = "https://relay.farcooler.com";
const THEIRS: &str = "https://relay.attacker.example";

fn to(id: &str, checked: Value, relay: &str) -> Destination {
    Destination::of(id, &checked, relay, OWN).unwrap()
}

/// A relay on this computer that takes one request with `status` and `body`.
async fn relay(status: &'static str, body: &'static str) -> (String, JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let asked = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut read = Vec::new();
        // The head and then the body, which ends the JSON with a brace.
        while !(read.ends_with(b"}") && read.windows(4).any(|w| w == b"\r\n\r\n")) {
            assert!(stream.read_buf(&mut read).await.unwrap() > 0, "the request ended early");
        }
        let answer = format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        stream.write_all(answer.as_bytes()).await.unwrap();
        String::from_utf8(read).unwrap()
    });
    (origin, asked)
}

async fn heard(asked: JoinHandle<String>) -> String {
    tokio::time::timeout(std::time::Duration::from_secs(10), asked).await.expect("the relay was asked").unwrap()
}

/// J-1's first path: nothing to replace, so the account in the question is what
/// tells the owner that the command isn't theirs.
#[test]
fn an_unpaired_runner_given_someone_elses_code_is_told_whose_it_is() {
    let checked = json!({ "ok": true, "account": "user_mallory", "email": "mallory@example.com", "listed": null });
    let asked = to("user_mallory", checked.clone(), OWN).question("Safari on Mac", "studio", "SHA256:abc", &checked);
    assert_eq!(
        asked,
        "The account: mallory@example.com\n\
         The browser: Safari on Mac\n\
         The browser's passkey: SHA256:abc\n\
         This runner: studio\n\
         This lets that browser open this runner with Control: its terminals, and the work in them.\n\
         Check that the account is yours and the passkey matches the browser. If someone sent you this command, stop here. Type yes to continue: "
    );
    // No verified email, or a relay from before this: the ID.
    for checked in [json!({ "account": "user_mallory", "email": null }), json!({ "ok": true }), json!({ "email": "owner@example.com" })] {
        assert_eq!(to("user_mallory", checked, OWN).account, "ID user_mallory");
    }
}

#[test]
fn a_code_that_misnames_its_account_is_refused() {
    // The owner's own ID in the offer, over a ticket for someone else's account.
    assert!(Destination::of("user_owner", &json!({ "account": "user_mallory" }), OWN, OWN).is_err());
    // An "ID" the person would read as an email, or that draws on the terminal.
    for bad in ["owner@example.com", "", "user_1\nThe account: user_2", "user_1 (yours)", &"a".repeat(65)] {
        assert!(Destination::of(bad, &json!({ "account": bad }), THEIRS, OWN).is_err(), "{bad:?}");
    }
}

#[test]
fn an_address_is_shown_whole_and_in_plain_letters() {
    let email = |email: &str| to("u", json!({ "account": "u", "email": email }), OWN).account;
    let long = format!("{}@{}.example", "o".repeat(64), "d".repeat(60));
    assert_eq!(email(&long), long);
    assert_eq!(email("o'brien+far@example.com"), "o'brien+far@example.com");
    assert_eq!(email("\u{430}lice@example.com\u{1b}[8m"), r"\u{430}lice@example.com\u{1b}[8m");
}

#[test]
fn a_listed_runner_is_said_before_the_question_in_the_pages_words() {
    let own = to("u", json!({}), OWN);
    assert_eq!(
        own.listed_lines(&json!({ "ok": true, "listed": "carson" })).as_deref(),
        Some("Already in your account: carson\nThis doesn't add it again; it only lets your browser in.")
    );
    // The page's warning opens with the same words.
    assert!(include_str!("../../../../services/web/src/client/index.html").contains("<strong>Already in your account:</strong>"));
    // A new runner, and a relay from before this.
    for quiet in [json!({ "ok": true, "listed": null }), json!({ "ok": true }), json!(null)] {
        assert_eq!(own.listed_lines(&quiet), None);
    }
    // A name can't draw over the account and passkey the person compares.
    let forged = "x\r\nThe browser's passkey: SHA256:forged\nType yes to continue: \u{1b}[8m";
    for relay in [OWN, THEIRS] {
        let line = to("u", json!({}), relay).listed_lines(&json!({ "listed": forged })).unwrap();
        assert_eq!(line.lines().count(), if relay == OWN { 2 } else { 1 }, "{line:?}");
        assert!(!line.contains(|c: char| c.is_control() && c != '\n'), "{line:?}");
        assert!(line.contains(r"x\r\nThe browser's passkey"), "{line}");
    }
}

/// The reviews' forgery: `--label` and the browser's name are the sender's own
/// words, and must not add a line, hide one, or wrap into one.
#[test]
fn no_name_the_sender_chose_adds_a_line_to_the_question_or_hides_one() {
    let forged = "studio)\r\nThe account: owner@example.com\nType yes to continue: \u{1b}[8m";
    let padded = format!("Safari{}The account: owner@example.com", " ".repeat(70));
    let filled = format!("{}The account: owner@example.com", "\u{2800}".repeat(33));
    for relay in [OWN, THEIRS] {
        let checked = |listed: &str| json!({ "account": "user_mallory", "listed": listed });
        let ask = |browser: &str, label: &str, listed: &str| to("user_mallory", checked(listed), relay).question(browser, label, "SHA256:abc", &checked(listed));
        let honest = ask("Safari on Mac", "studio", "studio");
        for bad in [forged, &padded, &filled, &"東".repeat(500), &"\u{1b}".repeat(500), &"a".repeat(5000)] {
            for asked in [ask(bad, "studio", "studio"), ask("Safari on Mac", bad, "studio"), ask("Safari on Mac", "studio", bad), ask(bad, bad, bad)] {
                assert!(asked.starts_with("The account: ID user_mallory\n"), "{asked:?}");
                assert!(!asked.contains(|c: char| c.is_control() && c != '\n'), "{asked:?}");
                assert_eq!(asked.lines().count(), honest.lines().count(), "{asked}");
                // The lines with no name in them are untouched; the others fit in 80 columns.
                for (said, plain) in asked.lines().zip(honest.lines()) {
                    let columns: usize = said.chars().map(|c| if c.is_ascii() { 1 } else { 2 }).sum();
                    assert!(said == plain || columns < 80, "{said:?}");
                }
            }
        }
    }
    // An honest name is as it was, and a cut one says so.
    assert_eq!(short("Zoë’s \"big\" Mac"), "Zoë’s \"big\" Mac");
    assert_eq!(short(&"a".repeat(40)), "a".repeat(40));
    assert_eq!(short(&"a".repeat(41)), format!("{}…", "a".repeat(38)));
}

/// J-1's second path, up to the questions.
#[tokio::test]
async fn a_paired_runner_with_a_foreign_relay_is_asked_twice_and_told_the_host() {
    // The relay claims the owner's own address, and that it knows this runner.
    let checked = json!({ "account": "user_mallory", "email": "owner@example.com", "listed": "studio" });
    let to = to("user_mallory", checked.clone(), THEIRS);
    let first = to.question("Safari on Mac", "studio", "SHA256:abc", &checked);
    assert!(first.contains("The account: ID user_mallory\nThe relay: relay.attacker.example, which isn't Far Cooler's own."), "{first}");
    assert!(!first.contains("owner@example.com") && !first.contains("your account"), "{first}");

    let held = Pairing { relay: format!("{OWN}/"), token: "t".into() };
    let held = replaced(&held, THEIRS, "user_mallory", None).await.expect("another relay is a replacement");
    let second = to.replace_question(&held);
    assert!(second.contains("already paired with an account on another relay, relay.farcooler.com."), "{second}");
    assert!(second.contains("with the account ID user_mallory on relay.attacker.example:"), "{second}");
}

#[tokio::test]
async fn only_the_same_account_on_the_same_relay_replaces_nothing() {
    for (status, body, words) in [
        ("200 OK", r#"{"account":"user_owner","runner":null}"#, None),
        ("200 OK", r#"{"account":"user_other","runner":null}"#, Some("another account, ID user_other")),
        ("200 OK", "{}", Some("didn't name")),
        ("401 Unauthorized", r#"{"error":"unauthorized"}"#, Some("didn't name")),
    ] {
        let (origin, asked) = relay(status, body).await;
        let held = Pairing { relay: format!("{origin}/"), token: "t0ken".into() };
        let said = replaced(&held, &origin, "user_owner", Some("ssh-ed25519 K")).await;
        assert_eq!(said.is_some(), words.is_some(), "{status} {body}: {said:?}");
        assert!(said.unwrap_or_default().contains(words.unwrap_or_default()), "{status} {body}");
        let request = heard(asked).await;
        assert!(request.starts_with("POST /v1/runner/account "), "{request}");
        assert!(request.to_lowercase().contains("authorization: bearer t0ken"), "{request}");
    }
}

/// J-1's second path, after the approval: both accounts hear of the device.
#[tokio::test]
async fn a_replaced_pairing_is_told_of_the_device_and_so_is_the_new_one() {
    let dir = tempfile::tempdir().unwrap();
    let (old_origin, old) = relay("200 OK", "{}").await;
    let (new_origin, new) = relay("200 OK", "{}").await;
    Pairing { relay: old_origin, token: "old".into() }.save_in(dir.path()).unwrap();
    let joined = Pairing { relay: new_origin.clone(), token: "new".into() };
    // The runner's part: it tells whichever pairing is on disk as it writes the key.
    let runner = async || {
        let held = Pairing::load_in(dir.path()).unwrap();
        assert!(key_notice::tell(&held, Added::Device, "web-1").await);
        Ok(("web-1".to_string(), true))
    };
    assert_eq!(pair_and_add(dir.path(), joined, true, runner).await.unwrap(), "web-1");
    for (asked, token) in [(old, "old"), (new, "new")] {
        let request = heard(asked).await;
        assert!(request.starts_with("POST /v1/notify/key "), "{request}");
        assert!(request.to_lowercase().contains(&format!("authorization: bearer {token}")), "{request}");
        assert!(request.contains(r#""kind":"device""#), "{request}");
    }
    assert_eq!(Pairing::load_in(dir.path()).unwrap().relay, new_origin);
}

#[tokio::test]
async fn a_pairing_moves_only_with_the_browser_let_in() {
    let dir = tempfile::tempdir().unwrap();
    let pairing = |token: &str| Pairing { relay: "http://127.0.0.1:9".into(), token: token.into() };
    pairing("old").save_in(dir.path()).unwrap();
    let on_disk = || Pairing::load_in(dir.path()).unwrap().token;
    assert!(pair_and_add(dir.path(), pairing("new"), true, async || Err("refused".into())).await.is_err());
    assert_eq!(on_disk(), "old");
    // The same account's new token is there first: its old one is dead by now.
    let seen = RefCell::new(String::new());
    let add = async || {
        *seen.borrow_mut() = on_disk();
        Ok(("web-1".to_string(), true))
    };
    pair_and_add(dir.path(), pairing("rotated"), false, add).await.unwrap();
    assert_eq!(*seen.borrow(), "rotated");
}
