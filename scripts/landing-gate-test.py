#!/usr/bin/env python3
"""ov-1189: combined group selection, CI coverage floor and build-free reports."""
import importlib.util
import io
import json
import os
import re
from pathlib import Path
import shutil
import socket
import subprocess
import signal
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from types import SimpleNamespace
from contextlib import contextmanager, redirect_stdout

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ROOT / "scripts" / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


lane = load("lane-gate")
changes = load("ci-changes")
cache = load("gate_sccache")


class LandingTimeoutTests(unittest.TestCase):
    def test_workflow_lint_retries_its_cold_cache_fetch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "git").write_text("""#!/bin/bash
if [ "$1" = init ]; then mkdir -p "$3"; fi
if [ "$1" = fetch ]; then
  echo fetch >> "$TEST_CALLS"
  [ "$(wc -l < "$TEST_CALLS")" -eq 2 ]
fi
""")
            (root / "go").write_text("""#!/bin/bash
echo "$1" >> "$TEST_CALLS"
if [ "$1" = build ]; then [ "$GOPROXY" = off ] && touch "$3"; fi
""")
            for tool in ("git", "go"):
                (root / tool).chmod(0o700)
            calls = root / "calls"
            env = {**os.environ, "PATH": f"{root}{os.pathsep}{os.environ['PATH']}",
                   "TEST_CALLS": str(calls), "ACTIONLINT_CACHE": str(root / "cache")}
            step = lane.Step("wire", "Workflow lint", "./scripts/actionlint.sh --print-bin\n")
            result, _, _, ok, _, output = lane.run_step_safely(step, ROOT, env, root, root, landing=True)
            self.assertTrue(ok, output)
            self.assertEqual(result, "pass")
            self.assertIn("git fetch exited 1, retrying once", output)
            self.assertEqual(calls.read_text().splitlines(), ["fetch", "fetch", "mod", "build"])

    def test_hung_fetch_is_attempted_twice_and_fails_the_step(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            git = root / "git"
            real_git = shutil.which("git")
            git.write_text(f"""#!{shutil.which('bash')}
if [ "$1" != fetch ]; then exec "{real_git}" "$@"; fi
echo attempt >> attempts
exec sleep 30
""")
            git.chmod(0o700)
            env = {**os.environ, "PATH": f"{root}{os.pathsep}{os.environ['PATH']}"}
            step = lane.Step("wire", "Baseline did not grow",
                             "git fetch --no-tags origin main\ntouch checked-baseline\n")
            with patch.object(lane, "NETWORK_LIMITS", ((re.compile(r"git fetch\b"), 0.25),)), \
                 redirect_stdout(io.StringIO()) as report:
                result, seconds, _, ok, _, output = lane.run_step_safely(step, root, env, root, root, landing=True)
            self.assertFalse(ok)
            # Two un-killed `sleep 30`s would take 60s; 15s leaves a loaded gate host
            # room for two 0.25s timeouts plus process start and kill.
            self.assertLess(seconds, 15)
            self.assertEqual((root / "attempts").read_text().splitlines(), ["attempt", "attempt"])
            self.assertFalse((root / "checked-baseline").exists())
            self.assertIn("retrying once", output)
            self.assertIn("timed out after 0.25s", result)
            self.assertIn(f"{lane.STEP_TIMEOUT}wire · Baseline did not grow", report.getvalue())
            self.assertFalse((root / "active-steps/wire.json").exists())

    def test_idle_step_fails_but_output_and_child_cpu_keep_a_step_alive(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            commands = (
                ("sleep 30", False),
                # ov-1771: a live but sleeping child is still idle.
                (f'"{sys.executable}" -c "import time; time.sleep(30)" & wait', False),
                # ov-1771: 10 x 0.3s = 3s, well past the 2s idle window, so output
                # (not a quick exit) is what keeps this step alive.
                ("for i in 1 2 3 4 5 6 7 8 9 10; do echo progress; sleep 0.3; done", True),
                (f'"{sys.executable}" -c "import time; end = time.monotonic() + 5\nwhile time.monotonic() < end: pass" & wait', True),
            )
            def run(number):  # in a folder of its own: all four at once, since each mostly waits (ov-1876)
                own = root / str(number)
                own.mkdir()
                step = lane.Step(f"wire-{number}", "Check", commands[number][0])
                return lane.run_step_safely(step, own, dict(os.environ), own, own, landing=True)
            with patch.object(lane, "STEP_IDLE_SECONDS", 2.0), redirect_stdout(io.StringIO()) as report, \
                    ThreadPoolExecutor(len(commands)) as pool:
                results = list(pool.map(run, range(len(commands))))
            for number, ((command, passes), (result, seconds, _, ok, _, _)) in enumerate(zip(commands, results)):
                with self.subTest(command=command):
                    self.assertEqual(ok, passes, result)
                    if passes:
                        self.assertGreater(seconds, 2.0)
                    else:
                        # Well before the 30s sleep would end. A loaded host
                        # slows the supervisor's start and each sample, so a
                        # 2s window has taken 7s end to end (ov-1771).
                        self.assertLess(seconds, 15)
                        self.assertIn("without output or CPU activity", result)
                        self.assertIn(f"{lane.STEP_TIMEOUT}wire-{number} ", report.getvalue())


class OwnSelfTestTests(unittest.TestCase):
    """ov-2220: a self-test of the gate's own is run once more, and then holds the group instead of failing a ticket."""

    def run_job(self, job, command):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = []
            args = SimpleNamespace(landing=True, no_load_wait=True, strict_leaks=False, workers=1)
            with redirect_stdout(io.StringIO()) as report:
                failed = lane.run_one_job(job, {job: [lane.Step(job, "Own", command)]}, rows, root, root,
                                          lane.make_ctx(ROOT, root, "HEAD"), root, args)
            runs = len((root / "runs").read_text().splitlines())
            return failed, runs, rows, report.getvalue()

    def test_a_self_test_that_passes_the_second_time_passes(self):
        failed, runs, rows, _ = self.run_job("self-test-x", "echo run >> runs; test $(wc -l < runs) -ge 2")
        self.assertEqual((failed, runs), (False, 2))
        self.assertIn("passed on a rerun", rows[0][2])
        self.assertEqual(lane.self_tests_held(rows), "")

    def test_a_self_test_that_fails_twice_is_held(self):
        failed, runs, rows, said = self.run_job("self-test-x", "echo run >> runs; false")
        self.assertEqual((failed, runs), (True, 2))
        self.assertIn("running it once more", said)
        self.assertIn("failed again on a rerun, log ", lane.self_tests_held(rows))

    def test_any_other_step_is_run_once_and_is_never_held(self):
        failed, runs, rows, _ = self.run_job("wire", "echo run >> runs; false")
        self.assertEqual((failed, runs), (True, 1))
        self.assertEqual(lane.self_tests_held(rows), "")
        mixed = [("self-test-x", "a", "FAIL (exit 1)"), ("rust", "b", "FAIL (exit 1)")]
        self.assertEqual(lane.self_tests_held(mixed), "")

    def test_the_lifetime_test_waits_as_long_as_the_self_test_works_and_gives_up_when_it_stalls(self):
        lifetime = load("lane-gate-lifetime-test")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            log, ready = root / "log", root / "ready"
            log.touch()
            for body, seen in ((f"import time,pathlib; end=time.monotonic()+3\nwhile time.monotonic()<end: pass\n"
                                f"pathlib.Path({str(ready)!r}).touch(); time.sleep(30)", True),
                               ("import time; time.sleep(30)", False)):
                ready.unlink(missing_ok=True)
                owner = subprocess.Popen([sys.executable, "-c", body])
                try:
                    with patch.object(lifetime, "STALL", 1):
                        self.assertEqual(lifetime.wait_for(ready.exists, owner, log, lambda: None), seen)
                finally:
                    owner.kill()
                    owner.wait()


class FoldBaselineTests(unittest.TestCase):
    def layer_config(self, modules):
        return json.dumps({"about": "fixture", "allowed": {"engine": [], "service": []},
                           "composition": [], "modules": modules})

    def test_independent_layer_additions_combine(self):
        resolver = load("fold-baselines")
        configs = [self.layer_config({"engine": names, "service": []})
                   for names in (["entry"], ["entry", "first"], ["entry", "second"])]
        self.assertEqual(resolver.merge_layers(configs)["modules"]["engine"],
                         ["entry", "first", "second"])

    def test_divergent_layer_assignments_request_resolution(self):
        resolver = load("fold-baselines")
        configs = [self.layer_config(modules) for modules in (
            {"engine": [], "service": []}, {"engine": ["new"], "service": []},
            {"engine": [], "service": ["new"]})]
        with self.assertRaises(resolver.UnsupportedConflict):
            resolver.merge_layers(configs)

    def test_count_recompute_cannot_record_new_edges(self):
        resolver = load("fold-baselines")
        scanner = load("daemon-layers")
        versions = ["engine -> service: 3", "engine -> service: 2", "engine -> service: 1"]
        config = self.layer_config({"engine": ["current"], "service": ["dependency"]})
        with patch.object(resolver, "stages", return_value=versions), \
             patch.object(resolver, "git", return_value=config), \
             patch.object(scanner, "scan", return_value=({"one": ("engine", "service", "one", "dependency"),
                                                          "two": ("engine", "service", "two", "dependency")}, [], {})):
            result = resolver.resolve([resolver.COUNTS], vars(scanner))
        counts, faults = scanner.read_counts(result[resolver.COUNTS])
        self.assertFalse(faults)
        self.assertEqual(counts, {("engine", "service"): 1})


class CompilerCacheTests(unittest.TestCase):
    def test_socket_cleanup_preserves_live_servers_and_unexpected_files(self):
        # Ignore TMPDIR: engine scratch paths can exceed the sockaddr_un limit.
        with tempfile.TemporaryDirectory(dir="/tmp") as temporary:
            path = Path(temporary).resolve() / "server.sock"
            with socket.socket(socket.AF_UNIX) as server:
                server.bind(str(path))
                server.listen()
                with self.assertRaisesRegex(ValueError, "existing server"):
                    cache.clear_stale_socket(path)
                self.assertTrue(path.exists())
            cache.clear_stale_socket(path)
            self.assertFalse(path.exists())
            cache.clear_stale_socket(path)
            path.write_text("preserve")
            with self.assertRaisesRegex(ValueError, "unexpected"):
                cache.clear_stale_socket(path)
            self.assertEqual(path.read_text(), "preserve")

    @unittest.skipUnless(sys.platform.startswith("linux"), "a stopped holder is only seen on Linux")
    def test_a_session_held_by_a_stopped_process_is_not_waited_for(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "session.lock"
            holder = subprocess.Popen([sys.executable, "-c", "import fcntl, sys; f = open(sys.argv[1], 'a'); "
                                       "fcntl.flock(f, fcntl.LOCK_EX); print(flush=True); sys.stdin.read()", str(path)],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            try:
                holder.stdout.readline()
                os.kill(holder.pid, signal.SIGSTOP)
                os.waitpid(holder.pid, os.WUNTRACED)
                said = []
                with patch.dict(os.environ, {cache.SWITCH: "1"}), \
                        patch.object(cache, "environment", return_value={"RUSTC_WRAPPER": "unused"}), \
                        patch.object(cache, "ROOT", path.parent), \
                        patch.object(cache, "print", lambda line, **_: said.append(line), create=True):
                    with cache.session(path.parent):
                        self.assertNotIn(cache.SWITCH, os.environ)  # so no step asks for the cache
                    self.assertEqual(os.environ[cache.SWITCH], "1")
                self.assertEqual(len(said), 1)
                self.assertIn(f"PID {holder.pid} holds", said[0])
                os.kill(holder.pid, signal.SIGCONT)
                holder.communicate(timeout=30)
                self.assertEqual(holder.returncode, 0)
            finally:
                holder.kill()
                holder.wait()

    def test_machine_lock_precedes_cache_lock(self):
        events = []
        @contextmanager
        def lock(name):
            events.append("enter " + name)
            yield
            events.append("exit " + name)
        args = SimpleNamespace(no_load_wait=True, strict_leaks=False)
        with patch.dict(os.environ, {cache.SWITCH: "1"}, clear=True), \
                patch.dict(sys.modules, {"gate_sccache": cache}), \
                patch.object(cache, "session", side_effect=lambda _: lock("cache")), \
                patch.object(lane, "machine_lock", side_effect=lambda *a: lock("heavy")), \
                patch.object(lane, "run_one_job", return_value=False):
            self.assertFalse(lane.run_jobs(["rust"], {}, [], ROOT, ROOT, {}, ROOT, args))
            self.assertEqual(events, ["enter heavy", "enter cache", "exit cache", "exit heavy"])
            args.release_between_jobs = True
            with self.assertRaisesRegex(ValueError, "across jobs"):
                lane.run_jobs(["rust"], {}, [], ROOT, ROOT, {}, ROOT, args)

    def test_every_step_environment_off_and_on(self):
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            for name in ("tools", "cache", "tmp"):
                (root / name).mkdir(mode=0o700)
            (root / "tools/bin").mkdir()
            binary = root / "tools/bin/sccache"
            binary.write_text("unused")
            binary.chmod(0o700)
            ctx = lane.make_ctx(ROOT, root, "HEAD")
            steps = [s for job in lane.JOBS for s in lane.steps_for(job, workflows, ctx) if not s.skip]
            self.assertGreater(len(steps), 50)
            # Also cover policy-extracted rust-lints and nested Cargo builders:
            # they all use run_step, regardless of their family/job name.
            steps.append(lane.Step("rust-lints", "lint", "cargo clippy --workspace\n"))
            inherited = {"PATH": "/bin", "RUSTC_WRAPPER": "caller-wrapper", "CARGO_INCREMENTAL": "1",
                         "SCCACHE_DIR": "/caller-cache", "SCCACHE_START_SERVER": "1"}
            with patch.dict(os.environ, {}, clear=True), patch.object(cache, "ROOT", root), \
                    patch.dict(sys.modules, {"gate_sccache": cache}):
                for switch in (None, "0", "off", "1"):
                    if switch is None:
                        os.environ.pop(cache.SWITCH, None)
                    else:
                        os.environ[cache.SWITCH] = switch
                    for step in steps:
                        with self.subTest(switch=switch, job=step.job, step=step.name):
                            # A hostile step-level setting must lose to gate policy.
                            override = {**step.env, "RUSTC_WRAPPER": "step-wrapper", "CARGO_INCREMENTAL": "1",
                                        "SCCACHE_CACHE_SIZE": "100G"}
                            specimen = lane.Step(step.job, step.name, step.run, step.cwd, override)
                            with patch.object(lane.process_guard, "run", return_value=SimpleNamespace(returncode=0)) as run:
                                lane.run_step(specimen, ROOT, dict(inherited), root, root)
                            actual = run.call_args.kwargs["env"]
                            expected = {**inherited, **override,
                                        "GITHUB_ENV": str(root / "github_env"),
                                        "GITHUB_PATH": str(root / "github_path"),
                                        "GITHUB_OUTPUT": str(root / "github_output")}
                            if lane.VERDICT_STEP.search(step.run):
                                # The suites judged per failing test name their log on the cards they file (ov-1807).
                                self.assertTrue(actual.get("GATE_STEP_LOG", "").startswith(str(root / f"{step.job}-")))
                                expected["GATE_STEP_LOG"] = actual["GATE_STEP_LOG"]
                                # They share one tally, for the whole gate's limit of 5 failing tests.
                                expected["GATE_FAILING_TALLY"] = str(root / lane.FAILING_TALLY)
                            if switch == "1":
                                expected = {k: v for k, v in expected.items() if not k.startswith("SCCACHE_")}
                                expected.update(cache.environment())
                                self.assertEqual(actual["RUSTC_WRAPPER"], str(binary))
                                self.assertEqual(actual["SCCACHE_DIR"], str(root / "cache"))
                                self.assertEqual(actual["SCCACHE_CACHE_SIZE"], "20G")
                                self.assertEqual(actual["CARGO_INCREMENTAL"], "0")
                                self.assertNotIn("SCCACHE_START_SERVER", actual)
                            self.assertEqual(actual, expected)
                            self.assertEqual(run.call_args.args[0], ["bash", "-e", "-c", step.run])
                            self.assertNotIn("CARGO_TARGET_DIR", actual)

    def test_private_cache_refuses_symlinks_or_shared_permissions(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            shared = root / "shared"
            shared.mkdir(mode=0o755)
            with self.assertRaisesRegex(ValueError, "0700"):
                cache.private(shared)
            link = root / "link"
            link.symlink_to(root, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, "symlink"):
                cache.private(link)

    def test_off_never_probes_gate_state_or_starts_server(self):
        for value in ("", "0", "off"):
            with patch.dict(os.environ, {cache.SWITCH: value}), \
                    patch.object(cache, "private", side_effect=AssertionError("probed")), \
                    patch.object(cache.subprocess, "Popen", side_effect=AssertionError("started")):
                self.assertEqual(cache.environment(), {})
                with cache.session(ROOT):
                    pass


def selected(paths):
    return set(lane.jobs_for(paths, {}, changes.families))


def setUpModule():
    # Standalone runs also must not consult host capacity. Individual admission
    # boundary tests override this with their own synthetic values.
    global disk_probe_patch
    disk_probe_patch = patch.object(shutil, "disk_usage", return_value=shutil._ntuple_diskusage(100 * 1024**3, 0, 100 * 1024**3))
    disk_probe_patch.start()
    global quota_probe_patch
    import gate_disk
    quota_probe_patch = patch.object(gate_disk, "quota_left", return_value=None)
    quota_probe_patch.start()


def tearDownModule():
    disk_probe_patch.stop()
    quota_probe_patch.stop()


class DiskTests(unittest.TestCase):
    def test_plain_gate_preserves_run_jobs_exceptions(self):
        for error in (OSError(28, "No space left on device"), RuntimeError("unexpected failure")):
            with self.subTest(error=error), tempfile.TemporaryDirectory() as temporary, \
                    patch.dict(os.environ, {k: v for k, v in os.environ.items() if not k.startswith("FARCOOLER_")}, clear=True), \
                    patch.object(lane, "run_jobs", side_effect=error), \
                    patch.object(lane, "toolchain_preflight", return_value={}), \
                    patch.object(lane, "checked_rust_version", return_value="rustc (fixture)"), \
                    patch.object(lane, "print_summary") as summary, \
                    redirect_stdout(io.StringIO()):
                args = ["--worktree", str(ROOT), "--base", "HEAD", "--only", "wire", "--log-dir", temporary]
                if isinstance(error, OSError):
                    self.assertEqual(lane.main(args), 1)
                    self.assertIn(lane.DISK_FULL, summary.call_args.args[0][-1][2])
                else:
                    with self.assertRaisesRegex(RuntimeError, "unexpected failure"):
                        lane.main(args)
                    self.assertIn("unexpected failure", summary.call_args.args[0][-1][2])

    def test_landing_rejects_rust_version_mismatch_before_running_builds(self):
        with tempfile.TemporaryDirectory() as temporary, \
                patch.dict(os.environ, {k: v for k, v in os.environ.items() if not k.startswith("FARCOOLER_")}, clear=True), \
                patch.object(lane, "jobs_for", return_value={"rust": []}), \
                patch.object(lane, "run_quick") as quick_checks, \
                patch.object(lane, "run_jobs") as builds, \
                patch.object(lane, "summary_path", return_value=None), \
                redirect_stdout(io.StringIO()) as report:
            rustc = Path(temporary) / "rustc"
            rustc.write_text("#!/bin/sh\necho 'rustc 0.0.0'\n")
            rustc.chmod(0o700)
            os.environ["RUSTC"] = str(rustc)
            args = ["--landing", "--base", "HEAD", "--only", "rust", "--log-dir", temporary]
            self.assertEqual(lane.main(args), 1)
            pin = (ROOT / "rust-toolchain").read_text().strip()
            self.assertIn(f"Rust version mismatch: expected {pin} from rust-toolchain, found rustc 0.0.0",
                          report.getvalue())
            quick_checks.assert_not_called()
            builds.assert_not_called()

    def test_landing_installs_ci_rust_targets_before_parallel_builds(self):
        import landing_policy

        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        chosen = ["rust", "web"]
        with tempfile.TemporaryDirectory() as temporary:
            tmp = Path(temporary)
            ctx = lane.make_ctx(ROOT, tmp, "HEAD")
            plans = {job: lane.steps_for(job, workflows, ctx) for job in chosen}
            for job in chosen:
                (tmp / f"quick-{job}").mkdir()
            args = SimpleNamespace(landing=True, no_lock=True, no_load_wait=True)
            events = []

            def setup(job, steps, *other, quick=False):
                self.assertTrue(quick)
                self.assertEqual(len(steps[job]), 1)
                events.append((job, steps[job][0].run.strip()))
                return False

            def builds(jobs, steps, *other):
                self.assertEqual(jobs, chosen)
                self.assertFalse(any(step.run.startswith(lane.RUST_TARGET_ADD) for job in jobs for step in steps[job]))
                events.append("builds")
                return False

            with patch.object(lane, "run_one_job", side_effect=setup), \
                    patch.object(landing_policy, "run", side_effect=builds):
                self.assertFalse(lane.run_jobs(chosen, plans, [], ROOT, tmp, ctx, tmp, args))
            prefix = 'rustup target add --toolchain "$(cat "$GITHUB_WORKSPACE/rust-toolchain")" '
            self.assertEqual(events, [
                ("web", prefix + "wasm32-unknown-unknown"),
                "builds",
            ])

    def test_low_disk_wrapper_refuses_within_a_minute_without_deleting(self):
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary).resolve()
            for name in ("landing-gate", "lane-gate.py", "landing_policy.py", "gate_disk.py",
                         "ci-changes.py", "heavy_lock.py", "machine_budget.py", "machine_limits.py", "process_guard.py",
                         "gate_evidence.py", "landing_reach.py"):
                target = repo / "scripts" / name
                target.parent.mkdir(exist_ok=True)
                shutil.copyfile(ROOT / "scripts" / name, target)
            for name in (".github/workflows/ci.yml",):
                target = repo / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / name, target)
            for args in (("init", "-q"), ("add", "scripts", ".github"),
                         ("-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false",
                          "commit", "-qm", "fixture")):
                subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)
            sentinel = repo / "target/unrelated"
            sentinel.parent.mkdir()
            sentinel.write_text("keep")
            (repo / "scripts/changed.py").write_text("# changed\n")
            # Inject capacity in each real CLI process; any removal is a failure.
            (repo / "sitecustomize.py").write_text("""
import os, shutil, sys
shutil.disk_usage = lambda _: type('Usage', (), {'free': int(os.environ['TEST_FREE_GB']) * 1024 ** 3})()
def audit(event, args):
    if event in ('os.remove', 'os.rmdir', 'shutil.rmtree'):
        raise AssertionError('UNEXPECTED DELETION: ' + event)
sys.addaudithook(audit)
""")
            env = {k: v for k, v in os.environ.items() if not k.startswith("FARCOOLER_")}
            env.update(PYTHONPATH=str(repo), PYTHONDONTWRITEBYTECODE="1")
            for job, free, needed, budget in (("rust", 60, 61, 36), ("web", 32, 33, 8),
                                              ("wire,doc-comments", 32, 33, 8)):
                with self.subTest(job=job):
                    env["TEST_FREE_GB"] = str(free)
                    done = subprocess.run(["bash", str(repo / "scripts/landing-gate"),
                                           "--worktree", str(repo), "--base", "HEAD", "--only", job],
                                          cwd=repo, env=env, capture_output=True, text=True, timeout=60)
                    self.assertEqual(done.returncode, 75, done.stdout + done.stderr)
                    self.assertIn(f"free {free:.2f} GB; needed {needed:.2f} GB", done.stdout, done.stderr)
                    self.assertIn(f"{budget} GB gate budget + 25 GB daemon reserve", done.stdout)
                    self.assertNotIn("UNEXPECTED", done.stdout + done.stderr)
                    self.assertEqual(sentinel.read_text(), "keep")

    def test_landing_refuses_to_start_when_tmp_has_under_4_gb(self):
        import gate_disk as disk
        room = lambda free: shutil._ntuple_diskusage(100 * disk.GIB, 0, free)
        # (filesystem free, quota left) in /tmp: either one can be what runs out.
        for free, left, refused in ((4 * disk.GIB, None, False), (4 * disk.GIB - 1, None, True),
                                    (8 * disk.GIB, 4 * disk.GIB - 1, True), (8 * disk.GIB, 0, True),
                                    (8 * disk.GIB, 4 * disk.GIB, False)):
            usage = lambda path: room(free if str(path) == "/tmp" else 100 * disk.GIB)
            with self.subTest(free=free, left=left), patch.object(disk.shutil, "disk_usage", side_effect=usage), \
                    patch.object(disk, "quota_left", return_value=left):
                if refused:
                    with self.assertRaisesRegex(disk.ResourceRefusal, r"not enough room in /tmp: .* needs 4 GB"):
                        disk.admit(ROOT, ["rust"], say=lambda *a, **k: None)
                else:
                    disk.admit(ROOT, ["rust"], say=lambda *a, **k: None)
        with patch.dict(os.environ, {k: v for k, v in os.environ.items() if not k.startswith("FARCOOLER_")}, clear=True), \
                patch.object(disk.shutil, "disk_usage", return_value=room(100 * disk.GIB)), \
                patch.object(disk, "quota_left", return_value=0), \
                patch.object(lane, "run_quick") as checks, patch.object(lane, "run_jobs") as builds, \
                redirect_stdout(io.StringIO()) as report:
            self.assertEqual(lane.main(["--landing", "--base", "HEAD", "--only", "wire"]), 75)
        self.assertIn("lane-gate: resource hold: not enough room in /tmp: 0.00 GB free", report.getvalue())
        checks.assert_not_called()
        builds.assert_not_called()

    def test_admission_boundary(self):
        import gate_disk as disk
        for chosen, needed, budget in ((["web", "rust"], 61, 36), (["web"], 33, 8),
                                       (["wire", "doc-comments"], 33, 8)):
            for free in (needed * disk.GIB - 1, needed * disk.GIB, needed * disk.GIB + 1):
                with self.subTest(chosen=chosen, free=free), patch.object(disk.shutil, "disk_usage") as usage:
                    usage.return_value.free = free
                    messages = []
                    say = lambda message, **kwargs: messages.append(message)
                    if free < needed * disk.GIB:
                        with self.assertRaises(ValueError):
                            disk.admit(ROOT, chosen, say=say)
                    else:
                        disk.admit(ROOT, chosen, say=say)
                    self.assertIn(f"needed {needed:.2f} GB", messages[0])
                    self.assertIn(f"{budget} GB gate budget", messages[0])

    def test_failed_extraction_keeps_archive_and_unrelated_files(self):
        import gate_disk as disk
        for failure in (subprocess.CalledProcessError(1, "extract"), None):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as temporary:
                repo = Path(temporary).resolve()
                archive = repo / "target/rust-tests.tar.zst"
                archive.parent.mkdir()
                archive.write_text("compressed")
                keep = archive.parent / "keep"
                keep.write_text("unrelated")
                with patch.object(disk.subprocess, "run", side_effect=failure):
                    with self.assertRaises((subprocess.CalledProcessError, ValueError)):
                        disk.extract_archive(repo, ["cargo", "nextest", "run", "--archive-file", str(archive)])
                self.assertEqual(archive.read_text(), "compressed")
                self.assertEqual(keep.read_text(), "unrelated")

    def test_archive_removal_refuses_other_names_and_symlink_escapes(self):
        import gate_disk as disk
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary).resolve()
            target = repo / "target"
            target.mkdir()
            keep = target / "unrelated.tar.zst"
            keep.write_text("keep")
            archive = target / "rust-tests.tar.zst"
            archive.symlink_to(keep)
            with patch.object(disk.subprocess, "run") as extract:
                for path in (keep, archive):
                    with self.assertRaises(ValueError):
                        disk.extract_archive(repo, ["cargo", "nextest", "run", "--archive-file", str(path)])
                extract.assert_not_called()
            self.assertEqual(keep.read_text(), "keep")
            self.assertTrue(archive.is_symlink())

    def test_archive_deleted_after_extraction_and_reruns_use_metadata(self):
        import gate_disk as disk
        flaky = load('gate-flaky')
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary).resolve()
            archive = repo / 'target/rust-tests.tar.zst'
            archive.parent.mkdir()
            archive.write_text('compressed')
            unrelated = archive.parent / 'unrelated.txt'
            unrelated.write_text('keep')
            destination = repo
            def extract(command, **kwargs):
                self.assertIn('--extract-to', command)
                self.assertTrue(archive.exists())
                metadata = destination / 'target/nextest'
                metadata.mkdir(parents=True)
                for name in ('cargo-metadata.json', 'binaries-metadata.json'):
                    (metadata / name).write_text('{}')
            def run(command, *a):
                self.assertFalse(archive.exists())
                self.assertTrue(destination.exists())
                self.assertNotIn('--archive-file', command)
                self.assertIn('--binaries-metadata', command)
                self.assertNotIn('--extract-to', command)
                self.assertNotIn('--extract-overwrite', command)
                self.assertEqual(command.count('--workspace-remap'), 1)
                self.assertEqual(command[-2:], ['-E', 'package(=test)'])
                return 7
            actual = disk.subprocess.run
            def subprocess_run(command, **kwargs):
                return extract(command, **kwargs) if command[:3] == ['cargo', 'nextest', 'list'] else actual(command, **kwargs)
            with patch.dict(os.environ, {'GATE_DISK_REPO': str(repo)}), \
                    patch.object(disk.subprocess, 'run', side_effect=subprocess_run), \
                    patch.object(flaky, 'run_extracted', side_effect=run):
                self.assertEqual(flaky.run(['cargo', 'nextest', 'run', '--archive-file', str(archive),
                                            '--extract-to', '.', '--extract-overwrite', '--workspace-remap', str(repo),
                                            '-E', 'package(=test)'], say=lambda *a, **k: None), 7)
            self.assertTrue((destination / 'target/nextest/binaries-metadata.json').exists())
            self.assertEqual(unrelated.read_text(), 'keep')


