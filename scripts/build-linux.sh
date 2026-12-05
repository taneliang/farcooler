#!/bin/bash
# Build the Linux daemon, CLI and LFS filter that `farcooler host install`
# uploads.
#
# Linux hosts get static musl binaries. A glibc build made on one distribution
# refuses to start on an older one, and "works on my machine, GLIBC_2.38 not
# found on yours" is the single most common way a self-installed daemon fails.
# musl links everything in, so one binary runs on Debian, Ubuntu, Alpine, Arch
# and a Synology NAS alike.
#
#   ./scripts/build-linux.sh            # for this Mac's architecture
#   ./scripts/build-linux.sh x86_64     # for an Intel/AMD host
#   ./scripts/build-linux.sh aarch64    # for an ARM host
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"

ARCH="${1:-$(uname -m)}"
case "$ARCH" in
  arm64|aarch64) ARCH=aarch64; TARGET=aarch64-unknown-linux-musl ;;
  x86_64|amd64)  ARCH=x86_64;  TARGET=x86_64-unknown-linux-musl ;;
  *) echo "unknown architecture: $ARCH (try x86_64 or aarch64)"; exit 1 ;;
esac

OUT="dist/$ARCH-linux"

# Build with a NATIVE `$TARGET`, not `cross`: CI and a laptop then make the
# same binaries with the same command, and the musl linker named in
# `.cargo/config.toml` is the one that gets used.
HAVE_NATIVE_TARGET=0
rustup target list --installed 2>/dev/null | grep -q "^$TARGET$" && HAVE_NATIVE_TARGET=1

if [ "$HAVE_NATIVE_TARGET" -ne 1 ]; then
  cat <<EOF
Cannot build $TARGET: this script needs a NATIVE musl target on this machine.
Pick one:

  1. A native toolchain:
         rustup target add $TARGET
         brew install FiloSottile/musl-cross/musl-cross
     then set the linker in .cargo/config.toml.

  2. Build on the host itself:
         ssh HOST 'git clone <repo> && cd farcooler && cargo build --release'
     and install with:  farcooler host install HOST --from <that>/target/release
EOF
  exit 1
fi

echo "==> Building $TARGET"

cargo build --release --target "$TARGET" -p farcooler-cli

cargo build --release --target "$TARGET" -p farcooler-daemon --bin farcoolerd \
  --bin farcooler-lfs-filter

mkdir -p "$OUT"
cp "target/$TARGET/release/farcoolerd" "$OUT/"
cp "target/$TARGET/release/farcooler" "$OUT/"
# The Git LFS filter the daemon's own gits run, found beside `farcoolerd`
# (`crates/daemon/src/git_lfs.rs`). Without it, LFS files stay pointers.
cp "target/$TARGET/release/farcooler-lfs-filter" "$OUT/"

echo
echo "Built $OUT"
ls -lh "$OUT"
echo
echo "Install with:  farcooler host install user@host"
