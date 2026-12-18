#!/usr/bin/env python3
"""One machine-wide budget of CPU slots for every landing check, scripts/heavy build and agent's own cargo
(ov-1887; agents' through scripts/cargo_budget.py, ov-1925).

Each parallel family used to run as many compilers and tests as the machine's whole share, and two checks doubled
that: load passed carson's limit of 20 twice on Dec 16. Now a step holds slots while it runs, and all its gate's
Cargos share one GNU make jobserver whose tokens are slots too. A slot is about one busy core:

    slots        three quarters of the load limit, never fewer than the build jobs or LEAST (15 on carson). The rest
                 is for what takes none: agents, the runner, and a cargo nobody wrapped.
    a step       1; 2 for a browser check or vitest; a nextest run up to half the slots, with its test threads
                 set from what it got (THREADS_PER_SLOT)
    a compiler   1, beyond the one each Cargo always has. A scripts/heavy build stays within the build jobs, and
                 one given its own -j takes that many slots and no tokens
    a lint       half the build jobs, for a niced Cargo: it takes no tokens from the builds the gate waits for

A slot is an flock on a file in /tmp/lane-gate.budget, so the kernel takes it back however its holder ends; tokens
in a shared FIFO would be lost with a killed compiler. Each process lends its slots to its own FIFO and takes them
back when nothing wants them. One that holds more than an even share gives some up when another is short. The
slots of a process the engine has stopped for a landing check don't count, since it runs nothing (ov-1732).

Each process at work may lend up to an even share of the slots (all of them when it is alone) at any load: work
outside the budget never pushes a builder or a check down to the one job Cargo always has (ov-1925). Beyond its
share it lends one more token a RAMP at most, and only below LEND_BELOW of the load limit; past that it hands back
at once what it lent beyond its share and nobody took. A token a compiler holds comes back when that compiler
ends. Nearer the limit still (START_BELOW) a gate starts a step only when it has none running.

    scripts/machine_budget.py             # who holds what now
    scripts/machine_budget.py --self-test
"""
import array
import contextlib
import fcntl
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import termios
import threading
import time

import machine_limits

FOLDER = Path("/tmp/lane-gate.budget")
HELD_ENV = "FC_MACHINE_BUDGET_HELD"  # set for a step's children: they run inside its slots
LOAD_SHARE = 0.75
# A gate self-test that runs others keeps its slot while they wait for a place (gate_self_tests.py), and one with a
# place may wait for a slot. With one slot for both they would wait on each other for good.
LEAST = 4
# Shares of the load limit, 14 and 16 on carson. The 1-minute load shows about a third of a change after 25 s, and a
# compiler that has started runs to its end, so lending stops well short of the limit.
LEND_BELOW, START_BELOW = 0.7, 0.8
# Beyond its share, a process lends one more token this often at most: the load shows what it lent only later.
RAMP = 1.0
# The daemon's tests mostly wait: 4.5 busy cores at twelve threads (ov-1656).
THREADS_PER_SLOT = 8 / 3
TICK = 0.05
LOOK = 0.25  # how often the other processes' notes are read
SETTLE = 10  # a step that has one slot waits this long for the rest of what it asked for
NEXTEST = re.compile(r"\bcargo nextest run\b")
NO_RUN = " --no-run "  # a nextest command that only compiles is weighed as a compile (ov-1892)
TWO = re.compile(r"\bnode test/browser/(?!\S+ --self-test)|\bnpm (run )?test\b|\bvitest\b")
JOBS = re.compile(r"\bcargo\b.*\s(?:-j|--jobs|--build-jobs)[ =]?(\d+)")
COMPILES = re.compile(r"\bcargo\b|\bnpm (run )?test\b|\.sh\b")


def slots(build_jobs=None, load_limit=None):
    build_jobs = machine_limits.build_jobs() if build_jobs is None else build_jobs
    load_limit = machine_limits.load_limit() if load_limit is None else load_limit
    return max(LEAST, build_jobs, int(load_limit * LOAD_SHARE))


