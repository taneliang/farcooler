#!/usr/bin/env bash
# The device proof of the chat with the orchestrator (ov-1981, ov-2243) on a real runner, on one booted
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
# wide: an iPad, or a Pixel Tablet AVD) for the work's two columns, then a phone
# for its one. The app opens on the chat, which has the window on either. Each is
# shot upright and landscape.
#
# Each wait is on the app's own log lines, not the clock:
#   runner: dial     the app reached the runner, within CONNECT_WAIT seconds (300)
#   runner: thread   the chat read the orchestrator's thread
#   runner: columns  the window's size and the width of the work's list, null in one column
#   runner: sent     a message from the chat, and the runner's answer to it
# Once the app is connected, each of the others has PANE_WAIT seconds (110), so a
# chat that never opens fails the walk within two minutes (ov-2066).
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
say="Hello from the chat on $platform ($form)"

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
    type_and_send() { echo "In the chat's box, type \"$say\" and tap Send." >&2; }
    ;;
  *) echo "platform: android or ios" >&2; exit 2 ;;
esac

dials=$(count 'runner: dial')
turns=$(count 'runner: columns')
threads=$(count 'runner: thread')
sent=$(count 'runner: sent')
thread() { want 'runner: thread' "$threads" 'e.rows >= 0' "$pane_wait" "the chat did not open and read its thread"; }
send() {
  type_and_send
  want 'runner: sent' "$sent" true "$sent_wait" 'the message did not go from the chat'
}
landscape() {
  turns=$(count 'runner: columns')
  turn 1
  want 'runner: columns' "$turns" "$1" "$pane_wait" 'the app did not turn with the window'
  settle
}
turn 0
open "$link"
want 'runner: dial' "$dials" e.ok "${CONNECT_WAIT:-300}" 'the app did not reach the runner'
if [ "$form" = phone ]; then
  want 'runner: columns' "$turns" 'e.list === null' "$pane_wait" 'a phone has two columns'
else
  want 'runner: columns' "$turns" 'e.width >= 744 && e.height > e.width && e.list !== null' "$pane_wait" 'the work has one column'
fi
thread
settle
shot chat-read
send
settle
shot chat-sent
if [ "$form" = phone ]; then landscape 'e.width > e.height'; else landscape 'e.width > e.height && e.list !== null'; fi
shot chat-landscape
turn 0
settle
# simctl can't tap, so the work is only shot on Android.
if [ "$platform" = android ]; then
  tap to-work
  settle
  shot work
  tap strip-chat
  settle
  shot chat-over
fi
turn 0
log > "$shots/local-log-$platform-$form.json"
node -e '
  const l = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
  for (const what of ["runner: thread", "runner: columns", "runner: sent"]) console.log(what, JSON.stringify(l.filter(e => e.what === what).at(-1)))' "$shots/local-log-$platform-$form.json"
echo "shots in $shots"
