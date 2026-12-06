#!/usr/bin/env python3
"""Fail if a test run leaves files behind in TMPDIR or ~/Library/Preferences (ov-541).

On 14 Oct the owner's machine held 99,566 UUID-named test-suite plists in
~/Library/Preferences and about 685,000 `farcooler-*` entries in $TMPDIR. A
test that makes a defaults suite and never removes it, or a scratch directory
and never deletes it, passes every time, so nothing in a run noticed. This
notices.

  TMPDIR       The command runs with a private TMPDIR that this script makes, so
               every temp file the tests create (Rust `std::env::temp_dir()`,
               Swift `NSTemporaryDirectory()`) lands there and nowhere else.
               Anything of ours left in it afterwards is a leak, and another
               process (the owner's app, another lane) cannot cause a false one.
               Anything but a build tool's own scratch (`TemporaryDirectory.*`,
               `*.lock`, `swift-*`, `clang*`) is a test's.
  Whose it is  A leftover is a bare name like `.tmpFm8MJh`, which says nothing, so
               each Rust test gets a TMPDIR of its own inside the run's, and the
               report names the test (ov-1529). Cargo and nextest start every
               test binary through the target runner this script exports; it
               makes the folder, records whose it is and `exec`s the binary, so
               the PID and signals are the test's. What the test's children
               make, however late, lands in the same folder. Under `cargo test`
               one binary is one process, so the report names the binary. A
               runner the caller set is left alone, and then nothing is named.
  Preferences  A defaults domain named "x" lives in the real
               ~/Library/Preferences/x.plist, which cannot be redirected, and
               cfprefsd keeps writing it after the suite is "removed". Swift
               tests therefore make suites with `ScratchDefaults`, which keeps
               them in a folder under TMPDIR (a suite named by a full path lives
               at that path), so a test run writes no plist at all. This compares
               the folder before and after and flags a new plist with a UUID in
               its name (every test suite appends one). On CI, where nothing else
               runs, that is a failure. On a Mac that other runs share it is only
               a note, since a new plist is as likely another run's; set
               FC_LEAK_STRICT=1 to fail there too. cfprefsd writes a moment
               late, so it waits a few seconds before it decides.

  System temp  Foundation on macOS ignores $TMPDIR: `NSTemporaryDirectory()` and
               `FileManager.temporaryDirectory` ask the system for the user's
               temporary folder (`confstr(_CS_DARWIN_USER_TEMP_DIR)`, under
               /var/folders), whatever TMPDIR says. So a Swift test that leaves a
               folder leaves it there and the private TMPDIR above stays empty:
               the check passed every Swift run (ov-724; 186,000 entries by 23
               Oct). For a `swift` command this also compares that folder before
               and after and flags a new entry that is not a build tool's. Like
               the plists, on a Mac that other runs share a new entry may be
               another run's, so it is a note there and a failure on CI or with
               FC_LEAK_STRICT=1.

It only reports. It never deletes anything, and it never looks at a file that
was there before the run.

  ./scripts/test-leak-check.py -- cargo test -p farcooler-core
  ./scripts/test-leak-check.py -- swift test --package-path apps/shared/AgentKit
  ./scripts/test-leak-check.py --lint
  ./scripts/test-leak-check.py --self-test

`--lint` is the bypass rule read from the source, which holds on a busy Mac too:
a Swift test that calls `UserDefaults(suiteName:)` itself, instead of
`ScratchDefaults.suite`, fails, and so does a Rust test that names
`std::env::temp_dir()` (ov-552), since a directory made there is one more thing
a test must remember to remove: `farcooler_core::scratch::dir(_)` removes the
whole root when the process ends. A deliberate use carries a
`// leak-exempt: <reason>` comment on its line or the one above.

It also fails any Rust line under crates/ that names the system's temporary
folder by its path (ov-1693): Ubuntu 26.04's is a 16 GB tmpfs, under the
engine's build floor, so a test takes `farcooler_core::scratch::short(_)`, which
follows $TMPDIR. A path that is the subject (a recorded capture, the guard's
own rules) says so with `// tmp-exempt: <reason>`.
"""

import contextlib
import io
import os
import platform
import re
import uuid as _uuid
import shutil
import process_guard
import sys
import tempfile
import time

GRACE_SECONDS = 8
UUID = re.compile(r"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}")
# What a tool leaves in a TMPDIR of its own: not a test's. Each entry, and why:
#   TemporaryDirectory.*   SwiftPM's scratch folders, left by `swift test`/`swift build`.
#   swift-, clang          the Swift and clang drivers' scratch files.
#   com.apple.*, .com.apple.*, xcrun_   Apple tools' (xcrun, system services).
#   .DS_Store              Finder.
#   cryptex.personalize.*, cryptex_personalized_manifest.*   macOS's own
#                          daemons personalizing a simulator runtime's cryptex
#                          while the run is going: the system's, seen on CI's
#                          runner in the first run that watched this folder (ov-724).
#   *.lock                 SwiftPM's package and workspace locks, named by path.
#   .psub.*                fish's `psub` (process substitution) files, from the
#                          login shell the tests' panes run when a pane is killed
#                          before its shell cleans up (observed in the Rust run).
#                          The Rust tests' panes run /bin/sh now (ov-547), so this
#                          is a Swift test's pane.
NOISE = re.compile(r"^(TemporaryDirectory\.|swift-|clang|com\.apple\.|xcrun_|\.DS_Store$|\.com\.apple\.|\.psub\.|cryptex[._]personali[sz]e)|\.lock$")


def preferences_dir():
    return os.environ.get("FC_LEAK_PREFERENCES") or os.path.expanduser("~/Library/Preferences")


def plists():
    """Every plist in the preferences folder (a folder that is not there holds none)."""
    try:
        return {n for n in os.listdir(preferences_dir()) if n.endswith(".plist")}
    except OSError:
        return set()


def new_plists(before):
    return sorted(n for n in plists() - before if UUID.search(n))


def runner_variable():
    """The variable Cargo and nextest read this host's target runner from."""
    machine = {"arm64": "aarch64", "AMD64": "x86_64"}.get(platform.machine(), platform.machine())
    system = "apple-darwin" if sys.platform == "darwin" else "unknown-linux-gnu"
    return f"CARGO_TARGET_{machine}_{system}_RUNNER".upper().replace("-", "_")


