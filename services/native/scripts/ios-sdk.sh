#!/usr/bin/env bash
# Says which Xcode builds the app, and fails unless its iOS SDK is 27.1 or later
# (ov-2098): an app built with an older one doesn't fill iPhone Duo's inner
# display. Below iOS 27 it stands in the middle at another iPhone's size; with
# 27.0 it stops short of the status bar's side
# (https://developer.apple.com/iphone-duo/prepare). GitHub's `xcode-27` image has
# it by default; `macos-latest` doesn't. Run first, so a changed image fails in
# seconds and not after a build that looks fine.
set -euo pipefail
sdk=$(xcrun --sdk iphoneos --show-sdk-version)
echo "$(xcodebuild -version | xargs), iOS SDK $sdk"
IFS=. read -r major minor _ <<< "$sdk"
[ "$major" -gt 27 ] || { [ "$major" -eq 27 ] && [ "${minor:-0}" -ge 1 ]; } || {
  echo "::error::The iOS SDK here is $sdk. The app needs 27.1 or later to fill iPhone Duo's display" >&2
  exit 1
}