class LandingTests(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(os.environ)
        environment.start()
        self.addCleanup(environment.stop)
        for key in list(os.environ):
            if key.startswith("FARCOOLER_"):
                os.environ.pop(key)

    def test_wire_step_refuses_a_field_renamed_since_the_recorded_baseline(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        block = lane.job_block(workflow, "wire")
        self.assertIn("          fetch-depth: 0", block)
        commands = [run.strip() for _, run, _, _ in lane.parse_steps(block)]
        command = "./scripts/proto-lint.py --channel canary --since-baseline"
        self.assertIn(command, commands)
        # The landing gate consumes these same CI run steps. Reproduce the gap:
        # the baseline predates tag 3, but a later main commit already named it.
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)

            def git(*args):
                return subprocess.run(["git", "-C", str(repo), "-c", "user.name=t",
                                       "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
                                      check=True, capture_output=True, text=True).stdout.strip()

            for name in ["scripts/proto-lint.py", "crates/protocol/src/lib.rs",
                         "crates/daemon/src/rpc.rs"]:
                dest = repo / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text((ROOT / name).read_text())
            proto = repo / "proto/farcooler.proto"
            proto.parent.mkdir()
            original = "message TaskList { optional bytes next_page_after = 3; }\n"
            proto.write_text("message TaskList {}\n")
            git("init", "--quiet")
            git("add", "proto/farcooler.proto")
            git("commit", "--quiet", "-m", "baseline before paging")
            recorded = git("rev-parse", "HEAD")
            baseline = repo / "proto/baseline/canary.proto"
            baseline.parent.mkdir()
            baseline.write_text(f"// Shipped by Canary at {recorded}.\n" + proto.read_text())
            proto.write_text(original)
            git("add", "proto/farcooler.proto")
            git("commit", "--quiet", "-m", "add paging cursor")
            git("commit", "--quiet", "--allow-empty", "-m", "candidate")

            def run(strict):
                args = [sys.executable, str(repo / "scripts/proto-lint.py"), "--channel", "canary"]
                return subprocess.run(args + (["--since-baseline"] if strict else []),
                                      cwd=repo, capture_output=True, text=True)

            self.assertEqual(run(True).returncode, 0)
            proto.write_text(original.replace("next_page_after", "next_after"))
            self.assertEqual(run(False).returncode, 0)  # The old CI check missed it.
            refused = run(True)
            self.assertEqual(refused.returncode, 1, refused.stdout + refused.stderr)
            self.assertIn("TaskList tag 3 was renamed from next_page_after to next_after",
                          refused.stderr)

    def test_canary_recovery_survives_fold_and_fresh_clone(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, fresh = Path(tmp) / "repo", Path(tmp) / "fresh"
            repo.mkdir()

            def git(root, *args, check=True):
                return subprocess.run(
                    ["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@t",
                     "-c", "commit.gpgsign=false", *args], check=check,
                    capture_output=True, text=True)

            def commit(message, *paths):
                git(repo, "add", *paths)
                git(repo, "commit", "--quiet", "-m", message)
                return git(repo, "rev-parse", "HEAD").stdout.strip()

            git(repo, "init", "--quiet", "-b", "main")
            for name in ["scripts/proto-lint.py", "crates/protocol/src/lib.rs",
                         "crates/daemon/src/rpc.rs"]:
                dest = repo / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text((ROOT / name).read_text())
            proto = repo / "proto/farcooler.proto"
            proto.parent.mkdir()
            shipped_proto = "message TaskList {}\n"
            original = "message TaskList { optional bytes next_page_after = 3; }\n"
            renamed = original.replace("next_page_after", "next_after")
            proto.write_text(shipped_proto)
            shipped = commit("last shipped wire", "scripts", "crates", "proto")
            baseline = repo / "proto/baseline/canary.proto"
            baseline.parent.mkdir()

            def snapshot(anchor, wire=original):
                return f"// Shipped by Canary at {anchor}.\n" + wire

            baseline.write_text(snapshot(shipped, shipped_proto))
            proto.write_text(original)
            commit("unshipped paging cursor", "proto")
            proto.write_text(renamed)
            main_tip = commit("unshipped rename", "proto")
            git(repo, "checkout", "--quiet", "-b", "candidate")
            proto.write_text(original)
            # Verify restoration against the original addition before recovering
            # history. Merely keeping the renamed schema is not a repair.
            wire = load("proto-lint")
            self.assertEqual(wire.compare(wire.parse(original), wire.parse(proto.read_text())), [])
            self.assertTrue(wire.compare(wire.parse(original), wire.parse(renamed)))
            repair = commit("restore original field name", "proto/farcooler.proto")
            # With the original history window, only the unshipped renamed
            # version objects to restoration; the original addition accepts it.
            historical, _ = wire.since_baseline_problems(repo, baseline.read_text(), original)
            self.assertTrue(historical)
            self.assertTrue(all("renamed from next_after to next_page_after" in p for p in historical), historical)
            # The snapshot enforces the original name. Only the history anchor
            # skips the unshipped rename, using an existing main commit whose ID
            # survives fold's -x picks.
            baseline.write_text(snapshot(main_tip))
            recovery = commit("recover baseline", "proto/baseline/canary.proto")
            git(repo, "checkout", "--quiet", "main")
            git(repo, "cherry-pick", "-x", repair, recovery)
            self.assertNotEqual(git(repo, "rev-parse", "HEAD").stdout.strip(), recovery)
            # Clone only main over file://: neither alternates nor the candidate
            # ref may hide a dependency on its otherwise unreachable objects.
            git(repo, "clone", "--quiet", "--single-branch", "--branch", "main",
                repo.as_uri(), str(fresh))
            for candidate in (repair, recovery):
                self.assertNotEqual(git(fresh, "cat-file", "-e", candidate, check=False).returncode, 0)

            def lint():
                return subprocess.run(
                    [sys.executable, str(fresh / "scripts/proto-lint.py"),
                     "--channel", "canary", "--since-baseline"],
                    cwd=fresh, capture_output=True, text=True)

            out = lint()
            self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
            fresh_baseline = fresh / "proto/baseline/canary.proto"
            fresh_baseline.write_text(snapshot(repair))
            refused = lint()  # Reproduce the returned build's candidate-only anchor.
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("which is not in this history", refused.stderr)
            fresh_baseline.write_text(snapshot(main_tip))
            (fresh / "proto/farcooler.proto").write_text(
                original.replace("next_page_after", "next_cursor"))
            refused = lint()
            self.assertEqual(refused.returncode, 1, refused.stdout + refused.stderr)
            self.assertIn("TaskList tag 3 was renamed from next_page_after to next_cursor",
                          refused.stderr)

    def test_ci_families_are_the_minimum_for_every_path_rule(self):
        # Independent mapping: dropping any family-to-job edge must go red.
        jobs = {"rust": {"rust"}, "web": {"web"}, "relay": {"relay"}}
        paths = ["services/relay/a.ts", "services/relay/test/fixtures/a.json",
                 "services/common/a.ts", "services/web/a.ts", "services/site/a.ts",
                 "crates/cli/src/main.rs", "crates/web/src/lib.rs",
                 ".config/nextest.toml", "test/live_agents.rs", "scripts/tmux-leak-check.py",
                 ".github/actions/example/action.yml", "unknown"]
        for path in paths:
            with self.subTest(path=path):
                flags = changes.families([path])
                required = set().union(*(v for k, v in jobs.items() if flags[k]))
                self.assertLessEqual(required, selected([path]))

    def test_gate_covers_ci_job_conditions_including_unconditional_jobs(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        self.assertIn("      non_docs: ${{ steps.changes.outputs.non_docs }}", workflow.splitlines())
        for path in ["services/relay/a.ts", "crates/cli/src/a.rs", "services/site/a.ts",
                     "services/common/a.ts", "services/relay/a.ts", "scripts/unreviewed.py",
                     "Cargo.lock", "docs/spike.md",
                     "reports/result.txt", ".claude/agent/reports/result.md"]:
            flags = changes.families([path])
            required = set()
            for job in lane.JOBS:
                if job == "doc-comments":  # Separate, unconditional workflow.
                    required.add(job)
                    continue
                block = lane.job_block(workflow, job)
                condition = next((line.strip()[4:] for line in block
                                  if line.startswith("    if:")), None)
                # Skipped only for main's push of a commit CI already passed on its landing
                # branch (ov-1269), which a local gate never is: these always run here.
                if condition is None or condition == "${{ !cancelled() && needs.changes.outputs.proven != 'true' }}":
                    required.add(job)
                    continue
                match = re.fullmatch(
                    r"\$\{\{ !cancelled\(\) && needs.changes.outputs.([a-z_]+) != 'false' \}\}",
                    condition)
                self.assertIsNotNone(match, f"unrecognized CI condition for {job}: {condition}")
                needs = next((l.strip()[len("needs:"):].strip() for l in block
                              if l.startswith("    needs:")), "")
                self.assertIn("changes", [d.strip() for d in needs.strip("[]").split(",")],
                              f"{job}: must need changes")
                if flags[match[1]]:
                    required.add(job)
            with self.subTest(path=path):
                self.assertLessEqual(required, selected([path]))

    def test_reviewed_script_users_override_the_ci_non_docs_floor(self):
        # ov-1326: the wire self-test consumes the generator; site does not.
        self.assertEqual(selected(["scripts/site-proof.py"]), {"wire", "doc-comments"})

    def test_cross_cutting_paths_select_every_suite(self):
        for path in ["Cargo.lock", "Cargo.toml", "crates/protocol/src/lib.rs",
                     "proto/farcooler.proto", ".github/workflows/ci.yml",
                     ".github/workflows/canary.yml", "scripts/unknown.py"]:
            with self.subTest(path=path):
                self.assertEqual(selected([path]), set(lane.JOBS))

    def test_mixed_group_unions_families(self):
        self.assertEqual(selected(["services/relay/a.ts", "crates/cli/src/a.rs", "docs/spike.md"]),
                         {"wire", "doc-comments", "site", "relay", "rust"})
        for path in ["docs/spike.md", "docs/second.md", ".claude/agent/reports/ov-1189/result.md", "reports/ov-1189/run.txt"]:
            self.assertEqual(selected([path]), {"wire", "doc-comments"})

    def test_crate_selector_is_used_and_never_filters_ci_rust_steps(self):
        shadow = load("rust-select")
        result = subprocess.CompletedProcess([], 0, stdout="{}")
        with patch.object(lane, "load_module", return_value=shadow), \
                patch.object(lane.subprocess, "run", return_value=result) as metadata, \
                patch.object(shadow, "select", return_value=(["farcooler-cli", "farcooler-daemon"], ["closure"], False)) as choose:
            impact = lane.rust_impact(ROOT, [("M", "crates/cli/src/main.rs")])
        self.assertIn("farcooler-daemon", impact)
        choose.assert_called_once_with(ROOT, {}, [("M", "crates/cli/src/main.rs")])
        self.assertIn("--offline", metadata.call_args.args[0])
        self.assertIn("--all-features", metadata.call_args.args[0])
        with patch.object(lane.subprocess, "run", side_effect=OSError("missing cargo")):
            self.assertIn("full workspace", lane.rust_impact(ROOT, [("M", "crates/cli/src/main.rs")]))

    def test_main_clippy_check_rejects_a_changed_crate_before_review(self):
        bundle = json.loads((ROOT / "reports/ov-1460/workflow-main.json").read_text())
        stages = bundle["definition"]["stages"]
        review = next(i for i, stage in enumerate(stages) if "Review" in stage["kind"])
        stage = stages[review - 1]
        self.assertEqual(stage["id"], "clippy")
        self.assertEqual(stage["kind"], "Check")
        self.assertEqual(stage["routes"]["rejected"], {"Step": "build"})
        command = bundle["adapter"]["config"]["checks"][int(stage["operation"]["arguments"][1])]

        with tempfile.TemporaryDirectory(dir=os.environ.get("FARCOOLER_SCRATCH")) as tmp:
            repo = Path(tmp).resolve()

            def write(name, content):
                path = repo / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content)

            def git(*args):
                return subprocess.check_output(
                    ["git", "-c", "commit.gpgsign=false", "-c", "user.name=Fixture",
                     "-c", "user.email=fixture@example.invalid", *args], cwd=repo, text=True).strip()

            def commit(message, *paths):
                git("add", "--", *paths)
                git("commit", "-qm", message)

            good = "pub fn select(x: Option<u8>) -> Option<u8> { x.filter(|&v| v > 0) }\n"
            bad = "pub fn select(x: Option<u8>) -> Option<u8> { x.and_then(|v| if v > 0 { Some(v) } else { None }) }\n"
            source = "crates/daemon/src/lib.rs"
            git("init", "-q")
            for name in ("lane-gate.py", "landing_policy.py", "heavy_lock.py", "machine_budget.py", "machine_limits.py", "process_guard.py"):
                (repo / "scripts").mkdir(exist_ok=True)
                shutil.copyfile(ROOT / "scripts" / name, repo / "scripts" / name)
            write(".github/workflows/ci.yml", (ROOT / ".github/workflows/ci.yml").read_text())
            write("rust-toolchain", (ROOT / "rust-toolchain").read_text())
            write("Cargo.toml", '[workspace]\nresolver = "2"\nmembers = ["crates/*"]\n')
            for crate in ("daemon", "untouched"):
                write(f"crates/{crate}/Cargo.toml",
                      f'[package]\nname = "farcooler-{crate}"\nversion = "0.1.0"\nedition = "2021"\n')
            write(source, good)
            write("crates/untouched/src/lib.rs", bad)
            commit("base", ".github", "Cargo.toml", "crates", "rust-toolchain")
            base = git("rev-parse", "HEAD")
            env = {**os.environ, **command["environment"], "PATH": os.environ["PATH"],
                   "HOME": os.environ["HOME"], "FARCOOLER_BASE": base,
                   "FARCOOLER_OPERATION_BINDING": "fixture", "CARGO_NET_OFFLINE": "true",
                   "GIT_OPTIONAL_LOCKS": "0", "CI": "1", "CARGO_TARGET_DIR": str(repo / "build")}
            write(".gitignore", "/build/\n/Cargo.lock\n")

            def check():
                return subprocess.run(command["argv"], cwd=repo, env=env,
                                      capture_output=True, text=True)

            write("docs.md", "A non-Rust candidate\n")
            commit("docs", "docs.md")
            skipped = check()
            self.assertEqual(skipped.returncode, 0, skipped.stdout + skipped.stderr)
            self.assertIn("no Rust files changed", skipped.stdout)
            self.assertFalse((repo / "build").exists())

            write(source, bad)
            commit("introduce Clippy lint", source)
            rejected = check()
            self.assertNotEqual(rejected.returncode, 0, rejected.stdout + rejected.stderr)
            self.assertIn("clippy::manual_filter", rejected.stderr)
            self.assertIn("crates/daemon/src/lib.rs", rejected.stderr)

            write(source, good + "// Repair the candidate.\n")
            commit("repair Clippy lint", source)
            repaired = check()
            self.assertEqual(repaired.returncode, 0, repaired.stdout + repaired.stderr)
            self.assertIn(f"lane-gate: rustc {(ROOT / 'rust-toolchain').read_text().strip()} ", repaired.stdout)
            self.assertIn("cargo clippy -p farcooler-daemon --all-targets -- -D warnings", repaired.stdout)
            self.assertNotIn("farcooler-untouched", repaired.stdout + repaired.stderr)

    def test_real_wrapper_uses_pinned_combined_diff_and_never_builds_reports(self):
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as stub_dir:
            repo = Path(tmp)
            def git(*args):
                return subprocess.check_output(["git", "-C", tmp, "-c", "commit.gpgsign=false",
                                                "-c", "user.name=t", "-c", "user.email=t@t", *args], text=True).strip()
            def write(name, text):
                p = repo / name
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(text)
            git("init", "-q")
            for name in ["landing-gate", "lane-gate.py", "ci-changes.py", "heavy_lock.py", "machine_budget.py", "machine_limits.py", "process_guard.py", "landing_policy.py", "gate_evidence.py", "gate_disk.py", "gate_self_tests.py", "landing_reach.py"]:
                target = repo / "scripts" / name
                target.parent.mkdir(exist_ok=True)
                shutil.copyfile(ROOT / "scripts" / name, target)
            # Any accidental heavy invocation or build fails this real gate.
            for name in ["heavy"]:
                write("scripts/" + name, "#!/bin/sh\necho unexpected-build >&2\nexit 91\n")
                (repo / "scripts" / name).chmod(0o755)
            write("scripts/doc-comment-check.py", "#!/bin/sh\nexit 0\n")
            (repo / "scripts/doc-comment-check.py").chmod(0o755)
            write(".github/workflows/ci.yml", "jobs:\n" + "".join(
                f"  {job}:\n    steps:\n      - run: {'true' if job == 'wire' else 'exit 92'}\n"
                for job in lane.JOBS if job != "doc-comments") + "".join(
                f"  {j}:\n    steps:\n      - run: exit 92\n"
                for j in lane.WEB_CI_JOBS if j != "web-bundles"
            # The browser walks' module and canary build, which a planted web file plans in.
            ) + "  web-bundles:\n    steps:\n      - run: ./test-module.sh; exit 92\n      - run: ./build.sh --channel canary --build; exit 92\n" + "  rust-build:\n    steps:\n      - name: Build the runtime binaries and test archive\n        run: ./scripts/rust-archive.sh x.tar.zst\n"
                '      - run: python3 scripts/rust-shards.py --archive x.tar.zst --out target/shard-inventories --extract-to "$RUNNER_TEMP/proof"\n'
                '      - run: python3 scripts/ci-test-bundle.py pack --from "$RUNNER_TEMP/proof" --out bundle\n'
                "  rust-tests:\n    steps:\n      - run: python3 scripts/ci-test-bundle.py fetch --name rust-tests --into .\n"
                "      - name: Full Rust workspace shard\n        run: ./scripts/test-leak-check.py -- ./scripts/tmux-leak-check.py -- cargo nextest run --profile ci --no-fail-fast --binaries-metadata " + lane.SHARD_REUSE + " --partition hash:${{ matrix.shard }}/4\n")
            git("add", ".")
            git("commit", "-qm", "base")
            base = git("rev-parse", "HEAD")
            write("docs/spike.md", "findings\n")
            write("docs/second.md", "second finding\n")
            git("add", ".")
            git("commit", "-qm", "first ticket")
            write(".claude/agent/reports/ov-1189/result.md", "report\n")
            git("add", "-f", ".claude/agent/reports/ov-1189/result.md")
            git("commit", "-qm", "second ticket")
            # origin/main already moved: selecting against it would miss both tickets.
            git("update-ref", "refs/remotes/origin/main", "HEAD")
            # The wrapper launches fresh Python processes, so the in-process
            # mock above does not apply to them.
            stub = Path(stub_dir)
            (stub / "sitecustomize.py").write_text(
                "import shutil\n"
                "shutil.disk_usage = lambda path: shutil._ntuple_diskusage(100 * 1024**3, 0, 100 * 1024**3)\n"
                f"import sys; sys.dont_write_bytecode = True; sys.path.append({str(repo / 'scripts')!r})\n"
                "import gate_disk; gate_disk.quota_left = lambda path: None; sys.path.pop()\n"
            )
            logs = repo / ".git" / "managed-gate-logs"
            logs.mkdir()
            env = {**os.environ, "FARCOOLER_BASE": base, "PYTHONPATH": str(stub),
                   "FARCOOLER_LANE_GATE_LOG_DIR": str(logs)}
            out = subprocess.run(["bash", str(repo / "scripts/landing-gate"), "--worktree", tmp,
                                  "--keep-target", "--no-load-wait"], env=env,
                                 capture_output=True, text=True)
            if out.returncode:
                out.stdout += subprocess.run([sys.executable, str(repo / "scripts/lane-gate.py"), "--worktree", tmp, "--dry-run"], env=env, capture_output=True, text=True).stdout
            self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
            self.assertIn("3 changed file(s) against " + base, out.stdout)
            self.assertIn("jobs: wire, doc-comments", out.stdout)
            self.assertIn("no builds selected", out.stdout)
            self.assertIn("landing-gate: PASS", out.stdout)
            self.assertIn(f"logs in {logs}", out.stdout)
            self.assertTrue(any(logs.iterdir()), "the engine-selected directory holds the gate output")
            scratch = repo / ".git" / "agent-scratch"
            scratch.mkdir()
            agent_env = {**env, "FARCOOLER_SCRATCH": str(scratch)}
            del agent_env["FARCOOLER_LANE_GATE_LOG_DIR"]
            agent = subprocess.run(["bash", str(repo / "scripts/landing-gate"), "--worktree", tmp,
                                    "--keep-target", "--no-load-wait"], env=agent_env,
                                   capture_output=True, text=True)
            self.assertEqual(agent.returncode, 0, agent.stdout + agent.stderr)
            agent_logs, = scratch.iterdir()
            self.assertIn(f"logs in {agent_logs}", agent.stdout)
            self.assertTrue(any(agent_logs.iterdir()), "the agent's gate output lives in its scratch directory")
            workflow = repo / ".github/workflows/ci.yml"
            original = workflow.read_text()
            workflow.write_text(original.replace("- run: true", "- run: exit 42", 1))
            red = subprocess.run(["bash", str(repo / "scripts/landing-gate"), "--worktree", tmp,
                                  "--only", "wire", "--keep-target", "--no-load-wait"], env=env,
                                 capture_output=True, text=True)
            self.assertEqual(red.returncode, 1, red.stdout + red.stderr)
            self.assertIn("landing-gate: FAIL (exit 1)", red.stdout)
            self.assertIn("exit 42", red.stdout)
            workflow.write_text(original)
            engine = {**env, "FARCOOLER_OPERATION_BINDING": "fixture-engine"}
            for bad_env, flags, message in (
                ({k: v for k, v in engine.items() if k != "FARCOOLER_BASE"}, [], "engine requires FARCOOLER_BASE"),
                (engine, ["--base", "HEAD"], "differs from engine FARCOOLER_BASE"),
            ):
                refused = subprocess.run(["bash", str(repo / "scripts/landing-gate"), "--worktree", tmp,
                                          "--dry-run", *flags], env=bad_env, capture_output=True, text=True)
                self.assertNotEqual(refused.returncode, 0)
                self.assertIn(message, refused.stderr)
            # A divergent sibling has a merge base, but must never silently widen the diff to it.
            git("checkout", "-qb", "sibling", base)
            write("docs/sibling.md", "sibling\n")
            git("add", "docs/sibling.md")
            git("commit", "-qm", "sibling")
            sibling = git("rev-parse", "HEAD")
            git("checkout", "-q", "-")
            refused = subprocess.run(["bash", str(repo / "scripts/landing-gate"), "--worktree", tmp, "--dry-run"],
                                      env={**engine, "FARCOOLER_BASE": sibling}, capture_output=True, text=True)
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("not an ancestor of candidate HEAD", refused.stderr)
            write("services/relay/a.ts", "code\n")
            git("add", ".")
            git("commit", "-qm", "third ticket")
            write("services/site/a.ts", "code\n")  # dirty fourth ticket also counts
            self.assertEqual(set(lane.changed_files(repo, base)), {
                "docs/spike.md", "docs/second.md", ".claude/agent/reports/ov-1189/result.md",
                "services/relay/a.ts", "services/site/a.ts"})
            # --base still overrides the engine default, including in dry runs.
            dry = subprocess.run(["bash", str(repo / "scripts/landing-gate"), "--worktree", tmp,
                                  "--base", "HEAD", "--dry-run"], env=env,
                                 capture_output=True, text=True)
            self.assertEqual(dry.returncode, 0, dry.stderr)
            self.assertIn("1 changed file(s) against HEAD; jobs: wire, doc-comments, site\n", dry.stdout)
            git("add", ".")
            git("commit", "-qm", "fourth ticket")
            git("mv", "services/relay/a.ts", "docs/moved.ts")
            self.assertIn(("D", "services/relay/a.ts"), lane.changed_inputs(repo, "HEAD"))
            self.assertIn("relay", selected(lane.changed_files(repo, "HEAD")))
            with self.assertRaises(SystemExit):
                lane.changed_files(repo, "missing-base")

            # Use the command wired into Main, and a real lint violation on a
            # committed candidate that would also select platform builds.
            bundle = json.loads((ROOT / ".claude/agent/reports/ov-1071/workflow-main.json").read_text())
            stages = bundle["definition"]["stages"]
            quick = next((s for s in stages if s["id"] == "quick-checks"), None)
            self.assertIsNotNone(quick, "Main needs a quick-check stage before review")
            self.assertLess(stages.index(quick), next(i for i, s in enumerate(stages) if isinstance(s["kind"], dict)))
            self.assertEqual(stages[stages.index(quick) - 1]["id"], "build")
            self.assertEqual(quick["routes"]["rejected"], {"Step": "build"})
            command = bundle["adapter"]["config"]["checks"][int(quick["operation"]["arguments"][1])]
            for name in ("shared-core-lint.py", "shared-core-baseline.json"):
                shutil.copy(ROOT / "scripts" / name, repo / "scripts" / name)
            for name in ("crates/core/src/usage_words.rs", "crates/core/src/phrase.rs"):
                write(name, "")
            write("crates/client/src/testdata/workflow-labels.json", "{}\n")
            ci = repo / ".github/workflows/ci.yml"
            ci.write_text(ci.read_text().replace("- run: true", "- run: ./scripts/shared-core-lint.py", 1))
            git("add", ".")
            git("commit", "-qm", "install lint in fixture")
            base = git("rev-parse", "HEAD")
            candidate_env = {**engine, **command["environment"], "FARCOOLER_BASE": base}
            path = "services/web/src/client/planted.ts"
            write(path, 'const title = "Something went wrong here"\n')
            git("add", "--", path)
            git("commit", "-qm", "build introduces a shared-core violation")
            check = subprocess.run(command["argv"], cwd=repo, env=candidate_env, capture_output=True, text=True)
            landing = subprocess.run(["bash", "scripts/landing-gate"], cwd=repo, env=candidate_env,
                                     capture_output=True, text=True)
            for result in (check, landing):
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn("ratchet: " + path, result.stdout)
                self.assertNotIn("unexpected-build", result.stdout + result.stderr)
                self.assertNotIn("local landing Rust selection", result.stdout)

            write(path, 'const title = "Ready"\n')
            git("add", "--", path)
            git("commit", "-qm", "builder repairs the violation")
            check = subprocess.run(command["argv"], cwd=repo, env=candidate_env, capture_output=True, text=True)
            self.assertEqual(check.returncode, 0, check.stdout + check.stderr)
            self.assertIn("quick checks passed", check.stdout)


if __name__ == "__main__":
    unittest.main()
