#!/usr/bin/env python3
"""No CI job runs past 85% of its timeout-minutes (ov-1056).

A job that hits its limit is cancelled with no verdict, so main goes red
without a failing test: the Mac job at 35 min (ov-1052), then Android at 25
(train 385, run 42688011276). Each was creeping up for days. This reads the
last five green runs of ci.yml on main and fails when any job's slowest run is
past 85% of the limit ci.yml gives it, so the limit is raised (or the job
trimmed) while it still passes.

  - A job's time is start to finish, setup included: what the timeout measures.
  - The figure checked is the max of the five. The p50 is printed beside it.
  - Skipped jobs and jobs without a timeout are ignored, but a job that has a
    limit and no timing in any of the five runs fails the check (a renamed job
    must not drop out unnoticed), as does fetching no timings at all.
  - The limit comes from ci.yml. `timeout-minutes: ${{ ... && A || B }}` (the
    Rust matrix) reads as A for a macOS job and B otherwise.

  ./scripts/ci-job-time-check.py                      the table, then the verdict
  ./scripts/ci-job-time-check.py --limit-scale 0.5    pretend every limit is half
                                                      (proves the check fires)
  ./scripts/ci-job-time-check.py --self-test          the rule against planted runs

Needs `gh` with a token that can read Actions.
"""

import itertools
import json
import pathlib
import re
import statistics
import subprocess
import sys
from datetime import datetime

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORKFLOW = ROOT / ".github/workflows/ci.yml"
MAC_WORKFLOW = ROOT / ".github/workflows/macos.yml"  # the Mac lane beside CI (ov-1723)
THRESHOLD = 0.85


def limits(text):
    """{job name: minutes} from ci.yml. A matrix name stays a template."""
    out = {}
    for block in re.split(r"\n(?=  [a-z0-9-]+:\n)", text):
        name = re.search(r"^    name: (.+)$", block, re.M)
        limit = re.search(r"^    timeout-minutes: (.+)$", block, re.M)
        if name and limit:
            out[name.group(1).strip()] = limit.group(1).strip()
    return out


def limit_for(job_name, limit_map):
    matrix = r"\$\{\{\s*matrix\.([\w-]+)\s*\}\}"
    # Prefer the most specific name when a broad matrix template also matches.
    for template, raw in sorted(limit_map.items(),
                                key=lambda item: len(re.sub(matrix, "", item[0])),
                                reverse=True):
        if "${{" in template:
            parts = list(re.finditer(matrix, template))
            pattern, end = "", 0
            for part in parts:
                pattern += re.escape(template[end:part.start()]) + r"(.+?)"
                end = part.end()
            pattern += re.escape(template[end:])
            m = re.fullmatch(pattern, job_name) if parts else None
            if not m:
                continue
            os_name = next((value for part, value in zip(parts, m.groups())
                            if part.group(1) == "os"), "")
        elif template == job_name:
            os_name = ""
        else:
            continue
        if raw.isdigit():
            return int(raw)
        nums = re.search(r"&& (\d+) \|\| (\d+)", raw)
        if nums:
            return int(nums.group(1) if "macos" in os_name else nums.group(2))
    return None


def minutes(job):
    if job.get("conclusion") != "success" or not job.get("completedAt"):
        return None
    t = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (t(job["completedAt"]) - t(job["startedAt"])).total_seconds() / 60


def evaluate(runs, limit_map, scale=1.0):
    """runs: a list of job lists. Returns (rows, names over the threshold,
    problems). A problem is a reason the check saw too little to vouch for
    anything: no successful job timings at all, or a limit in ci.yml that no
    job timing matches (a renamed job, or one skipped in every run)."""
    times = {}
    for jobs in runs:
        for job in jobs:
            m = minutes(job)
            if m is not None:
                times.setdefault(job["name"], []).append(m)
    rows, over = [], []
    for name in sorted(times):
        limit = limit_for(name, limit_map)
        if limit is None:
            continue
        limit *= scale
        ts = times[name]
        share = max(ts) / limit
        rows.append((name, limit, statistics.median(ts), max(ts), share, len(ts)))
        if share > THRESHOLD:
            over.append(name)
    problems = [] if times else ["no successful job timings in the runs"]
    for template in limit_map:
        if not any(limit_for(n, {template: limit_map[template]}) for n in times):
            problems.append(template)
    return rows, over, problems


def report(rows, over):
    print(f"{'job':<36}{'limit':>7}{'p50':>7}{'max':>7}{'max/limit':>11}{'runs':>6}")
    for name, limit, p50, mx, share, n in rows:
        flag = "  OVER 85%" if name in over else ""
        print(f"{name:<36}{limit:>7.1f}{p50:>7.1f}{mx:>7.1f}{share:>10.0%}{n:>6}{flag}")


