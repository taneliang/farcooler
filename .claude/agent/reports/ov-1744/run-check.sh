#!/bin/bash
# ov-1744: run one landing check the way the engine does: a systemd --user
# unit (its ancestors are systemd, not an agent pane), no CARGO_TARGET_DIR (the
# worktree's own target/, empty at the start), no FARCOOLER_SCRATCH.
# cargo goes through timings-bin/cargo, so every build leaves a --timings report:
# lane-gate puts ~/.cargo/bin first on PATH, so the wrapper sits in a copy of the
# pinned toolchain (symlinks, cargo replaced) named by RUSTUP_TOOLCHAIN.
# usage: run-check.sh <name> <worktree> [landing-gate args...]
set -eu
name=$1 wt=$2; shift 2
here=$(cd "$(dirname "$0")" && pwd)
out=$FARCOOLER_BUILD_DIR/ov1744-$name
mkdir -p "$out"
base=$(git -C "$wt" rev-parse HEAD~1)
# Start on a quiet machine (manager, Dec 14): wait until the 1-minute load is
# under 8 for a minute, at most 45 min. Load is sampled every 30 s while it runs.
quiet=0
for _ in $(seq 270); do
  l=$(cut -d' ' -f1 /proc/loadavg)
  if awk "BEGIN{exit !($l < 8)}"; then quiet=$((quiet + 1)); else quiet=0; fi
  [ "$quiet" -ge 6 ] && break
  sleep 10
done
echo "start load: $(cat /proc/loadavg)" > "$out/load"
( while [ ! -f "$out/rc" ]; do echo "$(date +%s) $(cut -d' ' -f1-3 /proc/loadavg)" >> "$out/load"; sleep 30; done ) &
pin=$(cat "$wt/rust-toolchain")
real=$HOME/.rustup/toolchains/$pin-x86_64-unknown-linux-gnu
tc=$FARCOOLER_BUILD_DIR/ov1744-toolchain
rm -rf "$tc"; mkdir -p "$tc/bin"
for f in "$real"/* "$real"/bin/*; do
  case "$f" in "$real/bin") ;; "$real"/bin/*) ln -s "$f" "$tc/bin/" ;; *) ln -s "$f" "$tc/" ;; esac
done
rm "$tc/bin/cargo"; cp "$here/timings-bin/cargo" "$tc/bin/cargo"
export XDG_RUNTIME_DIR=/run/user/$(id -u)
systemd-run --user --collect --unit "ov1744-$name" -p WorkingDirectory="$wt" \
  --setenv=HOME="$HOME" --setenv=USER="$USER" --setenv=TMPDIR="${TMPDIR:-/tmp}" \
  --setenv=PATH="$PATH" --setenv=RUSTUP_TOOLCHAIN="$tc" --setenv=OV1744_REAL_CARGO="$real/bin/cargo" --setenv=FARCOOLER_BASE="$base" \
  bash -c "date +%s > '$out/start'; scripts/landing-gate --log-dir '$out/logs' $* > '$out/gate.out' 2>&1; echo \$? > '$out/rc'; date +%s > '$out/end'"
echo "unit ov1744-$name, output in $out"
