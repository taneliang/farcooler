#!/usr/bin/env python3
"""Decide whether a gate's failing tests were caused by the change, and pass the ones that clearly were not.

    scripts/gate-flaky.py run -- cargo nextest run --profile gate --no-fail-fast --archive-file A
    scripts/gate-flaky.py vitest --suite relay -- npm test        # in services/relay (or web)
    scripts/gate-flaky.py --self-test

The local lane gate and the landing gate run the Rust suite and the vitest suites of services/web and
services/relay through this wrapper; CI on main does not, so a real flake still shows there. The rule is
scripts/gate_verdict.py's (ov-1807): at most 5 failing tests in the whole gate are each rerun alone, one after another, 3 times on
the candidate; all passing is a flake (passed, and a card filed or bumped, unless the gate was stopped while it ran, ov-2019), all failing is run on the landing base
(GATE_BASE): failing there too passes it with a red-main card; passing there runs it once more on the candidate
(ov-1827), where passing is a flake and failing rejects the landing naming the test as caused by the change. Mixed results, or more than 5 failing tests, fail as they did before (ov-1285 reran
each failed test once). Each test's verdict and its reruns are printed as `VERDICT: ...` lines, and a flake
also as the older

    FLAKY: rust <binary id> <test>: first 1.2s (failed), rerun 1.0s (passed 3 of 3)

which the gate copies into its summary and evidence. When GATE_FLAKY_LOG names a file (the lane gate points it
into its own log directory), each flake is appended there too. The wrapper never writes inside the tree it gates:
a gate that edits a tracked file fails the landing (ov-1295). A run that failed without naming every failure is
never forgiven: a build error, a crash, a leak check, a vitest file that did not load or an unhandled error.

Rust: the wrapper runs the command with GATE_JUNIT set (scripts/quarantine.py makes nextest write its JUnit report
there) and reads which tests failed or timed out. A rerun is the same nextest command with a filter naming that
one test and `--test-threads 1`. On the base, nextest runs that one test from a worktree of the base, built apart.

vitest: the wrapper runs `npm test` with GATE_VITEST_DIR set; each service's scripts/run-tests.mjs writes there,
for each vitest run, its exit code, JSON report and run facts (services/relay/scripts/run-facts-reporter.mjs).
A rerun is `vitest run <its config> <file> -t <its name>`; on the base, the same after `npm ci` in the base's
copy of the service and the pre-hook of the npm script that is that vitest run (web's `pretest:needs` builds
plan_view_bin, which the needs tests exec), with CARGO_TARGET_DIR the base's own target, never the candidate's.

Under scripts/test-leak-check.py (ov-1779) each rerun runs with FC_LEAK_RERUN set, so its runner records the
rerun's own temp folder apart from the killed run's, and each test the gate passed (a flake, or one that fails
on base too) is appended to the file FC_LEAK_FLAKY names as `<binary id>\t<test>\t<first result>\t<verdict>`. The
leak check then excuses what that test left in its own folder when it failed: a killed process never runs its
cleanup, and the test's leftovers there are not the change's. For a flake that is the main run; its reruns passed,
so their own leftovers still fail. A test that fails on base failed every rerun too, so theirs are excused as well;
so is a flake that passed only after the base, whose run there carries FC_LEAK_RERUN=after-base to stay apart.
What such a run left running is ended here, before the process guard and tmux-leak-check.py look for it.
"""
import datetime as dt
import json
import os
import pathlib
import re
import shlex
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET

sys.dont_write_bytecode = True  # importing gate_verdict must not leave a __pycache__ in the tree it gates (ov-1295)
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import gate_verdict as gv  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
LOG = pathlib.Path(os.environ["GATE_FLAKY_LOG"]) if os.environ.get("GATE_FLAKY_LOG") else None  # the gate's log directory; none outside a gate
HEADER = "date\tbinary\ttest\tfirst_secs\trerun_secs\tfirst_result\n"
FIXTURES = ROOT / "scripts" / "fixtures" / "gate-verdicts"
NEXTEST_FAILED, NEXTEST_NO_TESTS = 100, 4
# The leak check's verdict column for a flake whose reruns all failed and that passed once more after the base: what
# those reruns left is excused too (scripts/test-leak-check.py reads this).
AFTER_BASE = "flake after base"
ALIASES = ('mkdir -p target/debug\nfor name in farcooler-local farcooler-preview farcooler-canary; do\n'
           '  ln -sf "$PWD/target/debug/farcooler" "$PWD/target/debug/$name"\ndone\n')


def epoch(stamp):
    """time.time() for a JUnit timestamp; 0 for none, or one that can't be read."""
    try:
        return dt.datetime.fromisoformat(stamp).timestamp()
    except (TypeError, ValueError):
        return 0.0


def failures(report):
    """(binary id, test, seconds, kind, start) for each case that failed or timed out and never passed on a nextest retry."""
    found = []
    for suite in ET.parse(report).getroot().iter("testsuite"):
        for case in suite.findall("testcase"):
            bad = case.find("failure") if case.find("failure") is not None else case.find("error")
            if bad is None:
                continue
            text = " ".join([bad.attrib.get("type", ""), bad.attrib.get("message", "")]).lower()
            kind = "timed out" if "timeout" in text or "timed out" in text else "failed"
            found.append((suite.attrib["name"], case.attrib["name"], float(case.attrib.get("time", 0) or 0), kind,
                          epoch(case.attrib.get("timestamp"))))
    return found


def exact(name):
    """A nextest filter operand matching `name` exactly."""
    return "=" + name


def record(rows, log=LOG, today=None):
    """Append one line per flaky test to the gate's own log, writing its header first when the file is new."""
    today = today or dt.datetime.now(dt.timezone.utc).date().isoformat()
    new = not log.exists() or not log.read_text()
    with open(log, "a") as f:
        if new:
            f.write(HEADER)
        for binary, test, first, rerun, kind in rows:
            f.write(f"{today}\t{binary}\t{test}\t{first:.1f}\t{rerun:.1f}\t{kind}\n")


