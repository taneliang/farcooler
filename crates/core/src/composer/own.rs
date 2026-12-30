//! The runner's own paste, told apart from a person's words in claude's box
//! (ov-2235). A paste whose Enter never went stays in the box and keeps
//! every later message out, so the runner takes it back. It may be there
//! alone, or with words a person typed around it, and those are never the
//! runner's to touch.
//!
//! Matched on characters, whitespace aside, as the box wraps and reflows
//! its text. A collapsed paste shows only `[Pasted text #N +K lines]`: with
//! its placeholder read when it was pasted, only that one is the runner's,
//! since claude never gives a number twice in a session (measured on
//! 2.1.358); without it, one with the same number of line breaks is, while
//! nobody has typed there (`untouched`). Read late, with a person's own paste
//! beside it, the runner's is the lower number: it went into an empty box, so
//! claude read it first (`Paste::drawn_in`).

use super::drawn::collapses;

/// Shorter than this, squeezed, a paste is only told from a person's words
/// at the box's start or end, on a word's edge: "ok" is in many a sentence.
const SURE_FROM: usize = 12;

/// What the runner pasted, in order: images, then each text.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Paste {
    pub images: usize,
    pub texts: Vec<String>,
    /// The placeholders the box showed for it, in order, when it was read
    /// back; empty when it wasn't, or there are none.
    pub drawn: Vec<String>,
}

/// What a box holds of the runner's paste.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    /// None of it.
    Nothing,
    /// It, or the first part of it, and nothing else.
    Only,
    /// It, and these words a person typed.
    Beside(String),
}

/// Every placeholder in `text`, `[Pasted text #1 +7 lines]` or `[Image #2]`,
/// in order, as drawn.
pub fn placeholders(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find('[') {
        rest = &rest[at..];
        let Some(end) = rest.find(']') else { break };
        let one = rest[..=end].split_whitespace().collect::<Vec<_>>().join(" ");
        if one.starts_with("[Pasted text #") || one.starts_with("[Image #") {
            found.push(one);
        }
        rest = &rest[1..];
    }
    found
}

