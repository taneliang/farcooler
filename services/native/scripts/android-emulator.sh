#!/usr/bin/env bash
# One headless Android emulator for native.yml's Android job (ov-2043), on a
# host with KVM:
#
#   scripts/android-emulator.sh start phone|tablet <out dir>
#   scripts/android-emulator.sh pane  phone|tablet <release apk> <out dir>
#   scripts/android-emulator.sh parts phone|tablet <release apk> <out dir> <test provider apk>
#   scripts/android-emulator.sh stop
#
# start  makes the AVD, boots it and waits until it is up.
#          phone   1080 x 2400 at 420 dpi: 411 x 914 dp (a Pixel 7's)
#          tablet  1600 x 2560 at 320 dpi: 800 x 1280 dp, upright as made
# pane   puts the orchestrator pane on a real runner (scripts/workday.mjs, from
#        $CARGO_TARGET_DIR/debug or $FC_BIN) and shoots it upright and
#        landscape (scripts/pane-device-shots.sh).
# parts  checks the native tab bar, the native list (ov-2088) and pasting (ov-2385): scripts/parts-walk.mjs. The test
#        provider (test/passkey-provider) is the app that copies what is pasted.
#
# The image is AOSP's Android 16, with no Play services: its Credential
# Manager answers "no provider" until one is turned on, which is what
# signin-walk.sh expects, and nothing on it wants a Google account.
#
# The AVD is written here, not by avdmanager, so its size, density and
# keyboard are the ones named here on any SDK version.
set -euo pipefail
IMAGE=${FC_ANDROID_IMAGE:-system-images/android-36/default/x86_64}
here=$(cd "$(dirname "$0")/.." && pwd)
export ANDROID_AVD_HOME=${ANDROID_AVD_HOME:-$HOME/.android/avd}
PATH=$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH
# Every adb call here, and in the walks run from here, is to this emulator
# alone: a shared host may have another's running.
PORT=${FC_EMULATOR_PORT:-5560}
# The local test setup's port on this computer (the phone's is always 8787). Two walks at once need two, and two
# emulators (FC_EMULATOR_PORT).
export LOCAL_PORT=${LOCAL_PORT:-8787}
export ANDROID_SERIAL=emulator-$PORT
# shellcheck source=android-dialogs.sh
. "$here/scripts/android-dialogs.sh"

make_avd() {
  local form=$1 width height density
  case $form in
    phone) width=1080 height=2400 density=420 ;;
    tablet) width=1600 height=2560 density=320 ;;
    *) echo "form: phone or tablet" >&2; exit 2 ;;
  esac
  local avd=$ANDROID_AVD_HOME/fc-$form.avd
  rm -rf "$avd"
  mkdir -p "$avd"
  cat > "$ANDROID_AVD_HOME/fc-$form.ini" <<INI
avd.ini.encoding=UTF-8
path=$avd
target=$(basename "$(dirname "$(dirname "$IMAGE")")")
INI
  # No hardware keyboard, so a tapped box raises the on-screen one, as on a phone.
  cat > "$avd/config.ini" <<INI
AvdId=fc-$form
PlayStore.enabled=false
abi.type=x86_64
avd.ini.encoding=UTF-8
disk.dataPartition.size=4G
hw.accelerometer=yes
hw.cpu.arch=x86_64
hw.cpu.ncore=4
hw.initialOrientation=portrait
hw.keyboard=no
hw.lcd.density=$density
hw.lcd.height=$height
hw.lcd.width=$width
hw.mainKeys=no
hw.ramSize=4096
image.sysdir.1=$IMAGE/
showDeviceFrame=no
tag.id=default
INI
}

# Starts this walk's own local test setup, logging to $1, and leaves its PID in `server`. Fails if it can't listen:
# the walk would otherwise read whatever else holds the port.
local_setup() {
  node "$here/local/server.mjs" --port "$LOCAL_PORT" > "$1" 2>&1 &
  server=$!
  for _ in $(seq 60); do
    grep -q '^local test setup on ' "$1" && return 0
    kill -0 "$server" 2>/dev/null || break
    sleep 1
  done
  echo "no local test setup on port $LOCAL_PORT:" >&2
  cat "$1" >&2
  return 1
}

