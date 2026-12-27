#!/usr/bin/env python3
"""Run one test with a temp folder of its own, and leave nothing of it behind (ov-1913).

nextest runs every test through this (`.config/nextest.toml`, a wrapper script).
Linux only, where the builders and the gate run: it reads /proc. On macOS CI
the two leak checks stay the guard.

A test's own `Drop` and `atexit` cleanup never run when nextest kills it at its
timeout, so this is what removes the folder and ends the tmux server then:

  folder     the test's TMPDIR is `$TMPDIR/g<pid>`, removed when the test ends.
             Under scripts/test-leak-check.py, whose target runner has already
             made the test a folder of its own, that folder is the one used: a
             second level would leave no room for a Unix socket's path.
  processes  `FC_TEST_GUARD=<folder>` is in the test's environment, so everything
             it starts inherits it, detached or not. A process with that variable,
             wherever it stands among the others, is ended by PID; so is a tmux
             server or farcoolerd that names the folder on its command line or in
             its environment. Spared: `sccache`, a compile server that may serve
             other builds (`native_hold/strays.rs` never stops one either); the
             folder stays while one has the marker, for the daily sweep. Nothing
             else is signalled: not the live app's tmux, not another test's.

A test that PASSES and still leaves a file, a tmux server or a farcoolerd FAILS
here, which fails the landing gate. One that failed or was killed keeps its own
result, and is cleaned up with a note.

  ./scripts/test-guard.py <test binary> [args...]
  ./scripts/test-guard.py --self-test
"""

import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time

MARKER = "FC_TEST_GUARD"
# A build tool's own scratch, as scripts/test-leak-check.py's NOISE has it.
NOISE = re.compile(r"^(TemporaryDirectory\.|swift-|clang|com\.apple\.|xcrun_|\.DS_Store$|\.com\.apple\.|\.psub\.|cryptex[._]personali[sz]e)|\.lock$")
# How long a passing test's exiting children get to finish: test-leak-check's grace.
SETTLE = 8.0
# After nextest's SIGTERM the test gets this long, then SIGKILL; nextest's own
# grace is 10s, and the cleanup has to fit inside it.
TERM_GRACE = 3.0
# Program names that outlive the test that happened to start them.
SHARED = ("sccache",)


def processes():
    """(pid, program name, argv, environment) of each process of this user we can read."""
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        try:
            with open(f"/proc/{name}/cmdline", "rb") as f:
                command = f.read()
            with open(f"/proc/{name}/environ", "rb") as f:
                environment = f.read()
        except OSError:
            continue  # gone, or another user's
        if command:
            argv, env = (part.decode(errors="replace").split("\0") for part in (command, environment))
            yield int(name), os.path.basename(argv[0].split(" ")[0]), argv, env


def mine(folder):
    """{pid: description} for the processes `folder`'s test started that must not outlive it."""
    marker = f"{MARKER}={folder}"
    inside = folder + os.sep
    found = {}
    for pid, program, argv, env in processes():
        if pid == os.getpid() or program in SHARED:
            continue
        # A server can have been given a cleared environment and a path.
        named = program.startswith(("tmux", "farcoolerd")) and any(inside in text for text in argv + env)
        if marker in env or named:
            found[pid] = f"{program} {pid}"
    return found


def shared(folder):
    """Whether a spared server still has `folder` for its test's."""
    marker = f"{MARKER}={folder}"
    return any(program in SHARED and marker in env for _, program, _, env in processes())


def end(folder, found):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        for pid in found:
            try:
                os.kill(pid, sig)
            except (ProcessLookupError, PermissionError):
                pass
        deadline = time.monotonic() + 1.5
        while found and time.monotonic() < deadline:
            time.sleep(0.05)
            found = mine(folder)  # read again, so a reused PID is never signalled
        if not found:
            return


def left(folder):
    try:
        return sorted(n for n in os.listdir(folder) if not NOISE.search(n))
    except OSError:
        return []


def remove(folder):
    def writable(function, path, _error):
        # A test may leave a folder it made read-only.
        try:
            os.chmod(os.path.dirname(path), stat.S_IRWXU)
            function(path)
        except OSError:
            pass

    shutil.rmtree(folder, onerror=writable)


