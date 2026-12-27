#!/usr/bin/env python3
"""Fail if a test run leaves files behind in TMPDIR (ov-541).

On 14 Oct the owner's machine held about 685,000 `farcooler-*` entries in
$TMPDIR. A test that makes a scratch directory and never deletes it passes every
time, so nothing in a run noticed. This notices.

  TMPDIR       The command runs with a private TMPDIR that this script makes, so
               every temp file the tests create (Rust `std::env::temp_dir()`)
               lands there and nowhere else. Anything of ours left in it
               afterwards is a leak, and another process (the owner's app,
               another lane) cannot cause a false one. Anything but a build
               tool's own scratch (`*.lock`, `clang*`, macOS's own files) is a
               test's.
  Whose it is  A leftover is a bare name like `.tmpFm8MJh`, which says nothing, so
               each Rust test gets a TMPDIR of its own inside the run's, and the
               report names the test (ov-1529). Cargo and nextest start every
               test binary through the target runner this script exports; it
               makes the folder, records whose it is and `exec`s the binary, so
               the PID and signals are the test's. What the test's children
               make, however late, lands in the same folder. Under `cargo test`
               one binary is one process, so the report names the binary. A
               runner the caller set is left alone, and then nothing is named.

It only reports, and it never looks at a file that was there before the run.
One exception (ov-1779): a test that the gate's scripts/gate-flaky.py marks
FLAKY (it failed or timed out, then passed alone) is often one that could not
clean up: nextest killed it at its timeout, or its own deadline SIGKILLed a
child and it panicked (Dec 9: the FIFO receipt test, .tmp8cpnyu). A killed
process runs no cleanup. What such a test left in its own folder is listed and
removed, and does not fail the run. gate-flaky names those tests in the file
FC_LEAK_FLAKY points to, and its reruns carry FC_LEAK_RERUN, which the runner
records, so a leftover of a flake's rerun, which passed, still fails. A test
that fails on the landing base too failed every rerun as well, so what its
reruns left is excused with the rest (ov-1807). So is what the failed reruns of
a flake left when it passed only after the base (ov-1827), but not what that
passing run left. A leftover of any test that
passed on its first run, or that is not in any test's folder, still fails.

It also fails a run that leaves an entry in the machine's heavy-job lock
(`/tmp/lane-gate.lock*`, ov-1736): a new ticket or light slot that names a
fixture or a worktree under the run's TMPDIR, or whose process has its TMPDIR
there. Another lane's entry is none of those.

  ./scripts/test-leak-check.py -- cargo test -p farcooler-core
  ./scripts/test-leak-check.py --lint
  ./scripts/test-leak-check.py --self-test

`--lint` is the bypass rule read from the source, which holds on a busy machine
too: a Rust test that names `std::env::temp_dir()` fails (ov-552), since a
directory made there is one more thing a test must remember to remove:
`farcooler_core::scratch::dir(_)` removes the whole root when the process ends.
A deliberate use carries a `// leak-exempt: <reason>` comment on its line or the
one above. `--lint` also checks that the Rust workspace test in CI still runs
under this script.

It also fails any Rust line under crates/ that names the system's temporary
folder by its path (ov-1693): Ubuntu 26.04's is a 16 GB tmpfs, under the
engine's build floor, so a test takes `farcooler_core::scratch::short(_)`, which
follows $TMPDIR. A path that is the subject (a recorded capture, the guard's
own rules) says so with `// tmp-exempt: <reason>`.
"""

import contextlib
import glob
import io
import os
import platform
import re
import shutil
import subprocess
import process_guard
import heavy_lock
import sys
import tempfile
import time

GRACE_SECONDS = 8
# What a tool leaves in a TMPDIR of its own: not a test's. Each entry, and why:
#   TemporaryDirectory.*   SwiftPM's scratch folders. The Mac app is gone, but the
#                          daemon's build-cleanup test still runs a real
#                          `swift build` to make the outputs it reclaims.
#   swift-, clang          the Swift and clang drivers' scratch files.
#   com.apple.*, .com.apple.*, xcrun_   Apple tools' (xcrun, system services).
#   .DS_Store              Finder.
#   cryptex.personalize.*, cryptex_personalized_manifest.*   macOS's own
#                          daemons personalizing a simulator runtime's cryptex
#                          while the run is going: the system's, seen on CI's
#                          runner in the first run that watched this folder (ov-724).
#   *.lock                 package and workspace locks, named by path.
#   .psub.*                fish's `psub` (process substitution) files, from the
#                          login shell a test's pane runs when the pane is killed
#                          before its shell cleans up.
NOISE = re.compile(r"^(TemporaryDirectory\.|swift-|clang|com\.apple\.|xcrun_|\.DS_Store$|\.com\.apple\.|\.psub\.|cryptex[._]personali[sz]e)|\.lock$")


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
    case "${FC_LEAK_RERUN:-}" in
      "") ;;
      after-base) who="$who (gate rerun after the base)" ;;
      *) who="$who (gate rerun)" ;;
    esac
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


