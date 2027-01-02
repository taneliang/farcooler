#!/usr/bin/env bash
# The app on iOS Simulators (ov-2025, ov-2060), on the stand-in runner: iPhone Duo (ov-2098), a phone, the smallest iPad
# and the 13-inch one. `shoot` takes Needs you with its questions and with none, a ticket beside its list, the Board and
# the chat, upright and on its side, light and dark: 40 pictures of iPhone Duo, folded and open (ov-2230), and 20 of any
# other. `turn` checks that turning the device keeps the orchestrator's place and what is typed, and that the message box
# grows with its words.
# scripts/shell-shots.mjs checks where the parts go; the pictures are for the visual review.
#
#   scripts/ios-shell-shots.sh build <tests folder>
#   scripts/ios-shell-shots.sh parts <simulator udid> <tests folder> <output folder>
#   scripts/ios-shell-shots.sh pack <test build's .app> <tests folder> <file .tar.gz>
#   scripts/ios-shell-shots.sh shoot <test build's .app> <tests folder> <output folder> [duo|phone|ipad-mini|ipad-13 ...]
#   scripts/ios-shell-shots.sh turn <test build's .app> <tests folder> <output folder> [duo|phone|ipad-mini|ipad-13 ...]
#   scripts/ios-shell-shots.sh split <the trial's .app> <tests folder> <output folder> [duo|ipad-13|ipad-mini|phone ...]
#
# `split` walks the trial of the system's split view (ov-2274), in an app that scripts/split.sh built, and the app itself on an
# iPad (ov-2310): ios-shoot.mjs's FC_BARS says which.
#
# Needs a Mac with Xcode, and no one at it: the UI test in scripts/ios-frame
# opens the screens, and ios-frame/duo-pose.c folds and turns iPhone Duo. native.yml
# takes iPhone Duo when asked to (`shell_shots`). `pack` puts what that needs in one file, a
# tar, since an artifact's own zip drops the bit that lets the app run: `App.app` and `tests`. scripts/ios-shoot.mjs is `shoot` and `turn`, and holds each
# step's time limit (ov-2137).
#
# `parts` runs the native parts' checks (ov-2088), how the message box grows (ov-2313) and what is pasted in it (ov-2385), how the chat slides (ov-2271) and how
# the message box goes with the keyboard (ov-2314), on a Simulator that is up, with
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
  # Without it iPhone Duo stays as it boots, which costs those pictures and not this build.
  pose=$2/Build/Products/duo-pose
  { xcrun -sdk iphonesimulator clang -arch arm64 -mios-simulator-version-min=17.0 -framework CoreFoundation -framework IOKit \
      "$here/ios-frame/duo-pose.c" -o "$pose" && codesign -f -s - "$pose"; } || echo "duo-pose didn't build: iPhone Duo won't fold"
  ls "$2"/Build/Products/*.xctestrun
  exit
fi
if [ "${1-}" = pack ] && [ $# = 4 ]; then
  pack=$(mktemp -d)
  trap 'rm -rf "$pack"' EXIT
  mkdir -p "$pack/tests/Build"
  cp -R "$2" "$pack/App.app"
  cp -R "$3/Build/Products" "$pack/tests/Build/Products"
  tar -czf "$4" -C "$pack" .
  exit
fi
case ${1-} in shoot | turn | split) [ $# -lt 4 ] || exec node "$here/ios-shoot.mjs" "$@" ;; esac
[ "${1-}" = parts ] && [ $# = 4 ] || { sed -n '/^#   /p' "$0" >&2; exit 64; }
udid=$2 out=$4
tests=$(ls "$3"/Build/Products/*.xctestrun | head -1)
mkdir -p "$out"
out=$(cd "$out" && pwd) # the test writes there from inside the Simulator

log=$out/parts.log code=0
: > "$log"
# The test asks for its app to be ended, with a line in $out/quit: XCTest's own way can give up on a tired Mac (ov-2330).
# A simctl that hangs holds up no other: the test asks again, and says so when that does no good.
: > "$out/quit"
quits() {
  local had=0 now
  while :; do
    now=$(wc -l < "$out/quit")
    if ((now > had)); then
      had=$now
      xcrun simctl terminate "$udid" dev.farcooler.spike.test &
    fi
    sleep 0.2
  done
}
quits > "$out/quit.log" 2>&1 &
trap "kill $! 2> /dev/null || true" EXIT
# The message box's tests run first, so that a Mac that tires loses others before them (ov-2330). How the chat slides
# runs apart, so that one that fails, or takes the test runner with it, costs the others nothing (ov-2287).
run() {
  TEST_RUNNER_FC_QUIT=$out/quit TEST_RUNNER_FC_OUT=$out xcodebuild test-without-building -xctestrun "$tests" -destination "id=$udid" "$@" >> "$log" 2>&1
}
run -only-testing:Frame/FrameTests/testTheBoxGrows || code=1
run -only-testing:Frame/FrameTests/testTheBoxPastes || code=1
# The keyboard on the screen, which a Simulator leaves out while it takes the Mac's own. That setting is the Mac's, so only a
# CI Mac's is changed: elsewhere it is Simulator's I/O, Keyboard, Connect Hardware Keyboard, and the test says when none came.
xcrun simctl spawn "$udid" defaults write com.apple.keyboard.preferences DidShowContinuousPathIntroduction -bool true || true
[ -z "${CI-}" ] || defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false || true
run -only-testing:Frame/FrameTests/testTheBoxRises || code=1
run -only-testing:Frame/FrameTests/testTabsKeepThePlace -only-testing:Frame/FrameTests/testTabsKeepWhatIsTyped \
  -only-testing:Frame/FrameTests/testRowsStayFew || code=1
run -only-testing:Frame/FrameTests/testTheChatSlides || code=1
grep -E '^kept |^the box grows|^not kept|^turned to |^the tabs turned to |^the tabs, |^back from |^rows-|^slides, |^the box, |^main thread, |error: |Test Case .*(passed|failed)' "$log" || true
[ "$code" = 0 ] || tail -30 "$log"
exit "$code"
