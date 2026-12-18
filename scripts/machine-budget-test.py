#!/usr/bin/env python3
"""ov-1887: steps of every gate draw on one machine-wide set of slots. Private folders only; no busy loops."""
import contextlib
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import machine_budget as mb

HERE = Path(__file__).resolve().parent
NEXTEST = "cargo nextest run --profile gate"


def until(what, seconds=10):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if what():
            return True
        time.sleep(0.02)
    return False


def held(folder):
    count = 0
    for path in Path(folder).glob("[0-9]*"):
        fd = mb._lock(path, create=False)
        if fd is None:
            count += 1
        else:
            os.close(fd)
    return count


class BudgetTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix="budget-test-"))
        self.addCleanup(shutil.rmtree, self.folder, True)

    def budget(self, total=12, load=0.0, **kw):
        made = mb.Budget(self.folder, total, **{"build_jobs": 4, "load_limit": 20, "load": lambda: load, **kw})
        self.addCleanup(lambda: made.closed or made.close())
        return made

    def child(self, body, total=4):
        """Another process that runs `body` inside a step of its own."""
        code = (f"import sys, time, os; sys.path.insert(0, {str(HERE)!r})\nimport machine_budget as mb\n"
                f"b = mb.Budget({str(self.folder)!r}, {total}, build_jobs=4, load_limit=20, load=lambda: 0)\n{body}")
        child = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
        def end():
            child.kill()
            child.wait()
            child.stdout.close()
        self.addCleanup(end)
        self.assertEqual(child.stdout.readline().strip(), "ready")
        return child

    def test_the_budget_comes_from_the_machines_limits(self):
        self.assertEqual(mb.slots(4, 20), 15)
        self.assertEqual(mb.slots(6, 32), 24)
        self.assertEqual((mb.slots(1, 2), mb.slots(9, 2)), (4, 9))

    def test_a_step_is_weighed_by_what_it_runs(self):
        for run, want in (("cargo clippy --workspace", 1), (f"scripts/leak.py -- {NEXTEST} -p x", 6),
                          (f"{NEXTEST} --no-run -p x", 1),
                          ("node test/browser/walk-ticket.mjs page", 2), ("npm test", 2), ("npm ci", 1),
                          ("node test/browser/perf-compare.mjs --self-test", 1), ("cargo build -j 3 -p x", 3),
                          ("cargo build --jobs=40", 12)):
            with self.subTest(run=run):
                self.assertEqual(mb.wanted(run, 12), want)

    def test_test_threads_follow_the_slots_and_never_pass_the_callers_limit(self):
        budget = self.budget()
        with budget.step(NEXTEST, {"NEXTEST_TEST_THREADS": "16"}) as env:
            self.assertEqual(env["NEXTEST_TEST_THREADS"], "16")
        with budget.step(NEXTEST, {"NEXTEST_TEST_THREADS": "4"}) as env:
            self.assertEqual(env["NEXTEST_TEST_THREADS"], "4")
        with budget.step("cargo build -j2") as env:
            self.assertNotIn("MAKEFLAGS", env, "Cargo would ignore its -j for the jobserver")
        with budget.step("cargo clippy --workspace", niced=True) as env:
            self.assertEqual((env["CARGO_BUILD_JOBS"], held(self.folder), budget.compiling), ("2", 2, 0))
            self.assertNotIn("MAKEFLAGS", env, "a lint takes no tokens from the builds the gate waits for")

    def test_compilers_take_tokens_up_to_the_limit_and_the_slots_come_back(self):
        budget = self.budget(9)
        taken = bytearray()
        def take():
            with contextlib.suppress(BlockingIOError):
                taken.extend(os.read(budget.fifo, 8))
            return len(taken)
        with budget.step("cargo build") as env:
            fifo = env["MAKEFLAGS"].split("fifo:")[1]
            self.assertTrue(os.path.exists(fifo))
            self.assertTrue(until(lambda: take() == 8), "all but the step's own")
            time.sleep(0.3)
            self.assertEqual((take(), held(self.folder)), (8, 9), "8 compilers and the step's own")
            os.write(budget.fifo, bytes(taken))
            self.assertTrue(until(lambda: held(self.folder) == 2), "one spare token stays")
        self.assertTrue(until(lambda: held(self.folder) == 0))

    def test_a_killed_compilers_token_is_not_lost_for_good(self):
        budget = self.budget()
        with budget.step("cargo build"):
            self.assertTrue(until(lambda: budget._unread()))
            os.read(budget.fifo, 1)  # and never written back
        self.assertTrue(until(lambda: held(self.folder) == 0))

    def test_steps_of_two_budgets_never_hold_more_than_the_slots(self):
        one, two = self.budget(4), self.budget(4)
        running, most, lock = [0], [0], threading.Lock()
        def work(budget):
            with budget.step("true"):
                with lock:
                    running[0] += 1
                    most[0] = max(most[0], running[0])
                time.sleep(0.1)
                with lock:
                    running[0] -= 1
        threads = [threading.Thread(target=work, args=(b,)) for b in (one, two) for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        self.assertFalse(any(t.is_alive() for t in threads))
        self.assertLessEqual(most[0], 4)
        self.assertGreaterEqual(most[0], 2)

    def test_a_gate_that_took_everything_gives_way_to_another(self):
        one, two = self.budget(6), self.budget(6)
        def read(budget, into):
            with contextlib.suppress(BlockingIOError):
                into.append(os.read(budget.fifo, 1))
            return len(into)
        mine, other = [], []
        with one.step("cargo build"):
            self.assertTrue(until(lambda: read(one, mine) == 5), "alone it may have them all")
            with two.step("cargo check") if os.write(one.fifo, mine.pop()) else contextlib.nullcontext():
                # One's compilers end and it has more to compile; what they give back goes to two.
                while mine:
                    os.write(one.fifo, mine.pop())
                    time.sleep(0.3)
                self.assertTrue(until(lambda: read(two, other) >= 2), "two's compilers get tokens")
                self.assertLessEqual(len(one.held), 3)

    def test_near_the_load_limit_each_keeps_its_share_and_lends_no_more(self):
        one, two = self.budget(6, load=15.0), self.budget(6, load=15.0)
        mine, other = [], []
        def read(budget, into):
            with contextlib.suppress(BlockingIOError):
                into.append(os.read(budget.fifo, 1))
            return len(into)
        with one.step("cargo build"):
            self.assertTrue(until(lambda: read(one, mine) == 5), "alone, its share is all of it, at any load")
            with two.step("cargo check") if os.write(one.fifo, mine.pop()) else contextlib.nullcontext():
                while mine:  # one's compilers end; what they give back beyond its share of 3 goes back at once
                    os.write(one.fifo, mine.pop())
                self.assertTrue(until(lambda: len(one.held) <= 3))
                self.assertTrue(until(lambda: read(two, other) == 2), "two's compilers get their share")
                time.sleep(0.4)
                self.assertEqual((read(two, other), len(two.held)), (2, 3), "and no more near the limit")
            with one.step("cargo check") as env:
                self.assertIsNotNone(env)

    def test_beyond_its_share_a_process_lends_one_token_a_ramp(self):
        one, two = self.budget(6), self.budget(6)
        mine = []
        def read():
            with contextlib.suppress(BlockingIOError):
                mine.append(os.read(one.fifo, 1))
            return len(mine)
        with two.step("true"), one.step("cargo build"):
            self.assertTrue(until(lambda: read() == 3), "its share of 3 and one more")
            time.sleep(mb.RAMP / 2)
            self.assertEqual(read(), 3)
            self.assertTrue(until(lambda: read() == 4, 3 * mb.RAMP + 2), "then one a ramp, up to all two doesn't hold")
        over = self.budget(load=16.5)
        with over.step("true") as first:
            self.assertIsNotNone(first, "a gate's only step starts at any load")
            with over.step("true", stopped=lambda end=time.monotonic() + 0.5: time.monotonic() > end) as second:
                self.assertIsNone(second)

    def test_a_killed_holders_slots_are_free_and_a_stopped_ones_are_passed(self):
        body = f"with b.step({NEXTEST!r}), b.step({NEXTEST!r}):\n    print('ready', flush=True); time.sleep(60)\n"
        budget = self.budget(4)
        child = self.child(body)
        self.assertEqual(held(self.folder), 4)
        child.send_signal(signal.SIGSTOP)
        with budget.step("true") as env:  # waits for good if a stopped holder's slots count
            self.assertIsNotNone(env)
        child.kill()
        child.wait()
        self.assertTrue(until(lambda: held(self.folder) == 0))

    def test_only_a_gate_of_its_own_gets_a_budget(self):
        for env in ({"CI": "true"}, {mb.HELD_ENV: "1"}):
            with self.subTest(env=env), patch.dict(os.environ, env, clear=True):
                self.assertIsNone(mb.open_budget())
        with mb.step(None, "cargo build") as extra:
            self.assertEqual(extra, {})

    def test_real_cargo_compiles_on_the_tokens(self):
        if not shutil.which("cargo"):
            self.skipTest("no cargo")
        crate = self.folder / "crate"
        (crate / "src").mkdir(parents=True)
        (crate / "Cargo.toml").write_text('[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n[workspace]\n')
        (crate / "src/lib.rs").write_text("pub fn f() {}\n")
        budget = self.budget()
        with budget.step("cargo check") as env:
            done = subprocess.run(["cargo", "check", "--offline"], cwd=crate, capture_output=True, text=True, timeout=60,
                                  env={**os.environ, **env, "CARGO_TARGET_DIR": str(crate / "target")})
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotIn("jobserver", done.stderr)


if __name__ == "__main__":
    unittest.main()
