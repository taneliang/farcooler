# ov-1859: one scripted agent replaces interactive.py and gate_tests' AGENT (test plan 5b)

Split from ov-1852 (ruling, Dec 14); built on ov-1858's `PaneRunner`. Code:
`f5d14f521` and `eef492288`. Base `21361772a`. Only this report changed after
the proved head `eef492288`.

## Result

- `interactive.py` and `AGENT` are gone. `workflow_runtime/scripted_agent.rs`
  is the one agent, for every mode of both, builds and reviews.
- `native_in`, and so `gate_tests` and the `coding_native*` files, run each step
  whole on `FakeRunner` unless the test calls `on_tmux`. Of the 114 tests in
  those files, 78 now open no real pane; 36 still use one, or a real tty or
  hold (listed below).
- **These files are only slightly faster.** The move removes tmux and Python,
  which weren't where most of the time went.

## Time before and after

`cargo nextest run -p farcooler-daemon --lib --test-threads 4 -E
'test(/^workflow_runtime::(gate_tests|coding_native)::/)'` on carson: 114 tests,
all passing in every run.

Another ticket was building on the machine, so I alternated base and branch
(`532c0ec44`), three runs each. Load is the one-minute average at the start.

| Pair | Before: wall (load) | After: wall (load) |
| --- | --- | --- |
| 1 | 145.1 s (6.6) | 159.0 s (5.3) |
| 2 | 168.9 s (4.7) | 155.3 s (6.4) |
| 3 | 163.1 s (7.1) | 150.2 s (7.1) |
| Mean | 159.0 s | 154.8 s |

The wall times overlap, so they show no clear gain. The time of each test,
summed (median of the three runs), is steadier:

| Tests | Count | Before | After |
| --- | --- | --- | --- |
| No real pane any more | 78 | 396 s | 348 s (-12%) |
| Still real | 36 | 193 s | 198 s |
| All | 114 | 589 s | 545 s (-7%) |
| of which `gate_tests` | 23 | 189 s | 161 s (-15%) |
| of which `coding_native::tests` | 28 | 93 s | 80 s (-15%) |

Three single runs, not comparable with each other or with the table: the base on
a quiet machine (load 1.1) took 121.0 s; the first commit at load 4.1, 136.7 s;
the final code, with the 50 ms endings below, 126.6 s at load 9.2.

**Where the time still goes.** I traced one moved test of 2.2 s
(`a_reviewer_that_ends_its_turn_in_a_subdirectory…`). It is about 200 `git`
processes, most of them the daemon's own `git config` before each command and
one `check-ignore` per build folder, and a second the daemon waits before it
reads a settled tree again (`TREE_REREAD_SETTLED`). Others wait out idle periods
and deadlines. Pausing tokio's clock would remove the waits, but these tests run
real `git`, and a paused clock jumps ahead while one runs. Fewer `git` calls, or
shorter waits under test, would be the next gain; neither is in this ticket.

## How it works

- **The hold's socket.** The daemon asks a step's hold over its socket from its
  turn, pause, recovery and landing gate. `FakeRunner::for_step` answers there,
  in the hold's protocol, so production is unchanged. The alternative was to
  move those callers onto `freeze`/`thaw`/`end`, which would have changed what a
  landing gate does in production for a ticket about tests. Production's whole
  diff is one constant made `pub(crate)` and one `#[cfg(test)]` line.
- **One agent in two bodies.** `on_tmux` runs the same agent as a real process:
  the test binary, started again.
- **Steps in Rust.** Tests that spliced Python into the scripts now add a step
  (`fake.agents().before("review", …)`).
- **Blocking work.** `Os::away` runs a job off the fake's lock. It replaces
  ov-1858's `Os::hook` and `deliver_hooks`, and also carries `git` and the pinned
  hook CLI.
- **Pids.** The fake's start at 5,000,000, above any `pid_max`, so one that
  reaches `kill(2)` names no process.

`docs/pane-runner.md` says how to write a test on it.

## What stays on real tmux, and why

