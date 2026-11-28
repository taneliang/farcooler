#!/usr/bin/env python3
"""Run the CI jobs a lane's change reaches, and print what ran (ov-799).

Rust tests are narrowed by default to the crates the Cargo graph says a change reaches, plain or --landing (ov-1278);
anything the selector cannot map, and --full-rust, run the whole suite. rust-selection.json in the log directory names
the test binaries run and skipped. CI on main runs the full suite on every push, so a wrong skip turns main red. --landing is also the local engine policy (ov-1185): bounded parallel families, conservative Rust selection against a
verified green ancestor, release bundle proof left to CI, and warm target kept.
CI on main remains full proof. Each selection/fallback is saved with step logs.

FARCOOLER_GATE_SCCACHE=1 opts into the gate-owned compiler cache (ov-1333).
Provision it with `python3 scripts/gate_sccache.py --install` from the trusted
gate context. The cache is capped at 20 GiB, disables incremental compilation,
and leaves target/ per landing. Unset (the default) preserves the old environment.

A lane that says "gated alone" has to have run every full suite CI will run for
the paths it touched, under the same wrappers (test-leak-check, tmux-leak-check,
swift-test-guard, nextest --profile ci). That used to be recalled by hand from
.github/workflows/ci.yml, and a lane would run a filtered suite or skip a lint.

    scripts/lane-gate.py                      # this worktree against origin/main
    scripts/lane-gate.py --dry-run            # the plan only: nothing runs
    scripts/lane-gate.py --quick-only         # pre-review checks; no build or landing verdict
    scripts/lane-gate.py --clippy-only        # pre-review Clippy on changed crates
    scripts/lane-gate.py --only wire,relay    # or --skip relay
    scripts/lane-gate.py --base main --log-dir /tmp/gate-logs
    scripts/lane-gate.py --self-test

Each full gate also saves its summary, with the full HEAD sha it gated, to
`<git-dir>/lane-gate-summary.txt` (one per worktree); scripts/gate-summary-check.py
reads it, and the push guard calls that before a single-lane push (ov-822).

It prints a Markdown table (job, command, result, seconds, test counts) to paste
into a lane report, and exits non-zero if any step failed.

Nothing here is a second copy of CI. The commands are read out of ci.yml (and
doc-comments.yml) at run time: each job's `run:` steps, in order, with the
`${{ }}` expressions they use filled in. Steps that only install a toolchain on
a CI runner (apt-get, brew, sdkmanager, the tmux build) are skipped, and so are
a few steps that need the Linux toolchain the web job downloads; every skip is
listed in the output with its reason. A new job in ci.yml that this script does
not know fails the self-test.

Which jobs a change reaches (ov-1189). ci-changes.py's families are the minimum
coverage: their union over the combined diff selects the platform suites.
Wire and doc-comments always run; docs and reports need no builds. Tunnel and
site retain CI coverage for every non-doc change. Cross-cutting
inputs (Cargo.lock, the protocol crate, workflows, unknown paths) run everything.
The ov-1116 reverse crate closure narrows the default-host nextest run (ov-1268). Doctests, feature checks and
clippy stay full, and CI on main still runs the whole Rust suite, so a miss is caught within one CI run.

When enabled, the ios job runs the steps of .github/actions/ios-ui-build that compile: the
Rust xcframeworks, the generated project, and `xcodebuild build-for-testing` of
the FarCooler scheme, so a compile error in the app or FarCoolerUITests is red
here as it is in CI (ov-812).

Not run here, and said so in the output: the iOS UI smoke (a simulator; use
scripts/ios-ui-tests.sh, one simulator at most) and the parts of the web job
that download Linux binaries. A heavy job waits while the 1-minute load average
is 20 or more.

A change under services/web, crates/web or crates/client also runs CI's
csp-check walks (ov-1508): the fake daemon one, the join walk and the two-runner
workday, and its sleep-check (ov-1530). They need wasm-opt (brew install binaryen), Go, tmux, Playwright's
Chromium and a committed tree, and their canary daemon builds in target/web-walks.
Every web run also checks the Engine view (ov-1532): a daemon test writes the
page, and engine-check.mjs drives it in Chromium.

Only one heavy job runs on this Mac at a time (ov-831). Ten lanes each running a
full gate pushed the load past 190 and made timing tests fail for no reason, so a
gate takes a place in a first-come, first-served queue (scripts/heavy_lock.py, shared with
scripts/heavy) before its first heavy job. A waiting gate says who holds it (worktree, PID,
start time) and how many are ahead. The place is held for the gate's whole run of heavy jobs, so
gates finish one after another, oldest first; --release-between-jobs queues again per job, which
interleaves gates and makes each take as long as all of them. Light jobs (wire, doc-comments,
relay, site) never take it. --no-lock turns it off, and it is off by default when
the CI environment variable is set: CI runners are separate machines.

A lane worktree's Rust target/ was 10-84 GB and filled the disk (ov-837). In a linked worktree the rust job builds
without debug info and keeps target/ under 20 GB (scripts/heavy_lock.py has the measurements), and a fully green
gate removes target/ at the end; --keep-target keeps it. FARCOOLER_LEAN_BUILD=off opts out of the first two.
"""

import argparse
import contextlib
import copy
import importlib.util
import json
import os
import pathlib
import platform
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import process_guard
import heavy_lock as hl  # noqa: E402  the machine-wide lock, shared with scripts/heavy
from heavy_lock import LOCK_POLL, machine_lock  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Order is the order they run in: cheap and fast to fail first.
ALL_JOBS = ["wire", "doc-comments", "relay", "site", "tunnel", "rust", "swift-tests", "swift", "ios", "android", "web"]
# ov-1440: Remove ios and android from this set to restore local mobile checks.
# Their CI definitions and local replay code are kept for that switch.
DISABLED_JOBS = {"ios", "android"}
JOBS = [job for job in ALL_JOBS if job not in DISABLED_JOBS]
HEAVY = {"tunnel", "rust", "swift-tests", "swift", "ios", "android", "web"}
APP_JOBS = {"rust", "swift-tests", "swift", "ios", "android", "tunnel"} - DISABLED_JOBS
# ci.yml jobs this script covers under another name, or on purpose does not.
CI_JOB_ALIASES = {
    "wire": "wire", "tunnel": "tunnel", "tunnel-helper": "tunnel", "rust": "rust", "swift": "swift", "swift-tests": "swift-tests",
    "rust-build": "rust", "rust-tests": "rust", "rust-macos-tests": "rust", "rust-macos-build": "rust",
    "ios": "ios", "ios-ui-plan": "ios", "android": "android", "android-build": "android", "android-ui": "android", "relay": "relay", "site": "site", "web-tests": "web", "web-bundles": "web",
}
CI_JOBS_NOT_RUN = {
    "changes": "decides which jobs CI runs; this script does that from the diff",
    "ios-ui": "a simulator run: scripts/ios-ui-tests.sh",
    "web": "joins the two Web jobs, which are run locally under one name",
}

# Steps that set up a CI runner rather than check anything.
SETUP = re.compile(r"apt-get|brew install|sdkmanager|ci-install-tmux\.sh|Install git-lfs|Install fish|sshd -V")
# What the web job downloads for Linux x86 (wasm-bindgen, binaryen, Chromium),
# through scripts/gh-download.sh since ov-1030 (curl before it).
WEB_LINUX_ONLY = re.compile(
    r"gh-download\.sh|curl -fsSL|playwright|WASM_BINDGEN|WASM_OPT|wasm-stable|wasm-canary|size-gate\.mjs dist|fake_daemon|crates/web/build\.sh|\./build\.sh"
)
# The web job's csp-check walks, its sleep-check (ov-1530) and what only they need (ov-1508). They match
# WEB_LINUX_ONLY by name and run here anyway; landing_policy.web_walks leaves
# them to CI when the change touches nothing they walk.
WEB_WALK = re.compile(r"test/browser/(csp|sleep)-check\.mjs|--example fake_daemon|\./build\.sh --channel canary --build")
# The ios job's own steps build an archive; its plan job's checks are the cheap half.
IOS_KEEP = re.compile(r"import-ios-certificate-test|generator-test|ios-ui-shards\.py|ios-ui-pick-simulator\.py|ios-ui-plan\.py --self-test")


# The steps of ios-ui-build that compile. The rest check the runner's Xcode
# label, install the watchOS platform (several GB, into the system Xcode) or
# package the products for CI's UI shards.
IOS_BUILD_KEEP = re.compile(r"build-ios-frameworks\.sh|generate-project\.py|^xcodebuild -project")


class Step:
    def __init__(self, job, name, run, cwd=None, env=None, skip=None):
        self.job, self.name, self.run, self.cwd, self.env, self.skip = job, name, run, cwd, env or {}, skip
        self.walk = False

    def label(self):
        lines = [l.strip() for l in self.run.splitlines() if l.strip() and not l.strip().startswith(("#", "set -"))]
        first = lines[0] if lines else self.name
        if len(lines) > 1:
            first += " ..."
        return first


# ---------------------------------------------------------------- reading ci.yml


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    spec.loader.exec_module(module)
    return module


def job_block(text, job):
    """The lines of one job under `jobs:`, or None."""
    lines = text.splitlines()
    start = None
    for i, line in enumerate(lines):
        if line == f"  {job}:":
            start = i + 1
            break
    if start is None:
        return None
    out = []
    for line in lines[start:]:
        if re.match(r"^  [A-Za-z0-9_-]+:\s*$", line):
            break
        out.append(line)
    return out


def job_ids(text):
    in_jobs = False
    ids = []
    for line in text.splitlines():
        if line.startswith("jobs:"):
            in_jobs = True
        elif in_jobs and re.match(r"^  [A-Za-z0-9_-]+:\s*$", line):
            ids.append(line.strip()[:-1])
    return ids


def env_scalar(value):
    """The plain/single/double-quoted environment scalars ci.yml uses."""
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] == "'":
        return value[1:-1].replace("''", "'")
    if len(value) >= 2 and value[0] == value[-1] == '"':
        return json.loads(value)
    return value


def parse_steps(block):
    """[(name, run, working-directory, env)] for each step of a job with a `run:`.
    `uses:` steps have no commands and are not returned. Reads only the shapes
    ci.yml uses: a `run:` that is inline or a `|` block, step-level `env:` and
    `working-directory:`, and a job-level `defaults: run: working-directory:`."""
    default_wd = None
    job_env = {}
    for i, line in enumerate(block):
        if line.startswith("        working-directory:") and block[i - 1].strip() == "run:":
            default_wd = line.split(":", 1)[1].strip()
    in_env = False
    for line in block:
        if line.startswith("    env:"):
            in_env = True
            continue
        if in_env:
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            m = re.match(r"^      ([A-Z_0-9]+): (.*)$", line)
            if not m:
                break
            job_env[m.group(1)] = env_scalar(m.group(2))
    steps, cur = [], None
    in_steps = False
    for line in block:
        if line.startswith("    steps:"):
            in_steps = True
            continue
        if not in_steps:
            continue
        if line.startswith("      - "):
            cur = []
            steps.append(cur)
            line = "        " + line[8:]
        if cur is not None:
            cur.append(line)
    out = []
    for lines in steps:
        name, run, wd, env = None, None, default_wd, dict(job_env)
        i = 0
        while i < len(lines):
            line = lines[i]
            m = re.match(r"^        (name|run|working-directory): ?(.*)$", line)
            if m:
                key, val = m.groups()
                if key == "name":
                    name = val.strip()
                elif key == "working-directory":
                    wd = val.strip()
                elif val.strip() in ("|", "|-", ">"):
                    body = []
                    i += 1
                    while i < len(lines) and (lines[i].startswith("          ") or not lines[i].strip()):
                        body.append(lines[i][10:])
                        i += 1
                    run = "\n".join(body).rstrip("\n") + "\n"
                    continue
                else:
                    run = val.strip() + "\n"
            elif line.startswith("        env:"):
                i += 1
                while i < len(lines) and lines[i].startswith("          "):
                    if lines[i].strip() and not lines[i].lstrip().startswith("#"):
                        k, _, v = lines[i].strip().partition(":")
                        env[k] = env_scalar(v)
                    i += 1
                continue
            i += 1
        if run is not None:
            out.append((name or "", run, wd, env))
    return out


def action_as_job(text):
    """A composite action's lines shaped like a ci.yml job block, for parse_steps.

    The action nests `steps:` two spaces in and a job nests it four, so every
    line moves two to the right and the parser reads it unchanged."""
    return ["  " + l for l in text.splitlines()]


def expand(text, ctx):
    """Fill `${{ expr }}`. An expression this does not know is an error, never a blank."""
    def sub(m):
        expr = m.group(1).strip()
        if expr in ctx:
            return ctx[expr]
        raise KeyError(f"no value for ${{{{ {expr} }}}} in ci.yml; teach scripts/lane-gate.py")
    return re.sub(r"\$\{\{(.*?)\}\}", sub, text)


def web_asset_skips(steps):
    """Carry only the web asset producer's deliberate skip to its dry-run.

    A producer that runs (even if it later fails) must not hide a consumer's
    failure. Track channels separately because both builds write the same dist.
    """
    producers = {}
    for step in steps:
        build = re.search(r'WEB_WASM_DIR=.*?\./build\.sh --channel (stable|canary)\b', step.run)
        if build:
            producers[build.group(1)] = step.skip
        if re.search(r'\bnpx wrangler deploy --dry-run\b', step.run):
            channel = "canary" if re.search(r'--env\s+canary\b', step.run) else "stable"
            if producers.get(channel) and not step.skip:
                step.skip = f"{channel} web asset build skipped ({producers[channel]}); dry-run left to CI"


def steps_for(job, workflows, ctx):
    """The Steps of one job, skip reasons attached."""
    text = workflows["ci"]
    if job == "doc-comments":
        base = ctx["base"]
        return [
            Step(job, "self-test", "./scripts/doc-comment-check.py --self-test\n"),
            Step(job, "this lane's commits", f"./scripts/doc-comment-check.py --base {base} --head HEAD\n"),
        ]
    ids = ["ios-ui-plan", "ios"] if job == "ios" else [job]
    if job == "android":
        ids = ["android-build", "android-ui:first", "android-ui:rest", "android"]
    if job == "tunnel":
        ids = ["tunnel", "tunnel-helper"]
    if job == "web":
        ids = ["web-tests", "web-bundles"]
    steps = []
    for ci_spec in ids:
        ci_id, _, shard = ci_spec.partition(":")
        step_ctx = {**ctx, "matrix.shard": shard} if shard else ctx
        block = job_block(text, ci_id)
        if block is None:
            raise KeyError(f"ci.yml has no job {ci_id}")
        parsed = [(None, *p) for p in parse_steps(block)]
        if ci_id == "ios":
            # The job's build is a composite action, which parse_steps never sees
            # as it has no `run:` in the job itself; CI runs it first.
            parsed = [(True, *p) for p in parse_steps(action_as_job(workflows["ios-ui-build"]))] + parsed
        for from_action, name, run, wd, env in parsed:
            skip = None
            hay = name + "\n" + run
            if from_action:
                if not IOS_BUILD_KEEP.search(run):
                    skip = "checks the runner, installs the watchOS platform or packages products for CI's UI shards"
            elif SETUP.search(hay):
                skip = "installs a toolchain on a CI runner"
            elif job == "rust" and name == "macOS native Rust tests":
                skip = "local gate runs the full Rust suite; the filtered Mac CI replay would duplicate it"
            elif ci_id == "web-bundles" and run.strip() == "npm ci":
                skip = "the local Web jobs share the dependencies installed by web-tests"
            elif job == "web" and not WEB_WALK.search(run) and WEB_LINUX_ONLY.search(hay):
                skip = "needs the Linux x86 wasm toolchain CI downloads; left to CI"
            elif job == "ios" and not IOS_KEEP.search(run):
                skip = "decides what CI runs, or builds the iOS archive; see scripts/ios-ui-tests.sh"
            if not skip:  # a skipped step is never run, so its expressions need no value
                env = {k: expand(v, step_ctx) for k, v in env.items()}
                run = expand(run, step_ctx)
            step = Step(job, name, run, wd, env, skip)
            step.walk = job == "web" and not skip and bool(WEB_WALK.search(run))
            steps.append(step)
    if job == "rust":
        # CI builds one archive per platform and runs it in partitions. The
        # local gate uses the same producer (scripts/rust-archive.sh, ov-1210)
        # and the same archive, then runs it unpartitioned under the same
        # wrappers and profile. Read both commands from CI; reject an
        # unfamiliar or narrowed prefix.
        shard = job_block(text, "rust-tests")
        full = [p for p in parse_steps(shard or []) if p[0] == "Full Rust workspace shard"]
        if len(full) != 1:
            raise ValueError("CI must define exactly one full Rust workspace shard command")
        _name, run, wd, env = full[0]
        prefix, sep, archive = run.partition(" --archive-file ")
        match = re.fullmatch(
            r"(\./scripts/test-leak-check\.py -- \./scripts/tmux-leak-check\.py -- (?:python3 scripts/quarantine\.py run -- )?cargo nextest run --profile \S+) --no-fail-fast",
            prefix.strip())
        if not sep or not match:
            raise ValueError("cannot derive an unfiltered local Rust suite from CI's shard command")
        archive, partitions = re.subn(r" --partition hash:\$\{\{ matrix\.shard \}\}/\d+$", "", archive.strip())
        if partitions != 1 or " -E " in f" {archive} ":
            raise ValueError(f"CI's Rust shard command must end in exactly one --partition and no filter: {archive!r}")
        build = [p for p in parse_steps(job_block(text, "rust-build") or [])
                 if p[0] == "Build the runtime binaries and test archive"]
        if len(build) != 1 or not re.fullmatch(r"\./scripts/rust-archive\.sh (\S+)\n?", build[0][1]):
            raise ValueError("CI's Rust archive job must run scripts/rust-archive.sh and nothing else")
        archive_file = build[0][1].split()[1]
        if archive != archive_file and not archive.startswith(archive_file + " "):
            raise ValueError("CI's Rust shards must run the archive its build job produces")
        produce = Step(job, "Rust test archive (local)", build[0][1], build[0][2], build[0][3])
        aliases = ('for name in farcooler-local farcooler-preview farcooler-canary; do\n'
                   '  ln -sf "$PWD/target/debug/farcooler" "$PWD/target/debug/$name"\n'
                   'done\n')
        # The gate, unlike CI on main, reruns a failed or timed-out test once, alone, and stops a hung one
        # after 120 s (profile gate); scripts/gate-flaky.py reports what it had to rerun as FLAKY (ov-1285).
        gate_prefix = re.sub(r"(?:python3 scripts/quarantine\.py run -- )?cargo nextest run --profile \S+$",
                             "python3 scripts/gate-flaky.py run -- python3 scripts/quarantine.py run -- "
                             "cargo nextest run --profile gate", match[1])
        local = Step(job, "Full Rust workspace (local)",
                     aliases + gate_prefix + " --no-fail-fast --archive-file " + archive + "\n", wd, env)
        before_doc = next((i for i, step in enumerate(steps)
                           if step.run.strip() == "cargo test --workspace --doc"), len(steps))
        steps[before_doc:before_doc] = [produce, local]
    if job == "web":
        web_asset_skips(steps)
        web_test_modules(steps)
    return steps


