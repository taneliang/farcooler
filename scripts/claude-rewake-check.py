#!/usr/bin/env python3
"""Fail when the installed claude's hook schema lacks a rewake field (ov-571).

Claude mailbox delivery (crates/daemon/src/claude_mailbox.rs, ov-563) writes a
Stop-hook entry that carries three fields, which Claude Code 2.1.300 marks
@internal:

    asyncRewake     the hook runs in the background and wakes the session
    rewakeMessage   what claude prints before the message
    rewakeSummary   the one-line label for the wake

If an update drops one, the hook still runs but claude falls back to reading
the message as "Stop hook blocking error...", and nothing in the app notices.

The delivery routes (crates/daemon/src/watch/answer_wake/route.rs, ov-620)
rest on more of claude's undocumented text, measured on 2.1.301 and again on
2.1.346 (ov-1820): the wake's "[SYSTEM NOTIFICATION - NOT USER INPUT]" wrapper,
the transcript's task-notification, turnOrigin and promptSource, and for a
message by the inbox socket the <cross-session-message> envelope the CLI writes
(crates/cli/src/hook_inbox.rs) and the line claude puts before it, which the
conversation view reads (session_log/projector/harness.rs). A claude that drops
one may have changed how a wake or a typed turn reaches the model, so each is
looked for too. The advice claude adds after the envelope is prose that nothing
here reads, so it isn't looked for.

This looks for every name in the installed bundle, and exits 1 naming every
one that is missing. A name counts in UTF-8 or UTF-16: the bundle is compiled
JavaScript, which stores a string as UTF-16 as soon as it holds one character
outside Latin-1, such as a dash in the same sentence. Through 2.1.337 a UTF-8
copy of the source sat beside it; 2.1.341 has only the compiled one.

    scripts/claude-rewake-check.py                  # the claude on PATH
    scripts/claude-rewake-check.py --bundle FILE    # a given bundle or binary
    scripts/claude-rewake-check.py --self-test      # a planted fake bundle, each field dropped in turn

It never runs claude. It only reads files: the one `claude` resolves to
and, when that is an npm shim, the package's own files (cli.js, or the
platform binary that holds the same schema text). It says which version it
read. Exit 2 means no bundle was
found or readable, which is loud on purpose: a layout change must never read
as "all fields present".
"""
import argparse
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

FIELDS = (
    "asyncRewake",
    "rewakeMessage",
    "rewakeSummary",
    "[SYSTEM NOTIFICATION - NOT USER INPUT]",
    "task-notification",
    "turnOrigin",
    "promptSource",
    "<cross-session-message",
    "Another Claude session sent a message:",
)
PACKAGE = "claude-code"


def package_roots(exe: Path):
    """npm package directories that hold (or sit beside) the resolved claude."""
    for parent in exe.parents:
        if parent.parent.name == "@anthropic-ai" and parent.name.startswith(PACKAGE):
            yield parent
            # The platform binary lives in a package of its own
            # (claude-code-<os>-<cpu>), beside this one or nested in it. npm's
            # postinstall copies it to bin/; when that didn't run, bin/ holds a
            # placeholder and only the platform package has the schema.
            for scope in (parent.parent, parent / "node_modules" / "@anthropic-ai"):
                for platform in sorted(scope.glob(PACKAGE + "-*")):
                    if platform != parent:
                        yield platform
            return


def version_of(exe: Path) -> str:
    """The claude version `exe` is: npm's package.json, or the native
    installer's file name (versions/2.1.346)."""
    for root in package_roots(exe):
        try:
            return str(json.loads((root / "package.json").read_text())["version"])
        except (OSError, ValueError, KeyError, TypeError):
            break
    return exe.name if exe.parent.name == "versions" else "of unknown version"


def candidates(bundle: str | None) -> list[Path]:
    """Files that may hold the hook schema, most likely first."""
    if bundle:
        return [Path(bundle)]
    found = shutil.which("claude")
    if not found:
        return []
    exe = Path(found).resolve()
    files = [exe]
    for root in package_roots(exe):
        for name in ("cli.js", "cli.mjs", "bundle.js"):
            files += sorted(root.rglob(name))[:3]
        files.append(root / "claude")
        for sub in ("bin", "vendor"):
            files += [p for p in sorted((root / sub).rglob("*")) if p.is_file()][:20]
    seen, out = set(), []
    for f in files:
        if f.is_file() and f not in seen:
            seen.add(f)
            out.append(f)
    return out


def fields_in(path: Path) -> set[str]:
    """Which FIELDS appear in the file, as UTF-8 or UTF-16, read in chunks so a
    binary of any size is fine."""
    wanted = {f: (f.encode(), f.encode("utf-16-le")) for f in FIELDS}
    hit, tail = set(), b""
    overlap = max(len(w) for forms in wanted.values() for w in forms) - 1
    with path.open("rb") as fh:
        while chunk := fh.read(8 << 20):
            data = tail + chunk
            hit |= {f for f, forms in wanted.items() if f not in hit and any(w in data for w in forms)}
            if len(hit) == len(FIELDS):
                break
            tail = data[-overlap:]
    return hit


