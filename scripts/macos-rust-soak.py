#!/usr/bin/env python3
"""Dispatch and record one phase of the ov-1568 macOS Rust soak."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

WORKER = "macos-rust-soak-round.yml"
ARCHIVE = "Rust native test archive (macOS)"
SHARD_NUMBERS = (1, 2, 3)
SHARDS = [f"Rust native tests (macOS {shard}/{len(SHARD_NUMBERS)})" for shard in SHARD_NUMBERS]
RUNNER_NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts"
ATTEMPTS_PER_PHASE = 4
MAX_ATTEMPTS = 24
PHASE_SECONDS = 310 * 60
API_ERRORS = (ValueError, KeyError, OSError, subprocess.SubprocessError)
RESULT_ERRORS = API_ERRORS + (ET.ParseError,)


def gh(*args, payload=None):
    return subprocess.check_output(
        ["gh", *args], text=True, input=json.dumps(payload) if payload is not None else None,
        timeout=45,
    )


def api(path, payload=None):
    endpoint = f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"
    if payload is not None:
        # Do not repeat a write if GitHub accepted it but the response was lost.
        return json.loads(gh("api", "-X", "POST", "-H", "X-GitHub-Api-Version: 2026-03-10",
                             endpoint, "--input", "-", payload=payload))
    for delay in (5, 15, 30, None):
        try:
            return json.loads(gh("api", endpoint))
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if delay is None:
                raise
            time.sleep(delay)


def wait_for_run(run_id, deadline):
    """Poll until completion or until the next Linux phase needs to take over."""
    endpoint = f"actions/runs/{run_id}"
    while time.monotonic() < deadline:
        run = api(endpoint)
        if run["run_attempt"] != 1:
            raise ValueError(f"Worker {run_id} was rerun outside the controller")
        if run["status"] == "completed":
            return run["conclusion"]
        time.sleep(max(0, min(60, deadline - time.monotonic())))
    return None


def cancel_worker(run_id):
    try:
        gh("run", "cancel", str(run_id), "--force", "--repo", os.environ["GITHUB_REPOSITORY"])
    except (OSError, subprocess.SubprocessError):
        # The worker may have completed between the last poll and cancellation.
        if api(f"actions/runs/{run_id}")["status"] != "completed":
            raise


def junit_failures(report):
    return [
        {"binary": suite.attrib["name"], "test": case.attrib["name"]}
        for suite in ET.parse(report).getroot().iter("testsuite")
        for case in suite.findall("testcase")
        if case.find("failure") is not None or case.find("error") is not None
    ]


def runner_not_acquired(job):
    # Match the same unassigned job and check annotation as ci-runner-retry.py.
    if job["conclusion"] != "cancelled" or job["steps"] or job.get("runner_name"):
        return False
    annotations = api(f"check-runs/{job['id']}/annotations?per_page=100")
    return any(annotation["message"] == RUNNER_NOT_ACQUIRED for annotation in annotations)


def disposition(conclusion, jobs, reports, failures, unacquired=()):
    if failures:
        return "test failure"
    expected = {name: jobs.get(name) for name in [ARCHIVE, *SHARDS]}
    if (conclusion == "success" and all(job == "success" for job in expected.values())
            and reports == set(SHARD_NUMBERS)):
        return "pass"
    # A timeout can also show up as cancelled. Every cancelled job needs
    # positive acquisition evidence before the round can preserve the streak.
    cancelled = {name for name, result in expected.items() if result == "cancelled"}
    if (conclusion in ("cancelled", "failure") and cancelled and cancelled == set(unacquired)
            and all(job in (None, "skipped", "cancelled", "success") for job in expected.values())):
        return "runner cancelled"
    return "infrastructure failure"


def collect(run_id, endpoint, conclusion, output):
    jobs = api(f"{endpoint}/attempts/1/jobs?per_page=100")["jobs"]
    results = {job["name"]: job["conclusion"] for job in jobs}
    artifacts = api(f"{endpoint}/artifacts?per_page=100")["artifacts"]
    by_name = {artifact["name"]: artifact for artifact in artifacts if not artifact["expired"]}
    failures, reports = [], set()
    for shard in SHARD_NUMBERS:
        name = f"rust-soak-junit-{shard}"
        if name in by_name:
            directory = output / f"{run_id}-shard-{shard}"
            gh("run", "download", str(run_id), "--repo", os.environ["GITHUB_REPOSITORY"],
               "--name", name, "--dir", str(directory))
            failures.extend({"shard": shard, **failure} for failure in junit_failures(directory / "soak.xml"))
            reports.add(shard)
    unacquired = [job["name"] for job in jobs
                  if not failures and job["name"] in (ARCHIVE, *SHARDS)
                  and runner_not_acquired(job)]
    return {
        "conclusion": conclusion,
        "jobs": [{"name": job["name"], "id": job["id"], "conclusion": job["conclusion"]} for job in jobs],
        "status": disposition(conclusion, results, reports, failures, unacquired),
        "unacquired_jobs": unacquired,
        "failures": failures,
    }


def report(rows, want, commit, issue=None):
    streak = rows[-1]["streak"] if rows else 0
    lines = [
        "# macOS Rust soak", "",
        f"Main commit `{commit}` · {streak}/{want} consecutive passes", "",
        "| Attempt | Worker run | Archive | " + "".join(f"Shard {n} | " for n in SHARD_NUMBERS) + "Result | Streak |",
        "|" + " --- |" * (len(SHARD_NUMBERS) + 5),
    ]
    for row in rows:
        url = row.get("url")
        run = f"[{row['run']}]({url})" if url else "—"
        jobs = {job["name"]: job for job in row.get("jobs", [])}
        links = []
        for name in [ARCHIVE, *SHARDS]:
            job = jobs.get(name)
            links.append(f"[{job['conclusion']}]({url}/job/{job['id']})" if job else "—")
        lines.append(f"| {row['attempt']} | {run} | {' | '.join(links)} | {row['status']} | {row['streak']} |")
    for row in rows:
        if row.get("error"):
            lines.extend(["", f"Attempt {row['attempt']} · {row['error']}"])
        if row.get("failures"):
            lines.extend(["", f"### Failed tests in run {row['run']}", ""])
            for failure in row["failures"]:
                binary, test = (failure[key].replace("`", "'") for key in ("binary", "test"))
                lines.append(f"- Shard {failure['shard']} · `{binary}` · `{test}`")
    if issue:
        lines.extend(["", f"Follow-up issue · {issue}"])
    return "\n".join(lines) + "\n"


def validate(commit, landed, want):
    if not 1 <= want <= 20:
        raise ValueError("rounds must be between 1 and 20")
    if not re.fullmatch(r"[0-9a-f]{40}", landed):
        raise ValueError("ov1539_commit must be the full SHA of the landed ov-1539 fix")
    subprocess.run(["git", "merge-base", "--is-ancestor", landed, commit], check=True)
    message = subprocess.check_output(["git", "show", "-s", "--format=%B", landed], text=True)
    if not re.search(r"\bov-1539\b", message):
        raise ValueError("ov1539_commit must name the ov-1539 landing")


def main():
    commit, soak = os.environ["GITHUB_SHA"], os.environ["GITHUB_RUN_ID"]
    want, landed = int(os.environ["ROUNDS"]), os.environ["OV1539_COMMIT"]
    validate(commit, landed, want)
    rows = json.loads(os.environ.get("PROGRESS") or "[]")
    output = Path("soak-results")
    output.mkdir(exist_ok=True)
    final_phase = os.environ.get("FINAL_PHASE") == "true"
    deadline = time.monotonic() + PHASE_SECONDS
    issue = None
    error = None
    for _ in range(ATTEMPTS_PER_PHASE):
        resuming = bool(rows) and rows[-1]["status"] == "waiting"
        if resuming:
            row = rows[-1]
        else:
            row = {"attempt": len(rows) + 1, "commit": commit, "streak": rows[-1]["streak"] if rows else 0}
            rows.append(row)
        active_run = row.get("run")
        try:
            if not resuming:
                dispatched = api(f"actions/workflows/{WORKER}/dispatches", {
                    "ref": "main",
                    "inputs": {"soak": soak, "attempt": str(row["attempt"]), "commit": commit},
                })
                active_run = dispatched["workflow_run_id"]
                row.update(run=active_run, url=dispatched["html_url"])
            print(f"Attempt {row['attempt']} · {row['url']}", flush=True)
            conclusion = wait_for_run(active_run, deadline)
            if conclusion is None:
                if not final_phase:
                    row["status"] = "waiting"
                    active_run = None  # The next phase resumes this worker.
                    break
                row["status"] = "capacity wait expired"
                error = "The controller ran out of phases while waiting for a worker"
            else:
                run_id, active_run = active_run, None
                row.update(collect(run_id, f"actions/runs/{run_id}", conclusion, output))
                if row["status"] == "pass":
                    row["streak"] += 1
                elif row["status"] != "runner cancelled":
                    row["streak"] = 0
                    error = f"Attempt {row['attempt']} ended with {row['status']}"
        except RESULT_ERRORS as exc:
            row.update(status="infrastructure failure", streak=0, error=str(exc))
            error = "Could not complete worker result collection"
        finally:
            if active_run is not None:
                try:
                    cancel_worker(active_run)
                except API_ERRORS as exc:
                    row["error"] = f"{row.get('error', error)}. Could not cancel worker {active_run} · {exc}"
        (output / f"attempt-{row['attempt']:02d}.json").write_text(json.dumps(row, indent=2) + "\n")
        if error or row["streak"] >= want or len(rows) >= MAX_ATTEMPTS or time.monotonic() >= deadline:
            break
    if row.get("failures"):
        controller = f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{soak}"
        try:
            issue = api("issues", {
                "title": f"ov-1568 · macOS Rust soak failures on {commit[:12]}",
                "body": report(rows, want, commit) + f"Controller run · {controller}\n",
            })["html_url"]
        except API_ERRORS as exc:
            error = f"{error}. Follow-up issue creation failed · {exc}"
    summary = report(rows, want, commit, issue)
    if not error and row["streak"] < want:
        if len(rows) >= MAX_ATTEMPTS and row["status"] != "waiting":
            error = "Runner cancellations exhausted the soak attempt budget"
        elif final_phase:
            error = "The controller ran out of phases before reaching the requested streak"
    if error:
        summary += f"\n{error}\n"
    (output / "report.md").write_text(summary)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as stream:
        stream.write(summary)
    if error:
        print(error, file=sys.stderr)
        return 1
    if row["streak"] < want:
        with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
            print("progress=" + json.dumps(rows, separators=(",", ":")), file=stream)
    return 0


if __name__ == "__main__":
    sys.exit(main())