def repo_root(cwd=None):
    got = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=cwd, capture_output=True, text=True)
    return pathlib.Path(got.stdout.strip()) if got.returncode == 0 else None


def conclude(verdicts, rc, say, log, handoff_where):
    """Print, record and file what the verdicts say; the exit code the run ends with."""
    gv.report(verdicts, say)
    passed = [v for v in verdicts if v.verdict in gv.FORGIVEN]
    handoff = os.environ.get("FC_LEAK_FLAKY")
    if passed and handoff:
        with open(handoff, "a") as f:
            f.writelines(f"{handoff_where(v)}\t{v.failure.name}\t{v.failure.kind}\t"
                         f"{AFTER_BASE if v.again else v.verdict}\n" for v in passed)
    gv.end_left_running([folder for v in passed for folder in gv.own_folders(v)], say)
    flaky = [v for v in verdicts if v.verdict == gv.FLAKE]
    if flaky and log:
        record([(v.failure.extra.get("binary", f"{v.failure.suite}:{v.failure.where}"), v.failure.name, v.failure.first,
                 sum(v.passing()) / len(v.passing()), v.failure.kind) for v in flaky], log)
        say(f"gate-flaky: {len(flaky)} flaky test(s) appended to {log}")
    gv.request_cards(verdicts, os.environ.get("GITHUB_SHA", ""), os.environ.get("GATE_STEP_LOG", ""), say)
    return 0 if gv.forgiven(verdicts) else rc


# ------------------------------------------------------------------ Rust


def run(command, say=print, log=None, repo=None):
    repo_ = os.environ.get("GATE_DISK_REPO")
    if repo_ and "--archive-file" in command:
        import gate_disk
        command = gate_disk.extract_archive(repo_, command, say)
    return run_extracted(command, say, log, repo)


def rust_on_base(f, tree, repo, say):
    """("failed" | "passed" | "absent" | "unknown", phrase): the one test, run from a build of the landing base."""
    path = tree.path()
    if not path:
        return "unknown", f"base: could not run there ({tree.error}), so it is not shown to fail without the change"
    filt = f"binary_id({exact(f.where)}) & test({exact(f.name)})"
    script = (ALIASES + "exec cargo nextest run --profile gate --no-fail-fast --workspace --test-threads 1 -E "
              + shlex.quote(filt) + "\n")
    with gv.base_tmp() as tmp:
        env = gv.base_env(tmp, path, repo)
        say(f"gate-flaky: running {f.label()} on the landing base {tree.sha()} (builds the base's tests once)")
        # bash reads ~/.bashrc when its stdin is a socket, which could put another farcooler-local first on the PATH.
        code = subprocess.call(["bash", "--noprofile", "--norc", "-c", script], cwd=path, env=env, stdin=subprocess.DEVNULL)
    state = {0: "passed", NEXTEST_FAILED: "failed", NEXTEST_NO_TESTS: "absent"}.get(code, "unknown")
    phrase = {"passed": "passed", "failed": "failed", "absent": "is not there (a new test)"}.get(
        state, f"could not run it (exit {code}), so it is not shown to fail without the change")
    return state, f"base {tree.sha()} {phrase}"


def run_extracted(command, say=print, log=None, repo=None):
    log = log or LOG
    with tempfile.TemporaryDirectory(prefix="gate-flaky-") as tmp:
        report = pathlib.Path(tmp, "junit.xml")
        with gv.Stops() as stops:
            rc = subprocess.call(command, env={**os.environ, "GATE_JUNIT": str(report)})
        if rc == 0:
            return 0
        if not report.exists():
            return rc
        try:
            bad = failures(report)
        except ET.ParseError:
            return rc
    cargo = next((i for i in range(len(command) - 2) if command[i:i + 3] == ["cargo", "nextest", "run"]), None)
    if not bad or cargo is None:
        return rc
    # The rerun names its one test, and a second -E would widen it (nextest ORs them), so drop the narrowing the
    # landing gate adds and any partition: the failed test already passed through both.
    tail, skip = [], 0
    for arg in command[cargo:]:
        if skip:
            skip -= 1
        elif arg in ("-E", "--filterset", "--partition"):
            skip = 1
        else:
            tail.append(arg)
    found = [gv.Failure("rust", binary, test, first, kind, {"binary": binary}, stops.during(start, start + first, first))
             for binary, test, first, kind, start in bad]

    def rerun(f, mark="1"):
        started = time.monotonic()
        code = subprocess.call(tail + ["-E", f"binary_id({exact(f.where)}) & test({exact(f.name)})", "--test-threads", "1"],
                               env={**os.environ, "FC_LEAK_RERUN": mark})
        return code == 0, time.monotonic() - started

    repo = repo or repo_root()
    tree = gv.BaseTree(repo, os.environ.get("GATE_BASE", ""), say)
    try:
        verdicts = gv.decide(found, rerun, lambda f: rust_on_base(f, tree, repo, say), say,
                             after_base=lambda f: rerun(f, "after-base"))
    finally:
        tree.close()
    return conclude(verdicts, rc, say, log, lambda v: v.failure.where)


# ------------------------------------------------------------------ vitest

TIMED_OUT = re.compile(r"(Test|Hook) timed out in \d+ms")


def name_pattern(full_name):
    """A `-t` pattern matching exactly the test whose full name is `full_name`: vitest matches it against the
    test's full name, which may carry the file's own name in front, so it is anchored at the end only."""
    return re.sub(r"[.*+?^${}()|\[\]\\]", lambda m: "\\" + m.group(0), full_name) + "$"


