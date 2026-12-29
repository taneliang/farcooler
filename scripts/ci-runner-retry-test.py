#!/usr/bin/env python3
import datetime
import importlib.util
import json
import os
import pathlib
import subprocess
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location("retry", "scripts/ci-runner-retry.py")
retry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(retry)

CREATED = "2026-12-23T18:20:00Z"


class RetryTest(unittest.TestCase):
    def setUp(self):
        self.event = {"workflow_run": {"id": 123, "name": "CI", "head_branch": "main", "event": "push",
                                       "status": "completed",
                                       "run_attempt": 2, "conclusion": "failure"}}
        self.shards = [dict(id=i, name=f"Rust native tests (macOS {n}/2)",
                            conclusion="cancelled", steps=[], runner_name="",
                            completed_at="2026-11-23T14:29:20Z")
                       for n, i in [(1, 456), (2, 789)]]
        self.attempts = {1: [dict(j, conclusion="success", steps=[{"name": "test"}],
                                  runner_name="runner") for j in self.shards],
                         2: self.shards}

    def api(self, path):
        if path.startswith("check-runs/"):
            return [{"message": retry.MESSAGE}]
        attempt = int(path.split("/attempts/")[1].split("/")[0])
        return {"jobs": self.attempts[attempt]}

    def test_later_attempt_siblings_and_retry_bound(self):
        for expected in (456, 789):
            job = retry.retry_job(self.event, self.api)
            self.assertEqual(job, expected)
            self.event['workflow_run']['run_attempt'] += 1
            self.attempts[self.event['workflow_run']['run_attempt']] = [
                dict(self.shards[0 if job == 456 else 1], id=job + 1000,
                     completed_at="2026-11-23T14:59:20Z")]
        self.assertEqual(retry.retry_job(self.event, self.api), 1456)
        self.event['workflow_run']['run_attempt'] = retry.MAX_ATTEMPTS
        self.assertIsNone(retry.retry_job(self.event, self.api))

    def test_first_failure_reruns_failed_jobs_once(self):
        self.event['workflow_run']['run_attempt'] = 1
        self.attempts[1] = [dict(self.shards[0], conclusion='failure'),
                            dict(self.shards[1], conclusion='success')]
        jobs = retry.failed_retry(self.event, self.api)
        self.assertEqual([job['id'] for job in jobs], [456])
        self.event['workflow_run']['run_attempt'] = 2
        self.attempts[2] = [dict(self.shards[0], conclusion='failure')]
        self.assertIsNone(retry.failed_retry(self.event, self.api))

    def test_failed_retry_excludes_branches_and_pull_requests(self):
        self.event['workflow_run']['run_attempt'] = 1
        self.attempts[1] = [dict(self.shards[0], conclusion='failure')]
        for key, value in [('head_branch', 'other'), ('event', 'pull_request')]:
            old = self.event['workflow_run'][key]
            self.event['workflow_run'][key] = value
            self.assertIsNone(retry.failed_retry(self.event, self.api))
            self.event['workflow_run'][key] = old

    def test_landing_candidates_are_retried_like_main(self):
        self.event['workflow_run'].update(head_branch='landing/0123456789abcdef', run_attempt=1)
        self.attempts[1] = [dict(self.shards[0], conclusion='failure')]
        self.assertEqual([job['id'] for job in retry.failed_retry(self.event, self.api)], [456])
        self.assertEqual(retry.retry_job(dict(workflow_run=dict(self.event['workflow_run'], run_attempt=2)), self.api), 456)
        for branch in ('landing/', 'landing', 'feature/landing/x'):
            self.event['workflow_run']['head_branch'] = branch
            self.assertIsNone(retry.failed_retry(self.event, self.api))

    def test_a_replaced_or_deleted_candidate_is_not_rerun(self):
        branch = 'landing/0123456789abcdef'
        self.event['workflow_run'].update(head_branch=branch, head_sha='a' * 40, run_attempt=1)
        job = dict(self.shards[0], conclusion='failure')
        for tip, expected in [('a' * 40, 1), ('b' * 40, 0), (None, 0)]:
            with self.subTest(tip=tip), tempfile.TemporaryDirectory() as d:
                root = pathlib.Path(d)
                (root / 'event').write_text(json.dumps(self.event))
                env = {'GITHUB_REPOSITORY': 'owner/repo', 'GITHUB_EVENT_PATH': str(root / 'event'),
                       'GITHUB_STEP_SUMMARY': str(root / 'summary')}
                current = self.event['workflow_run'].copy()
                posts = []

                def gh(args, **kwargs):
                    path = args[-1]
                    if path.endswith('/runs/123'):
                        return json.dumps(current).encode()
                    if path.endswith(f'/git/matching-refs/heads/{branch}'):
                        # A longer branch with the same prefix is another group's.
                        refs = [{'ref': f'refs/heads/{branch}0', 'object': {'sha': 'a' * 40}}]
                        if tip:
                            refs.append({'ref': f'refs/heads/{branch}', 'object': {'sha': tip}})
                        return json.dumps(refs).encode()
                    if path.endswith('/logs'):
                        return 'test example::broken ... FAILED\n'
                    if '--method' in args:
                        posts.append(path)
                        current.update(run_attempt=2, status='queued', conclusion=None)
                        return b''
                    return json.dumps([{'jobs': [job]}]).encode()

                with mock.patch.dict(os.environ, env), mock.patch.object(retry.subprocess, 'check_output', side_effect=gh), mock.patch.object(retry.time, 'sleep'):
                    retry.main()
                self.assertEqual(len(posts), expected)

    def test_summary_and_second_failure(self):
        self.event['workflow_run']['run_attempt'] = 1
        job = dict(self.shards[0], conclusion='failure')
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            (root / 'event').write_text(json.dumps(self.event))
            env = {'GITHUB_REPOSITORY': 'owner/repo', 'GITHUB_EVENT_PATH': str(root / 'event'),
                   'GITHUB_STEP_SUMMARY': str(root / 'summary')}
            current = self.event['workflow_run'].copy()
            posts = []

            def gh(args, **kwargs):
                path = args[-1]
                if path.endswith('/runs/123'):
                    return json.dumps(current).encode()
                if path.endswith('/logs'):
                    return 'test example::broken ... FAILED\n'
                if '--method' in args:
                    posts.append(path)
                    current.update(run_attempt=2, status="queued", conclusion=None)
                    return b''
                return json.dumps([{'jobs': [job]}]).encode()

            with mock.patch.dict(os.environ, env), mock.patch.object(retry.subprocess, 'check_output', side_effect=gh), mock.patch.object(retry.time, 'sleep'):
                retry.main()
                self.assertIn(job['name'], (root / 'summary').read_text())
                self.assertIn('example::broken', (root / 'summary').read_text())
                retry.main()  # Duplicate completion for the original attempt.
                current.update(status="completed", conclusion="failure")
                self.event['workflow_run'].update(current)
                (root / 'event').write_text(json.dumps(self.event))
                retry.main()
            self.assertEqual(posts, ['repos/owner/repo/actions/runs/123/rerun-failed-jobs'])

    def test_agentkit_removal_carried_cancellation_gets_a_retry(self):
        # Run 45191956221. Attempt 2 copied the build's cancellation without
        # its check annotation. Only the Mac tests had actually been rerun.
        build = dict(id=137752581918, name="Swift (app build + bundle checks)",
                     conclusion="cancelled", steps=[], runner_name="",
                     completed_at="2026-11-23T14:29:20Z")
        tests = dict(id=137752581792, name="Swift (AgentKit + Mac tests)",
                     conclusion="cancelled", steps=[], runner_name="",
                     completed_at=build["completed_at"])
        copied = dict(build, id=137765399570, runner_name=None)
        self.event["workflow_run"].update(id=45191956221, conclusion="cancelled")
        self.attempts = {
            1: [tests, build],
            2: [dict(tests, id=137765397217, conclusion="success",
                     steps=[{"name": "Set up job"}], runner_name="GitHub Actions 1000021234"), copied],
        }

        def api(path):
            if path.startswith("check-runs/"):
                return [{"message": retry.MESSAGE}] if str(build["id"]) in path else []
            return self.api(path)

        self.assertEqual(retry.retry_job(self.event, api), copied["id"])

        # Attempt 2 is still current after three rejected submissions. The
        # independent recovery controller must select the same copied job.
        current = self.event["workflow_run"].copy()
        posts = []
        with tempfile.TemporaryDirectory() as d:
            event = pathlib.Path(d) / "event"
            event.write_text(json.dumps(self.event))
            env = {"GITHUB_REPOSITORY": "owner/repo", "GITHUB_EVENT_PATH": str(event)}
            recovery = {"workflow_run": {"display_title": "Retry CI 45191956221 attempt 2"}}

            def gh(args, **kwargs):
                path = args[-1].removeprefix("repos/owner/repo/")
                if "--method" in args:
                    posts.append(path)
                    if len(posts) <= retry.SUBMISSION_TRIES:
                        raise subprocess.CalledProcessError(1, args)
                    current.update(run_attempt=3, status="queued", conclusion=None)
                    raise subprocess.TimeoutExpired(args, kwargs["timeout"])
                if path == "actions/runs/45191956221":
                    return json.dumps(current).encode()
                # Simulate a stale artifact from a controller that died
                # between reserving and submitting the rerun.
                if path.startswith("actions/artifacts?"):
                    return json.dumps([{"artifacts": [{
                        "name": "runner-retry-45191956221-attempt-2", "expired": False
                    }]}]).encode()
                return json.dumps([api(path)]).encode()

            with mock.patch.dict(os.environ, env), mock.patch.object(retry.subprocess, 'check_output', side_effect=gh), mock.patch.object(retry.time, 'sleep'):
                with self.assertRaisesRegex(RuntimeError, "Could not confirm"):
                    retry.main()
                self.assertEqual(current["run_attempt"], 2)
                event.write_text(json.dumps(recovery))
                with mock.patch.object(retry.sys, "argv", ["ci-runner-retry.py", "--recover"]):
                    retry.main()
                    retry.main()  # Redelivery cannot resubmit the uncertain POST.
            self.assertEqual(posts, [f"actions/jobs/{copied['id']}/rerun"] * (retry.SUBMISSION_TRIES + 1))
            self.assertEqual(current["run_attempt"], 3)

        # A later, unrelated cancellation of the same job cannot inherit the
        # original acquisition annotation.
        self.attempts[3] = [dict(copied, id=137778665576, completed_at="2026-11-23T15:10:34Z")]
        self.event["workflow_run"]["run_attempt"] = 3
        self.assertIsNone(retry.retry_job(self.event, api))
        self.attempts[3][0].update(conclusion="success", steps=[{"name": "Set up job"}],
                                  runner_name="GitHub Actions 1000021238")
        self.event["workflow_run"].update(run_attempt=3, conclusion="success")
        self.assertIsNone(retry.retry_job(self.event, api))

    def test_stale_completion_does_not_reserve_a_retry(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            event = root / "event"
            event.write_text(json.dumps(self.event))
            env = {"GITHUB_REPOSITORY": "owner/repo", "GITHUB_EVENT_PATH": str(event)}
            with mock.patch.dict(os.environ, env), mock.patch.object(
                    retry.subprocess, "check_output", return_value=b'{"status":"completed","run_attempt":3}') as gh:
                retry.main()
            gh.assert_called_once_with(["gh", "api", "repos/owner/repo/actions/runs/123"], timeout=retry.REQUEST_TIMEOUT)

    def test_parse_real_failure_lines(self):
        # Run 43985211994, job 133713551594, including nextest ANSI colors.
        log = ("2026-11-17T00:23:01.9992469Z     test workflow_service_admitted_ci_recovers_original_bundle_after_reconfiguration ... FAILED\n"
               "2026-11-17T00:23:12.0084320Z \x1b[31;1m        FAIL\x1b[0m [   0.333s] (1470/1811) \x1b[35;1mfarcooler-daemon::workflow_service_over_socket\x1b[0m \x1b[34;1mworkflow_service_admitted_ci_recovers_original_bundle_after_reconfiguration\x1b[0m\n")
        self.assertEqual(retry.failed_tests(log), [
            'farcooler-daemon::workflow_service_over_socket workflow_service_admitted_ci_recovers_original_bundle_after_reconfiguration',
            'workflow_service_admitted_ci_recovers_original_bundle_after_reconfiguration'])

    def test_unrelated_failures_are_not_retried(self):
        for key, value in [('head_branch', 'other'), ('event', 'pull_request'), ('conclusion', 'success')]:
            old = self.event['workflow_run'][key]
            self.event['workflow_run'][key] = value
            self.assertIsNone(retry.retry_job(self.event, self.api))
            self.event['workflow_run'][key] = old
        self.attempts[2] = [dict(j, conclusion='failure', steps=[{'name': 'test'}], runner_name='runner')
                            for j in self.shards]
        self.assertIsNone(retry.retry_job(self.event, self.api))

    def native(self, **run):
        """A Native run on main whose Simulator job never got a machine (run 51130052920)."""
        self.event["workflow_run"].update(
            dict(id=51130052920, name="Native", run_number=40, head_sha="a" * 40,
                 run_attempt=1, conclusion="cancelled"), **run)
        done = dict(conclusion="success", steps=[{"name": "Set up job"}], runner_name="GitHub Actions 1000039596",
                    completed_at="2026-12-22T18:20:00Z")
        self.attempts = {1: [
            dict(done, id=157951205876, name="The core's wasm"),
            dict(id=157953231221, name="iOS Simulator build and smoke test", conclusion="cancelled",
                 steps=[], runner_name="", completed_at="2026-12-22T18:36:00Z")]}

    def run_main(self, newer=(), annotation=retry.MESSAGE, hours=0, issues=(), recover=False, refuse=False):
        """The paths main() posts to for the event, with `newer` listed beside its own run.

        `hours` after the run was started; the issues it opens go to self.told."""
        run = self.event["workflow_run"]
        current, posts, self.told = dict(run), [], []
        started = datetime.datetime.fromisoformat(CREATED.replace("Z", "+00:00")).timestamp()

        def gh(args, **kwargs):
            path = args[-1].removeprefix("repos/owner/repo/")
            if path == "issues":
                self.told.append(dict(a.split("=", 1) for a in args if a.startswith(("title=", "body="))))
                return b""
            if path.startswith("issues?"):
                return json.dumps([{"title": title} for title in issues]).encode()
            if "--method" in args:
                posts.append(path)
                if refuse:
                    raise subprocess.CalledProcessError(1, args)
                current.update(run_attempt=run["run_attempt"] + 1, status="queued", conclusion=None)
                return b""
            if path == f"actions/runs/{run['id']}":
                return json.dumps(current).encode()
            if path.startswith(("actions/workflows/native.yml/runs?branch=main&",
                                "actions/workflows/testflight.yml/runs?branch=main&event=workflow_dispatch&",
                                "actions/workflows/nightly.yml/runs?branch=main&")):
                return json.dumps({"workflow_runs": [*newer, current]}).encode()
            if path.startswith("check-runs/"):
                return json.dumps([[{"message": annotation}]]).encode()
            if path.endswith("/logs"):
                return "test example::broken ... FAILED\n"
            return json.dumps([self.api(path)]).encode()

        with tempfile.TemporaryDirectory() as d:
            event = pathlib.Path(d) / "event"
            event.write_text(json.dumps({"workflow_run": {
                "display_title": f"Retry CI {run['id']} attempt {run['run_attempt']}"}} if recover else self.event))
            env = {"GITHUB_REPOSITORY": "owner/repo", "GITHUB_EVENT_PATH": str(event),
                   "GITHUB_STEP_SUMMARY": str(pathlib.Path(d) / "summary")}
            argv = ["ci-runner-retry.py"] + ["--recover"] * recover
            with mock.patch.dict(os.environ, env), mock.patch.object(
                    retry.subprocess, "check_output", side_effect=gh), mock.patch.object(retry.time, "sleep"), \
                    mock.patch.object(retry.time, "time", return_value=started + hours * 3600), \
                    mock.patch.object(retry.sys, "argv", argv):
                if refuse:
                    with self.assertRaisesRegex(RuntimeError, "Could not confirm"):
                        retry.main()
                else:
                    retry.main()
        return posts

    def test_workflow_lists_match_the_script(self):
        text = pathlib.Path(".github/workflows/ci-runner-retry.yml").read_text()
        self.assertIn(retry.NIGHTLY, retry.WORKFLOWS)
        self.assertIn(f"\nname: {retry.NIGHTLY}\n", pathlib.Path(".github/workflows/nightly.yml").read_text())
        self.assertIn("startsWith(github.event.workflow_run.path, '.github/workflows/nightly.yml')", text)
        self.assertIn(f"workflows: [{', '.join(retry.WORKFLOWS)}]\n", text)
        testflight = pathlib.Path(".github/workflows/testflight.yml").read_text()
        self.assertIn(f"\nname: {retry.TESTFLIGHT}\n", testflight)
        self.assertIn(f"\nrun-name: {retry.UPLOAD.removesuffix('upload')}${{{{ inputs.action }}}}\n", testflight)
        self.assertIn("\n        options: [check, upload]\n", testflight)
        self.assertIn(f"startsWith(github.event.workflow_run.path, '{retry.TESTFLIGHT_PATH}')", text)
        self.assertIn(f"\nname: {retry.NATIVE}\n", pathlib.Path(".github/workflows/native.yml").read_text())
        self.assertIn(f"workflows: [{retry.NATIVE}]\n",
                      pathlib.Path(".github/workflows/native-supersede.yml").read_text())

    def test_native_run_that_never_got_a_machine_is_rerun(self):
        self.native()
        self.assertEqual(self.run_main(), ["actions/jobs/157953231221/rerun"])
        # The same ceiling as CI and macOS.
        for attempt, posts in ((retry.MAX_ATTEMPTS - 1, 1), (retry.MAX_ATTEMPTS, 0)):
            self.native(run_attempt=attempt)
            self.attempts.update({n: self.attempts[1] for n in range(2, attempt + 1)})
            self.assertEqual(len(self.run_main()), posts)

    def testflight(self, **run):
        """The owner's upload whose Mac build never got a machine (run 51379360579)."""
        self.event["workflow_run"].update(
            dict(id=51379360579, name="TestFlight upload", display_title="TestFlight upload",
                 path=retry.TESTFLIGHT_PATH, event="workflow_dispatch",
                 actor={"login": "owner"}, triggering_actor={"login": "owner"},
                 created_at=CREATED,
                 run_number=1, head_sha="a" * 40, run_attempt=1, conclusion="cancelled"), **run)
        done = dict(conclusion="success", steps=[{"name": "Set up job"}], runner_name="GitHub Actions 1000039596",
                    completed_at="2026-12-23T18:20:00Z")
        self.attempts = {1: [
            dict(done, id=1, name="Is Apple's side ready?"), dict(done, id=2, name="The core's wasm"),
            dict(id=3, name="Build the app", conclusion="cancelled", steps=[], runner_name="",
                 completed_at="2026-12-23T19:36:00Z")]}

    def test_testflight_job_that_never_got_a_machine_is_rerun(self):
        self.testflight()
        self.assertEqual(self.run_main(), ["actions/jobs/3/rerun"])

    def later_testflight(self, attempt):
        self.testflight(run_attempt=attempt, triggering_actor={"login": "github-actions[bot]"})
        self.attempts.update({n: self.attempts[1] for n in range(2, attempt + 1)})

    def test_testflight_is_retried_for_12_hours_then_the_manager_is_told(self):
        for attempt, hours in ((8, 2.6), (45, 11.99)):  # Run 51644338729 stopped at 8.
            self.later_testflight(attempt)
            self.assertEqual(self.run_main(hours=hours), ["actions/jobs/3/rerun"])
            self.assertEqual(self.told, [])
        for attempt, hours, why in ((46, 12, "retried for 12 hours"), (51, 11, "no more than 50 reruns")):
            self.later_testflight(attempt)
            self.assertEqual(self.run_main(hours=hours), [])
            [issue] = self.told
            self.assertIn("no Mac took run 51379360579", issue["title"])
            self.assertIn("https://github.com/owner/repo/actions/runs/51379360579", issue["body"])
            self.assertIn(why, issue["body"])
        # Once: not again while the issue is open.
        self.assertEqual(self.run_main(hours=13, issues=[issue["title"]]), [])
        self.assertEqual(self.told, [])

    def test_only_a_run_no_mac_took_is_told_about(self):
        self.later_testflight(46)
        self.run_main(hours=12, annotation="The run was canceled by @owner.")
        self.assertEqual(self.told, [])
        newer = dict(self.event["workflow_run"], id=2, run_number=2)
        self.run_main([newer], hours=12)
        self.assertEqual(self.told, [])
        # CI and macOS stop at 8, as they did.
        self.native(run_attempt=8, path=".github/workflows/native.yml", event="push")
        self.assertEqual((self.run_main(hours=1), self.told), ([], []))

    def test_testflight_rerun_github_never_takes_is_told_by_the_recovery_alone(self):
        for recover, told in ((False, 0), (True, 1)):
            self.testflight()
            self.assertEqual(len(self.run_main(hours=1, recover=recover, refuse=True)), retry.SUBMISSION_TRIES)
            self.assertEqual(len(self.told), told)

    def test_both_controllers_can_open_the_issue(self):
        for name in ("ci-runner-retry.yml", "ci-runner-retry-recover.yml"):
            self.assertIn("\n  issues: write\n", pathlib.Path(".github/workflows", name).read_text())

    def test_testflight_real_failure_or_cancel_is_not_rerun(self):
        failed = dict(id=4, name="Sign and upload", conclusion="failure", steps=[{"name": "Sign and upload"}],
                      runner_name="runner", completed_at="2026-12-23T19:20:00Z")
        for conclusion in ("failure", "cancelled"):
            self.testflight(conclusion="failure")
            self.attempts[1] = [*self.attempts[1][:2], dict(failed, conclusion=conclusion)]
            self.assertEqual(self.run_main(), [])
        # The owner's own cancel leaves a waiting job looking the same, but for the annotation.
        self.testflight()
        self.assertEqual(self.run_main(annotation="The run was canceled by @owner."), [])

    def test_only_the_owners_testflight_run_is_rerun(self):
        for change in (dict(path=".github/workflows/other.yml"), dict(actor={"login": "someone"}), dict(actor={"login": "github-actions[bot]"}), dict(actor=None),
                       dict(actor={"login": "someone"}, triggering_actor={"login": "owner"}),
                       dict(head_branch="landing/0123456789abcdef"), dict(head_branch="other"), dict(event="push")):
            with self.subTest(change=change):
                self.testflight(**{"head_branch": "main", **change})
                self.assertEqual(self.run_main(), [])

    def test_testflight_run_is_not_brought_back_beside_a_newer_upload(self):
        newer = dict(run_number=2, name="TestFlight upload", path=retry.TESTFLIGHT_PATH, display_title="TestFlight upload", event="workflow_dispatch",
                     head_branch="main", head_sha="a" * 40, actor={"login": "owner"})
        self.testflight()
        self.assertEqual(self.run_main([newer]), [])
        for change in (dict(display_title="TestFlight check"), dict(actor={"login": "someone"}), dict(run_number=0)):
            with self.subTest(change=change):
                self.testflight()
                self.assertEqual(len(self.run_main([dict(newer, **change)])), 1)

    def nightly(self, attempt=1, **run):
        """A scheduled night whose Mac job never got a machine."""
        self.event["workflow_run"].update(
            dict(id=52000000000, name="Nightly", path=".github/workflows/nightly.yml", event="schedule",
                 created_at=CREATED, run_number=7, head_sha="a" * 40, run_attempt=attempt,
                 conclusion="cancelled"), **run)
        jobs = [dict(id=1, name="Daemon production timing", conclusion="success", steps=[{"name": "Set up job"}],
                     runner_name="runner", completed_at="2026-12-23T18:30:00Z"),
                dict(id=3, name="Full Rust (macOS)", conclusion="cancelled", steps=[], runner_name="",
                     completed_at="2026-12-23T19:36:00Z")]
        self.attempts = {n: jobs for n in range(1, attempt + 1)}

    def test_nightly_job_no_mac_took_is_rerun_for_12_hours(self):
        for attempt, hours, event in ((1, 0.3, "schedule"), (1, 0.3, "workflow_dispatch"), (45, 11.99, "schedule")):
            self.nightly(attempt, event=event)
            self.assertEqual(self.run_main(hours=hours), ["actions/jobs/3/rerun"])
            self.assertEqual(self.told, [])
        self.nightly(46)
        self.assertEqual(self.run_main(hours=12), [])
        [issue] = self.told
        self.assertIn("Nightly: no Mac took run 52000000000", issue["title"])
        self.assertIn("run Nightly from Actions", issue["body"])
        self.assertNotIn("upload", issue["body"])

    def test_nightly_tests_that_ran_and_failed_are_not_rerun(self):
        failed = dict(id=4, name="Full Rust (macOS)", conclusion="failure", steps=[{"name": "test"}],
                      runner_name="runner", completed_at="2026-12-23T19:36:00Z")
        for attempt in (1, 2):
            self.nightly(attempt, conclusion="failure")
            self.attempts[attempt] = [failed]
            self.assertEqual(self.run_main(), [])
        # Beside a job no Mac took, only that one is rerun.
        self.nightly(conclusion="failure")
        self.attempts[1] = [*self.attempts[1], dict(failed, name="Daemon production timing")]
        self.assertEqual(self.run_main(), ["actions/jobs/3/rerun"])

    def test_nightly_is_not_rerun_off_main_or_beside_a_newer_night(self):
        for change in (dict(head_branch="other"), dict(event="push")):
            self.nightly(**{"head_branch": "main", **change})
            self.assertEqual(self.run_main(), [])
        self.nightly(head_branch="main", event="schedule")
        newer = dict(self.event["workflow_run"], id=2, run_number=8)
        self.assertEqual(self.run_main([newer]), [])
        self.assertEqual(len(self.run_main([dict(newer, run_number=6)])), 1)

    def test_native_real_failure_is_not_rerun(self):
        failed = dict(id=1, name="Android emulator walk", conclusion="failure",
                      steps=[{"name": "Sign-in walk"}], runner_name="runner", completed_at="2026-12-22T19:20:00Z")
        self.native(conclusion="failure")
        self.attempts[1] = [failed]
        self.assertEqual(self.run_main(), [])
        # Beside a job that never got a machine, only that job is rerun.
        self.native(conclusion="failure")
        self.attempts[1].append(failed)
        self.assertEqual(self.run_main(), ["actions/jobs/157953231221/rerun"])
        # The Mac lane's red tests still get their one rerun.
        self.event["workflow_run"]["name"] = "macOS"
        self.assertEqual(self.run_main(), ["actions/runs/51130052920/rerun-failed-jobs"])

    def test_replaced_native_run_is_not_brought_back(self):
        newer = dict(id=2, run_number=41, head_sha="b" * 40, head_branch="main", event="push", status="pending")
        self.native()
        self.assertEqual(self.run_main([newer]), [])
        # Not replaced: an older run, the same commit's, or a pull request's.
        for change in (dict(run_number=39), dict(head_sha="a" * 40), dict(event="pull_request")):
            with self.subTest(change=change):
                self.native()
                self.assertEqual(len(self.run_main([dict(newer, **change)])), 1)
        # A run cancelled by hand or by --supersede has another annotation.
        self.native()
        self.assertEqual(self.run_main(annotation="The run was canceled by @github-actions[bot]."), [])

    def test_waiting_native_runs_give_way_to_a_newer_commit(self):
        def run(id, number, sha, status="pending", **more):
            return dict(dict(id=id, run_number=number, head_sha=sha, head_branch="main", event="push",
                             status=status, name="Native"), **more)
        newest = run(9, 50, "f" * 40)
        listed = [newest, run(8, 51, "e" * 40), run(7, 49, "d" * 40), run(6, 48, "c" * 40),
                  run(5, 47, "f" * 40), run(4, 46, "b" * 40, event="pull_request"),
                  run(3, 45, "a" * 40, event="workflow_dispatch"), run(2, 44, "9" * 40)]
        live = {r["id"]: dict(r) for r in listed}
        live[6]["status"] = "in_progress"  # Its turn came after the list was made.
        posts, paths = [], []

        def get(path):
            paths.append(path)
            if path.startswith("actions/workflows/"):
                return {"workflow_runs": listed}
            return live[int(path.rsplit("/", 1)[1])]

        retry.supersede({"workflow_run": newest}, get, posts.append)
        # 7 and 2 are pushes' runs. 3 is as old, and was started by hand (ov-2214).
        self.assertEqual(posts, ["actions/runs/7/cancel", "actions/runs/2/cancel"])
        # Canary and Nightly wait in the same queue: only Native's runs are listed.
        self.assertEqual(paths[0], "actions/workflows/native.yml/runs?branch=main&status=pending&per_page=100")

        # One refusal is reported, and does not keep the others waiting.
        def refuse(path):
            posts.append(path)
            if path == "actions/runs/7/cancel":
                raise subprocess.CalledProcessError(1, "gh")
        posts.clear()
        with self.assertRaisesRegex(RuntimeError, r"left waiting: \[7\]"):
            retry.supersede({"workflow_run": newest}, get, refuse)
        self.assertEqual(posts, ["actions/runs/7/cancel", "actions/runs/2/cancel"])

        # A newer run started by hand replaces a push's waiting run as a push's does.
        posts.clear()
        retry.supersede({"workflow_run": dict(newest, event="workflow_dispatch")}, get, posts.append)
        self.assertEqual(posts, ["actions/runs/7/cancel", "actions/runs/2/cancel"])

        posts.clear()
        retry.supersede({"workflow_run": dict(newest, name="Canary")}, get, posts.append)
        self.assertEqual(posts, [])


if __name__ == '__main__':
    unittest.main()
