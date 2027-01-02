#!/usr/bin/env python3
"""ov-1185: exercise local scheduling and real Cargo failure propagation offline."""
import argparse
import concurrent.futures
import contextlib
import copy
from concurrent.futures import ThreadPoolExecutor
import hashlib
import errno
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import gate_self_tests
import landing_area as policy_area
import landing_policy as policy
import landing_reach as reach
import machine_budget

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("lane_gate", ROOT / "scripts/lane-gate.py")
lane = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lane)


def print_nothing(_line):
    pass


class LandingTests(unittest.TestCase):
    def script_reach(self, paths, extra_commands=None):
        changes = lane.load_module("script_ci_changes", ROOT / "scripts/ci-changes.py")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1324-plan"), "HEAD")
        commands = {j: "\n".join(s.run for s in lane.steps_for(j, workflows, ctx) if not s.skip)
                    for j in lane.JOBS}
        commands.update(extra_commands or {})
        return set(lane.jobs_for(paths, commands, changes.families))

    def assert_script_map_complete(self, repo):
        # Include untracked additions and dotfiles, but not ignored build output.
        paths = subprocess.check_output(
            ["git", "-C", str(repo), "ls-files", "--cached", "--others",
             "--exclude-standard", "-z", "--", "scripts/", ".github/workflows/"], text=True)
        missing = set(paths.rstrip("\0").split("\0")) - policy.SCRIPT_USERS.keys()
        self.assertFalse(missing, f"unreviewed scripts (runtime defaults to full): {sorted(missing)}")

    def test_every_script_and_workflow_has_reviewed_users_or_explicit_full(self):
        self.assert_script_map_complete(ROOT)
        for path, users in policy.SCRIPT_USERS.items():
            with self.subTest(path=path):
                self.assertTrue(users is None or (isinstance(users, set) and users and users <= set(lane.JOBS)))

    def test_new_script_or_workflow_fails_coverage_and_defaults_full(self):
        for path in ("scripts/new-unknown.py", ".github/workflows/new-unknown.yml"):
            with self.subTest(path=path), tempfile.TemporaryDirectory() as tmp:
                repo = Path(tmp)
                subprocess.run(["git", "init", "-q", str(repo)], check=True)
                target = repo / path
                target.parent.mkdir(parents=True)
                target.write_text("# new input\n")
                with self.assertRaisesRegex(AssertionError, "unreviewed scripts"):
                    self.assert_script_map_complete(repo)
                self.assertEqual(self.script_reach([path]), set(lane.JOBS))

    def test_wire_self_tests_follow_what_they_read(self):
        """ov-1721: a self-test runs when its inputs change, and all of them when unsure."""
        every = set(policy.SELF_TESTS)
        lane_tests = {c for c in every if policy.SELF_TESTS[c] is policy.SELF_TESTS[
            "HEAVY_LOCK_HELD=1 ./scripts/lane-gate.py --self-test"]}
        self.assertEqual(len(lane_tests), 3)
        run = lambda *paths: policy.self_tests_for([("M", p) for p in paths])
        for quiet in ("docs/a.md", "README.md", "reports/ov-1/a.txt", ".claude/agent/reports/a.md",
                      "services/relay/src/a.ts", "scripts/copy-lint.py", "scripts/fixtures/ci-flake-tally/manifest.tsv"):
            self.assertEqual(run(quiet), set(), quiet)
        # Every list that names a gate script gets it, whichever script it is.
        for path in {name for reads in policy.SELF_TESTS.values() for name in reads if not name.endswith("/")}:
            self.assertEqual(run(path), {c for c, reads in policy.SELF_TESTS.items() if policy._listed(path, reads)}, path)
        self.assertLessEqual(lane_tests | {"python3 scripts/landing-gate-test.py", "python3 scripts/gate-evidence-test.py"}, run("scripts/lane-gate.py"))
        self.assertEqual(run("scripts/gh-download.sh"), {"./scripts/gh-download-test.sh"})
        self.assertEqual(run("crates/cli/src/main.rs"), {"python3 scripts/rust-select-test.py"})
        for unmapped in ("scripts/new-unknown.py", "scripts/version.sh", ".config/nextest.toml", "rust-toolchain",
                         "Cargo.lock", "crates/cli/Cargo.toml", ".nvmrc", "unknown"):
            self.assertEqual(run("docs/a.md", unmapped), every | run(unmapped), unmapped)
            self.assertGreaterEqual(run(unmapped), every - {"python3 scripts/rust-select-test.py"}, unmapped)
        self.assertEqual(run("scripts/new-unknown.py"), every)
        self.assertEqual(policy.self_tests_for([("D", "scripts/copy-lint.py")]), every)
        # An addition can lack its SCRIPT_USERS entry, which only the lane tests check.
        for added in ("scripts/fixtures/ci-flake-tally/new.log", "scripts/site-proof-fixtures/new.txt",
                      "scripts/copy-lint.py", "scripts/gh-download.sh", ".github/workflows/new.yml"):
            self.assertEqual(policy.self_tests_for([("M", "docs/a.md"), ("A", added)]), every, added)
        self.assertEqual(policy.self_tests_for([("A", "docs/a.md"), ("A", "services/relay/src/new.ts")]), set())
        self.assertEqual(policy.self_tests_for([]), every)
        self.assertEqual(policy.skipped_self_tests([("M", "scripts/new-unknown.py")]), "")

    def test_ci_and_local_gate_skip_the_same_self_tests(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        block = "\n".join(lane.job_block(workflow, "wire"))
        for command in policy.SELF_TESTS:
            name = policy.self_test_id(command)
            skip = f"!contains(needs.changes.outputs.skip_self_tests, ' {name} ') }}}}"
            # A step of its own, or one started beside the rest (scripts/ci-beside.sh, ov-1966) whose result
            # comes in a later step under the same `if`.
            started = re.search(rf"ci-beside\.sh start ([\w-]+) <<'STEP'\n {{10}}{re.escape(command)}\n {{10}}STEP\n"
                                rf" {{8}}if: \$\{{\{{ {re.escape(skip)}", block)
            if started:
                self.assertIn(f"        if: ${{{{ !cancelled() && {skip}\n"
                              f"        run: ./scripts/ci-beside.sh wait {started[1]}\n", block + "\n")
            else:
                self.assertIn(f"      - run: {command}\n        if: ${{{{ {skip}", block)
        self.assertEqual(block.count("skip_self_tests"), len(policy.SELF_TESTS) + block.count("ci-beside.sh wait"))
        self.assertIn("      skip_self_tests: ${{ steps.changes.outputs.skip_self_tests }}", workflow)
        names = [policy.self_test_id(c) for c in policy.SELF_TESTS]
        self.assertEqual(len(set(names)), len(names))
        for reads in (*policy.SELF_TESTS.values(), policy.NO_SELF_TEST_READS):
            for name in reads:
                self.assertTrue((ROOT / name).exists(), f"{name} is listed and gone")
        for command, reads in policy.SELF_TESTS.items():
            self.assertTrue(policy._listed(f"scripts/{policy.self_test_id(command)}", reads), command)
        # The local plan marks exactly those, and nothing else.
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1721-plan"), "HEAD")
        steps = lane.steps_for("wire", {"ci": workflow}, ctx)
        before = {s.run for s in steps if s.skip}
        policy.select_self_tests(steps, [("M", "docs/a.md")])
        self.assertEqual({s.run.strip() for s in steps if s.skip and s.run not in before}, set(policy.SELF_TESTS))

    def test_reviewed_script_selections(self):
        always = {"wire", "doc-comments"}
        expected = {
            "scripts/copy-lint.py": always,
            "scripts/proto-lint.py": always,
            "scripts/shared-core-baseline.json": always,
            "scripts/ci-macos-capacity.py": always,
            ".github/workflows/macos-rust-soak-round.yml": always,
            ".github/workflows/macos-rust-soak.yml": always,
            "scripts/macos-rust-soak-test.py": always,
            "scripts/macos-rust-soak.py": always,
            "scripts/ci-flake-tally.py": always,
            "scripts/fixtures/ci-flake-tally/manifest.tsv": always,
            "scripts/landing-timing.py": always,
            "scripts/doc-comment-check.py": always,
            "scripts/web-client-tree-check.py": always | {"web"},
            "scripts/gh-download-test.sh": always,
            "scripts/quarantine-test.py": always | {"rust"},
            "scripts/lane-gate.py": set(lane.JOBS),
            "scripts/landing_policy.py": set(lane.JOBS),
        }
        for path, jobs in expected.items():
            with self.subTest(path=path):
                self.assertEqual(self.script_reach([path]), jobs)
        # doc-comments is an unconditional floor; the lint itself feeds only wire.
        self.assertEqual(policy.script_users("scripts/copy-lint.py", {}), {"wire"})

    def test_retry_diff_runs_only_script_checks(self):
        paths = [".github/workflows/ci-runner-retry.yml", ".github/workflows/ci-runner-retry-recover.yml",
                 ".github/workflows/native-supersede.yml",
                 "scripts/ci-runner-retry.py", "scripts/ci-runner-retry-test.py"]
        for diff in ([p] for p in paths):
            with self.subTest(diff=diff):
                self.assertEqual(self.script_reach(diff), {"wire", "doc-comments"})
        chosen = self.script_reach(paths)
        self.assertEqual(chosen, {"wire", "doc-comments"})
        with patch.object(policy, "rust_selection", side_effect=AssertionError("Rust must not run")):
            proposal = lane.rust_proposal(ROOT, argparse.Namespace(full_rust=False), chosen, policy)
        self.assertEqual(proposal["reasons"], ["Rust not reached"])

    def test_reviewed_scripts_keep_new_direct_consumers(self):
        self.assertIn("rust", self.script_reach(["scripts/ci-runner-retry.py"],
                                               {"rust": "python3 scripts/ci-runner-retry.py"}))

    def test_workflow_changes_keep_lightweight_validation(self):
        plans = {"wire": []}
        policy.workflow_checks(plans, ["scripts/ci-runner-retry.py"], lane.Step)
        self.assertEqual(plans["wire"], [])
        policy.workflow_checks(plans, [".github/workflows/ci-runner-retry.yml"], lane.Step)
        self.assertEqual([s.run.strip() for s in plans["wire"]],
                         ["./scripts/actionlint.sh"])

    def test_an_edit_to_the_app_workflows_runs_the_test_of_their_jobs(self):
        """ov-2166: ov-2163's own files, landed as 496fb7e96, turned main red on a test no landing check ran."""
        landed = [".github/workflows/ci-runner-retry-recover.yml", ".github/workflows/ci-runner-retry.yml",
                  ".github/workflows/testflight.yml", "docs/ci-reruns.md", "reports/ov-2163/README.md",
                  "scripts/ci-runner-retry-test.py", "scripts/ci-runner-retry.py",
                  "services/native/scripts/testflight-sign.sh", "services/native/test/testflight.test.mjs"]
        def runs(files):
            plans = {"wire": []}
            policy.workflow_checks(plans, files, lane.Step, True)
            for review in (False, True):  # before a review too, with nothing to install or build
                quick, _ = policy.split_quick(plans, ["wire"], "HEAD", lane.Step, typeshare_ready=True, review=review)
                self.assertEqual([s.run for s in quick["wire"] if policy.WORKFLOW_TEST in s.run],
                                 [s.run for s in plans["wire"] if policy.WORKFLOW_TEST in s.run])
            return policy.WORKFLOW_TEST in [s.run.strip() for s in plans["wire"]]
        self.assertTrue(runs(landed))
        self.assertIn("wire", self.script_reach(landed))
        self.assertFalse(runs([path for path in landed if not path.endswith("/testflight.yml")]))
        for path in policy.WORKFLOW_TEST_READS:
            self.assertTrue((ROOT / path).exists(), path)
            self.assertTrue(runs([path]), path)

    def test_a_color_written_by_hand_in_the_app_fails_the_landing_check(self):
        """ov-2303: ov-2302's `#000` in SampleData.tsx landed, as no landing check ran token-lint for it."""
        def steps(path):
            plans = {"wire": []}
            policy.workflow_checks(plans, [path], lane.Step, True)
            quick, _ = policy.split_quick(plans, ["wire"], "HEAD", lane.Step, typeshare_ready=True, review=False)
            return [s for s in quick["wire"] if s.run == policy.TOKEN_LINT]  # quick: nothing to install or build
        for path in ("services/native/src/screens/SampleData.tsx", "services/web/src/client/tokens.css",
                     "services/web/src/client/glacier/glacier.css"):
            [step] = steps(path)
            self.assertEqual((step.cwd, step.skip), ("services/web", None), path)
            self.assertIn("wire", self.script_reach([path]), path)
        for path in ("services/native/README.md", "services/web/src/index.ts", "crates/daemon/src/git.rs"):
            self.assertEqual(steps(path), [], path)
        # The step run for real, on a copy of what it reads with no node_modules, then with such a color in it.
        with tempfile.TemporaryDirectory() as tmp:
            tree = Path(tmp)
            for folder in ("services/web/src", "services/web/scripts", "services/native/src"):
                shutil.copytree(ROOT / folder, tree / folder)
            def run():
                # The wire job's node is whatever is on PATH, which may be built without TypeScript.
                env = {**os.environ, "NODE_OPTIONS": "--no-experimental-strip-types"}
                return subprocess.run(["bash", "-euo", "pipefail", "-c", policy.TOKEN_LINT], cwd=tree / "services/web",
                                      capture_output=True, text=True, env=env)
            said = run()
            self.assertEqual(said.returncode, 0, said.stderr)
            (tree / "services/native/src/screens/Hand.tsx").write_text("const c = '#000'\n")
            said = run()
            self.assertNotEqual(said.returncode, 0)
            self.assertIn("Hand.tsx:1: writes the color #000", said.stderr)

    def test_a_change_to_the_app_runs_its_tests(self):
        """ov-2169: ov-2092's own files, landed as 4ffb7f5b2, turned main red on a test no landing check ran."""
        landed = ["reports/ov-2092/README.md", "services/glacier-core/src/select/layout.ts", "services/native/scripts/shell-shots.mjs",
                  "services/native/src/screens/board-kit.tsx", "services/native/src/screens/needs-kit.tsx", "services/native/src/screens/segments.ios.tsx",
                  "services/native/src/shared/Board.tsx", "services/native/src/shared/Needs.tsx", "services/native/src/shared/group.ts",
                  "services/native/test/board-list.test.mjs", "services/web/src/client/glacier/glacier.css"]
        def steps(files):
            plans = {"wire": []}
            policy.workflow_checks(plans, files, lane.Step, True)
            quick, later = policy.split_quick(plans, ["wire"], "HEAD", lane.Step, typeshare_ready=True, review=False)
            self.assertNotIn(policy.NATIVE_TEST, [s.run for s in quick["wire"]], "it bundles the app, so it is no quick check")
            return [s for s in later["wire"] if s.run == policy.NATIVE_TEST]
        [step] = steps(landed)
        self.assertEqual((step.run, step.cwd, step.skip), (policy.NATIVE_TEST, "services/native", None))
        self.assertIn("wire", self.script_reach(landed))
        # The least a new list, screen or tab could touch, one at a time, and what else the tests read.
        for path in ("services/native/src/screens/new-kit.tsx", "services/native/src/shared/New.tsx", "services/native/test/new.test.mjs",
                     "services/glacier-core/src/select/board.ts", "services/web/src/client/pins.ts", *policy.NATIVE_TEST_READS):
            self.assertEqual(len(steps([path])), 1, path)
        for path in policy.NATIVE_TEST_READS:
            self.assertTrue((ROOT / path).exists(), path)
            self.assertIn("wire", self.script_reach([path]), path)  # the job that holds the step
        for path in ("services/native/README.md", "services/web/package.json", "crates/daemon/src/git.rs",
                     "test/fixtures/passkey-proof.json", "reports/ov-2092/README.md"):
            self.assertEqual(steps([path]), [], path)

    @staticmethod
    def app_paths_said(text, folder):
        """The repository's paths outside the app that `text`, a file in `folder`, names with `../`."""
        app = ROOT / "services/native"
        names = []
        for said in re.findall(r"""['"`]((?:\.\./)+[\w.@/-]+)['"`]""", text):
            for base in (app, folder):  # tests join them to the app, imports to their own folder
                path = Path(os.path.normpath(base / said))
                # The repository's own folder is no path read: a test climbs to it to join names onto (ov-2308).
                if path != ROOT and path.is_relative_to(ROOT) and not path.is_relative_to(app) and path.exists():
                    name = path.relative_to(ROOT).as_posix()
                    if name == ".github/workflows":  # the files are named apart from the folder
                        names += [f"{name}/{file}" for file in re.findall(r"""['"]([\w-]+\.yml)['"]""", text)]
                    else:
                        names.append(name + "/" if path.is_dir() else name)
        return names

    def test_the_app_step_is_selected_by_every_path_its_tests_name(self):
        """ov-2211: budget.json and wrangler.toml were read by tests and missing from the list, which a loop over
        the list cannot see. So take the `../` paths from the tests that run, and their helpers, and ask for each."""
        left_out = {f"{name}.test.mjs" for name in policy.NATIVE_ONLY_TESTS}
        named = {}
        for source in (ROOT / "services/native/test").rglob("*.mjs"):
            if source.name not in left_out:
                # The whole path of the test, so the gate sends back the ticket that changed it.
                named.update(dict.fromkeys(self.app_paths_said(source.read_text(), source.parent),
                                           source.relative_to(ROOT).as_posix()))
        # It finds them in both forms; a pattern that matched nothing would pass.
        self.assertLessEqual({"services/web/test/browser/budget.json", "services/web/wrangler.toml",
                              "test/fixtures/notice-seal.json", ".github/workflows/testflight.yml"}, named.keys())
        self.assertEqual({path: source for path, source in named.items() if not policy.native_tests_read(path)}, {})

    def test_the_repositorys_folder_is_not_a_path_the_app_tests_read(self):
        """ov-2308: scan-timeout.test.mjs's `'../../..'` read as `./`, and every landing was refused."""
        folder = ROOT / "services/native/test"
        self.assertEqual(self.app_paths_said("resolve(here, '../../..')", folder), [])
        # A real one that the list has not is still found, and refused.
        said = self.app_paths_said("resolve(here, '../../..'); join(app, '../relay/package.json')", folder)
        self.assertEqual(said, ["services/relay/package.json"])
        self.assertFalse(policy.native_tests_read(said[0]))

    def test_a_change_to_the_apps_tests_checks_the_paths_they_name(self):
        """ov-2308: ov-2307's test broke the check above, and only the next ticket's landing ran it."""
        def steps(path, review=False):
            plans = {"wire": []}
            policy.workflow_checks(plans, [path], lane.Step, True)
            quick, _ = policy.split_quick(plans, ["wire"], "HEAD", lane.Step, typeshare_ready=True, review=review)
            return [s for s in quick["wire"] if s.run == policy.NATIVE_PATHS_CHECK]
        for path in ("services/native/test/scan-timeout.test.mjs", "services/native/test/load.mjs"):
            for review in (False, True):
                [step] = steps(path, review)
                self.assertEqual((step.cwd, step.skip), ("scripts", None), path)
            self.assertIn("wire", self.script_reach([path]), path)
        self.assertEqual(steps("services/native/src/shared/Board.tsx"), [])
        # The command names a test that is here: a renamed one would fail every such landing.
        named = policy.NATIVE_PATHS_CHECK.split()[-1].split(".")
        self.assertTrue(callable(getattr(globals()[named[0]], named[1])))

    def test_a_change_to_the_ui_test_or_its_stand_ins_compiles_them(self):
        """ov-2356: ov-2343 used what the stand-in for XCTest lacked, and only Native compiled it."""
        def steps(path, review=False):
            plans = {"wire": []}
            policy.workflow_checks(plans, [path], lane.Step, True)
            quick, _ = policy.split_quick(plans, ["wire"], "HEAD", lane.Step, typeshare_ready=True, review=review)
            return [s for s in quick["wire"] if s.run == policy.FRAME_TYPES]
        for path in ("services/native/scripts/ios-frame/FrameTests.swift", "services/native/test/frame-check/XCTest.swift",
                     "services/native/modules/fc-device/ios/TypedLook.swift"):
            for review in (False, True):
                [step] = steps(path, review)
                self.assertEqual((step.cwd, step.skip), ("services/native", None), path)
            self.assertTrue((ROOT / path).is_file(), path)
        self.assertEqual(steps("services/native/src/shared/Board.tsx"), [])
        self.assertTrue((ROOT / "services/native" / policy.FRAME_TYPES.split()[1]).is_file())

    def test_the_app_step_runs_every_test_but_the_named_ones(self):
        """ov-2211: the shell loop in NATIVE_TEST, run for real, with `node` and npm's tools only saying their words."""
        for name in policy.NATIVE_ONLY_TESTS:
            self.assertTrue((ROOT / f"services/native/test/{name}.test.mjs").exists(), name)
        here = ROOT / "services/native"
        stubs = "".join(f'{tool}() {{ echo {tool} "$@"; }}\n' for tool in ("npm", "npx", "node"))
        said = subprocess.run(["bash", "-euo", "pipefail", "-c", stubs + policy.NATIVE_TEST], cwd=here,
                              capture_output=True, text=True, check=True).stdout.splitlines()
        self.assertEqual(said[:3], ["npm ci --no-audit --no-fund", "npx tsc --noEmit -p .",
                                    "node ../web/scripts/native-theme.mjs --check"])
        ran = {word for word in said[3].split() if word.endswith(".test.mjs")}
        every = {f"test/{path.name}" for path in (here / "test").glob("*.test.mjs")}
        self.assertEqual(every - ran, {f"test/{name}.test.mjs" for name in policy.NATIVE_ONLY_TESTS})
        self.assertIn("test/tab-frame.test.mjs", ran)
        # It is the command the tests run by everywhere else.
        native = json.loads((here / "package.json").read_text())["scripts"]["test"]
        self.assertIn(native.removesuffix(" test/*.test.mjs").removeprefix("node "), said[3])

    def test_quick_checks_precede_fixture_compilation(self):
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        ctx = lane.make_ctx(ROOT, ROOT, "HEAD")
        plans = {"wire": lane.steps_for("wire", workflows, ctx)}
        fixtures = [step for step in plans["wire"] if step.run.strip() in {
            "python3 scripts/rust-select-test.py", "python3 scripts/landing-gate-test.py",
            "python3 scripts/gate-test-fixture-test.py"}]
        self.assertEqual(len(fixtures), 3)
        for review in (False, True):
            with self.subTest(review=review):
                quick, remaining = policy.split_quick(plans, ["wire"], "HEAD", lane.Step,
                                                      typeshare_ready=True, review=review)
                self.assertEqual(quick["wire"][0].run.strip(), "./scripts/shared-core-lint.py")
                for fixture in fixtures:
                    self.assertNotIn(fixture, quick["wire"])
                    self.assertIn(fixture, remaining["wire"])

    def test_gate_script_consumers_and_unknowns_stay_covered(self):
        for path, required in (("scripts/lane-gate.py", set(lane.JOBS)),
                               ("scripts/macos-rust-tests.py", {"rust"}),
                               ("scripts/new-unknown.py", set(lane.JOBS)),
                               (".github/workflows/new-unknown.yml", set(lane.JOBS))):
            with self.subTest(path=path):
                self.assertTrue(self.script_reach([path]) >= required)
        self.assertEqual(self.script_reach(["scripts/ci-runner-retry.py", "scripts/new-unknown.py"]),
                         set(lane.JOBS))

    def test_engine_entry_point_keeps_optimized_policy_and_normal_admission(self):
        # Execute the published engine command against the real wrapper. Stand-ins
        # record the boundary calls; no actual machine lock or display is touched.
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary)
            scripts = repo / "scripts"
            scripts.mkdir()
            shutil.copy(ROOT / "scripts/landing-gate", scripts / "landing-gate")
            events = repo / "events"
            (scripts / "lane-gate.py").write_text(
                'import json, os, sys\n'
                'with open(os.environ["EVENTS"], "a") as f: '
                'f.write(json.dumps(sys.argv[1:]) + "\\n")\n'
                'sys.exit(int(os.environ["GATE_EXIT"]))\n')
            for code in (0, 7):
                events.write_text("")
                done = subprocess.run(["/bin/sh", "-c", "scripts/landing-gate --base main --log-dir logs"],
                                      cwd=repo, env={**os.environ, "EVENTS": str(events), "GATE_EXIT": str(code)},
                                      capture_output=True, text=True)
                self.assertEqual(done.returncode, code, done.stdout + done.stderr)
                calls = events.read_text().splitlines()
                args = ["--fail-fast", "--landing", "--keep-target", "--wait-for-load",
                        "--base", "main", "--log-dir", "logs"]
                self.assertEqual([json.loads(call) for call in calls], [args])
                self.assertIn("landing-gate: PASS" if code == 0 else "landing-gate: FAIL", done.stdout)

    def test_build_admission_waits_for_load_and_takes_the_heavy_lock(self):
        import gate_disk
        events = []

        @contextlib.contextmanager
        def lock(*_, **kw):
            self.assertEqual(kw, {"landing": True})
            events.append("lock")
            yield
            events.append("release")

        args = argparse.Namespace(landing=True, wait_for_load=True, no_load_wait=False)
        with patch.dict(os.environ, {}, clear=True), \
                patch.object(lane.hl, "wait_for_load", side_effect=lambda *_a, **_k: events.append("load")), \
                patch.object(lane, "machine_lock", side_effect=lock), \
                patch.object(gate_disk, "admit", side_effect=lambda *_: events.append("disk")), \
                patch.object(policy, "run", side_effect=lambda *_: events.append("build") or False):
            self.assertFalse(lane.run_jobs(["rust"], {}, [], ROOT, ROOT, {}, ROOT, args))
        # Once before the lock, once more inside it.
        self.assertEqual(events, ["load", "lock", "disk", "load", "build", "release"])

    def test_a_builder_never_waits_for_load_while_it_holds_the_heavy_lock(self):
        events = []

        @contextlib.contextmanager
        def lock(*_):
            events.append("lock")
            yield
            events.append("release")

        def job(_j, _plans, _rows, _repo, _tmp, _ctx, _logdir, settings):
            events.append("build" if settings.no_load_wait else "build that waits")
            return False

        for held, between, want in ((False, False, ["load", "lock", "build", "release"]),
                                    (False, True, ["load", "lock", "build", "release"]),
                                    (True, False, ["lock", "build", "release"])):
            events.clear()
            args = argparse.Namespace(landing=False, wait_for_load=False, no_load_wait=False,
                                      release_between_jobs=between)
            env = {lane.hl.HELD_ENV: "1"} if held else {}
            with patch.dict(os.environ, env, clear=True), \
                    patch.object(lane.hl, "wait_for_load", side_effect=lambda *_a, **_k: events.append("load")), \
                    patch.object(lane, "machine_lock", side_effect=lock), \
                    patch.object(lane, "run_one_job", side_effect=job):
                self.assertFalse(lane.run_jobs(["rust"], {}, [], ROOT, ROOT, {}, ROOT, args))
            self.assertEqual(events, want, f"held={held} between={between}")

    def test_fixture_hooks_do_not_inherit_the_agents_private_route(self):
        with tempfile.TemporaryDirectory() as temporary, \
                patch.dict(os.environ, {"FARCOOLER_NATIVE_HOOK_SOCKET": "/tmp/real-agent.sock"}), \
                contextlib.redirect_stdout(io.StringIO()):
            root = Path(temporary)
            plans = {"relay": [lane.Step("relay", "isolated", 'test -z "${FARCOOLER_NATIVE_HOOK_SOCKET:-}"\n'),
                               lane.Step("relay", "explicit fixture", 'test "$FARCOOLER_NATIVE_HOOK_SOCKET" = /tmp/fixture.sock\n',
                                         env={"FARCOOLER_NATIVE_HOOK_SOCKET": "/tmp/fixture.sock"})]}
            args = argparse.Namespace(no_load_wait=True, strict_leaks=False, landing=False)
            rows = []
            self.assertFalse(lane.run_one_job("relay", plans, rows, ROOT, root,
                                             lane.make_ctx(ROOT, root, "HEAD"), root, args))
            self.assertEqual([r[2] for r in rows], ["pass", "pass"])

    def test_cpu_budget_reaches_real_steps_without_changing_the_checks(self):
        command = ('test "$CARGO_BUILD_JOBS" = 4 && test "$GOMAXPROCS" = 2 && '
                   'test "$GIT_OPTIONAL_LOCKS" = 0 && '
                   'test "$NEXTEST_TEST_THREADS" = 16 && test "$GOFLAGS" = "-p=2" && '
                   'test "$CARGO_PROFILE_DEV_DEBUG" = 0\n')
        args = argparse.Namespace(workers=4, strict_leaks=False, no_load_wait=True, landing=True)
        # The 4 build jobs are the 10-core, 24 GiB Mac's default (machine_limits caps jobs at one per 6 GiB), so pin
        # the whole machine, not only its cores: a 16 GiB runner would otherwise get 2 and fail (ov-1680).
        with tempfile.TemporaryDirectory() as temporary, patch.object(policy.os, "cpu_count", return_value=10), \
                patch.object(policy.machine_limits, "machine_size", return_value=(10, 24, 926)), \
                patch.object(lane.hl, "lean_cargo_env", return_value={"CARGO_PROFILE_DEV_DEBUG": "0"}), \
                patch.dict(os.environ, {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]}, clear=True), \
                contextlib.redirect_stdout(io.StringIO()):
            root = Path(temporary)
            rows = []
            self.assertFalse(lane.run_one_job("relay", {"relay": [lane.Step("relay", "budget", command)]},
                                             rows, ROOT, root, lane.make_ctx(ROOT, root, "HEAD"), root, args))
            self.assertEqual(rows[0][2], "pass")
        with patch.object(policy.os, "cpu_count", return_value=10):
            env = {"CARGO_BUILD_JOBS": "1", "GOMAXPROCS": "1", "NEXTEST_TEST_THREADS": "1",
                   "GOFLAGS": "-mod=readonly"}
            policy.budget_worker(env, 4)
            self.assertEqual(env["CARGO_BUILD_JOBS"], "1")
            self.assertEqual(env["GOMAXPROCS"], "1")
            self.assertEqual(env["NEXTEST_TEST_THREADS"], "1")
            self.assertEqual(env["GOFLAGS"], "-mod=readonly -p=2")

    def test_git_reads_keep_the_watched_index_stable_and_real_writes_work(self):
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary)
            env = dict(os.environ)
            env.pop("GIT_OPTIONAL_LOCKS", None)
            policy.budget_worker(env, 4)
            def git(*args, optional=None):
                return subprocess.check_output(
                    ["git", "-c", "commit.gpgsign=false", "-c", "user.name=Test",
                     "-c", "user.email=t@t", *args], cwd=repo,
                    env=env if optional is None else {**env, "GIT_OPTIONAL_LOCKS": optional},
                    stderr=subprocess.DEVNULL)
            git("init", "-q")
            source = repo / "input"
            source.write_text("same")
            git("add", "input")
            git("commit", "-qm", "initial")
            git("status", "--porcelain", optional="1")
            index = repo / ".git/index"
            before = index.stat().st_mtime_ns
            stat = source.stat()
            os.utime(source, ns=(stat.st_atime_ns, stat.st_mtime_ns - 2_000_000_000))
            self.assertEqual(git("status", "--porcelain"), b"")
            self.assertEqual(index.stat().st_mtime_ns, before)
            self.assertEqual(git("status", "--porcelain", optional="1"), b"")
            self.assertNotEqual(index.stat().st_mtime_ns, before)
            source.write_text("changed")
            self.assertIn(b" M input", git("status", "--porcelain"))
            git("add", "input")
            git("commit", "-qm", "real write")
            self.assertEqual(git("show", "HEAD:input"), b"changed")
            # Exercise the actual planning entry point's first Git read,
            # before a worker exists. Plain mode keeps its original behavior.
            def first_git(*args):
                self.assertEqual(subprocess.check_output(
                    ["git", "status", "--porcelain"], cwd=repo), b"")
                self.assertEqual(subprocess.check_output(
                    ["git", "diff", "--binary", "HEAD"], cwd=repo), b"")
                raise RuntimeError("stop after first planning read")
            for landing in (True, False):
                stat = source.stat()
                os.utime(source, ns=(stat.st_atime_ns, stat.st_mtime_ns - 2_000_000_000))
                before = index.stat().st_mtime_ns
                with patch.dict(os.environ), patch.object(lane, "make_ctx", side_effect=first_git), \
                        patch.object(lane.tempfile, "mkdtemp", return_value=str(repo / ".git/run")):
                    os.environ.pop("GIT_OPTIONAL_LOCKS", None)
                    os.environ.pop("FARCOOLER_OPERATION_BINDING", None)
                    os.environ.pop("FARCOOLER_WORKFLOW_RUN", None)
                    with self.assertRaisesRegex(RuntimeError, "first planning read"):
                        lane.gate(argparse.Namespace(worktree=str(ROOT), base="HEAD", landing=landing, quick_only=False))
                self.assertEqual(index.stat().st_mtime_ns == before, landing)

    def test_plain_runner_can_be_loaded_without_optional_landing_policy(self):
        # Evidence consumers copy the canonical plain runner and heavy lock,
        # not the opt-in landing implementation. Exercise their real import.
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary)
            (repo / "scripts").mkdir()
            (repo / ".github/workflows").mkdir(parents=True)
            for name in ("lane-gate.py", "heavy_lock.py", "machine_limits.py", "process_guard.py"):
                shutil.copyfile(ROOT / "scripts" / name, repo / "scripts" / name)
            shutil.copyfile(ROOT / ".github/workflows/ci.yml", repo / ".github/workflows/ci.yml")
            result = subprocess.run([sys.executable, str(repo / "scripts/lane-gate.py"), "--help"],
                                    cwd=repo, env={**os.environ, "PYTHONPATH": ""},
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_ci_unchanged_and_local_bundle_consumers_explicit(self):
        with tempfile.TemporaryDirectory() as tmp:
            ctx = lane.make_ctx(ROOT, Path(tmp), "HEAD")
            wf = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
            plans = {j: lane.steps_for(j, wf, ctx) for j in lane.JOBS}
        original = next(s.run for s in plans["rust"] if s.name == "Full Rust workspace (local)")
        self.assertIn("--no-fail-fast --archive-file target/rust-tests.tar.zst", original)
        self.assertNotIn("--partition", original)
        policy.apply(plans, {"full": False, "packages": ["farcooler-fence"]})
        nextest = next(s.run for s in plans["rust"] if "--no-fail-fast --archive-file" in s.run)
        self.assertIn("test-leak-check.py -- ./scripts/tmux-leak-check.py -- python3 scripts/gate-flaky.py run -- python3 scripts/quarantine.py run -- cargo nextest", nextest)
        self.assertIn("-E 'package(=farcooler-fence)'", nextest)
        self.assertNotIn("rust-select.py", nextest)
        # Never filter feature-specific tests, clippy or doctests.
        self.assertTrue(any("cargo clippy --workspace" in s.run and not s.skip for s in plans["rust"]))
        self.assertTrue(any("cargo test --workspace --doc" in s.run and not s.skip for s in plans["rust"]))

    def test_real_workspace_leaf_narrows_and_shared_inputs_select_everything(self):
        """ov-1268: the lane gate skips Rust tests a change cannot affect, using this repo's real crate graph."""
        shadow = lane.load_module("rust_select_real", ROOT / "scripts/rust-select.py")
        metadata = json.loads(subprocess.run(
            ["cargo", "metadata", "--offline", "--locked", "--format-version", "1", "--all-features", "--no-deps"],
            cwd=ROOT, capture_output=True, text=True, check=True).stdout)
        everything = sorted(p["name"] for p in metadata["packages"] if p["id"] in set(metadata["workspace_members"]))
        leaf, _, full = shadow.select(ROOT, metadata, [("M", "crates/vt/src/lib.rs")])
        self.assertFalse(full)
        self.assertIn("farcooler-vt", leaf)
        self.assertLess(len(leaf), len(everything))
        for path in ("crates/protocol/src/lib.rs",          # the shared wire crate
                     "Cargo.lock", "Cargo.toml",
                     "crates/cli/build.rs", "crates/protocol/build.rs",  # build scripts
                     "rust-toolchain.toml", "rust-toolchain", ".cargo/config.toml"):
            with self.subTest(path=path):
                names, _, full = shadow.select(ROOT, metadata, [("M", path)])
                self.assertTrue(full)
                self.assertEqual(names, everything)
        # A narrow proposal reaches the plain lane gate's nextest step, and CI's workflow is untouched.
        with tempfile.TemporaryDirectory() as tmp:
            ctx = lane.make_ctx(ROOT, Path(tmp), "HEAD")
            wf = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
            steps = lane.steps_for("rust", wf, ctx)
        step = next(s for s in steps if s.name == "Full Rust workspace (local)")
        policy.apply_rust("rust", step, {"full": False, "packages": leaf})
        self.assertIn("-E ", step.run)
        self.assertIn("package(=farcooler-vt)", step.run)
        self.assertNotIn("package(=", wf["ci"])  # CI on main keeps the full suite
        # ov-1293: a docs-only change selects no packages, so the nextest step is skipped, never narrowed to nothing.
        docs_step = next(s for s in lane.steps_for("rust", wf, ctx) if s.name == "Full Rust workspace (local)")
        policy.apply_rust("rust", docs_step, {"full": False, "packages": []})
        self.assertIn("no Rust test input changed", docs_step.skip)
        # ov-1767: so is a change of agent reports alone, screenshots and all.
        names, reasons, full = shadow.select(ROOT, metadata, [("A", ".claude/agent/reports/ov-1/shot.png"),
                                                             ("M", ".claude/agent/reports/ov-1/index.html")])
        self.assertEqual((names, full), ([], False), reasons)
        report_step = next(s for s in lane.steps_for("rust", wf, ctx) if s.name == "Full Rust workspace (local)")
        policy.apply_rust("rust", report_step, {"full": full, "packages": names})
        self.assertIn("no Rust test input changed", report_step.skip)
        # The one report a crate reads still selects its readers.
        self.assertIn("farcooler-store",
                      shadow.select(ROOT, metadata, [("M", ".claude/agent/reports/ov-1071/workflow-main.json")])[0])


    def test_landing_runs_the_changed_area_and_leaves_the_suite_and_walks_to_ci(self):
        """ov-1856: no test archive, the area's crates by -p, no browser walks; ci.yml keeps all of them."""
        with tempfile.TemporaryDirectory() as tmp:
            ctx = lane.make_ctx(ROOT, Path(tmp), "HEAD")
            wf = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
            steps = lane.steps_for("rust", wf, ctx)
            web = lane.steps_for("web", wf, ctx)
        area = {"full": False, "area": True, "packages": ["farcooler-vt", "farcooler-tmux"]}
        for step in steps:
            if not step.skip:
                policy.apply_rust("rust", step, area)
        archive = next(s for s in steps if s.name == "Rust test archive (local)")
        self.assertEqual(archive.skip, policy.AREA_ARCHIVE)
        run = next(s for s in steps if s.name == "Full Rust workspace (local)").run
        self.assertTrue(run.startswith("cargo build --workspace --bins\nfor name in farcooler-local"), run)
        last = run.rstrip().split("\n")[-1]
        self.assertTrue(last.startswith("./scripts/test-leak-check.py -- ./scripts/tmux-leak-check.py -- "
                                        "python3 scripts/gate-flaky.py run -- python3 scripts/quarantine.py run -- "
                                        "cargo nextest run --profile gate --no-fail-fast"), last)
        self.assertTrue(last.endswith(" --no-tests=warn -p farcooler-vt -p farcooler-tmux"), last)
        self.assertNotIn("--archive-file", last)
        empty = next(s for s in lane.steps_for("rust", wf, ctx) if s.name == "Full Rust workspace (local)")
        policy.apply_rust("rust", empty, {**area, "packages": []})
        self.assertEqual(empty.skip, policy.AREA_NONE)
        # The walks: a web change still runs them in the plain lane gate, never in a landing check.
        self.assertTrue(any(s.walk for s in web))
        plain = [copy.copy(s) for s in web]
        policy.web_walks(plain, ["services/web/src/a.ts"])
        self.assertTrue(any(s.walk and not s.skip for s in plain))
        landing = [copy.copy(s) for s in web]
        policy.web_walks(landing, ["services/web/src/a.ts"], landing=True)
        self.assertEqual({s.skip for s in landing if s.walk}, {policy.LANDING_WALK})
        self.assertFalse(any("--bundle" in s.run for s in landing))
        # CI still runs the whole suite and the walks on every push to main (and landing/**).
        self.assertIn("branches: [main, 'landing/**'", wf["ci"])
        self.assertIn("--partition hash:${{ matrix.shard }}/4", wf["ci"])
        for job in ("web-walks", "web-workday", "rust-tests"):
            self.assertIsNotNone(lane.job_block(wf["ci"], job), job)

    def test_changed_area_is_the_owning_crates_without_their_consumers(self):
        """ov-1856: a file selects its crate, its includers and READERS readers; a path in no crate selects nothing."""
        shadow = lane.load_module("area_rust_select", ROOT / "scripts/rust-select.py")
        metadata = json.loads(subprocess.check_output(
            ["cargo", "metadata", "--locked", "--offline", "--format-version", "1", "--all-features", "--no-deps"],
            cwd=ROOT, text=True))
        def area(*paths):
            return shadow.changed_area(ROOT, metadata, [("M", p) for p in paths])
        self.assertEqual(area("crates/vt/src/lib.rs"), (["farcooler-vt"], []))
        self.assertEqual(area("crates/vt/Cargo.toml", "Cargo.lock"), (["farcooler-vt"], ["Cargo.lock"]))
        names, unplaced = area("crates/core/fixtures/x.json", "scripts/lane-gate.py")
        self.assertEqual(set(names), {"farcooler-core", "farcooler-daemon", "farcooler-store"})
        self.assertEqual(unplaced, ["scripts/lane-gate.py"])
        # The reverse closure is CI's: protocol selects only itself here.
        self.assertEqual(area("crates/protocol/src/lib.rs")[0], ["farcooler-protocol"])

    def test_full_rust_forces_the_whole_suite_in_both_modes(self):
        """ov-1278: selection is the default in both modes; --full-rust beats it in both, and the evidence says so."""
        # A private clone with its own last commit touching Rust: the real HEAD may be any ticket's commit.
        tmp = tempfile.TemporaryDirectory(prefix="full-rust-fixture-")
        self.addCleanup(tmp.cleanup)
        repo = Path(tmp.name) / "repo"
        git_env = ["git", "-c", "commit.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=t@t"]
        subprocess.run(["git", "clone", "-q", "--no-hardlinks", str(ROOT), str(repo)], check=True, capture_output=True)
        rs = subprocess.run(["git", "ls-files", "*.rs"], cwd=repo, capture_output=True, text=True, check=True).stdout.split()[0]
        with open(repo / rs, "a") as f:
            f.write("\n// fixture change\n")
        subprocess.run([*git_env, "commit", "-qam", "fixture: touch Rust"], cwd=repo, check=True, capture_output=True)
        env = dict(os.environ)
        env.pop("FARCOOLER_OPERATION_BINDING", None)
        env.pop("FARCOOLER_WORKFLOW_RUN", None)
        def plan(*flags):
            out = subprocess.run([sys.executable, str(repo / "scripts/lane-gate.py"), "--dry-run", "--only", "rust",
                                  "--base", "HEAD~1", *flags], cwd=repo, env=env, capture_output=True, text=True)
            return out.stdout + out.stderr
        for flags in (("--landing", "--full-rust"), ("--full-rust",)):
            with self.subTest(flags=flags):
                out = plan(*flags)
                self.assertIn("Rust coverage: full suite (--full-rust)", out)
                self.assertNotIn("nextest runs only", out)
        self.assertNotIn("--select-rust", (ROOT / "scripts/lane-gate.py").read_text().split("def main")[1])

    def test_evidence_names_selected_and_skipped_binaries_and_reads_back(self):
        """ov-1278: each gate run saves the test binaries it selected and skipped; a red main is traced by reading them."""
        shadow = lane.load_module("rust_select_evidence", ROOT / "scripts/rust-select.py")
        metadata = json.loads(subprocess.run(
            ["cargo", "metadata", "--offline", "--locked", "--format-version", "1", "--all-features", "--no-deps"],
            cwd=ROOT, capture_output=True, text=True, check=True).stdout)
        names, reasons, full = shadow.select(ROOT, metadata, [("M", "crates/vt/src/lib.rs")])
        self.assertFalse(full)
        narrow = policy.with_binaries(shadow, metadata, {"full": False, "packages": names, "reasons": reasons})
        everything = policy.forced_full(ROOT, lane.load_module, "--full-rust")
        self.assertTrue(everything["full"])
        self.assertEqual(everything["skipped_binaries"], [])
        self.assertIn("farcooler-vt", narrow["selected_binaries"])
        self.assertTrue(narrow["skipped_binaries"])
        self.assertEqual(sorted(narrow["selected_binaries"] + narrow["skipped_binaries"]), everything["selected_binaries"])
        self.assertTrue(all(b.split("::")[0] in names for b in narrow["selected_binaries"]))
        self.assertFalse(any(b.split("::")[0] in names for b in narrow["skipped_binaries"]))
        with tempfile.TemporaryDirectory() as tmp:
            lane.write_rust_evidence(tmp, narrow)
            saved = json.loads((Path(tmp) / "rust-selection.json").read_text())
        self.assertEqual(saved["selected_binaries"], narrow["selected_binaries"])
        self.assertEqual(saved["skipped_binaries"], narrow["skipped_binaries"])

    def test_parallelism_is_bounded_and_families_are_ordered(self):
        self.assertEqual(policy.families(["web", "rust", "relay"]),
                         [["rust"], ["web"], ["relay"]])
        barrier = threading.Barrier(2, timeout=5)
        active = set()
        lock = threading.Lock()
        def job(j, plans, rows, repo, tmp, *rest):
            self.assertEqual(tmp.name, j)
            with lock:
                active.add(j)
            barrier.wait()
            rows.append((j, "test", "FAIL" if j == "rust" else "pass", "0", ""))
            return j == "rust"
        args = argparse.Namespace(workers=2)
        with tempfile.TemporaryDirectory() as t:
            rows = []
            failed = policy.run(["rust", "web"], {"rust": [], "web": []}, rows, ROOT, Path(t), {}, Path(t), args, job)
        self.assertTrue(failed)
        self.assertEqual(active, {"rust", "web"})
        self.assertEqual([r[0] for r in rows], ["rust", "web", "landing"])
        self.assertEqual([r[1] for r in rows[:2]], ["test", "test"])

    def test_worker_exception_is_red_and_other_rows_survive(self):
        def job(j, plans, rows, *rest):
            if j == "relay":
                raise OSError("planted runner failure")
            rows.append((j, "test", "pass", "0", ""))
            return False
        with tempfile.TemporaryDirectory() as t:
            rows = []
            self.assertTrue(policy.run(["relay", "site"], {}, rows, ROOT, Path(t), {}, Path(t),
                                       argparse.Namespace(workers=2), job))
        self.assertIn("planted runner failure", rows[0][2])
        self.assertEqual(rows[1][2], "pass")

    def test_landing_fail_fast_stops_queued_families_and_jobs(self):
        jobs = ["relay", "web", "wire"]
        with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()), \
                patch("gate_disk.admit"):  # scheduler fixtures do not consume a gate disk budget
            t = Path(t)
            marker = t / "later"
            plans = {j: [lane.Step(j, "later", f'echo {j} >> "{marker}"\n')] for j in jobs}
            plans["relay"].insert(0, lane.Step("relay", "failure", "exit 1\n"))
            args = argparse.Namespace(workers=1, strict_leaks=False, no_load_wait=True,
                                      no_lock=True, landing=True, fail_fast=True)
            rows = []
            self.assertTrue(lane.run_jobs(jobs, plans, rows, ROOT, t, lane.make_ctx(ROOT, t, "HEAD"), t, args))
            self.assertFalse(marker.exists())
            self.assertEqual([r[0] for r in rows if r[2].startswith("FAIL")], ["relay", "landing"])

            args.fail_fast = False
            rows = []
            second = t / "second"
            second.mkdir()
            self.assertTrue(lane.run_jobs(jobs, plans, rows, ROOT, second, lane.make_ctx(ROOT, second, "HEAD"), t, args))
            self.assertEqual(marker.read_text().splitlines(), jobs)

    def test_clippy_is_independent_and_failure_is_required(self):
        lint = lane.Step("rust", "clippy", "cargo clippy --workspace --all-targets -- -D warnings")
        suite = lane.Step("rust", "tests", "cargo nextest run --workspace")
        seen = {}
        def job(j, plans, rows, repo, tmp, *rest):
            seen[j], = plans[j]
            rows.append((j, "lint/test", "FAIL" if j == "rust-lints" else "pass", "0", ""))
            return j == "rust-lints"
        with tempfile.TemporaryDirectory() as t:
            logs = Path(t)
            rows = []
            self.assertTrue(policy.run(["rust"], {"rust": [lint, suite]}, rows, ROOT, logs, {},
                                       logs, argparse.Namespace(workers=2), job))
            progress = logs / "active-steps"
            with lane.active_step(logs, seen["rust"]):
                with lane.active_step(logs, seen["rust-lints"]):
                    self.assertEqual(
                        {path.name: json.loads(path.read_text())["label"] for path in progress.glob("*.json")},
                        {"rust.json": "rust · tests", "rust-lints.json": "rust-lints · clippy"},
                    )
                self.assertTrue((progress / "rust.json").exists())
            self.assertEqual(list(progress.iterdir()), [])
        self.assertEqual(lint.job, "rust")
        self.assertTrue(any(r[2] == "FAIL" for r in rows))

    def test_the_build_stamp_is_pinned_to_what_protocol_would_compute_at_gate_start(self):
        """ov-1656: an index write mid-gate must not rerun protocol's build script."""
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            git = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True,
                                            capture_output=True, text=True).stdout.strip()
            git("init", "-q")
            (repo / "a.txt").write_text("one\n")
            git("add", "a.txt")
            git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one")
            sha = git("rev-parse", "--short", "HEAD")
            env = {}
            policy.pin_build_stamp(env, repo)
            self.assertEqual(env["FARCOOLER_BUILD_STAMP"], sha)
            (repo / "a.txt").write_text("two\n")
            env = {}
            policy.pin_build_stamp(env, repo)
            self.assertEqual(env["FARCOOLER_BUILD_STAMP"], sha + "-dirty")
            env = {"FARCOOLER_BUILD_STAMP": "given"}
            policy.pin_build_stamp(env, repo)
            self.assertEqual(env["FARCOOLER_BUILD_STAMP"], "given", "a caller's pin wins")
        build = (ROOT / "crates/protocol/build.rs").read_text()
        self.assertIn('rerun-if-env-changed=FARCOOLER_BUILD_STAMP', build)
        self.assertIn("Some(stamp) => stamp.trim().to_string()", build)

    def test_ci_rust_steps_beside_the_archive_run_are_the_ones_that_never_read_it(self):
        """ov-1656: clippy and feature checks/tests leave the serial Rust path."""
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1656-plan"), "HEAD")
        steps = [s for s in lane.steps_for("rust", {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}, ctx)
                 if not s.skip]
        lints, features = policy.beside_tests(steps)
        # Counts follow ci.yml (ov-1538 dropped the six tailcat steps), so this
        # checks the split's shape: every lint is moved, and only lints and
        # feature runs are.
        labels = [s.label() for s in lints]
        self.assertIn("cargo clippy --workspace --all-targets -- -D warnings", labels)
        self.assertIn("./scripts/apple-check.sh", labels)
        self.assertTrue(all(l.startswith(("cargo clippy ", "cargo check ", "./scripts/apple-check.sh"))
                            for l in labels), labels)
        labels = [s.label() for s in features]
        self.assertTrue(all(l.startswith("cargo nextest run --profile ci -p ") and " --features " in l
                            for l in labels), labels)
        moved = lints + features
        kept = [s.label() for s in steps if s not in moved]
        for needed in ("./scripts/rust-archive.sh target/rust-tests.tar.zst", "cargo test --workspace --doc"):
            self.assertIn(needed, kept)
        self.assertTrue(any(l.startswith("for name in farcooler-local") for l in kept), kept)
        self.assertFalse(any(" --features " in s.run or s.run.startswith(("cargo clippy", "cargo check"))
                             for s in steps if s not in moved), kept)

    def test_lints_and_feature_tests_start_at_once_beside_the_archive_in_their_own_targets(self):
        """ov-1656: side threads hold no family worker; lints and feature tests start while the
        archive builds, each group in a target of its own, and the lints run niced."""
        plan = [lane.Step("rust", "lint", "cargo clippy --workspace --all-targets -- -D warnings\n"),
                lane.Step("rust", "quarantine", "python3 scripts/quarantine-test.py\n"),
                lane.Step("rust", "feature", "cargo nextest run --profile ci -p farcooler-tailcat --features helper\n"),
                lane.Step("rust", "archive", "./scripts/rust-archive.sh target/rust-tests.tar.zst\n"),
                lane.Step("rust", "run", "cargo nextest run --profile gate --archive-file x\n")]
        all_three = threading.Barrier(3, timeout=10)  # none of them waits for another
        seen = {}
        def job(j, plans, rows, repo, tmp, ctx, logdir, args):
            seen[j] = plans[j]
            for step in plans[j]:
                if step.name in {"lint", "feature", "archive"}:
                    all_three.wait()
            rows.append((j, "steps", "pass", "0", ""))
            return False
        with tempfile.TemporaryDirectory() as t, patch.dict(os.environ, {"CARGO_TARGET_DIR": ""}):
            rows = []
            # One family worker: the side threads must not need it.
            self.assertFalse(policy.run(["rust"], {"rust": plan}, rows, ROOT, Path(t), {},
                                        Path(t), argparse.Namespace(workers=1), job))
        self.assertEqual([s.name for s in seen["rust"]], ["archive", "run"])
        self.assertEqual([s.name for s in seen["rust-lints"]], ["lint"])
        self.assertEqual([s.name for s in seen["rust-features"]], ["feature"])
        [lint], [quarantine] = seen["rust-lints"], seen["self-test-quarantine-test"]  # ov-1876
        self.assertEqual(lint.env["CARGO_TARGET_DIR"], str(ROOT / "target/rust-lints"))
        self.assertIsNone(quarantine.env.get("CARGO_TARGET_DIR"), "its fixture crates keep their own targets")
        self.assertEqual([lint.nice, quarantine.nice], [policy.LINT_NICE, 0])
        self.assertGreater(policy.LINT_NICE, 0)
        feature = seen["rust-features"][0]
        self.assertEqual(feature.env["CARGO_TARGET_DIR"], str(ROOT / "target/rust-features"))
        self.assertEqual(feature.nice, 0)
        self.assertEqual([s.nice for s in seen["rust"]], [0, 0], "the critical path keeps full priority")
        self.assertEqual([s.job for s in plan], ["rust"] * 5, "the caller's plan is not rewritten")
        self.assertEqual([s.nice for s in plan], [0] * 5, "the caller's steps are not reniced")
        self.assertEqual(sorted(r[0] for r in rows), ["landing", "landing", "rust", "rust-features", "rust-lints", "self-test-quarantine-test"])

    def test_the_wasm_check_leaves_the_head_of_the_web_job_for_a_family_of_its_own(self):
        """ov-1850: CI's wasm32 `cargo check` runs beside the web job, in its own target, niced;
        the web job no longer waits for it, and its failure still fails the gate."""
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1850-plan"), "HEAD")
        web = lane.steps_for("web", workflows, ctx)
        wasm = policy.wasm_checks(web)
        self.assertEqual([s.label() for s in wasm],
                         ["cargo check --locked -p farcooler-client --no-default-features --features web "
                          "--target wasm32-unknown-unknown"])
        for failing in (False, True):
            with self.subTest(failing=failing):
                started = {}
                wasm_running = threading.Event()
                def job(j, plans, rows, repo, tmp, ctx, logdir, args):
                    # The web job runs as families (ov-1726): `started["web"]` is all of them.
                    started.setdefault("web-wasm" if j == "web-wasm" else "web", []).extend(plans[j])
                    if j == "web-wasm":
                        wasm_running.set()
                    if j == "web":
                        # The web job starts while the wasm check is still running.
                        self.assertTrue(wasm_running.wait(10))
                    rows.append((j, "steps", "FAIL" if failing and j == "web-wasm" else "pass", "0", ""))
                    return failing and j == "web-wasm"
                with tempfile.TemporaryDirectory() as t, patch.dict(os.environ, {"CARGO_TARGET_DIR": ""}):
                    rows = []
                    got = policy.run(["web"], {"web": web}, rows, ROOT, Path(t), {}, Path(t),
                                     argparse.Namespace(workers=1), job)
                self.assertEqual(got, failing, "a broken wasm build fails the gate")
                self.assertIn("web-wasm", [r[0] for r in rows])
                self.assertIn("web", [r[0] for r in rows])
                self.assertFalse(any("wasm32-unknown-unknown" in s.run and s.run.startswith("cargo check")
                                     for s in started["web"]), "the web job no longer runs it")
                moved, = started["web-wasm"]
                self.assertEqual(moved.job, "web-wasm")
                self.assertEqual(moved.env["CARGO_TARGET_DIR"], str(ROOT / "target/web-wasm"))
                self.assertEqual(moved.nice, policy.LINT_NICE)
                # The families add copies of two build steps (build_ahead, own_daemon_build); none is dropped.
                self.assertEqual(sorted({s.run for s in started["web"]}), sorted({s.run for s in web if s is not wasm[0]}))
                self.assertEqual(wasm[0].job, "web", "the caller's plan is not rewritten")
                self.assertTrue(any(s is wasm[0] for s in web))

    def test_wasm_bindgen_cli_comes_from_a_cache_keyed_by_its_version(self):
        """ov-1850: test-module.sh builds wasm-bindgen-cli once per version and host, not once per gate."""
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            crate = t / "crates/web"
            crate.mkdir(parents=True)
            shutil.copy(ROOT / "crates/web/test-module.sh", crate)
            (crate / "build.sh").write_text('#!/bin/sh\nmkdir -p "$5"\n"$WASM_BINDGEN" --version > "$5/used"\n')
            (crate / "build.sh").chmod(0o755)
            log = t / "installs"
            cargo = t / "cargo"
            # A stand-in `cargo install`: writes a wasm-bindgen that prints its version.
            cargo.write_text(f'''#!/bin/sh
echo "$@" >> {log}
root=; version=
while [ $# -gt 0 ]; do case "$1" in --root) root=$2; shift;; --version) version=$2; shift;; esac; shift; done
mkdir -p "$root/bin"
printf '#!/bin/sh\\necho "wasm-bindgen %s"\\n' "$version" > "$root/bin/wasm-bindgen"
chmod +x "$root/bin/wasm-bindgen"
''')
            cargo.chmod(0o755)
            env = {k: v for k, v in os.environ.items() if k != "WASM_BINDGEN"}
            env.update(CARGO=str(cargo), FARCOOLER_TOOL_CACHE=str(t / "cache"),
                       CARGO_TARGET_DIR=str(t / "target"))
            def build(version, gate):
                (crate / "Cargo.lock").write_text(f'[[package]]\nname = "wasm-bindgen"\nversion = "{version}"\n')
                out = t / f"out-{gate}"
                done = subprocess.run(["bash", str(crate / "test-module.sh"), str(out)], env=env,
                                      capture_output=True, text=True, timeout=60)
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                return (out / "used").read_text().split()[1]
            self.assertEqual(build("0.2.129", 1), "0.2.129")
            self.assertEqual(build("0.2.129", 2), "0.2.129")  # a second gate, in a fresh target
            self.assertEqual(len(log.read_text().splitlines()), 1, "built once for one version")
            self.assertEqual(build("0.2.130", 3), "0.2.130")
            self.assertEqual(len(log.read_text().splitlines()), 2, "a new version is a new key")
            self.assertEqual(build("0.2.129", 4), "0.2.129")
            self.assertEqual(len(log.read_text().splitlines()), 2, "the old version stays cached")
            self.assertEqual(list((t / "target/tools").iterdir()), [], "the build folder is removed")

    def test_the_web_builds_in_the_gates_target_reuse_the_archive_build(self):
        """ov-1744: read from ci.yml, so a changed web command fails here rather than rebuilding."""
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1744-plan"), "HEAD")
        steps = lane.steps_for("web", {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}, ctx)
        for narrow, _ in policy.WEB_ARCHIVE_BUILDS:
            self.assertEqual(sum(s.run.count(narrow) for s in steps if not s.skip), 1, narrow)
        profile = {"CARGO_PROFILE_DEV_STRIP": "symbols"}
        policy.web_shares_archive_build(steps, profile)
        shared = [s for s in steps if s.env.get("CARGO_PROFILE_DEV_STRIP") == "symbols"]
        self.assertEqual(len(shared), 2, [s.label() for s in shared])
        needs, = [s for s in shared if policy.WEB_PLAN_VIEW_SELECT in s.env]
        self.assertEqual((needs.run.split()[-2:], needs.cwd), (["npm", "test"], "services/web"))
        hook = json.loads((ROOT / "services/web/package.json").read_text())["scripts"]["pretest:needs"]
        self.assertIn("${%s:--p farcooler-client} --example plan_view_bin" % policy.WEB_PLAN_VIEW_SELECT, hook)
        for _, wide in policy.WEB_ARCHIVE_BUILDS:
            self.assertEqual(sum(wide in s.run for s in shared), 1, wide)
        self.assertFalse(any("wasm32-unknown-unknown" in s.run for s in shared),
                         "the wasm check builds in target/web-wasm (ov-1850)")

    def test_the_walks_canary_binaries_build_after_the_archive_from_its_units(self):
        """ov-1744: read from ci.yml, so a changed walk command fails here rather than building cold at the end."""
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1744-plan"), "HEAD")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        web = lane.steps_for("web", workflows, ctx)
        policy.web_walks(web, ["services/web/src/a.ts"])
        archive = lane.Step("rust", "archive", "./scripts/rust-archive.sh target/rust-tests.tar.zst\n",
                            env={"CARGO_PROFILE_DEV_STRIP": "symbols"})
        tests = lane.Step("rust", "run", "cargo nextest run --profile gate --archive-file x\n")
        plans = {"rust": [archive, tests], "web": web}
        walk, = [s for s in web if not s.skip and s.run.startswith(policy.WALK_TARGET)
                 and policy.WALK_BUILDS[0] in s.run]
        for narrow in policy.WALK_BUILDS:
            self.assertEqual(walk.run.count(narrow), 1, narrow)
        build = policy.walks_build_after_the_archive(plans, archive, {"CARGO_PROFILE_DEV_STRIP": "symbols"})
        self.assertEqual(plans["rust"], [archive, tests], "the Rust job's tests do not wait for the walks' build")
        self.assertEqual(plans[policy.WALKS_JOB], [build], "a thread of its own, beside the tests")
        self.assertIs(build.after, archive, "it starts when the archive build ends")
        self.assertIsNotNone(archive.done)
        self.assertEqual(walk.run.count(policy.WALK_BUILD), 2, "the walk's two builds are the one the Rust job ran")
        self.assertFalse(any(narrow in walk.run for narrow in policy.WALK_BUILDS))
        self.assertTrue(build.run.startswith(policy.WALK_SEED + policy.WALK_TARGET))
        self.assertTrue(build.run.endswith(policy.WALK_BUILD))
        # The same command, place and environment, so Cargo finds the walk's build fresh.
        self.assertEqual((build.cwd, build.env), (walk.cwd, walk.env))
        self.assertEqual((walk.env["FARCOOLER_CHANNEL"], walk.env["CARGO_PROFILE_DEV_STRIP"]), ("canary", "symbols"))
        self.assertEqual((build.job, build.skip, build.walk, archive.name), (policy.WALKS_JOB, None, False, "archive"))
        # A change the walks do not cover leaves them to CI, and the Rust job builds nothing for them.
        web = lane.steps_for("web", workflows, ctx)
        policy.web_walks(web, ["docs/a.md"])
        plans = {"rust": [archive, tests], "web": web}
        self.assertIsNone(policy.walks_build_after_the_archive(plans, archive, {}))
        self.assertEqual(plans["rust"], [archive, tests])
        self.assertNotIn(policy.WALKS_JOB, plans)

    def test_a_landing_check_without_the_archive_shares_the_area_build_not_the_archives_profile(self):
        """ov-1744 after ov-1856: a skipped archive has no units or profile to share.

        The Rust steps keep ci.yml's profile, as on main. The web builds select --workspace to reuse the
        area's `cargo build --workspace --bins` (measured: 41 units in 118 s against 86 in 165 s narrow),
        and stay narrow when no area build runs. No walks' thread starts."""
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1744-plan"), "HEAD")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        for packages, widened in ((["farcooler-vt"], True), ([], False)):
            rust = lane.steps_for("rust", workflows, ctx)
            archive, = [s for s in rust if policy.is_archive_build(s)]
            self.assertTrue(all(s.env.get("CARGO_PROFILE_DEV_STRIP") == "symbols" for s in rust), "shared before the area")
            area = {"full": False, "area": True, "packages": packages}
            for step in rust:
                if not step.skip:
                    policy.apply_rust("rust", step, area)
            self.assertEqual(archive.skip, policy.AREA_ARCHIVE)
            web = lane.steps_for("web", workflows, ctx)
            policy.web_walks(web, ["services/web/src/a.ts"], landing=True)
            seen = {}
            def job(name, plans, rows, *rest):
                # The web job runs as families (ov-1726): seen["web"] is all of them.
                seen.setdefault("web" if name.startswith("web") else name, []).extend(plans[name])
                return False
            args = argparse.Namespace(workers=2, fail_fast=False)
            with tempfile.TemporaryDirectory() as t:
                self.assertFalse(policy.run(["rust", "web"], {"rust": rust, "web": web}, [], ROOT, Path(t), ctx,
                                            Path(t), args, job))
            self.assertNotIn(policy.WALKS_JOB, seen)
            for narrow, wide in policy.WEB_ARCHIVE_BUILDS:
                self.assertEqual(any(wide in s.run for s in seen["web"]), widened, wide)
                self.assertEqual(any(narrow in s.run for s in seen["web"]), not widened, narrow)
            self.assertEqual(any(policy.WEB_PLAN_VIEW_SELECT in s.env for s in seen["web"]), widened)
            ran = [s for s in seen["rust"] + seen.get("rust-lints", []) + seen.get("rust-features", []) + seen["web"]
                   if not s.skip]
            for step in ran:
                self.assertNotIn("CARGO_PROFILE_DEV_STRIP", step.env, step.name)
                self.assertNotIn("CARGO_PROFILE_TEST_STRIP", step.env, step.name)
            area_run, = [s for s in seen["rust"] if s.name == "Full Rust workspace (local)"]
            self.assertEqual(policy.AREA_BUILD in area_run.run, widened)
            self.assertEqual(area_run.env.get("CARGO_PROFILE_DEV_DEBUG"), "0", "ci.yml's Rust job profile")
            self.assertEqual(archive.env.get("CARGO_PROFILE_DEV_STRIP"), "symbols", "the caller's plan is not changed")

    def test_a_target_is_seeded_by_clone_or_not_at_all(self):
        """ov-1744: scripts/seed_target.py clones a built target's units into a cold one, and only that."""
        seed = lane.load_module("seed_target", ROOT / "scripts/seed_target.py")
        quiet = lambda *a, **k: None
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            src = t / "target"
            (src / "debug/build/serde/abc/out").mkdir(parents=True)
            (src / "debug/build/serde/abc/out/lib.rlib").write_text("rlib")
            (src / "debug/incremental/x").mkdir(parents=True)
            (src / "debug/farcoolerd").write_text("binary")
            (src / "debug/.cargo-lock").touch()
            plain_copy = lambda a, b: ["cp", "-a", str(a), str(b)]
            said = seed.seed(src, src / "walks", quiet, clone=plain_copy)
            self.assertTrue(said.startswith("seeded "), said)
            self.assertEqual((src / "walks/debug/build/serde/abc/out/lib.rlib").read_text(), "rlib")
            self.assertEqual(sorted(p.name for p in (src / "walks/debug").iterdir()), ["build"],
                             "units only: no incremental caches, binaries or locks")
            self.assertEqual(seed.seed(src, src / "walks", quiet, clone=plain_copy).split(":")[0], "not seeded",
                             "a target with a build of its own is left alone")
            cannot = lambda a, b: ["sh", "-c", "echo 'cp: failed to clone: Operation not supported' >&2; exit 1"]
            said = seed.seed(src, t / "cold", quiet, clone=cannot)
            self.assertIn("cannot clone (cp: failed to clone: Operation not supported)", said)
            self.assertFalse((t / "cold/debug").exists(), "a disk that cannot clone builds cold, from nothing")
            self.assertEqual(list((t / "cold").iterdir()), [], "and keeps no half-copied units")
            with open(src / "debug/.cargo-lock", "a+") as held:
                import fcntl
                fcntl.flock(held, fcntl.LOCK_EX)
                said = seed.seed(src, t / "busy", quiet, clone=plain_copy, wait=0.2)
            self.assertIn("held", said)
            self.assertFalse((t / "busy/debug").exists(), "nothing is copied from a target a build is writing")
            self.assertIn("nothing built", seed.seed(t / "none", t / "x", quiet))

    def test_a_niced_step_runs_at_that_niceness(self):
        """ov-1656: run_step starts a step with Step.nice under nice(1); others inherit the gate's."""
        own = os.getpriority(os.PRIO_PROCESS, 0)
        with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()):
            t = Path(t)
            top = 20 if sys.platform == "darwin" else 19  # PRIO_MAX
            for nice, expected in ((0, own), (policy.LINT_NICE, min(top, own + policy.LINT_NICE))):
                step = lane.Step("rust-lints", "n", 'echo "nice=$(ps -o nice= -p $$ | tr -d " ")"\n')
                step.nice = nice
                code, _, output, _ = lane.run_step(step, ROOT, dict(os.environ), t, t)
                self.assertEqual(code, 0, output)
                self.assertIn(f"nice={expected}", output)

    def test_a_rust_job_that_fails_still_runs_its_lints(self):
        def job(j, plans, rows, *rest):
            rows.append((j, "steps", "FAIL" if j == "rust" else "pass", "0", ""))
            return j == "rust"
        lint = lane.Step("rust", "lint", "cargo clippy --workspace --all-targets -- -D warnings\n")
        with tempfile.TemporaryDirectory() as t:
            rows = []
            self.assertTrue(policy.run(["rust"], {"rust": [lint]}, rows, ROOT, Path(t), {}, Path(t),
                                       argparse.Namespace(workers=1), job))
        self.assertEqual([r[0] for r in rows], ["rust", "rust-lints", "landing"])

    def test_a_step_on_another_thread_waits_for_the_step_it_follows(self):
        """ov-1744: the walks' build starts when the archive ends, and is skipped when the archive fails."""
        for archive_ok in (True, False):
            with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()):
                t = Path(t)
                mark = t / "archive-ended"
                archive = lane.Step("rust", "archive", f"sleep 0.5; touch {mark}; {'true' if archive_ok else 'false'}\n")
                follower = lane.Step("rust-walks", "walks", f"test -e {mark}\n")
                follower.after, archive.done = archive, threading.Event()
                plans = {"rust": [archive], "rust-walks": [follower]}
                args = argparse.Namespace(workers=1, strict_leaks=False, no_load_wait=True, landing=False)
                # A runner temp of its own: each job's would otherwise move the marker into it (at_job_temp).
                ctx = lane.make_ctx(ROOT, t / "runner", "HEAD")
                (t / "r").mkdir()
                (t / "w").mkdir()
                with ThreadPoolExecutor(max_workers=2) as pool:
                    rows_w, rows_r = [], []
                    walks = pool.submit(lane.run_one_job, "rust-walks", plans, rows_w, ROOT, t / "w", ctx, t, args)
                    rust = pool.submit(lane.run_one_job, "rust", plans, rows_r, ROOT, t / "r", ctx, t, args)
                    self.assertEqual(rust.result(timeout=60), not archive_ok)
                    self.assertFalse(walks.result(timeout=60), (rows_w, rows_r))
                self.assertEqual(rows_w[0][2], "pass" if archive_ok else f"skipped: {archive.label()} did not pass", rows_w)

    def test_environment_files_are_private_and_steps_keep_exports(self):
        jobs = ["relay", "site"]
        plans = {j: [lane.Step(j, "export", f'echo FAMILY={j} >> "$GITHUB_ENV"\n'),
                     lane.Step(j, "consume", f'test "$FAMILY" = {j}\n')] for j in jobs}
        args = argparse.Namespace(workers=2, strict_leaks=False, no_load_wait=True, landing=True)
        with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()):
            t = Path(t)
            rows = []
            self.assertFalse(policy.run(jobs, plans, rows, ROOT, t, lane.make_ctx(ROOT, t, "HEAD"),
                                        t, args, lane.run_one_job))
            self.assertEqual(len([r for r in rows if r[2] == "pass"]), 5)
            for job in jobs:
                timings = [json.loads(line) for line in (t / f"{job}-timings.jsonl").read_text().splitlines()]
                self.assertEqual([r["result"] for r in timings], ["pass", "pass"])
                self.assertTrue(all(r["seconds"] >= 0 for r in timings))

    def web_plan(self, path):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1726-plan"), "HEAD")
        plan = {"wire": [], "web": lane.steps_for("web", {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}, ctx)}
        policy.workflow_checks(plan, [path], lane.Step)
        return plan["web"]

    def test_web_families_hold_every_step_of_the_serial_plan_once_in_order(self):
        """ov-1726: splitting the web job drops, repeats and reorders nothing."""
        for path in ("services/web/a.ts", "services/relay/a.ts"):
            plan = self.web_plan(path)
            setup, families = policy.web_families(plan)
            split = setup + [step for steps in families.values() for step in steps]
            self.assertEqual(sorted(map(id, split)), sorted(map(id, plan)))
            for steps in families.values():
                self.assertEqual(steps, [s for s in plan if s in steps])
            self.assertEqual(tuple(families), policy.WEB_FAMILIES)
            self.assertEqual([s.run.strip() for s in setup], ["npm ci"])
            self.assertTrue(all("walk-reconnect.mjs daemon" in s.run for s in families["web-sleep"]))
            self.assertFalse([s for s in families["web-walks"] if "walk-reconnect.mjs daemon" in s.run])
            self.assertEqual(len([s for s in families["web-walks"] if ".mjs daemon" in s.run]), 4)
            self.assertEqual([re.search(r"browser/([\w-]+)", s.run)[1] for s in families["web-glacier"]],
                             ["budget-check", "layout-check", "walk-needs-you", "stories-check"])
            self.assertTrue(any("perf-compare.mjs --self-test" in s.run for s in families["web-tests"]))
            # CI checks the stories in two halves (ov-2015); here one run checks them all, unsharded.
            story, = [s for s in families["web-glacier"] if "stories-check" in s.run]
            self.assertNotIn("--shard", story.run)
            module, = [s for s in plan if "test-module.sh" in s.run]
            self.assertIn(module, families["web-bundles"], "what the checks load is built before they start")
            # CI's stable bundle job (ov-1966) is the bundles family's first steps: it writes the dist/ the canary build replaces.
            stable = [s for s in plan if s.ci == "web-stable"]
            self.assertTrue(stable and all(s in families["web-bundles"] for s in stable))
            bundles = families["web-bundles"]
            self.assertLess(max(bundles.index(s) for s in stable),
                            min(bundles.index(s) for s in bundles if s.ci == "web-bundles"))
            self.assertTrue(any("--only bundle" in s.run for s in stable))
        self.assertEqual(sorted([*lane.WEB_CI_JOBS, "web-sleep", "web-glacier", "web-pages"]),
                         sorted([*policy.WEB_FAMILIES, "web-stable", "web-stories"]))

    def fake_web(self):
        def step(ci, name, run="true\n", cwd="services/web"):
            made = lane.Step("web", name, run, cwd)
            made.ci = ci
            return made
        return [step("web-tests", "install", "npm ci\n"), step("web-tests", "tests"),
                step("web-walks", "daemon", "cargo build --example fake_daemon\n"),
                step("web-walks", "sleep", "node test/browser/walk-reconnect.mjs daemon\n"),
                step("web-walks", "echo", "node test/browser/walk-chat.mjs daemon --tunnel-delay 100\n"),
                step("web-tests", "glacier", "node test/browser/layout-check.mjs page\n"),
                step("web-bundles", "bundle"), step("web-browser-checks", "checks"),
                step("web-browser-checks", "pages", "node test/browser/walk-join.mjs page\n"),
                step("web-walks", "walks"),
                step("web-workday", "connect", "npm ci\nnode test/e2e/connect-walk.mjs\n", "services/relay")]

    def test_web_builds_give_way_to_the_walks_and_tests_beside_them(self):
        plan = self.web_plan("services/web/a.ts")
        lines = [line.strip() for s in plan if not s.skip for line in policy.nice_builds(s.run).splitlines()]
        niced = [line.split()[3:5] for line in lines if line.startswith(f"nice -n {policy.LINT_NICE} ")]
        self.assertEqual(sorted(niced), [["../../crates/web/test-module.sh", "--bundle"]]
                         + [["cargo", "build"]] * 4 + [["cargo", "check"]])
        self.assertFalse([line for line in lines if line.startswith(("cargo build ", "cargo check "))])
        self.assertTrue(any(line.startswith('TMPDIR="$RUNNER_TEMP" node test/browser/walk-join.mjs runner') for line in lines))
        own = os.getpriority(os.PRIO_PROCESS, 0)
        with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()):
            t = Path(t)
            fake = t / "cargo"
            fake.write_text('#!/bin/sh\necho "$1 $(ps -o nice= -p $$ | tr -d " ")"\n')
            fake.chmod(0o700)
            step = lane.Step("web-walks", "n", "cargo build x\ncargo test x\n")
            step.nice_builds = True
            env = {**os.environ, "PATH": f"{t}{os.pathsep}{os.environ['PATH']}"}
            code, _, output, _ = lane.run_step(step, ROOT, env, t, t)
        self.assertEqual(code, 0, output)
        self.assertEqual(output.split(), ["build", str(min(19, own + policy.LINT_NICE)), "test", str(own)])

    def test_web_families_run_together_and_each_step_waits_for_what_it_reads(self):
        together = threading.Barrier(2, timeout=10)
        built = threading.Event()
        events = []
        def job(j, plans, rows, *rest):
            if j in ("web-tests", "web-bundles"):
                together.wait()
            if j == "web-bundles":
                self.assertTrue(built.wait(10), "a build alone does not wait for the bundles")
            if j == "relay":
                time.sleep(0.3)
            for step in plans[j]:
                if getattr(step, "wait", None):
                    step.skip = step.wait()
                events.append(("start", j, step.name))
                if step.run.startswith("cargo build "):
                    built.set()
                events.append(("end", j, step.name))
            rows.append((j, "steps", "pass", "0", ""))
            return False
        with tempfile.TemporaryDirectory() as t:
            rows = []
            self.assertFalse(policy.run(["relay", "web"], {"relay": [], "web": self.fake_web()}, rows, ROOT,
                                        Path(t), {}, Path(t), argparse.Namespace(workers=1), job))
        at = lambda kind, name: events.index(next(e for e in events if e[0] == kind and e[2] == name))
        for name in ("tests", "bundle", "checks", "walks", "daemon", "sleep", "connect"):
            self.assertLess(at("end", "install"), at("start", name), "npm ci comes first")
        self.assertEqual([e[2] for e in events if e[:2] == ("start", "web-sleep")], ["daemon", "sleep"])
        for name in ("checks", "walks", "sleep", "connect"):
            self.assertLess(at("end", "bundle"), at("start", name))
        self.assertLess(at("start", "daemon"), at("start", "bundle"))
        self.assertEqual([r[0] for r in rows if r[0] != "relay"],
                         ["web", *policy.WEB_FAMILIES, "landing", "landing"])

    def test_the_connect_walk_waits_for_the_relay_family(self):
        events = []
        def job(j, plans, *rest):
            if j == "relay":
                time.sleep(0.3)
                events.append("relay done")
            for step in plans.get(j, []):
                if getattr(step, "wait", None):
                    step.wait()
                events.append(step.name)
            return False
        with tempfile.TemporaryDirectory() as t:
            self.assertFalse(policy.run(["relay", "web"], {"relay": [], "web": self.fake_web()}, [], ROOT,
                                        Path(t), {}, Path(t), argparse.Namespace(workers=1), job))
        self.assertLess(events.index("relay done"), events.index("connect"))
        self.assertLess(events.index("checks"), events.index("relay done"), "no other step waits for the relay")

    def test_a_failed_web_bundle_leaves_its_readers_unrun_and_fails(self):
        seen = {}
        def job(j, plans, *rest):
            for step in plans[j]:
                if getattr(step, "wait", None):
                    step.skip = step.wait()
                seen[step.name] = step.skip
            return j == "web-bundles"
        with tempfile.TemporaryDirectory() as t:
            self.assertTrue(policy.run(["web"], {"web": self.fake_web()}, [], ROOT, Path(t), {}, Path(t),
                                       argparse.Namespace(workers=1), job))
        for name in ("checks", "walks", "echo", "connect"):
            self.assertIn("web-bundles failed", seen[name], seen)
        self.assertIsNone(seen["tests"])

    def test_web_builds_share_one_job_pool(self):
        flags = {}
        def job(j, plans, *rest):
            for step in plans[j]:
                flags.setdefault(step.env.get("MAKEFLAGS"), set()).add(j)
            if j == "web-tests":
                fifo = next(iter(plans[j])).env["MAKEFLAGS"].split("fifo:")[1]
                fd = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)
                tokens = os.read(fd, 1000)
                os.write(fd_w := os.open(fifo, os.O_WRONLY), tokens)
                os.close(fd_w)
                os.close(fd)
                self.assertEqual(len(tokens), 3)
            return False
        with tempfile.TemporaryDirectory() as t, patch.object(policy.machine_limits, "build_jobs", return_value=3):
            self.assertFalse(policy.run(["web"], {"web": self.fake_web()}, [], ROOT, Path(t), {}, Path(t),
                                        argparse.Namespace(workers=1), job))
        flags.pop(None, None)  # setup runs alone, with Cargo's own count
        (shared, users), = flags.items()
        self.assertRegex(shared, r"--jobserver-auth=fifo:")
        self.assertEqual(users, set(policy.WEB_FAMILIES))

    def test_every_family_of_a_gate_draws_on_one_machine_budget(self):
        """ov-1887: one jobserver for Rust, relay and web, a fixed share for lints, and each step inside slots another gate can't have."""
        seen = 'test -p "${MAKEFLAGS##*fifo:}" && echo "$MAKEFLAGS" >> "$OUT"; : cargo\n'
        def step(job, ci=None, run=seen):
            made = lane.Step(job, ci or job, run)
            made.ci = ci
            return made
        args = argparse.Namespace(workers=4, strict_leaks=False, no_load_wait=True, landing=True)
        with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()) as out:
            t = Path(t)
            args.budget = machine_budget.Budget(t / "slots", 12, build_jobs=4, load_limit=20, load=lambda: 0)
            self.addCleanup(args.budget.close)
            plans = {"rust": [step("rust"), step("rust", run=f'cargo clippy --version; echo "$CARGO_BUILD_JOBS$MAKEFLAGS" > "{t}/lint"\n'),
                              step("rust", run=f': cargo nextest run; echo "threads=$NEXTEST_TEST_THREADS" >> "{t}/threads"\n')],
                     "relay": [step("relay")], "web": [step("web", "web-tests"), step("web", "web-bundles")]}
            rows = []
            (t / "run").mkdir()
            # The gate refuses a `cargo nextest` step on a machine without it, as CI's wire job is (ov-1889).
            (t / "bin").mkdir()
            (t / "bin/cargo-nextest").write_text("#!/bin/sh\n")
            (t / "bin/cargo-nextest").chmod(0o700)
            with patch.dict(os.environ, {"OUT": str(t / "flags"), "PATH": f"{t / 'bin'}{os.pathsep}{os.environ['PATH']}"}):
                failed = policy.run(["rust", "relay", "web"], plans, rows, ROOT, t / "run",
                                    lane.make_ctx(ROOT, t / "run", "HEAD"), t, args, lane.run_one_job)
            self.assertFalse(failed, (rows, out.getvalue()))
            flags = (t / "flags").read_text().split("\n")[:-1]
            self.assertEqual((len(flags), set(flags)), (4, {args.budget.makeflags}))
            self.assertEqual((t / "lint").read_text(), "2\n")
            self.assertRegex((t / "threads").read_text(), r"^threads=([2-9]|1[0-6])\n$")

    def test_the_job_pool_fifo_a_web_step_is_given_exists(self):
        """ov-1726: moving the plan's runner.temp to the job's folder must not move the FIFO."""
        def step(ci):
            made = lane.Step("web", ci, 'test -p "${MAKEFLAGS##*fifo:}" || { echo "$MAKEFLAGS"; exit 1; }\n')
            made.ci = ci
            return made
        args = argparse.Namespace(workers=1, strict_leaks=False, no_load_wait=True, landing=True)
        with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()) as out:
            t = Path(t)
            ctx = lane.make_ctx(ROOT, t, "HEAD")
            self.assertEqual(ctx["runner.temp"], str(t), "the folder at_job_temp rewrites")
            rows = []
            self.assertFalse(policy.run(["web"], {"web": [step("web-tests"), step("web-bundles")]}, rows, ROOT, t,
                                        ctx, t, args, lane.run_one_job), out.getvalue())

    def test_web_families_are_let_in_a_gap_apart_under_the_load_limit(self):
        starts = []
        def job(j, plans, *rest):
            if j != "web":
                starts.append(time.monotonic())
                time.sleep(0.6)
            return False
        plan = [s for s in self.fake_web() if s.ci in ("web-tests", "web-bundles")]
        with tempfile.TemporaryDirectory() as t, patch.object(os, "getloadavg", return_value=(0, 0, 0)), \
                patch.object(policy, "ADMIT_GAP_SECONDS", 0.2):
            self.assertFalse(policy.run(["web"], {"web": plan}, [], ROOT, Path(t), {}, Path(t),
                                        argparse.Namespace(workers=1, web_load_limit=24.0), job))
        starts.sort()
        self.assertEqual(len(starts), 3)
        self.assertTrue(all(b - a >= 0.19 for a, b in zip(starts, starts[1:])), starts)

    def test_web_bundles_is_let_in_first_and_the_rest_in_a_set_order(self):
        """ov-1726: four families read the bundles, so they don't queue behind the rest."""
        for _ in range(5):
            order = []
            def job(j, plans, *rest):
                if j != "web":
                    order.append(j)
                return False
            plan = [s for s in self.fake_web() if s.ci in ("web-tests", "web-bundles", "web-walks")]
            with tempfile.TemporaryDirectory() as t, patch.object(os, "getloadavg", return_value=(0, 0, 0)), \
                    patch.object(policy, "ADMIT_GAP_SECONDS", 0.05):
                self.assertFalse(policy.run(["web"], {"web": plan}, [], ROOT, Path(t), {}, Path(t),
                                            argparse.Namespace(workers=1, web_load_limit=24.0), job))
            self.assertEqual(order[0], "web-bundles", order)
        self.assertEqual(sorted(policy.ADMIT_ORDER), sorted(policy.WEB_FAMILIES))

    def test_web_families_start_one_at_a_time_over_the_load_limit(self):
        running, most, lock = [0], [0], threading.Lock()
        def job(j, plans, *rest):
            for step in plans[j]:  # a family waiting on another gives up its place, or neither would start
                if getattr(step, "wait", None):
                    step.wait()
            with lock:
                running[0] += 1
                most[0] = max(most[0], running[0])
            time.sleep(0.05)
            with lock:
                running[0] -= 1
            return False
        with tempfile.TemporaryDirectory() as t, patch.object(os, "getloadavg", return_value=(99, 99, 99)):
            self.assertFalse(policy.run(["web"], {"web": self.fake_web()}, [], ROOT, Path(t), {}, Path(t),
                                        argparse.Namespace(workers=1, web_load_limit=24.0), job))
        self.assertEqual(most[0], 1)

    def test_web_families_share_a_runner_temp_and_setup_exports_but_not_env_files(self):
        def step(ci, run):
            made = lane.Step("web", ci, run)
            made.ci = ci
            return made
        meet = ('touch "$RUNNER_TEMP/{0}"; for i in $(seq 100); do [ -e "$RUNNER_TEMP/{1}" ] && break; '
                'sleep 0.1; done\necho OWN={0} >> "$GITHUB_ENV"\n')
        plan = [step("setup", 'echo SHARED=yes >> "$GITHUB_ENV"\n'),
                step("web-tests", meet.format("a", "b")), step("web-tests", 'test "$OWN$SHARED" = ayes\n'),
                step("web-bundles", meet.format("b", "a")), step("web-bundles", 'test "$OWN$SHARED" = byes\n')]
        args = argparse.Namespace(workers=1, strict_leaks=False, no_load_wait=True, landing=True)
        with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()):
            t = Path(t)
            rows = []
            self.assertFalse(policy.run(["web"], {"web": plan}, rows, ROOT, t, lane.make_ctx(ROOT, t, "HEAD"),
                                        t, args, lane.run_one_job), rows)
            self.assertTrue((t / "web/a").exists() and (t / "web/b").exists())
            self.assertTrue((t / "web-bundles-timings.jsonl").exists())

    def test_side_by_side_web_builds_the_workday_binaries_ahead(self):
        plan = self.web_plan("services/web/a.ts")
        seen = {}
        def job(j, plans, *rest):
            seen[j] = plans[j]
            return False
        with tempfile.TemporaryDirectory() as t:
            self.assertFalse(policy.run(["web"], {"web": plan}, [], ROOT, Path(t), {}, Path(t),
                                        argparse.Namespace(workers=1), job))
        workday = [s for s in seen["web-workday"] if not s.skip]
        # CI's own build step (ov-1966) builds only, so it too reads nothing the bundles write; the walks do.
        ahead, build, walks = workday[0], workday[1], workday[2:]
        self.assertFalse(getattr(ahead, "wait", None), "it reads nothing the bundles write")
        self.assertFalse(getattr(build, "wait", None), "it reads nothing the bundles write")
        self.assertTrue(walks and all(walk.wait for walk in walks), walks)
        built = ahead.run.removeprefix(policy.WALK_TARGET).splitlines()
        self.assertEqual(len(built), 2)
        self.assertTrue(all(line.startswith("cargo build ") and line in build.run for line in built), built)
        self.assertEqual(ahead.env.get("FARCOOLER_CHANNEL"), "canary")

    def test_the_cache_makes_cargo_compile_a_local_crate_again(self):
        """ov-1726: against the real Cargo here, whatever its target layout is.

        The source changes but keeps an old time, as another checkout's can, so
        only the pruning can make Cargo look again."""
        with tempfile.TemporaryDirectory() as t:
            repo, target = Path(t) / "repo", Path(t) / "target"
            (repo / "src").mkdir(parents=True)
            (repo / "Cargo.toml").write_text('[package]\nname = "mine"\nversion = "0.1.0"\nedition = "2021"\n')
            source = repo / "src/main.rs"
            source.write_text('fn main() { print!("first"); }\n')
            env = {**os.environ, "CARGO_TARGET_DIR": str(target)}
            env.pop("RUSTC_WRAPPER", None)
            run = lambda: subprocess.run(["cargo", "run", "--quiet"], cwd=repo, env=env, check=True,
                                         capture_output=True, text=True).stdout
            self.assertEqual(run(), "first")
            source.write_text('fn main() { print!("second"); }\n')
            os.utime(source, (1, 1))
            self.assertEqual(run(), "first", "Cargo goes by file times")
            policy.prepare_build_cache(repo, target)
            self.assertEqual(run(), "second")

    def test_wasm_and_walk_builds_use_a_cache_that_keeps_only_third_party_units(self):
        plan = self.web_plan("services/web/a.ts")
        kinds = [policy.cached_target(s) for s in plan if not s.skip and policy.cached_target(s)]
        self.assertEqual(sorted(set(kinds) - {"fake-daemon"}), ["wasm-check", "wasm-module", "web-native",
                                                              "web-walks"])
        native = [s.run for s in plan if not s.skip and policy.cached_target(s) == "web-native"]
        self.assertEqual(len(native), 2, "npm test and the work view share one target")
        self.assertTrue(any(policy.is_web_npm_test(run) for run in native))
        daemon = [s for s in plan if not s.skip and "fake_daemon" in s.run]
        self.assertEqual([policy.cached_target(s) for s in daemon], ["fake-daemon"] * len(daemon))
        own, = [s for s in plan if s.run.startswith("cargo test ") and "crates/web/Cargo.toml" in s.run]
        self.assertEqual(policy.cached_target(own), "fake-daemon")
        self.assertGreater(len(daemon), 2, "the build and the walks that run it look in the same place")
        self.assertIn("farcooler-client", policy.local_packages(ROOT))
        self.assertIn("farcooler-web", policy.local_packages(ROOT))
        self.assertNotIn("wasm-bindgen", policy.local_packages(ROOT))
        seen = {}
        def job(j, plans, *rest):
            for step in plans[j]:
                if policy.cached_target(step) and not step.skip:
                    seen[policy.cached_target(step)] = step.env["CARGO_TARGET_DIR"]
            return False
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            units = [t / "cache" / kind / layout / ".fingerprint" / f"{name}-0123456789abcdef"
                     for kind, layout in (("wasm-check", "debug"), ("wasm-module", "wasm32-unknown-unknown/release"),
                                          ("web-walks", "debug"))
                     for name in ("farcooler-client", "serde")]
            for unit in units:
                unit.mkdir(parents=True)
            self.assertFalse(policy.run(["web"], {"web": plan}, [], ROOT, t, {}, t,
                                        argparse.Namespace(workers=1, build_cache=t / "cache"), job))
            self.assertEqual([u.exists() for u in units], [False, True] * 3)
            self.assertEqual(seen, {**{kind: str(t / "cache" / kind) for kind in
                                       ("wasm-check", "wasm-module", "fake-daemon", "web-native")},
                                    "web-walks": str(t / "cache")})
            (t / "cache/wasm-check/blob").write_bytes(b"x" * 65536)  # empty folders count 0 KB on xfs
            policy.prepare_build_cache(ROOT, t / "cache/wasm-check", max_gb=0)
            self.assertFalse(units[1].exists(), "over the size limit the cache starts again")
        self.assertTrue(all("CARGO_TARGET_DIR" not in s.env for s in plan), "the caller's plan is not rewritten")

    def test_build_cache_has_its_own_lock_that_is_taken_without_waiting(self):
        """ov-1726: a paused builder's gate keeps the cache; a landing gate then builds beside it, not behind it."""
        with tempfile.TemporaryDirectory() as t:
            root = Path(t) / "cache"
            with policy.build_cache_lock(root) as first:
                self.assertEqual(first, root)
                started = time.monotonic()
                with policy.build_cache_lock(root) as second:
                    self.assertIsNone(second, "in use: no cache, and no waiting")
                self.assertLess(time.monotonic() - started, 5)
            with policy.build_cache_lock(root) as again:
                self.assertEqual(again, root, "free once the holder is gone")
            with policy.build_cache_lock(None) as off:
                self.assertIsNone(off)

    def test_three_file_fold_plan_uses_group_base_and_only_reached_rust_binaries(self):
        """ov-1305: execute the planner with a stale remote ref and a pinned group base."""
        with tempfile.TemporaryDirectory(prefix="three-file-fold-") as temporary:
            repo = Path(temporary).resolve()
            for folder in ("scripts", ".github"):
                shutil.copytree(ROOT / folder, repo / folder)
            (repo / "Cargo.toml").write_text('[workspace]\nresolver="2"\nmembers=["crates/*"]\n')
            for folder, name, dependencies in (("web", "leaf", ""), ("consumer", "consumer", '\n[dependencies]\nleaf={path="../web"}\n'),
                                                ("unrelated", "unrelated", "")):
                root = repo / "crates" / folder
                (root / "src").mkdir(parents=True)
                (root / "Cargo.toml").write_text(f'[package]\nname="{name}"\nversion="0.1.0"\nedition="2021"\n{dependencies}')
                (root / "src/lib.rs").write_text('#[test] fn contract() {}\n')
            def git(*args):
                return subprocess.check_output(["git", "-c", "user.name=Fixture", "-c", "user.email=t@t",
                                                "-c", "commit.gpgsign=false", *args], cwd=repo, text=True).strip()
            subprocess.run(["cargo", "generate-lockfile", "--offline"], cwd=repo, check=True, capture_output=True)
            git("init", "-q")
            git("add", "scripts", ".github", "Cargo.toml", "Cargo.lock", "crates")
            git("commit", "-qm", "runner startup")
            git("update-ref", "refs/remotes/origin/main", "HEAD")
            (repo / "README.md").write_text("main advanced before folding\n")
            with (repo / "Cargo.toml").open("a") as stream:
                stream.write("# historical shared input, outside this fold\n")
            git("add", "README.md", "Cargo.toml")
            git("commit", "-qm", "actual group base")
            base = git("rev-parse", "HEAD")
            for path in ("crates/web/src/lib.rs", "README.md", "REPORT.md"):
                with (repo / path).open("a") as stream:
                    stream.write("// folded member\n")
            git("add", "crates/web/src/lib.rs", "README.md", "REPORT.md")
            git("commit", "-qm", "three folded files")
            candidates = repo / ".git/green.ndjson"
            candidates.write_text(json.dumps({"head_sha": base}) + "\n")
            env = {**os.environ, "FARCOOLER_OPERATION_BINDING": "fixture", "FARCOOLER_BASE": base,
                   "CANDIDATES": str(candidates)}
            out = subprocess.run(["bash", "scripts/landing-gate", "--dry-run"], cwd=repo, env=env, capture_output=True, text=True)
            self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
            self.assertIn(f"3 changed file(s) against {base}; jobs: wire, doc-comments, site, rust, web\n", out.stdout)
            # ov-1856: a landing check runs the changed area (leaf), not its reverse closure (consumer).
            self.assertIn("Rust coverage: the changed area only (leaf); 2 test binaries left to CI", out.stdout)
            self.assertIn("SKIP ./scripts/rust-archive.sh target/rust-tests.tar.zst  -- test archive:", out.stdout)
            # ov-1318: the installed daemon still supplies its startup base.
            # Use the daemon's exact fold-index encoding, including workspace/item.
            env.update(FARCOOLER_WORKSPACE="fixture-workspace", FARCOOLER_WORKFLOW_ITEM="group-1",
                       FARCOOLER_CANDIDATE=git("rev-parse", "HEAD"))
            receipts = repo / ".git/receipts"
            receipts.mkdir()
            env["FARCOOLER_RECEIPT"] = str(receipts / "gate.process.json")
            identity = json.dumps([env["FARCOOLER_WORKSPACE"], env["FARCOOLER_WORKFLOW_ITEM"]],
                                  separators=(",", ":")).encode()
            record = receipts / ("fold-wf1:" + hashlib.sha256(identity).hexdigest()
                                 + "-" + env["FARCOOLER_CANDIDATE"] + ".json")
            fact = {"item": env["FARCOOLER_WORKFLOW_ITEM"], "base": base,
                    "folded": env["FARCOOLER_CANDIDATE"]}
            record.write_text(json.dumps(fact))
            stale = git("rev-parse", "origin/main")
            def plan(given):
                return subprocess.run(["bash", "scripts/landing-gate", "--dry-run"], cwd=repo,
                                      env={**env, "FARCOOLER_BASE": given}, capture_output=True, text=True)
            corrected = plan(stale)
            self.assertEqual(corrected.returncode, 0, corrected.stdout + corrected.stderr)
            self.assertIn(f"3 changed file(s) against {base}; jobs: wire, doc-comments, site, rust, web\n",
                          corrected.stdout)
            self.assertIn("using fold base", corrected.stdout)
            correct = plan(base)
            self.assertEqual(correct.returncode, 0, correct.stdout + correct.stderr)
            self.assertIn(f"3 changed file(s) against {base}; jobs:", correct.stdout)
            self.assertNotIn("using fold base", correct.stdout)
            sibling = git("commit-tree", "HEAD^{tree}", "-p", stale, "-m", "unrelated sibling")
            for invalid in (None, "{bad json", {**fact, "item": "another-group"},
                            {**fact, "folded": stale}, {**fact, "base": "HEAD"},
                            {**fact, "base": "f" * 40}, {**fact, "base": sibling}):
                if invalid is None:
                    record.unlink()
                else:
                    record.write_text(invalid if isinstance(invalid, str) else json.dumps(invalid))
                fallback = plan(stale)
                self.assertEqual(fallback.returncode, 0, fallback.stdout + fallback.stderr)
                self.assertIn(f"against {stale}; jobs:", fallback.stdout)
                self.assertIn("fold base unavailable", fallback.stdout)
                self.assertIn("jobs: " + ", ".join(lane.JOBS), fallback.stdout)
            with patch.dict(os.environ, env):
                proposal = policy.rust_selection(repo, base, lambda name, path: lane.load_module(name, ROOT / "scripts" / path.name))
            self.assertEqual(proposal["packages"], ["consumer", "leaf"])
            self.assertEqual(proposal["selected_binaries"], ["consumer", "leaf"])
            self.assertEqual(proposal["skipped_binaries"], ["unrelated"])

    def test_real_affected_failure_and_unaffected_ci_failure(self):
        self.real_failure_proof(use_nextest=shutil.which("cargo-nextest") is not None)

    def test_real_failure_proof_without_optional_nextest(self):
        self.real_failure_proof(use_nextest=False)

    def real_failure_proof(self, use_nextest):
        with tempfile.TemporaryDirectory(prefix="landing-selection-") as t:
            repo = Path(t).resolve()
            (repo / "Cargo.toml").write_text('[workspace]\nresolver="2"\nmembers=["leaf","consumer","unrelated"]\n')
            for name in ("leaf", "consumer", "unrelated"):
                (repo / name / "src").mkdir(parents=True)
                dep = '\n[dependencies]\nleaf={path="../leaf"}\n' if name == "consumer" else ""
                (repo / name / "Cargo.toml").write_text(f'[package]\nname="{name}"\nversion="0.1.0"\nedition="2021"\n{dep}')
                (repo / name / "src/lib.rs").write_text('#[test] fn contract() {}\n')
            def git(*args):
                return subprocess.run(["git", "-c", "commit.gpgsign=false", "-c", "user.name=Test",
                                       "-c", "user.email=t@t", *args], cwd=repo, capture_output=True, text=True, check=True).stdout.strip()
            subprocess.run(["cargo", "generate-lockfile", "--offline"], cwd=repo, check=True, capture_output=True)
            git("init", "-q")
            git("add", "Cargo.toml", "Cargo.lock", "leaf", "consumer", "unrelated")
            git("commit", "-qm", "green base")
            green = git("rev-parse", "HEAD")
            (repo / "leaf/src/lib.rs").write_text('// changed\n#[test] fn contract() {}\n')
            git("add", "leaf/src/lib.rs")
            git("commit", "-qm", "leaf change")
            candidates = repo / ".git/green.ndjson"
            candidates.write_text(json.dumps({"head_sha": green}) + "\n")
            # Use the real selector while loading its code from this checkout.
            def loader(name, path):
                return lane.load_module(name, ROOT / "scripts" / path.name)
            with patch.dict(os.environ, {"CANDIDATES": str(candidates)}):
                proposal = policy.rust_selection(repo, "HEAD", loader)
                self.assertFalse(proposal["full"])
                self.assertEqual(proposal["packages"], ["consumer", "leaf"])
                # Unknown untracked inputs must not disappear from the plan.
                (repo / "unknown").write_text("input")
                self.assertTrue(policy.rust_selection(repo, "HEAD", loader)["full"])
                (repo / "unknown").unlink()
                # Missing green evidence is full, never an arbitrary --base.
                candidates.write_text("")
                self.assertTrue(policy.rust_selection(repo, "HEAD", loader)["full"])
            (repo / ".config").mkdir()
            (repo / ".config/nextest.toml").write_text('[profile.gate]\nfail-fast=false\n')
            def gate(full=False):
                step = lane.Step("rust", "Full Rust workspace (local)",
                    './scripts/test-leak-check.py -- ./scripts/tmux-leak-check.py -- cargo nextest run --offline --profile gate --no-fail-fast --archive-file target/rust-tests.tar.zst\n')
                # Match CI's shape; offline is configured in env instead.
                step.run = step.run.replace("run --offline", "run")
                plans = {"rust": [step]}
                policy.apply(plans, {**proposal, "full": full})
                # This temporary Cargo workspace has no repository wrappers.
                step.run = step.run.replace("./scripts/test-leak-check.py -- ./scripts/tmux-leak-check.py -- ", "", 1)
                # No archive in this scratch workspace: run the same selection live.
                step.run = step.run.replace(" --archive-file target/rust-tests.tar.zst", "", 1)
                if not use_nextest:
                    # The wire job has Cargo but does not install nextest.
                    # Still exercise real filtered/workspace failures there;
                    # Rust-equipped local gates also exercise the exact
                    # production nextest command above.
                    step.run = "cargo test --no-fail-fast"
                    step.run += (" --workspace" if full else
                                 "".join(" -p " + p for p in proposal["packages"]))
                    step.run += "\n"
                tmp = repo / ".git/run"
                tmp.mkdir(exist_ok=True)
                env = dict(os.environ, CARGO_NET_OFFLINE="true")
                result = lane.run_step_safely(step, repo, env, tmp, tmp)
                return result[3], result[5]
            (repo / "consumer/src/lib.rs").write_text('#[test] fn planted_affected() { panic!("affected"); }\n')
            ok, output = gate()
            self.assertFalse(ok, output)
            self.assertIn("planted_affected", output)
            (repo / "consumer/src/lib.rs").write_text('#[test] fn contract() {}\n')
            (repo / "unrelated/src/lib.rs").write_text('#[test] fn planted_unaffected() { panic!("unaffected"); }\n')
            self.assertTrue(gate()[0])
            ok, output = gate(full=True)
            self.assertFalse(ok, output)
            self.assertIn("planted_unaffected", output)
            print("plant proof: affected selected gate FAIL; unaffected selected PASS; CI full workspace FAIL")


