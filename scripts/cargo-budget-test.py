#!/usr/bin/env python3
"""ov-1925: an agent's own cargo draws on the machine's CPU budget. Each builder is a real cargo_budget.py process
in front of a fake cargo that takes every jobserver token it can get, as a cargo with work to do does."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

import cargo_budget as cb

HERE = Path(__file__).resolve().parent

# A cargo with WANT compile jobs to run: its own one, plus every token it can read from the jobserver for a while.
# It notes how many jobs run machine-wide (all fakes share one count, under a lock), holds them, and gives back.
FAKE_CARGO = r'''#!/usr/bin/env python3
import fcntl, json, os, sys, time
out = os.environ["FAKE_OUT"]
note = {"args": sys.argv[1:], "held": os.environ.get("FC_MACHINE_BUDGET_HELD", ""),
        "makeflags": os.environ.get("MAKEFLAGS", "")}
fifo = next((w.split("fifo:", 1)[1] for w in note["makeflags"].split() if "fifo:" in w), None)
got, fd = 0, None
if fifo:
    fd = os.open(fifo, os.O_RDWR | os.O_NONBLOCK)
    end = time.monotonic() + float(os.environ.get("FAKE_GRAB", "2"))
    while time.monotonic() < end and got < int(os.environ.get("FAKE_WANT", "16")) - 1:
        try:
            got += len(os.read(fd, 1))
        except BlockingIOError:
            time.sleep(0.02)
def count(change):
    with open(out + ".count", "a+") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        now, most = map(int, (f.read().split() or ["0", "0"]))
        now += change
        f.seek(0); f.truncate(); f.write(f"{now} {max(most, now)}")
count(got + 1)
time.sleep(float(os.environ.get("FAKE_HOLD", "1")))
count(-(got + 1))
if fd is not None:
    os.write(fd, b"+" * got)
note["jobs"] = got + 1
with open(out + f".{os.getpid()}", "w") as f:
    json.dump(note, f)
'''

# cargo_budget.py with the budget's folder and the load stood in for: the machine's own load is not the test's.
RUN = ("import os, sys; sys.path.insert(0, {here!r}); os.getloadavg = lambda: (float(os.environ.get('FAKE_LOAD', 0)),) * 3\n"
       "import machine_budget as mb; from pathlib import Path; mb.FOLDER = Path({folder!r})\n"
       "import cargo_budget; sys.exit(cargo_budget.main(sys.argv[1:]))")


class CargoBudgetTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="cargo-budget-test-"))
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.shim, self.fake = self.dir / "shim", self.dir / "fake"
        self.shim.mkdir()
        self.fake.mkdir()
        for folder in (self.shim, self.fake):  # the shim's own cargo comes first on PATH and must be passed over
            (folder / "cargo").write_text(FAKE_CARGO if folder == self.fake else "#!/bin/sh\nexit 99\n")
            (folder / "cargo").chmod(0o755)
        self.out = str(self.dir / "out")
        # Four slots: CARGO_BUILD_JOBS 2 and load limit 5 leave the budget at its least.
        self.env = {**{k: v for k, v in os.environ.items() if k not in ("CI", "MAKEFLAGS", "CARGO_MAKEFLAGS")},
                    "PATH": f"{self.shim}:{self.fake}:{os.environ['PATH']}", "FAKE_OUT": self.out,
                    "CARGO_BUILD_JOBS": "2", "HEAVY_LOAD_LIMIT": "5", "FARCOOLER_SCRATCH": str(self.dir)}
        self.env.pop("FC_MACHINE_BUDGET_HELD", None)

    def builder(self, *args, **env):
        code = RUN.format(here=str(HERE), folder=str(self.dir / "budget"))
        return subprocess.Popen([sys.executable, "-c", code, str(self.shim), *args], env={**self.env, **env})

    def notes(self):
        return [json.loads(p.read_text()) for p in self.dir.glob("out.[0-9]*")]

    def most_at_once(self):
        return int((self.dir / "out.count").read_text().split()[1])

    def test_builders_together_never_run_more_jobs_than_the_budget(self):
        builders = [self.builder("build", "-p", f"crate{i}") for i in range(3)]
        self.assertEqual([b.wait(timeout=60) for b in builders], [0, 0, 0])
        notes = self.notes()
        self.assertEqual(len(notes), 3)
        self.assertTrue(all(n["held"] == "1" and "--jobserver-auth=fifo:" in n["makeflags"] for n in notes), notes)
        self.assertIn(self.most_at_once(), (3, 4), "the three ran side by side, within the budget's four")

    def test_a_builder_alone_gets_the_whole_budget(self):
        self.assertEqual(self.builder("test", "--workspace").wait(timeout=60), 0)
        [note] = self.notes()
        self.assertEqual((note["args"], note["jobs"]), (["test", "--workspace"], 4))

    def test_heavy_load_outside_the_budget_leaves_each_builder_its_share(self):
        # Load 6 against a limit of 5: past it, by work the budget doesn't hold. Dec 17's lone builder ran one job.
        self.assertEqual(self.builder("build", FAKE_LOAD="6").wait(timeout=60), 0)
        self.assertEqual([n["jobs"] for n in self.notes()], [4], "alone, all of it")
        (self.dir / "out.count").unlink()
        builders = [self.builder("build", "-p", f"crate{i}", FAKE_LOAD="6") for i in range(3)]
        self.assertEqual([b.wait(timeout=60) for b in builders], [0, 0, 0])
        self.assertLessEqual(self.most_at_once(), 4, "together, still within the budget")

    def test_what_compiles_nothing_or_holds_slots_already_runs_as_it_would(self):
        for args, env in ((["metadata"], {}), (["--version"], {}), (["build"], {"FC_MACHINE_BUDGET_HELD": "1"}),
                          (["build"], {"CI": "true"})):
            self.assertEqual(self.builder(*args, FAKE_GRAB="0", FAKE_HOLD="0", **env).wait(timeout=30), 0)
        notes = self.notes()
        self.assertEqual(len(notes), 4)
        self.assertTrue(all(n["makeflags"] == "" for n in notes), notes)
        self.assertFalse((self.dir / "budget").exists() and any((self.dir / "budget").glob("[0-9]*")))

    def test_the_exit_status_passes_through(self):
        (self.fake / "cargo").write_text("#!/bin/sh\nexit 7\n")
        self.assertEqual(self.builder("check").wait(timeout=30), 7)
        self.assertEqual(self.builder("fmt").wait(timeout=30), 7)

    def test_subcommands(self):
        self.assertEqual(cb.subcommand(["+nightly", "--locked", "build"]), "build")
        self.assertEqual(cb.subcommand(["-Z", "unstable-options", "--config", "x=1", "nextest", "run"]), "nextest")
        self.assertIsNone(cb.subcommand(["--version"]))

    def test_the_real_cargo_is_the_first_besides_the_shim(self):
        path = os.pathsep.join([str(self.shim), str(self.dir / "missing"), str(self.fake)])
        self.assertEqual(cb.real_cargo(str(self.shim), path), str(self.fake / "cargo"))
        self.assertIsNone(cb.real_cargo(str(self.shim), str(self.shim)))


if __name__ == "__main__":
    unittest.main()
