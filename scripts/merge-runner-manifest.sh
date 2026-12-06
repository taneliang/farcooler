#!/bin/bash
# Merge one platform's manifest lines into the live runner manifest, so the
# feed stays one signed object that two jobs (mac-runner, linux-runner) update.
# Usage: merge-runner-manifest.sh LIVE_INDEX OWN_MANIFEST ALLOWED_SIGNERS OUTPUT
#
# LIVE_INDEX is the object currently published at <mac arch>/latest: manifest
# lines, then the detached OpenSSH signature. It must verify against the pinned
# key in ALLOWED_SIGNERS or nothing is written (fail closed). OUTPUT is the live
# manifest with every line for a platform OWN_MANIFEST names replaced by OWN's
# lines; the other platforms' lines are copied unchanged. The caller signs it.
set -euo pipefail

live="$1"
own="$2"
allowed="$3"
output="$4"
begin='^-----BEGIN SSH SIGNATURE-----$'

if [[ ! -s "$live" ]]; then
    echo "The live runner manifest is missing or empty; refusing to publish unverified lines." >&2
    exit 1
fi
work="$(mktemp -d)"
trap 'rm -r "$work"' EXIT
sed "/$begin/,\$d" "$live" > "$work/body"
sed -n "/$begin/,\$p" "$live" > "$work/sig"
if ! ssh-keygen -Y verify -I canary -n runner@farcooler.com \
        -f "$allowed" -s "$work/sig" < "$work/body" > /dev/null 2>&1; then
    echo "The live runner manifest does not verify against the pinned key; refusing to merge into it." >&2
    exit 1
fi
if [[ ! -s "$own" ]]; then
    echo "No manifest lines to publish." >&2
    exit 1
fi
# Never move a platform backwards. Two builds can finish out of order; the
# feed keeps the higher build number, so a late older write is refused.
if ! awk 'NR == FNR { new[$3] = $4; next }
         ($3 in new) && $4 ~ /^[0-9]+$/ && new[$3] ~ /^[0-9]+$/ && new[$3] + 0 < $4 + 0 { bad = 1; print $3 " is at build " $4 ", not " new[$3] > "/dev/stderr" }
         END { exit bad }' "$own" "$work/body"; then
    echo "Refusing to replace a newer build in the live runner manifest with an older one." >&2
    exit 1
fi
awk 'NR == FNR { mine[$3] = 1; next } !($3 in mine)' "$own" "$work/body" > "$work/kept"
cat "$work/kept" "$own" > "$work/merged"
mv "$work/merged" "$output"
