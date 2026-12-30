#!/usr/bin/env python3
"""Run the CI jobs a lane's change reaches, and print what ran (ov-799).

Rust tests are narrowed by default to the crates the Cargo graph says a change reaches (ov-1278); anything the
selector cannot map, and --full-rust, run the whole suite. --landing runs less (ov-1856, docs/landing-check.md):
build, Clippy and the lints, and only the changed area's crates' tests (rust-select.py changed_area: no test archive,
no reverse closure), and the browser walks the change reaches (ov-1974, landing_reach.py walk_reach). The full suite
and every walk run in CI after landing, so a wrong
skip turns main red and its red-main fix jumps the queue. rust-selection.json in the log directory names the test
binaries run and skipped. It also runs only the web vitest files the change can affect, and apple-check.sh only for
an Apple-facing file (ov-1862). Compiles, browser checks, relay and site run only for a change that reaches them, and
web builds are kept by their source between checks (ov-1878, landing_reach.py). --landing is also the local engine policy (ov-1185): bounded parallel families, release
bundle proof left to CI, and warm target kept. CI on main remains full proof. Each selection is saved with step logs.

FARCOOLER_GATE_SCCACHE=1 opts into the gate-owned compiler cache (ov-1333).
Provision it with `python3 scripts/gate_sccache.py --install` from the trusted
gate context. The cache is capped at 20 GiB, disables incremental compilation,
and leaves target/ per landing. Unset (the default) preserves the old environment.

A quarantine entry within 5 days of its expiry, or past it, is warned about up front and in the summary. Past
it, the lint fails only a change that touches the quarantined test's crate or .config/quarantine.txt (ov-1546,
docs/ci/quarantine.md); CI sets no such scope and fails on every expired entry.

A lane that says "gated alone" has to have run every full suite CI will run for
the paths it touched, under the same wrappers (test-leak-check, tmux-leak-check,
nextest --profile ci). That used to be recalled by hand from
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
a CI runner (apt-get, brew, the tmux build) are skipped, and so are
a few steps that need the Linux toolchain the web job downloads; every skip is
listed in the output with its reason. A new job in ci.yml that this script does
not know fails the self-test.

Which jobs a change reaches (ov-1189). ci-changes.py's families are the minimum
coverage: their union over the combined diff selects the platform suites.
Wire and doc-comments always run; docs and reports need no builds. Tunnel and
site retain CI coverage for every non-doc change. Wire's slow self-tests of this tooling run only when something they read changed (ov-1721,
landing_policy.SELF_TESTS); an unlisted script runs them all. --dry-run shows each skip. Cross-cutting
inputs (Cargo.lock, the protocol crate, workflows, unknown paths) run everything.
The ov-1116 reverse crate closure narrows the plain gate's default-host nextest run (ov-1268); a landing check runs
the changed area alone. In the plain gate doctests, feature checks and clippy stay full, and CI on main still runs the whole Rust suite,
so a miss is caught within one CI run.

The local gate skips the Linux-only Web downloads. A heavy job waits while the 1-minute load average
is 20 or more.

Without --landing (ov-1856), a change under services/web, crates/web or crates/client also runs CI's
journeys' walks on a fake daemon and on real runners (docs/browser-walks.md), but for
the one in three browsers (walk-reconnect.mjs engines). They need wasm-opt (brew install binaryen), Go, tmux, Playwright's
Chromium and a committed tree, and their canary daemon builds in target/web-walks.
--landing runs the web job as CI's five jobs side by side, with the sleep walk in one more (ov-1726; scripts/landing_policy.py run_web). It keeps the third-party output of its wasm, fake daemon, workday-walk and host client/daemon builds in ~/.cache/farcooler-gate (FARCOOLER_GATE_CACHE=off, or another folder).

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
import machine_limits  # noqa: E402  build jobs and load limit, from the workflow or the machine (ov-1662)
import heavy_lock as hl  # noqa: E402  the machine-wide lock, shared with scripts/heavy
from heavy_lock import LOCK_POLL, machine_lock  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Order is the order they run in: cheap and fast to fail first.
JOBS = ["wire", "doc-comments", "relay", "site", "rust", "web"]
HEAVY = {"rust", "web"}
APP_JOBS = {"rust"}
# ci.yml jobs this script covers under another name, or on purpose does not.
CI_JOB_ALIASES = {
    "wire": "wire", "rust": "rust",
    "rust-build": "rust", "rust-tests": "rust",
    "relay": "relay", "site": "site", "web-tests": "web", "web-stories": "web", "web-bundles": "web", "web-stable": "web",
    "web-browser-checks": "web", "web-walks": "web", "web-workday": "web",
}
# The local web job, in order: CI's bundles job writes the dist/ and wasm the
# check jobs download, so it runs before them. CI's stable bundle (ov-1966)
# writes the same dist/, so it runs before the canary build, as when one job
# built both.
WEB_CI_JOBS = ["web-tests", "web-stories", "web-stable", "web-bundles", "web-browser-checks", "web-walks", "web-workday"]
CI_JOBS_NOT_RUN = {
    "changes": "decides which jobs CI runs; this script does that from the diff",
    "web": "joins the Web jobs, which are run locally under one name",
    "web-deploy": "asks web.yml to deploy the client once Web and wire pass (ov-1915); a main push only",
    "dependency-audit": "reads the live advisory databases, which a landing gate on this machine does not (ov-1951); CI-only",
}

# How CI's shards name the unpacked build, after `--binaries-metadata`.
SHARD_REUSE = ('target/nextest/binaries-metadata.json --cargo-metadata target/nextest/cargo-metadata.json '
               '--target-dir-remap target --workspace-remap "$PWD"')
# Steps that set up a CI runner rather than check anything.
RUST_INSTALL = "rustup toolchain install"
RUST_TARGET_ADD = "rustup target add "
SETUP = re.compile(rf"apt-get|brew install|{RUST_INSTALL}|sdkmanager|ci-install-tmux\.sh|Install git-lfs|Install fish|sshd -V")
# What the web job downloads for Linux x86 (wasm-bindgen, binaryen, Chromium),
# through scripts/gh-download.sh since ov-1030 (curl before it), and the checks
# that read the dist those builds write (walk-device's dist stage, dist/version.json).
# Since ov-1629 the stable build and the browser install run inside
# scripts/ci-web-bundle-and-browsers.sh, so the step's text names only the script.
# Since ov-1654 the check jobs run the same script with --only browsers, which builds nothing.
WEB_BUNDLE_SCRIPT = r"ci-web-bundle-and-browsers\.sh"
WEB_STABLE_BUNDLE = WEB_BUNDLE_SCRIPT + r"(?! --only browsers)"
WEB_LINUX_ONLY = re.compile(
    rf"{WEB_BUNDLE_SCRIPT}|gh-download\.sh|curl -fsSL|playwright|WASM_BINDGEN|WASM_OPT|wasm-stable|wasm-canary|size-gate\.mjs dist|fake_daemon|crates/web/build\.sh|\./build\.sh|walk-device\.mjs dist"
)
# The web job's walks on a fake daemon and on real runners (ov-1890's `daemon` and `runner` stages), the runner
# connect walk (ov-1621) on the farcooler they build, and what only they need (ov-1508). Those that
# match WEB_LINUX_ONLY by name run here anyway; landing_policy.web_walks leaves
# them to CI when the change touches nothing they walk.
WEB_WALK = re.compile(r"test/browser/walk-[\w-]+\.mjs (?:daemon|runner)\b|--example web_workday_runner|test/e2e/connect-walk\.mjs|--example fake_daemon|\./build\.sh --channel canary --build")


class Step:
    def __init__(self, job, name, run, cwd=None, env=None, skip=None):
        self.job, self.name, self.run, self.cwd, self.env, self.skip = job, name, run, cwd, env or {}, skip
        self.walk = False
        self.nice = 0  # a landing step off the critical path runs at this lower CPU priority (ov-1656)
        # A landing step on another thread that waits for this one to end (ov-1744): `after` is the step it
        # waits for; `done` is set when a step others wait for ends, and `passed` says whether it passed.
        self.after, self.done, self.passed = None, None, None
        # The values share_archive_profile replaced, None where the step had none (ov-1744).
        self.unshared = None

    def label(self):
        # A walk's target line (landing_policy.WALK_TARGET) names no step: the summary shows the walk (ov-1974).
        lines = [l.strip() for l in self.run.splitlines()
                 if l.strip() and not l.strip().startswith(("#", "set -", 'export CARGO_TARGET_DIR="'))]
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


def expand(text, ctx):
    """Fill `${{ expr }}`. An expression this does not know is an error, never a blank."""
    def sub(m):
        expr = m.group(1).strip()
        if expr in ctx:
            return ctx[expr]
        raise KeyError(f"no value for ${{{{ {expr} }}}} in ci.yml; teach scripts/lane-gate.py")
    return re.sub(r"\$\{\{(.*?)\}\}", sub, text)


def archive_builds_the_binaries(steps):
    """Link the channel's CLI where the local suite's daemon tests look for it (ov-1724, ov-1966).

    CI's rust job checks the binaries without dev-dependencies (`cargo check --workspace --bins`) and runs no
    test that starts one; its shards link the CLI the archive brings. Here the full suite runs in this job,
    from the archive build's target/debug, so after that check come the shards' aliases and PATH line. The
    aliases point at nothing until the archive step.
    """
    for i, step in enumerate(steps):
        if not step.skip and step.run == "cargo check --workspace --bins\n":
            steps.insert(i + 1, Step(step.job, "Put this channel's CLI where the daemon tests look for it (local)",
                                     LOCAL_CLI_LINKS, step.cwd, step.env))
            return


LOCAL_CLI_LINKS = ('set -euo pipefail\nmkdir -p target/debug\n'
                   'for name in farcooler-local farcooler-preview farcooler-canary; do\n'
                   '  ln -sf "$PWD/target/debug/farcooler" "$PWD/target/debug/$name"\ndone\n'
                   'echo "$PWD/target/debug" >> "$GITHUB_PATH"\n')


def share_archive_profile(steps, produce):
    """Give every local Rust step the archive build's CARGO_PROFILE_* (ov-1744).

    CI's archive job has a runner to itself and strips symbols (ov-1725); its
    doc tests run elsewhere. Here they share one target/, and Cargo counts a
    different profile as a different build: the doc tests compiled every
    workspace crate again after the archive build had.

    A landing check that skips the archive (ov-1856) takes these back:
    landing_policy.unshare_archive_profile.
    """
    shared = {k: v for k, v in produce.env.items() if k.startswith("CARGO_PROFILE_")}
    for step in steps:
        step.unshared = {k: step.env.get(k) for k in shared}
        step.env = {**step.env, **shared}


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
        elif re.search(WEB_STABLE_BUNDLE, step.run):
            producers["stable"] = step.skip
        if re.search(r'\bnpx wrangler deploy --dry-run\b', step.run):
            channel = "canary" if re.search(r'--env\s+canary\b', step.run) else "stable"
            if producers.get(channel) and not step.skip:
                step.skip = f"{channel} web asset build skipped ({producers[channel]}); dry-run left to CI"


# CI runs some steps beside the ones after them (scripts/ci-beside.sh, ov-1966): `start NAME` with the step's
# commands between STEP lines, and `wait NAME...` where their results land. The gate reads a started step as
# those commands, in its place, and leaves out the waits, so it plans, skips and orders it as it always has.
# An `ahead-` step is a build a later step repeats, which the gate makes ahead its own way (build_ahead).
BESIDE_START = re.compile(
    r"\A\S*ci-beside\.sh start ([A-Za-z0-9_-]+)(?: --after [A-Za-z0-9_-]+)? <<'STEP'\n(.*\n)STEP\n?\Z", re.S)
BESIDE_WAIT = re.compile(r"\A\S*ci-beside\.sh wait(?: [A-Za-z0-9_-]+)+\n?\Z")


# The rust job's systemd test and the canary runner it builds for it (ov-2017) need Ubuntu with real
# systemd, passwordless sudo and lingering, sshd and a user agent (ov-1659). And what CI's jobs do for each
# other, never a check (ov-1966): a wait for another job's artifacts (scripts/ci-await-artifacts.sh).
CI_ONLY_SYSTEMD = re.compile(r"\bthe Linux runner \(systemd\) test\b")
CI_AWAIT = re.compile(r"\A\S*ci-await-artifacts\.sh --job ")


def beside_in_place(run):
    """A step's commands as the gate runs them: a started step's own, and None for a wait or a build ahead."""
    if BESIDE_WAIT.match(run):
        return None
    started = BESIDE_START.match(run)
    if started:
        return None if started[1].startswith("ahead-") else started[2]
    if "ci-beside.sh" in run and run.strip() != "./scripts/ci-beside.sh --self-test":
        raise ValueError(f"ci.yml uses ci-beside.sh in a shape scripts/lane-gate.py does not read: {run!r}")
    return run


def steps_for(job, workflows, ctx):
    """The Steps of one job, skip reasons attached."""
    text = workflows["ci"]
    if job == "doc-comments":
        base = ctx["base"]
        return [
            Step(job, "self-test", "./scripts/doc-comment-check.py --self-test\n"),
            Step(job, "this lane's commits", f"./scripts/doc-comment-check.py --base {base} --head HEAD\n"),
        ]
    ids = [job]
    if job == "web":
        # CI runs these in parallel (ov-1654); here they run in this order, the
        # bundles before the checks that read them, in one tree.
        ids = WEB_CI_JOBS
    steps = []
    for ci_id in ids:
        block = job_block(text, ci_id)
        if block is None:
            raise KeyError(f"ci.yml has no job {ci_id}")
        for name, run, wd, env in parse_steps(block):
            run = beside_in_place(run)
            if run is None:
                continue
            if ci_id == "web-stories":
                # CI checks the stories in two halves (ov-2015); here one run checks them all.
                run = run.replace(" --shard ${{ matrix.shard }}/2", "")
            skip = None
            hay = name + "\n" + run
            if SETUP.search(hay):
                skip = "installs a toolchain on a CI runner"
            elif CI_ONLY_SYSTEMD.search(name or ""):
                skip = "the Linux runner's test under real systemd, which only CI's Ubuntu runner can run (ov-1659)"
            elif CI_AWAIT.search(run):
                skip = "waits for another CI job's upload; here the bundles are built first, in this tree"
            elif job == "web" and ci_id != "web-tests" and run.strip() == "npm ci":
                skip = "the local Web jobs share the dependencies installed by web-tests"
            elif job == "web" and not WEB_WALK.search(run) and WEB_LINUX_ONLY.search(hay):
                skip = "needs the Linux x86 wasm toolchain CI downloads; left to CI"
            if not skip:  # a skipped step is never run, so its expressions need no value
                env = {k: expand(v, ctx) for k, v in env.items()}
                run = expand(run, ctx)
            step = Step(job, name, run, wd, env, skip)
            step.walk = job == "web" and not skip and bool(WEB_WALK.search(run))
            step.ci = ci_id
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
        prefix, sep, reuse = run.partition(" --binaries-metadata ")
        match = re.fullmatch(
            r"(\./scripts/test-leak-check\.py -- \./scripts/tmux-leak-check\.py -- (?:python3 scripts/quarantine\.py run -- )?cargo nextest run --profile \S+) --no-fail-fast",
            prefix.strip())
        if not sep or not match:
            raise ValueError("cannot derive an unfiltered local Rust suite from CI's shard command")
        reuse, partitions = re.subn(r" --partition hash:\$\{\{ matrix\.shard \}\}/\d+$", "", reuse.strip())
        if partitions != 1 or " -E " in f" {reuse} ":
            raise ValueError(f"CI's Rust shard command must end in exactly one --partition and no filter: {reuse!r}")
        build_steps = parse_steps(job_block(text, "rust-build") or [])
        build = [p for p in build_steps if p[0] == "Build the runtime binaries and test archive"]
        if len(build) != 1 or not re.fullmatch(r"\./scripts/rust-archive\.sh (\S+)\n?", build[0][1]):
            raise ValueError("CI's Rust archive job must run scripts/rust-archive.sh and nothing else")
        archive_file = build[0][1].split()[1]
        # CI's shards run that archive unpacked: proven and extracted to one
        # folder, packed from it, and fetched into the workspace (ov-1725).
        script = "\n".join(p[1] for p in build_steps)
        if (reuse != SHARD_REUSE
                or f'rust-shards.py --archive {archive_file} --out target/shard-inventories --extract-to "$RUNNER_TEMP/proof"' not in script
                or 'ci-test-bundle.py pack --from "$RUNNER_TEMP/proof" ' not in script
                or not any("ci-test-bundle.py fetch --name rust-tests --into .\n" in p[1] + "\n"
                           for p in parse_steps(shard))):
            raise ValueError("CI's Rust shards must run the archive its build job produces")
        archive = archive_file + ' --extract-to . --extract-overwrite --workspace-remap "$PWD"'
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
                     aliases + gate_prefix + " --no-fail-fast --archive-file " + archive + "\n", wd,
                     # A shard's thread count is for a 4-CPU runner (ov-2016); here landing_policy.py sets it.
                     {k: v for k, v in env.items() if k != "NEXTEST_TEST_THREADS"})
        before_doc = next((i for i, step in enumerate(steps)
                           if step.run.strip() == "cargo test --workspace --doc"), len(steps))
        steps[before_doc:before_doc] = [produce, local]
        archive_builds_the_binaries(steps)
        share_archive_profile(steps, produce)
    if job == "web":
        web_asset_skips(steps)
        web_test_modules(steps)
    vitest_verdicts(job, steps)
    return steps


# The vitest suites whose failing tests the gate judges (ov-1807): their `npm test` runs under scripts/gate-flaky.py,
# which reruns each failing test alone 3 times, then on the landing base. CI on main runs `npm test` bare.
VITEST_SUITES = {"relay": "services/relay", "web": "services/web"}


def vitest_verdicts(job, steps):
    for step in steps:
        if (job in VITEST_SUITES and not step.skip and step.run.strip() == "npm test"
                and (step.cwd or "").rstrip("/") == VITEST_SUITES[job]):
            step.run = f"python3 ../../scripts/gate-flaky.py vitest --suite {job} -- npm test\n"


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
        module = Step("web", "web module for the browser checks (local)",
                      '../../crates/web/test-module.sh "$MODULE_DIR"\n',
                      "services/web", {"MODULE_DIR": out})
        module.ci = "web-bundles"  # CI's bundles job makes what the checks load
        steps.insert(i, module)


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


FAMILY_JOBS = {"rust": {"rust"}, "web": {"web"}, "relay": {"relay"}}


def jobs_for(files, commands, families):
    """{job: [paths]}. CI families are the floor except reviewed script users.

    Unknown scripts and workflows take CI's full fallback too.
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
            add({"site"}, f)
    return reach