def untrusted(rec):
    """Why a failed vitest run's record does not name all that made it fail, or "" when it does."""
    report, facts = rec.get("report"), rec.get("facts")
    if not report:
        return "vitest wrote no JSON report"
    if not facts:
        return "vitest did not say which files it was asked to run"
    if facts.get("unhandled"):
        return f"{len(facts['unhandled'])} unhandled error(s): {str(facts['unhandled'][0]).splitlines()[0][:160]}"
    if facts.get("reason") == "interrupted":
        return "the run was interrupted"
    finished = set(facts.get("finished") or [])
    reported = {f.get("name") for f in report.get("testResults") or []}
    missing = [s for s in facts.get("specs") or [] if s not in finished or s not in reported]
    if missing:
        return f"{len(missing)} file(s) did not finish, first {missing[0]}"
    for file in report.get("testResults") or []:
        if file.get("status") == "failed" and file.get("message"):
            return f"{file.get('name')} failed outside its tests: {file['message'].splitlines()[0][:160]}"
    if not any(t.get("status") == "failed" for f in report.get("testResults") or [] for t in f.get("assertionResults") or []):
        return "it failed with no failed test in its report"
    return ""


def vitest_failures(records, rc, suite, stops):
    """(failures, why): the failed tests the recorded runs name, or why the run may not be forgiven."""
    if not records:
        return [], "no vitest run recorded its outcome (it failed before vitest, or outside it)"
    failed = [r for r in records if r.get("code") != 0]
    if not failed:
        return [], f"the command failed (exit {rc}) though every vitest run in it passed"
    found = []
    for rec in failed:
        why = untrusted(rec)
        if why:
            return [], why
        cwd = pathlib.Path(rec["cwd"])
        for file in rec["report"].get("testResults") or []:
            for t in file.get("assertionResults") or []:
                if t.get("status") != "failed":
                    continue
                title = " > ".join([*(t.get("ancestorTitles") or []), t.get("title", "")])
                full = t.get("fullName") or " ".join([*(t.get("ancestorTitles") or []), t.get("title", "")])
                where = os.path.relpath(file["name"], cwd) if os.path.isabs(file["name"]) else file["name"]
                kind = "timed out" if any(TIMED_OUT.search(m or "") for m in t.get("failureMessages") or []) else "failed"
                secs = (t.get("duration") or 0) / 1000
                # The report times each file, not when in it a test began.
                stopped = stops.during((file.get("startTime") or 0) / 1000, (file.get("endTime") or 0) / 1000, secs)
                found.append(gv.Failure(suite, where, title, secs, kind,
                                        {"cwd": str(cwd), "args": rec.get("args") or [], "full": full}, stopped))
    return found, ""


def pre_hook(where, args):
    """The npm pre-hook of the script in `where`'s package.json that is `vitest run <args>`, or None: web's
    `pretest:needs` builds plan_view_bin, which its needs tests exec, so a run on the base runs it first."""
    try:
        scripts = json.loads(pathlib.Path(where, "package.json").read_text()).get("scripts") or {}
    except (OSError, ValueError, AttributeError):
        return None
    want = " ".join(["vitest", "run", *args])
    name = next((k for k, v in scripts.items() if not k.startswith("pre") and " ".join(str(v).split()) == want), None)
    return f"pre{name}" if name and f"pre{name}" in scripts else None


def vitest_once(cwd, f, env):
    """(outcome, report) of `vitest run` for the one test in `cwd`: "passed", "failed", "absent" or "unknown"."""
    with tempfile.TemporaryDirectory(prefix="gate-vitest-rerun-") as tmp:
        out = pathlib.Path(tmp, "report.json")
        argv = [str(pathlib.Path(cwd, "node_modules", ".bin", "vitest")), "run", *f.extra["args"], f.where,
                "-t", name_pattern(f.extra["full"]), "--reporter=default", "--reporter=json", f"--outputFile.json={out}"]
        try:
            code = subprocess.call(argv, cwd=cwd, env=env)
        except OSError:
            return "unknown"
        try:
            report = json.loads(out.read_text())
        except (OSError, ValueError):
            return "unknown" if code else "absent"
    files = report.get("testResults") or []
    if any(x.get("status") == "failed" and x.get("message") for x in files):
        return "unknown"
    mine = [t for x in files for t in x.get("assertionResults") or []
            if (t.get("fullName") or "") == f.extra["full"] and t.get("status") in ("passed", "failed")]
    if not mine:
        return "absent" if code in (0, 1) else "unknown"
    if any(t["status"] == "failed" for t in mine):
        return "failed"
    return "passed" if code == 0 else "unknown"


def run_vitest(command, suite, say=print, log=None, repo=None):
    log = log or LOG
    with tempfile.TemporaryDirectory(prefix="gate-vitest-") as tmp:
        with gv.Stops() as stops:
            rc = subprocess.call(command, env={**os.environ, "GATE_VITEST_DIR": tmp})
        if rc == 0:
            return 0
        records = []
        for p in sorted(pathlib.Path(tmp).glob("*.json")):
            try:
                records.append(json.loads(p.read_text()))
            except (OSError, ValueError):
                return rc
    found, why = vitest_failures(records, rc, suite, stops)
    if why:
        say(f"gate-flaky: {suite}: not deciding the failing tests' verdicts, because {why}; the run fails as it is")
        return rc
    env = {k: v for k, v in os.environ.items() if k != "GATE_VITEST_DIR"}

    def rerun(f):
        started = time.monotonic()
        ok = vitest_once(f.extra["cwd"], f, {**env, "FC_LEAK_RERUN": "1"}) == "passed"
        return ok, time.monotonic() - started

    repo = repo or repo_root(os.getcwd())
    tree = gv.BaseTree(repo, os.environ.get("GATE_BASE", ""), say)
    installed, hooked = {}, {}

    def on_base(f):
        path = tree.path()
        if not path:
            return "unknown", f"base: could not run there ({tree.error}), so it is not shown to fail without the change"
        where = path / os.path.relpath(f.extra["cwd"], repo)
        if where not in installed:
            say(f"gate-flaky: installing {suite}'s dependencies in the landing base {tree.sha()}")
            installed[where] = subprocess.call(["npm", "ci", "--no-audit", "--no-fund"], cwd=where) == 0
        if not installed[where]:
            return "unknown", f"base {tree.sha()}: npm ci failed there, so it is not shown to fail without the change"
        with gv.base_tmp() as tmp:
            env = gv.base_env(tmp, path, repo)
            hook = pre_hook(where, f.extra["args"])
            if hook and (where, hook) not in hooked:
                say(f"gate-flaky: running `npm run {hook}` in the landing base {tree.sha()}")
                hooked[(where, hook)] = subprocess.call(["npm", "run", hook], cwd=where, env=env) == 0
            if hook and not hooked[(where, hook)]:
                return "unknown", f"base {tree.sha()}: `npm run {hook}` failed there, so it is not shown to fail without the change"
            state = vitest_once(where, f, env)
        phrase = {"passed": "passed", "failed": "failed", "absent": "is not there (a new test)"}.get(
            state, "could not run it, so it is not shown to fail without the change")
        return state, f"base {tree.sha()} {phrase}"

    try:
        verdicts = gv.decide(found, rerun, on_base, say)
    finally:
        tree.close()
    return conclude(verdicts, rc, say, log, lambda v: f"{suite}:{v.failure.where}")


