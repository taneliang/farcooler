//! A long transcript's projector is kept past `LINGER` (ov-1500, revising
//! D8), so reopening its chat reads what the file gained, not the file.

use std::io::Write;
use std::path::Path;
use std::time::{Duration, Instant};

use uuid::Uuid;

use super::{KEEP_FROM_BYTES, KEPT_FOR, LINGER, SessionProjectors, age_view, canonical, global, kept, viewed, wanted};

const EDITS: &str = include_str!("../../core/src/session_log/projector/fixtures/edits.jsonl");

/// A transcript of about `mb` megabytes: the edits fixture over and over,
/// renamed per copy so its ids stay unique, each copy with a 64 KB tool
/// result of the size a long session's builds and reads leave behind.
/// Written a copy at a time, never held whole.
fn long_transcript(path: &Path, mb: u64) {
    let output = format!(
        r#"{{"type":"attachment","attachment":{{"type":"skill_listing","content":"{}"}},"timestamp":"2026-10-06T10:00:00.000Z"}}"#,
        "x".repeat(64 * 1024)
    );
    let mut file = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
    let mut written = 0u64;
    let mut n = 0;
    while written < mb * 1024 * 1024 {
        for line in EDITS.lines() {
            let line = line.replace("\"p1\"", &format!("\"p1-{n}\"")).replace("\"p2\"", &format!("\"p2-{n}\"")).replace("toolu_", &format!("toolu_{n}_"));
            writeln!(file, "{line}").unwrap();
            written += line.len() as u64 + 1;
        }
        writeln!(file, "{output}").unwrap();
        written += output.len() as u64 + 1;
        n += 1;
    }
    file.flush().unwrap();
}

/// `FARCOOLER_LONG_TRANSCRIPT_MB`, or 200, the size the ticket names.
fn size_mb() -> u64 {
    std::env::var("FARCOOLER_LONG_TRANSCRIPT_MB").ok().and_then(|v| v.parse().ok()).unwrap_or(200)
}

/// Before ov-1500 a chat reopened after `LINGER` rebuilt its projector from
/// the whole transcript; now a long one is kept, and the reopen reads only
/// the record appended meanwhile. Prints time and bytes read for both. Goes
/// red with `wanted` letting every pane go at `LINGER`.
#[test]
fn reopening_a_long_transcript_reads_only_what_it_gained() {
    let dir = farcooler_core::scratch::dir("projectors-long");
    let path = canonical(&dir.join("s.jsonl"));
    let mb = size_mb();
    long_transcript(&path, mb);
    let size = std::fs::metadata(&path).unwrap().len();
    assert!(size >= KEEP_FROM_BYTES, "{size} bytes is too short to be kept");

    // Before: what each reopen after the linger cost, a rebuild.
    let before = SessionProjectors::default();
    let terminal = Uuid::now_v7();
    let started = Instant::now();
    before.open(terminal, path.clone());
    let rebuild = started.elapsed();
    let rebuilt = before.folded(terminal).unwrap();
    before.forget(terminal);
    drop(before);
    assert!(rebuilt + 64 * 1024 >= size, "a rebuild reads the whole file: {rebuilt} of {size}");

    // After: viewed, then nobody asks for longer than the linger.
    let projectors = global();
    viewed(terminal);
    projectors.open(terminal, path.clone());
    let whole = projectors.folded(terminal).unwrap();
    let epoch = projectors.read_page(terminal, None, 1).unwrap().epoch;
    age_view(terminal, LINGER + Duration::from_secs(60));
    assert!(wanted(terminal), "a long transcript's projector is kept past the linger");

    let record = r#"{"type":"user","promptId":"p-late","promptSource":"typed","timestamp":"2026-10-06T12:00:00.000Z","message":{"content":"Back after a break"}}"#;
    let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
    writeln!(file, "{record}").unwrap();
    viewed(terminal);
    let started = Instant::now();
    projectors.open(terminal, path.clone());
    let reopen = started.elapsed();
    let read = projectors.folded(terminal).unwrap() - whole;
    let page = projectors.read_page(terminal, None, 1).unwrap();
    eprintln!(
        "{:.1} MB transcript: rebuild read {:.1} MB in {:.0} ms; kept, the reopen read {read} bytes in {:.2} ms",
        size as f64 / 1e6,
        rebuilt as f64 / 1e6,
        rebuild.as_secs_f64() * 1e3,
        reopen.as_secs_f64() * 1e3
    );
    assert_eq!(read, record.len() as u64, "the reopen read the appended record and nothing else");
    assert_eq!(page.epoch, epoch, "the same projection: a follower carries on rather than paging again");
    assert!(page.rows.last().is_some_and(|r| r.id == "turn:p-late"), "the record is a row: {:?}", page.rows.last().map(|r| &r.id));

    age_view(terminal, KEPT_FOR);
    assert!(!wanted(terminal), "let go once nobody has asked for KEPT_FOR");
    projectors.forget_terminal(terminal);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A short transcript is let go at `LINGER` as before: rebuilding it costs
/// less than keeping it.
#[test]
fn a_short_transcript_is_still_let_go_at_the_linger() {
    let dir = farcooler_core::scratch::dir("projectors-short");
    let path = canonical(&dir.join("s.jsonl"));
    std::fs::write(&path, EDITS).unwrap();
    let terminal = Uuid::now_v7();
    viewed(terminal);
    global().open(terminal, path);
    age_view(terminal, LINGER + Duration::from_secs(1));
    assert!(!wanted(terminal));
    global().forget_terminal(terminal);
    let _ = std::fs::remove_dir_all(&dir);
}

/// At most `KEPT_MOST` are kept past the linger, the most recently viewed;
/// a small one, one viewed past `KEPT_FOR`, or one with no projector never.
#[test]
fn only_the_most_recently_viewed_long_projectors_are_kept() {
    let (a, b, c, small, closed) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let minutes = |m: u64| Duration::from_secs(m * 60);
    let idle = [(a, minutes(5)), (b, minutes(10)), (c, minutes(20)), (small, minutes(1)), (closed, minutes(2))];
    let folded = |t: Uuid| match t {
        t if t == small => Some(KEEP_FROM_BYTES - 1),
        t if t == closed => None,
        _ => Some(KEEP_FROM_BYTES),
    };
    assert!(kept(a, &idle, folded));
    assert!(kept(b, &idle, folded));
    assert!(!kept(c, &idle, folded), "a third is past KEPT_MOST");
    assert!(!kept(small, &idle, folded));
    assert!(!kept(closed, &idle, folded));
    assert!(!kept(a, &[(a, KEPT_FOR)], folded), "past KEPT_FOR");
    assert!(!kept(a, &[(a, Duration::from_secs(1))], folded), "inside the linger, `wanted` keeps it, not this");
}
