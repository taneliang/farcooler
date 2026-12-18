# ov-1584: hung-probe Swift test failed on CI

## What failed

Main CI run 46919586865, attempt 1, job "Swift (AgentKit + Mac tests)"
(job 143597246698, commit 54d5efc76):

```
✘ Test aProbeThatHangsIsKilledAndNotWaitedOn() recorded an issue at KeyRefusedMacTests.swift:673:9: Expectation failed: kill(pid, 0) == 0
✘ Test aProbeThatHangsIsKilledAndNotWaitedOn() failed after 79.412 seconds with 1 issue.
✘ Test aStalledReadReportsThatTheRunnerIsNotResponding() recorded an issue at CancelledReadTests.swift:31:6: Time limit was exceeded: 120.000 seconds
```

The rerun (attempt 2) passed.

## Cause

The test gives `runProbe` a 5-second deadline. Its fake ssh runs `exec sleep 60`
and leaves a background `sleep 60` child that holds the stderr pipe. The test
then checks that this child is still alive, because a probe that waited for the
pipe to close would only return after the child had exited.

On CI the test took **79.4 s**. `run.killed` passed, so the deadline kill landed
before the fake's own 60 s ran out. But the test only got control back after
the 60-second child had already exited, roughly 74 s past the deadline. So the
liveness check failed even though the probe never waited for the pipe.

The delay is thread starvation in a loaded test process. The CI Mac has 3 cores
and two shard processes, and Swift Testing runs suites in parallel inside each
one. The same run starved another test too: `CancelledReadTests` went past its
120-second time limit. `runProbe` depends on three scheduled hops:

1. the deadline `DispatchWorkItem` on `DispatchQueue.global()`;
2. `waitUntilExit()` returning on a cooperative-pool thread, which it blocks;
3. the test task resuming after `.value`.

Each hop needs a free worker thread. While other tests hold every worker in a
synchronous wait, all three stall.

`starved-probe.swift` (was in this folder; removed in ov-1990) reproduces it outside the app. It copies
`runProbe`'s shape with timestamps and starts 40 blocking tasks 1 s into a probe
that has a 2 s deadline:

```
./probe pool 0                 ./probe pool 40
 0.00 fake started              0.00 fake started
 2.17 deadline kill fires       1.05 starting 40 pool blockers
 2.17 waitUntilExit returned   20.02 waitUntilExit returned   (no kill: it never got a thread)
 2.17 child alive: true        20.02 child alive: false
```

`./probe gcd 200`, with the blockers on the global queue instead, shows the same
thing. So the test's result depended on how busy the machine was, not on
whether the probe waits.

## Fix

The fake's processes now run for 300 s instead of 60 s, and the test kills the
child in a `defer`. What the test checks has not changed:

- A probe that is killed and doesn't wait returns about 5 s in. The child is
  still alive unless the test is held up by more than 295 s, about 4× the worst
  delay CI has shown.
- A probe that waits for the pipe returns only when the child exits, at 300 s.
  The child is gone by then, so the check fails. A regression costs 5 minutes of
  one shard, well inside the job's 45-minute limit.

## Verification

- Under load (12 busy loops on 10 cores, machine load average 30–60): **30 of 30
  passed**, each in about 5.0 s. No `sleep 300` processes were left over.
- Mutation: `drain(...)` replaced by `readDataToEndOfFile()` so the probe waits
  for the pipe's last writer. It **failed** as it should:
  `KeyRefusedMacTests.swift:677:9: Expectation failed: kill(pid, 0) == 0`,
  after 300.014 s. The mutation was reverted.

## Not changed, worth a ticket

The deadline itself also depends on scheduling. In the starved reproduction,
the `asyncAfter` kill never ran, so the probe lived until the fake exited by
itself. In the app, a busy process could let a hung ssh probe outlive its
10-second `probeDeadline`. A kill driven from a dedicated thread, or a
`DispatchSource` timer on a private queue, would not wait for a free worker
from the shared pool.
