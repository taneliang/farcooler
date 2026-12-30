//! ov-2235 on the real `claude`: a paste the runner left in its box, a
//! person's draft, and both. Run as `compose_live_tests` says.

use farcooler_core::composer::{Composer, read};

use super::super::over::Over;
use super::*;

const APPROVAL: &str = "The owner approved ov-2009. Go ahead and land it on main.";

async fn screen(b: &Board, pane: &Terminal) -> String {
    b.svc.screen(pane.id).await.unwrap().0
}

/// The runner's own paste, its Enter never pressed and its send long over,
/// as a crash or a read-back that failed leaves it.
async fn leave(b: &Board, pane: &Terminal, text: &str) {
    let proven = b.watcher.proven_tui(pane).await.expect("an empty box");
    let kept = b.watcher.keep_paste(pane, &proven, crate::watch::now_millis(), 0, &[text.to_string()], None);
    assert!(kept.is_some());
    let runtime = Runtime { marks: None, ..b.svc.runtime() };
    runtime.paste_text(pane.id, "claude", text).await.unwrap();
    holds(b, pane).await;
}

/// Keys typed straight into the terminal, as a person's.
async fn types(b: &Board, pane: &Terminal, text: &str) {
    let runtime = Runtime { marks: None, ..b.svc.runtime() };
    let hex: Vec<String> = text.bytes().map(|b| format!("{b:02x}")).collect();
    runtime.send_bytes_hex(pane.id, &hex.concat()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(700)).await;
    holds(b, pane).await;
}