RERUN = " (gate rerun)"  # what RUNNER puts after the name for a rerun's own folder


def flaky_tests(flaky):
    """{the runner's `who`: why its leftovers are excused} for the tests gate-flaky passed (ov-1779, ov-1807).

    Each row is `<binary id>\t<test>\t<first result>\t<verdict>`. A flake failed or timed out, then passed alone.
    Both results count: a nextest timeout kills the test, and a test whose own deadline kills its child, then
    panics, is reported "failed" though the child's leftover is a kill's. Its reruns passed, so what they left is
    never excused. A test that fails on the landing base too failed each rerun as it failed the main run, so its
    reruns' folders are excused with the main run's. So are they for a "flake after base" (ov-1827): every rerun
    failed, and only the run after the base, whose folder has its own name, passed."""
    try:
        with open(flaky, encoding="utf-8", errors="replace") as f:
            rows = [line.rstrip("\n").split("\t") for line in f]
    except OSError:
        return {}
    excused = {}
    for binary, test, _first, verdict in (row for row in rows if len(row) == 4):
        who = f"test {binary} {test}"
        if verdict == "flake":
            excused[who] = "failed or were killed before they could clean up and passed each rerun alone"
        elif verdict == "flake after base":
            excused[who] = excused[who + RERUN] = "failed or were killed in this run and in each rerun, and passed after the base"
        elif verdict == "fails on base":
            excused[who] = excused[who + RERUN] = "failed or were killed in this run and in each rerun, and fail on the landing base too"
    return excused


def excuse(temp, flaky, attributing):
    """`temp` without what the tests gate-flaky passed left in their own folders (see flaky_tests).

    Those are listed and removed."""
    forgiven = flaky_tests(flaky)
    excused = [e for e in temp if e[2] is not None and e[2] in forgiven]
    for why in dict.fromkeys(forgiven[e[2]] for e in excused):
        mine = [e for e in excused if forgiven[e[2]] == why]
        print(f"test-leak-check: note: removed {len(mine)} entries left by tests that {why}; these do not fail the run:",
              file=sys.stderr)
        for entry in mine:
            for line in describe(entry, attributing):
                print(f"  {line}", file=sys.stderr)
            if os.path.isdir(entry[1]) and not os.path.islink(entry[1]):
                shutil.rmtree(entry[1], ignore_errors=True)
            else:
                with contextlib.suppress(OSError):
                    os.unlink(entry[1])
    return [e for e in temp if e not in excused]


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


def leaks(base, grace=GRACE_SECONDS, owners=None):
    """What is left in `base` after `grace` seconds."""
    deadline = time.time() + grace
    while True:
        temp = left_in(base, owners)
        if not temp or time.time() >= deadline:
            return temp
        time.sleep(0.25)


def report(temp, attributing=False):
    print(f"test-leak-check: the run left {len(temp)} temp entries in TMPDIR:", file=sys.stderr)
    for name in temp[:40]:
        for line in describe(name, attributing) if isinstance(name, tuple) else [name]:
            print(f"  {line}", file=sys.stderr)
    if len(temp) > 40:
        print(f"  ... and {len(temp) - 40} more", file=sys.stderr)
    print(
        "test-leak-check: a test must remove what it makes. "
        "Rust: a directory from `farcooler_core::scratch::dir(_:)`.",
        file=sys.stderr,
    )


TEMP_DIR = re.compile(r"\btemp_dir\s*\(\s*\)")
RUST_SKIP = (".git", ".claude", "target", "node_modules", "examples")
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
    (".github/workflows/ci.yml", re.compile(r"test-leak-check\.py -- .*cargo (test|nextest run( --profile \S+)?) (?:--workspace|--no-fail-fast --binaries-metadata)"), "the Rust workspace test"),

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


