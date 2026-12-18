#!/usr/bin/env bash
# Wait until another job of this run has uploaded the artifacts a job reads (ov-1966).
#
#   ci-await-artifacts.sh --job 'JOB NAME' ARTIFACT...
#   ci-await-artifacts.sh --self-test
#
# A job that `needs:` the job making its inputs starts only when that whole job
# ends, so its own setup (checkout, caches, npm ci, browsers, cargo builds) waits
# too. The web walks set up from the run's start instead and wait here, at the
# step before their downloads, for the canary bundle Web bundles uploads. Their
# downloads then read it as they did after a `needs:`.
#
# Fails when JOB has ended without them (it failed, or a change it skipped), or
# after CI_AWAIT_TIMEOUT seconds (default 900). Reads the run through `gh api`
# with GH_TOKEN, so the job needs `actions: read`. The local gate never runs it:
# scripts/lane-gate.py skips it, since the local web job builds the bundle first.
set -euo pipefail

usage() { echo "usage: ci-await-artifacts.sh --job 'JOB NAME' ARTIFACT... | --self-test" >&2; exit 2; }

await() {
  local job="$1"; shift
  local run="repos/${GITHUB_REPOSITORY:?}/actions/runs/${GITHUB_RUN_ID:?}"
  local timeout="${CI_AWAIT_TIMEOUT:-900}" interval="${CI_AWAIT_INTERVAL:-5}"
  local started=$SECONDS have missing name state ended=""
  while :; do
    have="$(gh api "$run/artifacts?per_page=100" --jq '.artifacts[] | select(.expired | not) | .name')"
    missing=()
    for name in "$@"; do
      grep -qxF -- "$name" <<<"$have" || missing+=("$name")
    done
    if [ ${#missing[@]} = 0 ]; then
      echo "ci-await-artifacts: $* uploaded, after $((SECONDS - started)) s"
      return 0
    fi
    # Asked after the artifacts, so a job that uploaded and then ended is never read as ending without them.
    if [ -n "$ended" ]; then
      echo "::error::$job ended ($ended) without uploading ${missing[*]}"
      return 1
    fi
    state="$(gh api "$run/attempts/${GITHUB_RUN_ATTEMPT:-1}/jobs?per_page=100" \
      --jq ".jobs[] | select(.name == \"$job\") | .status + \" \" + (.conclusion // \"\")")"
    case "$state" in
      completed*) ended="${state#completed }"; continue ;;
    esac
    if [ $((SECONDS - started)) -ge "$timeout" ]; then
      echo "::error::${missing[*]} not uploaded by $job after ${timeout} s (job: ${state:-not found})"
      return 1
    fi
    sleep "$interval"
  done
}

self_test() {
  local work pass=0 fail=0 out st
  work="$(mktemp -d "${TMPDIR:-/tmp}/ci-await-test.XXXXXX")"
  trap 'rm -rf "$work"' RETURN
  local self
  self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
  # A fake gh: answers from files, and counts the artifact reads so a test can make one appear later.
  mkdir -p "$work/bin"
  cat >"$work/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$2" in
  */artifacts*)
    n=$(( $(cat "$FAKE/reads" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$FAKE/reads"
    if [ -e "$FAKE/later" ] && [ "$n" -ge "$(cat "$FAKE/later")" ]; then cat "$FAKE/artifacts.later"; else cat "$FAKE/artifacts"; fi ;;
  */jobs*) cat "$FAKE/job" ;;
  *) exit 9 ;;
esac
GH
  chmod +x "$work/bin/gh"
  expect() {
    if eval "$2"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL: $1"; echo "$out"; fi
  }
  case_() {  # case_ ARTIFACTS JOB-STATE [LATER-AT ARTIFACTS-LATER]
    rm -rf "$work/fake"; mkdir -p "$work/fake"
    printf '%s' "$1" >"$work/fake/artifacts"; printf '%s' "$2" >"$work/fake/job"
    if [ -n "${3:-}" ]; then echo "$3" >"$work/fake/later"; printf '%s' "$4" >"$work/fake/artifacts.later"; fi
    set +e
    out=$(PATH="$work/bin:$PATH" FAKE="$work/fake" GITHUB_REPOSITORY=o/r GITHUB_RUN_ID=1 \
      CI_AWAIT_INTERVAL=0 CI_AWAIT_TIMEOUT="${TIMEOUT:-60}" "$self" --job 'Web bundles' dist wasm 2>&1)
    st=$?
    set -e
  }
  case_ $'dist\nwasm\nother' 'in_progress '
  expect "both there: passes at once" '[ "$st" = 0 ] && [ "$(cat "$work/fake/reads")" = 1 ]'
  case_ $'dist' 'in_progress ' 3 $'dist\nwasm'
  expect "one comes later: waits for it" '[ "$st" = 0 ] && [ "$(cat "$work/fake/reads")" = 3 ]'
  case_ $'dist' 'completed failure'
  expect "the job ended without one: fails, naming it" '[ "$st" = 1 ] && [[ "$out" == *"ended (failure) without uploading wasm"* ]]'
  case_ $'dist' 'completed success' 2 $'dist\nwasm'
  expect "uploaded just before the job's end was read: passes" '[ "$st" = 0 ] && [ "$(cat "$work/fake/reads")" = 2 ]'
  TIMEOUT=0 case_ '' 'in_progress '
  expect "never uploaded: fails at the timeout" '[ "$st" = 1 ] && [[ "$out" == *"not uploaded by Web bundles after 0 s"* ]]'
  set +e; out=$("$self" dist 2>&1); st=$?; set -e
  expect "no --job: usage" '[ "$st" = 2 ]'
  echo "ci-await-artifacts self-test: $pass passed, $fail failed"
  [ "$fail" = 0 ]
}

case "${1:-}" in
  --self-test) self_test ;;
  --job) [ $# -ge 3 ] || usage; job="$2"; shift 2; await "$job" "$@" ;;
  *) usage ;;
esac
