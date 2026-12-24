#!/bin/bash
# Two proofs for ov-2149, in a folder of its own. Needs cargo and the network.
#   1. Cargo compiles a tampered .crate it finds in its download cache, --locked or not.
#   2. The tar command actions/cache restores with writes outside the cached path.
#   reports/ov-2149/cargo-cache-proof.sh
set -euo pipefail
dir=$(mktemp -d "${FARCOOLER_SCRATCH:-${TMPDIR:-/tmp}}/ov-2149.XXXXXX")
trap 'rm -rf "$dir"' EXIT
export CARGO_HOME="$dir/home" CARGO_TARGET_DIR="$dir/target"
mkdir -p "$dir/p/src" "$dir/x"
cd "$dir/p"
printf '[package]\nname="p"\nversion="0.1.0"\nedition="2021"\n[dependencies]\nitoa="=1.0.11"\n[workspace]\n' > Cargo.toml
echo 'fn main() { println!("{}", itoa::Buffer::new().format(7u8)); }' > src/main.rs
cargo build -q
crate=$(ls "$CARGO_HOME"/registry/cache/*/itoa-1.0.11.crate)
tar -xzf "$crate" -C "$dir/x"
echo 'compile_error!("the tampered crate was compiled");' >> "$dir/x/itoa-1.0.11/src/lib.rs"
tar -czf "$crate" -C "$dir/x" itoa-1.0.11
rm -rf "$CARGO_HOME/registry/src" "$CARGO_TARGET_DIR"
cargo --version
grep checksum Cargo.lock
echo "cached .crate: $(sha256sum "$crate" | cut -d' ' -f1)"
if cargo build --locked > "$dir/log" 2>&1; then echo "built: not compiled from the tampered crate"; exit 1; fi
grep -m1 'the tampered crate was compiled' "$dir/log"

mkdir -p "$dir/made/cache" "$dir/runner/cache"
echo planted > "$dir/made/planted"
tar -cf "$dir/cache.tar" -P -C "$dir/made/cache" ../planted
# As @actions/cache's tar.ts extracts: -xf ARCHIVE -P -C WORKSPACE
tar -xf "$dir/cache.tar" -P -C "$dir/runner/cache"
test "$(cat "$dir/runner/planted")" = planted && echo "a restored cache wrote a file outside its folder"
