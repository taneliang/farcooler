#!/usr/bin/env bash
# Compiles the UI test (scripts/ios-frame) on the stand-ins for XCTest beside this file, so it is found with no Mac
# that they don't have something it uses (ov-2356). The compiler is $FC_SWIFTC, or `swiftc` on PATH.
#   compile.sh typecheck       the landing check's: seconds, nothing kept. With no compiler it says so and passes.
#   compile.sh build FOLDER    `FOLDER/check`, which bin/xcodebuild runs.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
frame=$here/../../scripts/ios-frame
device=$here/../../modules/fc-device/ios
swiftc=${FC_SWIFTC:-$(command -v swiftc || true)}
case ${1-} in
  typecheck)
    [ -n "$swiftc" ] || { echo "NOT CHECKED: no Swift compiler (FC_SWIFTC, or swiftc on PATH), so nothing says the UI test builds on its stand-ins"; exit; }
    out=$(mktemp -d "${FARCOOLER_SCRATCH:-${TMPDIR:-/tmp}}/fc-frame-types.XXXXXX")
    trap 'rm -rf "$out"' EXIT
    emit=() last=(-typecheck) ;;
  build)
    [ -n "$swiftc" ] || { echo "no Swift compiler: name one in FC_SWIFTC" >&2; exit 1; }
    out=$2
    mkdir -p "$out"
    emit=(-wmo -c -o stand-in.o) last=(stand-in.o -o check) ;;
  *) echo "usage: compile.sh typecheck | build FOLDER" >&2; exit 2 ;;
esac
cd "$out"
"$swiftc" -swift-version 5 -parse-as-library -module-name XCTest -emit-module -emit-module-path XCTest.swiftmodule \
  ${emit[@]+"${emit[@]}"} "$here/XCTest.swift" "$here/Pane.swift" "$here/Split.swift" "$device/RiseLook.swift" "$device/TypedLook.swift"
"$swiftc" -swift-version 5 -parse-as-library -module-name Frame -I . "$here/Run.swift" "$frame/FrameTests.swift" "$frame/Reading.swift" "${last[@]}"
