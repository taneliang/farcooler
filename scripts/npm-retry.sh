#!/usr/bin/env bash
# Runs an npm install again when a download was dropped (ov-2131).
#
#   scripts/npm-retry.sh npm ci --no-audit --no-fund
#   scripts/npm-retry.sh --self-test
#
# npm asks again itself when a request fails, but not when the connection drops
# while a package is arriving: it stops with `npm error code ECONNRESET`. Every
# package that did arrive is in npm's cache by then, so running it again fetches
# only the rest.
#
# It runs again NPM_RETRIES times at most (default 3), after NPM_BACKOFF seconds
# (default 5), doubling each time. Only npm's own `error code` line counts, and
# only a network one: a lock file that doesn't match (EUSAGE), a package that
# isn't what the lock file says (EINTEGRITY), a 404 or a failed install script
# ends it at once, with npm's exit code.
#
# The command is written out, `npm ci` and all, so ci-lock-check.py still sees
# an install where there is one. macOS's own bash 3.2 runs this.
set -uo pipefail

dropped() {
  grep -Eq '^npm (error|ERR!) code (ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ESOCKETTIMEDOUT|ERR_SOCKET_TIMEOUT|ERR_STREAM_PREMATURE_CLOSE|EPIPE|EAI_AGAIN|ENOTFOUND|ENETDOWN|ENETUNREACH|EHOSTUNREACH|E429|E50[0234])$' "$1"
}

run() {
  local retries="${NPM_RETRIES:-3}" delay="${NPM_BACKOFF:-5}" attempt=0 status err
  err="$(mktemp)" || return 1
  while :; do
    # stderr to the log as it comes, and to a file to read npm's reason from.
    { "$@" 2>&1 1>&3 3>&- | tee "$err" >&2; status="${PIPESTATUS[0]}"; } 3>&1
    if [ "$status" -eq 0 ] || ! dropped "$err"; then break; fi
    if [ "$attempt" -ge "$retries" ]; then
      echo "::error::npm's downloads kept being dropped, after $retries more tries" >&2
      break
    fi
    attempt=$((attempt + 1))
    echo "npm's download was dropped; trying again in ${delay}s ($attempt of $retries)" >&2
    sleep "$delay"
    delay=$((delay * 2))
  done
  rm -f "$err"
  return "$status"
}

self_test() {
  local dir fails=0
  dir="$(mktemp -d)" || return 1
  # A stand-in npm: the first $FAKE_FAILS calls print $FAKE_ERR and exit
  # $FAKE_EXIT. Each call adds its arguments to $FAKE_DIR/calls.
  cat > "$dir/npm" <<'FAKE'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_DIR/calls"
if [ "$(wc -l < "$FAKE_DIR/calls")" -le "$FAKE_FAILS" ]; then printf '%b\n' "$FAKE_ERR" >&2; exit "$FAKE_EXIT"; fi
echo "added 594 packages"
FAKE
  chmod +x "$dir/npm"

  case_() { # name, calls that fail, npm's error, npm's exit, want exit, want calls, want in stderr
    : > "$dir/calls"
    local out code calls
    out="$(PATH="$dir:$PATH" FAKE_DIR="$dir" FAKE_FAILS="$2" FAKE_ERR="$3" FAKE_EXIT="$4" NPM_RETRIES=3 NPM_BACKOFF=0 \
      run npm ci --no-audit 2> "$dir/stderr")"; code=$?
    calls="$(grep -cx 'ci --no-audit' "$dir/calls")"
    if [ "$code" -ne "$5" ] || [ "$calls" -ne "$6" ] || { [ -n "$7" ] && ! grep -qF -- "$7" "$dir/stderr"; }; then
      echo "FAIL $1: exit $code (want $5), $calls calls (want $6), stderr: $(cat "$dir/stderr")" >&2
      fails=$((fails + 1))
    fi
    if [ "$5" -eq 0 ] && [ "$out" != "added 594 packages" ]; then
      echo "FAIL $1: stdout was '$out'" >&2; fails=$((fails + 1))
    fi
  }
  local reset='npm error code ECONNRESET\nnpm error syscall read\nnpm error errno -54\nnpm error network read ECONNRESET'
  case_ "a clean install runs once"            0  ""        1   0 1 ""
  case_ "a dropped download, then a pass"      1  "$reset"  1   0 2 "trying again in 0s (1 of 3)"
  case_ "the third try again passes"           3  "$reset"  1   0 4 "(3 of 3)"
  case_ "always dropped"                       99 "$reset"  146 146 4 "::error::npm's downloads kept being dropped"
  case_ "npm's error is still in the log"      99 "$reset"  1   1 4 "npm error errno -54"
  case_ "a registry's 503"                     1  "npm error code E503" 1 0 2 "trying again"
  case_ "a lock file that doesn't match"       99 'npm error code EUSAGE\nnpm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.' 1 1 1 "npm error code EUSAGE"
  case_ "a package the lock file doesn't name" 99 "npm error code EINTEGRITY" 1 1 1 "EINTEGRITY"
  case_ "a missing package"                    99 "npm error code E404" 1 1 1 "E404"
  case_ "an install script that says ECONNRESET" 99 'npm error code 1\nnpm error command sh -c node x.js\nnpm error npm error code ECONNRESET' 1 1 1 "npm error code 1"
  rm -rf "$dir"
  if [ "$fails" -ne 0 ]; then echo "$fails self-test case(s) failed" >&2; return 1; fi
  echo "npm-retry self-test: ok"
}

if [ "${1:-}" = "--self-test" ]; then self_test; else run "$@"; fi
