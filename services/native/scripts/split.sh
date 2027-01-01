#!/usr/bin/env bash
# The trial of the system's split view (ov-2274, src/test-setup/Split.tsx) in a build. react-native-screens 4 leaves its
# split view out unless RNS_GAMMA_ENABLED=1 is set as its pod is installed, and Expo's ready-made copy of it never has it.
#
#   scripts/split.sh prepare              puts the trial's native module in modules/ and has react-native-screens compiled
#   scripts/split.sh ios <output folder>  builds the test app for the iOS Simulator and prints its path
#
# `prepare` changes package.json and modules/ in this checkout, for native.yml's (`split_view`), which is thrown away.
# Never commit what it leaves: both are in the app's fingerprint. For the Mac app, run it before `scripts/mac.sh build`.
# Then set FC_TEST_BUILD=1 and RNS_GAMMA_ENABLED=1 for either build.
set -euo pipefail
cd "$(dirname "$0")/.."
case ${1-} in
prepare)
  rm -rf modules/fc-split
  cp -R test/split/module modules/fc-split
  npm pkg set --json 'expo.autolinking.ios.buildFromSource=["RNScreens"]'
  ;;
ios)
  [ $# = 2 ] || { sed -n '/^#   scripts/p' "$0" >&2; exit 64; }
  [ -d modules/fc-split ] || { echo 'run scripts/split.sh prepare first' >&2; exit 1; }
  mkdir -p "$2"
  out=$(cd "$2" && pwd)
  export FC_TEST_BUILD=1 RNS_GAMMA_ENABLED=1
  # Each part as it starts, so that a build that hangs says in which.
  at() { echo "$(date +%T) $1" >&2; }
  at 'expo prebuild'
  npx expo prebuild --platform ios --clean --no-install >&2
  at 'pod install'
  node scripts/scan-timeout.mjs >&2
  (cd ios && pod install) >&2
  workspace=$(ls -d ios/*.xcworkspace | head -1)
  scheme=$(basename "$workspace" .xcworkspace)
  log=$out/xcodebuild.log
  # Its errors are the run's own too, which GitHub shows to anyone. A job's log is only for someone signed in.
  failed() {
    grep -nE 'error:|BUILD FAILED' "$log" | tail -40 || true
    tail -40 "$log"
    grep -E 'error:|^ld: |Undefined symbol|^PhaseScriptExecution .* failed' "$log" | awk '!seen[$0]++' | head -8 | sed "s|$PWD/||g; s/^/::error::/" || true
  }
  at 'xcodebuild'
  xcodebuild -workspace "$workspace" -scheme "$scheme" -configuration Release \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath "$out/dd" ARCHS=arm64 \
    CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO -showBuildTimingSummary build > "$log" 2>&1 \
    || { failed >&2; exit 1; }
  ls -d "$out"/dd/Build/Products/Release-iphonesimulator/*.app | head -1
  ;;
*) sed -n '/^#   scripts/p' "$0" >&2; exit 64 ;;
esac
