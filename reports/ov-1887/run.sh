#!/bin/bash
# run.sh <tree> <label> [gate args]: one landing check of a small client + web change, load sampled every 5 s
set -u
tree=$1; label=$2; shift 2
root=$FARCOOLER_BUILD_DIR; out=$root/out/$label; mkdir -p $out; scratch=$FARCOOLER_SCRATCH
target=${BENCH_TARGET:-$CARGO_TARGET_DIR}
for v in $(env | grep -o '^FARCOOLER_[A-Z_]*'); do unset $v; done
export FARCOOLER_SCRATCH=$scratch CARGO_TARGET_DIR=$target FARCOOLER_GATE_CACHE=${BENCH_CACHE:-$root/gate-cache}
cd $tree || exit 1
stamp="$label $(date +%s%N)"
git reset -q --hard bench-base-$(basename $tree) || exit 1
echo "// $stamp" >> crates/client/src/rows_json.rs
echo "// $stamp" >> services/web/src/client/chat.ts
git -c user.name=bench -c user.email=bench@localhost commit -qam "bench $stamp" || exit 1
( while :; do echo "$(date +%s) $(cut -d' ' -f1,2,4 /proc/loadavg)"; sleep 5; done ) > $out/load.txt & s=$!
trap 'kill $s' EXIT
start=$(date +%s.%N)
bash scripts/landing-gate --base HEAD~1 --log-dir $out/steps "$@" > $out/gate.log 2>&1; rc=$?
echo "rc=$rc wall=$(echo "$(date +%s.%N) - $start" | bc)" | tee $out/result
grep -E "families wall time" $out/gate.log
awk '{if($2>m)m=$2;t+=$2}END{print "load1 max",m,"mean",t/NR,"samples",NR}' $out/load.txt