def web_test_modules(steps):
    """Build the wasm module the browser checks load, where CI's builder is skipped here.

    CI hands those checks its release bundle through WEB_WASM_DIR, and that
    build needs the Linux toolchain. Without a stand-in the checks would run
    against a directory nothing wrote (ov-1499)."""
    readers = {}
    for i, step in enumerate(steps):
        if not step.skip and "WEB_WASM_DIR" in step.env:
            readers.setdefault(step.env["WEB_WASM_DIR"], i)
    for out, i in sorted(readers.items(), key=lambda reader: -reader[1]):
        steps.insert(i, Step("web", "web module for the browser checks (local)",
                             '../../crates/web/test-module.sh "$MODULE_DIR"\n',
                             "services/web", {"MODULE_DIR": out}))


# ---------------------------------------------------------------- which jobs


def validate_base(repo, base, *, enforce_engine=True):
    """Engine landings must use their pinned fold base; never a moving remote ref."""
    engine = os.environ.get("FARCOOLER_OPERATION_BINDING") or os.environ.get("FARCOOLER_WORKFLOW_RUN")
    if engine and enforce_engine:
        pinned = os.environ.get("FARCOOLER_BASE", "")
        if not re.fullmatch(r"[0-9a-fA-F]{40}", pinned):
            raise SystemExit("lane-gate: engine requires FARCOOLER_BASE as a resolved fold commit")
        if base != pinned:
            raise SystemExit("lane-gate: --base differs from engine FARCOOLER_BASE (the fold base)")
    resolved = subprocess.run(["git", "-C", str(repo), "rev-parse", "--verify", base + "^{commit}"],
                              capture_output=True, text=True)
    if resolved.returncode:
        raise SystemExit(f"lane-gate: missing or invalid base {base}: {resolved.stderr.strip()}")
    ancestor = subprocess.run(["git", "-C", str(repo), "merge-base", "--is-ancestor", resolved.stdout.strip(), "HEAD"],
                              capture_output=True, text=True)
    if ancestor.returncode:
        raise SystemExit(f"lane-gate: base {base} is not an ancestor of candidate HEAD; refusing to plan")
    return resolved.stdout.strip()


def changed_inputs(repo, base, *, enforce_engine=True):
    """The combined branch, index, worktree and untracked diff; retain deletions
    and both sides of renames so moving code into docs cannot hide its impact."""
    def git(*args):
        return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    resolved = validate_base(repo, base, enforce_engine=enforce_engine)
    diff = git("diff", "--no-renames", "--name-status", "-z", resolved)
    untracked = git("ls-files", "--others", "--exclude-standard", "-z")
    for out in (diff, untracked):
        if out.returncode != 0:
            raise SystemExit(f"lane-gate: git failed: {out.stderr.strip()}")
    raw = diff.stdout.split("\0")[:-1]
    entries = set(zip(raw[::2], raw[1::2]))
    entries.update(("A", f) for f in untracked.stdout.split("\0") if f)
    return sorted(entries)


def changed_files(repo, base):
    return sorted({f for _, f in changed_inputs(repo, base)})


# Keep the family mapping for dormant jobs so restoring them only needs the
# switch above. jobs_for filters this mapping and reviewed script users alike.
FAMILY_JOBS = {"rust": {"rust"}, "apple": {"swift", "swift-tests", "ios"},
               "android": {"android"}, "web": {"web"}, "relay": {"relay"}}


def jobs_for(files, site, ios_relevant, commands, families):
    """{job: [paths]}. CI families are the floor except reviewed script users.

    Keep the site/ios inputs in this public API for gate_evidence's canonical
    planner. Unknown scripts and workflows take CI's full fallback too.
    """
    reach = {"wire": [], "doc-comments": []}

    def add(jobs, f):
        for j in set(jobs).intersection(JOBS):
            reach.setdefault(j, [])
            if f not in reach[j]:
                reach[j].append(f)

    from landing_policy import script_users

    for f in files:
        users = script_users(f, commands)
        if users is not None:
            add(users, f)
            continue
        flags = families([f])
        for family, jobs in FAMILY_JOBS.items():
            if flags[family]:
                add(jobs, f)
        if all(flags[k] for k in FAMILY_JOBS):
            add(set(JOBS), f)
        if flags["non_docs"]:
            add({"site", "tunnel"}, f)
    return reach


def rust_proposal(repo, args, chosen, landing_policy):
    """The Rust selection for this gate run: on by default (ov-1278), full when --full-rust says so or the selector cannot map a change."""
    if "rust" not in chosen:
        return {"full": True, "packages": [], "reasons": ["Rust not reached"], "selected_binaries": [], "skipped_binaries": []}
    if args.full_rust:
        return landing_policy.forced_full(repo, load_module, "--full-rust")
    return landing_policy.rust_selection(repo, args.base, load_module)


def write_rust_evidence(logdir, proposal):
    """Every gate run saves which Rust test binaries it selected and skipped (ov-1278), so a red main traces to a skip."""
    import json
    if proposal is not None:
        (pathlib.Path(logdir) / "rust-selection.json").write_text(json.dumps(proposal, indent=2) + "\n")


def rust_impact(repo, inputs):
    """Reuse ov-1116's conservative crate selector without enabling its skips.

    Offline metadata resolves all features/targets, never builds or downloads.
    Missing metadata or selector evidence keeps the full Rust suite.
    """
    if not inputs:
        return "full workspace (no changed input)"
    try:
        shadow = load_module("rust_select", repo / "scripts/rust-select.py")
        metadata = subprocess.run(["cargo", "metadata", "--offline", "--locked",
                                   "--format-version", "1", "--all-features", "--no-deps"],
                                  cwd=repo, capture_output=True, text=True, check=True)
        import json
        packages, reasons, full = shadow.select(repo, json.loads(metadata.stdout), inputs)
        return ("full workspace" if full else ", ".join(packages)) + "; " + "; ".join(reasons)
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as exc:
        return f"full workspace (impact unavailable: {type(exc).__name__})"


# ---------------------------------------------------------------- running


def wait_for_load(limit=20.0, poll=30):
    hl.wait_for_load(limit, poll)


COUNTS = [
    (re.compile(r"Summary \[.*?\]\s+(\d+) tests? run: (\d+) passed"), "nextest", 2),
    (re.compile(r"test result: ok\. (\d+) passed"), "doc/unit", 1),
    (re.compile(r"Test run with (\d+) tests?"), "swift-testing", 1),
    (re.compile(r"Tests\s+(\d+) passed"), "vitest", 1),
    (re.compile(r"UI tests that ran: (\d+) in"), "ui", 1),
    (re.compile(r"^ok\s+\S+\s+[\d.]+s", re.M), "go pkgs", 0),
]


def count_tests(output):
    parts = []
    for rx, label, group in COUNTS:
        found = list(rx.finditer(output))
        if not found:
            continue
        n = len(found) if group == 0 else sum(int(m.group(group)) for m in found)
        parts.append(f"{n} {label}")
    ex = re.findall(r"Executed (\d+) tests?, with (\d+) failures?", output)
    if ex:
        parts.append(f"{ex[-1][0]} xctest")
    if "BUILD SUCCESSFUL" in output:
        parts.append("gradle ok")
    return ", ".join(parts)


def jdk_major(home):
    """The major version of the JDK at `home`, read from its `release` file; 0 when it is not one."""
    try:
        text = (pathlib.Path(home) / "release").read_text()
    except OSError:
        return 0
    m = re.search(r'JAVA_VERSION="(?:1\.)?(\d+)', text)
    return int(m.group(1)) if m else 0


def jdk_candidates():
    """Every JDK home this host has, best-known places first."""
    homes = []
    for prefix in ("/opt/homebrew/opt", "/usr/local/opt"):
        homes += sorted(str(p) for p in pathlib.Path(prefix).glob("openjdk@*/libexec/openjdk.jdk/Contents/Home"))
        homes += sorted(str(p) for p in pathlib.Path(prefix).glob("openjdk@*"))
    try:
        out = subprocess.run(["/usr/libexec/java_home", "-V"], capture_output=True, text=True, timeout=1)
        homes += re.findall(r"\s(/\S.*?/Home)\s*$", out.stderr + out.stdout, re.M)
    except (OSError, subprocess.TimeoutExpired):
        pass
    homes += sorted(str(p) for p in pathlib.Path("/Library/Java/JavaVirtualMachines").glob("*/Contents/Home"))
    homes += sorted(str(p) for p in pathlib.Path("/usr/lib/jvm").glob("*"))
    return homes


def java_home(version, homes=None):
    """A JDK home whose major version is `version`, else the oldest one above it, else "".

    `/usr/libexec/java_home -v 17` is not trusted: on this Mac, with only JDK 11
    installed, it exits 0 and prints the JDK 11 path, so a gradle build ran on
    11 and died (ov-802). Each candidate's own `release` file says what it is.
    """
    found = {}
    for home in jdk_candidates() if homes is None else homes:
        major = jdk_major(home)
        if major and major not in found:
            found[major] = home
    if version in found:
        return found[version]
    newer = sorted(m for m in found if m > version)
    return found[newer[0]] if newer else ""


def node_check(path, major, arch, timeout=1):
    """Check the executable itself, including its architecture and CI version."""
    if not path:
        return False
    try:
        out = subprocess.run([str(path), "-p", "process.versions.node + ' ' + process.arch"],
                             capture_output=True, text=True, timeout=timeout)
        parts = out.stdout.strip().split()
        return out.returncode == 0 and len(parts) == 2 and parts[0].split(".")[0] == str(major) and parts[1] == arch
    except (OSError, subprocess.TimeoutExpired):
        return False


def java_check(home, minimum, timeout=1):
    """Verify the executable works and agrees with its JDK release metadata."""
    major = jdk_major(home)
    if major < minimum:
        return False
    try:
        out = subprocess.run([str(pathlib.Path(home) / "bin/java"), "-version"],
                             capture_output=True, text=True, timeout=timeout)
        match = re.search(r'version "(?:1\.)?(\d+)', out.stderr + out.stdout)
        return out.returncode == 0 and bool(match) and int(match.group(1)) == major
    except (OSError, subprocess.TimeoutExpired):
        return False


def toolchain_preflight(chosen, repo, env, system=None, machine=None, node_candidates=None, jdk_homes=None):
    """Resolve only tools used by selected jobs, before any job starts."""
    system = system or sys.platform
    machine = machine or platform.machine()
    result = {}
    if set(chosen) & {"relay", "site", "web"}:
        major = (repo / ".nvmrc").read_text().strip().lstrip("v")
        arch = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64", "AMD64": "x64"}.get(machine, machine)
        current = shutil.which("node", path=env.get("PATH", ""))
        candidates = [current] if current else []
        if system == "darwin":
            candidates += (node_candidates if node_candidates is not None else
                           sorted((str(p) for p in pathlib.Path.home().glob(".nvm/versions/node/v*/bin/node")), reverse=True) +
                           ["/opt/homebrew/bin/node", "/usr/local/bin/node"])
        deadline = time.monotonic() + 2
        node = None
        for candidate in candidates:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            if node_check(candidate, major, arch, min(1, remaining)):
                node = candidate
                break
        if not node:
            raise ValueError(f"Node {major} for {arch} is required (PATH node: {current or 'missing'}); install a native Node {major} and put its bin directory on PATH (e.g. nvm install {major})")
        result["PATH"] = str(pathlib.Path(node).parent) + os.pathsep + env.get("PATH", "")
        print(f"lane-gate: Node {major} ({arch}): {node}", flush=True)
    if "android" in chosen:
        current = env.get("JAVA_HOME")
        if not current:
            java = shutil.which("java", path=env.get("PATH", ""))
            current = str(pathlib.Path(java).resolve().parent.parent) if java else ""
        homes = [current] if current else []
        homes += jdk_candidates() if jdk_homes is None else jdk_homes
        homes = list(dict.fromkeys(homes))
        # Bound all probes together, including broken executables and duplicate homes.
        deadline = time.monotonic() + 2
        valid = []
        for home in homes:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            if java_check(home, 17, min(0.5, remaining)):
                valid.append(home)
        jdk = current if current in valid else java_home(17, valid)
        if not jdk:
            raise ValueError(f"A working JDK 17 or newer is required (JAVA_HOME/PATH: {current or 'missing'}); install JDK 17 and set JAVA_HOME to its home")
        capture = java_home(21, valid)
        if not capture:
            raise ValueError("A working JDK 21 or newer is required for Android capture tests; install JDK 21 and set JAVA_HOME to its home")
        result["JAVA_HOME"] = jdk
        result["CAPTURE_JDK"] = capture
        print(f"lane-gate: JDK {jdk_major(jdk)}: {jdk}", flush=True)
        print(f"lane-gate: capture JDK {jdk_major(capture)}: {capture}", flush=True)
        sdk = env.get("ANDROID_HOME") or env.get("ANDROID_SDK_ROOT")
        if not sdk and system == "darwin":
            sdk = str(pathlib.Path.home() / "Library/Android/sdk")
        if not sdk or not pathlib.Path(sdk).is_dir():
            raise ValueError(f"Android SDK is missing ({sdk or 'ANDROID_HOME unset'}); install it and set ANDROID_HOME to the SDK directory")
        ci = (repo / ".github/workflows/ci.yml").read_text()
        packages = sorted(set(re.findall(r"'((?:ndk|platforms|build-tools);[^']+)'", ci)))
        if {p.split(";")[0] for p in packages} != {"ndk", "platforms", "build-tools"}:
            raise ValueError("cannot determine Android SDK packages from CI; check .github/workflows/ci.yml")
        missing = [p for p in packages if not (pathlib.Path(sdk) / p.replace(";", "/")).is_dir()]
        if missing:
            raise ValueError("Android SDK is missing CI packages: " + ", ".join(missing) +
                             "; install them with sdkmanager " + " ".join(f"'{p}'" for p in missing))
        result["ANDROID_HOME"] = sdk
        print(f"lane-gate: Android SDK: {sdk}", flush=True)
    return result


def job_env(job):
    """Local stand-ins for what a CI runner's setup actions provide."""
    env = {}
    if job == "android":
        jdk17 = java_home(17)
        if jdk17:
            env["JAVA_HOME"] = jdk17
    return env


