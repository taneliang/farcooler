#!/usr/bin/env bash
# The spike's Android walk (ov-1945), on one booted emulator with the local
# test setup (local/server.mjs) on :8787:
#
#   1. install the release APK and let it post notifications
#   2. screenshot Needs you natively, then Glacier's Needs you and Board in DOM components
#   3. run the device checks (session key, push, update, passkey) and screenshot
#      them and the notification shade
#   4. the over-the-air check: change only src/build-note.ts, publish it, and
#      relaunch until the installed build runs it
#
#   FC_TEST_UPDATE_KEY=<throwaway-key.pem> scripts/android-walk.sh <apk> <shots dir>
#
# <apk> is a test build, the only kind with the device checks in it (ov-2044):
# prebuilt and assembled with FC_TEST_BUILD=1 (README.md, "The test build").
#
# The APK pins certs/certificate.pem (ov-2007), so step 4's update is signed
# with the key that goes with it (scripts/sign-test-update.mjs); an unsigned one
# the app refuses. Build the APK with a throwaway certificate, as native.yml
# does, and keep its key outside this repository. Never use the owner's key.
#
# Each wait is on the local test setup's log, not the clock: the emulator may
# be running in software (no KVM), where everything is slow.
#
# On Carson (no KVM for the engine's user) the emulator that stays up is the
# AOSP image, not google_apis, whose Play services processes starve
# system_server until its watchdog restarts it:
#
#   android sdk install 'system-images;android-30;default;x86_64' emulator platform-tools
#   ANDROID_I_WANT_MY_TCG=yes emulator -avd <avd> -no-window -no-audio \
#     -no-boot-anim -no-snapshot -accel off -gpu swiftshader_indirect -cores 4
#
# It boots in about 20 minutes; installing the APK takes about 3 more.
set -euo pipefail
apk=$1
shots=$2
: "${FC_TEST_UPDATE_KEY:?the throwaway private key for the certificate the APK pins}"
here=$(cd "$(dirname "$0")/.." && pwd)
pkg=dev.farcooler.spike.test # the test build (test-build.js)
mkdir -p "$shots"

log() { curl -s localhost:8787/log; }
# Wait for the n-th log entry whose `what` is $1 (n defaults to 1).
want() {
  local what=$1 n=${2:-1} until=$(( $(date +%s) + ${3:-600} ))
  while [ "$(log | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(l.filter(e=>e.what===process.argv[1]).length)' "$what")" -lt "$n" ]; do
    [ "$(date +%s)" -gt "$until" ] && { echo "no '$what' #$n in time" >&2; return 1; }
    sleep 5
  done
}
count() { log | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(l.filter(e=>e.what===process.argv[1]).length)' "$1"; }
shot() { adb exec-out screencap -p > "$shots/$1.png"; echo "shot $1"; }
open() { adb shell am start -W -a android.intent.action.VIEW -d "$1" $pkg >/dev/null; }

# The device checks reach the local test setup at 127.0.0.1 (src/test-setup/note.ts).
adb reverse tcp:8787 tcp:8787
adb install -r "$apk"
adb shell pm grant $pkg android.permission.POST_NOTIFICATIONS || true
# A slow emulator's "isn't responding" dialogs would cover the screenshots.
adb shell settings put global hide_error_dialogs 1

launched=$(count launched)
open 'farcooler-spike-test://needs'
sleep 60
shot android-native-needs
open 'farcooler-spike-test://web-board'
sleep 90
shot android-dom-board

open 'farcooler-spike-test://device?run=1'
want 'device: passkey' 1 900
shot android-device
adb shell cmd statusbar expand-notifications
sleep 8
shot android-push
adb shell cmd statusbar collapse

# The over-the-air check.
before=$(count launched)
sed -i.bak "s/^export const BUILD_NOTE = .*/export const BUILD_NOTE = 'Spike build: JavaScript from the updates server'/" "$here/src/build-note.ts"
FC_TEST_BUILD=1 node "$here/local/publish.mjs" --platform android --message 'JS-only change' | tee "$shots/publish.json"
mv "$here/src/build-note.ts.bak" "$here/src/build-note.ts"
node "$here/scripts/sign-test-update.mjs" "$(tail -1 "$shots/publish.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).dir')" --key "$FC_TEST_UPDATE_KEY"
# Launch 1 downloads the update (checkAutomatically ON_LOAD); launch 2 runs it.
for i in 1 2; do
  adb shell am force-stop $pkg
  open 'farcooler-spike-test://device'
  want launched $(( before + i )) 600
  sleep 20
done
shot android-ota
log > "$shots/local-log.json"
echo walked
