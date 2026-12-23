#!/bin/bash
# Signs the archive another job built and sends it to TestFlight (ov-2067).
#
#   testflight-sign.sh <archive.tar> <build number>
#
# Run by testflight.yml's `sign` job alone, on a Mac runner. It holds the App
# Store Connect key and runs only this checkout's files and Apple's tools: no
# package, pod or script of the app's.
#
# Apple holds the distribution certificate (cloud signing), as it did for the
# old Swift app: the export asks for it with an Admin key and
# -allowProvisioningUpdates, which also makes the profile. No certificate is
# imported, and none is created: a runner's own would be lost with it, and the
# account may hold only a few (docs/releasing.md before ov-1497).
set -euo pipefail

archive_tar=$1 build=$2
here=$(cd "$(dirname "$0")" && pwd)
: "${RUNNER_TEMP:?for a CI runner only}" "${APP_STORE_KEY_ID:?}" "${APP_STORE_ISSUER_ID:?}" "${APP_STORE_KEY_P8:?}" "${APPLE_TEAM_ID:?}"
work=$(mktemp -d "$RUNNER_TEMP/testflight.XXXXXX")
trap 'rm -rf "$work"' EXIT
fail() { echo "::error::$1"; exit 1; }
plist() { plutil -extract "$2" raw -o - -- "$1"; }

bundle=$(node -p "require('$here/../app.json').expo.ios.bundleIdentifier")

# The app, held to what the owner asked for before any key is used.
check_app() {
  local app=$1
  [ "$(plist "$app/Info.plist" CFBundleIdentifier)" = "$bundle" ] || fail "The app is not $bundle"
  [ "$(plist "$app/Info.plist" CFBundleVersion)" = "$build" ] || fail "The app is not build $build"
  # A test build's marks (test-build.js, ov-2044).
  if grep -rqaE 'farcooler-spike-test|dev\.farcooler\.spike\.test|fc-test-session' "$app"; then fail "This is a test build. Only the normal build is uploaded"; fi
  [ -s "$app/main.jsbundle" ] || fail "The app has no JavaScript in it"
  for extra in PlugIns Extensions Watch; do [ ! -e "$app/$extra" ] || fail "The app holds $extra, which this script does not sign"; done
}

mkdir "$work/in"
tar -xf "$archive_tar" -C "$work/in"
# No link out of the archive: signing would follow it.
while IFS= read -r link; do
  case "$(readlink "$link")" in /*|*..*) fail "The archive links outside itself" ;; esac
done < <(find "$work/in" -type l)
archive=$work/in/FarCooler.xcarchive
apps=("$archive"/Products/Applications/*.app)
[ "${#apps[@]}" -eq 1 ] && [ -d "${apps[0]}" ] || fail "The archive does not hold one app"
app=${apps[0]}
check_app "$app"
node "$here/testflight.mjs" guard "$build"

# The archive was built unsigned. Export copies the entitlements from the app's
# signature, so it gets a keyless one that holds them, inside out.
node "$here/testflight.mjs" entitlements > "$work/app.entitlements"
if [ -d "$app/Frameworks" ]; then
  find "$app/Frameworks" -mindepth 1 -maxdepth 1 \( -name '*.framework' -o -name '*.dylib' \) -exec codesign --force --sign - {} \;
fi
codesign --force --sign - --entitlements "$work/app.entitlements" "$app"

export API_PRIVATE_KEYS_DIR=$work/private_keys
node "$here/testflight.mjs" write-key "$API_PRIVATE_KEYS_DIR"
node "$here/testflight.mjs" export-options > "$work/ExportOptions.plist"

# Up to three tries: runners have lost their network mid-export, and exporting is
# safe to repeat. The upload is not tried again: one that landed and then
# reported an error would be refused as a duplicate.
for attempt in 1 2 3; do
  rm -rf "$work/out"
  if xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$work/ExportOptions.plist" -exportPath "$work/out" \
    -allowProvisioningUpdates -authenticationKeyID "$APP_STORE_KEY_ID" -authenticationKeyIssuerID "$APP_STORE_ISSUER_ID" \
    -authenticationKeyPath "$API_PRIVATE_KEYS_DIR/AuthKey_$APP_STORE_KEY_ID.p8" > "$work/export.log" 2>&1; then break; fi
  grep -E 'error:|EXPORT FAILED' "$work/export.log" | sort -u | head -20 || true
  if grep -q 'Cloud signing permission error' "$work/export.log"; then fail "The App Store Connect key is not an Admin key. Make a new one with the Admin role"; fi
  [ "$attempt" -lt 3 ] || fail "The export failed three times"
  sleep 20
done

ipas=("$work"/out/*.ipa)
[ "${#ipas[@]}" -eq 1 ] && [ -f "${ipas[0]}" ] || fail "The export made no app"
ipa=${ipas[0]}
mkdir "$work/ipa"
unzip -q "$ipa" -d "$work/ipa"
signed=("$work"/ipa/Payload/*.app)
check_app "${signed[0]}"
codesign --verify --deep --strict "${signed[0]}"
codesign -d --entitlements - --xml "${signed[0]}" 2>/dev/null | plutil -convert json -o "$work/signed.json" -- -
node "$here/testflight.mjs" signed "$work/signed.json"

status=0
xcrun altool --upload-app -f "$ipa" -t ios --apiKey "$APP_STORE_KEY_ID" --apiIssuer "$APP_STORE_ISSUER_ID" > "$work/upload.log" 2>&1 || status=$?
# altool has ended with 0 after saying it failed.
if [ "$status" -ne 0 ] || grep -qE 'UPLOAD FAILED|ERROR ITMS|Failed to upload' "$work/upload.log"; then
  grep -iE 'error|failed' "$work/upload.log" | head -20 || true
  if grep -qE '90382|Upload limit reached' "$work/upload.log"; then fail "Apple's daily upload limit for this app is reached. Try again tomorrow"; fi
  fail "The upload failed"
fi
said="Build $build of $bundle is with Apple. TestFlight usually shows it within 15 minutes; Apple emails you if it finds a problem."
echo "$said"
echo "$said" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
