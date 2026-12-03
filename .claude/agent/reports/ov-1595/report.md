# ov-1595: native hold test flake

Failing run: main CI 46939339144 (741fb05b4, Swift-only change), Linux `Rust tests (2/4)`,
`native_hold::tests::a_hold_stops_continues_and_ends_its_agents_group`, native_hold_tests.rs:77,
`Said("unsettled")` instead of `Said("stopped")`.

## Cause

`stop()` in native_hold.rs signals the group and polls `group_stopped` for at most 100 looks, 10 ms apart. On an
oversubscribed runner the kernel may not schedule a signalled member for over a second, so the hold answers
`unsettled`. That is the hold's documented behavior for a stop that has not settled. The test treated a single
reply as final and so raced the scheduler. It also used fixed sleeps as preconditions and postconditions.

Reproduced locally under CPU load (2x cores of `yes`). Further timing races in the same test were found and fixed:

- `sleep(100ms)` before the stop, so the job had not ticked yet.
- `sleep(200ms)` then `ticks > at`, for the continue.
- `job_exited` checked right after `end`, before init had reaped the job.

## Fix (test only)

- `stop_settled`: retries `stop` while the answer is `unsettled`, up to 30 s.
- `wait_for_ticks` and `wait_for_exit`: bounded polls replace the fixed sleeps.
- The 200 ms window that proves a stopped group does not tick stays: a negative has no event to wait for.

## Evidence

- Before the fix, under load: 48/50, then 80/100.
- After the fix, under load: 100/100.
- Mutation: removing the SIGSTOP in `stop()` makes the test fail (`unsettled` != `stopped`) after the 30 s deadline.

Not changed: the 1 s budget in production `stop()`. A time-based budget is worth a follow-up.
