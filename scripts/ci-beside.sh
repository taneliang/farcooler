#!/usr/bin/env bash
# Run a CI step beside the steps after it, and report it in a later one (ov-1966).
#
#   ci-beside.sh start NAME [--after EARLIER] <<'STEP'
#   ...                                   the step's own commands, on stdin; returns at once
#   STEP
#   ci-beside.sh wait NAME...             prints each one's output, fails if any failed
#   ci-beside.sh --self-test
#
# GitHub runs a job's steps one after another, and a runner has four CPUs. A step
# that mostly waits (a browser walk, a leak check's self-test) or builds into a
# target no other step locks holds the job's end back by its whole length. Started
# here, it runs beside what follows, with the step's environment and folder, and
# its `wait` is where its output and its result land. The commands run as a `run:`
# step's do: bash -eo pipefail. `--after EARLIER` starts them when EARLIER has
# ended, passed or failed: two chains of walks are two lanes, not five at once.
#
# A NAME that starts with `ahead-` is a build that a later step of the job runs
# again in the foreground: Cargo's lock makes that one wait for this one, find it
# built, and report its errors. It needs no `wait`.
#
# The local gate never runs this script: scripts/lane-gate.py reads a `start` step
# as the commands between its STEP lines and leaves `wait` steps out, so a landing
# check runs, skips and orders each such step exactly as it did before. It leaves
# `ahead-` steps out too: it builds ahead in its own way (landing_policy.build_ahead).
#
# A started step outlives its own `run:` (a runner stops leftover processes only
# when the job ends). Each has a folder of its own under CI_BESIDE_DIR
# (default $RUNNER_TEMP/ci-beside).
set -euo pipefail

dir="${CI_BESIDE_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ci-beside}"

