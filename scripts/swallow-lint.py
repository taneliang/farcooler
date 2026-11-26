#!/usr/bin/env python3
"""No new swallowed client call (ov-167).

Root cause 3 of the ov-102 review: failures are swallowed. A send, an answer
or a refresh that the host refused looks exactly like one it accepted, because
the call that carried it threw into a `try?` and nobody heard. This scans the
apps' own sources for the shapes that swallow a call to the host:

  Swift   `_ = try? ...` and `try? await ...` on a call to the core, daemon
          or CLI client: `core.call(`, `rpc(`, `runCLI(`, `call(`, `post(`,
          `send…(`, or any method on `core.`, `client.`, `daemon.`,
          `connection.` or `stream.`. Searched in apps/macos/Sources,
          and apps/shared/AgentKit/Sources.

A `Task.sleep`, a decode or a notification post is not a call to the host and
isn't matched. A call split so that `try?` and the callee sit on different
lines isn't seen.

Every hit that exists on purpose is listed in scripts/swallow-lint-allow.txt,
one per line, with the reason it's fine to swallow:

  path :: function :: statement :: reason

`statement` is the hit with its whitespace collapsed (the scan prints it ready
to paste), so a line number moving doesn't break the entry, and the same
statement twice in one function needs two entries. An entry without a reason,
and an entry that no longer matches anything, fail the scan too: the list only
shrinks by fixing a call, never by forgetting one.

  ./scripts/swallow-lint.py              scan the tree; exit 1 on a new hit
  ./scripts/swallow-lint.py --self-test  check the patterns against known cases
"""

import collections
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
ALLOW = ROOT / "scripts" / "swallow-lint-allow.txt"

SWIFT_ROOTS = ["apps/macos/Sources", "apps/shared/AgentKit/Sources"]
SKIP_PARTS = {"Tests", "test", ".build", "build"}

# `_ = try?` (awaited or not) or `try? await`, then a call to the host.
SWIFT_CALL = re.compile(
    r"(?:_\s*=\s*try\?\s*(?:await\s+)?|try\?\s*await\s+)"
    r"(?:self\.)?"
    r"(?:(?:core|client|daemon|connection|stream)\.\w+|rpc|runCLI|call|post|send\w*)\s*\("
)
SWIFT_FUNC = re.compile(r"\b(?:func\s+(\w+)|(init)\s*[(<?!]|(deinit)\b|var\s+(\w+)\s*:[^=]*\{\s*$)")


def collapse(text: str) -> str:
    return " ".join(text.split())


def is_comment(line: str) -> bool:
    return line.lstrip().startswith(("//", "*", "/*"))


def balanced_end(text: str, start: int, open_ch: str, close_ch: str) -> int:
    """Index just past the bracket that closes the first `open_ch` at or after
    `start`, skipping string literals and comments; len(text) if none."""
    depth = 0
    i = start
    seen = False
    while i < len(text):
        c = text[i]
        if text.startswith("//", i):
            nl = text.find("\n", i)
            i = len(text) if nl < 0 else nl
            continue
        if text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = len(text) if end < 0 else end + 2
            continue
        if c == '"':
            i += 1
            while i < len(text) and text[i] != '"' and text[i] != "\n":
                i += 2 if text[i] == "\\" else 1
            i += 1
            continue
        if c == open_ch:
            depth += 1
            seen = True
        elif c == close_ch and seen:
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return len(text)


def enclosing(lines: list[str], index: int, pattern: re.Pattern) -> str:
    for line in reversed(lines[: index + 1]):
        if is_comment(line):
            continue
        m = pattern.search(line)
        if m:
            return next(g for g in m.groups() if g)
    return "-"


def offsets(text: str) -> list[int]:
    out, pos = [], 0
    for line in text.splitlines(keepends=True):
        out.append(pos)
        pos += len(line)
    return out


def swift_hits(text: str) -> list[tuple[int, str, str]]:
    lines = text.splitlines()
    starts = offsets(text)
    out = []
    for index, line in enumerate(lines):
        if is_comment(line):
            continue
        code = line.split("//")[0] if "//" in line and '"' not in line else line
        m = SWIFT_CALL.search(code)
        if not m:
            continue
        begin = starts[index] + m.start()
        end = balanced_end(text, starts[index] + m.end() - 1, "(", ")")
        statement = collapse(re.sub(r"(?m)//[^\n\"]*$", "", text[begin:end]))
        out.append((index + 1, enclosing(lines, index, SWIFT_FUNC), statement))
    return out