def run(argv, settle=SETTLE):
    base = os.environ.get("TMPDIR") or tempfile.gettempdir()
    base = base.rstrip(os.sep) or os.sep
    lent = os.environ.get("FC_LEAK_BASE")
    lent = bool(lent) and os.path.dirname(base) == lent.rstrip(os.sep)
    folder = base if lent else os.path.join(base, f"g{os.getpid():x}")
    while not lent:
        try:
            os.mkdir(folder, 0o700)
            break
        except FileExistsError:
            folder += "_"  # left by a killed run whose PID has come round again

    stopping = []
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP, signal.SIGQUIT):
        signal.signal(sig, lambda number, _frame: stopping.append((number, time.monotonic())))
    child = subprocess.Popen(argv, env={**os.environ, "TMPDIR": folder + os.sep, MARKER: folder}, close_fds=False)
    forwarded = False
    while child.poll() is None:
        # nextest signals the whole group; anyone who signals only this does not.
        if stopping and not forwarded:
            forwarded = True
            child.send_signal(stopping[0][0])
        if stopping and time.monotonic() - stopping[0][1] > TERM_GRACE:
            child.kill()
        time.sleep(0.01)
    code = child.returncode

    passed = code == 0 and not stopping
    deadline = time.monotonic() + (settle if passed else 0)
    while True:
        running, files = mine(folder), left(folder)
        if not (running or files) or time.monotonic() >= deadline:
            break
        time.sleep(0.05)
    if running or files:
        what = [f"process {d}" for d in running.values()] + [f"file {n}" for n in files[:20]]
        print(f"test-guard: the test {'PASSED but left behind' if passed else 'left behind'}: {', '.join(what)} "
              f"(removed now){'; a test must remove what it makes (ov-1913)' if passed else ''}", file=sys.stderr, flush=True)
    end(folder, running)
    if shared(folder):  # its temp folder: never removed from under it
        print(f"test-guard: kept {folder}, which a compile server still uses", file=sys.stderr, flush=True)
    else:
        remove(folder)

    if stopping and code >= 0:
        code = -stopping[0][0]
    if code < 0:  # die the same way, so nextest reports it as it happened
        if -code != signal.SIGKILL:
            signal.signal(-code, signal.SIG_DFL)
        os.kill(os.getpid(), -code)
        return 128 - code
    return code or (1 if running or files else 0)


