#!/usr/bin/env python3
"""Retry CI test failures once and retry hosted runner acquisition.

On main, and on a landing group's candidate branch (`landing/<id>`, ov-1269):
a candidate's run is the verdict main reuses, so it gets main's retries.

Native (ov-2059) gets only the retry of runner acquisition. Its runs on main
take turns at the one background Mac, so one a newer commit's run replaces is
not brought back, and `--supersede` (native-supersede.yml) cancels those a push
started that are still waiting for their turn. One started by hand stays (ov-2214).

TestFlight (ov-2084) gets the same one retry, on the runs the repository's owner
started from main and no others. The rerun is the owner's run still: the same
commit and inputs, with `github.actor` unchanged, which testflight.yml asks for.
It goes on for 12 hours rather than MAX_ATTEMPTS, and when it ends without a Mac
an issue says so (ov-2163), as nightly-report.py does for a red night: a GitHub
runner has no way to reach the manager's own computer.

Nightly (ov-2203) gets that longer retry too, for runs of main, scheduled or
started by hand, and no rerun of a red job. A later Nightly run replaces it.
"""
import datetime
import html
import json
import os
import re
import subprocess
import sys
import time

MESSAGE = "The job was not acquired by Runner of type hosted even after multiple attempts"
NATIVE = "Native"
TESTFLIGHT = "TestFlight"
TESTFLIGHT_PATH = ".github/workflows/testflight.yml"
# testflight.yml's run-name for an upload, where `check` is the other action.
UPLOAD = f"{TESTFLIGHT} upload"
NIGHTLY = "Nightly"
# ci-runner-retry.yml's `workflows`: CI, the Mac lane beside it (ov-1723), and
# the native app's builds (ov-2059) and the owner's uploads of it (ov-2084), and
# the nightly checks (ov-2203).
WORKFLOWS = ("CI", "macOS", NATIVE, TESTFLIGHT, NIGHTLY)
# A red run of these is a verdict: only a job that got no machine is rerun.
ACQUISITION_ONLY = (NATIVE, TESTFLIGHT, NIGHTLY)
# Retried for hours, not MAX_ATTEMPTS, with an issue when that ends without a Mac.
LONG_RETRY = (TESTFLIGHT, NIGHTLY)
# Count the original attempt and any manual attempts against this ceiling.
MAX_ATTEMPTS = 8
# A LONG_RETRY run nobody's Mac takes is retried for this long after it was first
# started. Each attempt waits about 15 minutes, so 12 hours is about 45 of them.
RETRY_HOURS = 12
# GitHub reruns a run 50 times at most, so attempt 51 is the last.
GITHUB_LAST_ATTEMPT = 51
SUBMISSION_TRIES = 3
RECONCILE_DELAY = 10
REQUEST_TIMEOUT = 20


def retried_branch(branch):
    """main, or a landing group's candidate branch."""
    return branch == "main" or (branch.startswith("landing/") and len(branch) > len("landing/"))


def workflow_of(run):
    """The run's workflow name.

    The API's `name` is the run's title where a workflow sets run-name, as
    testflight.yml does, so that one is known by its file.
    """
    return TESTFLIGHT if run.get("path", "").split("@")[0] == TESTFLIGHT_PATH else run["name"]


def retried_run(run):
    """Whether this controller may rerun the run at all, whatever became of it."""
    if workflow_of(run) == TESTFLIGHT:
        owner = os.environ["GITHUB_REPOSITORY"].split("/")[0]
        # GitHub logins ignore case.
        return (run["event"] == "workflow_dispatch" and run["head_branch"] == "main"
                and ((run.get("actor") or {}).get("login") or "").lower() == owner.lower())
    if workflow_of(run) == NIGHTLY:
        return run["event"] in ("schedule", "workflow_dispatch") and run["head_branch"] == "main"
    return run["event"] == "push" and retried_branch(run["head_branch"])