RUNNER_NAME = "fcl-test-runner.sh"
# `exec` keeps the PID and the signals the test runner's. Listing is not a test.
# macOS drops DYLD_* when /bin/sh starts, and nextest passes a copy for a
# wrapper like this one to put back.
RUNNER = r'''#!/bin/sh
if [ -n "${NEXTEST_DYLD_FALLBACK_LIBRARY_PATH:-}" ]; then
  export DYLD_FALLBACK_LIBRARY_PATH="$NEXTEST_DYLD_FALLBACK_LIBRARY_PATH"
fi
case " $* " in *" --list "*) exec "$@" ;; esac
name=$$
while [ -e "$FC_LEAK_BASE/$name" ]; do name=${name}_; done
if mkdir "$FC_LEAK_BASE/$name" 2>/dev/null; then
  if [ -n "${NEXTEST_TEST_NAME:-}" ]; then
    who="test ${NEXTEST_BINARY_ID:-} $NEXTEST_TEST_NAME"
  else
    who="`printf '%s' "$*" | tr '\t\n' '  ' | cut -c1-300`"
    who="\`$who\`"
  fi
  printf '%s\t%s\n' "$name" "$who" >> "$FC_LEAK_OWNERS"
  TMPDIR="$FC_LEAK_BASE/$name/"
  export TMPDIR
fi
exec "$@"
'''


def own_folders(owners):
    """{folder name: who it was made for}, as the runner has recorded so far."""
    if not owners:
        return {}
    try:
        with open(owners, encoding="utf-8", errors="replace") as f:
            return dict(line.rstrip("\n").split("\t", 1) for line in f if "\t" in line)
    except OSError:
        return {}


def listing(base, owners=None):
    """(name, path, who) for each entry of the run's TMPDIR, looking into the tests' own folders.

    `who` is None for an entry made outside every test's folder."""
    mine = own_folders(owners)
    found = []
    for folder, who in [(base, None)] + [(os.path.join(base, n), w) for n, w in mine.items()]:
        try:
            names = os.listdir(folder)
        except OSError:
            continue
        found += [(n, os.path.join(folder, n), who) for n in names if not (folder == base and n in mine)]
    return sorted(found, key=lambda e: (e[0], e[2] or ""))


def left_in(base, owners=None):
    return [e for e in listing(base, owners) if not NOISE.search(e[0])]


def tool_scratch(base, owners=None):
    """The names under `base` that `NOISE` lets pass."""
    return [e[0] for e in listing(base, owners) if NOISE.search(e[0])]


def holds(path, limit=12):
    """Up to `limit` paths inside a leftover folder: often enough to see what made it."""
    inside = []
    for folder, dirs, files in os.walk(path):
        dirs.sort()
        shown = sorted(files) + [d + os.sep for d in dirs if not os.listdir(os.path.join(folder, d))]
        inside += [os.path.relpath(os.path.join(folder, n), path) + (os.sep if n.endswith(os.sep) else "") for n in shown]
        if len(inside) > limit:
            return inside[:limit] + ["..."]
    return inside


def utc_timestamp(timestamp):
    seconds = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(timestamp))
    return f"{seconds}.{int(timestamp % 1 * 1000):03d}Z"


def describe(entry, attributing):
    """The report's lines for one leftover in TMPDIR."""
    name, path, who = entry
    if who:
        line = f"{name}  made by {who}"
    elif attributing:
        line = f"{name}  made outside every test's own folder"
    else:
        line = name
    try:
        stat = os.lstat(path)
    except OSError:
        return [line]
    birth = getattr(stat, "st_birthtime", None)
    made = utc_timestamp(birth) if birth is not None else "an unknown time"
    lines = [line, f"  created {made}, last changed {utc_timestamp(stat.st_mtime)}"]
    if os.path.isdir(path) and not os.path.islink(path):
        try:
            inside = holds(path)
        except OSError:
            return lines
        lines.append("  holds: " + (", ".join(inside) if inside else "nothing"))
    return lines


def system_temp():
    """The user's real temporary folder on macOS, which Foundation uses whatever TMPDIR says; None elsewhere.

    FC_LEAK_SYSTEM_TEMP names a folder to use instead; the self-test points it
    at a private scratch folder so a sibling lane's entries in the real one
    cannot reach its cases (ov-824)."""
    override = os.environ.get("FC_LEAK_SYSTEM_TEMP")
    if override:
        return os.path.realpath(override)
    if sys.platform != "darwin":
        return None
    try:
        import ctypes
        import ctypes.util

        libc = ctypes.CDLL(ctypes.util.find_library("c"))
        buffer = ctypes.create_string_buffer(1024)
        # _CS_DARWIN_USER_TEMP_DIR, which Python's os.confstr does not name.
        if not libc.confstr(65537, buffer, len(buffer)):
            return None
        return os.path.realpath(buffer.value.decode())
    except (OSError, AttributeError, UnicodeDecodeError):
        return None


def entries(folder):
    try:
        return set(os.listdir(folder))
    except (OSError, TypeError):
        return set()


def new_system_entries(folder, before):
    """Entries a test left in the system temp folder during the run: only UUID-named ones.

    macOS's own daemons write there too while a run goes (cryptex
    personalization, duetexpertd, more each OS release), so a deny-list never
    converges (ov-724). Every scratch helper a test uses names its folder with a
    UUID (`ScratchDirectory.make`, `ScratchDefaults.suite`), as the plist arm
    already relies on, so that is what marks a test's leftover here."""
    return sorted(n for n in entries(folder) - before if UUID.search(n) and not NOISE.search(n))


def is_swift(command):
    # The partition experiment launches Swift in child processes; snapshot
    # system temp once around their union, not once per overlapping child.
    return any(os.path.basename(word) in ("swift", "macos-test-partitions.py") for word in command)


