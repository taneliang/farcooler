use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use uuid::Uuid;

use super::{read, press, Keys, Refused, DOWN, UP, LONGEST_ANSWER, TYPED};
use crate::pane_runner::{fake::{Event, FakeRunner}, Open, Pane, PaneRunner};

const ASKING: &str = include_str!("../../core/captures/claude-asking.txt");
const TRUST: &str = include_str!("../../core/captures/claude-trust-gate.txt");
const PERMISSION: &str = include_str!("../../core/captures/claude-blocked.txt");
const PERMISSION_HOOK: &str = include_str!("../../core/captures/claude-permission-hook-waiting.txt");
const IDLE: &str = include_str!("../../core/captures/claude-idle-fresh.txt");

/// A question like ov-1558's: options with long descriptions push its text more than twelve rows above the
/// footer, past where `Registry::blocked_question` looks, so the run only ever read "Stalled".
pub(crate) const TALL: &str = "\
⏺ I need a decision before I go on.

────────────────────────────────────────────────────────────────────────────────
 ☐ Migration

Which way should the store migration go? The old column is read by two
clients still.

❯ 1. Additive column
     Add a new column beside the old one and backfill it.
     Both clients keep working; the old column is dropped later.
  2. Rename in place
     Rename the column and update both clients in the same release.
     Faster, but an older client breaks until it updates.
  3. Leave it for now
     Ship without the migration and file a ticket.
     Nothing changes for the clients.
  4. Type something.
────────────────────────────────────────────────────────────────────────────────
  5. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
";

#[test]
fn the_captured_question_box_reads_as_its_question_and_options() {
    let q = read(ASKING).expect("a question");
    assert_eq!(q.text, "Should x.txt use tabs or spaces for indentation?");
    assert_eq!(q.header.as_deref(), Some("☐ Indentation"));
    let labels: Vec<_> = q.choices.iter().map(|c| (c.number, c.label.as_str())).collect();
    assert_eq!(labels, [(1, "Spaces"), (2, "Tabs"), (3, "Type something."), (4, "Chat about this")]);
    assert_eq!(q.cursor, 0);
}

#[test]
fn a_question_too_tall_for_the_footer_window_is_still_read_whole() {
    let registry = farcooler_core::activity::Registry::built_in();
    assert_eq!(registry.blocked_question("claude", TALL), None, "the old reading finds nothing here");
    let q = read(TALL).expect("a question");
    assert_eq!(q.text, "Which way should the store migration go? The old column is read by two clients still.");
    assert_eq!(q.choices.len(), 5);
    assert_eq!(q.choices[1].label, "Rename in place");
    let said = q.describe("ws", "ov-1558");
    assert!(said.contains("Which way should the store migration go?"), "{said}");
    assert!(said.contains("\n  2. Rename in place"), "{said}");
    assert!(said.contains("farcooler workflow answer ws ov-1558 <number>"), "{said}");
    assert!(said.contains("your own words"), "{said}");
}

#[test]
fn trust_permission_and_idle_screens_are_not_questions() {
    // Never answered for the owner: none of these is the question box.
    assert_eq!(read(TRUST), None);
    assert_eq!(read(PERMISSION), None);
    assert_eq!(read(PERMISSION_HOOK), None);
    assert_eq!(read(IDLE), None);
    let plan = TALL.replace("Which way should the store migration go?", "Would you like to proceed?");
    assert_eq!(read(&plan), None, "a plan's approval is the owner's, like a permission");
}

#[test]
fn a_footer_quoted_in_the_transcript_is_not_a_question() {
    let quoted = format!("{ASKING}\n⏺ That was the question box.\n\nmore text\n\n> \n? for shortcuts\n");
    assert_eq!(read(&quoted), None);
}

#[test]
fn a_number_moves_to_its_option_and_presses_enter() {
    let q = read(TALL).unwrap();
    assert_eq!(q.plan("1").unwrap(), Keys { moves: vec![], words: None, label: "Additive column".into() });
    assert_eq!(q.plan(" 3 ").unwrap().moves, vec![DOWN, DOWN]);
    let mut lower = q.clone();
    lower.cursor = 2;
    assert_eq!(lower.plan("1").unwrap().moves, vec![UP, UP]);
}

