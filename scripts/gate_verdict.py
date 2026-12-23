"""Decide, mechanically, whether the change under gate caused a failing test (ov-1807).

Owner, Dec 11: check whether failing tests were caused by the change, and move a landing through when they clearly
were not. On Dec 11 ov-1776 lost two landings and ov-1770 one to load flakes. The rule, for the Rust (nextest)
suite (scripts/gate-flaky.py run) and the vitest suites of services/web and services/relay (scripts/gate-flaky.py
vitest), once the suite's whole run is over:

  - more than LIMIT (5) failing tests in the whole gate: nothing is rerun and the run fails as it did before. The
    suites run in parallel and each judges its own, so they add their failing tests up in the file GATE_FAILING_TALLY
    names (the gate sets it): the suite that takes the total past LIMIT is the one that fails;
  - otherwise each failing test is rerun alone, sequentially, RERUNS (3) times on the candidate:
      all passed           flake             the gate passes it, and files or bumps a card naming the test,
                                             the candidate and the log
      all failed           run once on the landing base (a detached worktree of it, built apart):
                             fails there too   fails on base     the gate passes it and files a red-main card
                             passes there      run once more on the candidate, under the load the base just ran
                                               under (ov-1827):
                                                 passes there    flake             as above
                                                 fails there     caused by change  the landing is rejected naming the test
                             (or is not there: a new test; or could not be run there: unproven, so "caused by
                             change", with no further run)
      mixed                mixed             rejected, as before

The run is forgiven only when every failing test is a flake or fails on base, and only when the suite named every
failure that made it fail (a build error, a crash, a leak check, a file that did not load is never forgiven).

Each verdict is printed as one line the lane gate copies into its report, with the reruns behind it:

    VERDICT: flake: rust pkg::bin a_test: first 1.2s (failed); reruns passed 1.0s, passed 0.9s, passed 1.1s
    VERDICT: caused by change: relay test/x.test.ts > d > t: first 0.4s (failed); reruns failed ...; base 0123abcd passed

and a flake also prints the older `FLAKY: ...` line (ov-1285) that scripts/test-leak-check.py and the summary read.

A gate a builder runs is stopped (SIGSTOP) while another ticket's landing gate runs (crates/daemon/src/yielding.rs), and
a test caught halfway fails on its own deadline once it continues: ov-2019's three took 664 to 667 s, nearly all of it
stopped. The wrapper is stopped with it, so Stops sees when. Such a test that passes its reruns is a flake still, and
passes; its lines say how long it was stopped, and it gets no card, since nothing is wrong with the test.

Cards: the wrapper only writes down the ones it wants, in the file GATE_CARD_FILE names, which the landing gate sets (a
plain lane gate files nothing). Once the step is over the landing gate files them itself (lane-gate.py run_step),
outside the suite's leak checks and with the installed `farcooler-canary`: the suite's own PATH leads to the
candidate's build. A card with the same title that is not done or cancelled gets a note instead of a twin. A card
that cannot be filed is said, and never fails the gate.
"""

import contextlib
import dataclasses
import fcntl
import importlib.util
import json
import os
import pathlib
import shutil
import signal
import subprocess
import tempfile
import threading
import time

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
    stopped: float = 0.0  # seconds of the main run's `first` that the whole gate was stopped (Stops)

    def label(self):
        return f"{self.suite} {self.where} {self.name}" if self.suite == "rust" else f"{self.suite} {self.where} > {self.name}"


@dataclasses.dataclass
class Verdict:
    failure: Failure
    verdict: str
    reruns: list    # [(passed, seconds)]
    base: str = ""  # what the base run showed, as a phrase
    again: tuple = ()  # (passed, seconds) of the candidate's run after the base passed, if there was one

    def line(self):
        f = self.failure
        reruns = ", ".join(f"{'passed' if ok else 'failed'} {secs:.1f}s" for ok, secs in self.reruns) or "none"
        text = f"VERDICT: {self.verdict}: {f.label()}: first {f.first:.1f}s ({f.kind}{stopped_for(f)}); reruns {reruns}"
        text += f"; {self.base}" if self.base else ""
        if self.again:
            text += f"; rerun after the base {'passed' if self.again[0] else 'failed'} {self.again[1]:.1f}s"
        return text

    def only_stopped(self):
        """True for a flake that failed only in a run the gate was stopped during: nothing to look into."""
        return self.verdict == FLAKE and self.failure.stopped > 0 and not self.again

    def passing(self):
        """The seconds of each run on the candidate, after the main one, that passed."""
        return [secs for ok, secs in [*self.reruns, *([self.again] if self.again else [])] if ok]


