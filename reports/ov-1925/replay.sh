#!/bin/bash
# replay.sh MODE N LABEL: N builders each run a cold `cargo build -p farcooler-store` in a target of their own,
# started 3 s apart. MODE plain runs cargo as builders did before ov-1925 (no CARGO_BUILD_JOBS: all 12 cores);
# MODE budget puts the runner's cargo shim first on PATH. Load and rustc counts sampled every 2 s.
mode=$1; n=$2; label=$3
R=$FARCOOLER_BUILD_DIR/ov1925; O=$R/out/$label; rm -rf $O; mkdir -p $O
src=/home/e-liang/.local/share/farcoolercanary/worktrees/overnight/ov-1925-builder-cpu-budget
unset CARGO_BUILD_JOBS MAKEFLAGS CARGO_MAKEFLAGS FC_MACHINE_BUDGET_HELD
path=$PATH; [ $mode = budget ] && path=$R/shim:$PATH
for i in $(seq 1 $n); do rm -rf $R/t$i; done
( while :; do r=$(pgrep -c -x rustc); ours=0
    for p in $(pgrep -x rustc); do grep -qz "^FARCOOLER_WORKFLOW_ITEM=replay-" /proc/$p/environ 2>/dev/null && ours=$((ours+1)); done
    echo "$(date +%s.%N | cut -c1-14) $(cut -d' ' -f1 /proc/loadavg) $r $ours $(python3 $src/scripts/machine_budget.py | head -1 | cut -d' ' -f1)"; sleep 2; done ) > $O/samples.txt & s=$!
for i in $(seq 1 $n); do
  ( cd $src && s0=$(date +%s.%N); FARCOOLER_WORKFLOW_ITEM=replay-$i PATH=$path CARGO_TARGET_DIR=$R/t$i cargo build -q -p farcooler-store > $O/b$i.log 2>&1
    echo "builder $i rc=$? wall=$(echo "$(date +%s.%N) - $s0" | bc)" >> $O/result ) & pids="$pids $!"
  sleep 3
done
wait $pids
sleep 1; kill $s
sort $O/result
awk '{if($2>m)m=$2; if($4>q)q=$4; t+=$2; if($2>=20)n++}END{print "load1 max",m,"mean",t/NR,"samples",NR,"at 20+",n+0,"our rustc max",q}' $O/samples.txt