def is_strict():
    """Whether a new system temp entry or plist fails the run, not just a note.

    CI and FC_LEAK_STRICT=1 make it so. FC_LEAK_SHARED=1 says the Mac is shared
    even though CI is set (scripts/lane-gate.py sets CI=true for the tests'
    sake, and runs on a Mac where sibling lanes run Swift tests at the same
    time, so their UUID-named leftovers land in the same folder, ov-802). An
    explicit FC_LEAK_STRICT=1 still wins. The private TMPDIR arm is not
    affected: nothing but this run can write there.
    """
    if os.environ.get("FC_LEAK_STRICT"):
        return True
    return bool(os.environ.get("CI")) and not os.environ.get("FC_LEAK_SHARED")


def leaks(base, before, grace=GRACE_SECONDS, system=None, owners=None):
    """(temp entries, new plists, whether the plists fail the run, new system temp entries) after `grace` seconds.

    `system` is (folder, names before) for a Swift run on macOS, else None.
    """
    deadline = time.time() + grace
    strict = is_strict()
    while True:
        temp, prefs = left_in(base, owners), new_plists(before)
        sys_new = new_system_entries(*system) if system else []
        if not (temp or prefs or sys_new) or time.time() >= deadline:
            return temp, prefs, strict, sys_new
        time.sleep(0.25)


def report(temp, prefs, sys_new=(), sys_folder="", attributing=False):
    for title, names, where in (
        ("temp entries", temp, "TMPDIR"),
        ("temp entries", list(sys_new), f"{sys_folder} (the system temporary folder, which Swift uses instead of TMPDIR)"),
        ("preference plists", prefs, preferences_dir()),
    ):
        if not names:
            continue
        print(f"test-leak-check: the run left {len(names)} {title} in {where}:", file=sys.stderr)
        for name in names[:40]:
            for line in describe(name, attributing) if isinstance(name, tuple) else [name]:
                print(f"  {line}", file=sys.stderr)
        if len(names) > 40:
            print(f"  ... and {len(names) - 40} more", file=sys.stderr)
    print(
        "test-leak-check: a test must remove what it makes. Swift: a defaults suite from "
        "`ScratchDefaults.suite(_:)`, a directory from `ScratchDirectory.make(_:)`. "
        "Rust: a directory from `farcooler_core::scratch::dir(_:)`.",
        file=sys.stderr,
    )


SUITE = re.compile(r"\b(NS)?UserDefaults\s*(\.\s*init)?\s*\(\s*suiteName\b")


def lint(root):
    """Swift test files under `root` that make a defaults suite without ScratchDefaults.

    The whole file is read, so a call broken over lines or written `.init(` is
    seen; comments are blanked first, so a mention in one is not. `.claude` (other
    lanes' worktrees) and build folders are skipped.
    """
    bad = []
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in (".build", ".git", ".claude", "target", "node_modules", "DerivedData")]
        if not any(p == "Tests" or p.endswith("Tests") for p in folder.split(os.sep)):
            continue
        for name in files:
            if not name.endswith(".swift") or name == "ScratchDefaults.swift":
                continue
            path = os.path.join(folder, name)
            with open(path, encoding="utf-8", errors="replace") as f:
                text = f.read()
            text = re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group(0)), text, flags=re.S)
            text = re.sub(r"//[^\n]*", "", text)
            for m in SUITE.finditer(text):
                bad.append(f"{os.path.relpath(path, root)}:{text.count(chr(10), 0, m.start()) + 1}")
    return bad


TEMP_DIR = re.compile(r"\btemp_dir\s*\(\s*\)")
RUST_SKIP = (".build", ".git", ".claude", "target", "node_modules", "DerivedData", "examples")
EXEMPT = "leak-exempt:"


def blank_comments(text):
    """`text` with Rust comments blanked, line numbers kept."""
    text = re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group(0)), text, flags=re.S)
    return re.sub(r"//[^\n]*", "", text)


def rust_test_start(path, text):
    """The line (1-based) where `path`'s test code starts, or None for none.

    A file under a `tests` folder, or named `tests.rs`, `*_tests.rs` or
    `*_test.rs`, is test code from line 1; any other file from its first
    `#[cfg(test)]` that opens a module.
    """
    name = os.path.basename(path)
    if "tests" in path.split(os.sep)[:-1] or name == "tests.rs" or name.endswith(("_tests.rs", "_test.rs")):
        return 1
    m = re.search(r"(?m)^#\[cfg\(test\)\]\s*(?:#\[[^\n]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?mod\b", text)
    return text.count("\n", 0, m.start()) + 1 if m else None


def lint_rust(root):
    """Rust test code under `root` that names `temp_dir()`, as `path:line`."""
    bad = []
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in RUST_SKIP]
        for name in files:
            if not name.endswith(".rs"):
                continue
            path = os.path.join(folder, name)
            with open(path, encoding="utf-8", errors="replace") as f:
                raw = f.read()
            start = rust_test_start(os.path.relpath(path, root), raw)
            if start is None:
                continue
            raw_lines = raw.split("\n")
            for number, line in enumerate(blank_comments(raw).split("\n"), 1):
                if number < start or not TEMP_DIR.search(line):
                    continue
                if EXEMPT in raw_lines[number - 1] or (number > 1 and EXEMPT in raw_lines[number - 2]):
                    continue
                bad.append(f"{os.path.relpath(path, root)}:{number}")
    return bad


WIRING = (
    (".github/workflows/ci.yml", re.compile(r"test-leak-check\.py -- .*cargo (test|nextest run( --profile \S+)?) (?:--workspace|--no-fail-fast --archive-file)"), "the Rust workspace test"),
    ("apps/macos/test.sh", re.compile(r"test-leak-check\.py -- swift test --package-path apps/shared/AgentKit"), "the AgentKit test"),
    ("apps/macos/test.sh", re.compile(r'test-leak-check\.py -- .*swift test "\$@"'), "the Mac tests"),
    # The nightly perf runs are `swift test` too (ov-724), each its own run.
    (".github/workflows/nightly.yml", re.compile(r"test-leak-check\.py -- swift test --package-path apps/shared/AgentKit --filter AgentRowBudgetTests"), "the nightly AgentKit row budgets"),
    (".github/workflows/nightly.yml", re.compile(r"test-leak-check\.py -- swift test --filter 'ConversationScrollTests"), "the nightly Mac scrolling test"),
    (".github/workflows/nightly.yml", re.compile(r"test-leak-check\.py -- swift test --filter 'TranscriptJumpTests'"), "the nightly Mac scroll jumps test"),
    (".github/workflows/nightly.yml", re.compile(r"test-leak-check\.py -- swift test --filter 'NativeStreamingStallTests'"), "the nightly Mac streaming test"),
)


