#!/usr/bin/env bash
# Install Far Cooler's local core and web client from this checkout, then open
# it in your browser (ov-1471). One command, on Linux, macOS, or Linux under
# WSL2:
#
#   scripts/local-web.sh
#
# Builds the browser module, the web client, the CLI and the daemon as the
# canary channel (a build of main is canary), installs them under ~/.local:
#
#   bin/farcooler-canary, bin/farcoolerd-canary   the CLI and the core
#   share/farcooler-web/                          the built web client
#
# and runs `farcooler-canary web`, which starts the core and serves the client
# on 127.0.0.1 only, with no account. Later, `farcooler-canary web` alone opens
# it again. Arguments after the script's own go to `farcooler-canary web`
# (`--no-open`, `--assets`).
#
# Needs: a clean checkout, rustup's cargo, Node with npm, tmux, git, and
# binaryen's wasm-opt (`brew install binaryen`, `apt install binaryen`). The
# exact wasm-bindgen CLI Cargo.lock asks for is installed into the build cache
# when it is missing.
#
# Environment: PREFIX (default ~/.local), FARCOOLER_WEB_BUILD (the build cache,
# default ~/.cache/farcooler-web-build).
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
export PATH="$HOME/.cargo/bin:$PATH"

prefix=${PREFIX:-$HOME/.local}
cache=${FARCOOLER_WEB_BUILD:-${XDG_CACHE_HOME:-$HOME/.cache}/farcooler-web-build}
channel=canary
export FARCOOLER_CHANNEL=$channel
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$cache/target}

say() { printf '\n==> %s\n' "$*" >&2; }
need() {
  command -v "$1" >/dev/null 2>&1 || { echo "local-web.sh: $1 is needed. $2" >&2; exit 1; }
}
need cargo 'Install Rust from https://rustup.rs.'
need npm 'Install Node.js 22 or later.'
need tmux 'Install tmux with your package manager.'
need git 'Install git with your package manager.'
need wasm-opt 'Install binaryen: brew install binaryen, or apt install binaryen.'
if [ "$(scripts/version.sh channel)" != "$channel" ]; then
  echo "local-web.sh: this checkout has uncommitted changes. Commit or stash them, then run it again." >&2
  exit 1
fi
mkdir -p "$cache"

say "Getting the build tools"
if command -v rustup >/dev/null 2>&1; then
  rustup target add wasm32-unknown-unknown >/dev/null
fi
locked=$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/version = |"/, ""); print; exit }' crates/web/Cargo.lock)
bindgen=$cache/wasm-bindgen-$locked/bin/wasm-bindgen
if [ ! -x "$bindgen" ]; then
  cargo install --locked --quiet wasm-bindgen-cli --version "$locked" --root "$cache/wasm-bindgen-$locked"
fi

say "Building the browser module"
WASM_BINDGEN=$bindgen crates/web/build.sh --channel "$channel" --out "$cache/wasm"

say "Building the web client"
(cd services/web && npm ci --silent && WEB_WASM_DIR="$cache/wasm" WEB_DIST_DIR="$cache/dist" ./build.sh --channel "$channel")

say "Building the CLI and the core"
cargo build --locked --release -p farcooler-cli --bin farcooler -p farcooler-daemon --bin farcoolerd

say "Installing into $prefix"
mkdir -p "$prefix/bin" "$prefix/share"
install -m 0755 "$CARGO_TARGET_DIR/release/farcooler" "$prefix/bin/farcooler-$channel"
install -m 0755 "$CARGO_TARGET_DIR/release/farcoolerd" "$prefix/bin/farcoolerd-$channel"
rm -rf "$prefix/share/farcooler-web.new"
cp -R "$cache/dist" "$prefix/share/farcooler-web.new"
rm -rf "$prefix/share/farcooler-web"
mv "$prefix/share/farcooler-web.new" "$prefix/share/farcooler-web"

say "Opening Far Cooler"
cd "$root"
exec "$prefix/bin/farcooler-$channel" web "$@"
