#!/usr/bin/env python3
"""May Canary publish this commit? Waits for CI's verdict on it (ov-1663).

canary.yml builds the runner while CI's tests are still running, and its last
job publishes. That job runs this first. Nothing is uploaded unless CI's run
for the SAME commit has finished with `success`.

    scripts/canary-gate.py             polls CI, writes $GITHUB_OUTPUT
    scripts/canary-gate.py --self-test

Environment: SHA (the commit built), GITHUB_REPOSITORY, GH_TOKEN. Optional:
CI_WAIT_MINUTES (default 100), POLL_SECONDS (default 30), RUNS_FILE (a file of
CI runs as JSON lines, read instead of the API, for the self-test).

Outcomes:
  CI succeeded, nothing newer is green    publish=true, exit 0
  CI succeeded, a newer commit is green   publish=false, exit 0. The newer
                                          commit publishes its own build, and
                                          this one would go out under a lower
                                          build number after it.
  CI failed, was cancelled or timed out   exit 1, nothing published. After a
                                          re-run turns CI green, "Re-run failed
                                          jobs" on this run runs the gate and
                                          the publish again; the builds are kept.
  CI still running after the wait         exit 1, the same way.
  The API cannot be read                  keeps waiting; at the deadline, exit 1.

It fails closed: a missing run, an unknown conclusion or an unreadable answer
never counts as a pass. Only `status: completed` with `conclusion: success`
does.
"""

import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNS = "repos/{repo}/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100"
JQ = ".workflow_runs[] | {head_sha, status, conclusion, created_at}"


def verdict(sha, runs):
    """('pass'|'fail'|'wait', why) for CI's newest run on `sha`."""
    mine = sorted((r for r in runs if r.get("head_sha") == sha), key=lambda r: r.get("created_at") or "")
    if not mine:
        return "wait", "CI has no run for this commit yet"
    run = mine[-1]
    if run.get("status") != "completed":
        return "wait", f"CI is {run.get('status') or 'in an unknown state'}"
    if run.get("conclusion") == "success":
        return "pass", "CI passed"
    return "fail", f"CI ended {run.get('conclusion')!r}, so this commit is not published"


def newer_green(repo, sha, runs):
    """A commit after `sha` on main whose CI run passed, or None."""
    for run in runs:
        other = run.get("head_sha") or ""
        if other == sha or run.get("status") != "completed" or run.get("conclusion") != "success":
            continue
        has = subprocess.run(["git", "-C", str(repo), "cat-file", "-e", f"{other}^{{commit}}"], capture_output=True)
        if has.returncode != 0:
            continue
        ahead = subprocess.run(["git", "-C", str(repo), "merge-base", "--is-ancestor", sha, other], capture_output=True)
        if ahead.returncode == 0:
            return other
    return None


def fetch(repo_name):
    path = os.environ.get("RUNS_FILE")
    if path:
        text = pathlib.Path(path).read_text()
    else:
        done = subprocess.run(
            [str(ROOT / "scripts" / "gh-api-retry.sh"), RUNS.format(repo=repo_name), "--jq", JQ],
            capture_output=True, text=True,
        )
        if done.returncode != 0:
            print(done.stderr.strip(), file=sys.stderr)
            return None
        text = done.stdout
    try:
        return [json.loads(line) for line in text.splitlines() if line.strip()]
    except json.JSONDecodeError:
        return None


def emit(publish):
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"publish={'true' if publish else 'false'}\n")


def main_run():
    sha = os.environ.get("SHA", "")
    repo_name = os.environ.get("GITHUB_REPOSITORY", "")
    if len(sha) != 40 or not repo_name:
        print("canary-gate: SHA and GITHUB_REPOSITORY are required", file=sys.stderr)
        return 2
    poll = int(os.environ.get("POLL_SECONDS", "30"))
    deadline = time.monotonic() + int(os.environ.get("CI_WAIT_MINUTES", "100")) * 60
    last = ""
    while True:
        runs = fetch(repo_name)
        if runs is None:
            state, why = "wait", "could not read CI's runs"
        else:
            state, why = verdict(sha, runs)
        if state == "fail":
            print(f"::error::{why}")
            return 1
        if state == "pass":
            # Main may have moved while this waited; its history is needed to see it.
            subprocess.run(["git", "fetch", "--quiet", "origin", "main"], capture_output=True)
            newer = newer_green(pathlib.Path.cwd(), sha, runs)
            if newer:
                print(f"canary-gate: {newer[:8]} is newer and its CI passed, so it publishes instead of {sha[:8]}")
                emit(False)
            else:
                print(f"canary-gate: {why} for {sha[:8]}; publishing")
                emit(True)
            return 0
        if why != last:
            print(f"canary-gate: {why}; waiting")
            last = why
        if time.monotonic() >= deadline:
            print(f"::error::{why} after {os.environ.get('CI_WAIT_MINUTES', '100')} minutes, so this commit is not published")
            return 1
        time.sleep(poll)


