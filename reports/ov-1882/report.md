# ov-1882: coding_native and native_control on the fake runner

`coding_native/*` and `native_control` now run on the fake runner and the
scripted agent. Tests that start a real tmux server are in two modules:
`tmux_runner::contract` and `coding_native::pane_contract`.

## What moved

| Tests | Now |
| --- | --- |
| idle, delivery, recovery, dead-hold, quiesce, unread, four builders through a landing, the pause in `native_control`, the two VM tests in `builder_vms` | the fake |
| the launch through a login shell and tmux's refusal (ov-1308), the long brief (ov-1512), the stall watch (ov-1515), one real PTY build, the probe-injected landing gate, an unfinished open, two macOS quarantine launches | `coding_native::pane_contract` |

`coding_native_delivery_test.pl` is deleted. One new contract test,
`a_killed_hold_is_cleared_only_once_what_it_left_has_gone`, runs on the fake
and on real tmux, and pins the fake's new dead-hold behaviour.

## Choices the ticket left open

- **Real-pane tests sit beside the engine, not in `tmux_runner::contract`.**
  They drive whole native steps, and a test in the service layer that names the
  engine is a new forbidden edge for `scripts/daemon-layers.py`.
- **Production code is unchanged in behaviour.** What the fake answers in place
  of the kernel (`in_foreground`, `turn_over`, `dead_hold`) is `cfg(test)`.
- **A reviewer's timed-out pause** (`native_control`) still starts a real
  `farcoolerd` hold. It starts no tmux, and it is about the hold's own queue.
- **The ignored live Codex probe** keeps `on_tmux`.
- **The nextest override** that gave the vanished-server test the whole machine
  is gone: it no longer waits on a real tty staying empty.

## Wall time

`cargo nextest run -p farcooler-daemon --lib --test-threads 4 -E
'test(/^workflow_runtime::(coding_native|native_control)::/)'`, 12 cores,
shared machine.

| Run | Before | After |
| --- | --- | --- |
| 1 | 121.6 s | 115.7 s |
| 2 | 126.9 s | 107.1 s |
| 3 | 122.9 s | 97.0 s |
| Tests | 95 | 97 |

Load was 5 to 11 during the runs after and about 14 before, so part of the gain
may be the machine. Test-seconds in the third run of each went from 428 to 360.
`pane_contract` is 42 of the 360; the after set includes the long-brief test
(12 s), which was in `gate_tests` before. What is left is mostly waiting on the
engine's own timers, which the fake doesn't shorten.

## Known

`watch::answer_wake::tests::seat_tests::outside_the_runner_an_agent_is_still_an_agent`
fails on this machine, alone too. It reads the real ancestors of a process it
starts, and this change doesn't touch caller identification. It passed on
GitHub's runner (run 49797444818), so I read it as this machine.

## Proof

**Holds**: [run 49819520777](https://github.com/taneliang/farcooler/actions/runs/49819520777),
base `b301131c1`, head `5032dae8a`, table in
[`proof-49819520777.md`](proof-49819520777.md). Every mutant in the changed
lines is caught, changed-line coverage is no lower, and no covered line is lost.

The first run ([`proof-49803792328.md`](proof-49803792328.md)) did not hold: 11
unchanged lines had lost their cover, and `5032dae8a` added tests for them. Its
six fix replays all went red; the second run did not repeat them.

The branch was then rebased onto `dd16a62ad` (ov-1883, ov-1884), so the commits
named above are the ones from before it. The one conflict was in
`.config/nextest.toml`, resolved by keeping ov-1884's `binary(it)` selection
without the vanished-server clause. No proof was run again.
