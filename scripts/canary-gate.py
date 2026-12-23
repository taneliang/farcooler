#!/usr/bin/env python3
"""May Canary publish this commit? Waits for CI's verdict on it (ov-1663).

The Mac lane runs beside CI (macos.yml, ov-1723) so that it never holds a
landing. It still holds a publish: both workflows have to pass the commit.

canary.yml builds the runner while CI's tests are still running, and its last
job publishes. That job runs this first. Nothing is uploaded unless CI's run
for the SAME commit has finished with `success`.

    scripts/canary-gate.py             polls CI, writes $GITHUB_OUTPUT
    scripts/canary-gate.py --mac-turn  may this commit's Mac build step aside?
    scripts/canary-gate.py --self-test

--mac-turn (canary-mac.yml, ov-2084) runs when the commit's place in the
background Mac's queue comes up. It waits for nothing: build=false if a newer
commit on main passed CI and the Mac lane and has a Canary run of its own that
is still going or succeeded, else build=true. An answer it cannot read is
build=true, as is a commit CI has not judged yet: that costs a Mac build, and
`gate` still decides what is published.

Environment: SHA (the commit built), GITHUB_REPOSITORY, GH_TOKEN. Optional:
CI_WAIT_MINUTES (default 100), POLL_SECONDS (default 30), RUNS_FILE (a file of
CI runs as JSON lines, read instead of the API, for the self-test).

Outcomes:
  CI succeeded, nothing newer is green    publish=true, exit 0
  CI succeeded, a newer commit is green   publish=false, exit 0. The newer
                                          commit publishes its own build, and
                                          this one would go out under a lower
                                          build number after it.
  CI failed, was cancelled or timed out   keeps waiting while CI's automatic retry
                                          (ci-runner-retry.yml, up to
                                          MAX_ATTEMPTS attempts) may still start a
                                          new attempt. Once that controller has
                                          finished without one: exit 1, nothing
                                          published. After a re-run turns CI green,
                                          "Re-run failed jobs" on this run runs the
                                          gate and the publish again; the builds
                                          are kept.
  CI still running after the wait         exit 1, the same way.
  The API cannot be read                  keeps waiting; at the deadline, exit 1.

It fails closed: a missing run, an unknown conclusion or an unreadable answer
never counts as a pass. Only `status: completed` with `conclusion: success`
does.
"""

import datetime
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNS = "repos/{repo}/actions/workflows/{workflow}/runs?branch=main&event=push&per_page=100"
LANES = {"ci.yml": "CI", "macos.yml": "the Mac lane"}
JQ = ".workflow_runs[] | {{lane: \"{workflow}\", id, head_sha, status, conclusion, created_at, updated_at, run_attempt}}"
# ci-runner-retry.yml's controller runs are named "Retry CI <run id> attempt <n>".
CONTROLLERS = "repos/{repo}/actions/workflows/ci-runner-retry.yml/runs?event=workflow_run&per_page=100"
# Every Canary run on main, by push or by hand.
CANARY = "canary.yml"
CANARY_RUNS = "repos/{repo}/actions/workflows/canary.yml/runs?branch=main&per_page=100"
CONTROLLER_JQ = ".workflow_runs[] | {controller: true, display_title, status, conclusion, updated_at}"
# Keep in step with MAX_ATTEMPTS in scripts/ci-runner-retry.py: no controller
# starts attempt N+1 once N reaches it.
MAX_ATTEMPTS = 8
# A new attempt can take a moment to show in the run list after its controller ends.
SETTLE_SECONDS = 60
# A controller that never appears (it was not triggered) must not hold the gate to its deadline.
NO_CONTROLLER_SECONDS = 15 * 60


