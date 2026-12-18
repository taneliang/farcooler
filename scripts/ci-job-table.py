#!/usr/bin/env python3
"""Per-job queue time, run time and finish time of ci.yml's last N green main runs (ov-1915).

  scripts/ci-job-table.py [--runs 10] [--skip-newest 0]     needs `gh`, read access to Actions
  scripts/ci-job-table.py --run ID[:ATTEMPT] [--run ...]    those runs, whatever their branch (a measured branch);
                                                            a rerun is `ID:2`
  scripts/ci-job-table.py --self-test

Queue is start minus the end of the latest job in `needs:` (a job with none: 0).
"Ends at" is minutes after the run's first job started; the last row is the whole run, whose
longest chain of `needs:` that ended last is the critical path printed under the table.
"""
import importlib.util
import json
import pathlib
import re
import subprocess
import sys
from datetime import datetime

CI = pathlib.Path(__file__).resolve().parent.parent / ".github/workflows/ci.yml"


def ci_width():
    """The widest set of ci.yml jobs that can run at once, as scripts/ci-macos-capacity.py counts it."""
    path = CI.parent.parent.parent / "scripts/ci-macos-capacity.py"
    spec = importlib.util.spec_from_file_location("ci_macos_capacity", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    texts = {p.name: p.read_text() for p in (CI.parent).glob("*.y*ml")}
    return module.check(texts)[1]["ci.yml"][0]


def ts(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")) if value else None


def needs_by_name(text):
    """{name regex: [name regex of each job it needs]} from ci.yml."""
    jobs = {}
    for block in re.split(r"\n(?=  [a-z0-9-]+:\n)", text.split("\njobs:\n", 1)[1]):
        jid = re.match(r"\s*([a-z0-9-]+):", block)
        name = re.search(r"^    name: (.+)$", block, re.M)
        need = re.search(r"^    needs: (.+)$", block, re.M)
        if jid and name:
            jobs[jid[1]] = (name[1].strip(), re.findall(r"[a-z0-9-]+", need[1]) if need else [])
    rx = lambda name: re.compile("^" + re.sub(r"\\\$\\\{\\\{.*?\\\}\\\}", ".*", re.escape(name)) + "$")
    return {jid: (rx(name), needs) for jid, (name, needs) in jobs.items()}


def table(runs, graph):
    """runs: [[{name, started_at, completed_at}]] -> (rows, critical path of the last run)."""
    stats, chains = {}, []
    for jobs in runs:
        done = [j for j in jobs if j["started_at"] and j["completed_at"]]
        t0 = min(ts(j["started_at"]) for j in done)
        ids = {j["name"]: next((i for i, (rx, _) in graph.items() if rx.match(j["name"])), None) for j in done}
        end = {}
        for j in done:
            end.setdefault(ids[j["name"]], []).append(ts(j["completed_at"]))
        last = None
        for j in done:
            deps = [max(end[d]) for d in graph.get(ids[j["name"]], (None, []))[1] if d in end]
            started, ended = ts(j["started_at"]), ts(j["completed_at"])
            queue = max((started - max(deps)).total_seconds(), 0) if deps else 0
            row = stats.setdefault(j["name"], [])
            row.append((queue, (ended - started).total_seconds(), (ended - t0).total_seconds()))
            if last is None or ended > ts(last["completed_at"]):
                last = j
        chain = []
        while last:
            chain.append(last["name"])
            deps = [d for d in graph.get(ids[last["name"]], (None, []))[1]]
            cands = [j for j in done if ids[j["name"]] in deps]
            last = max(cands, key=lambda j: ts(j["completed_at"]), default=None)
        chains.append(" -> ".join(reversed(chain)))
        whole = (max(ts(j["completed_at"]) for j in done) - t0).total_seconds()
        stats.setdefault("(whole run)", []).append((0, whole, whole))
    mean = lambda rows, i: sum(r[i] for r in rows) / len(rows) / 60
    out = sorted(((n, len(r), mean(r, 0), mean(r, 1), mean(r, 2)) for n, r in stats.items()), key=lambda x: -x[4])
    return out, chains[0]


def main():
    args = sys.argv[1:]
    n = int(args[args.index("--runs") + 1]) if "--runs" in args else 10
    skip = int(args[args.index("--skip-newest") + 1]) if "--skip-newest" in args else 0
    repo = json.loads(subprocess.check_output(["gh", "repo", "view", "--json", "nameWithOwner"]))["nameWithOwner"]
    ids = [args[i + 1] for i, a in enumerate(args) if a == "--run"]
    if not ids:
        listing = json.loads(subprocess.check_output(
            ["gh", "api", f"repos/{repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page={n + skip}"]))
        ids = [run["id"] for run in listing["workflow_runs"][skip:skip + n]]
    runs = []
    for run_id in ids:
        run_id, _, attempt = str(run_id).partition(":")
        path = f"attempts/{attempt}/jobs?per_page=100" if attempt else "jobs?per_page=100&filter=latest"
        runs.append(json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/actions/runs/{run_id}/{path}"]))["jobs"])
    rows, path = table(runs, needs_by_name(CI.read_text()))
    print(f"| job | runs | queue min | run min | ends at min |\n|--|--|--|--|--|")
    for name, count, q, r, e in rows:
        print(f"| {name} | {count} | {q:.1f} | {r:.1f} | {e:.1f} |")
    print(f"\nCritical path of the newest run: {path}")
    work = sum(r[3] for r in rows if r[0] != "(whole run)")
    width = ci_width()
    print(f"Job time per run: {work:.1f} min over {width} jobs at once (the limit scripts/ci-macos-capacity.py holds ci.yml to): "
          f"no schedule ends a run before {work / width:.1f} min.")


def self_test():
    graph = needs_by_name(CI.read_text())
    assert "web-walks" in graph and "web-deploy" in graph, sorted(graph)
    assert graph["web-walks"][1] == ["changes"], graph["web-walks"]  # it waits for the bundles in a step (ov-1966)
    assert graph["web-walks"][0].match("Web walks on a fake daemon (sleep)")
    j = lambda name, s, e: {"name": name, "started_at": f"2026-01-01T00:{s:02d}:00Z", "completed_at": f"2026-01-01T00:{e:02d}:00Z"}
    run = [j("Changes", 0, 1), j("Web bundles", 2, 5), j("Web walks on a fake daemon (a)", 6, 9),
           j("Web walks on a fake daemon (b)", 6, 12), j("Web", 13, 14)]
    rows, path = table([run], graph)
    got = {r[0]: r[1:] for r in rows}
    # Queued from Changes, the one job it needs: its wait for the bundles is one of its own steps.
    assert abs(got["Web walks on a fake daemon (b)"][1] - 5.0) < 1e-9 and abs(got["Web walks on a fake daemon (b)"][2] - 6.0) < 1e-9, got
    assert abs(got["Web"][1] - 1.0) < 1e-9, got
    assert got["(whole run)"][3] == 14.0, got
    assert path == "Changes -> Web walks on a fake daemon (b) -> Web", path
    print("ci-job-table self-test passed")


if __name__ == "__main__":
    self_test() if "--self-test" in sys.argv else main()
