#!/usr/bin/env bash
# The runner relayed through real Cloudflare TURN (ov-1535, measured in ov-1543).
#
# Runs the #[ignore]d tests in crates/rtc/tests/cloudflare_turn.rs: per wire
# (UDP, TCP, TLS on 443), 20 fresh allocations that must each open a channel
# relayed over that wire, and 100 keystroke echoes on the first; and one
# session that shows the runner learning its public address by STUN.
#
# FARCOOLER_RTC_TURN_CREDENTIALS must name a file holding Cloudflare's
# generate-ice-servers response. The tests never print its username or
# credential. Signing is optional: unsigned and signed runs lost the same
# allocations (ov-1543), because the losses were Cloudflare's, not the
# firewall's. The recorded runs were signed, as farcoolerd is:
#
#   scripts/rtc-cloudflare.sh                       all three wires, unsigned
#   scripts/rtc-cloudflare.sh --sign "<id>"         signed with that identity
#   scripts/rtc-cloudflare.sh --sign "<id>" over_udp   one wire
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
identity=
if [[ ${1:-} == --sign ]]; then
  identity=${2:?--sign needs an identity}
  shift 2
fi
[[ -r ${FARCOOLER_RTC_TURN_CREDENTIALS:-} ]] || { echo "FARCOOLER_RTC_TURN_CREDENTIALS must name a readable credentials file" >&2; exit 1; }
cd "$root"
bin=$(cargo test -p farcooler-rtc --test cloudflare_turn --no-run --message-format=json 2>/dev/null \
  | python3 -c 'import json,sys
for l in sys.stdin:
    m=json.loads(l)
    if m.get("reason")=="compiler-artifact" and m.get("executable") and m["target"]["name"]=="cloudflare_turn": print(m["executable"])')
[[ -n $bin ]] || { echo "could not build the cloudflare_turn test" >&2; exit 1; }
if [[ -n $identity ]]; then
  codesign --force --options runtime --timestamp=none --sign "$identity" "$bin"
  codesign -dv --verbose=2 "$bin" 2>&1 | grep -E '^Authority=' | head -1 || true
else
  echo "unsigned: $(codesign -dv "$bin" 2>&1 | grep -o 'flags=[^ ]*' || true)"
fi
exec "$bin" --ignored --nocapture --test-threads=1 "$@"
