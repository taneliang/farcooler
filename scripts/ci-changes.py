#!/usr/bin/env python3
"""Does this push or pull request change anything but the website and docs? (ov-507)

ci.yml's `changes` job runs this, and the expensive jobs (Swift, Rust on macOS
and Linux) use its family outputs:

    EVENT=push AFTER=<sha> CANDIDATES=<file> scripts/ci-changes.py
    EVENT=pull_request BASE=<sha> HEAD=<sha> scripts/ci-changes.py
    scripts/ci-changes.py --self-test

It writes `base` too: the commit a change is judged against (the last green one,
or a pull request's base; empty when unknown), which the advisory check reads
(ov-2281). And it writes job-family flags to $GITHUB_OUTPUT and says why, and
`skip_self_tests`: the `wire` self-tests that read nothing in the change
(ov-1721, landing_policy.SELF_TESTS). Empty, and so every one runs, whenever
the change is unknown.

A push to main of a commit that already passed CI as a landing group's
candidate (ov-1269) runs nothing again: the engine pushes the folded commit
to `landing/<id>` first, CI runs there while the local gate does, and main
then moves to that same commit. Same commit, same tree, same verdict. With
`PROVEN=<file>` (the green CI runs whose head is AFTER, one JSON object of
`head_sha` and `head_branch` per line) and `REF=refs/heads/main`, a green run
on a `landing/` branch turns every flag off and `proven` on, so only the
`changes` job runs. Anything else, an unreadable file included, judges the
push as below. `false` only when
every changed file is on the SITE_ONLY allowlist below; a single file off it,
or anything this script cannot work out, is `true`: a skipped test is the one
failure nobody sees.

The comparison uses the last green main run. A pull request
compares merge-base..head. A push to main compares the nearest ancestor of
`AFTER` whose CI run on main was GREEN, not the push's own `before`: CI cancels
a run when the next push lands, and a run can end red, so the previous push
may never have had its tests pass. Judging by `before` would let a site-only
push go green on top of an unverified code change. By induction the rule is
sound: a green run that skipped the app jobs had no code change since its own
green base. With no green ancestor (a first push, a force push, a zero
`before`), a listing that failed, or a range that will not compute, the app
jobs run.

The allowlist is what no test, lint or build reads. The checks that read the
whole tree (the `wire` job's scripts, which also run the site-proof and this
script's self-tests) always run, bar the slow tooling self-tests above, so a change to a script is never skipped
because of where it sits: scripts/ is NOT on the list, bar the site-proof
refresher and its fixtures, which only the website consumes and whose own
self-test runs in `wire` every time.
"""

import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent

# One alternative per entry, each matched against the whole repo-relative path.
# The self-test holds a sample for each and a list of code paths that must
# never match. No test reads docs/ or a root-level .md (checked for ov-507:
# the Rust and Swift tests that name a README.md write their own into a
# scratch repository).
# Only documentation and investigation artifacts may skip site.
# Keep this narrower than SITE_ONLY, which also includes executable web inputs.
DOCS_ONLY = [
    r"docs/.+",
    r"\.claude/agent/reports/.+",
    r"reports/.+",
    r"[^/]+\.md",
]

SITE_ONLY = [
    *DOCS_ONLY,
    r"services/site/.+",
    # The web client's Worker and the session code it shares with the site
    # (ov-764): TypeScript Workers that no app job builds or tests. Its wasm
    # crates, when they come, live under crates/ and stay code.
    r"services/web/.+",
    # Glacier's model, which services/web and services/native import (ov-1961).
    r"services/glacier-core/.+",
    r"services/common/.+",
    r"\.github/workflows/web\.yml",
    r"\.github/workflows/site\.yml",
    r"\.github/workflows/site-analytics\.yml",
    r"scripts/site-proof-milestones\.json",
    r"scripts/site-proof-tokens\.json",
    r"scripts/site-proof-refresh\.sh",
    r"scripts/site-proof\.py",
    r"scripts/site-proof-fixtures/.+",
]


def pattern(names):
    return re.compile("^(?:" + "|".join(names) + ")$")


SITE = pattern(SITE_ONLY)
DOCS = pattern(DOCS_ONLY)