def stopped_for(f):
    return f", stopped for {f.stopped:.0f}s of it" if f.stopped else ""


class Stops:
    """When this process, and so the suite it runs, was stopped by a signal while the `with` was open.

    A thread looks at the clock every TICK; a gap of LONG or more is a stop. A busy machine delays a tick, but not by
    that much, and a machine asleep does not count: its monotonic clock, which the tests' timers use too, stands still."""

    TICK, LONG = 1.0, 10.0

    def __init__(self):
        self.spans = []  # [(start, end)], as time.time()
        self._done = threading.Event()
        self._thread = threading.Thread(target=self._watch, daemon=True)

    def _watch(self):
        last = time.monotonic()
        while True:
            ending = self._done.wait(self.TICK)
            now = time.monotonic()
            if now - last >= self.LONG:
                end = time.time()
                self.spans.append((end - (now - last), end))
            last = now
            if ending:
                return

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_):
        self._done.set()
        self._thread.join()

    def during(self, start, end, seconds):
        """How long a test that ran for `seconds`, somewhere from `start` to `end`, was stopped; 0 when it was not, or
        when it is too short to have been running through the stop."""
        # Half of LONG, so that a test that only ended as a stop began, or began as it ended, is not counted.
        cut = sum(o for o in (min(end, b) - max(start, a) for a, b in self.spans) if o >= self.LONG / 2)
        return cut if seconds >= cut - self.TICK else 0.0


def tally(failures):
    """{suite: failing tests} the gate's other suites have had so far, after adding `failures` to the gate's tally.

    Read and added to under one lock, so of two suites that cross LIMIT together the later one sees it. Empty when
    no gate set GATE_FAILING_TALLY: then this suite is all there is."""
    path = os.environ.get("GATE_FAILING_TALLY")
    if not path:
        return {}
    others = {}
    with open(path, "a+") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        for line in f:
            suite = line.split("\t")[0]
            others[suite] = others.get(suite, 0) + 1
        f.writelines(f"{x.suite}\t{x.where}\t{x.name}\n" for x in failures)
    return others


def decide(failures, rerun, on_base, say=print, limit=LIMIT, reruns=RERUNS, after_base=None):
    """A Verdict per failure, by the rule in the module docstring.

    rerun(f) -> (passed, seconds) runs `f` alone on the candidate; on_base(f) -> ("failed" | "passed" | "absent" |
    "unknown", phrase) runs it on the landing base; after_base(f), rerun when not given, is the one more run on the
    candidate for a test that passes there. None is called past `limit` failures, counted over every suite of the gate
    so far."""
    others = tally(failures)
    total = len(failures) + sum(others.values())
    if total > limit:
        count = f"{len(failures)} here" + "".join(f", {n} in {suite}" for suite, n in others.items())
        say(f"gate-verdict: {total} tests failed in this gate ({count}), more than {limit}: none is rerun and the run fails as it is")
        return [Verdict(f, OVER, [], f"over the gate's limit of {limit} failing tests ({count})") for f in failures]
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
            # The reruns and the base ran at different times, maybe under different loads (ov-1805's gate reran under
            # another ticket's compile and ran the base once it was quiet), so the candidate runs again after the base.
            again = (after_base or rerun)(f) if state == "passed" else ()
            verdict = ON_BASE if state == "failed" else FLAKE if again and again[0] else CAUSED
            out.append(Verdict(f, verdict, runs, phrase, again))
    return out


def forgiven(verdicts):
    return bool(verdicts) and all(v.verdict in FORGIVEN for v in verdicts)


def flaky_line(v):
    """The ov-1285 FLAKY line for a flake, which the summary and the leak check's self-test read."""
    f = v.failure
    passed = v.passing()
    secs = sum(passed) / max(len(passed), 1)
    runs = len(v.reruns) + bool(v.again)
    return f"FLAKY: {f.label()}: first {f.first:.1f}s ({f.kind}{stopped_for(f)}), rerun {secs:.1f}s (passed {len(passed)} of {runs})"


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


