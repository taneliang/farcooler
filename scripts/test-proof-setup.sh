#!/bin/bash
# Make a GitHub runner ready for a test-proof job (ov-1844, scripts/test-proof.py).
#
# The same test environment CI's Rust shards have: the pinned tmux (via
# scripts/ci-install-tmux.sh), fish, git-lfs and an sshd, plus a git identity
# for tests that commit. It also frees the disk the runner image spends on
# toolchains these jobs never use: instrumented builds and per-mutant rebuilds
# of the daemon need the room.
#
# Usage: scripts/test-proof-setup.sh   (in a GitHub Actions step, Linux only)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL &
freeing=$!

APT_OPTS=(-o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30)
want=()
command -v fish >/dev/null 2>&1 || want+=(fish)
command -v git-lfs >/dev/null 2>&1 || want+=(git-lfs)
[ -x /usr/sbin/sshd ] || want+=(openssh-server)
if [ ${#want[@]} -gt 0 ]; then
  export DEBIAN_FRONTEND=noninteractive
  timeout 300 sudo -E apt-get "${APT_OPTS[@]}" update
  timeout 300 sudo -E apt-get "${APT_OPTS[@]}" install -y --no-install-recommends "${want[@]}"
fi
"$here/ci-install-tmux.sh"
git config --global user.name "test-proof"
git config --global user.email "test-proof@users.noreply.github.com"
wait "$freeing"
df -h / | tail -1