def self_test():
    failures = []

    def expect(what, got, want):
        if got != want:
            failures.append(f"{what}: got {got!r}, want {want!r}")

    def run(sha, status="completed", conclusion="success", at="2026-01-01T00:00:00Z"):
        return {"head_sha": sha, "status": status, "conclusion": conclusion, "created_at": at}

    a, b, c = "a" * 40, "b" * 40, "c" * 40
    expect("a pass", verdict(a, [run(a)])[0], "pass")
    expect("a failure", verdict(a, [run(a, conclusion="failure")])[0], "fail")
    for conclusion in ("cancelled", "timed_out", "skipped", "neutral", "action_required", "stale", None):
        expect(f"{conclusion} is not a pass", verdict(a, [run(a, conclusion=conclusion)])[0], "fail")
    for status in ("queued", "in_progress", "waiting", "pending", None):
        expect(f"{status} waits", verdict(a, [run(a, status=status, conclusion=None)])[0], "wait")
    expect("another commit's pass is not this one's", verdict(a, [run(b)])[0], "wait")
    expect("no runs waits", verdict(a, [])[0], "wait")
    expect("the newest run of the commit decides",
           verdict(a, [run(a, at="2026-01-01T00:00:00Z"), run(a, conclusion="failure", at="2026-01-02T00:00:00Z")])[0], "fail")
    expect("... a green re-run replaces a red one",
           verdict(a, [run(a, conclusion="failure", at="2026-01-01T00:00:00Z"), run(a, at="2026-01-02T00:00:00Z")])[0], "pass")

    with tempfile.TemporaryDirectory() as tmp:
        repo = pathlib.Path(tmp) / "r"
        repo.mkdir()

        def git(*args):
            out = subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
                                 capture_output=True, text=True)
            if out.returncode != 0:
                raise RuntimeError(out.stderr)
            return out.stdout.strip()

        def commit(name):
            (repo / name).write_text(name)
            git("add", "--", name)
            git("commit", "-m", name)
            return git("rev-parse", "HEAD")

        git("init", "-q", "-b", "main")
        x, y, z = commit("x"), commit("y"), commit("z")
        expect("a newer green commit supersedes", newer_green(repo, x, [run(x), run(y)]), y)
        expect("a newer commit still running does not", newer_green(repo, x, [run(x), run(y, status="in_progress", conclusion=None)]), None)
        expect("a newer red commit does not", newer_green(repo, x, [run(x), run(y, conclusion="failure")]), None)
        expect("an older green commit does not", newer_green(repo, z, [run(x), run(z)]), None)
        expect("a green commit that is not here is ignored", newer_green(repo, x, [run(x), run("d" * 40)]), None)

        # Through the environment, the way the workflow calls it.
        runs = pathlib.Path(tmp) / "runs"
        out = pathlib.Path(tmp) / "out"

        def call(rows, sha):
            runs.write_text("".join(json.dumps(r) + "\n" for r in rows))
            if out.exists():
                out.unlink()
            env = {**os.environ, "SHA": sha, "GITHUB_REPOSITORY": "o/r", "RUNS_FILE": str(runs),
                   "GITHUB_OUTPUT": str(out), "POLL_SECONDS": "0", "CI_WAIT_MINUTES": "0"}
            done = subprocess.run([sys.executable, __file__], cwd=repo, env=env, capture_output=True, text=True)
            return done.returncode, out.read_text() if out.exists() else ""

        expect("green CI publishes", call([run(z)], z), (0, "publish=true\n"))
        expect("red CI refuses and writes no output", call([run(z, conclusion="failure")], z), (1, ""))
        expect("CI still running past the wait refuses", call([run(z, status="in_progress", conclusion=None)], z), (1, ""))
        expect("no CI run past the wait refuses", call([], z), (1, ""))
        expect("a superseded green commit steps aside", call([run(x), run(z)], x), (0, "publish=false\n"))
        expect("an unreadable answer refuses", (lambda: (runs.write_text("not json"), subprocess.run(
            [sys.executable, __file__], cwd=repo, capture_output=True, text=True,
            env={**os.environ, "SHA": z, "GITHUB_REPOSITORY": "o/r", "RUNS_FILE": str(runs), "POLL_SECONDS": "0", "CI_WAIT_MINUTES": "0"}).returncode)[1])(), 1)

    for failure in failures:
        print(f"canary-gate self-test: {failure}", file=sys.stderr)
    if failures:
        return 1
    print("canary-gate self-test: ok")
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        sys.exit(self_test())
    if sys.argv[1:]:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(main_run())