def run_step(step, repo, env, logdir, tmp, fail_fast=False, *, quick=False):
    gh_env, gh_path = tmp / "github_env", tmp / "github_path"
    gh_output = tmp / "github_output"
    gh_env.write_text("")
    gh_path.write_text("")
    gh_output.write_text("")
    e = {**env, **step.env, "GITHUB_ENV": str(gh_env), "GITHUB_PATH": str(gh_path), "GITHUB_OUTPUT": str(gh_output)}
    if not quick and os.environ.get("FARCOOLER_GATE_SCCACHE") == "1":
        import gate_sccache
        # Apply last: CI step env and previous GITHUB_ENV writes cannot bypass
        # the gate cache or re-enable incremental compilation (ov-1333).
        e = {k: v for k, v in e.items() if not k.startswith("SCCACHE_")}
        e.update(gate_sccache.environment())
    cwd = repo / step.cwd if step.cwd else repo
    log = logdir / f"{step.job}-{abs(hash(step.run)) % 10**8}.log"
    started = time.time()
    with open(log, "w") as f:
        # The supervisor owns the step's session, including when the gate dies.
        # It also reaps children before returning a failure to fail-fast callers.
        code = process_guard.run(["bash", "-e", "-c", step.run], cwd=cwd, env=e,
                                 stdout=f, stderr=subprocess.STDOUT).returncode
    secs = time.time() - started
    output = log.read_text(errors="replace")
    # What the step left for the ones after it, as GitHub's files do.
    for line in gh_env.read_text().splitlines():
        k, _, v = line.partition("=")
        if k:
            env[k] = v
    for p in gh_path.read_text().splitlines():
        if p:
            env["PATH"] = p + os.pathsep + env["PATH"]
    return code, secs, output, log


NEXTEST_VERSION = re.search(r"cargo-nextest@([\d.]+)", (ROOT / ".github/workflows/ci.yml").read_text())
NEXTEST_HINT = f"cargo install cargo-nextest --locked --version {NEXTEST_VERSION.group(1) if NEXTEST_VERSION else '<the version in ci.yml>'}"


def blocker(step, repo, env):
    """Why `step` cannot run on this host, or "" when it can.

    A missing tool is a named FAIL row, never a crash and never a quiet pass.
    cargo-nextest is the case that matters: `cargo test` is not a stand-in. CI's
    `cargo nextest run --profile ci` runs one process per test, with the
    test-groups in .config/nextest.toml that keep the tmux and file-event tests
    from running beside each other; under `cargo test` a `static Mutex` that
    nextest makes useless would hide the failures nextest finds, and the
    gate would print green for a suite CI can still fail. So it says how to
    install the pinned version and is red until then (ov-802).
    """
    path = env.get("PATH", "")
    cwd = repo / step.cwd if step.cwd else repo
    if not cwd.is_dir():
        return f"working directory {step.cwd or cwd} does not exist (an earlier step should have made it)"
    if re.search(r"\bcargo nextest\b", step.run) and not shutil.which("cargo-nextest", path=path):
        return f"cargo-nextest is not installed; install it with: {NEXTEST_HINT}"
    if re.search(r"(^|\s)\./gradlew\b", step.run):
        home = env.get("JAVA_HOME", "")
        if jdk_major(home) < 17:
            return "gradle needs JDK 17 and this host has none; install it with: brew install openjdk@17"
        if "captureJdk" in step.run and jdk_major(env.get("CAPTURE_JDK", "")) < 21:
            return "the Android capture tests need JDK 21 and this host has none; install it with: brew install openjdk@21"
    for tool, hint in (("go", "brew install go"), ("npm", "install Node"), ("swift", "install Xcode"), ("xcodebuild", "install Xcode"), ("cargo", "install Rust with rustup")):
        if re.search(rf"(^|&&|\|\||[;|(])[ \t]*(?:\./)?{tool}[ \t]", step.run, re.M) and not shutil.which(tool, path=path):
            return f"{tool} is not installed; {hint}"
    return ""


# Known gaps in THIS host's environment, not in the code under test (ov-822). A failed step whose output
# matches one is tagged "[env-gap: NAME]" in its Result cell, and scripts/gate-summary-check.py lets a push
# through when every failure carries a tag it lists. Add one only for a gap the host owner can't close, and add it to
# GAP_NAMES in gate-summary-check.py too. The match is on output, so a step that fails for a gap AND a real reason is
# still waved through: the log named in the summary is where to look.
ENV_GAPS = (
    ("git-lfs-missing", re.compile(r"git-lfs[^\n]*(isn't|is not|not) (on PATH|installed)|'lfs' is not a git command"), re.compile(r"cargo nextest|cargo test")),
    ("wrangler-dry-run-without-dist", re.compile(r"(assets|dist)[^\n]*(does not exist|ENOENT|no such file)|ENOENT[^\n]*dist", re.I), re.compile(r"wrangler deploy --dry-run")),
)


def env_gap(step, output):
    """The name of the known environment gap that explains this failed step, or ""."""
    for name, in_output, in_step in ENV_GAPS:
        if in_step.search(step.run) and in_output.search(output):
            return name
    return ""


DISK_FULL = "the disk is full (no space left on device); free some space and run the gate again"
NO_SPACE = re.compile(r"No space left on device|os error 28\b|ENOSPC")


def is_shallow(repo):
    """True when `repo`'s git dir is shallow. A worktree shares its git dir with every other
    worktree, so a step's `git fetch --depth=1` makes them all shallow (ov-1018)."""
    out = subprocess.run(["git", "-C", str(repo), "rev-parse", "--is-shallow-repository"], capture_output=True, text=True)
    return out.returncode == 0 and out.stdout.strip() == "true"


def run_step_safely(step, repo, env, logdir, tmp, fail_fast=False, *, quick=False):
    """(result, seconds, counts, ok, log, output) for one step; never raises.

    A tool the host lacks, a directory a failed step never made, or anything
    else this script trips over becomes that step's FAIL row, so the summary
    table still prints for every step that did run (ov-802)."""
    reason = blocker(step, repo, {**env, **step.env})
    if reason:
        return f"FAIL: {reason}", 0.0, "", False, None, reason
    was_shallow = is_shallow(repo)
    try:
        code, secs, output, log = run_step(step, repo, env, logdir, tmp, fail_fast, quick=quick)
    except Exception as e:  # noqa: BLE001 -- any crash is this step's failure
        reason = DISK_FULL if hl.disk_full(e) else f"lane-gate could not run it: {type(e).__name__}: {e}"
        return f"FAIL: {reason}", 0.0, "", False, None, reason
    if not was_shallow and is_shallow(repo):
        # Never leave the shared repository shallow: it breaks every other worktree and lane.
        return (f"FAIL: this step made the shared git repository shallow (a `git fetch --depth` or `--shallow-since`); "
                f"repair with `git fetch --unshallow`, and fetch without a depth", secs, count_tests(output), False, log, output)
    result = "pass" if code == 0 else f"FAIL (exit {code})"
    gap = "" if code == 0 else env_gap(step, output)
    if gap:
        result += f" [env-gap: {gap}]"
    if code != 0 and NO_SPACE.search(output):
        result += "; the disk is full (\"No space left on device\" in its output)"
    flaky_lines = flaky_notes(output)
    if flaky_lines:
        result += f"; FLAKY x{len(flaky_lines)} (rerun passed, listed below)"
        FLAKY_LINES.extend(flaky_lines)
    notes = "" if "--self-test" in step.run else leak_notes(output)  # a self-test prints notes on purpose
    if notes:
        result += f"; {notes}"
    if code != 0 and "--self-test" not in step.run and LEAK_ONLY.search(output):
        result += f"; {LEAK_ONLY_RESULT}"
    return result, secs, count_tests(output), code == 0, log, output


FLAKY_LINE = re.compile(r"^FLAKY: .+$", re.M)
FLAKY_LINES = []  # every FLAKY line this run's steps printed (scripts/gate-flaky.py), for the summary


def flaky_notes(output):
    """The `FLAKY: <binary> <test>: first Ns (failed), rerun Ns (passed)` lines a step printed (ov-1285)."""
    return FLAKY_LINE.findall(output)


# test-leak-check's line for a command that passed and still failed on what it left behind.
LEAK_ONLY = re.compile(r"^test-leak-check: FAILED on leftovers alone", re.M)
LEAK_ONLY_RESULT = ("failed by test-leak-check alone: the tests passed but left files behind (named in the log); "
                    "a FLAKY rerun did not fail this")


LEAK_NOTE = re.compile(r"test-leak-check: note: (\d+) new (entries|plists) appeared")


def leak_notes(output):
    """What test-leak-check let pass because this Mac is shared, for the Result column.

    It cannot say whose they are: a sibling lane's Swift tests leave the same
    UUID-named folders. So the count is shown rather than dropped, and
    --strict-leaks (on a quiet Mac) turns it back into a failure."""
    found = LEAK_NOTE.findall(output)
    if not found:
        return ""
    total = sum(int(n) for n, _ in found)
    return f"leak note: {total} unattributed new temp/plist entries (siblings or this lane; see the log, or rerun with --strict-leaks)"


def base_env(repo, tmp, ctx, strict_leaks=False):
    env = dict(os.environ)
    # A gate launched inside an agent pane must not route fixture hooks to
    # that pane's real workflow socket. Tests can still set their own socket.
    env.pop("FARCOOLER_NATIVE_HOOK_SOCKET", None)
    # CI=true is for the tests' sake; the Mac is still shared with sibling lanes,
    # whose UUID-named leftovers land in the same system temp folder as this
    # lane's. test-leak-check makes those a note, shown in the Result column,
    # unless the lane asks for strict (ov-802).
    env.pop("FC_LEAK_STRICT", None)
    env["FC_LEAK_SHARED"] = "1"
    if strict_leaks:
        env["FC_LEAK_STRICT"] = "1"
    env["PATH"] = os.path.expanduser("~/.cargo/bin") + os.pathsep + env.get("PATH", "")
    env.update({"RUNNER_TEMP": str(tmp), "RUNNER_OS": "macOS" if sys.platform == "darwin" else "Linux",
                "GITHUB_SHA": ctx["github.sha"], "GITHUB_WORKSPACE": str(repo), "CI": "true"})
    return env


def make_ctx(repo, tmp, base):
    sha = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    return {"runner.temp": str(tmp), "github.sha": sha, "matrix.os": "local", "base": base,
            "steps.jdk21.outputs.path": "", "runner.os": "macOS", "runner.arch": "ARM64",
            # The local gate runs the Android checks itself; model CI's join as successful.
            "needs.changes.result": "success", "needs.changes.outputs.android": "true",
            "needs.android-build.result": "success", "needs.android-ui.result": "success"}


def md(cell):
    return cell.replace("|", "\\|").replace("`", "'")


def changed_rust_packages(repo, files, env):
    metadata = subprocess.check_output(["cargo", "metadata", "--locked", "--no-deps",
                                        "--format-version", "1"], cwd=repo, env=env, text=True)
    metadata = json.loads(metadata)
    members = set(metadata["workspace_members"])
    roots = {p["name"]: pathlib.Path(p["manifest_path"]).parent.relative_to(repo)
             for p in metadata["packages"] if p["id"] in members}
    # Prefer the innermost crate if the workspace has nested members.
    by_depth = sorted(roots, key=lambda name: len(roots[name].parts), reverse=True)
    packages, shared = set(), []
    for file in files:
        path = pathlib.Path(file)
        owner = next((name for name in by_depth if roots[name] in path.parents), None)
        if owner:
            packages.add(owner)
        else:
            shared.append(repo / path)
    if shared:
        # Some test modules live in test/ and are included by workspace crates.
        selector = load_module("rust_select", repo / "scripts/rust-select.py")
        includes = selector.includes(repo, roots)
        for path in shared:
            packages.update(includes.get(path.resolve(), ()))
    return packages


def check_clippy(args):
    import landing_policy

    started = time.monotonic()
    landing_policy.readonly_git(os.environ)
    repo = pathlib.Path(args.worktree).resolve()
    files = [path for path in changed_files(repo, args.base) if path.endswith(".rs")]
    if not files:
        print("lane-gate: Clippy skipped (no Rust files changed)")
        return 0
    tmp = pathlib.Path(os.environ.get("FARCOOLER_SCRATCH") or tempfile.gettempdir())
    ctx = make_ctx(repo, tmp, args.base)
    env = base_env(repo, tmp, ctx)
    env.update(hl.lean_cargo_env(repo))
    env.setdefault("CARGO_BUILD_JOBS", "4")
    if scratch := os.environ.get("FARCOOLER_SCRATCH"):
        env.setdefault("CARGO_TARGET_DIR", str(pathlib.Path(scratch) / "target"))
    packages = changed_rust_packages(repo, files, env)
    if not packages:
        print("lane-gate: Clippy skipped (no changed Rust files belong to a current workspace crate)")
        return 0

    workflow = {"ci": (repo / ".github/workflows/ci.yml").read_text()}
    steps = landing_policy.clippy_steps(steps_for("rust", workflow, ctx))
    commands = []
    workspace_steps = 0
    for step in steps:
        argv = shlex.split(step.run)
        if argv[2:3] == ["--workspace"]:
            workspace_steps += 1
            scope = [arg for name in sorted(packages) for arg in ("-p", name)]
            argv[2:3] = scope
        elif argv[2:3] == ["-p"] and len(argv) >= 4:
            if argv[3] not in packages:
                continue
        else:
            raise ValueError(f"cannot scope the landing Clippy command: {step.run.strip()}")
        commands.append((step, argv))
    if workspace_steps != 1:
        raise ValueError("expected exactly one workspace Clippy command in the landing plan")

    locked = hl.lock_wanted(args.no_lock)
    with (machine_lock(repo, "pre-review Clippy") if locked and not args.dry_run else contextlib.nullcontext()):
        for step, argv in commands:
            print(f"  {'plan' if args.dry_run else 'run '} {shlex.join(argv)}", flush=True)
            if not args.dry_run:
                rc = subprocess.run(argv, cwd=repo / (step.cwd or "."), env={**env, **step.env}).returncode
                if rc:
                    print(f"lane-gate: Clippy failed after {time.monotonic() - started:.2f}s (exit {rc})", flush=True)
                    return rc if rc > 0 else 128 - rc
    if not args.dry_run:
        print(f"lane-gate: Clippy passed in {time.monotonic() - started:.2f}s", flush=True)
    return 0


def main(argv):
    ap = argparse.ArgumentParser(description="Run the CI jobs a change reaches.")
    ap.add_argument("--full-rust", action="store_true", help="run the whole Rust suite even when the change only reaches some crates, plain or --landing (ov-1268)")
    ap.add_argument("--landing", action="store_true", help="local landing: parallel families, CI retains release bundle proof")
    ap.add_argument("--workers", type=int, default=4, choices=range(1, 5), help="maximum concurrent landing families (default 4)")
    ap.add_argument("--base", default=os.environ.get("FARCOOLER_BASE") or "origin/main",
                    help="combined diff base (default: engine FARCOOLER_BASE, else origin/main)")
    ap.add_argument("--worktree", default=str(ROOT), help="the checkout to gate (default: this one)")
    ap.add_argument("--dry-run", action="store_true", help="print the plan; run nothing")
    ap.add_argument("--only", default="", help="comma-separated jobs to run (default: every job the diff reaches)")
    ap.add_argument("--skip", default="", help="comma-separated jobs to leave out")
    ap.add_argument("--log-dir", default="", help="where each step's full output goes (default: a new temp dir)")
    ap.add_argument("--no-load-wait", action="store_true", help="do not wait for the load average to fall")
    ap.add_argument("--release-between-jobs", action="store_true", help="queue again for each heavy job instead of holding the lock for the whole gate")
    ap.add_argument("--no-lock", action="store_true", help="skip the machine-wide heavy-job lock (it is off already when CI is set)")
    ap.add_argument("--strict-leaks", action="store_true", help="a new system temp entry or plist fails the run, even though sibling lanes share this Mac")
    ap.add_argument("--keep-target", action="store_true", help="keep the worktree's target/ after a fully green gate (by default a lane worktree's is removed then)")
    ap.add_argument("--fail-fast", action="store_true", help="stop at the first failed step (for landing gates)")
    review = ap.add_mutually_exclusive_group()
    review.add_argument("--quick-only", action="store_true", help="run just the build-free landing checks before review")
    review.add_argument("--clippy-only", action="store_true", help="run landing Clippy commands on changed workspace crates before review")
    ap.add_argument("--wait-for-unlock", action="store_true", help="wait for an unlocked screen before Mac builds")
    ap.add_argument("--disk-preflight", action="store_true", help="landing disk admission only; no builds or lock wait")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args(argv)
    if args.quick_only:
        args.landing = args.fail_fast = True
    if args.self_test:
        return self_test()
    hl.survive_dead_output()  # a waiting gate outlives the terminal or pipe that started it (ov-839)
    try:
        if args.clippy_only:
            try:
                return check_clippy(args)
            except (ValueError, subprocess.CalledProcessError) as e:
                print(f"lane-gate: Clippy planning failed: {e}", file=sys.stderr)
                return 1
        return gate(args)
    except OSError as e:
        if not hl.disk_full(e):
            raise
        print(f"lane-gate: FAIL: {DISK_FULL}\n\nlane-gate: FAILED", flush=True)
        return 1


