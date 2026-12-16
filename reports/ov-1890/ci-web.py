#!/usr/bin/env python3
"""The web jobs of CI runs: each job's seconds, and the seconds its browser steps took.

    reports/ov-1890/ci-web.py RUN_ID...
"""
import datetime
import json
import re
import subprocess
import sys

BROWSER = re.compile(r"test/browser/|[Cc]heck .* in Chrome|^Walk |^Measure ")


def seconds(row):
    ends = [row.get("started_at"), row.get("completed_at")]
    if not all(ends):
        return 0
    start, end = (datetime.datetime.fromisoformat(t.replace("Z", "+00:00")) for t in ends)
    return int((end - start).total_seconds())


for run in sys.argv[1:]:
    # `gh run view` leaves out each step's times, so this asks the API.
    got = json.loads(subprocess.run(["gh", "api", f"repos/{{owner}}/{{repo}}/actions/runs/{run}/jobs?per_page=100"],
                                    capture_output=True, text=True, check=True).stdout)
    print(f"== {run} {got['jobs'][0]['head_sha'][:9]}")
    for job in got["jobs"]:
        if not job["name"].startswith("Web "):
            continue
        steps = [s for s in job["steps"] if BROWSER.search(s["name"])]
        print(f"{job['name']:30} {job['conclusion'] or job['status']:8} {seconds(job):4} s, browser steps {sum(map(seconds, steps)):4} s")
        for step in steps:
            print(f"    {seconds(step):4} {step['conclusion'] or step['status']:8} {step['name'].splitlines()[0][:110]}")