# Which job families a path reaches (ov-1021). `app` stays what it was: any file off the
# allowlist above. The families narrow it: a relay-only change has no business in the
# Rust or web jobs. Anything not named here, and every shared input (the
# wire in proto/, Cargo.*, every crate the web client links, the toolchain, scripts, the
# workflows and actions), reaches ALL of them: a job a change can break never skips.
FAMILIES = ["rust", "web", "relay"]
FLAGS = [*FAMILIES, "app", "non_docs", "proven"]
NARROW = [
    # Cross-reads, found by grep (ov-1021): Rust and wasm tests include the relay's fixtures;
    # Relay imports services/common. Shared test fixtures are used across platforms.
    (r"services/relay/test/fixtures/.+", {"relay", "rust", "web"}),
    (r"services/relay/.+", {"relay"}),
    (r"services/common/.+", {"web", "relay"}),
    (r"services/web/.+|services/glacier-core/.+|\.github/workflows/web\.yml", {"web"}),
    (r"crates/cli/.+", {"rust"}),
    (r"crates/web/.+", {"rust", "web"}),
    (r"test/live_agents\.rs|\.config/.+", {"rust"}),
]


def families(files):
    """{flag: bool} for a list of changed files; None (unknown) turns every flag on."""
    if files is None:
        return {**{k: True for k in FLAGS}, "proven": False}
    hit = set()
    app = False
    for f in files:
        narrow = next((fam for rx, fam in NARROW if re.fullmatch(rx, f)), None)
        if SITE.match(f):
            hit |= narrow or set()
        else:
            app = True
            hit |= narrow if narrow is not None else set(FAMILIES)
    return {**{k: k in hit for k in FAMILIES}, "app": app,
            "non_docs": any(not DOCS.fullmatch(f) for f in files), "proven": False}


LANDING_PREFIX = "landing/"


def proven_by(event, ref, after, runs):
    """The landing branch whose green CI run already judged this push to main, or None (ov-1269)."""
    if event != "push" or ref != "refs/heads/main" or not re.fullmatch(r"[0-9a-f]{40}", after or ""):
        return None
    for run in runs:
        branch = run.get("head_branch") if isinstance(run, dict) else None
        if run.get("head_sha") == after and isinstance(branch, str) and branch.startswith(LANDING_PREFIX) \
                and len(branch) > len(LANDING_PREFIX):
            return branch
    return None


def read_runs(path):
    """The JSON objects in an ndjson file; an unreadable file is no runs, so everything runs."""
    try:
        text = pathlib.Path(path).read_text() if path else ""
    except OSError:
        return []
    runs = []
    for line in text.splitlines():
        try:
            value = json.loads(line)
        except ValueError:
            return []
        if isinstance(value, dict):
            runs.append(value)
    return runs


def proven_flags():
    return {**{k: False for k in FLAGS}, "proven": True}


def canary_plan():
    spec = importlib.util.spec_from_file_location("canary_plan", ROOT / "scripts" / "canary-plan.py")
    module = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    spec.loader.exec_module(module)
    return module


def skipped_self_tests(changes):
    """wire's self-tests nothing here can affect (ov-1721); "" (run them all) when that can't be worked out."""
    try:
        sys.path.insert(0, str(ROOT / "scripts"))
        spec = importlib.util.spec_from_file_location("changes_landing_policy", ROOT / "scripts/landing_policy.py")
        policy = importlib.util.module_from_spec(spec)
        sys.dont_write_bytecode = True
        spec.loader.exec_module(policy)
        return policy.skipped_self_tests(changes)
    except Exception as error:  # noqa: BLE001 -- unsure means run
        print(f"could not select the wire self-tests ({error}): they all run.")
        return ""


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)


def decide(repo, event, after="", base="", head="", candidates=(), listing_error=""):
    """(app, why): whether the app jobs run."""
    flags, why = decide_flags(repo, event, after, base, head, candidates, listing_error)
    return flags["app"], why


def decide_flags(repo, event, after="", base="", head="", candidates=(), listing_error=""):
    """({flag: bool}, why): which job families run. Anything unknown turns them all on."""
    unknown = families(None)
    flags, why = _decide(repo, event, after, base, head, candidates, listing_error)
    return (unknown if flags is None else flags), why


