#!/usr/bin/env python3
"""Workflow hygiene for the release path (ov-1949, from ov-1927 H-2, M-2, L-2).

  1. Every external action is pinned by a full 40-hex commit SHA. A tag moves;
     a SHA does not. Local `./` reusable workflows are exempt.
  2. No `run:` script interpolates an input or event field with `${{ }}`. That
     text is pasted into the shell before it runs, so a value with a quote in
     it is code. Pass it through `env:` and read "$NAME".
  3. No step fetches a tool unlocked beside whatever else the job holds:
     `npx --yes`, `npx <pkg>@<version>`, or `npm install -g`. Tools come from a
     lockfile (`npm ci`), never from the registry's newest.

`--self-test` runs the rules against small bad and good workflows.
"""
import re
import sys
from pathlib import Path

import yaml

SHA = re.compile(r"^[0-9a-f]{40}$")
# What an attacker can type. steps/needs outputs and matrix values derive from
# the workflow's own files, but an output can carry an input, so those are held
# to the same rule when they are used in a script.
UNTRUSTED = re.compile(
    r"\$\{\{[^}]*\b(inputs\.|github\.event\.|github\.head_ref|steps\.[\w-]+\.outputs\.|needs\.[\w-]+\.outputs\.)[^}]*\}\}"
)
UNLOCKED = [
    (re.compile(r"\bnpx\s+(--yes|-y)\b"), "npx --yes fetches an unlocked package"),
    (re.compile(r"\bnpx\s+(?:--?\w[\w-]*\s+)*@?[\w./-]+@[\w^~.*-]+"), "npx <package>@<version> fetches an unlocked package"),
    (re.compile(r"\bnpm\s+(install|i)\s+(-g|--global)\s+(?!\S*@\d+\.\d+\.\d+\b)"), "npm install -g without an exact version fetches the newest"),
]


def check_doc(name, doc):
    problems = []
    jobs = (doc or {}).get("jobs") or {}
    for job_id, job in jobs.items():
        if not isinstance(job, dict):
            continue
        uses = job.get("uses")
        if isinstance(uses, str):
            problems += pin_problem(name, job_id, uses)
        for i, step in enumerate(job.get("steps") or []):
            where = f"{name}: job {job_id}, step {i + 1}"
            if isinstance(step.get("uses"), str):
                problems += pin_problem(name, f"{job_id}, step {i + 1}", step["uses"])
            run = step.get("run")
            if isinstance(run, str):
                for m in UNTRUSTED.finditer(run):
                    problems.append(f"{where}: `{m.group(0)}` is interpolated into the shell; pass it through env:")
                for rx, why in UNLOCKED:
                    if rx.search(run):
                        problems.append(f"{where}: {why}")
    return problems


def pin_problem(name, where, uses):
    if uses.startswith("./") or uses.startswith("docker://"):
        return []
    ref = uses.rpartition("@")[2] if "@" in uses else ""
    if not SHA.match(ref):
        return [f"{name}: {where}: `{uses}` is not pinned by a full commit SHA"]
    return []


def check_dir(root):
    problems = []
    for path in sorted(Path(root).glob("*.y*ml")):
        problems += check_doc(path.name, yaml.safe_load(path.read_text()))
    return problems


BAD = """
jobs:
  a:
    runs-on: x
    steps:
      - uses: actions/checkout@v4
      - run: echo "${{ inputs.confirm }}"
      - run: npx --yes wrangler@4 r2 object get x
      - run: npx wrangler@4 deploy
      - run: npm install -g thing
      - run: npm install -g thing@1.2.3
      - run: echo "${{ steps.pick.outputs.tag }}"
  b:
    uses: owner/repo/.github/workflows/w.yml@main
"""
GOOD = """
jobs:
  a:
    runs-on: x
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
      - run: echo "$CONFIRM"
        env:
          CONFIRM: ${{ inputs.confirm }}
      - run: npx tsc --noEmit
      - run: node tools/wrangler.js deploy
  b:
    uses: ./.github/workflows/w.yml
"""


def self_test():
    bad = check_doc("bad", yaml.safe_load(BAD))
    assert len(bad) == 8, bad
    assert check_doc("good", yaml.safe_load(GOOD)) == [], check_doc("good", yaml.safe_load(GOOD))
    print("ci-lock-check self-test ok")


def main():
    if "--self-test" in sys.argv:
        return self_test()
    root = Path(__file__).resolve().parent.parent / ".github" / "workflows"
    problems = check_dir(root)
    for p in problems:
        print(p, file=sys.stderr)
    if problems:
        print(f"{len(problems)} problem(s)", file=sys.stderr)
        sys.exit(1)
    print("workflows: every action pinned by SHA; no interpolated inputs; no unlocked tools")


if __name__ == "__main__":
    main()
