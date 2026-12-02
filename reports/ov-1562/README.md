# ov-1562 Fixed temp folders stop piling up

Tests that named a fixed folder now use `farcooler_core::scratch::temp`, or
remove what they make.

## What changed

- **`/tmp/fc-t`, `/tmp/fc-phone`, `/tmp/fc-ny`:** the Rust tests that made a
  folder in one of these (survey, landing, gh shims, phone and the in-process
  harness) use `scratch::temp(tag)`. It is removed when dropped and again at
  process exit, so a cut-short run leaves nothing. `$TMPDIR` is `/tmp` here, so
  socket paths are as short as before.
- **`/tmp/fc-t/h-*` and `/tmp/fc-t/ui-2/*`:** the Swift tests in
  `TunnelJoinTests` and `WorktreeCallsTests` made homes and never removed
  them (158 `h-*` entries). They now do. Their siblings already did.
- **`farcooler-scratch-wf1-*`:** integration tests link the daemon without
  `cfg(test)`, so each engine step's scratch went to the real `/tmp`.
  `scratch_base` now sends a debug Cargo test harness to one process-wide
  `scratch::dir("engine")`, removed at exit. An installed or built daemon is
  not a harness and still uses `/tmp`, so a running engine's folders are
  untouched. Nothing in `/private/tmp` was deleted.

## Second round: a spawned daemon

`a_legacy_runner_joins_a_non_landing_build_while_landing_admissions_are_fenced`
runs the real `farcoolerd` binary from `target/debug`, which is not a Cargo
harness, so its scratch went to `/private/tmp`: one folder per run (428 to 429,
three runs in a row). `scratch_base` now also keeps scratch beside the engine
root when that root is under the temporary directory, which the test removes.
An installed daemon has a home outside it and still uses `/tmp`. Run alone, the
test now adds nothing (411 to 410, the hourly sweep took one).

The phone tests' `Runner` now ends the `claude` processes that name its scratch
directory (and their children) when it drops, so none writes its config back
after the directory is gone.

## Counts: one full shard

The old folders were moved out of `/tmp` for the run (nothing deleted; they
were put back afterwards). Then
`scripts/test-leak-check.py -- cargo nextest run --profile ci --no-fail-fast --partition hash:1/4`
ran 1,905 tests (1,903 passed): it reported "the run left nothing in TMPDIR or
the preferences folder".

| Folder | Before | After the shard |
| --- | ---: | ---: |
| `/tmp/fc-t` | absent (398 moved aside) | absent |
| `/tmp/fc-phone` | absent (202 moved aside) | absent |
| `/tmp/fc-ny` | absent (13 moved aside) | absent |
| `/private/tmp/farcooler-scratch-wf1-*` | 410 | 410 |

Two tests failed, `a_big_verdict_is_not_lost_to_the_exit_that_follows_it` (cli)
and `a_permission_denied_from_the_mac_says_so_to_the_model` (client). Both fail
the same way on the base commit a2cef850d, so this change does not cause them.

The Swift tests were edited but not run (they need an unlocked screen).
