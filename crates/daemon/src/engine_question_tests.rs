use super::{read, press, Keys, Refused, DOWN, UP, LONGEST_ANSWER, TYPED};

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

/// The keys reach the pane as a person's would: arrows, the words, then Enter.
#[tokio::test]
async fn pressing_an_answer_types_into_the_pane() {
    use uuid::Uuid;
    assert!(farcooler_core::programs::find("tmux").is_some(), "these tests need tmux");
    let dir = farcooler_core::scratch::dir("engine-question");
    let out = dir.join("got");
    let tmux = farcooler_tmux::TmuxServer::in_dir(&format!("test-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    struct Reap(String);
    impl Drop for Reap { fn drop(&mut self) { farcooler_tmux::reap_server(&self.0); } }
    let _reap = Reap(tmux.socket().to_owned());
    // Raw mode, so the arrows and Enter arrive as bytes rather than being edited by the line discipline.
    let script = format!("stty raw -echo; head -c 12 > '{}'; sleep 600", out.display());
    let window = tmux.create_terminal_window(Uuid::now_v7(), Uuid::now_v7(), "t", "/", &format!("sh -c \"{script}\""))
        .await.expect("a window");
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let keys = Keys { moves: vec![DOWN, DOWN], words: Some("hello".into()), label: String::new() };
    let runner = crate::tmux_runner::TmuxRunner::unheld(tmux.clone());
    let pane = crate::pane_runner::Pane { id: window.pane_id.clone(), window: window.window_id.clone(), terminal: Uuid::nil(), hold: None };
    press(&runner, &pane, &keys).await.unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let got = loop {
        let got = std::fs::read(&out).unwrap_or_default();
        if got.len() >= 12 || std::time::Instant::now() > deadline { break got; }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    };
    assert_eq!(got, b"\x1b[B\x1b[Bhello\r");
    let _ = std::fs::remove_dir_all(dir);
}

/// `answer` reads the question off the pane's screen, presses its keys there, and names the option it chose; a screen
/// with no question box is refused and nothing is typed.
#[tokio::test]
async fn an_answer_is_read_off_the_pane_and_pressed_into_it() {
    use uuid::Uuid;
    let dir = farcooler_core::scratch::dir("engine-answer");
    let (question, out) = (dir.join("question"), dir.join("got"));
    std::fs::write(&question, TALL).unwrap();
    let tmux = farcooler_tmux::TmuxServer::in_dir(&format!("test-{}", Uuid::now_v7().simple()), Uuid::now_v7(), &dir);
    struct Reap(String);
    impl Drop for Reap { fn drop(&mut self) { farcooler_tmux::reap_server(&self.0); } }
    let _reap = Reap(tmux.socket().to_owned());
    let script = format!("sleep 0.3; cat '{}'; stty raw -echo; head -c 7 > '{}'; sleep 600", question.display(), out.display());
    let window = tmux.create_terminal_window(Uuid::now_v7(), Uuid::now_v7(), "t", "/", &format!("sh -c \"{script}\""))
        .await.expect("a window");
    tmux.resize_window(&window.window_id, 100, 40).await.unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !tmux.capture_screen(&window.pane_id).await.unwrap_or_default().contains("Enter to select") {
        assert!(std::time::Instant::now() < deadline, "the question never showed");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(super::answer(&tmux, &window.pane_id, "3").await.unwrap(), "Leave it for now");
    let got = loop {
        let got = std::fs::read(&out).unwrap_or_default();
        if got.len() >= 7 || std::time::Instant::now() > deadline { break got; }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    };
    assert_eq!(got, b"\x1b[B\x1b[B\r");

    let idle = tmux.create_terminal_window(Uuid::now_v7(), Uuid::now_v7(), "idle", "/", "sh -c 'echo nothing asked; sleep 600'")
        .await.expect("a window");
    while !tmux.capture_screen(&idle.pane_id).await.unwrap_or_default().contains("nothing asked") {
        assert!(std::time::Instant::now() < deadline, "the idle pane never drew");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(super::answer(&tmux, &idle.pane_id, "1").await.is_err(), "a screen with no question is refused");
    let _ = std::fs::remove_dir_all(dir);
}

/// A key is whole bytes of hex; anything else is refused rather than read past its end.
#[test]
fn a_key_that_is_not_whole_hex_bytes_is_refused() {
    assert_eq!(super::bytes("1b5b42").unwrap(), b"\x1b[B");
    assert!(super::bytes("1b5").is_err(), "an odd length");
    assert!(super::bytes("zz").is_err(), "not hex");
    assert!(super::bytes("").unwrap().is_empty());
}