def parse_time(text):
    try:
        return datetime.datetime.fromisoformat((text or "").replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def verdict(sha, runs, now=None):
    """('pass'|'fail'|'wait', why) for CI's newest run on `sha`.

    A failed or cancelled attempt is final only once no automatic retry is
    coming; until then it waits. Anything unknown waits or fails, never passes.
    """
    now = time.time() if now is None else now
    ci = [r for r in runs if not r.get("controller")]
    controllers = [r for r in runs if r.get("controller")]
    mine = sorted((r for r in ci if r.get("head_sha") == sha), key=lambda r: r.get("created_at") or "")
    if not mine:
        return "wait", "CI has no run for this commit yet"
    run = mine[-1]
    if run.get("status") != "completed":
        return "wait", f"CI is {run.get('status') or 'in an unknown state'}"
    if run.get("conclusion") == "success":
        return "pass", "CI passed"
    ended = f"CI ended {run.get('conclusion')!r}"
    attempt = run.get("run_attempt")
    if not isinstance(attempt, int) or attempt >= MAX_ATTEMPTS or run.get("conclusion") not in ("failure", "cancelled"):
        return "fail", f"{ended}, so this commit is not published"
    title = f"Retry CI {run.get('id')} attempt {attempt}"
    handled = [c for c in controllers if c.get("display_title") == title]
    if not handled:
        since = parse_time(run.get("updated_at"))
        if since is not None and now - since > NO_CONTROLLER_SECONDS:
            return "fail", f"{ended} and no retry was started for it, so this commit is not published"
        return "wait", f"{ended}; waiting to see whether CI retries it"
    if any(c.get("status") != "completed" for c in handled):
        return "wait", f"{ended}; CI's retry controller is deciding whether to run it again"
    done = max((parse_time(c.get("updated_at")) or 0) for c in handled)
    if not done or now - done < SETTLE_SECONDS:
        return "wait", f"{ended}; checking that no new attempt is starting"
    return "fail", f"{ended} and CI is not retrying it, so this commit is not published"


def combined(sha, runs, now=None):
    """`verdict` over every lane: any failure fails, then any wait waits."""
    found = []
    for lane, name in LANES.items():
        mine = [r for r in runs if r.get("controller") or r.get("lane") == lane]
        state, why = verdict(sha, mine, now)
        found.append((state, why.replace("CI", name, 1)))
    for want in ("fail", "wait"):
        for state, why in found:
            if state == want:
                return state, why
    return "pass", "CI and the Mac lane passed"


def newer_green(repo, sha, runs):
    """A commit after `sha` on main whose run passed in every lane, or None."""
    passed = {}
    for run in runs:
        if run.get("status") == "completed" and run.get("conclusion") == "success":
            passed.setdefault(run.get("head_sha") or "", set()).add(run.get("lane"))
    for other, lanes in passed.items():
        if other == sha or not lanes >= set(LANES):
            continue
        has = subprocess.run(["git", "-C", str(repo), "cat-file", "-e", f"{other}^{{commit}}"], capture_output=True)
        if has.returncode != 0:
            continue
        ahead = subprocess.run(["git", "-C", str(repo), "merge-base", "--is-ancestor", sha, other], capture_output=True)
        if ahead.returncode == 0:
            return other
    return None


def mac_replaced(repo, sha, runs):
    """The newer green commit whose own Canary run makes `sha`'s Mac build unneeded, or None."""
    # A Canary run that ended red or was cancelled may have built no Mac runner.
    own = {r.get("head_sha") for r in runs if r.get("lane") == CANARY
           and (r.get("status") != "completed" or r.get("conclusion") == "success")}
    return newer_green(repo, sha, [r for r in runs if r.get("lane") in LANES and r.get("head_sha") in own])


def api_lines(path):
    done = subprocess.run([str(ROOT / "scripts" / "gh-api-retry.sh"), path[0], "--jq", path[1]], capture_output=True, text=True)
    if done.returncode != 0:
        print(done.stderr.strip(), file=sys.stderr)
        return None
    return done.stdout


def fetch(repo_name, canary=False):
    path = os.environ.get("RUNS_FILE")
    if path:
        text = pathlib.Path(path).read_text()
    else:
        parts = [api_lines((RUNS.format(repo=repo_name, workflow=w), JQ.format(workflow=w))) for w in LANES]
        # The retry controllers only matter once CI has failed, but reading them
        # always keeps this simple; a failed read of them makes the gate wait.
        parts.append(api_lines((CANARY_RUNS.format(repo=repo_name), JQ.format(workflow=CANARY)) if canary
                               else (CONTROLLERS.format(repo=repo_name), CONTROLLER_JQ)))
        if None in parts:
            return None
        text = "".join(p if p.endswith("\n") or not p else p + "\n" for p in parts)
    try:
        return [json.loads(line) for line in text.splitlines() if line.strip()]
    except json.JSONDecodeError:
        return None


def emit(value, name="publish"):
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"{name}={'true' if value else 'false'}\n")


def commit_and_repo():
    sha = os.environ.get("SHA", "")
    repo_name = os.environ.get("GITHUB_REPOSITORY", "")
    if len(sha) != 40 or not repo_name:
        print("canary-gate: SHA and GITHUB_REPOSITORY are required", file=sys.stderr)
        sys.exit(2)
    return sha, repo_name


