"""Local landing policy (ov-1185); CI and plain lane-gate retain full proof.

Families have private GitHub environment files. Cargo arbitrates its shared target directory with its own
lock; do not give each worker a cold target. The exceptions are the Rust lints
and feature tests, which run beside the archive in targets of their own
(beside_target). The web job runs as CI's families (run_web).
Admission still uses scripts/heavy.
"""
from concurrent.futures import ThreadPoolExecutor
import contextlib
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tempfile
import threading
import time

import machine_limits


# Reviewed gate job users (ov-1326). None explicitly means full/uncertain.
# Reasons describe execution/import edges, not the source language being linted.
# Meta-tests that copy a tree do not make every copied file an executed input.
# Missing paths stay full at runtime and fail the coverage test until reviewed.
SCRIPT_USERS = {
    '.github/workflows/android-play.yml': {'wire'},  # Wire lints workflow syntax; started by hand in Actions (ov-2266), never a landing.
    '.github/workflows/canary-baseline.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/canary-mac.yml': None,  # Full: the Mac half of canary.yml (ov-2084); retain its fallback.
    '.github/workflows/canary.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/ci-runner-retry-recover.yml': {'wire'},  # Workflow lint and retry replay cover the recovery controller.
    '.github/workflows/ci-runner-retry.yml': {'wire'},  # Workflow lint and retry replay cover the primary controller.
    '.github/workflows/advisories.yml': {'wire'},  # Scheduled only; wire's capacity, lock and secrets lints read it, no gate job runs it (ov-2281).
    '.github/workflows/ci.yml': None,  # Full: steps_for derives every gate command from this workflow.
    '.github/workflows/claude-prices.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/doc-comments.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/linux-binaries.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/mac-app.yml': {'wire'},  # Wire lints workflow syntax; the owner starts it by hand in Actions (ov-2264), never a landing; native_tests_read adds the test of its jobs.
    '.github/workflows/macos.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/macos-rust-soak-round.yml': {'wire'},  # Wire checks workflow syntax and macOS capacity; live shards run only in Actions.
    '.github/workflows/macos-rust-soak.yml': {'wire'},  # Wire checks workflow syntax and controller capacity.
    '.github/workflows/nightly.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/native-supersede.yml': {'wire'},  # Workflow lint, capacity and the retry tests cover it; it calls only the Actions API (ov-2059).
    '.github/workflows/native-update.yml': {'wire'},  # Wire lints workflow syntax; the owner starts it by hand in Actions (ov-2159), never a landing; workflow_checks adds the test of its jobs (ov-2166).
    '.github/workflows/native.yml': {'wire'},  # Wire lints workflow syntax; the native app's jobs (ov-1945) run only in Actions, never in a landing; workflow_checks adds the test that reads its checks (ov-2166).
    '.github/workflows/openai-prices.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/perf.yml': {'wire'},  # Wire lints workflow syntax; the measurements run only in Actions on main and judge against stored baselines, never in a landing.
    '.github/workflows/promote.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/relay.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/release.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/site-analytics.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/site.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    '.github/workflows/test-proof.yml': {'wire'},  # Wire lints workflow syntax; the proof runs only in Actions on proof/** pushes and dispatches, never in a landing.
    '.github/workflows/testflight.yml': {'wire'},  # Wire lints workflow syntax; the owner starts it by hand in Actions (ov-2067), never a landing; workflow_checks adds the test of its jobs (ov-2166).
    '.github/workflows/updates.yml': {'wire'},  # Wire lints workflow syntax; the owner starts it by hand in Actions (ov-2106), never a landing.
    '.github/workflows/web.yml': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/actionlint.sh': {'wire'},  # workflow_checks adds actionlint to wire for workflow edits; actionlint.sh builds with queue.patch.
    'scripts/actionlint/queue.patch': {'wire'},  # workflow_checks adds actionlint to wire for workflow edits; actionlint.sh builds with queue.patch.
    'scripts/apple-cc-stub.sh': {'rust'},  # apple-check.sh, a step of CI's Rust job, is its only caller.
    'scripts/apple-check.sh': {'rust'},  # CI's Rust job runs it, and so the gate's rust-lints thread.
    'scripts/build-linux.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/build-mac-runner.sh': None,  # Full: release build wrapper run by canary.yml; no gate job executes it, so retain conservative fallback.
    'scripts/canary-baseline-test.sh': {'wire'},  # ci.yml wire invokes this shell test; subprocesses exercise temporary repositories or fake tools.
    'scripts/canary-baseline.sh': {'wire'},  # wire canary-baseline-test.sh invokes it, loading proto-lint; live stamping is release automation.
    'scripts/canary-gate.py': {'wire'},  # ci.yml wire runs its self-test; the live gate is release automation reading CI status, not a platform build.
    'scripts/canary-plan.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/canary-shipped.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/ci-advisories.py': {'wire'},  # ci.yml wire runs its self-test and its lists; the audit itself is CI-only (ov-2157). Leaf checker.
    'scripts/ci-await-artifacts.sh': {'wire'},  # ci.yml wire runs its self-test; the walk jobs wait with it, a step lane-gate.py skips.
    'scripts/ci-beside.sh': {'wire'},  # ci.yml wire runs its self-test; CI's jobs start steps with it, which lane-gate.py reads back as the steps' own commands.
    'scripts/ci-changes.py': None,  # Full: family classifier is imported by gate planning and canary-plan.
    'scripts/ci-job-table.py': {'wire'},  # ci.yml wire runs its self-test; the table itself is a report over `gh`, never part of a build.
    'scripts/ci-concurrency-test.py': {'wire'},  # ci.yml wire invokes this regression suite; its gate/build subprocesses use scratch fixtures.
    'scripts/ci-lock-check.py': {'wire'},  # ci.yml wire runs its self-test and the check on the real workflows (ov-1949). Leaf checker.
    'scripts/ci-secrets-lint.py': {'wire'},  # ci.yml wire runs its self-test, which lints the real workflows; lint-gate runs it before review. Leaf checker.
    'scripts/ci-test-bundle.py': {'wire'},  # ci.yml wire runs its self-test; only CI's Linux jobs pack and fetch with it, never the local gate.
    'scripts/ci-web-bundle-and-browsers-test.sh': {'wire'},  # ci.yml wire invokes this shell test; its downloads and builds use stand-in tools.
    'scripts/ci-web-bundle-and-browsers.sh': {'wire', 'web'},  # ci.yml web-bundles (the gate's web job) runs it; the wire shell test drives it with stand-in tools.
    'scripts/ci-flake-tally-test.sh': {'wire'},  # ci.yml wire invokes this shell test; subprocesses exercise temporary repositories or fake tools.
    'scripts/ci-flake-tally.py': {'wire'},  # wire ci-flake-tally-test.sh calls shell wrapper then Python parser on saved log fixtures.
    'scripts/ci-flake-tally.sh': {'wire'},  # wire ci-flake-tally-test.sh calls shell wrapper then Python parser on saved log fixtures.
    'scripts/ci-install-tmux.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/ci-job-time-check.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/ci-macos-capacity.py': {'wire'},  # wire ci-concurrency-test imports capacity and runs both self-tests; live scheduling is CI-only.
    'scripts/ci-runner-retry-test.py': {'wire'},  # ci.yml wire invokes this regression suite; its gate/build subprocesses use scratch fixtures.
    'scripts/ci-runner-retry.py': {'wire'},  # ci.yml wire runs retry-test, which imports the helper; API-only workflow (ov-1324).
    'scripts/ci-yield-to-main.py': {'wire'},  # wire ci-concurrency-test imports capacity and runs both self-tests; live scheduling is CI-only.
    'scripts/claude-prices.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/claude-rewake-check.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/com.farcooler.site-proof.plist': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/copy-lint.py': {'wire'},  # ci.yml wire runs self-test and scan; leaf checker, no platform imports or subprocess callers.
    'scripts/daemon-layer-check': {'wire'},  # Alias for daemon-layers.py, the wire dependency check.
    'scripts/daemon-layers-counts.txt': {'wire'},  # wire daemon-layers reads dependency counts and checks them against main.
    'scripts/daemon-layers.json': {'wire'},  # wire daemon-layers reads layer membership and allowed dependencies.
    'scripts/daemon-layers.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/dependency-seed.py': {'wire'},  # ci.yml wire runs its self-test on fixture names; the seed build runs only from the engine's dependency_seed command.
    'scripts/device-keys-readiness.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/doc-comment-check.py': {'doc-comments', 'wire'},  # doc-comments executes checker; wire landing-gate-test exercises it against scratch commits.
    'scripts/file-size-budget.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/file-size-budget.txt': {'wire'},  # wire file-size-budget reads grandfathered size ceilings.
    'scripts/fixtures/ci-flake-tally/annotation-not-acquired.txt': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/ci-flake-tally/dns-crates-io.log': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/ci-flake-tally/leaked-farcoolerd.log': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/ci-flake-tally/manifest.tsv': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/ci-flake-tally/nextest-answer-wake.log': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/ci-flake-tally/nextest-route-tests.log': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/ci-flake-tally/swift-testing-flick.log': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/ci-flake-tally/swift-testing-row-budget.log': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/ci-flake-tally/synthetic-xctest.log': {'wire'},  # wire ci-flake-tally-test.sh passes saved fixtures through the tally parser.
    'scripts/fixtures/landing-timing/mtimes.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:12129828fe20f3749bab5dcf9fd21112d003b42aa0303768aea5e3ad7e1b1805.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:123d809b122ec0e5a2196e3beb38ac53153c060927df13196698aa3651151f73.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:2aec8132ec7c1b45dcb7024b985643a693030dd24522f0408e6fc711b1ecfcbe.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:2aec8132ec7c1b45dcb7024b985643a693030dd24522f0408e6fc711b1ecfcbe.output': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:2fdadf1c8c8c0409d14004157703c9f43f17aba660e1f9906663033f0daa93cc.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:388d8d36baaf256c0ad937653e9b7c7641cd622bf56431256da0e059bcc47aab.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:4c9483465574fd121a9cfdff79a1c5bdd6a42de7eafc8dc1d736a25ceb53b269.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:5007e45d13e14b650eec491ae84cbf1e0e29dbd543ef9b0246a380b118720c7e.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:50d0a0216383dc873f24690edcd520b479cae45f1439e90e0f43f384194ce4ff.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:5cccb8c77ef7ec018c17fedf81260b992c7c28632d0116eabeae0cd1e36ea6bb.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:61229bdbd4ca8d230d51fd3d140c3c81878b0891e3f143e484ebf2af0679978a.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:65d1a61d5b1cd58cff02c91524f7470de70aa6f041fed88a39aee73d603f8b98.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:6cbb04f073c51b274d21f701c927c0085a97d26d6bd4353f7add6a11ee5cd4b8.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:6d57e92b38c297a19980cc3cab666e107b0b7ae5d5a65e3915a13fea0b3acfc4.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:7138f663d249494925d8bf782d67eb3eb685996a5a2bfca91693c402d7591c1c.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:71b0e3c2bf149055e31f85735aa79f40a0bca133d1a7b738e6eae246545bad49.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:7806241308cf89860fec478ed36816bf9de457f47be1099d09a2e455442b7253.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:830fa9c63bdcc0d437c9664e2e4a72720917059fb984b17f20f5238203f475ad.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:a19ea1be532292f6f53a19633eb215e249ab0590d918e0bddd54a91ad43212a5.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:b48e62734df2549b4a5d3e3f2230d3334e515cc16cbe529880f5899670841960.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:c3f9304db0c32a4244f48d51772c486cbcaa68258272d5c6f2fc2fe502e7899a.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:da5ef33f0ea6f20f2983bfae97122951721e1ef23c029cad2e6d415543fc18e0.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fixtures/landing-timing/wf1:e285fca49b073c72050695692118c53bd67d5d5238ed67bbea17e61bcb7085ba.json': {'wire'},  # wire landing-timing --self-test reads this receipt/mtime/output fixture.
    'scripts/fold-baselines.py': None,  # Full: bundled into the daemon's landing fold and exercised by its Rust tests.
    'scripts/gate-evidence-mutation-test.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/gate-evidence-test.py': {'wire'},  # ci.yml wire invokes this regression suite; its gate/build subprocesses use scratch fixtures.
    'scripts/gate-flaky.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/gate-vitest-record.mjs': {'relay', 'web'},  # imported by services/relay and services/web scripts/run-tests.mjs (ov-1807).
    'scripts/gate_self_tests.py': None,  # Full: lane-gate and landing_policy import it to schedule every self-test.
    'scripts/gate_verdict.py': None,  # Full: gate-flaky.py's verdict engine, under every Rust and vitest gate run (ov-1807).
    'scripts/fixtures/gate-verdicts/relay-flaky.json': {'wire'},  # gate-flaky --self-test (run by lane-gate's, in wire) reads this recorded failure (ov-1807).
    'scripts/fixtures/gate-verdicts/relay-real.json': {'wire'},  # gate-flaky --self-test (run by lane-gate's, in wire) reads this recorded failure (ov-1807).
    'scripts/fixtures/gate-verdicts/relay-unhandled.json': {'wire'},  # gate-flaky --self-test (run by lane-gate's, in wire) reads this recorded failure (ov-1807).
    'scripts/fixtures/gate-verdicts/rust-flaky.xml': {'wire'},  # gate-flaky --self-test (run by lane-gate's, in wire) reads this recorded failure (ov-1807).
    'scripts/fixtures/gate-verdicts/rust-real.xml': {'wire'},  # gate-flaky --self-test (run by lane-gate's, in wire) reads this recorded failure (ov-1807).
    'scripts/fixtures/gate-verdicts/rust-six.xml': {'wire'},  # gate-flaky --self-test (run by lane-gate's, in wire) reads this recorded failure (ov-1807).
    'scripts/gate-summary-check.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/gate-test-fixture-test.py': None,  # Full: end-to-end self-test regression, run by ci.yml wire.
    'scripts/gate-test-fixture.py': None,  # Full: gate self-test repository construction; retain orchestration coverage.
    'scripts/gate_disk.py': None,  # Full: imported by lane-gate.py and landing-gate at admission.
    'scripts/gate_sccache.py': None,  # Full: optional compiler wrapper applied to every gate family.
    'scripts/gate_evidence.py': None,  # Full: canonical evidence planner and execution attest every family.
    'scripts/check-wasm-dts.py': {'wire'},  # gen-wire-types.sh runs it, so ci.yml wire's wire-types step does (ov-1997). Leaf checker; reads crates/web and wasm.d.ts.
    'scripts/gen-wire-types.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/gh-api-retry.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/gh-download-test.sh': {'wire'},  # ci.yml wire invokes this shell test against a fake gh on PATH.
    'scripts/gh-download.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/git-hooks/commit-msg': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/heavy': None,  # Full: landing-gate and platform wrappers enter shared machine admission.
    'scripts/heavy_lock.py': None,  # Full: admission and process locks shared by every gate job.
    'scripts/install-git-hooks.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/install-linux-runner.sh': None,  # Full: shipped installer and updater trust root, include_str!'d by standalone_linux.rs so a Rust build input; retain conservative fallback.
    'scripts/install-mac-runner.sh': None,  # Full: shipped installer and updater trust root; retain conservative fallback.
    'scripts/landing_area.py': None,  # Full: the landing gate's test selection and dependency store.
    'scripts/landing_tree.py': None,  # Full: the landing gate's kept build folder (ov-1892).
    'scripts/landing_reach.py': None,  # Full: it decides which steps of every family a landing check runs (ov-1878).
    'scripts/landing-gate': None,  # Full: entry wrapper chooses and admits the entire gate.
    'scripts/lane-gate-lifetime-test.py': {'wire'},  # wire checks the self-test process lifetime.
    'scripts/landing-gate-test.py': {'wire'},  # ci.yml wire invokes this regression suite; its gate/build subprocesses use scratch fixtures.
    'scripts/landing-policy-test.py': {'wire'},  # wire lane-gate --self-test runs this regression suite in its scratch repository.
    'scripts/landing-timing.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/landing_policy.py': None,  # Full: selection, command rewrites and worker scheduling affect every family.
    'scripts/lane-gate.py': None,  # Full: orchestrates and selects every gate job, including preflight and evidence.
    'scripts/lint-gate.sh': {'wire'},  # Workflow lint check runs this wrapper; its lint scripts are wire users.
    'scripts/local-web.sh': None,  # Full: one-command local core install (ov-1471); no gate job executes it, so retain conservative fallback.
    'scripts/linux-runner-package-test.py': None,  # Full: Linux runner feed verifier run by ci.yml and canary.yml; retain conservative fallback.
    'scripts/linux-runner-push-test.sh': None,  # Full: run only by linux-runner-systemd-test.sh in ci.yml's rust job, in a step no gate job runs; retain conservative fallback.
    'scripts/linux-runner-systemd-test.sh': None,  # Full: run only by ci.yml's rust job (real systemd, sudo), in a step no gate job runs; retain conservative fallback.
    'scripts/mac-runner-handoff-test.py': None,  # Full: manual real-launchd fixture; no gate job executes it, so retain conservative fallback.
    'scripts/mac-runner-panes.sh': {'wire'},  # Manual only, no CI caller; read-only tmux pane listing for the ov-1606 move record. Wire lints scripts.
    'scripts/mac-runner-package-test.py': None,  # Full: signed-package verifier run by ci.yml and canary.yml; retain conservative fallback.
    'scripts/mac-runner-public-keys.txt': None,  # Full: runner manifest trust anchor; retain conservative fallback.
    'scripts/macos-rust-soak-test.py': {'wire'},  # ci.yml wire invokes the controller regression tests.
    'scripts/macos-rust-soak.py': {'wire'},  # The wire regression tests import the controller; live polling runs only in Actions.
    'scripts/macos-rust-tests.json': {'rust'},  # Only macos-rust-tests.py reads it, to pick the Mac jobs' tests (ov-1892).
    'scripts/macos-rust-tests.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/landing-tree-test.py': {'wire'},  # wire lane-gate --self-test runs it (ov-1892).
    'scripts/machine-budget-test.py': {'wire'},  # wire lane-gate --self-test runs this regression suite.
    'scripts/cargo-budget-test.py': {'wire'},  # wire lane-gate --self-test runs it (ov-1925).
    'scripts/cargo_budget.py': {'wire'},  # An agent's cargo in the budget (ov-1925); only its wire test runs it.
    'scripts/machine_budget.py': None,  # Full: lane-gate and heavy run their steps in its slots (ov-1887).
    'scripts/machine_limits.py': None,  # Full: lane-gate and heavy_lock read build jobs and the load limit from it.
    'scripts/migration-lint.py': {'wire'},  # ci.yml wire runs self-test and scan; leaf checker, no platform imports or subprocess callers.
    'scripts/merge-runner-manifest.sh': None,  # Full: runner manifest merge and verify run by canary.yml and both package tests; retain conservative fallback.
    'scripts/nightly-udp-evidence.sh': None,  # Full: run by nightly.yml on macOS, never in a landing (ov-2199); retain conservative fallback.
    'scripts/nightly-report.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/npm-retry.sh': {'wire'},  # ci.yml wire runs its self-test; its only callers are native.yml and testflight.yml, never in a landing (ov-2131).
    'scripts/notarytool-retry.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/openai-prices.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/ov-1324-report.md': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/ov-1326-report.md': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/ov-1328-report.md': None,  # Full: ticket evidence; retain conservative fallback.
    'scripts/package-linux-runner.sh': None,  # Full: Linux runner feed signing and packaging run by canary.yml; retain conservative fallback.
    'scripts/package-mac-runner.sh': None,  # Full: release signing and packaging run by canary.yml; retain conservative fallback.
    'scripts/plan-layer-lint.py': {'wire'},  # ci.yml wire runs self-test and scan; leaf checker, no platform imports or subprocess callers.
    'scripts/process_guard.py': None,  # Full: lane-gate imports process control for every step.
    'scripts/process_guard_test.py': {'wire'},  # wire lane-gate --self-test runs this regression suite in its scratch repository.
    'scripts/net-lines.py': {'wire'},  # ci.yml wire runs its self-test; the report itself reads git history, never a build.
    'scripts/proto-lint.py': {'wire'},  # wire runs lint; canary-shipped and canary-baseline-test also load it within wire.
    'scripts/quarantine-test.py': {'rust'},  # ci.yml rust runs regression suite; it imports quarantine and tests a scratch Cargo workspace.
    'scripts/quarantine.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/release.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/rtc-cloudflare.sh': {'rust'},  # Manual only, no CI caller; signs and runs farcooler-rtc's ignored cloudflare_turn tests, which rust compiles.
    'scripts/rtc-direct.sh': {'rust'},  # Manual only, no CI caller; builds and runs farcooler-rtc's ignored direct_paths test, which rust compiles.
    'scripts/rtc-paths.sh': {'rust'},  # Manual only, no CI caller; builds farcooler-turnsrv and runs farcooler-rtc's ignored relayed_paths tests, which rust compiles.
    'scripts/rtc-runner-firewall.sh': {'rust'},  # Manual only, no CI caller; signs and runs farcooler-rtc's ignored a_signed_runner_binary test against a given farcoolerd, which rust compiles.
    'scripts/rust-archive.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/rust-select-gates.json': {'wire'},  # wire rust-select-test replays these historical gates (ov-1722).
    'scripts/rust-select-landings.json': {'wire'},  # wire rust-select-test reads this historical selection fixture.
    'scripts/rust-select-test.py': {'wire'},  # ci.yml wire invokes this regression suite; its gate/build subprocesses use scratch fixtures.
    'scripts/rust-select.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/rust-shards.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/seed_target.py': None,  # Full: the landing gate seeds the browser walks' target with it (ov-1744).
    'scripts/shared-core-baseline.json': {'wire'},  # wire shared-core-lint reads its baseline and checks it against main.
    'scripts/shared-core-lint.py': {'wire'},  # ci.yml wire runs self-test and scan; leaf checker, no platform imports or subprocess callers.
    'scripts/sign-runner-manifest.mjs': None,  # Full: Linux runner manifest signer; retain conservative fallback.
    'scripts/sign-mac-runner-manifest.swift': None,  # Full: release manifest signer; retain conservative fallback.
    'scripts/site-proof-fixtures/commits.txt': {'wire'},  # wire site-proof --self-test reads this proof-page fixture.
    'scripts/site-proof-fixtures/expected.html': {'wire'},  # wire site-proof --self-test reads this proof-page fixture.
    'scripts/site-proof-fixtures/milestones.json': {'wire'},  # wire site-proof --self-test reads this proof-page fixture.
    'scripts/site-proof-fixtures/page.html': {'wire'},  # wire site-proof --self-test reads this proof-page fixture.
    'scripts/site-proof-fixtures/plan.json': {'wire'},  # wire site-proof --self-test reads this proof-page fixture.
    'scripts/site-proof-fixtures/tasks.json': {'wire'},  # wire site-proof --self-test reads this proof-page fixture.
    'scripts/site-proof-milestones.json': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/site-proof-refresh.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/site-proof-tokens.json': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/site-proof.py': {'wire'},  # ci.yml wire runs self-test/check; script calls are checks or release automation, not platform builds.
    'scripts/test-proof-setup.sh': {'wire'},  # Only test-proof.yml runs it, on GitHub; wire lints that workflow.
    'scripts/test-guard.py': None,  # Full: nextest runs every test through it.
    'scripts/test-proof.py': {'wire'},  # ci.yml wire runs its self-test; the proof itself runs only in test-proof.yml, never in a landing.
    'scripts/test-leak-check.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/tmp-sweep.py': None,  # Full: farcoolerd embeds it, and test-leak-check's self-test runs it.
    'scripts/tmux-leak-check.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/tmux-stale-sockets.py': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/ubuntu-defaults-test.sh': {'rust'},  # ci.yml rust-tests runs it; leaf wrapper around nextest.
    'scripts/version-test.sh': {'wire'},  # ci.yml wire invokes this shell test; subprocesses exercise temporary repositories or fake tools.
    'scripts/version.sh': None,  # Full: transitive gate users not established; retain conservative fallback.
    'scripts/web-client-tree-check.py': {'web'},  # ci.yml web runs self-test and dependency check; no other gate caller.
    'scripts/web-deploy-gate.py': None,  # Full: only web.yml runs it, its self-test included; no gate job does.
    'scripts/web-gate-inputs.py': {'wire'},  # ci.yml wire runs self-test and scan; it imports lane-gate's planner and runs no build.
    'scripts/web-link-soak-test.py': {'wire'},  # ci.yml wire invokes the soak report regression tests.
    'scripts/web-link-soak.py': {'wire'},  # The wire regression tests import the report; live reading runs only by hand on the owner's Mac.
}

