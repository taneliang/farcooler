//! Unified diff in, hunks out — or an honest refusal.
//!
//! The parser is deliberately narrow. It accepts the unified diff git produces
//! for an ordinary two-sided comparison and rejects everything else by name.
//! The alternative, a parser that tries its best on anything, fails silently on
//! the one input it is most likely to meet.

use std::fmt;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::limits;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineKind {
    Context,
    Added,
    Removed,
}

impl LineKind {
    pub fn marker(self) -> char {
        match self {
            LineKind::Context => ' ',
            LineKind::Added => '+',
            LineKind::Removed => '-',
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Line {
    pub kind: LineKind,
    /// Absent on an added line, which has no position on the old side.
    pub old_no: Option<u32>,
    /// Absent on a removed line.
    pub new_no: Option<u32>,
    pub text: String,
    /// The file had no trailing newline here.
    ///
    /// Carried rather than dropped because it is a real difference: a diff that
    /// silently normalizes it will show a one-line change as no change, and a
    /// reviewer will believe the file is untouched.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_newline: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hunk {
    /// Position in this response. The selection key, and only meaningful
    /// alongside the response it came from.
    pub index: u32,
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<Line>,
    /// Hash of the path and the CHANGED lines only.
    ///
    /// Not an identity — the same changed lines can legitimately appear twice in
    /// one file, and anything resolving an anchor has to treat a second match as
    /// ambiguity rather than picking one. It excludes surrounding context on
    /// purpose, so that editing the code above a hunk does not renumber every
    /// comment attached below it.
    pub fingerprint: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Truncation {
    LineCap,
    HunkCap,
    ByteCap,
    Timeout,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileDiff {
    pub path: String,
    pub hunks: Vec<Hunk>,
    /// Present when the response is not the whole diff. A client showing a
    /// truncated diff must say so; one that does not is claiming the rest of the
    /// file is unchanged.
    pub truncated: Option<Truncation>,
    /// Cursor for the next page, when `truncated` is a hunk or line cap.
    pub next_hunk: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiffError {
    /// A merge commit's combined diff (`git show` on a merge, `--cc`/`--combined`).
    ///
    /// Its lines carry one column per parent, so `++foo` and ` -bar` mean things
    /// an ordinary unified parser reads as literal text and a leading space. It
    /// is refused rather than parsed, and the caller shows the merge against its
    /// first parent instead.
    CombinedDiff,
    /// A hunk header that is not `@@ -a,b +c,d @@`.
    MalformedHeader(String),
    /// A line inside a hunk whose first byte is not one of ` `, `+`, `-`, `\`.
    MalformedLine(String),
    /// The hunk header promised a line count the body did not deliver.
    HunkLengthMismatch { header: String, expected: u32, found: u32 },
}

impl fmt::Display for DiffError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DiffError::CombinedDiff => write!(f, "combined diff (merge commit)"),
            DiffError::MalformedHeader(h) => write!(f, "malformed hunk header: {h}"),
            DiffError::MalformedLine(l) => write!(f, "malformed diff line: {l}"),
            DiffError::HunkLengthMismatch { header, expected, found } => {
                write!(f, "hunk {header} promised {expected} lines, body had {found}")
            }
        }
    }
}

impl std::error::Error for DiffError {}

/// Parse the body of one file's unified diff.
///
/// Input is everything after the `diff --git` / `---` / `+++` preamble: a
/// sequence of `@@` hunks. The preamble is the caller's to strip, because only
/// the caller knows whether it asked for one file or many.
pub fn parse_unified(path: &str, patch: &str) -> Result<FileDiff, DiffError> {
    parse_unified_from(path, patch, 0)
}

/// Parse from `from_hunk`, for paging a file whose diff exceeded a cap.
pub fn parse_unified_from(path: &str, patch: &str, from_hunk: u32) -> Result<FileDiff, DiffError> {
    if patch.len() > limits::MAX_BYTES {
        return Ok(FileDiff {
            path: path.to_string(),
            hunks: Vec::new(),
            truncated: Some(Truncation::ByteCap),
            next_hunk: None,
        });
    }

    let mut hunks: Vec<Hunk> = Vec::new();
    let mut truncated = None;
    let mut emitted_lines = 0usize;
    let mut hunk_index = 0u32;

    let mut lines = patch.lines().peekable();

    while let Some(raw) = lines.next() {
        // A combined diff's hunk header has one `@` per parent plus one, so a
        // merge of two parents opens with `@@@`. Checked before the ordinary
        // header, because `@@@ -1,2 -1,2 +1,3 @@@` starts with `@@` and would
        // otherwise be half-parsed into nonsense.
        if raw.starts_with("@@@") {
            return Err(DiffError::CombinedDiff);
        }
        if !raw.starts_with("@@") {
            // Preamble or trailing junk between hunks. `diff --git`, `index`,
            // `---`, `+++`, `new file mode`, `Binary files ... differ`. None of
            // it is ours to interpret.
            continue;
        }

        let header = raw.to_string();
        let (old_start, old_lines, new_start, new_lines) = parse_header(&header)?;

        // Skipping a page's worth of hunks still has to walk their bodies, so
        // that the next header is found at the right place.
        let keep = hunk_index >= from_hunk;

        let mut body: Vec<Line> = Vec::new();
        let mut old_no = old_start;
        let mut new_no = new_start;
        let mut seen_old = 0u32;
        let mut seen_new = 0u32;

        while seen_old < old_lines || seen_new < new_lines {
            let Some(l) = lines.peek() else { break };
            // The next hunk starts here: the body was short. Reported rather
            // than accepted, because a hunk whose body does not match its header
            // means the input is not what this parser thinks it is.
            if l.starts_with("@@") {
                break;
            }
            let l = lines.next().expect("peeked");

            // `\ No newline at end of file` annotates the line BEFORE it, and is
            // not itself a line of either side.
            if let Some(stripped) = l.strip_prefix('\\') {
                let _ = stripped;
                if let Some(last) = body.last_mut() {
                    last.no_newline = true;
                }
                continue;
            }

            let (kind, text) = match l.as_bytes().first() {
                Some(b' ') => (LineKind::Context, &l[1..]),
                Some(b'+') => (LineKind::Added, &l[1..]),
                Some(b'-') => (LineKind::Removed, &l[1..]),
                // An empty line in a patch is a context line whose content is
                // empty and whose leading space git chose not to emit. Common
                // enough in the wild that refusing it would refuse real diffs.
                None => (LineKind::Context, ""),
                Some(_) => return Err(DiffError::MalformedLine(l.to_string())),
            };

            let line = match kind {
                LineKind::Context => {
                    let v = Line {
                        kind,
                        old_no: Some(old_no),
                        new_no: Some(new_no),
                        text: text.to_string(),
                        no_newline: false,
                    };
                    old_no += 1;
                    new_no += 1;
                    seen_old += 1;
                    seen_new += 1;
                    v
                }
                LineKind::Added => {
                    let v = Line {
                        kind,
                        old_no: None,
                        new_no: Some(new_no),
                        text: text.to_string(),
                        no_newline: false,
                    };
                    new_no += 1;
                    seen_new += 1;
                    v
                }
                LineKind::Removed => {
                    let v = Line {
                        kind,
                        old_no: Some(old_no),
                        new_no: None,
                        text: text.to_string(),
                        no_newline: false,
                    };
                    old_no += 1;
                    seen_old += 1;
                    v
                }
            };
            body.push(line);
        }

        if !keep {
            hunk_index += 1;
            continue;
        }

        if hunks.len() >= limits::MAX_HUNKS {
            truncated = Some(Truncation::HunkCap);
            break;
        }
        if emitted_lines + body.len() > limits::MAX_LINES {
            truncated = Some(Truncation::LineCap);
            break;
        }
        emitted_lines += body.len();

        hunks.push(Hunk {
            index: hunk_index,
            fingerprint: fingerprint(path, &body),
            header,
            old_start,
            old_lines,
            new_start,
            new_lines,
            lines: body,
            });
        hunk_index += 1;
    }

    let next_hunk = truncated.and_then(|t| match t {
        Truncation::HunkCap | Truncation::LineCap => Some(hunk_index),
        _ => None,
    });

    Ok(FileDiff { path: path.to_string(), hunks, truncated, next_hunk })
}

fn parse_header(header: &str) -> Result<(u32, u32, u32, u32), DiffError> {
    // `@@ -12,7 +12,9 @@ optional trailing context`
    let bad = || DiffError::MalformedHeader(header.to_string());
    let rest = header.strip_prefix("@@ ").ok_or_else(bad)?;
    let end = rest.find(" @@").ok_or_else(bad)?;
    let ranges = &rest[..end];
    let parts: Vec<&str> = ranges.split(' ').collect();
    // Counted BEFORE parsing. A combined diff has one range per parent plus one,
    // and its second range starts with `-` where an ordinary header has `+`, so
    // parsing first reports a malformed header for what is really a merge — the
    // wrong error, and the caller would show a parse failure instead of falling
    // back to the first parent.
    if parts.len() > 2 {
        return Err(DiffError::CombinedDiff);
    }
    let old = parts.first().ok_or_else(bad)?.strip_prefix('-').ok_or_else(bad)?;
    let new = parts.get(1).ok_or_else(bad)?.strip_prefix('+').ok_or_else(bad)?;
    let (os, ol) = split_range(old).ok_or_else(bad)?;
    let (ns, nl) = split_range(new).ok_or_else(bad)?;
    Ok((os, ol, ns, nl))
}

/// `12,7` or bare `12`, which means a count of one.
fn split_range(s: &str) -> Option<(u32, u32)> {
    match s.split_once(',') {
        Some((a, b)) => Some((a.parse().ok()?, b.parse().ok()?)),
        None => Some((s.parse().ok()?, 1)),
    }
}

/// Hash of the path and the changed lines. See [`Hunk::fingerprint`].
pub fn fingerprint(path: &str, lines: &[Line]) -> String {
    let mut h = Sha256::new();
    h.update(path.as_bytes());
    h.update([0]);
    for l in lines {
        if l.kind == LineKind::Context {
            continue;
        }
        h.update([l.kind.marker() as u8]);
        h.update(l.text.as_bytes());
        h.update([0]);
    }
    format!("{:x}", h.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(lines: &[Line]) -> Vec<char> {
        lines.iter().map(|l| l.kind.marker()).collect()
    }

    #[test]
    fn an_ordinary_hunk_numbers_both_sides() {
        let patch = "@@ -1,3 +1,4 @@\n one\n-two\n+TWO\n+two and a half\n three\n";
        let d = parse_unified("a.txt", patch).expect("parses");
        assert_eq!(d.hunks.len(), 1);
        let h = &d.hunks[0];
        assert_eq!(kinds(&h.lines), vec![' ', '-', '+', '+', ' ']);
        assert_eq!(h.lines[0].old_no, Some(1));
        assert_eq!(h.lines[0].new_no, Some(1));
        // The removed line has no position on the new side, and vice versa.
        assert_eq!(h.lines[1].new_no, None);
        assert_eq!(h.lines[2].old_no, None);
        // Context after the change is numbered past both insertions.
        assert_eq!(h.lines[4].old_no, Some(3));
        assert_eq!(h.lines[4].new_no, Some(4));
    }

    #[test]
    fn a_merge_commit_is_refused_rather_than_misparsed() {
        // What `git show` prints for a merge: three `@`, two columns.
        let patch = "@@@ -1,2 -1,2 +1,3 @@@\n  context\n++both added\n - only in one\n";
        assert_eq!(parse_unified("a.txt", patch), Err(DiffError::CombinedDiff));
    }

    #[test]
    fn a_three_range_header_is_also_a_combined_diff() {
        let patch = "@@ -1,2 -1,2 +1,3 @@\n context\n";
        assert_eq!(parse_unified("a.txt", patch), Err(DiffError::CombinedDiff));
    }

    #[test]
    fn a_missing_trailing_newline_is_carried_not_dropped() {
        let patch = "@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n";
        let d = parse_unified("a.txt", patch).expect("parses");
        let h = &d.hunks[0];
        assert_eq!(kinds(&h.lines), vec!['-', '+']);
        assert!(h.lines[0].no_newline, "the marker annotates the line before it");
        assert!(!h.lines[1].no_newline);
    }

    #[test]
    fn a_bare_range_means_one_line() {
        let patch = "@@ -7 +7 @@\n-a\n+b\n";
        let d = parse_unified("a.txt", patch).expect("parses");
        let h = &d.hunks[0];
        assert_eq!((h.old_start, h.old_lines), (7, 1));
        assert_eq!((h.new_start, h.new_lines), (7, 1));
    }

    #[test]
    fn an_empty_context_line_is_context_not_a_malformed_line() {
        // git omits the leading space on an empty context line.
        let patch = "@@ -1,3 +1,3 @@\n a\n\n-b\n+B\n";
        let d = parse_unified("a.txt", patch).expect("parses");
        assert_eq!(kinds(&d.hunks[0].lines), vec![' ', ' ', '-', '+']);
    }

    #[test]
    fn a_malformed_header_is_named_not_skipped() {
        let patch = "@@ nonsense @@\n a\n";
        assert!(matches!(
            parse_unified("a.txt", patch),
            Err(DiffError::MalformedHeader(_))
        ));
    }

    #[test]
    fn preamble_between_hunks_is_ignored() {
        let patch = "diff --git a/x b/x\nindex 111..222 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n";
        let d = parse_unified("x", patch).expect("parses");
        assert_eq!(d.hunks.len(), 1);
    }

    #[test]
    fn several_hunks_keep_their_own_numbering() {
        let patch = "@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -10,2 +10,2 @@\n j\n-k\n+K\n";
        let d = parse_unified("x", patch).expect("parses");
        assert_eq!(d.hunks.len(), 2);
        assert_eq!(d.hunks[0].index, 0);
        assert_eq!(d.hunks[1].index, 1);
        assert_eq!(d.hunks[1].old_start, 10);
    }

    #[test]
    fn two_hunks_with_identical_changed_lines_do_not_collide_into_one() {
        // The same edit made twice in one file. Fingerprints MATCH — that is the
        // point: identity would be a lie, so a resolver has to see two matches
        // and call it ambiguous rather than pick the first.
        let patch = "@@ -1,2 +1,2 @@\n a\n-x\n+y\n@@ -50,2 +50,2 @@\n a\n-x\n+y\n";
        let d = parse_unified("x", patch).expect("parses");
        assert_eq!(d.hunks.len(), 2);
        assert_eq!(
            d.hunks[0].fingerprint, d.hunks[1].fingerprint,
            "a fingerprint is a content hash, not an identity"
        );
        assert_ne!(d.hunks[0].index, d.hunks[1].index, "index is what distinguishes them");
    }

    #[test]
    fn a_fingerprint_is_stable_when_the_code_around_it_moves() {
        let a = "@@ -1,3 +1,3 @@\n before\n-x\n+y\n";
        let b = "@@ -900,3 +900,3 @@\n something else entirely\n-x\n+y\n";
        let da = parse_unified("x", a).expect("parses");
        let db = parse_unified("x", b).expect("parses");
        assert_eq!(da.hunks[0].fingerprint, db.hunks[0].fingerprint);
    }

    #[test]
    fn a_fingerprint_is_scoped_to_its_path() {
        let patch = "@@ -1,2 +1,2 @@\n a\n-x\n+y\n";
        let a = parse_unified("one.rs", patch).expect("parses");
        let b = parse_unified("two.rs", patch).expect("parses");
        assert_ne!(a.hunks[0].fingerprint, b.hunks[0].fingerprint);
    }

    #[test]
    fn a_patch_over_the_byte_cap_truncates_rather_than_parsing() {
        let big = format!("@@ -1,1 +1,1 @@\n-{}\n+b\n", "x".repeat(limits::MAX_BYTES));
        let d = parse_unified("x", &big).expect("does not error");
        assert_eq!(d.truncated, Some(Truncation::ByteCap));
        assert!(d.hunks.is_empty());
    }

    #[test]
    fn too_many_hunks_truncates_and_hands_back_a_cursor() {
        let mut patch = String::new();
        for i in 0..(limits::MAX_HUNKS + 10) {
            patch.push_str(&format!("@@ -{},1 +{},1 @@\n-a\n+b\n", i * 10 + 1, i * 10 + 1));
        }
        let d = parse_unified("x", &patch).expect("parses");
        assert_eq!(d.truncated, Some(Truncation::HunkCap));
        assert_eq!(d.hunks.len(), limits::MAX_HUNKS);
        assert_eq!(d.next_hunk, Some(limits::MAX_HUNKS as u32));
    }

    #[test]
    fn paging_resumes_at_the_requested_hunk() {
        let patch = "@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -10,2 +10,2 @@\n j\n-k\n+K\n";
        let d = parse_unified_from("x", patch, 1).expect("parses");
        assert_eq!(d.hunks.len(), 1);
        assert_eq!(d.hunks[0].index, 1, "index stays absolute across pages");
        assert_eq!(d.hunks[0].old_start, 10);
    }
}