def rust_proposal(repo, args, chosen, landing_policy, inputs=()):
    """The Rust selection for this gate run: on by default (ov-1278), full when --full-rust says so or the selector cannot map a change.

    A landing check runs only the changed area's crates (ov-1856); the full suite runs in CI after landing.
    """
    if "rust" not in chosen:
        return {"full": True, "packages": [], "reasons": ["Rust not reached"], "selected_binaries": [], "skipped_binaries": []}
    if args.full_rust:
        return landing_policy.forced_full(repo, load_module, "--full-rust")
    if getattr(args, "landing", False):
        return landing_policy.area_selection(repo, inputs, load_module)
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


def quarantine_scope(repo, files, tmp, ctx, today=None):
    """Name the changed paths to scripts/quarantine.py, so an expired entry fails only a landing that
    touches its crate or the list; return the expiry warnings to print (ov-1546). CI never sets this."""
    script, listing = repo / "scripts/quarantine.py", repo / ".config/quarantine.txt"
    if not (script.is_file() and listing.is_file()):
        return []
    quarantine = load_module("gate_quarantine", script)
    if not hasattr(quarantine, "notices"):  # --worktree may gate a tree from before ov-1546
        return []
    scope = tmp / "quarantine-changed-files.txt"
    scope.write_text("".join(f"{path}\n" for path in files))
    ctx["quarantine.changed"] = str(scope)
    today = today or quarantine.utc_today()
    entries, _problems = quarantine.parse(listing.read_text(), today, files, repo)  # the lint reports problems
    return quarantine.notices(entries, today)


def wait_for_load(limit=None, poll=30):
    hl.wait_for_load(machine_limits.load_limit() if limit is None else limit, poll)