def script_users(path, commands):
    """Reviewed consumers plus any newly named gate users; None means unknown.

    Command text alone cannot prove absence of transitive consumers. Never
    narrow an unreviewed path just because a job does not name it directly.
    """
    if SCRIPT_USERS.get(path) is None:
        return None
    users = set(SCRIPT_USERS[path])
    for job, command in commands.items():
        if path in command:
            users.add(job)
    return users


# Which wire self-tests run for a change (ov-1721): SCRIPT_USERS reversed. Each
# slow self-test of the gate's own tooling lists what it reads; CI and the local
# gate skip it when none of that changed. A name ending in "/" is a folder.
# The lists were read off `strace -f` of each test. Tree scans and the
# sub-second self-tests are not here: they run every time. The lane tests also
# copy the tree and scan its Rust for includes (rust-select.py); what they assert
# about the real workspace rests on the crate graph, so a manifest runs them all
# and other source under crates/ is not listed.
_EVIDENCE_READS = (
    "scripts/gate-evidence-test.py", "scripts/gate_evidence.py", "scripts/gate-summary-check.py",
    "scripts/lane-gate.py", "scripts/landing_policy.py", "scripts/ci-changes.py", "scripts/heavy_lock.py",
    "scripts/machine_budget.py", "scripts/machine_limits.py", "scripts/process_guard.py", "scripts/doc-comment-check.py",
    ".github/workflows/ci.yml",
)
_GATE_TEST_READS = (
    "scripts/landing-gate-test.py", "scripts/landing-gate", "scripts/lane-gate.py", "scripts/landing_policy.py",
    "scripts/ci-changes.py", "scripts/canary-plan.py", "scripts/rust-select.py", "scripts/heavy",
    "scripts/heavy_lock.py", "scripts/machine_budget.py", "scripts/machine_limits.py", "scripts/process_guard.py", "scripts/gate_disk.py",
    "scripts/seed_target.py", "scripts/landing_area.py", "scripts/landing_tree.py", "scripts/landing_reach.py", "scripts/gate_self_tests.py",
    "scripts/dependency-seed.py",
    "scripts/gate_evidence.py", "scripts/gate_sccache.py", "scripts/gate-flaky.py", "scripts/gate_verdict.py",
    "scripts/fixtures/gate-verdicts/", "scripts/quarantine.py",
    "scripts/doc-comment-check.py", "scripts/actionlint.sh", "scripts/actionlint/queue.patch",
    "scripts/daemon-layers.py", "scripts/fold-baselines.py", "scripts/proto-lint.py",
    "scripts/shared-core-lint.py", "scripts/shared-core-baseline.json",
    ".github/workflows/ci.yml", ".config/quarantine.txt",
    ".claude/agent/reports/ov-1071/workflow-main.json", "reports/ov-1460/workflow-main.json",
    "crates/protocol/src/lib.rs", "crates/daemon/src/rpc.rs", "crates/daemon/src/lib.rs",
    "crates/core/src/phrase.rs", "crates/core/src/usage_words.rs",
    "crates/client/src/testdata/workflow-labels.json",
)
# lane-gate --self-test runs the landing gate's, policy's, benchmark's and process
# guard's tests too; the fixture and lifetime tests run all of it again.
_LANE_READS = _GATE_TEST_READS + (
    "scripts/landing-policy-test.py", "scripts/landing-tree-test.py", "scripts/machine-budget-test.py", "scripts/cargo-budget-test.py", "scripts/cargo_budget.py", 
    "scripts/process_guard_test.py", "scripts/tmux-leak-check.py", "scripts/test-leak-check.py",
    "scripts/web-gate-inputs.py", "scripts/gate-test-fixture.py", "scripts/gate-test-fixture-test.py",
    "scripts/lane-gate-lifetime-test.py", ".github/actionlint.yaml", "services/web/test/browser/", "crates/protocol/build.rs",
    # What LandingNarrowingTests reads of the web tests (ov-1862).
    "services/web/test/needs-core-setup.ts", "services/web/test/config.test.ts", "services/web/test/reconnect.test.ts",
) + tuple(f".github/workflows/{name}.yml" for name in (
    # Every workflow the lane tests read or reach through, not all of .github/ (ov-1793):
    # the web, site, relay and price workflows are leaves none of them open (NO_SELF_TEST_READS).
    "canary-baseline", "canary-mac", "canary", "ci-runner-retry-recover", "ci-runner-retry", "ci", "doc-comments",
    "linux-binaries", "macos-rust-soak-round", "macos-rust-soak", "macos", "nightly",
    "promote", "release"))
