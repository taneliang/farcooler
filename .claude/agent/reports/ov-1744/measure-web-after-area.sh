#!/bin/bash
# $1 = label (head|pre); compiles the area's build+nextest, then times the web job's builds.
set -u
L=$1; T=$FARCOOLER_BUILD_DIR/ov1744-measure-$L; rm -rf "$T"
export CARGO_TARGET_DIR=$T CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
if [ "$L" = wide ]; then SEL=--workspace; elif [ "$L" = pre ]; then export CARGO_PROFILE_DEV_STRIP=symbols CARGO_PROFILE_TEST_STRIP=symbols; SEL=--workspace; else SEL="-p farcooler-daemon"; SELC="-p farcooler-client"; fi
SELC=${SELC:---workspace}
step() { name=$1; shift; s=$(date +%s.%N); "$@" >"$T.$name.log" 2>&1; rc=$?; e=$(date +%s.%N)
  printf '%s %s rc=%s compiling=%s seconds=%.1f\n' "$L" "$name" $rc "$(grep -c '^ *Compiling ' "$T.$name.log")" "$(echo "$e - $s" | bc)"; }
step area-build cargo build --locked --workspace --bins
step area-nextest cargo nextest run --locked --no-run -p farcooler-vt
step web-fixture cargo test --locked $SEL --lib ov1486_a_board --no-run
step web-work-view cargo build --locked $SELC --example work_view_bin
step web-plan-view cargo build --locked $SELC --example plan_view_bin
