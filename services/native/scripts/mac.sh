#!/usr/bin/env bash
# The Mac app (ov-2260): the iPhone app's own project and JavaScript, built with Mac Catalyst (mac-catalyst.js), unsigned.
#
#   scripts/mac.sh build <output folder>
#       Leaves the app in the folder and prints its path. FC_TEST_BUILD=1 makes the test build, as for the iPhone.
#       Xcode goes on past an error, so a failed build names every file it reached that fails (ov-2278). What
#       depends on a failed target is not reached.
#   scripts/mac.sh open <test build's .app> <output folder>
#       Opens it on the chat and the four lists and takes each at three widths, then asks each native part whether it
#       works here (scripts/mac-shoot.mjs).
#   scripts/mac.sh split <the trial's .app> <output folder>
#       The trial of the system's split view instead (ov-2274, scripts/split-mac.mjs). scripts/split.sh says how it is built.
#
# Needs a Mac with Xcode 27.1, CocoaPods, this folder's packages (`npm ci`), and the core in .fc-web (`npm run core`, or
# CI's artifact). `open` takes over the Mac's screen, and the terminal it runs from needs Accessibility and Screen
# Recording in System Settings. native.yml does both when asked to (`mac`).
#
# It writes ios/ again, as the Mac's. For an iPhone build after it, run `expo prebuild --clean` without FC_MAC.
# Nothing here signs, and the pods aren't pinned as the iPhone's are (ov-2146): the Mac's are other pods, built from
# source. Give them pins of their own before the owner signs one.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
usage() { sed -n '/^#   scripts/p' "$0" >&2; exit 64; }

case ${1-} in
open | split)
  [ $# = 3 ] || usage
  exec node "$here/mac-shoot.mjs" "$2" "$3" "$1"
  ;;
build) [ $# = 2 ] || usage ;;
*) usage ;;
esac

mkdir -p "$2"
out=$(cd "$2" && pwd)
cd "$here/.."
export FC_MAC=1

npx expo prebuild --platform ios --clean --no-install
(cd ios && pod install)

workspace=$(ls -d ios/*.xcworkspace | head -1)
scheme=$(basename "$workspace" .xcworkspace)
log=$out/xcodebuild.log
# Each error once, though Xcode's log says one several times, then the files they are in.
failed() {
  grep -E 'error:|BUILD FAILED' "$log" | awk '!seen[$0]++' || true
  tail -40 "$log"
  echo 'Files that failed:'
  grep -oE '^/[^:]+:[0-9]+:[0-9]+: (fatal )?error:' "$log" | cut -d: -f1 | sort -u || true
}
# arm64 alone, as the Simulator's build: the linker signs such a binary for this Mac by itself, so it opens unsigned.
xcodebuild -workspace "$workspace" -scheme "$scheme" -configuration Release \
  -destination 'generic/platform=macOS,variant=Mac Catalyst' -derivedDataPath "$out/dd" \
  ARCHS=arm64 CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -showBuildTimingSummary -IDEBuildingContinueBuildingAfterErrors=YES build > "$log" 2>&1 \
  || { failed; exit 1; }

app=$out/$scheme.app
rm -rf "$app"
cp -R "$out/dd/Build/Products/Release-maccatalyst/$scheme.app" "$app"
# What the app must have in it, or it opens blank: its JavaScript, its core's page and the notification extension.
for part in Contents/Resources/main.jsbundle Contents/Resources/www.bundle Contents/PlugIns/FarCoolerNotify.appex; do
  [ -e "$app/$part" ] || { echo "$app has no $part" >&2; exit 1; }
done
echo "$app"
