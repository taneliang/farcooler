#!/usr/bin/env bash
# Opens the signed Mac app on a Mac that holds no key (ov-2264): what macOS makes of the app the owner will download.
#
#   mac-open.sh <FarCooler-mac.zip> <output folder>
#
# An app that claims what its profile doesn't allow is stopped by macOS as it opens, so one still running after a while
# is right about its profile, certificate and claims. It says nothing of signing in, which needs a person.
set -euo pipefail
zip=$1
mkdir -p "$2"
out=$(cd "$2" && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/mac-open.XXXXXX")
trap 'rm -rf "$work"' EXIT
fail() { echo "::error::$1"; exit 1; }
ditto -x -k "$zip" "$work"
app="$work/Far Cooler.app"
program="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw -o - -- "$app/Contents/Info.plist")"

codesign --verify --deep --strict "$app" 2>/dev/null || fail "The signature doesn't hold"
xcrun stapler validate "$app" > /dev/null || fail "Apple's answer is not stapled to it"
# As for a download: Gatekeeper's own answer. Its words name the owner, so only the kind is read.
spctl --assess --type execute -vv "$app" > "$work/assess" 2>&1 || fail "Gatekeeper would not open it"
grep -q 'source=Notarized Developer ID' "$work/assess" || fail "Gatekeeper doesn't take it for a notarised app"

open -n "$app" || fail "macOS would not open it"
running() { pgrep -f "$program" > /dev/null; }
for _ in $(seq 20); do if running; then break; fi; sleep 1; done
running || fail "It never started"
sleep "${FC_MAC_OPEN_SECONDS:-30}"
screencapture -x "$out/opened.png" || true
running || fail "It started, then stopped by itself"
pkill -f "$program" || true
echo "It opens, and was still running after ${FC_MAC_OPEN_SECONDS:-30} seconds. Gatekeeper takes it as a notarised app." | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
