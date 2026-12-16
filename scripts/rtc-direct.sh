#!/usr/bin/env bash
# The runner's direct LAN path, on this machine's real interfaces (ov-1535).
#
# Runs the #[ignore]d test in crates/rtc/tests/it/direct_paths.rs: 20 sessions
# (FARCOOLER_RTC_RUNS to change it), each of which must open its channel on a
# host pair within 2 s. On a Mac the application firewall decides whether
# incoming UDP reaches the test, so:
#
#   scripts/rtc-direct.sh                 run the test binary unsigned
#   scripts/rtc-direct.sh --sign "<id>"   sign it with that codesigning
#                                         identity (hardened runtime) first,
#                                         e.g. "Developer ID Application: ..."
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
identity=
if [[ ${1:-} == --sign ]]; then
  identity=${2:?--sign needs an identity}
  shift 2
fi
cd "$root"
bin=$(cargo test -p farcooler-rtc --test it --no-run --message-format=json 2>/dev/null \
  | python3 -c 'import json,sys
for l in sys.stdin:
    m=json.loads(l)
    if m.get("reason")=="compiler-artifact" and m.get("executable") and m["target"]["name"]=="it": print(m["executable"])')
[[ -n $bin ]] || { echo "could not build the rtc integration tests" >&2; exit 1; }
if [[ -n $identity ]]; then
  codesign --force --options runtime --timestamp=none --sign "$identity" "$bin"
  codesign -dv --verbose=2 "$bin" 2>&1 | grep -E '^Authority=' | head -1 || true
else
  echo "unsigned: $(codesign -dv "$bin" 2>&1 | grep -o 'flags=[^ ]*' || true)"
fi
exec "$bin" --ignored --nocapture direct_paths:: "$@"
