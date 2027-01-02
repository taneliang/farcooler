//! A scrolled box under a session's title (ov-2380), from real screens:
//! claude 2.1.358 writes the count of rows out of sight and the title into one
//! rule, `─── ↑ 3 more ───… Title ─`, and under a box whose cursor has moved
//! up, closes it with `─── ↓ 2 more ───…`. Both read as no box at all, so a
//! message from the app was refused as `unfamiliar` and could only be tried
//! again. The drafts are made up.

use super::drawn::Expected;
use super::*;
use crate::activity::Registry;
use farcooler_protocol::v1::AgentActivity;

const SCREENS: [&str; 4] = ["103x40-title", "103x40-title-both", "103x40-title-below", "44x30-title"];

fn capture(name: &str) -> String {
    std::fs::read_to_string(format!("{}/captures/claude-2.1.358-scrolled-{name}-e.txt", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

#[test]
fn a_scrolled_titled_box_holds_a_draft() {
    for name in SCREENS {
        let screen = capture(name);
        match read("claude", &screen) {
            Composer::Holds(held) => assert!(held.contains("made-up line"), "{name}: {held}"),
            other => panic!("{name}: {other:?}"),
        }
        assert!(claude_scrolled(&screen), "{name}: rows are out of sight");
        // Never the whole draft, so never offered as one.
        assert_eq!(draft::claude(&screen, 103), draft::Draft::Unrecognized, "{name}");
        assert_eq!(Registry::built_in().classify("claude", &screen), AgentActivity::Idle, "{name}");
    }
}

/// With rows out of sight below, what shows is no paste read back whole: a
/// person's words could be the hidden ones.
#[test]
fn a_box_with_rows_below_is_never_read_back_as_sent() {
    for name in ["103x40-title-both", "103x40-title-below"] {
        let screen = capture(name);
        let Composer::Holds(held) = read("claude", &screen) else { panic!("{name}") };
        let shown = held.strip_suffix(" ↓…").unwrap_or_else(|| panic!("{name}: {held}"));
        assert!(!Expected::plain(shown).shown_on("claude", &screen), "{name}");
    }
}

#[test]
fn the_scrolled_rules_claude_draws() {
    for rule in [
        "─── ↑ 2 more ───────────────────",
        "─── ↑ 2 more ────────── Landing checks and CI speed ─",
        "─── ↑ 5 more  Landing checks and CI speed… ─",
    ] {
        assert!(is_scrolled_rule_text(rule), "{rule}");
    }
    for not in [
        "─── ↑ 2 more ",
        "─── ↑ 2 more ─── then words",
        "─── ↑ 2 more ─── a title ─ more",
        "─── ↑ more ───",
        "─── ↓ 2 more ───",
        "─── History 1/1 ───",
    ] {
        assert!(!is_scrolled_rule_text(not), "{not}");
    }
}