class ParallelSelfTests(unittest.TestCase):
    """ov-1876: a landing check runs the gate's own self-tests side by side, at most WORKERS tests at once."""

    def full_plan(self):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1876-plan"), "HEAD")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        return {job: lane.steps_for(job, workflows, ctx) for job in ("wire", "rust")}

    def test_every_self_test_leaves_its_job_once_and_none_is_lost(self):
        plans = self.full_plan()
        quick, plans = policy.split_quick(plans, ["wire", "rust"], "HEAD", lane.Step, typeshare_ready=True, review=False)
        self.assertFalse({s.run.strip() for steps in quick.values() for s in steps} & gate_self_tests.commands())
        jobs = gate_self_tests.take(plans, ["wire", "rust"], Path("/slots"))
        left = {s.run.strip() for steps in plans.values() for s in steps if not s.skip}
        self.assertFalse(left & gate_self_tests.commands())
        ran = [s.run.strip() for steps in jobs.values() for s in steps]
        for command in gate_self_tests.commands() - {*gate_self_tests.TWICE, gate_self_tests.LIFETIME}:
            self.assertEqual(ran.count(command), 1, command)
        twice = [s for s in plans["wire"] if s.run.strip() in gate_self_tests.TWICE]
        self.assertEqual([s.skip for s in twice], [gate_self_tests.IN_LIFETIME] * 3)
        self.assertIn([sys.executable, str(ROOT / gate_self_tests.GATE.split()[1])],
                      [argv for _, argv in gate_self_tests.self_test_parts(ROOT)])
        # Splitting the lifetime test leaves out none of its cases, and its first is the skipped command.
        spec = importlib.util.spec_from_file_location("lifetime", ROOT / "scripts/lane-gate-lifetime-test.py")
        lifetime = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(lifetime)
        cases = [".".join(t.id().split(".")[-2:]) for suite in unittest.defaultTestLoader.loadTestsFromModule(lifetime) for t in suite]
        self.assertEqual(sorted(cases), sorted(gate_self_tests.LIFETIME_CASES))
        self.assertEqual(sorted(r for r in ran if r.startswith(gate_self_tests.LIFETIME)),
                         sorted(f"{gate_self_tests.LIFETIME} {case}" for case in cases))
        # A step that starts several tests passes the places on; any other takes one, and passes none.
        for [step] in jobs.values():
            whole = step.run.strip() == f"{gate_self_tests.LIFETIME} {gate_self_tests.LIFETIME_WHOLE}"
            self.assertEqual((step.slots is None, gate_self_tests.SLOTS_ENV in step.env, gate_self_tests.SCARCE_ENV in step.env),
                             (whole,) * 3, step.run)

    def test_the_whole_self_test_runs_alone_when_the_lifetime_test_does_not(self):
        plan = {"wire": [lane.Step("wire", "", gate_self_tests.LANE + "\n"),
                         lane.Step("wire", "", gate_self_tests.LIFETIME + "\n", skip="unread"),
                         lane.Step("wire", "", "true\n")]}
        jobs = gate_self_tests.take(plan, ["wire"], Path("/slots"))
        self.assertEqual(list(jobs), ["self-test-lane-gate"])
        self.assertEqual([s.run for s in plan["wire"]], [gate_self_tests.LIFETIME + "\n", "true\n"])

    def test_a_review_leaves_the_slow_self_tests_to_the_landing_check(self):
        quick, _ = policy.split_quick(self.full_plan(), ["wire", "rust"], "HEAD", lane.Step, typeshare_ready=True, review=True)
        self.assertFalse({s.run.strip() for steps in quick.values() for s in steps} & gate_self_tests.commands())

    def test_nested_tests_share_one_limit(self):
        with tempfile.TemporaryDirectory() as t:
            log = Path(t) / "log"
            slots = gate_self_tests.make_slots(Path(t) / "slots")
            script = ("import os, sys, time; f = open(sys.argv[1], 'a', buffering=1); f.write('+\\n'); time.sleep(.3); "
                      "f.write('-\\n'); sys.exit(os.environ.get('FC_SELF_TEST_SLOTS') is not None)")
            parts = [(str(n), [sys.executable, "-c", script, str(log)]) for n in range(5)]
            with patch.dict(os.environ, {gate_self_tests.SLOTS_ENV: str(slots)}), contextlib.redirect_stdout(io.StringIO()), \
                    ThreadPoolExecutor(2) as pool:
                codes = [f.result() for f in [pool.submit(gate_self_tests.run_parts, parts) for _ in range(2)]]
            self.assertEqual(codes, [0, 0], "and no test is handed the places its caller shares")
            running = most = 0
            for line in log.read_text().split():
                running += 1 if line == "+" else -1
                most = max(most, running)
            self.assertEqual((running, most), (0, gate_self_tests.WORKERS))

    def test_a_failed_part_fails_the_self_test_both_ways(self):
        with tempfile.TemporaryDirectory() as t:
            slots = gate_self_tests.make_slots(Path(t) / "slots")
            mark = Path(t) / "ran"
            parts = [("bad", ["sh", "-c", "echo planted; exit 7"]), ("good", ["touch", str(mark)])]
            for env, after in (({}, False), ({gate_self_tests.SLOTS_ENV: str(slots)}, True)):
                mark.unlink(missing_ok=True)
                with patch.dict(os.environ, env), contextlib.redirect_stdout(io.StringIO()) as out:
                    self.assertEqual(gate_self_tests.run_parts(parts), 7)
                self.assertEqual(mark.exists(), after)
            self.assertIn("planted", out.getvalue())

    def test_a_part_still_queued_at_a_failure_still_runs(self):
        # Under load a part can still be queued when the first fails; leaving a map there cancelled it.
        with tempfile.TemporaryDirectory() as t:
            slots = gate_self_tests.make_slots(Path(t) / "slots")
            mark = Path(t) / "ran"
            parts = [("bad", ["sh", "-c", "exit 7"]), ("good", ["touch", str(mark)])]

            class Lazy(concurrent.futures.Executor):
                """Starts a part only when its result is asked for: a worker that has not yet picked it up."""
                def __init__(self, _workers):
                    pass

                def submit(self, fn, *args):
                    future = concurrent.futures.Future()
                    asked = future.result

                    def result(timeout=None):
                        if future.set_running_or_notify_cancel():
                            future.set_result(fn(*args))
                        return asked(timeout)
                    future.result = result
                    return future
            with patch.dict(os.environ, {gate_self_tests.SLOTS_ENV: str(slots)}), \
                    patch.object(gate_self_tests, "ThreadPoolExecutor", Lazy), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(gate_self_tests.run_parts(parts), 7)
            self.assertTrue(mark.exists())

    def test_a_stopped_gate_starts_no_waiting_self_test(self):
        with tempfile.TemporaryDirectory() as t:
            slots = gate_self_tests.make_slots(Path(t) / "slots")
            with contextlib.ExitStack() as held:
                for _ in range(gate_self_tests.WORKERS):
                    self.assertTrue(held.enter_context(gate_self_tests.slot(slots)))
                with gate_self_tests.slot(slots, iter([False, False, True]).__next__) as admitted:
                    self.assertFalse(admitted)
            with gate_self_tests.slot(slots) as admitted:
                self.assertTrue(admitted, "a place comes back when its holder ends")

    def test_a_failing_self_test_fails_the_gate_and_a_whole_one_reaches_the_places(self):
        plans = {"wire": [lane.Step("wire", "", "./scripts/gh-download-test.sh\n"),
                          lane.Step("wire", "", gate_self_tests.FIXTURE + "\n")]}
        with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(io.StringIO()):
            t = Path(t)
            (t / "repo/scripts").mkdir(parents=True)
            subprocess.run(["git", "init", "-q", str(t / "repo")], check=True)
            (t / "repo/scripts/gh-download-test.sh").write_text("#!/bin/sh\nexit 3\n")
            (t / "repo/scripts/gh-download-test.sh").chmod(0o755)
            (t / "repo/scripts/gate-test-fixture-test.py").write_text(
                f"import os, sys\nsys.exit(len(os.listdir(os.environ['{gate_self_tests.SLOTS_ENV}'])) != {gate_self_tests.WORKERS})\n")
            rows = []
            args = argparse.Namespace(workers=1, strict_leaks=False, no_load_wait=True, landing=True, fail_fast=False)
            self.assertTrue(policy.run(["wire"], plans, rows, t / "repo", t, lane.make_ctx(t / "repo", t, "HEAD"), t, args, lane.run_one_job))
        failed = {r[:2]: r[2] for r in rows}[("self-test-gh-download-test", "./scripts/gh-download-test.sh")]
        self.assertTrue(failed.startswith("FAIL (exit 3); failed again on a rerun, log "), failed)
        # The families' total fails too, and must not hide that only a self-test did (ov-2220).
        self.assertIn("gh-download-test.sh", lane.self_tests_held(rows))
        self.assertIn(("self-test-gate-test-fixture-test", gate_self_tests.FIXTURE, "pass"), [r[:3] for r in rows])


