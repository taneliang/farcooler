#!/bin/bash
# Signs the app bundle with Play's upload key (ov-2266), in place. Gradle signed
# it with React Native's public debug key, which Expo's template gives every
# release, so that signature is taken out first.
#
#   scripts/play-sign.sh <app.aab>
#
# Wants ANDROID_UPLOAD_KEYSTORE_B64, ANDROID_UPLOAD_STORE_PASSWORD,
# ANDROID_UPLOAD_KEY_ALIAS and ANDROID_UPLOAD_KEY_PASSWORD. It runs none of the
# app's code, and prints none of the four.
set -euo pipefail

aab=$1
for name in ANDROID_UPLOAD_KEYSTORE_B64 ANDROID_UPLOAD_STORE_PASSWORD ANDROID_UPLOAD_KEY_ALIAS ANDROID_UPLOAD_KEY_PASSWORD; do
  [ -n "${!name:-}" ] || { echo "::error::$name is empty"; exit 1; }
done

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
(umask 077 && printf '%s' "$ANDROID_UPLOAD_KEYSTORE_B64" | base64 -d > "$dir/upload.keystore")

# Only the top folder's signature files: a bundle's own META-INF folders are further down.
zip -q -d "$aab" 'META-INF/MANIFEST.MF' 'META-INF/*.SF' 'META-INF/*.RSA' 'META-INF/*.EC' 'META-INF/*.DSA' || [ $? = 12 ] # 12: none of these
# The passwords by name, not as arguments, which other programs can list.
jarsigner -keystore "$dir/upload.keystore" -storepass:env ANDROID_UPLOAD_STORE_PASSWORD -keypass:env ANDROID_UPLOAD_KEY_PASSWORD \
  -sigalg SHA256withRSA -digestalg SHA-256 "$aab" "$ANDROID_UPLOAD_KEY_ALIAS" > /dev/null
jarsigner -verify "$aab" | grep -q 'jar verified' || { echo "::error::the bundle did not verify after signing"; exit 1; }
# Public: what Play Console shows for the upload key.
keytool -printcert -jarfile "$aab" | grep -E '^Signer #|SHA256:'
