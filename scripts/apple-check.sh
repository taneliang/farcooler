#!/usr/bin/env bash
# Compile the macOS build, tests included, from Linux (ov-1833).
#
# The landing gate and CI's Linux job never compiled code behind
# `cfg(target_os = "macos")`, or noticed a Linux-only item used without a cfg,
# so both reached main and turned macOS red (ov-1819, ov-1829).
#
# It misses link errors, C code that does not compile for macOS, Swift, and
# tests that compile and then fail on a Mac: macos.yml runs those on main. A
# build script that probes features by compiling is told yes by the stub.
#
# A target folder of its own, under the caller's: the C compiler it names and
# the host crates it builds would otherwise invalidate the other Rust builds'.
#
# Usage: scripts/apple-check.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [ "$(uname -s)" = Darwin ]; then
  echo "apple-check: skipped; this Mac compiles the macOS code natively"
  exit 0
fi

target=aarch64-apple-darwin
libdir="$(rustc --print target-libdir --target "$target")"
if ! compgen -G "$libdir/libcore-*.rlib" > /dev/null; then
  echo "apple-check: the Rust target $target is not installed. Install it with:" >&2
  echo "  rustup target add --toolchain $(cat rust-toolchain) $target" >&2
  exit 1
fi
if ! command -v clang > /dev/null; then
  echo "apple-check: clang is not installed; install it (Ubuntu: sudo apt-get install clang)" >&2
  exit 1
fi

# Nothing here is shipped, so the build stamp is a constant: without it every
# commit recompiles protocol and each crate after it (crates/protocol/build.rs).
export FARCOOLER_BUILD_STAMP=apple-check
export CC_aarch64_apple_darwin="$PWD/scripts/apple-cc-stub.sh"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-target}/apple-check"
exec cargo check --locked --workspace --tests --target "$target"