def over(run, now):
    """Why this LONG_RETRY run gets no more retries, in words, or None."""
    started = datetime.datetime.fromisoformat(run["created_at"].replace("Z", "+00:00")).timestamp()
    if now - started >= RETRY_HOURS * 3600:
        return f"It was retried for {RETRY_HOURS} hours."
    if run["run_attempt"] >= GITHUB_LAST_ATTEMPT:
        return f"GitHub allows no more than {GITHUB_LAST_ATTEMPT - 1} reruns of a run."
    return None


def tell(run, why, get, create):
    """Open one issue saying no Mac took this LONG_RETRY run and nothing will retry it."""
    workflow = workflow_of(run)
    title = f"{workflow}: no Mac took run {run['id']}, and its retries have ended"
    # The recovery controller, or a rerun by hand, can come here again.
    if any(issue["title"] == title for issue in get("issues?state=open&creator=github-actions%5Bbot%5D&per_page=100")):
        print("An open issue already says so")
        return
    url = f"https://github.com/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{run['id']}"
    create(title, f"{url} still has a job no Mac took, after {run['run_attempt']} attempts. {why}\n\n"
                  + (f"Nothing retries it now, and this run uploaded no build. To try again, start a new upload, which gets "
                     f"{RETRY_HOURS} hours of its own." if workflow == TESTFLIGHT else
                     f"Nothing retries it now, so that job checked nothing. To try again, run {workflow} from Actions on main, "
                     f"which gets {RETRY_HOURS} hours of its own.")
                  + " Then close this issue.")
    print(f"::error::{title}")


def newer_native(run, other):
    """Whether both are Native runs on main, and `other` is for a later commit."""
    # A pull request from a fork's own `main` names that branch too.
    return (all(r["head_branch"] == "main" and r["event"] in ("push", "workflow_dispatch") for r in (run, other))
            and other["run_number"] > run["run_number"] and other["head_sha"] != run["head_sha"])


def replaced(run, get):
    """Whether a newer run has taken this one's place.

    For Native, a later main commit has its own run. For TestFlight, the owner
    has started another upload. For Nightly, a later night or a run by hand has
    started. For the others, a candidate branch has moved
    off this run's commit, or is gone.

    Its runs share one concurrency group that cancels (ci.yml), so rerunning a
    replaced candidate would cancel the run of the one that replaced it.
    """
    branch = run["head_branch"]
    if run["name"] == NATIVE:
        # Newest first, so one page holds a newer run if there is any.
        runs = get("actions/workflows/native.yml/runs?branch=main&per_page=100")["workflow_runs"]
        return any(newer_native(run, other) for other in runs)
    if workflow_of(run) == TESTFLIGHT:
        runs = get("actions/workflows/testflight.yml/runs?branch=main&event=workflow_dispatch&per_page=100")["workflow_runs"]
        return any(other["run_number"] > run["run_number"] and other["display_title"] == UPLOAD and retried_run(other)
                   for other in runs)
    if workflow_of(run) == NIGHTLY:
        runs = get("actions/workflows/nightly.yml/runs?branch=main&per_page=100")["workflow_runs"]
        return any(other["run_number"] > run["run_number"] and retried_run(other) for other in runs)
    if branch == "main":
        return False
    return not any(ref["ref"] == f"refs/heads/{branch}" and ref["object"]["sha"] == run["head_sha"]
                   for ref in get(f"git/matching-refs/heads/{branch}"))


def failed_tests(log):
    # nextest emits ANSI-colored summary lines; libtest emits "test ... FAILED".
    log = re.sub(r"\x1b\[[0-9;]*m", "", log)
    names = set()
    for line in log.splitlines():
        match = re.search(r"\bFAIL\s+\[\s*[^]]+\]\s+\(\d+/\d+\)\s+(\S+)\s+(\S+)", line)
        if match:
            names.add(f"{match[1]} {match[2]}")
        else:
            match = re.search(r"\btest (\S+) \.\.\. FAILED\b", line)
            if match:
                names.add(match[1])
    return sorted(names)