def wanted(run, total):
    """The slots a step running `run` asks for."""
    if NEXTEST.search(run) and NO_RUN not in run:
        return max(1, total // 2)
    if own := JOBS.search(run):
        return max(1, min(total, int(own[1])))
    return min(total, 2) if TWO.search(run) else 1


def _lock(path, *, create=True):
    """An open file holding the write lock on `path`, or None when someone else has it."""
    fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | (os.O_CREAT if create else 0), 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except BlockingIOError:
        os.close(fd)
        return None
    except BaseException:
        os.close(fd)
        raise


def _stopped(path):
    import heavy_lock as hl
    if sys.platform.startswith("linux"):
        pid = hl.flock_holder(path)
    else:
        text = path.read_text().split()
        pid = int(text[0]) if text and text[0].isdecimal() else None
    return pid is not None and hl.pid_stopped(pid)


class Budget:
    """One process's part of the budget. `step` runs a command inside it; `close` gives everything back.

    One thread moves slots, so a slot is only ever in one place: held by a step, or lent to the FIFO."""

    def __init__(self, folder=None, total=None, build_jobs=None, load_limit=None, most=None,
                 load=lambda: os.getloadavg()[0]):
        self.build_jobs = machine_limits.build_jobs() if build_jobs is None else build_jobs
        self.load_limit = machine_limits.load_limit() if load_limit is None else load_limit
        self.total = slots(self.build_jobs, self.load_limit) if total is None else total
        self.most = self.total if most is None else most  # tokens lent at once
        self.folder, self.load = Path(folder or FOLDER), load
        (self.folder / "members").mkdir(parents=True, exist_ok=True)
        self.changed = threading.Condition()
        self.held, self.lent = [], 0  # fds of every slot held; how many of them are in the FIFO or with a compiler
        self.waiting, self.running, self.compiling = [], 0, 0
        self.others, self.looked, self.overflow, self.counted = [], 0.0, 0, 0.0
        self.closed, self.thread, self.note, self.ramped = False, None, None, 0.0
        self.tmp = Path(tempfile.mkdtemp(prefix="machine-budget-", dir=os.environ.get("FARCOOLER_SCRATCH") or None))
        fifo = self.tmp / "jobs"
        os.mkfifo(fifo)
        self.fifo = os.open(fifo, os.O_RDWR | os.O_NONBLOCK)
        self.makeflags = f"-j --jobserver-auth=fifo:{fifo}"
        self.member = self.folder / "members" / f"{os.getpid()}-{time.time_ns()}"

    # ---- what a step sees

    @contextlib.contextmanager
    def step(self, run, env=None, stopped=lambda: False, say=None, niced=False):
        """Hold a step's slots while the block runs. Yields the environment to add, or None when `stopped()` says
        so before any slot came."""
        own = min(self.total, max(1, self.build_jobs // 2)) if niced and self._shares(run) else 0
        request = {"want": own or wanted(run, self.total), "got": 0, "since": time.monotonic(), "ready": False}
        compiles = self._shares(run) and not own
        with self.changed:
            self.waiting.append(request)
            if self.thread is None:
                self.thread = threading.Thread(target=self._serve, name="machine-budget", daemon=True)
                self.thread.start()
            told = False
            while not request["ready"] and not stopped() and self.thread.is_alive():
                self.changed.wait(0.5)
                if say and not told and time.monotonic() - request["since"] > 30 and not request["ready"]:
                    told = True
                    say(f"  waiting for a slot in the machine's CPU budget ({self.total} slots, scripts/machine_budget.py)")
            if request in self.waiting:
                self.waiting.remove(request)
            go = request["ready"] or not stopped()  # a dead server must not hold a gate up
            if go:
                self.running += 1
                self.compiling += compiles
        try:
            yield self._environment(run, request["got"], env or {}, own) if go else None
        finally:
            with self.changed:
                if go:
                    self.running -= 1
                    self.compiling -= compiles
                self._release(request["got"])

    @staticmethod
    def _shares(run):
        return bool(COMPILES.search(run)) and not JOBS.search(run)

    def _environment(self, run, got, env, own=0):
        extra = {HELD_ENV: "1"}
        if own:
            extra[machine_limits.BUILD_JOBS_ENV] = str(max(1, got))
        elif self._shares(run):
            extra["MAKEFLAGS"] = self.makeflags
        if NEXTEST.search(run):
            threads = max(2, round(max(1, got) * THREADS_PER_SLOT))
            given = env.get("NEXTEST_TEST_THREADS", "")
            extra["NEXTEST_TEST_THREADS"] = str(min(threads, int(given)) if given.isdecimal() and int(given) else threads)
        return extra

    def close(self):
        with self.changed:
            self.closed = True
            self.changed.notify_all()
        if self.thread is not None:
            self.thread.join()
        with self.changed:
            self._release(len(self.held))
            self._member(False)
        os.close(self.fifo)
        shutil.rmtree(self.tmp, ignore_errors=True)

    # ---- the one thread that moves slots; everything below runs with `changed` held

    def _serve(self):
        while True:
            with self.changed:
                if self.closed:
                    return
                self._tick()
            time.sleep(TICK)

    def _tick(self):
        busy = bool(self.waiting or self.running)
        self._member(busy)
        if not busy:
            # A compiler killed with a token kept its slot. Nothing runs, so all that is lent comes back.
            lent = self.lent
            self._reclaim(lent)
            self._release(lent)
            self.lent = 0
            return
        load = self.load()
        short = False
        if self.waiting:
            request = self.waiting[0]
            # A gate's first step starts whatever the load, or nothing would ever run.
            allowed = not self.running or load < self.load_limit * START_BELOW
            while allowed and request["got"] < request["want"]:
                if not (self._reclaim(1) or self._take()):
                    short = True
                    break
                request["got"] += 1
            waited = time.monotonic() - request["since"] > SETTLE
            if request["got"] and (request["got"] >= request["want"] or waited):
                request["ready"] = True
                self.waiting.pop(0)
                self.changed.notify_all()
        near, share, now = load >= self.load_limit * LEND_BELOW, self._share(), time.monotonic()
        within = len(self.held) < share  # lent at any load
        may = within or (not near and now - self.ramped >= RAMP)
        idle = self._unread()
        if not self.waiting and self.compiling and may and not idle and self.lent < self.most:
            if self._take():
                self.lent += 1
                os.write(self.fifo, b"+")
                self.ramped = now if not within else self.ramped
            else:
                short = True
        elif near and len(self.held) > share and idle:
            self._give_back(min(idle, len(self.held) - share))  # all of it at once
        elif idle > (1 if self.compiling and (within or not near) else 0):
            self._give_back(1)
        if len(self.held) > share and self._another_is_short():
            self._give_back(1)
        self._say_short(short and len(self.held) < share)

    def _take(self):
        """One more slot of the machine's, if one is free and this process may have it."""
        if len(self.held) >= self._share() and self._another_is_short():
            return False
        now = time.monotonic()
        for number in range(self.total + self.overflow):
            fd = _lock(self.folder / f"{number:03d}")
            if fd is not None:
                os.ftruncate(fd, 0)
                os.write(fd, str(os.getpid()).encode())
                self.held.append(fd)
                return True
        if now - self.counted >= 1:  # none free: is one held by a stopped process?
            self.counted = now
            self.overflow = sum(_stopped(self.folder / f"{n:03d}") for n in range(self.total))
        return False

    def _release(self, count):
        for _ in range(min(count, len(self.held))):
            os.close(self.held.pop())

    def _unread(self):
        size = array.array("i", [0])
        fcntl.ioctl(self.fifo, termios.FIONREAD, size)
        return size[0]

    def _reclaim(self, count):
        """Take up to `count` unused tokens out of the FIFO; their slots stay held, lent to no one."""
        if not count:
            return 0
        try:
            found = len(os.read(self.fifo, count))
        except BlockingIOError:
            return 0
        self.lent -= found
        return found

    def _give_back(self, count):
        self._release(self._reclaim(count))

    def _share(self):
        return max(1, self.total // (1 + len(self._look())))

    def _another_is_short(self):
        return any(short for _, short in self._look())

    def _look(self):
        """[(name, short)] of every other process at work in the budget."""
        now = time.monotonic()
        if now - self.looked < LOOK:
            return self.others
        self.looked, self.others = now, []
        for path in sorted((self.folder / "members").iterdir()):
            if path == self.member:
                continue
            try:
                fd = _lock(path, create=False)
                if fd is not None:  # its process is gone
                    path.unlink(missing_ok=True)
                    os.close(fd)
                elif not _stopped(path):
                    self.others.append((path.name, path.read_text().endswith("short")))
            except OSError:
                continue
        return self.others

    def _member(self, busy):
        if busy and self.note is None:
            # Locked before it has its name, so no one takes a new one for a dead process's.
            new = self.folder / f".new-{self.member.name}"
            self.note = _lock(new)
            os.rename(new, self.member)
            self.said = None
        elif not busy and self.note is not None:
            self.member.unlink(missing_ok=True)
            os.close(self.note)
            self.note = None

    def _say_short(self, short):
        if short != self.said:
            self.said = short
            os.ftruncate(self.note, 0)
            os.pwrite(self.note, f"{os.getpid()}{' short' if short else ''}".encode(), 0)


def open_budget(say=print, most=None):
    """This process's Budget, or None where it has none: on a CI runner, inside another's step, or with no folder
    to share. Without it each gate falls back to a pool of its own."""
    if os.environ.get("CI") or os.environ.get(HELD_ENV):
        return None
    try:
        return Budget(most=most)
    except OSError as error:
        say(f"  no machine-wide CPU budget: {error}")
        return None


@contextlib.contextmanager
def step(budget, run, env=None, stopped=lambda: False, say=None, niced=False):
    """`budget.step`, or nothing to add when there is no budget."""
    with budget.step(run, env, stopped, say, niced) if budget else contextlib.nullcontext({}) as extra:
        yield extra


def show():
    total, held = slots(), {}
    for path in sorted(FOLDER.glob("[0-9]*")):
        fd = _lock(path, create=False)
        if fd is None:
            pid = path.read_text()
            held[pid] = held.get(pid, 0) + 1
        else:
            os.close(fd)
    print(f"{sum(held.values())} of {total} slots held")
    for pid, count in held.items():
        print(f"  PID {pid}: {count}")


def main():
    if sys.argv[1:] == ["--self-test"]:
        import subprocess
        return subprocess.call([sys.executable, str(Path(__file__).with_name("machine-budget-test.py"))])
    show()
    return 0


if __name__ == "__main__":
    sys.exit(main())
