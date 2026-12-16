#!/usr/bin/env python3
"""The machine-wide heavy-job lock, shared by scripts/lane-gate.py and scripts/heavy (ov-831, ov-836).

Several lanes share one Mac. Two builds or test suites at once push the load past
100 and make timing tests fail for no reason, so anything heavy takes the lock on
/tmp/lane-gate.lock first: a first-come, first-served queue of ticket files in
/tmp/lane-gate.lock.queue/. The oldest live ticket runs; a waiter says who holds it (worktree,
PID, start time, what it runs) and how many are ahead. A holder that dies loses its place: it keeps an flock on
its ticket, and a ticket no one holds is dropped at the next look, whatever PID it names (ov-1846). A holder that
is stopped, or is a test fixture, is passed with a line saying so (ov-1736).

A test of this lock or of paused builders names its lock `test-gate.lock`, never `lane-gate.lock`: the real
lock looks for `lane-gate.lock.queue` in the temp folder of every Python process (`legacy_queues`), so a
test queue by that name is part of the real lock wherever it is.

    scripts/heavy_lock.py --self-test

Locking is off under CI (separate runners) and with --no-lock. scripts/heavy also leaves it alone inside a
runner step (`runner_step`, ov-1845), where the runner's own limits gate heavy work; lane-gate.py still takes it.
"""
import contextlib
import errno
import fcntl
import os
import pathlib
import shutil
import signal
import subprocess
import sys
import tempfile
import time

import machine_limits

LOCK_POLL = 5  # seconds between a waiter's tries
# The load at or above which a heavy job waits: HEAVY_LOAD_LIMIT, which the engine sets from the workflow, else
# this machine's default (twice its cores; 20 on the 10-core Mac). See scripts/machine_limits.py (ov-1662).
LOAD_LIMIT = machine_limits.load_limit()
HELD_ENV = "HEAVY_LOCK_HELD"  # set in the child of scripts/heavy: nested takers do not queue behind their own parent
MACHINE_LOCK_PATH = pathlib.Path("/tmp/lane-gate.lock")
FIXTURE_HOLDER = "worktree /fixture/"  # how a test's made-up ticket begins; no real worktree is there
FRONT = f"{0:020d}-"  # a ticket that passed others: it runs, or did until it was stopped


class _Survivor:
    """A text stream that goes quiet instead of raising when its far end is gone.

    A waiting gate prints "waiting for the lock" lines for as long as it is queued, which can be hours. If
    the reader has gone (a closed pipe, a hung-up terminal, a log on a full disk), the next print raises
    BrokenPipeError, EIO or ENOSPC inside the queue loop; the gate dies, loses its place, and Python exits 120
    with a traceback nobody sees (ov-839). Output is a courtesy; the wait is the job. On the first failure the
    descriptor is pointed at /dev/null, so the later flush at exit succeeds too."""

    def __init__(self, stream, fd):
        self._stream, self._fd, self.dead = stream, fd, False

    def _quiet(self):
        self.dead = True
        try:
            null = os.open(os.devnull, os.O_WRONLY)
            os.dup2(null, self._fd)
            os.close(null)
        except OSError:
            pass

    def write(self, text):
        if not self.dead:
            try:
                return self._stream.write(text)
            except (OSError, ValueError):
                self._quiet()
        return len(text)

    def flush(self):
        if not self.dead:
            try:
                self._stream.flush()
            except (OSError, ValueError):
                self._quiet()

    def __getattr__(self, name):
        return getattr(self._stream, name)


def survive_dead_output():
    """Make stdout and stderr survive their reader going away. A stream that is closed or not a file is left alone."""
    for name, fd in (("stdout", 1), ("stderr", 2)):
        stream = getattr(sys, name)
        try:
            if stream is not None and stream.fileno() == fd and not isinstance(stream, _Survivor):
                setattr(sys, name, _Survivor(stream, fd))
        except (OSError, ValueError, AttributeError):
            pass  # no descriptor behind it (a StringIO, or closed): nothing to protect


def disk_full(e):
    """True for an error that means the volume has no room."""
    return isinstance(e, OSError) and e.errno in (errno.ENOSPC, errno.EDQUOT)


# ---- a lane's Rust target/ stays small (ov-837)
#
# Each lane worktree grew its own target/, 10-84 GB apiece (about 230 GB across five lanes on Oct 27), and the disk
# filled. A shared CARGO_TARGET_DIR was measured and rejected: each checkout still builds its own copies of the
# workspace crates, so two lanes shared only the registry dependencies (28.3 GB for two lanes after one edit each, against
# about 30 GB apart), and cargo's mtime check let one lane's build stand in for another's older checkout: B's
# transport crate failed with E0063 against the protocol crate built for A. sccache cannot cache incremental
# builds and leaves every lane its own target/. What does work, per lane worktree:
#   1. no debug info in the dev and test profiles: 12.6 GB to 7.0 GB for daemon+client, cold build 212 s to 132 s,
#      an edit rebuild unchanged at 22 s. (Incremental caches stay: dropping them halves the size again but makes an
#      edit rebuild 2.4 times slower.)
#   2. a ceiling: over FARCOOLER_TARGET_MAX_GB the incremental caches go, then the whole target/. The engine sets it
#      from the workflow; unset, it is this machine's default, a 45th of its disk (20 GB on the Mac, ov-1662).
#   3. scripts/lane-gate.py removes target/ after a fully green gate, when the lane is done.
# Lanes only (a linked worktree): the main checkout and CI build as before. Opt out with FARCOOLER_LEAN_BUILD=off.

LEAN_ENV = "FARCOOLER_LEAN_BUILD"
TARGET_MAX_ENV = machine_limits.TARGET_MAX_ENV


def is_linked_worktree(top):
    """True in a `git worktree add` checkout, false in the main checkout."""
    def git(flag):
        out = subprocess.run(["git", "-C", str(top), "rev-parse", flag], capture_output=True, text=True).stdout.strip()
        return (pathlib.Path(top) / out).resolve() if out else None
    git_dir, common = git("--git-dir"), git("--git-common-dir")
    return bool(git_dir and common and git_dir != common)


def lean_wanted(top):
    return not (os.environ.get("CI") or os.environ.get(LEAN_ENV) == "off") and is_linked_worktree(top)


def lean_cargo_env(top):
    """Environment that keeps a lane's target/ small: no debug info unless the caller chose a level. {} outside a lane."""
    if not lean_wanted(top) or "CARGO_PROFILE_DEV_DEBUG" in os.environ:
        return {}
    return {"CARGO_PROFILE_DEV_DEBUG": "0"}


def runs_cargo(cmd):
    return "cargo" in [os.path.basename(a) for a in cmd]


def target_kb(target):
    out = subprocess.run(["du", "-sk", str(target)], capture_output=True, text=True).stdout.split()
    return int(out[0]) if out else 0


def cargo_is_building(target):
    """True when a cargo process holds target/debug/.cargo-lock (a build outside scripts/heavy, say)."""
    for lock in pathlib.Path(target).glob("*/.cargo-lock"):
        try:
            with open(lock, "a+") as f:
                try:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    return True
        except OSError:
            continue
    return False


def trim_target(target, say=print):
    """Over the ceiling: drop the incremental caches, then everything. Call with the machine lock held."""
    target = pathlib.Path(target)
    cap, source = machine_limits.limit(TARGET_MAX_ENV, "target_cap_gb", float)
    if os.environ.get(TARGET_MAX_ENV, "").strip() and source == "machine default":
        say(f"  {TARGET_MAX_ENV}={os.environ[TARGET_MAX_ENV]!r} is not a number; using {cap:g} GB")
    limit = cap * 1024 * 1024  # KB
    if not target.is_dir() or target_kb(target) <= limit:
        return
    if cargo_is_building(target):
        say(f"  {target} is over {cap:g} GB, but cargo is building in it right now; not clearing it")
        return
    for inc in target.glob("*/incremental"):
        shutil.rmtree(inc, ignore_errors=True)
    if target_kb(target) > limit:
        say(f"  {target} is over {limit / 1024 / 1024:g} GB; clearing it (the next build starts cold)")
        marker = target / ".metadata_never_index"
        if not target.is_symlink() and marker.is_file() and not marker.is_symlink():
            # Keep the directory and its Spotlight exclusion in place throughout
            # cleanup, so the next Cargo process never builds an unmarked target.
            try:
                children = list(target.iterdir())
            except OSError:
                children = []  # Like rmtree(ignore_errors=True), leave inaccessible output alone.
            for child in children:
                if child == marker:
                    continue
                if child.is_dir() and not child.is_symlink():
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    try:
                        child.unlink()
                    except OSError:
                        pass
        else:
            shutil.rmtree(target, ignore_errors=True)


def prepare_lane_build(top, say=print):
    """What a lane's cargo command gets: the lean environment, after the ceiling is enforced."""
    env = lean_cargo_env(top)
    if lean_wanted(top):
        trim_target(pathlib.Path(top) / "target", say)
    return env


def lock_path():
    return MACHINE_LOCK_PATH


def lock_wanted(no_lock=False):
    """Locking is on unless --no-lock, or CI is set (separate runners there)."""
    return not (no_lock or os.environ.get("CI"))


# What marks a command as part of a runner step (ov-1845): the runner pins FARCOOLER_WORKFLOW_RUN on every step's
# command, and the native hold names itself in the environment of everything a held agent starts. Inside a step the
# runner already caps the cargo jobs (build_jobs), waits on the load limit, limits steps to build_slots and pauses
# steps for landing checks, so scripts/heavy waits on the load and leaves the machine lock to people's own terminals.
STEP_MARKERS = ("FARCOOLER_WORKFLOW_RUN", "FARCOOLER_NATIVE_HOLD_SOCKETS")


