#!/usr/bin/env python3
"""Exercise the soak's evidence and retry decisions without GitHub runners."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parent
WORKFLOWS = SCRIPTS.parent / ".github/workflows"
spec = importlib.util.spec_from_file_location("soak", SCRIPTS / "macos-rust-soak.py")
soak = importlib.util.module_from_spec(spec)
spec.loader.exec_module(soak)


class SoakTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(tmp.name)
        env = patch.dict(os.environ, {
            "GITHUB_SHA": "a" * 40,
            "GITHUB_RUN_ID": "123",
            "GITHUB_SERVER_URL": "https://github.com",
            "GITHUB_REPOSITORY": "test/repo",
            "GITHUB_STEP_SUMMARY": "summary",
            "GITHUB_OUTPUT": "output",
            "OV1539_COMMIT": "b" * 40,
            "ROUNDS": "3",
            "PROGRESS": "",
            "FINAL_PHASE": "",
        })
        env.start()
        self.addCleanup(env.stop)

    def test_outcomes(self):
        archive, shard1, shard2, shard3 = soak.ARCHIVE, *soak.SHARDS
        for conclusion, jobs, reports, failures, expected in (
            ("success", dict.fromkeys((archive, shard1, shard2, shard3), "success"), {1, 2, 3}, [], "pass"),
            ("success", dict.fromkeys((archive, shard1, shard2, shard3), "success"), {1, 2}, [], "infrastructure failure"),
            ("cancelled", {archive: "cancelled"}, set(), [], "infrastructure failure"),
            ("cancelled", {archive: "success", shard1: "success", shard2: "cancelled"}, {1}, [], "infrastructure failure"),
            ("timed_out", {archive: "success", shard1: "timed_out"}, set(), [], "infrastructure failure"),
            ("cancelled", {archive: "success", shard1: "failure", shard2: "cancelled"}, {1}, [{}], "test failure"),
            ("cancelled", {archive: "success", shard1: "failure", shard2: "cancelled"}, set(), [], "infrastructure failure"),
            ("failure", {archive: "failure"}, set(), [], "infrastructure failure"),
        ):
            with self.subTest(expected=expected, jobs=jobs, reports=reports):
                self.assertEqual(soak.disposition(conclusion, jobs, reports, failures), expected)
        jobs = {archive: "success", shard1: "cancelled", shard2: "cancelled"}
        self.assertEqual(soak.disposition("cancelled", jobs, set(), [], {shard1}), "infrastructure failure")
        self.assertEqual(soak.disposition("cancelled", {archive: "cancelled"}, set(), [], {archive}),
                         "runner cancelled")

    def test_collect_retries_only_confirmed_unassigned_cancellations(self):
        endpoint = "actions/runs/451"
        build = {"id": 1, "name": soak.ARCHIVE, "conclusion": "success"}
        shard = {"id": 2, "name": soak.SHARDS[0], "conclusion": "cancelled",
                 "runner_name": None, "steps": []}
        acquisition = {"message": "The job was not acquired by Runner of type hosted even after multiple attempts"}
        timeout = {"message": "The job has exceeded the maximum execution time"}
        running = [{"name": "macOS native Rust tests", "started_at": "2026-12-01T04:00:00Z",
                    "conclusion": "cancelled"}]
        for worker, annotations, expected in (
            (shard, [acquisition], "runner cancelled"),
            (shard, [], "infrastructure failure"),
            ({**shard, "runner_name": "GitHub Actions 42", "steps": running}, [timeout], "infrastructure failure"),
            ({**shard, "runner_name": "GitHub Actions 42"}, [acquisition], "infrastructure failure"),
            ({**shard, "steps": running}, [acquisition], "infrastructure failure"),
        ):
            with self.subTest(worker=worker, annotations=annotations):
                response = {f"{endpoint}/attempts/1/jobs?per_page=100": {"jobs": [build, worker]},
                            f"{endpoint}/artifacts?per_page=100": {"artifacts": []},
                            "check-runs/2/annotations?per_page=100": annotations}
                with patch.object(soak, "api", side_effect=response.__getitem__) as api:
                    result = soak.collect(451, endpoint, "cancelled", Path("soak-results"))
                self.assertEqual(result["status"], expected)
                self.assertEqual(api.call_count, 2 if worker["runner_name"] or worker["steps"] else 3)

    def test_cancelled_running_shard_breaks_streak(self):
        url = "https://example.test/451"
        os.environ["PROGRESS"] = json.dumps([{"attempt": 1, "status": "pass", "streak": 1}])
        jobs = [
            {"id": 1, "name": soak.ARCHIVE, "conclusion": "success"},
            {"id": 2, "name": soak.SHARDS[0], "conclusion": "cancelled",
             "runner_name": "GitHub Actions 42",
             "steps": [{"name": "macOS native Rust tests", "conclusion": "cancelled"}]},
        ]
        responses = {
            f"actions/workflows/{soak.WORKER}/dispatches": {"workflow_run_id": 451, "html_url": url},
            "actions/runs/451/attempts/1/jobs?per_page=100": {"jobs": jobs},
            "actions/runs/451/artifacts?per_page=100": {"artifacts": []},
        }
        with (patch.object(soak, "validate"),
              patch.object(soak, "api", side_effect=lambda path, payload=None: responses[path]) as api,
              patch.object(soak, "wait_for_run", return_value="cancelled"),
              contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO())):
            self.assertEqual(soak.main(), 1)
        self.assertEqual([call.args[0] for call in api.call_args_list], list(responses))
        row = json.loads(Path("soak-results/attempt-02.json").read_text())
        self.assertEqual((row["status"], row["streak"]), ("infrastructure failure", 0))
        self.assertIn(f"[cancelled]({url}/job/2)", Path("soak-results/report.md").read_text())

    def test_resume_retries_and_filing(self):
        issue_url = "https://github.com/test/repo/issues/1"
        dispatches, issues = [], []
        outcomes = iter([
            {"status": "pass"},
            {"status": "runner cancelled"},
            {"status": "pass"},
            {"status": "test failure", "failures": [{"shard": 2, "binary": "daemon", "test": "tests::example"}]},
        ])

        def api(path, payload):
            if path == "issues":
                issues.append(payload)
                return {"html_url": issue_url}
            self.assertEqual(path, f"actions/workflows/{soak.WORKER}/dispatches")
            self.assertEqual(payload["ref"], "main")
            self.assertEqual(payload["inputs"]["commit"], os.environ["GITHUB_SHA"])
            dispatches.append(payload)
            run_id = 450 + len(dispatches)
            return {"workflow_run_id": run_id, "html_url": f"https://github.com/test/repo/actions/runs/{run_id}"}

        with (patch.object(soak, "validate"),
              patch.object(soak, "ATTEMPTS_PER_PHASE", 2), patch.object(soak, "api", api),
              patch.object(soak, "wait_for_run"), patch.object(soak, "collect", side_effect=outcomes),
              contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO())):
            self.assertEqual(soak.main(), 0)
            progress = Path("output").read_text().removeprefix("progress=").strip()
            self.assertEqual([row["streak"] for row in json.loads(progress)], [1, 1])
            os.environ["PROGRESS"] = progress
            self.assertEqual(soak.main(), 1)
        self.assertEqual([row["inputs"]["attempt"] for row in dispatches], ["1", "2", "3", "4"])
        self.assertEqual(json.loads(Path("soak-results/attempt-03.json").read_text())["streak"], 2)
        self.assertEqual(len(issues), 1)
        self.assertIn("tests::example", issues[0]["body"])
        self.assertIn("actions/runs/454", issues[0]["body"])
        self.assertIn(issue_url, Path("soak-results/report.md").read_text())

    def test_queued_worker_continues_across_phases(self):
        now = 0
        dispatches = []

        def sleep(seconds):
            nonlocal now
            now += seconds

        def api(path, payload=None):
            if path.endswith("/dispatches"):
                dispatches.append(int(payload["inputs"]["attempt"]))
                run_id = 450 + len(dispatches)
                return {"workflow_run_id": run_id, "html_url": f"https://example.test/{run_id}"}
            if path == "actions/runs/451" or now >= 160 * 60:
                return {"run_attempt": 1, "status": "completed", "conclusion": "success"}
            self.assertEqual(path, "actions/runs/452")
            return {"run_attempt": 1, "status": "queued" if now < 140 * 60 else "in_progress"}

        os.environ["ROUNDS"] = "2"
        with (patch.object(soak, "validate"), patch.object(soak, "api", api),
              patch.object(soak, "PHASE_SECONDS", 120 * 60),
              patch.object(soak.time, "monotonic", lambda: now),
              patch.object(soak.time, "sleep", sleep),
              patch.object(soak, "cancel_worker") as cancel_worker,
              patch.object(soak, "collect", return_value={"status": "pass"}) as collect,
              contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO())):
            self.assertEqual(soak.main(), 0)
            progress = Path("output").read_text().removeprefix("progress=").strip()
            self.assertEqual([(row["run"], row["streak"]) for row in json.loads(progress)], [(451, 1), (452, 1)])
            os.environ["PROGRESS"] = progress
            self.assertEqual(soak.main(), 0)
        cancel_worker.assert_not_called()
        self.assertEqual(dispatches, [1, 2])
        self.assertEqual([call.args[0] for call in collect.call_args_list], [451, 452])
        self.assertEqual(json.loads(Path("soak-results/attempt-02.json").read_text())["streak"], 2)
        self.assertIn("2/2 consecutive passes", Path("soak-results/report.md").read_text())

    def test_final_phase_cancels_a_worker_it_cannot_handoff(self):
        previous = {"attempt": 2, "run": 452, "url": "https://example.test/452",
                    "streak": 1, "status": "waiting"}
        os.environ.update(PROGRESS=json.dumps([previous]), FINAL_PHASE="true")
        with (patch.object(soak, "validate"), patch.object(soak, "wait_for_run", return_value=None),
              patch.object(soak, "api") as api, patch.object(soak, "gh") as gh,
              contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO())):
            self.assertEqual(soak.main(), 1)
        api.assert_not_called()
        gh.assert_called_once_with("run", "cancel", "452", "--force", "--repo", "test/repo")
        row = json.loads(Path("soak-results/attempt-02.json").read_text())
        self.assertEqual(row["status"], "capacity wait expired")
        self.assertEqual(row["streak"], 1)

    def test_polling_error_cancels_an_abandoned_worker(self):
        dispatched = {"workflow_run_id": 451, "html_url": "https://example.test/451"}
        with (patch.object(soak, "validate"), patch.object(soak, "api", return_value=dispatched),
              patch.object(soak, "wait_for_run", side_effect=ValueError("could not read worker")),
              patch.object(soak, "gh") as gh,
              contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO())):
            self.assertEqual(soak.main(), 1)
        gh.assert_called_once_with("run", "cancel", "451", "--force", "--repo", "test/repo")
        report = Path("soak-results/report.md").read_text()
        self.assertIn("could not read worker", report)

    def test_junit_keeps_binary_and_test_names(self):
        report = io.StringIO("""<testsuites><testsuite name="daemon::integration">
          <testcase name="pass"/><testcase name="fence::assertion"><failure/></testcase>
          <testcase name="rpc::timeout"><error type="timeout"/></testcase>
        </testsuite></testsuites>""")
        self.assertEqual(soak.junit_failures(report), [
            {"binary": "daemon::integration", "test": "fence::assertion"},
            {"binary": "daemon::integration", "test": "rpc::timeout"},
        ])

    def test_round_runs_ci_build_and_shard_commands(self):
        # The lane runs the selection in one job (ov-1861); the soak keeps three
        # serial shards, with the same build, setup and test commands.
        ci = (WORKFLOWS / "macos.yml").read_text().split("  rust-macos-tests:\n", 1)[1].split("  # The Mac half", 1)[0]
        worker = (WORKFLOWS / soak.WORKER).read_text()
        for start, end in (
            ("      - run: rustup", "      - name: Cache the pinned tmux build"),
            ("      - name: Cache the pinned tmux build", "      - name: Extract archive"),
        ):
            with self.subTest(start=start):
                self.assertIn(ci[ci.index(start):ci.index(end)].strip(), worker)
        command = next(line.strip() for line in ci.splitlines() if "cargo nextest run --profile ci" in line)
        command = command.replace(' -E "$selection"', ' --partition hash:${{ matrix.shard }}/3 -E "$selection"')
        self.assertIn(command + ' --config-file "$config"\n', worker)
        self.assertIn("    needs: rust-macos-build\n", worker)
        self.assertIn("      max-parallel: 1\n", worker)
        self.assertEqual(worker.count("          ref: ${{ inputs.commit }}"), 2)


if __name__ == "__main__":
    unittest.main()