def wiring(root):
    """The test runs that must go through this script, and do not."""
    missing = []
    for path, pattern, what in WIRING:
        try:
            with open(os.path.join(root, path), encoding="utf-8") as f:
                text = f.read()
        except OSError:
            text = ""
        # A commented-out step is no step: YAML and shell comments go first,
        # whole-line or trailing (a `#` after whitespace).
        text = re.sub(r"(?m)(^|\s)#.*$", r"\1", text)
        if not pattern.search(text):
            missing.append(f"{path}: {what} no longer runs under scripts/test-leak-check.py")
    return missing


# `/tmp`, `/private/tmp` or `/var/tmp` at the start of a path. Not
# `$SCRATCH/tmp`, `{dir}/tmp` or `~/tmp`, which are somebody else's folder.
# After a `\t` or `\n` in a string a path starts too.
TMP_PATH = re.compile(r"(?:(?<![\w.$}\-])(?<!(?<!\w)~)|(?<=\\[ntr0]))(?:/private)?(?:/var)?/tmp(?![\w-])")
TMP_EXEMPT = "tmp-exempt:"


def lint_tmp(root):
    """Rust lines under `root`/crates that name the system temporary folder, as `path:line`.

    Only a line that is all comment is skipped: finding where a trailing comment
    starts means reading Rust's strings, and a miss would let a path through.
    """
    bad = []
    for folder, dirs, files in os.walk(os.path.join(root, "crates")):
        dirs[:] = [d for d in dirs if d not in (".build", ".git", "target", "node_modules")]
        for name in files:
            if not name.endswith(".rs"):
                continue
            path = os.path.join(folder, name)
            with open(path, encoding="utf-8", errors="replace") as f:
                lines = f.read().split("\n")
            for number, line in enumerate(lines, 1):
                if line.lstrip().startswith("//") or not TMP_PATH.search(line):
                    continue
                if TMP_EXEMPT in line or (number > 1 and TMP_EXEMPT in lines[number - 2]):
                    continue
                bad.append(f"{os.path.relpath(path, root)}:{number}")
    return sorted(bad)


def run_lint(root, check_wiring=False):
    for line in wiring(root) if check_wiring else []:
        print(line + " (ov-541)", file=sys.stderr)
    bad = lint(root)
    for place in bad:
        print(f"{place}: `UserDefaults(suiteName:)` in a test; use `ScratchDefaults.suite(_:)`, which keeps it out of ~/Library/Preferences (ov-541)", file=sys.stderr)
    rust = lint_rust(root)
    for place in rust:
        print(f"{place}: `temp_dir()` in a Rust test; use `farcooler_core::scratch::dir(_)`, which is removed when the process ends, or say why with `// leak-exempt: <reason>` (ov-552)", file=sys.stderr)
    fixed = lint_tmp(root)
    for place in fixed:
        print(f"{place}: the system temporary folder by its path; use `farcooler_core::scratch::short(_)`, which follows $TMPDIR, or say why with `// tmp-exempt: <reason>` (ov-1693)", file=sys.stderr)
    return 1 if bad or rust or fixed or (check_wiring and wiring(root)) else 0


def in_memory(folder, mounts="/proc/mounts"):
    """Whether `folder` is a mount held in memory. False where there is no mount table (macOS)."""
    try:
        with open(mounts) as f:
            fields = [line.split() for line in f]
    except OSError:
        return False
    kinds = [row[2] for row in fields if len(row) > 2 and row[1] == folder]
    return bool(kinds) and kinds[-1] in ("tmpfs", "ramfs")


def temp_root(mounts="/proc/mounts"):
    """Where a run's private TMPDIR goes: short, for Unix sockets, and on disk.

    /tmp, unless it is held in memory, as Ubuntu 26.04's is: tests then see a
    16 GB disk. Not /var/tmp there, since the runner refuses a repository under
    /var. FC_TEST_TMP_ROOT names a folder instead.
    """
    named = os.environ.get("FC_TEST_TMP_ROOT")
    root = named or (os.path.expanduser("~/.cache/fct") if in_memory("/tmp", mounts) else "/tmp")
    os.makedirs(root, exist_ok=True)
    return root


def run(command, grace=GRACE_SECONDS):
    root = temp_root()
    base = tempfile.mkdtemp(prefix="fcl-", dir=root)
    before = plists()
    folder = system_temp() if is_swift(command) else None
    system = (folder, entries(folder)) if folder and folder != os.path.realpath(base) else None
    # A trailing slash, as the system's own temporary directory has: code that
    # joins with `NSTemporaryDirectory() + "name"` relies on it.
    env = dict(os.environ, TMPDIR=base + os.sep)
    # Outside TMPDIR, so the runner and its records are not leftovers. Cargo
    # splits the variable at spaces, so the path must have none.
    meta = tempfile.mkdtemp(prefix="fcl-meta-", dir=root)
    owners = None
    try:
        variable = runner_variable()
        # An outer run's runner is replaced, so this run's tests land in this run's folder.
        if env.get(variable, "").endswith(RUNNER_NAME) or variable not in env:
            runner = os.path.join(meta, RUNNER_NAME)
            owners = os.path.join(meta, "owners")
            with open(runner, "w") as f:
                f.write(RUNNER)
            os.chmod(runner, 0o755)
            env.update({variable: runner, "FC_LEAK_BASE": base, "FC_LEAK_OWNERS": owners})
        # CI nests the tmux checker here. Its lifetime pipe alone cannot
        # notice this outer wrapper dying while that checker is still alive.
        rc = process_guard.run(command, env=env, check_leaks=True).returncode
        temp, prefs, strict, sys_new = leaks(base, before, grace, system, owners)
        if sys_new and not strict:
            print(
                f"test-leak-check: note: {len(sys_new)} new entries appeared in {folder}, which another run on this Mac "
                f"may have made (CI and FC_LEAK_STRICT=1 fail on them): {', '.join(sys_new[:3])}{' ...' if len(sys_new) > 3 else ''}",
                file=sys.stderr,
            )
            sys_new = []
        if prefs and not strict:
            print(
                f"test-leak-check: note: {len(prefs)} new plists appeared in {preferences_dir()}, "
                f"which another run on this Mac may have made (CI and FC_LEAK_STRICT=1 fail on them): "
                f"{', '.join(prefs[:3])}{' ...' if len(prefs) > 3 else ''}",
                file=sys.stderr,
            )
            prefs = []
        # What it let pass as a tool's own scratch, so the next CI log shows
        # which of the NOISE patterns match anything and the broad ones
        # (`swift-`, `clang`, `*.lock`) can be tightened to what they match.
        passed = tool_scratch(base, owners)
        if passed:
            print(f"test-leak-check: note: ignored {len(passed)} entries as a build tool's scratch: {', '.join(passed[:40])}{' ...' if len(passed) > 40 else ''}")
        if temp or prefs or sys_new:
            report(temp, prefs, sys_new, folder, attributing=bool(own_folders(owners)))
            if rc == 0:
                # Last, so it is what a reader of a failed step sees: a FLAKY line above reads as the cause (ov-1517).
                print(
                    "test-leak-check: FAILED on leftovers alone: the command passed (exit 0). If a test above is "
                    "marked FLAKY, its rerun passed and it did not fail this run.",
                    file=sys.stderr,
                )
            return rc or 1
        print("test-leak-check: the run left nothing in TMPDIR or the preferences folder.")
        return rc
    finally:
        shutil.rmtree(base, ignore_errors=True)
        shutil.rmtree(meta, ignore_errors=True)


