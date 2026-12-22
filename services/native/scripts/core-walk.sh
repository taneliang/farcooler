#!/usr/bin/env bash
# The core's walk (ov-1963), on one booted emulator with the local test setup
# (local/server.mjs) on :8787, as scripts/android-walk.sh sets them up:
#
#   1. install the release APK (built after `npm run core`, so fc-web is in it)
#   2. launch: the app waits for the hidden core's first answers (`core: start`
#      in the log: the wasm's load and the first four calls)
#   3. screenshot Needs you and the Board natively, and Glacier's in DOM
#      components, all drawn from the core's answers
#   4. measure: farcooler-spike-test://core?run=1 makes each call 50 times
#      (`core: cost`), then screenshot the figures
#
#   scripts/core-walk.sh <apk> <shots dir>
#
# <apk> is a test build, the only kind with the device checks in it (ov-2044):
# prebuilt and assembled with FC_TEST_BUILD=1 (README.md, "The test build").
#
# Each wait is on the log, not the clock: the emulator may run in software.
# Run the emulator at the engine's own priority, not `nice`d below it: a
# software guest starved of CPU never finishes starting system_server, whose
# watchdog kills it again and again (on Carson: at nice 19 it booted once in
# 72 minutes and then crash-looped; at the engine's nice 10, with a 540x1200
# screen, it came up in 23 minutes and stayed up). The APK is pushed and
# installed apart: a streamed install over the slow guest's binder breaks.
set -euo pipefail
apk=$1
shots=$2
pkg=dev.farcooler.spike.test # the test build (test-build.js)
mkdir -p "$shots"

log() { curl -s localhost:8787/log; }
count() { log | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(l.filter(e=>e.what===process.argv[1]).length)' "$1"; }
want() {
  local what=$1 n=${2:-1} until=$(( $(date +%s) + ${3:-600} ))
  while [ "$(count "$what")" -lt "$n" ]; do
    [ "$(date +%s)" -gt "$until" ] && { echo "no '$what' #$n in time" >&2; log > "$shots/core-log.json"; return 1; }
    sleep 5
  done
}
shot() { adb exec-out screencap -p > "$shots/$1.png"; echo "shot $1"; }
open() { adb shell am start -W -a android.intent.action.VIEW -d "$1" $pkg >/dev/null; }

# A starved guest's system_server can die and restart after boot_completed
# (its watchdog), even mid-install: wait for the package service it brings
# back, and try the install again, up to five times.
installed() {
  for _ in 1 2 3 4 5; do
    until adb shell service check package | grep -q found; do sleep 10; done
    adb shell pm install -r /data/local/tmp/app.apk | grep -q Success && return 0
    sleep 30
  done
  return 1
}
[ "${SKIP_INSTALL:-}" ] || { adb push "$apk" /data/local/tmp/app.apk && installed; }
adb shell settings put global hide_error_dialogs 1

started=$(count 'core: start')
open 'farcooler-spike-test://needs'
want 'core: start' $(( started + 1 )) 900
sleep 20
shot android-core-native-needs
open 'farcooler-spike-test://board'
sleep 20
shot android-core-native-board
open 'farcooler-spike-test://web-board'
sleep 60
shot android-core-dom-board

costs=$(count 'core: cost')
open 'farcooler-spike-test://core?run=1'
want 'core: cost' $(( costs + 1 )) 900
sleep 5
shot android-core-cost
log > "$shots/core-log.json"
node -e '
const log = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
const start = log.filter(e => e.what === "core: start").at(-1), cost = log.filter(e => e.what === "core: cost").at(-1)
if (!start?.ok || !cost?.ok) { console.error("the core failed:", JSON.stringify(start), JSON.stringify(cost)); process.exit(1) }
console.log(JSON.stringify({ loadMs: start.loadMs, firstMs: start.firstMs, summary: cost.summary }, null, 2))
' "$shots/core-log.json"
echo walked
