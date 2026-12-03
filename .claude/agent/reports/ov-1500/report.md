# ov-1500: the runner stays responsive with a long transcript

From the ov-1494 diagnosis, tickets 3 ("log how long each request stall lasts") and 5 ("open long transcripts without rereading them").

## 1. Long transcripts: design decision D8 changes

**D8 before:** a projector is rebuilt from the transcript on disk, with no checkpoint. It is let go 90 s (`LINGER`) after a device last asked for its rows. The next view rebuilds it from byte 0.

**D8 now (this change):** a projector folded from **32 MB or more** (`KEEP_FROM_BYTES`) is kept past the linger:
- for up to **12 hours** after its last view (`KEPT_FOR`);
- **at most 2** at a time (`KEPT_MOST`), the most recently viewed first.

While kept, it stays as it was while viewed: watched, read on each tick, and fed hooks. A reopen therefore reads only what the files gained. A follower keeps its epoch and carries on rather than paging again.

Anything smaller is still let go at 90 s, because rebuilding it costs less than keeping it. There is still no checkpoint, so **a runner restart still rebuilds**: one read per long transcript the first time it is viewed after the restart. Saving a checkpoint to disk would cover that too. It is a bigger change: a format to version, and invalidation when the file is rewritten. I left it out because the acceptance asks only for the reopen.

Code: `wanted` and `kept` in `crates/daemon/src/session_projectors.rs`. `Open.folded` records the bytes each projection was folded from.

### Measured

| | Bytes read | Time |
|---|---|---|
| Test fixture, 209.8 MB, debug build: rebuild (the old behavior on every reopen after 90 s) | 209.7 MB | 3,661 ms |
| Same fixture, kept: reopen after the linger with one record appended | 140 bytes (the record) | 0.14 ms |
| The orchestrator's real transcript, release build, load average 38: rebuild | 505 MB (231 MB main file plus subagent files; 154,671 lines; 33,283 rows) | 1,170 ms |

- The test is `reopening_a_long_transcript_reads_only_what_it_gained` (`crates/daemon/src/session_projectors_keep_tests.rs`). The fixture size defaults to 200 MB; set `FARCOOLER_LONG_TRANSCRIPT_MB` to change it.
- Mutation check: with `kept` switched off, the test goes red at the "kept past the linger" assertion.
- The real-transcript row comes from core's ignored `folding_a_recorded_session` bench (`FARCOOLER_PROJECTOR_SESSION=<path>`, run with `--release`). I read only counts from it, never text.

### Memory cost

- Holding the real orchestrator projection takes **about 67 MB resident**. That is the bench process's resident memory after the read, less before it.
- With `KEPT_MOST` = 2, the kept projectors add at most **about 135 MB** at today's size.
- This grows with the transcript, at about 0.13 MB resident per MB folded.
- Before this change the same memory was held whenever the chat was open, and freed 90 s after it closed. It now stays for up to 12 hours.

## 2. Freezes: the watchdog records length, end and worst request

**Before:** the watchdog logged a freeze once, when it passed 10 s, and logged each slow request once, also at 10 s. So 265 freezes and 1,500 slow requests on Nov 26 all read as "about 10 s".

**Now** (`crates/daemon/src/request_watchdog.rs`):
- **When a freeze ends:** an error line, `runner request executor resumed`, with `length_ms` and the worst request in flight during the freeze (`worst_method`, `worst_ms`). The line's timestamp is the freeze's end.
- **When a slow request finishes:** `runner request finished late`, with its true `elapsed_ms`.
- **Long polls are left out** of both. `agent.rows_follow` is a long poll a client asks the runner to hold for up to 25 s, so it would otherwise be every freeze's "worst".
- **In the health check:** freezes that ended in the last hour are kept, and `host.health` / `host.get` report them as a reason. Example: "The runner froze 3 times in the last hour, the longest for 41 s; the last ended 5 minutes ago. Requests waited until each freeze ended. The slowest request was worktree.list, at 22 s." `farcooler status` prints this reason too.
  - Health stays **Healthy** for a freeze. Clients read Degraded as "tmux unavailable": `farcooler status` prints "UNAVAILABLE (all terminals derive lost)". A freeze that has ended leaves the runner answering.

Tests, all on a fake clock (a hand-moved `Instant` and Unix milliseconds passed in), in `request_watchdog_tests.rs`:
- `a_freeze_is_recorded_with_its_length_its_end_and_its_worst_request`;
- `a_short_pause_is_not_a_freeze`;
- `the_worst_request_leaves_out_a_held_follow_and_counts_a_late_finish`;
- `the_health_check_reports_freezes_in_the_last_hour`.

`wire::tests::the_health_check_names_freezes_in_the_last_hour` covers the health reason. Mutation check: with the freeze's end dropped, the first test goes red.