| Tests | Why |
| --- | --- |
| `ov_1308_*`, `ov_1512_*` | tmux's own limit on a window's command |
| `workflow_coding_native_real_pty…`, one of its five rows | the whole path once: real PTY, process and hold. It also pins that the other four are the fake's |
| `ov_1515_the_stall_watch…` | reads real processes |
| `a_landing_gate_keeps_a_native_builds_pane…`, `four_native_builders…` | failing tmux reads; tmux continuing a stopped pane |
| `idle_tests`, two of `delivery_tests` | find the agent in front by its real tty, or drive `stand_in.pl` |
| `quiesce_order_tests`, `dead_hold_tests` | real holds, killed |
| five `recovery_tests` with leftovers, `builder_vms` | which processes outlive an agent is the kernel's business |
| the `recovery_tests` that open their own tmux host | a vanished server, a busy tty |

Two macOS-only quarantine tests in `delivery_tests` also keep real panes. They
compile (`scripts/apple-check.sh`), but I could not run them on this Linux
machine.

## What the move had weakened

Coverage can't show a test that still runs a line but no longer notices what it
does. So I took rules out of production and compared which tests went red at the
base and here, over all 137 tests of the moved files.

- **Found and fixed.** With quiescence never asking the hold, `ov1427_restart…`
  went red at the base and stayed green here: the fake's agent died the moment
  its pane closed. Scripted agents now take 50 ms to end, and that test's takes
  500 ms.
- **After the fix**, every test that goes red at the base goes red here:

| Rule removed | Red at the base | Red here |
| --- | --- | --- |
| Quiescence asks the hold | 9 | 12 |
| A dropped run reaps its panes | 1 | 3 |
| A manual pause stops the agent | 0 | 1 |

That is three rules, plus the six patches below. It is not a proof for every
rule these tests guard.

The first proof run (49498464970) found one more fault: under `cargo llvm-cov`,
the agent as a real process wrote its coverage profile into the step's worktree,
where it read as uncommitted work. It now leaves through `_exit`.

## Local checks (carson, `--test-threads 4`)

On `eef492288`: `workflow_runtime`, `pane_runner`, `tmux_runner`, `native_hold`
and `yielding`, 922 run, 922 pass. Clippy is clean on all targets. The size,
layers, copy, plan-layer and doc-comment checks pass, and the macOS build
compiles, tests included (`scripts/apple-check.sh`).

## Changed-lines proof

Run on GitHub with `scripts/test-proof.py` (docs/test-proof.md) on `eef492288`:
https://github.com/taneliang/farcooler/actions/runs/49514787126

- **Files:** the three production files the change edits, and three it doesn't
  (`coding_native_quiesce.rs`, `native_control.rs`, `coding_execute.rs`), whose
  tests it moves.
- **Tests:** the moved files, the runners, and the modules that test the hold,
  the gate, the process table and the pane parsers. Five filters skip tests that
  need the `farcooler` CLI, which the proof doesn't build (ov-1858 skipped them
  too); they pass locally, above.

**Result.**

- **Mutants:** the changed production lines hold one mutant, and it doesn't
  compile. So this part says almost nothing here; the next two carry the proof.
- **Fix replay:** all six removal patches went red, each on a test that now runs
  on the fake.
- **Coverage:** the native production files cover exactly the lines they did.
  The table's verdict is still "does not hold", for one line:
  `yielding/heavy_queue.rs:79`, which runs only when another process holds the
  heavy-job queue's latch at that moment. This change touches neither that file
  nor its tests, so I read it as timing and accept it, as ov-1858 did for its
  six. I didn't rerun the proof to see it covered.

An earlier run on the same commit (49507530333), without the hold, gate, process
table and parser modules in its filter, listed 28 lost lines, among them the
real hold's answer to `pause`. Those modules' own tests cover all 28, as this run
shows; the moved tests no longer do.