def self_test():
    if not os.path.isdir("/proc/self"):
        print("test-guard: self-test skipped, no /proc (the guard runs on Linux only)")
        return 0
    tmux = shutil.which("tmux")
    failures = []
    me = os.path.abspath(__file__)
    with tempfile.TemporaryDirectory(prefix="fc-guard-") as scratch:
        # Its own tmux folder: no server here is anyone else's.
        env = {**os.environ, "TMPDIR": scratch, "TMUX_TMPDIR": scratch}
        env.pop(MARKER, None)
        note = os.path.join(scratch, "note")
        server = (f"subprocess.run([{tmux!r}, '-L', 's', '-f', '/dev/null', 'new-session', '-d', 'sleep 60'], check=True); "
                  f"pid = subprocess.check_output([{tmux!r}, '-L', 's', 'display-message', '-p', '#{{pid}}'], text=True); "
                  if tmux else "pid = '0'; ")
        start = ("import os, subprocess, sys, tempfile, time; " + server +
                 f"d = tempfile.mkdtemp(); open({note!r}, 'w').write(os.environ['TMPDIR'] + ' ' + pid); ")

        def read():
            with open(note) as f:
                folder, pid = f.read().split()
            os.unlink(note)
            return folder, int(pid)

        def alive(pid):
            try:
                with open(f"/proc/{pid}/stat") as f:
                    return f.read().rsplit(")", 1)[1].split()[0] != "Z"
            except FileNotFoundError:
                return False

        def check(label, how, want):
            """Run a fake test that makes a folder and a server, ends by `how`, and exits `want`."""
            guard = subprocess.Popen([sys.executable, me, sys.executable, "-c", start + how], env=env, stderr=subprocess.PIPE, text=True)
            if how.endswith("time.sleep(60)"):  # as nextest does at a test's timeout
                deadline = time.monotonic() + 20
                while not os.path.exists(note) and time.monotonic() < deadline:
                    time.sleep(0.05)
                time.sleep(0.1)
                guard.send_signal(signal.SIGTERM)
            said = guard.communicate(timeout=30)[1]
            folder, pid = read()
            if guard.returncode != want:
                failures.append(f"{label}: exit {guard.returncode}, wanted {want}: {said}")
            if os.path.exists(folder):
                failures.append(f"{label}: {folder} is still there")
            if pid and alive(pid):
                failures.append(f"{label}: tmux server {pid} is still running")
            return said

        kill = "os.kill(int(pid), 15); " if tmux else ""
        tidy = f"os.rmdir(d); {kill}"
        check("a test that cleans up", tidy + "sys.exit(0)", 0)
        if "PASSED" not in check("a passing test that leaves both", "sys.exit(0)", 1):
            failures.append("a passing test's leftovers were not reported")
        check("a failing test", "sys.exit(101)", 101)
        check("a test killed at its timeout", "time.sleep(60)", -signal.SIGTERM)

        # A detached child that names nothing of the test's: found by the marker,
        # whichever side of it TMPDIR stands.
        for order, first in (("TMPDIR before the marker", "TMPDIR"), ("the marker before TMPDIR", MARKER)):
            nap = ("import os, subprocess, sys; e = dict(os.environ); "
                   f"e = {{{first!r}: e.pop({first!r}), **e}}; "
                   "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], env=e, start_new_session=True, "
                   "stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); "
                   f"open({note!r}, 'w').write(os.environ['TMPDIR'] + ' ' + str(p.pid))")
            done = subprocess.run([sys.executable, me, sys.executable, "-c", nap], env=env, stderr=subprocess.PIPE, text=True)
            folder, pid = read()
            if done.returncode != 1 or alive(pid) or os.path.exists(folder):
                failures.append(f"a detached child, {order}: exit {done.returncode}, child alive {alive(pid)}: {done.stderr}")

        cache = os.path.join(scratch, "sccache")
        os.symlink(sys.executable, cache)
        serve = ("import os, subprocess; "
                 f"p = subprocess.Popen([{cache!r}, '-c', 'import time; time.sleep(60)'], start_new_session=True, "
                 "stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); "
                 f"open({note!r}, 'w').write(os.environ['TMPDIR'] + ' ' + str(p.pid))")
        done = subprocess.run([sys.executable, me, sys.executable, "-c", serve], env=env, stderr=subprocess.PIPE, text=True)
        folder, pid = read()
        if done.returncode != 0 or not alive(pid):
            failures.append(f"a shared compile server: exit {done.returncode}, alive {alive(pid)}: {done.stderr}")
        if not os.path.exists(folder):
            failures.append("a folder was removed from under a shared compile server")
        if alive(pid):
            os.kill(pid, signal.SIGKILL)

        lent = os.path.join(scratch, "lent", "1")
        os.makedirs(lent)
        subprocess.run([sys.executable, me, sys.executable, "-c",
                        f"import os; open({note!r}, 'w').write(os.environ['TMPDIR'])"],
                       env={**env, "TMPDIR": lent + os.sep, "FC_LEAK_BASE": os.path.dirname(lent)}, check=True)
        with open(note) as f:
            if f.read() != lent + os.sep or os.path.exists(lent):
                failures.append("the leak check's own folder for a test was not the one used and removed")
        os.unlink(note)

        if tmux:  # a server that is not the test's survives
            subprocess.run([tmux, "-L", "other", "-f", "/dev/null", "new-session", "-d", "sleep 60"], env=env, check=True)
            check("a failing test beside another server", "sys.exit(1)", 1)
            if subprocess.run([tmux, "-L", "other", "kill-server"], env=env).returncode:
                failures.append("a tmux server the test did not start was ended")
    for failure in failures:
        print(f"test-guard: self-test FAILED, {failure}", file=sys.stderr)
    if not failures:
        print("test-guard: self-test ok")
    return 1 if failures else 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        sys.exit(self_test())
    if not sys.argv[1:]:
        sys.exit(__doc__)
    if "--list" in sys.argv:
        os.execv(sys.argv[1], sys.argv[1:])
    sys.exit(run(sys.argv[1:]))
