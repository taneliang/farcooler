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
#   runner: dial     the app reached the runner, within CONNECT_WAIT seconds (300)
#   runner: thread   the pane read the orchestrator's thread
#   runner: dock     the window's size and the pane's width (null below 744)
#   runner: sent     a message from the pane, and the runner's answer to it
# Once the app is connected, each of the others has PANE_WAIT seconds (110), so a
# pane that never opens fails the walk within two minutes (ov-2066).
# The log goes to <shots dir>/local-log-<platform>-<form>.json at the end.
#
# On Android, an "... isn't responding" dialog about anything but the app is
# answered with Wait before each tap and screenshot (android-dialogs.sh).
#
# LOCAL_PORT moves the test setup off :8787; PANE_SETTLE is how long the screen
# gets before a screenshot (5). test/pane-walk.test.mjs runs this against a
# stand-in phone.
set -euo pipefail
platform=$1
address=$2
shots=$3
form=${4:-tablet}
pkg=dev.farcooler.spike.test # the test build (test-build.js)
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$shots"
port=${LOCAL_PORT:-8787}
pane_wait=${PANE_WAIT:-110}
sent_wait=$pane_wait
say="Hello from the native pane on $platform ($form)"

log() { curl -s --max-time 10 localhost:$port/log; }
settle() { sleep "${PANE_SETTLE:-5}"; }
# Wait for a log entry whose `what` is $1, after the first $2 of them, that
# passes the JS test $3 (on `e`), for up to $4 seconds. $5 says what it means if none comes.
want() {
  local what=$1 after=$2 test=${3:-true} until=$(( SECONDS + $4 ))
  until log | node -e '
    const [what, after, test] = process.argv.slice(1)
    const l = JSON.parse(require("fs").readFileSync(0, "utf8")).filter(e => e.what === what).slice(Number(after))
    process.exit(l.some(e => Function("e", "return " + test)(e)) ? 0 : 1)' "$what" "$after" "$test"; do
    [ "$SECONDS" -ge "$until" ] && { echo "$5: no '$what' ($test) in $4 s" >&2; return 1; }
    sleep 2
  done
}
count() { log | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).filter(e=>e.what===process.argv[1]).length)' "$1"; }
link="farcooler-spike-test://runner?at=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$address")&ask=0"

case $platform in
  android)
    # shellcheck source=android-dialogs.sh
    . "$here/android-dialogs.sh"
    adb() { quick_adb "$@"; }
    shot() { clear_dialogs $pkg; adb exec-out screencap -p > "$shots/android-$form-$1.png"; echo "shot android-$form-$1"; }
    # Quoted for the device's own shell too, which would cut the link at its `&`.
    # Not -W: the waits below are on the app's log, and -W waits on a hung System UI.
    open() { adb shell am start -a android.intent.action.VIEW -d "'$1'" $pkg >/dev/null; }
    turn() { adb shell settings put system accelerometer_rotation 0; adb shell settings put system user_rotation "$1"; }
    # React Native gives testID to Android as the view's resource-id.
    tap() {
      local at until=$(( SECONDS + ${TAP_WAIT:-60} ))
      while true; do
        clear_dialogs $pkg || return 1
        if at=$(find_id "$1"); then adb shell input tap $at; return; fi
        [ "$SECONDS" -ge "$until" ] && { echo "no $1 on screen" >&2; return 1; }
        sleep 1
      done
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
    no_dialogs $pkg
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
    sent_wait=600
    type_and_send() { echo "In the pane's box, type \"$say\" and tap Send." >&2; }
    ;;
  *) echo "platform: android or ios" >&2; exit 2 ;;
esac

dials=$(count 'runner: dial')
docks=$(count 'runner: dock')
threads=$(count 'runner: thread')
sent=$(count 'runner: sent')
thread() { want 'runner: thread' "$threads" 'e.rows >= 0' "$pane_wait" "the pane did not open and read its thread"; }
send() {
  type_and_send
  want 'runner: sent' "$sent" true "$sent_wait" 'the message did not go from the pane'
}
landscape() {
  docks=$(count 'runner: dock')
  turn 1
  want 'runner: dock' "$docks" "$1" "$pane_wait" 'the pane did not turn with the window'
  settle
}
turn 0
open "$link"
want 'runner: dial' "$dials" e.ok "${CONNECT_WAIT:-300}" 'the app did not reach the runner'
if [ "$form" = phone ]; then
  # Nothing reads the thread until the pane is asked for (ov-2025).
  want 'runner: dock' "$docks" 'e.pane === null' "$pane_wait" 'the pane is docked on a phone'
  settle
  shot needs
  open 'farcooler-spike-test://orchestrator'
  thread
  settle
  shot pane-read
  send
  settle
  shot pane-sent
  landscape 'e.width > e.height'
  shot pane-landscape
else
  want 'runner: dock' "$docks" 'e.width >= 744 && e.height > e.width && e.pane !== null' "$pane_wait" 'the pane is not docked'
  thread
  settle
  shot upright-read
  send
  settle
  shot upright-sent
  landscape 'e.width > e.height && e.pane !== null'
  shot landscape
fi
turn 0
log > "$shots/local-log-$platform-$form.json"
node -e '
  const l = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
  for (const what of ["runner: thread", "runner: dock", "runner: sent"]) console.log(what, JSON.stringify(l.filter(e => e.what === what).at(-1)))' "$shots/local-log-$platform-$form.json"
echo "shots in $shots"
