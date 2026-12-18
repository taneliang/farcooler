#!/usr/bin/env python3
"""A landing check runs the gate's own self-tests side by side, WORKERS at a time (ov-1876).

One after another they took 490 s, the longest lane of any change to the gate's inputs. None needs to be
alone: each works in its own temporary folder, with its own locks, sockets and tmux servers, and ends only
processes it started (reports/ov-1876/report.md has the trace). What they share is the CPU, and some have
deadlines, so the limit counts every test running, however deep.

The limit is a folder of WORKERS files; a test holds a lock on one while it runs. One step runs
`lane-gate.py --self-test`, itself seven tests. That step holds no place: it passes the folder on in
FC_SELF_TEST_SLOTS and each of the seven takes its own. Without the folder, as in CI and the plain gate, the
seven run one after another, as they always have.

CI's wire job names a folder for its three slow steps (ov-1966), so they run their parts side by side as a
landing check runs them, one step after another: what is not there yet, run_parts makes.
"""
import contextlib
import copy
import fcntl
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

WORKERS = 4
SLOTS_ENV = "FC_SELF_TEST_SLOTS"

GATE = "python3 scripts/landing-gate-test.py"  # one of the seven
LANE = "HEAVY_LOCK_HELD=1 ./scripts/lane-gate.py --self-test"
FIXTURE = "python3 scripts/gate-test-fixture-test.py"
LIFETIME = "python3 scripts/lane-gate-lifetime-test.py"
# The lifetime test's cases share nothing but a file, so each is a step of its own. The first runs the
# whole self-test; the others are one test each.
LIFETIME_WHOLE = "SelfTestLifetime.test_normal_self_test"
LIFETIME_CASES = (LIFETIME_WHOLE, "SelfTestLifetime.test_killed_self_test",
                  "FixtureProcessGroups.test_tmux_self_test", "FixtureProcessGroups.test_process_guard_self_test")
# Three steps that repeat that run, so a landing check leaves them to it and CI runs all four. GATE is one of its
# seven tests. FIXTURE is the same run with 1 GiB free and a TMPDIR too long for a socket: SCARCE_ENV asks for both.
TWICE = (LANE, GATE, FIXTURE)
SCARCE_ENV = "FC_SELF_TEST_SCARCE"
IN_LIFETIME = ("self-test: lane-gate-lifetime-test.py's run covers it in a landing check "
               "(scripts/gate_self_tests.py); CI runs both")


def commands():
    """Every self-test of the gate's tooling that is slow enough to be selected by what it reads."""
    import landing_policy
    return {*landing_policy.SELF_TESTS, *landing_policy.LANDING_SELF_TESTS, landing_policy.QUARANTINE_TEST}


def make_slots(folder, exist_ok=False):
    folder = Path(folder)
    folder.mkdir(parents=exist_ok, exist_ok=exist_ok)
    for n in range(WORKERS):
        (folder / str(n)).touch()
    return folder


@contextlib.contextmanager
def slot(folder, stopped=lambda: False):
    """Hold one of `folder`'s places. Yields False, holding none, when `stopped()` says so first.

    The lock goes with the process, so a killed test never keeps its place."""
    files = [open(path) for path in sorted(Path(folder).iterdir())]
    try:
        while not stopped():
            for f in files:
                try:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    continue
                yield True
                return
            time.sleep(0.05)
        yield False
    finally:
        for f in files:
            f.close()


def run_parts(parts):
    """Run [(name, argv)]; the exit code of the first that failed, or 0.

    One after another, stopping at a failure, unless SLOTS_ENV names the places to share. Then all of them
    run, each prints when it ends, and none sees the folder: a place's holder never waits for another."""
    folder = os.environ.get(SLOTS_ENV)
    if not folder:
        for _name, argv in parts:
            if code := subprocess.call(argv):
                return code
        return 0
    make_slots(folder, exist_ok=True)  # CI's wire steps name a folder under RUNNER_TEMP, no step makes it (ov-1966)
    env = {k: v for k, v in os.environ.items() if k != SLOTS_ENV}

    def one(part):
        name, argv = part
        # A file and not a pipe: a process the test left behind would hold a pipe open.
        with slot(folder), tempfile.TemporaryFile("w+", errors="replace") as out:
            started = time.monotonic()
            code = subprocess.call(argv, env=env, stdout=out, stderr=subprocess.STDOUT)
            out.seek(0)
            print(f"== {name}: exit {code}, {time.monotonic() - started:.1f} s\n{out.read()}", flush=True)
            return code
    # Every result is taken: a map left at the first failure cancels the parts not yet started.
    with ThreadPoolExecutor(len(parts)) as pool:
        codes = [f.result() for f in [pool.submit(one, part) for part in parts]]
    return next((code for code in codes if code), 0)


def take(plans, chosen, folder):
    """Move the self-tests that will run out of `plans` ({job: [Step]}, changed in place) into jobs of one
    step each, {job: [Step]}. A step whose `slots` is the folder takes a place; one without passes it on."""
    known, found = commands(), []
    for job in chosen:
        steps = plans.get(job, ())
        mine = [s for s in steps if not s.skip and s.run.strip() in known]
        if mine:
            found += mine
            plans[job] = [s for s in steps if s not in mine]
    jobs = {}

    def add(step, run, name, *, whole=False):
        step = copy.copy(step)
        step.job, step.run = f"self-test-{name}", run + "\n"
        step.slots = None if whole else folder
        # CI's own folder (ov-1966) is not this one: a step that takes a place passes none on.
        step.env = {k: v for k, v in step.env.items() if k != SLOTS_ENV}
        if whole:
            step.env = {**step.env, SLOTS_ENV: str(folder), **({SCARCE_ENV: "1"} if run.startswith(LIFETIME) else {})}
        jobs[step.job] = [step]
    running = {s.run.strip() for s in found}
    for step in found:
        run = step.run.strip()
        if run == LIFETIME:
            for case in LIFETIME_CASES:
                add(step, f"{run} {case}", "lifetime-" + case.split(".test_")[1].replace("_", "-"),
                    whole=case == LIFETIME_WHOLE)
        elif run in TWICE and LIFETIME in running:
            step = copy.copy(step)
            step.skip = IN_LIFETIME
            plans[step.job] = [*plans[step.job], step]
        else:
            import landing_policy
            add(step, run, landing_policy.self_test_id(run).rsplit(".", 1)[0], whole=run in (LANE, FIXTURE))
    return jobs


def place(step, stopped):
    """What a job of `take`'s runs under; any other step needs no place."""
    folder = getattr(step, "slots", None)
    return slot(folder, stopped) if folder else contextlib.nullcontext(True)


def self_test_parts(root):
    """lane-gate.py's self-test: its own checks, in two halves, and the seven scripts' that go with it."""
    script = lambda name, *args: [sys.executable, str(root / "scripts" / name), *args]
    return [("process_guard_test", script("process_guard_test.py")),
            ("lane-gate", script("lane-gate.py", "--self-test-core")),
            ("lane-gate verdicts", script("lane-gate.py", "--self-test-verdicts")),
            *((name, script(name + ".py")) for name in ("landing-policy-test", "landing-gate-test", "landing-benchmark-test",
                                                               "machine-budget-test", "cargo-budget-test",
                                                               "landing-tree-test"))]