impl Paste {
    /// What `held`, a box's text, holds of this. `untouched`: nobody has
    /// typed in the pane since it was pasted.
    pub fn found_in(&self, held: &str, untouched: bool) -> Found {
        let cells: Vec<(usize, char)> = held.char_indices().filter(|(_, c)| !c.is_whitespace()).collect();
        let pieces = self.images + self.texts.len();
        for upto in (1..=pieces).rev() {
            for start in 0..cells.len() {
                let Some(end) = self.matches(&cells, start, upto, untouched) else { continue };
                if start == 0 && end == cells.len() {
                    return Found::Only;
                }
                let (from, to) = (cells[start].0, cells[end - 1].0 + cells[end - 1].1.len_utf8());
                let (before, after) = (&held[..from], &held[to..]);
                let edge = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
                let apart = (start == 0 || end == cells.len()) && edge(before.chars().next_back()) && edge(after.chars().next());
                if end - start >= SURE_FROM || apart {
                    let rest = [before.trim(), after.trim()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
                    return Found::Beside(rest);
                }
            }
        }
        Found::Nothing
    }

    /// `found_in`, once some of this may have been taken from its end: the
    /// start of it that `held` starts with is the runner's, and the rest a
    /// person's.
    pub fn start_in(&self, held: &str) -> Found {
        let whole = self.squeezed();
        let mut whole = whole.chars();
        let (mut same, mut end) = (0, 0);
        for (at, c) in held.char_indices().filter(|(_, c)| !c.is_whitespace()) {
            if whole.next() != Some(c) {
                break;
            }
            (same, end) = (same + 1, at + c.len_utf8());
        }
        match held[end..].trim() {
            _ if same < SURE_FROM => Found::Nothing,
            "" => Found::Only,
            rest => Found::Beside(rest.into()),
        }
    }

    /// Where the first `upto` pieces end, when `cells` holds them from `start`.
    fn matches(&self, cells: &[(usize, char)], start: usize, upto: usize, untouched: bool) -> Option<usize> {
        let mut at = start;
        let mut collapsed = 0;
        for piece in 0..upto {
            let text = piece.checked_sub(self.images).map(|n| self.texts[n].as_str());
            if let Some(text) = text.filter(|text| !collapses(text)) {
                for c in text.chars().filter(|c| !c.is_whitespace()) {
                    if cells.get(at)?.1 != c {
                        return None;
                    }
                    at += 1;
                }
                continue;
            }
            let end = at + cells[at..].iter().position(|(_, c)| *c == ']')? + 1;
            let shown: String = cells[at..end].iter().map(|(_, c)| *c).collect();
            let known = self.drawn.get(collapsed);
            collapsed += 1;
            let ours = match known {
                Some(drawn) => squeezed(drawn) == shown,
                None => untouched && is_placeholder(&shown, text),
            };
            if !ours {
                return None;
            }
            at = end;
        }
        (at > start).then_some(at)
    }

    /// Whether the box draws any of it as a placeholder.
    pub fn draws_placeholders(&self) -> bool {
        self.images > 0 || self.texts.iter().any(|text| collapses(text))
    }

    /// Which placeholders in `held` are its own, in order, as far as they're
    /// drawn, for a box that was empty when it was pasted: of those alike,
    /// the lowest number, as claude numbers pastes in the order it reads them.
    pub fn drawn_in(&self, held: &str) -> Vec<String> {
        let mut shown = placeholders(held);
        shown.sort_by_key(|one| number(one));
        let images = std::iter::repeat_n(None, self.images);
        let texts = self.texts.iter().filter(|text| collapses(text)).map(|text| Some(text.as_str()));
        let mut drawn = Vec::new();
        for text in images.chain(texts) {
            let Some(at) = shown.iter().position(|one| is_placeholder(&squeezed(one), text)) else { break };
            drawn.push(shown.remove(at));
        }
        drawn
    }

    /// Its text as the box draws it, squeezed, up to the first placeholder
    /// whose number isn't known: that piece never showed in the box.
    pub fn squeezed(&self) -> String {
        let mut drawn = self.drawn.iter();
        let mut out = String::new();
        for _ in 0..self.images {
            let Some(one) = drawn.next() else { return out };
            out.push_str(&squeezed(one));
        }
        for text in &self.texts {
            if !collapses(text) {
                out.push_str(&squeezed(text));
                continue;
            }
            let Some(one) = drawn.next() else { return out };
            out.push_str(&squeezed(one));
        }
        out
    }
}

/// Whether `shown`, squeezed, is the placeholder claude draws for `text`, or
/// for an image when there's none.
fn is_placeholder(shown: &str, text: Option<&str>) -> bool {
    let (head, tail) = match text {
        None => ("[Image#", "]".to_string()),
        Some(text) => match text.matches('\n').count() {
            0 => ("[Pastedtext#", "]".to_string()),
            breaks => ("[Pastedtext#", format!("+{breaks}lines]")),
        },
    };
    let number = shown.strip_prefix(head).and_then(|rest| rest.strip_suffix(tail.as_str()));
    number.is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
}

/// A placeholder's number, `[Image #3]`'s 3.
fn number(placeholder: &str) -> u64 {
    let after = placeholder.split_once('#').map_or("", |(_, after)| after);
    after.chars().map_while(|c| c.to_digit(10)).fold(0, |n, d| n.saturating_mul(10).saturating_add(d.into()))
}

fn squeezed(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const APPROVED: &str = "The owner approved ov-2009: go ahead and land it.";

    fn paste(texts: &[&str]) -> Paste {
        Paste { texts: texts.iter().map(|t| t.to_string()).collect(), ..Paste::default() }
    }

    fn beside(rest: &str) -> Found {
        Found::Beside(rest.into())
    }

    #[test]
    fn a_paste_alone_wrapped_or_cut_short_is_the_runners() {
        let own = paste(&[APPROVED]);
        assert_eq!(own.found_in("The owner approved ov-2009:\ngo ahead and land it.", false), Found::Only);
        let two = paste(&["first run of words, ", "and the second"]);
        assert_eq!(two.found_in("first run of words,", false), Found::Only);
        assert_eq!(own.found_in("The owner said no", false), Found::Nothing);
        assert_eq!(own.found_in("", false), Found::Nothing);
    }

    #[test]
    fn words_around_it_stay_the_persons() {
        let own = paste(&[APPROVED]);
        assert_eq!(own.found_in(&format!("{APPROVED} What is\nleft to do?"), false), beside("What is\nleft to do?"));
        assert_eq!(own.found_in(&format!("{APPROVED}Hello"), false), beside("Hello"));
        assert_eq!(own.found_in(&format!("Before. {APPROVED} After."), false), beside("Before.\nAfter."));
    }

    /// A short paste is never cut out of the middle of a sentence or a word.
    #[test]
    fn a_short_paste_is_not_found_inside_other_words() {
        let ok = paste(&["ok"]);
        assert_eq!(ok.found_in("it looks ok to me", false), Found::Nothing);
        assert_eq!(ok.found_in("okay then", false), Found::Nothing);
        assert_eq!(ok.found_in("ok and also this", false), beside("and also this"));
    }

    #[test]
    fn a_collapsed_paste_is_known_by_its_own_number() {
        let long = "one\ntwo\nthree\nfour";
        let mut own = paste(&[long]);
        assert_eq!(own.found_in("[Pasted text #2 +3 lines]", true), Found::Only);
        assert_eq!(own.found_in("[Pasted text #2 +3 lines]", false), Found::Nothing, "it may be a person's");
        assert_eq!(own.found_in("[Pasted text #2 +4 lines]", true), Found::Nothing);
        assert_eq!(own.squeezed(), "");
        own.drawn = placeholders("[Pasted text #1 +3\nlines]");
        assert_eq!(own.drawn, ["[Pasted text #1 +3 lines]"]);
        assert_eq!(own.found_in("[Pasted text #1 +3 lines] and mine", false), beside("and mine"));
        assert_eq!(own.found_in("[Pasted text #2 +3 lines]", true), Found::Nothing, "a person's own paste");
        assert_eq!(own.squeezed(), "[Pastedtext#1+3lines]");
    }

    /// Read back late, with what a person pasted since.
    #[test]
    fn its_placeholders_are_the_first_claude_numbered() {
        let long = "one\ntwo\nthree\nfour";
        let own = paste(&[long]);
        assert_eq!(own.drawn_in("hi [Pasted text #9 +3 lines]"), ["[Pasted text #9 +3 lines]"]);
        assert_eq!(own.drawn_in("[Pasted text #10 +3 lines] [Pasted text #9 +3 lines]"), ["[Pasted text #9 +3 lines]"], "theirs in front");
        assert_eq!(own.drawn_in("[Pasted text #9 +5 lines][Image #1]"), Vec::<String>::new());
        assert_eq!(paste(&["short"]).drawn_in("[Pasted text #9 +3 lines]"), Vec::<String>::new());
        let mut two = Paste { images: 1, ..paste(&[" what is", long]) };
        assert_eq!(two.drawn_in("[Image #2] what is[Pasted text #3 +3 lines]"), ["[Image #2]", "[Pasted text #3 +3 lines]"]);
        two.drawn = two.drawn_in("[Image #2]");
        assert_eq!((two.found_in("[Image #2]", false), two.squeezed().as_str()), (Found::Only, "[Image#2]whatis"), "cut short after the image");
    }

    #[test]
    fn what_a_clear_left_of_it_is_still_the_runners() {
        let own = paste(&[APPROVED]);
        assert_eq!(own.start_in("The owner approved\nov-2009"), Found::Only);
        assert_eq!(own.start_in("The owner approved ov-2009 but wait"), beside("but wait"));
        assert_eq!(own.start_in("The plan is this"), Found::Nothing);
        assert_eq!(own.start_in("What is next?"), Found::Nothing);
        assert_eq!(own.start_in("The owner"), Found::Nothing, "a person's own beginning");
    }

    #[test]
    fn images_go_with_their_text() {
        let own = Paste { images: 1, texts: vec![" what is this?".into()], drawn: vec!["[Image #3]".into()] };
        assert_eq!(own.found_in("[Image #3] what is this?", false), Found::Only);
        assert_eq!(own.found_in("[Image #3]", false), Found::Only);
        assert_eq!(own.found_in("[Image #4] what is this?", false), Found::Nothing);
    }
}