async fn holds(b: &Board, pane: &Terminal) {
    for _ in 0..100 {
        if matches!(read("claude", &screen(b, pane).await), Composer::Holds(_)) {
            tokio::time::sleep(Duration::from_millis(300)).await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the box never held anything: {}", screen(b, pane).await);
}

async fn read_box(b: &Board, pane: &Terminal) -> Composer {
    read("claude", &screen(b, pane).await)
}

async fn over(b: &Board, pane: &Terminal, text: &str, over: Over) -> Result<Turn> {
    b.watcher.compose_marked_into(pane.id, text, &[], &[], Some(&[]), Some(&over)).await
}

/// Every text the model was sent as a person's turn.
fn told(asked: &Mutex<Vec<serde_json::Value>>, marker: &str) -> bool {
    received(asked, marker).is_some()
}

async fn reaches(asked: &Mutex<Vec<serde_json::Value>>, marker: &str) {
    for _ in 0..200 {
        if told(asked, marker) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{marker} never reached the model");
}

/// A leftover paste, one line, long and wrapped, and collapsed: each is out
/// of the way of the next message, never sent, and gone on a tick with no
/// message, on a runner that has just restarted.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "starts the real claude against a stand-in model; run with FARCOOLER_LIVE_AGENTS=1 and --ignored"]
async fn compose_live_a_leftover_paste_never_blocks_a_message() {
    if !live::enabled("compose_live_a_leftover_paste_never_blocks_a_message") {
        return;
    }
    let b = board().await;
    let (port, asked) = model().await;
    let pane = b.agent("Agent 2", "claude").await;
    start(&b, &pane, port).await;
    let wrapped = format!("APPROVED {}", "and this goes on for a good many words more ".repeat(16));
    let collapsed = "APPROVED one\ntwo\nthree\nfour\nfive".to_string();
    for (n, left) in [APPROVAL.to_string(), wrapped.trim_end().to_string(), collapsed].iter().enumerate() {
        leave(&b, &pane, left).await;
        b.watcher.forget_boxes_for_tests();
        let marker = format!("MINE{n}");
        let got = sent(&b, &pane, &asked, &marker, &format!("{marker} what is next?"), &[]).await;
        assert_eq!(got, format!("{marker} what is next?"));

        leave(&b, &pane, left).await;
        b.watcher.forget_boxes_for_tests();
        b.watcher.pump_leftovers().await;
        assert_eq!(read("claude", &screen(&b, &pane).await), Composer::Empty, "{}", screen(&b, &pane).await);
        assert!(b.svc.store.box_pastes().unwrap().is_empty());
    }
    assert!(!told(&asked, "approved") && !told(&asked, "APPROVED"), "a leftover was sent");
}

/// A person's draft: refused and untouched, then sent at their word, or put
/// aside, kept in the store.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "starts the real claude against a stand-in model; run with FARCOOLER_LIVE_AGENTS=1 and --ignored"]
async fn compose_live_a_persons_draft_is_sent_or_put_aside() {
    if !live::enabled("compose_live_a_persons_draft_is_sent_or_put_aside") {
        return;
    }
    let b = board().await;
    let (port, asked) = model().await;
    let pane = b.agent("Agent 2", "claude").await;
    start(&b, &pane, port).await;

    types(&b, &pane, "DRAFT one of mine").await;
    let refused = b.watcher.compose_into(pane.id, "NEW one", &[]).await;
    assert_eq!(super::super::tell_tests::refused_with(refused), "draft");
    b.watcher.pump_leftovers().await;
    assert_eq!(b.watcher.their_draft(pane.id).await.unwrap(), "DRAFT one of mine");
    let stale = over(&b, &pane, "NEW one", Over::Words("DRAFT one".into())).await;
    assert_eq!(super::super::tell_tests::refused_with(stale), "changed");
    assert_eq!(b.watcher.their_draft(pane.id).await.unwrap(), "DRAFT one of mine");
    over(&b, &pane, "DRAFT one of mine", Over::Words("DRAFT one of mine".into())).await.expect("sent");
    reaches(&asked, "DRAFT one of mine").await;
    assert!(b.svc.store.words_put_aside(0).unwrap().is_empty(), "sent, so not kept aside");
    idle(&b, &pane).await;

    types(&b, &pane, "DRAFT two").await;
    over(&b, &pane, "NEW two", Over::Words("DRAFT two".into())).await.expect("sent");
    reaches(&asked, "NEW two").await;
    idle(&b, &pane).await;
    assert!(!told(&asked, "DRAFT two"));
    let aside: Vec<_> = b.svc.store.words_put_aside(0).unwrap().into_iter().map(|a| a.text).collect();
    assert_eq!(aside, ["DRAFT two"]);

    // One the screen doesn't show: claude keeps it, and brings it back.
    let runtime = Runtime { marks: None, ..b.svc.runtime() };
    runtime.paste_text(pane.id, "claude", "HIDDEN\ntwo\nthree\nfour\nfive").await.unwrap();
    holds(&b, &pane).await;
    assert_eq!(super::super::tell_tests::refused_with(b.watcher.their_draft(pane.id).await.map(|_| Turn::Between)), "pasted");
    over(&b, &pane, "NEW three", Over::Stash).await.expect("sent");
    reaches(&asked, "NEW three").await;
    holds(&b, &pane).await;
    assert!(screen(&b, &pane).await.contains("[Pasted text #"), "{}", screen(&b, &pane).await);
    assert!(!told(&asked, "HIDDEN"));

    // A stash is never put over another.
    runtime.send_bytes_hex(pane.id, "13").await.unwrap();
    tokio::time::sleep(Duration::from_secs(6)).await;
    types(&b, &pane, "DRAFT four").await;
    let twice = over(&b, &pane, "NEW four", Over::Stash).await;
    assert_eq!(super::super::tell_tests::refused_with(twice), "stashed", "{}", screen(&b, &pane).await);
}

/// A leftover with a person's words after it: left alone until they choose,
/// and then only their words are sent or kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "starts the real claude against a stand-in model; run with FARCOOLER_LIVE_AGENTS=1 and --ignored"]
async fn compose_live_a_leftover_and_a_draft_are_told_apart() {
    if !live::enabled("compose_live_a_leftover_and_a_draft_are_told_apart") {
        return;
    }
    let b = board().await;
    let (port, asked) = model().await;
    let pane = b.agent("Agent 2", "claude").await;
    start(&b, &pane, port).await;
    for (n, left) in [APPROVAL, "APPROVED one\ntwo\nthree\nfour\nfive"].into_iter().enumerate() {
        leave(&b, &pane, left).await;
        types(&b, &pane, " WORDS of mine").await;
        let before = screen(&b, &pane).await;
        let refused = b.watcher.compose_into(pane.id, "NEW", &[]).await;
        assert_eq!(super::super::tell_tests::refused_with(refused), "draft");
        b.watcher.pump_leftovers().await;
        assert_eq!(read("claude", &screen(&b, &pane).await), read("claude", &before), "left as it was");
        assert_eq!(b.watcher.their_draft(pane.id).await.unwrap(), "WORDS of mine");
        let (text, marker) = if n == 0 { ("WORDS of mine", "WORDS of mine") } else { ("NEW instead", "NEW instead") };
        over(&b, &pane, text, Over::Words("WORDS of mine".into())).await.expect("sent");
        reaches(&asked, marker).await;
        assert_eq!(received(&asked, marker).as_deref(), Some(text));
        idle(&b, &pane).await;
    }
    // Put aside by claude, with the cursor moved back, and brought back.
    for left in [APPROVAL, "APPROVED one\ntwo\nthree\nfour\nfive"] {
        leave(&b, &pane, left).await;
        types(&b, &pane, " WORDS of mine").await;
        let runtime = Runtime { marks: None, ..b.svc.runtime() };
        runtime.send_bytes_hex(pane.id, "1b5b44").await.unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;
        let words = b.watcher.their_draft(pane.id).await.map(|_| Turn::Between);
        assert_eq!(super::super::tell_tests::refused_with(words), "cursor");
        over(&b, &pane, "NEW aside", Over::Stash).await.expect("sent");
        reaches(&asked, "NEW aside").await;
        holds(&b, &pane).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "forgotten");
        let _typing = b.watcher.typing(pane.id).await;
        assert_eq!(b.watcher.take_out(&pane).await, super::super::leftover::Out::Beside("WORDS of mine".into()), "{}", screen(&b, &pane).await);
        drop(_typing);
        // The person's own ctrl+s, and what a tick makes of it.
        runtime.send_bytes_hex(pane.id, "13").await.unwrap();
        for _ in 0..100 {
            if read_box(&b, &pane).await == Composer::Empty { break }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        println!("stashed:\n{}", screen(&b, &pane).await);
        assert!(super::super::leftover::stash_shown(&screen(&b, &pane).await), "{}", screen(&b, &pane).await);
        b.watcher.pump_leftovers_at(crate::watch::now_millis() + 61_000).await;
        assert_eq!(b.svc.store.box_pastes().unwrap().len(), 1, "forgotten in the stash");
        runtime.send_bytes_hex(pane.id, "13").await.unwrap();
        holds(&b, &pane).await;
        runtime.send_bytes_hex(pane.id, "05").await.unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(b.watcher.their_draft(pane.id).await.unwrap(), "WORDS of mine");
        over(&b, &pane, "NEW last", Over::Words("WORDS of mine".into())).await.expect("sent");
        idle(&b, &pane).await;
        assert!(b.svc.store.box_pastes().unwrap().is_empty());
    }
    assert!(!told(&asked, "approved") && !told(&asked, "APPROVED"), "a leftover was sent");
}

/// A person's long message, drawn as a placeholder, that a key typed in the
/// terminal kept from being sent: still known for the runner's paste, alone
/// or with words typed after it, out of the way of the next, and whole in
/// the store.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "starts the real claude against a stand-in model; run with FARCOOLER_LIVE_AGENTS=1 and --ignored"]
async fn compose_live_a_message_a_key_interrupted_is_taken_out_and_kept() {
    if !live::enabled("compose_live_a_message_a_key_interrupted_is_taken_out_and_kept") {
        return;
    }
    let b = board().await;
    let (port, asked) = model().await;
    let pane = b.agent("Agent 2", "claude").await;
    start(&b, &pane, port).await;
    let interrupted = async |text: &str| {
        let (root, id) = (b.svc.root_dir().to_path_buf(), pane.id);
        *b.watcher.before_enter.lock().unwrap() = Some(Box::new(move || crate::runtime::mark_input(&root, id)));
        let refused = b.watcher.compose_into(pane.id, text, &[]).await;
        assert_eq!(super::super::tell_tests::refused_with(refused), "paste_left");
        assert!(screen(&b, &pane).await.contains("[Pasted text #"), "{}", screen(&b, &pane).await);
    };
    let aside = || b.svc.store.words_put_aside(0).unwrap().into_iter().map(|a| a.text).collect::<Vec<_>>();

    let first = "MINE one\ntwo\nthree\nfour\nfive";
    interrupted(first).await;
    tokio::time::sleep(Duration::from_millis(3_200)).await;
    b.watcher.pump_leftovers().await;
    assert_eq!(read_box(&b, &pane).await, Composer::Empty, "{}", screen(&b, &pane).await);
    assert_eq!(aside(), [first]);

    let second = "MINE 1\n2\n3\n4\n5";
    // Past the 15 s a key holds a send for.
    tokio::time::sleep(Duration::from_secs(16)).await;
    interrupted(second).await;
    types(&b, &pane, " WORDS of mine").await;
    tokio::time::sleep(Duration::from_millis(3_200)).await;
    b.watcher.pump_leftovers().await;
    assert_eq!(b.watcher.their_draft(pane.id).await.unwrap(), "WORDS of mine");
    over(&b, &pane, "WORDS of mine", Over::Words("WORDS of mine".into())).await.expect("sent");
    reaches(&asked, "WORDS of mine").await;
    assert_eq!(aside(), [first, second]);
    assert!(!told(&asked, "MINE"), "sent after all");
}
