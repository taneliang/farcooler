#!/usr/bin/env bash
# The app's frame on iOS Simulators (ov-2025): a phone, the smallest iPad and
# the 13-inch one, upright, light and dark, on the stand-in runner. Where the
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
    if (found) return console.log(found.udid)
    const type = devicetypes.filter(d => match.test(d.name)).at(-1)
    const runtime = runtimes.filter(r => r.isAvailable && r.identifier.includes("iOS")).at(-1)
    if (!type || !runtime) process.exit(1)
    console.log(require("child_process").execFileSync("xcrun", ["simctl", "create", type.name, type.identifier, runtime.identifier], { encoding: "utf8" }).trim())' "$1"
}

for want in 'phone:^iPhone 1[5-9]' 'ipad-mini:^iPad mini' 'ipad-13:^iPad (Pro|Air) .*13'; do
  name=${want%%:*}
  udid=$(device "${want#*:}") || { echo "no $name Simulator" >&2; exit 1; }
  xcrun simctl boot "$udid" 2>/dev/null || true # already booted
  xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl install "$udid" "$app"
  for look in light dark; do
    xcrun simctl ui "$udid" appearance "$look"
    for screen in needs board orchestrator; do
      xcrun simctl launch --terminate-running-process "$udid" "$pkg" -fcRun "$screen" >/dev/null
      sleep 12 # the core's wasm loads and the first screen draws
      xcrun simctl io "$udid" screenshot "$out/ios-$name-$screen-$look.png" >/dev/null
      echo "shot ios-$name-$screen-$look"
    done
  done
  xcrun simctl shutdown "$udid"
done