def mac_turn():
    sha, repo_name = commit_and_repo()
    runs = fetch(repo_name, canary=True)
    # The newer commits themselves, to see that they follow this one.
    subprocess.run(["git", "fetch", "--quiet", "origin", "main"], capture_output=True)
    newer = mac_replaced(pathlib.Path.cwd(), sha, runs or [])
    if newer:
        print(f"canary-gate: {newer[:8]} is newer, passed CI and has its own Canary run, so the Mac runner is not built from {sha[:8]}")
    else:
        print(f"canary-gate: {'could not read the runs' if runs is None else 'no newer green commit has a Canary run'}; building {sha[:8]}")
    emit(not newer, "build")
    return 0


def main_run():
    sha, repo_name = commit_and_repo()
    poll = int(os.environ.get("POLL_SECONDS", "30"))
    deadline = time.monotonic() + int(os.environ.get("CI_WAIT_MINUTES", "100")) * 60
    last = ""
    while True:
        runs = fetch(repo_name)
        if runs is None:
            state, why = "wait", "could not read CI's runs"
        else:
            state, why = combined(sha, runs)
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

    def both(*rows):
        return [{**row, "lane": lane} for row in rows for lane in LANES]

    a, b, c = "a" * 40, "b" * 40, "c" * 40
    ci, mac = ({**run(a), "lane": lane} for lane in LANES)
    expect("both lanes green passes", combined(a, [ci, mac])[0], "pass")
    expect("CI alone is not enough", combined(a, [ci])[0], "wait")
    expect("nor the Mac lane alone", combined(a, [mac])[0], "wait")
    expect("a red Mac lane refuses", combined(a, [ci, {**mac, "conclusion": "failure"}])[0], "fail")
    expect("... even while CI still runs",
           combined(a, [{**ci, "status": "in_progress"}, {**mac, "conclusion": "failure"}])[0], "fail")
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

    # CI's automatic retry: a failed attempt is final only when no retry is coming.
    t0 = "2026-01-01T00:00:00Z"
    now = parse_time(t0) + 120

    def attempt(n, sha=a, conclusion="failure", status="completed", rid=7):
        return {"id": rid, "head_sha": sha, "status": status, "conclusion": conclusion, "created_at": t0,
                "updated_at": t0, "run_attempt": n}

    def controller(n, status="completed", rid=7, at=t0):
        return {"controller": True, "display_title": f"Retry CI {rid} attempt {n}", "status": status,
                "conclusion": "success" if status == "completed" else None, "updated_at": at}

    expect("a failed attempt 1 waits for its retry controller", verdict(a, [attempt(1)], now)[0], "wait")
    expect("... while the controller is still running", verdict(a, [attempt(1), controller(1, "in_progress")], now)[0], "wait")
    expect("... and just after it finishes, in case a new attempt is appearing",
           verdict(a, [attempt(1), controller(1)], parse_time(t0) + 10)[0], "wait")
    expect("... a controller for another run does not count", verdict(a, [attempt(1), controller(1, rid=8)], now)[0], "wait")
    expect("... nor one for another attempt", verdict(a, [attempt(2), controller(1)], now)[0], "wait")
    expect("a failure with no retry coming refuses", verdict(a, [attempt(1), controller(1)], now)[0], "fail")
    expect("a cancelled attempt with no retry coming refuses", verdict(a, [attempt(1, conclusion="cancelled"), controller(1)], now)[0], "fail")
    expect("a failed attempt 1 then a running attempt 2 waits", verdict(a, [attempt(2, status="in_progress", conclusion=None), controller(1)], now)[0], "wait")
    expect("a failed attempt 1 then a green attempt 2 publishes",
           verdict(a, [attempt(2, conclusion="success"), controller(1)], now)[0], "pass")
    expect("the last allowed attempt failing refuses at once", verdict(a, [attempt(MAX_ATTEMPTS)], now)[0], "fail")
    expect("a retry that never comes does not hold the gate forever",
           verdict(a, [attempt(1)], parse_time(t0) + NO_CONTROLLER_SECONDS + 1)[0], "fail")
    expect("a timed out run is never retried, so it refuses", verdict(a, [attempt(1, conclusion="timed_out")], now)[0], "fail")
    expect("an unknown attempt count refuses", verdict(a, [{**attempt(1), "run_attempt": None}, controller(1)], now)[0], "fail")
    expect("a controller does not make a missing CI run pass", verdict(a, [controller(1)], now)[0], "wait")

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
        expect("a newer green commit supersedes", newer_green(repo, x, both(run(x), run(y))), y)
        expect("... not when only CI passed it", newer_green(repo, x, [{**run(y), "lane": "ci.yml"}]), None)
        expect("a newer commit still running does not", newer_green(repo, x, both(run(x), run(y, status="in_progress", conclusion=None))), None)
        expect("a newer red commit does not", newer_green(repo, x, both(run(x), run(y, conclusion="failure"))), None)
        expect("an older green commit does not", newer_green(repo, z, both(run(x), run(z))), None)
        expect("a green commit that is not here is ignored", newer_green(repo, x, both(run(x), run("d" * 40))), None)

        # Whether a waiting Mac build gives way (ov-2084).
        def canary(sha, status="in_progress", conclusion=None):
            return {**run(sha, status, conclusion), "lane": CANARY}

        green = both(run(x), run(y))
        expect("a newer green commit with its own Canary run replaces", mac_replaced(repo, x, [*green, canary(x), canary(y)]), y)
        expect("... or one that ended green", mac_replaced(repo, x, [*green, canary(y, "completed", "success")]), y)
        for status in ("queued", "pending", "waiting"):
            expect(f"... or one still {status}", mac_replaced(repo, x, [*green, canary(y, status)]), y)
        expect("... not without a Canary run", mac_replaced(repo, x, [*green, canary(x)]), None)
        for conclusion in ("failure", "cancelled", None):
            expect(f"... nor when that run ended {conclusion}", mac_replaced(repo, x, [*green, canary(y, "completed", conclusion)]), None)
        expect("a green Canary run is not a green commit", mac_replaced(repo, x, [canary(y, "completed", "success")]), None)
        expect("a newer red commit does not replace",
               mac_replaced(repo, x, [*both(run(x), run(y, conclusion="failure")), canary(y)]), None)
        expect("nor one still being tested",
               mac_replaced(repo, x, [*both(run(y, status="in_progress", conclusion=None)), canary(y)]), None)
        expect("nor one only CI passed", mac_replaced(repo, x, [{**run(y), "lane": "ci.yml"}, canary(y)]), None)
        expect("nor an older one", mac_replaced(repo, z, [*green, canary(x), canary(y)]), None)
        expect("the newest green one builds", mac_replaced(repo, y, [*green, canary(x), canary(y), canary(z)]), None)

        # Through the environment, the way the workflow calls it.
        runs = pathlib.Path(tmp) / "runs"
        out = pathlib.Path(tmp) / "out"

        def call(rows, sha, *flags):
            runs.write_text("".join(json.dumps(r) + "\n" for r in rows))
            if out.exists():
                out.unlink()
            env = {**os.environ, "SHA": sha, "GITHUB_REPOSITORY": "o/r", "RUNS_FILE": str(runs),
                   "GITHUB_OUTPUT": str(out), "POLL_SECONDS": "0", "CI_WAIT_MINUTES": "0"}
            done = subprocess.run([sys.executable, __file__, *flags], cwd=repo, env=env, capture_output=True, text=True)
            return done.returncode, out.read_text() if out.exists() else ""

        expect("green CI publishes", call(both(run(z)), z), (0, "publish=true\n"))
        expect("red CI refuses and writes no output", call(both(run(z, conclusion="failure")), z), (1, ""))
        expect("CI still running past the wait refuses", call(both(run(z, status="in_progress", conclusion=None)), z), (1, ""))
        expect("no CI run past the wait refuses", call([], z), (1, ""))
        expect("a superseded green commit steps aside", call(both(run(x), run(z)), x), (0, "publish=false\n"))
        expect("a replaced Mac build steps aside", call([*green, canary(y)], x, "--mac-turn"), (0, "build=false\n"))
        expect("one that is not builds", call([*green, canary(x)], x, "--mac-turn"), (0, "build=true\n"))
        expect("... and so does one CI has not judged", call([], x, "--mac-turn"), (0, "build=true\n"))
        runs.write_text("not json")
        out.unlink()
        expect("... or whose answer is unreadable", (subprocess.run(
            [sys.executable, __file__, "--mac-turn"], cwd=repo, capture_output=True, env={
                **os.environ, "SHA": x, "GITHUB_REPOSITORY": "o/r", "RUNS_FILE": str(runs), "GITHUB_OUTPUT": str(out)}).returncode,
            out.read_text()), (0, "build=true\n"))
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
    if sys.argv[1:] == ["--mac-turn"]:
        sys.exit(mac_turn())
    if sys.argv[1:]:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(main_run())
