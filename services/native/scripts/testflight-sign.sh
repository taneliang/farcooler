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
#
# OTHER_MAC, if set, names the image to export on when this Mac's Xcode, older
# than the one that built the app, refuses the archive (ov-2163). The script then
# ends well with `refused=true` in the step's outputs and nothing uploaded. Any
# other fault still fails. `uploaded=true` says Apple has the build.
set -euo pipefail

archive_tar=$1 build=$2
here=$(cd "$(dirname "$0")" && pwd)
: "${RUNNER_TEMP:?for a CI runner only}" "${APP_STORE_KEY_ID:?}" "${APP_STORE_ISSUER_ID:?}" "${APP_STORE_KEY_P8:?}" "${APPLE_TEAM_ID:?}"
# As testflight.mjs reads them: a secret pasted on a phone can end in a newline.
APP_STORE_KEY_ID=$(printf %s "$APP_STORE_KEY_ID" | tr -d '[:space:]')
APP_STORE_ISSUER_ID=$(printf %s "$APP_STORE_ISSUER_ID" | tr -d '[:space:]')
work=$(mktemp -d "$RUNNER_TEMP/testflight.XXXXXX")
trap 'rm -rf "$work"' EXIT
fail() { echo "::error::$1"; exit 1; }
# What a log of Apple's tools says went wrong, in this script's words. The run's
# log is public and Apple's own lines can name a person, a team or a certificate,
# so none of them is printed: only what is matched here, and Apple's number for it.
why() {
  local log=$1 said='' code
  known=''
  known() { if grep -qiE "$1" "$log"; then echo "Apple's tool: $2"; said=1 known=1; fi; }
  known 'agreement|PLA Update' "an agreement has to be signed at developer.apple.com/account"
  known 'unauthenticated|not authenticated|authentication (failed|credentials)|unable to authenticate|No Accounts' "the App Store Connect key was not accepted"
  known 'No profiles? for|requires a provisioning profile' "there is no profile for $bundle, and none was made"
  known "profile .*doesn[^ ]*t (support|include)" "the profile lacks something the app claims or is signed with"
  known 'No signing certificate|No certificate for team' "there is no distribution certificate to sign with"
  known 'maximum number of (allowed )?certificates|certificate limit' "the account can hold no more certificates"
  known 'network connection|timed out|could not connect|appears to be offline' "the network failed"
  known 'bundle version must be higher|already been (used|uploaded)|redundant binary' "a build with this number or a higher one is already there"
  for code in $({ grep -oE 'ITMS-[0-9]{4,5}|\(9[0-9]{4}\)' "$log" || true; } | tr -cd '0-9\n' | sort -u | head -5); do
    echo "Apple's error number: $code"; said=1
  done
  [ -n "$said" ] || echo "Apple's tool gave a reason this script doesn't know. Its words are kept out of this public log"
}
plist() { plutil -extract "$2" raw -o - -- "$1"; }

bundle=$(node -p "require('$here/../app.json').expo.ios.bundleIdentifier")
# Its one extension, which opens the notices a runner sealed (notify-extension.js, ov-2075).
notify=PlugIns/FarCoolerNotify.appex

# The app, held to what the owner asked for before any key is used.
check_app() {
  local app=$1
  [ "$(plist "$app/Info.plist" CFBundleIdentifier)" = "$bundle" ] || fail "The app is not $bundle"
  [ "$(plist "$app/Info.plist" CFBundleVersion)" = "$build" ] || fail "The app is not build $build"
  # A test build's marks (test-build.js, ov-2044).
  if grep -rqaE 'farcooler-spike-test|dev\.farcooler\.spike\.test|fc-test-session' "$app"; then fail "This is a test build. Only the normal build is uploaded"; fi
  [ -s "$app/main.jsbundle" ] || fail "The app has no JavaScript in it"
  for extra in Extensions Watch; do [ ! -e "$app/$extra" ] || fail "The app holds $extra, which this script does not sign"; done
  [ -d "$app/$notify" ] || fail "The app has no notification extension"
  [ "$(ls -A "$app/PlugIns")" = "$(basename "$notify")" ] || fail "The app holds another extension, which this script does not sign"
  [ "$(plist "$app/$notify/Info.plist" CFBundleIdentifier)" = "$bundle.notify" ] || fail "The notification extension is not $bundle.notify"
  [ "$(plist "$app/$notify/Info.plist" CFBundleVersion)" = "$build" ] || fail "The notification extension is not build $build"
  for extra in PlugIns Frameworks; do [ ! -e "$app/$notify/$extra" ] || fail "The notification extension holds $extra, which this script does not sign"; done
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
node "$here/testflight.mjs" entitlements extension > "$work/notify.entitlements"
codesign --force --sign - --entitlements "$work/notify.entitlements" "$app/$notify"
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
  if grep -q 'Cloud signing permission error' "$work/export.log"; then fail "The App Store Connect key is not an Admin key. Make a new one with the Admin role"; fi
  why "$work/export.log"
  if [ "$attempt" -eq 3 ]; then
    # Apple documents no wording for a refused archive, so any reason `why` doesn't
    # know counts as one. The export sends nothing, so another Mac can repeat it.
    if [ -n "${OTHER_MAC:-}" ] && [ -z "$known" ]; then
      echo "::warning::This Mac's Xcode would not export the app. Nothing was uploaded. The next job signs it on $OTHER_MAC"
      echo "refused=true" >> "$GITHUB_OUTPUT"
      exit 0
    fi
    fail "The export failed three times"
  fi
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
codesign -d --entitlements - --xml "${signed[0]}/$notify" 2>/dev/null | plutil -convert json -o "$work/notify.json" -- -
node "$here/testflight.mjs" signed "$work/notify.json" extension

status=0
xcrun altool --upload-app -f "$ipa" -t ios --apiKey "$APP_STORE_KEY_ID" --apiIssuer "$APP_STORE_ISSUER_ID" > "$work/upload.log" 2>&1 || status=$?
# altool has ended with 0 after saying it failed.
if [ "$status" -ne 0 ] || grep -qE 'UPLOAD FAILED|ERROR ITMS|Failed to upload|\*\*\* Error' "$work/upload.log"; then
  if grep -qE '90382|Upload limit reached' "$work/upload.log"; then fail "Apple's daily upload limit for this app is reached. Try again tomorrow"; fi
  why "$work/upload.log"
  fail "The upload failed"
fi
grep -qiE 'No errors uploading|UPLOAD SUCCEEDED' "$work/upload.log" ||
  fail "Apple's tool did not say whether it took the build. Look for build $build in TestFlight before you upload again"
said="Build $build of $bundle is with Apple. TestFlight usually shows it within 15 minutes; Apple emails you if it finds a problem."
echo "$said"
echo "uploaded=true" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "$said" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