@contextlib.contextmanager
def base_tmp():
    """A TMPDIR for a run on the base, removed when its `with` ends: under the root test-leak-check.py picks for the
    candidate's run, short and on disk, and never under the base's worktree. What the run left running is ended first.

    The worktree's folder is so deep that no Unix socket fits below it (scratch::short panics there), so every socket
    test would fail on the base whatever the code did, and a regression in one would pass as `fails on base`."""
    # Loaded only here: a run that never reaches the base does not need it.
    spec = importlib.util.spec_from_file_location("test_leak_check", pathlib.Path(__file__).with_name("test-leak-check.py"))
    leak = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(leak)
    with tempfile.TemporaryDirectory(prefix="fcl-", dir=leak.temp_root(), ignore_cleanup_errors=True) as tmp:
        try:
            yield tmp
        finally:
            end_left_running([tmp])


def base_env(tmp, tree, repo):
    """The environment for a run in `tree`, the base's worktree: no leak-check runner or hand-off (that run is not the
    candidate's), `tmp` (from base_tmp) as its TMPDIR, and the base's own build first on its PATH.

    The rust job puts the candidate's target/debug first there, and the daemon finds `farcooler-local` by that bare
    name, so without this the base would run the candidate's CLI."""
    env = {k: v for k, v in os.environ.items()
           if not k.startswith("FC_LEAK_") and not (k.startswith("CARGO_TARGET_") and k.endswith("_RUNNER")
                                                    and v.endswith("fcl-test-runner.sh"))}
    env.pop("GATE_JUNIT", None)
    env["TMPDIR"] = str(tmp) + os.sep
    target = str(pathlib.Path(tree) / "target")
    env["CARGO_TARGET_DIR"] = target  # apart from the candidate's build
    candidate = [p for p in (repo, os.environ.get("CARGO_TARGET_DIR")) if p]
    env["PATH"] = os.pathsep.join([os.path.join(target, "debug"),
                                   *(p for p in os.environ.get("PATH", "").split(os.pathsep)
                                     if p and not any(inside(p, c) for c in candidate))])
    return env


def inside(path, folder):
    path, folder = os.path.realpath(path), os.path.realpath(folder)
    return path == folder or path.startswith(folder + os.sep)


# ------------------------------------------------------------------ what a failing test left running


def left_running(folders):
    """PIDs of the processes started with a TMPDIR in one of `folders`."""
    import heavy_lock
    import process_guard
    found = []
    for pid, zombie in process_guard.process_states():
        if zombie or pid == os.getpid():
            continue
        try:
            env = heavy_lock._process_environment(pid)
        except OSError:
            continue  # ended, or another user's
        tmp = next((os.fsdecode(v[7:]) for v in env if v.startswith(b"TMPDIR=")), "")
        if tmp and any(inside(tmp, f) for f in folders):
            found.append(pid)
    return found


def end_left_running(folders, say=print):
    """End what runs on with a TMPDIR in one of `folders`: each is one test's own, made for this run.

    A test that fails or is killed may not stop its tmux server or child, and the process guard and
    tmux-leak-check.py around the suite then fail the run, whatever the test's verdict."""
    if not folders:
        return
    import process_guard
    said = set()
    for sig, grace in ((signal.SIGTERM, 2), (signal.SIGKILL, 2)):
        deadline = time.monotonic() + grace
        pids = left_running(folders)
        for pid in pids:
            if pid not in said:
                said.add(pid)
                say(f"gate-verdict: ending what a failed test left running: {process_guard.describe(pid)}")
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, sig)
        while pids and time.monotonic() < deadline:
            time.sleep(0.05)
            pids = left_running(folders)
        if not pids:
            return


def own_folders(v):
    """The folders test-leak-check.py gave the runs of `v`'s test that failed: the main run's, and each rerun's for a
    test that fails on the base too, or that passed only after the base. A passing rerun's leftovers are still a
    leak."""
    base, owners = os.environ.get("FC_LEAK_BASE"), os.environ.get("FC_LEAK_OWNERS")
    if not base or not owners:
        return []
    who = f"test {v.failure.where} {v.failure.name}"
    names = {who, who + " (gate rerun)"} if v.verdict == ON_BASE or v.again else {who}
    try:
        rows = [line.split("\t", 1) for line in pathlib.Path(owners).read_text(errors="replace").splitlines() if "\t" in line]
    except OSError:
        return []
    return [os.path.join(base, folder) for folder, owner in rows if owner in names]


# ------------------------------------------------------------------ cards


def card_title(v, candidate):
    if v.verdict == FLAKE:
        return f"Flaky test: {v.failure.label()}"[:200]
    return f"Red main: {v.failure.label()} fails on the landing base"[:200]


