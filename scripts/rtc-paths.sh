#!/usr/bin/env bash
# The runner's relayed WebRTC paths against a local TURN server (ov-1535).
#
# Builds crates/turnsrv (a stand-in for Cloudflare TURN) and runs the
# #[ignore]d tests in crates/rtc/tests/it/relayed_paths.rs with it: the runner
# relayed over UDP, over TCP and over TLS with no UDP listener on the server, a
# TLS server it does not trust, both sides relayed, and a peer that stalls
# mid-session (the runner must stop reading sshd, not buffer it).
#
#   scripts/rtc-paths.sh            build the server, run the tests
#   scripts/rtc-paths.sh <filter>   only the tests whose names match
#
# Needs openssl. The server binary is ${CARGO_TARGET_DIR:-target}/debug/turnsrv.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-$root/target}
cd "$root"
cargo build -p farcooler-turnsrv
export FARCOOLER_RTC_TURNSRV=$target/debug/turnsrv
exec cargo test -p farcooler-rtc --test it -- --ignored --nocapture "${@:-relayed_paths::}"
