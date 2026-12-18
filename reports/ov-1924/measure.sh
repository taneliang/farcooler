#!/bin/bash
# The numbers behind reports/ov-1924/report.md, so the next weekly architecture review can rerun
# them and compare. Read-only: git, cargo metadata (no build) and the repo's own checks.
#
#   reports/ov-1924/measure.sh [SINCE]     SINCE defaults to 2026-11-17 (a month before ov-1924)
set -eu  # no pipefail: `head` closing a pipe early is expected here
cd "$(dirname "$0")/../.."
SINCE=${1:-2026-11-17}
BEFORE=$(git rev-list -1 --before="$SINCE" HEAD)

echo "## Crate graph (workspace deps; dev in brackets)"
cargo metadata --format-version 1 --no-deps --offline 2>/dev/null | python3 -c '
import json, sys
for p in sorted(json.load(sys.stdin)["packages"], key=lambda p: p["name"]):
    n, d = [], []
    for x in p["dependencies"]:
        if x["name"].startswith("farcooler"):
            (d if x["kind"] == "dev" else n).append(x["name"][10:])
    line = "  %-17s -> %s" % (p["name"][10:], " ".join(sorted(set(n))))
    print(line + ("  [%s]" % " ".join(sorted(set(d))) if d else ""))'

lines() { git ls-tree -r --name-only "$1" -- "$2" | grep -E '\.(rs|ts|tsx)$' | while read -r f; do git show "$1:$f"; done | wc -l; }
echo
echo "## Lines, $BEFORE (before $SINCE) -> HEAD"
for d in crates/daemon/src crates/daemon/src/workflow_runtime crates/daemon/tests crates/core/src crates/client/src \
         crates/store/src crates/cli/src crates/protocol/src services/web/src/client services/glacier-core/src; do
    printf '  %-36s %7s -> %7s\n' "$d" "$(lines "$BEFORE" "$d")" "$(lines HEAD "$d")"
done

echo
echo "## Grandfathered files: lines / ceiling"
grep -v '^#' scripts/file-size-budget.txt | while read -r ceiling path; do
    [ -f "$path" ] && printf '  %6s / %-6s headroom %4s  %s\n' "$(wc -l <"$path")" "$ceiling" "$((ceiling - $(wc -l <"$path")))" "$path"
done
echo "## Budgeted files at 1,300-1,500 lines (non-test by the budget's rule)"
git ls-files '*.rs' '*.ts' '*.tsx' | grep -vE '(^|/)(tests?|vendor)/|\.test\.tsx?$|\.spec\.ts$' | xargs wc -l \
    | awk '$1>=1300 && $1<=1500 && $2!="total" {printf "  %6s  %s\n", $1, $2}' | sort -rn

echo
echo "## Files touched by the most distinct tickets since $SINCE"
git log --since="$SINCE" --no-merges --name-only --format='@@%s' \
    | awk '/^@@/{t=$0; sub(/^@@/,"",t); split(t,a,/[: ]/); tk=a[1]; next} NF{print tk "\t" $0}' \
    | sort -u | cut -f2 | sort | uniq -c | sort -rn | head -20

echo
echo "## Daemon layer edges (scripts/daemon-layers-counts.txt): total, of them unresolved"
for r in "$BEFORE" HEAD; do
    git show "$r:scripts/daemon-layers-counts.txt" 2>/dev/null | grep -v '^#' \
        | awk -F': ' -v r="$r" '{s+=$2; if ($1 ~ /unresolved/) u+=$2} END {printf "  %s  %d  %d\n", r, s, u}'
done

echo
echo "## Commits since $SINCE: tickets, rebase commits, changes to the dead C ABI since the apps went (Dec 6)"
echo "  tickets: $(git log --since="$SINCE" --no-merges --format=%s | grep -oE '^ov-[0-9]+' | sort -u | wc -l)"
echo "  rebase commits: $(git log --since="$SINCE" --no-merges --format=%s | grep -ciE 'rebase')"
echo "  C ABI commits: $(git log --since=2026-12-06 --no-merges --format=%h -- 'crates/client/src/ffi*' crates/vt crates/ffi-guard | wc -l)"
