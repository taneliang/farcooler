#!/bin/bash
# Package the canary Linux runner feed: the two Linux archives, merged into the
# one signed runner manifest the Mac job also writes, with the same key and
# format. Needs no Mac, so a Mac signing failure cannot hold it back.
# Usage: CANARY_SPARKLE_KEY=... scripts/package-linux-runner.sh LINUX_DIR LIVE_INDEX OUTPUT_DIR
#
# LINUX_DIR holds linux-binaries.yml's two tarballs. LIVE_INDEX is the object
# now published at <mac arch>/latest; it must verify against the pinned key, and
# only the Linux lines of it are replaced. OUTPUT_DIR mirrors the feed under
# canary/runner/: <slug>/<build>-<sha256>.tar.gz, and `latest`, the merged
# manifest, which is published at <mac arch>/latest.
set -euo pipefail

linux="$1"
live="$2"
out="$3"
root="$(cd "$(dirname "$0")/.." && pwd)"
build="$("$root/scripts/version.sh" build)"
expected="$(awk '$1 == "canary" { print $2 }' "$root/scripts/mac-runner-public-keys.txt")"
mkdir -p "$out"
stage="$(mktemp -d "$out/.package.XXXXXXXX")"
trap 'rm -r "$stage"' EXIT

for slug in x86_64-linux aarch64-linux; do
    found=("$linux"/farcooler-*-"$slug".tar.gz)
    if [[ ${#found[@]} -ne 1 || ! -f "${found[0]}" ]]; then
        echo "Expected one $slug archive in $linux." >&2
        exit 1
    fi
    listing="$(tar -tzf "${found[0]}")"
    for binary in farcooler farcoolerd farcooler-lfs-filter farcooler-tunnel; do
        if ! grep -qx "$slug/$binary" <<< "$listing"; then
            echo "The $slug archive has no $binary." >&2
            exit 1
        fi
    done
    checksum="$(sha256sum "${found[0]}")"
    checksum="${checksum%% *}"
    mkdir -p "$stage/feed/$slug"
    cp "${found[0]}" "$stage/feed/$slug/$build-$checksum.tar.gz"
    printf 'runner-v1 canary %s %s %s\n' "$slug" "$build" "$checksum" >> "$stage/own"
done

awk '/^printf.*canary ssh-ed25519/ {split($0, fields, "\047"); print fields[4]}' \
    "$root/scripts/install-mac-runner.sh" > "$stage/allowed"
"$root/scripts/merge-runner-manifest.sh" "$live" "$stage/own" "$stage/allowed" "$stage/manifest"

printf '%s' "${CANARY_SPARKLE_KEY:?CANARY_SPARKLE_KEY is required}" |
    node "$root/scripts/sign-runner-manifest.mjs" "$stage/manifest" "$expected" > "$stage/latest"
# Check the signature with the same system verifier clients use, against the
# key the installer pins.
sed '/^-----BEGIN SSH SIGNATURE-----$/,$d' "$stage/latest" > "$stage/signed"
sed -n '/^-----BEGIN SSH SIGNATURE-----$/,$p' "$stage/latest" > "$stage/manifest.sig"
ssh-keygen -Y verify -I canary -n runner@farcooler.com \
    -f "$stage/allowed" -s "$stage/manifest.sig" < "$stage/signed"
cp -R "$stage/feed/." "$out/"
mv "$stage/latest" "$out/latest"