def failed_retry(event, api):
    run = event["workflow_run"]
    # A red Native build or walk holds nothing up, and a rerun costs up to an
    # hour of the background Mac's queue. A red TestFlight job is the owner's to read.
    if (workflow_of(run) in ACQUISITION_ONLY or not retried_run(run)
            or run["conclusion"] != "failure" or run["run_attempt"] != 1):
        return None
    jobs = api(f"actions/runs/{run['id']}/attempts/1/jobs?per_page=100")["jobs"]
    return [job for job in jobs if job["conclusion"] == "failure"]


def unassigned(job):
    return (job["conclusion"] == "cancelled" and not job["steps"]
            and not job.get("runner_name"))


def retry_job(event, api):
    run = event["workflow_run"]
    if (not retried_run(run)
            or run["conclusion"] not in ("failure", "cancelled")
            or (workflow_of(run) not in LONG_RETRY and run["run_attempt"] >= MAX_ATTEMPTS)):
        return None
    # A job-specific rerun can copy a sibling's cancellation to a new check ID
    # without copying its annotation. Correlate by name and original completion.
    history = {}
    for attempt in range(1, run["run_attempt"] + 1):
        jobs = api(f"actions/runs/{run['id']}/attempts/{attempt}/jobs?per_page=100")
        for job in jobs["jobs"]:
            history.setdefault(job["name"], {})[job["id"]] = job
    candidates = []
    for instances in history.values():
        job = next(reversed(instances.values()))
        if unassigned(job):
            candidates.append((job, instances))
    # Give older cancellations the first chance at the remaining attempts.
    for job, instances in sorted(candidates, key=lambda pair: pair[0].get("completed_at") or ""):
        completed = job.get("completed_at")
        for previous in reversed(instances.values()):
            if previous["id"] != job["id"] and (
                    not completed or previous.get("completed_at") != completed or not unassigned(previous)):
                continue
            annotations = api(f"check-runs/{previous['id']}/annotations?per_page=100")
            if any(a["message"] == MESSAGE for a in annotations):
                return job["id"]
    return None


def rerun_started(current, attempt):
    return (current["run_attempt"] > attempt
            or (current["run_attempt"] == attempt and current["status"] != "completed"))


def submit_rerun(attempt, current_run, post):
    # A timeout or error can hide an accepted POST. Reconcile with the live CI
    # attempt before every submission. Controllers for this attempt run serially.
    accepted = False
    for check in range(SUBMISSION_TRIES + 1):
        if check:
            time.sleep(RECONCILE_DELAY)
        try:
            current = current_run()
        except (subprocess.SubprocessError, ValueError) as error:
            print(f"Could not read the CI attempt: {error}", flush=True)
            continue
        if rerun_started(current, attempt):
            print("A newer CI attempt has started", flush=True)
            return
        if current["run_attempt"] != attempt or accepted or check == SUBMISSION_TRIES:
            continue
        try:
            post()
            accepted = True
        except subprocess.SubprocessError as error:
            print(f"Rerun submission {check + 1} returned an error: {error}", flush=True)
    raise RuntimeError(f"Could not confirm a CI rerun after {SUBMISSION_TRIES} submission rounds")


def source_attempt(event, get, recover):
    source = event["workflow_run"]
    if not recover:
        return source["run_attempt"], source
    # The triggering controller names only the exact CI attempt it handled.
    match = re.fullmatch(r"Retry CI ([0-9]+) attempt ([0-9]+)", source["display_title"])
    if not match:
        raise ValueError("Unexpected CI retry controller title")
    return int(match[2]), get(f"actions/runs/{match[1]}")


