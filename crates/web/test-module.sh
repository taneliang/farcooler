#!/usr/bin/env bash
# Builds the one wasm module services/web's browser checks load, for a host
# without CI's pinned Linux tools (scripts/lane-gate.py runs this; ov-1499).
#
#   crates/web/test-module.sh [--bundle] <out-dir>
#   WEB_WASM_DIR=<out-dir> node test/browser/walk-chat.mjs page --part chat   (in services/web)
#
# --bundle builds everything services/web/build.sh needs for the daemon walks
# walks (ov-1508): both wasm modules, as CI's canary build does, with this
# host's wasm-opt and Go. It needs a clean tree, since a dirty one stamps the
# local channel.
#
# Uses $WASM_BINDGEN when set. Otherwise uses exactly the wasm-bindgen-cli
# Cargo.lock names, from a cache that outlives the worktree, keyed by that
# version and this host (ov-1850): $FARCOOLER_TOOL_CACHE, default
# ${XDG_CACHE_HOME:-~/.cache}/farcooler-tools. A landing gate's target starts
# empty, so keeping it under the target rebuilt it (about 54 s) every gate.
# A missing or wrong-version binary there is built from crates.io and swapped in
# with a rename, so two gates filling the cache at once never see half a file.
set -euo pipefail
only=(--module-only)
if [ "${1:-}" = --bundle ]; then
  only=()
  shift
fi
if [ $# -ne 1 ]; then
  echo "usage: $0 [--bundle] <out-dir>" >&2
  exit 2
fi
out=$1
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
cd "$(dirname "$0")"

if [ -z "${WASM_BINDGEN:-}" ]; then
  locked=$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/version = |"/, ""); print; exit }' Cargo.lock)
  cache="${FARCOOLER_TOOL_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/farcooler-tools}"
  host=$(uname -s)-$(uname -m)
  WASM_BINDGEN="$cache/wasm-bindgen-$locked-$host/bin/wasm-bindgen"
  have=$("$WASM_BINDGEN" --version 2>/dev/null | awk '{ print $2 }' || true)
  if [ "$have" = "$locked" ]; then
    echo "test-module.sh: wasm-bindgen $locked from the tool cache, $WASM_BINDGEN"
  else
    # Built in the target directory (large, throwaway; its own lockfile, so its
    # own folder), then only the binary is kept.
    build="${CARGO_TARGET_DIR:-$PWD/target}/tools/wasm-bindgen-$locked-$$"
    "${CARGO:-cargo}" install wasm-bindgen-cli --version "$locked" --locked --root "$build" --target-dir "$build/build"
    mkdir -p "$(dirname "$WASM_BINDGEN")"
    cp "$build/bin/wasm-bindgen" "$WASM_BINDGEN.$$"
    mv -f "$WASM_BINDGEN.$$" "$WASM_BINDGEN"
    rm -rf "$build"
  fi
fi
# The spelling with "+" is for the bash 3.2 on macOS, under set -u.
WASM_BINDGEN="$WASM_BINDGEN" ./build.sh --channel canary ${only[@]+"${only[@]}"} --out "$out"
