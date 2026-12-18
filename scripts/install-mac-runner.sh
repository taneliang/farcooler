#!/bin/bash
# Bootstrap from a trusted checkout. This file is also carried in each signed runner archive.
set -euo pipefail
umask 077

if [[ "$(/usr/bin/uname -s)" != Darwin || "$(/usr/bin/id -u)" == 0 ]]; then
    echo "Run this installer on the Mac as the account that will run Far Cooler." >&2
    exit 1
fi

json=false
if [[ "${1:-}" == --report-json ]]; then
    json=true
    shift
fi
version_only=false
if [[ "${1:-}" == --version ]]; then
    version_only=true
    shift
fi

# Avoid ~/.curlrc. The signed index
# binds the channel, architecture, build number and archive digest together.
fetch() {
    /usr/bin/curl -q --fail --silent --show-error --proto '=https' \
        --connect-timeout 15 --max-time 600 --output "$2" "$1"
}
feed=https://updates.farcooler.com/canary/runner
arch="$(/usr/bin/uname -m)"
if [[ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" == 1 ]]; then
    arch=arm64
fi
case "$arch" in
    arm64|x86_64) ;;
    *) echo "Unsupported Mac architecture: $arch" >&2; exit 1 ;;
esac

# The launchd job has this same path even when started from the login window.
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
if ! $version_only && ! command -v tmux >/dev/null; then
    echo "Install tmux before installing the runner. launchd needs to find it on $PATH." >&2
    exit 1
fi
if [[ -n "${FARCOOLER_HOME+x}" ]]; then
    echo "Unset FARCOOLER_HOME before installing the standalone runner." >&2
    exit 1
fi
# Downloads and verification use only system tools.
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"

base="$HOME/.local/share/farcooler-runner-canary"
mkdir -p "$base"
stage="$(/usr/bin/mktemp -d "$base/.download.XXXXXXXX")"
trap 'rm -r "$stage"' EXIT
fetch "$feed/$arch/latest" "$stage/index"

# A single object is the publication boundary: the signed manifest, one line per
# platform, then its armored OpenSSH signature.
sed '/^-----BEGIN SSH SIGNATURE-----$/,$d' "$stage/index" > "$stage/manifest"
sed -n '/^-----BEGIN SSH SIGNATURE-----$/,$p' "$stage/index" > "$stage/manifest.sig"
# The canary public key from scripts/mac-runner-public-keys.txt in SSH wire format.
printf '%s\n' 'canary ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILJkUUVllLmgiPB44a8wYn8FFsqUjXZJe7jgQ8o5Y+I+' > "$stage/allowed"
if ! /usr/bin/ssh-keygen -Y verify -I canary -n runner@farcooler.com \
    -f "$stage/allowed" -s "$stage/manifest.sig" < "$stage/manifest" >/dev/null; then
    echo "The canary runner manifest signature failed verification." >&2
    exit 1
fi

# The manifest says when it stops being good: a stale one replayed to a fresh
# install, or kept to freeze updates, is refused (ov-1952, reports/ov-1927 L-1).
# Exactly one `expires` line, whole seconds since the epoch, still in the future.
expires="$(awk '$1 == "expires"' "$stage/manifest")"
if [[ ! "$expires" =~ ^expires\ ([1-9][0-9]{9,10})$ ]] || (( BASH_REMATCH[1] <= $(date +%s) )); then
    echo "The canary runner manifest has no expiry in the future. It is stale, or not one this installer trusts." >&2
    exit 1
fi

# Exactly one line is this Mac's. None or several leaves a line the checks refuse.
awk -v arch="$arch" '$3 == arch' "$stage/manifest" > "$stage/entry"
if [[ "$(/usr/bin/wc -l < "$stage/entry")" -ne 1 ]]; then
    : > "$stage/entry"
fi
format='' channel='' machine='' build='' checksum='' extra=''
IFS=' ' read -r format channel machine build checksum extra < "$stage/entry" || true
if [[ "$format" != runner-v1 || "$channel" != canary || "$machine" != "$arch" ||
      ! "$build" =~ ^[1-9][0-9]{0,15}$ || ! "$checksum" =~ ^[0-9a-f]{64}$ || -n "$extra" ]]; then
    echo "The signed runner manifest does not describe a canary build for this Mac." >&2
    exit 1
fi
current="$(/usr/bin/readlink "$base/current" || true)"
installed=''
if [[ "$current" =~ ^releases/([1-9][0-9]{0,15})-[^/]+$ ]]; then
    installed="${BASH_REMATCH[1]}"
fi
if $version_only && [[ -z "$installed" ]]; then
    echo "Cannot determine the installed standalone runner build." >&2
    exit 1
fi
if [[ -n "$installed" ]] && ! $json; then
    printf 'Installed standalone canary runner build: %s\nLatest standalone canary runner build: %s\n' "$installed" "$build"
fi
if $version_only; then
    if $json; then
        waiting=false
        if (( build > installed )); then waiting=true; fi
        printf '{"installed":{"build":"%s","channel":"canary"},"latest":{"build":"%s"},"updateWaiting":%s}\n' \
            "$installed" "$build" "$waiting"
    fi
    exit 0
fi
if [[ -n "$installed" ]] && (( build < installed )); then
    echo "The canary feed is older than the installed runner." >&2
    exit 1
fi

fetch "$feed/$arch/$build-$checksum.tar.gz" "$stage/runner.tar.gz"
actual="$(/usr/bin/shasum -a 256 "$stage/runner.tar.gz")"
if [[ "${actual%% *}" != "$checksum" ]]; then
    echo "The canary runner archive checksum failed verification." >&2
    exit 1
fi
mkdir "$stage/payload"
/usr/bin/tar -xzf "$stage/runner.tar.gz" -C "$stage/payload"
for binary in farcooler-canary farcoolerd-canary farcooler-lfs-filter; do
    /usr/bin/codesign --verify --strict "$stage/payload/$binary"
done
activate=("$stage/payload/farcooler-canary" runner standalone-activate
    --build "$build" --payload "$stage/payload" "$@")
if $json; then
    "${activate[@]}" >&2
    result=updated
    if [[ "$installed" == "$build" ]]; then result=upToDate; fi
    printf '{"result":"%s","installed":{"build":"%s","channel":"canary"},"latest":{"build":"%s"}}\n' \
        "$result" "$installed" "$build"
else
    "${activate[@]}"
fi
