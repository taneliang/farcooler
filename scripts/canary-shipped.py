#!/usr/bin/env python3
"""Did a Canary run ship anything? Read from its jobs, after it ended.

canary-baseline.yml runs when a Canary run completes, whatever its conclusion,
and records proto/baseline/canary.proto from the run's commit if a client
reached the field. This decides that from the run's jobs, as the Actions API
lists them (`gh api --paginate .../runs/ID/jobs?filter=all --jq '.jobs[]'`,
one JSON object per line, every attempt included):

    scripts/canary-shipped.py JOBS.ndjson
    scripts/canary-shipped.py --commit TITLE
    scripts/canary-shipped.py --self-test

It prints why, and writes `shipped=true` or `shipped=false` to $GITHUB_OUTPUT.

A run can end after publication succeeds or starts. Use the shipping steps
from all attempts to decide whether to record a compatibility baseline.
"""

import importlib.util
import json
import os
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
CANARY = ROOT / ".github" / "workflows" / "canary.yml"

# The ship job's display name (its `name:`, which is what the API reports) and
# the steps after which its build is in the field. The self-test checks each
# against canary.yml, so a rename there fails CI rather than recording nothing.
SHIP_STEPS = {
    "macOS (signed disk image)": [
        "Sign the dmg, upload it, and publish canary's appcast",
        "Upload the disk image",
    ],
    # Its daemons speak the commit's wire too, and it ships when the apps don't.
    "Standalone Mac runner": ["Publish the standalone Mac runner"],
}


def shipped(jobs):
    """Why this run shipped, one sentence per ship; empty if it did not."""
    reasons = []
    for job in jobs:
        ships = SHIP_STEPS.get(job.get("name"))
        if not ships:
            continue
        where = f"{job['name']} (attempt {job.get('run_attempt', 1)})"
        steps = sorted(job.get("steps") or [], key=lambda s: s.get("number", 0))
        if not steps and job.get("conclusion") == "success":
            reasons.append(f"{where} succeeded")
            continue
        for i, step in enumerate(steps):
            if step.get("name") not in ships:
                continue
            started = all(s.get("conclusion") in ("success", "skipped") for s in steps[:i])
            if step.get("conclusion") == "success":
                reasons.append(f"{where}: {step['name']} succeeded")
            elif started and step.get("conclusion") in ("cancelled", "failure", None):
                reasons.append(f"{where}: {step['name']} ended {step.get('conclusion') or 'unfinished'} part way, so it may have landed")
    return reasons


def commit_of(title):
    """The commit a Canary run built, from its title, or None.

    canary.yml is a workflow_run workflow, so the run's own head_sha is main's
    head when it started, not the commit CI passed. Its `run-name` carries the
    built commit instead: "Canary <40 hex>".
    """
    found = re.fullmatch(r"Canary ([0-9a-f]{40})", (title or "").strip())
    return found.group(1) if found else None


def read_jobs(path):
    text = pathlib.Path(path).read_text()
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def name_problems(text):
    """Each job and step SHIP_STEPS names, missing from canary.yml."""
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("proto_lint", ROOT / "scripts" / "proto-lint.py")
    lint = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(lint)
    by_name = {keys.get("name", "").strip("'\""): keys for keys in lint.workflow_jobs(text).values()}
    problems = []
    for job, steps in SHIP_STEPS.items():
        if job not in by_name:
            problems.append(f"no job in canary.yml is named {job!r}")
            continue
        body = by_name[job].get("steps", "")
        for step in steps:
            if f"- name: {step}" not in body.splitlines():
                problems.append(f"canary.yml's {job!r} has no step named {step!r}")
    return problems


