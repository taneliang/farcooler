#!/bin/bash
# bench.sh <tree> <label>: one landing check of a change to shared web setup, which runs every browser check
set -u
tree=$1; label=$2
root=$FARCOOLER_BUILD_DIR; out=$root/out/$label; rm -rf $out; mkdir -p $out; scratch=$FARCOOLER_SCRATCH
target=$root/target
for v in $(env | grep -o '^FARCOOLER_[A-Z_]*'); do unset $v; done
unset WEB_WASM_DIR WORK_VIEW_BIN
export FARCOOLER_SCRATCH=$scratch CARGO_TARGET_DIR=$target FARCOOLER_GATE_CACHE=$root/gate-cache
cd $tree || exit 1
base=$(cat $scratch/base-$(basename $tree))
git checkout -q --detach $base && git clean -fdq || exit 1
echo "// $label $(date +%s%N)" >> services/web/scripts/styles.mjs
git -c user.name=bench -c user.email=bench@localhost commit -qam "bench $label" || exit 1
( while :; do echo "$(date +%s) $(cut -d' ' -f1,2,4 /proc/loadavg)"; sleep 5; done ) > $out/load.txt & s=$!
trap 'kill $s' EXIT
start=$(date +%s.%N)
bash scripts/landing-gate --base HEAD~1 --log-dir $out/steps > $out/gate.log 2>&1; rc=$?
echo "$label rc=$rc wall=$(echo "$(date +%s.%N) - $start" | bc)" | tee $out/result
grep -E "families wall time" $out/gate.log
awk '{if($2>m)m=$2;t+=$2}END{print "load1 max",m,"mean",t/NR,"samples",NR}' $out/load.txt