def gate(args):
    import gate_disk
    if getattr(args, "landing", False):
        # Planning also reads Git before any worker starts. Do not let those
        # reads refresh the protocol build stamp's watched index (ov-1185).
        import landing_policy
        landing_policy.readonly_git(os.environ)
    repo = pathlib.Path(args.worktree).resolve()
    validate_base(repo, args.base)
    if args.landing and not args.quick_only:
        args.base = landing_policy.fold_base(repo, args.base)
    workflows = {"ci": (repo / ".github/workflows/ci.yml").read_text(),
                 "ios-ui-build": (repo / ".github/actions/ios-ui-build/action.yml").read_text()}
    # Use a placeholder while selecting families. Even gettempdir() probes
    # capacity by creating and unlinking a file; defer it until after admission.
    tmp = repo / ".lane-gate-plan"
    ctx = make_ctx(repo, tmp, args.base)
    changes = load_module("ci_changes", repo / "scripts" / "ci-changes.py")
    ios_plan = load_module("ios_ui_plan", repo / "scripts" / "ios-ui-plan.py")
    # Admission checked the supplied engine base before consulting fold evidence.
    inputs = changed_inputs(repo, args.base, enforce_engine=False)
    files = sorted({f for _, f in inputs})

    plans = {j: steps_for(j, workflows, ctx) for j in JOBS}
    import landing_policy
    landing_policy.workflow_checks(plans, files, Step)
    commands = {j: "\n".join(s.run for s in plans[j] if not s.skip) for j in JOBS}
    reach = jobs_for(files, changes.SITE, lambda f: bool(ios_plan.RELEVANT.match(f)), commands, changes.families)
    only = {j for j in args.only.split(",") if j}
    skip = {j for j in args.skip.split(",") if j}
    for j in only | skip:
        if j not in JOBS:
            raise SystemExit(f"lane-gate: no job {j}; jobs are {', '.join(JOBS)}")
    chosen = [j for j in JOBS if j in reach and (not only or j in only) and j not in skip]

    if args.landing and not args.dry_run and not args.quick_only:
        try:
            gate_disk.admit(repo, chosen)
        except gate_disk.ResourceRefusal as e:
            print(f"lane-gate: resource hold: {e}", flush=True)
            return gate_disk.RESOURCE_REFUSAL
    if args.disk_preflight:
        return 0
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="lane-gate-", dir=os.environ.get("FARCOOLER_SCRATCH") or None))
    ctx = make_ctx(repo, tmp, args.base)
    plans = {j: steps_for(j, workflows, ctx) for j in JOBS}
    landing_policy.workflow_checks(plans, files, Step)

    quick = {}
    if args.landing:
        landing_policy.apply_local(plans)
        # Review is read-only and expects the runner's pinned typeshare to be
        # installed. Landing can still install it on a cold runner as before.
        typeshare = shutil.which("typeshare", path=os.path.expanduser("~/.cargo/bin") + os.pathsep + os.environ.get("PATH", ""))
        ready = False
        if typeshare and not args.quick_only and not args.dry_run:
            version = subprocess.run([typeshare, "--version"], capture_output=True, text=True)
            ready = version.returncode == 0 and version.stdout.strip() == "typeshare 1.13.4"
        quick, plans = landing_policy.split_quick(
            plans, chosen, args.base, Step, typeshare_ready=ready or args.quick_only or args.dry_run,
            review=args.quick_only)

        if not args.quick_only and "swift-tests" in chosen and any(
                path in {"apps/macos/test-floor.txt", "apps/shared/AgentKit/test-floor.txt"} for path in files):
            quick["swift-tests"].insert(0, Step("swift-tests", "Swift test floors",
                f"./scripts/test-floor-check.py --no-drop --base {shlex.quote(args.base)}\n"))
        if not args.quick_only and "wire" in chosen and "scripts/daemon-layers-counts.txt" in files:
            quick["wire"].append(Step("wire", "Daemon counts against fold base",
                f"./scripts/daemon-layers.py --counts-not-grown {shlex.quote(args.base)}\n"))

    # --only (or --skip) leaves out jobs the diff reaches. Say so here, and again in the summary, which is
    # what gets pasted into a report: a summary that reads "all steps passed" must not stand for a gate it skipped.
    left_out = [j for j in JOBS if j in reach and j not in chosen]
    partial = bool(left_out) and bool(only or skip)
    if not args.quick_only:
        if partial:
            print(f"lane-gate: PARTIAL GATE: --only/--skip leaves out {', '.join(left_out)}, which this diff reaches")
        print(f"lane-gate: {len(files)} changed file(s) against {args.base}; jobs: {', '.join(chosen) or 'none'}")
        for j in chosen:
            why = reach[j][:3]
            more = f" and {len(reach[j]) - 3} more" if len(reach[j]) > 3 else ""
            print(f"  {j}: {', '.join(why) if why else 'always'}{more}")
        if not any(j in HEAVY for j in chosen):
            print("lane-gate: no builds selected")
    if args.dry_run:
        if not args.quick_only:
            prepare_build_plan(repo, args, chosen, plans, inputs, ctx, workflows)
        shutil.rmtree(tmp, ignore_errors=True)
        phases = [("quick checks", quick)] if quick else []
        if not args.quick_only:
            phases.append(("", plans))
        for phase, phase_plans in phases:
            if phase:
                print(f"\n{phase}:")
            for j in chosen:
                if not phase_plans[j]:
                    continue
                print(f"\n[{j}]")
                for s in phase_plans[j]:
                    where = f" (in {s.cwd})" if s.cwd else ""
                    print(f"  {'SKIP' if s.skip else 'run '} {s.label()}{where}" + (f"  -- {s.skip}" if s.skip else ""))
        return 0

    managed_logs = os.environ.get("FARCOOLER_LANE_GATE_LOG_DIR")
    log_path = args.log_dir or managed_logs
    logdir = pathlib.Path(log_path) if log_path else pathlib.Path(tempfile.mkdtemp(
        prefix="lane-gate-logs-", dir=os.environ.get("FARCOOLER_SCRATCH") or None))
    logdir.mkdir(parents=True, exist_ok=True)
    tracked_before = tracked_state(repo)
    rows, failed = [], True  # until run_jobs says otherwise: an exception is a failure
    try:
        failed = run_quick(quick, rows, repo, tmp, ctx, logdir, args)
        if not failed and not args.quick_only:
            try:
                proposal = prepare_build_plan(repo, args, chosen, plans, inputs, ctx, workflows)
            except ValueError as e:
                rows.append(("lane-gate", "toolchain or build planning", f"FAIL: {e}", "", ""))
                failed = True
            else:
                write_rust_evidence(logdir, proposal)
                failed = run_jobs(chosen, plans, rows, repo, tmp, ctx, logdir, args)
        row = tracked_change_row(tracked_before, repo)
        if row:
            rows.append(row)
            if args.quick_only:
                print(row[2], flush=True)
            failed = True
    except gate_disk.ResourceRefusal as e:
        print(f"lane-gate: resource hold: {e}", flush=True)
        return gate_disk.RESOURCE_REFUSAL
    except BaseException as e:  # an interrupt or a bug still leaves a table of what ran
        full = hl.disk_full(e)  # a full disk is a named row and a red gate, not a traceback
        rows.append(("lane-gate", "(the gate itself)", f"FAIL: {DISK_FULL if full else f'{type(e).__name__}: {e}'}", "", ""))
        failed = True
        if not full:
            raise
    finally:
        try:
            if not args.quick_only:
                print_summary(rows, repo, args.base, logdir, failed, left_out if partial else [], summary_path(repo))
            elif not failed:
                print("lane-gate: quick checks passed", flush=True)
        except OSError as e:  # the table is on screen; only the saved copy needs room
            print(f"lane-gate: could not save the summary file: {e.strerror or e}", flush=True)
        shutil.rmtree(tmp, ignore_errors=True)
    if not failed and not partial and not args.keep_target and not args.landing and not args.dry_run:
        clean_target_after_pass(repo)
    return 1 if failed else 0


def prepare_build_plan(repo, args, chosen, plans, inputs, ctx, workflows):
    if not args.dry_run:
        args.toolchain_env = toolchain_preflight(chosen, repo, os.environ)
        if "CAPTURE_JDK" in args.toolchain_env:
            ctx["steps.jdk21.outputs.path"] = args.toolchain_env["CAPTURE_JDK"]
            plans["android"] = steps_for("android", workflows, ctx)
    import landing_policy
    proposal = rust_proposal(repo, args, chosen, landing_policy)
    for step in plans["rust"] if "rust" in chosen else ():
        if not step.skip:
            landing_policy.apply_rust("rust", step, proposal)
    if args.landing:
        print("lane-gate: local landing Rust selection: " + "; ".join(proposal["reasons"]))
        print(f"lane-gate: landing families: {landing_policy.families(chosen)}; workers: {args.workers}")

    if "rust" in chosen:
        print(f"lane-gate: Rust impact: {rust_impact(repo, inputs)}")
        if proposal is None:
            print("lane-gate: Rust coverage: full suite (selection unavailable)")
        elif proposal["full"]:
            print("lane-gate: Rust coverage: full suite (" + "; ".join(proposal["reasons"]) + ")")
        elif not proposal["packages"]:
            print(f"lane-gate: Rust coverage: no tests selected ({'; '.join(proposal['reasons'])}); "
                  f"{len(proposal['skipped_binaries'])} test binaries skipped; CI on main runs the full suite")
        else:
            print(f"lane-gate: Rust coverage: nextest runs only {', '.join(proposal['packages'])}; "
                  f"{len(proposal['skipped_binaries'])} test binaries skipped (rust-selection.json); CI on main runs the full suite (ov-1278)")
    return proposal


def tracked_state(repo):
    """{path: content hash} for every tracked file that differs from HEAD (a deleted file maps to "deleted")."""
    out = subprocess.run(["git", "-C", str(repo), "ls-files", "-m", "-d", "-z"], capture_output=True, text=True).stdout
    state = {}
    for path in sorted(set(p for p in out.split("\0") if p)):
        full = pathlib.Path(repo) / path
        state[path] = subprocess.run(["git", "-C", str(repo), "hash-object", "--", path], capture_output=True, text=True).stdout.strip() if full.exists() else "deleted"
    return state


def flaky_env(logdir):
    """The env that sends flaky records beside the gate's logs, never into the tree being gated (ov-1295)."""
    return {"GATE_FLAKY_LOG": str(pathlib.Path(logdir) / "flaky-log.tsv")}


def tracked_change_row(before, repo):
    """The FAIL row for the end-of-gate check, or None when no tracked file changed during the run (ov-1295)."""
    changed = changed_tracked(before, tracked_state(repo))
    if not changed:
        return None
    return ("lane-gate", "tracked files unchanged", "FAIL: the gate changed tracked file(s): " + ", ".join(changed), "", "")


def changed_tracked(before, after):
    """The tracked files a run changed: a gate must leave every one as it found it (ov-1295)."""
    return sorted(p for p in set(before) | set(after) if before.get(p) != after.get(p))


def clean_target_after_pass(repo, say=print):
    """A fully green gate means the lane is done: its target/ (several GB) goes, so a finished lane does not hold the disk (ov-837).
    Only a linked worktree's, never the main checkout's, and the next build in it starts cold."""
    target = pathlib.Path(repo) / "target"
    if target.is_dir() and hl.lean_wanted(repo):
        if target.is_symlink():  # the link may point at a folder somebody else owns: drop the link, never follow it
            target.unlink()
            say(f"lane-gate: {target} was a symlink; removed the link and left what it points to (--keep-target keeps the link)", flush=True)
            return
        shutil.rmtree(target, ignore_errors=True)
        say(f"lane-gate: removed {target} (the gate passed; --keep-target keeps it)", flush=True)


def run_quick(quick, rows, repo, tmp, ctx, logdir, args):
    import copy

    settings = copy.copy(args)
    settings.no_load_wait = True
    for job, steps in quick.items():
        if not steps:
            continue
        job_tmp = tmp / ("quick-" + job)
        job_tmp.mkdir()
        if run_one_job(job, quick, rows, repo, job_tmp, ctx, logdir, settings, quick=True):
            return True
    return False


def run_jobs(chosen, plans, rows, repo, tmp, ctx, logdir, args):
    """Run every chosen job's steps, appending a row per step to `rows`. True if any failed."""
    failed = False
    heavy = [j for j in chosen if j in HEAVY] and hl.lock_wanted(getattr(args, "no_lock", False))
    between = getattr(args, "release_between_jobs", False)
    if getattr(args, "wait_for_unlock", False):
        if {"swift-tests", "swift"} & set(chosen):
            result = process_guard.run([str(repo / "scripts/wait-for-unlock")], cwd=repo)
            if result.returncode:
                rows.append(("landing", "wait-for-unlock", "FAIL: the screen stayed locked", "", ""))
                return True
        if heavy and not args.no_load_wait and not os.environ.get(hl.HELD_ENV):
            hl.wait_for_load(float(os.environ.get("HEAVY_LOAD_LIMIT", hl.LOAD_LIMIT)), load=hl.load5)
    cache_session = contextlib.nullcontext()
    if os.environ.get("FARCOOLER_GATE_SCCACHE") == "1":
        import gate_sccache
        if between:
            raise ValueError("sccache requires holding the heavy lock across jobs")
        cache_session = gate_sccache.session(logdir)
    # By default one place in line covers all of this gate's heavy jobs, so gates finish one after
    # another, oldest first; releasing between jobs made nine gates each take nine times as long (ov-836).
    # Always acquire heavy before cache. Reversing the order can deadlock gates.
    with (machine_lock(repo, "gate: " + ", ".join(j for j in chosen if j in HEAVY)) if heavy and not between else contextlib.nullcontext()), cache_session:
        if getattr(args, "landing", False):
            import landing_policy
            import gate_disk
            gate_disk.admit(repo, chosen)
            if between:
                raise ValueError("--landing cannot release the gate lock between parallel jobs")
            if any(j in HEAVY for j in chosen) and not args.no_load_wait:
                wait_for_load()
            # Wait once before admission, not once per family: our own workers
            # raise load and must not make later families wait on this gate.
            admitted = copy.copy(args)
            admitted.no_load_wait = True
            return landing_policy.run(chosen, plans, rows, repo, tmp, ctx, logdir, admitted, run_one_job)
        for j in chosen:
            locked = bool(heavy) and between and j in HEAVY
            with (machine_lock(repo, j) if locked else contextlib.nullcontext()):
                failed = run_one_job(j, plans, rows, repo, tmp, ctx, logdir, args) or failed
            if failed and getattr(args, "fail_fast", False):
                break
    if "ios" in chosen:
        rows.append(("ios", "iOS UI smoke", "not run here: use scripts/ios-ui-tests.sh", "", ""))
    return failed


def at_job_temp(step, planned, tmp):
    """`step` with the plan's ${{ runner.temp }} moved to this job's RUNNER_TEMP.

    The plan fills the expression in before --landing gives each job its own
    folder, while a command's $RUNNER_TEMP names that folder. Without this, one
    step writes where the next doesn't look (ov-1508)."""
    if not planned or planned == str(tmp):
        return step
    def move(text):
        return text.replace(planned, str(tmp))
    moved = copy.copy(step)
    moved.run, moved.env = move(step.run), {k: move(v) for k, v in step.env.items()}
    return moved