def supersede(event, get, post):
    """Cancel the Native runs on main that wait behind the queue for an older commit.

    Only a push's: one started by hand asks for what a later push's run doesn't
    do, such as `shell_shots`, and with a landing every half hour it would never
    get its turn (ov-2214).

    Only `pending` ones: GitHub gives that status to a run its concurrency group
    holds back. One that has had its turn finishes, even while a job of it waits
    for a runner.
    """
    newest = event["workflow_run"]
    if newest["name"] != NATIVE:
        return
    waiting = get("actions/workflows/native.yml/runs?branch=main&status=pending&per_page=100")["workflow_runs"]
    failed = []
    for run in waiting:
        # Read again: its turn may have come since the list was made.
        if (run["event"] != "push" or not newer_native(run, newest)
                or get(f"actions/runs/{run['id']}")["status"] != "pending"):
            continue
        try:
            post(f"actions/runs/{run['id']}/cancel")
            print(f"Cancelled Native run {run['id']} ({run['head_sha']}): {newest['head_sha']} has its own", flush=True)
        except subprocess.SubprocessError as error:
            print(f"Could not cancel Native run {run['id']}: {error}", flush=True)
            failed.append(run["id"])
    if failed:
        raise RuntimeError(f"Native runs left waiting: {failed}")


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
        event = json.load(f)

    def gh(path, *flags, **kwargs):
        return subprocess.check_output(["gh", "api", *flags, f"repos/{repo}/{path}"],
                                       timeout=REQUEST_TIMEOUT, **kwargs)

    def get(path):
        return json.loads(gh(path))

    def api(path):
        pages = json.loads(gh(path, "--paginate", "--slurp"))
        if path.startswith("check-runs/"):
            return [item for page in pages for item in page]
        return {"jobs": [job for page in pages for job in page["jobs"]]}

    def create_issue(title, body):
        gh("issues", "--method", "POST", "-f", f"title={title}", "-f", f"body={body}")

    if "--supersede" in sys.argv[1:]:
        supersede(event, get, lambda path: gh(path, "--method", "POST"))
        return

    attempt, run = source_attempt(event, get, "--recover" in sys.argv[1:])
    if run["run_attempt"] < attempt:
        raise RuntimeError("GitHub has not published the completed CI attempt yet")
    if rerun_started(run, attempt):
        print("A newer attempt has already been requested")
        return
    if (workflow_of(run) not in WORKFLOWS or not retried_run(run)
            or run["conclusion"] not in ("failure", "cancelled")):
        return
    long_retry = workflow_of(run) in LONG_RETRY
    if attempt >= MAX_ATTEMPTS and not long_retry:
        print(f"Automatic runner acquisition retries stop at attempt {MAX_ATTEMPTS}")
        return

    def current_run():
        return get(f"actions/runs/{run['id']}")

    # Completion events can wait in the concurrency queue past a manual rerun.
    current = current_run()
    if rerun_started(current, attempt):
        print("A newer attempt has already been requested")
        return
    if current["run_attempt"] != attempt:
        raise RuntimeError("GitHub has not published the completed CI attempt yet")

    if replaced(run, get):
        print("A newer commit has replaced this run; it is not retried")
        return

    source_event = {"workflow_run": run}
    failures = failed_retry(source_event, api)
    if failures:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            print("## Automatic retry of failed CI jobs\n", file=summary)
            for job in failures:
                print(f"- **{html.escape(job['name'])}**", file=summary)
                try:
                    tests = failed_tests(gh(f"actions/jobs/{job['id']}/logs",
                                            stderr=subprocess.DEVNULL, text=True))
                except subprocess.SubprocessError:
                    tests = []
                if not tests:
                    print("  - No failed test name found in log (or log unavailable).", file=summary)
                for test in tests:
                    print(f"  - {html.escape(test)}", file=summary)
        path = f"actions/runs/{run['id']}/rerun-failed-jobs"
    else:
        job = retry_job(source_event, api)
        if job is None:
            print("No eligible runner acquisition failure")
            return
        ended = over(run, time.time()) if long_retry else None
        if ended:
            tell(run, ended, get, create_issue)
            return
        path = f"actions/jobs/{job}/rerun"
    try:
        submit_rerun(attempt, current_run, lambda: gh(path, "--method", "POST"))
    except RuntimeError:
        # Nothing follows the recovery controller, so this is the end too.
        if long_retry and "--recover" in sys.argv[1:]:
            tell(run, "GitHub would not take the next rerun.", get, create_issue)
        raise


if __name__ == "__main__":
    main()
