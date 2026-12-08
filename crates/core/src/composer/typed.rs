//! A composed message as claude takes typing and pasting apart (ov-1739).
//!
//! claude 2.1.339 wraps a collapsed paste in `<pasted_content id="…">` in
//! what it sends the model, and tells the model the person didn't type it. A
//! paste collapses past `drawn::COLLAPSES_PAST_UNITS` or at too many line
//! breaks, so a long message the person typed, sent as one paste, arrived
//! marked as pasted. Measured against a stand-in API: bracketed pastes each
//! under both limits are inserted as text, however many and however close
//! together, and the message arrives exactly as written with no wrapper.
//!
//! So what was typed goes in as `runs`, each under the limits, and only what
//! the composer says was pasted goes in whole, for claude to mark as it
//! marks a paste into its own box.
//!
//! The line limit follows the pane's height: two breaks stay in a pane of 12
//! rows or more, one at 11, and none below (`breaks_that_stay`). A second
//! paste of the very same text expands the first's placeholder instead of
//! adding it, so each pasted text goes in whole once.

use super::drawn::{COLLAPSES_AT_BREAKS, COLLAPSES_PAST_UNITS};

/// The most line breaks one paste into a pane `pane_rows` high keeps as
/// text, or `None` where claude collapses a single one.
pub fn breaks_that_stay(pane_rows: u32) -> Option<usize> {
    let breaks = pane_rows.checked_sub(10)? as usize;
    (breaks > 0).then(|| breaks.min(COLLAPSES_AT_BREAKS - 1))
}

/// `text` as the pastes that put it in claude's box, in order, together
/// exactly `text`: each of `pasted` found in it whole (the first place it
/// stands that no other took), and everything else in `runs`.
pub fn pieces(text: &str, pasted: &[String], breaks: usize) -> Vec<String> {
    let mut whole: Vec<(usize, usize)> = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    for paste in pasted.iter().map(String::as_str) {
        if paste.is_empty() || seen.contains(&paste) {
            continue;
        }
        seen.push(paste);
        let free = |at: usize| whole.iter().all(|&(start, end)| at + paste.len() <= start || at >= end);
        if let Some((at, _)) = text.match_indices(paste).find(|&(at, _)| free(at)) {
            whole.push((at, at + paste.len()));
        }
    }
    whole.sort_unstable();
    let mut out = Vec::new();
    let mut from = 0;
    for (start, end) in whole {
        out.extend(runs(&text[from..start], breaks));
        out.push(text[start..end].to_string());
        from = end;
    }
    out.extend(runs(&text[from..], breaks));
    out
}

/// `text` cut so claude keeps each cut as text: at most
/// `COLLAPSES_PAST_UNITS` UTF-16 units and `breaks` (at least one) line
/// breaks apiece, cut after a space or a break where one is near.
fn runs(text: &str, breaks: usize) -> Vec<String> {
    let breaks = breaks.max(1);
    let mut out = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let (mut units, mut seen, mut end, mut space, mut full) = (0, 0, rest.len(), 0, false);
        for (at, c) in rest.char_indices() {
            units += c.len_utf16();
            seen += usize::from(c == '\n');
            if units > COLLAPSES_PAST_UNITS || seen > breaks {
                (end, full) = (at, units > COLLAPSES_PAST_UNITS);
                break;
            }
            if c.is_whitespace() {
                space = at + c.len_utf8();
            }
        }
        // Cut for length mid-word: back to the last space, unless that
        // leaves less than half a run.
        if full && space > end / 2 {
            end = space;
        }
        let (run, tail) = rest.split_at(end);
        out.push(run.to_string());
        rest = tail;
    }
    out
}

