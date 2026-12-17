#!/usr/bin/env bash
# Replay a daemon change through this branch's landing gate, laid out as the engine lays it out (after ov-1878's):
#   reports/ov-1892/replay.sh <stand-in workflow folder> <name> <base> <patch, or ''> [file to append a comment to]...
# The gate goes under the change, so the change is only what the patch (and the comments) hold. Changes to the gate's
# own scripts are left out of a patch. Threads, compilers and load are the machine budget's, as in a real check. No
# board: a failure files no card. DRY=1 prints the plan only. BEFORE is a patch for the base: it takes out a change that
# is in <base> already, so that the replay can put it in.
set -euo pipefail
root=$(mkdir -p "$1" && cd "$1" && pwd -P); name=$2; base=$3; patch=$4; shift 4
here=$(git rev-parse --show-toplevel)
tree=$root/tree-wf1-$(printf '%s %s' "$name" "$(date +%s%N)" | sha256sum | cut -c1-64)
logs=$root/output-$name; rm -rf "$logs"; mkdir -p "$logs"
# A linked worktree, as the engine's landing trees are.
git clone -q --shared --no-checkout "$here" "$logs/clone"
git -C "$logs/clone" worktree add -q --no-checkout --detach "$tree"
git -C "$tree" checkout -q --detach "$(git -C "$here" rev-parse "$base")"
# This branch's gate code, over the base's own lists and baselines: those describe its source. With it the web
# client, whose tests some of that code reads: no web step that needs it runs for these changes.
git -C "$tree" rm -rq services/web
git -C "$here" archive HEAD scripts .github services/web | tar -x -C "$tree"
git -C "$tree" ls-tree -r --name-only HEAD scripts | grep -E '\.(txt|json)$' | xargs git -C "$tree" checkout -q HEAD --
commit() { git -C "$tree" -c user.name=replay -c user.email=replay@localhost -c commit.gpgsign=false commit -q --allow-empty -m "$1"; }
git -C "$tree" add -A -f scripts .github services/web; commit gate
[ -z "${BEFORE:-}" ] || { git -C "$tree" apply --index "$BEFORE"; commit before; }
from=$(git -C "$tree" rev-parse HEAD)
[ -z "$patch" ] || git -C "$tree" apply --index "$patch"
for file in "$@"; do printf '\n// replayed edit\n' >> "$tree/$file"; git -C "$tree" add "$file"; done
commit "$name"
cd "$tree"
for v in $(compgen -e | grep '^FARCOOLER_' | grep -v '^FARCOOLER_SCRATCH$'); do unset "$v"; done
unset CARGO_TARGET_DIR
export FARCOOLER_WORKSPACE=none FARCOOLER_BASE=$from FARCOOLER_LANE_GATE_LOG_DIR=$logs
if [ -n "${DRY:-}" ]; then
    python3 scripts/lane-gate.py --landing --dry-run --base "$from" --log-dir "$logs" || true
else
    started=$(date +%s); code=0
    (while sleep 5; do echo "$(($(date +%s) - started)),$(cut -d' ' -f1 /proc/loadavg)"; done > "$logs/load.csv") & sampler=$!
    ./scripts/landing-gate --base "$from" --log-dir "$logs" > "$logs/gate.txt" 2>&1 || code=$?
    kill "$sampler"
    echo "== $name exit $code wall $(($(date +%s) - started)) s, highest load $(cut -d, -f2 "$logs/load.csv" | sort -n | tail -1)"
    python3 "$here/reports/ov-1878/lanes.py" "$logs"
fi
cd "$here"; rm -rf "$tree" "$logs/clone"