def check(bundle: str | None) -> tuple[int, str]:
    """(exit code, message)."""
    files = candidates(bundle)
    if not files:
        return 2, "claude-rewake-check: no claude found on PATH, and no --bundle given."
    best, best_file = set(), None
    for f in files:
        try:
            got = fields_in(f)
        except OSError as e:
            return 2, f"claude-rewake-check: cannot read {f.name}: {e.strerror}"
        if best_file is None or len(got) > len(best):
            best, best_file = got, f
    missing = [f for f in FIELDS if f not in best]
    version = version_of(best_file.resolve())
    if missing:
        return 1, (
            f"claude-rewake-check: the hook schema in claude {version}'s bundle ("
            + best_file.name
            + ") is missing "
            + ", ".join(missing)
            + ". Claude mailbox delivery (crates/daemon/src/claude_mailbox.rs) and the delivery routes "
            "(crates/daemon/src/watch/answer_wake/route.rs) rest on all of "
            + ", ".join(FIELDS)
            + ". Check the claude changelog for a replacement, measure the routes again (ov-620), "
            "and update claude_mailbox.rs, route.rs and the claude-2.1.301 fixtures."
        )
    return 0, f"claude-rewake-check: ok, claude {version}: " + ", ".join(FIELDS) + " all present in " + best_file.name + "."


def self_test() -> int:
    """A planted bundle, whole and with each field removed; also no bundle at all."""
    bad = 0
    with tempfile.TemporaryDirectory() as d:
        def plant(name, fields):
            p = Path(d) / name
            body = "\n".join(f'{f}:z.string().optional(),// @internal' for f in fields)
            p.write_bytes(b"\x00junk\x00" + body.encode() + b"\x00junk")
            return str(p)

        cases = [("whole", FIELDS, 0, [])]
        cases += [(f"without {f}", [x for x in FIELDS if x != f], 1, [f]) for f in FIELDS]
        cases += [("none of them", [], 1, list(FIELDS))]
        for name, fields, want, gone in cases:
            code, msg = check(plant(name.replace(" ", "-") + ".js", fields))
            named = msg.split("is missing")[-1].split(". Claude")[0] if want else ""
            ok = code == want and all(k in named for k in gone) and not any(
                k in named for k in FIELDS if k not in gone
            )
            print(f"  {'ok  ' if ok else 'FAIL'} {name}: exit {code} ({'red' if code else 'green'})")
            bad += not ok
        # A field name split across the read-chunk boundary is still found.
        p = Path(d) / "split.js"
        p.write_bytes(b"x" * ((8 << 20) - 5) + " ".join(FIELDS).encode())
        got = fields_in(p)
        print(f"  {'ok  ' if got == set(FIELDS) else 'FAIL'} names across a chunk boundary")
        bad += got != set(FIELDS)
        # Text with a non-ASCII character anywhere in it is UTF-16 in the bundle.
        p = Path(d) / "utf16.js"
        for f in FIELDS:
            p.write_bytes(" ".join(x for x in FIELDS if x != f).encode() + "\u2014 ".encode("utf-16-le") + f.encode("utf-16-le"))
            code, _ = check(str(p))
            print(f"  {'ok  ' if code == 0 else 'FAIL'} {f} in UTF-16 only: exit {code}")
            bad += code != 0
        # npm's layout, as `claude` on PATH: the binary postinstall put in bin/,
        # bigger than any release so far, then the placeholder left there when
        # postinstall didn't run, beside the platform package it copies from.
        root = Path(d) / "lib/node_modules/@anthropic-ai/claude-code"
        native = root / "node_modules/@anthropic-ai/claude-code-linux-x64/claude"
        shim = Path(d) / "npm/claude"
        for made in (root / "bin", native.parent, shim.parent):
            made.mkdir(parents=True)
        for package in (root, native.parent):
            (package / "package.json").write_text('{"version": "9.8.7"}')
        exe = root / "bin/claude.exe"
        shim.symlink_to(exe)
        names = " ".join(FIELDS).encode()

        def on_path(name, want):
            old = os.environ.get("PATH")
            os.environ["PATH"] = str(shim.parent)
            try:
                code, msg = check(None)
            finally:
                os.environ["PATH"] = old or ""
            ok = code == want and "9.8.7" in msg
            print(f"  {'ok  ' if ok else 'FAIL'} {name}: exit {code}")
            return not ok

        exe.write_bytes(names)
        exe.chmod(0o755)
        os.truncate(exe, 1 << 30)  # sparse; the names are at the front
        bad += on_path("a 1 GiB binary is read, not skipped", 0)
        exe.write_bytes(b"echo not installed")
        native.write_bytes(names)
        bad += on_path("postinstall not run, the platform package is read", 0)
        native.write_bytes(b"nothing")
        bad += on_path("postinstall not run, and the fields gone", 1)
        # An empty PATH finds no claude: exit 2, never a pass.
        old = os.environ.get("PATH")
        os.environ["PATH"] = d
        try:
            code, _ = check(None)
        finally:
            os.environ["PATH"] = old or ""
        print(f"  {'ok  ' if code == 2 else 'FAIL'} no claude on PATH: exit {code}")
        bad += code != 2
    print("self-test " + ("passed" if not bad else f"FAILED ({bad})"))
    return 1 if bad else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--bundle")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    code, msg = check(args.bundle)
    print(msg, file=sys.stderr if code else sys.stdout)
    return code


if __name__ == "__main__":
    sys.exit(main())