def self_test():
    def step(n, name, conclusion):
        return {"number": n, "name": name, "conclusion": conclusion}

    def mac(conclusion, build, sparkle, artifact):
        return {"name": "macOS (signed disk image)", "conclusion": conclusion,
                "steps": [step(1, "Set up job", "success"), step(2, "Build Far Cooler.app", build),
                          step(3, "Sign the dmg, upload it, and publish canary's appcast", sparkle),
                          step(4, "Upload the disk image", artifact)]}

    linux = {"name": "linux / Linux binaries (x86_64)", "conclusion": "success",
             "steps": [step(1, "Upload to TestFlight", "success")]}
    cases = [
        ("Sparkle off, cancelled during the disk image upload", [mac("cancelled", "success", "skipped", "cancelled")], True),
        ("a cancelled build never reached publication", [mac("cancelled", "cancelled", "skipped", "skipped")], False),
        ("failed upload may have landed", [mac("failure", "success", "skipped", "failure")], True),
        ("Sparkle off, the disk image uploaded", [mac("success", "success", "skipped", "success")], True),
        ("Sparkle published, then cancelled in the artifact upload",
         [mac("cancelled", "success", "success", "cancelled")], True),
        ("a job not in SHIP_STEPS, whatever its steps", [linux], False),
        ("a successful ship job the API listed without steps",
         [{"name": "macOS (signed disk image)", "conclusion": "success", "steps": []}], True),
        ("no jobs at all", [], False),
        ("only the standalone runners published",
         [{"name": "Standalone Mac runner", "conclusion": "success",
           "steps": [step(1, "Publish the standalone Mac runner", "success")]}], True),
        ("the runner failed before publishing",
         [{"name": "Standalone Mac runner", "conclusion": "failure",
           "steps": [step(1, "Sign and package the standalone Mac runner", "failure"),
                     step(2, "Publish the standalone Mac runner", "skipped")]}], False),
    ]
    failures = []
    for what, jobs, want in cases:
        got = shipped(jobs)
        if bool(got) != want:
            failures.append(f"{what}: expected {'shipped' if want else 'nothing shipped'}, got {got}")

    canary = CANARY.read_text()
    failures += [f"names: {p}" for p in name_problems(canary)]
    renamed = canary.replace("- name: Upload the disk image\n", "- name: Upload\n", 1)
    if renamed == canary or not name_problems(renamed):
        failures.append("names: renaming the disk image upload step was not caught")

    sha = "0123456789abcdef0123456789abcdef01234567"
    checks = len(cases) + 2
    for title, want in [(f"Canary {sha}", sha), (f"Canary {sha}\n", sha), ("Canary", None),
                        (f"Canary {sha[:39]}", None), (f"CI {sha}", None), (f"Canary {sha} extra", None),
                        ("", None), (None, None)]:
        checks += 1
        if commit_of(title) != want:
            failures.append(f"commit_of({title!r}): got {commit_of(title)!r}, want {want!r}")
    run_name = re.search(r"^run-name:\s*(.*)$", canary, re.M)
    checks += 1
    if not run_name or "workflow_run.head_sha" not in run_name.group(1) or not run_name.group(1).startswith("Canary "):
        failures.append("canary.yml's run-name no longer reads `Canary <workflow_run.head_sha>`, which commit_of parses")

    for f in failures:
        print(f"FAIL: {f}", file=sys.stderr)
    count = checks
    print(f"{count - len(failures)} passed, {len(failures)} failed")
    return 1 if failures else 0


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    if len(sys.argv) == 3 and sys.argv[1] == "--commit":
        sha = commit_of(sys.argv[2])
        if not sha:
            print(f"::error::the Canary run's title {sys.argv[2]!r} names no commit, so nothing is recorded", file=sys.stderr)
            return 1
        print(sha)
        return 0
    if len(sys.argv) != 2:
        print("usage: canary-shipped.py JOBS.ndjson | --commit TITLE | --self-test", file=sys.stderr)
        return 2
    reasons = shipped(read_jobs(sys.argv[1]))
    for r in reasons:
        print(r)
    if not reasons:
        print("nothing from this run reached the field, so the canary baseline stays where it is")
    out = pathlib.Path(os.environ.get("GITHUB_OUTPUT", "/dev/null"))
    with out.open("a") as f:
        f.write(f"shipped={'true' if reasons else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
