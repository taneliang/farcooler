# ov-1691: Pane echo under cleanup isn't flaky on macOS

## Why it went over 100ms on CI

There were two causes, and both are fixed.

- **The test bounded the wrong thing.** It failed when any single key's echo
  went over 100ms. An echo goes through a `tmux send-keys` launch, the tmux
  server, a pty, `/bin/cat` and the pipe-pane `cat`. On a shared runner, any of
  these can be descheduled. Run 37 below had one key at 144ms while cleanup
  held the worker only 6.7ms. 01d966d3a now bounds how long the shared worker
  goes without running anything, measured by a 1ms heartbeat on that worker.
  The limit is 100ms minus this run's median echo.
- **Cleanup really did hold the worker on a busy process.** A guarded git sets
  `pre_exec`, so std spawns it by fork, and the spawning thread waits until
  the child has exec'd. Forking a large, busy process is slow. In the full
  daemon lib suite, the test measured the worker held **32ms at HEAD and 5ms
  after de44bfe92**, which spawns on the blocking pool. Run alone, both
  measure about 3ms, which is why the stall only appeared in the suite on
  CI.

## The bound is no weaker

As 01d966d3a records, blocking the worker for 95ms between the probe and the
walk fails the new bound in 4 of 4 runs. In one of those runs the slow key
echoed in 97ms, which the old bound passed.

## 50 runs in a row under load

The machine was already at load average 19 from other work, and 12 extra
busy loops ran alongside. The result was **PASS=50 FAIL=0** (load average
39 at the end). Across the runs:

- the worker was held at most 36ms;
- the median echo was at most 42ms;
- the slowest single key took 144ms;
- the smallest margin under `held <= 100ms - median` was 40ms.

```sh
export CARGO_TARGET_DIR="$FARCOOLER_SCRATCH/target" CARGO_BUILD_JOBS=6
~/.cargo/bin/cargo test -p farcooler-daemon --lib --no-run   # prints the test binary path as BIN
# run.sh BIN 50 12:
#!/bin/zsh
bin=$1; runs=$2; n=$3
pids=()
for i in $(seq 1 $n); do (while :; do :; done) & pids+=($!); done
trap 'kill $pids 2>/dev/null' EXIT INT TERM
pass=0; fail=0
for i in $(seq 1 $runs); do
  line=$("$bin" workflow_runtime::build_cleanup_tests::pane_echo_stays_under_100ms_during_cleanup --exact --nocapture 2>&1)
  if echo "$line" | grep -q "test result: ok"; then pass=$((pass+1)); else fail=$((fail+1)); fi
done
echo "PASS=$pass FAIL=$fail"
```

## Full-suite comparison

Command: `BIN --nocapture --test-threads=6`, once at HEAD and once with
de44bfe92.

- Both runs ended with 3,516 passed and 124 failed. The 124 failures come
  from this Mac's environment and are the same in both runs.
- Three tests failed only in the run with the fix:
  - `rpc::recovery::…recovers_a_real_database…` passes when run alone.
  - Both `watch_view` tests also fail when run alone at HEAD (5 of 6 runs),
    so they are existing flakes.