def runner_step(env=None):
    """The marker that puts this process in a runner step, or None outside one."""
    env = os.environ if env is None else env
    return next((name for name in STEP_MARKERS if env.get(name)), None)


def load1():
    return os.getloadavg()[0]


def load5():
    return os.getloadavg()[1]


def wait_for_load(limit=LOAD_LIMIT, poll=30, load=load1, say=print):
    """Wait while `load()` is at or above the limit; say so now and every five minutes."""
    started = time.time()
    announced = 0
    while load() >= limit:
        if time.time() - started >= announced * 300:
            say(f"  waiting: load average {load():.1f} is {limit:.0f} or more", flush=True)
            announced += 1
        time.sleep(poll)


def pid_stopped(pid):
    """True while the process is stopped by a signal (SIGSTOP), as a builder paused for a landing check is."""
    if sys.platform.startswith("linux"):
        try:
            stat = pathlib.Path(f"/proc/{pid}/stat").read_text()
        except OSError:
            return False
        return stat.rpartition(")")[2].lstrip().startswith("T")
    try:
        stat = subprocess.run(["/bin/ps", "-o", "stat=", "-p", str(pid)],
                              capture_output=True, text=True).stdout.strip()
    except OSError:
        return False
    return stat.startswith("T")


def _ticket_pid(ticket):
    return int(ticket.name.split(".")[0].split("-")[1])


def queue_dir(path):
    return path.with_name(path.name + ".queue")


def _python_processes():
    """Legacy takers are Python processes, including wrappers waiting in the queue."""
    if sys.platform.startswith("linux"):
        for proc in pathlib.Path("/proc").iterdir():
            try:
                if proc.name.isdecimal() and (proc / "exe").readlink().name.lower().startswith("python"):
                    yield int(proc.name)
            except OSError:
                continue
    elif sys.platform == "darwin":
        rows = subprocess.check_output(["/bin/ps", "-axo", "pid=,comm="], text=True, errors="replace")
        for row in rows.splitlines():
            fields = row.split(maxsplit=1)
            if len(fields) == 2 and pathlib.Path(fields[1]).name.lower().startswith("python"):
                yield int(fields[0])


def _process_environment(pid):
    if sys.platform.startswith("linux"):
        return pathlib.Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
    # Darwin's KERN_PROCARGS2 returns argc, the executable, padding, argv,
    # then the environment. Keep the NUL separators so paths with spaces work.
    import ctypes
    import struct

    sysctl = ctypes.CDLL(None, use_errno=True).sysctl
    mib = (ctypes.c_int * 3)(1, 49, pid)  # CTL_KERN, KERN_PROCARGS2
    size = ctypes.c_size_t()
    if sysctl(mib, len(mib), None, ctypes.byref(size), None, 0):
        return ()
    buf = ctypes.create_string_buffer(size.value)
    if sysctl(mib, len(mib), buf, ctypes.byref(size), None, 0) or size.value < 4:
        return ()
    argc = struct.unpack_from("=i", buf)[0]
    if argc <= 0:
        return ()
    _, _, rest = buf.raw[4:size.value].partition(b"\0")
    return rest.lstrip(b"\0").split(b"\0")[argc:]


def _process_cwd(pid):
    if sys.platform.startswith("linux"):
        return pathlib.Path(f"/proc/{pid}/cwd").readlink()
    rows = subprocess.check_output(["/usr/sbin/lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"],
                                   stderr=subprocess.DEVNULL, text=True, errors="surrogateescape")
    return pathlib.Path(next(line[1:] for line in rows.splitlines() if line.startswith("n")))


def legacy_queues(canonical):
    """Discover the temp roots of jobs still running code from before ov-1416."""
    roots = {pathlib.Path("/var/tmp"), pathlib.Path("/usr/tmp")}
    for pid in _python_processes():
        try:
            for entry in _process_environment(pid):
                key, _, value = entry.partition(b"=")
                if key in (b"TMPDIR", b"TEMP", b"TMP") and value:
                    root = pathlib.Path(os.fsdecode(value))
                    roots.add(root if root.is_absolute() else _process_cwd(pid) / root)
        except (OSError, subprocess.CalledProcessError, StopIteration):
            continue  # The process can exit while we inspect it.
    canonical = canonical.resolve()
    queues = set()
    for root in roots:
        try:
            qd = (root / canonical.name).resolve(strict=True)
            if qd != canonical and qd.is_dir():
                queues.add(qd)
        except (OSError, RuntimeError):
            continue
    return sorted(queues)


def pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass  # a process whose signals are restricted can still be visible in the process table
    # kill(pid, 0) also succeeds for zombies. A stopped parent may never reap
    # one, so an unreaped wrapper must not keep its place in the heavy queue.
    if sys.platform.startswith("linux"):
        try:
            stat = pathlib.Path(f"/proc/{pid}/stat").read_text()
        except OSError:
            return True
        return not stat.rpartition(")")[2].lstrip().startswith(("Z", "X"))
    try:
        stat = subprocess.run(["/bin/ps", "-o", "stat=", "-p", str(pid)],
                              capture_output=True, text=True).stdout.strip()
    except OSError:
        return True
    return not stat.startswith("Z")


# A holder keeps an flock on its own ticket for as long as it holds its place (ov-1846), and the ticket's second
# line says so. Liveness is that flock, not the PID in the name: a taker inside a PID namespace (a step's lane-gate
# under bwrap --unshare-pid) knows itself as PID 2, which on the host is kthreadd and always alive. The holder's real
# PID, for the "is it stopped" check, is the one the kernel lists for that flock in /proc/locks, which it gives in
# this reader's own PID namespace. Tickets without the line (a test's, or one from before ov-1846) go by their PID.
FLOCK_MARK = "liveness: flock"


def _flock_free(path):
    """True when no one holds an flock on `path`, False when someone does, None when it cannot be opened."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return None
    try:
        fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)  # shared: two readers never fail each other's look
        return True
    except BlockingIOError:
        return False
    except OSError:
        return None
    finally:
        os.close(fd)


def flock_holder(path, locks=None):
    """The PID, as this process sees it, of whoever holds the write flock on `path`; None when unknown.

    Linux lists every lock in /proc/locks with the PID translated into the reader's namespace (0 when the holder
    is outside it). Elsewhere there is no list, and no PID namespace either, so the caller uses the ticket's own PID."""
    try:
        st = os.stat(path, follow_symlinks=False)
        if locks is None:
            locks = pathlib.Path("/proc/locks").read_text()
    except OSError:
        return None
    want = (os.major(st.st_dev), os.minor(st.st_dev), st.st_ino)
    for line in locks.splitlines():
        fields = line.split()
        if len(fields) < 6 or fields[1] != "FLOCK" or fields[3] != "WRITE":
            continue  # a blocked waiter ("->"), a POSIX lock, or a shared look by another reader
        try:
            major, minor, ino = fields[5].split(":")
            if (int(major, 16), int(minor, 16), int(ino)) == want and int(fields[4]) > 0:
                return int(fields[4])
        except ValueError:
            continue
    return None


def _ticket_holder(ticket, text):
    """(alive, PID to check for a stop) for one ticket and its text."""
    if FLOCK_MARK not in text.splitlines()[1:]:
        pid = _ticket_pid(ticket)
        return pid_alive(pid), pid
    free = _flock_free(ticket)
    if free is not False:
        return False, None  # no one holds it: its holder is gone, whatever its PID names (or the ticket is)
    if sys.platform.startswith("linux"):
        return True, flock_holder(ticket)
    return True, _ticket_pid(ticket)


def _tickets(qd):
    """The queue, oldest first: (ticket path, text's first line, holder's PID or None). A dead holder's ticket is deleted."""
    out = []
    for t in sorted(qd.glob("*.ticket")):
        try:
            text = t.read_text()
            alive, pid = _ticket_holder(t, text)
            if not alive:
                t.unlink(missing_ok=True)
                continue
            shown = (text.strip().splitlines() or [""])[0]
            if pid is not None and pid != _ticket_pid(t):
                shown += f" (PID {pid} on this host)"
            out.append((t, shown, pid))
        except (OSError, ValueError, IndexError):
            continue
    return out


def live_tickets(qd):
    """The queue, oldest first: (ticket path, text). A ticket whose holder is gone is deleted."""
    return [(t, text) for t, text, _ in _tickets(qd)]


def read_holder(path):
    """Who is at the head of the queue: the one running now."""
    held = live_tickets(queue_dir(path))
    return held[0][1] if held else "an unknown holder"


def _why_passed(pair):
    """Why nothing waits for this (ticket, text[, holder PID]): its job is not running, or never was one. None for a
    real job, and for a holder whose PID this process cannot see."""
    ticket, text, *pid = pair
    if text.startswith(FIXTURE_HOLDER):
        return "is a test fixture"
    pid = pid[0] if pid else _ticket_pid(ticket)
    return "is stopped" if pid is not None and pid_stopped(pid) else None