SELF_TESTS = {  # ci.yml's wire command -> what it reads
    "HEAVY_LOCK_HELD=1 ./scripts/lane-gate.py --self-test": _LANE_READS,
    "python3 scripts/gate-test-fixture-test.py": _LANE_READS,
    "python3 scripts/lane-gate-lifetime-test.py": _LANE_READS,
    "python3 scripts/landing-gate-test.py": _GATE_TEST_READS,
    "python3 scripts/gate-evidence-test.py": _EVIDENCE_READS,
    "python3 scripts/rust-select-test.py": (
        "scripts/rust-select-test.py", "scripts/rust-select.py", "scripts/rust-select-landings.json",
        "scripts/canary-plan.py", ".github/workflows/ci.yml", "crates/"),
    "HEAVY_LOCK_HELD=1 ./scripts/heavy_lock.py --self-test": (
        "scripts/heavy", "scripts/heavy_lock.py", "scripts/machine_budget.py", "scripts/machine_limits.py"),
    "./scripts/canary-baseline-test.sh": (
        "scripts/canary-baseline-test.sh", "scripts/canary-baseline.sh", "scripts/proto-lint.py"),
    "./scripts/gh-download-test.sh": ("scripts/gh-download-test.sh", "scripts/gh-download.sh"),
    "./scripts/ci-web-bundle-and-browsers-test.sh": (
        "scripts/ci-web-bundle-and-browsers-test.sh", "scripts/ci-web-bundle-and-browsers.sh"),
}
# Scripts reviewed as read by none of the above: leaf checkers whose own wire
# step runs every time. A script in neither list runs every self-test.
NO_SELF_TEST_READS = (
    "scripts/canary-gate.py", "scripts/canary-shipped.py", "scripts/ci-await-artifacts.sh", "scripts/ci-beside.sh",
    "scripts/ci-concurrency-test.py", "scripts/ci-flake-tally-test.sh", "scripts/ci-flake-tally.py",
    "scripts/ci-flake-tally.sh", "scripts/ci-lock-check.py", "scripts/ci-advisories.py",
    "scripts/ci-secrets-lint.py",
    "scripts/ci-macos-capacity.py", "scripts/ci-runner-retry-test.py", "scripts/ci-runner-retry.py",
    "scripts/ci-yield-to-main.py", "scripts/claude-prices.py", "scripts/copy-lint.py",
    "scripts/daemon-layer-check", "scripts/daemon-layers-counts.txt", "scripts/daemon-layers.json",
    "scripts/dependency-seed.py", "scripts/device-keys-readiness.py", "scripts/file-size-budget.py",
    "scripts/file-size-budget.txt", "scripts/fixtures/", "scripts/gate-vitest-record.mjs", "scripts/landing-timing.py",
    "scripts/macos-rust-soak-test.py", "scripts/macos-rust-soak.py", "scripts/migration-lint.py", "scripts/net-lines.py",
    "scripts/npm-retry.sh",
    "scripts/openai-prices.py", "scripts/plan-layer-lint.py", "scripts/site-proof-fixtures/",
    "scripts/site-proof.py", "scripts/web-link-soak-test.py", "scripts/web-link-soak.py",
    "scripts/test-proof.py", "scripts/test-proof-setup.sh", ".github/workflows/test-proof.yml",
    ".github/workflows/web.yml", ".github/workflows/site.yml", ".github/workflows/relay.yml",
    ".github/workflows/advisories.yml", ".github/workflows/claude-prices.yml", ".github/workflows/openai-prices.yml",
    ".github/workflows/site-analytics.yml", ".github/workflows/native-supersede.yml",
)
# Outside scripts/, only these can change without running a self-test that does
# not list them: documentation and product source. Everything else runs them all.
_PRODUCT = ("crates/", "services/", "proto/", "test/", "docs/", "reports/", ".claude/agent/reports/")
SELF_TEST_SKIP = "self-test: nothing it reads changed (scripts/landing_policy.py SELF_TESTS)"


def _listed(path, names):
    return any(path.startswith(name) if name.endswith("/") else path == name for name in names)


def self_tests_for(changes):
    """The SELF_TESTS commands to run for [(status, path)]; all of them when unsure."""
    everything = set(SELF_TESTS)
    if not changes:
        return everything
    chosen = set()
    for status, path in changes:
        # A deletion or a manifest can break what no list names. So can a new
        # script or workflow, even in a listed folder: the check that each has a
        # SCRIPT_USERS entry runs only inside the lane tests.
        if (status.startswith(("A", "D")) and path.startswith(("scripts/", ".github/"))) \
                or path.rsplit("/", 1)[-1] in ("Cargo.toml", "Cargo.lock"):
            return everything
        readers = {command for command, reads in SELF_TESTS.items() if _listed(path, reads)}
        if readers:
            chosen |= readers
        elif not (_listed(path, NO_SELF_TEST_READS) or _listed(path, _PRODUCT)
                  or ("/" not in path and path.endswith(".md"))):
            return everything
    return chosen


# scripts/quarantine-test.py runs in ci.yml's rust job, not wire, so it has its own list (ov-1793):
# the lane gate skips it when none of these changed. CI keeps running it on every push.
QUARANTINE_TEST = "python3 scripts/quarantine-test.py"
QUARANTINE_TEST_READS = (
    "scripts/quarantine-test.py", "scripts/quarantine.py", ".config/quarantine.txt",
    ".github/workflows/",  # it asserts no workflow sets the scope variable
    "crates/tmux/",  # it reads the real tree and expects a farcooler-tmux test in it
)


def quarantine_test_runs(changes):
    """Whether scripts/quarantine-test.py can be affected; True when unsure."""
    if not changes:
        return True
    known = {name for reads in (*SELF_TESTS.values(), NO_SELF_TEST_READS) for name in reads}
    for status, path in changes:
        if (status.startswith(("A", "D")) and path.startswith(("scripts/", ".github/"))) \
                or path.rsplit("/", 1)[-1] in ("Cargo.toml", "Cargo.lock"):
            return True
        if _listed(path, QUARANTINE_TEST_READS):
            return True
        if not (_listed(path, tuple(known)) or _listed(path, _PRODUCT)
                or ("/" not in path and path.endswith(".md"))):
            return True
    return False


def select_quarantine_test(steps, changes):
    """Mark the local Rust plan's quarantine self-test when nothing it reads changed."""
    if quarantine_test_runs(changes):
        return
    for step in steps:
        if not step.skip and step.run.strip() == QUARANTINE_TEST:
            step.skip = "self-test: nothing it reads changed (scripts/landing_policy.py QUARANTINE_TEST_READS)"


# A landing check alone skips these too (ov-1867); CI's list (skipped_self_tests) is not touched.
# The rust job's leak-check self-tests ran first and one at a time, 40 s, whatever had changed.
LANDING_SELF_TESTS = {
    "./scripts/tmux-leak-check.py --self-test": ("scripts/tmux-leak-check.py",),
    "./scripts/tmux-stale-sockets.py --self-test": ("scripts/tmux-stale-sockets.py",),
    "./scripts/test-leak-check.py --self-test": (
        "scripts/test-leak-check.py", "scripts/heavy_lock.py", "scripts/machine_limits.py",
        "scripts/gate-flaky.py", "scripts/gate_verdict.py", "scripts/quarantine.py",
        "scripts/test-guard.py", "scripts/tmp-sweep.py"),
}
# The gate's tests copy these two into fixtures and assert nothing about what they say: proto-lint and
# daemon-layers check the real files on every run. Most daemon changes touch one, and each ran 410 s of tests.
COPIED_ONLY = ("crates/daemon/src/lib.rs", "crates/daemon/src/rpc.rs")
# In no list above, so a change to one ran every wire self-test, and none of them reads it: all pass with
# garbage in its place (reports/ov-1876/unread.sh). For a landing check alone: CI's skip list still counts them.
LANDING_UNREAD = (
    ".config/nextest.toml", "scripts/macos-rust-tests.json", "scripts/linux-runner-systemd-test.sh",
    "scripts/linux-runner-push-test.sh", "scripts/install-linux-runner.sh", "scripts/ubuntu-defaults-test.sh",
    "scripts/claude-rewake-check.py",
)


def select_landing_self_tests(plans, changes):
    """A landing check's wire and rust self-tests: select_self_tests, less what only CI needs to repeat."""
    edited = [(status, path) for status, path in changes if not (status == "M" and path in COPIED_ONLY + LANDING_UNREAD)]
    if edited or not changes:
        select_self_tests(plans["wire"], edited)
    else:
        for step in plans["wire"]:
            if not step.skip and step.run.strip() in SELF_TESTS and "crates/" not in SELF_TESTS[step.run.strip()]:
                step.skip = SELF_TEST_SKIP
    # Product source and documents are read by none of these; any other path must be one of the gate's own
    # scripts that the list leaves out. process_guard runs under all three.
    for step in plans["rust"]:
        reads = LANDING_SELF_TESTS.get(step.run.strip())
        if reads and not step.skip and changes and not any(
                _listed(path, reads + ("scripts/process_guard.py", ".github/workflows/ci.yml"))
                or not (_listed(path, _PRODUCT) or path.startswith("scripts/") or ("/" not in path and path.endswith(".md")))
                for status, path in changes if not (status == "M" and path in LANDING_UNREAD)):
            step.skip = "self-test: nothing it reads changed (scripts/landing_policy.py LANDING_SELF_TESTS); CI runs it"


def self_test_id(command):
    """The name ci.yml's `if:` asks about: the script the command runs."""
    return re.search(r"scripts/([\w.-]+)", command)[1]


def skipped_self_tests(changes):
    """ci.yml's skip list, space-delimited on both ends; empty runs every one."""
    names = sorted(self_test_id(c) for c in set(SELF_TESTS) - self_tests_for(changes))
    return f" {' '.join(names)} " if names else ""


def select_self_tests(steps, changes):
    """Mark the local wire plan's self-tests that this change cannot affect."""
    run = self_tests_for(changes)
    for step in steps:
        command = step.run.strip()
        if not step.skip and command in SELF_TESTS and command not in run:
            step.skip = SELF_TEST_SKIP


# A landing check runs apple-check.sh only for a change that can break the macOS compile alone (ov-1862).
# It costs about 160 s. CI runs it on every push, so a miss turns main red and no more. Apple-facing: the
# check's own scripts, what decides the build (manifests, build scripts, the toolchain, ci.yml), and Rust
# that names a platform: in its path, in its text before or after the change, or on the `mod` that declares
# it. `cfg(unix)` is not one: Linux and macOS both take it. Not seen: a change to an item that only an
# unchanged macOS-only file uses.
APPLE_CHECK = "./scripts/apple-check.sh"
APPLE_INPUTS = re.compile(
    r"(^|/)(Cargo\.(toml|lock)|build\.rs|rust-toolchain(\.toml)?)$|(^|/)\.cargo/"
    r"|^scripts/apple-[^/]+$|^\.github/workflows/ci\.yml$")
APPLE_PATH = re.compile(r"(^|[/_.-])(macos|darwin|apple|ios|mac|linux)([/_.-]|$)")
APPLE_TEXT = re.compile(r"target_os|target_vendor|\blibc::|\bnix::|std::os::(linux|macos|darwin|ios)")
APPLE_SKIP = "no Apple-facing file changed (scripts/landing_policy.py APPLE_INPUTS); CI runs it on every push"


def _platform_gated_module(repo, path):
    """Whether the `mod` that declares this file is under a cfg naming a platform."""
    file = Path(path)
    name, folder = (file.parent.name, file.parent.parent) if file.name == "mod.rs" else (file.stem, file.parent)
    parents = [folder / "mod.rs", folder / "lib.rs", folder / "main.rs", folder.parent / f"{folder.name}.rs"]
    gated = re.compile(r"#\[cfg[^\n]*target_(os|vendor)[^\n]*\]\s*(#\[[^\n]*\]\s*)*"
                       rf"(pub(\([^)]*\))?\s+)?mod\s+{re.escape(name)}\s*;")
    return any((repo / p).is_file() and gated.search((repo / p).read_text(errors="replace")) for p in parents)


def apple_facing(repo, changes, base):
    """The first changed path that can break the macOS compile alone, or None. "" when unsure."""
    if not changes:
        return ""
    for status, path in changes:
        if APPLE_INPUTS.search(path):
            return path
        if not path.endswith(".rs"):
            continue
        if APPLE_PATH.search(path) or _platform_gated_module(repo, path):
            return path
        texts = []
        if status != "D":
            try:
                texts.append((repo / path).read_text(errors="replace"))
            except OSError:
                return path
        if status != "A":
            before = subprocess.run(["git", "-C", str(repo), "show", f"{base}:{path}"],
                                    capture_output=True, text=True, errors="replace")
            if before.returncode:
                return path
            texts.append(before.stdout)
        if any(APPLE_TEXT.search(text) for text in texts):
            return path
    return None


def select_apple_check(steps, repo, changes, base):
    """Skip the landing plan's apple-check.sh when nothing Apple-facing changed."""
    if apple_facing(repo, changes, base) is not None:
        return
    for step in steps:
        if not step.skip and step.run.strip() == APPLE_CHECK:
            step.skip = APPLE_SKIP


# A landing check runs only the web vitest files its change can affect (ov-1862): services/web/scripts/run-tests.mjs
# reads WEB_TESTS_ENV and asks vitest which test files import a related path. CI sets nothing and runs them all.
WEB_TESTS_ENV = "FARCOOLER_WEB_TESTS"
# Shared config and test setup: the whole suite. A folder ends in "/".
WEB_TESTS_ALL = (
    "services/web/package.json", "services/web/package-lock.json", "services/web/scripts/",
    "services/web/vitest.config.ts", "services/web/vitest.needs.config.ts",
    "services/web/tsconfig.json", "services/web/tsconfig.client.json", "services/web/wrangler.toml",
    "services/web/test/helpers.ts", "services/web/test/needs-core-setup.ts",
    "services/relay/scripts/run-facts-reporter.mjs", "scripts/gate-vitest-record.mjs",
    ".nvmrc", ".github/workflows/ci.yml",
)
# Files vitest's import graph can relate to a test.
# services/native/src/shared holds the screens the web draws too (ov-2005), imported as @farcooler/screens.
WEB_TESTS_GRAPH = ("services/web/src/", "services/web/test/", "services/common/", "services/glacier-core/", "services/native/src/shared/", "test/fixtures/",
                   "services/relay/test/fixtures/", "crates/client/src/testdata/",
                   # The Worker's assetlinks.json imports it, as the runner reads it (ov-1965).
                   "proto/android-apps.json")
# No web test imports or runs these, `?raw` imports aside (web_raw_importers).
WEB_TESTS_NEVER = ("docs/", "reports/", ".claude/", ".config/", ".github/", "services/native/", "services/relay/",
                   "services/site/", "services/web/README.md", "services/web/.gitignore")
# The host run execs plan_view_bin, farcooler-client's example: Rust it is built from runs all of that run.
WEB_NEEDS_CRATE = "farcooler-client"
WEB_NEEDS_SETUP = "services/web/test/needs-core-setup.ts"


def web_raw_importers(repo):
    """{imported path: {importing path}} for `?raw` imports, which vitest's graph does not follow."""
    found = {}
    for folder in ("services/web/src", "services/web/test"):
        for file in sorted((repo / folder).rglob("*.ts*")):
            for target in re.findall(r"""['"](\.[^'"\n]*)\?raw['"]""", file.read_text(errors="replace")):
                imported = os.path.normpath(os.path.join(file.parent.relative_to(repo), target))
                found.setdefault(imported, set()).add(file.relative_to(repo).as_posix())
    return found