class LandingNarrowingTests(unittest.TestCase):
    """ov-1862: a landing check's web vitest files and apple-check.sh follow the change."""

    def web(self, *paths, status="M"):
        return policy.web_test_selection(ROOT, [(status, p) for p in paths], lane.load_module)[0]

    def test_a_web_source_change_hands_vitest_only_that_path(self):
        self.assertEqual(self.web("services/web/src/client/plan-list.ts"),
                         {"related": ["services/web/src/client/plan-list.ts"], "needs": False})
        self.assertEqual(self.web("docs/a.md", "README.md", "services/relay/src/index.ts",
                                  "scripts/copy-lint.py"), {"related": [], "needs": False})

    def test_shared_config_setup_removals_and_unknown_paths_run_the_whole_suite(self):
        for path in policy.WEB_TESTS_ALL:
            with self.subTest(path=path):
                self.assertIsNone(self.web(path + "x.mjs" if path.endswith("/") else path))
        self.assertIsNone(self.web("services/web/src/client/plan-list.ts", status="D"))
        self.assertIsNone(self.web("test/fixtures/plan.json", status="D"))
        for path in ("Makefile", "services/web/new.config.js", "scripts/lane-gate.py"):
            with self.subTest(path=path):
                self.assertIsNone(self.web(path))
        self.assertIsNone(self.web(), "no changed file is unsure")

    def test_the_needs_tests_all_run_for_rust_the_presenter_is_built_from(self):
        for path in ("crates/client/src/lib.rs", "crates/core/src/lib.rs", "Cargo.lock"):
            with self.subTest(path=path):
                self.assertTrue(self.web(path)["needs"])
        # The daemon is a dev-dependency of the client crate: plan_view_bin links none of it.
        self.assertFalse(self.web("crates/daemon/src/lib.rs")["needs"])
        self.assertTrue(self.web("services/web/src/client/needs-present.ts")["needs"], "setup imports it")

    def test_the_android_apps_list_relates_to_the_worker_that_serves_it(self):
        # ov-1965: assetlinks.ts imports proto/android-apps.json, which the runner's Rust reads too.
        self.assertIn("proto/android-apps.json", self.web("proto/android-apps.json")["related"])

    def test_raw_imports_add_the_importing_test(self):
        self.assertIn("services/web/test/reconnect.test.ts", self.web("services/web/src/client/app.ts")["related"])
        self.assertEqual(self.web("services/site/wrangler.toml")["related"], ["services/web/test/config.test.ts"])

    def test_only_the_landing_plan_web_npm_test_carries_the_selection(self):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1862-plan"), "HEAD")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        steps = lane.steps_for("web", workflows, ctx)
        self.assertFalse(any(policy.WEB_TESTS_ENV in s.env for s in steps), "CI's steps set nothing")
        policy.select_web_tests(steps, ROOT, [("M", "services/web/src/client/plan-list.ts")], lane.load_module)
        carried = [s for s in steps if policy.WEB_TESTS_ENV in s.env]
        self.assertEqual([s.cwd for s in carried], ["services/web", "services/web"])
        # The stories' check, after web-tests since it is CI's own job (ov-2015), takes the same selection, and
        # narrows to the story files that read it (ov-1919).
        self.assertIn("--suite web -- npm test", carried[0].run)
        self.assertTrue(carried[1].run.strip().startswith(policy.STORIES_CHECK))

    def test_apple_check_runs_for_apple_facing_files_alone(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            def git(*args):
                subprocess.run(["git", "-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t",
                                "-c", "commit.gpgsign=false", *args], check=True, capture_output=True)
            files = {"a/src/plain.rs": "pub fn a() {}\n",
                     "a/src/unix.rs": "#[cfg(unix)]\npub fn u() {}\n",
                     "a/src/gated.rs": "#[cfg(target_os = \"linux\")]\npub fn g() {}\n",
                     "a/src/lib.rs": "#[cfg(target_os = \"macos\")]\nmod events;\nmod plain;\n",
                     "a/src/events.rs": "pub fn e() {}\n"}
            git("init", "-q")
            for name, text in files.items():
                (repo / name).parent.mkdir(parents=True, exist_ok=True)
                (repo / name).write_text(text)
            git("add", "-A")
            git("commit", "-qm", "base")
            def facing(path, status="M"):
                return policy.apple_facing(repo, [(status, path)], "HEAD")
            self.assertIsNone(facing("a/src/plain.rs"))
            self.assertIsNone(facing("a/src/unix.rs"), "Linux and macOS both take cfg(unix)")
            self.assertIsNone(facing("services/web/src/client/plan-list.ts"))
            for path in ("a/src/gated.rs", "a/src/events.rs", "a/Cargo.toml", "Cargo.lock", "rust-toolchain",
                         "a/build.rs", "scripts/apple-check.sh", ".github/workflows/ci.yml",
                         "a/src/macos/new.rs"):
                with self.subTest(path=path):
                    self.assertEqual(facing(path), path)
            (repo / "a/src/plain.rs").write_text("pub fn a() { unsafe { libc::prctl(1) }; }\n")
            self.assertEqual(facing("a/src/plain.rs"), "a/src/plain.rs", "the text after the change")
            (repo / "a/src/gated.rs").write_text("pub fn g() {}\n")
            self.assertEqual(facing("a/src/gated.rs"), "a/src/gated.rs", "the text before it")
            (repo / "a/src/gated.rs").unlink()
            self.assertEqual(facing("a/src/gated.rs", "D"), "a/src/gated.rs")
            self.assertEqual(policy.apple_facing(repo, [], "HEAD"), "", "no changed file is unsure")
            def step():
                return lane.Step("rust", "apple", "./scripts/apple-check.sh\n")
            kept, skipped = step(), step()
            policy.select_apple_check([kept], repo, [("M", "Cargo.lock")], "HEAD")
            policy.select_apple_check([skipped], repo, [("M", "a/src/unix.rs")], "HEAD")
            self.assertEqual((kept.skip, skipped.skip), (None, policy.APPLE_SKIP))


class DaemonLandingTests(unittest.TestCase):
    """ov-1867: a daemon change's landing check runs what it can reach, from dependencies already compiled."""

    def crate(self, tmp, files):
        base = {"src/lib.rs": "pub mod big;\npub mod clock;\nmod engine;\n#[cfg(test)]\n#[path = \"odd_name.rs\"]\nmod clock_tests;\n",
                "src/big.rs": "mod inner;\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn direct() {}\n}\n",
                "src/big/inner.rs": "#[test]\nfn t() {}\n" * (policy_area.SUBTREE_TESTS + 1),
                "src/clock.rs": "pub fn now() {}\n",
                "src/odd_name.rs": "#[test]\nfn ticks() {}\n",
                "src/engine.rs": "fn f() { crate::clock::now() }\n#[tokio::test]\nasync fn t() {}\n",
                "src/main.rs": "fn main() {}\n",
                "tests/it/main.rs": "mod common;\nmod other;\nmod rpc_over_socket;\nmod uses_clock;\n",
                "tests/it/rpc_over_socket.rs": "", "tests/it/uses_clock.rs": "use farcooler_daemon::clock::now;\n",
                "tests/it/other.rs": "use crate::common;\n", "tests/it/common/mod.rs": "", "Cargo.toml": ""}
        for name, text in {**base, **files}.items():
            path = Path(tmp) / "crates/daemon" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)

    def select(self, *paths, status="M", files=(), times=None):
        with tempfile.TemporaryDirectory() as tmp:
            self.crate(tmp, dict(files))
            for name, apart in times or {}:  # a test counts only where its file still has it
                first, _, test = name.partition("::")
                file = Path(tmp) / "crates/daemon" / ("tests/it" if apart else "src") / f"{ {'clock_tests': 'odd_name'}.get(first, first)}.rs"
                if file.is_file():
                    with file.open("a") as out:
                        out.write(f"// {test.rpartition('::')[2]}\n")
            return policy_area.select(Path(tmp), "farcooler-daemon", [(status, f"crates/daemon/{p}") for p in paths], times)

    def test_a_changed_module_selects_itself_its_tests_and_who_names_it(self):
        chosen = self.select("src/clock.rs")
        self.assertEqual(chosen["modules"], ["clock", "clock_tests", "engine"], "#[path] and x_tests included")
        self.assertEqual(chosen["tests"], ["rpc_over_socket", "uses_clock"])
        self.assertEqual(chosen["targets"], ["--lib", "--test", "it"])
        self.assertEqual(chosen["filter"], "not (kind(lib) | kind(test)) | (kind(test) & test(/^(rpc_over_socket|uses_clock)::/))"
                                           " | (kind(lib) & (test(/^clock::/) | test(/^clock_tests::/)"
                                           " | (test(/^engine::/))))")

    def test_a_large_module_runs_its_own_tests_and_says_what_it_left(self):
        chosen = self.select("src/big.rs")
        self.assertIn("(test(/^big::/) - test(/^big::(inner)::/))", chosen["filter"])
        self.assertIn("tests below it", chosen["left"][0])

    def test_a_name_everything_uses_is_left_to_ci(self):
        users = {f"src/u{n}.rs": "use crate::clock;\n#[test]\nfn t() {}\n" for n in range(policy_area.DEPENDENTS + 1)}
        users["src/lib.rs"] = "pub mod clock;\n" + "".join(f"mod u{n};\n" for n in range(policy_area.DEPENDENTS + 1))
        chosen = self.select("src/clock.rs", files=users.items())
        self.assertEqual(chosen["modules"], ["clock"])
        self.assertIn("named by 9 modules", chosen["left"][0])

    def test_integration_tests_helpers_binaries_and_words(self):
        self.assertEqual(self.select("tests/it/other.rs")["tests"], ["other", "rpc_over_socket"])
        self.assertEqual(self.select("tests/it/other.rs")["targets"], ["--test", "it"])
        self.assertIn("other", self.select("tests/it/common/mod.rs")["tests"])
        self.assertEqual(self.select("tests/it/main.rs")["tests"], ["rpc_over_socket"])
        self.assertIn("--bins", self.select("src/main.rs")["targets"])
        self.assertEqual(self.select("README.md", "src/lib.rs")["tests"], ["rpc_over_socket"])

    def test_what_it_cannot_place_is_named_and_left_to_ci(self):
        for path in ("Cargo.toml", "build.rs", "src/unreached.rs", "fixtures/unnamed.json", "tests/apart.rs"):
            with self.subTest(path=path):
                chosen = self.select(path, "src/clock.rs")
                self.assertEqual(chosen["left"], [f"crates/daemon/{path}: which tests it reaches is not known"])
                self.assertEqual(chosen["modules"], ["clock", "clock_tests", "engine"], "the rest of the change still selects")
        self.assertEqual(self.select("Cargo.toml")["tests"], ["rpc_over_socket"])
        self.assertEqual(self.select("src/gone.rs", status="D")["left"], [], "its `mod` line is in the change")
        self.assertIn("engine", self.select("fixtures/named.json", files={
            "src/engine.rs": 'const F: &str = include_str!("../fixtures/named.json");\n#[test]\nfn t() {}\n'}.items())["modules"])

    def test_a_removed_file_runs_the_tests_that_still_open_it(self):
        """What reads a file at run time compiles without it: only its tests fail."""
        files = {"src/engine.rs": 'const F: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/agent.pl");\n#[test]\nfn t() {}\n',
                 "tests/it/opens.rs": 'const F: &str = "tests/fixtures/agent.pl";\n#[test]\nfn t() {}\n'}.items()
        for status in ("M", "D"):
            with self.subTest(status=status):
                chosen = self.select("tests/fixtures/agent.pl", status=status, files=files)
                self.assertIn("engine", chosen["modules"])
                self.assertEqual((chosen["tests"], chosen["left"]), (["opens", "rpc_over_socket"], []))
        gone = self.select("src/gone.pl", status="D")
        self.assertEqual((gone["modules"], gone["left"]),
                         ([], ["crates/daemon/src/gone.pl: which tests it reaches is not known"]), "never in silence")
        # On this tree: both open it by a path they put together.
        real = policy_area.select(ROOT, "farcooler-daemon", [("D", "crates/daemon/tests/fixtures/fake-claude.pl")])
        self.assertLessEqual({"claude_login_renewal::tests", "claude_sign_in::tests"}, set(real["modules"]))

    def test_a_long_test_runs_only_for_its_own_file(self):
        times = {("engine::t", False): 45.0, ("uses_clock::waits", True): 20.0, ("inner::other", False): 30.0,
                 ("clock_tests::ticks", False): 2.0, ("engine::tests::inline", False): 11.0}
        chosen = self.select("src/clock.rs", times=times)
        self.assertIn("| (test(/^engine::/))) - (test(/^engine::(t)$/) | test(/^engine::tests::(inline)$/)))", chosen["filter"])
        self.assertIn("test(/^(rpc_over_socket|uses_clock)::/) - (test(/^uses_clock::(waits)$/)))", chosen["filter"])
        self.assertEqual(chosen["spared"], ["engine::t", "engine::tests::inline", "uses_clock::waits"])
        for path in ("src/engine.rs", "tests/it/uses_clock.rs"):
            self.assertEqual(self.select(path, times=times)["spared"], [], path)

    def test_the_time_limit_keeps_the_changed_files_tests_and_the_shortest(self):
        limit = policy_area.TEST_SECONDS
        times = {("engine::own_long", False): limit * 0.6, ("engine::own_longer", False): limit * 0.7, ("engine::own", False): 1.0,
                 ("rpc_over_socket::smoke", True): 1.0, ("gone::renamed", False): 1.0}
        self.assertEqual(self.select("src/engine.rs", times=times)["spared"], ["engine::own_longer"])
        times = {**{(f"engine::t{n}", False): 9.0 for n in range(40)}, ("clock_tests::ticks", False): 5.0}
        chosen = self.select("src/odd_name.rs", "src/clock.rs", times=times)
        self.assertEqual(len(chosen["spared"]), 40 - int((limit - 5) // 9))
        self.assertNotIn("clock_tests::ticks", chosen["spared"])
        self.assertNotIn("engine::new", chosen["filter"], "a test with no known time always runs")

    ENGINE = {"src/lib.rs": "mod workflow_runtime;\n",
              "src/workflow_runtime.rs": "mod review;\nmod step;\nmod wire;\nmod apart;\nmod late;\npub struct Runtime;\n",
              "src/workflow_runtime/review.rs": "impl Runtime {\n    pub(super) fn review_base(&self) {}\n}\n",
              "src/workflow_runtime/step.rs": "impl Runtime {\n    pub(super) async fn pump(&self) { self.review_base() }\n}\n",
              # Neither names review.rs: one calls pump(), whose step does, and the other only mentions it.
              "src/workflow_runtime/wire.rs": "#[test]\nfn reopens() { runtime.pump() }\n#[test]\nfn slow() { runtime.pump() }\n",
              "src/workflow_runtime/late.rs": "#[test]\nfn asks() { runtime.review_base() }\n",
              "src/workflow_runtime/apart.rs": "#[test]\nfn alone() {} // not review_base\n"}

    def engine(self, times=None, limit=None):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(policy_area, "ENGINE_SECONDS", limit or policy_area.ENGINE_SECONDS):
            self.crate(tmp, self.ENGINE)
            return policy_area.select(Path(tmp), "farcooler-daemon",
                                      [("M", "crates/daemon/src/workflow_runtime/review.rs")], times)

    def test_an_engine_change_runs_the_tests_of_what_uses_it(self):
        """ov-2124: through a method, two modules away, and nothing for a module that doesn't use it."""
        chosen = self.engine()
        self.assertLessEqual({"workflow_runtime::late", "workflow_runtime::wire"}, set(chosen["modules"]))
        self.assertNotIn("workflow_runtime::apart", chosen["modules"])
        self.assertIn("workflow_runtime: nothing seen in these uses the change: workflow_runtime::apart", chosen["left"])

    def test_an_engine_changes_tests_have_their_own_limit_and_the_nearest_go_first(self):
        far, near = ("workflow_runtime::wire::reopens", False), ("workflow_runtime::late::asks", False)
        slow, moved = ("workflow_runtime::wire::slow", False), ("workflow_runtime::before_a_move::asks", False)
        times = {far: 5.0, near: 9.0, slow: policy_area.LONG_SECONDS + 1, moved: 0.1}
        self.assertEqual(self.engine(times)["spared"], [slow[0]])
        self.assertEqual(self.engine(times, 9)["spared"], [far[0], slow[0]], "a moved test's old name takes no time")

    def test_the_modules_that_use_a_change_get_equal_shares_of_the_time(self):
        """By time alone, the longest test of a small module lost to the short ones of a big one, and to noise."""
        small = {("workflow_runtime::late::asks", False): 6.0}
        big = {(f"workflow_runtime::wire::t{n}", False): 4.0 for n in range(5)}
        steps = lambda test, apart: 1
        left = policy_area.over_budget({**small, **big}, steps, 15, lambda test: test.rpartition("::")[0])
        self.assertEqual(sorted(left), [(f"workflow_runtime::wire::t{n}", False) for n in (2, 3, 4)])
        self.assertIn(*small, policy_area.over_budget({**small, **big}, steps, 15))

    def test_ov_1787s_change_runs_the_test_it_broke(self):
        """The real tree, with the test's recorded time beside others as long. Main was red for an hour (ov-2122)."""
        lost = "workflow_runtime::wire::wire_commands::tests::workflow_owner_can_resolve_a_lost_review_cancellation_then_reopen"
        paths = ("coding/coding_execute", "coding/coding_verbs", "coding/review_agent", "coding/ticket_brief",
                 "coding/waiting_join", "landing/coding_landing", "landing/coding_remote_tests")
        chosen = policy_area.select(ROOT, "farcooler-daemon", [("M", f"crates/daemon/src/workflow_runtime/{p}.rs") for p in paths],
                                    {(lost, False): 2.5})
        self.assertIn(lost.partition("::tests")[0], chosen["modules"])
        self.assertIn(f"test(/^{lost.partition('::tests')[0]}::/)", chosen["filter"])
        self.assertEqual(chosen["spared"], [])

    def test_a_very_wide_change_keeps_its_filter_within_one_argument(self):
        """The step is one argument of `bash -c`, which Linux caps at 128 KiB: 248 KB of names could not start."""
        names = [f"m{n}" for n in range(30)]
        files = {"src/lib.rs": "".join(f"mod {n};\n" for n in names), **{f"src/{n}.rs": "#[test]\nfn t() {}\n" for n in names}}
        times = {(f"{n}::{'long_name_' * 8}{i}", False): 11.0 for n in names[1:] for i in range(60)}
        times |= {("m0::short", False): 0.1, ("m1::short", False): 0.1, ("m1::below::apart", False): 0.1,
                  **{(f"rpc_over_socket::{'smoke_' * 20}{i}", True): 11.0 for i in range(90)}}
        chosen = self.select(*(f"src/{n}.rs" for n in names), files=files.items(), times=times)
        self.assertLessEqual(len(chosen["filter"]), policy_area.FILTER_BYTES)
        area = {"packages": ["farcooler-daemon"], "narrowed": {"farcooler-daemon": chosen}, "selected_binaries": []}
        command = policy.area_together(area)
        subprocess.run(["bash", "-e", "-c", f": {command}"], check=True)
        dropped = {line.split(":")[0] for line in chosen["left"] if "none of its own tests run" in line}
        self.assertTrue(dropped)
        self.assertLess(len(dropped), len(names) - 1, "no more modules than it takes")
        self.assertNotIn("rpc_over_socket", dropped, "the smoke test always runs")
        self.assertNotIn("m0::short", chosen["spared"])
        # A module left out whole takes its short tests too, and they are named; the modules below it still run.
        self.assertEqual("m1::short" in chosen["spared"], "m1" in dropped)
        self.assertNotIn("m1::below::apart", chosen["spared"])
        for name in dropped:
            self.assertIn(f"test(/^{name}::[^:]+$/)", chosen["filter"])

    def test_times_come_from_the_logs_of_recent_landing_checks(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / f"tree-wf1-{'a' * 64}"
            repo.mkdir()
            def log(name, age, *lines):
                path = Path(tmp) / f"output-wf1-{name}/rust-1.log"
                path.parent.mkdir()
                path.write_text("\n".join(lines) + "\n")
                when = time.time() - age * 86400
                os.utime(path, (when, when))
            log("old", 20, "        PASS [  99.000s] (1/1) farcooler-daemon a::forgotten")
            log("last", 2, "        PASS [  45.000s] (1/3) farcooler-daemon a::faster_now",
                "        PASS [  12.500s] (2/3) farcooler-daemon::it b::c", "        PASS [  60.000s] (3/3) farcooler-store c::other")
            log("engine", 20, "        PASS [  61.000s] (1/1) farcooler-daemon workflow_runtime::a::long")
            log("this", 1, "        PASS [   0.500s] ( 1/22) farcooler-daemon a::faster_now")
            self.assertEqual(policy_area.test_times(repo, "farcooler-daemon"),
                             {("a::faster_now", False): 0.5, ("b::c", True): 12.5, ("workflow_runtime::a::long", False): 61.0})
            self.assertEqual(policy_area.test_times(ROOT, "farcooler-daemon"), {}, "not a landing tree")

    def test_every_daemon_source_file_has_a_module(self):
        """A file the walk misses selects no test: only binaries may."""
        source = ROOT / "crates/daemon/src"
        missed = set(source.rglob("*.rs")) - set(policy_area.module_files(source))
        self.assertEqual({p.relative_to(source).parts[0] for p in missed} - {"bin", "main.rs"}, set())

    def test_the_landing_command_narrows_the_daemon_and_runs_other_crates_whole(self):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1867-plan"), "HEAD")
        steps = lane.steps_for("rust", {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}, ctx)
        step = next(s for s in steps if s.name == "Full Rust workspace (local)")
        chosen = {"targets": ["--lib"], "filter": "test(/^clock::/)", "modules": ["clock"], "tests": [], "left": []}
        policy.apply_rust("rust", step, {"full": False, "area": True, "packages": ["farcooler-daemon", "farcooler-vt"],
                                         "narrowed": {"farcooler-daemon": chosen}})
        runs = [line for line in step.run.splitlines() if "cargo nextest run" in line]
        self.assertEqual(len(runs), 2, "farcooler-vt's test binaries are not named, so it runs apart")
        self.assertTrue(runs[0].endswith(" --no-tests=warn -p farcooler-vt"), runs[0])
        self.assertTrue(runs[1].endswith(" --no-tests=warn -p farcooler-daemon --lib -E 'test(/^clock::/)'"), runs[1])
        self.assertTrue(all(run.startswith("./scripts/test-leak-check.py -- ") for run in runs))

    def test_the_web_job_is_skipped_only_when_nothing_reaches_it(self):
        def unreached(*paths):
            return policy.web_unreached(ROOT, [("M", p) for p in paths], lane.load_module)
        self.assertTrue(unreached("crates/daemon/src/rpc.rs", "docs/a.md", "reports/x.md"))
        for path in ("crates/client/src/lib.rs", "crates/core/src/lib.rs", "crates/web/src/lib.rs", "Cargo.lock",
                     "services/web/src/client/app.ts", "scripts/landing_policy.py", ".github/workflows/ci.yml",
                     "scripts/new-unknown.py", "proto/farcooler.proto",
                     # ov-1965: crates/web's tests include_str! these, outside any crate.
                     "services/native/test/fixtures/android-signin.json", "services/native/test/fixtures/ios-signin.json", "services/relay/test/fixtures/passkey-proof.json"):
            with self.subTest(path=path):
                self.assertFalse(unreached("crates/daemon/src/rpc.rs", path))
        self.assertFalse(policy.web_unreached(ROOT, [], lane.load_module), "no changed file is unsure")

    def test_landing_alone_skips_the_self_tests_a_daemon_edit_cannot_reach(self):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1867-plan"), "HEAD")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        def runs(*paths, status="M"):
            plans = {job: lane.steps_for(job, workflows, ctx) for job in ("wire", "rust")}
            policy.select_landing_self_tests(plans, [(status, p) for p in paths])
            return {s.run.strip() for steps in plans.values() for s in steps if not s.skip}
        gate, leak = "python3 scripts/landing-gate-test.py", "./scripts/test-leak-check.py --self-test"
        daemon = runs("crates/daemon/src/lib.rs", "crates/daemon/src/watch.rs")
        self.assertFalse(daemon & ({gate} | set(policy.LANDING_SELF_TESTS)))
        self.assertNotIn(gate, runs("crates/daemon/src/rpc.rs"))
        self.assertIn(gate, runs("crates/daemon/src/rpc.rs", status="D"))
        self.assertIn(gate, runs("crates/daemon/src/rpc.rs", "scripts/lane-gate.py"))
        self.assertLessEqual(set(policy.LANDING_SELF_TESTS), runs("scripts/process_guard.py"))
        self.assertIn(leak, runs("scripts/gate-flaky.py"))
        self.assertIn(leak, runs("Makefile"), "an unknown path runs them")
        # ov-1876: no wire self-test reads these, so a landing check runs none; only what reads them, if anything.
        slow = set(policy.SELF_TESTS) | set(policy.LANDING_SELF_TESTS)
        for path in policy.LANDING_UNREAD:
            self.assertFalse(runs("crates/daemon/src/watch.rs", path) & (slow - {"python3 scripts/rust-select-test.py"}), path)
            self.assertLessEqual(set(policy.SELF_TESTS), runs(path, status="D"), path)
            self.assertEqual(policy.skipped_self_tests([("M", path)]), "", f"CI runs them all for {path}")
        self.assertIn(policy.QUARANTINE_TEST, runs(".config/nextest.toml"))
        # CI's own skip list still counts the daemon's lib.rs as read.
        self.assertNotIn("landing-gate-test.py", policy.skipped_self_tests([("M", "crates/daemon/src/lib.rs")]))

    def store_fixture(self, tmp):
        repo = Path(tmp) / "repo"
        (repo / "target/debug/build").mkdir(parents=True)
        (repo / "rust-toolchain").write_text("1.100.1\n")
        for target in ("debug", "rust-lints/debug", "rust-lints/apple-check/aarch64-apple-darwin/debug"):
            for name in ("ours", "serde"):
                unit = repo / "target" / target / "build" / name / "0123456789abcdef/out"
                unit.mkdir(parents=True)
                (unit / "lib.rlib").write_text(name)
        return repo, Path(tmp).resolve() / "store"

    def units(self, repo):
        return sorted(p.relative_to(repo / "target").as_posix() for p in (repo / "target").rglob("lib.rlib"))

    def test_the_next_check_starts_from_third_party_units_and_never_ours(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(policy_area, "_path_packages", return_value={"ours"}):
            repo, store = self.store_fixture(tmp)
            policy_area.keep(repo, repo / "target", print_nothing, store)
            self.assertEqual(self.units(repo), [])
            (repo / "target/debug").mkdir()
            policy_area.take(repo, repo / "target", print_nothing, store)
            unit = "build/serde/0123456789abcdef/out/lib.rlib"
            self.assertEqual(self.units(repo), [f"debug/{unit}", f"rust-lints/apple-check/aarch64-apple-darwin/debug/{unit}",
                                                f"rust-lints/debug/{unit}"])
            self.assertFalse((store / "units").exists(), "taken, so a second gate starts cold")
            self.assertEqual(store.stat().st_mode & 0o777, 0o700)

    def test_the_default_store_is_beside_the_engines_landing_tree(self):
        """The store was in ~/.cache, another mount than the trees: nothing was ever kept."""
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ), \
                patch.object(policy_area, "_path_packages", return_value={"ours"}):
            os.environ.pop(policy_area.STORE_ENV, None)
            repo, _ = self.store_fixture(tmp)
            first, second = (Path(tmp) / "workflow" / f"tree-wf1-{c * 64}" for c in "ab")
            first.parent.mkdir()
            repo.rename(first)
            policy_area.keep(first, first / "target", print_nothing)
            self.assertTrue((first.parent / "landing-deps/units").is_dir())
            (second / "target").mkdir(parents=True)
            (second / "rust-toolchain").write_text("1.100.1\n")
            policy_area.take(second, second / "target", print_nothing)
            self.assertEqual(len(self.units(second)), 3)
            self.assertFalse(policy_area.TREE.fullmatch(ROOT.name), "a person's checkout is not a landing tree")

    def test_a_target_the_store_cannot_take_is_left_whole(self):
        """Another mount, or a person's own checkout: said so, and nothing stripped."""
        said, real = [], Path.rename
        def across_mounts(path, to):
            if Path(to).parent.name == "store":
                raise OSError(errno.EXDEV, "Invalid cross-device link")
            return real(path, to)
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ), \
                patch.object(policy_area, "_path_packages", return_value={"ours"}):
            os.environ.pop(policy_area.STORE_ENV, None)
            repo, store = self.store_fixture(tmp)
            before = self.units(repo)
            with patch.object(Path, "rename", across_mounts):
                policy_area.keep(repo, repo / "target", said.append, store)
                policy_area.take(repo, repo / "target", said.append, store)
            self.assertIn("not kept (cannot rename", said[0])
            self.assertIn("not used (cannot rename", said[1])
            policy_area.keep(repo, repo / "target", said.append)
            self.assertIn("not an engine landing tree", said[2])
            self.assertEqual(self.units(repo), before)
            self.assertEqual(list(store.iterdir()), [])
            self.assertEqual([p.name for p in (repo / "target").iterdir() if p.name.startswith(".")], [])

    def test_a_killed_gates_leftovers_go_and_a_running_ones_stay(self):
        ended = subprocess.Popen([sys.executable, "-c", ""])
        ended.wait()
        with tempfile.TemporaryDirectory() as tmp, patch.object(policy_area, "_path_packages", return_value={"ours"}):
            repo, store = self.store_fixture(tmp)
            store.mkdir(mode=0o700)
            for pid in (ended.pid, os.getppid()):
                (store / f"taken-{pid}").mkdir()
            policy_area.keep(repo, repo / "target", print_nothing, store)
            self.assertEqual(sorted(p.name for p in store.glob("taken-*")), [f"taken-{os.getppid()}"])
            self.assertTrue((store / "units").is_dir())

    def test_only_a_real_gate_touches_the_machines_store(self):
        # These tests call run_jobs on the real checkout with the environment cleared. One of them emptied the
        # store the next landing check was to start from.
        import gate_disk
        args = argparse.Namespace(landing=True, no_load_wait=True, no_lock=True)
        calls = []
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {}, clear=True), \
                patch.object(gate_disk, "admit"), \
                patch.object(policy, "run", side_effect=lambda *_: calls.append("build") or False), \
                patch.object(policy_area, "take", side_effect=lambda *_: calls.append("take")), \
                patch.object(policy_area, "keep", side_effect=lambda *_: calls.append("keep")):
            repo = Path(tmp)
            for carry, environment, want in ((None, {}, ["build"]),
                                             (True, {}, ["take", "build", "keep"]),
                                             (True, {"CARGO_TARGET_DIR": tmp}, ["build"])):
                calls.clear()
                given = {} if carry is None else {"carry_dependencies": carry}
                with self.subTest(carry=carry, environment=environment), patch.dict(os.environ, environment):
                    self.assertFalse(lane.run_jobs(["rust"], {}, [], repo, repo, {}, repo, args, **given))
                    self.assertEqual(calls, want)

    def test_a_store_that_cannot_be_trusted_means_a_cold_start(self):
        said = []
        with tempfile.TemporaryDirectory() as tmp, patch.object(policy_area, "_path_packages", return_value={"ours"}):
            repo, store = self.store_fixture(tmp)
            policy_area.keep(repo, repo / "target", print_nothing, store)
            (repo / "rust-toolchain").write_text("1.101.0\n")
            policy_area.take(repo, repo / "target", said.append, store)
            self.assertEqual(self.units(repo), [])
            self.assertIn("another toolchain's", said[-1])
            store.chmod(0o755)
            (store / "units").mkdir()
            policy_area.take(repo, repo / "target", said.append, store)
            self.assertIn("starts cold", said[-1])
        with tempfile.TemporaryDirectory() as tmp, patch.object(policy_area, "_path_packages", return_value={"ours"}), \
                patch.object(policy_area, "STORE_MAX_GB", 0):
            repo, store = self.store_fixture(tmp)
            policy_area.keep(repo, repo / "target", said.append, store)
            self.assertFalse((store / "units").exists(), "over the cap")

    def test_units_nothing_was_compiled_beside_are_kept_for_the_next_check(self):
        """ov-1878: a check that compiled nothing in a folder found no crate of ours there, and dropped it."""
        with tempfile.TemporaryDirectory() as tmp, patch.object(policy_area, "_path_packages", return_value={"ours"}):
            repo, store = self.store_fixture(tmp)
            policy_area.keep(repo, repo / "target", print_nothing, store)
            policy_area.take(repo, repo / "target", print_nothing, store)
            taken = self.units(repo)
            self.assertEqual(len(taken), 3)
            # This check builds in one folder, leaves one alone, and one holds a unit nobody can vouch for.
            (repo / "target/debug/build/ours/1123456789abcdef").mkdir(parents=True)
            (repo / "target/rust-lints/debug/build/0unknown/1123456789abcdef").mkdir(parents=True)
            policy_area.keep(repo, repo / "target", print_nothing, store)
            shutil.rmtree(repo / "target")
            (repo / "target").mkdir()
            policy_area.take(repo, repo / "target", print_nothing, store)
            self.assertEqual(self.units(repo), [unit for unit in taken if not unit.startswith("rust-lints/debug")])


class LandingReachTests(unittest.TestCase):
    """ov-1878: a landing check's steps follow the change, and web builds are kept by their source."""

    def plans(self, *paths, status="M"):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1878-plan"), "HEAD")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        plans = {job: lane.steps_for(job, workflows, ctx) for job in ("rust", "relay", "site", "web")}
        changes = [(status, path) for path in paths]
        policy.web_walks(plans["web"], list(paths), landing=True)
        policy.select_reached(plans, ROOT, changes, lane.load_module)
        return {job: "\n".join(s.run for s in steps if not s.skip) for job, steps in plans.items()}

    def test_compiles_run_for_anything_they_read_and_nothing_else(self):
        compiles = ("cargo clippy", "cargo check --workspace --bins", "cargo test --workspace --doc")
        for path in ("services/web/src/client/plan-list.ts", "scripts/landing_policy.py", "docs/a.md", "services/relay/src/index.ts"):
            with self.subTest(path=path):
                runs = self.plans(path)
                self.assertFalse([c for c in compiles if c in runs["rust"]])
                self.assertNotIn("wasm32-unknown-unknown\n", "\n".join(
                    line + "\n" for line in runs["web"].splitlines() if line.startswith("cargo check ")))
        for path in ("crates/cli/src/main.rs", "Cargo.lock", "rust-toolchain", ".cargo/config.toml", "proto/a.proto",
                     ".github/workflows/ci.yml", "scripts/version.sh", "test/live_agents.rs", "docs/light-review.md", "new/unknown"):
            with self.subTest(path=path):
                runs = self.plans("docs/a.md", path)
                self.assertEqual([c for c in compiles if c not in runs["rust"]], [])
        self.assertFalse(reach.rust_untouched([], []), "no changed file is unsure")

    def test_clippy_takes_the_crates_that_depend_on_the_change(self):
        for path, scope in (("crates/cli/src/main.rs", "cargo clippy -p farcooler-cli --all-targets"),
                            ("crates/store/src/lib.rs", "cargo clippy --workspace --all-targets"),
                            ("crates/daemon/src/rpc.rs", "cargo clippy --workspace --all-targets")):
            with self.subTest(path=path):
                self.assertIn(scope, self.plans(path)["rust"])
        both = [("M", "crates/cli/src/main.rs"), ("M", "Cargo.lock")]
        self.assertIn("cargo clippy --workspace ", self.plans(*(p for _, p in both))["rust"])

    def test_browser_checks_follow_what_they_load(self):
        def checks(*paths, **kw):
            return set(re.findall(r"test/browser/([\w-]+\.mjs(?: [a-z]+)?)", self.plans(*paths, **kw)["web"])) - {"perf-compare.mjs"}
        everything = checks("services/web/package.json")
        self.assertGreaterEqual(len(everything), 6)
        self.assertEqual(checks("services/web/test/browser/pane-harness.tsx"), {"walk-chat.mjs page"})
        self.assertEqual(checks("services/web/src/index.ts"), set(), "the Worker is in no page")
        self.assertEqual(checks("services/web/test/browser/connect-part.mjs"), {"walk-join.mjs page"})
        self.assertEqual(checks("services/web/test/browser/join-part.mjs"), set(), "a stage CI runs after landing wakes no other")
        self.assertEqual(checks("services/web/test/browser/walk-join.mjs"), {"walk-join.mjs page"})
        for path in ("services/web/scripts/styles.mjs", "scripts/landing_policy.py", "scripts/nobody-reviewed.py",
                     ".github/workflows/ci.yml", "unknown/file"):
            with self.subTest(path=path):
                self.assertLessEqual(everything, checks(path))
        self.assertEqual(checks("services/web/src/client/gone.ts", status="D"), everything)
        rust = checks("crates/client/src/lib.rs")
        self.assertIn("walk-ticket.mjs page", rust, "it loads the wasm module")
        self.assertNotIn("layout-check.mjs page", rust)

    def test_the_module_is_built_only_for_a_check_that_loads_it(self):
        self.assertNotIn("test-module.sh", self.plans("services/web/test/browser/needs-harness.tsx")["web"])
        self.assertIn("test-module.sh", self.plans("services/web/test/browser/ticket-harness.ts")["web"])

    def test_a_service_runs_for_what_it_reads(self):
        def services(path):
            plans = self.plans(path)
            return [name for name in ("relay", "site") if plans[name]]
        for path, want in (("services/relay/src/index.ts", ["relay"]), ("services/site/src/index.ts", ["site"]),
                           ("services/common/session.ts", ["relay", "site"]), ("test/fixtures/a.json", ["relay", "site"]),
                           ("services/relay/wrangler.toml", ["relay", "site"]),
                           ("services/web/src/web-push-worker.ts", ["relay"]),
                           ("crates/daemon/src/rpc.rs", []), ("services/web/src/index.ts", []), ("docs/a.md", []),
                           ("scripts/lane-gate.py", ["relay", "site"]), (".github/workflows/ci.yml", ["relay", "site"]),
                           ("scripts/copy-lint.py", []), ("unknown", ["relay", "site"])):
            with self.subTest(path=path):
                self.assertEqual(services(path), want)

    def test_services_read_nothing_outside_the_folders_listed(self):
        for name, reads in reach.SERVICES.items():
            root, outside = ROOT / "services" / name, set()
            for file in root.rglob("*"):
                if "node_modules" in file.parts or file.suffix not in (".ts", ".mjs", ".json", ".toml", ".sh"):
                    continue
                for found in re.findall(r"""['"`]((?:\.\./)+[\w./*-]+)""", file.read_text(errors="replace")):
                    path = os.path.relpath(os.path.normpath(file.parent / found), ROOT)
                    if path != "." and not path.startswith((f"services/{name}", "..")) and (ROOT / path.split("*")[0]).exists():
                        outside.add(path)
            # gate-vitest-record.mjs is in SCRIPT_USERS, which covers it.
            self.assertEqual([p for p in sorted(outside) if not reach._under(p, reads)
                              and "relay" not in (policy.SCRIPT_USERS.get(p) or {"relay"} if p.startswith("scripts/") else ())], [])

    def test_the_daemons_area_is_one_build(self):
        area = policy.area_selection(ROOT, [("M", "crates/daemon/src/clock.rs"), ("M", "crates/store/src/lib.rs")], lane.load_module)
        words = policy.area_together(area)
        self.assertIn("-p farcooler-cli -p farcooler-daemon -p farcooler-store --lib ", words)
        self.assertIn("-p farcooler-cli ", words)
        self.assertIn(" --test it ", words, "it has Cargo build the farcooler the daemon's tests start")
        self.assertIn("test(/^(rpc_over_socket", words)
        self.assertNotIn("package(=farcooler-cli)", words)
        self.assertIn("package(=farcooler-store) | (package(=farcooler-daemon) & (kind(lib) |", words)
        for others in (["farcooler-rtc"], ["farcooler-store"]):  # turnsrv is no binary of the area's; nothing named
            self.assertIsNone(policy.area_together({**area, "packages": ["farcooler-daemon", *others], "selected_binaries": []}))
        self.assertIsNone(policy.area_together({**area, "narrowed": {}}), "a selection that could not be made")

    def test_the_areas_tests_are_built_in_a_step_of_their_own(self):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1892-plan"), "HEAD")
        def steps(*packages):
            rust = lane.steps_for("rust", {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}, ctx)
            area = policy.area_selection(ROOT, [("M", f"crates/{p}/src/{f}.rs") for p, f in packages], lane.load_module)
            for step in rust:
                if not step.skip:
                    policy.apply_rust("rust", step, area)
            return rust, policy.build_apart(rust)
        before, after = steps(("daemon", "clock"))
        build, = [s for s in after if s not in before]
        run = after[after.index(build) + 1]
        self.assertEqual(run.name, "Full Rust workspace (local)")
        self.assertTrue(build.run.startswith("cargo nextest run --no-run -p farcooler-cli -p farcooler-daemon "), build.run)
        self.assertNotIn(" -E ", build.run)
        self.assertIn(build.run.strip().partition(" --no-run ")[2] + " -E ", run.run, "the same crates and targets")
        self.assertEqual((build.cwd, build.env), (run.cwd, run.env))
        before, after = steps(("store", "lib"))
        self.assertEqual(after, before, "without the daemon, the area has a build of its own already")

    def test_a_source_digest_moves_with_what_a_build_reads(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp).resolve()
            def put(path, text):
                (repo / path).parent.mkdir(parents=True, exist_ok=True)
                (repo / path).write_text(text)
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            for path in ("Cargo.lock", "rust-toolchain", "proto/a.proto", "crates/a/Cargo.toml", "crates/b/Cargo.toml",
                         "crates/b/src/lib.rs", "docs/read.md", "docs/other.md", "services/web/a.ts", "scripts/version.sh"):
                put(path, "one")
            put("crates/a/src/lib.rs", 'include_str!("../../../docs/read.md")')
            first = reach.source_digest(repo, {"a"})
            for path, moves in (("Cargo.lock", True), ("rust-toolchain", True), ("proto/a.proto", True), ("crates/a/new.txt", True),
                                ("crates/b/Cargo.toml", True), ("docs/read.md", True), ("scripts/version.sh", True),
                                ("newfolder/x", True), ("crates/b/src/lib.rs", False), ("docs/other.md", False),
                                ("services/web/a.ts", False)):
                with self.subTest(path=path):
                    before = (repo / path).read_text() if (repo / path).exists() else None
                    put(path, "two")
                    self.assertEqual(reach.source_digest(repo, {"a"}) != first, moves)
                    (repo / path).unlink() if before is None else put(path, before)
                    self.assertEqual(reach.source_digest(repo, {"a"}), first)

    def test_a_web_build_is_left_and_then_taken(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp).resolve()
            bin_, web, target, out = tmp / "bin", tmp / "repo/services/web", tmp / "target", tmp / "module"
            for folder in (bin_, web, tmp / "repo/crates/web"):
                folder.mkdir(parents=True)
            built = tmp / "built"
            for path, text in ((bin_ / "cargo", f'#!/bin/sh\necho "$@" >> {built}\nmkdir -p "$CARGO_TARGET_DIR/debug/examples"\n'
                                'echo view > "$CARGO_TARGET_DIR/debug/examples/work_view_bin"\n'),
                               (tmp / "repo/crates/web/test-module.sh", f'#!/bin/sh\necho module >> {built}\nmkdir -p "$1"\necho m > "$1/a.wasm"\n')):
                path.write_text(text)
                path.chmod(0o755)
            def steps():
                made = [lane.Step("web", "module", '../../crates/web/test-module.sh "$MODULE_DIR"\n', "services/web", {"MODULE_DIR": str(out)}),
                        lane.Step("web", "work", 'cargo build --example work_view_bin\ntest -s "$CARGO_TARGET_DIR/debug/examples/work_view_bin"\n', "services/web"),
                        lane.Step("web", "tests", "npm test\n", "services/web")]
                return made
            def go():
                shutil.rmtree(out, ignore_errors=True)
                shutil.rmtree(target, ignore_errors=True)
                built.write_text("")
                plan = steps()
                taken = reach.reuse(plan, tmp / "repo", tmp / "cache")
                for step in plan[:2]:
                    done = subprocess.run(["bash", "-c", step.run], cwd=web, capture_output=True, text=True, env={
                        **os.environ, **step.env, "PATH": f"{bin_}{os.pathsep}{os.environ['PATH']}", "CARGO_TARGET_DIR": str(target)})
                    self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertTrue((out / "a.wasm").is_file())
                return taken, len(built.read_text().splitlines()), plan
            kinds = {kind: {"web"} for kind in reach.KINDS}
            with patch.object(reach, "_kept_crates", return_value=kinds), patch.object(reach, "source_digest", return_value="d1"):
                taken, builds, plan = go()
                self.assertEqual((taken, builds), ([], 2))
                self.assertEqual(plan[0].env["CARGO_PROFILE_RELEASE_LTO"], "off")
                self.assertEqual(plan[2].env[reach.PLAN_VIEW_ENV], str(tmp / "cache/kept/plan-view/d1"))
                taken, builds, plan = go()
                self.assertEqual((taken, builds), (["web-module", "work-view"], 0))
            with patch.object(reach, "_kept_crates", return_value=kinds), patch.object(reach, "source_digest", return_value="d2"):
                self.assertEqual(go()[:2], ([], 2), "other source is built")
            with patch.object(reach, "_kept_crates", side_effect=ValueError("no workspace")), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(go()[:2], ([], 2))

    def test_quick_checks_run_together_fetches_in_turn_and_a_failure_is_red(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()):
            tmp = Path(tmp)
            meet = "touch {0}; for _ in $(seq 200); do [ -e {1} ] && exit 0; sleep 0.05; done; exit 1\n"
            quick = {"wire": [lane.Step("wire", "a", meet.format(tmp / "a", tmp / "b")), lane.Step("wire", "b", meet.format(tmp / "b", tmp / "a")),
                              lane.Step("wire", "f1", f"true git fetch x; sleep 0.2; echo 1 >> {tmp}/order\n"),
                              lane.Step("wire", "f2", f"true git fetch y; echo 2 >> {tmp}/order\n")], "rust": []}
            args = argparse.Namespace(landing=True, strict_leaks=False, workers=1, fail_fast=True, no_load_wait=False)
            rows = []
            # Another folder than `tmp`: a path under the context's is moved to each step's own.
            ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1878-plan"), "HEAD")
            self.assertFalse(lane.run_quick(quick, rows, ROOT, tmp, ctx, tmp, args, together=True))
            self.assertEqual([r[1] for r in rows], [s.label() for s in quick["wire"]], "the table keeps the plan's order")
            self.assertEqual((tmp / "order").read_text().split(), ["1", "2"])
            self.assertEqual(list((tmp / "active-steps").iterdir()), [])
            again = tmp / "again"
            again.mkdir()
            self.assertTrue(lane.run_quick({"wire": [lane.Step("wire", "no", "exit 3\n")]}, [], ROOT, again,
                                           ctx, again, args, together=True))


class ReviewChecksTests(unittest.TestCase):
    """ov-2087: what runs between a build and its reviews is the landing check's own plan, less its builds and suites."""

    # What a review leaves to the landing check. A new ci.yml step is in neither this list nor the quick checks until
    # someone says which: a lint left out here is one a ticket meets only after all its reviews.
    LEFT = re.compile(r"cargo |npm (?:ci|test|run test:)|npx wrangler |rustup |\S*crates/web/|python3 \.\./\.\./scripts/gate-flaky\.py vitest "
                      r"|(?:TMPDIR=\S+ |WEB_WASM_DIR=\S+ )?(?:node test/(?:browser|e2e)/|\./build\.sh)|envs=\$\(sed ")
    JOBS = ["wire", "doc-comments", "relay", "site", "web"]

    def test_the_map_check_follows_added_and_moved_files(self):
        def check(*changes):
            return policy.map_check(ROOT, list(changes), "HEAD", lane.Step)
        for changes in ([("A", "test/fixtures/new.json")], [("D", "test/fixtures/a.json"), ("A", "test/b.json")],
                        [("A", "services/web/src/new.json")], [("M", "crates/client/src/step_up.rs")],
                        [("M", "scripts/rust-select.py")]):
            [step] = check(*changes)
            self.assertEqual((step.run, step.cwd), ("python3 rust-select-test.py --check-map HEAD\n", "scripts"), changes)
            # The failure prints the command, and a ticket is sent back for each repository file named there.
            self.assertEqual([p for p in step.label().split() if (ROOT / p).is_file()], [], changes)
        self.assertEqual(check(("M", "docs/a.md"), ("M", "services/web/src/app.ts")), [])
        # It is the ticket's failure, not one of the gate's own self-tests: it sends a ticket back, and holds nothing.
        self.assertEqual(lane.self_tests_held([(step.job, step.label(), "FAIL (exit 1)")]), "")

    def quick(self, *paths):
        changes = [("M", path) for path in paths]
        plans = self.plans()
        reach_ = lane.jobs_for(list(paths), {j: "\n".join(s.run for s in plans[j] if not s.skip) for j in lane.JOBS},
                               lane.load_module("review_ci_changes", ROOT / "scripts/ci-changes.py").families)
        chosen = [j for j in lane.JOBS if j in reach_]
        policy.workflow_checks(plans, list(paths), lane.Step, True, ROOT, changes)
        quick, plans = policy.split_quick(plans, chosen, "HEAD", lane.Step, typeshare_ready=True, review=True)
        if "web" in chosen:
            policy.select_web_job(plans["web"], ROOT, changes, lane.load_module)
        policy.select_reached({j: plans[j] for j in chosen}, ROOT, changes, lane.load_module)
        policy.review_checks(quick, plans, chosen, ROOT, changes)
        return quick, plans

    def plans(self):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-2087-plan"), "HEAD")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        return {job: lane.steps_for(job, workflows, ctx) for job in lane.JOBS}

    def test_every_step_is_a_quick_check_or_named_as_left_to_the_landing_check(self):
        plans = self.plans()
        plans["wire"].append(lane.Step("wire", "Workflow lint", "./scripts/actionlint.sh\n"))
        quick, left = policy.split_quick(plans, self.JOBS, "HEAD", lane.Step, typeshare_ready=True, review=True)
        policy.review_checks(quick, left, self.JOBS, ROOT, [])
        unnamed = [f"{job}: {s.label()}" for job in self.JOBS for s in left[job]
                   if not s.skip and s.run.strip() not in policy.DEFERRED_WIRE | gate_self_tests.commands()
                   and not self.LEFT.match(s.run.strip())]
        self.assertEqual(unnamed, [], "add it to landing_policy.REVIEW_CHECK or QUICK_COMMANDS, or to LEFT here")
        self.assertIn("./scripts/actionlint.sh", [s.run.strip() for s in quick["wire"]])

    def test_a_web_change_runs_its_lints_and_type_checks_after_one_install(self):
        # The file ov-2039's landing check failed on, after every review had passed.
        quick, left = self.quick("services/glacier-core/src/select/board.ts")
        runs = [s.run.strip() for s in quick["web"]]
        self.assertEqual(runs.count("npm ci"), 1)
        for command in ("node scripts/glacier-lint.mjs", "npx tsc --noEmit -p tsconfig.json", "npx tsc --noEmit -p tsconfig.client.json"):
            [step] = [s for s in quick["web"] if s.run.strip() == command]
            self.assertEqual((step.after.run.strip(), step.after.cwd), ("npm ci", step.cwd))
            self.assertNotIn(step, left["web"])
        self.assertFalse([r for r in runs if "test/browser" in r and "--self-test" not in r or "npm test" in r or "cargo" in r])

    def test_a_change_the_landing_check_skips_a_job_for_installs_nothing(self):
        for path in ("docs/landing-check.md", "crates/daemon/src/yielding.rs"):
            with self.subTest(path=path):
                quick, _ = self.quick(path)
                self.assertFalse([s.run for steps in quick.values() for s in steps if s.run.strip().startswith(("npm", "npx"))])

    def test_a_scripts_own_tests_run_only_when_a_script_changed(self):
        named = lambda quick: {s.run.strip() for steps in quick.values() for s in steps}
        ticket, script = named(self.quick("crates/daemon/src/yielding.rs")[0]), named(self.quick("scripts/version.sh")[0])
        self.assertIn("./scripts/version-test.sh", script - ticket)
        self.assertFalse([run for run in ticket if policy.SELF_TEST.fullmatch(run)])
        self.assertLessEqual({"./scripts/test-leak-check.py --lint", "python3 scripts/macos-rust-tests.py --self-test --check",
                              "./scripts/proto-lint.py --channel canary --since-baseline"}, ticket)
        for check in ("./scripts/daemon-layers.py", "./scripts/file-size-budget.py"):
            self.assertTrue([run for run in ticket if f"\n{check}" in run], check)

    def test_an_install_is_left_out_only_while_it_matches_the_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            a, b = {"version": "1.0.0", "integrity": "x"}, {"version": "2.0.0", "integrity": "y", "optional": True}
            def write(have, lock=None, wants=None):
                (folder / "node_modules").mkdir(exist_ok=True)
                (folder / "node_modules/.package-lock.json").write_text(json.dumps({"packages": have}))
                (folder / "package-lock.json").write_text(json.dumps(
                    {"packages": lock or {"": {"dependencies": {"a": "^1"}}, "node_modules/a": a, "node_modules/b": b}}))
                (folder / "package.json").write_text(json.dumps({"dependencies": wants or {"a": "^1"}}))
                return policy.installed(folder)
            self.assertFalse(policy.installed(folder))
            self.assertTrue(write({"node_modules/a": a}), "an optional package may be another platform's")
            self.assertFalse(write({"node_modules/a": {**a, "version": "1.0.1", "integrity": "z"}}))
            self.assertFalse(write({}))
            self.assertFalse(write({"node_modules/a": a, "node_modules/gone": a}))
            self.assertFalse(write({"node_modules/a": a}, wants={"a": "^1", "new": "^3"}), "npm ci refuses it")

    def run_quick(self, steps):
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()) as said:
            rows = []
            args = argparse.Namespace(landing=True, quick_only=True, strict_leaks=False, workers=1, fail_fast=False, no_load_wait=False)
            failed = lane.run_quick({"web": steps}, rows, ROOT, Path(tmp), lane.make_ctx(ROOT, Path("/tmp/ov-2087-plan"), "HEAD"),
                                    Path(tmp), args, together=True)
        return failed, {r[1]: r[2] for r in rows}, said.getvalue()

    def lints(self, install, *lints):
        first = lane.Step("web", "install", install, "services/web")
        first.done = threading.Event()
        steps = [lane.Step("web", run, run, "services/web") for run in lints]
        for step in steps:
            step.after = first
        return [*steps, first]

    def test_every_failure_is_reported_and_no_waiting_lint_takes_the_installs_place(self):
        lints = [f"echo problem-{n}; exit 1\n" for n in range(lane.QUICK_WORKERS + 2)]
        failed, rows, said = self.run_quick(self.lints("sleep 0.3\n", *lints))
        self.assertTrue(failed)
        self.assertEqual(len(rows), len(lints) + 1)
        for n, run in enumerate(lints):
            self.assertIn(f"  run  {run.strip()}\n  FAILED, log ", said)
            self.assertIn(f"    problem-{n}\n", said)

    def test_a_failed_install_is_the_failure_and_its_lints_do_not_run(self):
        failed, rows, said = self.run_quick(self.lints("exit 1\n", "echo ran\n"))
        self.assertTrue(failed)
        self.assertEqual(rows["echo ran"], "skipped: exit 1 did not pass")

    def test_no_network_leaves_the_lints_to_the_landing_check(self):
        gone = "echo 'landing network: npm ci timed out, giving up' >&2; exit 124\n"
        failed, rows, said = self.run_quick(self.lints(gone, "echo ran\n"))
        self.assertFalse(failed, said)
        self.assertIn("left to the landing check", said)
        self.assertTrue(rows["echo ran"].startswith("skipped"))


