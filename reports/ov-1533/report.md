# ov-1533: the restart-reaps-owner test

## Cause

Line 126 of `coding_resolve_build_tests.rs` reads the agent's pid from the `started` file.
The test waited only for that file to exist.

The native fixture (`coding_native_tests.rs`) wrote it with Python's `write_text`.
That creates the file empty, then writes the pid.
A read between those two steps gets `""`, and `parse` fails with `ParseIntError { kind: Empty }`.
CI run 46146177059 attempt 2 failed with exactly that. A slow machine makes the gap longer.

The reap itself was never at fault.

## Fix

The fixture now writes the pid to a staged file and renames it to `started` (`os.replace`).
The rename is atomic, so once `started` exists it holds the whole pid.
No sleep, retry or timeout changed. The other tests that wait for this fixture's file get the same guarantee.

## Checks

- **Reproduced before the fix:** with a 0.5 s delay between creating the file and writing it,
  the test failed with the CI panic at line 126, column 71.
- **Same delay after the fix:** with it between the staged write and the rename, the test passed.
  Both delays were temporary and aren't committed.
- **Break check:** with the restart's reap removed (`reap-removed.diff`), the test fails at line 130
  because the agent is still alive (`reap-removed-fails.log`). The source was then restored.
- **200 runs under load:** 200 of 200 passed on macOS 27.2.1 with 10 CPU burners on 10 cores.
  Load average was 28.75 after 30 s and 68.98 at the end (`stress-200.log`).

## Not changed

The command fixture (`coding_tests.rs:67`, `cancel` mode) writes its own `started` file the same way.
`workflow_coding_cancel_running_owned_process_settles_original_then_stop` waits for it to exist and reads the pid
only after the cancel. It could read an empty file if the cancel ended the fixture between the two steps.
That isn't this ticket's test, and I haven't seen it fail.

## Other tests that use the fixture

All 630 `workflow_runtime::` tests in `farcooler-daemon` ran with the fix: 625 passed on the first run.
The other 5 failed because of the local setup, and passed once it was corrected:

- 4 needed the CLI built first (`cargo build -p farcooler-cli --bin farcooler`) in the new target folder.
- `the_native_launch_refuses_the_quarantined_binary_behind_an_npm_codex_launcher` stopped while starting `node`.
  The first `node` on `PATH` was x86_64, which can't run on this arm64 Mac. It passed with Homebrew's arm64 `node` first.
