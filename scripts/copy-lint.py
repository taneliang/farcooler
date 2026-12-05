#!/usr/bin/env python3
"""Title case for the labels the Rust client produces (ov-204, ov-1017).

Apple and the web page set buttons, menu items and labels in title case:
"Add a Repository…", "Not on This Version". Articles, coordinating
conjunctions and prepositions of four letters or fewer stay lowercase unless
first or last (APPLE_SMALL). A string that reads as a sentence (it ends in
punctuation, or holds a comma or a period inside) is body text and passes.
Android's Material style is sentence case ("Cancel run"): only a proper name
(CASING_PROPER, CASING_PHRASES) keeps a capital mid-string.

The shared client writes its labels once, in sentence case, and sets them per
platform: title case for Apple and Web, sentence case for Material.
crates/client/src/testdata/workflow-labels.json holds every label it can
produce in each style (a Rust test regenerates it and fails when it is stale),
and this reads that file: an Apple or Web label must pass the title-case rule,
a Material one the sentence-case rule. No other check sees these strings.

  ./scripts/copy-lint.py              scan the labels; exit 1 on any hit
  ./scripts/copy-lint.py --self-test  check the rules against known cases
"""

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Android casing (ov-204): words that keep their capital mid-string.
CASING_PROPER = {
    "GitHub", "Codex", "Android", "Git", "Cursor", "Mac", "Keychain", "WorkOS", "Gemini",
    "Google", "Tailscale", "Firebase", "Linux", "I", "Opus", "Sonnet", "Haiku", "Claude",
}
# Multi-word names match as whole phrases: "Claude Code" passes, "Review Code"
# doesn't, and neither word passes alone.
CASING_PHRASES = ("Far Cooler", "Claude Code")

# Apple title case (ov-204). A particle Apple capitalizes in a phrasal verb
# ("Sign Out", "Clean Up", "Turn Off") is right capitalized anywhere; the
# lowercase form ("Sign out") is not exempt and fails.
APPLE_SMALL = set("a an the and but or nor for yet so as at by in of on to from with into onto per via".split())
APPLE_PARTICLES = {"Up", "Off", "Out", "Over"}
APPLE_TECH = {"tmux", "git", "ssh", "npm", "npx"}
_INTERPOLATION = re.compile(r'\\\((?:[^()]|\([^()]*\))*\)')
_WORD = re.compile(r"[A-Z][a-z]+(?:\u2019[a-z]+)?")


def title_case_words(text: str) -> list[str]:
    """Capitalized words in a string that sentence case wouldn't capitalize."""
    text = re.sub(r"\$\{[^{}]*\}|\$\w+", "\0", text)
    for phrase in CASING_PHRASES:
        text = re.sub(r"\b" + phrase + r"\b", "\1", text)
    words = text.split()
    out = []
    for i, word in enumerate(words):
        core = word.strip(".,;:!?()\u201c\u201d\u2018\u2019\u2026\u203a>\"'")
        if i == 0 or not _WORD.fullmatch(core) or core in CASING_PROPER:
            continue
        if words[i - 1][-1:] in ".?!:":
            continue
        out.append(core)
    return out


def apple_case_words(text: str) -> list[str]:
    """Words a title-case control title gets wrong: a lowercase word that
    isn't a small one, a small one in the middle capitalized, or an edge
    word lowercase. Sentences are body text and pass."""
    text = _INTERPOLATION.sub("\0", text).rstrip("\u2026").rstrip()
    if not text or re.search(r"[.?!:;]$", text) or ". " in text or ", " in text:
        return []
    words = text.split()
    out = []
    for i, word in enumerate(words):
        core = word.strip("\u201c\u201d\u2018\u2019\"'()\u2026,")
        if not core or not core[0].isalpha() or core[0:1] == "\0":
            continue
        if any(c.isupper() for c in core[1:]) or core in APPLE_TECH:
            continue
        edge = i == 0 or i == len(words) - 1
        small = core.lower() in APPLE_SMALL
        if core in APPLE_PARTICLES:
            continue
        if core[0].islower() and (edge or not small):
            out.append(core)
        elif core[0].isupper() and small and not edge:
            out.append(core)
    return out


RUST_LABELS = "crates/client/src/testdata/workflow-labels.json"


def rust_label_hits(labels_by_style: dict) -> list[tuple[str, str]]:
    """(style, label) for each label Rust produced in the wrong case for its platform."""
    out = []
    for style, labels in labels_by_style.items():
        for label in labels:
            if style == "material":
                wrong = bool(title_case_words(label))
            elif style in ("apple", "web"):
                wrong = bool(apple_case_words(label))
            else:
                wrong = True  # a style this check doesn't know has no rule, so it can't pass
            if wrong:
                out.append((style, label))
    return out


def scan() -> int:
    labels_file = ROOT / RUST_LABELS
    if not labels_file.exists():
        print(f"{RUST_LABELS}: missing, so the strings the Rust client produces can't be checked")
        return 1
    rust = 0
    for style, label in rust_label_hits(json.loads(labels_file.read_text(encoding="utf-8"))):
        print(f"{RUST_LABELS}: wrong case for {style}: {label!r}")
        rust += 1
    if rust:
        print(
            f"\n{rust} label(s) from the Rust client in the wrong case. Write the source in sentence case "
            "(crates/client/src/workflow_presentation/display.rs); Style::label sets Apple and Web in title case "
            "and leaves Material alone. Regenerate the file with UPDATE_WORKFLOW_GOLDEN=1 cargo test -p farcooler-client workflow_label.")
        return 1
    print("copy-lint: no mis-cased labels from the Rust client")
    return 0


def self_test() -> int:
    rust_cases = [
        ({"apple": ["Cancel run"]}, True),
        ({"web": ["Awaiting approval"]}, True),
        ({"apple": ["Queued in A Batch"]}, True),
        ({"material": ["Cancel Run"]}, True),
        ({"material": ["Awaiting Approval"]}, True),
        ({"android": ["Cancel run"]}, True),
        ({"apple": ["Cancel Run", "Queued in a Batch", "Check CI", "Inspect Latest Evidence…"]}, False),
        ({"web": ["Cancel Run", "Wait for CI"]}, False),
        ({"material": ["Cancel run", "Queued in a batch", "Check CI", "Inspect latest evidence…"]}, False),
        # Edge words and particles, the cases the old Swift controls covered.
        ({"web": ["Try again"]}, True),
        ({"web": ["Try Again", "Sign Out Everywhere", "Clean Up", "Turn Off"]}, False),
        ({"web": ["Clean up"]}, True),
        ({"web": ["Show \\(n) lines"]}, True),
        ({"web": ["Not on This Version"]}, False),
        ({"web": ["Not On This Version"]}, True),
        ({"web": ["Allow Far Cooler to use the camera."]}, False),
    ]
    failed = 0
    for labels, caught in rust_cases:
        if bool(rust_label_hits(labels)) != caught:
            print(f"self-test: {'missed' if caught else 'wrongly caught'} Rust label: {labels}")
            failed += 1
    print("copy-lint self-test: " + ("ok" if not failed else f"{failed} failed"))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv[1:] else scan())
