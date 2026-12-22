#!/usr/bin/env bash
# ov-1981's device proof: the orchestrator pane on a real runner, on one booted
# Android emulator or phone (adb), or one booted iOS Simulator (xcrun simctl),
# with a test build (FC_TEST_BUILD=1, README.md) from this branch already installed. Carson can run
# neither (no KVM for the engine's user, no macOS), so this is for the Mac
# runner or a host with KVM:
#
#   node local/server.mjs --port 8787 &          # the local test setup: the app logs to it
#   scripts/pane-device-shots.sh android <runner address> <shots dir> [tablet|phone]
#   scripts/pane-device-shots.sh ios     <runner address> <shots dir> [tablet|phone]
#
# <runner address> is what `farcooler-spike-test://runner?at=` takes (ov-1964): a
# `farcooler web` address the device can reach. Use a tablet (744 dp or more
# wide: an iPad, or a Pixel Tablet AVD) for the docked shots, then a phone
# for the pane as its own screen.
#
# Each wait is on the app's own log lines, not the clock:
#   runner: thread   the pane read the orchestrator's thread
#   runner: dock     the window's size and the pane's width (null below 744)
#   runner: sent     a message from the pane, and the runner's answer to it
# The log goes to <shots dir>/local-log.json at the end.
set -euo pipefail
platform=$1
address=$2
shots=$3
form=${4:-tablet}
pkg=dev.farcooler.spike.test # the test build (test-build.js)
mkdir -p "$shots"
say="Hello from the native pane on $platform ($form)"

log() { curl -s localhost:8787/log; }
# Wait for a log entry whose `what` is $1, after the first $2 of them, that
# passes the JS test $3 (on `e`), for up to $4 seconds.
want() {
  local what=$1 after=$2 test=${3:-true} until=$(( $(date +%s) + ${4:-600} ))
  until log | node -e '
    const [what, after, test] = process.argv.slice(1)
    const l = JSON.parse(require("fs").readFileSync(0, "utf8")).filter(e => e.what === what).slice(Number(after))
    process.exit(l.some(e => Function("e", "return " + test)(e)) ? 0 : 1)' "$what" "$after" "$test"; do
    [ "$(date +%s)" -gt "$until" ] && { echo "no '$what' ($test) in time" >&2; return 1; }
    sleep 3
  done
}
count() { log | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).filter(e=>e.what===process.argv[1]).length)' "$1"; }
link="farcooler-spike-test://runner?at=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$address")"

case $platform in
  android)
    shot() { adb exec-out screencap -p > "$shots/android-$form-$1.png"; echo "shot android-$form-$1"; }
    open() { adb shell am start -W -a android.intent.action.VIEW -d "$1" $pkg >/dev/null; }
    turn() { adb shell settings put system accelerometer_rotation 0; adb shell settings put system user_rotation "$1"; }
    # React Native gives testID to Android as the view's resource-id.
    tap() {
      local at
      at=$(adb exec-out uiautomator dump /dev/tty | node -e '
        const xml = require("fs").readFileSync(0, "utf8")
        const m = xml.match(new RegExp(`resource-id="${process.argv[1]}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`))
        if (!m) process.exit(1)
        const [x1, y1, x2, y2] = m.slice(1).map(Number)
        process.stdout.write(`${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`)' "$1") || { echo "no $1 on screen" >&2; return 1; }
      adb shell input tap $at
    }
    type_and_send() {
      tap pane-box
      adb shell input text "$(printf %s "$say" | sed 's/ /%s/g; s/[()]//g')"
      adb shell input keyevent KEYCODE_BACK # the keyboard down, so the shot shows the thread
      tap pane-send
    }
    adb shell settings put global hide_error_dialogs 1
    ;;
  ios)
    shot() { xcrun simctl io booted screenshot "$shots/ios-$form-$1.png" >/dev/null; echo "shot ios-$form-$1"; }
    open() { xcrun simctl openurl booted "$1"; }
    # The Simulator turns a quarter with ⌘← (and back with ⌘→); there is no
    # simctl command for it. Start it upright.
    turned=0
    turn() {
      [ "$1" = "$turned" ] && return 0
      local key=124; [ "$1" = 1 ] && key=123
      osascript -e 'tell application "Simulator" to activate' -e "tell application \"System Events\" to key code $key using command down"
      turned=$1
    }
    # simctl can't tap, so the message is typed by the person running this.
    type_and_send() { echo "In the pane's box, type \"$say\" and tap Send." >&2; }
    ;;
  *) echo "platform: android or ios" >&2; exit 2 ;;
esac

docks=$(count 'runner: dock')
threads=$(count 'runner: thread')
sent=$(count 'runner: sent')
turn 0
open "$link"
want 'runner: thread' "$threads" 'e.rows >= 0' 900
if [ "$form" = phone ]; then
  want 'runner: dock' "$docks" 'e.pane === null' 120
  shot needs
  open 'farcooler-spike-test://orchestrator'
  sleep 5
  shot pane-read
  type_and_send
  want 'runner: sent' "$sent" true 600
  sleep 3
  shot pane-sent
else
  want 'runner: dock' "$docks" 'e.width >= 744 && e.height > e.width && e.pane !== null' 120
  sleep 5
  shot upright-read
  type_and_send
  want 'runner: sent' "$sent" true 600
  sleep 3
  shot upright-sent
  docks=$(count 'runner: dock')
  turn 1
  want 'runner: dock' "$docks" 'e.width > e.height && e.pane !== null' 120
  sleep 5
  shot landscape
  turn 0
fi
log > "$shots/local-log-$platform-$form.json"
node -e '
  const l = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
  for (const what of ["runner: thread", "runner: dock", "runner: sent"]) console.log(what, JSON.stringify(l.filter(e => e.what === what).at(-1)))' "$shots/local-log-$platform-$form.json"
echo "shots in $shots"
