#!/usr/bin/env python3
"""Rust affected-test selection (ov-1116, on by default in the gates since ov-1278).

The Cargo dependency graph (every kind of edge, every feature, every target) says which workspace
crates a change can reach; select() proposes exactly those crates' tests. A non-Rust file selects
the crates READERS says read it, or nothing if NO_READER lists it (ov-1722). Anything it cannot map
is everything: Cargo.toml and Cargo.lock, a build script, the toolchain file, an unlisted fixture,
a deleted or renamed source, protocol, an unknown path. test_binaries() names the test binaries each
choice runs and skips, for the gate's evidence. CI on main runs the whole suite on every push.
"""
import importlib.util
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parent.parent


def capture(repo, *cmd):
    return subprocess.run(cmd, cwd=repo, text=True, capture_output=True, check=True).stdout


def green_base(repo, head, candidates):
    spec = importlib.util.spec_from_file_location("canary_plan", ROOT / "scripts/canary-plan.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.base_commit(repo, head, candidates)


def graph(metadata):
    """Union all edges: normal, dev, build, optional and every target predicate.

    Do not filter metadata by host. Dependency declarations are used as well
    as resolve nodes (absent under `cargo metadata --no-deps`, which needs no
    registry crates) so inactive platform/feature edges cannot disappear.
    """
    members = set(metadata["workspace_members"])
    packages = {p["id"]: p for p in metadata["packages"] if p["id"] in members}
    by_name = {p["name"]: p["id"] for p in packages.values()}
    reverse = {p: set() for p in packages}
    for node in (metadata.get("resolve") or {}).get("nodes", []):
        if node["id"] in members:
            for dep in node["deps"]:
                if dep["pkg"] in members:
                    reverse[dep["pkg"]].add(node["id"])
    for p in packages.values():
        for dep in p["dependencies"]:
            if dep.get("path") and dep["name"] in by_name:
                reverse[by_name[dep["name"]]].add(p["id"])
    # The daemon spawns the CLI, which Cargo cannot express without a cycle.
    if "farcooler-cli" in by_name and "farcooler-daemon" in by_name:
        reverse[by_name["farcooler-cli"]].add(by_name["farcooler-daemon"])
    return packages, reverse


# Non-Rust files the crates read (ov-1722): a file, or a folder ending in "/", to the folder names
# under crates/ whose build or tests read it. EVERY means everything (the build script of protocol,
# which all crates stand on). An empty string is a reviewed "only crates/web, which is not a workspace
# member". rust-select-test.py scans the sources and goes red when a crate reads something that is
# not listed here, so add the entry with the read.
EVERY = None
READERS = {
    "crates/agent-hooks/tests/fixtures/": "agent-hooks core",
    "crates/client/src/fixtures/": "client",  # glacier_shell.rs reads it (ov-2237).
    "crates/client/src/testdata/": "cli client daemon",
    "crates/core/captures/": "client core daemon",
    "crates/core/fixtures/": "core daemon store",
    "crates/core/src/session_log/projector/fixtures/": "client core daemon",
    "crates/daemon/Cargo.toml": EVERY,
    "crates/daemon/assets/": "daemon",
    "crates/daemon/src/attest/roots/": "daemon",
    "crates/daemon/src/attest/testdata/": "daemon",
    "crates/daemon/src/watch/answer_wake/stand_in.pl": "daemon",
    "crates/daemon/src/workflow_runtime/fixtures/": "daemon",
    "crates/daemon/tests/fixtures/": "daemon",
    "crates/store/fixtures/": "store",
    "crates/store/src/migrate/": "store",
    ".claude/agent/reports/ov-1071/workflow-main.json": "daemon store",
    ".github/workflows/advisories.yml": "daemon",  # ci_watch_tests.rs checks its name (ov-2281).
    "docs/light-review.md": "daemon",
    "proto/": EVERY,  # protocol/build.rs compiles it.
    "reports/ov-1439/parity.md": "client",
    "reports/ov-1446/README.md": "client",
    "scripts/daemon-layers.json": "daemon",
    "scripts/daemon-layers.py": "daemon",
    "scripts/file-size-budget.py": "daemon",
    "scripts/fold-baselines.py": "daemon",
    "scripts/gate_disk.py": "daemon",  # owned_directories/tests.rs runs admit_tmp from it.
    "scripts/heavy": "daemon",  # yielding/tests.rs runs it, and so what it imports.
    "scripts/heavy_lock.py": "daemon",
    "scripts/machine_budget.py": "daemon",
    "scripts/machine_limits.py": "daemon",
    "scripts/tmp-sweep.py": "daemon",  # tmp_sweep.rs embeds it (ov-1913).
    "scripts/install-linux-runner.sh": "cli",
    "scripts/install-mac-runner.sh": "cli",
    "scripts/version.sh": EVERY,  # protocol/build.rs runs it.
    "services/native/test/fixtures/android-signin.json": "daemon",  # session_keys_tests.rs (ov-1965).
    "services/native/test/fixtures/ios-signin.json": "daemon",  # session_keys_tests.rs (ov-2053).
    "services/relay/test/fixtures/account-change.json": "",
    "services/relay/test/fixtures/passkey-proof.json": "",
    "services/relay/test/fixtures/ceremony-reply.json": "ceremony",
    "services/relay/test/fixtures/device-proof.json": "client",
    "services/relay/test/fixtures/runner-proof.json": "daemon",
    "services/web/src/apple-apps.json": "protocol",  # apple_apps.rs compiles it (ov-2167).
    "services/web/src/apple-association.ts": "protocol",  # apple_apps.rs checks its team against it.
    "services/web/src/client/index.html": "cli",  # join.rs checks its line against the page's warning (ov-2040).
    "services/web/test/fixtures/core-needs.json": "client",  # glacier_shell.rs writes and reads it (ov-1933).
    "test/fixtures/ci/": "daemon",
    "test/fixtures/contracts/notify/": "daemon",
    "test/fixtures/contracts/runner/": "daemon",
    "test/fixtures/crash-report/": "client daemon",
    "test/fixtures/fleet-composition.json": "core",
    "test/fixtures/landing/": "daemon workflow",
    "test/fixtures/landing-gate/": "daemon",
    "test/fixtures/needs-you-aggregate.json": "client",
    "test/fixtures/needs-you.json": "client",
    "test/fixtures/notice-seal.json": "daemon",  # notice_seal_tests.rs writes and reads it (ov-1926).
    "test/fixtures/plan-landing-queue.json": "cli",
    "test/fixtures/plan-stages.json": "client",
    "test/fixtures/plan-theme-show.json": "cli",
    "test/fixtures/plan.json": "client",
    "test/fixtures/pr-actions/": "client",
    "test/fixtures/pr-body/": "cli",
    "test/fixtures/pr-review/": "daemon",
    "test/fixtures/pr-stage/": "daemon",
    "test/fixtures/removal-statement.json": "client",  # step_up.rs holds its statement to it (ov-2206).
    "test/fixtures/task-key-links.json": "client",
    "test/fixtures/task-usage-shown.json": "client",
    "test/fixtures/task-usage.json": "cli client core",
    "test/fixtures/web-pane-terminal.json": "cli",
    "test/stand_in_agent.sh": "client",  # against_a_real_daemon.rs gives it to the runner it starts.
}

# Reviewed: no crate reads these and the Rust test run does not execute them (ov-1722). Wire, web
# and the other jobs check them. Unlisted is everything, so a new script runs the suite until it is
# listed. Left out on purpose, because the test step runs them: test-leak-check.py, tmux-leak-check.py,
# gate-flaky.py, quarantine.py, rust-archive.sh, rust-shards.py, ci-install-tmux.sh and the like, and
# what those import (process_guard.py, gate_disk.py).
NO_READER = (
    # Workflows other than ci.yml (judged by job below), and the other services. A fixtures
    # folder under services/ is not covered: list its files in READERS.
    ".github/workflows/", ".github/actionlint.yaml",
    "services/common/", "services/native/", "services/relay/", "services/site/", "services/web/",
    "scripts/fixtures/", "scripts/site-proof-fixtures/", "scripts/actionlint/",
    # Deleted trees, still named by diffs against an older green commit.
    "apps/", "scripts/macos-entitlements-test.sh", "scripts/mac-runner-first-move-rehearsal.py",
) + tuple("scripts/" + name for name in """
    actionlint.sh canary-baseline-test.sh canary-baseline.sh canary-gate.py canary-plan.py
    canary-shipped.py ci-concurrency-test.py ci-flake-tally-test.sh ci-flake-tally.py
    ci-flake-tally.sh ci-macos-capacity.py ci-runner-retry-test.py ci-runner-retry.py
    ci-test-bundle.py ci-web-bundle-and-browsers-test.sh ci-web-bundle-and-browsers.sh ci-yield-to-main.py
    claude-prices.py copy-lint.py daemon-layer-check daemon-layers-counts.txt dependency-seed.py
    device-keys-readiness.py doc-comment-check.py
    file-size-budget.txt gate-evidence-mutation-test.py gate-evidence-test.py
    gate-test-fixture-test.py gate-test-fixture.py gate_evidence.py gate_sccache.py
    gate_self_tests.py
    gh-download-test.sh landing-gate landing-gate-test.py
    landing-policy-test.py landing-tree-test.py landing-timing.py landing_policy.py lane-gate-lifetime-test.py
    lane-gate.py lint-gate.sh linux-runner-package-test.py linux-runner-push-test.sh linux-runner-systemd-test.sh
    mac-runner-handoff-test.py mac-runner-package-test.py
    cargo-budget-test.py cargo_budget.py
    machine-budget-test.py mac-runner-panes.sh mac-runner-public-keys.txt macos-rust-soak-test.py macos-rust-soak.py
    macos-rust-tests.json macos-rust-tests.py merge-runner-manifest.sh migration-lint.py
    openai-prices.py package-linux-runner.sh package-mac-runner.sh plan-layer-lint.py
    process_guard_test.py proto-lint.py rust-select-gates.json
    rust-select-landings.json rust-select-test.py rust-select.py shared-core-baseline.json
    shared-core-lint.py sign-runner-manifest.mjs site-proof.py version-test.sh
    web-client-tree-check.py web-gate-inputs.py web-link-soak-test.py web-link-soak.py
""".split())


def listed(path, entries):
    """The entries naming this path: itself, or a folder ("x/") it sits under."""
    return [e for e in entries if path == e or (e.endswith("/") and path.startswith(e))]


def no_reader(path):
    if path == CI_WORKFLOW or (path.startswith("services/") and "/fixtures/" in path):
        return False
    return bool(listed(path, NO_READER))


# Jobs of ci.yml that never run the Rust suite: an edit confined to them selects nothing (ov-1293).
# Anything else in the file (a Rust job, a shared job, the triggers, env, an unknown job) is everything.
NON_RUST_JOBS = {"wire", "relay", "site", "web", "web-tests", "web-stories", "web-bundles",
                 "web-stable",
                 "web-browser-checks", "web-walks", "web-workday"}
CI_WORKFLOW = ".github/workflows/ci.yml"


def workflow_jobs(text):
    """Map each line index of a workflow to the job it sits in ("" outside `jobs:`)."""
    owner, inside, out = "", False, []
    for line in text.split("\n"):
        if re.match(r"\S", line):
            inside = line.startswith("jobs:")
            owner = ""
        elif inside and (m := re.match(r"  ([A-Za-z0-9_-]+):\s*$", line)):
            owner = m[1]
        out.append(owner)
    return out


def workflow_touched(old, new):
    """The set of jobs a workflow edit changed; "" stands for the top level (triggers, env, concurrency)."""
    import difflib
    old_lines, new_lines = old.split("\n"), new.split("\n")
    old_jobs, new_jobs = workflow_jobs(old), workflow_jobs(new)
    touched = set()
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, old_lines, new_lines, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        for jobs, lo, hi in ((old_jobs, i1, i2), (new_jobs, j1, j2)):
            # An empty range (a pure insertion or deletion) is judged by the line it sits beside.
            touched.update(jobs[lo:hi] or jobs[min(lo, len(jobs) - 1):][:1])
    return touched


def is_docs(path):
    """Words for people, never compiled: reports, docs, and Markdown anywhere (unless a crate includes it)."""
    return path.startswith(("reports/", "docs/", ".claude/agent/reports/")) or path.endswith(".md")


def includes(repo, roots):
    """Resolved included path -> the crates whose sources include it (include!, include_str!, include_bytes!, #[path])."""
    found = {}
    for consumer, root in roots.items():
        for source in (repo / root).rglob("*.rs"):
            for match in re.finditer(r'(?:include(?:_str|_bytes)?!\s*\(\s*|#\[path\s*=\s*)"([^"]+)"', source.read_text()):
                found.setdefault((source.parent / match[1]).resolve(), set()).add(consumer)
    return found


def select(repo, metadata, changes, workflow_texts=None):
    """Choose the packages to test; returns (names, reasons, full).

    Every change is judged and every reason it goes full is listed, not the first. A docs path, or one
    in NO_READER, selects nothing unless a crate includes it; one in READERS selects its readers.
    workflow_texts(path) -> (old, new) lets an edit to ci.yml be
    judged by the jobs it touches; without it, ci.yml is everything.
    """
    packages, reverse = graph(metadata)
    all_names = sorted(p["name"] for p in packages.values())
    roots = {p: Path(v["manifest_path"]).parent.relative_to(repo).as_posix() + "/"
             for p, v in packages.items()}
    changes = list(dict.fromkeys(changes))
    if not changes:
        return all_names, ["full: empty change range"], True
    seeds, ignored, full_reasons = set(), [], []
    consumers = None
    for status, path in changes:
        if path == CI_WORKFLOW and status == "M" and workflow_texts:
            touched = workflow_touched(*workflow_texts(path))
            rusty = sorted(touched - NON_RUST_JOBS)
            if rusty:
                full_reasons.append(f"full: {status} {path} (changes {', '.join(j or 'the workflow header' for j in rusty)})")
            else:
                ignored.append(f"{path} (only {', '.join(sorted(touched)) or 'whitespace'})")
            continue
        owner = next((p for p, root in roots.items() if path.startswith(root)), None)
        crate_source = (owner is not None and re.fullmatch(re.escape(roots[owner]) + r"(?:src|tests|examples)/.+\.rs", path)
                        and packages[owner]["name"] != "farcooler-protocol"
                        and not any("custom-build" in target["kind"]
                                    and Path(target["src_path"]).resolve() == (repo / path).resolve()
                                    for target in packages[owner].get("targets", [])))
        entries = listed(path, READERS)
        quiet = not entries and no_reader(path)
        docs = is_docs(path) and not (owner and path.endswith(".rs"))
        if docs or ((entries or quiet) and not crate_source):
            if consumers is None:
                consumers = includes(repo, roots)
            readers = set(consumers.get((repo / path).resolve(), set()))
            # A listed reader this workspace does not have is not a map: everything.
            names = {Path(root).name: p for p, root in roots.items()}
            wanted = [READERS[e] for e in entries]
            mapped = EVERY not in wanted and all(n in names for w in wanted for n in w.split())
            if not mapped or (status not in ("A", "M", "D") and not (docs and not entries)):
                full_reasons.append(f"full: {status} {path}")
                continue
            readers.update(names[n] for w in wanted for n in w.split())
            if readers:
                seeds.update(readers)
            else:
                ignored.append(path)
            continue
        # Manifest, build script, generated wire, unlisted file, unknown, and a
        # deleted or renamed source are everything.
        if status not in ("A", "M") or not crate_source:
            full_reasons.append(f"full: {status} {path}")
            continue
        seeds.add(owner)
        # Literal include!/include_str!/include_bytes! and #[path] inputs can
        # cross crate boundaries, even for an ordinary .rs file.
        if consumers is None:
            consumers = includes(repo, roots)
        seeds.update(consumers.get((repo / path).resolve(), set()))
    if full_reasons:
        return all_names, full_reasons, True
    notes = [f"docs and non-Rust files select no tests: {', '.join(ignored)}"] if ignored else []
    if not seeds:
        return [], notes or ["no Rust input changed"], False
    reached = set(seeds)
    pending = list(seeds)
    while pending:
        for consumer in reverse[pending.pop()] - reached:
            reached.add(consumer)
            pending.append(consumer)
    notes.append("reverse closure includes dev/build/optional/all target edges and CLI -> daemon")
    return sorted(packages[p]["name"] for p in reached), notes, reached == set(packages)


def changed_area(repo, metadata, changes):
    """The crates a change's own files sit in or feed, with no reverse closure: (names, unplaced paths) (ov-1856).

    The landing check runs these crates' tests and leaves the rest to CI after landing. A file under a
    crate's folder (any file: source, manifest, build script, fixture) selects that crate; a file another
    crate includes, or that READERS names a reader for, selects those readers too. A path in no crate
    (Cargo.lock, the toolchain, a script, a deleted crate) selects nothing here: CI's full suite covers it.
    """
    packages, _reverse = graph(metadata)
    roots = {p: Path(v["manifest_path"]).parent.relative_to(repo).as_posix() + "/"
             for p, v in packages.items()}
    by_folder = {Path(root).name: p for p, root in roots.items()}
    consumers = includes(repo, roots)
    seeds, unplaced = set(), []
    for _status, path in dict.fromkeys(changes):
        found = set(consumers.get((repo / path).resolve(), set()))
        owners = [p for p, root in roots.items() if path.startswith(root)]
        if owners:
            found.add(max(owners, key=lambda p: len(roots[p])))
        for entry in listed(path, READERS):
            if READERS[entry] is not EVERY:
                found.update(by_folder[n] for n in READERS[entry].split() if n in by_folder)
        if found:
            seeds.update(found)
        else:
            unplaced.append(path)
    return sorted(packages[p]["name"] for p in seeds), unplaced


def test_binaries(metadata, selected):
    """Split the workspace's test binaries into (run, skipped) by selected package name.

    Ids follow nextest's: `pkg` for a library's unit tests, `pkg::bin/name`, `pkg::name` for an
    integration test. Read from metadata, so naming them builds nothing.
    """
    members = set(metadata["workspace_members"])
    run, skipped = [], []
    for package in metadata["packages"]:
        if package["id"] not in members:
            continue
        for target in package["targets"]:
            kinds = set(target["kind"])
            if not target.get("test", False) or "custom-build" in kinds:
                continue
            if kinds & {"lib", "rlib", "cdylib", "dylib", "staticlib", "proc-macro"}:
                binary = package["name"]
            elif "bin" in kinds:
                binary = f"{package['name']}::bin/{target['name']}"
            elif "test" in kinds:
                binary = f"{package['name']}::{target['name']}"
            else:
                continue
            (run if package["name"] in selected else skipped).append(binary)
    return sorted(run), sorted(skipped)