def run_one_job(j, plans, rows, repo, tmp, ctx, logdir, args, *, quick=False):
    if getattr(args, "landing", False):
        import landing_policy
    failed = False
    if j in HEAVY and not args.no_load_wait:
        wait_for_load()
    env = base_env(repo, tmp, ctx, args.strict_leaks)
    selected = getattr(args, "toolchain_env", None)
    if not quick:
        env.update(selected if selected is not None else job_env(j))
    if selected and "PATH" in selected:
        env["PATH"] = os.path.expanduser("~/.cargo/bin") + os.pathsep + env["PATH"]
    if getattr(args, "landing", False):
        env["GATE_DISK_REPO"] = str(repo)
        landing_policy.budget_worker(env, args.workers)
        # Apple/Android also build host Rust binaries in this target. Mixing
        # debug-info levels replaces shared outputs and defeats the handoff.
        env.update(hl.lean_cargo_env(repo))
    elif j in {"rust", "rust-lints"}:
        env.update(hl.prepare_lane_build(repo))
    if j == "android" and not quick and ctx["steps.jdk21.outputs.path"]:
        env["CAPTURE_JDK"] = ctx["steps.jdk21.outputs.path"]
    env.update(flaky_env(logdir))
    if not getattr(args, "quick_only", False):
        print(f"\n[{j}]", flush=True)
    for s in plans[j]:
        stop_event = getattr(args, "stop_event", None)
        if stop_event and stop_event.is_set():
            break
        started = time.monotonic()
        if s.skip:
            rows.append((j, s.label(), f"skipped: {s.skip}", "", ""))
            if getattr(args, "landing", False):
                landing_policy.record_timing(logdir, j, s, f"skipped: {s.skip}", started, started)
            print(f"  skip {s.label()}  ({s.skip})")
            continue
        if not getattr(args, "quick_only", False):
            print(f"  run  {s.label()}", flush=True)
        # `env` itself, not a copy: what a step writes to $GITHUB_ENV (the
        # swift job's APP_NAME) is read back into it for the steps after
        # (ov-812). The step's own `env:` is laid over it inside run_step.
        result, secs, counts, ok, log, output = run_step_safely(
            at_job_temp(s, ctx.get("runner.temp"), tmp), repo, env, logdir, tmp,
            getattr(args, "fail_fast", False), quick=quick)
        rows.append((j, s.label(), result, f"{secs:.0f}", counts))
        if getattr(args, "landing", False):
            landing_policy.record_timing(logdir, j, s, result, started, time.monotonic())
        if not ok:
            if getattr(args, "quick_only", False):
                print(f"  run  {s.label()}", flush=True)
            failed = True
            if stop_event:
                stop_event.set()
            if log is None:
                print(f"  FAILED before it ran: {output}")
            else:
                tail = "\n".join(output.splitlines()[-15:])
                print(f"  FAILED, log {log}\n" + "\n".join("    " + l for l in tail.splitlines()))
            if getattr(args, "fail_fast", False):
                break
    return failed


SUMMARY_NAME = "lane-gate-summary.txt"
FAIL_GAP = re.compile(r"\[env-gap: ([a-z0-9-]+)\]")


def summary_path(repo):
    """Where `repo`'s last gate summary lives: inside its own git dir, so each worktree has one (ov-822)."""
    out = subprocess.run(["git", "-C", str(repo), "rev-parse", "--absolute-git-dir"], capture_output=True, text=True).stdout.strip()
    return pathlib.Path(out) / SUMMARY_NAME if out else None


def print_summary(rows, repo, base, logdir, failed, left_out=(), write_to=None):
    """Print the summary table and, given `write_to`, save it there with the full HEAD sha it gated.

    The file opens with `key: value` lines scripts/gate-summary-check.py reads: head, verdict (ok, partial or
    failed; partial wins over failed) and a `failed-step:` line per failed row with the env gap it matched."""
    sha = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    verdict = "partial" if left_out else "failed" if failed else "ok"
    lines = ["## lane-gate summary" + (" (PARTIAL)" if left_out else ""), ""]
    lines += [f"Branch HEAD {sha[:9]} against {base}; logs in {logdir}", ""]
    lines += ["| Job | Command | Result | Secs | Tests |", "| --- | --- | --- | --- | --- |"]
    lines += ["| " + " | ".join(md(c) for c in r) + " |" for r in rows]
    if FLAKY_LINES:
        lines += ["", "### FLAKY tests (each failed in the main run and passed alone on one rerun; the orchestrator files a ticket per line; the same rows are in flaky-log.tsv in the gate's log directory)", ""]
        lines += [f"- {line}" for line in FLAKY_LINES]
    note = f" (PARTIAL, NOT A FULL GATE: {', '.join(left_out)} not run by --only/--skip)" if left_out else ""
    if failed:
        last = "lane-gate: FAILED" + note
    elif left_out:
        last = f"lane-gate: PARTIAL, NOT A FULL GATE: {', '.join(left_out)} not run (--only/--skip); the steps that ran passed"
    else:
        last = "lane-gate: all steps passed"
    print("\n".join(lines) + "\n\n" + last, flush=True)
    if write_to:
        head = ["lane-gate-summary v1", f"head: {sha}", f"verdict: {verdict}"]
        for r in rows:
            if str(r[2]).startswith("FAIL"):
                m = FAIL_GAP.search(str(r[2]))
                head.append(f"failed-step: {r[0]} | {md(r[1])} | gap={m.group(1) if m else 'none'}")
        pathlib.Path(write_to).write_text("\n".join(head) + "\n\n" + "\n".join(lines) + "\n\n" + last + "\n")


# ---------------------------------------------------------------- self-test


def self_test():
    if not os.environ.get("LANE_GATE_TEST_FIXTURE"):
        fixture = load_module("gate_test_fixture", ROOT / "scripts/gate-test-fixture.py")
        return fixture.run(ROOT)
    from unittest.mock import patch

    if subprocess.call([sys.executable, str(ROOT / "scripts/process_guard_test.py")]):
        return 1

    # An outer scripts/heavy owns the machine queue, not these scratch queues.
    # Restore its marker afterward; production nested gates must still bypass it.
    with patch.dict(os.environ):
        os.environ.pop(hl.HELD_ENV, None)
        return _self_test()