# The other half of ov-1913: every nextest test runs under scripts/test-guard.py, which removes and reports
# what it leaves, at a timeout too. `around-wrapper` keeps this script's runner; nextest's default drops it.
GUARD_WIRING = ('command-line = "scripts/test-guard.py"', 'target-runner = "around-wrapper"', 'run-wrapper = "test-guard"')


def guard_wiring(root):
    """What `.config/nextest.toml` no longer says of the test guard."""
    try:
        with open(os.path.join(root, ".config/nextest.toml"), encoding="utf-8") as f:
            text = re.sub(r"(?m)(^|\s)#.*$", r"\1", f.read())
    except OSError:
        text = ""
    return [f".config/nextest.toml: `{line}` is gone, so tests no longer run under scripts/test-guard.py"
            for line in GUARD_WIRING if line not in text]


def run_lint(root, check_wiring=False):
    for line in wiring(root) if check_wiring else []:
        print(line + " (ov-541)", file=sys.stderr)
    rust = lint_rust(root)
    for place in rust:
        print(f"{place}: `temp_dir()` in a Rust test; use `farcooler_core::scratch::dir(_)`, which is removed when the process ends, or say why with `// leak-exempt: <reason>` (ov-552)", file=sys.stderr)
    fixed = lint_tmp(root)
    for place in fixed:
        print(f"{place}: the system temporary folder by its path; use `farcooler_core::scratch::short(_)`, which follows $TMPDIR, or say why with `// tmp-exempt: <reason>` (ov-1693)", file=sys.stderr)
    return 1 if rust or fixed or (check_wiring and wiring(root)) else 0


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


def lock_entries(lock=None):
    """The tickets and light slots now in the machine's heavy-job lock, whichever folder of it."""
    pattern = glob.escape(str(lock or heavy_lock.MACHINE_LOCK_PATH)) + "*"
    return {path for folder in glob.glob(pattern) for kind in ("*.ticket", "*.slot")
            for path in glob.glob(os.path.join(glob.escape(folder), kind))}


def entry_of_run(path, base):
    """What shows the lock entry at `path` to be this run's, or None when nothing does."""
    inside = os.path.realpath(base) + os.sep
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read(4096).strip()
    except OSError:
        return None  # released while we looked
    if text.startswith(heavy_lock.FIXTURE_HOLDER):
        return text
    worktree = re.match(r"worktree (.+?), PID \d+,", text)
    if worktree and (os.path.realpath(worktree[1]) + os.sep).startswith(inside):
        return text
    name = os.path.basename(path)
    pid = re.match(r"\d+-(\d+)\.ticket$", name) or re.match(r"(\d+)-\d+\.slot$", name)
    if not pid:
        return None
    try:
        environment = heavy_lock._process_environment(int(pid[1]))
    except OSError:
        return None
    for entry in environment:
        key, _, value = entry.partition(b"=")
        if key == b"TMPDIR" and (os.path.realpath(os.fsdecode(value)) + os.sep).startswith(inside):
            return text
    return None


def run(command, grace=GRACE_SECONDS, lock=None):
    root = temp_root()
    held_before = lock_entries(lock)
    base = tempfile.mkdtemp(prefix="fcl-", dir=root)
    # A trailing slash, as the system's own temporary directory has: code that
    # joins with `NSTemporaryDirectory() + "name"` relies on it.
    env = dict(os.environ, TMPDIR=base + os.sep)
    # Outside TMPDIR, so the runner and its records are not leftovers. Cargo
    # splits the variable at spaces, so the path must have none.
    meta = tempfile.mkdtemp(prefix="fcl-meta-", dir=root)
    owners = None
    flaky = os.path.join(meta, "flaky")
    env["FC_LEAK_FLAKY"] = flaky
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
        temp = excuse(leaks(base, grace, owners), flaky, bool(own_folders(owners)))
        # After the grace, which gives an ending process time to give its place up; before `base` goes.
        entries = [(path, text) for path in sorted(lock_entries(lock) - held_before)
                   if (text := entry_of_run(path, base)) is not None]
        for path, text in entries:
            print(f"test-leak-check: FAILED: the run left an entry in the machine's heavy-job lock: {path}: {text}. "
                  "A test takes a temp lock path of its own (scripts/heavy_lock.py).", file=sys.stderr)
        # What it let pass as a tool's own scratch, so the next CI log shows
        # which of the NOISE patterns match anything and the broad ones
        # (`clang`, `*.lock`) can be tightened to what they match.
        passed = tool_scratch(base, owners)
        if passed:
            print(f"test-leak-check: note: ignored {len(passed)} entries as a build tool's scratch: {', '.join(passed[:40])}{' ...' if len(passed) > 40 else ''}")
        if temp:
            report(temp, attributing=bool(own_folders(owners)))
            if rc == 0 and not entries:
                # Last, so it is what a reader of a failed step sees: a FLAKY line above reads as the cause (ov-1517).
                print(
                    "test-leak-check: FAILED on leftovers alone: the command passed (exit 0). A test the gate "
                    "passed above (FLAKY, or failing on the base too) did not fail this run, and what it left when it failed was "
                    "removed, not counted.",
                    file=sys.stderr,
                )
            return rc or 1
        print("test-leak-check: the run left nothing in TMPDIR.")
        return rc or (1 if entries else 0)
    finally:
        shutil.rmtree(base, ignore_errors=True)
        shutil.rmtree(meta, ignore_errors=True)


