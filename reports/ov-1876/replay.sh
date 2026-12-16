#!/usr/bin/env bash
# Replay a change through this branch's landing gate, laid out as the engine lays it out (ov-1867's replay.sh):
#   reports/ov-1876/replay.sh <stand-in workflow folder> <name> <base> <head> [file to append a comment to]...
# With files, the change is <base>..<head> plus those edits. At most 4 test threads, and no board: a failure files
# no card. NEXTEST_TEST_THREADS lowers that when self-tests run beside them. Then it prints every gate self-test's time and how long the whole set took.
set -euo pipefail
root=$(mkdir -p "$1" && cd "$1" && pwd -P); name=$2; base=$3; head=$4; shift 4
here=$(git rev-parse --show-toplevel)
hex=$(printf '%s %s' "$name" "$(date +%s%N)" | sha256sum | cut -c1-64)
tree=$root/tree-wf1-$hex; logs=$root/output-$name; rm -rf "$logs"; mkdir -p "$logs"
git clone -q --shared --no-checkout "$here" "$tree"
git -C "$here" archive HEAD scripts .github > "$logs/gate.tar"
commit() { git -C "$tree" -c user.name=replay -c user.email=replay@localhost -c commit.gpgsign=false commit -q --allow-empty -m "$1"; }
# The gate goes under the replayed change, so the change is only what it names.
git -C "$tree" checkout -q --detach "$(git -C "$here" rev-parse "$base")"
git -C "$tree" rm -rq scripts .github; tar -xf "$logs/gate.tar" -C "$tree"; 
# The lints' baselines and lists stay the base's own: they describe its code.
git -C "$tree" ls-tree -r --name-only "$base" scripts | grep -E '\.(txt|json)$' | xargs git -C "$tree" checkout -q "$base" --
git -C "$tree" add -f scripts .github; commit gate; from=$(git -C "$tree" rev-parse HEAD)
[ "$base" = "$head" ] || git -C "$here" diff --binary "$base" "$head" | git -C "$tree" apply --index
for file in "$@"; do printf '\n# replayed edit\n' >> "$tree/$file"; git -C "$tree" add "$file"; done
commit "$name"
started=$(date +%s); code=0
( cd "$tree" && env -u CARGO_TARGET_DIR -u FARCOOLER_BUILD_DIR -u FARCOOLER_LANDING_DEPS FARCOOLER_WORKSPACE=none \
    FARCOOLER_BASE="$from" FARCOOLER_LANE_GATE_LOG_DIR="$logs" NEXTEST_TEST_THREADS="${NEXTEST_TEST_THREADS:-4}" \
    ./scripts/landing-gate --base "$from" --log-dir "$logs" ) > "$logs/gate.txt" 2>&1 || code=$?
echo "== $name exit $code wall $(($(date +%s) - started)) s"
python3 "$here/reports/ov-1876/times.py" "$logs"
rm -rf "$tree"
