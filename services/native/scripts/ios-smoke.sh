#!/usr/bin/env bash
# The iOS job's smoke test (ov-1945, ov-1972): installs a test build on a booted
# Simulator, opens it on its device checks, and passes when the first one, the
# session key, has reached the local test setup on :8787.
#
#   scripts/ios-smoke.sh <simulator udid> <path to the .app> <output folder>
#
# Writes ios-device.png there, pass or fail; on a failure, the app's own log
# and any crash report too.
set -euo pipefail
udid=$1 app=$2 out=$3
here=$(cd "$(dirname "$0")" && pwd)
pkg=dev.farcooler.spike.test
name=$(basename "$app" .app)

finish() {
  code=$?
  # The screenshot is part of the proof: a pass without one fails.
  xcrun simctl io "$udid" screenshot "$out/ios-device.png" || [ "$code" != 0 ] || code=1
  if [ "$code" != 0 ]; then
    xcrun simctl spawn "$udid" launchctl list | grep "$pkg" || echo "$pkg is not running" >&2
    xcrun simctl spawn "$udid" log show --last 15m --style compact --predicate "process == \"$name\"" > "$out/app.log" 2>&1 || true
    tail -60 "$out/app.log" || true
    cp ~/Library/Logs/DiagnosticReports/"$name"*.ips "$out/" 2>/dev/null || true
  fi
  exit "$code"
}
trap finish EXIT

xcrun simctl install "$udid" "$app"
# Launched again when nothing came: a Simulator just booted can refuse a launch,
# and the app gives up for good on a core that takes too long to answer
# (src/core/bridge.ts). A check that came and failed is not tried again.
for try in 1 2 3; do
  echo "launch $try"
  # Not a link: src/test-setup/on.tsx says why.
  xcrun simctl launch --terminate-running-process "$udid" "$pkg" -fcRun device || { sleep 10; continue; }
  code=0
  node "$here/smoke.mjs" --url http://localhost:8787/log --want 'device: sessionKey' --seconds 120 || code=$?
  if [ "$code" = 0 ]; then sleep 2; exit 0; fi # the result is on screen by then
  [ "$code" = 2 ] || exit "$code"
done
exit 2
