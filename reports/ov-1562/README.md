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

## Counts

Entries in each folder, before and after the daemon integration tests that
made them (`workflow_service_over_socket`, `engine_flow_per_skill`,
`workflow_draft_approval`, `survey_over_the_socket`, `landing_over_the_socket`,
`rpc_over_socket`, `a_device_registers_its_own_node_key`), the daemon lib tests
for survey, scratch sweep and owned directories, and the client phone tests.

| Folder | Before | After |
| --- | ---: | ---: |
| `/tmp/fc-t` | 397 | 397 |
| `/tmp/fc-phone` | 202 | 202 |
| `/tmp/fc-ny` | 13 | 13 |
| `/private/tmp/farcooler-scratch-wf1-*` | 423 | 423 |

Nothing was added. The old entries are still there: I didn't delete them, and
they are a day or more old, so the hourly sweep takes the empty scratch ones.

**Not done:** this is the set of tests that write these folders, not one full
local run of everything. The Swift tests were edited but not run (they need an
unlocked screen).
