"""Decide, mechanically, whether the change under gate caused a failing test (ov-1807).

Owner, Dec 11: check whether failing tests were caused by the change, and move a landing through when they clearly
were not. On Dec 11 ov-1776 lost two landings and ov-1770 one to load flakes. The rule, for the Rust (nextest)
suite (scripts/gate-flaky.py run) and the vitest suites of services/web and services/relay (scripts/gate-flaky.py
vitest), once the suite's whole run is over:

  - more than LIMIT (5) failing tests: nothing is rerun and the run fails as it did before;
  - otherwise each failing test is rerun alone, sequentially, RERUNS (3) times on the candidate:
      all passed           flake             the gate passes it, and files or bumps a card naming the test,
                                             the candidate and the log
      all failed           run once on the landing base (a detached worktree of it, built apart):
                             fails there too   fails on base     the gate passes it and files a red-main card
                             passes there      caused by change  the landing is rejected naming the test
                             (or is not there: a new test; or could not be run there: unproven, so rejected)
      mixed                mixed             rejected, as before

The run is forgiven only when every failing test is a flake or fails on base, and only when the suite named every
failure that made it fail (a build error, a crash, a leak check, a file that did not load is never forgiven).

Each verdict is printed as one line the lane gate copies into its report, with the reruns behind it:

    VERDICT: flake: rust pkg::bin a_test: first 1.2s (failed); reruns passed 1.0s, passed 0.9s, passed 1.1s
    VERDICT: caused by change: relay test/x.test.ts > d > t: first 0.4s (failed); reruns failed ...; base 0123abcd passed

and a flake also prints the older `FLAKY: ...` line (ov-1285) that scripts/test-leak-check.py and the summary read.

Cards go through `farcooler-canary task` (GATE_CARD_CLI overrides it, for the self-tests) and only when GATE_CARDS=1,
which the landing gate sets: a plain lane gate files nothing. A card with the same title that is not done or
cancelled gets a note instead of a twin. A card that cannot be filed is said, and never fails the gate.
"""

import dataclasses
import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import tempfile

LIMIT = 5
RERUNS = 3
FLAKE, ON_BASE, CAUSED, MIXED, OVER = "flake", "fails on base", "caused by change", "mixed", "not rerun"
FORGIVEN = (FLAKE, ON_BASE)


@dataclasses.dataclass
class Failure:
    suite: str      # "rust", "relay", "web"
    where: str      # nextest binary id, or the vitest file relative to the suite's folder
    name: str       # nextest test name, or vitest's " > "-joined title
    first: float    # seconds in the main run
    kind: str       # "failed", "timed out"
    extra: dict = dataclasses.field(default_factory=dict)  # what the suite needs to rerun it

    def label(self):
        return f"{self.suite} {self.where} {self.name}" if self.suite == "rust" else f"{self.suite} {self.where} > {self.name}"


@dataclasses.dataclass
class Verdict:
    failure: Failure
    verdict: str
    reruns: list    # [(passed, seconds)]
    base: str = ""  # what the base run showed, as a phrase

    def line(self):
        f = self.failure
        reruns = ", ".join(f"{'passed' if ok else 'failed'} {secs:.1f}s" for ok, secs in self.reruns) or "none"
        text = f"VERDICT: {self.verdict}: {f.label()}: first {f.first:.1f}s ({f.kind}); reruns {reruns}"
        return text + (f"; {self.base}" if self.base else "")


def decide(failures, rerun, on_base, say=print, limit=LIMIT, reruns=RERUNS):
    """A Verdict per failure, by the rule in the module docstring.

    rerun(f) -> (passed, seconds) runs `f` alone on the candidate; on_base(f) -> ("failed" | "passed" | "absent" |
    "unknown", phrase) runs it on the landing base. Neither is called past `limit` failures."""
    if len(failures) > limit:
        say(f"gate-verdict: {len(failures)} tests failed, more than {limit}: none is rerun and the run fails as it is")
        return [Verdict(f, OVER, [], f"over the limit of {limit} failing tests") for f in failures]
    say(f"gate-verdict: {len(failures)} test(s) failed; rerunning each alone, {reruns} times, one after another")
    out = []
    for f in failures:
        runs = [rerun(f) for _ in range(reruns)]
        passed = sum(1 for ok, _ in runs if ok)
        if passed == reruns:
            out.append(Verdict(f, FLAKE, runs))
        elif passed:
            out.append(Verdict(f, MIXED, runs))
        else:
            state, phrase = on_base(f)
            out.append(Verdict(f, ON_BASE if state == "failed" else CAUSED, runs, phrase))
    return out


def forgiven(verdicts):
    return bool(verdicts) and all(v.verdict in FORGIVEN for v in verdicts)


def flaky_line(v):
    """The ov-1285 FLAKY line for a flake, which the summary and the leak check's self-test read."""
    f = v.failure
    secs = sum(s for _, s in v.reruns) / max(len(v.reruns), 1)
    return f"FLAKY: {f.label()}: first {f.first:.1f}s ({f.kind}), rerun {secs:.1f}s (passed {len(v.reruns)} of {len(v.reruns)})"


def report(verdicts, say=print):
    for v in verdicts:
        say(v.line())
    for v in verdicts:
        if v.verdict == FLAKE:
            say(flaky_line(v))
    rejected = [v for v in verdicts if v.verdict not in FORGIVEN]
    if verdicts and not rejected:
        say(f"gate-verdict: every failing test is a flake or fails on the landing base too; the run passes")
    elif rejected:
        say("gate-verdict: the run fails on " + "; ".join(f"{v.failure.label()} ({v.verdict})" for v in rejected))


