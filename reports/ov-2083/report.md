# ov-2083: Needs you holds only what a person has to do

## What changed

- **A finished cleanup asks for nothing.** When the engine stops what an agent left running, it writes that on the
  ticket's Activity, as before. It is no longer in Needs you, the badge or a push.
- **An unfinished one shows, with the command to run.** The item holds only what is still running, not what was
  stopped. It stays while any of those processes runs, and goes within 5 seconds of the last one ending. It used to stay
  for a day whatever anyone did, then go even if the process was still there. A container or VM the engine knows only by
  its stop command has no process to look for, so that one still shows for a day. With several listed, each leaves the
  list and the badge on its own, whenever it was listed and whatever else still runs.
- **An ended one doesn't come back.** A process's number can be another's later, so its start time is recorded with its
  command line. The start time can be read even of a process whose command line can't, such as a kernel thread. A process
  that can't be shown to be the one left never counts as it. When a busy host doesn't answer in time, nothing changes:
  what was listed stays, and what wasn't is neither listed nor pushed until a look finds it running.
- **Nobody is asked while the engine is still at it.** An agent's leftovers get up to 10 seconds to be stopped. That wait
  was listed at once, so an ordinary cleanup could raise the badge and wake a phone, then vanish. It is now listed
  after 12 seconds. The ticket itself says what it is waiting for from the start.
- **What is meant to keep running is only recorded.** The runner, its tmux servers and a compile cache were listed as left
  over, with a `kill` command for them. That also holds for a build released while its hold is still stopping things, as
  after a runner restart: the hold now says which of the processes it keeps. A hold started before this change can't say,
  so a build released in the moment of the first upgrade may still name them.

The ticket's note now records what was left as data (`cleanup_left`). No database migration is needed. Notes from
before this are read by their fixed wording: "These processes were still running…" and "The engine couldn't stop…" still
show for the rest of their day.

## Counts agree

The web, the app and `farcooler needs-you` read `needs_you.list`. The number on a push and on the watch's glance comes
from the same gather in the runner. The change is in that gather, so there is nothing to change in a client.
`cleanup_count_tests.rs` reads the list and the push for one finished and one unfinished cleanup: 1 item, a count
of 1 and one wake, then 0 once the process ends.

## On a copy of the live database

Canary's database, copied on Dec 23, 2026 at 09:33 PST, with the list computed from it the old way and the new way:

| | Before | After |
|---|---|---|
| Finished cleanups | 17 | 0 |
| Decisions | 4 | 4 |
| Reviews | 15 | 17 |
| **Needs you** | **36** | **21** |

- All 17 that left say "The engine stopped processes the agent left running". They are on ov-1760, 2022, 2025, 2027, 2032,
  2035, 2036, 2039, 2043, 2046, 2049, 2052, 2054, 2056, 2071, 2072 and 2075, and stay on each ticket's Activity.
- Nothing else left. The copy held no unfinished cleanup from the last day; the tests cover that case.
- **Two reviews were hidden, and are back.** A ticket has one item, and a cleanup outranked "Ready for review", so ov-2039
  and ov-2072 showed the notice in place of the review.

The database has no live panes in it here, so an agent waiting at a prompt isn't in either column.

To repeat it, put a copy of a runner's database, as `farcooler.db`, in an empty folder. The test opens it there and
starts no engine:

```sh
FARCOOLER_DB_COPY=<folder> cargo nextest run -p farcooler-daemon --lib --run-ignored only --no-capture \
  -E 'test(on_a_copy_of_a_live)'
```

## Tests

- `cleanup_count_tests.rs`: the list, the count and the push, for a finished cleanup and one with a live process, up to that
  process ending; and for two with live processes, where the one listed later ends first. Also an old cleanup whose number
  went to a process that can't be read, and looks that aren't answered in time. The live-copy check above is here too.
- `coding_native_recovery_tests.rs` and `builder_vms/tests.rs`: real builds. One whose leftovers were stopped has its note
  and no Needs you item; one with a VM that won't stop shows the command; one released early asks only about what isn't
  kept, and its item goes while the kept process runs on.
- `native_hold_tests.rs`: a real hold says what it stopped, what it left and what it kept, and never tells anyone to stop
  the runner. One still stopping a stray says which of the rest it keeps. A process is told from a later one with its number,
  and a hold's record read after that names no command to stop the later one.
- `engine_stuck_tests.rs`: a wait joins the list only after its 12 seconds, and clients are told.
- `process_cleanups.rs`: how a note from before this is read.

Run on this branch: all of `farcooler-store`, and the daemon's hold, engine, recovery, Needs you, push, plan and report
tests. Two pane-typing tests and the real-terminal build failed once, each after minutes of waiting on a busy host. All
three passed when run again, in 7 seconds.

After the change for reused numbers, all of `farcooler-store` (608 tests) and the daemon's hold, engine, recovery, Needs you
and push tests (247) passed on Linux. macOS was not run: there the start comes from the same process record the runner
already reads. The unreadable process in the test is an ended child that nothing has reaped, not a real kernel thread.