# ------------------------------------------------------------------ self-test

# A stand-in for `cargo nextest run`. The main run writes the JUnit report in FIXTURE; a rerun names one
# test alone (`--test-threads 1`), and the letters in OUTCOMES[test] say how its runs on the candidate go in turn, the
# 3 reruns then the one after the base (p passes, f fails); a run from the
# base's worktree (its cwd under gate-base-) passes or fails by BASE[test], or exits 4 (no such test) for "absent".
FAKE_CARGO = r"""#!/usr/bin/env python3
import datetime, json, os, pathlib, re, shutil, signal, subprocess, sys, time
log = pathlib.Path(os.environ["FAKE_LOG"])
with open(log, "a") as f:
    f.write(json.dumps({"argv": sys.argv[1:], "cwd": os.getcwd(), "rerun": os.environ.get("FC_LEAK_RERUN"),
                        "tmp": os.environ.get("TMPDIR", ""), "path": os.environ["PATH"].split(os.pathsep)}) + "\n")
if "--test-threads" not in sys.argv:
    if os.environ.get("STOP_FOR"):  # the engine's pause, which stops the wrapper and the suite's test alike
        began = time.time()
        subprocess.Popen(["sh", "-c", "sleep $STOP_FOR; kill -CONT $PPID_"], env={**os.environ, "PPID_": str(os.getppid())},
                         start_new_session=True)
        os.kill(os.getppid(), signal.SIGSTOP)
        time.sleep(float(os.environ["STOP_FOR"]) + 0.5)
        text = pathlib.Path(os.environ["FIXTURE"]).read_text()
        at = lambda t: datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat(timespec="milliseconds")  # noqa: E731
        started = at(began - 60 if os.environ.get("BEFORE_STOP") else began)
        secs = 5 if os.environ.get("BEFORE_STOP") else round(time.time() - began, 3)
        text = re.sub(r'timestamp="[^"]*" time="1\.7"', f'timestamp="{started}" time="{secs}"', text)
        pathlib.Path(os.environ["GATE_JUNIT"]).write_text(text)
        sys.exit(100)
    shutil.copy(os.environ["FIXTURE"], os.environ["GATE_JUNIT"])
    sys.exit(100)
expr = sys.argv[sys.argv.index("-E") + 1]
test = re.search(r"test\(=(.+?)\)$", expr).group(1)
if "gate-base-" in os.getcwd():
    assert os.environ.get("CARGO_TARGET_DIR", "").startswith(os.getcwd()), "the base builds apart from the candidate"
    assert "FC_LEAK_RERUN" not in os.environ and "GATE_JUNIT" not in os.environ
    b = json.loads(os.environ["BASE"]).get(test, "pass")
    sys.exit({"pass": 0, "fail": 100, "absent": 4}[b])
assert sys.argv[sys.argv.index("--test-threads") + 1] == "1"
state = pathlib.Path(os.environ["FAKE_STATE"] + "." + re.sub(r"\W", "_", test))
n = int(state.read_text()) if state.exists() else 0
state.write_text(str(n + 1))
sys.exit(0 if json.loads(os.environ["OUTCOMES"])[test][n] == "p" else 100)
"""

# A stand-in for the board's CLI: `task list --json` prints CARDS, every call is logged. BOARD_DOWN fails each.
FAKE_CLI = r"""#!/usr/bin/env python3
import json, os, sys
with open(os.environ["CARD_LOG"], "a") as f:
    f.write(json.dumps(sys.argv[1:]) + "\n")
if os.environ.get("BOARD_DOWN"):
    print("name one with --repo", file=sys.stderr)
    sys.exit(2)
if sys.argv[1:3] == ["task", "list"]:
    print(json.dumps({"tasks": json.loads(os.environ.get("CARDS", "[]"))}))
"""

# A stand-in for `node_modules/.bin/vitest`: a rerun (`-t`) or a run on the base writes a JSON report for the test
# it names, passing or failing by OUTCOMES / BASE exactly as FAKE_CARGO does.
FAKE_VITEST = r"""#!/usr/bin/env python3
import json, os, pathlib, re, sys
args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as f:
    f.write(json.dumps({"argv": args, "cwd": os.getcwd(), "tmp": os.environ.get("TMPDIR", "")}) + "\n")
full = os.environ["FULL_NAME"]
assert args[args.index("-t") + 1] == re.sub(r"[.*+?^${}()|\[\]\\]", lambda m: "\\" + m.group(0), full) + "$"
out = next(a.split("=", 1)[1] for a in args if a.startswith("--outputFile.json="))
if "gate-base-" in os.getcwd():
    assert "gate-base-" in os.environ.get("CARGO_TARGET_DIR", ""), "the base's tests use the base's own build"
    b = json.loads(os.environ["BASE"]).get(full, "pass")
    ok = b == "pass"
else:
    state = pathlib.Path(os.environ["FAKE_STATE"])
    n = int(state.read_text()) if state.exists() else 0
    state.write_text(str(n + 1))
    ok = os.environ["OUTCOMES"][n] == "p"
pathlib.Path(out).write_text(json.dumps({"testResults": [{"name": os.path.abspath(args[args.index("run") + 1]),
    "status": "passed" if ok else "failed", "message": "", "assertionResults": [
    {"fullName": full, "status": "passed" if ok else "failed", "title": "t", "ancestorTitles": []}]}]}))
sys.exit(0 if ok else 1)
"""