def _decide(repo, event, after, base, head, candidates, listing_error):
    if event == "push" and listing_error:
        return None, f"could not list the green CI runs ({listing_error}): the app jobs run."
    if event == "pull_request":
        spec = f"{base}...{head}"
    elif event == "push":
        green = canary_plan().base_commit(repo, after, list(candidates))
        if green is None:
            return None, "no earlier green CI run in this history to compare with: the app jobs run."
        spec = f"{green}..{after}"
    else:
        return None, f"{event or 'no event'}: the app jobs run."
    out = git(repo, "diff", "--no-renames", "--name-status", "-z", spec)
    if out.returncode != 0:
        return None, f"could not compare {spec}: the app jobs run."
    raw = out.stdout.split("\0")[:-1]
    changes = list(zip(raw[::2], raw[1::2]))
    files = [f for _, f in changes]
    if not files:
        return None, f"no changed files in {spec}: the app jobs run."
    flags = {**families(files), "skip_self_tests": skipped_self_tests(changes)}
    if flags["app"]:
        off = [k for k in FAMILIES if not flags[k]]
        first = next(f for f in files if not SITE.match(f))
        return flags, f"{first} is not website or docs: the app jobs run" + (f" (not {', '.join(off)})." if off else ".")
    return flags, f"{len(files)} changed file(s) since {spec.split('..')[0][:8]}, all website or docs: the app jobs are skipped."


def base_of(repo, event, after, base, candidates):
    """The commit this change is judged against, or "" when there is none to trust."""
    if event == "pull_request":
        return base if re.fullmatch(r"[0-9a-f]{40}", base) else ""
    if event == "push":
        return canary_plan().base_commit(repo, after, list(candidates)) or ""
    return ""


def main():
    event, after = os.environ.get("EVENT", ""), os.environ.get("AFTER", "")
    compared = ""
    branch = proven_by(event, os.environ.get("REF", ""), after, read_runs(os.environ.get("PROVEN")))
    if branch:
        flags, why, error = proven_flags(), f"{after[:8]} already passed CI on {branch}, the landing candidate main moved to: nothing runs again.", ""
    else:
        error = os.environ.get("CANDIDATES_ERROR", "").strip()
        candidates = [] if error else canary_plan().read_candidates(os.environ.get("CANDIDATES"))
        compared = base_of(pathlib.Path.cwd(), event, after, os.environ.get("BASE", ""), candidates)
        flags, why = decide_flags(
            pathlib.Path.cwd(), event, after,
            os.environ.get("BASE", ""), os.environ.get("HEAD", ""),
            candidates, error,
        )
    print(f"::notice::{why}" if error and event == "push" else why)
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            for k in FLAGS:
                if k == "app":
                    continue
                f.write(f"{k}={'true' if flags[k] else 'false'}\n")
            # A list, not a flag: absent or empty skips nothing.
            f.write(f"base={compared}\n")
            f.write(f"skip_self_tests={flags.get('skip_self_tests', '')}\n")
    return 0


