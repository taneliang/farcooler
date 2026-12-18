#!/usr/bin/env python3
"""Whether web.yml's deploy job may deploy a commit, and which run built it (ov-1815).

The deploy job runs for a commit at the end of its own build, when ci.yml's `web-deploy`
job dispatches it once the jobs the client needs have passed (ov-1915), and when
ci.yml completes on it. Whichever finds the bundle and the passes done deploys, so
nothing waits on a runner for CI, and the deploy does not wait for the Rust tests.

Reads REPO, SHA, BRANCH and EVENT (the deploy job's trigger), asks GitHub
through `gh api`, and writes `deploy` and `run_id` to $GITHUB_OUTPUT.

  scripts/web-deploy-gate.py
  scripts/web-deploy-gate.py --self-test
"""
import json
import os
import subprocess
import sys


# What a client deploy needs from ci.yml, by job name: the Web jobs, and the wire
# check that the generated types and protocol still match (ov-1915). The rest of CI
# still decides whether the landing is green, and a run that ends red never deploys.
NEEDED = ("Web", "Wire compatibility")


def gh(path):
    return json.loads(subprocess.check_output(["gh", "api", path], text=True))


def decide(repo, sha, branch, event, get=gh):
    """(run_id or None, why). A run_id means deploy that run's bundle of `sha`."""
    base = f"repos/{repo}/actions"
    dispatched = event == "workflow_dispatch"

    # ci.yml's push run of this commit on this branch, as its latest attempt
    # stands, so a rerun in progress or gone red counts over an older green.
    ci = get(f"{base}/workflows/ci.yml/runs?head_sha={sha}&branch={branch}&event=push&per_page=1")["workflow_runs"]
    if not ci:
        return None, "ci.yml has no run of this commit"
    if ci[0]["status"] == "completed":
        if ci[0]["conclusion"] != "success":
            return None, f"ci.yml ended {ci[0]['conclusion']}; a rerun that passes deploys"
    else:
        # Still running: enough when the jobs the client needs passed and nothing has failed.
        jobs = get(f"{base}/runs/{ci[0]['id']}/jobs?filter=latest&per_page=100")["jobs"]
        got = {job["name"]: job["conclusion"] for job in jobs}
        if any(got.get(name) != "success" for name in NEEDED):
            return None, "ci.yml is still running; the jobs the client needs have not all passed"
        if any(job["conclusion"] in ("failure", "cancelled", "timed_out") for job in jobs):
            return None, "ci.yml has a failed job; a rerun that passes deploys"

    # A burst of landings deploys only the newest: the newest push run of
    # web.yml is the newest commit that changed the client. A dispatch names its
    # commit on purpose.
    if not dispatched:
        newest = get(f"{base}/workflows/web.yml/runs?branch={branch}&event=push&per_page=1")["workflow_runs"]
        if newest and newest[0]["head_sha"] != sha:
            return None, f"{newest[0]['head_sha'][:9]} is newer; its run deploys"

    # The bundle, from a web.yml run that only this repository can have started.
    wanted = "workflow_dispatch" if dispatched else "push"
    runs = get(f"{base}/workflows/web.yml/runs?head_sha={sha}&branch={branch}&event={wanted}&per_page=20")["workflow_runs"]
    for run in runs:
        found = get(f"{base}/runs/{run['id']}/artifacts?name=web-dist-{sha}")["artifacts"]
        if any(not artifact["expired"] for artifact in found):
            return run["id"], "ci.yml passed"
    return None, "no bundle built for this commit yet (or it didn't change the client)"


def main():
    env = os.environ
    run_id, why = decide(env["REPO"], env["SHA"], env["BRANCH"], env["EVENT"])
    line = f"{'Deploying' if run_id else 'Not deploying'} {env['SHA'][:9]}: {why}."
    print(line)
    with open(env["GITHUB_OUTPUT"], "a") as out:
        out.write(f"deploy={'true' if run_id else 'false'}\nrun_id={run_id or ''}\n")
    if summary := env.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a") as out:
            out.write(line + "\n")
    # A dispatch asked for a deploy, so not getting one is a failure.
    return 1 if env["EVENT"] == "workflow_dispatch" and not run_id else 0


def self_test():
    sha, newer = "a" * 40, "b" * 40

    def fake(ci=("completed", "success"), newest=sha, built=True, expired=False, jobs=None):
        def get(path):
            if "/ci.yml/" in path:
                return {"workflow_runs": [{"id": 3, "status": ci[0], "conclusion": ci[1]}] if ci else []}
            if "/runs/3/jobs" in path:
                return {"jobs": [{"name": n, "conclusion": c} for n, c in (jobs or {}).items()]}
            if "/artifacts" in path:
                return {"artifacts": [{"expired": expired}] if built else []}
            if "head_sha=" in path:
                return {"workflow_runs": [{"id": 7}]}
            return {"workflow_runs": [{"head_sha": newest}]}
        return get

    cases = [
        ("green and built", "push", {}, 7),
        ("CI's completion, green and built", "workflow_run", {}, 7),
        ("CI running", "push", {"ci": ("in_progress", None)}, None),
        ("CI running, the client's jobs passed", "ci_web",
         {"ci": ("in_progress", None), "jobs": {"Web": "success", "Wire compatibility": "success", "Rust (x)": None}}, 7),
        ("CI running, Web not done", "push",
         {"ci": ("in_progress", None), "jobs": {"Web": None, "Wire compatibility": "success"}}, None),
        ("CI running, wire not done", "push",
         {"ci": ("in_progress", None), "jobs": {"Web": "success"}}, None),
        ("CI running, a Rust job already red", "push",
         {"ci": ("in_progress", None), "jobs": {"Web": "success", "Wire compatibility": "success", "Rust (x)": "failure"}}, None),
        ("CI queued for a rerun", "push", {"ci": ("queued", None)}, None),
        ("CI red", "push", {"ci": ("completed", "failure")}, None),
        ("CI cancelled", "workflow_run", {"ci": ("completed", "cancelled")}, None),
        ("no CI run", "push", {"ci": None}, None),
        ("superseded", "workflow_run", {"newest": newer}, None),
        ("superseded, named by ci.yml's Web job", "ci_web", {"newest": newer}, None),
        ("a dispatch of an older commit", "workflow_dispatch", {"newest": newer}, 7),
        ("a dispatch on red CI", "workflow_dispatch", {"ci": ("completed", "failure")}, None),
        ("not built", "workflow_run", {"built": False}, None),
        ("artifact expired", "workflow_run", {"expired": True}, None),
    ]
    failures = []
    for what, event, state, want in cases:
        got, why = decide("o/r", sha, "main", event, fake(**state))
        if got != want:
            failures.append(f"{what}: got {got} ({why}), want {want}")
    for failure in failures:
        print(f"FAIL {failure}")
    print(f"{len(cases) - len(failures)}/{len(cases)} passed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(self_test() if "--self-test" in sys.argv else main())