# A stand-in for `npm`: `npm test` copies the recorded run (RECORD, its cwd filled in) into GATE_VITEST_DIR and
# exits 1, as services/*/scripts/run-tests.mjs does when a test failed; `npm ci` in the base succeeds.
FAKE_NPM = r"""#!/usr/bin/env python3
import json, os, pathlib, sys
if sys.argv[1:2] == ["ci"]:
    pathlib.Path("node_modules/.bin").mkdir(parents=True, exist_ok=True)
    target = pathlib.Path("node_modules/.bin/vitest")
    if not target.exists():
        target.symlink_to(os.environ["FAKE_VITEST"])
    sys.exit(0)
if sys.argv[1:2] == ["run"]:
    with open(os.environ["FAKE_LOG"], "a") as f:
        f.write(json.dumps({"npm": sys.argv[1:], "cwd": os.getcwd(), "target": os.environ.get("CARGO_TARGET_DIR", "")}) + "\n")
    sys.exit(0)
rec = json.loads(pathlib.Path(os.environ["RECORD"]).read_text())
if os.environ.get("RECORD_ARGS"):
    rec["args"] = json.loads(os.environ["RECORD_ARGS"])
rec["cwd"] = os.getcwd()
for f in rec["report"]["testResults"]:
    f["name"] = os.path.join(os.getcwd(), f["name"])
rec["facts"]["specs"] = rec["facts"]["finished"] = [f["name"] for f in rec["report"]["testResults"]]
pathlib.Path(os.environ["GATE_VITEST_DIR"], "0.json").write_text(json.dumps(rec))
sys.exit(rec["code"])
"""


def _fixture_repo(tmp):
    """A git repository whose first commit is the landing base and second the candidate; (repo, base sha)."""
    repo = tmp / "repo"
    git = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True, text=True).stdout.strip()  # noqa: E731
    repo.mkdir()
    git("init", "-q")
    git("config", "user.email", "gate@example.invalid")
    git("config", "user.name", "gate self-test")
    (repo / "services" / "relay").mkdir(parents=True)
    (repo / "services" / "relay" / "package.json").write_text(json.dumps({"scripts": {
        "test:needs": "vitest run --config vitest.needs.config.ts",
        "pretest:needs": "cargo build -p farcooler-client --example plan_view_bin"}}) + "\n")
    git("add", ".")
    git("commit", "-qm", "base")
    base = git("rev-parse", "HEAD")
    (repo / "change.txt").write_text("the change\n")
    git("add", ".")
    git("commit", "-qm", "candidate")
    return repo, base


# What scratch::short (crates/core/src/scratch.rs) asks of TMPDIR, by macOS's shorter limit: 103 bytes of socket
# path, less 32 below the test's folder and 16 for the folder itself.
SHORT_TMPDIR = 55


def _base_tmp(calls):
    """(short enough for a test's socket, removed since) for the TMPDIR of each recorded run on the base."""
    tmps = [c["tmp"].rstrip("/") for c in calls if "argv" in c and "gate-base-" in c["cwd"]]
    return [(0 < len(os.path.realpath(t)) <= SHORT_TMPDIR, not os.path.exists(t)) for t in tmps]


