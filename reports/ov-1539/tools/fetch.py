"""Fetch the logs of failed macOS jobs identified by scan.py."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess

scratch = Path(os.environ["FARCOOLER_SCRATCH"])
repo = subprocess.check_output(
    ["gh", "repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], text=True
).strip()
logs = scratch / "logs"
logs.mkdir(exist_ok=True)


def fetch(job):
    path = logs / f"{job['jobid']}.log"
    if path.exists() and path.stat().st_size > 0:
        return
    url = f"repos/{repo}/actions/jobs/{job['jobid']}/logs"
    # Capture ANSI-colored nextest output in a file, away from the terminal.
    result = subprocess.check_output(["gh", "api", "--allow-escape-sequences", url])
    if not result:
        raise ValueError(f"Empty log for {job['jobid']}")
    path.write_bytes(result)


jobs = json.loads((scratch / "macfail.json").read_text())
failures = [job for job in jobs if job["concl"] == "failure"]
with ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(fetch, failures))
print(f"Fetched logs for {len(failures)} failed macOS jobs")
