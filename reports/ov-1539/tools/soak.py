"""Record consecutive macOS shard passes, rerunning only the archive and its dependents."""
import json
from pathlib import Path
import subprocess
import sys
import time

REPO, RUN, WANT, OUT = sys.argv[1], sys.argv[2], int(sys.argv[3]), Path(sys.argv[4])
RUN_URL = f"repos/{REPO}/actions/runs/{RUN}"
SHARDS = {f"Rust native tests (macOS {shard})": shard for shard in ("1/2", "2/2")}
ARCHIVE = "Rust native test archive (macOS)"


def api(path, method="GET"):
    # GitHub can return a transient error while a job is still running. Retry
    # status reads only so an uncertain rerun request cannot advance twice.
    max_tries = 5 if method == "GET" else 1
    for index in range(max_tries):
        try:
            output = subprocess.check_output(["gh", "api", "-X", method, path], text=True)
        except subprocess.CalledProcessError:
            if index + 1 == max_tries:
                raise
            time.sleep(min(15 * 2**index, 60))
        else:
            return json.loads(output) if output else None


def wait_for_jobs(attempt):
    while True:
        run = api(RUN_URL)
        if run["run_attempt"] > attempt:
            raise SystemExit(f"Another process advanced run {RUN} past attempt {attempt}")
        jobs = api(f"{RUN_URL}/attempts/{attempt}/jobs?per_page=100")["jobs"]
        archive = next((job for job in jobs if job["name"] == ARCHIVE), None)
        shards = {SHARDS[job["name"]]: job for job in jobs if job["name"] in SHARDS}
        if run["status"] == "completed":
            return archive, shards
        time.sleep(60)


def rerun(attempt, archive):
    api(f"repos/{REPO}/actions/jobs/{archive['id']}/rerun", "POST")
    for _ in range(60):
        time.sleep(30)
        new_attempt = api(RUN_URL)["run_attempt"]
        if new_attempt == attempt + 1:
            return new_attempt
        if new_attempt > attempt + 1:
            break
    raise SystemExit(f"Could not find the next attempt of run {RUN} after {attempt}")


def main():
    history = [json.loads(line) for line in OUT.read_text().splitlines()] if OUT.exists() else []
    last = history[-1] if history else None
    if last and str(last["run"]) != RUN:
        raise SystemExit(f"{OUT} records a different CI run")
    attempt = api(RUN_URL)["run_attempt"]
    passed = last["passed_in_a_row"] if last and attempt <= last["attempt"] + 1 else 0
    while passed < WANT:
        archive, shards = wait_for_jobs(attempt)
        ok = (
            archive and archive["conclusion"] == "success"
            and len(shards) == len(SHARDS)
            and all(job["conclusion"] == "success" for job in shards.values())
        )
        if last is None or attempt > last["attempt"]:
            passed = passed + 1 if ok else 0
            row = {
                "run": RUN,
                "attempt": attempt,
                "build": archive["conclusion"] if archive else None,
                "build_job": archive["id"] if archive else None,
                "shards": {
                    shard: [job["conclusion"], job["id"], job["started_at"], job["completed_at"]]
                    for shard, job in shards.items()
                },
                "passed_in_a_row": passed,
            }
            with OUT.open("a") as stream:
                print(json.dumps(row), file=stream)
            print(json.dumps(row), flush=True)
        if not ok or passed >= WANT:
            break
        attempt = rerun(attempt, archive)


if __name__ == "__main__":
    main()