def _setup_imports(repo):
    """What the host run's setup file imports: setup, though vitest's graph does not count it."""
    text = (repo / WEB_NEEDS_SETUP).read_text()
    return {os.path.normpath(f"services/web/test/{target}") + ".ts"
            for target in re.findall(r"""from ['"](\.[^'"\n]*)['"]""", text)}


def _client_closure(metadata):
    """farcooler-client and every workspace crate it is linked from, by name.

    Not its dev-dependencies, the daemon among them: Cargo builds them with the example, which links none.
    """
    members = {p["name"]: p for p in metadata["packages"] if p["id"] in set(metadata["workspace_members"])}
    seen, queue = set(), [WEB_NEEDS_CRATE]
    while queue:
        name = queue.pop()
        if name in seen:
            continue
        seen.add(name)
        queue += [d["name"] for d in members[name]["dependencies"]
                  if d["name"] in members and d.get("kind") != "dev"]
    return seen


def web_test_selection(repo, changes, load_module):
    """(selection, why): selection is None for the whole suite, else what WEB_TESTS_ENV carries."""
    if not changes:
        return None, "no changed file is known"
    try:
        raw, setup = web_raw_importers(repo), _setup_imports(repo)
    except OSError as error:
        return None, f"the web tests could not be read ({error})"
    related, rust, needs = set(), [], False
    for status, path in changes:
        related |= raw.get(path, set())
        if _listed(path, WEB_TESTS_ALL):
            return None, f"{path} is shared config or test setup"
        rusty = path.startswith(("crates/", "proto/", ".cargo/", "test/")) \
            or path.rsplit("/", 1)[-1] in ("Cargo.toml", "Cargo.lock") or path.startswith("rust-toolchain")
        if rusty:
            rust.append((status, path))
        if _listed(path, WEB_TESTS_GRAPH):
            # The graph of the tree as it is has no edge to a file that is gone.
            if status == "D":
                return None, f"{path} was removed"
            related.add(path)
            needs = needs or path in setup
        elif not (rusty or path in raw or _listed(path, WEB_TESTS_NEVER) or ("/" not in path and path.endswith(".md"))
                  or (SCRIPT_USERS.get(path) is not None and "web" not in SCRIPT_USERS[path])):
            return None, f"{path} is not known to leave the web tests alone"
    if rust:
        shadow = load_module("landing_rust_select", repo / "scripts/rust-select.py")
        try:
            metadata = json.loads(shadow.capture(repo, "cargo", "metadata", "--locked", "--offline",
                                                 "--format-version", "1", "--all-features", "--no-deps"))
            names, unplaced = shadow.changed_area(repo, metadata, rust)
            needs = needs or bool(set(names) & _client_closure(metadata)) or any(
                not path.startswith(("test/", "crates/")) for path in unplaced)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            return None, f"the workspace could not be read ({error})"
    return {"related": sorted(related), "needs": needs}, (
        f"{len(related)} related file(s); the needs tests "
        + ("all run" if needs else "run only if related"))


# The stories' check (ov-1919) narrows by the same selection: only the story files whose bundle reads a related path.
STORIES_CHECK = "node test/browser/stories-check.mjs"


def select_web_tests(steps, repo, changes, load_module):
    """Hand the landing plan's web `npm test` and stories check the change to narrow by; says what it chose."""
    selection, why = web_test_selection(repo, changes, load_module)
    for step in steps:
        if not step.skip and step.cwd and step.cwd.rstrip("/") == "services/web" \
                and (is_web_npm_test(step.run) or step.run.strip().startswith(STORIES_CHECK)):
            if selection is not None:
                step.env = {**step.env, WEB_TESTS_ENV: json.dumps(selection)}
    return f"web vitest: {'the whole suite: ' if selection is None else ''}{why} (ov-1862)"


def web_crates(repo, metadata):
    """The workspace crates the web client's module and examples are built from, by name."""
    # crates/web is a workspace of its own; what it links by path is in its manifest.
    linked = set(re.findall(r'path = "\.\./([\w-]+)"', (repo / "crates/web/Cargo.toml").read_text()))
    folders = {Path(p["manifest_path"]).parent.name: p["name"] for p in metadata["packages"]}
    return _client_closure(metadata) | {folders[f] for f in linked if f in folders}


WEB_UNREACHED = "nothing the web job builds or reads changed (scripts/landing_policy.py web_unreached); CI runs it"


def web_unreached(repo, changes, load_module):
    """Whether the change reaches nothing any web step builds or reads (ov-1867).

    The web job builds crates/web and farcooler-client's examples. The daemon is only a dev-dependency of
    those, yet a daemon change ran the whole job, 650-680 s of it. CI runs the job on the landing's
    candidate before main moves.
    """
    selection, _why = web_test_selection(repo, changes, load_module)
    if selection != {"related": [], "needs": False}:
        return False
    for _, path in changes:
        if path.startswith(("services/web/", "services/glacier-core/", "services/native/src/shared/", "services/common/", "crates/web/", "proto/", "test/")):
            return False
        if path.startswith(("scripts/", ".github/")):
            users = SCRIPT_USERS.get(path)
            if users is None or "web" in users:
                return False
    try:
        shadow = load_module("landing_rust_select", repo / "scripts/rust-select.py")
        metadata = json.loads(shadow.capture(repo, "cargo", "metadata", "--locked", "--offline",
                                             "--format-version", "1", "--all-features", "--no-deps"))
        names, _unplaced = shadow.changed_area(repo, metadata, changes)
        # crates/web is a workspace of its own, so changed_area never names what its tests
        # include_str!: the relay's passkey proof, the Android app's sign-in (ov-1965).
        web_reads = shadow.includes(repo, {"farcooler-web": "crates/web/"})
        if any((repo / path).resolve() in web_reads for _, path in changes):
            return False
        return not set(names) & web_crates(repo, metadata)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return False


def select_web_job(steps, repo, changes, load_module):
    """Skip the landing plan's web steps when the change reaches none of them."""
    if web_unreached(repo, changes, load_module):
        # A walk the change reaches (a runner's RPC, ov-1974) keeps what it serves: the module and the dist.
        walking = any(step.walk and not step.skip for step in steps)
        for step in steps:
            if not (walking and (step.walk or "test-module.sh" in step.run or
                                 (getattr(step, "ci", None) == "web-tests" and step.run.strip() == "npm ci"))):
                step.skip = step.skip or WEB_UNREACHED


def select_reached(plans, repo, changes, load_module):
    """A landing check's compiles, browser checks and service jobs follow the change (ov-1878, landing_reach.py).

    Returns a line for the gate to print. A workspace it cannot read leaves every step in."""
    import landing_reach
    landing_reach.select_services(plans, changes, SCRIPT_USERS)
    try:
        shadow = load_module("landing_rust_select", repo / "scripts/rust-select.py")
        metadata = json.loads(shadow.capture(repo, "cargo", "metadata", "--locked", "--offline",
                                             "--format-version", "1", "--all-features", "--no-deps"))
        names, unplaced = shadow.changed_area(repo, metadata, changes)
        web_rust = bool(set(names) & web_crates(repo, metadata)) or any(
            path.startswith(("crates/", "proto/", ".cargo/", "test/", "rust-toolchain")) or
            path in landing_reach.RUST_ANYWAY + ("Cargo.toml", "Cargo.lock") for path in unplaced)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        return f"every step runs: the workspace could not be read ({error}) (ov-1878)"
    landing_reach.select_rust(plans, changes, names)
    select_clippy(plans.get("rust", ()), metadata, names, unplaced)
    return landing_reach.select_web(plans.get("web", []), repo, changes, web_rust, SCRIPT_USERS)


def select_clippy(steps, metadata, names, unplaced):
    """Lint the changed crates and those that depend on them, unless the daemon is one.

    With the daemon in it there is nothing to save: its test build is nearly all of Clippy's time (ov-1867)."""
    import landing_reach
    if not names or (unplaced and not landing_reach.rust_untouched([("M", path) for path in unplaced], ())):
        return
    reached, grown = set(names), True
    while grown:
        more = {p["name"] for p in metadata["packages"] if {d["name"] for d in p["dependencies"]} & reached} - reached
        reached, grown = reached | more, bool(more)
    if "farcooler-daemon" in reached:
        return
    for step in clippy_steps(steps):
        if not step.skip:
            step.run = step.run.replace(" --workspace ", "".join(f" -p {name}" for name in sorted(reached)) + " ", 1)


# What the walks on a fake daemon and on real runners cover (ov-1508, ov-1530): a change under one of these
# can break a walk, so the gate runs them. ov-1470 and ov-1485 each passed their
# gate, landed together, and broke the workday walk only on main.
WALK_PATHS = ("services/web/", "services/glacier-core/", "services/native/src/shared/", "crates/web/", "crates/client/")
NO_WALK = "browser walks: nothing under " + ", ".join(WALK_PATHS) + " changed; left to CI"
# A landing check ran none from ov-1856 to ov-1974. It runs those the change reaches now (landing_reach.walk_reach):
# main went red three times on Dec 17-18 on walks the check had left to CI (ov-1919, ov-1948, ov-1933/ov-1944).
LANDING_WALK = "browser walks: the change reaches none (scripts/landing_reach.py, ov-1974); CI runs them after landing"


def walk_module(repo):
    """The folders under crates/ the web module is built from, or None when the workspace can't be read."""
    import landing_reach
    try:
        return landing_reach._kept_crates(Path(repo))["web-module"]
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return None


def landing_walks(steps, repo, changes):
    """{walk: the path that reaches it} for the walk steps of a landing plan (ov-1974)."""
    import landing_reach
    walks = {w for w in map(landing_reach.walk_of, (s for s in steps if s.walk and not s.skip)) if w}
    return landing_reach.walk_reach(repo, changes, sorted(walks, key=str), walk_module(repo)) if walks else {}


def web_walks(steps, files, landing=False, repo=None, changes=None):
    """Run the web job's browser walks for a change they cover, else leave them to CI. Returns a line to print.

    A landing check runs only the walks the change reaches (ov-1974), and none when it has no repository to
    read them from; the plain lane gate runs them all for a change under WALK_PATHS.
    """
    reached = {}
    if landing and repo is not None:
        reached = landing_walks(steps, repo, changes if changes is not None else [("M", f) for f in files])
    if (landing and not reached) or (not landing and not any(path.startswith(WALK_PATHS) for path in files)):
        for step in steps:
            if step.walk:
                step.skip = LANDING_WALK if landing else NO_WALK
            elif not step.skip and "wrangler deploy --dry-run --env canary" in step.run:
                step.skip = "canary web asset build skipped (a browser walk step); dry-run left to CI"
        return "browser walks: none, " + (LANDING_WALK if landing else NO_WALK).split(": ", 1)[1]
    # The walks load the whole canary build, so the one module build makes all
    # of it, before CI's own services/web/build.sh turns it into dist/.
    module = next(s for s in steps if "test-module.sh" in s.run)
    steps.remove(module)
    module.name = "web wasm for the browser walks (local)"
    module.run = module.run.replace("test-module.sh", "test-module.sh --bundle")
    dist = next(i for i, s in enumerate(steps) if s.walk and "./build.sh --channel canary --build" in s.run)
    steps.insert(dist, module)
    for step in steps:
        if step.walk and any(name in step.run for name in
                             ("--example web_workday_runner", "--workday-runner", "connect-walk.mjs")):
            # It builds a canary farcooler and farcoolerd. In the shared target
            # those would replace the binaries the Rust job's tests spawn,
            # while both families run (ov-1185). The journeys' runner stages and the
            # connect walk run that farcooler, so they look in the same place
            # (ov-1621, ov-1642).
            step.run = WALK_TARGET + step.run
    if not landing:
        return "browser walks: all, for a change under " + ", ".join(WALK_PATHS)
    import landing_reach
    landing_reach.select_walks(steps, reached)
    named = ", ".join(f"{Path(script).stem} {stage or ''}".strip() + f" ({path})" for (script, stage), path
                      in sorted(reached.items(), key=str))
    return f"browser walks the change reaches (ov-1974): {named}"


# What a TestFlight run records and who can reach the update key, read from the workflows' jobs. Only native.yml
# ran it, after landing, so ov-2163's edit to testflight.yml turned main red (ov-2166). It needs no `npm ci`.
WORKFLOW_TEST = "node --test services/updates/test/workflows.test.mjs"
WORKFLOW_TEST_READS = (
    ".github/workflows/testflight.yml", ".github/workflows/native-update.yml", ".github/workflows/native.yml",
    "services/updates/test/workflows.test.mjs", "services/updates/test/workflow.mjs", "services/native/local/github-update.mjs",
)


# The app's own type check, token check and Node tests (ov-2211). native.yml ran them only after landing, so main
# went red on what one of them would have stopped (ov-2166, ov-2169). The step needs the app's packages and Chrome, and
# bundles the app, so it runs beside the builds and not before a review.
# Every test/*.test.mjs runs, a new one too, but these, which only Native runs (reports/ov-2211/README.md):
NATIVE_ONLY_TESTS = (
    "lock-walk", "pane-walk", "parts-walk",  # walks on stand-in phones: 100 s to 300 s each
    "ios-frame",  # the picture and frame jobs' stand-ins: 160 s, and run alone once it did not end in 300 s
    "sign", "sign-proof",  # the release sandbox, which this machine's bwrap may not make
)
NATIVE_TEST = ("npm ci --no-audit --no-fund\n"
               "npx tsc --noEmit -p .\n"
               "node ../web/scripts/native-theme.mjs --check\n"
               "tests=()\n"
               "for file in test/*.test.mjs; do\n"
               "  case $(basename $file .test.mjs) in " + "|".join(NATIVE_ONLY_TESTS) + ") ;; *) tests+=($file) ;; esac\n"
               "done\n"
               # CI=1: with no Chrome they fail, where a person's own run leaves them out.
               "CI=1 node --no-warnings --import ./test/ts-resolve.mjs --experimental-transform-types --test \"${tests[@]}\"\n")
# What the type check and those tests read: the app, the shared core, the web client the app imports, and the files
# the tests open by path. All of each source folder, not the files read today: a new one is what breaks it.
NATIVE_TEST_READS = (
    "services/native/", "services/glacier-core/", "services/web/src/", "services/web/scripts/native-theme.mjs",
    "services/web/test/browser/budget.json", "services/web/wrangler.toml",
    "services/common/", "crates/client/src/testdata/recovery-view.json", "crates/daemon/src/attest.rs",
    "proto/android-apps.json", "test/fixtures/crash-report/", "test/fixtures/notice-seal.json",
    "test/fixtures/removal-statement.json", ".github/workflows/native.yml", ".github/workflows/testflight.yml",
    ".github/workflows/mac-app.yml", ".nvmrc", "docs/app-navigation.md",
)