Base `21361772a`, head `eef492288`. `cargo test` arguments: `-- gate_tests coding_native coding_landing_head resolve_build_tests failure_reason_tests builder_vms pane_runner tmux_runner scripted_agent native_hold native_control yielding:: proc_table fanout::tests paste_mode --skip accepted_native_claude_delivers_message_and_acceptance_before_turn_ends --skip ov_1464_ --skip ov_1647_ --skip ov_1702_ --skip workflow_native_steering_continues_the_same_codex_and_claude_session_before_settlement`. 2 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/49514787126

### Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/workflow_runtime/coding_native.rs` | 0 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/coding_native_quiesce.rs` | 0 | 0 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime/native_control.rs` | 0 | 0 | 0 | 0 | yes |
| `crates/daemon/src/native_hold.rs` | 0 | 0 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime.rs` | 0 | 0 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 0 | 0 | 0 | 0 | yes |

### Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Base's tests run 3 times and head's once; base's counts here are its first run's. Lost: a line all 3 base runs cover, unchanged on head and not covered there. A line only some base runs cover is unstable: listed below, and it doesn't fail the verdict.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/daemon/src/foreground.rs` | - | - | 111 | 110 | 0 |
| `crates/daemon/src/native_hold.rs` | 0/0 | 0/0 | 497 | 497 | 0 |
| `crates/daemon/src/pane_runner.rs` | - | - | 9 | 10 | 0 |
| `crates/daemon/src/pane_runner/fake.rs` | - | - | 510 | 517 | 0 |
| `crates/daemon/src/pane_runner/fake/hold.rs` | - | - | absent | 87 | 0 |
| `crates/daemon/src/pane_runner/fake/screen.rs` | - | - | 100 | 103 | 0 |
| `crates/daemon/src/pane_runner/fake/script.rs` | - | - | absent | 54 | 0 |
| `crates/daemon/src/paste_mode.rs` | - | - | 266 | 268 | 0 |
| `crates/daemon/src/workflow_runtime.rs` | 0/0 | 0/0 | 605 | 605 | 0 |
| `crates/daemon/src/workflow_runtime/coding_execute.rs` | 0/0 | 0/0 | 752 | 752 | 0 |
| `crates/daemon/src/workflow_runtime/coding_native.rs` | 1/1 | 1/1 | 644 | 644 | 0 |
| `crates/daemon/src/workflow_runtime/coding_native_quiesce.rs` | 0/0 | 0/0 | 188 | 188 | 0 |
| `crates/daemon/src/workflow_runtime/native_control.rs` | 0/0 | 0/0 | 173 | 173 | 0 |
| `crates/daemon/src/workflow_runtime/scripted_agent.rs` | - | - | absent | 308 | 0 |
| `crates/daemon/src/yielding/heavy_queue.rs` | - | - | 132 | 131 | 1 (lines 79 on head) |

339 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/yielding/heavy_queue.rs`:

- head line 79 (base 79): `return Err(io::Error::last_os_error());`

#### Unstable lines

Not covered on head, and covered by only some of the 3 base runs, so not counted as lost. They don't fail the verdict.

Unstable in `crates/daemon/src/foreground.rs`:

- head line 624 (base 624): `return "python";`

Unstable in `crates/daemon/src/native_hold.rs`:

- head line 499 (base 499): `return;`

### Fix replay

Each fix taken out of head (its non-test files reverted, or a removal patch written on head applied), then `cargo test` run. It must go red.

| Fix | Taken out by | Files | Result |
|---|---|---|---|
| `hook-must-name-the-worktree-itself.patch` | removal patch | 1 | red |
| `uncommitted-turn-ends-the-build.patch` | removal patch | 1 | red (the diff touches in-file tests too) |
| `quiet-verdict-never-ends-the-review.patch` | removal patch | 1 | red |
| `gate-never-reaches-the-agents-hold.patch` | removal patch | 1 | red |
| `gate-time-counts-against-the-step.patch` | removal patch | 1 | red |
| `quiescence-never-asks-the-hold.patch` | removal patch | 1 | red |

### Verdict

**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any missing part.
