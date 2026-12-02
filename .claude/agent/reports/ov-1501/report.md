# ov-1501: builds stay under the process limit

From the ov-1494 diagnosis. At 16:36Z on Nov 26 the runner could not start tmux 23 times (`failed to spawn tmux`, EAGAIN), and later git. The runner's user had reached macOS's per-user process limit, `kern.maxprocperuid` (4000). At that point the runner can't start tmux or git, so terminals and landings fail for a reason nobody sees.

## What changed

### The engine waits for room before it starts a step

- `farcooler_core::process_limit::headroom()` counts this user's processes. On macOS it uses `proc_listpids(PROC_RUID_ONLY, uid)`, which counts by real user ID, as the limit does. On Linux it counts the `/proc` entries the user owns.
- The limit is the lower of `kern.maxprocperuid` and the runner's own `RLIMIT_NPROC`.
- Before a build, a test (`Check`) or a group's landing check (`Run` with members) launches, the engine reads the headroom. If fewer than `PROCESS_MARGIN` (1000) processes are left, the step is held, with `Outcome::ResourceHold`. This happens after preparation and before anything is spawned, the same point where the disk hold (ov-1516) applies.
- A hold spends no attempt. The runner offers the step again about once a minute. The reducer now accepts a hold on a `Check` step too.
- The ticket says why it is waiting: *"Waiting for room under the process limit to start this step. This user runs 3001 of the 4000 processes macOS allows it, and steps start with 1000 to spare so tmux and git can still start. It starts by itself once processes end."*
  - This is `Item::start_wait`, renamed from `build_disk_wait`. It now covers both holds and feeds the same places: the plan's run reason, the execution view (`WaitingSlot`), and the store projection that clears a stale hold.
- If the count can't be read, the step is never held. A guess never blocks a build.

Tests:

- `builder_resources::tests::a_build_waits_on_its_ticket_while_the_user_is_near_its_process_limit` uses a fake count of 3001 of 4000.
  - The build is held, never launches and spends no attempt.
  - The ticket's view says "Waiting for room under the process limit".
  - With exactly 1000 left, the build starts and the run finishes.
- `crates/workflow/tests/process_hold.rs` checks the reducer.
  - A build and a test each hold, twice, with no spent attempt.
  - A review refuses the hold.

### A spawn refused with EAGAIN says "process limit reached"

- `process_limit::note_spawn_failure` records a spawn whose error is EAGAIN. It is called where tmux is spawned (`TmuxServer` run and attach), where git is spawned (`git::spawn_bounded`), and where a build or check command is spawned (`effect_runner::supervise`).
- For 10 minutes after the last refused spawn:
  - **Runner health:** `host.health` reports `Degraded`, with the reason *"Process limit reached. The runner's user is at its process limit of 4000, so the runner could not start tmux (23 times in the last minute). …"*.
  - **Needs You:** one runner-wide Blocked item, with the detail "Process limit" and the same sentence.
- Any other spawn error is reported as before.

Tests:

- `wire::tests::a_spawn_refused_with_eagain_reads_as_the_process_limit_in_health`
- `needs_you::engine::tests::a_spawn_refused_by_the_process_limit_is_a_block_that_says_so`
- `process_limit::tests::*` in core

In each test an ENOENT changes nothing, and an EAGAIN reads as the process limit.

To check that each test can fail, I broke three things one at a time. Each broken version turned its test red:

- the margin comparison
- the reducer's `Check` arm
- the health reason

## Peak process count under build load on this machine

I sampled this user's process count every 2 s for 40 minutes, from 15:14 to 15:54Z on Dec 2 (1115 samples, `ps -U <uid>`):

| | Processes |
|---|---|
| Peak | **571** |
| Mean | 534 |
| Limit (`kern.maxprocperuid`) | 4000 |

- During that window the 1-minute load ran from 12 to 74.
- At most 8 `cargo build/test/clippy` command lines ran at once. That is about four cargo runs, each with its shell wrapper.
- The `proc_listpids` count agreed with `ps` (529 against 527, read a moment apart).

So a normal four-build load uses about 14% of the limit. The Nov 26 incident went about 3400 processes past the normal peak. Normal builds don't do that: it points to a fan-out or a leak, for example orphaned test fixtures or a suite spawning per-test tmux servers and shells.

The 1000 margin means the engine holds new steps once 3000 processes are running. That is more than 5× the normal peak, so normal work is never held. It also leaves about 1000 spawns for tmux, git and the steps already running when something does run away.

Limits of this measurement:

- I could not tie each cargo process to an engine ticket. The count of "four builds" comes from the cargo command lines, not from the board.
- The window did not include a landing check's test phase. That phase is the most likely source of a burst, so the count during one is still unmeasured.

## Not done

- **Steps that are not held.** Provision, review, CI waits and other configured `Run` steps still start without this check. The reducer has no hold for them, and they spawn little.
- **What happens when the limit is already reached.** A step that is already running and then forks into the limit still fails as before. The spawn is reported as "process limit reached" in health and Needs You, but the step's own failure text doesn't change.
