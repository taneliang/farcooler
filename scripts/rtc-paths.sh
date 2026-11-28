#!/usr/bin/env bash
# The runner's relayed WebRTC paths against a local TURN server (ov-1535).
#
# Builds crates/rtc/tests/turnsrv (pion/turn, a stand-in for Cloudflare TURN)
# and runs the #[ignore]d tests in crates/rtc/tests/relayed_paths.rs with it:
# the runner relayed over UDP, over TCP and over TLS with no UDP listener on
# the server, a TLS server it does not trust, both sides relayed, and a peer
# that stalls mid-session (the runner must stop reading sshd, not buffer it).
#
#   scripts/rtc-paths.sh            build the server, run the tests
#   scripts/rtc-paths.sh <filter>   only the tests whose names match
#
# Needs Go (>= 1.23) and openssl. The server binary goes in
# ${CARGO_TARGET_DIR:-target}/rtc-turnsrv.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-$root/target}
mkdir -p "$target"
bin=$target/rtc-turnsrv
(cd "$root/crates/rtc/tests/turnsrv" && go build -o "$bin" .)
export FARCOOLER_RTC_TURNSRV=$bin
cd "$root"
exec cargo test -p farcooler-rtc --test relayed_paths -- --ignored --nocapture "$@"