def native_tests_read(path):
    return _listed(path, NATIVE_TEST_READS) and (not path.endswith(".md") or path in NATIVE_TEST_READS)


# That NATIVE_TEST_READS has every path the app's tests open. A test that names a new one broke this check only for
# the next landing to change the scripts, as neither its own nor main's CI ran it (ov-2308). Seconds, so it is quick.
NATIVE_PATHS_CHECK = ("python3 landing-policy-test.py "
                      "LandingTests.test_the_app_step_is_selected_by_every_path_its_tests_name\n")


# services/web's token check reads every color in the app's source and the web's stylesheets (ov-2303). The web job,
# which runs it in `npm test`, is skipped for most of services/native/src, so it is a step of its own here.
# --no-packages leaves out the icon sprite, the one part that needs `npm ci`; a change to the icons runs the web job.
TOKEN_LINT = ("node scripts/token-lint.mjs --self-test\n"
              "node scripts/token-lint.mjs --no-packages\n")


def token_lint_read(path):
    return path.startswith("services/native/src/") or (path.startswith("services/web/src/") and path.endswith(".css"))


# The app's UI test, which only a Mac runs, built on the stand-ins that the Linux tests compile it against: ov-2343
# used what they didn't have, and `ios-frame`, which would have said so, is Native's alone (ov-2356). Seconds, so it
# is quick. With no Swift compiler it says it did not check, and passes.
FRAME_TYPES = "bash test/frame-check/compile.sh typecheck\n"
FRAME_TYPES_READS = (
    "services/native/scripts/ios-frame/", "services/native/test/frame-check/",
    "services/native/modules/fc-device/ios/RiseLook.swift", "services/native/modules/fc-device/ios/TypedLook.swift",
)


def workflow_checks(plans, files, step_type, landing=False, repo=None, changes=None):
    """Keep workflow validation without selecting a platform build for it, and the web job's browser walks to
    the changes they cover. Returns what it chose for the walks, or None with no web job."""
    said = web_walks(plans["web"], files, landing, repo, changes) if "web" in plans else None
    if any(path.startswith(".github/workflows/") for path in files):
        plans["wire"].append(step_type("wire", "Workflow lint", "./scripts/actionlint.sh\n"))
    if any(token_lint_read(path) for path in files):
        plans["wire"].append(step_type("wire", "Colors come from the theme", TOKEN_LINT, "services/web"))
    if any(path in WORKFLOW_TEST_READS for path in files):
        plans["wire"].append(step_type("wire", "The app's update and TestFlight workflows", WORKFLOW_TEST + "\n"))
    if any(_listed(path, FRAME_TYPES_READS) for path in files):
        plans["wire"].append(step_type("wire", "The app's UI test builds on its stand-ins", FRAME_TYPES, "services/native"))
    if any(native_tests_read(path) for path in files):
        plans["wire"].append(step_type("wire", "The app's type check and tests", NATIVE_TEST, "services/native"))
    if any(path.startswith("services/native/test/") for path in files):
        plans["wire"].append(step_type("wire", "The app's tests name only listed paths", NATIVE_PATHS_CHECK, "scripts"))
    return said


# Wire is mostly source checks. These steps can compile tools or fixtures, or
# have taken more than a minute on the landing runner (see reports/ov-1443).
DEFERRED_WIRE = {
    "python3 scripts/rust-select-test.py",
    "python3 scripts/landing-gate-test.py",
    "HEAVY_LOCK_HELD=1 ./scripts/lane-gate.py --self-test",
    "python3 scripts/gate-test-fixture-test.py",
    "python3 scripts/lane-gate-lifetime-test.py",
    "python3 scripts/gate-evidence-test.py",
    "./scripts/actionlint.sh",
    "npm ci --no-audit --no-fund",  # NATIVE_TEST: two to three minutes, with Chrome (ov-2211).
}
QUICK_COMMANDS = {
    "rust": {"./scripts/tmux-leak-check.py --self-test",
             "./scripts/tmux-stale-sockets.py --self-test", "./scripts/test-leak-check.py --self-test"},
    "web": {"./scripts/web-client-tree-check.py --self-test", "./scripts/web-client-tree-check.py",
            "node scripts/size-gate.mjs --self-test"},
}


def map_check(repo, changes, base, step_type):
    """The quick check that every file a crate reads is in rust-select.py's READERS (ov-2248): [its step] when a
    file was added, moved or removed, or a crate or the map changed, else [].

    It is one test of rust-select-test.py in a step of its own. In that self-test, a ticket's unlisted file
    failed as the check's own fault and held the group; here it is the ticket's, and names the file."""
    test = repo / "scripts/rust-select-test.py"
    if not test.is_file() or not any(
            status != "M" or path.startswith(("crates/", "scripts/rust-select")) for status, path in changes):
        return []
    # The command is named in the failure, and a ticket is sent back for each file named there: no path in it.
    return [step_type("wire", "The files the crates read are listed",
                      f"python3 rust-select-test.py --check-map {shlex.quote(base)}\n", cwd="scripts")]


# The lints and type checks a landing check runs in its later families, where the packages they need are
# installed. A review runs them too (ov-2087): glacier-lint first ran in the landing check, after every review.
REVIEW_CHECK = re.compile(r"npx tsc --noEmit(?: -p [\w.-]+)?|node scripts/[\w-]*lint[\w-]*\.mjs(?: --self-test)?|\./scripts/actionlint\.sh")


# A step that only tests a script of the repository's own.
SELF_TEST = re.compile(r"(?:python3 |node )?\S+(?:-test\.(?:py|sh)|\.(?:py|sh|mjs) --self-test)")
SELF_TEST_READS = ("scripts/", ".github/", "services/web/scripts/", "services/web/test/browser/")


def installed(folder):
    """Whether `folder`/node_modules is already what `npm ci` would leave: npm's own record of it agrees with the lock."""
    try:
        lock, have, wants = (json.loads((folder / name).read_text()) for name in
                             ("package-lock.json", "node_modules/.package-lock.json", "package.json"))
        root, packages, have = lock["packages"][""], lock["packages"], have["packages"]
    except (OSError, ValueError, KeyError):
        return False
    def same(name):
        return all(packages.get(name, {}).get(key) == have[name].get(key) for key in ("version", "integrity", "resolved"))
    return (all(root.get(kind, {}) == wants.get(kind, {}) for kind in ("dependencies", "devDependencies"))
            and all(same(name) for name in have)
            and all(name in have or entry.get("optional") or entry.get("devOptional") for name, entry in packages.items() if name))


def review_checks(quick, plans, chosen, repo, changes):
    """Make a review's quick checks of the landing check's: add the lints and type checks, each after the `npm ci` it
    needs unless the builder's packages are current, and leave out the scripts' own tests unless a script changed.

    Call it once the landing check's own selection has marked what the change does not reach, so the two agree."""
    if changes and not any(_listed(path, SELF_TEST_READS) for _, path in changes):
        for job, steps in quick.items():
            quick[job] = [s for s in steps if not SELF_TEST.fullmatch(s.run.strip())]
    for job in chosen:
        checks = [s for s in plans[job] if not s.skip and REVIEW_CHECK.fullmatch(s.run.strip())]
        installs = {s.cwd: s for s in plans[job]
                    if not s.skip and s.run.strip() == "npm ci" and not installed(repo / s.cwd)}
        needed = []
        for step in checks:
            step.after = installs.get(step.cwd)
            if step.after and step.after not in needed:
                step.after.done = threading.Event()
                needed.append(step.after)
        quick.setdefault(job, []).extend(needed + checks)
        plans[job] = [s for s in plans[job] if s not in needed and s not in checks]


def split_quick(plans, chosen, base, step_type, *, typeshare_ready, review):
    """Split build-free checks from the expanded local landing plan."""
    import gate_self_tests
    quick, remaining = {}, dict(plans)
    # A landing check runs the slow self-tests side by side, with the builds (ov-1876). A review leaves them to it:
    # they are test suites, up to 80 s each on a busy machine (ov-2087).
    beside = gate_self_tests.commands()
    for job in chosen:
        early, later, origin_checks = [], [], []
        quick[job], remaining[job] = early, later
        for step in plans[job]:
            first = step.label().removesuffix(" ...")
            def with_run(run):
                return step_type(job, step.name, run, step.cwd, step.env)

            if step.skip or step.run.strip() in beside:
                later.append(step)
            elif job == "wire" and step.name in {"Baseline did not grow", "Daemon layers"}:
                # Review can compare against its pinned base without fetching.
                # The landing still compares against the freshly fetched main.
                local, fetch, remote = step.run.partition("git fetch --no-tags origin main\n")
                if not fetch:
                    raise ValueError(f"cannot split the base comparison in {step.name}")
                if review:
                    early.append(with_run(local + remote.replace("FETCH_HEAD", shlex.quote(base))))
                else:
                    if local.strip() and not all(line.startswith("#") for line in local.strip().splitlines()):
                        early.append(with_run(local))
                    origin_checks.append(with_run(fetch + remote))
            elif job == "wire" and step.name == "The generated wire types are current" and typeshare_ready:
                early.append(with_run(step.run.replace("./scripts/gen-wire-types.sh\n",
                                                       "./scripts/gen-wire-types.sh --check\n", 1)))
            elif job == "wire" and step.name.startswith("Install typeshare") and typeshare_ready:
                # A pinned executable was already verified. Retain the install
                # and generation path below when the tool is cold.
                continue
            elif job == "wire" and (first in DEFERRED_WIRE or step.name.startswith("Install typeshare")
                                    or step.name == "The generated wire types are current"):
                later.append(step)
            elif job in {"wire", "doc-comments"} or first in QUICK_COMMANDS.get(job, ()):
                early.append(step)
            else:
                later.append(step)
        # Scan the tree first so a source violation returns in seconds.
        if job == "wire":
            early.sort(key=lambda step: step.run.strip() != "./scripts/shared-core-lint.py")
            early.extend(origin_checks)
    return quick, remaining


def fold_base(repo, given):
    """Read the same exact workspace/item/candidate index as daemon process_base.

    Only durable evidence can narrow an old runner base. Remote refs, commit
    subjects and HEAD's parent cannot prove where a multi-commit fold began.
    Keep the given base on missing, foreign, malformed or non-ancestral evidence.
    """
    def git(*args):
        return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)

    try:
        workspace, item, candidate, receipt = (os.environ.get(key, "") for key in
            ("FARCOOLER_WORKSPACE", "FARCOOLER_WORKFLOW_ITEM", "FARCOOLER_CANDIDATE", "FARCOOLER_RECEIPT"))
        if not all((workspace, item, candidate, receipt)):
            raise ValueError("missing fold context")
        head = git("rev-parse", "HEAD")
        if head.returncode or candidate != head.stdout.strip():
            raise ValueError("candidate differs from HEAD")
        # farcooler_workflow::digest serializes this tuple as compact UTF-8 JSON.
        identity = json.dumps([workspace, item], ensure_ascii=False, separators=(",", ":")).encode()
        name = f"fold-wf1:{hashlib.sha256(identity).hexdigest()}-{candidate}.json"
        record = json.loads((Path(receipt).parent / name).read_text())
        if not isinstance(record, dict) or record.get("item") != item or record.get("folded") != candidate:
            raise ValueError("foreign fold record")
        base = record.get("base")
        if not isinstance(base, str) or not re.fullmatch(r"[0-9a-fA-F]{40}", base):
            raise ValueError("invalid fold base")
        for older, newer in ((given, base), (base, candidate)):
            if git("merge-base", "--is-ancestor", older, newer).returncode:
                raise ValueError("fold base does not advance the given base within candidate history")
    except (OSError, ValueError) as error:
        print(f"lane-gate: fold base unavailable ({error}); falling back to given base {given}")
        return given
    if base.lower() == given.lower():
        return given
    print(f"lane-gate: using fold base {base} instead of stale given base {given}")
    return base


def readonly_git(env):
    """Suppress optional index writes while retaining dirty reads and real writes."""
    env.setdefault("GIT_OPTIONAL_LOCKS", "0")
    # Git diff's automatic refresh can still write with optional locks off.
    # Append command-scoped config without replacing caller-provided entries.
    count = int(env.get("GIT_CONFIG_COUNT", "0"))
    env[f"GIT_CONFIG_KEY_{count}"] = "diff.autoRefreshIndex"
    env[f"GIT_CONFIG_VALUE_{count}"] = "false"
    env["GIT_CONFIG_COUNT"] = str(count + 1)


def pin_build_stamp(env, repo):
    """Fix protocol's build stamp for the whole gate, as its build script would compute it now (ov-1656).

    crates/protocol/build.rs watches the worktree's index, HEAD and refs, and
    reruns when any of them is written; Cargo then recompiles every workspace
    crate after protocol. Something in the gate still wrote the index with
    readonly_git on: in three landing gates the archive build recompiled 22-57
    crates, 270-640 s against 100-150 s. Pinned, the stamp is an env input that
    stays put. Computed at gate start, before any step runs, so it names the
    commit being landed. A caller's own pin wins.
    """
    def git(*args):
        out = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True)
        return out.stdout.strip() if out.returncode == 0 else None
    sha = git("rev-parse", "--short", "HEAD")
    if sha is None or env.get("FARCOOLER_BUILD_STAMP"):
        return
    dirty = git("status", "--porcelain", "--untracked-files=no")
    env["FARCOOLER_BUILD_STAMP"] = sha + ("-dirty" if dirty else "")