class LandingWalkTests(unittest.TestCase):
    """ov-1974: a landing check runs the browser walks the change reaches, and none for a change that reaches none."""

    # The paths each landing that turned main red on Dec 17-18 changed, and the step CI failed on it.
    BROKE_MAIN = {
        "ov-1948": (("crates/client/src/session/session_keys.rs", "crates/daemon/src/rpc/enroll.rs",
                     "crates/daemon/src/step_up.rs", "crates/web/src/js.rs", "services/web/src/client/session-key.ts",
                     "services/web/test/session-key.test.ts", "docs/runners.md"),
                    ("Walk approving and removing a device",)),
        "ov-1933": (("crates/client/src/glacier_board.rs", "crates/client/src/glacier_shell.rs",
                     "services/web/test/browser/count-part.mjs", "services/web/test/fixtures/core-needs.json",
                     "scripts/rust-select.py"),
                    ("Walk approving and removing a device", "Walk sleeping and reconnecting")),
        "ov-1944": (("crates/cli/src/clients.rs", "crates/client/src/enroll_view.rs", "crates/daemon/src/sessions.rs",
                     "crates/daemon/src/enrollment/session_keys.rs", "crates/web/src/session_key.rs",
                     "proto/farcooler.proto", "services/web/src/client/devices.ts"),
                    ("Walk approving and removing a device", "Walk sleeping and reconnecting")),
        # Not a walk: the stories' pictures, which the check already ran; CI drew other fonts (fixed by ov-1956).
        "ov-1919": (("services/web/test/stories/button.stories.tsx", "services/web/test/stories/shots/button/Disabled.dark.1024.png",
                     "services/web/test/browser/stories-check.mjs"),
                    ("Check every story in Chrome and WebKit",)),
    }

    def plan(self, *paths, repo=ROOT):
        ctx = lane.make_ctx(ROOT, Path("/tmp/ov-1974-plan"), "HEAD")
        workflows = {"ci": (ROOT / ".github/workflows/ci.yml").read_text()}
        plans = {job: lane.steps_for(job, workflows, ctx) for job in ("rust", "relay", "site", "web", "wire")}
        changes = [("M", path) for path in paths]
        said = policy.workflow_checks(plans, list(paths), lane.Step, True, repo, changes if repo else None)
        policy.select_web_job(plans["web"], ROOT, changes, lane.load_module)
        policy.select_reached(plans, ROOT, changes, lane.load_module)
        return said, plans["web"]

    def running(self, web):
        return [s.name for s in web if not s.skip]

    def test_each_landing_that_broke_main_runs_the_step_ci_failed(self):
        for ticket, (paths, failed) in self.BROKE_MAIN.items():
            with self.subTest(ticket=ticket):
                _said, web = self.plan(*paths)
                self.assertEqual([name for name in failed if name not in self.running(web)], [])
                walking = [s for s in web if s.walk and not s.skip]
                if ticket != "ov-1919":
                    # What the walks serve is built in this check: the module, then the canary dist.
                    self.assertTrue(any("test-module.sh --bundle" in s.run and not s.skip for s in web))
                    self.assertTrue(any(reach.DIST in s.run for s in walking))

    def test_a_change_that_reaches_no_walk_plans_as_before(self):
        for path in ("docs/a.md", "crates/daemon/src/workflow_runtime.rs", "scripts/landing_reach.py",
                     "crates/daemon/src/rpc_tests.rs", "services/relay/README.md", "services/web/test/browser/needs-harness.tsx"):
            with self.subTest(path=path):
                said, web = self.plan(path)
                _, before = self.plan(path, repo=None)  # ov-1856's plan: every walk left to CI
                self.assertEqual([(s.name, s.run, bool(s.skip)) for s in web], [(s.name, s.run, bool(s.skip)) for s in before])
                self.assertEqual({s.skip for s in web if s.walk}, {policy.LANDING_WALK})
                self.assertIn("none", said)

    def test_a_walks_own_part_runs_that_walk_alone_with_the_builds_it_needs(self):
        said, web = self.plan("services/web/test/browser/revoke-part.mjs")
        self.assertIn("walk-device runner (services/web/test/browser/revoke-part.mjs)", said)
        walks = [s for s in web if s.walk and not s.skip and reach.walk_of(s)]
        self.assertEqual([reach.walk_of(s) for s in walks], [("test/browser/walk-device.mjs", "runner")])
        # farcoolerd and farcooler for the runner walks build in a step of their own (ov-1966), which still runs;
        # walk-join's runner step, unreached, is left out whole.
        build = next(s for s in web if s.name == "Build the workday binaries")
        self.assertFalse(build.skip)
        self.assertNotIn("node test/", build.run)
        self.assertTrue(build.run.startswith(policy.WALK_TARGET))
        self.assertEqual(build.run.count("cargo build "), 2)
        join = next(s for s in web if s.name == "Walk joining a runner")
        self.assertTrue(join.skip)
        self.assertFalse(any("--example fake_daemon" in s.run for s in web if not s.skip), "no fake-daemon stage runs")
        self.assertIn("count-part", str(reach.check_loads(ROOT, ("test/browser/walk-needs-you.mjs", "count"))))

    def test_the_runners_rpc_reaches_the_runner_stages_only(self):
        said, web = self.plan("crates/daemon/src/rpc.rs")
        stages = {reach.walk_of(s)[1] for s in web if s.walk and not s.skip and reach.walk_of(s)}
        self.assertEqual(stages, {"runner", None})  # None: the connect walk
        # web_unreached leaves the rest of the web job out, but not what the walks serve.
        ran = [s.run.strip() for s in web if not s.skip]
        self.assertIn("npm ci", ran)
        self.assertTrue(any("test-module.sh --bundle" in run for run in ran))
        self.assertFalse(any("npm test" in run or "walk-chat.mjs page" in run for run in ran))
        _said, web = self.plan("crates/daemon/src/enrollment/session_keys_tests.rs")
        self.assertFalse([s.name for s in web if s.walk and not s.skip], "a test-only file reaches no walk")

    def test_the_client_reaches_every_walk_but_the_connect_walk(self):
        for path in ("services/web/src/client/app.ts", "crates/client/src/lib.rs", "crates/web/src/js.rs", "Cargo.lock"):
            with self.subTest(path=path):
                _said, web = self.plan(path)
                walks = {reach.walk_of(s) for s in web if s.walk and reach.walk_of(s)}
                ran = {reach.walk_of(s) for s in web if s.walk and not s.skip and reach.walk_of(s)}
                self.assertEqual(walks - ran - {reach.CONNECT}, set())
                self.assertGreaterEqual(len(ran), 9)

    def test_without_the_workspace_every_rust_file_reaches_the_client(self):
        walks = [("test/browser/walk-chat.mjs", "daemon")]
        self.assertEqual(reach.walk_reach(ROOT, [("M", "crates/vt/src/lib.rs")], walks, None), {walks[0]: "crates/vt/src/lib.rs"})
        self.assertEqual(reach.walk_reach(ROOT, [("M", "crates/vt/src/lib.rs")], walks, {"web", "client"}), {})
        self.assertEqual(reach._without_walk("export A=1\ncargo build x\n# note\nTMPDIR=t node test/browser/walk-a.mjs runner \\\n  --b c\ncargo build y\n"),
                         "export A=1\ncargo build x\ncargo build y\n")


if __name__ == "__main__":
    unittest.main()
