#!/usr/bin/env bash
# Device sign-in on one headless emulator (ov-1965), and the release APK's
# own checks:
#
#   1. R8 kept Credential Manager's Play services provider in the APK
#      (fc-device's consumer-rules.pro): without it every passkey call in a
#      release build answers "no provider dependencies found".
#   2. The APK's signing certificate, as proto/android-apps.json would list
#      it. The local test setup is started with it (--android-cert), so the
#      stand-in runner takes this build's assertions as the runner would
#      take a listed build's.
#   3. Install, run the device checks, and read what the device said:
#      - the session key: made in the Keystore, and the stand-in checked its
#        signature over a challenge (raw bytes, r then s, as fc-web signs);
#      - the passkey: on an image with Play services and a Google account,
#        signed in from android:apk-key-hash:<this APK's certificate>, the key
#        enrolled and two reconnects signed by it; on the AOSP image, which
#        has no Play services, Credential Manager answers no_provider, which
#        is the walk's expected answer there.
#
#   scripts/signin-walk.sh <release apk> <out dir> [--play | --apk-only]
#
# <apk> is a test build, the only kind with the device checks in it (ov-2044):
# prebuilt and assembled with FC_TEST_BUILD=1 (README.md, "The test build").
#
# --apk-only runs steps 1 and 2 alone, with no device: what a host with no
# emulator can check of a release build.
#
# --play says the image has Play services and a signed-in Google account, so
# a passkey sign-in is expected. A passkey for app.canary.farcooler.com also
# needs that host's assetlinks.json to list this APK's certificate, which a
# debug build's never is: so a full sign-in is the physical phone's test
# (reports/ov-1965, "On a phone"), with a test build whose own package name and
# certificate are listed (README.md, "The test build").
#
# One emulator only, headless, at low priority, and nothing else running
# (Carson's load limit): the recipe is scripts/android-walk.sh's. Needs
# $ANDROID_HOME's build-tools (dexdump, apksigner) and platform-tools.
set -euo pipefail
apk=$1
out=$2
play=${3:-}
here=$(cd "$(dirname "$0")/.." && pwd)
pkg=dev.farcooler.spike.test # the test build (test-build.js)
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
mkdir -p "$out"

# 1. R8 kept the provider.
dex=$(mktemp -d "${FARCOOLER_SCRATCH:-$out}/dex.XXXX")
unzip -q -o "$apk" 'classes*.dex' -d "$dex"
# Dumped whole first: under pipefail, grep -q's early exit would fail dexdump
# with SIGPIPE, and a kept class would read as stripped.
for f in "$dex"/classes*.dex; do "$tools/dexdump" "$f"; done > "$dex/dump.txt"
if ! grep -q "Class descriptor  : 'Landroidx/credentials/playservices/CredentialProviderPlayServicesImpl;'" "$dex/dump.txt"; then
  echo "R8 stripped androidx.credentials.playservices from $apk" >&2
  exit 1
fi
echo "R8 kept CredentialProviderPlayServicesImpl"

# 2. The certificate.
# Older apksigners say `Signer #1 certificate`, build-tools 37's `V2 Signer: certificate`.
cert=$("$tools/apksigner" verify --print-certs "$apk" | sed -n -E 's/^(Signer #1|V[0-9]+ Signer:) certificate SHA-256 digest: //p' | head -1 | tr a-f A-F | sed 's/../&:/g; s/:$//')
[ -n "$cert" ] || { echo "apksigner named no signing certificate for $apk" >&2; exit 1; }
echo "signed by $cert"
echo "{\"sha256_cert_fingerprints\":[\"$cert\"]}" > "$out/cert.json"
[ "$play" = --apk-only ] && exit 0

# 3. The device.
node "$here/local/server.mjs" --android-cert "$cert" > "$out/server.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null || true' EXIT
for _ in $(seq 30); do curl -sf localhost:8787/log >/dev/null && break; sleep 1; done
adb reverse tcp:8787 tcp:8787 >/dev/null 2>&1 || true

log() { curl -s localhost:8787/log; }
said() { log | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8")).filter(e=>e.what===process.argv[1]);console.log(JSON.stringify(l.at(-1)??null))' "$1"; }
want() {
  local what=$1 until=$(( $(date +%s) + ${2:-900} ))
  while [ "$(said "$what")" = null ]; do
    [ "$(date +%s)" -gt "$until" ] && { echo "no '$what' in time" >&2; return 1; }
    sleep 5
  done
}

adb install -r "$apk"
adb shell settings put global hide_error_dialogs 1
adb shell am start -W -a android.intent.action.VIEW -d 'farcooler-spike-test://device?run=1' $pkg >/dev/null
want 'device: passkey'
adb exec-out screencap -p > "$out/android-signin.png"
log > "$out/local-log.json"

key=$(said 'device: sessionKey')
passkey=$(said 'device: passkey')
echo "session key: $key"
echo "passkey: $passkey"
node -e '
  const [key, passkey, play, origin] = [JSON.parse(process.argv[1]), JSON.parse(process.argv[2]), process.argv[3] === "--play", process.argv[4]]
  const fail = why => { console.error(why); process.exit(1) }
  if (!key.ok || !/the runner checked its signature/.test(key.text)) fail("the session key was not checked")
  if (play) {
    if (!passkey.ok || !passkey.text.includes(origin) || !/2 reconnects/.test(passkey.text)) fail("no passkey sign-in from this build")
  } else if (passkey.ok || passkey.text !== "no_provider") fail(`expected no_provider without Play services, got ${passkey.text}`)
  console.log("walked")
' "$key" "$passkey" "$play" "$(node -e 'import("'"$here"'/local/server.mjs").then(m=>console.log(m.androidOrigin(process.argv[1])))' "$cert")"