def _in_the_way(qd, ticket, machine, landing):
    """The (why, text) of each ticket `ticket` must pass to run now; None when one of them may be running.

    A landing gate looks at what could be running: the oldest ticket of each queue, and any that passed others.
    Anyone else keeps their turn, so every ticket ahead of theirs counts, plus the oldest of each older queue.
    """
    queue = _tickets(qd)
    if landing:
        ahead = [pair for i, pair in enumerate(queue) if i == 0 or pair[0].name.startswith(FRONT)]
    else:
        names = [pair[0] for pair in queue]
        ahead = queue[:names.index(ticket)] if ticket in names else queue
    found = [(_why_passed(pair), pair[1]) for pair in ahead if pair[0] != ticket]
    if any(why is None for why, _ in found):
        return None  # before the older queues, which take a look at every Python process to find
    for old in legacy_queues(qd) if machine else []:
        for pair in _tickets(old)[:1]:
            found.append((_why_passed(pair), pair[1]))
    return None if any(why is None for why, _ in found) else found


def _pass_idle(qd, ticket, machine, landing):
    """Move `ticket` to the front when whatever is in its way is stopped or a fixture: (new path, what it
    passed), else None (ov-1732, ov-1736).

    The engine pauses builders for a landing check, the holder of this lock among them, and a stopped job uses
    nothing. At the front, this taker is the holder every other one sees: a stopped waiter that is continued
    waits for it, as does anyone else.
    """
    if not _in_the_way(qd, ticket, machine, landing):
        return None  # a real job is ahead; don't touch the latch the engine takes to pause builders
    with open(qd / ".enter", "a+") as enter:  # one taker at a time looks and moves
        fcntl.flock(enter, fcntl.LOCK_EX)
        passed = _in_the_way(qd, ticket, machine, landing)
        if not passed:
            return None
        front = qd / f"{FRONT}{os.getpid()}.ticket"
        os.rename(ticket, front)
        return front, passed


@contextlib.contextmanager
def machine_lock(worktree, job, path=None, poll=LOCK_POLL, announce=60, say=print, landing=False):
    """Wait in a first-come, first-served queue for the machine-wide heavy-job lock; hold it for the block.

    A ticket file named by arrival time and PID is the place in line; the oldest ticket whose
    process is alive runs, and a ticket left by a dead process is deleted. A flock is not a
    queue (the releaser retakes it before a waiter polls), which is why this is tickets.
    A waiter names the holder and how many are ahead. A holder that is stopped or a test fixture is passed
    (`_pass_idle`); a `landing` gate passes it ahead of other waiters too.
    """
    if os.environ.get(HELD_ENV):  # an ancestor (scripts/heavy) already holds the place; waiting on ourselves would deadlock
        yield
        return
    machine = path is None
    path = path or lock_path()
    qd = queue_dir(path)
    qd.mkdir(parents=True, exist_ok=True)
    text = f"worktree {worktree}, PID {os.getpid()}, started {time.strftime('%Y-%m-%d %H:%M:%S')}, running {job}\n"
    with open(qd / ".enter", "a+") as enter:  # taking a number is one step at a time, so numbers match arrival
        fcntl.flock(enter, fcntl.LOCK_EX)
        ticket = qd / f"{time.time_ns():020d}-{os.getpid()}.ticket"
        tmp = qd / f".new-{os.getpid()}-{time.time_ns()}"
        tmp.write_text(f"{text}{FLOCK_MARK}\n")
        # The place is held by this flock (ov-1846): taken before the ticket is visible, kept across the move to the
        # front (a rename keeps the file), and let go by the kernel however this process ends.
        held = open(tmp, "rb")
        fcntl.flock(held, fcntl.LOCK_EX)
        os.rename(tmp, ticket)
    started = time.time()
    announced = -1
    try:
        while True:
            queue = _tickets(qd)
            if not queue or queue[0][0] == ticket:
                # Old wrappers already in flight hold tickets in their own
                # temp roots. Let those queues drain before admitting this head.
                legacy = min((pair for old in legacy_queues(qd) for pair in _tickets(old)),
                             key=lambda pair: (_why_passed(pair) is not None, pair[0].name),
                             default=None) if machine else None
                if not legacy:
                    break
                queue.insert(0, legacy)
            moved = _pass_idle(qd, ticket, machine, landing)
            if moved:
                ticket, passed = moved
                for why, holder in passed:
                    say(f"  passing a heavy-job lock holder that {why}: {holder}; running {job} now", flush=True)
                break
            if time.time() - started >= (announced + 1) * announce:
                announced += 1
                ahead = [i for i, pair in enumerate(queue) if pair[0] == ticket]
                say(f"  waiting for the machine-wide heavy-job lock ({job}); held by {queue[0][1]} ({ahead[0] if ahead else len(queue)} in line ahead of you)", flush=True)
            time.sleep(poll)
        yield
    finally:
        ticket.unlink(missing_ok=True)
        held.close()

# ---- light runs (ov-843)
#
# A reviewer's two-minute filtered test waited an hour behind whole lane-gates. `scripts/heavy --light -- <command>`
# skips the gate queue and takes one of LIGHT_SLOTS (2) light slots instead, still waiting for the load to be under the
# limit. It is an explicit flag, not detection: guessing "this looks short" from a command line fails open (a missed
# spelling slips a whole suite past the queue), while a flag the caller must type fails closed. The flag is also
# checked: light_refusal() accepts only a recognized filtered shape (cargo test or nextest with -p and a filter, vitest
# run with a file, swift test --filter) in a checkout whose target/ is already built (a cold build is not light), and
# says why when it refuses. Full gates and everything else stay one at a time in the queue.

LIGHT_SLOTS = 2
LIGHT_SLOTS_ENV = "HEAVY_LIGHT_SLOTS"
_CARGO_VALUE_FLAGS = {"-p", "--package", "-E", "--filter-expr", "--features", "-F", "--profile", "--cargo-profile", "-P", "--target",
                      "--test", "--bin", "--example", "--bench", "--manifest-path", "-j", "--jobs", "--exclude", "--target-dir",
                      "--config", "-Z", "--color", "--message-format", "--run-ignored", "--partition", "--test-threads",
                      "--retries", "--max-fail", "-T", "--threads", "--build-jobs"}
_WHOLE_FLAGS = {"--workspace", "--all"}


def _positionals(args):
    """Non-flag arguments of a cargo test or nextest command line, before and after `--`."""
    before, after, i, dashed = [], [], 0, False
    while i < len(args):
        a = args[i]
        if dashed:
            if not a.startswith("-"):
                after.append(a)
        elif a == "--":
            dashed = True
        elif a.startswith("-"):
            if a in _CARGO_VALUE_FLAGS:
                i += 1
        else:
            before.append(a)
        i += 1
    return before, after


def _manifest_arg(args):
    """The --manifest-path value of a cargo command line (either spelling), or None. Stops at `--`."""
    for i, a in enumerate(args):
        if a == "--":
            return None
        if a == "--manifest-path":
            return args[i + 1] if i + 1 < len(args) else ""
        if a.startswith("--manifest-path="):
            return a.split("=", 1)[1]
    return None


def _has_table(manifest, table):
    try:
        return any(line.strip() == table for line in pathlib.Path(manifest).read_text().splitlines())
    except OSError:
        return False


def _manifest_target(manifest, top):
    """Where cargo puts target/ for `manifest` (ov-847): the target/ of the nearest workspace root at or above the
    crate's directory, up to the repo top, else the crate's own. Crates/web is a workspace of its own."""
    d = manifest.parent
    while True:
        if _has_table(d / "Cargo.toml", "[workspace]"):
            return d / "target"
        if d == top or d.parent == d:
            return manifest.parent / "target"
        d = d.parent


def light_refusal(cmd, top=None):
    """None when `cmd` may run as a light run, else the reason it may not (a plain sentence)."""
    tool = os.path.basename(cmd[0]) if cmd else ""
    if tool not in ("cargo", "vitest", "swift", "npx"):
        return "only a direct cargo, vitest or swift test command can be light; anything else (a script, sh -c) queues"
    rest = list(cmd[1:])
    if tool == "cargo":
        if rest[:1] and rest[0].startswith("+"):
            rest = rest[1:]
        if rest[:2] in (["nextest", "run"], ["nextest", "r"]):
            rest, nextest = rest[2:], True
        elif rest[:1] in (["test"], ["t"]):
            rest, nextest = rest[1:], False
        else:
            return "light cargo is `cargo test` or `cargo nextest run`; builds, clippy and the rest queue"
        if any(a in _WHOLE_FLAGS or a == "--exclude" or a.startswith("--exclude=") for a in rest):
            return "--workspace, --all and --exclude mean a whole-workspace run; it queues"
        manifest = _manifest_arg(rest)
        target = None
        if manifest is not None:
            # A crate outside the root workspace (crates/web) is named by its manifest, not by -p (ov-847). The path must
            # resolve (symlinks followed) to a Cargo.toml under the repo, and name a package, not a virtual workspace.
            if top is None:
                return "--manifest-path needs the repo top-level to check it against"
            real_top = pathlib.Path(top).resolve()
            mp = pathlib.Path(manifest).resolve()
            if not manifest or mp.name != "Cargo.toml" or not mp.is_file():
                return f"--manifest-path {manifest or '(empty)'} is not a Cargo.toml that exists; it queues"
            if real_top != mp and real_top not in mp.parents:
                return f"--manifest-path {manifest} is outside this repo; it queues"
            if not _has_table(mp, "[package]"):
                return f"--manifest-path {manifest} is a virtual workspace, which would build every member; it queues"
            target = _manifest_target(mp, real_top)
        elif not any(a in ("-p", "--package") or a.startswith("--package=") for a in rest):
            return "light cargo needs -p <crate> or --manifest-path <crate>/Cargo.toml; without them cargo may build the whole workspace"
        before, after = _positionals(rest)
        if not (before or after or (nextest and any(a in ("-E", "--filter-expr") or a.startswith("--filter-expr=") for a in rest))):
            return "light cargo needs a test-name filter (or nextest -E); a whole crate's suite queues"
        if top is not None and not ((target or pathlib.Path(top) / "target") / "debug").is_dir():
            return "target/debug is not built here, so this would be a cold build; it queues"
        return None
    if tool == "swift":
        if rest[:1] != ["test"] or not any(a == "--filter" or a.startswith("--filter=") for a in rest):
            return "light swift is `swift test --filter <name>`"
        return None
    if tool == "npx":
        if rest[:1] != ["vitest"]:
            return "light npx is `npx vitest run <file>`"
        rest = rest[1:]
    if rest[:1] != ["run"] or not [a for a in rest[1:] if not a.startswith("-")]:
        return "light vitest is `vitest run <file or name filter>`"
    return None


