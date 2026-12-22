#!/usr/bin/env bash
# ov-1981's device proof: the orchestrator pane on a real runner, on one booted
# Android emulator or phone (adb), or one booted iOS Simulator (xcrun simctl),
# with a test build (FC_TEST_BUILD=1, README.md) from this branch already installed. Carson can run
# neither (no KVM for the engine's user, no macOS), so this is for the Mac
# runner or a host with KVM. native.yml's Android job runs it on its emulator
# (scripts/android-emulator.sh, ov-2043):
#
#   node local/server.mjs --port 8787 &          # the local test setup: the app logs to it
#   scripts/pane-device-shots.sh android <runner address> <shots dir> [tablet|phone]
#   scripts/pane-device-shots.sh ios     <runner address> <shots dir> [tablet|phone]
#
# The link says `ask=0`, so the app connects without its question (ov-2045); only
# a test build heeds that.
#
# <runner address> is what `farcooler-spike-test://runner?at=` takes (ov-1964): a
# `farcooler web` address the device can reach. Use a tablet (744 dp or more
# wide: an iPad, or a Pixel Tablet AVD) for the docked shots, then a phone
# for the pane as its own screen. Each is shot upright and landscape. A phone
# turned landscape is often 744 dp wide or more, and then docks the pane too.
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
here=$(cd "$(dirname "$0")" && pwd)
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
link="farcooler-spike-test://runner?at=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$address")&ask=0"

case $platform in
  android)
    shot() { adb exec-out screencap -p > "$shots/android-$form-$1.png"; echo "shot android-$form-$1"; }
    # Quoted for the device's own shell too, which would cut the link at its `&`.
    open() { adb shell am start -W -a android.intent.action.VIEW -d "'$1'" $pkg >/dev/null; }
    turn() { adb shell settings put system accelerometer_rotation 0; adb shell settings put system user_rotation "$1"; }
    # React Native gives testID to Android as the view's resource-id. The dump
    # fails while something on screen moves, so it is tried again.
    tap() {
      local at
      for _ in $(seq 10); do
        if adb shell uiautomator dump /sdcard/fc-ui.xml >/dev/null 2>&1 \
          && at=$(adb exec-out cat /sdcard/fc-ui.xml | node "$here/adb-ui.mjs" --id "$1"); then
          adb shell input tap $at
          return 0
        fi
        sleep 2
      done
      echo "no $1 on screen" >&2
      return 1
    }
    type_and_send() {
      tap pane-box
      adb shell input text "$(printf %s "$say" | sed 's/ /%s/g; s/[()]//g')"
      # The keyboard down, so the shot shows the thread. With none up, Back would leave the screen.
      if adb shell dumpsys input_method | grep -E 'mInputShown=true|mIsInputViewShown=true' >/dev/null; then
        adb shell input keyevent KEYCODE_BACK
      fi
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
if [ "$form" = phone ]; then
  # Nothing reads the thread until the pane is asked for (ov-2025).
  want 'runner: dock' "$docks" 'e.pane === null' 900
  sleep 5
  shot needs
  open 'farcooler-spike-test://orchestrator'
  want 'runner: thread' "$threads" 'e.rows >= 0' 120
  sleep 2
  shot pane-read
  type_and_send
  want 'runner: sent' "$sent" true 600
  sleep 3
  shot pane-sent
  docks=$(count 'runner: dock')
  turn 1
  want 'runner: dock' "$docks" 'e.width > e.height' 120
  sleep 5
  shot pane-landscape
  turn 0
else
  want 'runner: thread' "$threads" 'e.rows >= 0' 900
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