def budget_worker(env, workers):
    """Share the host between families instead of each builder taking every CPU.

    Tests still use CI's profile and groups. Only local scheduling changes;
    Cargo and Go compilation concurrency do not alter artifact contents.
    """
    # gen-wire-types rewrites identical tracked outputs, then git status/diff
    # refresh their stat cache. Protocol watches the index for its build stamp;
    # that optional refresh otherwise invalidates its entire reverse closure.
    # Reads still inspect the worktree and real git writes still take locks.
    readonly_git(env)
    share = max(1, (os.cpu_count() or 1) // workers)
    # Cargo serializes writers to a shared profile. A per-family fraction
    # leaves that single active compiler underfed while other families test.
    # Cap it at the machine's build jobs (four on the 10-core Mac, ov-1662), retaining room for other
    # families and explicit user limits.
    env.setdefault("CARGO_BUILD_JOBS", str(max(share, min(machine_limits.build_jobs(env), os.cpu_count() or 1))))
    env.setdefault("GOMAXPROCS", str(share))
    # Most integration tests wait on I/O. Dividing this pool between compiler
    # families serializes those waits. Sixteen, not nextest.toml's six (ov-1656):
    # the full archive run is bound by its pool, not the CPU. Its wall time is
    # within 3-4% of the summed test durations over the threads, so test order
    # does not matter and only the pool does. Alone on this Mac it used 2.8 of
    # 10 cores at six threads (707 s wall) and 4.5 at twelve (462 s). Beside
    # another lane's build and tests (load 40), twelve took 831 s, the summed
    # durations having grown to 9,169 s from 4,136 s in a six-thread gate, so
    # sixteen buys the margin (520-580 s in three gates, reports/ov-1656). The flakes nextest.toml records were at ten on CI; the gate also
    # reruns a test that fails once, alone (gate-flaky.py). Twice the cores at
    # most, so a small machine is not oversubscribed. Keep CI's groups and
    # stricter user limits. A step in the machine budget gets fewer when its slots are fewer (machine_budget.py).
    env.setdefault("NEXTEST_TEST_THREADS", str(min(16, 2 * (os.cpu_count() or 1))))
    env["GOFLAGS"] = (env.get("GOFLAGS", "") + f" -p={share}").strip()


def record_timing(logdir, job, step, result, started, ended):
    """Flush each completed step so an interrupted gate retains real timings.

    A job has one file. Its quick checks run side by side (ov-1878), and each
    row is one appended write, so rows never mix. These timestamps include preflight and Cargo lock waits.
    """
    row = {"job": job, "command": step.label(), "run": step.run,
           "result": result, "seconds": ended - started,
           "start_monotonic": started, "end_monotonic": ended}
    with (logdir / f"{job}-timings.jsonl").open("a") as stream:
        stream.write(json.dumps(row) + "\n")


def rust_selection(repo, base, load_module):
    """Select against a verified green ancestor, including staged/dirty inputs.

    Missing network, metadata, green history, or unknown paths means full. Never
    treat the previous commit or an arbitrary --base as proof of a green base.
    """
    shadow = load_module("landing_rust_select", repo / "scripts/rust-select.py")
    try:
        candidates_file = os.environ.get("CANDIDATES")
        if candidates_file:
            with open(candidates_file) as stream:
                candidates = [json.loads(line)["head_sha"] for line in stream if line.strip()]
        else:
            raw = subprocess.run([
                "gh", "api", "repos/{owner}/{repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=100",
                "--jq", ".workflow_runs[].head_sha"], cwd=repo, capture_output=True, text=True,
                check=True, timeout=30).stdout
            candidates = raw.splitlines()
        head = shadow.capture(repo, "git", "rev-parse", "HEAD").strip()
        green = shadow.green_base(repo, head, candidates)
        if not green:
            raise ValueError("no verified green ancestor")
        # Include BOTH the requested range and changes since green, plus dirty
        # files. Unknown untracked files force full just like tracked unknowns.
        merge = shadow.capture(repo, "git", "merge-base", base, "HEAD").strip()
        changes = []
        for start in (green, merge):
            raw = shadow.capture(repo, "git", "diff", "--no-renames", "--name-status", "-z", start).split("\0")
            changes.extend(zip(raw[0:-1:2], raw[1:-1:2]))
        raw = shadow.capture(repo, "git", "ls-files", "--others", "--exclude-standard", "-z")
        changes.extend(("A", p) for p in raw.split("\0") if p)
        metadata = json.loads(shadow.capture(repo, "cargo", "metadata", "--locked", "--offline",
                                             "--format-version", "1", "--all-features", "--no-deps"))
        def workflow_texts(path):
            return shadow.capture(repo, "git", "show", f"{green}:{path}"), (repo / path).read_text()
        packages, reasons, full = shadow.select(repo, metadata, changes, workflow_texts)
        return with_binaries(shadow, metadata, {"full": full, "packages": packages, "reasons": reasons, "base": green})
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        return {"full": True, "packages": [], "reasons": [f"full: {exc}"], "selected_binaries": [], "skipped_binaries": [],
                "binaries_note": "unavailable: selection failed before the workspace was read"}


def area_selection(repo, changes, load_module):
    """The landing check's Rust tests: the changed area's crates only (ov-1856).

    `changes` is the gate's combined diff against the fold base (branch, index, worktree, untracked).
    The full suite, the reverse closure and the browser walks run in CI after landing: on the landing
    branch and on every push to main. A crate this selection misses turns main red, and the red-main
    fix jumps the queue (docs/landing-check.md).
    """
    shadow = load_module("landing_rust_select", repo / "scripts/rust-select.py")
    try:
        metadata = json.loads(shadow.capture(repo, "cargo", "metadata", "--locked", "--offline",
                                             "--format-version", "1", "--all-features", "--no-deps"))
        names, unplaced = shadow.changed_area(repo, metadata, changes)
        narrowed = narrowed_tests(repo, names, changes)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        return {"full": False, "area": True, "packages": [], "selected_binaries": [], "skipped_binaries": [],
                "reasons": [f"changed area unavailable ({exc}); no Rust tests here, CI runs the full suite after landing"],
                "binaries_note": "unavailable: workspace metadata could not be read"}
    reasons = [f"changed area (ov-1856): {', '.join(names) if names else 'no crate'}; "
               "the full suite runs in CI after landing"]
    if unplaced:
        shown = ", ".join(unplaced[:5]) + (f" and {len(unplaced) - 5} more" if len(unplaced) > 5 else "")
        reasons.append(f"in no crate, left to CI: {shown}")
    for name, chosen in narrowed.items():
        reasons.append(f"{name}: {len(chosen['modules'])} changed or dependent module(s) and "
                       f"{len(chosen['tests'])} integration test(s) (ov-1867)"
                       + (f", less {len(chosen['spared'])} test(s) over the time limit, left to CI (ov-1892)"
                          if chosen.get("spared") else ""))
    proposal = with_binaries(shadow, metadata, {"full": False, "area": True, "packages": names, "reasons": reasons,
                                                "narrowed": narrowed})
    for name, chosen in narrowed.items():
        runs = ({f"{name}::it"} if chosen["tests"] else set()) | ({name} if "--lib" in chosen["targets"] else set())
        dropped = {b for b in proposal["selected_binaries"]
                   if b.split("::")[0] == name and b not in runs
                   and not ("::bin/" in b and "--bins" in chosen["targets"])}
        proposal["selected_binaries"] = sorted(set(proposal["selected_binaries"]) - dropped)
        proposal["skipped_binaries"] = sorted(set(proposal["skipped_binaries"]) | dropped)
    return proposal


def narrowed_tests(repo, names, changes):
    """{crate: scripts/landing_area.py's selection} for the changed crates too big to test whole (ov-1867)."""
    if not (Path(repo) / "crates/daemon/src/lib.rs").is_file():
        return {}  # A fixture workspace.
    import landing_area
    return {name: landing_area.select(repo, name, changes, landing_area.test_times(repo, name))
            for name in names if name in landing_area.CRATES}


def with_binaries(shadow, metadata, proposal):
    """Name the test binaries the proposal runs and skips, for the gate's evidence (ov-1278).

    A red main is traced to a skip by reading the last landing's rust-selection.json.
    """
    names = set(proposal["packages"])
    if proposal["full"]:
        names = {p["name"] for p in metadata["packages"] if p["id"] in set(metadata["workspace_members"])}
    run, skipped = shadow.test_binaries(metadata, names)
    return {**proposal, "selected_binaries": run, "skipped_binaries": skipped}


def forced_full(repo, load_module, reason):
    """The whole suite on request (--full-rust), still with every binary named in the evidence."""
    proposal = {"full": True, "packages": [], "reasons": [reason], "selected_binaries": [], "skipped_binaries": [],
                "binaries_note": "unavailable: workspace metadata could not be read"}
    try:
        shadow = load_module("landing_rust_select", repo / "scripts/rust-select.py")
        metadata = json.loads(shadow.capture(repo, "cargo", "metadata", "--locked", "--offline",
                                             "--format-version", "1", "--all-features", "--no-deps"))
        return with_binaries(shadow, metadata, {k: proposal[k] for k in ("full", "packages", "reasons")})
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return proposal


def apply(plans, proposal):
    """Keep features/lints/docs full and narrow only the default-host nextest."""
    for step in plans.get("rust", ()):
        if not step.skip:
            apply_rust("rust", step, proposal)


AREA_ARCHIVE = "test archive: a landing check builds only the changed area's tests; CI runs the full suite after landing (ov-1856)"
# A landing check's build of the runtime binaries in target/, which the web job's builds reuse (ov-1744).
AREA_BUILD = "cargo build --workspace --bins\n"
# With the daemon in the area, one command builds its tests and the binaries they start (ov-1878). Built first and
# apart, the binaries had other features (no dev-dependencies), so store, client, rtc and the daemon compiled twice:
# 109 s against 78 s. The CLI's integration binary is what makes Cargo build `farcooler` here; the filter leaves its
# tests out. `it` is each crate's one integration binary (ov-1884), so the same flag builds the daemon's.
AREA_CLI = ("farcooler-cli", "it")
AREA_NONE = "no crate in the changed area; the build and Clippy still run, and CI runs the full suite after landing (ov-1856)"


def area_together(proposal):
    """nextest's arguments for the area as one build, or None when it takes the workspace's binaries apart."""
    daemon = "farcooler-daemon"
    chosen = proposal.get("narrowed", {}).get(daemon)
    plain = [p for p in proposal["packages"] if p != daemon]
    ids = [i for i in proposal.get("selected_binaries", ()) if i.split("::")[0] in plain]
    # --lib takes every selected crate's, and the daemon's is a minute's compile its own change didn't ask for.
    # farcooler-rtc's tests start turnsrv, a binary of a crate that is not in the area.
    if not chosen or "farcooler-rtc" in plain or ("--lib" not in chosen["targets"] and any("::" not in i for i in ids)):
        return None
    if plain and not ids:
        return None  # the workspace was not read
    tests = {i.split("::")[1] for i in ids if "::" in i and "::bin/" not in i}
    bins = "--bins" in chosen["targets"]
    targets = (["--lib"] if "--lib" in chosen["targets"] else []) \
        + (["--bins"] if bins or any("::bin/" in i for i in ids) else []) \
        + [word for test in sorted({*tests, AREA_CLI[1]}) for word in ("--test", test)]
    # The narrowed filter names which of the daemon's integration modules run.
    kinds = ["kind(lib)", *(["kind(bin)"] if bins else []), "kind(test)"]
    terms = [f"package(={p})" for p in plain] + [f"(package(={daemon}) & ({' | '.join(kinds)}) & ({chosen['filter']}))"]
    packages = [word for p in sorted({*plain, daemon, AREA_CLI[0]}) for word in ("-p", p)]
    return shlex.join([*packages, *targets, "-E", " | ".join(terms)])


def build_apart(steps):
    """The Rust steps with the area's one nextest command in two: a step that builds its tests, then the one that runs
    them (ov-1892). A test run holds half the CPU budget from its start, and lent none of it to its own compilers."""
    apart = []
    for step in steps:
        head, run, rest = step.run.rstrip("\n").rpartition("cargo nextest run ")
        arguments = rest.partition(" --no-tests=warn ")[2]
        if not step.skip and run and head.count("cargo nextest run ") == 0 and f" -p {AREA_CLI[0]} " in f" {arguments}":
            build = copy.copy(step)
            build.name = "Build the changed area's tests (local)"
            # The same crates and targets, so the run after it finds every unit fresh. The filter picks tests, not targets.
            build.run = f"cargo nextest run --no-run {arguments.partition(' -E ')[0]}\n"
            apart.append(build)
        apart.append(step)
    return apart


def builds_the_area(step):
    """Whether the step leaves the area's units in target/ for the web job's builds (ov-1744)."""
    return not step.skip and (AREA_BUILD in step.run or f" -p {AREA_CLI[0]} " in step.run)


def apply_rust(job, step, proposal):
    """Narrow the default-host nextest step to the selected packages (ov-1268).

    Shared by the landing gate and the plain lane gate. Features, lints and
    doctests stay full, and CI on main always runs the whole suite.

    A landing check's proposal is the changed area (area_selection, ov-1856): no test archive,
    which compiled every test binary in the workspace (360 s median, reports/ov-1849.md); the
    runtime binaries are built, then nextest builds and runs only the selected crates' tests.
    """
    if job == "rust" and proposal.get("area") and step.name == "Rust test archive (local)":
        step.skip = AREA_ARCHIVE
        return
    if job == "rust" and proposal.get("area") and step.run.strip() == "cargo test --workspace --doc" and area_together(proposal):
        # The crates the tests just built; the rest of the workspace would compile for no doctest of the change's.
        packages = sorted({*proposal["packages"], AREA_CLI[0]})
        step.run = f"cargo test {' '.join(f'-p {p}' for p in packages)} --doc\n"
        return
    if job == "rust" and step.name == "Full Rust workspace (local)":
        wrappers = "./scripts/test-leak-check.py -- ./scripts/tmux-leak-check.py -- "
        tail = "cargo nextest run --profile gate --no-fail-fast --archive-file "
        # CI wraps the run in the flaky-test quarantine runner (ov-1229);
        # the local run is the unpartitioned archive run (ov-1210), after
        # a line or two that link the channel aliases the tests spawn.
        lines = step.run.rstrip().split("\n")
        command = lines[-1]
        # The gate (not CI on main) also reruns what failed once, alone (ov-1285).
        rerun = "python3 scripts/gate-flaky.py run -- "
        if not (command.startswith(wrappers + tail)
                or command.startswith(wrappers + "python3 scripts/quarantine.py run -- " + tail)
                or command.startswith(wrappers + rerun + "python3 scripts/quarantine.py run -- " + tail)):
            raise ValueError("Rust CI command changed; refusing to narrow an unknown shape")
        if proposal.get("area"):
            if not proposal["packages"]:
                step.skip = AREA_NONE
                return
            head, _sep, _archive = command.partition(" --archive-file ")
            narrowed = proposal.get("narrowed", {})
            together = area_together(proposal)
            if together:
                step.run = "\n".join([*lines[:-1], f"{head} --no-tests=warn {together}"]) + "\n"
                return
            runs = [" ".join(f"-p {shlex.quote(p)}" for p in proposal["packages"] if p not in narrowed)]
            runs += [shlex.join(["-p", name, *chosen["targets"], "-E", chosen["filter"]])
                     for name, chosen in sorted(narrowed.items())]
            # CI's step builds the binaries before its aliases point at them; the archive did that here (ov-1724).
            lines[:-1] = [AREA_BUILD.strip()] + lines[:-1]
            # A crate in the area may have no tests of its own; that is not a failure here.
            lines[-1:] = [f"{head} --no-tests=warn {packages}" for packages in runs if packages]
            step.run = "\n".join(lines) + "\n"
            return
        if not proposal["full"]:
            expression = " or ".join(f"package(={p})" for p in proposal["packages"])
            if not expression:
                step.skip = "no Rust test input changed (docs and non-Rust files only); CI on main runs the full suite"
                return
            lines[-1] = command + " -E " + shlex.quote(expression)
            step.run = "\n".join(lines) + "\n"


def families(chosen):
    groups = {}
    for job in chosen:
        groups.setdefault(job, []).append(job)
    # Start the long critical paths first; light checks use the first freed
    # worker instead of delaying every heavy family by the wire suite.
    priority = {"rust": 0, "rust-lints": 2}
    return [jobs for family, jobs in sorted(groups.items(), key=lambda item: priority.get(item[0], 4))]


def clippy_steps(steps):
    return [step for step in steps if step.run.lstrip().startswith("cargo clippy ")]


def beside_tests(steps):
    """CI Rust steps that use nothing the archive run makes: (lints, feature tests) (ov-1656).

    Lints are Clippy, CI's feature-variant `cargo check`s, the Apple check
    (scripts/apple-check.sh, ov-1833, which picks its own target); feature tests are the `cargo nextest run --features`
    lines. Each group gets a target of its own (beside_target). Together they
    took about eight minutes of the serial Rust job ahead of its archive.
    """
    def first(step):
        return step.run.lstrip()
    lints = [s for s in steps if first(s).startswith(("cargo clippy ", "cargo check "))
             or first(s) == "./scripts/apple-check.sh\n"]
    features = [s for s in steps if first(s).startswith("cargo nextest run ") and " --features " in s.run]
    return lints, features


def wasm_checks(steps):
    """The web job's `cargo check --target wasm32-unknown-unknown` steps (ov-1850).

    The client core's browser build is checked, not built: nothing after it in
    the web job reads what it compiles. At the head of the web job it took 404 s
    (median, cold every gate: no seeded wasm32 dependencies) and made the web
    job the critical path of every full landing check (reports/ov-1849.md). It
    runs as a family of its own, `web-wasm`, beside the others; a failure still
    fails the gate, and under --fail-fast stops the others as any family does.
    """
    return [s for s in steps if not s.skip and s.run.lstrip().startswith("cargo check ")
            and "--target wasm32-unknown-unknown" in s.run]


# Lints run at this niceness: they are off the Rust plan's critical path (the
# archive build, then its test run), and at full priority they took the CPU
# those needed. The tests are timing-heavy: with Clippy and the other families
# beside them their summed durations grew from 4,156 s to 6,986 s (ov-1656).
LINT_NICE = 10


def beside_target(repo, name):
    """A target of its own under target/, kept warm across gates with target/ (ov-1656).

    rust-features: feature tests build their package's binaries, and Cargo
    copies those to target/debug. The archive run executes target/debug/farcoolerd,
    so a tailcat-helper farcoolerd there would replace it mid-run.
    rust-lints: Clippy and `cargo check` share only build scripts and proc
    macros with the test-profile archive build, and in the main target they
    queue for its Cargo lock, so they could only run before the archive
    (delaying it) or after it, beside the timed tests. Sharing was tried and
    not shown to make the gate faster (ov-1744).
    """
    base = os.environ.get("CARGO_TARGET_DIR") or "target"
    return str((Path(repo) / base) / name)


# CI's web jobs (lane-gate WEB_CI_JOBS), which the local landing also runs side
# by side (ov-1726). Serial, they took 17 minutes on carson. Two of the jobs are
# split again, because each alone ran about as long as the 7 minutes the whole
# web part is held to: web-sleep is walk-reconnect's sleep out of web-walks. Two more for the browser checks, which mostly wait (ov-1878):
# web-glacier is web-tests' three, and web-pages the second half of web-browser-checks.
WEB_FAMILIES = ("web-tests", "web-glacier", "web-bundles", "web-browser-checks", "web-pages",
                "web-walks", "web-sleep", "web-workday")
WEB_PAGES = ("walk-join.mjs page", "walk-ticket.mjs page")
# These read the dist/ or the wasm module web-bundles writes, as CI's `needs` says.
AFTER_BUNDLES = ("web-browser-checks", "web-pages", "web-walks", "web-sleep", "web-workday")
BUILD_CACHE_MAX_GB = 8


# A line that only builds. A step may build and then walk, so it is the line that gives way.
BUILD_LINE = re.compile(r"^([ \t]*)(?=cargo (?:build|check) |(?:\.\./\.\./)?crates/web/test-module\.sh )", re.M)


def nice_builds(run):
    """`run` with its builds at LINT_NICE (ov-1726).

    The web families put builds beside tests with time limits of their own,
    which CI runs on separate machines: the relay's tests have limits of vitest's."""
    return BUILD_LINE.sub(rf"\1nice -n {LINT_NICE} ", run)


def web_families(steps):
    """(setup, {family: steps}) for the web plan, every step in exactly one.

    Setup is what all families need first: the Cargo fetch, and the one
    `npm ci` in services/web, which CI's other jobs each repeat and the local
    plan runs once, in web-tests. A step keeps its place within its family."""
    setup, families_ = [], {name: [] for name in WEB_FAMILIES}
    for step in steps:
        ci = getattr(step, "ci", None)
        shared = ci == "web-tests" and step.run.strip() == "npm ci"
        if ci == "web-stories":  # its own job in CI (ov-2015); here it is one of web-glacier's
            ci = "web-tests"
        if ci == "web-stable":  # its own job in CI (ov-1966); it writes the dist/ the canary build then replaces
            ci = "web-bundles"
        if ci == "web-tests" and "node test/browser/" in step.run and "--self-test" not in step.run:
            ci = "web-glacier"
        if ci == "web-browser-checks" and any(name in step.run for name in WEB_PAGES):
            ci = "web-pages"
        if ci == "web-walks" and "walk-reconnect.mjs daemon" in step.run:
            ci = "web-sleep"
        (setup if shared or ci not in families_ else families_[ci]).append(step)
    return setup, {name: own for name, own in families_.items() if own}


def build_cache_root():
    """Where wasm and walk builds outlive a landing's worktree. FARCOOLER_GATE_CACHE=off turns it off."""
    chosen = os.environ.get("FARCOOLER_GATE_CACHE")
    if chosen == "off":
        return None
    if chosen:
        return Path(chosen)
    return Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "farcooler-gate"


@contextlib.contextmanager
def build_cache_lock(root):
    """Yields `root` while this process holds the cache's own lock, else None.

    The heavy lock is no proof of sole use: the engine pauses builders for a
    landing and the gate passes a stopped holder, whose cargo still holds its
    flock on the cached target, and a script/heavy child can carry
    HEAVY_LOCK_HELD without the lock (ov-1845). So the cache has a lock of its
    own, taken without waiting. Whoever can't take it builds in its own worktree
    and never waits on, or prunes, a target another gate or a paused builder
    is using (ov-1726)."""
    if root is None:
        yield None
        return
    import fcntl
    root = Path(root)
    try:
        root.mkdir(parents=True, exist_ok=True)
        fd = os.open(root / ".lock", os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        yield None
        return
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print(f"lane-gate: build cache {root} is in use; building in this checkout's own targets", flush=True)
            yield None
            return
        yield root
    finally:
        os.close(fd)  # closing drops the flock


def cached_target(step):
    """The name of the cached target a step builds in, or None.

    The two wasm builds; the fake daemon, the steps that run it and crates/web's
    own tests; the canary farcooler and farcoolerd the workday walks run, which
    were most of that family's six minutes; and web-native, the three host builds
    of the client and daemon, which would otherwise queue behind the Rust job for
    target/'s Cargo lock. Those (`npm test` builds plan_view_bin, then the
    work view check) compile the same crates, so one target compiles them once."""
    if getattr(step, "shares_target", False):
        return None  # built in the archive's target on purpose (ov-1744)
    run = step.run.lstrip()
    if run.startswith(WALK_TARGET):
        return "web-walks"
    if ("--example fake_daemon" in run or "examples/fake_daemon" in run
            or (run.startswith("cargo test ") and "crates/web/Cargo.toml" in run)):
        return "fake-daemon"
    if ("--example work_view_bin" in run
            or (getattr(step, "ci", None) == "web-tests" and is_web_npm_test(run))):
        return "web-native"
    if run.startswith("cargo check ") and "--target wasm32-unknown-unknown" in run:
        return "wasm-check"
    return "wasm-module" if "crates/web/test-module.sh" in run else None


def local_packages(repo):
    """This repository's own crates: the Cargo.lock entries with no registry or git source."""
    names = set()
    for lock in ("Cargo.lock", "crates/web/Cargo.lock"):
        path = Path(repo) / lock
        if not path.is_file():
            continue
        for block in path.read_text().split("[[package]]")[1:]:
            name = re.search(r'^name = "([^"]+)"', block, re.M)
            if name and not re.search(r"^source = ", block, re.M):
                names.add(name[1])
    return names


def prepare_build_cache(repo, target, max_gb=BUILD_CACHE_MAX_GB):
    """Keep third-party outputs only, as CI's rust-cache does.

    Cargo judges a path crate fresh by file times, so another worktree's output
    could pass for this one's. Without their fingerprints this repository's
    crates are always compiled from the checkout being gated. Registry crates
    are fixed by version, and Cargo keys them on toolchain and flags itself."""
    target = Path(target)
    if target.is_dir():
        size = subprocess.run(["du", "-sk", str(target)], capture_output=True, text=True).stdout.split()
        if size and int(size[0]) > max_gb * 1024 * 1024:
            shutil.rmtree(target, ignore_errors=True)
    names = local_packages(repo)
    # Cargo keeps a unit as build/<package>/<hash>/ (1.100, carson's), or as
    # .fingerprint/<package>-<hash>/ beside build/<package>-<hash>/ (older).
    for kind in ("build", ".fingerprint"):
        for pattern in (f"*/{kind}/*", f"*/*/{kind}/*"):
            for unit in target.glob(pattern):
                if unit.name in names or re.sub(r"-[0-9a-f]{16}$", "", unit.name) in names:
                    shutil.rmtree(unit)
    target.mkdir(parents=True, exist_ok=True)


def build_ahead(steps):
    """The workday family, with its binaries built before the step that walks them.

    That step builds and then walks, so it waits for web-bundles with its build
    still to do. The added step runs only its `cargo build` lines, which reads
    nothing the bundles write; the walk's own lines then find them built."""
    for i, step in enumerate(steps):
        if step.skip or not step.run.startswith(WALK_TARGET) or getattr(step, "shares_target", False):
            continue
        builds = [line for line in step.run[len(WALK_TARGET):].splitlines()
                  if line.startswith("cargo build ") and not line.endswith("\\")]
        if builds:
            ahead = copy.copy(step)
            ahead.name = "workday binaries, built beside the bundles (local)"
            ahead.run = WALK_TARGET + "".join(line + "\n" for line in builds)
            return [*steps[:i], ahead, *steps[i:]]
    return steps


# While another family runs, the next one waits this long after the last start,
# so the load read has had time to show it. Without it every family that waited
# was let in on the same reading, and four browser suites started together.
# Five seconds, not fifteen: nine families at fifteen put the last two minutes in (ov-1878). Their builds share
# one job pool, and what a browser check adds to the load is mostly its start.
ADMIT_GAP_SECONDS = 5
# Who goes first when several wait: web-bundles, which four families read, then
# the longest. In the order their threads woke, web-bundles started 60 s in and
# the web part took 448 s warm.
ADMIT_ORDER = ("web-bundles", "web-tests", "web-workday", "web-walks", "web-sleep",
               "web-browser-checks", "web-pages", "web-glacier")


def shared_jobs(folder, jobs):
    """(MAKEFLAGS, fd): one GNU make jobserver for every web build (ov-1726).

    Each family's Cargo would otherwise run `jobs` compilers of its own. With
    one pool they run `jobs` between them, plus the one each Cargo always has.
    The tokens live in a FIFO, which lasts while `fd` is open."""
    fifo = Path(folder) / "web-jobserver"
    os.mkfifo(fifo)
    fd = os.open(fifo, os.O_RDWR)
    os.write(fd, b"+" * jobs)
    return f"-j --jobserver-auth=fifo:{fifo}", fd


def own_daemon_build(families_):
    """web-sleep builds the fake daemon for itself: web-walks' build line again.

    Cargo's lock on the shared target makes the later one wait for the first
    and then find it built."""
    builds = [step for step in families_.get("web-walks", ()) if not step.skip
              and step.run.startswith("cargo build ") and "--example fake_daemon" in step.run]
    if builds and any(not step.skip for step in families_.get("web-sleep", ())):
        families_["web-sleep"] = [copy.copy(builds[0]), *families_["web-sleep"]]


def run_web(plans, repo, tmp, ctx, logdir, args, run_one_job, relay_done):
    """The web job as CI's families, side by side. (failed, rows)."""
    setup, families_ = web_families(plans["web"])
    own_daemon_build(families_)
    job_tmp = tmp / "web"
    job_tmp.mkdir()
    rows, exported = [], {}
    started = time.monotonic()
    cache = getattr(args, "build_cache", None)

    def one(name, steps, own_rows, settings):
        try:
            return run_one_job(name, {name: steps}, own_rows, repo, job_tmp, ctx, logdir, settings)
        except Exception as exc:
            own_rows.append((name, "family runner", f"FAIL: {type(exc).__name__}: {exc}", "", ""))
            return True

    failed = False
    if setup:
        settings = copy.copy(args)
        settings.export_env = exported
        failed = one("web", [copy.copy(step) for step in setup], rows, settings)
    if failed and args.stop_event:
        args.stop_event.set()
        return failed, rows

    # The walk steps are copies of the plan's, made before any gets a family's settings.
    families_ = {name: [copy.copy(step) for step in steps] for name, steps in families_.items()}
    # With a machine budget (ov-1887) each step gets that one's jobserver as it starts, shared by every family.
    makeflags, jobserver = (None, None) if getattr(args, "budget", None) else shared_jobs(job_tmp, machine_limits.build_jobs())
    prepared = set()
    for name, steps in families_.items():
        families_[name] = [copy.copy(step) for step in build_ahead(steps)]
        for step in families_[name]:
            step.job, step.github = name, "-" + name
            step.nice_builds = True
            if makeflags:
                step.env = {**step.env, "MAKEFLAGS": makeflags}
            kind = cached_target(step)
            if cache and kind and not step.skip:
                if kind not in prepared:
                    prepared.add(kind)
                    prepare_build_cache(repo, Path(cache) / kind)
                # The walk steps add /web-walks to it themselves (WALK_TARGET).
                target = Path(cache) if kind == "web-walks" else Path(cache) / kind
                step.env = {**step.env, "CARGO_TARGET_DIR": str(target)}

    if cache:
        import landing_reach
        kept = landing_reach.reuse([step for steps in families_.values() for step in steps], repo, cache)
        rows.append(("landing", "web builds kept from an earlier check", ", ".join(kept) or "none", "", ""))
    done = {name: threading.Event() for name in families_}
    results = {name: (False, []) for name in families_}
    running, admission = [0], threading.Condition()
    limit = getattr(args, "web_load_limit", None)
    last = [float("-inf")]
    # Everyone is in line before any thread starts, so the first in is the first in ADMIT_ORDER.
    # A family with nothing to run takes no turn: three of them held the others back 45 s (ov-1878).
    idle = {name for name, steps in families_.items() if all(step.skip for step in steps)}
    waiting = {ADMIT_ORDER.index(name) for name in families_ if name not in idle}

    def enter(name):
        rank = ADMIT_ORDER.index(name)
        with admission:
            waiting.add(rank)
            # One family always runs; another starts only under the limit.
            while limit is not None:
                early = last[0] + ADMIT_GAP_SECONDS - time.monotonic() if running[0] else 0
                if rank == min(waiting) and early <= 0 and (not running[0] or os.getloadavg()[0] < limit):
                    break
                admission.wait(early if early > 0 else 5)
            waiting.discard(rank)
            running[0] += 1
            last[0] = time.monotonic()
            admission.notify_all()

    def leave():
        with admission:
            running[0] -= 1
            admission.notify_all()

    def after(name, *events, why=lambda: None):
        """A step's `wait`: its family gives up its place until `events`, then says why to skip, if at all."""
        def wait():
            if not all(event.is_set() for event in events):
                leave()
                for event in events:
                    event.wait()
                enter(name)
            return why()
        return wait

    def bundles_failed():
        return "web-bundles failed, so what this reads was not built" if results["web-bundles"][0] else None

    for name, steps in families_.items():
        for step in steps:
            waits = []
            # A step that only compiles reads nothing web-bundles writes.
            lines = step.run.removeprefix(WALK_TARGET).strip().splitlines()
            builds_only = all(line.startswith("cargo build ") and not line.endswith("\\") for line in lines)
            # Of web-pages, only those handed the module's folder.
            reads = name in AFTER_BUNDLES and (name != "web-pages" or "WEB_WASM_DIR" in step.env)
            if reads and "web-bundles" in done and not builds_only:
                waits.append(after(name, done["web-bundles"], why=bundles_failed))
            # The connect walk runs `npm ci` in services/relay, which would
            # empty node_modules under the relay family's tests.
            if "connect-walk.mjs" in step.run:
                waits.append(after(name, relay_done))
            if waits:
                step.wait = lambda waits=waits: next(filter(None, [wait() for wait in waits]), None)

    def worker(name):
        own_rows, bad = [], False
        try:
            if name not in idle:
                enter(name)
            try:
                if not (args.stop_event and args.stop_event.is_set()):
                    settings = copy.copy(args)
                    settings.import_env = exported
                    bad = one(name, families_[name], own_rows, settings)
            finally:
                if name not in idle:
                    leave()
            if bad and args.stop_event:
                args.stop_event.set()
        finally:
            results[name] = (bad, own_rows)
            done[name].set()

    with ThreadPoolExecutor(max_workers=max(1, len(families_))) as pool:
        for future in [pool.submit(worker, name) for name in families_]:
            future.result()
    if jobserver is not None:
        os.close(jobserver)
    for name in families_:
        bad, own_rows = results[name]
        rows.extend(own_rows)
        failed = bad or failed
    rows.append(("landing", "web families wall time", "FAIL" if failed else "pass",
                 f"{time.monotonic() - started:.2f}", ""))
    return failed, rows


# The web job's builds in the gate's target, widened to the archive's package
# selection. Cargo resolves features over the packages selected, so `-p` alone
# built the daemon's dependency tree a second time (ov-1744). Only --lib and one
# --example are built: neither writes the binaries the running tests spawn.
WEB_ARCHIVE_BUILDS = (
    ("-p farcooler-client --example work_view_bin", "--workspace --example work_view_bin"),
)
# The third is a hook inside `npm test` (services/web/package.json, pretest:needs),
# which takes its package selection from this variable.
WEB_PLAN_VIEW_SELECT = "FARCOOLER_PLAN_VIEW_SELECT"


def is_archive_build(step):
    return step.run.lstrip().startswith("./scripts/rust-archive.sh ")


def is_web_npm_test(run):
    """`npm test`, alone or under gate-flaky.py's wrapper (ov-1807)."""
    words = run.split()
    return words[-2:] == ["npm", "test"] and (len(words) == 2 or "gate-flaky.py" in run)


def web_shares_archive_build(steps, profile):
    """The web job's builds in target/, made to reuse what the archive build compiled (ov-1744).

    Also what a landing check's `cargo build --workspace --bins` compiled, with `profile` empty: measured
    after that build and the area's nextest, the three builds compiled 41 units in 118 s, against 86 units
    in 165 s narrow (reports/ov-1744). Narrow, work_view_bin resolved other features and rebuilt 56."""
    for step in steps:
        run = step.run
        for narrow, wide in WEB_ARCHIVE_BUILDS:
            run = run.replace(narrow, wide)
        if run != step.run:
            step.run, step.env, step.shares_target = run, {**step.env, **profile}, True
        elif is_web_npm_test(run):
            step.env = {**step.env, **profile, WEB_PLAN_VIEW_SELECT: "--workspace"}
            step.shares_target = True


# The browser walks' canary farcoolerd, farcooler and workday runner (ci.yml's web-workday job) build
# in target/web-walks, so they never replace the binaries the Rust tests spawn. Built there cold, at the
# end of the web job, the gate's longest, they compiled every dependency the archive build had just
# compiled, and the workspace twice over: two narrow commands resolved two feature sets (ov-1744).
# They now build on a thread of their own (WALKS_JOB) that starts when the archive build ends and runs
# beside the Rust tests, off both the Rust job's path and the web job's. Their target is seeded from the
# archive's units (scripts/seed_target.py), and one command selecting the archive's packages
# (--workspace, with an example for the dev-dependencies) resolves the archive's features, so only the
# crates the canary channel changes compile again. The walk then runs that same command, which finds
# nothing to build, or waits on Cargo's lock for the thread to finish.
WALK_TARGET = 'export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$GITHUB_WORKSPACE/target}/web-walks"\n'
WALK_BUILDS = (
    "cargo build --locked --manifest-path ../../Cargo.toml -p farcooler-daemon --bin farcoolerd --example web_workday_runner\n",
    "cargo build --locked --manifest-path ../../Cargo.toml -p farcooler-cli --bin farcooler\n",
)
WALK_BUILD = ("cargo build --locked --manifest-path ../../Cargo.toml --workspace"
              " --bin farcoolerd --bin farcooler --example web_workday_runner\n")
WALK_SEED = ('python3 "$GITHUB_WORKSPACE/scripts/seed_target.py" "${CARGO_TARGET_DIR:-$GITHUB_WORKSPACE/target}"'
             ' "${CARGO_TARGET_DIR:-$GITHUB_WORKSPACE/target}/web-walks"\n')


WALKS_JOB = "rust-walks"


def walks_build_after_the_archive(plans, archive, profile):
    """Build the browser walks' binaries on their own thread once the archive build ends (ov-1744).

    Adds plans[WALKS_JOB] and returns its one step, or None when the gate runs no walks."""
    import copy
    walk = next((s for s in plans["web"] if not s.skip and s.run.startswith(WALK_TARGET)
                 and WALK_BUILDS[0] in s.run), None)
    if walk is None:
        return None
    for narrow in WALK_BUILDS:
        walk.run = walk.run.replace(narrow, WALK_BUILD)
    walk.env = {**walk.env, **profile}
    walk.shares_target = True  # the thread below builds in the seeded target; the family only walks
    build = copy.copy(archive)
    build.job, build.name = WALKS_JOB, "Browser walks' canary binaries (local)"
    build.run = WALK_SEED + WALK_TARGET + WALK_BUILD
    build.cwd, build.env = walk.cwd, dict(walk.env)
    build.after, build.done, build.passed = archive, None, None
    archive.done = threading.Event()
    plans[WALKS_JOB] = [build]
    return build


def step_ended(step, passed):
    """Tell the steps waiting on `step` that it ended, and whether it passed (ov-1744)."""
    done = getattr(step, "done", None)
    if done is not None and not done.is_set():
        step.passed = passed
        done.set()


def wait_for_step(step, stop_event, poll=1):
    """Wait for `step` to end. False when the gate stopped first."""
    while not step.done.wait(poll):
        if stop_event and stop_event.is_set():
            return False
    return True


def unshare_archive_profile(steps):
    """Give the Rust steps back their own CARGO_PROFILE_* when the archive does not run (ov-1744).

    The archive's profile (symbols stripped) is shared so that the doc tests and the
    web job's builds reuse its units. A landing check skips the archive (ov-1856):
    with nothing to share, the area's build and tests keep ci.yml's Rust profile,
    the one the web job's own builds use too, as on main.
    """
    for step in steps:
        for key, value in (getattr(step, "unshared", None) or {}).items():
            step.env = {k: v for k, v in step.env.items() if k != key}
            if value is not None:
                step.env[key] = value
        step.unshared = None


def run(chosen, plans, rows, repo, tmp, ctx, logdir, args, run_one_job):
    """Bounded parallel families, ordered steps, deterministic complete results."""
    import copy
    import gate_self_tests
    args = copy.copy(args)
    args.stop_event = threading.Event() if getattr(args, "fail_fast", False) else None
    stopped = args.stop_event.is_set if args.stop_event else lambda: False
    relay_done = threading.Event()
    if "relay" not in chosen:
        relay_done.set()
    def worker(jobs):
        own_rows = []
        failed = False
        for job in jobs:
            if args.stop_event and args.stop_event.is_set():
                break
            job_tmp = tmp / job
            job_tmp.mkdir()
            try:
                with gate_self_tests.place(next(iter(plans.get(job, ())), None), stopped) as admitted:
                    if admitted:
                        failed = run_one_job(job, plans, own_rows, repo, job_tmp, ctx, logdir, args) or failed
            except Exception as exc:
                own_rows.append((job, "family runner", f"FAIL: {type(exc).__name__}: {exc}", "", ""))
                failed = True
            finally:
                # A step that never ran (an earlier one failed) must not be waited for.
                for step in plans.get(job, ()):
                    step_ended(step, False)
            if failed and args.stop_event:
                args.stop_event.set()
        if "relay" in jobs:
            relay_done.set()
        return failed, own_rows

    # The archive build and the full test run after it set the Rust plan's
    # length. Clippy, the feature checks and tests never read the archive or
    # the PATH its setup exports, so they run on their own threads rather than
    # family workers, from the start, each group in a target of its own so none
    # waits on the archive's Cargo lock (ov-1656). Lints run niced (LINT_NICE).
    # Before, all of them ran or held the Cargo lock ahead of the archive and
    # the plan took 24-27 minutes end to end.
    chosen, plans = list(chosen), dict(plans)
    # The gate's own self-tests leave their jobs first and run beside them (ov-1876).
    # Their places are outside `tmp`: at_job_temp rewrites a path under it to the job's own.
    places = tempfile.TemporaryDirectory(prefix="gate-self-tests-", dir=os.environ.get("FARCOOLER_SCRATCH") or None)
    self_tests = gate_self_tests.take(plans, chosen, gate_self_tests.make_slots(Path(places.name) / "places"))
    plans.update(self_tests)
    beside = list(self_tests)
    # Only an archive build that runs has units and a profile to share (ov-1744).
    # A landing check skips it (ov-1856) and builds the area's binaries with
    # `cargo build --workspace --bins` instead: the Rust steps keep ci.yml's
    # profile, and the web builds still select --workspace to reuse that build.
    archive, shared = None, None
    if "rust" in chosen:
        archive = next((s for s in plans["rust"] if is_archive_build(s)), None)
        if archive is not None and archive.skip:
            plans["rust"] = [copy.copy(s) for s in plans["rust"]]
            unshare_archive_profile(plans["rust"])
            archive = None
        if archive is not None:
            shared = {k: v for k, v in archive.env.items() if k.startswith("CARGO_PROFILE_")}
        elif any(builds_the_area(s) for s in plans["rust"]):
            shared = {}
    if "rust" in chosen:
        lints, features = beside_tests(plans["rust"])
        # apple-check.sh has a target of its own (target/apple-check), so it need not wait for Clippy (ov-1878).
        apple = [s for s in lints if s.run.strip() == APPLE_CHECK and not s.skip]
        for job, steps in (("rust-features", features), ("rust-lints", [s for s in lints if s not in apple]),
                           ("rust-apple", apple)):
            if not steps:
                continue
            plans[job] = [copy.copy(step) for step in steps]
            for step in plans[job]:
                step.job = job
                if step.run.lstrip().startswith("cargo "):
                    step.env = {**step.env, "CARGO_TARGET_DIR": beside_target(getattr(args, "build_tree", None) or repo, job)}
                if job in ("rust-lints", "rust-apple"):
                    step.nice = LINT_NICE
            beside.append(job)
        plans["rust"] = [s for s in plans["rust"] if s not in lints + features]
    if "web" in chosen:
        # Its own target: in the web job's it would hold that target's Cargo
        # lock while the web steps after it wait to build. Niced like the
        # lints: once it leaves the web job, the Rust job's archive and test
        # run are the critical path (ov-1850).
        wasm = wasm_checks(plans["web"])
        if wasm:
            plans["web-wasm"] = [copy.copy(step) for step in wasm]
            target = beside_target(repo, "web-wasm")
            cache = getattr(args, "build_cache", None)
            if cache:  # third-party wasm32 units kept across gates, as for the other web builds (ov-1726)
                prepare_build_cache(repo, Path(cache) / "wasm-check")
                target = str(Path(cache) / "wasm-check")
            for step in plans["web-wasm"]:
                step.job = "web-wasm"
                step.env = {**step.env, "CARGO_TARGET_DIR": target}
                step.nice = LINT_NICE
            beside.append("web-wasm")
            plans["web"] = [s for s in plans["web"] if s not in wasm]
    if shared is not None and "web" in chosen:
        plans["web"] = [copy.copy(s) for s in plans["web"]]
        web_shares_archive_build(plans["web"], shared)
        if archive is not None and walks_build_after_the_archive(plans, archive, shared):
            beside.append(WALKS_JOB)
    # Web has families and threads of its own (run_web), so it holds no worker.
    split_web = "web" in chosen and any(getattr(s, "ci", None) in WEB_FAMILIES for s in plans["web"])
    pooled = [job for job in chosen if not (split_web and job == "web")]
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=args.workers) as pool, \
            ThreadPoolExecutor(max_workers=len(beside) + 1) as threads:
        tests_done = []
        futures = [pool.submit(worker, jobs) for jobs in families(pooled)]
        for job in beside:
            futures.append(threads.submit(worker, [job]))
            if job in self_tests:
                futures[-1].add_done_callback(lambda _: tests_done.append(time.monotonic() - started))
        if split_web:
            futures.append(threads.submit(run_web, plans, repo, tmp, ctx, logdir, args, run_one_job, relay_done))
        failed = False
        for future in futures:
            bad, job_rows = future.result()
            rows.extend(job_rows)
            failed = bad or failed
    places.cleanup()
    if self_tests:
        rows.append(("landing", f"gate self-tests wall time, {gate_self_tests.WORKERS} at once", "", f"{max(tests_done):.2f}", ""))
    rows.append(("landing", "parallel families wall time", "FAIL" if failed else "pass",
                 f"{time.monotonic() - started:.2f}", ""))
    return failed