def light_dir(path=None):
    path = path or lock_path()
    return path.with_name(path.name + ".light")


@contextlib.contextmanager
def light_slot(job, path=None, slots=None, limit=LOAD_LIMIT, load=load5, poll=LOCK_POLL, announce=60, say=print):
    """Hold one of `slots` light slots (default 2) for the block, taking it only while load() is under `limit`.

    The count and the load are checked together under one flock, so two arrivals cannot both take the last slot.
    A slot whose process died is dropped. The gate queue is never consulted."""
    d = light_dir(path)
    d.mkdir(parents=True, exist_ok=True)
    slots = int(os.environ.get(LIGHT_SLOTS_ENV, LIGHT_SLOTS)) if slots is None else slots
    mine = d / f"{os.getpid()}-{time.time_ns()}.slot"
    started, announced = time.time(), -1
    while True:
        why = None
        with open(d / ".enter", "a+") as enter:
            fcntl.flock(enter, fcntl.LOCK_EX)
            live = []
            for s in sorted(d.glob("*.slot")):
                if pid_alive(int(s.name.split("-")[0])):
                    live.append(s)
                else:
                    s.unlink(missing_ok=True)
            if len(live) >= slots:
                why = f"all {slots} light slots are in use"
            elif load() >= limit:
                why = f"5-minute load average {load():.1f} is {limit:.0f} or more"
            else:
                mine.write_text(f"PID {os.getpid()}, running {job}\n")
                break
        if time.time() - started >= (announced + 1) * announce:
            announced += 1
            say(f"  light run waiting: {why} ({job})", flush=True)
        time.sleep(poll)
    try:
        yield
    finally:
        mine.unlink(missing_ok=True)


def self_test():
    from unittest.mock import patch

    # scripts/heavy sets this for real nested commands. Our private test queues
    # need fresh takers even when the suite itself runs inside that wrapper.
    with patch.dict(os.environ):
        os.environ.pop(HELD_ENV, None)
        os.environ["FC_MACHINE_BUDGET_HELD"] = "1"  # its stand-in builds take none of the machine's CPU slots (ov-1887)
        for name in STEP_MARKERS:  # the suite runs inside a runner step too; its takers are a person's unless a test says not
            os.environ.pop(name, None)
        return _self_test()


