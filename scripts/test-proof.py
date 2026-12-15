#!/usr/bin/env python3
"""The test-refactor proof on GitHub, not in a build slot (ov-1844).

A test-refactor ticket shows the new suite keeps confidence (section 6 of
docs/research/test-architecture.md): every cargo-mutants mutant in the lines
the change touches caught on head, cargo llvm-cov of those lines not lower,
no unchanged covered line lost, and past fixes replayed. Run on carson, that
held a build slot for hours. This runs it in .github/workflows/
test-proof.yml instead, sharded across runners, and prints the comparison.

From a builder's worktree, on its branch:

    scripts/test-proof.py run -f crates/daemon/src/yielding.rs --test-args 'yielding::'
    scripts/test-proof.py run -f a.rs -f b.rs --replay e7db93961 --shards 12

It proves HEAD (--head) against its merge base with origin/main (--base),
pushes one commit to `proof/<label>-<hash>`, waits for the run, prints the
table and deletes the branch. The table is also the run's summary and its
`test-proof-table` artifact. Nothing builds on this machine: the wait is a
poll once a minute.

Two proofs run at once (ov-1864). A third waits in the workflow's Queue job,
in the order the proofs were pushed, and this command says how long it has
waited. A new proof of the same ticket (the `ov-N` in the label) cancels that
ticket's older one and goes to the back of the queue.

The pushed commit's tree is the tree of the checkout holding this script
(the workflow and its scripts), plus .test-proof/request.json; its other
parents are the head and base, so their history goes up with it. The
branch under test need not contain the workflow.

Mutants (owner's bar, ov-1853, Dec 14): cargo-mutants (pinned in the
workflow) runs on head only, on the named files' lines that `git diff base
head` touches (`--in-diff`), and every viable one must be caught; a timeout
counts as caught, as cargo mutants counts it. A shard's baseline must pass.
The whole-file kill-rate comparison of base and head is gone: on ov-1851's
proof it was 834 mutants against 40 in its changed lines.

Coverage runs on both sides, base three times (BASE_RUNS) and head once. Of the
named files' lines the diff changes, head's covered share of its changed lines
must be at least base's (its first run) of its own; and a line is lost when a
line every base run covers maps to an unchanged line of head that isn't
covered. A line only some base runs cover is listed as unstable and doesn't
fail. A corrupt .profraw is skipped and named in the table (ov-1865).

Subcommands the workflow runs: queue, plan, mutants, coverage, replay, table.
    scripts/test-proof.py --self-test
"""

import argparse
import contextlib
import difflib
import io
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import time
import tomllib
from pathlib import Path

REQUEST = ".test-proof/request.json"
WORKFLOW = "test-proof.yml"
TABLE_ARTIFACT = "test-proof-table"
QUEUE_JOB = "Queue"  # the workflow's gate job: a run past it holds a proof slot
SIDES = ("base", "head")
# Test runs per side. Base repeats, so a line it covers only sometimes (a lock found busy, a process
# read as a zombie) is told apart from one it always covers: run 49455969296 failed on five such lines.
BASE_RUNS = 3
COVERAGE_RUNS = {"base": BASE_RUNS, "head": 1}
# llvm-profdata's name for a profile it skipped.
CORRUPT = re.compile(r"^warning: (\S.*?\.profraw): (.*)$", re.M)
# cargo test options that choose where the build lands, which `cargo llvm-cov report` must be told too.
REPORT_FLAGS = {"--release", "-r"}
REPORT_VALUED = {"--target", "--profile"}
MUTANTS_OK = {0, 2, 3}  # all caught, some missed, some timed out
MUTANTS_EXIT = {1: "usage error", 4: "the baseline tests failed", 70: "cargo-mutants failed"}


