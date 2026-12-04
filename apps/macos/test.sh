#!/bin/bash
# Run the Mac app's tests against freshly built Rust cores.
#
#   apps/macos/test.sh [swift test arguments]     e.g.  --filter CeremonyTests
#
# Package.swift links `target/release/libfarcooler_vt.a` and
# `libfarcooler_client.a`, and SwiftPM cannot build a Rust crate. A bare
# `swift test` therefore links whatever is sitting there: nothing in a fresh
# worktree, and in an old one a library from before the last change to
# crates/vt or crates/client, which fails to link on a missing symbol and
# sends you off to borrow another checkout's build (ov-134). build-vt.sh runs
# `cargo build`, which is a no-op when nothing changed and a rebuild when
# anything did, so running it first makes the library the tests link the one
# the sources describe. The `swift test` that follows relinks, because
# SwiftPM tracks the library file it links.
#
# The real-CLI tests (ov-199, ov-207) also run the `farcooler` CLI and start a
# scratch `farcoolerd` from target/debug, and no library build makes either.
# Without `cargo build --bins` they ran against whatever binaries an older
# checkout left, a stale daemon included, and passed or failed on its
# behaviour rather than this tree's (ov-288).
#
# build-app.sh does the same for the bundle, so nothing else needs the step.
set -euo pipefail

cd "$(dirname "$0")"

log="$(mktemp -t farcooler-test-vt)"
trap 'rm -f "$log"' EXIT
case "${FARCOOLER_MAC_TEST_UNIFIED_RUST:-0}" in
  0)
    ./build-vt.sh >"$log" 2>&1 || { cat "$log" >&2; echo "test.sh: the Rust cores did not build" >&2; exit 1; }
    export PATH="$HOME/.cargo/bin:$PATH"
    (cd ../.. && cargo build --bins) >"$log" 2>&1 || { cat "$log" >&2; echo "test.sh: the CLI and daemon did not build" >&2; exit 1; }
    ;;
  1)
    ./build-test-native.sh >"$log" 2>&1 || { cat "$log" >&2; echo "test.sh: the native test targets did not build" >&2; exit 1; }
    # Keep Cargo's no-op/rebuild timing visible in CI.
    tail -n 1 "$log"
    ;;
  *) echo "FARCOOLER_MAC_TEST_UNIFIED_RUST must be 0 or 1" >&2; exit 2 ;;
esac

# CI runs both Swift suites against the native artifacts prepared above.
if [ "${FARCOOLER_MAC_TEST_AGENTKIT:-0}" = 1 ]; then
  (cd ../.. && ./scripts/swift-test-guard.sh apps/shared/AgentKit/test-floor.txt -- ./scripts/test-leak-check.py -- swift test --package-path apps/shared/AgentKit)
fi

# Run at most 20 Mac tests at once (ov-1521, ov-1609). Swift Testing otherwise
# starts nearly all ~1,900 together, and the @MainActor ones queue on the one
# main thread: every test's body, and so its time limit, then includes all the
# others' work. A stalled-read test that waits 50 ms ran 7.5 s of body unlimited
# and 1.6 s at 20, the whole run no slower (64 s and 65 s); on a loaded CI
# runner it ran past its 2-minute limit. Waiting for one of the 20 places is
# outside a time limit: a probe at width 1 passed 1-minute limits across a
# 126 s run.
export SWT_EXPERIMENTAL_MAXIMUM_PARALLELIZATION_WIDTH="${SWT_EXPERIMENTAL_MAXIMUM_PARALLELIZATION_WIDTH:-20}"

# Under the tmux leak check (ov-207): the real-CLI tests start scratch
# daemons, each with a tmux server that `daemon stop` leaves running, and a
# test that forgets to end one fails the run here rather than leaving a
# server and a shell behind (`ScratchDaemon.stop`).
#
# And under the early-exit guard (ov-324): a test that exits the process ends
# `swift test` with exit 0 and the rest unrun, so the run must print
# swift-testing's final summary line and count at least the floor in
# test-floor.txt. A change that adds tests raises that number.
#
# And under the temp-file and defaults leak check (ov-541): a test that leaves
# a `farcooler-*` entry in TMPDIR, or a UUID-named plist in
# ~/Library/Preferences, fails the run (scripts/test-leak-check.py). Tests make
# defaults suites with `ScratchDefaults.suite`, which removes them at exit.
# The CI partition uses two processes on this runner, never extra runners.
# Build once: two `swift test --skip-build` calls would still take SwiftPM's
# workspace lock. The runner discovers every method and checks exact shard
# counts, plus the checked-in CeremonyTests floor, under the same leak guards.
case "${FARCOOLER_MAC_TEST_PROCESSES:-1}" in
  1) ;;
  2)
    [ "$#" -eq 0 ] || { echo "parallel test.sh runs the full inventory; omit filters" >&2; exit 2; }
    swift build --build-tests
    out="../../target/macos-test-partitions-$(date +%s)-$$"
    exec ../../scripts/heavy -- ../../scripts/macos-test-partitions.py --repeat 1 --out "$out"
    ;;
  *) echo "FARCOOLER_MAC_TEST_PROCESSES must be 1 or 2" >&2; exit 2 ;;
esac

exec ../../scripts/swift-test-guard.sh test-floor.txt -- ../../scripts/test-leak-check.py -- ../../scripts/tmux-leak-check.py -- swift test "$@"