def self_test():
    failures = []
    # Site and docs files, which no wire self-test reads (ov-1721): all skipped.
    QUIET = " canary-baseline-test.sh ci-web-bundle-and-browsers-test.sh gate-evidence-test.py gate-test-fixture-test.py gh-download-test.sh heavy_lock.py landing-gate-test.py lane-gate-lifetime-test.py lane-gate.py rust-select-test.py "

    def expect(what, got, want):
        if got != want:
            failures.append(f"{what}: got {got!r}, want {want!r}")

    # Every alternative has a sample only it matches, so deleting one goes red.
    SAMPLES = [
        "services/site/src/index.ts",
        "services/web/src/index.ts",
        "services/glacier-core/src/store/store.ts",
        "services/common/session.ts",
        ".github/workflows/web.yml",
        "docs/releasing.md",
        ".claude/agent/reports/ov-1189/spike.md",
        "reports/ov-1189/results.txt",
        "docs/superpowers/specs/a/b.json",
        "reports/ov-1157/landing-rca.md",
        ".claude/agent/reports/ov-1157/landing-rca.md",
        "README.md",
        ".github/workflows/site.yml",
        ".github/workflows/site-analytics.yml",
        "scripts/site-proof-milestones.json",
        "scripts/site-proof-tokens.json",
        "scripts/site-proof-refresh.sh",
        "scripts/site-proof.py",
        "scripts/site-proof-fixtures/page.html",
    ]
    for sample in SAMPLES:
        expect(f"{sample} is site-only", bool(SITE.match(sample)), True)
    for name in SITE_ONLY:
        rest = pattern([n for n in SITE_ONLY if n != name])
        alone = [x for x in SAMPLES if re.match(f"^(?:{name})$", x) and not rest.match(x)]
        expect(f"{name} has a sample only it matches", bool(alone), True)

    # Code and build input must never be classed site-only.
    for path in [
        "crates/cli/src/main.rs",
        "crates/client/README.md",
        "crates/core/src/lib.rs", "crates/core/fixtures/session-logs/README.md",
        "crates/daemon/assets/manager/SKILL.md", "crates/daemon/src/git.rs",
        "Cargo.toml", "Cargo.lock", "proto/farcooler.proto", "test/fixtures/a.json",
        "services/relay/src/lib.rs", "services/site-x/a.ts", "services/sitemap/a.ts", "services/site",
        "services/web", "services/webx/a.ts", "services/glacier-core", "services/glacier-corex/a.ts", "crates/web/src/lib.rs", ".github/workflows/web.ymlx",
        "docs", "docsx/a.md", "mydocs/a.md", "scripts/docs/x.py", "scripts/copy-lint.py",
        "reports", "reports-extra/a.md", ".claude/agent/reports", ".claude/agent/reports-extra/a.md",
        ".claude/agent/reports", ".claude/agent/reportsx/a.md", ".claude/agent/rules.md",
        "reports", "reportsx/a.md", "docs", "docsx/a.md", "mydocs/a.md", "scripts/docs/x.py", "scripts/copy-lint.py",
        "scripts/ci-changes.py", "scripts/site-proof-extra.py", "scripts/site-proofs/x",
        ".github/workflows/ci.yml", ".github/workflows/relay.yml", ".github/actions/example/action.yml",
        "build-app.sh", "rust-toolchain.toml", "x.mdx", "a/README.md", "notes.md/x.rs",
    ]:
        expect(f"{path} is code", bool(SITE.match(path)), False)


    # Which job families a change reaches (ov-1021). A shared input runs all of them.
    ALL = {"rust", "web", "relay"}
    for what, files, want in [
        ("a Rust-only crate change", ["crates/web/src/lib.rs"], {"rust", "web"}),
        ("the CLI crate, which only Rust jobs build", ["crates/cli/src/main.rs"], {"rust"}),
        ("the Rust live-agent test", ["test/live_agents.rs"], {"rust"}),
        ("nextest config", [".config/nextest.toml"], {"rust"}),
        ("a shared contract fixture, which every platform's tests read", ["test/fixtures/plan.json"], ALL),
        ("a relay fixture, which Rust and the wasm tests include", ["services/relay/test/fixtures/device-proof.json"], {"relay", "rust", "web"}),
        ("session code relay imports", ["services/common/visitor.ts"], {"web", "relay"}),
        ("a relay change", ["services/relay/src/lib.rs"], {"relay"}),
        ("a web worker change", ["services/web/src/index.ts"], {"web"}),
        ("Glacier's shared model", ["services/glacier-core/src/store/store.ts"], {"web"}),
        ("a docs-only change", ["docs/a.md", "README.md"], set()),
        ("a report-only change", ["reports/ov-1157/landing-rca.md", ".claude/agent/reports/ov-1157/landing-rca.md"], set()),
        ("a wire change", ["proto/farcooler.proto"], ALL),
        ("Cargo.lock", ["Cargo.lock"], ALL),
        ("the client crate", ["crates/client/src/lib.rs"], ALL),
        ("a core crate", ["crates/core/src/lib.rs"], ALL),
        ("a script", ["scripts/copy-lint.py"], ALL),
        ("ci.yml", [".github/workflows/ci.yml"], ALL),
        ("a path nobody classified", ["Makefile"], ALL),
        ("a relay and a wire change", ["services/relay/src/a.ts", "proto/farcooler.proto"], ALL),
        ("a renamed-into-docs crate file is still code", ["crates/daemon/src/a.rs", "docs/a.md"], ALL),
    ]:
        got = {k for k, v in families(files).items() if v and k in ALL}
        expect(f"{what} selects {sorted(want)}", got, want)
    expect("docs-only leaves app off", families(["docs/a.md"])["app"], False)
    for path in ["reports/ov-1157/landing-rca.md", ".claude/agent/reports/ov-1157/landing-rca.md"]:
        expect(f"{path} selects only cheap jobs", families([path]),
               {**{k: False for k in ALL}, "app": False, "non_docs": False, "proven": False})
    for files, want in [
        (["docs/a.md", "README.md", "reports/run.txt", ".claude/agent/reports/a.md"], False),
        (["docs/a.md", "crates/cli/src/a.rs"], True),
        (["services/site/a.ts"], True),
        (["scripts/site-proof.py"], True),
        (["reportsx/a.md"], True),
        ([".claude/agent/reports"], True),
    ]:
        expect(f"non-doc CI suites for {files}", families(files)["non_docs"], want)
    expect("every flag is on when nothing is known", families(None), {**{k: True for k in [*ALL, "app", "non_docs"]}, "proven": False})

    with tempfile.TemporaryDirectory() as tmp:
        repo = pathlib.Path(tmp)

        def run(*args):
            out = git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args)
            if out.returncode != 0:
                raise RuntimeError(out.stderr)
            return out.stdout.strip()

        def commit(name, *files):
            for f in files:
                p = repo / f
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(f"{name}\n")
            run("add", "-A")
            run("commit", "-m", name)
            return run("rev-parse", "HEAD")

        run("init", "-q", "-b", "main")
        a = commit("a", "crates/daemon/a.rs")                       # green
        b = commit("b", "services/site/b.ts", "docs/b.md")           # site only
        c = commit("c", "README.md")                                 # site only
        d = commit("d", "crates/daemon/d.rs")                       # code, its CI cancelled
        e = commit("e", "services/site/e.ts")                       # site only
        f = commit("f", "services/site/f.ts", "crates/daemon/f.rs")  # mixed

        expect("a push's base is the last green commit, not the one before", base_of(repo, "push", e, "", [c]), c)
        expect("no green ancestor, no base", base_of(repo, "push", e, "", []), "")
        expect("a pull request's base is its own", base_of(repo, "pull_request", "", a, []), a)
        expect("a site-only push after a green one skips", decide(repo, "push", b, candidates=[a])[0], False)
        expect("two site-only pushes since the green one skip", decide(repo, "push", c, candidates=[a])[0], False)
        # The hole: d's own CI never went green, so e must not be judged by d..e.
        expect("a code push whose CI was cancelled, then a site-only push: the app jobs run",
               decide(repo, "push", e, candidates=[c])[0], True)
        expect("... also when the nearest green run is older still", decide(repo, "push", e, candidates=[a])[0], True)
        expect("after a green run past the code change, a site-only push skips",
               decide(repo, "push", e, candidates=[d])[0], False)
        expect("one code file among site files runs", decide(repo, "push", f, candidates=[e])[0], True)
        expect("no green ancestor runs everything", decide(repo, "push", e, candidates=[])[0], True)
        expect("a green run outside the history (force push) runs everything",
               decide(repo, "push", e, candidates=["1" * 40])[0], True)
        expect("the commit's own run is no base", decide(repo, "push", e, candidates=[e])[0], True)
        expect("an unknown event runs everything", decide(repo, "schedule")[0], True)
        expect("a workflow_dispatch runs everything", decide(repo, "workflow_dispatch", after=e, candidates=[d])[0], True)
        # A rename shows only its new path in `git diff --name-only`: moving a
        # code file into docs/ must still run the app jobs.
        run("mv", "crates/daemon/f.rs", "docs/f.rs")
        run("commit", "-m", "move")
        m = run("rev-parse", "HEAD")
        expect("a code file moved into docs/ runs the app jobs", decide(repo, "push", m, candidates=[f])[0], True)
        expect("... also in a pull request", decide(repo, "pull_request", base=f, head=m)[0], True)
        expect("a pull request of site files skips", decide(repo, "pull_request", base=a, head=c)[0], False)
        expect("... and runs for a code change", decide(repo, "pull_request", base=a, head=d)[0], True)
        expect("a pull request with a bad base runs", decide(repo, "pull_request", base="1" * 40, head=d)[0], True)
        expect("a pull request with nothing changed runs", decide(repo, "pull_request", base=c, head=c)[0], True)
        expect("a failed listing runs everything even with a green base",
               decide(repo, "push", c, candidates=[a], listing_error="HTTP 502")[0], True)

        outputs = repo / "out"
        cands = repo / "cands"
        cands.write_text(json.dumps({"head_sha": a}) + "\n")
        env = {**os.environ, "EVENT": "push", "AFTER": c, "CANDIDATES": str(cands), "GITHUB_OUTPUT": str(outputs)}
        env.pop("CANDIDATES_ERROR", None)
        done = subprocess.run([sys.executable, __file__], cwd=repo, env=env, capture_output=True, text=True)
        expect("the script exits 0", done.returncode, 0)
        expect("site files keep non-doc suites on", outputs.read_text() if outputs.exists() else None,
               "rust=false\nweb=false\nrelay=false\nnon_docs=true\nproven=false\nbase=" + a + "\nskip_self_tests=" + QUIET + "\n")
        outputs.unlink()
        env.update(EVENT="pull_request", BASE=b, HEAD=c)
        done = subprocess.run([sys.executable, __file__], cwd=repo, env=env, capture_output=True, text=True)
        expect("a docs-only PR exits 0", done.returncode, 0)
        expect("docs-only writes non-doc suites off", outputs.read_text() if outputs.exists() else None,
               "rust=false\nweb=false\nrelay=false\nnon_docs=false\nproven=false\nbase=" + b + "\nskip_self_tests=" + QUIET + "\n")
        outputs.unlink()
        env.update(EVENT="push", AFTER=c)
        env["CANDIDATES_ERROR"] = "gh: Server Error (HTTP 502)"
        done = subprocess.run([sys.executable, __file__], cwd=repo, env=env, capture_output=True, text=True)
        expect("a failed listing exits 0", done.returncode, 0)
        expect("with a notice", done.stdout.startswith("::notice::could not list the green CI runs"), True)
        expect("and writes every flag on", outputs.read_text() if outputs.exists() else None,
               "rust=true\nweb=true\nrelay=true\nnon_docs=true\nproven=false\nbase=\nskip_self_tests=\n")

    # ov-1269: main's push of a commit CI already passed on a landing branch runs nothing again; nothing else does.
    sha = "a" * 40
    main, green = "refs/heads/main", [{"head_sha": sha, "head_branch": "landing/0123456789abcdef"}]
    expect("a candidate green on its landing branch proves main's push", proven_by("push", main, sha, green), "landing/0123456789abcdef")
    expect("... not for another commit", proven_by("push", main, "b" * 40, green), None)
    expect("... not on a branch other than main", proven_by("push", "refs/heads/landing/0123456789abcdef", sha, green), None)
    expect("... not for a pull request", proven_by("pull_request", main, sha, green), None)
    expect("... not from main's own run", proven_by("push", main, sha, [{"head_sha": sha, "head_branch": "main"}]), None)
    expect("... not from a branch that only starts like one", proven_by("push", main, sha, [{"head_sha": sha, "head_branch": "landingx/a"}]), None)
    expect("... not from a bare prefix", proven_by("push", main, sha, [{"head_sha": sha, "head_branch": "landing/"}]), None)
    expect("... not with no AFTER", proven_by("push", main, "", green), None)
    expect("... not with no runs", proven_by("push", main, sha, []), None)

    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)
        expect("an unreadable runs file is no runs", read_runs(tmp / "missing"), [])
        (tmp / "bad").write_text("{not json\n")
        expect("a garbled runs file is no runs", read_runs(tmp / "bad"), [])
        proven = tmp / "proven"
        proven.write_text("".join(json.dumps(r) + "\n" for r in green))
        outputs = tmp / "out"
        env = {**os.environ, "EVENT": "push", "REF": main, "AFTER": sha, "PROVEN": str(proven), "GITHUB_OUTPUT": str(outputs),
               "CANDIDATES_ERROR": "never read"}
        done = subprocess.run([sys.executable, __file__], cwd=tmp, env=env, capture_output=True, text=True)
        expect("a proven push exits 0", done.returncode, 0)
        expect("and says which branch proved it", "landing/0123456789abcdef" in done.stdout, True)
        expect("and turns every job off but itself", outputs.read_text() if outputs.exists() else None,
               "rust=false\nweb=false\nrelay=false\nnon_docs=false\nproven=true\nbase=\nskip_self_tests=\n")
        outputs.unlink()
        env["REF"] = "refs/heads/landing/0123456789abcdef"
        done = subprocess.run([sys.executable, __file__], cwd=tmp, env=env, capture_output=True, text=True)
        expect("the candidate's own push is judged in full", "proven=false" in (outputs.read_text() if outputs.exists() else ""), True)

    for failure in failures:
        print(f"ci-changes self-test: {failure}", file=sys.stderr)
    if failures:
        return 1
    print("ci-changes self-test: ok")
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        sys.exit(self_test())
    if sys.argv[1:]:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(main())
