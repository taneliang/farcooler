#!/usr/bin/env bash
# The page lock's walk (ov-2046), on one booted emulator or phone. It uses the
# local test setup (local/server.mjs) on :8787, and starts one if none is up:
#
#   1. install a test build (README.md, "The test build") and open
#      farcooler-spike-test://lock?run=1: a DOM page, drawn through the same
#      wrapper as the app's own, tries to fetch, frame, navigate and read the
#      file beside it (src/test-setup/HostilePage.tsx)
#   2. pass only if every try was refused, none merely slow, no request reached
#      the computer, the page came back after the try made while the app was too
#      busy to refuse it, and the control got out: a page without the lock
#      (src/test-setup/Unlocked.tsx) framed the same file, which said it loaded.
#      Without that, a frame's silence under the lock would prove nothing (ov-2065)
#   3. publish the same JavaScript as an update, signed with FC_TEST_UPDATE_KEY
#      (the throwaway key for the certificate the APK pins), and do it again: the
#      page is then a file in the app's data folder, where file access has to
#      stay on. Done even if the first go failed; the walk passes if both did
#
#   scripts/lock-walk.sh <apk> <shots dir>
#
# <shots dir> gets, for each go (lock-embedded, lock-updated): .txt, what became
# of each try; .png, the screen; .log.json, the local test setup's log, where a
# request that got out would be. A go that fails also leaves .logcat.txt. If the
# update never got in, lock-updated.txt says why.
#
# native.yml's Android job runs it, both ways (ov-2043). Not on Carson: no
# emulator runs there. test/lock-walk.test.mjs runs that job's step against a
# stand-in phone, and shows it fail when a try gets out.
#
# SKIP_INSTALL=1 uses the build already there. LOCAL_PORT moves the test setup
# off :8787. Each wait is on the log, not the clock, as the emulator may run in
# software; LOCK_WAIT is the most seconds one takes (600). LOCK_UPDATE=<dir> uses
# that update, already published and signed, and leaves it there.
set -euo pipefail
apk=$1
shots=$2
here=$(cd "$(dirname "$0")/.." && pwd)
pkg=dev.farcooler.spike.test # the test build (test-build.js)
port=${LOCAL_PORT:-8787} # the computer's; the phone's is always 8787
mkdir -p "$shots"

log() { curl -s localhost:$port/log; }
count() { log | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(l.filter(e=>e.what===process.argv[1]).length)' "$1"; }
want() {
  local what=$1 n=$2 until=$(( $(date +%s) + ${LOCK_WAIT:-600} ))
  while [ "$(count "$what")" -lt "$n" ]; do
    [ "$(date +%s)" -gt "$until" ] && { echo "no '$what' #$n in time" >&2; log > "$shots/lock-log.json"; return 1; }
    sleep 3
  done
}
open() { adb shell am start -W -a android.intent.action.VIEW -d "$1" $pkg >/dev/null; }

# One go at getting out, from a fresh start. $1 names it; $2 is where its page must be.
try() {
  go "$@" 2>&1 | tee "$shots/$1.txt" && return # pipefail: go's own failure counts
  adb exec-out screencap -p > "$shots/$1.png" || true
  log > "$shots/$1.log.json" || true
  adb logcat -d -t 3000 > "$shots/$1.logcat.txt" || true
  return 1
}
go() ( # called where set -e doesn't reach, so what may fail says so itself
  local from pages
  from=$(log | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).length)')
  pages=$(count 'lock: page')
  adb shell am force-stop $pkg
  open 'farcooler-spike-test://lock?run=1'
  want 'lock: page' $(( pages + 2 )) || exit 1
  sleep "${LOCK_SETTLE:-5}" # the screen
  adb exec-out screencap -p > "$shots/$1.png"
  log > "$shots/$1.log.json"
  node -e '
const [file, from, where] = process.argv.slice(1)
const log = JSON.parse(require("fs").readFileSync(file, "utf8")).slice(Number(from))
const pages = log.filter(e => e.what === "lock: page"), tries = log.filter(e => e.what === "lock: tries").at(-1)?.tries ?? []
const control = log.filter(e => e.what === "lock: control").at(-1)
const wrong = []
if (control) console.log(`control  frame the file beside it, without the lock: ${control.detail}`)
if (!control || control.stopped) wrong.push("no control: a page without the lock did not load that frame either, so its silence under the lock proves nothing")
else if (!control.beside?.startsWith(where)) wrong.push(`the framed file is not under ${where}: ${control.beside}`)
if (pages.length !== 2) wrong.push(`${pages.length} pages, not the first and the one that replaced it`)
if (tries.length !== 14) wrong.push(`${tries.length} tries of 14`)
for (const t of tries) {
  console.log(`${t.stopped ? "stopped" : "GOT OUT"}  ${t.what}: ${t.detail}`)
  if (!t.stopped) wrong.push(`got out: ${t.what}`)
  if (t.detail === "nothing came back") wrong.push(`only slow, not refused: ${t.what}`)
}
for (const e of log.filter(e => e.what === "lock: reached")) wrong.push(`reached the computer: ${e.path}`)
for (const p of pages) { console.log(`page ${p.n}: ${p.page}`); if (!p.page.startsWith(where)) wrong.push(`the page is not under ${where}`); if (!p.intact) wrong.push("its text was changed on the way in") }
if (wrong.length) { console.error(wrong.join("\n")); process.exit(1) }
' "$shots/$1.log.json" "$from" "$2"
)