def _self_test():
    global run_jobs, clean_target_after_pass
    import contextlib
    import io
    failures = []

    def expect(what, got, want):
        if got != want:
            failures.append(f"{what}: got {got!r}, want {want!r}")

    text = (ROOT / ".github/workflows/ci.yml").read_text()
    changes = load_module("ci_changes", ROOT / "scripts" / "ci-changes.py")
    ios_plan = load_module("ios_ui_plan", ROOT / "scripts" / "ios-ui-plan.py")
    ios_rel = lambda f: bool(ios_plan.RELEVANT.match(f))
    from unittest import mock
    with tempfile.TemporaryDirectory() as t, mock.patch.object(sys.modules[__name__], "jdk_candidates", side_effect=AssertionError("unexpected JDK discovery")):
        ctx = make_ctx(ROOT, pathlib.Path(t), "origin/main")
    expect("planning defers JDK discovery to preflight", ctx["steps.jdk21.outputs.path"], "")
    ctx["steps.jdk21.outputs.path"] = ctx["steps.jdk21.outputs.path"] or "/jdk21"
    wf = {"ci": text, "ios-ui-build": (ROOT / ".github/actions/ios-ui-build/action.yml").read_text()}

    # A job added to ci.yml must be added here, or the script quietly under-gates.
    for job in job_ids(text):
        known = job in CI_JOB_ALIASES or job in CI_JOBS_NOT_RUN
        expect(f"ci.yml job {job} is known to lane-gate", known, True)
    for job in set(CI_JOB_ALIASES) | set(CI_JOBS_NOT_RUN):
        expect(f"lane-gate's {job} is still in ci.yml", job in job_ids(text), True)

    # Keep the dormant mobile recipes testable without selecting or running them.
    plans = {j: steps_for(j, wf, ctx) for j in ALL_JOBS}
    for j in JOBS:
        expect(f"{j} has steps", len([s for s in plans[j] if not s.skip]) > 0, True)

    def has(job, needle):
        return any(needle in s.run and not s.skip for s in plans[job])

    # The wrappers and the full, unfiltered suites, as CI runs them.
    for job, needle in [
        ("wire", "./scripts/proto-lint.py --channel canary"),
        ("wire", "./scripts/copy-lint.py"),
        ("wire", "./scripts/test-leak-check.py --lint"),
        ("wire", "./scripts/daemon-layers.py --self-test"),
        ("wire", "./scripts/daemon-layers.py\n"),
        ("wire", "./scripts/daemon-layers.py --counts-not-grown FETCH_HEAD"),
        ("rust", "./scripts/test-leak-check.py -- ./scripts/tmux-leak-check.py -- python3 scripts/gate-flaky.py run -- python3 scripts/quarantine.py run -- cargo nextest run --profile gate --no-fail-fast --archive-file target/rust-tests.tar.zst"),
        ("rust", "./scripts/rust-archive.sh target/rust-tests.tar.zst"),
        ("rust", "cargo clippy --workspace --all-targets -- -D warnings"),
        ("rust", "cargo test --workspace --doc"),
        ("swift-tests", "./scripts/macos-test-wrapper-test.sh"),
        ("swift-tests", "./apps/macos/test.sh"),
        ("swift", "apps/macos/build-app.sh"),
        ("swift", "python3 scripts/macos-bundle-native-test.py"),
        ("android", "./gradlew testInstrumentedUnitTest"),
        ("android", "-Pfarcooler.captures"),
        ("relay", "npm test"),
        ("site", "npm test"),
        ("web", "npm test"),
        ("tunnel", "go test -count=1 ./..."),
        ("ios", "./scripts/generator-test.sh"),
        ("ios", "./scripts/ios-ui-shards.py --check"),
        ("doc-comments", "--base origin/main --head HEAD"),
    ]:
        expect(f"{job} runs {needle}", has(job, needle), True)
    expect("local gate runs one full Rust workspace suite", sum(
        "cargo nextest run --profile gate --no-fail-fast --archive-file" in s.run and not s.skip
        for s in plans["rust"]), 1)
    expect("the local gate reruns failures once, alone, through scripts/gate-flaky.py (ov-1285)", sum(
        "python3 scripts/gate-flaky.py run -- python3 scripts/quarantine.py run -- cargo nextest run --profile gate" in s.run
        and not s.skip for s in plans["rust"]), 1)
    expect("CI on main keeps its strict profile and never reruns (ov-1285)", (
        "gate-flaky" in text, "--profile gate" in text, "--profile ci --no-fail-fast --archive-file" in text), (False, False, True))
    native = parse_steps(job_block(text, "rust-macos-tests") or [])
    expect("CI retains its filtered Mac native tests", sum(
        name == "macOS native Rust tests" and "--partition" in run and "-E" in run
        for name, run, _wd, _env in native), 1)
    expect("local gate does not replay filtered Mac CI tests", any(
        s.name == "macOS native Rust tests" and not s.skip for s in plans["rust"]), False)
    expect("local Rust runs the full workspace exactly once", sum(
        "cargo nextest run --profile gate --no-fail-fast --archive-file" in step.run and not step.skip
        for step in plans["rust"]), 1)
    expect("local Rust builds the archive once, with CI's producer, before running it", [
        i for i, step in enumerate(plans["rust"])
        if step.run.strip() == "./scripts/rust-archive.sh target/rust-tests.tar.zst"
        and not step.skip] and [
        i for i, step in enumerate(plans["rust"]) if "cargo nextest run --profile gate --no-fail-fast --archive-file" in step.run][0] > [
        i for i, step in enumerate(plans["rust"]) if step.run.strip().startswith("./scripts/rust-archive.sh")][0], True)
    expect("local Rust runs every partition's worth: no partition or filter", any(
        "--partition" in step.run or " -E " in step.run
        for step in plans["rust"] if not step.skip), False)
    narrowed = dict(wf, ci=text.replace("--no-fail-fast --archive-file", "-E package(farcooler-cli) --no-fail-fast --archive-file", 1))
    try:
        steps_for("rust", narrowed, ctx)
    except ValueError:
        pass
    else:
        failures.append("a narrowed CI prefix silently narrowed the local Rust gate")
    for label, bad in [
            ("an inlined archive build", text.replace("./scripts/rust-archive.sh target/rust-tests.tar.zst",
                                                      "cargo nextest archive --locked --profile ci --workspace --archive-file target/rust-tests.tar.zst", 1)),
            ("shards on another archive", text.replace("--archive-file target/rust-tests.tar.zst",
                                                       "--archive-file target/other.tar.zst", 1))]:
        try:
            steps_for("rust", dict(wf, ci=bad), ctx)
        except ValueError:
            pass
        else:
            failures.append(f"{label} did not stop the local Rust gate deriving from CI")
    # Nothing that only installs on a CI runner is run, and the skip is recorded.
    for j in JOBS:
        for s in plans[j]:
            if not s.skip:
                # Spelled out here, not read from SETUP, so SETUP losing one goes red.
                for word in ("apt-get", "brew install", "sdkmanager", "ci-install-tmux", "sshd -V"):
                    expect(f"{j}: {s.label()} does not run {word}", word in s.run, False)
    expect("the tmux install is skipped, not dropped", any(s.skip and "ci-install-tmux" in s.run for s in plans["rust"]), True)
    expect("the unfiltered Mac test is not skipped", any(s.run.strip() == "./apps/macos/test.sh" and not s.skip for s in plans["swift-tests"]), True)
    mac_test = next(s for s in plans["swift-tests"] if s.run.strip() == "./apps/macos/test.sh")
    expect("Mac tests use the complete two-process inventory", mac_test.env.get("FARCOOLER_MAC_TEST_PROCESSES"), "2")
    expect("both Swift suites use the unified native graph", mac_test.env.get("FARCOOLER_MAC_TEST_UNIFIED_RUST"), "1")
    expect("the Mac wrapper also runs the guarded AgentKit suite", mac_test.env.get("FARCOOLER_MAC_TEST_AGENTKIT"), "1")
    bundle = next(s for s in plans["swift"] if "build-app.sh" in s.run)
    expect("bundle uses the shipping Swift release configuration", bundle.run.strip(), "apps/macos/build-app.sh")
    # The PR path builds the bundle's Rust fast (ov-1270); shipping optimization
    # is proved by canary, release and nightly, which must never set these.
    expect("PR bundle builds Rust without LTO", bundle.env.get("CARGO_PROFILE_RELEASE_LTO"), "false")
    expect("PR bundle builds Rust at opt-level 0", bundle.env.get("CARGO_PROFILE_RELEASE_OPT_LEVEL"), "0")
    for key in ("RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS"):
        expect(f"bundle does not override codegen through {key}", key in bundle.env, False)
    for name in ("canary", "release", "nightly"):
        shipping_yml = (ROOT / f".github/workflows/{name}.yml").read_text()
        for key in ("CARGO_PROFILE_RELEASE_LTO", "CARGO_PROFILE_RELEASE_OPT_LEVEL"):
            expect(f"{name}.yml keeps shipping optimization (no {key})", key in shipping_yml, False)
    for job in ("swift", "swift-tests"):
        refresh = next(i for i, step in enumerate(plans[job]) if "swift-build-cache.py restore" in step.run)
        native = next(i for i, step in enumerate(plans[job]) if step.run.strip() in
                      {"./apps/macos/test.sh", "apps/macos/build-app.sh"})
        expect(f"{job} refreshes the watched git index before Cargo", refresh < native and
               "git status --porcelain --untracked-files=no" in plans[job][refresh].run, True)
    for cgo in (0, 1):
        for command in ("vet ./...", "test -count=1 ./..."):
            expect(f"tunnel gates cgo={cgo} {command}",
                   has("tunnel", f"CGO_ENABLED={cgo} go {command}"), True)
    expect("the tunnel steps run in crates/tailcat/go", {s.cwd for s in plans["tunnel"]}, {"crates/tailcat/go"})
    expect("the Android gradle steps run in apps/android", all(s.cwd == "apps/android" for s in plans["android"] if "gradlew" in s.run), True)
    expect("a ${{ }} is filled in", any("${{" in s.run for s in plans["web"]), False)
    expect("changes job result expands locally", expand("${{ needs.changes.result }}", ctx), "success")
    expect("Android join receives the changes result", any(s.env.get("CHANGES_RESULT") == "success" for s in plans["android"]), True)
    expect("both Android UI shards are planned", all(any(f"-Pfarcooler.captureShard={shard}" in s.run for s in plans["android"]) for shard in ("first", "rest")), True)
    expect("Android's JDK 21 reaches the capture step", any(s.env.get("CAPTURE_JDK") == ctx["steps.jdk21.outputs.path"] for s in plans["android"]), True)
    expect("the web job leaves the Linux downloads to CI", any(s.skip and "gh-download.sh" in s.run for s in plans["web"]), True)

    # A web check that runs here and reads a wasm directory needs a step here,
    # before it, that writes that directory: CI's own builder is skipped (ov-1499).
    written, readers = set(), []
    for step in plans["web"]:
        if step.skip:
            continue
        if "test-module.sh" in step.run:
            written.add(step.env.get("MODULE_DIR"))
        elif "WEB_WASM_DIR" in step.env:
            readers.append(step.label())
            expect(f"{step.label()} has its wasm module built first", step.env["WEB_WASM_DIR"] in written, True)
    expect("the browser checks that read the wasm module still run here",
           [any(name in label for label in readers) for name in ("chat-check", "chat-files-check", "split-check", "work_view_bin")],
           [True, True, True, True])

    # The browser walks run here when the change can break one, and only then (ov-1508). The plan goes through
    # workflow_checks, as the gate's and gate_evidence's do.
    import landing_policy as walk_policy

    def web_plan(*files):
        planned = {j: steps_for(j, wf, ctx) for j in ("wire", "web")}
        walk_policy.workflow_checks(planned, list(files), Step)
        return planned["web"]

    def running(steps, text):
        return [s for s in steps if not s.skip and text in s.run]

    walk_commands = ("--tunnel-delay 100", "sleep-check.mjs --fake-daemon", "csp-check.mjs --join", '--workday-cli "${CARGO_TARGET_DIR:-../../target}/debug/farcooler"',
                     "--example fake_daemon", "./build.sh --channel canary --build", "test-module.sh --bundle")
    for path in ("services/web/src/client/app.ts", "crates/web/src/lib.rs", "crates/client/src/lib.rs"):
        walked = web_plan("docs/a.md", path)
        expect(f"{path} runs both CI walks and what they need",
               [bool(running(walked, text)) for text in walk_commands], [True] * len(walk_commands))
    for path in ("Cargo.lock", "services/webx/a.ts", "crates/core/src/lib.rs", "services/relay/src/a.ts"):
        unwalked = web_plan(path)
        expect(f"{path} pays for no walk", [bool(running(unwalked, text)) for text in walk_commands], [False] * len(walk_commands))
        expect(f"{path} builds only the module the other browser checks load", len(running(unwalked, "test-module.sh")), 1)
        expect(f"{path} skips the canary dry-run along with the dist it reads", running(unwalked, "--env canary"), [])
    walked = web_plan("services/web/src/a.ts")
    order = [next((i for i, s in enumerate(walked) if not s.skip and text in s.run), -1)
             for text in ("npm ci", "test-module.sh --bundle", "./build.sh --channel canary --build",
                          "--example fake_daemon", "--tunnel-delay 100", "sleep-check.mjs --fake-daemon", "csp-check.mjs --join")]
    expect("the walks run after what they load is built", (order, -1 in order), (sorted(order), False))
    expect("one wasm build serves the walks and the other browser checks", len(running(walked, "test-module.sh")), 1)
    workday = running(walked, "--example web_workday_runner")
    expect("the walk's canary daemon is built apart from the target the Rust job runs",
           [s.run.startswith('export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$GITHUB_WORKSPACE/target}/web-walks"\n') for s in workday], [True])
    expect("the walk finds the fake daemon wherever cargo put it",
           [s.run.count("${CARGO_TARGET_DIR:-../../crates/web/target}/debug/examples/fake_daemon")
            for text in ("--tunnel-delay 100", "sleep-check.mjs --fake-daemon") for s in running(walked, text)], [1, 1])
    # Every csp-check and sleep-check CI runs is one this gate runs: a walk added to ci.yml must not be skipped in silence.
    expect("no csp-check or sleep-check in CI is left to CI",
           [s.label() for s in walked if s.skip and re.search(r"(csp|sleep)-check\.mjs", s.run)], [])
    # The Engine view's check runs for every web change (ov-1532): its page first, then the browser, both CI's.
    for path in ("services/web/src/client/engine-view.ts", "services/relay/src/a.ts"):
        engine = running(web_plan(path), "test/browser/engine-check.mjs")
        expect(f"{path} runs the Engine view's check over a freshly made page",
               [all(text in s.run for text in ('rm -f "$fixture"', "--lib ov1486_a_board",
                                               'engine-check.mjs "$fixture"')) for s in engine], [True])

    # --landing gives each job its own RUNNER_TEMP, below the one the plan filled
    # ${{ runner.temp }} from. What the planned wasm step writes must be what
    # CI's dist step, which reads $RUNNER_TEMP, finds (ov-1508).
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        landing_ctx = {**ctx, "runner.temp": str(t)}
        planned = {j: steps_for(j, wf, landing_ctx) for j in ("wire", "web")}
        walk_policy.workflow_checks(planned, ["services/web/src/a.ts"], Step)
        module = next(s for s in planned["web"] if "test-module.sh --bundle" in s.run)
        reader = next(s for s in planned["web"] if "./build.sh --channel canary --build" in s.run)
        wasm_dir = re.search(r'WEB_WASM_DIR="([^"]+)"', reader.run)[1]
        pair = [Step("web", "write", 'mkdir -p "$MODULE_DIR" && touch "$MODULE_DIR/built"\n', env=module.env),
                Step("web", "read by shell", f'test -f "{wasm_dir}/built"\n'),
                Step("web", "read by env", 'test -f "$WEB_WASM_DIR/built"\n', env={"WEB_WASM_DIR": module.env["MODULE_DIR"]})]
        job_tmp = t / "web"
        job_tmp.mkdir()
        rows = []
        args = argparse.Namespace(landing=False, no_load_wait=True, strict_leaks=False, quick_only=False)
        with contextlib.redirect_stdout(io.StringIO()):
            run_one_job("web", {"web": pair}, rows, t, job_tmp, landing_ctx, t, args)
        expect("a job with its own temp folder reads what it wrote under runner.temp",
               [r[2].split()[0] for r in rows], ["pass"] * 3)
        expect("the shared plan is left as it was", module.env["MODULE_DIR"], f"{t}/wasm-canary")

    # The real CI producers and consumers must stay paired by channel. A skipped
    # producer cannot supply dist, even if a stale dist happens to exist locally.
    web = plans["web"]
    for channel, flag in (("stable", ""), ("canary", "--env canary")):
        producers = [s for s in web if f'./build.sh --channel {channel}' in s.run and 'WEB_WASM_DIR=' in s.run]
        consumers = [s for s in web if 'npx wrangler deploy --dry-run' in s.run and (('--env canary' in s.run) == bool(flag))]
        expect(f"{channel} has one CI asset producer and dry-run", (len(producers), len(consumers)), (1, 1))
        if producers and consumers:
            # The canary producer is a browser walk step, so it runs until web_walks says otherwise.
            expect(f"{channel} producer and dry-run run or skip together, with a reason",
                   (bool(producers[0].skip), bool(consumers[0].skip and "build" in consumers[0].skip)),
                   (channel == "stable",) * 2)
    # A runnable producer, including one that fails at runtime, cannot turn a
    # missing input into a skip. Exercise the real runner's failure path too.
    fixture = [Step("web", "build", 'WEB_WASM_DIR=x ./build.sh --channel stable --build sha\n'),
               Step("web", "dry-run", 'npx wrangler deploy --dry-run --outdir /tmp/web-build\n')]
    web_asset_skips(fixture)
    expect("a runnable producer does not hide missing inputs", fixture[1].skip, None)
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        failed_build = run_step_safely(Step("web", "build", "exit 7\n"), t, {"PATH": "/usr/bin:/bin"}, t, t)
        missing_dist = run_step_safely(Step("web", "dry-run", "test -d dist\n"), t, {"PATH": "/usr/bin:/bin"}, t, t)
        expect("a failed producer remains a failure", failed_build[3], False)
        expect("a missing input remains a failure", missing_dist[3], False)

    # The iOS job compiles what CI's does (ov-812): the generated project's
    # FarCooler scheme, build-for-testing, after the frameworks and the project.
    ios_cmds = [s.run for s in plans["ios"] if not s.skip]
    build = [i for i, r in enumerate(ios_cmds) if r.startswith("xcodebuild -project apps/ios/FarCooler.xcodeproj")]
    expect("ios runs one xcodebuild of the project", len(build), 1)
    if build:
        expect("ios builds the FarCooler scheme for testing, as the action does", all(w in ios_cmds[build[0]] for w in ("-scheme FarCooler", "build-for-testing", "ARCHS=arm64", "generic/platform=iOS Simulator")), True)
        expect("... after the frameworks and the generated project", [i for i, r in enumerate(ios_cmds) if "build-ios-frameworks.sh" in r or "generate-project.py" in r], [build[0] - 2, build[0] - 1])
    expect("ios leaves the watchOS download and the packaging to CI", sum(1 for s in plans["ios"] if s.skip and ("downloadPlatform" in s.run or "ios-ui-products" in s.run)) >= 1, True)

    # What a step writes to $GITHUB_ENV reaches the steps after it, through run_jobs
    # as well as run_step: the swift job's APP_NAME was lost between them (ov-812).
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        chain = [Step("x", "set", 'echo "APP_NAME=Far Cooler Test" >> "$GITHUB_ENV"\n'),
                 Step("x", "read", '[ "$APP_NAME" = "Far Cooler Test" ]\n'),
                 Step("x", "unset", '[ -z "${APP_NAME_NEVER_SET:-}" ] && set -u && : "$APP_NAME_NEVER_SET"\n')]
        rows = []
        with contextlib.redirect_stdout(io.StringIO()):
            failed = run_jobs(["x"], {"x": chain}, rows, t, t, ctx, t, argparse.Namespace(no_load_wait=True, strict_leaks=False))
        expect("a step reads what an earlier step put in GITHUB_ENV", [r[2] for r in rows[:2]], ["pass", "pass"])
        expect("... and an unset variable still fails a step", rows[2][2].startswith("FAIL"), True)
    # Landing stops at the first failure, including within a job; a lane
    # still runs the rest and reports every failure.
    with tempfile.TemporaryDirectory() as d:
        d = pathlib.Path(d)
        marker = d / "later"
        child_marker = d / "child"
        fixtures = {"first": [Step("first", "fail", f'(sleep 2; touch "{child_marker}") & echo planted-failure; exit 7\n'),
                              Step("first", "later step", f'touch "{marker}"; exit 8\n')],
                    "second": [Step("second", "later job", f'touch "{marker}"; exit 9\n')]}
        ns = argparse.Namespace(no_load_wait=True, strict_leaks=False, fail_fast=True)
        rows = []
        capture = io.StringIO()
        with contextlib.redirect_stdout(capture):
            failed = run_jobs(["first", "second"], fixtures, rows, d, d, ctx, d, ns)
        expect("landing fails at the planted failure", failed and len(rows) == 1, True)
        expect("landing keeps the failure output", "planted-failure" in capture.getvalue(), True)
        expect("landing does not start later steps or jobs", marker.exists(), False)
        time.sleep(2.2)
        expect("landing stops the failed step's background child", child_marker.exists(), False)
        ns.fail_fast = False
        fixtures["first"][0] = Step("first", "fail", "echo planted-failure; exit 7\n")
        rows = []
        with contextlib.redirect_stdout(io.StringIO()):
            failed = run_jobs(["first", "second"], fixtures, rows, d, d, ctx, d, ns)
        expect("a lane reports all failures by default", failed and len(rows) == 3 and all(r[2].startswith("FAIL") for r in rows), True)
        expect("a lane starts later jobs", marker.exists(), True)
    swift_run = [s for s in plans["swift"] if not s.skip]
    names = [i for i, s in enumerate(swift_run) if 'GITHUB_ENV' in s.run and "APP_NAME=" in s.run]
    users = [i for i, s in enumerate(swift_run) if "$APP_NAME" in s.run]
    expect("the swift job sets APP_NAME before any step uses it", bool(names and users and names[0] < users[0]), True)

    # One heavy job at a time on the machine (ov-831); the lock itself is tested in scripts/heavy_lock.py (ov-836).
    import threading
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        lock = t / "lane-gate.lock"

        # Through run_jobs: two fake heavy jobs at once do not overlap, but a light job does not wait,
        # and the lock is let go between a gate's jobs so the other gate's job slips in.
        marks = t / "marks"
        def step(name):
            return Step("x", name, f'echo "{name} start" >> "{marks}"; sleep 0.5; echo "{name} end" >> "{marks}"\n')
        plans2 = {"h1": [step("g1h1")], "h2": [step("g1h2")], "g2h": [step("g2h")], "light": [step("g2light")]}
        saved_heavy, saved_ci = set(HEAVY), os.environ.pop("CI", None)
        HEAVY.update({"h1", "h2", "g2h"})
        saved_poll = LOCK_POLL
        globals()["LOCK_POLL"] = 0.05
        orig_lock = machine_lock
        lock_calls = []
        def fixture_lock(wt, job, **kwargs):
            lock_calls.append(threading.get_ident())
            return orig_lock(wt, job, path=lock, poll=LOCK_POLL, say=lambda *a, **kw: None, **kwargs)
        globals()["machine_lock"] = fixture_lock
        try:
            ns = argparse.Namespace(no_load_wait=True, strict_leaks=False, no_lock=False)
            with contextlib.redirect_stdout(io.StringIO()):
                t1 = threading.Thread(target=run_jobs, args=(["h1", "h2"], plans2, [], t, t, ctx, t, ns))
                t1.start()
                time.sleep(0.2)
                t2 = threading.Thread(target=run_jobs, args=(["g2h"], plans2, [], t, t, ctx, t, ns))
                t2.start()
                run_jobs(["light"], plans2, [], t, t, ctx, t, ns)
                t1.join(10)
                t2.join(10)
            # Assert the boundary itself; process startup on a loaded runner is
            # unrelated to whether a light job queues behind heavy work.
            expect("a light job never enters the lock", threading.get_ident() in lock_calls, False)
            seq = marks.read_text().split("\n")
            spans, open_ = [], []
            for line in filter(None, seq):
                n, what = line.split()
                open_.append(n) if what == "start" else open_.remove(n)
                spans.append(len([x for x in open_ if x != "g2light"]))
            expect("heavy jobs never overlap", max(spans), 1)
            expect("a gate holds the lock for all its heavy jobs, so the other gate waits for the whole gate",
                   [l.split()[0] for l in seq if l.endswith("start") and not l.startswith("g2light")], ["g1h1", "g1h2", "g2h"])
            ns.release_between_jobs = True
            marks.write_text("")
            with contextlib.redirect_stdout(io.StringIO()):
                t1 = threading.Thread(target=run_jobs, args=(["h1", "h2"], plans2, [], t, t, ctx, t, ns))
                t1.start()
                time.sleep(0.2)
                t2 = threading.Thread(target=run_jobs, args=(["g2h"], plans2, [], t, t, ctx, t, ns))
                t2.start()
                t1.join(10)
                t2.join(10)
            expect("--release-between-jobs queues again for each job, so the other gate slips in",
                   [l.split()[0] for l in marks.read_text().split("\n") if l.endswith("start")], ["g1h1", "g2h", "g1h2"])
            ns.release_between_jobs = False
            ns.no_lock = True
            marks.write_text("")
            # Each job remains active until the other has started. A sleep before
            # starting the second thread does not guarantee overlap under load.
            rendezvous = {}
            for job, name, other in (("h1", "g1h1", "g2h"), ("g2h", "g2h", "g1h1")):
                rendezvous[job] = [Step("x", name,
                    f'echo "{name} start" >> "{marks}"; touch "{t / name}"; '
                    f'i=0; while [ ! -f "{t / other}" ]; do '
                    'i=$((i + 1)); [ "$i" -lt 300 ] || exit 1; sleep 0.1; done; '
                    f'echo "{name} end" >> "{marks}"\n')]
            rows1, rows2 = [], []
            with contextlib.redirect_stdout(io.StringIO()):
                t1 = threading.Thread(target=run_jobs, args=(["h1"], rendezvous, rows1, t, t, ctx, t, ns))
                t1.start()
                run_jobs(["g2h"], rendezvous, rows2, t, t, ctx, t, ns)
                t1.join(40)
            expect("--no-lock lets both jobs reach the rendezvous", [r[2] for r in rows1 + rows2], ["pass", "pass"])
            expect("--no-lock starts both jobs before either ends",
                   {line for line in marks.read_text().splitlines()[:2]}, {"g1h1 start", "g2h start"})
            ns.no_lock = False
            os.environ["CI"] = "true"
            expect("CI turns the lock off by default", hl.lock_wanted(ns.no_lock), False)
            os.environ.pop("CI")
            expect("... and without CI or --no-lock it is on", hl.lock_wanted(ns.no_lock), True)
        finally:
            HEAVY.clear(); HEAVY.update(saved_heavy)
            globals()["LOCK_POLL"] = saved_poll
            globals()["machine_lock"] = orig_lock
            if saved_ci is not None:
                os.environ["CI"] = saved_ci

    # The parser, on the shapes ci.yml uses, so a mistake cannot hide in ci.yml.
    sample = (
        "jobs:\n  a:\n    defaults:\n      run:\n        working-directory: sub\n    env:\n      K: v\n    steps:\n"
        "      - uses: x/y@v1\n        with:\n          run: not-a-step\n"
        "      - run: one\n"
        "      - name: Two\n        working-directory: other\n        env:\n          E: ${{ runner.temp }}\n        run: |\n          two\n          three\n"
        "  b:\n    steps:\n      - run: other\n"
    )
    got = parse_steps(job_block(sample, "a"))
    expect("parse: steps with a run", [(n, r) for n, r, _, _ in got], [("", "one\n"), ("Two", "two\nthree\n")])
    expect("parse: the default and the step directory", [w for _, _, w, _ in got], ["sub", "other"])
    expect("parse: env, job and step", [e for _, _, _, e in got], [{"K": "v"}, {"K": "v", "E": "${{ runner.temp }}"}])
    expect("parse: a job stops at the next one", job_block(sample, "b"), ["    steps:", "      - run: other"])
    quoted = parse_steps(job_block("""jobs:
  q:
    env:
      LTO: "false"
      # A comment must not terminate the environment.
      DEBUG: '0'
    steps:
      - run: tests
        env:
          PROCESSES: "2"
          # Nor become an environment variable.
          WORDS: 'it''s quoted'
""", "q"))
    expect("parse: quoted env values and comments match GitHub", quoted[0][3],
           {"LTO": "false", "DEBUG": "0", "PROCESSES": "2", "WORDS": "it's quoted"})
    try:
        expand("${{ secrets.X }}", ctx)
        failures.append("an unknown ${{ }} was not refused")
    except KeyError:
        pass

    # Which jobs a path reaches. Every rule has a sample that only it explains.
    commands = {j: "\n".join(s.run for s in plans[j] if not s.skip) for j in JOBS}

    def reaches(*paths):
        return set(jobs_for(list(paths), changes.SITE, ios_rel, commands, changes.families))

    always = {"wire", "doc-comments"}
    non_docs = always | {"site", "tunnel"}
    expect("docs only: the lints alone", reaches("docs/releasing.md", "README.md"), always)
    expect("reviewed site-proof feeds only wire", reaches("scripts/site-proof.py"), always)
    expect("an unknown script: full fallback", reaches("scripts/nonexistent-lane-script.sh"), set(JOBS))
    expect("a script a job names reaches that job", "swift-tests" in reaches("scripts/swift-test-guard.sh"), True)
    expect("scripts cannot restore paused coverage", "android" in reaches("scripts/swift-test-guard.sh"), False)
    expect("the nextest wrapper reaches rust", "rust" in reaches("scripts/tmux-leak-check.py"), True)
    expect("relay", reaches("services/relay/src/index.ts"), non_docs | {"relay"})
    expect("site", reaches("services/site/src/index.ts"), non_docs | {"site"})
    expect("common reaches web, site and relay", reaches("services/common/session.ts"), non_docs | {"web", "site", "relay"})
    expect("web", reaches("services/web/src/a.ts"), non_docs | {"web", "site"})
    expect("Android Kotlin still reaches relay", reaches("apps/android/app/src/A.kt"), non_docs | {"relay"})
    expect("iOS retains the Mac jobs", reaches("apps/ios/FarCooler/App.swift"), non_docs | {"swift", "swift-tests"})
    expect("macOS retains the Mac jobs", reaches("apps/macos/Sources/x.swift"), non_docs | {"swift", "swift-tests"})
    expect("AgentKit retains the Mac jobs", reaches("apps/shared/AgentKit/Sources/a.swift"), non_docs | {"swift", "swift-tests"})
    expect("tailcat reaches the tunnel", "tunnel" in reaches("crates/tailcat/go/a.go"), True)
    expect("a daemon change reaches every family (ci-changes.py)",
           reaches("crates/daemon/src/git.rs"), set(JOBS))
    expect("the JNI crate retains Rust", reaches("crates/android/src/lib.rs"), non_docs | {"rust"})
    expect("the CLI crate reaches the Mac and Rust", reaches("crates/cli/src/main.rs"), non_docs | {"rust", "swift", "swift-tests"})
    expect("the lockfile reaches every app job", reaches("Cargo.lock") >= non_docs | APP_JOBS - {"tunnel"}, True)
    expect("ci.yml reaches every job", reaches(".github/workflows/ci.yml"), set(JOBS))
    expect("another workflow: full fallback", reaches(".github/workflows/canary.yml"), set(JOBS))
    expect("an action: full fallback", reaches(".github/actions/ios-ui-shard/action.yml"), set(JOBS))
    expect("an unknown path takes the safe side", reaches("mystery/file.txt") >= non_docs | APP_JOBS, True)

    # The diff: commits, uncommitted edits and untracked files all count.
    with tempfile.TemporaryDirectory() as t:
        repo = pathlib.Path(t)

        def g(*a):
            r = subprocess.run(["git", "-C", t, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *a], capture_output=True, text=True)
            if r.returncode:
                raise RuntimeError(r.stderr)
            return r.stdout.strip()

        g("init", "-q", "-b", "main")
        (repo / "a.txt").write_text("a\n")
        (repo / "b.txt").write_text("b\n")
        g("add", "-A")
        g("commit", "-qm", "base")
        g("checkout", "-qb", "lane")
        (repo / "c.txt").write_text("c\n")
        g("add", "-A")
        g("commit", "-qm", "c")
        (repo / "a.txt").write_text("changed\n")
        (repo / "new.txt").write_text("n\n")
        g("mv", "b.txt", "moved.txt")
        expect("changed_files", changed_files(repo, "main"), ["a.txt", "b.txt", "c.txt", "moved.txt", "new.txt"])

    expect("a nextest summary is counted", count_tests("     Summary [  12.3s] 1234 tests run: 1230 passed, 4 skipped"), "1230 nextest")
    expect("an XCTest total is counted", count_tests("Executed 17 tests, with 0 failures (0 unexpected) in 1.0 (1.1) seconds"), "17 xctest")
    expect("go packages are counted, a bare 'ok' line is not", count_tests("ok  \tpkg/a\t0.3s\nok  \tpkg/b\t(cached)\nok  \tpkg/c\t1.2s\nok something\n"), "2 go pkgs")
    expect("vitest is counted", count_tests(" Tests  42 passed (42)"), "42 vitest")

    # A host missing a tool, a directory or a JDK is a named FAIL row, not a crash (ov-802).
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)

        def fake_jdk(name, version):
            (t / name).mkdir()
            (t / name / "release").write_text(f'JAVA_VERSION="{version}"\n')
            return str(t / name)

        jdk11, jdk17, jdk21 = fake_jdk("j11", "11.0.12"), fake_jdk("j17", "17.0.9"), fake_jdk("j21", "21.0.1")
        jdk8 = fake_jdk("j8", "1.8.0_292")
        expect("jdk_major reads a release file", (jdk_major(jdk11), jdk_major(jdk8), jdk_major(str(t / "none"))), (11, 8, 0))
        expect("JDK 17 is picked by its own version", java_home(17, [jdk11, jdk17, jdk21]), jdk17)
        expect("only JDK 11 installed: no JDK 17 (java_home -v 17 said 11)", java_home(17, [jdk11]), "")
        expect("a newer JDK stands in when there is no exact one", java_home(17, [jdk11, jdk21]), jdk21)
        # Reject each broken PATH tool first, then prove macOS fallback is used.
        bin11 = pathlib.Path(jdk11) / "bin"
        bin17 = pathlib.Path(jdk17) / "bin"
        bin21 = pathlib.Path(jdk21) / "bin"
        for directory, version in ((bin11, "11.0.12"), (bin17, "17.0.9"), (bin21, "21.0.1")):
            directory.mkdir()
            # If accidentally executed, this exceeds the real probe deadline.
            # The fixture must supply its result without launching this process.
            (directory / "java").write_text(f"#!/bin/sh\nsleep 1\necho 'openjdk version \"{version}\"' >&2\n")
            (directory / "java").chmod(0o755)
        badbin, goodbin, sdk = t / "bad-node", t / "good-node", t / "sdk"
        for directory, arch in ((badbin, "x64"), (goodbin, "arm64")):
            directory.mkdir()
            (directory / "node").write_text(f"#!/bin/sh\necho '24.1.0 {arch}'\n")
            (directory / "node").chmod(0o755)
        sdk.mkdir()
        for package in re.findall(r"'((?:ndk|platforms|build-tools);[^']+)'", text):
            (sdk / package.replace(";", "/")).mkdir(parents=True, exist_ok=True)
        # These are synthetic toolchains: avoid scheduling shell processes under load,
        # while still exercising the real executable-output and version checks.
        from unittest import mock
        real_run = subprocess.run
        def fake_tool_run(args, *a, **kw):
            executable = pathlib.Path(args[0])
            if executable in (bin11 / "java", bin17 / "java", bin21 / "java"):
                version = {bin11: "11.0.12", bin17: "17.0.9", bin21: "21.0.1"}[executable.parent]
                return subprocess.CompletedProcess(args, 0, "", f'openjdk version "{version}"\n')
            if executable in (badbin / "node", goodbin / "node"):
                arch = "x64" if executable.parent == badbin else "arm64"
                return subprocess.CompletedProcess(args, 0, f"24.1.0 {arch}\n", "")
            if executable == t / "broken" / "bin/java":
                return subprocess.CompletedProcess(args, 126, "", "Bad CPU type\n")
            return real_run(args, *a, **kw)

        with mock.patch.object(subprocess, "run", side_effect=fake_tool_run):
            env = {"PATH": str(badbin), "JAVA_HOME": jdk11, "ANDROID_HOME": str(sdk)}
            try:
                toolchain_preflight(["relay"], ROOT, env, "darwin", "arm64", [], [])
                node_error = ""
            except ValueError as e:
                node_error = str(e)
            expect("Intel node fails first with a fix", "Node 24 for arm64" in node_error and "nvm install" in node_error, True)
            try:
                toolchain_preflight(["android"], ROOT, env, "darwin", "arm64", [], [jdk11])
                java_error = ""
            except ValueError as e:
                java_error = str(e)
            expect("JDK 11 fails first with a fix", "JDK 17" in java_error and "JAVA_HOME" in java_error, True)
            selected = toolchain_preflight(["relay", "android"], ROOT, env, "darwin", "arm64", [str(goodbin / "node")], [jdk11, jdk17, jdk21])
            expect("native node and JDK 17 replace broken PATH tools", (selected["PATH"].split(os.pathsep)[0], selected["JAVA_HOME"], selected["ANDROID_HOME"]), (str(goodbin), jdk17, str(sdk)))
            try:
                toolchain_preflight(["android"], ROOT, {**env, "ANDROID_HOME": str(t / "missing")}, "darwin", "arm64", [], [jdk17, jdk21])
                sdk_error = ""
            except ValueError as e:
                sdk_error = str(e)
            expect("missing SDK fails with a fix", "ANDROID_HOME" in sdk_error, True)
            broken = fake_jdk("broken", "17.0.9")
            (pathlib.Path(broken) / "bin").mkdir()
            broken_java = pathlib.Path(broken) / "bin/java"
            broken_java.write_text("#!/bin/sh\necho 'Bad CPU type' >&2\nexit 126\n")
            broken_java.chmod(0o755)
            selected = toolchain_preflight(["android"], ROOT, {**env, "JAVA_HOME": broken}, "darwin", "arm64", [], [broken, jdk17, jdk21])
            expect("unusable Java falls back to a working JDK", (selected["JAVA_HOME"], selected["CAPTURE_JDK"]), (jdk17, jdk21))
            try:
                toolchain_preflight(["android"], ROOT, {**env, "JAVA_HOME": jdk17}, "darwin", "arm64", [], [jdk17])
                capture_error = ""
            except ValueError as e:
                capture_error = str(e)
            expect("JDK 17 alone fails preflight with a capture install hint", "JDK 21" in capture_error and "install" in capture_error, True)
            from unittest import mock
            with mock.patch.dict(os.environ, {"JAVA_HOME": jdk17, "ANDROID_HOME": str(sdk)}), \
                 mock.patch.object(sys.modules[__name__], "jdk_candidates", return_value=[jdk17]), \
                 mock.patch.object(sys.modules[__name__], "JOBS", ALL_JOBS), \
                 mock.patch.object(sys.modules[__name__], "jobs_for", return_value={"android": []}), \
                 mock.patch.object(sys.modules[__name__], "run_jobs") as jobs, \
                 mock.patch.object(sys.modules[__name__], "print_summary"):
                status = main(["--worktree", str(ROOT), "--base", "HEAD", "--only", "android"])
                expect("JDK 17-only gate fails before jobs run", (status, jobs.called), (1, False))
            incomplete = t / "incomplete-sdk"
            incomplete.mkdir()
            try:
                toolchain_preflight(["android"], ROOT, {**env, "ANDROID_HOME": str(incomplete)}, "darwin", "arm64", [], [jdk17, jdk21])
                package_error = ""
            except ValueError as e:
                package_error = str(e)
            expect("missing SDK versions name the install command", "sdkmanager" in package_error and "platforms;" in package_error, True)
        bindir = t / "bin"
        bindir.mkdir()
        empty = str(t / "empty")
        (t / "empty").mkdir()
        for tool in ("cargo-nextest", "cargo"):
            (bindir / tool).write_text("#!/bin/sh\n")
            (bindir / tool).chmod(0o755)
        nextest = Step("rust", "n", "cargo nextest run --profile ci --workspace\n")
        expect("nextest missing is named, with the install command",
               "cargo-nextest is not installed" in blocker(nextest, t, {"PATH": empty}) and "cargo install cargo-nextest --locked --version" in blocker(nextest, t, {"PATH": empty}), True)
        expect("nextest present: nothing blocks", blocker(nextest, t, {"PATH": str(bindir)}), "")
        gradle = Step("android", "g", "./gradlew assembleDebug\n")
        expect("gradle on JDK 11 is named", "JDK 17" in blocker(gradle, t, {"PATH": empty, "JAVA_HOME": jdk11}), True)
        expect("gradle on JDK 17 is fine", blocker(gradle, t, {"PATH": empty, "JAVA_HOME": jdk17}), "")
        capture = Step("android", "c", "./gradlew test \\\n  -Pfarcooler.captureJdk=$CAPTURE_JDK\n")
        expect("the capture task on a JDK 17 is named", "JDK 21" in blocker(capture, t, {"PATH": empty, "JAVA_HOME": jdk17, "CAPTURE_JDK": jdk17}), True)
        expect("the capture task on a JDK 21 is fine", blocker(capture, t, {"PATH": empty, "JAVA_HOME": jdk17, "CAPTURE_JDK": jdk21}), "")
        goes = Step("tunnel", "go", "go test -count=1 ./...\n")
        expect("go missing is named", "go is not installed" in blocker(goes, t, {"PATH": empty}), True)
        expect("go in prose is not a command", blocker(Step("x", "y", "echo to go on\n"), t, {"PATH": empty}), "")

        logs = t / "logs"
        logs.mkdir()
        gone = Step("android", "r", "true\n", cwd="apps/android/app/build/test-results/missing")
        row = run_step_safely(gone, t, {"PATH": "/usr/bin:/bin"}, logs, t)
        expect("a missing working directory is a FAIL row, not a FileNotFoundError", (row[0].startswith("FAIL: working directory"), row[3]), (True, False))
        row = run_step_safely(Step("x", "ok", "true\n"), t, {"PATH": "/usr/bin:/bin"}, logs, t)
        expect("a step that passes still passes", (row[0], row[3]), ("pass", True))
        output_step = Step("x", "output", 'test -f "$GITHUB_OUTPUT"\necho "cache-key=toolchain" >> "$GITHUB_OUTPUT"\n')
        row = run_step_safely(output_step, t, {"PATH": "/usr/bin:/bin"}, logs, t)
        expect("a step can write GITHUB_OUTPUT", (row[0], row[3]), ("pass", True))
        expect("GITHUB_OUTPUT retains the step's output", (t / "github_output").read_text() if (t / "github_output").exists() else None,
               "cache-key=toolchain\n")
        row = run_step_safely(Step("x", "fresh output", 'test -f "$GITHUB_OUTPUT" && test ! -s "$GITHUB_OUTPUT"\n'),
                              t, {"PATH": "/usr/bin:/bin"}, logs, t)
        expect("each step gets an empty GITHUB_OUTPUT file", (row[0], row[3]), ("pass", True))
        noisy = "echo 'test-leak-check: note: 2 new entries appeared in /x' >&2\n"
        expect("a leak note shows in a real run's Result", "leak note" in run_step_safely(Step("x", "n", noisy), t, {"PATH": "/usr/bin:/bin"}, logs, t)[0], True)
        expect("... and not in a self-test's", "leak note" in run_step_safely(Step("x", "n", noisy + "# --self-test\n"), t, {"PATH": "/usr/bin:/bin"}, logs, t)[0], False)
        row = run_step_safely(Step("x", "bad", "exit 3\n"), t, {"PATH": "/usr/bin:/bin"}, logs, t)
        expect("a step that fails says its exit code", row[0], "FAIL (exit 3)")
        # A step that makes the shared repository shallow goes red (ov-1018), in a scratch clone.
        origin = t / "origin"
        clone = t / "clone"
        for args in (["init", "-q", str(origin)],
                     ["-C", str(origin), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one"],
                     ["-C", str(origin), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "two"],
                     ["clone", "-q", f"file://{origin}", str(clone)]):
            subprocess.run(["git", *args], check=True, capture_output=True)
        sh_env = {"PATH": os.environ["PATH"]}
        row = run_step_safely(Step("x", "deep", "git fetch --no-tags --depth=1 origin\n"), clone, sh_env, logs, t)
        expect("a --depth=1 fetch step goes red, naming the cause", (row[3], "shallow" in row[0]), (False, True))
        subprocess.run(["git", "-C", str(clone), "fetch", "-q", "--unshallow"], check=True, capture_output=True)
        row = run_step_safely(Step("x", "full", "git fetch --no-tags origin\n"), clone, sh_env, logs, t)
        expect("a plain fetch step stays green", row[3], True)
        global run_step
        real_run_step = run_step
        run_step = lambda *a, **k: (_ for _ in ()).throw(OSError("boom"))
        try:
            row = run_step_safely(Step("x", "boom", "true\n"), t, {"PATH": "/usr/bin:/bin"}, logs, t)
        finally:
            run_step = real_run_step
        expect("an exception inside a step is that step's FAIL row", (row[0], row[3]), ("FAIL: lane-gate could not run it: OSError: boom", False))

    # The real wrapper round a command that passes and leaves a file: the Result column must name the leak check,
    # or a row that also says FLAKY reads as if the flake failed it (ov-1517).
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        flake = "echo 'FLAKY: pkg::bin a_test: first 1.2s (failed), rerun 1.0s (passed)'"
        for name, inner, want in (("leaves a file", flake + '; touch "$TMPDIR/ov1517-left"', True),
                                  ("fails and leaves a file", 'touch "$TMPDIR/ov1517-left"; exit 3', False),
                                  ("is clean", flake, False)):
            step = Step("rust", "n", f"python3 '{ROOT}/scripts/test-leak-check.py' -- sh -c {shlex.quote(inner)}\n")
            del FLAKY_LINES[:]
            result = run_step_safely(step, ROOT, {**os.environ}, t, t)[0]
            expect(f"a command that {name}: the Result column blames the leak check alone", LEAK_ONLY_RESULT in result, want)
        del FLAKY_LINES[:]
    expect("a leak note is carried into the Result column", "leak note: 3" in leak_notes("test-leak-check: note: 3 new entries appeared in /x"), True)
    expect("no note, no addition", leak_notes("test-leak-check: the run left nothing"), "")
    env = base_env(ROOT, pathlib.Path("/tmp"), ctx)
    expect("the gate marks the Mac shared, so siblings' leftovers are a note", (env["FC_LEAK_SHARED"], env["CI"], "FC_LEAK_STRICT" in env), ("1", "true", False))
    expect("--strict-leaks turns strict back on", base_env(ROOT, pathlib.Path("/tmp"), ctx, True).get("FC_LEAK_STRICT"), "1")

    # The table prints even when running the jobs raises (the ov-800 crash printed none).
    real_run_jobs = run_jobs
    def boom(chosen, plans, rows, *rest):
        rows.append(("wire", "a step that ran", "pass", "1", ""))
        raise RuntimeError("the gate tripped")
    run_jobs = boom
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            main(["--worktree", str(ROOT), "--base", "HEAD", "--only", "wire", "--no-load-wait"])
        failures.append("an exception in the run was swallowed")
    except RuntimeError:
        pass
    finally:
        run_jobs = real_run_jobs
    text_out = out.getvalue()
    expect("the summary table prints after an exception", ("## lane-gate summary" in text_out, "a step that ran" in text_out, "FAIL: RuntimeError: the gate tripped" in text_out, "lane-gate: FAILED" in text_out), (True, True, True, True))

    # A full disk is a named FAIL row and a red gate, never a traceback (ov-839).
    import errno
    full = OSError(errno.ENOSPC, "No space left on device")
    def full_run(*a, **k):
        raise full
    real_run_step, real_mkdtemp = run_step, tempfile.mkdtemp
    run_step = full_run
    try:
        res = run_step_safely(Step("rust", "n", "true\n"), ROOT, {"PATH": os.environ["PATH"]}, pathlib.Path("/tmp"), pathlib.Path("/tmp"))
    finally:
        run_step = real_run_step
    expect("a step that cannot write for want of room is a named FAIL row", (res[0].startswith("FAIL: the disk is full"), res[3]), (True, False))
    with tempfile.TemporaryDirectory() as t:
        res = run_step_safely(Step("rust", "n", "echo 'error: No space left on device (os error 28)'; exit 101\n"), ROOT, {"PATH": os.environ["PATH"]}, pathlib.Path(t), pathlib.Path(t))
    expect("a step that ran out of room says so beside its exit code", (res[0].startswith("FAIL (exit 101); the disk is full"), res[3]), (True, False))
    for where in ("run_jobs", "mkdtemp"):
        out = io.StringIO()
        if where == "run_jobs":
            run_jobs = full_run
        else:
            tempfile.mkdtemp = full_run
        try:
            with contextlib.redirect_stdout(out):
                rc = main(["--worktree", str(ROOT), "--base", "HEAD", "--only", "wire", "--no-load-wait"])
        except OSError as e:
            rc = f"raised {e!r}"
        finally:
            run_jobs, tempfile.mkdtemp = real_run_jobs, real_mkdtemp
        expect(f"a full disk in {where} gives a named FAIL and exit 1, not a crash", (rc, "FAIL: the disk is full" in out.getvalue(), "lane-gate: FAILED" in out.getvalue()), (1, True, True))
    asked = []
    real_survive = hl.survive_dead_output
    hl.survive_dead_output = lambda: asked.append(1)
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            main(["--worktree", str(ROOT), "--base", "HEAD", "--dry-run"])
    finally:
        hl.survive_dead_output = real_survive
    expect("the gate protects its own output before it queues", asked, [1])

    # A fully green gate removes a lane worktree's target/ (ov-837); never the main checkout's, never after a partial or failed gate.
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        def sh(*a, cwd):
            subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *a], cwd=cwd, capture_output=True, check=True)
        main_wt, lane_wt = t / "main", t / "lane"
        main_wt.mkdir()
        sh("init", "-q", cwd=main_wt)
        sh("commit", "-q", "--allow-empty", "-m", "x", cwd=main_wt)
        sh("worktree", "add", "-q", "--detach", str(lane_wt), cwd=main_wt)
        for wt in (main_wt, lane_wt):
            (wt / "target").mkdir()
        link_wt, elsewhere = t / "linked", t / "elsewhere"
        sh("worktree", "add", "-q", "--detach", str(link_wt), cwd=main_wt)
        elsewhere.mkdir()
        (elsewhere / "precious").write_text("x")
        (link_wt / "target").symlink_to(elsewhere)
        said = []
        saved_env = {k: os.environ.pop(k, None) for k in (hl.LEAN_ENV, "CI")}  # the gate runs its own tests with CI=true
        try:
            clean_target_after_pass(main_wt, say=lambda *a, **k: None)
            clean_target_after_pass(lane_wt, say=lambda *a, **k: None)
            clean_target_after_pass(link_wt, say=lambda m, **k: said.append(m))
            expect("a target/ symlink is unlinked, never followed, and the message does not claim a removal",
                   ((link_wt / "target").exists() or (link_wt / "target").is_symlink(), (elsewhere / "precious").exists(), "symlink" in said[0] and "removed /" not in said[0]), (False, True, True))
            expect("a green gate removes the lane worktree's target/ and leaves the main checkout's", ((lane_wt / "target").exists(), (main_wt / "target").exists()), (False, True))
        finally:
            os.environ.update({k: v for k, v in saved_env.items() if v is not None})
    cleaned = []
    real_clean, real_run_jobs2 = clean_target_after_pass, run_jobs
    clean_target_after_pass = lambda repo, say=print: cleaned.append(1)
    try:
        for stub, extra, want in ((False, [], 1), (False, ["--keep-target"], 0), (True, [], 0), (False, ["--only", "wire"], 0)):
            cleaned.clear()
            run_jobs = lambda chosen, plans, rows, *r, _f=stub: _f
            with contextlib.redirect_stdout(io.StringIO()):
                main(["--worktree", str(ROOT), "--base", "HEAD", "--no-load-wait", *extra])
            expect(f"target/ cleaning after a gate (failed={stub}, args={extra})", len(cleaned), want)
    finally:
        clean_target_after_pass, run_jobs = real_clean, real_run_jobs2

    # A filtered gate says so in its summary heading and its last line, and an unfiltered one does not (ov-817).
    for left, failed_, want_head, want_last in [
        (["relay", "wire"], False, "## lane-gate summary (PARTIAL)", "lane-gate: PARTIAL, NOT A FULL GATE: relay, wire not run"),
        ([], False, "## lane-gate summary\n", "lane-gate: all steps passed"),
    ]:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            print_summary([("wire", "x", "pass", "1", "")], ROOT, "HEAD", "/tmp", failed_, left)
        o = buf.getvalue()
        expect(f"summary with {len(left)} job(s) left out", (want_head in o, want_last in o, ("PARTIAL" in o) == bool(left)), (True, True, True))

    # The summary file carries the full sha it gated, the verdict, and each failed step's env gap (ov-822).
    with tempfile.TemporaryDirectory() as t:
        dest = pathlib.Path(t) / SUMMARY_NAME
        rows = [("rust", "cargo nextest run", "FAIL (exit 101) [env-gap: git-lfs-missing]", "2", ""), ("web", "tsc", "FAIL (exit 2)", "1", "")]
        with contextlib.redirect_stdout(io.StringIO()):
            print_summary(rows, ROOT, "HEAD", "/tmp", True, [], dest)
        saved = dest.read_text()
        full = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        expect("the saved summary", (f"head: {full}\n" in saved, "verdict: failed\n" in saved, "failed-step: rust | cargo nextest run | gap=git-lfs-missing\n" in saved, "failed-step: web | tsc | gap=none\n" in saved), (True,) * 4)
        with contextlib.redirect_stdout(io.StringIO()):
            print_summary(rows[:0], ROOT, "HEAD", "/tmp", False, ["rust"], dest)
        expect("a partial run saves verdict partial", "verdict: partial\n" in dest.read_text(), True)
    # A test that fails once then passes lets the gate pass and shows as FLAKY in the summary; one that fails
    # its rerun fails the step (ov-1285). A fake `cargo nextest` stands in for the real one.
    flaky_mod = load_module("gate_flaky", ROOT / "scripts" / "gate-flaky.py")
    for pass_on, want_ok, want_flaky in ((1, True, True), (2, False, False)):
        with tempfile.TemporaryDirectory() as t:
            t = pathlib.Path(t)
            for name in ("cargo", "cargo-nextest"):
                (t / name).write_text(flaky_mod.FAKE_CARGO)
                (t / name).chmod(0o755)
            (t / "logs").mkdir()
            step = Step("rust", "n", f"python3 '{ROOT}/scripts/gate-flaky.py' run -- cargo nextest run --profile gate\n", "", {})
            env = {**os.environ, "PATH": f"{t}{os.pathsep}{os.environ['PATH']}", "FAKE_STATE": str(t / "state"),
                   "PASS_ON": str(pass_on), "GATE_FLAKY_LOG": str(t / "flaky.tsv")}
            del FLAKY_LINES[:]
            result, _secs, _counts, ok, _log, output = run_step_safely(step, ROOT, env, t / "logs", t)
            with contextlib.redirect_stdout(io.StringIO()) as shown:
                print_summary([("rust", "n", result, "1", "")], ROOT, "HEAD", "/tmp", not ok, [])
            expect(f"a test that needs {pass_on} rerun pass(es): the step's verdict", ok, want_ok)
            expect(f"a test that needs {pass_on} rerun pass(es): FLAKY in the step and the summary",
                   ("FLAKY: pkg::bin a_test: first 1.2s (failed), rerun" in output, "FLAKY x1" in result,
                    "### FLAKY tests" in shown.getvalue(), "- FLAKY: pkg::bin a_test" in shown.getvalue()), (want_flaky,) * 4)
            expect("only a passing rerun is logged as flaky", (t / "flaky.tsv").exists(), want_flaky)
            # The flaky path leaves the tree being gated alone (ov-1295). The fixture is that tree: it carries its own
            # copy of the wrapper and a tracked .config/flaky-log.tsv, and the step gets the env run_one_job builds.
            fx = t / "fx"
            (fx / "scripts").mkdir(parents=True)
            (fx / ".config").mkdir()
            (fx / ".config" / "flaky-log.tsv").write_text("date\n")
            shutil.copy(ROOT / "scripts" / "gate-flaky.py", fx / "scripts" / "gate-flaky.py")
            for cmd in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["add", "-A"], ["commit", "-qm", "x"]):
                subprocess.run(["git", "-C", str(fx), *cmd], check=True)
            # run_jobs is the gate's own path: the step gets exactly the env run_one_job builds, and the test adds no
            # GATE_FLAKY_LOG. Dropping flaky_env there leaves no record in the gate's log directory and goes red below.
            fstep_env = {"PATH": env["PATH"], "FAKE_STATE": str(t / "state"), "PASS_ON": str(pass_on)}
            fstep = Step("fx", "n", "python3 scripts/gate-flaky.py run -- cargo nextest run --profile gate\n", "", fstep_env)
            ns = argparse.Namespace(no_load_wait=True, strict_leaks=False)
            saved = os.environ.pop("GATE_FLAKY_LOG", None)
            try:
                for via in ("run_jobs", "bare"):
                    (t / "state").unlink(missing_ok=True)
                    (t / "logs" / "flaky-log.tsv").unlink(missing_ok=True)
                    before = tracked_state(fx)
                    if via == "run_jobs":
                        with contextlib.redirect_stdout(io.StringIO()):
                            run_jobs(["fx"], {"fx": [fstep]}, [], fx, t, ctx, t / "logs", ns)
                        expect("the flaky record went to the gate's log directory", (t / "logs" / "flaky-log.tsv").exists(), want_flaky)
                    else:  # a step with no GATE_FLAKY_LOG at all: the wrapper must still leave the tree alone
                        run_step_safely(fstep, fx, {k: v for k, v in env.items() if k != "GATE_FLAKY_LOG"}, t / "logs", t)
                    dirty = subprocess.run(["git", "-C", str(fx), "status", "--porcelain"], capture_output=True, text=True).stdout
                    expect(f"fixture repo after a gate step via {via} (needs {pass_on} reruns) is clean", (dirty, tracked_change_row(before, fx)), ("", None))
            finally:
                if saved is not None:
                    os.environ["GATE_FLAKY_LOG"] = saved
            del FLAKY_LINES[:]
    with tempfile.TemporaryDirectory() as t:  # a planted change to a tracked file is seen, and named (ov-1295)
        t = pathlib.Path(t)
        for cmd in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]):
            subprocess.run(["git", "-C", str(t), *cmd], check=True)
        (t / "a.txt").write_text("a\n")
        (t / "b.txt").write_text("b\n")
        subprocess.run(["git", "-C", str(t), "add", "-A"], check=True)
        subprocess.run(["git", "-C", str(t), "commit", "-qm", "x"], check=True)
        before = tracked_state(t)
        expect("an untouched tree has no changed tracked file", changed_tracked(before, tracked_state(t)), [])
        (t / "a.txt").write_text("changed\n")
        (t / "new.txt").write_text("untracked is not tracked\n")
        expect("a planted change is named", changed_tracked(before, tracked_state(t)), ["a.txt"])
        mid = tracked_state(t)
        (t / "a.txt").write_text("changed again\n")
        (t / "b.txt").unlink()
        expect("a second edit and a delete are named", changed_tracked(mid, tracked_state(t)), ["a.txt", "b.txt"])
        row = tracked_change_row(before, t)
        expect("the end-of-gate check's FAIL row names the file", row and (row[2], row[1]),
               ("FAIL: the gate changed tracked file(s): a.txt, b.txt", "tracked files unchanged"))
    if subprocess.call([sys.executable, str(ROOT / "scripts/gate-flaky.py"), "--self-test"]):
        failures.append("scripts/gate-flaky.py --self-test failed")
    gap_step = Step("rust", "n", "cargo nextest run --profile ci\n")
    expect("a git-lfs gap", env_gap(gap_step, "panicked: CI installs git-lfs, and it isn't on PATH"), "git-lfs-missing")
    expect("the same words from another command", env_gap(Step("wire", "n", "./scripts/x.sh\n"), "git-lfs isn't on PATH"), "")
    expect("a plain test failure", env_gap(gap_step, "assertion failed: left == right"), "")
    expect("a wrangler gap", env_gap(Step("web", "n", "npx wrangler deploy --dry-run --outdir /tmp/w\n"), "The directory specified by assets.directory does not exist: dist"), "wrangler-dry-run-without-dist")

    for failure in failures:
        print(f"lane-gate self-test: {failure}", file=sys.stderr)
    if failures:
        return 1
    policy_test = subprocess.run([sys.executable, str(ROOT / "scripts/landing-policy-test.py")])
    if policy_test.returncode:
        return policy_test.returncode
    if subprocess.call([sys.executable, str(ROOT / "scripts/landing-gate-test.py")]):
        return 1
    benchmark_test = subprocess.run([sys.executable, str(ROOT / "scripts/landing-benchmark-test.py")])
    if benchmark_test.returncode:
        return benchmark_test.returncode
    print("lane-gate self-test: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
