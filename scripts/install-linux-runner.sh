#!/bin/bash
# Install or update the standalone canary runner on Linux, as the account that
# will run it (ov-1659). The Linux twin of install-mac-runner.sh: the same signed
# feed, manifest and checks. Each installed build carries a copy, which is what
# `farcooler-canary runner update` runs. Needs no sshd: everything happens here.
set -euo pipefail
umask 077

if [[ "$(uname -s)" != Linux || "$(id -u)" == 0 ]]; then
    echo "Run this installer on the Linux computer as the account that will run Far Cooler, not as root." >&2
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

# Avoid ~/.curlrc. The signed index binds the channel, platform, build number
# and archive digest together.
fetch() {
    /usr/bin/curl -q --fail --silent --show-error --proto '=https' \
        --connect-timeout 15 --max-time 600 --output "$2" "$1"
}
feed=https://updates.farcooler.com/canary/runner
case "$(uname -m)" in
    x86_64|amd64) arch=x86_64 ;;
    aarch64|arm64) arch=aarch64 ;;
    *) echo "Unsupported Linux architecture: $(uname -m)" >&2; exit 1 ;;
esac
platform="$arch-linux"

# The unit runs the daemon with this PATH (runner_install.rs), so tmux must be on it.
runner_path="$HOME/.local/bin:$HOME/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export PATH="$runner_path"
missing=()
# The tools that fetch and verify are named by absolute path: a program of the
# same name in ~/.local/bin or ~/.cargo/bin must not stand in for them (ov-1952).
for tool in curl ssh-keygen sha256sum tar; do
    [[ -x "/usr/bin/$tool" ]] || missing+=("$tool")
done
if ! $version_only; then
    command -v tmux >/dev/null || missing+=(tmux)
    command -v systemctl >/dev/null || missing+=(systemctl)
fi
if [[ ${#missing[@]} -gt 0 ]]; then
    echo "Install ${missing[*]} first. On Ubuntu: sudo apt install curl openssh-client tmux" >&2
    exit 1
fi
if [[ -n "${FARCOOLER_HOME+x}" ]]; then
    echo "Unset FARCOOLER_HOME before installing the standalone runner." >&2
    exit 1
fi
if ! $version_only && ! systemctl --user show-environment >/dev/null 2>&1; then
    echo "This account has no systemd user manager to run the runner. Sign in to a session on this computer" >&2
    echo "(on WSL, turn systemd on in /etc/wsl.conf first), or have an administrator run:" >&2
    echo "    sudo loginctl enable-linger $USER" >&2
    exit 1
fi

# Downloads and verification use only system tools (the Mac installer does the same).
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"

base="$HOME/.local/share/farcooler-runner-canary"
mkdir -p "$base"
stage="$(mktemp -d "$base/.download.XXXXXXXX")"
trap 'rm -r "$stage"' EXIT
# The one signed manifest every platform shares, published at arm64/latest by
# both canary runner jobs (canary.yml); this computer's line is checked below.
fetch "$feed/arm64/latest" "$stage/index"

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

# Exactly one line is this computer's. None or several leaves a line the checks refuse.
awk -v platform="$platform" '$3 == platform' "$stage/manifest" > "$stage/entry"
if [[ "$(wc -l < "$stage/entry")" -ne 1 ]]; then
    : > "$stage/entry"
fi
format='' channel='' machine='' build='' checksum='' extra=''
IFS=' ' read -r format channel machine build checksum extra < "$stage/entry" || true
if [[ "$format" != runner-v1 || "$channel" != canary || "$machine" != "$platform" ||
      ! "$build" =~ ^[1-9][0-9]{0,15}$ || ! "$checksum" =~ ^[0-9a-f]{64}$ || -n "$extra" ]]; then
    echo "The signed runner manifest does not describe a canary build for this computer." >&2
    exit 1
fi
current="$(readlink "$base/current" || true)"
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

fetch "$feed/$platform/$build-$checksum.tar.gz" "$stage/runner.tar.gz"
actual="$(/usr/bin/sha256sum "$stage/runner.tar.gz")"
if [[ "${actual%% *}" != "$checksum" ]]; then
    echo "The canary runner archive checksum failed verification." >&2
    exit 1
fi
mkdir "$stage/payload"
# The archive linux-binaries.yml makes: one directory named for the platform.
/usr/bin/tar -xzf "$stage/runner.tar.gz" -C "$stage/payload" "$platform/farcooler" "$platform/farcoolerd" \
    "$platform/farcooler-lfs-filter"
payload="$stage/payload/$platform"
for binary in farcooler farcoolerd farcooler-lfs-filter; do
    if [[ ! -f "$payload/$binary" || -L "$payload/$binary" ]]; then
        echo "The canary runner archive has no $binary." >&2
        exit 1
    fi
done
# The runner's own tools (tmux among them) are found on its usual path again.
export PATH="$runner_path"
activate=("$payload/farcooler" runner standalone-activate --build "$build" --payload "$payload" "$@")
if $json; then
    "${activate[@]}" >&2
    result=updated
    if [[ "$installed" == "$build" ]]; then result=upToDate; fi
    printf '{"result":"%s","installed":{"build":"%s","channel":"canary"},"latest":{"build":"%s"}}\n' \
        "$result" "$installed" "$build"
else
    "${activate[@]}"
fi
