#!/usr/bin/env bash
# Runs the landing check's app step, as it is now, on the tree just before each repair: main with the fault in it.
# Usage: reports/ov-2211/replay.sh <repair commit>...   (from the repository's root; needs Chrome and the network)
set -u
root=$(git rev-parse --show-toplevel)
work=${FARCOOLER_BUILD_DIR:-${TMPDIR:-/tmp}}/ov-2211-replay
mkdir -p "$work"
step=$work/step.sh
(cd "$root" && python3 -c 'import sys; sys.path.insert(0, "scripts"); import landing_policy as p; print(p.NATIVE_TEST, end="")') > "$step"
for repair in "$@"; do
  tree=$work/$repair
  rm -rf "$tree" && mkdir -p "$tree"
  git -C "$root" archive "$repair^" | tar -x -C "$tree"
  # An agent's step can't start Chrome's own sandbox, which only trees since Dec 26 know (5f9b94f6c).
  cp "$root/services/native/test/chrome-page.mjs" "$tree/services/native/test/chrome-page.mjs"
  git -C "$tree" init -q && git -C "$tree" add -A && git -C "$tree" -c user.name=replay -c user.email=replay@invalid commit -qm replay
  start=$(date +%s)
  # `set +e` after the type and token checks, so that a red one doesn't hide what the tests say.
  (cd "$tree/services/native" && sed 's/^npx tsc .*/& || echo "REPLAY tsc failed"/; s/^node ..\/web.*/& || echo "REPLAY tokens failed"/' "$step" \
     | bash -eo pipefail) > "$work/$repair.log" 2>&1
  echo "$repair rc=$? $(($(date +%s) - start))s load $(cut -d' ' -f1 /proc/loadavg)"
  grep -E '^REPLAY|^ℹ (tests|fail)|^✖|error TS' "$work/$repair.log" | sed 's/([0-9.]*ms)//' | sort -u | head -20
  rm -rf "$tree"
done