start() {
  local form=$1 out=$2 pid
  mkdir -p "$out"
  [ -w /dev/kvm ] || { echo "no writable /dev/kvm: this emulator needs KVM" >&2; exit 1; }
  if adb devices | grep "^$ANDROID_SERIAL" >/dev/null; then echo "$ANDROID_SERIAL is already running" >&2; exit 1; fi
  make_avd "$form"
  # -accel on: fail rather than fall back to software, where the guest starves (ov-1963).
  nohup emulator -avd "fc-$form" -port "$PORT" -accel on -no-window -no-audio -no-boot-anim -no-snapshot \
    -no-metrics -camera-back none -camera-front none -gpu swiftshader_indirect > "$out/emulator-$form.log" 2>&1 < /dev/null &
  pid=$!
  local began=$SECONDS
  until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
    if ! kill -0 "$pid" 2>/dev/null || [ $((SECONDS - began)) -gt 600 ]; then
      echo "the $form emulator did not boot:" >&2
      tail -40 "$out/emulator-$form.log" >&2
      exit 1
    fi
    sleep 2
  done
  adb wait-for-device
  # The package service answers a little after boot_completed.
  until adb shell pm path android >/dev/null 2>&1; do
    [ $((SECONDS - began)) -gt 600 ] && { echo "no package service" >&2; exit 1; }
    sleep 2
  done
  # The first boot is when System UI hangs: its dialog covered the pane in the first run (ov-2066).
  no_dialogs || true
  adb shell wm dismiss-keyguard || true
  adb shell settings put system screen_off_timeout 1800000
  adb shell svc power stayon true || true
  for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
    adb shell settings put global $scale 0
  done
  echo "$form emulator up in $((SECONDS - began)) s: $(adb shell wm size | tr -d '\r'), $(adb shell wm density | tr -d '\r')," \
    "Android $(adb shell getprop ro.build.version.release | tr -d '\r')," \
    "WebView $(adb shell dumpsys package com.android.webview | sed -n 's/.*versionName=//p' | head -1 | tr -d '\r')"
}

stop() {
  adb emu kill >/dev/null 2>&1 || true
  # The next one takes the same port, so wait for this one to be gone.
  for _ in $(seq 60); do
    adb devices | grep "^$ANDROID_SERIAL" >/dev/null || return 0 # not -q: under pipefail its early exit reads as none
    sleep 1
  done
  echo "the emulator is still there" >&2
  return 1
}

pane() {
  local form=$1 apk=$2 out=$3
  local bin=${FC_BIN:-${CARGO_TARGET_DIR:-$here/../../target}/debug} address port status=0
  mkdir -p "$out"
  local server
  local_setup "$out/server-$form.log" || return 1
  node "$here/scripts/workday.mjs" --cli "$bin/farcooler" --workday-runner "$bin/examples/web_workday_runner" \
    > "$out/address" 2> "$out/runner-$form.log" &
  local runner=$!
  # shellcheck disable=SC2064 # the two PIDs as they are now
  trap "kill $server $runner 2>/dev/null || true; wait $runner 2>/dev/null || true" EXIT
  for _ in $(seq 120); do [ -s "$out/address" ] && break; sleep 1; done
  address=$(head -1 "$out/address")
  rm "$out/address" # a launch token: used once below, and no artifact's business
  [ -n "$address" ] || { echo "the runner printed no address:" >&2; cat "$out/runner-$form.log" >&2; return 1; }
  port=$(node -p 'new URL(process.argv[1]).port' "$address")
  # The emulator's 127.0.0.1 is this computer's: farcooler web takes no other host.
  adb reverse tcp:8787 "tcp:$LOCAL_PORT"
  adb reverse "tcp:$port" "tcp:$port"
  adb install -r "$apk"
  adb shell pm clear dev.farcooler.spike.test >/dev/null
  adb shell pm grant dev.farcooler.spike.test android.permission.POST_NOTIFICATIONS || true
  echo "The pane's runner: a real one, the disposable workday core (crates/daemon/examples/web_workday_runner.rs) behind farcooler web. Its orchestrator is a stub (a sleep, not claude), so it refuses the message sent from the pane, and the pane says so." | tee "$out/runner.txt"
  "$here/scripts/pane-device-shots.sh" android "$address" "$out" "$form" || status=$?
  if [ $status != 0 ]; then
    quick_adb exec-out screencap -p > "$out/android-$form-failed.png" || true
    quick_adb logcat -d -t 2000 > "$out/logcat-$form.txt" || true
    curl -s "localhost:$LOCAL_PORT/log" > "$out/local-log-$form-failed.json" || true
  fi
  return $status
}

parts() {
  local form=$1 apk=$2 out=$3 copies=$4 status=0
  mkdir -p "$out"
  local server
  local_setup "$out/server-$form.log" || return 1
  # shellcheck disable=SC2064 # the PID as it is now
  trap "kill $server 2>/dev/null || true" EXIT
  adb reverse tcp:8787 "tcp:$LOCAL_PORT"
  adb install -r "$apk"
  adb install -r "$copies"
  adb shell pm clear dev.farcooler.spike.test >/dev/null
  adb shell pm grant dev.farcooler.spike.test android.permission.POST_NOTIFICATIONS || true
  node "$here/scripts/parts-walk.mjs" "$out" "$form" || status=$?
  curl -s "localhost:$LOCAL_PORT/log" > "$out/local-log-$form.json" || true
  [ $status = 0 ] || quick_adb logcat -d -t 2000 > "$out/logcat-$form.txt" || true
  return $status
}

case ${1:-} in
  start) start "$2" "$3" ;;
  pane) pane "$2" "$3" "$4" ;;
  parts) parts "$2" "$3" "$4" "$5" ;;
  stop) stop ;;
  *) echo "usage: $0 start phone|tablet OUT | pane phone|tablet APK OUT | parts phone|tablet APK OUT PROVIDER | stop" >&2; exit 2 ;;
esac