def _lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def self_test():
    problems = []

    def expect(what, got, want):
        if got != want:
            problems.append(f"{what}: got {got!r}, want {want!r}")

    yielding = "yielding::tests::a_builder_counts_the_time_a_gate_held_it_and_not_its_hand_pause"
    real = "workflow::tests::a_landing_names_its_base"
    saved = dict(os.environ)
    with tempfile.TemporaryDirectory(prefix="gate-flaky-test-") as tmp:
        tmp = pathlib.Path(tmp)
        repo, base = _fixture_repo(tmp)
        for name, text in (("cargo", FAKE_CARGO), ("cli", FAKE_CLI), ("vitest", FAKE_VITEST), ("npm", FAKE_NPM)):
            (tmp / name).write_text(text)
            (tmp / name).chmod(0o755)
        try:
            os.environ["PATH"] = f"{tmp}{os.pathsep}{saved['PATH']}"
            os.environ.update({"GATE_BASE": base, "GITHUB_SHA": "c0ffee", "GATE_STEP_LOG": "/logs/rust-1.log",
                               # As long as the engine's own: a TMPDIR below it has no room for a socket.
                               "FARCOOLER_BUILD_DIR": str(tmp / "farcooler-builds" / ("farcooler-build-" + "0" * 16))})
            for k in ("FC_LEAK_FLAKY", "GATE_DISK_REPO", "GATE_FLAKY_LOG", "FC_TEST_TMP_ROOT", "GATE_FAILING_TALLY",
                      "FC_LEAK_BASE", "FC_LEAK_OWNERS"):
                os.environ.pop(k, None)
            # The rust job puts the candidate's own build first on the suite's PATH, under the names the daemon runs.
            candidate_bin = [str(repo / "target" / "debug"), str(tmp / "its-target" / "debug")]
            os.environ["CARGO_TARGET_DIR"] = str(tmp / "its-target")
            os.environ["PATH"] = os.pathsep.join([*candidate_bin, os.environ["PATH"]])

            def file_wanted(case, out):
                """What the gate does after the step: file the cards the wrapper wrote down, which filed none itself."""
                want = tmp / f"{case}.want"
                expect(f"{case}: the wrapper itself calls no board", _lines(pathlib.Path(os.environ["CARD_LOG"])), [])
                if want.exists():
                    gv.file_cards(want, str(tmp / "cli"), out.append)

            def rust(case, fixture, outcomes, base_says=None, cards=()):
                state, log, cards_log, flaky, out = (tmp / f"{case}.state", tmp / f"{case}.log", tmp / f"{case}.cards",
                                                     tmp / f"{case}.tsv", [])
                handoff = tmp / f"{case}.handoff"
                os.environ.update({"FAKE_STATE": str(state), "FAKE_LOG": str(log), "CARD_LOG": str(cards_log),
                                   "FIXTURE": str(FIXTURES / fixture), "OUTCOMES": json.dumps(outcomes),
                                   "BASE": json.dumps(base_says or {}), "CARDS": json.dumps(list(cards)),
                                   "FC_LEAK_FLAKY": str(handoff), "GATE_CARD_FILE": str(tmp / f"{case}.want")})
                rc = run(["cargo", "nextest", "run", "--profile", "gate", "--no-fail-fast", "-E", "package(=x)"],
                         out.append, flaky, repo)
                file_wanted(case, out)
                return rc, "\n".join(out), _lines(log), _lines(cards_log), flaky, handoff

            # The recorded flaky failure: Dec 10's gate, yielding's test failed in the main run and passed alone.
            rc, text, calls, cards, flaky, handoff = rust("flake", "rust-flaky.xml", {yielding: "ppp"})
            expect("a flake passes the gate", rc, 0)
            expect("a flake is rerun 3 times, alone, and never on the base",
                   [(c["rerun"], "gate-base-" in c["cwd"]) for c in calls[1:]], [("1", False)] * 3)
            expect("a rerun drops the gate's own narrowing", any("package(=x)" in c["argv"] for c in calls[1:]), False)
            expect("the flake's verdict and its reruns are printed",
                   bool(re.search(rf"VERDICT: flake: rust farcooler-daemon {yielding}: first 1\.7s \(failed\); "
                                  r"reruns passed \d\.\ds, passed \d\.\ds, passed \d\.\ds", text)), True)
            expect("the FLAKY line is still printed", f"FLAKY: rust farcooler-daemon {yielding}: first 1.7s (failed)" in text, True)
            expect("the flake is in the gate's flaky log", flaky.exists() and f"farcooler-daemon\t{yielding}\t1.7\t" in flaky.read_text(), True)
            expect("the leak check is told to excuse the flake", handoff.exists() and handoff.read_text(), f"farcooler-daemon\t{yielding}\tfailed\tflake\n")
            made = [c for c in cards if c[:2] == ["task", "create"]]
            expect("a flake files one card", len(made), 1)
            if made:
                body = made[0][made[0].index("--intent") + 1]
                expect("the card names the test, the candidate and the log",
                       (made[0][made[0].index("--title") + 1], "c0ffee" in body, "/logs/rust-1.log" in body),
                       (f"Flaky test: rust farcooler-daemon {yielding}", True, True))

            # The same flake again, with its card open: the card is bumped, not twinned.
            open_card = {"key": "ov-9001", "title": f"Flaky test: rust farcooler-daemon {yielding}", "status": "todo"}
            rc, text, calls, cards, *_ = rust("bump", "rust-flaky.xml", {yielding: "ppp"}, cards=[open_card])
            expect("an open card is bumped", [c[:3] for c in cards if c[0] == "task" and c[1] != "list"], [["task", "note", "ov-9001"]])

            # The gate was stopped for another ticket's landing while the test ran (ov-2019): it passes, says so, and
            # files no card. In a process of its own, since what is stopped is the wrapper. A test that had failed
            # before the stop is a flake like any other.
            for case, before in (("stopped", ""), ("before-stop", "1")):
                want = tmp / f"{case}.want"
                got = subprocess.run(
                    [sys.executable, "-c", "import importlib.util as u, sys; s = u.spec_from_file_location('g', sys.argv[1]); "
                     "g = u.module_from_spec(s); s.loader.exec_module(g); g.gv.Stops.TICK, g.gv.Stops.LONG = 0.1, 1.0; "
                     "sys.exit(g.main(sys.argv[2:]))", __file__, "run", "--", "cargo", "nextest", "run"],
                    cwd=repo, capture_output=True, text=True, timeout=60,
                    env={**os.environ, "STOP_FOR": "2", "BEFORE_STOP": before, "FIXTURE": str(FIXTURES / "rust-flaky.xml"),
                         "OUTCOMES": json.dumps({yielding: "ppp"}), "FAKE_STATE": str(tmp / f"{case}.state"),
                         "GATE_CARD_FILE": str(want), "FC_LEAK_FLAKY": str(tmp / f"{case}.handoff")})
                expect(f"{case}: the flake passes the gate", (got.returncode, "VERDICT: flake:" in got.stdout), (0, True))
                expect(f"{case}: its verdict says it was stopped", bool(re.search(r"\(failed, stopped for 2s of it\)", got.stdout)), not before)
                expect(f"{case}: it asks for a card", want.exists() and bool(want.read_text()), bool(before))

            # A board that can't be read: no card, since an open one could be there already, and it is said.
            os.environ["BOARD_DOWN"] = "1"
            rc, text, calls, cards, *_ = rust("down", "rust-flaky.xml", {yielding: "ppp"})
            del os.environ["BOARD_DOWN"]
            expect("a board that can't be read gets no card, and the gate still passes",
                   (rc, [c[1] for c in cards], "could not file a card: the board did not answer (exit 2: name one with --repo)" in text),
                   (0, ["list"], True))

            # The board's CLI is the installed one, never a build in the gated tree or its target, nor a link to one.
            for folder in ("repo/target/debug", "target/debug", "links", "home/.local/bin"):
                (tmp / folder).mkdir(parents=True)
                cli = tmp / folder / "farcooler-canary"
                if folder == "links":
                    cli.symlink_to(tmp / "target/debug/farcooler-canary")
                else:
                    cli.write_text(FAKE_CLI)
                    cli.chmod(0o755)
            kept = {k: os.environ[k] for k in ("PATH", "HOME")}
            os.environ.update({"HOME": str(tmp / "home"), "PATH": os.pathsep.join(
                ["", "bin", *(str(tmp / d) for d in ("repo/target/debug", "target/debug", "links"))])})
            avoid = [repo, tmp / "target"]
            expect("the board's CLI is the installed one", gv.board_cli(avoid), str(tmp / "home/.local/bin/farcooler-canary"))
            (tmp / "home/.local/bin/farcooler-canary").unlink()
            expect("no installed CLI is none at all", gv.board_cli(avoid), None)
            os.environ.update(kept)

            # The recorded real failure: fails on the candidate every time and passes on the base.
            rc, text, calls, cards, flaky, handoff = rust("real", "rust-real.xml", {real: "ffff"}, {real: "pass"})
            expect("a failure the change caused fails the gate", rc, 100)
            expect("it ran 3 reruns, once on the base, then once more on the candidate",
                   [(c["rerun"], "gate-base-" in c["cwd"]) for c in calls[1:]],
                   [("1", False)] * 3 + [(None, True), ("after-base", False)])
            expect("the base run's TMPDIR leaves room for a test's socket, and is removed", _base_tmp(calls), [(True, True)])
            expect("the base runs its own build's CLI, never the candidate's",
                   [(c["path"][0] == os.path.join(c["cwd"], "target", "debug"), [p for p in candidate_bin if p in c["path"]])
                    for c in calls if "gate-base-" in c["cwd"]], [(True, [])])
            expect("the real failure's verdict names the test and the base",
                   bool(re.search(rf"VERDICT: caused by change: rust farcooler-daemon {real}: first 0\.4s \(failed\); "
                                  rf"reruns failed .*; base {base[:12]} passed; rerun after the base failed", text)), True)
            expect("no card for a failure the change caused", [c for c in cards if c[1] != "list"], [])
            expect("nothing excused for the leak check", handoff.exists(), False)
            expect("the base's worktree is removed", subprocess.run(["git", "-C", str(repo), "worktree", "list"],
                                                                    capture_output=True, text=True).stdout.count("\n"), 1)

            # Fails its reruns under load, the base passes, and so does the candidate run again after it: a flake.
            rc, text, calls, cards, flaky, handoff = rust("load", "rust-real.xml", {real: "fffp"}, {real: "pass"})
            expect("a test that passes after the base passes the gate", rc, 0)
            expect("with one run after the base and no more", [("gate-base-" in c["cwd"]) for c in calls[1:]],
                   [False, False, False, True, False])
            expect("it is a flake, not caused by the change",
                   (bool(re.search(rf"VERDICT: flake: rust farcooler-daemon {real}: .*; base {base[:12]} passed; "
                                   r"rerun after the base passed \d\.\ds", text)), "caused by change" in text), (True, False))
            expect("its FLAKY line counts the one pass", bool(re.search(r"FLAKY: .*\(passed 1 of 4\)", text)), True)
            expect("it is in the flaky log", flaky.exists() and f"farcooler-daemon\t{real}\t" in flaky.read_text(), True)
            expect("the leak check is told its reruns failed", handoff.read_text(),
                   f"farcooler-daemon\t{real}\tfailed\tflake after base\n")
            made = [c for c in cards if c[:2] == ["task", "create"]]
            expect("it files a flaky card saying so", [(c[c.index("--title") + 1], "more run on the candidate" in
                                                        c[c.index("--intent") + 1]) for c in made],
                   [(f"Flaky test: rust farcooler-daemon {real}", True)])

            # Fails on the base too: main is red on it, the gate passes it and files a red-main card.
            rc, text, calls, cards, _, handoff = rust("red", "rust-real.xml", {real: "fff"}, {real: "fail"})
            expect("the leak check is told it fails on the base", handoff.read_text(), f"farcooler-daemon\t{real}\tfailed\tfails on base\n")
            expect("a test that fails on the base too passes the gate", rc, 0)
            expect("and gets no run after the base", "gate-base-" in calls[-1]["cwd"], True)
            expect("fails-on-base verdict", f"VERDICT: fails on base: rust farcooler-daemon {real}" in text, True)
            made = [c for c in cards if c[:2] == ["task", "create"]]
            expect("a red-main card", [c[c.index("--title") + 1] for c in made],
                   [f"Red main: rust farcooler-daemon {real} fails on the landing base"])

            # A new test that fails: not on the base, so caused by the change.
            rc, text, calls, *_ = rust("new", "rust-real.xml", {real: "fff"}, {real: "absent"})
            expect("a new test gets no run after the base", "gate-base-" in calls[-1]["cwd"], True)
            expect("a failing new test fails the gate", (rc, f"VERDICT: caused by change: rust farcooler-daemon {real}" in text), (100, True))

            # Mixed: rejected, and the base is never built.
            rc, text, calls, *_ = rust("mixed", "rust-flaky.xml", {yielding: "pfp"})
            expect("mixed reruns fail the gate", (rc, "VERDICT: mixed:" in text), (100, True))
            expect("mixed never reaches the base", any("gate-base-" in c["cwd"] for c in calls), False)

            # Six failing tests: none rerun.
            rc, text, calls, *_ = rust("six", "rust-six.xml", {})
            expect("six failing tests fail the gate without a rerun", (rc, len(calls), text.count("VERDICT: not rerun:")), (100, 1, 6))

            # The limit is the whole gate's: the suites' failing tests add up in the gate's tally.
            os.environ["GATE_FAILING_TALLY"] = str(tmp / "tally")
            (tmp / "tally").write_text("relay\tx\ty\n" * 4)
            rc, text, calls, *_ = rust("fifth", "rust-flaky.xml", {yielding: "ppp"})
            expect("the gate's fifth failing test is judged", (rc, "VERDICT: flake:" in text), (0, True))
            rc, text, calls, *_ = rust("sixth", "rust-flaky.xml", {yielding: "ppp"})
            del os.environ["GATE_FAILING_TALLY"]
            expect("the gate's sixth failing test is not rerun, and fails it", (rc, len(calls), "VERDICT: not rerun:" in text,
                   "over the gate's limit of 5 failing tests (1 here, 4 in relay, 1 in rust)" in text), (100, 1, True, True))

            # A failure with no report keeps its exit code.
            expect("a failure with no report keeps its exit code",
                   run(["python3", "-c", "import sys; sys.exit(3)"], lambda _l: None, tmp / "x.tsv", repo), 3)

            # vitest, through services/relay: the recorded relay flake and a recorded real failure.
            relay = repo / "services" / "relay"
            (relay / "node_modules" / ".bin").mkdir(parents=True)
            (relay / "node_modules" / ".bin" / "vitest").symlink_to(tmp / "vitest")
            os.environ["FAKE_VITEST"] = str(tmp / "vitest")
            cwd = os.getcwd()

            def vitest(case, fixture, outcomes, base_says=None, args=None):
                rec = json.loads((FIXTURES / fixture).read_text())
                t = rec["report"]["testResults"][0]["assertionResults"][0]
                full = t["fullName"]
                log, cards_log, out = tmp / f"v{case}.log", tmp / f"v{case}.cards", []
                os.environ.update({"RECORD": str(FIXTURES / fixture), "FULL_NAME": full, "FAKE_LOG": str(log),
                                   "FAKE_STATE": str(tmp / f"v{case}.state"), "OUTCOMES": outcomes,
                                   "BASE": json.dumps(base_says or {}), "CARD_LOG": str(cards_log), "CARDS": "[]",
                                   "FC_LEAK_FLAKY": str(tmp / f"v{case}.handoff"),
                                   "GATE_CARD_FILE": str(tmp / f"v{case}.want"),
                                   "RECORD_ARGS": json.dumps(args) if args is not None else ""})
                os.chdir(relay)
                try:
                    rc = run_vitest(["npm", "test"], "relay", out.append, tmp / f"v{case}.tsv", repo)
                finally:
                    os.chdir(cwd)
                file_wanted(f"v{case}", out)
                return rc, "\n".join(out), _lines(log), _lines(cards_log), full

            rc, text, calls, cards, full = vitest("flake", "relay-flaky.json", "ppp")
            expect("a relay flake passes the gate", rc, 0)
            expect("it was rerun 3 times by file and name",
                   [(c["argv"][c["argv"].index("run") + 1:c["argv"].index("run") + 2], "gate-base-" in c["cwd"]) for c in calls],
                   [(["test/directory.test.ts"], False)] * 3)
            expect("the relay flake's verdict", "VERDICT: flake: relay test/directory.test.ts > " in text, True)
            expect("a relay flake files a card", sum(1 for c in cards if c[:2] == ["task", "create"]), 1)

            rc, text, calls, cards, full = vitest("real", "relay-real.json", "ffff", {})
            expect("a relay failure the change caused fails the gate", rc, 1)
            expect("3 reruns, the base, then the candidate again", [("gate-base-" in c["cwd"]) for c in calls],
                   [False, False, False, True, False])
            expect("the vitest base run's TMPDIR leaves room for a socket too, and is removed", _base_tmp(calls), [(True, True)])
            expect("its verdict", bool(re.search(rf"VERDICT: caused by change: relay test/sessions.test.ts > .*base {base[:12]} passed", text)), True)

            rc, text, *_ = vitest("load", "relay-real.json", "fffp", {})
            expect("a relay test that passes after the base is a flake", (rc, "VERDICT: flake: relay" in text), (0, True))

            rc, text, calls, cards, _ = vitest("red", "relay-real.json", "fff", {full: "fail"})
            expect("a relay test that fails on the base too passes", (rc, "VERDICT: fails on base: relay" in text), (0, True))

            # A needs-config test (web's vitest.needs.config.ts) on the base: the base first runs that script's
            # pre-hook (it builds plan_view_bin), into the base's own target dir, and the test runs against it.
            rc, text, calls, *_ = vitest("needs", "relay-real.json", "ffff", {}, ["--config", "vitest.needs.config.ts"])
            hooks = [c for c in calls if "npm" in c]
            expect("the base builds what the needs tests exec, once, into its own target",
                   [(c["npm"], "gate-base-" in c["cwd"], "gate-base-" in c["target"]) for c in hooks],
                   [(["run", "pretest:needs"], True, True)])
            expect("then the needs test runs on the base", (rc, [("gate-base-" in c["cwd"]) for c in calls if "argv" in c]),
                   (1, [False, False, False, True, False]))

            # A vitest test is matched to a stop by its file's times and its own duration (ov-2019).
            stops = gv.Stops()
            stops.spans = [(1000.0, 1100.0)]
            rec = {"code": 1, "cwd": str(relay), **json.loads((FIXTURES / "relay-flaky.json").read_text())}
            file = rec["report"]["testResults"][0]
            file.update(startTime=990_000, endTime=1_105_000)
            failed = next(t for t in file["assertionResults"] if t["status"] == "failed")
            for what, ms, want in (("through the stop", 101_000, 100.0), ("shorter than the stop", 5_000, 0.0)):
                failed["duration"] = ms
                rec["facts"]["specs"] = rec["facts"]["finished"] = [f["name"] for f in rec["report"]["testResults"]]
                expect(f"a vitest test that ran {what}", [f.stopped for f in vitest_failures([rec], 1, "relay", stops)[0]], [want])

            rc, text, calls, *_ = vitest("untrusted", "relay-unhandled.json", "ppp")
            expect("a run with an unhandled error is never forgiven", (rc, calls), (1, []))
        finally:
            os.chdir(ROOT)
            os.environ.clear()
            os.environ.update(saved)
    for line in problems:
        print("gate-flaky self-test: FAIL " + line)
    print("gate-flaky self-test: " + ("FAILED" if problems else "ok"))
    return 1 if problems else 0


def main(argv):
    if argv[:1] == ["--self-test"]:
        return self_test()
    if argv[:1] == ["run"]:
        command = argv[1:]
        return run(command[1:] if command[:1] == ["--"] else command)
    if argv[:1] == ["vitest"] and argv[1:2] == ["--suite"] and len(argv) > 3:
        command = argv[3:]
        return run_vitest(command[1:] if command[:1] == ["--"] else command, argv[2])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
