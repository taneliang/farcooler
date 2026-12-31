#!/bin/bash
# Signs the Mac app another job built, with Developer ID, and has Apple notarise it (ov-2264).
#
#   mac-sign.sh <app.tar> <build number> <output folder>
#
# Run by mac-app.yml's `sign` job alone, which holds the keys. As testflight-sign.sh, it runs only this checkout's files
# and the system's tools, and nothing of the app's. It leaves FarCooler-mac.zip in the folder: the app, signed,
# notarised and stapled, which means that a Mac can check Apple's answer with no network.
set -euo pipefail

app_tar=$1 build=$2 out=$3
here=$(cd "$(dirname "$0")" && pwd)
: "${RUNNER_TEMP:?for a CI runner only}" "${APPLE_TEAM_ID:?}" "${MACOS_CERTIFICATE:?}" "${MACOS_CERTIFICATE_PASSWORD:?}" "${MACOS_SIGN_IDENTITY:?}" "${APPLE_ID:?}" "${APPLE_APP_PASSWORD:?}"
APPLE_TEAM_ID=$(printf %s "$APPLE_TEAM_ID" | tr -d '[:space:]')
work=$(mktemp -d "$RUNNER_TEMP/mac-sign.XXXXXX")
keychain=$work/sign.keychain
trap 'security delete-keychain "$keychain" 2>/dev/null || true; rm -rf "$work"' EXIT
fail() { echo "::error::$1"; exit 1; }
plist() { plutil -extract "$2" raw -o - -- "$1"; }

bundle=$(node -p "require('$here/../app.json').expo.ios.bundleIdentifier")
notify=Contents/PlugIns/FarCoolerNotify.appex
updates=$(node "$here/mac-app.mjs" updates)

mkdir "$work/in"
tar -xf "$app_tar" -C "$work/in"
# No link out of the app: signing would follow it.
while IFS= read -r link; do
  case "$(readlink "$link")" in /*|*..*) fail "The app links outside itself" ;; esac
done < <(find "$work/in" -type l)
app=$work/in/FarCooler.app
info=$app/Contents/Info.plist
[ -d "$app" ] && [ "$(ls -A "$work/in")" = FarCooler.app ] || fail "The build does not hold one app"

# The app, held to what the owner asked for before any key is used.
[ "$(plist "$info" CFBundleIdentifier)" = "$bundle" ] || fail "The app is not $bundle"
[ "$(plist "$info" CFBundleVersion)" = "$build" ] || fail "The app is not build $build"
# A test build's marks (test-build.js, ov-2044).
if grep -rqaE 'farcooler-spike-test|dev\.farcooler\.spike\.test|fc-test-session' "$app"; then fail "This is a test build. Only the normal build is signed"; fi
[ -s "$app/Contents/Resources/main.jsbundle" ] || fail "The app has no JavaScript in it"
[ "$(lipo -archs "$app/Contents/MacOS/$(plist "$info" CFBundleExecutable)" | xargs)" = arm64 ] || fail "The app is not for Apple silicon alone"
want=FarCoolerNotify.appex
if [ "$updates" = on ]; then want="FarCoolerNotify.appex FarCoolerUpdater.bundle"; fi
[ "$(ls -A "$app/Contents/PlugIns" | sort | xargs)" = "$want" ] || fail "The app's PlugIns are not: $want"
[ "$(plist "$app/$notify/Contents/Info.plist" CFBundleIdentifier)" = "$bundle.notify" ] || fail "The notification extension is not $bundle.notify"
[ "$(plist "$app/$notify/Contents/Info.plist" CFBundleVersion)" = "$build" ] || fail "The notification extension is not build $build"
for extra in PlugIns Frameworks; do [ ! -e "$app/$notify/Contents/$extra" ] || fail "The notification extension holds $extra, which this script does not sign"; done
for extra in Library XPCServices Helpers Extensions; do [ ! -e "$app/Contents/$extra" ] || fail "The app holds $extra, which this script does not sign"; done
node "$here/mac-app.mjs" updates "$info" > /dev/null

# The profiles, from Apple's site and checked, then the claims they allow.
node "$here/mac-app.mjs" profiles "$work/profiles"
cp "$work/profiles/app.provisionprofile" "$app/Contents/embedded.provisionprofile"
cp "$work/profiles/notify.provisionprofile" "$app/$notify/Contents/embedded.provisionprofile"
node "$here/mac-app.mjs" entitlements "$work/profiles" > "$work/app.entitlements"
node "$here/mac-app.mjs" entitlements "$work/profiles" extension > "$work/notify.entitlements"

security create-keychain -p actions "$keychain"
security unlock-keychain -p actions "$keychain"
security set-keychain-settings "$keychain"
# codesign looks for the certificate's own issuers in the ones listed.
security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')
(umask 077; printf '%s' "$MACOS_CERTIFICATE" | base64 --decode > "$work/sign.p12")
security import "$work/sign.p12" -k "$keychain" -P "$MACOS_CERTIFICATE_PASSWORD" -T /usr/bin/codesign > /dev/null
rm -f "$work/sign.p12"
security set-key-partition-list -S apple-tool:,apple: -s -k actions "$keychain" > /dev/null

# codesign's own words name the certificate, and the log is public.
sign=(--force --options runtime --timestamp --keychain "$keychain" --sign "$MACOS_SIGN_IDENTITY")
step() { local what=$1; shift; "$@" > "$work/step.log" 2>&1 || fail "Signing failed: $what"; }
step "what is inside the app" "$here/mac-sign-inside.sh" "$app" "${sign[@]}"
step "the notification extension" codesign "${sign[@]}" --entitlements "$work/notify.entitlements" "$app/$notify"
step "the app" codesign "${sign[@]}" --entitlements "$work/app.entitlements" "$app"
step "the signature does not hold" codesign --verify --deep --strict "$app"
claims() { codesign -d --entitlements - --xml "$1" 2>/dev/null | plutil -convert json -o "$2" -- -; }
claims "$app" "$work/app.json"
node "$here/mac-app.mjs" signed "$work/app.json" "$work/profiles"
claims "$app/$notify" "$work/notify.json"
node "$here/mac-app.mjs" signed "$work/notify.json" "$work/profiles" extension
echo "Signed, with every entitlement the app claims and no other."

ditto -c -k --keepParent "$app" "$work/notary.zip"
"$here/../../../scripts/notarytool-retry.sh" submit "$work/notary.zip" \
  --apple-id "$APPLE_ID" --password "$APPLE_APP_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait --timeout 30m | tee "$work/notary.log"
# notarytool can end well after a refusal.
grep -qi 'status: *Accepted' "$work/notary.log" || fail "Apple did not notarise the app"
# Apple's answer can take a minute to reach where the stapler looks.
for attempt in 1 2 3 4 5; do
  if xcrun stapler staple "$app" > "$work/step.log" 2>&1; then break; fi
  [ "$attempt" -lt 5 ] || fail "Apple's answer could not be stapled to the app"
  sleep 20
done
mkdir -p "$out"
# Its name in Finder. A signature doesn't cover the folder's.
mv "$app" "$work/in/Far Cooler.app"
ditto -c -k --keepParent "$work/in/Far Cooler.app" "$out/FarCooler-mac.zip"
if [ "$updates" = on ]; then says="It looks for a newer version once a day."; else says="**Its updates are off:** there is no lasting update key yet, so a new version is a new download."; fi
echo "Build $build is signed with Developer ID, notarised and stapled. $says" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