def fetch(count):
    def gh(*a):
        return json.loads(subprocess.check_output(["gh", *a], text=True))
    # Main's run of a commit CI already passed on its landing branch runs no job (ov-1269): the
    # timings that count are main's full runs and the landing candidates' runs.
    found = []
    for workflow in (WORKFLOW.name, MAC_WORKFLOW.name):
        runs = gh("run", "list", "--workflow", workflow, "--event", "push",
                  "--status", "success", "--limit", str(count * 8), "--json", "databaseId,headBranch")
        ids = [r for r in runs if timed_branch(r.get("headBranch"))]
        jobs = (gh("run", "view", str(i["databaseId"]), "--json", "jobs")["jobs"] for i in ids)
        found += itertools.islice((j for j in jobs if ran_jobs(j)), count)
    return found


def ran_jobs(jobs):
    """Whether a run ran anything past `changes`: main's run of a proven commit only decides to skip."""
    return sum(x.get("conclusion") == "success" for x in jobs) > 1


def timed_branch(branch):
    """Runs on main, and on a landing candidate's branch, whose run is the one main's verdict comes from."""
    return branch == "main" or (isinstance(branch, str) and branch.startswith("landing/") and len(branch) > len("landing/"))


def job(name, start, end, conclusion="success"):
    return {"name": name, "conclusion": conclusion,
            "startedAt": f"2026-11-09T{start}:00Z", "completedAt": f"2026-11-09T{end}:00Z"}


def self_test():
    lm = limits("""
  android:
    name: Android
    timeout-minutes: 25
  rust:
    name: Rust (${{ matrix.os }})
    timeout-minutes: ${{ matrix.os == 'macos-latest' && 60 || 35 }}
  android-part:
    name: Android ${{ matrix.part }}
    timeout-minutes: 25
  android-ui:
    name: Android UI tests (${{ matrix.shard }})
    timeout-minutes: 30
""")
    assert limit_for("Android", lm) == 25 and limit_for("Rust (macos-latest)", lm) == 60
    assert limit_for("Rust (ubuntu-24.04)", lm) == 35 and limit_for("Nope", lm) is None
    assert limit_for("Android build", lm) == 25
    assert limit_for("Android UI tests (1)", lm) == 30
    multi = {"Test ${{ matrix.part }} on ${{ matrix.os }}": "${{ matrix.os == 'macos-latest' && 60 || 35 }}"}
    assert limit_for("Test build on macos-latest", multi) == 60
    assert limit_for("Test macos-latest on ubuntu", multi) == 35
    assert limit_for("Android UI tests (1) extra", {"Android UI tests (${{ matrix.shard }})": "30"}) is None
    runs = [[job("Android", "10:00", "10:20"), job("Rust (macos-latest)", "10:00", "10:40"),
             job("Android build", "10:00", "10:20"), job("Android UI tests (1)", "10:00", "10:20"),
             job("Rust (ubuntu-24.04)", "10:00", "10:20", "skipped")]]
    rows, over, _ = evaluate(runs, lm)
    assert over == [], over                      # 80% and 67%; the skipped job is ignored
    runs.append([job("Android", "10:00", "10:22")])
    assert evaluate(runs, lm)[1] == ["Android"]  # 22/25 = 88%
    assert evaluate(runs, lm, scale=0.5)[1] == ["Android", "Android UI tests (1)",
                                               "Android build", "Rust (macos-latest)"]
    # A check that saw nothing must not pass: no runs at all, or a limited job with no timing.
    assert evaluate([], lm)[2] != [], "zero runs must be a problem"
    missing = evaluate(runs, {**lm, "Renamed": "10"})[2]
    assert missing == ["Renamed"], missing       # limited in ci.yml, absent from the runs
    assert evaluate(runs, lm)[2] == [], "all limited jobs present"
    # ov-1269: candidates' runs count, and main's run of a proven commit (only `changes` ran) doesn't.
    assert timed_branch("main") and timed_branch("landing/0123456789abcdef")
    assert not timed_branch("landing/") and not timed_branch("feature") and not timed_branch(None)
    assert ran_jobs(runs[0]) and not ran_jobs([job("Changes", "10:00", "10:01"), job("Android", "10:00", "10:00", "skipped")])
    print("ci-job-time-check: self-test passed")


def main():
    args = sys.argv[1:]
    if "--self-test" in args:
        return self_test()
    scale = float(args[args.index("--limit-scale") + 1]) if "--limit-scale" in args else 1.0
    rows, over, problems = evaluate(fetch(5), {**limits(WORKFLOW.read_text()), **limits(MAC_WORKFLOW.read_text())}, scale)
    report(rows, over)
    if problems:
        sys.exit("\nThe check could not vouch for: " + "; ".join(problems)
                 + ". A job it has a limit for has no successful timing in the last five green runs"
                 + " (renamed, skipped every time, or the runs were not fetched). Fix the name or the fetch.")
    if over:
        sys.exit("\nPast 85% of the limit: " + ", ".join(over)
                 + ". Raise timeout-minutes in ci.yml (aim for 25% headroom over the max) or trim the job.")
    print("\nEvery job is within 85% of its limit.")


if __name__ == "__main__":
    main()