# ------------------------------------------------------------------ the landing base


class BaseTree:
    """A detached worktree of the landing base, made the first time a test needs it and removed by close().

    It lives under FARCOOLER_BUILD_DIR (the main disk) when that is set; nothing is built in the candidate's tree."""

    def __init__(self, repo, base, say=print):
        self.repo, self.base, self.say, self.dir, self.error = repo, base, say, None, ""

    def sha(self):
        return self.base[:12]

    def path(self):
        if self.dir or self.error:
            return self.dir
        if not self.base or not self.repo:
            self.error = "no landing base was given (GATE_BASE)"
            return None
        parent = pathlib.Path(os.environ.get("FARCOOLER_BUILD_DIR") or os.environ.get("RUNNER_TEMP") or tempfile.gettempdir())
        parent.mkdir(parents=True, exist_ok=True)
        where = pathlib.Path(tempfile.mkdtemp(prefix=f"gate-base-{self.sha()}-", dir=parent))
        tree = where / "tree"
        got = subprocess.run(["git", "-C", str(self.repo), "worktree", "add", "--detach", str(tree), self.base],
                             capture_output=True, text=True)
        if got.returncode:
            self.error = f"could not check out the base {self.sha()}: {(got.stderr or got.stdout).strip()[:200]}"
            shutil.rmtree(where, ignore_errors=True)
            return None
        self.say(f"gate-verdict: checked out the landing base {self.sha()} at {tree}")
        self.dir = tree
        return tree

    def close(self):
        if not self.dir:
            return
        subprocess.run(["git", "-C", str(self.repo), "worktree", "remove", "--force", str(self.dir)], capture_output=True)
        shutil.rmtree(self.dir.parent, ignore_errors=True)
        subprocess.run(["git", "-C", str(self.repo), "worktree", "prune"], capture_output=True)
        self.dir = None


def base_tmp():
    """A TMPDIR for a run on the base, removed when its `with` ends: under the root test-leak-check.py picks for the
    candidate's run, short and on disk, and never under the base's worktree.

    The worktree's folder is so deep that no Unix socket fits below it (scratch::short panics there), so every socket
    test would fail on the base whatever the code did, and a regression in one would pass as `fails on base`."""
    # Loaded only here: a run that never reaches the base does not need it.
    spec = importlib.util.spec_from_file_location("test_leak_check", pathlib.Path(__file__).with_name("test-leak-check.py"))
    leak = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(leak)
    return tempfile.TemporaryDirectory(prefix="fcl-", dir=leak.temp_root(), ignore_cleanup_errors=True)


def base_env(tmp):
    """The environment for a run on the base: no leak-check runner or hand-off (that run is not the candidate's),
    and `tmp` (from base_tmp) as its TMPDIR."""
    env = {k: v for k, v in os.environ.items()
           if not k.startswith("FC_LEAK_") and not (k.startswith("CARGO_TARGET_") and k.endswith("_RUNNER")
                                                    and v.endswith("fcl-test-runner.sh"))}
    env.pop("GATE_JUNIT", None)
    env["TMPDIR"] = str(tmp) + os.sep
    return env


# ------------------------------------------------------------------ cards


def card_title(v, candidate):
    if v.verdict == FLAKE:
        return f"Flaky test: {v.failure.label()}"[:200]
    return f"Red main: {v.failure.label()} fails on the landing base"[:200]


def card_body(v, candidate, log):
    return (f"{v.line()}\nCandidate: {candidate or '(unknown)'}\nLog: {log or '(none)'}\n"
            + ("Failed in the landing gate's run and passed each of its isolated reruns, so the gate let it through (ov-1807)."
               if v.verdict == FLAKE else
               "Failed in the landing gate's run, in each isolated rerun, and again on the landing base, so main is red "
               "on it and the gate let the landing through (ov-1807)."))


def file_cards(verdicts, candidate, log, say=print, cli=None):
    """File or bump one card per flake and per test that fails on base. Never raises; returns what it did."""
    if os.environ.get("GATE_CARDS") != "1":
        return []
    cli = cli or os.environ.get("GATE_CARD_CLI") or "farcooler-canary"
    wanted = [v for v in verdicts if v.verdict in FORGIVEN]
    if not wanted:
        return []
    done = []
    try:
        listed = subprocess.run([cli, "task", "list", "--json"], capture_output=True, text=True, timeout=60)
        tasks = json.loads(listed.stdout).get("tasks", []) if listed.returncode == 0 else []
    except (OSError, ValueError, subprocess.TimeoutExpired) as e:
        say(f"gate-verdict: could not read the board to file cards ({e}); the gate's verdict stands")
        return []
    for v in wanted:
        title, body = card_title(v, candidate), card_body(v, candidate, log)
        open_card = next((t for t in tasks if t.get("title") == title and t.get("status") not in ("done", "cancelled")), None)
        if open_card:
            argv = [cli, "task", "note", open_card["key"], "--kind", "finding", "--body", body]
            what = f"bumped {open_card['key']}"
        else:
            label = "flaky" if v.verdict == FLAKE else "red-main"
            argv = [cli, "task", "create", "--title", title, "--intent", body, "--label", label]
            what = "filed a card"
        try:
            got = subprocess.run(argv, capture_output=True, text=True, timeout=60)
            ok = got.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            ok = False
        say(f"gate-verdict: {what if ok else 'could not file a card'}: {title}")
        done.append((what if ok else "failed", title))
    return done