def card_body(v, candidate, log):
    return (f"{v.line()}\nCandidate: {candidate or '(unknown)'}\nLog: {log or '(none)'}\n"
            + ("Failed in the landing gate's run and in each isolated rerun, passed on the landing base, then passed one "
               "more run on the candidate, so the gate let it through (ov-1827)."
               if v.again and v.verdict == FLAKE else
               "Failed in the landing gate's run and passed each of its isolated reruns, so the gate let it through (ov-1807)."
               if v.verdict == FLAKE else
               "Failed in the landing gate's run, in each isolated rerun, and again on the landing base, so main is red "
               "on it and the gate let the landing through (ov-1807)."))


def request_cards(verdicts, candidate, log, say=print):
    """Write to GATE_CARD_FILE the card each forgiven test needs, for the gate to file once the step is over.

    Never filed from here: this runs inside the suite's leak checks and on its PATH, where `farcooler-canary` is the
    candidate's own debug build, which dials another board and starts a farcoolerd the leak checks then fail."""
    path = os.environ.get("GATE_CARD_FILE")
    for v in verdicts:
        if path and v.only_stopped():
            say(f"gate-verdict: no card for {v.failure.label()}: the gate was stopped while it ran")
    wanted = [v for v in verdicts if v.verdict in FORGIVEN and not v.only_stopped()]
    if not path or not wanted:
        return
    try:
        with open(path, "a") as f:
            for v in wanted:
                f.write(json.dumps({"title": card_title(v, candidate), "body": card_body(v, candidate, log),
                                    "label": "flaky" if v.verdict == FLAKE else "red-main"}) + "\n")
    except OSError as e:
        say(f"gate-verdict: could not file a card ({e}); the gate's verdict stands")


def board_cli(avoid):
    """The installed farcooler-canary, by absolute path: from this process's PATH, else ~/.local/bin. None without one.

    One inside a folder of `avoid` (the gated tree, its target folder), or a link into it, is a build, not the install."""
    avoid = [os.path.realpath(a) for a in avoid if a]
    for folder in [*os.environ.get("PATH", "").split(os.pathsep), os.path.expanduser("~/.local/bin")]:
        cli = os.path.join(folder, "farcooler-canary")
        if not os.path.isabs(folder) or not (os.path.isfile(cli) and os.access(cli, os.X_OK)):
            continue
        places = (os.path.realpath(folder), os.path.realpath(cli))
        if not any(os.path.commonpath([a, place]) == a for a in avoid for place in places):
            return cli
    return None


def call_board(argv):
    """(exit code, stdout, stderr) of one board call, which outlives nothing: process_guard ends what it started."""
    import process_guard  # only the gate calls the board; the wrapper in the suite does not need it
    with tempfile.TemporaryFile("w+") as out, tempfile.TemporaryFile("w+") as err:
        code = process_guard.run(argv, stdout=out, stderr=err, timeout=60).returncode
        out.seek(0)
        err.seek(0)
        return code, out.read(), err.read()


def file_cards(path, cli, say=print):
    """File or bump the cards request_cards wrote to `path`, with `cli` (from board_cli). Never raises."""
    try:
        requests = [json.loads(line) for line in pathlib.Path(path).read_text().splitlines()]
    except (OSError, ValueError) as e:
        say(f"gate-verdict: could not file a card: cannot read {path} ({e}); the gate's verdict stands")
        return
    if not requests:
        return
    titles = "; ".join(r["title"] for r in requests)
    if not cli:
        say(f"gate-verdict: could not file a card: no installed farcooler-canary; the gate's verdict stands: {titles}")
        return
    try:
        code, out, err = call_board([cli, "task", "list", "--json"])
        if code:
            raise ValueError(f"exit {code}: {err.strip()[:300]}")
        tasks = json.loads(out)["tasks"]
        for r in requests:
            title = r["title"]
            card = next((t for t in tasks if t.get("title") == title and t.get("status") not in ("done", "cancelled")), None)
            if card:
                what, argv = f"bumped {card['key']}", ["note", card["key"], "--kind", "finding", "--body", r["body"]]
            else:
                what, argv = "filed a card", ["create", "--title", title, "--intent", r["body"], "--label", r["label"]]
            code, _, err = call_board([cli, "task", *argv])
            say(f"gate-verdict: {what}: {title}" if code == 0 else
                f"gate-verdict: could not file a card: {title} (exit {code}: {err.strip()[:300]})")
    except Exception as e:  # noqa: BLE001 -- a card never changes what the gate decided
        # Without the list an open card can't be told from a new one, so nothing is filed rather than a twin.
        say(f"gate-verdict: could not file a card: the board did not answer ({e}); the gate's verdict stands: {titles}")
