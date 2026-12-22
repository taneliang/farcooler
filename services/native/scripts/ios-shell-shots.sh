#!/usr/bin/env bash
# The app's frame on iOS Simulators (ov-2025), light and dark, on the stand-in
# runner: a phone (390 pt class), the smallest iPad (744) and the 13-inch one
# upright (1024) and on its side (1366 or 1376, the 1280 px band's sidebar). Where the
# parts go and the turn are checked by scripts/shell-shots.mjs; these are
# pictures for the visual review.
#
#   scripts/ios-shell-shots.sh <path to a test build's .app> <output folder>
#
# Needs a Mac with Xcode, and no one at it: each screen is a launch argument
# (src/test-setup/on.tsx). native.yml runs it when asked to (`shell_shots`).
set -euo pipefail
app=$1 out=$2
pkg=dev.farcooler.spike.test
mkdir -p "$out"

# The newest runtime's device whose name matches $1; one is made when the
# image has none booted or listed.
device() {
  xcrun simctl list -j | node -e '
    const { devices, devicetypes, runtimes } = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const match = new RegExp(process.argv[1])
    const newest = Object.entries(devices).filter(([k]) => k.includes("iOS")).sort(([a], [b]) => b.localeCompare(a, "en", { numeric: true })).flatMap(([, v]) => v)
    const found = newest.find(d => d.isAvailable && match.test(d.name))
    if (found) { console.log(found.udid); process.exit() }
    const type = devicetypes.filter(d => match.test(d.name)).at(-1)
    const runtime = runtimes.filter(r => r.isAvailable && r.identifier.includes("iOS")).at(-1)
    if (!type || !runtime) process.exit(1)
    console.log(require("child_process").execFileSync("xcrun", ["simctl", "create", type.name, type.identifier, runtime.identifier], { encoding: "utf8" }).trim())' "$1"
}

shots() { # <udid> <name>
  for look in light dark; do
    xcrun simctl ui "$1" appearance "$look"
    for screen in needs board orchestrator; do
      xcrun simctl launch --terminate-running-process "$1" "$pkg" -fcRun "$screen" >/dev/null
      sleep 12 # the core's wasm loads and the first screen draws
      xcrun simctl io "$1" screenshot "$out/ios-$2-$screen-$look.png" >/dev/null
      echo "shot ios-$2-$screen-$look"
    done
  done
}

for want in 'phone:^iPhone 1[5-9]' 'ipad-mini:^iPad mini' 'ipad-13:^iPad (Pro|Air) .*13'; do
  name=${want%%:*}
  udid=$(device "${want#*:}") || { echo "no $name Simulator" >&2; exit 1; }
  xcrun simctl boot "$udid" 2>/dev/null || true # already booted
  xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl install "$udid" "$app"
  shots "$udid" "$name"
  if [ "$name" = ipad-13 ]; then
    # simctl can't turn a device, so a copy of the app that knows only landscape is installed over it.
    side=$(mktemp -d)/$(basename "$app")
    cp -R "$app" "$side"
    plist=$side/Info.plist
    for key in 'UISupportedInterfaceOrientations' 'UISupportedInterfaceOrientations~ipad'; do
      /usr/libexec/PlistBuddy -c "Delete :$key" "$plist" 2>/dev/null || true
      /usr/libexec/PlistBuddy -c "Add :$key array" -c "Add :$key:0 string UIInterfaceOrientationLandscapeRight" "$plist"
    done
    /usr/libexec/PlistBuddy -c 'Delete :UIRequiresFullScreen' "$plist" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c 'Add :UIRequiresFullScreen bool true' "$plist"
    xcrun simctl install "$udid" "$side"
    shots "$udid" ipad-13-landscape
    rm -rf "$(dirname "$side")"
    # The picture is the device's own, upright: turned so the app is.
    for shot in "$out"/ios-ipad-13-landscape-*.png; do
      size=$(sips -g pixelWidth -g pixelHeight "$shot" | awk '/pixel/ { print $2 }' | xargs)
      [ "${size% *}" -gt "${size#* }" ] || sips -r 270 "$shot" >/dev/null
    done
  fi
  xcrun simctl shutdown "$udid"
done
