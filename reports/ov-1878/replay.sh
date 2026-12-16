#!/usr/bin/env bash
# Replay a change through this branch's landing gate, laid out as the engine lays it out (ov-1876's replay.sh):
#   reports/ov-1878/replay.sh <stand-in workflow folder> <name> <base> <head> [file to append a comment to]...
# With files, the change is <base>..<head> plus those edits. At most 4 test threads, and no board: a failure files
# no card. The gate takes the two web scripts ov-1878 changed along with its own. The replayed change's own scripts/
# and .github/ code is left out, since the gate under it is this branch's: name those files instead. DRY=1 prints the plan only.
set -euo pipefail
root=$(mkdir -p "$1" && cd "$1" && pwd -P); name=$2; base=$3; head=$4; shift 4
here=$(git rev-parse --show-toplevel)
hex=$(printf '%s %s' "$name" "$(date +%s%N)" | sha256sum | cut -c1-64)
tree=$root/tree-wf1-$hex; logs=$root/output-$name; rm -rf "$logs"; mkdir -p "$logs"
# A linked worktree, as the engine's landing trees are: only there does the gate build without debug info
# (heavy_lock.lean_wanted). In a plain clone every cached third-party unit misses.
rm -rf "$logs/clone"; git clone -q --shared --no-checkout "$here" "$logs/clone"
git -C "$logs/clone" worktree add -q --no-checkout --detach "$tree"
git -C "$here" archive HEAD scripts .github services/web/scripts/run-tests.mjs services/web/test/browser/ticket-check.mjs > "$logs/gate.tar"
commit() { git -C "$tree" -c user.name=replay -c user.email=replay@localhost -c commit.gpgsign=false commit -q --allow-empty -m "$1"; }
# The gate goes under the replayed change, so the change is only what it names.
git -C "$tree" checkout -q --detach "$(git -C "$here" rev-parse "$base")"
git -C "$tree" rm -rq scripts .github; tar -xf "$logs/gate.tar" -C "$tree"; 
# The lints' baselines and lists stay the base's own: they describe its code.
git -C "$tree" ls-tree -r --name-only "$base" scripts | grep -E '\.(txt|json)$' | xargs git -C "$tree" checkout -q "$base" --
git -C "$tree" add -f scripts .github services/web; commit gate; from=$(git -C "$tree" rev-parse HEAD)
[ "$base" = "$head" ] || git -C "$here" diff --binary "$base" "$head" -- . ':!.github' ':(exclude,glob)scripts/**/*.py' ':(exclude,glob)scripts/**/*.sh' | git -C "$tree" apply --index
for file in "$@"; do printf '\n# replayed edit\n' >> "$tree/$file"; git -C "$tree" add "$file"; done
commit "$name"
if [ -n "${DRY:-}" ]; then
    (cd "$tree" && FARCOOLER_WORKSPACE=none FARCOOLER_BASE="$from" python3 scripts/lane-gate.py --landing --dry-run --base "$from" --log-dir "$logs") || true
    rm -rf "$tree" "$logs/clone"; exit
fi
started=$(date +%s); code=0
( cd "$tree" && env -u CARGO_TARGET_DIR -u FARCOOLER_BUILD_DIR -u FARCOOLER_LANDING_DEPS FARCOOLER_WORKSPACE=none \
    FARCOOLER_BASE="$from" FARCOOLER_LANE_GATE_LOG_DIR="$logs" NEXTEST_TEST_THREADS="${NEXTEST_TEST_THREADS:-4}" \
    ./scripts/landing-gate --base "$from" --log-dir "$logs" ) > "$logs/gate.txt" 2>&1 || code=$?
echo "== $name exit $code wall $(($(date +%s) - started)) s"
python3 "$here/reports/ov-1878/lanes.py" "$logs"
rm -rf "$tree" "$logs/clone"
