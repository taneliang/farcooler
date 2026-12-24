#!/usr/bin/env bash
# The app's frame on iOS Simulators (ov-2025, ov-2060), on the stand-in runner:
# iPhone Duo (ov-2098), a phone, the smallest iPad (744 pt upright) and the 13-inch one (1024, and
# 1366 or 1376 on its side, the 1280 px band's sidebar). On each, 12 pictures:
# Needs you, the Board and the orchestrator, upright and on its side, light and
# dark. `turn` checks that turning the device keeps the orchestrator's place and
# what is typed. scripts/shell-shots.mjs checks where the parts go; the pictures
# are for the visual review. iPhone Duo's are of the display its Simulator boots
# on: no command or test is known to fold it.
#
#   scripts/ios-shell-shots.sh build <tests folder>
#   scripts/ios-shell-shots.sh parts <simulator udid> <tests folder> <output folder>
#   scripts/ios-shell-shots.sh shoot <test build's .app> <tests folder> <output folder> [duo|phone|ipad-mini|ipad-13 ...]
#   scripts/ios-shell-shots.sh turn <test build's .app> <tests folder> <output folder> [duo|phone|ipad-mini|ipad-13 ...]
#
# Needs a Mac with Xcode, and no one at it: the UI test in scripts/ios-frame
# opens the screens and turns the device. native.yml runs it when asked to
# (`shell_shots`). scripts/ios-shoot.mjs is `shoot` and `turn`, and holds each
# step's time limit (ov-2137).
#
# `parts` runs the native parts' checks (ov-2088) on a Simulator that is up, with
# the test build installed: native.yml's Simulator job runs it on every build.
#
# A test that fails leaves failed-<test>.png and .txt in the output folder: the
# screen, and all that XCTest saw on it. A step that hung leaves stuck-<size>-<n>
# .txt and .png there: which one, and the Simulator's state. out-of-time-<size>-<n> is the
# same for a size whose time ended, which doesn't mean that anything hung.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

if [ "${1-}" = build ] && [ $# = 2 ]; then
  xcodebuild build-for-testing -project "$here/ios-frame/Frame.xcodeproj" -scheme Frame \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath "$2" ARCHS=arm64 COMPILER_INDEX_STORE_ENABLE=NO
  ls "$2"/Build/Products/*.xctestrun
  exit
fi
case ${1-} in shoot | turn) [ $# -lt 4 ] || exec node "$here/ios-shoot.mjs" "$@" ;; esac
[ "${1-}" = parts ] && [ $# = 4 ] || { sed -n '/^#   /p' "$0" >&2; exit 64; }
udid=$2 out=$4
tests=$(ls "$3"/Build/Products/*.xctestrun | head -1)
mkdir -p "$out"
out=$(cd "$out" && pwd) # the test writes there from inside the Simulator

log=$out/parts.log code=0
TEST_RUNNER_FC_OUT=$out xcodebuild test-without-building -xctestrun "$tests" -destination "id=$udid" \
  -only-testing:Frame/FrameTests/testTabsKeepThePlace -only-testing:Frame/FrameTests/testTabsKeepWhatIsTyped \
  -only-testing:Frame/FrameTests/testRowsStayFew > "$log" 2>&1 || code=1
grep -E '^kept |^not kept|^turned to |^the tabs turned to |^back from |^rows-|error: |Test Case .*(passed|failed)' "$log" || true
[ "$code" = 0 ] || tail -30 "$log"
exit "$code"
