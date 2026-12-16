#!/bin/bash
# Five rounds of every walk. Stream A has at most 3 browser workers, stream B has 1.
. $FARCOOLER_SCRATCH/env.sh; R=$FARCOOLER_SCRATCH/run.sh; export FARCOOLER_CHANNEL=canary
cd /home/e-liang/.local/share/farcoolercanary/worktrees/overnight/ov-1890-journey-walks/services/web
a() { for i in 1 2 3 4 5; do
  $R ticket page; $R ticket engine $FX; $R join page; $R join daemon $FD; $R needs-you page; $R chat page; $R device dist
  $R ticket runner $WD; $R reconnect runner $WD
  s=$(date +%s); node test/browser/layout-check.mjs page > $FARCOOLER_SCRATCH/logs/layout-$i.log 2>&1; echo "layout-check page exit $? $(( $(date +%s)-s )) s"
  s=$(date +%s); (cd ../relay && node test/e2e/connect-walk.mjs --cli $CARGO_TARGET_DIR/debug/farcooler) > $FARCOOLER_SCRATCH/logs/connect-$i.log 2>&1; echo "connect-walk exit $? $(( $(date +%s)-s )) s"
done; }
b() { for i in 1 2 3 4 5; do
  $R device daemon $FD --tunnel-delay 100; $R chat daemon $FD --tunnel-delay 100; $R needs-you daemon $FD --tunnel-delay 100
  $R join runner $WD; $R device runner $WD; $R reconnect daemon $FD --engines chromium --split; $R reconnect engines $FD $TS
done; }
a > $FARCOOLER_SCRATCH/five-a.out & b > $FARCOOLER_SCRATCH/five-b.out & wait; echo done
