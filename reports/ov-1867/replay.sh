#!/usr/bin/env bash
# Replay a landed change through this branch's landing gate, laid out as the engine lays it out:
#   reports/ov-1867/replay.sh <stand-in workflow folder> <name> <base> <head>
# Each replay gets a new <folder>/tree-wf1-<hex>, so the store is the default <folder>/landing-deps. The folder
# must be on a disk with 61 GB free. At most 4 test threads, and no board: a failure files no card.
set -euo pipefail
root=$(mkdir -p "$1" && cd "$1" && pwd -P); name=$2; base=$3; head=$4
here=$(git rev-parse --show-toplevel); gate=21361772a  # the commit this ticket's work starts from
hex=$(printf '%s %s' "$name" "$(date +%s%N)" | sha256sum | cut -c1-64)
tree=$root/tree-wf1-$hex; logs=$root/output-$name; mkdir -p "$logs"
git clone -q --shared --no-checkout "$here" "$tree"
git -C "$here" diff --binary "$gate" HEAD -- scripts > "$logs/gate.patch"
commit() { git -C "$tree" -c user.name=replay -c user.email=replay@localhost -c commit.gpgsign=false commit -q -m "$1"; }
# The gate goes under both commits, so the replayed change is only what landed.
git -C "$tree" checkout -q --detach "$(git -C "$here" rev-parse "$base")"
git -C "$tree" apply --index "$logs/gate.patch"; commit gate; from=$(git -C "$tree" rev-parse HEAD)
git -C "$here" diff --binary "$base" "$head" | git -C "$tree" apply --index; commit "$name"
started=$(date +%s); code=0
( cd "$tree" && env -u CARGO_TARGET_DIR -u FARCOOLER_BUILD_DIR -u FARCOOLER_LANDING_DEPS FARCOOLER_WORKSPACE=none \
    FARCOOLER_BASE="$from" FARCOOLER_LANE_GATE_LOG_DIR="$logs" NEXTEST_TEST_THREADS=4 \
    ./scripts/landing-gate --base "$from" --log-dir "$logs" ) > "$logs/gate.txt" 2>&1 || code=$?
echo "$name exit $code wall $(($(date +%s) - started)) s"
grep 'compiled dependencies' "$logs/gate.txt" | grep '^lane-gate' || true
rm -rf "$tree"