# A stand-in for `cargo nextest run` under scripts/gate-flaky.py (ov-1779). Every test starts through the
# leak check's runner, as nextest's do. By default the main run replays Dec 9's gate: mod::slow starts a
# child that makes `.tmp8cpnyu` in the test's TMPDIR and hangs; the test's own deadline SIGKILLs that child,
# then the test panics, and the JUnit report says "failed" at 61.728s, not a timeout. KIND=timeout instead has
# the test make the folder itself and be killed by the runner, as nextest kills a test at its timeout.
# gate-flaky's rerun (`-E`) passes, tidy unless RERUN_LEAKS. ALSO_LEAKY adds a test that passes and leaves a file.
# RERUN_FAILS makes each rerun fail as the main run did, leaving a file; the run on the landing base (its cwd under
# gate-base-) does the same, unless BASE_PASSES. AFTER_PASSES lets the run after the base pass, AFTER_LEAKS has it
# leave a file. LEAVES_CHILD has the failing runs, or a RERUN_LEAKS one, also leave
# a process behind, whose pid goes to the file it names.
FAKE_GATE_CARGO = r"""#!/usr/bin/env python3
import os, subprocess, sys, time
runner = os.environ.get("RUNNER_VARIABLE", "").split()
def test(name, body):
    env = dict(os.environ, NEXTEST_BINARY_ID="crate::bin", NEXTEST_TEST_NAME=name)
    return subprocess.Popen(runner + [sys.executable, "-c", body], env=env)
CHILD = ("import os, subprocess\n"
         "left = subprocess.Popen(['sleep', '300'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, preexec_fn=os.setpgrp)\n"
         "open(os.environ['LEAVES_CHILD'], 'a').write(f'{left.pid}\\n')\n" if os.environ.get("LEAVES_CHILD") else "")
if "-E" in sys.argv:
    if os.environ.get("FC_LEAK_RERUN") == "after-base" and os.environ.get("AFTER_PASSES"):
        body = ("import os; open(os.path.join(os.environ['TMPDIR'], 'after-left'), 'w').close()"
                if os.environ.get("AFTER_LEAKS") else "pass")
        sys.exit(test("mod::slow", body).wait())
    if os.environ.get("RERUN_FAILS") and not ("gate-base-" in os.getcwd() and os.environ.get("BASE_PASSES")):
        sys.exit(100 if test("mod::slow", CHILD + "import os, sys; open(os.path.join(os.environ['TMPDIR'], 'rerun-left'), 'w').close(); sys.exit(1)").wait() else 0)
    body = (CHILD if os.environ.get("RERUN_LEAKS") == "process"
            else "import os; open(os.path.join(os.environ['TMPDIR'], 'rerun-left'), 'w').close()" if os.environ.get("RERUN_LEAKS")
            else "import os, tempfile; os.rmdir(tempfile.mkdtemp(prefix='.tmp'))")
    sys.exit(test("mod::slow", body).wait())
MAKE = ("import os, time; d = os.path.join(os.environ['TMPDIR'], '.tmp8cpnyu'); "
        "os.mkdir(d + '.part'); open(d + '.part/held', 'w').close(); os.rename(d + '.part', d); time.sleep(120)")
if os.environ.get("KIND") == "timeout":
    slow = test("mod::slow", MAKE)
    made = os.path.join(os.environ["FC_LEAK_BASE"], str(slow.pid), ".tmp8cpnyu")
    deadline = time.time() + 30
    while not os.path.isdir(made) and time.time() < deadline:
        time.sleep(0.02)
    slow.kill()
    slow.wait()
    kind = "test timeout"
else:
    body = (CHILD + "import os, subprocess, sys, time\n"
            "child = subprocess.Popen([sys.executable, '-c', " + repr(MAKE) + "])\n"
            "made = os.path.join(os.environ['TMPDIR'], '.tmp8cpnyu')\n"
            "deadline = time.time() + 30\n"
            "while not os.path.isdir(made) and time.time() < deadline:\n"
            "    time.sleep(0.02)\n"
            "child.kill(); child.wait()\n"
            "sys.exit('receipt runtime exceeded 60s without any FIFO writer')\n")
    rc = test("mod::slow", body).wait()
    assert rc != 0, rc
    kind = "test failure"
if os.environ.get("ALSO_LEAKY"):
    test("mod::leaky", "import os; open(os.path.join(os.environ['TMPDIR'], '.tmpKeep1'), 'w').close()").wait()
with open(os.environ["GATE_JUNIT"], "w") as f:
    f.write('<testsuites><testsuite name="crate::bin"><testcase name="mod::slow" time="61.728">'
            f'<failure type="{kind}"/></testcase><testcase name="mod::leaky" time="0.1"/></testsuite></testsuites>')
sys.exit(100)
"""