def files():
    for root in SWIFT_ROOTS:
        for path in sorted((ROOT / root).rglob("*.swift")):
            if not SKIP_PARTS & set(path.relative_to(ROOT).parts):
                yield path


def load_allow() -> tuple[collections.Counter, list[str]]:
    allowed, problems = collections.Counter(), []
    if not ALLOW.exists():
        return allowed, problems
    for number, raw in enumerate(ALLOW.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split(" :: ")
        if len(parts) < 4:
            problems.append(f"{ALLOW.name}:{number}: not `path :: function :: statement :: reason`: {line}")
            continue
        path, function, reason = parts[0], parts[1], parts[-1].strip()
        statement = " :: ".join(parts[2:-1])
        if not reason:
            problems.append(f"{ALLOW.name}:{number}: no reason given: {line}")
            continue
        allowed[(path, function, collapse(statement))] += 1
    return allowed, problems


def scan() -> int:
    allowed, problems = load_allow()
    remaining = collections.Counter(allowed)
    new = []
    total = 0
    for path in files():
        rel = str(path.relative_to(ROOT))
        for number, function, statement in swift_hits(path.read_text(encoding="utf-8")):
            total += 1
            key = (rel, function, statement)
            if remaining[key] > 0:
                remaining[key] -= 1
            else:
                new.append(f"{rel}:{number}: swallowed call in {function}: {statement}\n"
                           f"    allow as: {rel} :: {function} :: {statement} :: <reason>")
    stale = [f"{ALLOW.name}: matches nothing (fixed? remove it): {p} :: {f} :: {s}"
             for (p, f, s), n in remaining.items() for _ in range(n)]
    for line in problems + new + stale:
        print(line)
    if problems or new or stale:
        print(f"\n{len(new)} new swallowed call(s), {len(stale)} stale and {len(problems)} "
              "malformed allowlist entr(ies). Show the failure (a banner, a send that "
              "stays in the composer, a thrown error), or, if it's truly ignorable, add "
              f"it to scripts/{ALLOW.name} with the reason.")
        return 1
    print(f"swallow-lint: no new swallowed calls ({total} allowlisted)")
    return 0


def self_test() -> int:
    cases = [
        # Each must be caught.
        ('_ = try? await core.call("terminal.seen", ["terminal": id])', True),
        ('        _ = try? await core.call(\n            "x", [:])', True),
        ('guard let data = try? await core.call("host") else { return }', True),
        ('_ = try? await runCLI(["terminal", "agent-cancel", t])', True),
        ('if let data = try? await rpc("task.list", args) {}', True),
        ('_ = try? await self.client.refresh()', True),
        ('_ = try? client.sendInput(bytes)', True),
        ('_ = try? await stream.send(frame)', True),
        ('_ = try? await post("/v1/auth/logout", body)', True),
        # Each must pass.
        ('try? await Task.sleep(for: .seconds(1))', False),
        ('_ = try? list.decode(Skipped.self)', False),
        ('let data = try await core.call("host")', False),
        ('// _ = try? await core.call("x")', False),
        ('try? await UNUserNotificationCenter.current().add(request)', False),
        ('let x = try? JSONDecoder().decode(T.self, from: data)', False),
    ]
    failed = 0
    for text, caught in cases:
        if bool(swift_hits(text)) != caught:
            print(f"self-test: {'missed' if caught else 'wrongly caught'} {text!r}")
            failed += 1
    # The statement is what an allowlist entry names, so it must be stable.
    got = swift_hits('func seen() {\n    _ = try? await core.call(\n        "x",\n        [:])\n}')
    if got != [(2, "seen", '_ = try? await core.call( "x", [:])')]:
        print(f"self-test: wrong key for a split call: {got}")
        failed += 1
    print("swallow-lint self-test: " + ("ok" if not failed else f"{failed} failed"))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv[1:] else scan())
