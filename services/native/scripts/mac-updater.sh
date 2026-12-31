#!/usr/bin/env bash
# Puts the updater in a Mac app that isn't signed yet (ov-2264): Sparkle, and the bundle that starts it (mac/updater).
#
#   scripts/mac-updater.sh <App.app>
#
# Sparkle is the release named here, by its hash. Its XPC services are left out, as Sparkle's documentation allows for an
# app that isn't sandboxed (https://sparkle-project.org/documentation/sandboxing/).
set -euo pipefail
VERSION=2.11.2
SHA256=5bf1bedbee125ed4de7fa2499969976ba5bd8e2a5bd0c2e3a6ad8757178ac528
here=$(cd "$(dirname "$0")/.." && pwd)
app=$1
[ -d "$app/Contents/MacOS" ] || { echo "$app is no Mac app" >&2; exit 1; }
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/updater.XXXXXX")
trap 'rm -rf "$work"' EXIT

curl -fsSL --retry 3 -o "$work/sparkle.tar.xz" "https://github.com/sparkle-project/Sparkle/releases/download/$VERSION/Sparkle-$VERSION.tar.xz"
echo "$SHA256  $work/sparkle.tar.xz" | shasum -a 256 -c - > /dev/null || { echo "Sparkle $VERSION is not the pinned file" >&2; exit 1; }
mkdir "$work/sparkle"
tar -xJf "$work/sparkle.tar.xz" -C "$work/sparkle"

frameworks=$app/Contents/Frameworks bundle=$app/Contents/PlugIns/FarCoolerUpdater.bundle
rm -rf "$frameworks/Sparkle.framework" "$bundle"
mkdir -p "$frameworks" "$bundle/Contents/MacOS"
cp -R "$work/sparkle/Sparkle.framework" "$frameworks/"
rm -rf "$frameworks/Sparkle.framework/XPCServices" "$frameworks"/Sparkle.framework/Versions/*/XPCServices

# From Contents/PlugIns/FarCoolerUpdater.bundle/Contents/MacOS to the app's Contents/Frameworks.
xcrun --sdk macosx clang -fobjc-arc -arch arm64 -mmacosx-version-min=13.3 -Wall -Werror -bundle \
  -F "$frameworks" -framework AppKit -framework Sparkle -Wl,-rpath,@loader_path/../../../../Frameworks \
  "$here/mac/updater/Updater.m" -o "$bundle/Contents/MacOS/FarCoolerUpdater"
id=$(plutil -extract CFBundleIdentifier raw -o - -- "$app/Contents/Info.plist")
build=$(plutil -extract CFBundleVersion raw -o - -- "$app/Contents/Info.plist")
cat > "$bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$id.updater</string>
<key>CFBundleName</key><string>FarCoolerUpdater</string>
<key>CFBundleExecutable</key><string>FarCoolerUpdater</string>
<key>CFBundlePackageType</key><string>BNDL</string>
<key>CFBundleVersion</key><string>$build</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>NSPrincipalClass</key><string>FarCoolerUpdater</string>
</dict></plist>
PLIST