start() {
  local name="$1" after="${2:-}"
  [[ "$name" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "ci-beside: bad name: $name" >&2; exit 2; }
  mkdir -p "$dir"
  if [ -e "$dir/$name.sh" ]; then
    echo "ci-beside: $name was already started" >&2
    exit 2
  fi
  if [ -n "$after" ] && [ ! -e "$dir/$after.sh" ]; then
    echo "ci-beside: $name is to start after $after, which was never started" >&2
    exit 2
  fi
  cat >"$dir/$name.sh"
  # setsid: its own session, so nothing that signals this step's group reaches it.
  setsid bash -c '
    if [ -n "$3" ]; then while [ ! -e "$1/$3.status" ]; do sleep 1; done; fi
    date +%s >"$1/$2.started"
    bash --noprofile --norc -eo pipefail "$1/$2.sh" </dev/null >"$1/$2.log" 2>&1
    echo $? >"$1/$2.status.tmp"
    mv "$1/$2.status.tmp" "$1/$2.status"
  ' ci-beside "$dir" "$name" "$after" </dev/null >/dev/null 2>&1 &
  echo "ci-beside: started $name${after:+ (to run after $after)} (pid $!); its output and result come in a later step"
}

wait_for() {
  local failed=0 name status started now
  for name in "$@"; do
    if [ ! -e "$dir/$name.sh" ]; then
      echo "::error::ci-beside: $name was never started (an earlier step failed or skipped it)"
      failed=1
      continue
    fi
    while [ ! -e "$dir/$name.status" ]; do sleep 1; done
    status="$(cat "$dir/$name.status")"
    started="$(cat "$dir/$name.started")"
    now="$(date +%s)"
    echo "---- $name: exit $status, $((now - started)) s since it started ----"
    cat "$dir/$name.log"
    echo "---- end of $name ----"
    if [ "$status" != 0 ]; then
      echo "::error::$name failed (exit $status); its output is above"
      failed=1
    fi
  done
  return "$failed"
}

self_test() {
  local work pass=0 fail=0 out st
  work="$(mktemp -d "${TMPDIR:-/tmp}/ci-beside-test.XXXXXX")"
  trap 'rm -rf "$work"' RETURN
  expect() {
    if eval "$2"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL: $1"; echo "$out"; fi
  }
  local self
  self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
  set +e
  export CI_BESIDE_DIR="$work/state"
  mkdir -p "$work/cwd"
  # The steps below wait for each other's files, not for a time: on a busy machine
  # a sleep says nothing. Each gives up, and fails, after 30 s.
  export CI_BESIDE_MEET="$work/meet"
  cat >"$CI_BESIDE_MEET" <<'MEET'
for i in $(seq 300); do [ ! -e "$1" ] || exit 0; sleep 0.1; done
echo "gave up waiting for $(basename "$1")"
exit 1
MEET
  # A step that passes, with the step's environment and folder.
  out=$(cd "$work/cwd" && FROM_STEP=yes "$self" start good <<'STEP'
bash "$CI_BESIDE_MEET" "$CI_BESIDE_DIR/start-returned"
echo "env=$FROM_STEP cwd=$(basename "$PWD")"
STEP
)
  expect "start returns before the step ends" '[ ! -e "$CI_BESIDE_DIR/good.status" ]'
  touch "$CI_BESIDE_DIR/start-returned"
  out=$("$self" wait good 2>&1); st=$?
  expect "a passing step's wait passes" '[ "$st" = 0 ]'
  expect "its output, with the step's env and folder" '[[ "$out" == *"env=yes cwd=cwd"* ]]'
  # A failing step: pipefail and -e, as a run: step has.
  "$self" start bad <<'STEP' >/dev/null
false | true
echo not reached
STEP
  out=$("$self" wait bad 2>&1); st=$?
  expect "pipefail fails it, as in a run: step" '[ "$st" = 1 ] && [[ "$out" == *"bad failed (exit 1)"* ]] && [[ "$out" != *"not reached"* ]]'
  # Several at once: each ends only once it has seen the other begin.
  "$self" start one <<<'touch "$CI_BESIDE_DIR/one.here"; bash "$CI_BESIDE_MEET" "$CI_BESIDE_DIR/two.here"' >/dev/null
  "$self" start two <<<'touch "$CI_BESIDE_DIR/two.here"; bash "$CI_BESIDE_MEET" "$CI_BESIDE_DIR/one.here"' >/dev/null
  out=$("$self" wait one two 2>&1); st=$?
  expect "two steps run side by side" '[ "$st" = 0 ]'
  out=$("$self" wait good bad 2>&1); st=$?
  expect "a wait for a passed and a failed step fails" '[ "$st" = 1 ]'
  out=$("$self" wait never 2>&1); st=$?
  expect "a step never started fails its wait" '[ "$st" = 1 ] && [[ "$out" == *"was never started"* ]]'
  out=$("$self" start good <<<'true' 2>&1); st=$?
  expect "a name is started once" '[ "$st" = 2 ]'
  out=$("$self" start 'a/b' <<<'true' 2>&1); st=$?
  expect "a name is one word" '[ "$st" = 2 ]'
  # A chain: the second starts when the first has ended, failed or not.
  "$self" start first <<<'sleep 1; date +%s%N >"$CI_BESIDE_DIR/first.end"; exit 3' >/dev/null
  "$self" start second --after first <<<'date +%s%N >"$CI_BESIDE_DIR/second.begin"' >/dev/null
  out=$("$self" wait second 2>&1); st=$?
  expect "--after starts it when the earlier one ends, even failed" '[ "$st" = 0 ] && [ "$(cat "$CI_BESIDE_DIR/second.begin")" -ge "$(cat "$CI_BESIDE_DIR/first.end")" ]'
  out=$("$self" start third --after nothing <<<'true' 2>&1); st=$?
  expect "--after a step never started is refused" '[ "$st" = 2 ]'
  # The step outlives the shell that started it.
  bash -c "\"$self\" start orphan <<<'sleep 1; echo outlived' >/dev/null"
  out=$("$self" wait orphan 2>&1); st=$?
  expect "a started step outlives its run: step" '[ "$st" = 0 ] && [[ "$out" == *outlived* ]]'
  # Nothing of these outlives the test: each one's shell ends just after its result.
  local i
  for i in $(seq 50); do pgrep -f "$CI_BESIDE_DIR" >/dev/null || break; sleep 0.1; done
  expect "nothing it started is left running" '! pgrep -f "$CI_BESIDE_DIR" >/dev/null'
  echo "ci-beside self-test: $pass passed, $fail failed"
  [ "$fail" = 0 ]
}

case "${1:-}" in
  start)
    if [ $# = 2 ]; then start "$2"
    elif [ $# = 4 ] && [ "$3" = --after ]; then start "$2" "$4"
    else echo "usage: ci-beside.sh start NAME [--after EARLIER] <<'STEP' ... STEP" >&2; exit 2
    fi ;;
  wait) shift; [ $# -ge 1 ] || { echo "usage: ci-beside.sh wait NAME..." >&2; exit 2; }; wait_for "$@" ;;
  --self-test) self_test ;;
  *) echo "usage: ci-beside.sh start NAME | wait NAME... | --self-test" >&2; exit 2 ;;
esac