COUNTS = [
    (re.compile(r"Summary \[.*?\]\s+(\d+) tests? run: (\d+) passed"), "nextest", 2),
    (re.compile(r"test result: ok\. (\d+) passed"), "doc/unit", 1),
    (re.compile(r"Test run with (\d+) tests?"), "swift-testing", 1),
    (re.compile(r"Tests\s+(\d+) passed"), "vitest", 1),
    (re.compile(r"UI tests that ran: (\d+) in"), "ui", 1),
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
    return ", ".join(parts)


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


def checked_rust_version(repo, env):
    pin = repo / "rust-toolchain"
    try:
        expected = pin.read_text().strip()
    except OSError as e:
        raise ValueError(f"cannot read Rust version from {pin}: {e.strerror}") from e
    if not re.fullmatch(r"\d+\.\d+\.\d+", expected):
        raise ValueError(f"{pin} must contain an exact Rust version")

    rustc = env.get("RUSTC") or env.get("CARGO_BUILD_RUSTC") or "rustc"
    try:
        out = subprocess.run([rustc, "--version"], cwd=repo, env=env,
                             capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ValueError(f"could not check Rust {expected} with {rustc} --version: {e}") from e
    if out.returncode:
        raise ValueError(f"could not check Rust {expected}: {out.stderr.strip() or f'{rustc} exited {out.returncode}'}")
    version = out.stdout.strip()
    if version.split()[:2] != ["rustc", expected]:
        raise ValueError(f"Rust version mismatch: expected {expected} from rust-toolchain, found {version or 'no version'}")
    print(f"lane-gate: {version}", flush=True)
    return version


def toolchain_preflight(chosen, repo, env, system=None, machine=None, node_candidates=None):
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
    return result


# These are command budgets, even when CI puts a download and a check in the
# same shell block. Builds and tests use only the inactivity check.
NETWORK_LIMITS = (
    (re.compile(r"git fetch\b"), 120),
    (re.compile(r"(?:npm (?:ci|install)|npx playwright-core install|cargo fetch|rustup target add)\b"), 300),
    (re.compile(r"(?:curl|wget)\s"), 300),
    # Installing the pinned generator also compiles it on a cold machine.
    (re.compile(r"cargo install typeshare-cli\b"), 1800),
)
STEP_IDLE_SECONDS = 15 * 60
STEP_TIMEOUT = "lane-gate: step timed out: "
# The engine reads this too: only the gate's own self-tests failed, so the group waits and no ticket goes back (ov-2220).
SELF_TESTS_HELD = "lane-gate: self-tests held: "
SELF_TEST_JOB = "self-test-"  # gate_self_tests.take's jobs


def bound_network_commands(run):
    guard = shlex.join((sys.executable, process_guard.__file__, "--network"))
    lines = []
    for line in run.splitlines(keepends=True):
        command = line.lstrip()
        for pattern, seconds in NETWORK_LIMITS:
            if pattern.match(command):
                line = f"{line[:len(line) - len(command)]}{guard} {seconds} {command}"
                break
        lines.append(line)
    return "".join(lines)


def plan_dependency_downloads(plans, chosen):
    """Give the cold-cache fetches their own budgets before compiling."""
    for job in chosen:
        steps = plans[job]
        if not any(not step.skip for step in steps):
            continue
        downloads = []
        if job in {"rust", "web"}:
            cargo = "cargo fetch --locked\n"
            if job == "web":
                cargo += "cargo fetch --locked --manifest-path crates/web/Cargo.toml\n"
            cargo += 'echo "CARGO_NET_OFFLINE=true" >> "$GITHUB_ENV"\n'
            downloads.append(Step(job, "Fetch Cargo dependencies", cargo))
        steps[:0] = downloads


@contextlib.contextmanager
def active_step(logdir, step):
    # Each family worker has its own file. Publish atomically so a plan read
    # can never see a half-written start timestamp or step label.
    progress = logdir / "active-steps"
    progress.mkdir(exist_ok=True)
    # The quick checks of one job run side by side (ov-1878); web's families are jobs of their own here.
    own = getattr(step, "github", "")
    path = progress / f"{step.job}{own if own.startswith('-quick') else ''}.json"
    pending = path.with_suffix(".tmp")
    pending.write_text(json.dumps({"label": f"{step.job} · {step.name or step.label()}",
                                   "since_ms": time.time_ns() // 1_000_000}))
    pending.replace(path)
    try:
        yield
    finally:
        path.unlink(missing_ok=True)


def run_step(step, repo, env, logdir, tmp, fail_fast=False, *, quick=False, landing=False):
    # Web's families share one RUNNER_TEMP but not these files (ov-1726).
    own = getattr(step, "github", "")
    gh_env, gh_path = tmp / ("github_env" + own), tmp / ("github_path" + own)
    gh_output = tmp / ("github_output" + own)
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
    started = time.monotonic()
    command = step.run
    if getattr(step, "nice_builds", False):
        import landing_policy
        command = landing_policy.nice_builds(command)
    card_file = None
    if VERDICT_STEP.search(step.run):
        e["GATE_STEP_LOG"] = str(log)  # the log a flake's or red-main card names (ov-1807)
        if landing:  # only a landing files cards, and only a suite's own: a self-test's made-up flake never does
            card_file = tmp / "gate_cards"
            card_file.write_text("")
            e["GATE_CARD_FILE"] = str(card_file)
        # One file for the whole gate, so the suites' failing tests add up to its limit of 5, whichever family runs them.
        e["GATE_FAILING_TALLY"] = str((logdir / FAILING_TALLY).absolute())  # a step runs in its own cwd
    if landing:
        command = bound_network_commands(command)
        e["FARCOOLER_LANDING_PYTHON"] = sys.executable
        e["FARCOOLER_LANDING_CHECK"] = "1"  # one-export.mjs waits 5 minutes at most for its turn (ov-2232)
    with (active_step(logdir, step) if landing else contextlib.nullcontext()), open(log, "w") as f:
        # The supervisor owns the step's session, including when the gate dies.
        # It also reaps children before returning a failure to fail-fast callers.
        argv = ["bash", "-e", "-c", command]
        if getattr(step, "nice", 0):
            argv = ["nice", "-n", str(step.nice)] + argv
        code = process_guard.run(argv, cwd=cwd, env=e,
                                 stdout=f, stderr=subprocess.STDOUT,
                                 idle=STEP_IDLE_SECONDS if landing else 0).returncode
    secs = time.monotonic() - started
    if card_file:
        file_cards(card_file, repo, e, log)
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


def file_cards(card_file, repo, step_env, log):
    """File the cards a suite's step asked for, saying in its log what became of each (ov-1807).

    Here and not in the step: its PATH leads to the candidate's own farcooler-canary, which is another channel's and
    starts a farcoolerd, and the leak checks around the suite fail on that. This uses the installed CLI and the
    gate's own environment, whose FARCOOLER_WORKSPACE names the board. The step's exit code is already decided."""
    try:
        if not card_file.exists() or not card_file.stat().st_size:
            return
        import gate_verdict
        with open(log, "a") as f:
            gate_verdict.file_cards(
                card_file, gate_verdict.board_cli([repo, step_env.get("CARGO_TARGET_DIR"), os.environ.get("CARGO_TARGET_DIR")]),
                lambda line: print(line, file=f, flush=True))
    except Exception as e:  # noqa: BLE001 -- run_step's caller would read a raise here as the step's failure
        print(f"lane-gate: could not file a card: {type(e).__name__}: {e}", flush=True)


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
    for tool, hint in (("npm", "install Node"), ("cargo", "install Rust with rustup")):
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


def self_tests_held(rows):
    """What to say when every failed row is a gate self-test's, each already rerun once; else ""."""
    failed = [r for r in rows if str(r[2]).startswith("FAIL")
              and not (r[0] == "landing" and r[1].endswith("wall time"))]  # a total of the rows, not a step
    if not failed or not all(r[0].startswith(SELF_TEST_JOB) for r in failed):
        return ""
    job, label, result = failed[0][:3]
    more = f"; {len(failed) - 1} more failed" if len(failed) > 1 else ""
    return f"{label} ({result}{more})"


def run_step_safely(step, repo, env, logdir, tmp, fail_fast=False, *, quick=False, landing=False, announce=True):
    """(result, seconds, counts, ok, log, output) for one step; never raises.

    A tool the host lacks, a directory a failed step never made, or anything
    else this script trips over becomes that step's FAIL row, so the summary
    table still prints for every step that did run (ov-802)."""
    reason = blocker(step, repo, {**env, **step.env})
    if reason:
        return f"FAIL: {reason}", 0.0, "", False, None, reason
    was_shallow = is_shallow(repo)
    try:
        code, secs, output, log = run_step(step, repo, env, logdir, tmp, fail_fast, quick=quick, landing=landing)
    except Exception as e:  # noqa: BLE001 -- any crash is this step's failure
        reason = DISK_FULL if hl.disk_full(e) else f"lane-gate could not run it: {type(e).__name__}: {e}"
        return f"FAIL: {reason}", 0.0, "", False, None, reason
    if not was_shallow and is_shallow(repo):
        # Never leave the shared repository shallow: it breaks every other worktree and lane.
        return (f"FAIL: this step made the shared git repository shallow (a `git fetch --depth` or `--shallow-since`); "
                f"repair with `git fetch --unshallow`, and fetch without a depth", secs, count_tests(output), False, log, output)
    result = "pass" if code == 0 else f"FAIL (exit {code})"
    if landing and code == 124:
        reason = next((line for line in reversed(output.splitlines())
                       if line.startswith(("process-guard: failed after", "landing network:"))
                       and "retrying once" not in line), None)
        if reason:
            result += f"; {reason}"
            if announce:
                print(f"{STEP_TIMEOUT}{step.job} · {step.name or step.label()} ({reason})", flush=True)
    gap = "" if code == 0 else env_gap(step, output)
    if gap:
        result += f" [env-gap: {gap}]"
    if code != 0 and NO_SPACE.search(output):
        result += "; the disk is full (\"No space left on device\" in its output)"
    verdicts = VERDICT_LINE.findall(output)
    if verdicts:
        VERDICT_LINES.extend(verdicts)
        counts = {}
        for line in verdicts:
            kind = line.split(":")[1].strip()
            counts[kind] = counts.get(kind, 0) + 1
        result += "; verdicts: " + ", ".join(f"{n} {kind}" for kind, n in counts.items()) + " (listed below)"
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
# The steps whose failing tests are judged, and may file cards: the suites' own runs, not a self-test.
VERDICT_STEP = re.compile(r"gate-flaky\.py (run|vitest) ")
# scripts/gate_verdict.py's line per failing test (ov-1807): its verdict and the reruns behind it.
VERDICT_LINE = re.compile(r"^VERDICT: .+$", re.M)
VERDICT_LINES = []
FAILING_TALLY = "failing-tests.tsv"  # in the gate's log directory: each failing test the suites judged, for the gate's limit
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

    It cannot say whose they are: a sibling lane's tests leave the same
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
    # Only this gate's own diff scopes the quarantine expiry, never an outer gate's (ov-1546).
    env.pop("QUARANTINE_CHANGED_FILES", None)
    # Only this gate's base (verdict_env), card file and tally (run_step), never an outer gate's (ov-1807).
    for key in ("GATE_BASE", "GATE_CARD_FILE", "GATE_FAILING_TALLY", "GATE_VITEST_DIR"):
        env.pop(key, None)
    if ctx.get("quarantine.changed"):
        env["QUARANTINE_CHANGED_FILES"] = ctx["quarantine.changed"]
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
            "runner.os": "macOS", "runner.arch": "ARM64"}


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
    env.setdefault("CARGO_BUILD_JOBS", str(machine_limits.build_jobs()))
    if scratch := os.environ.get("FARCOOLER_SCRATCH"):
        env.setdefault("CARGO_TARGET_DIR", str(pathlib.Path(scratch) / "target"))
    if not args.dry_run:
        checked_rust_version(repo, env)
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
    ap.add_argument("--landing", action="store_true", help="local landing: parallel families; the changed area's Rust tests and the browser walks the change reaches (ov-1974); CI runs the full suite, every walk and release bundle proof after landing (ov-1856)")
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
    review.add_argument("--quick-only", action="store_true", help="run just the landing check's lints, type checks and file budgets, before review; reports every failure")
    review.add_argument("--clippy-only", action="store_true", help="run landing Clippy commands on changed workspace crates before review")
    ap.add_argument("--wait-for-load", action="store_true", help="wait for the machine's load to drop before heavy jobs")
    ap.add_argument("--disk-preflight", action="store_true", help="landing disk admission only; no builds or lock wait")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args(argv)
    if args.quick_only:
        # Every failure, not the first: each trip back to the builder costs far more than the rest of these (ov-2087).
        args.landing, args.fail_fast = True, False
    if args.self_test:
        if not os.environ.get("LANE_GATE_TEST_FIXTURE"):
            return process_guard.run_self_test([sys.executable, __file__, "--self-test-worker"])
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
    if getattr(args, "landing", False):
        landing_policy.pin_build_stamp(os.environ, repo)
    validate_base(repo, args.base)
    if args.landing and not args.quick_only:
        args.base = landing_policy.fold_base(repo, args.base)
    workflows = {"ci": (repo / ".github/workflows/ci.yml").read_text()}
    # Use a placeholder while selecting families. Even gettempdir() probes
    # capacity by creating and unlinking a file; defer it until after admission.
    tmp = repo / ".lane-gate-plan"
    ctx = make_ctx(repo, tmp, args.base)
    changes = load_module("ci_changes", repo / "scripts" / "ci-changes.py")
    # Admission checked the supplied engine base before consulting fold evidence.
    inputs = changed_inputs(repo, args.base, enforce_engine=False)
    files = sorted({f for _, f in inputs})

    plans = {j: steps_for(j, workflows, ctx) for j in JOBS}
    import landing_policy
    landing_policy.workflow_checks(plans, files, Step, args.landing, repo, inputs)
    commands = {j: "\n".join(s.run for s in plans[j] if not s.skip) for j in JOBS}
    reach = jobs_for(files, commands, changes.families)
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
    expiring = quarantine_scope(repo, files, tmp, ctx)
    plans = {j: steps_for(j, workflows, ctx) for j in JOBS}
    walks = landing_policy.workflow_checks(plans, files, Step, args.landing, repo, inputs)
    if args.landing and walks and not args.quick_only:
        print(f"lane-gate: {walks}", flush=True)
    if args.landing:
        landing_policy.select_landing_self_tests(plans, inputs)  # ov-1867
    else:
        landing_policy.select_self_tests(plans["wire"], inputs)  # ov-1721
    landing_policy.select_quarantine_test(plans["rust"], inputs)  # ov-1793

    quick = {}
    if args.landing:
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
        if "wire" in chosen:
            quick["wire"] += landing_policy.map_check(repo, inputs, args.base, Step)  # ov-2248

        if not args.quick_only and "wire" in chosen and "scripts/daemon-layers-counts.txt" in files:
            quick["wire"].append(Step("wire", "Daemon counts against fold base",
                f"./scripts/daemon-layers.py --counts-not-grown {shlex.quote(args.base)}\n"))
        if not args.quick_only:
            plan_dependency_downloads(plans, chosen)

    # --only (or --skip) leaves out jobs the diff reaches. Say so here, and again in the summary, which is
    # what gets pasted into a report: a summary that reads "all steps passed" must not stand for a gate it skipped.
    if args.landing and not args.quick_only:  # ov-1862
        landing_policy.select_apple_check(plans["rust"], repo, inputs, args.base)
        if "web" in chosen:
            print("lane-gate: " + landing_policy.select_web_tests(plans["web"], repo, inputs, load_module))
    if args.landing:
        if "web" in chosen:
            landing_policy.select_web_job(plans["web"], repo, inputs, load_module)  # ov-1867
        said = landing_policy.select_reached({j: plans[j] for j in chosen}, repo, inputs, load_module)
        if args.quick_only:
            landing_policy.review_checks(quick, plans, chosen, repo, inputs)  # ov-2087
        else:
            print("lane-gate: " + said)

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
    for line in expiring:
        print(f"lane-gate: {line}", flush=True)
    if args.dry_run:
        if not args.quick_only:
            prepare_build_plan(repo, args, chosen, plans, inputs)
        shutil.rmtree(tmp, ignore_errors=True)
        phases = [("quick checks", quick)] if quick else []
        if not args.quick_only:
            setup, plans = split_rust_target_setup(chosen, plans)
            if setup:
                phases.append(("Rust target setup", setup))
            phases.append(("", plans))
        for phase, phase_plans in phases:
            if phase:
                print(f"\n{phase}:")
            for j in chosen:
                if not phase_plans.get(j):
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
    (logdir / FAILING_TALLY).unlink(missing_ok=True)  # an earlier gate's in the same directory is not this one's
    tracked_before = tracked_state(repo)
    if args.landing and not args.quick_only:
        import machine_budget
        args.budget = machine_budget.open_budget()  # every family's steps, and other gates', draw on it (ov-1887)
    rows, failed = [], True  # until run_jobs says otherwise: an exception is a failure
    try:
        # CI's setup steps tell us which selected jobs need Rust.
        if not args.quick_only and any(RUST_INSTALL in step.run for job in chosen for step in plans[job]):
            try:
                version = checked_rust_version(repo, base_env(repo, tmp, ctx))
            except ValueError as e:
                rows.append(("lane-gate", "rustc --version", f"FAIL: {e}", "", ""))
                return 1
            rows.append(("lane-gate", "rustc --version", version, "", ""))
        began = time.monotonic()
        failed = run_quick(quick, rows, repo, tmp, ctx, logdir, args, together=args.landing)
        if not failed and not args.quick_only:
            try:
                proposal = prepare_build_plan(repo, args, chosen, plans, inputs)
            except ValueError as e:
                rows.append(("lane-gate", "toolchain or build planning", f"FAIL: {e}", "", ""))
                failed = True
            else:
                write_rust_evidence(logdir, proposal)
                failed = run_jobs(chosen, plans, rows, repo, tmp, ctx, logdir, args, carry_dependencies=True)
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
        if getattr(args, "budget", None):
            args.budget.close()
        try:
            if not args.quick_only:
                print_summary(rows, repo, args.base, logdir, failed, left_out if partial else [], summary_path(repo),
                              expiring)
            elif not failed:
                ran = sum(1 for row in rows if not row[2].startswith("skipped"))
                print(f"lane-gate: quick checks passed ({ran} in {time.monotonic() - began:.0f} s)", flush=True)
                if not log_path:  # nobody reads a pass's logs, and every build step ends in one
                    shutil.rmtree(logdir, ignore_errors=True)
        except OSError as e:  # the table is on screen; only the saved copy needs room
            print(f"lane-gate: could not save the summary file: {e.strerror or e}", flush=True)
        if args.landing and (held := self_tests_held(rows)):
            print(f"{SELF_TESTS_HELD}{held}", flush=True)
        shutil.rmtree(tmp, ignore_errors=True)
    if not failed and not partial and not args.keep_target and not args.landing and not args.dry_run:
        clean_target_after_pass(repo)
    return 1 if failed else 0


def prepare_build_plan(repo, args, chosen, plans, inputs):
    if not args.dry_run:
        args.toolchain_env = toolchain_preflight(chosen, repo, os.environ)
    import landing_policy
    proposal = rust_proposal(repo, args, chosen, landing_policy, inputs)
    for step in plans["rust"] if "rust" in chosen else ():
        if not step.skip:
            landing_policy.apply_rust("rust", step, proposal)
    if args.landing and "rust" in chosen:
        plans["rust"] = landing_policy.build_apart(plans["rust"])
    if args.landing:
        print("lane-gate: local landing Rust selection: " + "; ".join(proposal["reasons"]))
        print(f"lane-gate: landing families: {landing_policy.families(chosen)}; workers: {args.workers}")

    if "rust" in chosen:
        print(f"lane-gate: Rust impact: {rust_impact(repo, inputs)}")
        if proposal is None:
            print("lane-gate: Rust coverage: full suite (selection unavailable)")
        elif proposal["full"]:
            print("lane-gate: Rust coverage: full suite (" + "; ".join(proposal["reasons"]) + ")")
        elif proposal.get("area"):
            print(f"lane-gate: Rust coverage: the changed area only ({', '.join(proposal['packages']) or 'no crate'}); "
                  f"{len(proposal['skipped_binaries'])} test binaries left to CI after landing (ov-1856)")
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


def verdict_env(repo, ctx):
    """The landing base a failing test is run on (ov-1807)."""
    base = subprocess.run(["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", f"{ctx['base']}^{{commit}}"],
                          capture_output=True, text=True).stdout.strip()
    return {"GATE_BASE": base or ctx["base"]}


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


def run_quick(quick, rows, repo, tmp, ctx, logdir, args, *, together=False):
    import copy

    settings = copy.copy(args)
    settings.no_load_wait = True
    if together:
        return run_quick_together(quick, rows, repo, tmp, ctx, logdir, settings)
    for job, steps in quick.items():
        if not steps:
            continue
        job_tmp = tmp / ("quick-" + job)
        job_tmp.mkdir()
        if run_one_job(job, quick, rows, repo, job_tmp, ctx, logdir, settings, quick=True):
            return True
    return False


QUICK_WORKERS = 6
NETWORK_FAILED = "landing network:"  # run_step_safely's reason when process_guard gave up on a bounded network command


def run_quick_together(quick, rows, repo, tmp, ctx, logdir, settings):
    """A landing check's quick checks, QUICK_WORKERS at a time: 43 small scripts took 27 s in a row (ov-1878).

    Each reads the tree or works in its own temporary folder. Those that fetch share git's FETCH_HEAD, so they
    go one after another. With fail_fast a failure starts no more of them; the builds wait for them all, as before.
    A review's lints wait for their `npm ci` (ov-2087): the installs start first and the waiting ones last, so
    waiting never takes the place an install needs."""
    import threading
    from concurrent.futures import ThreadPoolExecutor
    installs, chains, fetching, waiting = [], [], [], []
    for job, steps in quick.items():
        for step in steps:
            if "git fetch " in step.run:
                fetching.append((job, step))
            else:
                (waiting if step.after else installs if step.done else chains).append([(job, step)])
    chains = installs + chains + ([fetching] if fetching else []) + waiting
    stop = threading.Event()

    def one(numbered):
        number, chain = numbered
        own, failed = [], False
        for at, (job, step) in enumerate(chain):
            if stop.is_set():
                break
            folder = tmp / f"quick-{number}-{at}"
            folder.mkdir()
            step.github = f"-quick-{number}"
            if run_one_job(job, {job: [step]}, own, repo, folder, ctx, logdir, settings, quick=True):
                if getattr(settings, "quick_only", False) and step.done and NETWORK_FAILED in own[-1][2]:
                    # The network's failure, not the candidate's: a builder can't fix it, and the landing check runs these too.
                    print(f"lane-gate: {step.label()} in {step.cwd} had no network; its checks are left to the landing check", flush=True)
                    continue
                failed = True
                if getattr(settings, "fail_fast", False):
                    stop.set()
        return failed, own
    with ThreadPoolExecutor(QUICK_WORKERS) as pool:
        results = list(pool.map(one, enumerate(chains)))
    for _, own in results:
        rows.extend(own)
    return any(failed for failed, _ in results)


def split_rust_target_setup(chosen, plans):
    """Rust and Web share a toolchain locally. Install their targets in serial."""
    setup, builds = {}, dict(plans)
    for job in chosen:
        targets = [step for step in plans.get(job, ()) if not step.skip and step.run.startswith(RUST_TARGET_ADD)]
        if targets:
            setup[job] = targets
            builds[job] = [step for step in plans[job] if step not in targets]
    return setup, builds


def run_jobs(chosen, plans, rows, repo, tmp, ctx, logdir, args, *, carry_dependencies=False):
    """Run every chosen job's steps, appending a row per step to `rows`. True if any failed.

    `carry_dependencies` moves the machine's one store of compiled crates into repo/target and back, stripping
    that target. Only gate() asks for it, so a test that calls this with the real checkout can't empty
    the store (ov-1867)."""
    failed = False
    heavy = [j for j in chosen if j in HEAVY] and hl.lock_wanted(getattr(args, "no_lock", False))
    between = getattr(args, "release_between_jobs", False)
    landing = getattr(args, "landing", False)
    held = bool(os.environ.get(hl.HELD_ENV))
    waits = not getattr(args, "no_load_wait", False)
    if heavy and waits and not held and not between:
        if getattr(args, "wait_for_load", False) and not landing:
            hl.wait_for_load(machine_limits.load_limit(), load=hl.load5)
        elif getattr(args, "wait_for_load", False):
            # The builders are paused for this gate, so the one-minute average falls within minutes of the pause;
            # the five-minute one would count their work for far longer (ov-1732).
            hl.wait_for_load(machine_limits.load_limit(), load=hl.load1)
        elif not landing:
            wait_for_load()
    # A builder never waits for load while it holds the heavy lock, its own or its parent's (ov-1732).
    under = args
    if not landing and (held or heavy):
        under = copy.copy(args)
        under.no_load_wait = True
    cache_session = contextlib.nullcontext()
    if os.environ.get("FARCOOLER_GATE_SCCACHE") == "1":
        import gate_sccache
        if between:
            raise ValueError("sccache requires holding the heavy lock across jobs")
        cache_session = gate_sccache.session(logdir)
    # By default one place in line covers all of this gate's heavy jobs, so gates finish one after
    # another, oldest first; releasing between jobs made nine gates each take nine times as long (ov-836).
    # Always acquire heavy before cache. Reversing the order can deadlock gates.
    # A landing gate passes a holder the engine paused for it.
    priority = {"landing": True} if landing else {}
    cache_lock = contextlib.nullcontext(None)
    if landing and heavy:
        import landing_policy
        cache_lock = landing_policy.build_cache_lock(landing_policy.build_cache_root())
    with (machine_lock(repo, "gate: " + ", ".join(j for j in chosen if j in HEAVY), **priority) if heavy and not between else contextlib.nullcontext()), cache_session, cache_lock as cache_root:
        if getattr(args, "landing", False):
            import landing_policy
            import gate_disk
            gate_disk.admit(repo, chosen)
            if between:
                raise ValueError("--landing cannot release the gate lock between parallel jobs")
        setup, plans = split_rust_target_setup(chosen, plans)
        if setup:
            setup_tmp = tmp / "rust-target-setup"
            setup_tmp.mkdir()
            if run_quick(setup, rows, repo, setup_tmp, ctx, logdir, args):
                return True
        if getattr(args, "landing", False):
            # The landing gate is not a builder: it keeps its place while it waits.
            if any(j in HEAVY for j in chosen) and waits:
                wait_for_load()
            # Wait once before admission, not once per family: our own workers
            # raise load and must not make later families wait on this gate.
            admitted = copy.copy(args)
            admitted.no_load_wait = True
            # Web's families are admitted one by one under the same limit, and
            # share a build cache only while this gate holds the cache's own lock,
            # taken without waiting. The heavy lock is no proof of sole use: a
            # builder the engine paused is passed by the gate and keeps cargo's
            # flock on the cached target (ov-1726).
            admitted.web_load_limit = None if args.no_load_wait else machine_limits.load_limit()
            admitted.build_cache = cache_root
            if not carry_dependencies or "rust" not in chosen or os.environ.get("CARGO_TARGET_DIR"):
                return landing_policy.run(chosen, plans, rows, repo, tmp, ctx, logdir, admitted, run_one_job)
            # The engine gives each landing a fresh checkout, and so a cold target (ov-1867).
            import landing_area
            import landing_tree
            def say(line):  # in the table too: a store that can't work passes the gate and only costs minutes
                print(line, flush=True)
                rows.append(("rust", "compiled dependencies", line.removeprefix("lane-gate: compiled dependencies").lstrip(": "), "", ""))
            def families():
                return landing_policy.run(chosen, plans, rows, repo, tmp, ctx, logdir, admitted, run_one_job)
            if not landing_tree.web_builds_rust(plans if "web" in chosen else {}):  # ov-1892
                with landing_tree.opened(repo, say) as admitted.build_tree:
                    if admitted.build_tree:
                        before = tracked_state(admitted.build_tree)
                        failed = families()
                        if failed:
                            landing_tree.drop_if_broken(admitted.build_tree, logdir, say)
                        row = tracked_change_row(before, admitted.build_tree)
                        rows.extend([row] if row else [])
                        return failed or bool(row)
            (repo / "target").mkdir(exist_ok=True)
            landing_area.take(repo, repo / "target", say)
            try:
                return families()
            finally:
                landing_area.keep(repo, repo / "target", say)
        for j in chosen:
            locked = bool(heavy) and between and j in HEAVY
            if locked and waits and not held:
                wait_for_load()
            with (machine_lock(repo, j) if locked else contextlib.nullcontext()):
                failed = run_one_job(j, plans, rows, repo, tmp, ctx, logdir, under) or failed
            if failed and getattr(args, "fail_fast", False):
                break
    return failed


# A jobserver FIFO: run_web's (ov-1726), or the machine budget's (ov-1887).
KEEP_ENV = {"MAKEFLAGS"}


def at_job_temp(step, planned, tmp):
    """`step` with the plan's ${{ runner.temp }} moved to this job's RUNNER_TEMP.

    The plan fills the expression in before --landing gives each job its own
    folder, while a command's $RUNNER_TEMP names that folder. Without this, one
    step writes where the next doesn't look (ov-1508). KEEP_ENV is left alone:
    run_web already names those paths in the web job's folder, which is below
    the planned one, so moving them would name it twice (ov-1726)."""
    if not planned or planned == str(tmp):
        return step
    def move(text):
        return text.replace(planned, str(tmp))
    moved = copy.copy(step)
    moved.run, moved.env = move(step.run), {k: v if k in KEEP_ENV else move(v) for k, v in step.env.items()}
    return moved


def run_one_job(j, plans, rows, repo, tmp, ctx, logdir, args, *, quick=False):
    import landing_policy
    import machine_budget
    failed = False
    if j in HEAVY and not args.no_load_wait:
        wait_for_load()
    kept = getattr(args, "build_tree", None)  # ov-1892
    if kept:
        import landing_tree
        kept = kept if j in landing_tree.JOBS else None
        repo = kept or repo
    env = base_env(repo, tmp, ctx, args.strict_leaks)
    selected = getattr(args, "toolchain_env", None)
    if not quick and selected:
        env.update(selected)
    if selected and "PATH" in selected:
        env["PATH"] = os.path.expanduser("~/.cargo/bin") + os.pathsep + env["PATH"]
    if getattr(args, "landing", False):
        env["GATE_DISK_REPO"] = str(repo)
        landing_policy.budget_worker(env, args.workers)
        # Every family builds host Rust binaries in this target. Mixing
        # debug-info levels replaces shared outputs and defeats the handoff.
        env.update(hl.lean_cargo_env(repo))
    elif j in {"rust", "rust-lints"}:
        env.update(hl.prepare_lane_build(repo))
    if kept:
        env.update(landing_tree.BUILD_ENV)
    env.update(flaky_env(logdir))
    env.update(getattr(args, "import_env", {}))
    env.update(verdict_env(repo, ctx))
    started_env = dict(env)
    if not getattr(args, "quick_only", False):
        print(f"\n[{j}]", flush=True)
    for s in plans[j]:
        stop_event = getattr(args, "stop_event", None)
        # A web step that reads another family's output waits for it (ov-1726).
        if getattr(s, "wait", None) and not s.skip:
            s.skip = s.wait()
        if stop_event and stop_event.is_set():
            break
        skip = s.skip
        if s.after is not None:
            if not landing_policy.wait_for_step(s.after, stop_event):
                break
            if not s.after.passed:
                skip = f"{s.after.label()} did not pass"
        started = time.monotonic()
        if skip:
            rows.append((j, s.label(), f"skipped: {skip}", "", ""))
            if getattr(args, "landing", False):
                landing_policy.record_timing(logdir, j, s, f"skipped: {skip}", started, started)
            print(f"  skip {s.label()}  ({skip})")
            landing_policy.step_ended(s, False)
            continue
        if not getattr(args, "quick_only", False):
            print(f"  run  {s.label()}", flush=True)
        ready = at_job_temp(s, ctx.get("runner.temp"), tmp)
        with machine_budget.step(getattr(args, "budget", None), ready.run, {**env, **ready.env},
                                 stop_event.is_set if stop_event else lambda: False, print,
                                 bool(getattr(s, "nice", 0))) as slots:
            if slots is None:
                break  # the gate stopped while this step waited for its slots
            if slots:
                ready = copy.copy(ready)
                ready.env = {**ready.env, **slots}
            # `env` itself, not a copy: what a step writes to $GITHUB_ENV is read
            # back into it for the steps after (ov-812). The step's own `env:` is laid over it inside run_step.
            def attempt(**kwargs):
                return run_step_safely(ready, repo, env, logdir, tmp, getattr(args, "fail_fast", False),
                                       quick=quick, landing=getattr(args, "landing", False), **kwargs)
            own_test = getattr(args, "landing", False) and j.startswith(SELF_TEST_JOB)
            # A self-test's timeout is not the landing check's: it is rerun and then held, like any failure of one.
            result, secs, counts, ok, log, output = attempt(announce=not own_test)
            if own_test and not ok and not (stop_event and stop_event.is_set()):
                first = result
                if log is not None:
                    first = log.with_name(f"{log.stem}.first.log")
                    log.replace(first)
                print(f"  {s.label()} failed; running it once more (first: {first})", flush=True)
                result, again, counts, ok, log, output = attempt(announce=False)
                secs += again
                if ok:
                    result += f"; failed once, passed on a rerun (first: {first})"
                else:
                    result += f"; failed again on a rerun, log {log}"
        rows.append((j, s.label(), result, f"{secs:.0f}", counts))
        landing_policy.step_ended(s, ok)
        if getattr(args, "landing", False):
            landing_policy.record_timing(logdir, j, s, result, started, time.monotonic())
        if not ok:
            # Steps run side by side, so a failure is printed whole, its step's name with it (ov-1683).
            head = f"  run  {s.label()}\n" if getattr(args, "quick_only", False) or getattr(args, "landing", False) else ""
            failed = True
            if stop_event:
                stop_event.set()
            if log is None:
                print(f"{head}  FAILED before it ran: {output}\n", end="", flush=True)
            else:
                tail = "\n".join(output.splitlines()[-15:])
                print(f"{head}  FAILED, log {log}\n" + "".join(f"    {l}\n" for l in tail.splitlines()), end="", flush=True)
            if getattr(args, "fail_fast", False):
                break
    exported = getattr(args, "export_env", None)
    if exported is not None:
        exported.update({k: v for k, v in env.items() if started_env.get(k) != v})
    return failed


SUMMARY_NAME = "lane-gate-summary.txt"
FAIL_GAP = re.compile(r"\[env-gap: ([a-z0-9-]+)\]")


def summary_path(repo):
    """Where `repo`'s last gate summary lives: inside its own git dir, so each worktree has one (ov-822)."""
    out = subprocess.run(["git", "-C", str(repo), "rev-parse", "--absolute-git-dir"], capture_output=True, text=True).stdout.strip()
    return pathlib.Path(out) / SUMMARY_NAME if out else None


def print_summary(rows, repo, base, logdir, failed, left_out=(), write_to=None, expiring=()):
    """Print the summary table and, given `write_to`, save it there with the full HEAD sha it gated.

    The file opens with `key: value` lines scripts/gate-summary-check.py reads: head, verdict (ok, partial or
    failed; partial wins over failed) and a `failed-step:` line per failed row with the env gap it matched."""
    sha = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    verdict = "partial" if left_out else "failed" if failed else "ok"
    lines = ["## lane-gate summary" + (" (PARTIAL)" if left_out else ""), ""]
    lines += [f"Branch HEAD {sha[:9]} against {base}; logs in {logdir}", ""]
    lines += ["| Job | Command | Result | Secs | Tests |", "| --- | --- | --- | --- | --- |"]
    lines += ["| " + " | ".join(md(c) for c in r) + " |" for r in rows]
    if VERDICT_LINES:
        lines += ["", "### Failing tests and their verdicts (ov-1807: each rerun alone 3 times; all passed is a flake, all failed "
                  "is run on the landing base: failing there too is \"fails on base\"; passing there runs it once more on the "
                  "candidate, where passing is a flake and failing \"caused by change\"; "
                  "only flakes and fails-on-base pass, each with a card, but for a flake the gate was stopped during (ov-2019); past 5 failing tests in the whole gate none is rerun and it fails)", ""]
        lines += [f"- {line}" for line in VERDICT_LINES]
    if FLAKY_LINES:
        lines += ["", "### FLAKY tests (each failed in the main run and passed alone on every rerun, or on the one more run after the base; the landing gate files or bumps a card per test, but for one it was stopped during; the same rows are in flaky-log.tsv in the gate's log directory)", ""]
        lines += [f"- {line}" for line in FLAKY_LINES]
    if expiring:
        lines += ["", "### Quarantine expiry", ""] + [f"- {line}" for line in expiring]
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


# A stand-in for a board CLI: it logs its call, its arguments and the board it was given. Like the real one, which
# starts a farcoolerd when nothing answers (crates/cli/src/daemon_link.rs), it leaves a process behind, whose pid it logs.
FAKE_BOARD_CLI = r"""#!/usr/bin/env python3
import json, os, subprocess, sys
left = subprocess.Popen(["sleep", "300"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
with open(sys.argv[0] + ".log", "a") as f:
    f.write(json.dumps({"argv": sys.argv[1:], "workspace": os.environ.get("FARCOOLER_WORKSPACE"), "left": left.pid}) + "\n")
if sys.argv[1:3] == ["task", "list"]:
    print(json.dumps({"tasks": []}))
"""


# A stand-in for the installed CLI that only writes down who called it.
SPY_BOARD_CLI = r"""#!/usr/bin/env python3
import json, sys
with open(sys.argv[0] + ".log", "a") as f:
    f.write(json.dumps(sys.argv[1:]) + "\n")
if sys.argv[1:3] == ["task", "list"]:
    print(json.dumps({"tasks": []}))
"""


@contextlib.contextmanager
def no_board(expect):
    """While self-tests run, a spy stands where the gate looks for the board's CLI, and any call to it fails them.

    A landing's steps file cards with the installed CLI (file_cards), so a test that runs one with a made-up failing
    test, and no board of its own first on PATH, files that on the real board (ov-1986: ov-1809 to ov-1814)."""
    with tempfile.TemporaryDirectory(prefix="gate-no-board-") as t:
        spy = pathlib.Path(t, "farcooler-canary")
        spy.write_text(SPY_BOARD_CLI)
        spy.chmod(0o755)
        saved = os.environ["PATH"]
        os.environ["PATH"] = t + os.pathsep + saved
        try:
            yield
        finally:
            os.environ["PATH"] = saved
        log = pathlib.Path(f"{spy}.log")
        calls = [json.loads(line)[:4] for line in log.read_text().splitlines()] if log.exists() else []
        expect("no self-test calls the installed board CLI", calls, [])


def card_self_test(expect):
    """A landing's flaky Rust step files its card with the installed CLI, and passes (ov-1807).

    The rust job puts the candidate's own debug build, under the name farcooler-canary, first on the PATH of the
    steps after it. Filing through that one started the candidate's farcoolerd under tmux-leak-check, which failed
    the run the gate had just forgiven, and no card reached the board. The steps run here through run_one_job, as a
    landing's do, the suite under the real leak checks."""
    import io
    flaky_mod = load_module("gate_flaky", ROOT / "scripts" / "gate-flaky.py")
    test = "yielding::tests::a_builder_counts_the_time_a_gate_held_it_and_not_its_hand_pause"

    def calls(cli):
        log = pathlib.Path(f"{cli}.log")
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    for installed in (True, False):
        with tempfile.TemporaryDirectory() as t:
            t = pathlib.Path(t).resolve()
            repo, home, tools = t / "repo", t / "home", t / "tools"
            for d in (repo / "target/debug", home / ".local/bin", tools, t / "logs", t / "tmp"):
                d.mkdir(parents=True)
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            board, decoy = home / ".local/bin/farcooler-canary", repo / "target/debug/farcooler-canary"
            for path, text in ((tools / "cargo", flaky_mod.FAKE_CARGO), (tools / "cargo-nextest", flaky_mod.FAKE_CARGO),
                               (decoy, FAKE_BOARD_CLI), *([(board, FAKE_BOARD_CLI)] if installed else [])):
                path.write_text(text)
                path.chmod(0o755)
            # The gate's own PATH has no farcooler-canary but the installed one; whatever this machine has is left out.
            path = [p for p in os.environ["PATH"].split(os.pathsep) if p and not os.path.exists(os.path.join(p, "farcooler-canary"))]
            steps = [Step("rust", "cli", 'echo "$PWD/target/debug" >> "$GITHUB_PATH"\n'),
                     Step("rust", "suite", "command -v farcooler-canary\n"
                          f"{sys.executable} {ROOT}/scripts/test-leak-check.py -- {sys.executable} {ROOT}/scripts/tmux-leak-check.py -- "
                          f"python3 {ROOT}/scripts/gate-flaky.py run -- cargo nextest run --profile gate\n")]
            saved = dict(os.environ)
            rows, shown = [], io.StringIO()
            try:
                for k in [k for k in os.environ if k.startswith(("GATE_", "FC_LEAK_"))]:
                    del os.environ[k]
                os.environ.update({"HOME": str(home), "PATH": os.pathsep.join([str(tools), str(home / ".local/bin"), *path]),
                                   "FARCOOLER_WORKSPACE": "the-board", "FAKE_STATE": str(t / "state"), "FAKE_LOG": str(t / "cargo.log"),
                                   "BASE": "{}", "OUTCOMES": json.dumps({test: "ppp"}),
                                   "FIXTURE": str(ROOT / "scripts/fixtures/gate-verdicts/rust-flaky.xml")})
                with contextlib.redirect_stdout(shown):
                    failed = run_one_job("rust", {"rust": steps}, rows, repo, t / "tmp", {"github.sha": "c0ffee", "base": "HEAD"}, t / "logs",
                                         argparse.Namespace(landing=True, no_load_wait=True, strict_leaks=False, workers=1, fail_fast=True))
            finally:
                os.environ.clear()
                os.environ.update(saved)
                del FLAKY_LINES[:], VERDICT_LINES[:]
            what = "a landing's flaky Rust step" + ("" if installed else ", with no CLI installed,")
            log = "\n".join(f.read_text() for f in sorted((t / "logs").glob("*.log")))
            expect(f"{what} passes under the leak checks", (failed, [r[2].split(";")[0] for r in rows]), (False, ["pass", "pass"]))
            if failed:
                print(shown.getvalue())
            expect(f"{what} sees the candidate's CLI first on its PATH", f"{decoy}\n" in log, True)
            expect(f"{what} never runs the candidate's CLI", calls(decoy), [])
            made = [c for c in calls(board) if c["argv"][:2] == ["task", "create"]]
            if not installed:
                expect(f"{what} says the card was not filed", "could not file" in log, True)
                continue
            expect(f"{what} files one card, on the gate's own board, with the installed CLI",
                   [(c["argv"][c["argv"].index("--title") + 1], c["workspace"]) for c in made],
                   [(f"Flaky test: rust farcooler-daemon {test}", "the-board")])
            expect(f"{what} says so in its log", f"filed a card: Flaky test: rust farcooler-daemon {test}" in log, True)
            alive = [c["left"] for c in calls(board) if subprocess.run(["ps", "-o", "stat=", "-p", str(c["left"])],
                                                                      capture_output=True, text=True).stdout.strip()[:1] not in ("", "Z")]
            expect("nothing a card attempt started outlives it", alive, [])
            # A log that can't be written to is said, and raises nothing that would fail the step.
            (t / "want").write_text("{}\n")
            with contextlib.redirect_stdout(io.StringIO()) as shown:
                file_cards(t / "want", repo, {}, t / "no-such-folder" / "step.log")
            expect("a card that can't be logged fails nothing", "could not file a card: FileNotFoundError" in shown.getvalue(), True)


def limit_self_test(expect):
    """The limit of 5 failing tests is the whole gate's, not each suite's (ov-1807).

    Two families' suites, each with flaky tests that pass every rerun, run in parallel as a landing's do. Their cards
    go to a stand-in board of this test's own (ov-1986)."""
    import io
    import landing_policy
    flaky_mod = load_module("gate_flaky", ROOT / "scripts" / "gate-flaky.py")
    for each, want in (((3, 2), {"flake": 5}), ((3, 3), {"flake": 3, "not rerun": 3})):
        with tempfile.TemporaryDirectory() as t:
            t = pathlib.Path(t).resolve()
            for d in ("repo", "tools", "logs", "tmp"):
                (t / d).mkdir()
            subprocess.run(["git", "init", "-q", str(t / "repo")], check=True)
            board = t / "tools" / "farcooler-canary"
            for name, text in (("cargo", flaky_mod.FAKE_CARGO), ("cargo-nextest", flaky_mod.FAKE_CARGO), (board.name, SPY_BOARD_CLI)):
                (t / "tools" / name).write_text(text)
                (t / "tools" / name).chmod(0o755)
            plans = {}
            for job, n in zip(("relay", "rust"), each):
                names = [f"{job}::t{i}" for i in range(n)]
                (t / f"{job}.xml").write_text('<testsuites><testsuite name="pkg">' + "".join(
                    f'<testcase name="{name}" time="1"><failure type="test failure"/></testcase>' for name in names)
                    + "</testsuite></testsuites>")
                plans[job] = [Step(job, "suite", f"python3 {ROOT}/scripts/gate-flaky.py run -- cargo nextest run --profile gate\n", env={
                    "PATH": os.pathsep.join([str(t / "tools"), os.environ["PATH"]]), "FIXTURE": str(t / f"{job}.xml"),
                    "FAKE_STATE": str(t / job), "FAKE_LOG": str(t / f"{job}.log"), "BASE": "{}",
                    "OUTCOMES": json.dumps({name: "ppp" for name in names})})]
            saved, rows = dict(os.environ), []
            try:
                for k in [k for k in os.environ if k.startswith(("GATE_", "FC_LEAK_"))]:
                    del os.environ[k]
                # The gate files with the CLI on its own PATH, not the step's.
                os.environ["PATH"] = os.pathsep.join([str(t / "tools"), os.environ["PATH"]])
                with contextlib.redirect_stdout(io.StringIO()):
                    failed = landing_policy.run(list(plans), plans, rows, t / "repo", t / "tmp", {"github.sha": "c0ffee", "base": "HEAD"},
                                                t / "logs", argparse.Namespace(landing=True, no_load_wait=True, strict_leaks=False,
                                                                               workers=2, fail_fast=False), run_one_job)
                got = {}
                for line in VERDICT_LINES:
                    got[line.split(":")[1].strip()] = got.get(line.split(":")[1].strip(), 0) + 1
            finally:
                os.environ.clear()
                os.environ.update(saved)
                del FLAKY_LINES[:], VERDICT_LINES[:]
            what = f"{each[0]} failing tests in one suite and {each[1]} in another"
            over = sum(each) > 5
            expect(f"{what}: the gate {'fails' if over else 'passes'}", failed, over)
            expect(f"{what}: their verdicts", got, want)
            made = [json.loads(line) for line in pathlib.Path(f"{board}.log").read_text().splitlines()]
            expect(f"{what}: a card per flake, on the test's own board",
                   sum(c[:2] == ["task", "create"] for c in made), want["flake"])
            expect(f"{what}: the suite that went over the limit fails, and its row says why",
                   [(r[2].startswith("FAIL"), "3 not rerun" in r[2]) for r in rows if r[0] in plans and r[2] != "pass" and "FAIL" in r[2]],
                   [(True, True)] if over else [])


def self_test():
    if not os.environ.get("LANE_GATE_TEST_FIXTURE"):
        fixture = load_module("gate_test_fixture", ROOT / "scripts/gate-test-fixture.py")
        return fixture.run(ROOT)
    import gate_self_tests
    failures = []

    def expect(what, got, want):
        if got != want:
            failures.append(f"{what}: got {got!r}, want {want!r}")
    with no_board(expect):
        code = gate_self_tests.run_parts(gate_self_tests.self_test_parts(ROOT))
    for failure in failures:
        print(f"lane-gate self-test: {failure}", file=sys.stderr)
    code = code or bool(failures)
    if not code:
        print("lane-gate self-test: ok")
    return int(code)


def self_test_verdicts():
    """The cards and the limit on failing tests, apart from the rest so that both can run at once (ov-1876)."""
    os.environ.pop(hl.HELD_ENV, None)  # as self_test_core has it
    failures = []

    def expect(what, got, want):
        if got != want:
            failures.append(f"{what}: got {got!r}, want {want!r}")
    with no_board(expect):
        card_self_test(expect)
        limit_self_test(expect)
        if subprocess.call([sys.executable, str(ROOT / "scripts/gate-flaky.py"), "--self-test"]):
            failures.append("scripts/gate-flaky.py --self-test failed")
    for failure in failures:
        print(f"lane-gate self-test: {failure}", file=sys.stderr)
    return 1 if failures else 0


def self_test_core():
    from unittest.mock import patch

    # An outer scripts/heavy owns the machine queue, not these scratch queues.
    # Restore its marker afterward; production nested gates must still bypass it.
    with patch.dict(os.environ):
        os.environ.pop(hl.HELD_ENV, None)
        return _self_test()


def _self_test():
    global run_jobs, clean_target_after_pass, quarantine_scope
    import contextlib
    import io
    from unittest.mock import patch
    patch_env = lambda values: patch.dict(os.environ, values)
    failures = []

    def expect(what, got, want):
        if got != want:
            failures.append(f"{what}: got {got!r}, want {want!r}")

    text = (ROOT / ".github/workflows/ci.yml").read_text()
    changes = load_module("ci_changes", ROOT / "scripts" / "ci-changes.py")
    ctx = make_ctx(ROOT, ROOT / ".lane-gate-plan", "origin/main")
    wf = {"ci": text}

    # A job added to ci.yml must be added here, or the script quietly under-gates.
    for job in job_ids(text):
        known = job in CI_JOB_ALIASES or job in CI_JOBS_NOT_RUN
        expect(f"ci.yml job {job} is known to lane-gate", known, True)
    for job in set(CI_JOB_ALIASES) | set(CI_JOBS_NOT_RUN):
        expect(f"lane-gate's {job} is still in ci.yml", job in job_ids(text), True)

    plans = {j: steps_for(j, wf, ctx) for j in JOBS}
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
        ("rust", "./scripts/apple-check.sh"),
        ("relay", "npm test"),
        ("site", "npm test"),
        ("web", "npm test"),
        ("doc-comments", "--base origin/main --head HEAD"),
    ]:
        expect(f"{job} runs {needle}", has(job, needle), True)
    expect("relay's and web's vitest suites run under gate-flaky's verdicts; the site's does not (ov-1807)", (
        has("relay", "python3 ../../scripts/gate-flaky.py vitest --suite relay -- npm test"),
        has("web", "python3 ../../scripts/gate-flaky.py vitest --suite web -- npm test"),
        has("site", "gate-flaky")), (True, True, False))
    expect("each gate names its own base (ov-1807)", verdict_env(ROOT, {"base": "HEAD"}), {"GATE_BASE": ctx["github.sha"]})
    expect("local gate runs one full Rust workspace suite", sum(
        "cargo nextest run --profile gate --no-fail-fast --archive-file" in s.run and not s.skip
        for s in plans["rust"]), 1)
    expect("the local gate reruns failures once, alone, through scripts/gate-flaky.py (ov-1285)", sum(
        "python3 scripts/gate-flaky.py run -- python3 scripts/quarantine.py run -- cargo nextest run --profile gate" in s.run
        and not s.skip for s in plans["rust"]), 1)
    expect("the local suite keeps the gate's thread count, not the CI shards' (ov-2016)", [
        "NEXTEST_TEST_THREADS" in s.env for s in plans["rust"] if s.name == "Full Rust workspace (local)"], [False])
    expect("CI on main keeps its strict profile and never reruns (ov-1285)", (
        "gate-flaky" in text, "--profile gate" in text, "--profile ci --no-fail-fast --binaries-metadata" in text), (False, False, True))
    native = parse_steps(job_block((ROOT / ".github/workflows/macos.yml").read_text(), "rust-macos-tests") or [])
    expect("CI retains its filtered Mac native tests", sum(
        name == "macOS native Rust tests" and "--archive-file" in run and "-E" in run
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
    expect("local Rust compiles the runtime binaries only in the archive build (ov-1724)", (
        [s.run for s in plans["rust"] if not s.skip and "cargo build" in s.run],
        sum(s.run == "cargo check --workspace --bins\n" and not s.skip for s in plans["rust"]),
        sum("mkdir -p target/debug\nfor name in farcooler-local" in s.run and "GITHUB_PATH" in s.run
            and not s.skip for s in plans["rust"])), ([], 1, 1))
    profiles = {tuple(sorted((k, v) for k, v in s.env.items() if k.startswith("CARGO_PROFILE_")))
                for s in plans["rust"] if not s.skip}
    expect("every local Rust step builds with the archive's profile, so no crate is built twice (ov-1744)",
           (len(profiles), ("CARGO_PROFILE_DEV_STRIP", "symbols") in next(iter(profiles))), (1, True))
    expect("local Rust runs every partition's worth: no partition or filter", any(
        "--partition" in step.run or " -E " in step.run
        for step in plans["rust"] if not step.skip), False)
    narrowed = dict(wf, ci=text.replace("--no-fail-fast --binaries-metadata", "-E package(farcooler-cli) --no-fail-fast --binaries-metadata", 1))
    try:
        steps_for("rust", narrowed, ctx)
    except ValueError:
        pass
    else:
        failures.append("a narrowed CI prefix silently narrowed the local Rust gate")
    for label, bad in [
            ("an inlined archive build", text.replace("./scripts/rust-archive.sh target/rust-tests.tar.zst",
                                                      "cargo nextest archive --locked --profile ci --workspace --archive-file target/rust-tests.tar.zst", 1)),
            ("shards on another build", text.replace("--target-dir-remap target ", "--target-dir-remap other ")),
            ("a bundle packed from elsewhere", text.replace('pack --from "$RUNNER_TEMP/proof"', 'pack --from target'))]:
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
    for name in ("canary", "release", "nightly"):
        shipping_yml = (ROOT / f".github/workflows/{name}.yml").read_text()
        for key in ("CARGO_PROFILE_RELEASE_LTO", "CARGO_PROFILE_RELEASE_OPT_LEVEL"):
            expect(f"{name}.yml keeps shipping optimization (no {key})", key in shipping_yml, False)
    expect("a ${{ }} is filled in", any("${{" in s.run for s in plans["web"]), False)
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
           [any(name in label for label in readers) for name in ("walk-chat.mjs page", "walk-join.mjs page", "work_view_bin")],
           [True, True, True])

    # The browser walks run here when the change can break one, and only then (ov-1508). The plan goes through
    # workflow_checks, as the gate's and gate_evidence's do.
    import landing_policy as walk_policy

    def web_plan(*files):
        planned = {j: steps_for(j, wf, ctx) for j in ("wire", "web")}
        walk_policy.workflow_checks(planned, list(files), Step)
        return planned["web"]

    def running(steps, text):
        return [s for s in steps if not s.skip and text in s.run]

    daemon_walks = tuple(f"walk-{name}.mjs daemon" for name in ("device", "chat", "needs-you", "join", "reconnect"))
    runner_walks = tuple(f"walk-{name}.mjs runner" for name in ("join", "device", "ticket", "reconnect"))
    walk_commands = (*daemon_walks, *runner_walks, '--workday-cli "${CARGO_TARGET_DIR:-../../target}/debug/farcooler"',
                     "--example fake_daemon", "./build.sh --channel canary --build", "test-module.sh --bundle",
                     "--example web_workday_runner", "test/e2e/connect-walk.mjs --cli")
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
                          "--example fake_daemon", *daemon_walks)]
    expect("the walks run after what they load is built", (order, -1 in order), (sorted(order), False))
    expect("one wasm build serves the walks and the other browser checks", len(running(walked, "test-module.sh")), 1)
    workday = running(walked, "--example web_workday_runner")
    expect("the walk's canary daemon is built apart from the target the Rust job runs",
           [s.run.startswith('export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$GITHUB_WORKSPACE/target}/web-walks"\n') for s in workday], [True])
    # The connect walk runs the farcooler the workday walk built, so it looks where that went (ov-1621).
    connect = running(walked, "test/e2e/connect-walk.mjs")
    expect("the connect walk runs the farcooler the workday walk built, after it",
           [(s.run.startswith('export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$GITHUB_WORKSPACE/target}/web-walks"\n'),
             walked.index(s) > walked.index(workday[0])) for s in connect], [(True, True)])
    # The runner stages load dist/ and run the same binaries (ov-1642, ov-1762).
    dist_at = next(i for i, s in enumerate(walked) if not s.skip and "./build.sh --channel canary --build" in s.run)
    expect("the runner walks run after dist/ and the workday binaries, from their target",
           [(s.run.startswith('export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$GITHUB_WORKSPACE/target}/web-walks"\n'),
             walked.index(s) > dist_at and walked.index(s) >= walked.index(workday[0])) for text in runner_walks for s in running(walked, text)],
           [(True, True)] * len(runner_walks))
    expect("the walk finds the fake daemon wherever cargo put it",
           [s.run.count("${CARGO_TARGET_DIR:-../../crates/web/target}/debug/examples/fake_daemon")
            for text in daemon_walks for s in running(walked, text)], [1] * len(daemon_walks))
    # A step CI runs beside the others (scripts/ci-beside.sh, ov-1966) is its own commands here; waits and builds ahead go.
    expect("a step started beside the others is its own commands here",
           [beside_in_place("./scripts/ci-beside.sh start x <<'STEP'\nfoo\nbar\nSTEP\n"),
            beside_in_place("../../scripts/ci-beside.sh start y --after x <<'STEP'\nbaz\nSTEP\n"),
            beside_in_place("../../scripts/ci-beside.sh start ahead-b <<'STEP'\ncargo build\nSTEP\n"),
            beside_in_place("./scripts/ci-beside.sh wait x y\n"), beside_in_place("plain\n")],
           ["foo\nbar\n", "baz\n", None, None, "plain\n"])
    try:
        beside_in_place("./scripts/ci-beside.sh start x\n")
        odd = None
    except ValueError as e:
        odd = "does not read" in str(e)
    expect("a ci-beside.sh shape the gate cannot read is an error, not a step run as written", odd, True)
    started = [s for j in ("rust", "web", "wire") for s in steps_for(j, wf, ctx) if "ci-beside.sh" in s.run]
    expect("no plan step runs ci-beside.sh itself, but for its self-test",
           [s.run for s in started], ["./scripts/ci-beside.sh --self-test\n"])
    # Left to CI: the systemd test and its canary build (ov-1659), and the artifact waits (ov-1966).
    for_ci = [(s.job, s.skip.split(",")[0]) for j in ("rust", "web") for s in steps_for(j, wf, ctx)
              if s.skip and ("the Linux runner (systemd) test" in s.name or "ci-await-artifacts.sh" in s.run)]
    expect("the systemd test, its canary build and the artifact waits are skipped here", for_ci,
           [("rust", "the Linux runner's test under real systemd")] * 2 + [("web", "waits for another CI job's upload; here the bundles are built first")] * 2)
    # Every walk CI runs on a daemon or a runner is one this gate runs: a walk added to ci.yml must not be skipped in silence.
    expect("no walk on a daemon or a runner in CI is left to CI",
           [s.label() for s in walked if s.skip and re.search(r"walk-[\w-]+\.mjs (daemon|runner)", s.run)], [])
    # Every web check the gate runs is one it can feed, with the walks and without (ov-1600, ov-1621, ov-1625).
    expect("no running web check lacks the wasm module or dist/ it reads",
           load_module("web_gate_inputs", ROOT / "scripts/web-gate-inputs.py").problems(text, ROOT, sys.modules[__name__]), [])
    review, _later = walk_policy.split_quick({"wire": plans["wire"]}, ["wire"], "HEAD", Step,
                                             typeshare_ready=True, review=True)
    expect("the pre-review checks run that scan and its self-test",
           [any(s.run.strip() == command and not s.skip for s in review["wire"])
            for command in ("./scripts/web-gate-inputs.py", "./scripts/web-gate-inputs.py --self-test")], [True, True])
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
        producers = [s for s in web if (f'./build.sh --channel {channel}' in s.run and 'WEB_WASM_DIR=' in s.run)
                     or (channel == "stable" and re.search(WEB_STABLE_BUNDLE, s.run))]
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


    # What a step writes to $GITHUB_ENV reaches the steps after it, through run_jobs
    # as well as run_step: a job's APP_NAME was once lost between them (ov-812).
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

    # One heavy job at a time on the machine (ov-831); the lock itself is tested in scripts/heavy_lock.py (ov-836).
    import threading
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        lock = t / "test-gate.lock"  # never the real lock's name (ov-1736, scripts/heavy_lock.py)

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
        return set(jobs_for(list(paths), commands, changes.families))

    always = {"wire", "doc-comments"}
    non_docs = always | {"site"}
    expect("docs only: the lints alone", reaches("docs/releasing.md", "README.md"), always)
    expect("reviewed site-proof feeds only wire", reaches("scripts/site-proof.py"), always)
    expect("an unknown script: full fallback", reaches("scripts/nonexistent-lane-script.sh"), set(JOBS))
    expect("a script a job names reaches that job", "web" in reaches("scripts/web-client-tree-check.py"), True)
    expect("the nextest wrapper reaches rust", "rust" in reaches("scripts/tmux-leak-check.py"), True)
    expect("relay", reaches("services/relay/src/index.ts"), non_docs | {"relay"})
    expect("site", reaches("services/site/src/index.ts"), non_docs | {"site"})
    expect("common reaches web, site and relay", reaches("services/common/session.ts"), non_docs | {"web", "site", "relay"})
    expect("web", reaches("services/web/src/a.ts"), non_docs | {"web", "site"})
    expect("a daemon change reaches every family (ci-changes.py)",
           reaches("crates/daemon/src/git.rs"), set(JOBS))
    expect("the CLI crate reaches Rust alone", reaches("crates/cli/src/main.rs"), non_docs | {"rust"})
    expect("the lockfile reaches every app job", reaches("Cargo.lock") >= non_docs | APP_JOBS, True)
    expect("ci.yml reaches every job", reaches(".github/workflows/ci.yml"), set(JOBS))
    expect("another workflow: full fallback", reaches(".github/workflows/canary.yml"), set(JOBS))
    expect("an action: full fallback", reaches(".github/actions/example/action.yml"), set(JOBS))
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
    expect("vitest is counted", count_tests(" Tests  42 passed (42)"), "42 vitest")

    # A host missing a tool, or a directory is a named FAIL row, not a crash (ov-802).
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)

        badbin, goodbin = t / "bad-node", t / "good-node"
        for directory, arch in ((badbin, "x64"), (goodbin, "arm64")):
            directory.mkdir()
            (directory / "node").write_text(f"#!/bin/sh\necho '24.1.0 {arch}'\n")
            (directory / "node").chmod(0o755)
        from unittest import mock
        real_run = subprocess.run
        def fake_tool_run(args, *a, **kw):
            executable = pathlib.Path(args[0])
            if executable in (badbin / "node", goodbin / "node"):
                arch = "x64" if executable.parent == badbin else "arm64"
                return subprocess.CompletedProcess(args, 0, f"24.1.0 {arch}\n", "")
            return real_run(args, *a, **kw)

        with mock.patch.object(subprocess, "run", side_effect=fake_tool_run):
            env = {"PATH": str(badbin)}
            try:
                toolchain_preflight(["relay"], ROOT, env, "darwin", "arm64", [])
                node_error = ""
            except ValueError as e:
                node_error = str(e)
            expect("Intel node fails first with a fix", "Node 24 for arm64" in node_error and "nvm install" in node_error, True)
            selected = toolchain_preflight(["relay"], ROOT, env, "darwin", "arm64", [str(goodbin / "node")])
            expect("native Node replaces the wrong PATH tool", selected["PATH"].split(os.pathsep)[0], str(goodbin))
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
        npms = Step("web", "npm", "npm test\n")
        expect("npm missing is named", "npm is not installed" in blocker(npms, t, {"PATH": empty}), True)
        expect("a word in prose is not a command", blocker(Step("x", "y", "echo to go on\n"), t, {"PATH": empty}), "")

        logs = t / "logs"
        logs.mkdir()
        gone = Step("rust", "r", "true\n", cwd="missing")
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
            # The wrapper's own run(), with half a second for late cleanup and not its 8: nothing here cleans up (ov-1876).
            code = ("import importlib.util as u, os, sys; sys.path.insert(0, os.path.dirname(sys.argv[1])); s = u.spec_from_file_location('leak', sys.argv[1]); m = u.module_from_spec(s); "
                    "s.loader.exec_module(m); sys.exit(m.run(['sh', '-c', sys.argv[2]], grace=0.5))")
            step = Step("rust", "n", shlex.join(["python3", "-c", code, f"{ROOT}/scripts/test-leak-check.py", inner]) + "\n")
            del FLAKY_LINES[:], VERDICT_LINES[:]
            result = run_step_safely(step, ROOT, {**os.environ}, t, t)[0]
            expect(f"a command that {name}: the Result column blames the leak check alone", LEAK_ONLY_RESULT in result, want)
        del FLAKY_LINES[:], VERDICT_LINES[:]
    expect("a leak note is carried into the Result column", "leak note: 3" in leak_notes("test-leak-check: note: 3 new entries appeared in /x"), True)
    expect("no note, no addition", leak_notes("test-leak-check: the run left nothing"), "")
    env = base_env(ROOT, pathlib.Path("/tmp"), ctx)
    expect("the gate marks the Mac shared, so siblings' leftovers are a note", (env["FC_LEAK_SHARED"], env["CI"], "FC_LEAK_STRICT" in env), ("1", "true", False))
    expect("--strict-leaks turns strict back on", base_env(ROOT, pathlib.Path("/tmp"), ctx, True).get("FC_LEAK_STRICT"), "1")

    # The table prints even when running the jobs raises (the ov-800 crash printed none).
    real_run_jobs = run_jobs
    def boom(chosen, plans, rows, *rest, **_):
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
            run_jobs = lambda chosen, plans, rows, *r, _f=stub, **_: _f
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
    # A test that fails once then passes all 3 reruns lets the gate pass and shows as FLAKY, with its verdict, in the
    # summary; one that fails its reruns and has no base to be shown failing on fails the step (ov-1285, ov-1807).
    # A fake `cargo nextest` stands in for the real one, replaying the recorded Dec 10 flake.
    flaky_mod = load_module("gate_flaky", ROOT / "scripts" / "gate-flaky.py")
    flaky_test = "yielding::tests::a_builder_counts_the_time_a_gate_held_it_and_not_its_hand_pause"
    for pass_on, want_ok, want_flaky in (("ppp", True, True), ("ffff", False, False)):
        with tempfile.TemporaryDirectory() as t:
            t = pathlib.Path(t)
            for name in ("cargo", "cargo-nextest"):
                (t / name).write_text(flaky_mod.FAKE_CARGO)
                (t / name).chmod(0o755)
            (t / "logs").mkdir()
            step = Step("rust", "n", f"python3 '{ROOT}/scripts/gate-flaky.py' run -- cargo nextest run --profile gate\n", "", {})
            fake = {"FAKE_STATE": str(t / "state"), "FAKE_LOG": str(t / "calls.log"), "BASE": "{}",
                    "FIXTURE": str(ROOT / "scripts/fixtures/gate-verdicts/rust-flaky.xml"),
                    "OUTCOMES": json.dumps({flaky_test: pass_on})}
            env = {**{k: v for k, v in os.environ.items() if not k.startswith("GATE_")},
                   "PATH": f"{t}{os.pathsep}{os.environ['PATH']}", **fake, "GATE_FLAKY_LOG": str(t / "flaky.tsv")}
            del FLAKY_LINES[:], VERDICT_LINES[:]
            result, _secs, _counts, ok, _log, output = run_step_safely(step, ROOT, env, t / "logs", t)
            with contextlib.redirect_stdout(io.StringIO()) as shown:
                print_summary([("rust", "n", result, "1", "")], ROOT, "HEAD", "/tmp", not ok, [])
            expect(f"a test whose reruns go {pass_on}: the step's verdict", ok, want_ok)
            expect(f"a test whose reruns go {pass_on}: FLAKY in the step and the summary",
                   (f"FLAKY: rust farcooler-daemon {flaky_test}: first 1.7s (failed), rerun" in output, "FLAKY x1" in result,
                    "### FLAKY tests" in shown.getvalue(), f"- FLAKY: rust farcooler-daemon {flaky_test}" in shown.getvalue()), (want_flaky,) * 4)
            verdict = "flake" if want_flaky else "caused by change"
            expect(f"a test whose reruns go {pass_on}: its verdict and reruns in the Result and the summary",
                   (f"verdicts: 1 {verdict}" in result, "### Failing tests and their verdicts" in shown.getvalue(),
                    f"- VERDICT: {verdict}: rust farcooler-daemon {flaky_test}: first 1.7s (failed); reruns " in shown.getvalue()),
                   (True, True, True))
            expect("only a passing rerun is logged as flaky", (t / "flaky.tsv").exists(), want_flaky)
            # The flaky path leaves the tree being gated alone (ov-1295). The fixture is that tree: it carries its own
            # copy of the wrapper and a tracked .config/flaky-log.tsv, and the step gets the env run_one_job builds.
            fx = t / "fx"
            (fx / "scripts").mkdir(parents=True)
            (fx / ".config").mkdir()
            (fx / ".config" / "flaky-log.tsv").write_text("date\n")
            shutil.copy(ROOT / "scripts" / "gate-flaky.py", fx / "scripts" / "gate-flaky.py")
            shutil.copy(ROOT / "scripts" / "gate_verdict.py", fx / "scripts" / "gate_verdict.py")
            for cmd in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"], ["add", "-A"], ["commit", "-qm", "x"]):
                subprocess.run(["git", "-C", str(fx), *cmd], check=True)
            # run_jobs is the gate's own path: the step gets exactly the env run_one_job builds, and the test adds no
            # GATE_FLAKY_LOG. Dropping flaky_env there leaves no record in the gate's log directory and goes red below.
            fstep_env = {"PATH": env["PATH"], **fake}
            fstep = Step("fx", "n", "python3 scripts/gate-flaky.py run -- cargo nextest run --profile gate\n", "", fstep_env)
            ns = argparse.Namespace(no_load_wait=True, strict_leaks=False)
            saved = os.environ.pop("GATE_FLAKY_LOG", None)
            try:
                for via in ("run_jobs", "bare"):
                    for old in t.glob("state*"):
                        old.unlink()
                    (t / "logs" / "flaky-log.tsv").unlink(missing_ok=True)
                    before = tracked_state(fx)
                    if via == "run_jobs":
                        with contextlib.redirect_stdout(io.StringIO()):
                            run_jobs(["fx"], {"fx": [fstep]}, [], fx, t, ctx, t / "logs", ns)
                        expect("the flaky record went to the gate's log directory", (t / "logs" / "flaky-log.tsv").exists(), want_flaky)
                    else:  # a step with no GATE_FLAKY_LOG at all: the wrapper must still leave the tree alone
                        run_step_safely(fstep, fx, {k: v for k, v in env.items() if k != "GATE_FLAKY_LOG"}, t / "logs", t)
                    dirty = subprocess.run(["git", "-C", str(fx), "status", "--porcelain"], capture_output=True, text=True).stdout
                    expect(f"fixture repo after a gate step via {via} (reruns {pass_on}) is clean", (dirty, tracked_change_row(before, fx)), ("", None))
            finally:
                if saved is not None:
                    os.environ["GATE_FLAKY_LOG"] = saved
            del FLAKY_LINES[:], VERDICT_LINES[:]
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
    gap_step = Step("rust", "n", "cargo nextest run --profile ci\n")
    expect("a git-lfs gap", env_gap(gap_step, "panicked: CI installs git-lfs, and it isn't on PATH"), "git-lfs-missing")
    expect("the same words from another command", env_gap(Step("wire", "n", "./scripts/x.sh\n"), "git-lfs isn't on PATH"), "")
    expect("a plain test failure", env_gap(gap_step, "assertion failed: left == right"), "")
    expect("a wrangler gap", env_gap(Step("web", "n", "npx wrangler deploy --dry-run --outdir /tmp/w\n"), "The directory specified by assets.directory does not exist: dist"), "wrangler-dry-run-without-dist")

    # A quarantine expiry warns, then fails only a landing that touches its crate or the list (ov-1546). The
    # gate names the changed paths to the lint; the real script and the real step runner, over a scratch tree.
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        fx, logs = t / "fx", t / "logs"
        for directory in (fx / "scripts", fx / ".config", fx / "crates/a", fx / "crates/b", logs):
            directory.mkdir(parents=True)
        shutil.copy(ROOT / "scripts/quarantine.py", fx / "scripts/quarantine.py")
        for name in ("a", "b"):
            (fx / "crates" / name / "Cargo.toml").write_text(f'[package]\nname = "farcooler-{name}"\n')
        (fx / ".config/quarantine.txt").write_text("farcooler-a tests::t ov-7 2026-12-06\n")
        lint = Step("wire", "lint", "python3 scripts/quarantine.py --lint\n")
        import datetime
        soon, due = datetime.date(2026, 12, 1), datetime.date(2026, 12, 6)
        lines = quarantine_scope(fx, ["docs/a.md"], t, {}, today=soon)
        expect("the landing check warns five days out, naming test, ticket and date",
               [all(w in line for w in ("warning", "farcooler-a tests::t", "ov-7", "2026-12-06")) for line in lines], [True])
        expect("... and not six days out", quarantine_scope(fx, [], t, {}, today=datetime.date(2026, 11, 30)), [])
        expect("a tree with no list has nothing to say", quarantine_scope(t, [], t, {}), [])
        # The step itself reads the real clock, so its fixture is long expired.
        (fx / ".config/quarantine.txt").write_text("farcooler-a tests::t ov-7 2000-01-01\n")
        for changed, passes in ((["crates/b/src/lib.rs"], True), (["crates/a/src/lib.rs"], False),
                                ([".config/quarantine.txt"], False), (None, False)):
            scoped = dict(ctx)
            scoped.pop("quarantine.changed", None)
            if changed is not None:
                quarantine_scope(fx, changed, t, scoped, today=due)
            with patch_env({"QUARANTINE_CHANGED_FILES": str(t / "inherited-from-an-outer-gate")}):
                env = base_env(fx, t, scoped)
            result = run_step_safely(lint, fx, env, logs, t)
            expect(f"an expired entry, change {changed}: the lint step passes", result[3], passes)
    # The gate itself hands its jobs the scope, prints the warning and keeps it in the summary.
    seen, real_scope, real_run_jobs3 = {}, quarantine_scope, run_jobs
    def fake_scope(repo, files, tmp, ctx, today=None):
        ctx["quarantine.changed"] = "scope"
        return ["warning: planted quarantine notice"]
    def see(chosen, plans, rows, repo, tmp, ctx, logdir, args, **_):
        seen.update(ctx)
        return False
    quarantine_scope, run_jobs = fake_scope, see
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            main(["--worktree", str(ROOT), "--base", "HEAD", "--only", "wire", "--no-load-wait", "--keep-target"])
    finally:
        quarantine_scope, run_jobs = real_scope, real_run_jobs3
    said = out.getvalue()
    expect("the gate's jobs get the changed paths", seen.get("quarantine.changed"), "scope")
    expect("the gate prints the warning up front and in its summary",
           (said.count("planted quarantine notice"), "### Quarantine expiry" in said.split("## lane-gate summary")[-1]), (2, True))

    for failure in failures:
        print(f"lane-gate self-test: {failure}", file=sys.stderr)
    if failures:
        return 1
    return 0


if __name__ == "__main__":
    workers = {"--self-test-worker": self_test, "--self-test-core": self_test_core, "--self-test-verdicts": self_test_verdicts}
    sys.exit(workers[sys.argv[1]]() if len(sys.argv) == 2 and sys.argv[1] in workers else main(sys.argv[1:]))
