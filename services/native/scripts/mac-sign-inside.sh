#!/usr/bin/env bash
# Signs what is inside a Mac app, innermost first (ov-2264). The extension and the app itself are the caller's, which
# have entitlements of their own.
#
#   scripts/mac-sign-inside.sh <App.app> <codesign's arguments...>
#
# Each by itself and never with --deep, which would give Sparkle's helpers the app's own.
set -euo pipefail
app=$1; shift
sparkle=$app/Contents/Frameworks/Sparkle.framework
if [ -d "$sparkle" ]; then
  for part in "$sparkle"/Versions/B/Autoupdate "$sparkle"/Versions/B/Updater.app; do codesign "$@" "$part"; done
fi
if [ -d "$app/Contents/Frameworks" ]; then
  while IFS= read -r part; do codesign "$@" "$part"; done \
    < <(find "$app/Contents/Frameworks" -mindepth 1 -maxdepth 1 \( -name '*.framework' -o -name '*.dylib' \))
fi
updater=$app/Contents/PlugIns/FarCoolerUpdater.bundle
if [ -d "$updater" ]; then codesign "$@" "$updater"; fi