def self_test():
    """Show it red for each kind of leak and green for none."""
    scratch = tempfile.mkdtemp(prefix="fc-leak-selftest-")
    failures = []
    def case(name, script, expect_rc):
        rc = run([sys.executable, "-c", script], grace=0.5)
        if (rc != 0) != (expect_rc != 0):
            failures.append(f"{name}: exit {rc}, wanted {'non-zero' if expect_rc else 'zero'}")

    # SwiftPM's scratch is a build tool's, not a test's: the daemon's cleanup
    # test runs a real `swift build` (ov-1547 dropped this and the gate went red).
    for name in ("TemporaryDirectory.Pq6Z5A", "swift-frontend-1", "clang-module-cache"):
        if not NOISE.search(name):
            failures.append(f"{name} must count as a build tool's scratch")
    if NOISE.search("TemporaryDirectoryish") or NOISE.search("my-swift-test"):
        failures.append("the SwiftPM noise patterns must not swallow a test's own names")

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
    # The landing gate's own sequence (ov-1779), through the real scripts/gate-flaky.py: on Dec 9 the test's
    # own deadline SIGKILLed its child, which had made .tmp8cpnyu, and the test panicked; nextest reported a
    # failure, gate-flaky FLAKY "(failed)" after it passed alone. What the first run left in its folder is
    # removed and listed, not a failure; so is a nextest timeout's. A leftover of a test that passed first
    # time, or of the rerun itself, still fails.
    fake = os.path.join(scratch, "fake-cargo")
    os.makedirs(fake)
    with open(os.path.join(fake, "cargo"), "w") as f:
        f.write(FAKE_GATE_CARGO.replace("RUNNER_VARIABLE", runner_variable()))
    os.chmod(os.path.join(fake, "cargo"), 0o755)
    flaky_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "gate-flaky.py")
    saved = {k: os.environ.pop(k, None) for k in ("GATE_FLAKY_LOG", "GATE_DISK_REPO", "PATH", "KIND", "ALSO_LEAKY", "RERUN_LEAKS",
                                         # an outer landing gate's base and cards: this made-up flake files nothing (ov-1807)
                                         "GATE_BASE", "GATE_CARD_FILE", "GATE_FAILING_TALLY", "FARCOOLER_BUILD_DIR",
                                         "RERUN_FAILS", "BASE_PASSES", "LEAVES_CHILD", "AFTER_PASSES", "AFTER_LEAKS")}
    # A small repository to check the landing base out of.
    small, cwd = os.path.join(scratch, "small"), os.getcwd()
    os.makedirs(small)
    for cmd in (["init", "-q"], ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]):
        subprocess.run(["git", "-C", small, *cmd], check=True)
    based = {"GATE_BASE": subprocess.check_output(["git", "-C", small, "rev-parse", "HEAD"], text=True).strip(),
             "FARCOOLER_BUILD_DIR": os.path.join(scratch, "build")}
    pids = os.path.join(scratch, "left-behind")
    os.chdir(small)
    try:
        for what, extra, want_rc, wanted, unwanted in (
            ("Dec 9: a test that killed its own child, failed, then passed alone", {}, 0,
             ["removed 1 entries left by tests that failed or were killed before they could clean up and passed each rerun alone", ".tmp8cpnyu  made by test crate::bin mod::slow", "holds: held"],
             ["FAILED", "the run left"]),
            ("that, and a test that passed first time and leaked", {"ALSO_LEAKY": "1"}, 1,
             ["removed 1 entries", ".tmp8cpnyu  made by test crate::bin mod::slow",
              "the run left 1 temp entries", ".tmpKeep1  made by test crate::bin mod::leaky", "FAILED on leftovers alone"],
             []),
            ("a test killed by nextest's timeout that passed alone", {"KIND": "timeout"}, 0,
             ["removed 1 entries", ".tmp8cpnyu  made by test crate::bin mod::slow"], ["FAILED", "the run left"]),
            # Each of its 3 reruns (ov-1807) leaves one.
            ("a flaky test whose rerun leaks too", {"RERUN_LEAKS": "1"}, 1,
             ["removed 1 entries", "the run left 3 temp entries", "made by test crate::bin mod::slow (gate rerun)"], []),
            # A test that is red on main too fails all 3 reruns, and each may leave what its main run left (ov-1807).
            ("a test that fails on the base too, each run leaving files", {"RERUN_FAILS": "1", **based}, 0,
             ["removed 4 entries", "fail on the landing base too", ".tmp8cpnyu  made by test crate::bin mod::slow",
              "rerun-left  made by test crate::bin mod::slow (gate rerun)"], ["FAILED", "the run left"]),
            ("that, killed by nextest's timeout", {"RERUN_FAILS": "1", "KIND": "timeout", **based}, 0,
             ["removed 4 entries"], ["FAILED", "the run left"]),
            ("that, and a test that passed first time and leaked", {"RERUN_FAILS": "1", "ALSO_LEAKY": "1", **based}, 1,
             ["removed 4 entries", "the run left 1 temp entries", ".tmpKeep1  made by test crate::bin mod::leaky"], []),
            ("a test the change broke, each run leaving files", {"RERUN_FAILS": "1", "BASE_PASSES": "1", **based}, 100,
             ["the run left 5 temp entries"], ["removed"]),
            # Every rerun failed under load and it passed after the base (ov-1827): a flake, and only the failed
            # runs' leftovers are excused.
            ("a flake that passed only after the base", {"RERUN_FAILS": "1", "BASE_PASSES": "1", "AFTER_PASSES": "1", **based},
             0, ["removed 4 entries", "passed after the base"], ["FAILED", "the run left"]),
            ("that, whose passing run leaks", {"RERUN_FAILS": "1", "BASE_PASSES": "1", "AFTER_PASSES": "1", "AFTER_LEAKS": "1",
                                              **based}, 1,
             ["removed 4 entries", "the run left 1 temp entries", "made by test crate::bin mod::slow (gate rerun after the base)"], []),
            # The same for a process it left running, which the process guard and tmux-leak-check would fail.
            ("a test that fails on the base too, each run leaving a process", {"RERUN_FAILS": "1", "LEAVES_CHILD": pids, **based}, 0,
             ["removed 4 entries"], ["FAILED", "the run left"]),
            ("a flaky test whose first run left a process", {"LEAVES_CHILD": pids}, 0, ["removed 1 entries"], ["FAILED"]),
            ("a flaky test whose reruns leave a process", {"RERUN_LEAKS": "process", "LEAVES_CHILD": pids}, 1, ["removed 1 entries"], ["the run left"]),
        ):
            os.environ.update(extra, PATH=f"{fake}{os.pathsep}{saved['PATH'] or ''}")
            said = io.StringIO()
            with contextlib.redirect_stderr(said), contextlib.redirect_stdout(io.StringIO()):
                rc = run([sys.executable, flaky_script, "run", "--", "cargo", "nextest", "run", "--profile", "gate"], grace=0.5)
            for k in extra:
                del os.environ[k]
            text = said.getvalue()
            if rc != want_rc or any(w not in text for w in wanted) or any(w in text for w in unwanted):
                failures.append(f"{what}: exit {rc} (wanted {want_rc}), said {text!r}")
    finally:
        os.chdir(cwd)
        for k, v in saved.items():
            os.environ.pop(k, None)
            if v is not None:
                os.environ[k] = v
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
    # with, which is never the private one a run gets.
    # The same file left in the run's TMPDIR, by a test or by a CLI a test
    # started, still fails it.
    conf = "farcooler-01a00995fd2f7f238b65ac553bd23298.tmux.conf"
    case("a run that leaves a runner-style tmux config in its TMPDIR",
         f"import os; open(os.path.join(os.environ['TMPDIR'],{conf!r}),'w').close()", 1)
    case("an unrelated temp file",
         "import os; open(os.path.join(os.environ['TMPDIR'],'clang-cache'),'w').close()", 0)
    # An entry left in the heavy-job lock fails the run (ov-1736). A stand-in lock: never the machine's.
    lock = os.path.join(scratch, "test-gate.lock")
    os.makedirs(lock + ".queue")
    write = "import os; open({!r}, 'w').write({})"
    for name, ticket, text, want in (
        ("a fixture's ticket", "1-999999999.ticket", "'worktree /fixture/x, PID 1, running t'", True),
        ("a ticket for a worktree in the run's TMPDIR", "2-999999999.ticket",
         "'worktree ' + os.environ['TMPDIR'] + 'wt, PID 1, running t'", True),
        ("another lane's ticket", "3-999999999.ticket", "'worktree /srv/lane, PID 1, running t'", False),
    ):
        path = os.path.join(lock + ".queue", ticket)
        said = io.StringIO()
        with contextlib.redirect_stderr(said), contextlib.redirect_stdout(io.StringIO()):
            rc = run([sys.executable, "-c", write.format(path, text)], grace=0.5, lock=lock)
        if (rc != 0) != want or ("heavy-job lock" in said.getvalue()) != want:
            failures.append(f"{name}: exit {rc}, said {said.getvalue()!r}")
        os.unlink(path)
    # By the process: one with the run's TMPDIR, whatever its ticket names.
    base = tempfile.mkdtemp(dir=scratch)
    child = subprocess.Popen([sys.executable, "-c", "print(flush=True); import time; time.sleep(30)"],
                             env=dict(os.environ, TMPDIR=base), stdout=subprocess.PIPE)
    try:
        child.stdout.readline()
        path = os.path.join(lock + ".queue", f"4-{child.pid}.ticket")
        with open(path, "w") as f:
            f.write("worktree /srv/lane, PID 1, running t")
        if not entry_of_run(path, base) or entry_of_run(path, os.path.join(scratch, "elsewhere")):
            failures.append("a ticket was not attributed by its process's TMPDIR alone")
    finally:
        child.kill()
        child.wait()
        child.stdout.close()

    # The command's own failure must come through even when it leaks nothing.
    if run([sys.executable, "-c", "raise SystemExit(3)"], grace=0.5) != 3:
        failures.append("a failing command's exit status was lost")

    # The wiring: a tree with none of the wrapped runs is red, and so is a tree
    # where one line lost the wrapper.
    os.makedirs(os.path.join(scratch, "tree"))
    if not wiring(os.path.join(scratch, "tree")):
        failures.append("the wiring check passed a tree with no wrapped runs")
    # A wrapped run that is only a comment is no run, and a profile is fine.
    wired = os.path.join(scratch, "wired")
    os.makedirs(os.path.join(wired, ".github", "workflows"))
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

    if len(guard_wiring(os.path.join(scratch, "tree"))) != len(GUARD_WIRING):
        failures.append("the test guard's wiring check passed a tree with no nextest config")
    if guard_wiring(here):
        failures.append("; ".join(guard_wiring(here)))
    for name in ("test-guard.py", "tmp-sweep.py"):
        if subprocess.run([sys.executable, os.path.join(here, "scripts", name), "--self-test"]).returncode:
            failures.append(f"{name} --self-test failed")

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
        root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        unguarded = guard_wiring(root)
        for line in unguarded:
            print(line + " (ov-1913)", file=sys.stderr)
        return run_lint(root, check_wiring=True) or (1 if unguarded else 0)
    if "--" not in argv or argv.index("--") == len(argv) - 1:
        print("usage: test-leak-check.py -- <command...> | --self-test", file=sys.stderr)
        return 2
    return run(argv[argv.index("--") + 1 :])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
