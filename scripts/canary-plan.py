#!/usr/bin/env python3
"""Which commit does Canary build, and is it main's? Decided before anything builds (ov-1663).

canary.yml starts when a commit is pushed to main, beside CI, so the runner
builds while CI's tests run. This is its first job, and it answers one
question: is the commit to build in main's history?

    scripts/canary-plan.py            reads the environment, writes $GITHUB_OUTPUT
    scripts/canary-plan.py --self-test

Environment: EVENT (the workflow's event name) and SHA (github.sha: the pushed
commit, or what a manual dispatch was started on). The checkout must be main
with full history.

Outputs `sha=<commit>`. A commit that is not on main is refused with an error,
because Canary holds the signing secrets and builds what it is pointed at: a
manual dispatch can start on any branch.

WHAT THIS DOES NOT DECIDE is whether the commit ships. It always builds; the
publish job waits for CI's verdict on the same commit and refuses a red one
(scripts/canary-gate.py). The old plan skipped commits whose changes touched
only the website and docs, because they carried no app change; the runner
build number is the commit count, so a docs commit still moves it, and the
runner feed publishes the latest green main build whatever it changed.
"""

import json
import os
import pathlib
import subprocess
import sys
import tempfile


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)


def on_main(repo, sha, tip):
    """True when `sha` is a commit in main's history (or main's head)."""
    return (
        git(repo, "cat-file", "-e", f"{sha}^{{commit}}").returncode == 0
        and git(repo, "merge-base", "--is-ancestor", sha, tip).returncode == 0
    )


def base_commit(repo, head, candidates):
    """The nearest ancestor of `head` among `candidates`, or None.

    Not used by Canary any more. scripts/ci-changes.py and scripts/rust-select.py
    load it to find the last green CI run in a commit's history, and keep the
    one implementation here rather than copy it.
    """
    wanted = {c for c in candidates if c != head}
    if not wanted:
        return None
    out = git(repo, "rev-list", head)
    if out.returncode != 0:
        return None
    for sha in out.stdout.split()[1:]:
        if sha in wanted:
            return sha
    return None


def read_candidates(path):
    """`head_sha` of each line of a file of CI runs as JSON (see base_commit)."""
    if not path or not os.path.exists(path):
        return []
    rows = [json.loads(line) for line in pathlib.Path(path).read_text().splitlines() if line.strip()]
    return [r["head_sha"] for r in rows if r.get("head_sha")]


def emit(sha):
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"sha={sha}\n")


def main_run():
    event = os.environ.get("EVENT", "")
    sha = os.environ.get("SHA", "")
    if event not in ("push", "workflow_dispatch"):
        print(f"canary-plan: unexpected event {event!r}", file=sys.stderr)
        return 2
    if len(sha) != 40:
        print(f"canary-plan: SHA {sha!r} is not a commit", file=sys.stderr)
        return 2
    repo = pathlib.Path.cwd()
    if git(repo, "rev-parse", "--is-shallow-repository").stdout.strip() != "false":
        print("canary-plan: this checkout is shallow; it needs fetch-depth: 0", file=sys.stderr)
        return 2
    tip = git(repo, "rev-parse", "origin/main").stdout.strip()
    if not tip or not on_main(repo, sha, tip):
        print(f"::error::{sha[:8]} is not on main, so Canary will not build it")
        return 1
    print(f"canary-plan: build {sha[:8]}")
    emit(sha)
    return 0


def self_test():
    failures = []

    def expect(what, got, want):
        if got != want:
            failures.append(f"{what}: got {got!r}, want {want!r}")

    with tempfile.TemporaryDirectory() as tmp:
        repo = pathlib.Path(tmp) / "r"
        repo.mkdir()

        def run(*args):
            out = git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args)
            if out.returncode != 0:
                raise RuntimeError(out.stderr)
            return out.stdout.strip()

        def commit(name):
            (repo / name).write_text(name)
            run("add", "--", name)
            run("commit", "-m", name)
            return run("rev-parse", "HEAD")

        run("init", "-q", "-b", "main")
        a = commit("a")
        b = commit("b")
        run("checkout", "-q", "-b", "side", a)
        s = commit("s")
        run("checkout", "-q", "main")
        run("update-ref", "refs/remotes/origin/main", b)
        expect("main's head is on main", on_main(repo, b, b), True)
        expect("an ancestor is on main", on_main(repo, a, b), True)
        expect("a side branch commit is not", on_main(repo, s, b), False)
        expect("a commit that does not exist is not", on_main(repo, "0" * 40, b), False)

        expect("the nearest green ancestor is the base", base_commit(repo, b, [a, b]), a)
        expect("the head itself is not its own base", base_commit(repo, b, [b]), None)
        expect("no candidates, no base", base_commit(repo, b, []), None)
        cands = repo / "cands"
        cands.write_text(json.dumps({"head_sha": a}) + "\n\n" + json.dumps({"x": 1}) + "\n")
        expect("candidates are read from JSON lines", read_candidates(str(cands)), [a])
        expect("a missing file has none", read_candidates(str(repo / "nope")), [])

        outputs = repo / "out"
        env = {**os.environ, "EVENT": "push", "SHA": b, "GITHUB_OUTPUT": str(outputs)}

        def call(cwd=repo):
            return subprocess.run([sys.executable, __file__], cwd=cwd, env=env, capture_output=True, text=True)

        done = call()
        expect("a push to main builds", (done.returncode, outputs.read_text()), (0, f"sha={b}\n"))
        outputs.unlink()
        env.update(EVENT="workflow_dispatch", SHA=a)
        expect("a dispatch on an older main commit builds", call().returncode, 0)
        outputs.unlink()
        env.update(SHA=s)
        done = call()
        expect("a dispatch on a side branch is refused", (done.returncode, outputs.exists()), (1, False))
        env.update(SHA="abc")
        expect("a malformed sha is an error", call().returncode, 2)
        env.update(EVENT="pull_request", SHA=b)
        expect("an unexpected event is an error", call().returncode, 2)
        env.update(EVENT="push")
        shallow = pathlib.Path(tmp) / "shallow"
        subprocess.run(["git", "clone", "-q", "--depth", "1", f"file://{repo}", str(shallow)], check=True, capture_output=True)
        done = call(shallow)
        expect("a shallow checkout is refused", (done.returncode, "shallow" in done.stderr), (2, True))

    for failure in failures:
        print(f"canary-plan self-test: {failure}", file=sys.stderr)
    if failures:
        return 1
    print("canary-plan self-test: ok")
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        sys.exit(self_test())
    if sys.argv[1:]:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(main_run())
