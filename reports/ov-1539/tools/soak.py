"""Drive the ov-1539 macOS soak: each attempt of one CI run, the macOS build job rerun with its dependents."""
import json, subprocess, sys, time
REPO, RUN, WANT, OUT = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
def api(path, method="GET"):
    return json.loads(subprocess.check_output(["gh", "api", "-X", method, path], text=True) or "null")
def log(row):
    with open(OUT, "a") as f: f.write(json.dumps(row) + "\n")
    print(json.dumps(row), flush=True)
passed = 0
while True:
    run = api(f"repos/{REPO}/actions/runs/{RUN}")
    attempt = run["run_attempt"]
    while True:
        jobs = api(f"repos/{REPO}/actions/runs/{RUN}/attempts/{attempt}/jobs?per_page=100")["jobs"]
        shards = [j for j in jobs if j["name"].startswith("Rust native tests (macOS")]
        build = [j for j in jobs if j["name"] == "Rust native test archive (macOS)"]
        if len(shards) == 2 and all(j["status"] == "completed" for j in shards): break
        if build and build[0]["status"] == "completed" and build[0]["conclusion"] != "success" and not shards: break
        time.sleep(90)
    row = {"run": RUN, "attempt": attempt, "build": build[0]["conclusion"] if build else None,
           "shards": {j["name"][-4:-1]: [j["conclusion"], j["id"], j["started_at"], j["completed_at"]] for j in shards}}
    ok = len(shards) == 2 and all(j["conclusion"] == "success" for j in shards)
    passed = passed + 1 if ok else passed
    row["passed_in_a_row"] = passed; log(row)
    if not ok or passed >= WANT: break
    while api(f"repos/{REPO}/actions/runs/{RUN}")["status"] != "completed": time.sleep(60)
    api(f"repos/{REPO}/actions/jobs/{build[0]['id']}/rerun", "POST")
    for _ in range(60):
        time.sleep(30)
        if api(f"repos/{REPO}/actions/runs/{RUN}")["run_attempt"] > attempt: break
