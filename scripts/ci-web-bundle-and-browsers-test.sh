#!/usr/bin/env bash
# That scripts/ci-web-bundle-and-browsers.sh stops a stalled half, names it,
# and retries a stalled download once (ov-1629). Stub commands stand in for the
# build and the two downloads; limits are a second or two.
#
#   ./scripts/ci-web-bundle-and-browsers-test.sh
# The checks are strings `expect` evals later, so $st and $out expand there.
# shellcheck disable=SC2016,SC2034
set -uo pipefail

SCRIPT="$(cd "$(dirname "$0")" && pwd)/ci-web-bundle-and-browsers.sh"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/web-bundle-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
PASS=0
FAIL=0

# Runs the script with the given env (and the script's own arguments from
# ARGS); leaves its output in $out, status in $st.
ARGS=()
run() {
  out=$(env BUNDLE_LIMIT=2 DEPS_LIMIT=2 SHELLS_LIMIT=2 RETRY_WAIT=0 KILL_AFTER=1 \
    WEB_BUNDLE_CMD='true' BROWSER_DEPS_CMD='true' BROWSER_SHELLS_CMD='true' \
    BROWSER_DEPS_CLEANUP="touch $WORK/cleaned" \
    BROWSER_DEPS_MIRROR="touch $WORK/mirrored" \
    "$@" "$SCRIPT" ${ARGS[@]+"${ARGS[@]}"} 2>&1)
  st=$?
}

expect() {
  local what="$1" cond="$2"
  if eval "$cond"; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    echo "FAIL: $what ($cond)" >&2
    echo "$out" | sed 's/^/  | /' >&2
  fi
}
has() { grep -qF -- "$1" <<<"$out"; }

# Fails the first time it runs (by stalling or by status), then succeeds.
flaky() { echo "if [ ! -e $WORK/$1 ]; then touch $WORK/$1; $2; fi"; }

run
expect "all three parts pass" '[ "$st" = 0 ]'
expect "the bundle reports its time" 'has "bundle: build: done in"'
expect "the apt part reports its time" 'has "browsers: system packages (apt): done in"'
expect "the CDN part reports its time" 'has "browsers: browser builds (Playwright CDN): done in"'
expect "nothing is retried" '! has "second try"'

run WEB_BUNDLE_CMD='sleep 30'
expect "a stalled bundle fails the step" '[ "$st" = 1 ]'
expect "it is named as the bundle half" 'has "::error title=Web bundle step::The bundle half (crates/web/build.sh, then ./build.sh) did not finish in 2 s."'
expect "a stalled build is not called infrastructure" '! has "INFRASTRUCTURE"'
expect "the bundle is not retried" '! has "bundle: build (second try)"'
expect "the browsers still finish" 'has "browsers: browser builds (Playwright CDN): done in"'

rm -f "$WORK/deps" "$WORK/cleaned"
run BROWSER_DEPS_CMD="$(flaky deps 'sleep 30')"
expect "an apt stall that clears on the second try passes" '[ "$st" = 0 ]'
expect "the stall names the browsers half and apt" 'has "::warning title=Web bundle step::The browsers half'"'"'s system packages (apt) did not finish in 2 s; trying once more."'
expect "the leftover apt is cleaned up before the retry" '[ -e "$WORK/cleaned" ]'
expect "the second try uses the other mirror" '[ -e "$WORK/mirrored" ]'
expect "a retry that passes is not called infrastructure" '! has "INFRASTRUCTURE"'
expect "the second try is logged" 'has "browsers: system packages (apt) (second try): done in"'

run BROWSER_DEPS_CMD='sleep 30'
expect "apt stalling twice fails the step" '[ "$st" = 1 ]'
expect "and says so as an error" 'has "::error title=Web bundle step::The browsers half'"'"'s system packages (apt) did not finish in 2 s twice."'
expect "it is reported as infrastructure" 'has "::error title=Infrastructure failure::INFRASTRUCTURE: browser provisioning failed (system packages); no test ran."'
expect "the CDN part is not started after apt gave up" '! has "browser builds (Playwright CDN): starting"'
expect "the bundle half is unaffected" 'has "bundle: build: done in"'

rm -f "$WORK/shells"
run BROWSER_SHELLS_CMD="$(flaky shells 'exit 3')"
expect "a CDN failure that clears on the second try passes" '[ "$st" = 0 ]'
expect "the failure gives its status" 'has "browser builds (Playwright CDN) failed (status 3); trying once more."'

run BROWSER_SHELLS_CMD='exit 3'
expect "a CDN failure twice fails the step" '[ "$st" = 1 ]'
expect "a CDN failure is infrastructure too" 'has "browser provisioning failed (browser builds)"'
expect "with an error naming the part" 'has "::error title=Web bundle step::The browsers half'"'"'s browser builds (Playwright CDN) failed (status 3) twice."'

run WEB_BUNDLE_CMD='trap "" TERM; sleep 30'
expect "a part that ignores TERM is killed and called stalled" 'has "bundle: build: STALLED, still running after 2 s, stopped"'
expect "and fails the step" '[ "$st" = 1 ]'

# The child lets go of the script's output, or capturing it would wait out the
# child and the check below would pass either way.
run WEB_BUNDLE_CMD="sleep 30 >/dev/null 2>&1 & echo \$! > $WORK/child; wait"
sleep 1
expect "a stalled part's children are stopped with it" '! kill -0 "$(cat "$WORK/child")" 2>/dev/null'

# One half alone (ov-1654): the bundle job builds, the check jobs install browsers.
ARGS=(--only bundle)
run BROWSER_DEPS_CMD='exit 5' BROWSER_SHELLS_CMD='exit 5'
expect "--only bundle passes with the browser parts broken" '[ "$st" = 0 ]'
expect "--only bundle builds" 'has "bundle: build: done in"'
expect "--only bundle starts no browser part" '! has "browsers:"'
run WEB_BUNDLE_CMD='exit 4'
expect "--only bundle still fails on a failed build" '[ "$st" = 1 ]'

ARGS=(--only browsers)
run WEB_BUNDLE_CMD='exit 5'
expect "--only browsers passes with the bundle broken" '[ "$st" = 0 ]'
expect "--only browsers installs both parts" 'has "browsers: system packages (apt): done in" && has "browsers: browser builds (Playwright CDN): done in"'
expect "--only browsers starts no build" '! has "bundle:"'
run BROWSER_SHELLS_CMD='exit 3'
expect "--only browsers still fails when a download fails twice" '[ "$st" = 1 ]'

ARGS=(--only wasm)
run
expect "an unknown half is refused" '[ "$st" = 2 ] && has "usage:"'
ARGS=()

echo "ci-web-bundle-and-browsers-test: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