/// `text` as claude records a prompt, without the tags it put around each
/// paste, `<pasted_content id="1a2b">` and its closer: what was sent.
pub fn unmarked(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        match tag(rest) {
            Some(len) => rest = &rest[len..],
            None => {
                out.push('<');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The length of the paste tag `rest` starts with, if it does.
fn tag(rest: &str) -> Option<usize> {
    let after = rest.strip_prefix("<pasted_content id=\"").or_else(|| rest.strip_prefix("</pasted_content id=\""))?;
    let id = after.chars().take_while(char::is_ascii_hexdigit).count();
    let end = after[id..].strip_prefix("\">")?;
    (id > 0).then(|| rest.len() - end.len())
}

#[cfg(test)]
mod tests {
    use super::super::drawn::{Expected, collapses};
    use super::super::{Composer, claude_rows, draft, read};
    use super::*;

    fn paragraphs() -> String {
        (0..4).map(|i| format!("SCR para {i}: {}", "the quick brown fox jumps over the lazy dog. ".repeat(8))).collect::<Vec<_>>().join("\n\n").trim_end().to_string()
    }

    /// Every run is one claude keeps as text, and together they're the text.
    #[test]
    fn typed_text_is_cut_into_runs_that_never_collapse() {
        for text in [paragraphs(), "x".repeat(3000), "😀".repeat(900), "a\n".repeat(40), "é ".repeat(1000), "\n\n\n\n\n".into()] {
            let cut = pieces(&text, &[], 2);
            assert_eq!(cut.concat(), text);
            assert!(cut.iter().all(|run| !run.is_empty() && !collapses(run)), "{cut:?}");
            let one = pieces(&text, &[], 1);
            assert_eq!(one.concat(), text);
            assert!(one.iter().all(|run| run.matches('\n').count() <= 1));
        }
        assert_eq!(pieces("short one", &[], 2), ["short one"]);
        assert_eq!(pieces("word ".repeat(200).as_str(), &[], 2)[0], "word ".repeat(160), "cut after a space");
    }

    /// What was pasted goes in whole, once, wherever it still stands.
    #[test]
    fn a_paste_goes_in_whole_between_the_typed_runs() {
        let log = "error 1\nerror 2\nerror 3\nerror 4";
        let text = format!("look:\n{log}\nthanks");
        assert_eq!(pieces(&text, &[log.to_string()], 2), ["look:\n", log, "\nthanks"]);
        let twice = format!("{log} then {log}");
        let cut = pieces(&twice, &[log.to_string(), log.to_string()], 2);
        assert_eq!(cut.concat(), twice);
        assert_eq!(cut.iter().filter(|p| collapses(p)).count(), 1, "{cut:?}");
        assert_eq!(pieces("edited away", &["gone".into(), String::new()], 2), ["edited away"]);
    }

    #[test]
    fn the_line_limit_follows_the_panes_height() {
        assert_eq!([9, 10, 11, 12, 45].map(breaks_that_stay), [None, None, Some(1), Some(2), Some(2)]);
    }

    #[test]
    fn claudes_paste_tags_are_not_what_was_sent() {
        let recorded = "see\n\n<pasted_content id=\"591b\">\na < b\n</pasted_content id=\"591b\">\n";
        assert_eq!(unmarked(recorded).split_whitespace().collect::<Vec<_>>(), ["see", "a", "<", "b"]);
        assert_eq!(unmarked("<pasted_content> and <b> stay"), "<pasted_content> and <b> stay");
    }

    /// claude 2.1.339's scrolled box, typed in runs as the daemon types it:
    /// read, read back by its tail, and never taken for a whole draft.
    #[test]
    fn a_scrolled_box_of_typed_runs_is_read_back() {
        for (name, paragraphs_in, columns) in [("scrolled-80x23", 4, 80), ("scrolled-80x45", 6, 80), ("whole-160x45", 4, 160)] {
            let path = format!("{}/captures/claude-2.1.339-typed-{name}-e.txt", env!("CARGO_MANIFEST_DIR"));
            let screen = std::fs::read_to_string(path).unwrap();
            let text = (0..paragraphs_in)
                .map(|i| format!("SCR para {i}: {}", "the quick brown fox jumps over the lazy dog. ".repeat(8)))
                .collect::<Vec<_>>()
                .join("\n\n");
            let expected = pieces(text.trim_end(), &[], 2).iter().fold(Expected::default(), |e, run| e.then_paste(run));
            assert!(matches!(read("claude", &screen), Composer::Holds(_)), "{name}");
            assert!(expected.shown_on("claude", &screen), "{name}: {:?}", claude_rows(&screen));
            assert!(!Expected::default().then_paste("something else").shown_on("claude", &screen), "{name}");
            assert_eq!(draft::claude(&screen, columns) == draft::Draft::Unrecognized, name.starts_with("scrolled"), "{name}");
        }
    }
}