#[test]
fn words_go_to_the_type_something_option() {
    let q = read(TALL).unwrap();
    let keys = q.plan("Additive, but drop the old column in ov-1600").unwrap();
    assert_eq!(keys.moves, vec![DOWN; 3]);
    assert_eq!(keys.words.as_deref(), Some("Additive, but drop the old column in ov-1600"));
}

#[test]
fn answers_that_cannot_be_given_are_refused() {
    let q = read(TALL).unwrap();
    assert_eq!(q.plan(""), Err(Refused::Empty));
    assert_eq!(q.plan("9"), Err(Refused::NoSuchOption));
    assert_eq!(q.plan("4"), Err(Refused::WordsWanted));
    assert_eq!(q.plan("two\nlines"), Err(Refused::BadWords));
    assert_eq!(q.plan(&"x".repeat(LONGEST_ANSWER + 1)), Err(Refused::BadWords));
    let mut closed = q.clone();
    closed.choices.retain(|c| !c.label.starts_with(TYPED));
    assert_eq!(closed.plan("in my own words"), Err(Refused::OptionsOnly));
}

/// A pane on the fake that draws `screen`, then keeps every byte typed into it. Real tmux delivers the same keys and
/// words: `tmux_runner::contract` holds both runners to that.
async fn showing(screen: &'static str) -> (FakeRunner, Pane, Arc<Mutex<Vec<u8>>>) {
    let (runner, typed) = (FakeRunner::new(), Arc::new(Mutex::new(Vec::new())));
    let kept = typed.clone();
    runner.program("agent", move || {
        let kept = kept.clone();
        Box::new(move |event, os| match event {
            // It draws a moment after it starts, once the pane has the size the box was captured at.
            Event::Start => os.after(Duration::from_millis(50)),
            Event::Timer => { os.raw(); os.say(&screen.replace('\n', "\r\n")); os.read(); }
            Event::Input(bytes) => { kept.lock().unwrap().extend(bytes); os.read(); }
            _ => {}
        })
    });
    let open = Open { worktree: Uuid::now_v7(), terminal: Uuid::now_v7(), title: "t", dir: Path::new("/"), command: "agent", held: false };
    let pane = runner.open(open).await.expect("a pane");
    runner.resize(&pane, 100, 40).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    (runner, pane, typed)
}

/// The keys reach the pane as a person's would: arrows, the words, then Enter.
#[tokio::test(start_paused = true)]
async fn pressing_an_answer_types_into_the_pane() {
    let (runner, pane, typed) = showing("").await;
    let keys = Keys { moves: vec![DOWN, DOWN], words: Some("hello".into()), label: String::new() };
    press(&runner, &pane, &keys).await.unwrap();
    runner.screen(&pane).await.unwrap();
    assert_eq!(*typed.lock().unwrap(), b"\x1b[B\x1b[Bhello\r");
}

/// `answer` reads the question off the pane's screen, presses its keys there, and names the option it chose; a screen
/// with no question box is refused and nothing is typed.
#[tokio::test(start_paused = true)]
async fn an_answer_is_read_off_the_pane_and_pressed_into_it() {
    let (runner, pane, typed) = showing(TALL).await;
    assert_eq!(super::answer(&runner, &pane, "3").await.unwrap(), "Leave it for now");
    runner.screen(&pane).await.unwrap();
    assert_eq!(*typed.lock().unwrap(), b"\x1b[B\x1b[B\r");

    let (runner, pane, typed) = showing("nothing asked").await;
    assert!(runner.screen(&pane).await.unwrap().contains("nothing asked"));
    assert!(super::answer(&runner, &pane, "1").await.is_err(), "a screen with no question is refused");
    runner.screen(&pane).await.unwrap();
    assert!(typed.lock().unwrap().is_empty());
}

/// A key is whole bytes of hex; anything else is refused rather than read past its end.
#[test]
fn a_key_that_is_not_whole_hex_bytes_is_refused() {
    assert_eq!(super::bytes("1b5b42").unwrap(), b"\x1b[B");
    assert!(super::bytes("1b5").is_err(), "an odd length");
    assert!(super::bytes("zz").is_err(), "not hex");
    assert!(super::bytes("").unwrap().is_empty());
}