def self_test():
    """Show it red for each kind of leak and green for none, on a scratch preferences folder."""
    scratch = tempfile.mkdtemp(prefix="fc-leak-selftest-")
    prefs = os.path.join(scratch, "prefs")
    os.mkdir(prefs)
    os.environ["FC_LEAK_PREFERENCES"] = prefs
    system_dir = os.path.join(scratch, "systemtmp")
    os.mkdir(system_dir)
    os.environ["FC_LEAK_SYSTEM_TEMP"] = system_dir
    uuid = "0A1B2C3D-0000-4000-8000-000000000001"
    failures = []
    if not is_swift([sys.executable, "/repo/scripts/macos-test-partitions.py", "--out", "/tmp/result"]):
        failures.append("the partition runner must snapshot Swift's system temp folder")

    def case(name, script, expect_rc):
        rc = run([sys.executable, "-c", script], grace=0.5)
        if (rc != 0) != (expect_rc != 0):
            failures.append(f"{name}: exit {rc}, wanted {'non-zero' if expect_rc else 'zero'}")

    # The failure says when the leftovers are its only cause, and never when the command failed too (ov-1517).
    leave_file = "import os; open(os.path.join(os.environ['TMPDIR'],'ov1517'),'w').close()"
    for name, script, want in (("passes and leaks", leave_file, True),
                               ("fails and leaks", leave_file + "; raise SystemExit(3)", False)):
        said = io.StringIO()
        with contextlib.redirect_stderr(said):
            run([sys.executable, "-c", script], grace=0.5)
        if ("FAILED on leftovers alone" in said.getvalue()) != want:
            failures.append(f"a command that {name}: wrong leftovers-alone line in {said.getvalue()!r}")

    # Whose leftover it is (ov-1529). The command plays cargo: it starts each
    # "test" through the runner this script exports, as `cargo nextest` does.
    def as_cargo(tests):
        return (
            "import os, subprocess, sys\n"
            f"runner = os.environ.get({runner_variable()!r}, '').split()\n"
            f"for binary_id, name, body in {tests!r}:\n"
            "    env = dict(os.environ, NEXTEST_BINARY_ID=binary_id, NEXTEST_TEST_NAME=name)\n"
            "    subprocess.run(runner + [sys.executable, '-c', body, name, '--exact'], env=env, check=True)\n"
            # Cargo is still running other tests when a late child writes.
            "import time; time.sleep(0.6)\n"
        )

    make = "import tempfile; d = tempfile.mkdtemp(prefix='.tmp'); open(d + '/planted-inside', 'w').close(); print(d)"
    tidy = "import tempfile, os; os.rmdir(tempfile.mkdtemp(prefix='.tmp'))"
    # A child that outlives its test and writes late still has that test's TMPDIR.
    late = ("import subprocess, sys; subprocess.Popen([sys.executable, '-c', "
            "\"import os, time; time.sleep(0.2); open(os.path.join(os.environ['TMPDIR'], 'late'), 'w').close()\"])")
    saved_runner = os.environ.pop(runner_variable(), None)
    for what, tests, want_rc, wanted, unwanted in (
        ("a test that leaves a folder",
         [("crate::bin", "mod::tidy_one", tidy), ("crate::bin", "mod::leaky_one", make)],
         1, ["made by test crate::bin mod::leaky_one", "planted-inside"], ["tidy_one"]),
        ("a test whose child writes after it ended", [("crate::bin", "mod::late_writer", late)],
         1, ["late  made by test crate::bin mod::late_writer"], []),
        ("tests that clean up", [("crate::bin", "mod::tidy_one", tidy)], 0, [], ["made by"]),
        ("a test with no nextest names, as under cargo test", [("", "", make)], 1, ["made by `", " -c "], []),
    ):
        said = io.StringIO()
        with contextlib.redirect_stderr(said):
            rc = run([sys.executable, "-c", as_cargo(tests)], grace=1.5)
        text = said.getvalue()
        if (rc != 0) != bool(want_rc) or any(w not in text for w in wanted) or any(w in text for w in unwanted):
            failures.append(f"{what}: exit {rc}, said {text!r}")
    # The system reuses process ids, so a test can find its folder's name taken.
    # Its TMPDIR must still hold only what the daemon takes in a stand-in path
    # (`stand_in_program`): letters, digits and `/._-`. `exec` keeps the id.
    body = ("import os, re, sys; os.rmdir(os.path.join(os.environ['FC_LEAK_BASE'], str(os.getpid()))); "
            "sys.exit(0 if re.fullmatch(r'[A-Za-z0-9/._-]+', os.environ['TMPDIR']) else 5)")
    case("a reused process id still gives a plain TMPDIR",
         "import os, subprocess, sys\n"
         "subprocess.run(['/bin/sh', '-c', 'mkdir \"$FC_LEAK_BASE/$$\" && exec \"$0\" \"$@\"', "
         f"os.environ[{runner_variable()!r}], sys.executable, '-c', {body!r}], check=True)\n", 0)
    # A runner the caller already set is theirs.
    os.environ[runner_variable()] = "env"
    case("a caller's own runner is kept",
         f"import os; raise SystemExit(0 if os.environ[{runner_variable()!r}] == 'env' else 4)", 0)
    del os.environ[runner_variable()]
    if saved_runner is not None:
        os.environ[runner_variable()] = saved_runner

    clean = "import os; d=os.path.join(os.environ['TMPDIR'],'farcooler-x'); os.mkdir(d); os.rmdir(d)"
    case("a run that cleans up", clean, 0)
    case("a run that leaves a farcooler- directory",
         "import os; os.mkdir(os.path.join(os.environ['TMPDIR'],'farcooler-route-1'))", 1)
    case("a run that leaves a file of its own",
         "import os; open(os.path.join(os.environ['TMPDIR'],'ov519-1'),'w').close()", 1)
    plist = os.path.join(prefs, "ov113-" + uuid + ".plist")
    leave = f"open({plist!r},'w').close()"
    ci = os.environ.pop("CI", None)
    strict = os.environ.pop("FC_LEAK_STRICT", None)
    shared = os.environ.pop("FC_LEAK_SHARED", None)
    case("a new UUID plist, on a Mac others share", leave, 0)
    os.remove(plist)
    os.environ["FC_LEAK_STRICT"] = "1"
    case("a new UUID plist, strict", leave, 1)
    case("a run that makes a UUID plist and removes it", "import os; " + leave + f"; os.remove({plist!r})", 0)
    case("a run that touches a plist with no UUID",
         f"open({os.path.join(prefs, 'com.example.app.plist')!r},'w').close()", 0)
    del os.environ["FC_LEAK_STRICT"]
    os.environ["CI"] = "1"
    case("a new UUID plist, on CI", leave, 1)
    os.remove(plist)
    os.environ["FC_LEAK_SHARED"] = "1"
    case("a new UUID plist, on CI but a shared Mac", leave, 0)
    os.remove(plist)
    os.environ["FC_LEAK_STRICT"] = "1"
    case("a new UUID plist, shared Mac but strict asked for", leave, 1)
    os.remove(plist)
    del os.environ["FC_LEAK_STRICT"], os.environ["FC_LEAK_SHARED"]
    del os.environ["CI"]
    for key, value in (("CI", ci), ("FC_LEAK_STRICT", strict), ("FC_LEAK_SHARED", shared)):
        if value is not None:
            os.environ[key] = value
    # gh's device id no longer gets a pass (ov-552): a test daemon's gh is inert
    # (`gh_inert.rs`), so a `.tmp` directory holding it is a leak like any other.
    case("gh's state in a recreated .tmp directory",
         "import os; d=os.path.join(os.environ['TMPDIR'],'.tmpAbC123','.local','state','gh'); os.makedirs(d); open(os.path.join(d,'device-id'),'w').close()", 1)
    case("another file in a .tmp directory",
         "import os; d=os.path.join(os.environ['TMPDIR'],'.tmpAbC123'); os.makedirs(d); open(os.path.join(d,'x'),'w').close()", 1)
    # It says what a leftover held and when it was made, since it deletes it (ov-1539).
    said = io.StringIO()
    with contextlib.redirect_stderr(said):
        run([sys.executable, "-c", "import os; d=os.path.join(os.environ['TMPDIR'],'.tmpAbC123','sub'); "
             "os.makedirs(d); open(os.path.join(d,'held.sock'),'w').close()"], grace=0.5)
    shown = said.getvalue()
    # macOS exposes creation time through stat; Linux reports it as unknown.
    created = r"\S+Z" if hasattr(os.lstat(tempfile.gettempdir()), "st_birthtime") else "an unknown time"
    if not re.search(rf"\.tmpAbC123\n\s+created {created}, last changed \S+Z", shown) or "sub/held.sock" not in shown:
        failures.append(f"a leftover's contents and times are reported: {shown!r}")
    # A runner's own tmux config (ov-1091). The runner and its engine agents
    # write `farcooler-<install>.tmux.conf` into the TMPDIR they were started
    # with, which is never the private one a run gets: the Swift arm below
    # shows one appearing in the system temp folder mid-run is not counted.
    # The same file left in the run's TMPDIR, by a test or by a CLI a test
    # started, still fails it.
    conf = "farcooler-01a00995fd2f7f238b65ac553bd23298.tmux.conf"
    case("a run that leaves a runner-style tmux config in its TMPDIR",
         f"import os; open(os.path.join(os.environ['TMPDIR'],{conf!r}),'w').close()", 1)
    case("an unrelated temp file",
         "import os; open(os.path.join(os.environ['TMPDIR'],'clang-cache'),'w').close()", 0)
    # The command's own failure must come through even when it leaks nothing.
    if run([sys.executable, "-c", "raise SystemExit(3)"], grace=0.5) != 3:
        failures.append("a failing command's exit status was lost")

    # Foundation's temporary folder is not TMPDIR on macOS (ov-724): a `swift`
    # command that leaves an entry there fails, and one that removes it does not.
    folder = system_temp()
    if sys.platform == "darwin" and not folder:
        failures.append("the system temporary folder could not be found on macOS, so the Swift arm is untested")
    if folder:
        fake = os.path.join(scratch, "bin")
        os.makedirs(fake)
        leftover = os.path.join(folder, f"fc-leak-selftest-{_uuid.uuid4()}")
        daemon = os.path.join(folder, f"fc-leak-daemon-{os.getpid()}")
        runner_conf = os.path.join(folder, conf)
        for name, body, want in (
            ("a Swift run that leaves a folder in the system temp folder", f"mkdir {leftover}", 1),
            ("a Swift run that removes what it made there", f"mkdir {leftover} && rmdir {leftover}", 0),
            ("a system daemon's entry with no UUID in the system temp folder", f"mkdir {daemon}", 0),
            ("a runner's tmux config appearing in the system temp folder mid-run, strict", f"touch {runner_conf}", 0),
        ):
            with open(os.path.join(fake, "swift"), "w") as f:
                f.write("#!/bin/sh\n" + body + "\n")
            os.chmod(os.path.join(fake, "swift"), 0o755)
            os.environ["FC_LEAK_STRICT"] = "1"
            rc = run([os.path.join(fake, "swift"), "test"], grace=0.5)
            del os.environ["FC_LEAK_STRICT"]
            if (rc != 0) != bool(want):
                failures.append(f"{name}: exit {rc}, wanted {'non-zero' if want else 'zero'}")
            shutil.rmtree(leftover, ignore_errors=True)
            shutil.rmtree(daemon, ignore_errors=True)
            if os.path.exists(runner_conf):
                os.remove(runner_conf)
        # Off CI and not strict, a shared Mac only gets a note.
        with open(os.path.join(fake, "swift"), "w") as f:
            f.write(f"#!/bin/sh\nmkdir {leftover}\n")
        saved = {k: os.environ.pop(k, None) for k in ("CI", "FC_LEAK_STRICT")}
        rc = run([os.path.join(fake, "swift"), "test"], grace=0.5)
        for k, v in saved.items():
            if v is not None:
                os.environ[k] = v
        shutil.rmtree(leftover, ignore_errors=True)
        if rc != 0:
            failures.append("a Swift run's new system temp entry failed a shared Mac's run")
        # CI=true with FC_LEAK_SHARED=1 (lane-gate on a busy Mac) is also a note,
        # and FC_LEAK_STRICT=1 on top of it fails again.
        for strict_on, want in ((False, 0), (True, 1)):
            env_set = {"CI": "true", "FC_LEAK_SHARED": "1", **({"FC_LEAK_STRICT": "1"} if strict_on else {})}
            os.environ.update(env_set)
            rc = run([os.path.join(fake, "swift"), "test"], grace=0.5)
            for k in env_set:
                del os.environ[k]
            shutil.rmtree(leftover, ignore_errors=True)
            if (rc != 0) != bool(want):
                failures.append(f"CI with FC_LEAK_SHARED{' and FC_LEAK_STRICT' if strict_on else ''}: exit {rc}, wanted {'non-zero' if want else 'zero'}")
        for k, v in saved.items():
            if v is not None:
                os.environ[k] = v

    tree = os.path.join(scratch, "tree", "Tests", "XTests")
    os.makedirs(tree)
    with open(os.path.join(tree, "A.swift"), "w") as f:
        f.write('let d = ScratchDefaults.suite("a")\n')
    if run_lint(os.path.join(scratch, "tree")) != 0:
        failures.append("the lint flagged a test that uses ScratchDefaults")
    with open(os.path.join(tree, "B.swift"), "w") as f:
        f.write('let d = UserDefaults(suiteName: "b")\n')
    if run_lint(os.path.join(scratch, "tree")) == 0:
        failures.append("the lint missed a test that makes its own suite")

    for bypass in ('let d = UserDefaults.init(suiteName: "b")', 'let d = UserDefaults (\n    suiteName: "b")',
                   'let d = NSUserDefaults(suiteName: "b")'):
        with open(os.path.join(tree, "B.swift"), "w") as f:
            f.write(bypass + "\n")
        if run_lint(os.path.join(scratch, "tree")) == 0:
            failures.append(f"the lint missed {bypass!r}")
    with open(os.path.join(tree, "B.swift"), "w") as f:
        f.write('// never UserDefaults(suiteName: "x") here\nlet d = 1\n')
    if run_lint(os.path.join(scratch, "tree")) != 0:
        failures.append("the lint flagged a comment")
    # The wiring: a tree with none of the wrapped runs is red, and so is a tree
    # where one line lost the wrapper.
    if not wiring(os.path.join(scratch, "tree")):
        failures.append("the wiring check passed a tree with no wrapped runs")
    # A wrapped run that is only a comment is no run, and a profile is fine.
    wired = os.path.join(scratch, "wired")
    os.makedirs(os.path.join(wired, ".github", "workflows"))
    os.makedirs(os.path.join(wired, "apps", "macos"))
    with open(os.path.join(wired, "apps", "macos", "test.sh"), "w") as f:
        f.write("./scripts/test-leak-check.py -- swift test --package-path apps/shared/AgentKit\n"
                './scripts/test-leak-check.py -- swift test "$@"\n')
    with open(os.path.join(wired, ".github", "workflows", "nightly.yml"), "w") as f:
        f.write("test-leak-check.py -- swift test --package-path apps/shared/AgentKit --filter AgentRowBudgetTests\n"
                "test-leak-check.py -- swift test --filter 'ConversationScrollTests/(a|b)'\n"
                "test-leak-check.py -- swift test --filter 'TranscriptJumpTests'\n"
                "test-leak-check.py -- swift test --filter 'NativeStreamingStallTests'\n")
    for body, red in (
        ("      # - run: ./scripts/test-leak-check.py -- cargo nextest run --workspace\n", True),
        ("      - run: ./scripts/test-leak-check.py -- cargo nextest run --profile ci --workspace\n", False),
    ):
        with open(os.path.join(wired, ".github", "workflows", "ci.yml"), "w") as f:
            f.write(body)
        if bool(wiring(wired)) != red:
            failures.append(f"the wiring check read {body.strip()!r} wrong")

    # The Rust arm (ov-552). Test code by its place, and not other code; a
    # comment, an exemption and a name that only looks alike pass.
    rust = os.path.join(scratch, "rust")
    for rel, body, red in (
        ("crates/x/tests/t.rs", "let d = std::env::temp_dir();\n", True),
        ("crates/x/src/a_tests.rs", "let d = std::env::temp_dir ( );\n", True),
        ("crates/x/src/tests.rs", "let d = temp_dir().join(\"x\");\n", True),
        ("crates/x/src/lib.rs", "fn f() { let d = std::env::temp_dir(); }\n", False),
        ("crates/x/src/lib.rs", "#[cfg(test)]\nmod tests {\n    fn f() { let d = std::env::temp_dir(); }\n}\n", True),
        ("crates/x/src/lib.rs", "fn f() { let d = std::env::temp_dir(); }\n#[cfg(test)]\nmod tests {\n}\n", False),
        ("crates/x/src/lib.rs", "#[cfg(test)]\nmod tests {\n    // never temp_dir() here\n    /* temp_dir() */\n}\n", False),
        ("crates/x/src/lib.rs", "#[cfg(test)]\nmod tests {\n    // leak-exempt: kept on purpose\n    fn f() { let d = std::env::temp_dir(); }\n}\n", False),
        ("crates/x/src/lib.rs", "#[cfg(test)]\nmod tests {\n    fn f() { let d = std::env::temp_dir(); } // leak-exempt: why\n}\n", False),
        ("crates/x/src/lib.rs", "#[cfg(test)]\nmod tests {\n    fn f() { let d = tempfile::tempdir(); let e = my_temp_dir_name(); }\n}\n", False),
        ("crates/x/examples/e.rs", "let d = std::env::temp_dir();\n", False),
    ):
        shutil.rmtree(rust, ignore_errors=True)
        os.makedirs(os.path.dirname(os.path.join(rust, rel)))
        with open(os.path.join(rust, rel), "w") as f:
            f.write(body)
        if bool(lint_rust(rust)) != red:
            failures.append(f"the Rust lint read {rel} {body!r} wrong (wanted {'red' if red else 'green'})")

    # The fixed-path arm (ov-1693): any Rust under crates/, test or not.
    fixed = os.path.join(scratch, "fixed")
    slash = "/" + "tmp"
    for body, red in (
        (f'let d = tempdir_in("{slash}");\n', True),
        (f'let p = Path::new("{slash}/h.sock");\n', True),
        (f'let p = "/private{slash}/x";\n', True),
        (f'let p = "/var{slash}/x";\n', True),
        (f'run("touch {slash}/x");\n', True),
        (f'let listed = "a\\t{slash}/s";\n', True),
        (f'let pasted = b"\\x1b[200~{slash}/a.png";\n', True),
        (f'let u = "http://x"; let p = "{slash}";\n', True),
        (f'    // under {slash} on a Mac\n', False),
        (f'let p = "{slash}"; // tmp-exempt: why\n', False),
        (f'// tmp-exempt: why\nlet p = "{slash}";\n', False),
        (f'let a = format!("{{x}}{slash}"); let b = "$HOME{slash}"; let c = "/tmpfs"; let d = "~{slash}";\n', False),
    ):
        shutil.rmtree(fixed, ignore_errors=True)
        os.makedirs(os.path.join(fixed, "crates", "x", "src"))
        with open(os.path.join(fixed, "crates", "x", "src", "lib.rs"), "w") as f:
            f.write(body)
        if bool(lint_tmp(fixed)) != red or (run_lint(fixed) != 0) != red:
            failures.append(f"the temporary folder lint read {body!r} wrong (wanted {'red' if red else 'green'})")

    # A run's private TMPDIR leaves a /tmp held in memory (ov-1693).
    mounts = os.path.join(scratch, "mounts")
    for table, want in ((f"tmpfs {slash} tmpfs rw 0 0\n", True), (f"/dev/a {slash} ext4 rw 0 0\n", False),
                        ("/dev/a / ext4 rw 0 0\n", False), (f"x {slash} ext4 rw 0 0\ny {slash} tmpfs rw 0 0\n", True)):
        with open(mounts, "w") as f:
            f.write(table)
        if in_memory(slash, mounts) != want:
            failures.append(f"the mount table {table!r} was read wrong")

    # The wiring, mutated in the real text (ov-552): each real run that must go
    # through this script loses its wrapper in a copy of the real file, and the
    # check must go red; the copy as it is must stay green. A hand-written
    # stand-in could drift from the workflow and prove nothing.
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
    for path, pattern, what in WIRING:
        try:
            with open(os.path.join(here, path), encoding="utf-8") as f:
                real = f.read()
        except OSError:
            failures.append(f"{path} is not there to mutate")
            continue
        lines = real.split("\n")
        hits = [i for i, line in enumerate(lines) if pattern.search(line) and not line.lstrip().startswith("#")]
        if not hits:
            failures.append(f"{path} has no line for {what}")
            continue
        mutated = os.path.join(scratch, "mutated")
        for how, change in (
            ("without its wrapper", lambda l: l.replace("./scripts/test-leak-check.py -- ", "")),
            ("commented out", lambda l: re.sub(r"^(\s*)", r"\1# ", l)),
            ("with only a trailing comment", lambda l: "true # " + l.strip()),
        ):
            shutil.rmtree(mutated, ignore_errors=True)
            for other, _p, _w in WIRING:
                os.makedirs(os.path.dirname(os.path.join(mutated, other)), exist_ok=True)
                shutil.copyfile(os.path.join(here, other), os.path.join(mutated, other))
            copy = lines[:]
            for i in hits:
                copy[i] = change(copy[i])
            with open(os.path.join(mutated, path), "w", encoding="utf-8") as f:
                f.write("\n".join(copy))
            if not any(what in m for m in wiring(mutated)):
                failures.append(f"the wiring check missed {what} {how}, in the real {path}")
    shutil.rmtree(os.path.join(scratch, "mutated"), ignore_errors=True)
    for other, _p, _w in WIRING:
        os.makedirs(os.path.dirname(os.path.join(scratch, "mutated", other)), exist_ok=True)
        shutil.copyfile(os.path.join(here, other), os.path.join(scratch, "mutated", other))
    if wiring(os.path.join(scratch, "mutated")):
        failures.append("the wiring check flagged the real, unmutated workflow: " + "; ".join(wiring(os.path.join(scratch, "mutated"))))

    shutil.rmtree(scratch, ignore_errors=True)
    if failures:
        print("test-leak-check self-test FAILED:\n  " + "\n  ".join(failures), file=sys.stderr)
        return 1
    print("test-leak-check self-test passed.")
    return 0


def main(argv):
    if argv == ["--self-test"]:
        return self_test()
    if argv == ["--lint"]:
        return run_lint(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."), check_wiring=True)
    if "--" not in argv or argv.index("--") == len(argv) - 1:
        print("usage: test-leak-check.py -- <command...> | --self-test", file=sys.stderr)
        return 2
    return run(argv[argv.index("--") + 1 :])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
