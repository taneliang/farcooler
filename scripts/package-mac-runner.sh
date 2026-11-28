#!/bin/bash
# Package the canary runner feed: the Developer ID-signed Mac binaries and the
# two Linux archives, under one signed manifest.
# Usage: CANARY_SPARKLE_KEY=... scripts/package-mac-runner.sh BIN_DIR LINUX_DIR OUTPUT_DIR
#
# LINUX_DIR holds linux-binaries.yml's two tarballs. OUTPUT_DIR mirrors the
# feed under canary/runner/: <platform>/<build>-<sha256>.tar.gz, and `latest`,
# which is published at <mac arch>/latest.
set -euo pipefail

resources="$1"
linux="$2"
out="$3"
root="$(cd "$(dirname "$0")/.." && pwd)"
build="$("$root/scripts/version.sh" build)"
arch="$(/usr/bin/uname -m)"
expected="$(awk '$1 == "canary" { print $2 }' "$root/scripts/mac-runner-public-keys.txt")"
# Developer ID Application from Apple's Developer ID hierarchy. The leading "="
# makes this requirement text; without it codesign reads a file of that name.
requirement='=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
mkdir -p "$out"
stage="$(/usr/bin/mktemp -d "$out/.package.XXXXXXXX")"
trap 'rm -r "$stage"' EXIT

cp "$resources/farcooler" "$stage/farcooler-canary"
cp "$resources/farcoolerd" "$stage/farcoolerd-canary"
cp "$resources/farcooler-lfs-filter" "$stage/"
cp "$root/scripts/install-mac-runner.sh" "$stage/"
for binary in farcooler-canary farcoolerd-canary farcooler-lfs-filter; do
    /usr/bin/codesign --verify --strict --test-requirement "$requirement" "$stage/$binary"
done

/usr/bin/tar -czf "$stage/runner.tar.gz" -C "$stage" \
    farcooler-canary farcoolerd-canary farcooler-lfs-filter install-mac-runner.sh

# Move an archive to its content-addressed name and give it a manifest line.
add() {
    local platform="$1" archive="$2" checksum
    checksum="$(/usr/bin/shasum -a 256 "$archive")"
    checksum="${checksum%% *}"
    mkdir -p "$stage/feed/$platform"
    cp "$archive" "$stage/feed/$platform/$build-$checksum.tar.gz"
    printf 'runner-v1 canary %s %s %s\n' "$platform" "$build" "$checksum" >> "$stage/manifest"
}
add "$arch" "$stage/runner.tar.gz"
for slug in x86_64-linux aarch64-linux; do
    found=("$linux"/farcooler-*-"$slug".tar.gz)
    if [[ ${#found[@]} -ne 1 || ! -f "${found[0]}" ]]; then
        echo "Expected one $slug archive in $linux." >&2
        exit 1
    fi
    listing="$(/usr/bin/tar -tzf "${found[0]}")"
    for binary in farcooler farcoolerd farcooler-lfs-filter farcooler-tunnel; do
        if ! /usr/bin/grep -qx "$slug/$binary" <<< "$listing"; then
            echo "The $slug archive has no $binary." >&2
            exit 1
        fi
    done
    add "$slug" "${found[0]}"
done

printf '%s' "${CANARY_SPARKLE_KEY:?CANARY_SPARKLE_KEY is required}" |
    /usr/bin/swift "$root/scripts/sign-mac-runner-manifest.swift" "$stage/manifest" "$expected" > "$stage/latest"
# Exercise the shipped pin and system verifier on the same index clients get.
awk '/^printf.*canary ssh-ed25519/ {split($0, fields, "\047"); print fields[4]}' \
    "$root/scripts/install-mac-runner.sh" > "$stage/allowed"
sed '/^-----BEGIN SSH SIGNATURE-----$/,$d' "$stage/latest" > "$stage/signed"
sed -n '/^-----BEGIN SSH SIGNATURE-----$/,$p' "$stage/latest" > "$stage/manifest.sig"
/usr/bin/ssh-keygen -Y verify -I canary -n runner@farcooler.com \
    -f "$stage/allowed" -s "$stage/manifest.sig" < "$stage/signed"
cp -R "$stage/feed/." "$out/"
mv "$stage/latest" "$out/latest"
