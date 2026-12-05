#!/bin/bash
# Build the native Mac runner and its CLI.
set -euo pipefail

cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=26.0
cargo build --release --locked -p farcooler-cli -p farcooler-daemon --bins
