#!/usr/bin/env bash
# Builds the stable web bundle while the browsers are provisioned, each half
# under its own limit (ov-1629). Run from services/web, in the "Web bundles and
# browser checks" job.
#
# On Dec 3 (run 47260013157 attempt 2) this step sat for 39 minutes until the
# job's 40-minute limit cancelled it, naming nothing. The log shows what it
# waited on: the bundle half had finished in 86 s; the browsers half was in
# `playwright install --with-deps`, whose apt-get was fetching 152 MB of system
# packages from azure.archive.ubuntu.com at about 30 KB/s, 76 packages of 196 in.
# The rerun fetched the same 152 MB in 9 s. A slow mirror does not fail apt, so
# its own retries never fire.
#
# So each half has a limit a few times its normal length, and the one that runs
# past it is named in the log and as an annotation:
#
#   bundle     crates/web/build.sh, then ./build.sh    ~110 s   BUNDLE_LIMIT  (420)
#   browsers   system packages (playwright install-deps,
#              apt)                                    ~45 s    DEPS_LIMIT    (150)
#              browser builds (playwright install
#              --only-shell, Playwright's CDN)         ~10 s    SHELLS_LIMIT  (90)
#
# The two browser parts are downloads, so each that fails or stalls is tried
# once more, after RETRY_WAIT seconds; apt keeps the packages it finished, so
# the second try does not start from nothing. The bundle half is a build, not
# retried: cargo retries its own fetches.
#
# Since ov-1654 the web checks run in several jobs. The bundle job needs no
# browsers and the check jobs need no stable bundle, so each runs one half:
# --only bundle or --only browsers. With no flag both run, as before.
#
# WEB_BUNDLE_CMD, BROWSER_DEPS_CMD, BROWSER_SHELLS_CMD and the limits are
# overridable for scripts/ci-web-bundle-and-browsers-test.sh.
#
#   ../../scripts/ci-web-bundle-and-browsers.sh [--only bundle|browsers]   (in services/web)
set -uo pipefail

ONLY=both
if [ "${1:-}" = --only ]; then
  case "${2:-}" in
    bundle|browsers) ONLY=$2 ;;
    *) echo "usage: $0 [--only bundle|browsers]" >&2; exit 2 ;;
  esac
elif [ $# -gt 0 ]; then
  echo "usage: $0 [--only bundle|browsers]" >&2
  exit 2
fi

BUNDLE_LIMIT=${BUNDLE_LIMIT:-420}
DEPS_LIMIT=${DEPS_LIMIT:-150}
SHELLS_LIMIT=${SHELLS_LIMIT:-90}
RETRY_WAIT=${RETRY_WAIT:-10}
# What a stalled part gets after TERM before KILL.
KILL_AFTER=${KILL_AFTER:-15}

# Single-quoted: bash -c expands these when the part runs.
# shellcheck disable=SC2016
BUNDLE_CMD=${WEB_BUNDLE_CMD:-'../../crates/web/build.sh --channel stable --out "$RUNNER_TEMP/wasm-stable" && WEB_WASM_DIR="$RUNNER_TEMP/wasm-stable" ./build.sh --channel stable --build "$GITHUB_SHA"'}
DEPS_CMD=${BROWSER_DEPS_CMD:-'npx playwright-core install-deps chromium firefox webkit'}
SHELLS_CMD=${BROWSER_SHELLS_CMD:-'npx playwright-core install --only-shell chromium firefox webkit'}

# Runs one part under its limit. Returns 0, 124 for "ran past its limit", or
# the part's own failing status. GNU timeout signals the part's whole process
# group, so npx's children go with it.
run_part() {
  local half="$1" part="$2" limit="$3" cmd="$4" start status=0
  start=$SECONDS
  echo "$half: $part: starting (limit ${limit} s)"
  timeout --kill-after="$KILL_AFTER" "$limit" bash -c "$cmd" || status=$?
  # 137 is the KILL that follows a TERM the part ignored.
  if [ "$status" = 137 ]; then status=124; fi
  if [ "$status" = 0 ]; then
    echo "$half: $part: done in $((SECONDS - start)) s"
  elif [ "$status" = 124 ]; then
    echo "$half: $part: STALLED, still running after ${limit} s, stopped"
  else
    echo "$half: $part: failed with status $status after $((SECONDS - start)) s"
  fi
  return "$status"
}

# A download: one more try if the first fails or stalls.
download_part() {
  local half="$1" part="$2" limit="$3" cmd="$4" cleanup="${5:-}" status=0
  run_part "$half" "$part" "$limit" "$cmd" && return 0
  status=$?
  echo "::warning title=Web bundle step::The $half half's $part $(describe "$status" "$limit"); trying once more."
  if [ -n "$cleanup" ]; then bash -c "$cleanup" || true; fi
  sleep "$RETRY_WAIT"
  run_part "$half" "$part (second try)" "$limit" "$cmd" && return 0
  status=$?
  echo "::error title=Web bundle step::The $half half's $part $(describe "$status" "$limit") twice."
  return "$status"
}

describe() {
  if [ "$1" = 124 ]; then echo "did not finish in $2 s"; else echo "failed (status $1)"; fi
}

# A stopped apt-get can outlive the group signal (it runs as root under sudo,
# which timeout cannot signal) and hold the dpkg lock, or leave dpkg half done.
APT_CLEANUP=${BROWSER_DEPS_CLEANUP:-'sudo pkill -TERM -x apt-get; sleep 2; sudo pkill -KILL -x apt-get; sudo dpkg --configure -a'}

# apt's second try uses another mirror (ov-1753): a slow mirror never fails, so
# apt's own mirror list does not move off it. Covers the runner image's mirror
# list and plain sources.
APT_MIRROR=${BROWSER_DEPS_MIRROR:-'sudo find /etc/apt -type f \( -name apt-mirrors.txt -o -name "*.list" -o -name "*.sources" \) -exec sed -i "s#//azure\.archive\.ubuntu\.com#//archive.ubuntu.com#g" {} +'}

# Said apart from a test failure: no check has run when provisioning gives up.
# ci-flake-tally.py reads this line.
infrastructure() {
  echo "::error title=Infrastructure failure::INFRASTRUCTURE: browser provisioning failed ($1); no test ran."
}

browsers() {
  download_part browsers "system packages (apt)" "$DEPS_LIMIT" "$DEPS_CMD" "$APT_CLEANUP; $APT_MIRROR" ||
    { infrastructure "system packages"; return 1; }
  download_part browsers "browser builds (Playwright CDN)" "$SHELLS_LIMIT" "$SHELLS_CMD" ||
    { infrastructure "browser builds"; return 1; }
}

bundle() {
  local status=0
  run_part bundle "build" "$BUNDLE_LIMIT" "$BUNDLE_CMD" && return 0
  status=$?
  echo "::error title=Web bundle step::The bundle half (crates/web/build.sh, then ./build.sh) $(describe "$status" "$BUNDLE_LIMIT")."
  return 1
}

result=0
if [ "$ONLY" != bundle ]; then
  browsers &
  browsers_pid=$!
fi
if [ "$ONLY" != browsers ]; then
  bundle &
  bundle_pid=$!
  wait "$bundle_pid" || result=1
fi
if [ "$ONLY" != bundle ]; then
  wait "$browsers_pid" || result=1
fi
exit "$result"