server= update=
# The update goes too: a walk after this one would download it.
done_with() { [ -z "$server" ] || kill "$server" 2>/dev/null || true; [ -z "$update" ] || rm -rf "$update"; }
trap done_with EXIT
if ! curl -s -o /dev/null localhost:$port/log; then
  node "$here/local/server.mjs" --port "$port" > "$shots/server.log" 2>&1 &
  server=$!
  for _ in $(seq 20); do curl -s -o /dev/null localhost:$port/log && break; sleep 0.5; done
fi
# The checks reach the local test setup at 127.0.0.1 (src/test-setup/note.ts).
adb reverse tcp:8787 "tcp:$port"
# Pushed and installed apart: a streamed install over a slow guest's binder breaks (core-walk.sh).
[ "${SKIP_INSTALL:-}" ] || { adb push "$apk" /data/local/tmp/app.apk; adb shell pm install -r /data/local/tmp/app.apk | grep Success; }
adb shell settings put global hide_error_dialogs 1

# Publishes the update, unless given one, and gets it into the app. Called where
# set -e doesn't reach, so each step answers for itself.
get_update() {
  local dir=${LOCK_UPDATE:-} launched assets
  if [ -z "$dir" ]; then
    [ -f "${FC_TEST_UPDATE_KEY:-}" ] || { echo "not tried: FC_TEST_UPDATE_KEY names no key to sign an update with"; return 1; }
    (cd "$here" && FC_TEST_BUILD=1 node local/publish.mjs --platform android --message 'the page lock' > "$shots/publish.log" 2> "$shots/publish.err") \
      || { echo "the update was not published:"; tail -5 "$shots/publish.err"; return 1; }
    update=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").at(-1)).dir' "$shots/publish.log") || return 1
    # publish.mjs only exports, and the app takes no unsigned update (ov-2047).
    node "$here/scripts/sign-test-update.mjs" "$update" --key "$FC_TEST_UPDATE_KEY" > "$shots/sign.log" || return 1
  fi
  launched=$(count launched)
  assets=$(count asset)
  adb shell am force-stop $pkg
  open 'farcooler-spike-test://device'  # the screen that logs `launched`; opening the app downloads the update
  want launched $(( launched + 1 )) && want asset $(( assets + 1 )) || { echo "the app did not take the update"; return 1; }
  sleep "${UPDATE_SETTLE:-30}"          # its other files, and its row in the app's database
}

failed=
echo "== the installed build's own pages"
try lock-embedded file:///android_asset/ || failed=1
echo "== an update's pages"
if get_update > "$shots/lock-updated.txt" 2>&1; then
  try lock-updated file:///data/ || failed=1
else
  cat "$shots/lock-updated.txt"
  log > "$shots/lock-updated.log.json" || true
  adb logcat -d -t 3000 > "$shots/lock-updated.logcat.txt" || true
  failed=1
fi
[ -z "$failed" ] || { echo "the page lock is not proven: see above" >&2; exit 1; }
echo walked