def git(*args, cwd=None, check=True, text=True, input=None, env=None):
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=text, input=input,
                       env={**os.environ, **(env or {})})
    if check and r.returncode:
        raise SystemExit(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout.strip() if text else r.stdout


def show(repo, sha, path):
    """The file at sha, or None when it isn't there."""
    r = subprocess.run(["git", "show", f"{sha}:{path}"], cwd=repo, capture_output=True)
    return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else None


# --- the request -------------------------------------------------------------

# cargo test options that take a value: what follows them is not a test name.
VALUED = {"-p", "--package", "--test", "--bin", "--example", "--bench", "-F", "--features", "--target",
          "--profile", "-j", "--jobs", "--manifest-path", "--target-dir", "--color", "-Z", "--config"}


def canonical_test_args(args):
    """`cargo test` arguments with the test name after `--`.

    cargo test takes `--lib yielding::`, but cargo llvm-cov 0.9 takes no test
    name before `--` (it reads one as a subcommand). `--lib -- yielding::`
    means the same to cargo test, cargo mutants and cargo llvm-cov.
    """
    args = list(args)
    if "--" in args:
        return args
    opts, names, i = [], [], 0
    while i < len(args):
        a = args[i]
        if a.startswith("-"):
            opts.append(a)
            if a in VALUED and i + 1 < len(args):
                opts.append(args[i + 1])
                i += 1
        else:
            names.append(a)
        i += 1
    return opts + (["--", *names] if names else [])


def make_request(label, head, base, files, test_args, shards, replay, replay_patches=()):
    if not files:
        raise SystemExit("name at least one source file (-f)")
    if not 1 <= shards <= 40:
        raise SystemExit("--shards must be 1 to 40")
    return {"label": label, "head": head, "base": base, "files": list(files),
            "test_args": canonical_test_args(test_args), "shards": shards, "replay": list(replay),
            "replay_patches": list(replay_patches)}


def package_of(repo, shas, path):
    """The Cargo package whose directory holds path, at the first sha that has one."""
    parts = path.split("/")[:-1]
    while True:
        manifest = "/".join(parts + ["Cargo.toml"])
        for sha in shas:
            text = show(repo, sha, manifest)
            if text is not None:
                name = tomllib.loads(text).get("package", {}).get("name")
                if name:
                    return name
        if not parts:
            raise SystemExit(f"{path}: no Cargo package holds it")
        parts.pop()


def plan(request, repo):
    """The matrices the workflow fans out over."""
    if request.get("warm"):
        return {"mutants": {"include": [{"shard": 1, "of": 1}]}, "coverage": {"include": [{"package": "none"}]},
                "replay": False, "packages": []}
    shas = {"base": request["base"], "head": request["head"]}
    packages = sorted({package_of(repo, [shas["head"], shas["base"]], f) for f in request["files"]})
    n = request["shards"]
    return {
        "mutants": {"include": [{"shard": k, "of": n} for k in range(1, n + 1)]},
        "coverage": {"include": [{"package": p} for p in packages]},
        "replay": bool(request["replay"] or request.get("replay_patches")),
        "packages": packages,
    }


# --- runner steps --------------------------------------------------------------

KIND_FLAG = {"lib": "--lib", "proc-macro": "--lib", "bin": "--bin", "test": "--test", "bench": "--bench",
             "example": "--example"}
# What nextest takes after `--` and means as libtest does: test names, and these (`cargo nextest run
# --help`, "Filter options"). Any other libtest flag (--nocapture, --test-threads, --show-output, …)
# nextest rejects or reads differently, so those arguments run under cargo test, as they always did.
# `--skip=NAME` is one: nextest 0.9.148 refuses it ("arguments are unsupported"), and takes `--skip NAME`.
NEXTEST_TAKES = {"--exact", "--ignored", "--include-ignored"}
NEXTEST_TAKES_VALUED = {"--skip"}


def nextest_takes(test_args):
    """True when `cargo nextest run <test_args>` runs the same Rust tests as `cargo test <test_args>`.

    Options before `--` (features, targets, profiles) go to cargo test, whose flags nextest's
    don't all match, so they keep cargo test. Doc-tests are the other difference: see doc_tests.
    """
    if "--" not in test_args:
        return not test_args  # canonical_test_args put every name after `--`: these are options
    if test_args[:test_args.index("--")]:
        return False
    names = test_args[test_args.index("--") + 1:]
    i = 0
    while i < len(names):
        a = names[i]
        if a in NEXTEST_TAKES_VALUED:
            i += 2
            continue
        if a.startswith("-") and a not in NEXTEST_TAKES:
            return False
        i += 1
    return True


def doc_tests(package, test_args, src):
    """How many doc-tests test_args select in package, or None when that can't be read.

    nextest runs no doc-tests, so a request that selects one stays on cargo test.
    `--list` collects them without compiling each: seconds, against minutes to run them.
    """
    names = test_args[test_args.index("--") + 1:] if "--" in test_args else []
    r = subprocess.run(["cargo", "test", "--doc", "--package", package, "--", "--list", *names], cwd=src,
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if r.returncode:
        return 0 if "no library targets found" in r.stdout else None
    m = re.search(r"^(\d+) tests?, \d+ benchmarks?$", r.stdout, re.M)
    return int(m.group(1)) if m else None


def target_flags(suites, bins):
    """The cargo target flags for exactly the test binaries where the filter selects a test, or None for all.

    suites: (kind, name, tests the filter selects, binary size) per test binary, from `nextest list`.
    bins: whether the package has bin targets. Tests find the package's bins in the target
    directory (test/daemon_binary.rs: daemon tests spawn farcoolerd), and cargo builds them for an
    integration test target only, so a selection without one adds the smallest: each mutant's
    bins are then built from the mutated source, as when every target was built.
    """
    if not any(n for _, _, n, _ in suites):
        return None
    flags = []
    for kind, name, n, _ in sorted(suites, key=lambda s: (s[0] != "lib", s[0], s[1])):
        if not n:
            continue
        flag = KIND_FLAG.get(kind)
        if flag is None:
            return None
        flags += [flag] if flag == "--lib" else [flag, name]
    if bins and "--test" not in flags:
        tests = sorted((size, name) for kind, name, _, size in suites if kind == "test")
        if tests:
            flags += ["--test", tests[0][1]]
    return flags


def nextest_suites(listing):
    """(kind, name, tests selected, binary size) per binary, from `cargo nextest list --message-format json`."""
    out = []
    for suite in json.loads(listing)["rust-suites"].values():
        n = sum(t["filter-match"]["status"] == "matches" for t in suite["testcases"].values())
        path = Path(suite.get("binary-path", ""))
        out.append((suite["kind"], suite["binary-name"], n, path.stat().st_size if path.is_file() else 0))
    return out


def has_bins(package, src):
    meta = json.loads(subprocess.run(["cargo", "metadata", "--no-deps", "--format-version", "1"], cwd=src,
                                     stdout=subprocess.PIPE, text=True, check=True).stdout)
    return any("bin" in t["kind"] for p in meta["packages"] if p["name"] == package for t in p["targets"])


def select_tests(packages, test_args, src):
    """("nextest" or "cargo", target flags or None for all) for every mutant of this side.

    nextest with --fail-fast stops a mutant at its first failing test (ov-1853), and runs a
    test per process, as CI does; cargo test stays for what nextest would run differently
    (nextest_takes, doc_tests). With one package, only the test binaries where the filter
    selects a test are built: a daemon mutant spent most of its build compiling and linking
    integration tests whose filtered run executes nothing. Which tests a filter selects is fixed
    by their names, and cargo-mutants never mutates test code, so the same tests run.
    """
    if not nextest_takes(test_args):
        return "cargo", None
    for p in packages:
        n = doc_tests(p, test_args, src)
        print(f"doc-tests selected in {p}: {'unknown' if n is None else n}", flush=True)
        if n != 0:
            return "cargo", None
    if len(packages) != 1:
        return "nextest", None
    names = test_args[test_args.index("--") + 1:] if "--" in test_args else []
    listed = subprocess.run(["cargo", "nextest", "list", "--package", packages[0], "--message-format", "json",
                             "--", *names], cwd=src, stdout=subprocess.PIPE, text=True)
    if listed.returncode:
        return "nextest", None
    return "nextest", target_flags(nextest_suites(listed.stdout), has_bins(packages[0], src))


def checkout(src, sha):
    """Put src at sha, keeping target/: the other side's build is mostly still good."""
    git("checkout", "-qf", sha, cwd=src)
    git("clean", "-qfd", cwd=src)


# What the nightly run on main builds, so its cache holds their dependencies: the whole
# workspace's tests, and the daemon's alone (a narrower build resolves some features
# differently). A proof's build restores it and compiles the workspace crates only.
WARM_BUILDS = (["--workspace"], ["--package", "farcooler-daemon"])


def warm(src):
    code = 0
    for scope in WARM_BUILDS:
        cmd = ["cargo", "test", "--no-run", *scope]
        print("+", shlex.join(cmd), flush=True)
        code |= subprocess.run(cmd, cwd=src).returncode
    return code


def toolchains(request, src, components=()):
    """Install the toolchain each side's rust-toolchain names."""
    names = sorted({show(src, request[s], "rust-toolchain").strip() for s in SIDES})
    for name in names:
        cmd = ["rustup", "toolchain", "install", "--profile", "minimal", "--no-self-update", name]
        for c in components:
            cmd += ["--component", c]
        if subprocess.run(cmd).returncode:
            return 1
    return 0


def both_sides(step, request, sides, src, out, *args):
    """Run step for each side in one job, base first; out/<side> holds each side's result.

    Coverage proves both sides in one job (ov-1853): the head's build after the base's is
    incremental, where a job per side paid a whole cold build, 7-9 minutes, for each.
    Mutants run on head alone.
    """
    code = 0
    Path(out).mkdir(parents=True, exist_ok=True)  # cargo mutants makes only the last part of --output
    for side in sides:
        checkout(src, request[side])
        code |= step(request, side, *args, src, str(Path(out, side)))
    return code


def change_diff(request, src):
    """`git diff base head` of the named files: the lines whose mutants a proof runs."""
    return git("diff", "--no-ext-diff", "--no-color", request["base"], request["head"], "--", *request["files"],
               cwd=src, text=False)


def run_mutants(request, side, shard, src, out):
    """Shard 1 to n of the matrix is cargo-mutants' --shard 0/n to n-1/n, on head's changed lines.

    `--in-diff` keeps the mutants on the lines the change touches in the named files (the owner's
    bar, ov-1853): ov-1851's change has 40 there, of 419 in the whole files on head.

    Tests run under nextest with --fail-fast where nextest runs the same tests (select_tests):
    a mutant is caught when any test fails, and the run stops there. Under cargo test every
    caught mutant ran the whole filter; in ov-1851's proof most caught mutants failed the first
    test to finish and then waited 40-120 s for the other 123 (ov-1853). The verdict is the
    same: any failure kills.
    """
    of = request["shards"]
    tool, flags = select_tests(request.get("packages") or [], request["test_args"], src)
    print(f"test tool: {tool}; test targets: {' '.join(flags) if flags else 'all'}", flush=True)
    diff = Path(out).parent / "change.diff"
    diff.write_bytes(change_diff(request, src))
    cmd = ["cargo", "mutants", "--in-place", "--workspace", "--no-shuffle", "--sharding=round-robin",
           "--shard", f"{shard - 1}/{of}", f"--test-tool={tool}", "--in-diff", str(diff), "--output", str(out)]
    for f in request["files"]:
        cmd += ["--file", f]
    cmd += [f"--cargo-arg={f}" for f in flags or []]
    cmd += ["--", "--fail-fast", *request["test_args"]] if tool == "nextest" else ["--", *request["test_args"]]
    print("+", shlex.join(cmd), flush=True)
    code = subprocess.run(cmd, cwd=src).returncode
    status = "ok" if code in MUTANTS_OK else MUTANTS_EXIT.get(code, f"exit {code}")
    Path(out).mkdir(parents=True, exist_ok=True)
    Path(out, "shard.json").write_text(json.dumps({"side": side, "shard": shard, "of": of, "exit": code,
                                                   "status": status, "tool": tool, "targets": flags}))
    if code not in MUTANTS_OK:
        print(f"::error::{side} shard {shard}/{of}: {status}")
        return 1
    return 0


def lcov_lines(text, root):
    """{repo-relative file: {"covered": [...], "lines": [...]}} from an lcov report."""
    files, cur = {}, None
    root = str(root).rstrip("/") + "/"
    for line in text.splitlines():
        if line.startswith("SF:"):
            path = line[3:]
            cur = None if not path.startswith(root) else files.setdefault(path[len(root):], {})
        elif line.startswith("DA:") and cur is not None:
            n, count = line[3:].split(",")[:2]
            cur[int(n)] = max(cur.get(int(n), 0), int(count))
        elif line == "end_of_record":
            cur = None
    return {f: {"covered": sorted(n for n, c in lines.items() if c > 0), "lines": sorted(lines)}
            for f, lines in files.items()}


def report_args(test_args):
    """The options of test_args that `cargo llvm-cov report` needs; it takes no target or test selection."""
    opts = test_args[:test_args.index("--")] if "--" in test_args else test_args
    out = []
    for i, a in enumerate(opts):
        if a in REPORT_FLAGS or a.split("=")[0] in REPORT_VALUED and "=" in a:
            out.append(a)
        elif a in REPORT_VALUED:
            out += opts[i:i + 2]
    return out


def run_coverage(request, side, package, src, out):
    """Run side's tests COVERAGE_RUNS times on one build, and report each run's lines by itself.

    --failure-mode all: a test that kills a process group can kill an instrumented child while it
    writes its .profraw; by default llvm-profdata then merges nothing (run 49440663463, both
    sides). A skipped profile loses that one process's counts, so it is named in the result.
    """
    Path(out).mkdir(parents=True, exist_ok=True)
    lcov = Path(out, "coverage.lcov")
    runs = COVERAGE_RUNS[side]
    result = {"side": side, "package": package, "exit": 0, "runs": [], "corrupt": []}

    def cargo(*args, **kwargs):
        cmd = ["cargo", "llvm-cov", *args]
        print("+", shlex.join(cmd), flush=True)
        return subprocess.run(cmd, cwd=src, **kwargs)

    for run in range(1, runs + 1):
        # The first run drops the other side's workspace build; later ones keep this build
        # and drop only the profiles, so each run's report holds that run alone.
        code = cargo("clean", "--workspace" if run == 1 else "--profraw-only").returncode
        code = code or cargo("--no-report", "--package", package, *request["test_args"]).returncode
        if not code:
            r = cargo("report", "--failure-mode", "all", "--lcov", "--output-path", str(lcov), "--package", package,
                      *report_args(request["test_args"]), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            print(r.stdout, end="", flush=True)
            code = r.returncode
            for name, error in CORRUPT.findall(r.stdout):
                result["corrupt"].append({"run": run, "file": Path(name).name, "error": error})
                print(f"::warning::{side} coverage of {package}, run {run}: skipped corrupt profile "
                      f"{Path(name).name}: {error}", flush=True)
        if code:
            result.update(exit=code, failed_run=run, runs=[])
            print(f"::error::{side} coverage of {package}, run {run} of {runs}: cargo llvm-cov exited {code}")
            break
        result["runs"].append(lcov_lines(lcov.read_text(), Path(src).resolve()))
        lcov.unlink()
    Path(out, "coverage.json").write_text(json.dumps(result))
    return 0 if result["exit"] == 0 else 1


TEST_PATH = re.compile(r"(^|/)(tests?|testdata|fixtures)/|(^|/)[^/]*(_tests?|-test|_test)\.[a-z]+$"
                       r"|(^|/)tests?\.rs$|(^|/)test_[^/]*\.py$|\.(test|spec)\.[jt]sx?$")


def is_test_path(path):
    return bool(TEST_PATH.search(path))


def run_replay(request, src, out, tool=None):
    """Take each fix out of head; its tests must go red.

    A fix commit (`replay`) is reverted: its non-test files' diff, applied in
    reverse. A removal patch (`replay_patches`, carried in the request commit
    under .test-proof/replay/) is applied as it is: the builder wrote it on
    head to take a fix's behaviour out where the old diff no longer reverts.
    """
    tool = Path(tool or Path(__file__).resolve().parent.parent)
    rows = []
    for entry in request["replay"]:
        commit, _, args = entry.partition(" ")
        test_args = canonical_test_args(shlex.split(args)) if args else request["test_args"]
        reset(request, src)
        row = {"commit": commit, "kind": "revert", "test_args": test_args}
        changed = git("diff-tree", "--no-commit-id", "-r", "--name-only", f"{commit}^", commit, cwd=src).split("\n")
        fix = [p for p in changed if p and not is_test_path(p)]
        row["reverted"] = fix
        if not fix:
            row["result"] = "touches only tests: nothing to revert"
        else:
            diff = git("diff", f"{commit}^", commit, "--", *fix, cwd=src, text=False)
            row["in_file_tests"] = in_file_tests(diff)
            row["result"] = apply_and_test(src, diff, ["-R", "--3way"], test_args, request.get("packages", ())) or (
                "does not revert cleanly on head: write its removal on head and pass it with --replay-patch")
        rows.append(row)
        print(f"{commit}: {row['result']}", flush=True)
    for entry in request.get("replay_patches", []):
        reset(request, src)
        test_args = entry.get("test_args") or request["test_args"]
        row = {"commit": entry["name"], "kind": "patch", "test_args": test_args}
        diff = Path(tool, entry["file"]).read_bytes()
        row["reverted"] = sorted(set(re.findall(rb"^\+\+\+ b/(\S+)", diff, re.M)), key=bytes)
        row["reverted"] = [p.decode() for p in row["reverted"]]
        row["in_file_tests"] = in_file_tests(diff)
        row["result"] = apply_and_test(src, diff, ["--3way"], test_args, request.get("packages", ())) or "does not apply on head"
        rows.append(row)
        print(f"{entry['name']}: {row['result']}", flush=True)
    reset(request, src)
    Path(out).mkdir(parents=True, exist_ok=True)
    Path(out, "replay.json").write_text(json.dumps(rows))
    return 0


def reset(request, src):
    git("checkout", "-qf", request["head"], cwd=src)
    git("clean", "-qfd", cwd=src)


def in_file_tests(diff):
    return bool(re.search(rb"^[-+ ].*#\[cfg\(test\)\]|^[-+].*#\[test\]", diff, re.M))


def apply_and_test(src, diff, apply_args, test_args, packages=()):
    """The result of cargo test with diff applied, or None when it doesn't apply cleanly.

    The tests run in the packages that hold the named files, as mutants and coverage do: a
    workspace-wide run built every crate's tests for each fix, 2m47s a build (ov-1853).
    """
    applied = subprocess.run(["git", "apply", *apply_args], cwd=src, input=diff, capture_output=True)
    if applied.returncode or git("diff", "--name-only", "--diff-filter=U", cwd=src):
        return None
    scope = [x for p in packages for x in ("--package", p)]
    if subprocess.run(["cargo", "test", "--no-run", *scope, *test_args], cwd=src).returncode:
        return "head does not build without it: check by hand"
    ran = subprocess.run(["cargo", "test", *scope, *test_args], cwd=src)
    return "red" if ran.returncode else "GREEN: no test catches it"


# --- the table -----------------------------------------------------------------

def mutant_lines(text):
    """[(file, description)] from a cargo-mutants list file: `path:line:col: description`."""
    out = []
    for line in text.splitlines():
        m = re.match(r"^(.+?):(\d+):(\d+): (.*)$", line)
        if m:
            out.append((m.group(1), m.group(4), int(m.group(2))))
    return out


def collect(artifacts, request):
    """Read every shard's and package's results under artifacts/."""
    n = request["shards"]
    mutants = {"caught": [], "missed": [], "timeout": [], "unviable": []}
    missing = []
    for k in range(1, n + 1):
        d = Path(artifacts, f"mutants-head-{k}")
        meta = d / "shard.json"
        if not meta.exists():
            missing.append(f"mutants shard {k}/{n}: no result")
            continue
        info = json.loads(meta.read_text())
        if info["status"] != "ok":
            missing.append(f"mutants shard {k}/{n}: {info['status']}")
            continue
        for kind in mutants:
            f = d / "mutants.out" / f"{kind}.txt"
            if f.exists():
                mutants[kind] += mutant_lines(f.read_text())
    coverage, corrupt = {s: {} for s in SIDES}, []
    for s in SIDES:
        runs = [{} for _ in range(COVERAGE_RUNS[s])]  # per run, across packages: {file: (covered, lines)}
        for p in plan_packages(request):
            f = Path(artifacts, f"coverage-{s}-{p}", "coverage.json")
            if not f.exists():
                missing.append(f"coverage {s} {p}: no result")
                continue
            data = json.loads(f.read_text())
            corrupt += [{"side": s, "package": p, **c} for c in data.get("corrupt", [])]
            if data["exit"]:
                run = f" on run {data['failed_run']} of {len(runs)}" if len(runs) > 1 else ""
                missing.append(f"coverage {s} {p}: cargo llvm-cov exited {data['exit']}{run}")
                continue
            if len(data["runs"]) != len(runs):
                missing.append(f"coverage {s} {p}: {len(data['runs'])} of {len(runs)} runs")
                continue
            for run, files in zip(runs, data["runs"]):
                for path, lines in files.items():
                    covered, measured = run.setdefault(path, (set(), set()))
                    covered |= set(lines["covered"])
                    measured |= set(lines["lines"])
        # "covered" and "lines" are the first run's; "every" and "any" compare the runs.
        for path in set().union(*runs):
            per = [run.get(path, (set(), set())) for run in runs]
            coverage[s][path] = {"covered": per[0][0], "lines": per[0][1],
                                 "every": set.intersection(*(c for c, _ in per)),
                                 "any": set.union(*(c for c, _ in per))}
    replay = None
    if request["replay"] or request.get("replay_patches"):
        f = Path(artifacts, "replay", "replay.json")
        if f.exists():
            replay = json.loads(f.read_text())
        else:
            missing.append("fix replay: no result")
    return mutants, coverage, replay, missing, corrupt


def plan_packages(request):
    return request.get("packages", [])


def line_map(old, new):
    """{old line number: new line number} for lines diff leaves unchanged."""
    sm = difflib.SequenceMatcher(None, old.splitlines(), new.splitlines(), autojunk=False)
    out = {}
    for tag, i1, i2, j1, _ in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                out[i1 + k + 1] = j1 + k + 1
    return out


def changed_lines(old, new):
    """(base lines, head lines) that diff does not leave unchanged, 1-based."""
    mapping = line_map(old, new)
    return ({n for n in range(1, len(old.splitlines()) + 1) if n not in mapping},
            {n for n in range(1, len(new.splitlines()) + 1) if n not in set(mapping.values())})


def compare(request, mutants, coverage, source):
    """The comparison as data. source(side, path) gives a file's text or None.

    Mutants: head's, in the named files' changed lines; every viable one must be caught (a
    timeout counts as caught). Coverage: of the named files' changed lines, head's covered
    share is at least base's; and no line that every base run covers and head leaves unchanged
    goes uncovered. Such a line that only some base runs cover is "unstable": listed, not lost.
    """
    files = request["files"]
    rows = []
    for f in files:
        m = {k: sorted((x for x in v if x[0] == f), key=lambda x: x[2]) for k, v in mutants.items()}
        rows.append({"file": f, "caught": len(m["caught"]), "timeout": len(m["timeout"]),
                     "missed": [f"{x[0]}:{x[2]}: {x[1]}" for x in m["missed"]], "unviable": len(m["unviable"]),
                     "holds": not m["missed"]})
    cov_rows = []
    for path in sorted(set(coverage["base"]) | set(coverage["head"]) | set(files)):
        b, h = coverage["base"].get(path), coverage["head"].get(path)
        row = {"file": path, "base": len(b["covered"]) if b else None, "head": len(h["covered"]) if h else None,
               "lost": [], "unstable": [], "named": path in files}
        old, new = (source("base", path), source("head", path)) if row["named"] or (b and b["any"]) else (None, None)
        if row["named"]:
            gone, added = changed_lines(old or "", new or "")
            per = {}
            for side, cov, lines in (("base", b, gone), ("head", h, added)):
                measured = lines & set(cov["lines"]) if cov else set()
                per[side] = {"covered": len(measured & set(cov["covered"])) if cov else 0, "lines": len(measured)}
            bc, hc = per["base"], per["head"]
            row["changed"] = per
            row["changed_holds"] = not bc["lines"] or hc["covered"] * bc["lines"] >= bc["covered"] * hc["lines"]
        if b and b["any"]:
            if new is None:
                row["deleted"] = True
            else:
                mapping = line_map(old or "", new)
                hcov = h["covered"] if h else set()
                newtext = new.splitlines()
                for n in sorted(b["any"]):
                    if n in mapping and mapping[n] not in hcov:
                        row["lost" if n in b["every"] else "unstable"].append(
                            {"base_line": n, "head_line": mapping[n], "text": newtext[mapping[n] - 1].strip()})
        cov_rows.append(row)
    return rows, cov_rows


def render(request, rows, cov_rows, replay, missing, run_url="", corrupt=()):
    r = request
    out = [f"# Test proof: {r['label']}", "",
           f"Base `{r['base'][:9]}`, head `{r['head'][:9]}`. `cargo test` arguments: "
           f"`{shlex.join(r['test_args']) or '(none: every test of the package)'}`. "
           f"{r['shards']} mutant shards." + (f" Run: {run_url}" if run_url else ""), ""]
    if missing:
        out += ["**INCOMPLETE.** These parts have no result, so the table below is not the proof:", ""]
        out += [f"- {m}" for m in missing] + [""]
    out += ["## Mutants in the changed lines", "",
            "Head only, every mutant of the lines `git diff base head` touches in each file, and each must be "
            "caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin "
            "--shard k/n`, nextest `--fail-fast`.", "",
            "| File | Caught | Timed out | Missed | Unviable | Holds |", "|---|---|---|---|---|---|"]
    for x in rows:
        out.append(f"| `{x['file']}` | {x['caught']} | {x['timeout']} | {len(x['missed'])} | {x['unviable']} "
                   f"| {'yes' if x['holds'] else '**no**'} |")
    for x in rows:
        if x["missed"]:
            out += ["", f"Missed in `{x['file']}`:", ""]
            out += [f"- `{m}`" for m in x["missed"]]
    out += ["", "## Coverage", "",
            "`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes "
            "in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the "
            f"lines it adds); head's share must not be lower. Base's tests run {BASE_RUNS} times and head's "
            f"once; base's counts here are its first run's. Lost: a line all {BASE_RUNS} base runs cover, "
            "unchanged on head and not covered there. A line only some base runs cover is unstable: listed "
            "below, and it doesn't fail the verdict.", "",
            "| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered "
            "| Unchanged lines lost |", "|---|---|---|---|---|---|"]
    same = 0
    for c in cov_rows:
        if not (c["named"] or c["lost"] or c["unstable"] or c["base"] != c["head"]):
            same += 1
            continue
        fmt = lambda v: "absent" if v is None else str(v)
        ch = lambda side: f"{c['changed'][side]['covered']}/{c['changed'][side]['lines']}" if "changed" in c else "-"
        mark = "" if c.get("changed_holds", True) else " **lower**"
        lost = "deleted" if c.get("deleted") else str(len(c["lost"])) + (
            " (lines " + ", ".join(str(l["head_line"]) for l in c["lost"][:12])
            + (", …" if len(c["lost"]) > 12 else "") + " on head)" if c["lost"] else "")
        out.append(f"| `{c['file']}` | {ch('base')} | {ch('head')}{mark} | {fmt(c['base'])} | {fmt(c['head'])} "
                   f"| {lost} |")
    out += ["", f"{same} other files have the same covered-line count and lose no line."]
    lost_files = [c for c in cov_rows if c["lost"]]
    lower = [c for c in cov_rows if not c.get("changed_holds", True)]
    listed = lambda lines: [f"- head line {l['head_line']} (base {l['base_line']}): `{l['text'][:100]}`"
                            for l in lines[:40]] + ([f"- and {len(lines) - 40} more"] if len(lines) > 40 else [])
    for c in lost_files:
        out += ["", f"Lost in `{c['file']}`:", ""] + listed(c["lost"])
    unstable = [c for c in cov_rows if c["unstable"]]
    if unstable:
        out += ["", "### Unstable lines", "",
                f"Not covered on head, and covered by only some of the {BASE_RUNS} base runs, so not counted "
                "as lost. They don't fail the verdict."]
        for c in unstable:
            out += ["", f"Unstable in `{c['file']}`:", ""] + listed(c["unstable"])
    if corrupt:
        out += ["", "### Corrupt profiles", "",
                "Skipped when merging (`--failure-mode all`). Each loses one process's counts, so a line only "
                "that process ran reads as not covered in that run.", ""]
        out += [f"- {x['side']} run {x['run']} (`{x['package']}`): `{x['file']}`: {x['error']}" for x in corrupt]
    if replay is not None:
        out += ["", "## Fix replay", "", "Each fix taken out of head (its non-test files reverted, or a removal patch "
                "written on head applied), then `cargo test` run. It must go red.", "",
                "| Fix | Taken out by | Files | Result |", "|---|---|---|---|"]
        for x in replay:
            note = " (the diff touches in-file tests too)" if x.get("in_file_tests") else ""
            how, name = ("removal patch", x["commit"]) if x.get("kind") == "patch" else ("revert", x["commit"][:9])
            out.append(f"| `{name}` | {how} | {len(x['reverted'])} | {x['result']}{note} |")
    held = (not missing and all(x["holds"] for x in rows) and not lost_files and not lower
            and all(x["result"] == "red" for x in replay or []))
    out += ["", "## Verdict", "",
            "**Holds**: every mutant in the changed lines is caught, changed-line coverage is not lower, no "
            "covered line is lost" + (", every replayed fix goes red." if replay else ".") if held else
            "**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any "
            "missing part."]
    return "\n".join(out) + "\n", held


def build_table(request, artifacts, repo, run_url=""):
    mutants, coverage, replay, missing, corrupt = collect(artifacts, request)
    rows, cov_rows = compare(request, mutants, coverage, lambda s, p: show(repo, request[s], p))
    md, held = render(request, rows, cov_rows, replay, missing, run_url, corrupt)
    data = {"request": request, "mutants": rows, "coverage": cov_rows, "replay": replay,
            "missing": missing, "corrupt_profiles": corrupt, "holds": held}
    return md, data


# --- the queue -----------------------------------------------------------------------

def slots_held(jobs, slots):
    """How many of the proof slots an unfinished run with these jobs holds."""
    queue = [j for j in jobs if j["name"] == QUEUE_JOB]
    if queue:
        return 1 if queue[0].get("conclusion") == "success" else 0
    # A run of the workflow from before the queue (a branch's old checkout):
    # seven runners wide, so nothing starts beside it.
    return slots if jobs else 0


def running_proofs(slug, own, slots):
    """(slots held, url) for every other unfinished run that holds one."""
    runs = gh_json("api", f"repos/{slug}/actions/workflows/{WORKFLOW}/runs?per_page=100")
    out = []
    for r in runs["workflow_runs"]:
        if r["id"] == own or r["status"] == "completed":
            continue
        jobs = gh_json("api", f"repos/{slug}/actions/runs/{r['id']}/jobs?per_page=100")["jobs"]
        held = slots_held(jobs, slots)
        if held:
            out.append((held, r["html_url"]))
    return out


def wait_for_slot(slug, own, slots, poll=30):
    """Return once fewer than `slots` slots are held. Only one run does this at a time."""
    start, seen = time.time(), None
    while True:
        try:
            others = running_proofs(slug, own, slots)
        except (RuntimeError, KeyError, ValueError) as e:
            print(f"cannot list the proof runs: {e}", file=sys.stderr, flush=True)
            time.sleep(poll)
            continue
        if sum(h for h, _ in others) < slots:
            print(f"a proof slot is free after {int(time.time() - start) // 60} min", flush=True)
            return 0
        urls = " ".join(u for _, u in others)
        if urls != seen:
            print(f"waiting for a proof slot, behind {urls}", flush=True)
            seen = urls
        time.sleep(poll)


def ticket_of(label):
    """What one proof replaces another by: the ticket in the label, else the label."""
    m = re.search(r"(?<![A-Za-z])ov-\d+", label, re.I)
    return m[0].lower() if m else label


# --- the builder's command -----------------------------------------------------------

def gh_json(*args):
    r = subprocess.run(["gh", *args], capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(r.stderr.strip())
    return json.loads(r.stdout)


def find_run(branch, sha, repo_slug, wait=300):
    deadline = time.time() + wait
    while time.time() < deadline:
        try:
            # Not `gh run list --workflow`: that 404s until the workflow is on the default branch.
            runs = gh_json("api", f"repos/{repo_slug}/actions/runs?branch={branch}&head_sha={sha}&per_page=20")
            for r in runs.get("workflow_runs", []):
                if r["path"].endswith(f"/{WORKFLOW}") or r["path"] == f".github/workflows/{WORKFLOW}":
                    return {"databaseId": r["id"], "url": r["html_url"]}
        except RuntimeError as e:
            print(f"gh run list: {e}", file=sys.stderr)
        time.sleep(10)
    raise SystemExit(f"no {WORKFLOW} run for {branch} after {wait} s")


def repo_slug(top):
    url = git("remote", "get-url", "origin", cwd=top)
    m = re.search(r"github\.com[:/](.+?)(\.git)?$", url)
    if not m:
        raise SystemExit(f"origin is not on GitHub: {url}")
    return m.group(1)


def cmd_run(a):
    top = git("rev-parse", "--show-toplevel")
    tool_repo = Path(__file__).resolve().parent.parent
    tool = git("rev-parse", "HEAD", cwd=tool_repo)
    if show(tool_repo, tool, f".github/workflows/{WORKFLOW}") is None:
        raise SystemExit(f"{tool_repo} at {tool[:9]} has no .github/workflows/{WORKFLOW}")
    if git("status", "--porcelain", "--untracked-files=no", cwd=top) and a.head == "HEAD":
        print("note: uncommitted changes are not part of the proof; commit them first", file=sys.stderr)
    head = git("rev-parse", "--verify", f"{a.head}^{{commit}}", cwd=top)
    if a.base:
        base = git("rev-parse", "--verify", f"{a.base}^{{commit}}", cwd=top)
    else:
        git("fetch", "-q", "origin", "main", cwd=top)
        base = git("merge-base", head, "origin/main", cwd=top)
    for f in a.file:
        if show(top, head, f) is None and show(top, base, f) is None:
            raise SystemExit(f"{f}: on neither head {head[:9]} nor base {base[:9]}")
    label = re.sub(r"[^A-Za-z0-9._-]+", "-", a.label or git("rev-parse", "--abbrev-ref", "HEAD", cwd=top)).strip("-")
    patches = []
    for k, entry in enumerate(a.replay_patch, 1):
        path, _, args = entry.partition(" ")
        if not Path(path).is_file():
            raise SystemExit(f"--replay-patch {path}: no such file")
        patches.append({"name": Path(path).name, "file": f".test-proof/replay/{k}.patch",
                        "source": str(Path(path).resolve()),
                        "test_args": canonical_test_args(shlex.split(args)) if args else []})
    request = make_request(label, head, base, a.file, shlex.split(a.test_args), a.shards, a.replay, patches)
    request["packages"] = plan(request, top)["packages"]
    commit = request_commit(top, tool, request)
    branch = f"proof/{label}-{commit[:8]}"
    slug = repo_slug(top)
    git("push", "-q", "origin", f"{commit}:refs/heads/{branch}", cwd=top)
    print(f"pushed {branch}: {head[:9]} against {base[:9]}, files {' '.join(a.file)}", flush=True)
    run = find_run(branch, commit, slug)
    print(f"run: {run['url']}", flush=True)
    if a.no_wait:
        print(f"not waiting; delete the branch afterwards: git push origin --delete {branch}")
        return 0
    try:
        conclusion = wait_run(run["databaseId"], slug, a.poll)
        out = Path(a.out or tempfile.mkdtemp(prefix="test-proof-", dir=os.environ.get("FARCOOLER_SCRATCH")))
        r = subprocess.run(["gh", "run", "download", str(run["databaseId"]), "-R", slug, "-n", TABLE_ARTIFACT,
                            "-D", str(out)], capture_output=True, text=True)
        if r.returncode:
            print(f"run ended {conclusion}; no table: {r.stderr.strip()}", file=sys.stderr)
            if conclusion == "cancelled":
                print(f"a newer proof of {ticket_of(label)} replaces this one, if nobody cancelled it",
                      file=sys.stderr)
            return 1
        print((out / "table.md").read_text())
        print(f"table: {out / 'table.md'} and {out / 'table.json'}; run: {run['url']}")
        return 0 if json.loads((out / "table.json").read_text())["holds"] else 3
    finally:
        subprocess.run(["git", "push", "-q", "origin", "--delete", branch], cwd=top)


def request_commit(top, tool, request):
    """A commit with the tool's tree plus the request, its parents the tool, head and base."""
    with tempfile.TemporaryDirectory(dir=os.environ.get("FARCOOLER_SCRATCH")) as tmp:
        env = {"GIT_INDEX_FILE": str(Path(tmp, "index"))}
        git("read-tree", tool, cwd=top, env=env)
        blob = git("hash-object", "-w", "--stdin", cwd=top, input=json.dumps(
            {**request, "replay_patches": [{k: v for k, v in p.items() if k != "source"}
                                           for p in request.get("replay_patches", [])]}, indent=2) + "\n")
        git("update-index", "--add", "--cacheinfo", f"100644,{blob},{REQUEST}", cwd=top, env=env)
        for p in request.get("replay_patches", []):
            pb = git("hash-object", "-w", p["source"], cwd=top)
            git("update-index", "--add", "--cacheinfo", f"100644,{pb},{p['file']}", cwd=top, env=env)
        tree = git("write-tree", cwd=top, env=env)
    parents = []
    for p in (tool, request["head"], request["base"]):
        if p not in parents and not any(
                subprocess.run(["git", "merge-base", "--is-ancestor", p, q], cwd=top).returncode == 0
                for q in parents):
            parents.append(p)
    args = [x for p in parents for x in ("-p", p)]
    # The workflow's concurrency group is this message: one proof a ticket.
    return git("commit-tree", tree, *args, "-m", f"test-proof: {ticket_of(request['label'])}", cwd=top)


def wait_run(run_id, slug, poll):
    seen, start, queued, said = None, time.time(), False, 0.0
    while True:
        try:
            v = gh_json("run", "view", str(run_id), "-R", slug, "--json", "status,conclusion,jobs")
        except RuntimeError as e:
            print(f"gh run view: {e}", file=sys.stderr)
            time.sleep(poll)
            continue
        jobs = v.get("jobs", [])
        waited = int(time.time() - start) // 60
        if v["status"] != "completed" and not any(
                j["name"] == QUEUE_JOB and j.get("conclusion") == "success" for j in jobs):
            if not queued or time.time() - said >= 300:
                print(f"{time.strftime('%H:%M')} waiting in the proof queue, {waited} min so far "
                      "(two proofs run at once)", flush=True)
                queued, said = True, time.time()
            time.sleep(poll)
            continue
        if queued and any(j["name"] == QUEUE_JOB and j.get("conclusion") == "success" for j in jobs):
            print(f"{time.strftime('%H:%M')} out of the proof queue after {waited} min", flush=True)
        queued = False
        done = sum(j["status"] == "completed" for j in jobs)
        failed = [j["name"] for j in jobs if j.get("conclusion") in ("failure", "timed_out", "cancelled")]
        line = f"{time.strftime('%H:%M')} {v['status']}: {done}/{len(jobs)} jobs done" + (
            f", failed: {', '.join(failed)}" if failed else "")
        if line[6:] != (seen or "")[6:]:
            print(line, flush=True)
            seen = line
        if v["status"] == "completed":
            return v["conclusion"]
        time.sleep(poll)


# --- entry -----------------------------------------------------------------------

def load(path):
    return json.loads(Path(path).read_text())


def main(argv):
    if argv[:1] == ["--self-test"]:
        return self_test()
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="prove this worktree's branch on GitHub and print the table")
    r.add_argument("-f", "--file", action="append", required=True, help="a source file the ticket rewrites tests for")
    r.add_argument("--test-args", default="", help="arguments for cargo test on both sides, e.g. 'yielding::' (see docs/test-proof.md)")
    r.add_argument("--head", default="HEAD")
    r.add_argument("--base", help="default: merge base with origin/main")
    r.add_argument("--shards", type=int, default=2,
                   help="mutant shards on head (default 2, as many as run at once)")
    r.add_argument("--replay", action="append", default=[],
                   help="a fix commit to revert on head; 'SHA args…' gives it its own cargo test arguments")
    r.add_argument("--replay-patch", action="append", default=[],
                   help="a patch, written on head, that takes a fix's behaviour out where its commit no longer "
                        "reverts; 'PATH args…' gives it its own cargo test arguments")
    r.add_argument("--label", help="default: the branch name")
    r.add_argument("--out", help="where to save the table (default: a new folder in $FARCOOLER_SCRATCH)")
    r.add_argument("--poll", type=int, default=60)
    r.add_argument("--no-wait", action="store_true")
    q = sub.add_parser("queue", help="wait until a proof slot is free (the workflow's Queue job)")
    q.add_argument("--repo", required=True)
    q.add_argument("--run", type=int, required=True)
    q.add_argument("--slots", type=int, required=True)
    p = sub.add_parser("plan", help="print the job matrices; write the request with its packages to --out")
    p.add_argument("--request", required=True)
    p.add_argument("--out", required=True)
    d = sub.add_parser("dispatch-request", help="write the request for a workflow_dispatch run")
    d.add_argument("--out", required=True)
    for name in ("mutants", "coverage", "replay"):
        s = sub.add_parser(name)
        s.add_argument("--request", required=True)
        s.add_argument("--src", required=True)
        s.add_argument("--out", required=True)
        if name == "coverage":
            s.add_argument("--side", choices=SIDES, action="append",
                           help="one side only (default: base, then head, in --out/<side>)")
        if name == "mutants":
            s.add_argument("--shard", type=int, required=True)
        if name == "coverage":
            s.add_argument("--package", required=True)
    w = sub.add_parser("warm-request", help="write the nightly request: build on main to warm the cache")
    w.add_argument("--out", required=True)
    tc = sub.add_parser("toolchains", help="install both sides' toolchains")
    tc.add_argument("--request", required=True)
    tc.add_argument("--src", required=True)
    tc.add_argument("--component", action="append", default=[])
    t = sub.add_parser("table")
    t.add_argument("--request", required=True)
    t.add_argument("--artifacts", required=True)
    t.add_argument("--repo", default=".")
    t.add_argument("--out", required=True)
    t.add_argument("--run-url", default="")
    a = ap.parse_args(argv)
    if a.cmd == "run":
        return cmd_run(a)
    if a.cmd == "queue":
        return wait_for_slot(a.repo, a.run, a.slots)
    if a.cmd == "plan":
        req = load(a.request)
        p = plan(req, ".")
        req["packages"] = p["packages"]
        Path(a.out).parent.mkdir(parents=True, exist_ok=True)
        Path(a.out).write_text(json.dumps(req, indent=2) + "\n")
        print(f"mutants={json.dumps(p['mutants'])}\ncoverage={json.dumps(p['coverage'])}\n"
              f"replay={'true' if p['replay'] else 'false'}")
        return 0
    if a.cmd == "dispatch-request":
        return dispatch_request(a.out)
    if a.cmd == "toolchains":
        return toolchains(load(a.request), a.src, a.component)
    if a.cmd == "warm-request":
        sha = git("rev-parse", "HEAD")
        Path(a.out).parent.mkdir(parents=True, exist_ok=True)
        Path(a.out).write_text(json.dumps({"warm": True, "label": "warm", "head": sha, "base": sha}) + "\n")
        return 0
    if a.cmd == "mutants" and load(a.request).get("warm"):
        checkout(a.src, load(a.request)["head"])
        return warm(a.src)
    if a.cmd == "mutants":
        return both_sides(run_mutants, load(a.request), ("head",), a.src, a.out, a.shard)
    if a.cmd == "coverage":
        return both_sides(run_coverage, load(a.request), a.side or SIDES, a.src, a.out, a.package)
    if a.cmd == "replay":
        return run_replay(load(a.request), a.src, a.out)
    if a.cmd == "table":
        md, data = build_table(load(a.request), a.artifacts, a.repo, a.run_url)
        Path(a.out).mkdir(parents=True, exist_ok=True)
        Path(a.out, "table.md").write_text(md)
        Path(a.out, "table.json").write_text(json.dumps(data, indent=2, default=sorted))
        print(md)
        return 0
    return 2


def dispatch_request(out):
    """A request from workflow_dispatch inputs (TP_* in the environment), shas resolved."""
    e = os.environ
    head = git("rev-parse", "--verify", f"{e['TP_HEAD']}^{{commit}}", check=False) or \
        git("rev-parse", "--verify", f"origin/{e['TP_HEAD']}^{{commit}}")
    base = git("rev-parse", "--verify", f"{e['TP_BASE']}^{{commit}}") if e.get("TP_BASE") else \
        git("merge-base", head, "origin/main")
    label = re.sub(r"[^A-Za-z0-9._-]+", "-", e["TP_HEAD"]).strip("-")
    req = make_request(label, head, base, e["TP_FILES"].split(), shlex.split(e.get("TP_TEST_ARGS", "")),
                       int(e.get("TP_SHARDS") or 2), [x for x in e.get("TP_REPLAY", "").split(",") if x.strip()])
    req["replay"] = [x.strip() for x in req["replay"]]
    req["packages"] = plan(req, ".")["packages"]
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    Path(out).write_text(json.dumps(req, indent=2) + "\n")
    print(json.dumps(req, indent=2))
    return 0


# --- self-test --------------------------------------------------------------------

def self_test():
    import unittest

    class T(unittest.TestCase):
        def fake_gh(self, answers):
            """Run with gh_json answering in turn (or by URL), and no sleeping."""
            old = gh_json, time.sleep
            globals()["gh_json"], time.sleep = answers, lambda s: None
            self.addCleanup(lambda: (globals().update(gh_json=old[0]), setattr(time, "sleep", old[1])))

        def said(self, fn):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                result = fn()
            return result, out.getvalue()

        def test_a_third_proof_waits_until_one_of_the_two_ends(self):
            past = [{"name": "Queue", "status": "completed", "conclusion": "success"}]
            at = [{"name": "Queue", "status": "in_progress", "conclusion": None}]
            self.assertEqual([slots_held(j, 2) for j in (past, at, [], [{"name": "Plan"}])], [1, 0, 0, 2])
            jobs = {1: past, 2: past, 3: at, 4: []}
            polls = []
            def gh(_, url):
                if "/workflows/" in url:
                    polls.append(url)
                    ends = "completed" if len(polls) > 2 else "in_progress"  # run 1 finishes
                    return {"workflow_runs": [{"id": i, "html_url": f"run/{i}",
                                               "status": ends if i == 1 else "in_progress"} for i in (1, 2, 3, 4, 9)]}
                return {"jobs": jobs[int(url.split("/runs/")[1].split("/")[0])]}
            self.fake_gh(gh)
            _, out = self.said(lambda: wait_for_slot("o/r", 9, 2))
            self.assertEqual(len(polls), 3)
            self.assertEqual(out.count("waiting for a proof slot, behind run/1 run/2"), 1, out)
            self.assertIn("a proof slot is free", out)

        def test_the_wait_says_it_is_queued_and_for_how_long(self):
            queue = {"name": "Queue", "status": "completed", "conclusion": "success"}
            views = iter([{"status": "pending", "jobs": []}] +
                         [{"status": "in_progress", "jobs": [{**queue, "conclusion": ""}]}] * 7 +
                         [{"status": "in_progress", "jobs": [queue]},
                          {"status": "completed", "conclusion": "success", "jobs": [queue]}])
            clock = [1000.0]
            def gh(*args):
                clock[0] += 60
                return next(views)
            self.fake_gh(gh)
            real = time.time
            time.time = lambda: clock[0]
            self.addCleanup(setattr, time, "time", real)
            conclusion, out = self.said(lambda: wait_run(1, "o/r", 60))
            self.assertEqual(conclusion, "success")
            self.assertIn("waiting in the proof queue, 1 min so far", out)
            self.assertIn("waiting in the proof queue, 6 min so far", out)
            self.assertEqual(out.count("waiting in the proof queue"), 2, out)
            self.assertIn("out of the proof queue after 9 min", out)

        def test_one_proof_a_ticket(self):
            for label in ("ov-1860-command-runner-seam", "OV-1860", "proof-ov-1860-again"):
                self.assertEqual(ticket_of(label), "ov-1860", label)
            self.assertEqual(ticket_of("main"), "main")
            self.assertEqual(ticket_of("nov-3"), "nov-3")

        def test_lcov_keeps_repo_files_and_merges_counts(self):
            text = ("SF:/w/src/crates/a/src/x.rs\nDA:3,0\nDA:4,2\nDA:4,0\nDA:9,1\nend_of_record\n"
                    "SF:/home/u/.cargo/registry/dep.rs\nDA:1,5\nend_of_record\n")
            self.assertEqual(lcov_lines(text, "/w/src/"),
                             {"crates/a/src/x.rs": {"covered": [4, 9], "lines": [3, 4, 9]}})

        def test_mutant_list_lines(self):
            self.assertEqual(mutant_lines("crates/a/src/x.rs:12:5: replace f -> bool with true\n"
                                          "junk\ncrates/a/src/x.rs:30:9: replace < with == in g\n"),
                             [("crates/a/src/x.rs", "replace f -> bool with true", 12),
                              ("crates/a/src/x.rs", "replace < with == in g", 30)])

        def test_test_paths(self):
            for p in ("crates/d/src/yielding/tests.rs", "crates/d/tests/a.rs", "crates/d/src/gate_tests.rs",
                      "scripts/heavy-test.py", "services/web/src/a.test.ts", "test/browser/x.mjs",
                      "crates/c/src/testdata/x.json"):
                self.assertTrue(is_test_path(p), p)
            for p in ("crates/d/src/yielding.rs", "crates/d/src/testing_clock.rs", "scripts/heavy",
                      "services/web/src/contest.ts"):
                self.assertFalse(is_test_path(p), p)

        def test_test_names_go_after_the_separator(self):
            self.assertEqual(canonical_test_args(["--lib", "yielding::"]), ["--lib", "--", "yielding::"])
            self.assertEqual(canonical_test_args(["--test", "it", "a::b", "--", "--exact"]),
                             ["--test", "it", "a::b", "--", "--exact"])
            self.assertEqual(canonical_test_args(["--test", "it", "a::b"]), ["--test", "it", "--", "a::b"])
            self.assertEqual(canonical_test_args(["--lib"]), ["--lib"])
            self.assertEqual(canonical_test_args([]), [])

        def test_only_targets_where_the_filter_selects_a_test_are_built_for_a_mutant(self):
            with tempfile.TemporaryDirectory() as tmp:
                def suite(kind, name, selected, size):
                    exe = Path(tmp, name)
                    exe.write_bytes(b"x" * size)
                    cases = {f"t{i}": {"kind": "test", "ignored": False,
                                       "filter-match": {"status": "matches" if i < selected else "mismatch"}}
                             for i in range(3)}
                    return {"binary-name": name, "kind": kind, "binary-path": str(exe), "testcases": cases}
                listing = json.dumps({"rust-suites": {
                    "d": suite("lib", "d", 3, 10), "d::bin/dd": suite("bin", "dd", 0, 10),
                    "d::spawns": suite("test", "spawns", 2, 50), "d::idle": suite("test", "idle", 0, 5),
                    "d::big": suite("test", "big", 0, 90)}})
                suites = nextest_suites(listing)
            self.assertEqual(sorted(suites), [("bin", "dd", 0, 10), ("lib", "d", 3, 10), ("test", "big", 0, 90),
                                              ("test", "idle", 0, 5), ("test", "spawns", 2, 50)])
            self.assertEqual(target_flags(suites, bins=True), ["--lib", "--test", "spawns"])
            # Lib tests alone: the smallest integration test comes along so cargo builds the bins
            # (from the mutated source) that the tests find beside them.
            lib_only = [s if s[1] != "spawns" else (*s[:2], 0, s[3]) for s in suites]
            self.assertEqual(target_flags(lib_only, bins=True), ["--lib", "--test", "idle"])
            self.assertEqual(target_flags(lib_only, bins=False), ["--lib"])
            # Nothing selected: test every target.
            self.assertIsNone(target_flags([(*s[:2], 0, s[3]) for s in suites], bins=True))
            self.assertIsNone(target_flags([("custom", "x", 1, 0)], bins=False))

        def test_nextest_runs_only_what_it_runs_as_cargo_test_does(self):
            for args in ([], ["--", "yielding::"], ["--", "a::", "b::", "--exact"], ["--", "a", "--skip", "a::slow"],
                         ["--", "--skip", "x", "--ignored"], ["--", "--include-ignored"]):
                self.assertTrue(nextest_takes(canonical_test_args(args)), args)
            for args in (["--lib", "yielding::"], ["--features", "x"], ["--", "a", "--nocapture"],
                         ["--", "--test-threads", "1"], ["--", "a", "--show-output"], ["--test", "it", "a::b"],
                         ["--", "a", "--skip=a::slow"]):
                self.assertFalse(nextest_takes(canonical_test_args(args)), args)

        def test_line_map_follows_unchanged_lines(self):
            self.assertEqual(line_map("a\nb\nc\nd\n", "a\nNEW\nb\nd\n"), {1: 1, 2: 3, 4: 4})

        def fixture(self, tmp, head_missed=(), head_caught=(), cover_head=(1, 2, 3),
                    cover_base=((1, 2, 3),) * BASE_RUNS, corrupt=()):
            req = make_request("t", "h" * 40, "b" * 40, ["crates/a/src/x.rs"], ["--lib"], 2, [])
            req["packages"] = ["a"]
            def put(side, shard, kind, lines):
                d = Path(tmp, f"mutants-{side}-{shard}", "mutants.out")
                d.mkdir(parents=True, exist_ok=True)
                Path(d.parent, "shard.json").write_text(json.dumps({"status": "ok"}))
                with open(d / f"{kind}.txt", "a") as f:
                    f.write("".join(f"crates/a/src/x.rs:{n}:1: {m}\n" for n, m in lines))
            put("head", 1, "caught", list(head_caught))
            put("head", 2, "missed", list(head_missed))
            for side, runs in (("base", cover_base), ("head", (cover_head,))):
                d = Path(tmp, f"coverage-{side}-a")
                d.mkdir(parents=True)
                Path(d, "coverage.json").write_text(json.dumps({"exit": 0, "corrupt": list(corrupt), "runs": [
                    {"crates/a/src/x.rs": {"covered": list(cov), "lines": [1, 2, 3, 4]}} for cov in runs]}))
            return req

        def table(self, req, tmp, src):
            mutants, coverage, replay, missing, corrupt = collect(tmp, req)
            rows, cov = compare(req, mutants, coverage, lambda s, p: src[s])
            return render(req, rows, cov, replay, missing, corrupt=corrupt)

        def test_held_proof(self):
            with tempfile.TemporaryDirectory() as tmp:
                req = self.fixture(tmp, head_caught=[(1, "replace f with 0"), (2, "replace g with 1"),
                                                     (5, "replace h with ()")])
                md, held = self.table(req, tmp, {"base": "a\nb\nc\nd\n", "head": "a\nb\nc\nd\n"})
                self.assertTrue(held, md)
                self.assertIn("| `crates/a/src/x.rs` | 3 | 0 | 0 | 0 | yes |", md)
                self.assertIn("| `crates/a/src/x.rs` | 0/0 | 0/0 | 3 | 3 | 0 |", md)

        def test_any_missed_mutant_in_the_changed_lines_blocks(self):
            with tempfile.TemporaryDirectory() as tmp:
                req = self.fixture(tmp, head_caught=[(1, "replace f with 0"), (5, "replace h with ()")],
                                   head_missed=[(7, "replace g with 1")])
                md, held = self.table(req, tmp, {"base": "a\nb\nc\nd\n", "head": "a\nb\nc\nd\n"})
                self.assertFalse(held)
                self.assertIn("- `crates/a/src/x.rs:7: replace g with 1`", md)
                self.assertIn("| `crates/a/src/x.rs` | 2 | 0 | 1 | 0 | **no** |", md)

        def test_changed_lines_coverage_must_not_fall(self):
            with tempfile.TemporaryDirectory() as tmp:
                # Base line 2 (b, covered) becomes head line 2 (X): uncovered on head is lower.
                req = self.fixture(tmp, head_caught=[(2, "replace f with 0")], cover_head=(1, 3))
                md, held = self.table(req, tmp, {"base": "a\nb\nc\nd\n", "head": "a\nX\nc\nd\n"})
                self.assertFalse(held)
                self.assertIn("| `crates/a/src/x.rs` | 1/1 | 0/1 **lower** | 3 | 2 | 0 |", md)
            with tempfile.TemporaryDirectory() as tmp:
                req = self.fixture(tmp, head_caught=[(2, "replace f with 0")], cover_head=(1, 2, 3))
                md, held = self.table(req, tmp, {"base": "a\nb\nc\nd\n", "head": "a\nX\nc\nd\n"})
                self.assertTrue(held, md)
                self.assertIn("| `crates/a/src/x.rs` | 1/1 | 1/1 | 3 | 3 | 0 |", md)

        def test_changed_lines_are_the_diff_of_the_named_files(self):
            with tempfile.TemporaryDirectory() as tmp:
                for c in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]):
                    git(*c, cwd=tmp)
                for name, text in (("x.rs", "a\n"), ("y.rs", "a\n")):
                    Path(tmp, name).write_text(text)
                git("add", ".", cwd=tmp)
                git("commit", "-qm", "base", cwd=tmp)
                base = git("rev-parse", "HEAD", cwd=tmp)
                for name in ("x.rs", "y.rs"):
                    Path(tmp, name).write_text("a\nb\n")
                git("commit", "-qam", "head", cwd=tmp)
                req = make_request("t", git("rev-parse", "HEAD", cwd=tmp), base, ["x.rs"], [], 1, [])
                diff = change_diff(req, tmp).decode()
                self.assertIn("+++ b/x.rs", diff)
                self.assertIn("+b", diff)
                self.assertNotIn("y.rs", diff)
            self.assertEqual(changed_lines("a\nb\nc\n", "a\nX\nY\nc\n"), ({2}, {2, 3}))

        def test_a_lost_unchanged_line_is_named_after_an_insertion(self):
            with tempfile.TemporaryDirectory() as tmp:
                req = self.fixture(tmp, head_caught=[(1, "replace f with 0"), (2, "replace g with 1")],
                                   cover_head=(1, 2, 4))
                md, held = self.table(req, tmp, {"base": "a\nb\nc\nd\n", "head": "a\nX\nb\nc\nd\n"})
                self.assertFalse(held)
                self.assertIn("1 (lines 3 on head)", md)  # base 2 (b) is head 3, uncovered; base 3 (c) is head 4, covered
                self.assertIn("head line 3 (base 2): `b`", md)

        def test_a_line_only_some_base_runs_cover_is_unstable_not_lost(self):
            src = {"base": "a\nb\nc\nd\n", "head": "a\nb\nc\nd\n"}
            caught = [(1, "replace f with 0")]
            # Line 2 in one base run of three, as yielding.rs 340 in run 49455969296; not the first
            # for line 3, so what the first run alone says doesn't decide.
            for runs, line in ((((1, 2), (1,), (1,)), "b"), (((1,), (1, 3), (1, 3)), "c")):
                with tempfile.TemporaryDirectory() as tmp:
                    req = self.fixture(tmp, head_caught=caught, cover_head=(1,), cover_base=runs)
                    md, held = self.table(req, tmp, src)
                    self.assertTrue(held, md)
                    self.assertIn("### Unstable lines", md)
                    self.assertIn(f"`{line}`", md.split("Unstable in `crates/a/src/x.rs`:")[1])
                    self.assertNotIn("Lost in", md)
            # Covered in every base run: lost, beside an unstable one.
            with tempfile.TemporaryDirectory() as tmp:
                req = self.fixture(tmp, head_caught=caught, cover_head=(1,), cover_base=((1, 2, 3), (1, 2), (1, 2)))
                md, held = self.table(req, tmp, src)
                self.assertFalse(held)
                lost, unstable = md.split("Lost in `crates/a/src/x.rs`:")[1].split("### Unstable lines")
                self.assertIn("`b`", lost)
                self.assertNotIn("`c`", lost)
                self.assertIn("`c`", unstable)

        def test_a_base_without_all_its_runs_is_incomplete(self):
            with tempfile.TemporaryDirectory() as tmp:
                req = self.fixture(tmp, head_caught=[(1, "replace f with 0")], cover_base=((1,),))
                md, held = self.table(req, tmp, {"base": "a\n", "head": "a\n"})
                self.assertFalse(held)
                self.assertIn(f"coverage base a: 1 of {BASE_RUNS} runs", md)

        def test_each_run_is_reported_alone_and_a_corrupt_profile_is_named_not_fatal(self):
            with tempfile.TemporaryDirectory() as tmp:
                src, bin_ = Path(tmp, "src"), Path(tmp, "bin")
                src.mkdir(); bin_.mkdir()
                # A stand-in cargo: its report names a corrupt profile and covers line N on test run N.
                Path(bin_, "cargo").write_text(f"""#!/bin/sh
cd '{tmp}'
echo "$*" >> calls
case "$2" in
  --no-report) echo x >> ran; [ -e fail ] && [ "$(wc -l < ran)" = 2 ] && exit 101; exit 0 ;;
  report) n=$(wc -l < ran); echo "warning: /t/llvm-cov-target/a-9-1_0.profraw: truncated profile data" >&2
          printf 'SF:{src}/x.rs\\nDA:%d,1\\nend_of_record\\n' $n > "$7" ;;
esac
""")
                Path(bin_, "cargo").chmod(0o755)
                req = make_request("t", "h", "b", ["x.rs"], ["--release", "--lib", "y::"], 1, [])
                path = os.environ["PATH"]
                os.environ["PATH"] = f"{bin_}:{path}"
                self.addCleanup(os.environ.__setitem__, "PATH", path)
                code, out = self.said(lambda: run_coverage(req, "base", "a", str(src), str(Path(tmp, "out"))))
                data = json.loads(Path(tmp, "out", "coverage.json").read_text())
                self.assertEqual((code, data["exit"]), (0, 0), out)
                self.assertEqual([r["x.rs"]["covered"] for r in data["runs"]], [[1], [2], [3]])
                self.assertEqual(data["corrupt"][0], {"run": 1, "file": "a-9-1_0.profraw",
                                                      "error": "truncated profile data"})
                self.assertIn("skipped corrupt profile a-9-1_0.profraw", out)
                calls = Path(tmp, "calls").read_text().splitlines()
                self.assertEqual([c.split()[2] for c in calls if " clean " in c],
                                 ["--workspace", "--profraw-only", "--profraw-only"])
                report = next(c for c in calls if c.startswith("llvm-cov report"))
                self.assertIn("--failure-mode all", report)
                self.assertTrue(report.endswith("--package a --release"), report)
                md, _ = render(req, [], [], None, [], corrupt=[{"side": "base", "package": "a", **data["corrupt"][0]}])
                self.assertIn("- base run 1 (`a`): `a-9-1_0.profraw`: truncated profile data", md)
                # A test that fails on a later run leaves no result to compare.
                Path(tmp, "fail").touch()
                Path(tmp, "ran").unlink()
                code, _ = self.said(lambda: run_coverage(req, "base", "a", str(src), str(Path(tmp, "out"))))
                data = json.loads(Path(tmp, "out", "coverage.json").read_text())
                self.assertEqual((code, data["exit"], data["failed_run"], data["runs"]), (1, 101, 2, []))

        def test_a_missing_shard_makes_it_incomplete(self):
            with tempfile.TemporaryDirectory() as tmp:
                req = self.fixture(tmp, head_caught=[(1, "replace f with 0"), (2, "replace g with 1")])
                Path(tmp, "mutants-head-2", "shard.json").write_text(json.dumps({"status": "the baseline tests failed"}))
                md, held = self.table(req, tmp, {"base": "a\n", "head": "a\n"})
                self.assertFalse(held)
                self.assertIn("mutants shard 2/2: the baseline tests failed", md)

        def test_a_patch_only_replay_shows_in_the_table(self):
            with tempfile.TemporaryDirectory() as tmp:
                req = self.fixture(tmp, head_caught=[(1, "replace f with 0"), (2, "replace g with 1"),
                                                     (5, "replace h with ()")])
                req["replay_patches"] = [{"name": "rm.patch", "file": ".test-proof/replay/1.patch", "test_args": []}]
                src = {"base": "a\nb\nc\nd\n", "head": "a\nb\nc\nd\n"}
                md, held = self.table(req, tmp, src)
                self.assertFalse(held)
                self.assertIn("fix replay: no result", md)
                Path(tmp, "replay").mkdir()
                Path(tmp, "replay", "replay.json").write_text(json.dumps([{
                    "commit": "rm.patch", "kind": "patch", "reverted": ["crates/a/src/x.rs"], "result": "red"}]))
                md, held = self.table(req, tmp, src)
                self.assertTrue(held, md)
                self.assertIn("| `rm.patch` | removal patch | 1 | red |", md)

        def test_plan_fans_out_shards_and_packages(self):
            with tempfile.TemporaryDirectory() as tmp:
                for c in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]):
                    git(*c, cwd=tmp)
                Path(tmp, "crates/a/src").mkdir(parents=True)
                Path(tmp, "crates/a/Cargo.toml").write_text('[package]\nname = "pkg-a"\n')
                Path(tmp, "crates/a/src/x.rs").write_text("fn f() {}\n")
                git("add", ".", cwd=tmp)
                git("commit", "-qm", "x", cwd=tmp)
                sha = git("rev-parse", "HEAD", cwd=tmp)
                req = make_request("t", sha, sha, ["crates/a/src/x.rs"], [], 3, [])
                p = plan(req, tmp)
                self.assertEqual(p["packages"], ["pkg-a"])
                # One job per mutant shard, and one per package proves both sides' coverage.
                self.assertEqual(p["mutants"]["include"], [{"shard": k, "of": 3} for k in (1, 2, 3)])
                self.assertEqual(p["coverage"]["include"], [{"package": "pkg-a"}])
                tool = sha
                Path(tmp, "w.yml").write_text("x\n")
                git("add", ".", cwd=tmp)
                git("commit", "-qm", "tool", cwd=tmp)
                tool = git("rev-parse", "HEAD", cwd=tmp)
                c = request_commit(tmp, tool, req)
                self.assertEqual(git("rev-parse", f"{c}^@", cwd=tmp).split(), [tool])  # head is the tool's ancestor
                self.assertEqual(json.loads(show(tmp, c, REQUEST))["head"], sha)
                self.assertEqual(git("log", "-1", "--format=%B", c, cwd=tmp), "test-proof: t")
                self.assertEqual(show(tmp, c, "w.yml"), "x\n")

        def test_replay_reverts_a_fix_or_applies_a_removal_patch(self):
            with tempfile.TemporaryDirectory() as tmp:
                src, bin_ = Path(tmp, "src"), Path(tmp, "bin")
                src.mkdir(); bin_.mkdir()
                # A stand-in cargo: the tests fail when the guard is gone.
                Path(bin_, "cargo").write_text('#!/bin/sh\n[ "$2" = --no-run ] && exit 0\n'
                                               'grep -q guard x.rs\n')
                Path(bin_, "cargo").chmod(0o755)
                for c in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]):
                    git(*c, cwd=src)
                def commit(text, msg):
                    Path(src, "x.rs").write_text(text)
                    git("add", ".", cwd=src)
                    git("commit", "-qm", msg, cwd=src)
                    return git("rev-parse", "HEAD", cwd=src)
                commit("a\nb\n", "start")
                fix = commit("a\nguard\nb\n", "fix")
                head = commit("a\nguard rewritten\nb2\n", "rewrite")  # the fix no longer reverts
                Path(tmp, "rm.patch").write_text("--- a/x.rs\n+++ b/x.rs\n@@ -1,3 +1,2 @@\n a\n-guard rewritten\n b2\n")
                Path(tmp, "tool", ".test-proof/replay").mkdir(parents=True)
                Path(tmp, "tool", ".test-proof/replay/1.patch").write_text(Path(tmp, "rm.patch").read_text())
                req = make_request("t", head, fix, ["x.rs"], [], 1, [fix[:9]],
                                   [{"name": "rm.patch", "file": ".test-proof/replay/1.patch", "test_args": []}])
                path = os.environ["PATH"]
                os.environ["PATH"] = f"{bin_}:{path}"
                try:
                    run_replay(req, str(src), str(Path(tmp, "out")), tool=Path(tmp, "tool"))
                finally:
                    os.environ["PATH"] = path
                rows = json.loads(Path(tmp, "out", "replay.json").read_text())
                self.assertIn("--replay-patch", rows[0]["result"])
                self.assertEqual((rows[1]["kind"], rows[1]["reverted"], rows[1]["result"]), ("patch", ["x.rs"], "red"))
                self.assertEqual(git("rev-parse", "HEAD", cwd=src), head)
                self.assertEqual(Path(src, "x.rs").read_text(), "a\nguard rewritten\nb2\n")
                md, held = render(req, [], [], rows, [])
                self.assertIn("| `rm.patch` | removal patch | 1 | red |", md)
                self.assertFalse(held)  # the fix that didn't revert is not shown
                # The request commit carries the patch, without the builder's local path.
                req["replay_patches"][0]["source"] = str(Path(tmp, "rm.patch"))
                c = request_commit(str(src), head, req)
                self.assertEqual(show(str(src), c, ".test-proof/replay/1.patch"), Path(tmp, "rm.patch").read_text())
                self.assertNotIn("source", json.loads(show(str(src), c, REQUEST))["replay_patches"][0])

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(T)
    return 0 if unittest.TextTestRunner(verbosity=1).run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