def _self_test():
    import re
    import threading

    fails = []

    def expect(what, got, want):
        if got != want:
            fails.append(f"{what}: got {got!r}, want {want!r}")

    here = pathlib.Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        lock = t / "test-gate.lock"  # not the real lock's name, which it would find through any TMPDIR here
        heavy = str(t / "heavy")
        pathlib.Path(heavy).write_text(
            f"#!{sys.executable}\n"
            "import runpy, sys\n"
            f"sys.path.insert(0, {str(here)!r})\n"
            "import heavy_lock as hl\n"
            f"hl.MACHINE_LOCK_PATH = hl.pathlib.Path({str(lock)!r})\n"
            "from pathlib import Path\n"
            "discover = hl.legacy_queues\n"
            f"hl.legacy_queues = lambda queue: [q for q in discover(queue) if Path({str(t.resolve())!r}) in q.parents]\n"
            f"runpy.run_path({str(here / 'heavy')!r}, run_name='__main__')\n"
        )
        pathlib.Path(heavy).chmod(0o700)
        env = {**os.environ, "TMPDIR": str(t), "HEAVY_POLL": "0.05", "HEAVY_LOAD_LIMIT": "100000"}
        env.pop("CI", None)
        env.pop("FARCOOLER_OPERATION_BINDING", None)
        for name in STEP_MARKERS:
            env.pop(name, None)

        # In-process: a second taker waits, names the first, and the note goes with the lock.
        said, order = [], []
        held, go = threading.Event(), threading.Event()

        def first():
            with machine_lock("/wt/first", "rust", path=lock, poll=0.05):
                order.append("first in")
                held.set()
                go.wait(5)
                order.append("first out")

        def second():
            with machine_lock("/wt/second", "swift", path=lock, poll=0.05, announce=0.1, say=lambda m, **k: said.append(m)):
                order.append("second in")

        a = threading.Thread(target=first)
        a.start()
        held.wait(5)
        b = threading.Thread(target=second)
        b.start()
        time.sleep(0.4)
        expect("the second taker has not started while the first holds the lock", order, ["first in"])
        go.set()
        a.join(5)
        b.join(5)
        expect("the second taker ran after the first let go", order, ["first in", "first out", "second in"])
        expect("the waiter names the holder's worktree, PID and start time",
               bool(said) and "/wt/first" in said[0] and f"PID {os.getpid()}" in said[0]
               and re.search(r"started \d{4}-\d\d-\d\d \d\d:\d\d:\d\d", said[0]) is not None, True)
        expect("the ticket goes when the lock does", list(queue_dir(lock).glob("*.ticket")), [])
        expect("CI turns the lock off", (os.environ.update(CI="1"), lock_wanted())[1], False)
        os.environ.pop("CI")
        expect("--no-lock turns the lock off", lock_wanted(True), False)
        expect("otherwise it is on", lock_wanted(), True)

        # A landing gate passes a stopped holder, and only a stopped one; a second landing gate still waits (ov-1732).
        holder = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        held_ticket = queue_dir(lock) / f"{1:020d}-{holder.pid}.ticket"
        held_ticket.write_text("worktree /wt/builder, PID 1, started now, running tests\n")
        order.clear()
        release = threading.Event()

        def landing(name):
            with machine_lock(f"/wt/{name}", name, path=lock, poll=0.01, say=lambda *a, **k: None, landing=True):
                order.append(name)
                release.wait(10)

        first_gate = threading.Thread(target=landing, args=("first gate",))
        second_gate = threading.Thread(target=landing, args=("second gate",))
        try:
            first_gate.start()
            time.sleep(0.2)
            expect("a landing gate waits behind a running holder", order, [])
            os.kill(holder.pid, signal.SIGSTOP)
            deadline = time.time() + 10
            while not order and time.time() < deadline:
                time.sleep(0.01)
            expect("a landing gate passes a stopped holder", order, ["first gate"])
            expect("... and is then the holder every other taker sees", "/wt/first gate" in read_holder(lock), True)
            second_gate.start()
            time.sleep(0.2)
            expect("a second landing gate waits for the first", order, ["first gate"])
        finally:
            release.set()
            first_gate.join(10)
            second_gate.join(10)
            holder.kill()
            holder.wait()
        expect("the second landing gate ran after the first", order, ["first gate", "second gate"])
        held_ticket.unlink(missing_ok=True)

        # Any taker passes a holder that is stopped, or a test's, and says so; never a running one (ov-1736).
        for what, note, stop, why in (("stopped", "worktree /wt/builder", True, "is stopped"),
                                      ("fixture", "worktree /fixture/paused-builder", False, "is a test fixture")):
            holder = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
            held_ticket = queue_dir(lock) / f"{1:020d}-{holder.pid}.ticket"
            held_ticket.write_text(f"{note}, PID {holder.pid}, started now, running tests\n")
            try:
                if stop:
                    os.kill(holder.pid, signal.SIGSTOP)
                    deadline = time.time() + 10
                    while not pid_stopped(holder.pid) and time.time() < deadline:
                        time.sleep(0.01)
                told, ran = [], []

                def plain():
                    with machine_lock("/wt/plain", "x", path=lock, poll=0.01, say=lambda m, **k: told.append(m)):
                        ran.append("ran")

                th = threading.Thread(target=plain, daemon=True)
                th.start()
                th.join(10)
                expect(f"a taker passes a {what} holder", ran, ["ran"])
                expect(f"... and the line names the {what} holder and why",
                       any(why in line and note in line for line in told), True)
            finally:
                holder.kill()
                holder.wait()
                th.join(10)
                held_ticket.unlink(missing_ok=True)

        # A running ticket behind a stopped one still has its turn first.
        stopped, running = (subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"]) for _ in range(2))
        tickets = []
        try:
            for number, proc in ((1, stopped), (2, running)):
                tickets.append(queue_dir(lock) / f"{number:020d}-{proc.pid}.ticket")
                tickets[-1].write_text(f"worktree /wt/{number}, PID {proc.pid}, started now, running tests\n")
            os.kill(stopped.pid, signal.SIGSTOP)
            ran = []

            def behind():
                with machine_lock("/wt/behind", "x", path=lock, poll=0.01, say=lambda *a, **k: None):
                    ran.append("ran")

            th = threading.Thread(target=behind, daemon=True)
            th.start()
            time.sleep(0.3)
            expect("a taker waits for a running ticket behind a stopped one", ran, [])
            tickets[1].unlink()
            th.join(10)
            expect("... and passes the stopped one once that is gone", ran, ["ran"])
        finally:
            for proc in (stopped, running):
                proc.kill()
                proc.wait()
            for held_ticket in tickets:
                held_ticket.unlink(missing_ok=True)

        # ov-1846: a real holder, as a step's lane-gate is, plain and inside a PID namespace (bwrap --unshare-pid, where
        # it is PID 2 and the host's PID 2 is kthreadd). Paused, a landing gate passes it at once; ended, its ticket goes
        # at the next look, whatever PID its name gives.
        holder_driver = ("import pathlib, sys, time\nsys.path.insert(0, sys.argv[1])\nimport heavy_lock as hl\n"
                         "with hl.machine_lock('/wt/step', 'timing the gate', path=pathlib.Path(sys.argv[2]), poll=0.01):\n"
                         "    pathlib.Path(sys.argv[3]).touch()\n    time.sleep(120)\n")
        sandbox = ["bwrap", "--unshare-pid", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc",
                   "--bind", str(t), str(t)]
        try:
            sandboxed = shutil.which("bwrap") is not None and subprocess.run(
                [*sandbox, "true"], capture_output=True, timeout=10).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            sandboxed = False
        if not sandboxed:
            print("heavy_lock self-test: no working bwrap --unshare-pid here; the PID-namespace holder is not tested")
        for where, prefix in (("plain", []), ("in a PID namespace", sandbox)) if sandboxed else (("plain", []),):
            ready = t / f"step ready {len(prefix)}"
            holder = subprocess.Popen([*prefix, sys.executable, "-c", holder_driver, str(here), str(lock), str(ready)],
                                      start_new_session=True)
            order.clear()
            release.clear()
            gate = threading.Thread(target=landing, args=(f"landing past {where}",))
            try:
                deadline = time.time() + 10
                while not ready.exists() and time.time() < deadline:
                    time.sleep(0.01)
                (ticket, _, host_pid), = _tickets(queue_dir(lock))
                named = _ticket_pid(ticket)
                try:
                    host_cmd = pathlib.Path(f"/proc/{host_pid}/cmdline").read_bytes().split(b"\0")
                except OSError:  # no /proc (macOS): the named PID is the holder's
                    host_cmd = [str(ready).encode()] if host_pid == named else []
                expect(f"the holder {where} is found by its flock, at its own PID here", str(ready).encode() in host_cmd, True)
                if prefix:
                    expect("... which is not the PID inside its namespace", (named != host_pid, pid_alive(named)), (True, True))
                gate.start()
                time.sleep(0.2)
                expect(f"a landing gate waits behind a running holder {where}", order, [])
                os.killpg(holder.pid, signal.SIGSTOP)  # as the runner pauses a step: its whole group
                deadline = time.time() + 10
                while not order and time.time() < deadline:
                    time.sleep(0.01)
                expect(f"a landing gate passes a paused holder {where}", order, [f"landing past {where}"])
                release.set()
                gate.join(10)
                os.killpg(holder.pid, signal.SIGKILL)
                holder.wait()
                deadline = time.time() + 10  # a namespace's processes die just after its outer bwrap is reaped
                while pid_alive(host_pid) and time.time() < deadline:
                    time.sleep(0.01)
                expect(f"an ended holder {where} is dropped at the next look, its named PID {named} alive or not",
                       (_tickets(queue_dir(lock)), ticket.exists()), ([], False))
            finally:
                release.set()
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(holder.pid, signal.SIGKILL)
                holder.wait()
                if gate.ident:
                    gate.join(10)
                for left in queue_dir(lock).glob("*.ticket"):
                    left.unlink()

        # A ticket kept by an flock no one holds is dropped at the first look, though the PID it names is alive.
        for named in (os.getpid(), 2):
            ticket = queue_dir(lock) / f"{1:020d}-{named}.ticket"
            ticket.write_text(f"worktree /wt/sandboxed, PID {named}, started earlier, running tests\n{FLOCK_MARK}\n")
            expect(f"an unheld flock ticket naming live PID {named} is dropped at once", (live_tickets(queue_dir(lock)), ticket.exists()), ([], False))
        expect("/proc/locks: the write flock's holder, not a waiter's or a reader's",
               flock_holder(lock.parent, locks="1: FLOCK  ADVISORY  READ  10 00:00:1 0 EOF\n1: -> FLOCK  ADVISORY  WRITE 11 00:00:1 0 EOF\n"
                            f"2: FLOCK  ADVISORY  WRITE 12 {os.major(lock.parent.stat().st_dev):02x}:{os.minor(lock.parent.stat().st_dev):02x}:{lock.parent.stat().st_ino} 0 EOF\n"),
               12)

        # The same for an older temp-folder queue, which only the machine lock looks for: the Dec 7 leak.
        old_tmp = t / "stopped temp"
        old_queue = queue_dir(old_tmp / lock.name)
        old_queue.mkdir(parents=True)
        holder = subprocess.Popen([sys.executable, "-c", "import time; print(flush=True); time.sleep(60)"],
                                  env={**env, "TMPDIR": str(old_tmp)}, stdout=subprocess.PIPE)
        try:
            holder.stdout.readline()
            (old_queue / f"{1:020d}-{holder.pid}.ticket").write_text(
                f"worktree /fixture/paused-builder, PID {holder.pid}, started earlier, running tests\n")
            os.kill(holder.pid, signal.SIGSTOP)
            done = subprocess.run([heavy, "--", "echo", "passed"], env=env, capture_output=True, text=True, timeout=20)
            expect("a wrapper passes a stopped fixture in an older queue, and says so",
                   (done.stdout.strip(), "passing a heavy-job lock holder" in done.stderr
                    and f"PID {holder.pid}" in done.stderr), ("passed", True))
        finally:
            holder.kill()
            holder.wait()
            holder.stdout.close()
            shutil.rmtree(old_tmp)

        # First come, first served: five takers arrive 0.1s apart while the first holds; they run in arrival order.
        # (A bare flock would let whichever polled first win.)
        order.clear()
        gate = threading.Event()
        def taker(n):
            with machine_lock(f"/wt/{n}", f"job{n}", path=lock, poll=0.01, say=lambda *a, **k: None):
                order.append(n)
                if n == 0:
                    gate.wait(5)
                time.sleep(0.02)
        ths = []
        for n in range(5):
            th = threading.Thread(target=taker, args=(n,))
            th.start()
            ths.append(th)
            time.sleep(0.1)
        gate.set()
        for th in ths:
            th.join(5)
        expect("takers run in arrival order", order, [0, 1, 2, 3, 4])

        # A ticket left by a dead process is skipped (and cleaned up), not waited on.
        dead = subprocess.Popen([sys.executable, "-c", "pass"])
        dead.wait()
        qd = queue_dir(lock)
        (qd / f"{1:020d}-{dead.pid}.ticket").write_text("worktree /wt/dead, PID gone\n")
        got = []
        th = threading.Thread(target=lambda: [got.append("ran") for _ in [machine_lock("/wt/live", "x", path=lock, poll=0.01, say=print).__enter__()]])
        th.start()
        th.join(2)
        expect("a dead holder's ticket is skipped", (got, list(qd.glob(f"*-{dead.pid}.ticket"))), (["ran"], []))
        for t in qd.glob("*.ticket"):
            t.unlink()

        # Keep the child unreaped while a real waiter encounters its ticket.
        zombie = subprocess.Popen([sys.executable, "-c", "pass"])
        ticket = qd / f"{1:020d}-{zombie.pid}.ticket"
        try:
            deadline = time.monotonic() + 2
            while not subprocess.run(["/bin/ps", "-o", "stat=", "-p", str(zombie.pid)],
                                     capture_output=True, text=True).stdout.strip().startswith("Z"):
                if time.monotonic() >= deadline:
                    raise AssertionError("fixture child did not become a zombie")
                time.sleep(0.01)
            ticket.write_text(f"worktree /wt/zombie, PID {zombie.pid}\n")
            try:
                waiter = subprocess.run([heavy, "--", "echo", "zombie-skipped"], env=env,
                                        capture_output=True, text=True, timeout=2)
                expect("an unreaped zombie's ticket is skipped",
                       (waiter.stdout.strip(), ticket.exists()), ("zombie-skipped", False))
            except subprocess.TimeoutExpired:
                fails.append("a waiter remained blocked on an unreaped zombie")
        finally:
            zombie.wait()
            ticket.unlink(missing_ok=True)

        # Nested: a command run by scripts/heavy that itself takes the lock (train-gate.sh running lane-gate) does not wait on its parent.
        out = subprocess.run([heavy, "--", sys.executable, str(here / "heavy"), "--", "echo", "nested-ok"], env=env, capture_output=True, text=True, timeout=10).stdout
        expect("a nested wrapper does not deadlock behind its parent", out.strip(), "nested-ok")

        # Through the real wrapper: the wrapper holds the lock, so an in-process taker waits and names it.
        marks = t / "marks"
        p = subprocess.Popen([heavy, "--", "sh", "-c", f'echo wrapper-in >> "{marks}"; sleep 1; echo wrapper-out >> "{marks}"; exit 7'],
                             env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        deadline = time.time() + 5
        while not marks.exists() and time.time() < deadline:
            time.sleep(0.02)
        said2 = []
        with machine_lock("/wt/gate", "lane-gate job", path=lock, poll=0.05, announce=0.1, say=lambda m, **k: said2.append(m)):
            with open(marks, "a") as m:
                m.write("gate-in\n")
        out = p.communicate()[0]
        expect("lane-gate's lock waits for scripts/heavy", marks.read_text().split(), ["wrapper-in", "wrapper-out", "gate-in"])
        expect("... and names the wrapper's command", bool(said2) and "sh -c" in said2[0] and f"PID {p.pid}" in said2[0], True)
        expect("the wrapper passes the command's exit status through", p.returncode, 7)

        # Two wrappers at once: the second prints who holds the lock, and they never overlap.
        marks.write_text("")
        release = t / "release-wrapper"
        output = t / "waiting-wrapper-output"
        holder_cmd = f'echo one-in >> "{marks}"; while [ ! -e "{release}" ]; do sleep 0.05; done; echo one-out >> "{marks}"'
        waiter_cmd = f'echo two-in >> "{marks}"; echo two-out >> "{marks}"'
        env2 = {**env, "HEAVY_ANNOUNCE": "0.1"}
        p1 = subprocess.Popen([heavy, "--", "sh", "-c", holder_cmd], env=env2, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        p2 = None
        try:
            deadline = time.monotonic() + 10
            while not marks.read_text().strip() and time.monotonic() < deadline:
                time.sleep(0.02)
            with output.open("w") as waiter_output:
                other_tmp = t / "other temp"
                other_tmp.mkdir()
                p2 = subprocess.Popen([heavy, "--", "sh", "-c", waiter_cmd], env={**env2, "TMPDIR": str(other_tmp)},
                                      stdout=waiter_output, stderr=subprocess.STDOUT, text=True)
                deadline = time.monotonic() + 10
                while "held by worktree" not in output.read_text() and time.monotonic() < deadline and p2.poll() is None:
                    time.sleep(0.02)
                release.touch()
                p2.wait(timeout=10)
            o1 = p1.communicate(timeout=10)[0]
            o2 = output.read_text()
        finally:
            release.touch()
            for proc in (p1, p2):
                if proc is not None and proc.poll() is None:
                    proc.kill()
                    proc.wait()
        expect("unbound wrappers with different TMPDIRs do not overlap", marks.read_text().split(), ["one-in", "one-out", "two-in", "two-out"])
        expect("the waiting wrapper names the holder", "held by worktree" in o2 and f"PID {p1.pid}" in o2, True)
        expect("the holder says nothing of waiting", "waiting" in o1, False)

        # A wrapper already running the old code has published only a legacy
        # ticket. A new bound landing taker must drain it even with another TMPDIR.
        marks.write_text("")
        release.unlink()
        output.write_text("")
        legacy_lock = other_tmp / lock.name
        legacy_driver = (
            "import sys; sys.path.insert(0, sys.argv[1]); import heavy_lock as hl\n"
            "with hl.machine_lock('/wt/legacy', 'tests', path=hl.pathlib.Path(sys.argv[2])):\n"
            "    hl.subprocess.run(['sh', '-c', sys.argv[3]], check=True)\n"
        )
        with subprocess.Popen([sys.executable, "-c", legacy_driver, str(here), str(legacy_lock), holder_cmd],
                              env={**env, "TMPDIR": str(other_tmp)}) as legacy:
            try:
                deadline = time.monotonic() + 5
                while not marks.read_text() and time.monotonic() < deadline:
                    time.sleep(0.02)
                with output.open("w") as log, subprocess.Popen(
                    [heavy, "--", "sh", "-c", waiter_cmd],
                    env={**env2, "FARCOOLER_OPERATION_BINDING": "landing"}, stdout=log, stderr=log,
                ) as landing:
                    try:
                        deadline = time.monotonic() + 5
                        while "held by worktree" not in output.read_text() and landing.poll() is None and time.monotonic() < deadline:
                            time.sleep(0.02)
                    finally:
                        release.touch()
                    landing.wait(timeout=10)
            finally:
                release.touch()
        expect("landing waits for the old TMPDIR holder to release",
               marks.read_text().split(), ["one-in", "one-out", "two-in", "two-out"])
        expect("the landing waiter names the old holder",
               f"PID {legacy.pid}" in output.read_text(), True)

        # --no-lock and CI let them overlap.
        for how, e, extra in (("--no-lock", env2, ["--no-lock"]), ("CI", {**env2, "CI": "true"}, [])):
            marks.write_text("")
            c = lambda n: [heavy, *extra, "--", "sh", "-c", f'echo {n}-in >> "{marks}"; sleep 0.6; echo {n}-out >> "{marks}"']
            p1 = subprocess.Popen(c("one"), env=e)
            time.sleep(0.3)
            p2 = subprocess.Popen(c("two"), env=e)
            p1.wait()
            p2.wait()
            expect(f"{how} lets two wrappers overlap", marks.read_text().split()[:2], ["one-in", "two-in"])

        # Inside a runner step the wrapper does not queue behind a held lock; outside one it does (ov-1845).
        expect("no marker, no step", runner_step({}), None)
        expect("the runner's run marks a step", runner_step({"FARCOOLER_WORKFLOW_RUN": "wf1:x"}), "FARCOOLER_WORKFLOW_RUN")
        expect("a native hold marks a step", runner_step({"FARCOOLER_NATIVE_HOLD_SOCKETS": "/s"}), "FARCOOLER_NATIVE_HOLD_SOCKETS")
        expect("an empty marker is no step", runner_step({"FARCOOLER_WORKFLOW_RUN": ""}), None)
        held, go = threading.Event(), threading.Event()

        def hold_lock():
            with machine_lock("/wt/person", "a person's build", path=lock, poll=0.05):
                held.set()
                go.wait(20)

        keeper = threading.Thread(target=hold_lock)
        keeper.start()
        try:
            held.wait(5)
            show = 'echo "jobs=${CARGO_BUILD_JOBS:-} held=${%s:-}"' % HELD_ENV
            for marker in STEP_MARKERS:
                try:
                    done = subprocess.run([heavy, "--", "sh", "-c", show], env={**env2, marker: "step", "CARGO_BUILD_JOBS": "3"},
                                          capture_output=True, text=True, timeout=5)
                    got = (done.returncode, done.stdout.strip(), "held by" in done.stderr)
                except subprocess.TimeoutExpired:
                    got = "still queued after 5 s"
                expect(f"a step marked by {marker} runs at once while another holds the lock, under the step's build jobs",
                       got, (0, "jobs=3 held=1", False))
            done = subprocess.run([heavy, "--", "sh", "-c", show], env={**{k: v for k, v in env2.items() if k != "CARGO_BUILD_JOBS"},
                                  "FARCOOLER_WORKFLOW_RUN": "step"}, capture_output=True, text=True, timeout=5)
            expect("a step whose workflow names no build_jobs runs under the machine default",
                   done.stdout.strip(), f"jobs={machine_limits.build_jobs({})} held=1")
            expect("a step's run left no ticket behind", [p.name for p in queue_dir(lock).glob("*.ticket")
                                                          if not p.name.endswith(f"-{os.getpid()}.ticket")], [])
            out = t / "unmarked.log"
            marks.write_text("")
            with out.open("w") as log:
                person = subprocess.Popen([heavy, "--", "sh", "-c", f'echo person-ran >> "{marks}"'], env=env2, stdout=log, stderr=log)
                try:
                    deadline = time.monotonic() + 5
                    while "held by" not in out.read_text() and person.poll() is None and time.monotonic() < deadline:
                        time.sleep(0.02)
                    expect("an unmarked run queues behind the held lock and says who holds it",
                           (person.poll(), marks.read_text(), "/wt/person" in out.read_text()), (None, "", True))
                    go.set()
                    person.wait(timeout=10)
                finally:
                    if person.poll() is None:
                        person.kill()
                        person.wait()
            expect("... and runs once the lock is let go", (person.returncode, marks.read_text()), (0, "person-ran\n"))
            # A step still waits for the load: a limit of 0 never clears.
            marks.write_text("")
            p = subprocess.Popen([heavy, "--load-limit", "0", "--", "sh", "-c", f'echo step-ran >> "{marks}"'],
                                 env={**env2, "FARCOOLER_WORKFLOW_RUN": "step"}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            time.sleep(0.6)
            still_waiting = p.poll() is None
            p.terminate()
            o = p.communicate()[0]
            expect("a step's run still waits while the load is over the limit", (still_waiting, marks.read_text(), "load average" in o), (True, "", True))
        finally:
            go.set()
            keeper.join(10)

        # The wrapper waits for load: a limit of 0 never clears, so the command must not have started.
        marks.write_text("")
        p = subprocess.Popen([heavy, "--load-limit", "0", "--", "sh", "-c", f'echo ran >> "{marks}"'], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        time.sleep(0.6)
        still_waiting = p.poll() is None
        p.terminate()
        o = p.communicate()[0]
        expect("the wrapper waits while the load is over the limit", (still_waiting, marks.read_text()), (True, ""))
        expect("... and says so", "load average" in o, True)

        # A waiter whose reader goes away (a closed pipe, a hung-up terminal) keeps its place and runs when its turn
        # comes (ov-839). The control run leaves out survive_dead_output() and must die, so this check can fail.
        for protected in (True, False):
            marks.write_text("")
            driver = ("import sys; sys.path.insert(0, %r); import heavy_lock as hl\n%s"
                      "with hl.machine_lock('/wt/gate', 'gate: x', path=hl.pathlib.Path(%r), poll=0.05, announce=0.05):\n"
                      "    open(%r, 'a').write('gate-in\\n')\n") % (str(here), "hl.survive_dead_output()\n" if protected else "", str(lock), str(marks))
            holder = subprocess.Popen([heavy, "--", "sh", "-c", f'echo wrapper-in >> "{marks}"; sleep 1.5; echo wrapper-out >> "{marks}"'],
                                      env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            deadline = time.time() + 5
            while "wrapper-in" not in marks.read_text() and time.time() < deadline:
                time.sleep(0.02)
            w = subprocess.Popen([sys.executable, "-c", driver], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            w.stdout.readline()  # it is waiting and has said so
            w.stdout.close()     # ... and now nobody is listening
            rc = w.wait(timeout=10)
            holder.wait()
            if protected:
                expect("a waiter whose output pipe closes still takes its turn and exits 0", (rc, marks.read_text().split()), (0, ["wrapper-in", "wrapper-out", "gate-in"]))
            else:
                expect("control: without survive_dead_output a closed pipe kills the waiter", rc != 0 and "gate-in" not in marks.read_text(), True)
        # scripts/heavy waits the same way: its wait lines go to a closed pipe and the command still runs.
        marks.write_text("")
        holder = subprocess.Popen([heavy, "--", "sh", "-c", f'echo wrapper-in >> "{marks}"; sleep 1.5; echo wrapper-out >> "{marks}"'],
                                  env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.time() + 5
        while "wrapper-in" not in marks.read_text() and time.time() < deadline:
            time.sleep(0.02)
        w = subprocess.Popen([heavy, "--", "sh", "-c", f'echo second-in >> "{marks}"'], env={**env, "HEAVY_ANNOUNCE": "0.05"},
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        w.stderr.readline()
        w.stderr.close()
        rc = w.wait(timeout=10)
        holder.wait()
        expect("scripts/heavy with its stderr pipe closed still runs its command", (rc, marks.read_text().split()), (0, ["wrapper-in", "wrapper-out", "second-in"]))

        # A lane's Rust target/ stays small (ov-837): linked worktrees build without debug info and under a ceiling; the main checkout does not.
        def git(*a, cwd):
            return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *a], cwd=cwd, capture_output=True, text=True, check=True)
        main_wt, lane_wt = t / "main", t / "lane"
        main_wt.mkdir()
        git("init", "-q", cwd=main_wt)
        git("commit", "-q", "--allow-empty", "-m", "x", cwd=main_wt)
        git("worktree", "add", "-q", "--detach", str(lane_wt), cwd=main_wt)
        knobs = ("CI", "CARGO_PROFILE_DEV_DEBUG", LEAN_ENV, TARGET_MAX_ENV)
        saved = {k: os.environ.pop(k, None) for k in knobs}
        lean = {"CARGO_PROFILE_DEV_DEBUG": "0"}
        try:
            expect("the main checkout builds as before", lean_cargo_env(main_wt), {})
            expect("a lane worktree builds without debug info", lean_cargo_env(lane_wt), lean)
            os.environ["CARGO_PROFILE_DEV_DEBUG"] = "1"
            expect("a debug level the caller chose wins", lean_cargo_env(lane_wt), {})
            del os.environ["CARGO_PROFILE_DEV_DEBUG"]
            os.environ["CI"] = "1"
            expect("CI builds as before", lean_cargo_env(lane_wt), {})
            del os.environ["CI"]
            os.environ[LEAN_ENV] = "off"
            expect("off opts out", lean_cargo_env(lane_wt), {})
            del os.environ[LEAN_ENV]
            expect("only cargo commands are lean", [runs_cargo(c) for c in (["cargo", "test"], ["./scripts/test-leak-check.py", "--", "cargo", "nextest"], ["swift", "test"], ["apps/macos/test.sh"])], [True, True, False, False])

            # Through scripts/heavy with a fake cargo and swift that print what they were given.
            bindir = t / "bin"
            bindir.mkdir()
            for tool in ("cargo", "swift"):
                (bindir / tool).write_text('#!/bin/sh\necho "debug=${CARGO_PROFILE_DEV_DEBUG:-none}"\n')
                (bindir / tool).chmod(0o755)
            e3 = {**env, "PATH": f"{bindir}{os.pathsep}{os.environ['PATH']}"}
            # These are caller-controlled Cargo profiles in production. Keep
            # inherited values out of the fake wrapper fixtures so the main
            # checkout and Swift cases continue to exercise their defaults.
            for key in ("CARGO_PROFILE_DEV_DEBUG", "CARGO_PROFILE_TEST_DEBUG", "CARGO_INCREMENTAL"):
                e3.pop(key, None)
            def via_heavy(wt, *cmd, extra=(), more=None):
                return subprocess.run([heavy, *extra, "--", *cmd], cwd=wt, env={**e3, **(more or {})}, capture_output=True, text=True, timeout=20).stdout.strip()
            expect("scripts/heavy gives a lane's cargo the lean build", via_heavy(lane_wt, "cargo", "build"), "debug=0")
            expect("... not the main checkout's", via_heavy(main_wt, "cargo", "build"), "debug=none")
            expect("... not a swift build", via_heavy(lane_wt, "swift", "test"), "debug=none")
            expect("scripts/heavy preserves an explicit cargo profile override", via_heavy(lane_wt, "cargo", "build", more={"CARGO_PROFILE_DEV_DEBUG": "1"}), "debug=1")
            expect("scripts/heavy preserves a profile override for non-cargo commands", via_heavy(lane_wt, "swift", "test", more={"CARGO_PROFILE_DEV_DEBUG": "1"}), "debug=1")

            # The ceiling: over it, incremental caches go first, then the whole target/. The wrapper enforces it before the command runs.
            tgt = lane_wt / "target"
            (tgt / "debug" / "incremental").mkdir(parents=True)
            (tgt / "debug" / "deps").mkdir()
            (tgt / "debug" / "incremental" / "big").write_bytes(b"x" * 2_000_000)
            (tgt / "debug" / "deps" / "small").write_bytes(b"x" * 100_000)
            os.environ[TARGET_MAX_ENV] = "0.001"  # about 1 MB
            trim_target(tgt, say=lambda *a, **k: None)
            expect("over the ceiling, incremental caches go and the dependencies stay", ((tgt / "debug" / "incremental").exists(), (tgt / "debug" / "deps" / "small").exists()), (False, True))
            (tgt / "debug" / "deps" / "big").write_bytes(b"x" * 2_000_000)
            via_heavy(lane_wt, "cargo", "build", more={TARGET_MAX_ENV: "0.001"})
            expect("still over, scripts/heavy clears the whole target/ before it builds", tgt.exists(), False)
            # An engine-provisioned marker must survive the cold build, including
            # the interval between cleanup and the first Cargo output.
            tgt.mkdir()
            (tgt / ".metadata_never_index").touch()
            (tgt / "old-output").write_bytes(b"x" * 2_000_000)
            (bindir / "cargo").write_text('#!/bin/sh\ntest -f target/.metadata_never_index || exit 1\nmkdir -p target/debug\ntouch target/debug/new-output\necho marked\n')
            expect("a trimmed marked target stays excluded before and during the build", via_heavy(lane_wt, "cargo", "build", more={TARGET_MAX_ENV: "0"}), "marked")
            expect("the cold build keeps the marker and replaces old output", ((tgt / ".metadata_never_index").is_file(), (tgt / "old-output").exists(), (tgt / "debug/new-output").exists()), (True, False, True))
            shutil.rmtree(tgt)
            tgt.mkdir(exist_ok=True)
            (tgt / "keep").write_bytes(b"x")
            via_heavy(lane_wt, "cargo", "build", more={TARGET_MAX_ENV: "0.001"})
            expect("under the ceiling, nothing is touched", (tgt / "keep").exists(), True)
            # Cargo holds target/debug/.cargo-lock while it builds: the trim must wait for another day, and say why.
            (tgt / "debug").mkdir(parents=True, exist_ok=True)
            (tgt / "debug" / "big").write_bytes(b"x" * 2_000_000)
            holder = subprocess.Popen([sys.executable, "-c", "import fcntl,sys,time; f=open(sys.argv[1],'a+'); fcntl.flock(f, fcntl.LOCK_EX); print('held', flush=True); time.sleep(30)", str(tgt / "debug" / ".cargo-lock")], stdout=subprocess.PIPE, text=True)
            try:
                holder.stdout.readline()
                told = []
                trim_target(tgt, say=told.append)
                expect("a target/ cargo holds is not trimmed, and the line says why", ((tgt / "debug" / "big").exists(), bool(told) and "cargo is building" in told[0]), (True, True))
            finally:
                holder.kill()
                holder.wait()
            trim_target(tgt, say=lambda *a, **k: None)
            expect("... and once cargo lets go it is trimmed", tgt.exists(), False)
            # A cap that is not a number falls back to the machine default with a warning, not a traceback.
            tgt.mkdir()
            (tgt / "keep").write_bytes(b"x")
            os.environ[TARGET_MAX_ENV] = "lots"
            told = []
            try:
                trim_target(tgt, say=told.append)
                err = None
            except ValueError as e:
                err = e
            expect("a non-numeric cap warns and keeps the default", (err, bool(told) and "not a number" in told[0], (tgt / "keep").exists()), (None, True, True))
            os.environ.pop(TARGET_MAX_ENV)
            shutil.rmtree(tgt)
            main_tgt = main_wt / "target"
            main_tgt.mkdir()
            (main_tgt / "big").write_bytes(b"x" * 2_000_000)
            via_heavy(main_wt, "cargo", "build", more={TARGET_MAX_ENV: "0.001"})
            expect("the main checkout's target/ is never trimmed", (main_tgt / "big").exists(), True)
        finally:
            for k, v in saved.items():
                os.environ.pop(k, None)
                if v is not None:
                    os.environ[k] = v

        # Light runs (ov-843): a filtered run goes while a full gate holds the lock; the gate queue itself stays one at a time.
        # The load is fixed by HEAVY_LOAD_LIMIT (100000 = never busy, 0 = always busy); the slot count by HEAVY_LIGHT_SLOTS.
        lenv = {**env, "HEAVY_LIGHT_SLOTS": "2", "HEAVY_ANNOUNCE": "0.1"}
        lt = t / "lightwt"
        (lt / "target" / "debug").mkdir(parents=True)
        bind = t / "lbin"
        bind.mkdir()
        (bind / "cargo").write_text(f'#!/bin/sh\necho "$$ $*" >> "{t}/light-marks"\nsleep "${{LIGHT_SLEEP:-0}}"\n')
        (bind / "cargo").chmod(0o755)
        lenv["PATH"] = f"{bind}{os.pathsep}{os.environ['PATH']}"
        lcmd = ["cargo", "test", "-p", "x", "name_filter"]

        def start_light(more=None, cmd=lcmd, **kw):
            return subprocess.Popen([heavy, "--light", "--", *cmd], cwd=lt, env={**lenv, **(more or {})}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, **kw)

        def light_ran():
            f = t / "light-marks"
            return len(f.read_text().split("\n")) - 1 if f.exists() else 0

        # 1. a light run starts while a (fake) full gate holds the lock
        (t / "light-marks").unlink(missing_ok=True)
        marks.write_text("")
        gate = subprocess.Popen([heavy, "--", "sh", "-c", f'echo gate-in >> "{marks}"; while [ ! -e "{t}/release" ]; do sleep 0.05; done; echo gate-out >> "{marks}"'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.time() + 5
        while "gate-in" not in marks.read_text() and time.time() < deadline:
            time.sleep(0.02)
        lp = start_light()
        try:
            lo = lp.communicate(timeout=10)[0]
        except subprocess.TimeoutExpired:  # it queued behind the gate: that is the failure this check exists for
            lp.kill()
            lo = lp.communicate()[0]
        expect("a light run starts and finishes while a full gate holds the lock", (lp.returncode, light_ran(), "gate-out" in marks.read_text()), (0, 1, False))
        (t / "release").write_text("")
        gate.wait()

        # 2. two full gates never overlap (the wrappers' check above), and a light run never takes a gate's place in the queue
        expect("a light run leaves no gate ticket and no slot behind", (list(queue_dir(lock).glob("*.ticket")), list(light_dir(lock).glob("*.slot"))), ([], []))

        # 3. a light run waits when the load is at the limit, and when both slots are taken
        (t / "light-marks").unlink(missing_ok=True)
        lp = start_light(more={"HEAVY_LOAD_LIMIT": "0"})
        time.sleep(0.6)
        waiting = (lp.poll() is None, light_ran())
        lp.terminate()
        lo = lp.communicate()[0]
        expect("a light run waits while the load is at the limit", waiting, (True, 0))
        expect("... and says so", "light run waiting" in lo and "load average" in lo, True)
        (t / "light-marks").unlink(missing_ok=True)
        long_ones = [start_light(more={"LIGHT_SLEEP": "2"}) for _ in range(2)]
        deadline = time.time() + 5
        while light_ran() < 2 and time.time() < deadline:
            time.sleep(0.02)
        third = start_light()
        time.sleep(0.6)
        waiting = (third.poll() is None, light_ran())
        for p in long_ones:
            p.communicate(timeout=10)
        to = third.communicate(timeout=10)[0]
        expect("a third light run waits while both slots are taken, then runs", (waiting, third.returncode, light_ran()), ((True, 2), 0, 3))
        expect("... and says the slots are full", "light slots are in use" in to, True)

        # A light flag never carries a whole-suite or unrecognized command past the queue.
        shapes = {
            "filtered cargo test": (["cargo", "test", "-p", "x", "f"], True), "cargo test with a filter after --": (["cargo", "test", "-p", "x", "--", "f"], True),
            "nextest with a filter": (["cargo", "nextest", "run", "-p", "x", "f"], True), "nextest -E": (["cargo", "nextest", "run", "-p", "x", "-E", "test(f)"], True),
            "toolchain": (["cargo", "+stable", "test", "-p", "x", "f"], True), "vitest file": (["vitest", "run", "a.test.ts"], True),
            "swift filter": (["swift", "test", "--filter", "A.b"], True),
            "workspace": (["cargo", "test", "--workspace", "-p", "x", "f"], False), "no -p": (["cargo", "test", "f"], False),
            "no filter": (["cargo", "test", "-p", "x"], False), "-p value is not a filter": (["cargo", "nextest", "run", "-p", "x", "--profile", "ci"], False),
            "build": (["cargo", "build", "-p", "x", "f"], False), "bare vitest": (["vitest", "run"], False), "bare swift test": (["swift", "test"], False),
            "a script": (["sh", "-c", "cargo test"], False), "lane-gate": (["scripts/lane-gate.py"], False),
        }
        for name, (c, ok) in shapes.items():
            expect(f"light accepts/refuses: {name}", light_refusal(c, lt) is None, ok)
        # --manifest-path (ov-847): a crate outside the root workspace runs light, judged by its own warm target/.
        web = lt / "crates" / "web"
        web.mkdir(parents=True)
        (web / "Cargo.toml").write_text('[package]\nname = "w"\n\n[workspace]\n')
        (lt / "Cargo.toml").write_text('[workspace]\nmembers = []\n')
        mcmd = ["cargo", "test", "--manifest-path", "crates/web/Cargo.toml", "f"]
        cwd0 = os.getcwd()
        os.chdir(lt)
        try:
            cold = light_refusal(mcmd, lt)
            expect("--manifest-path to a crate with a cold target/ queues, whatever the root's target/ is", cold is not None and "cold" in cold, True)
            (web / "target" / "debug").mkdir(parents=True)
            expect("--manifest-path <crate>/Cargo.toml with a filter is light on that crate's own warm target/", light_refusal(mcmd, lt), None)
            expect("--manifest-path=<crate>/Cargo.toml is light too", light_refusal(["cargo", "test", "--manifest-path=crates/web/Cargo.toml", "f"], lt), None)
            expect("--manifest-path still needs a filter", light_refusal(["cargo", "test", "--manifest-path", "crates/web/Cargo.toml"], lt) is not None, True)
            expect("--manifest-path with --workspace still queues", light_refusal([*mcmd, "--workspace"], lt) is not None, True)
            outside = t / "elsewhere"
            outside.mkdir()
            (outside / "Cargo.toml").write_text('[package]\nname = "o"\n')
            (outside / "target" / "debug").mkdir(parents=True)
            why = light_refusal(["cargo", "test", "--manifest-path", str(outside / "Cargo.toml"), "f"], lt)
            expect("a --manifest-path outside the repo is refused", why is not None and "outside" in why, True)
            why = light_refusal(["cargo", "test", f"--manifest-path={outside}/Cargo.toml", "f"], lt)
            expect("... in the = spelling too", why is not None and "outside" in why, True)
            why = light_refusal(["cargo", "test", "--manifest-path", "../elsewhere/Cargo.toml", "f"], lt)
            expect("... and by a relative .. path", why is not None and "outside" in why, True)
            (lt / "crates" / "link").symlink_to(outside)
            why = light_refusal(["cargo", "test", "--manifest-path", "crates/link/Cargo.toml", "f"], lt)
            expect("a symlink under the repo that points outside is refused", why is not None and "outside" in why, True)
            (lt / "Cargo.toml").write_text('[workspace]\nmembers = []\n')
            expect("a virtual workspace manifest is refused", light_refusal(["cargo", "test", "--manifest-path", "Cargo.toml", "f"], lt) is not None, True)
        finally:
            os.chdir(cwd0)
        expect("a cold target/ is not light", light_refusal(lcmd, t / "nowhere") is not None, True)
        refused = subprocess.run([heavy, "--light", "--", "cargo", "test", "--workspace"], cwd=lt, env=lenv, capture_output=True, text=True, timeout=10)
        expect("scripts/heavy --light refuses a whole-workspace run with exit 2 and runs nothing", (refused.returncode, "queue" in refused.stderr), (2, True))
        (t / "light-marks").unlink(missing_ok=True)
        wp = start_light(cmd=mcmd)
        wp.communicate(timeout=10)
        expect("scripts/heavy --light -- cargo test --manifest-path crates/web/Cargo.toml f runs light", (wp.returncode, light_ran()), (0, 1))
        (t / "light-marks").unlink(missing_ok=True)
        wo = subprocess.run([heavy, "--light", "--", "cargo", "test", "--manifest-path", str(outside / "Cargo.toml"), "f"], cwd=lt, env=lenv, capture_output=True, text=True, timeout=10)
        expect("scripts/heavy --light refuses a --manifest-path outside the repo with exit 2 and runs nothing", (wo.returncode, light_ran()), (2, 0))
    if fails:
        for line in fails:
            print(f"heavy_lock self-test: {line}", file=sys.stderr)
        return 1
    print("heavy_lock self-test: ok")
    return 0


if __name__ == "__main__":
    sys.exit(self_test() if sys.argv[1:] == ["--self-test"] else 2)
