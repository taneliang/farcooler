#!/usr/bin/env bash
# Does the macOS firewall admit incoming UDP to a farcoolerd? (ov-1543)
#
# Runs the #[ignore]d test in crates/rtc/tests/a_signed_runner_binary.rs
# against the farcoolerd given: FARCOOLER_RTC_RUNS (20) sessions, each of which
# must open a direct LAN channel to it within 2 s. The test binary plays the
# browser, so it is signed with the identity given, or the firewall would hold
# its half instead.
#
#   scripts/rtc-runner-firewall.sh --sign "<id>" <path to farcoolerd>
#
# For CI's build, take farcoolerd out of the canary's notarized app, e.g. from
# the DMG the update feed names, without installing it.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
[[ ${1:-} == --sign ]] || { echo "usage: $0 --sign <identity> <farcoolerd>" >&2; exit 1; }
identity=${2:?--sign needs an identity}
runner=${3:?name the farcoolerd to check}
runner=$(cd "$(dirname "$runner")" && pwd)/$(basename "$runner")
cd "$root"
bin=$(cargo test -p farcooler-rtc --test a_signed_runner_binary --no-run --message-format=json 2>/dev/null \
  | python3 -c 'import json,sys
for l in sys.stdin:
    m=json.loads(l)
    if m.get("reason")=="compiler-artifact" and m.get("executable") and m["target"]["name"]=="a_signed_runner_binary": print(m["executable"])')
[[ -n $bin ]] || { echo "could not build the a_signed_runner_binary test" >&2; exit 1; }
codesign --force --options runtime --timestamp=none --sign "$identity" "$bin"
echo "runner under test:"
codesign -dv --verbose=2 "$runner" 2>&1 | grep -E '^(Identifier|Authority|Timestamp)=' | head -4 || true
FARCOOLER_RTC_RUNNER_BIN=$runner exec "$bin" --ignored --nocapture
