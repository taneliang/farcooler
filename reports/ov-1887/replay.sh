#!/bin/bash
# Two landing checks at once, each with its own target and web cache, plus a bare cold `cargo build --workspace`.
# HEAVY_LOCK_HELD=1: neither queues for the machine lock, so they really overlap. At most 15 minutes.
R=$FARCOOLER_BUILD_DIR; O=$R/out/replay; mkdir -p $O
export HEAVY_LOCK_HELD=1
( while :; do echo "$(date +%s) $(cut -d' ' -f1,2,4 /proc/loadavg) $(python3 $R/bench/scripts/machine_budget.py | head -1)"; sleep 5; done ) > $O/load.txt & s=$!
date +%s > $O/start
( cd $R && timeout 890 ./run.sh $R/bench replay-a; echo "a ended $(date +%s)" ) & a=$!
( cd $R && BENCH_TARGET=$R/target2 BENCH_CACHE=$R/gate-cache2 timeout 890 ./run.sh $R/bench2 replay-b; echo "b ended $(date +%s)" ) & b=$!
( sleep 20; cd $R/bench2-src && CARGO_TARGET_DIR=$R/target3 CARGO_BUILD_JOBS=4 CARGO_PROFILE_DEV_DEBUG=0 timeout 860 cargo build --workspace > $O/cargo.log 2>&1; echo "cargo rc=$? ended $(date +%s)" ) & c=$!
wait $a $b $c; kill $s
awk '{if($2>m)m=$2;t+=$2;if($2>=20)n++}END{print "REPLAY load1 max",m,"mean",t/NR,"samples",NR,"at 20 or more",n+0}' $O/load.txt
awk 'p&&$1-p>8{print "gap",$1-p,"s at",p}{p=$1}' $O/load.txt
