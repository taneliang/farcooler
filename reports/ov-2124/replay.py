#!/usr/bin/env python3
"""ov-2124: what the landing check chose for recent engine changes, before and after the engine rule. Runs no tests.

    replay.py <workflow folder> <landing_area.py before> [--count 30]

Each landing is the commits on main that name one ticket. Its tree comes from `git archive`, its changed files from
those commits. Both versions of scripts/landing_area.py choose from the same recorded times: the newest time of each
test in the engine's landing logs (output-wf1-*/rust-*.log). "s" is test time one after another.
"""
import argparse
import concurrent.futures
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import io

ROOT = Path(__file__).resolve().parents[2]
ENGINE = "crates/daemon/src/workflow_runtime"
LOST = "workflow_owner_can_resolve_a_lost_review_cancellation_then_reopen"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def git(*args, text=True):
    return subprocess.run(["git", "-C", str(ROOT), *args], check=True, capture_output=True, text=text).stdout


def landings(count):
    """[(ticket, [commits, newest first])] for the newest tickets whose commits on main changed the engine."""
    found, order = {}, []
    for line in git("log", "--first-parent", "-400", "--format=%h %s", "--", ENGINE, ENGINE + ".rs").splitlines():
        commit, subject = line.split(" ", 1)
        if ticket := re.search(r"\bov-\d+", subject):
            if ticket[0] not in found:
                order.append(ticket[0])
            found.setdefault(ticket[0], []).append(commit)
    return [(ticket, found[ticket]) for ticket in order[:count]]


def times_of(log):
    try:
        text = log.read_text(errors="replace")
        return log.stat().st_mtime, [(n, b != "farcooler-daemon", float(s)) for s, b, n in PASSED.findall(text)
                                     if b in ("farcooler-daemon", "farcooler-daemon::it")]
    except OSError:
        return 0, []


def replay(args):
    ticket, commits, times, before = args
    # The ticket's commits on main, engine or not. A bounded log: older tickets named in passing don't count.
    lines = [line.split(" ", 1) for line in git("log", "--first-parent", "-600", "--format=%h %s").splitlines()]
    mine = [c for c, subject in lines if (m := re.search(r"\bov-\d+", subject)) and m[0] == ticket]
    changes = {}
    for commit in reversed(mine):
        raw = git("diff-tree", "-r", "--no-commit-id", "--no-renames", "--name-status", "-z", commit).split("\0")
        changes.update(zip(raw[1:-1:2], raw[0:-1:2]))
    with tempfile.TemporaryDirectory() as tmp:
        tarfile.open(fileobj=io.BytesIO(git("archive", commits[0], "crates/daemon", text=False))).extractall(tmp, filter="data")
        tree = Path(tmp)
        texts = {m: f.read_text(errors="replace") for f, m in AFTER.module_files(tree / "crates/daemon/src").items()}
        integration = {f.stem: f.read_text(errors="replace") for f in (tree / "crates/daemon/tests/it").glob("*.rs")}
        def home(test):
            while test and test not in texts:
                test = test.rpartition("::")[0]
            return test
        words = {m: set(re.findall(r"\w+", text)) for m, text in {**texts, **integration}.items()}
        # Counted: only tests this tree has. Both versions are given every recorded name, as the real check was.
        here = {(n, i): s for (n, i), s in times.items()
                if n.rpartition("::")[2] in words.get(n.split("::")[0] if i else home(n), ())}
        row = {"ticket": ticket, "tree": commits[0], "files": len(changes)}
        for name, area in (("before", load("before", before)), ("after", AFTER)):
            chosen = area.select(tree, "farcooler-daemon", [(s, p) for p, s in changes.items()], times)
            spared, modules = set(chosen["spared"]), set(chosen["modules"])
            whole = {m for m in modules if re.search(rf"(?<!\()test\(/\^{m}::/\)|\| \(kind\(lib\) & \(test\(/\^{m}::/\)", chosen["filter"])}
            def runs(test, apart):
                if test in spared:
                    return False
                if apart:
                    return test.split("::")[0] in chosen["tests"]
                at = home(test)
                return at in modules or any(at.startswith(m + "::") for m in whole)
            run = {t: s for t, s in here.items() if runs(*t)}
            row[name] = (len(run), sum(run.values()), any(t[0].endswith(LOST) for t in run), max(run.values(), default=0),
                         len(chosen["filter"]))
        return row


PASSED = re.compile(r"^ +(?:PASS|LEAK) \[ *([\d.]+)s\] +(?:\([^)]*\) +)?(\S+) (\S+)$", re.M)
AFTER = load("after", ROOT / "scripts/landing_area.py")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("workflow", type=Path)
    parser.add_argument("before", type=Path)
    parser.add_argument("--count", type=int, default=30)
    args = parser.parse_args()
    times = {}
    with concurrent.futures.ProcessPoolExecutor(4) as pool:
        for _, rows in sorted(pool.map(times_of, args.workflow.glob("output-wf1-*/rust-*.log"), chunksize=50)):
            times.update({(n, i): s for n, i, s in rows})
        rows = list(pool.map(replay, [(t, c, times, args.before) for t, c in landings(args.count)]))
    print(json.dumps(rows))


if __name__ == "__main__":
    main()
