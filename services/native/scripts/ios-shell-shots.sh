#!/usr/bin/env bash
# The app's frame on iOS Simulators (ov-2025, ov-2060), on the stand-in runner:
# a phone, iPhone Duo (ov-2098), the smallest iPad (744 pt upright) and the 13-inch one (1024, and
# 1366 or 1376 on its side, the 1280 px band's sidebar). On each, 12 pictures:
# Needs you, the Board and the orchestrator, upright and on its side, light and
# dark. Then a check that turning the device keeps the orchestrator's place and
# what is typed. scripts/shell-shots.mjs checks where the parts go; the pictures
# are for the visual review. iPhone Duo's are of the display its Simulator boots
# on: no command or test is known to fold it.
#
#   scripts/ios-shell-shots.sh build <tests folder>
#   scripts/ios-shell-shots.sh parts <simulator udid> <tests folder> <output folder>
#   scripts/ios-shell-shots.sh shoot <test build's .app> <tests folder> <output folder> [phone|duo|ipad-mini|ipad-13 ...]
#
# Needs a Mac with Xcode, and no one at it: the UI test in scripts/ios-frame
# opens the screens and turns the device. native.yml runs it when asked to
# (`shell_shots`), each size on a Mac of its own.
#
# `parts` runs the native parts' checks (ov-2088) on a Simulator that is up, with
# the test build installed: native.yml's Simulator job runs it on every build.
#
# A test that fails leaves failed-<test>.png and .txt in the output folder: the
# screen, and all that XCTest saw on it.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
pkg=dev.farcooler.spike.test
say() { echo "$(date +%T) $*"; }

if [ "${1-}" = build ] && [ $# = 2 ]; then
  xcodebuild build-for-testing -project "$here/ios-frame/Frame.xcodeproj" -scheme Frame \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath "$2" ARCHS=arm64 COMPILER_INDEX_STORE_ENABLE=NO
  ls "$2"/Build/Products/*.xctestrun
  exit
fi
[ "${1-}" = parts ] && [ $# = 4 ] || [ "${1-}" = shoot ] && [ $# -ge 4 ] || { sed -n '/^#   /p' "$0" >&2; exit 64; }
mode=$1 app=$2 out=$4
tests=$(ls "$3"/Build/Products/*.xctestrun | head -1)
shift 4
[ $# -gt 0 ] || set -- phone duo ipad-mini ipad-13
mkdir -p "$out"
out=$(cd "$out" && pwd) # the test writes there from inside the Simulator

# The device whose name matches $1, on the newest runtime that this Xcode's SDK
# covers, since the image has later ones too, then on any; one is made when the
# image has none booted or listed.
device() {
  local sdk
  sdk=$(xcrun --sdk iphonesimulator --show-sdk-version)
  xcrun simctl list -j | node -e '
    const { devices, devicetypes, runtimes } = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const match = new RegExp(process.argv[1])
    const sdk = process.argv[2].split(".").map(Number)
    const later = key => { const [major, minor = 0] = key.match(/iOS-(.*)$/)[1].split("-").map(Number); return (major - sdk[0] || minor - (sdk[1] ?? 0)) > 0 }
    const newest = Object.entries(devices).filter(([k]) => k.includes("iOS")).sort(([a], [b]) => later(a) - later(b) || b.localeCompare(a, "en", { numeric: true })).flatMap(([, v]) => v)
    const found = newest.find(d => d.isAvailable && match.test(d.name))
    if (found) { console.log(found.udid); process.exit() }
    const type = devicetypes.filter(d => match.test(d.name)).at(-1)
    const runtime = runtimes.filter(r => r.isAvailable && r.identifier.includes("iOS")).at(-1)
    if (!type || !runtime) process.exit(1)
    console.log(require("child_process").execFileSync("xcrun", ["simctl", "create", type.name, type.identifier, runtime.identifier], { encoding: "utf8" }).trim())' "$1" "$sdk"
}

run() { # <udid> <log's name> <test>...
  local udid=$1 log=$out/$2.log only=() code=0
  shift 2
  for test in "$@"; do only+=("-only-testing:Frame/FrameTests/$test"); done
  xcodebuild test-without-building -xctestrun "$tests" -destination "id=$udid" "${only[@]}" > "$log" 2>&1 || code=$?
  grep -E '^shot |^not taken|^kept |^not kept|^turned to |^the tabs turned to |^back from |^rows-|error: |Test Case .*(passed|failed)' "$log" || true
  [ "$code" = 0 ] || tail -30 "$log"
  return "$code"
}

if [ "$mode" = parts ]; then
  TEST_RUNNER_FC_OUT=$out run "$app" parts testTabsKeepThePlace testTabsKeepWhatIsTyped testRowsStayFew || exit 1
  exit
fi

failed=0
for size in "$@"; do
  case $size in
    phone) match='^iPhone 1[5-9]' ;;
    duo) match='^iPhone Duo' ;;
    ipad-mini) match='^iPad mini' ;;
    ipad-13) match='^iPad (Pro|Air) .*13' ;;
    *) echo "no size $size" >&2; exit 64 ;;
  esac
  udid=$(device "$match") || { echo "no $size Simulator" >&2; exit 1; }
  say "$size: booting $udid"
  xcrun simctl boot "$udid" 2>/dev/null || true # already booted
  xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl install "$udid" "$app"
  for look in light dark; do
    say "$size: $look"
    xcrun simctl ui "$udid" appearance "$look"
    # xcodebuild hands the test each TEST_RUNNER_ variable, without the prefix.
    TEST_RUNNER_FC_OUT=$out TEST_RUNNER_FC_SIZE=$size TEST_RUNNER_FC_LOOK=$look run "$udid" "$size-$look" testPictures || failed=1
  done
  say "$size: turning"
  TEST_RUNNER_FC_OUT=$out TEST_RUNNER_FC_SIZE=$size run "$udid" "$size-turning" testTurningKeepsThePlace testTurningKeepsWhatIsTyped || failed=1
  say "$size: done"
  xcrun simctl terminate "$udid" "$pkg" 2>/dev/null || true
  xcrun simctl shutdown "$udid"
  # A picture that is upright still was drawn by the device's own edges: turned so the app is.
  for shot in "$out/ios-$size"-landscape-*.png; do
    [ -f "$shot" ] || continue
    dims=$(sips -g pixelWidth -g pixelHeight "$shot" | awk '/pixel/ { print $2 }' | xargs)
    [ "${dims% *}" -gt "${dims#* }" ] || sips -r 270 "$shot" >/dev/null
  done
  taken=$(find "$out" -name "ios-$size-*.png" | wc -l | tr -d ' ')
  # iPhone Duo's Simulator may not turn for a test (developer.apple.com/forums/thread/854490): each picture in the one
  # shape it has is then all there is, and the turning tests fail, saying so.
  if [ "$size" = duo ] && [ "$taken" = 6 ]; then echo "duo: 6 of 12 pictures, the Simulator did not turn"; continue; fi
  [ "$taken" = 12 ] || { echo "$size: $taken of 12 pictures" >&2; failed=1; }
done
exit "$failed"
