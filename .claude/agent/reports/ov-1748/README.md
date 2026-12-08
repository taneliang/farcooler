# ov-1748: main red on e1a46b862 (dead-hold resolve test)

## Finding: ov-1745 does not cause it; the test flaked on main before it

`resolve_closes_a_build_whose_hold_was_killed_and_left_nothing` already timed
out at 10.3 s on `kill(hold)` ("the process died") on main before ov-1745. It
has done so since ov-1734 added it in 0b42420f2. Main stayed green only because
`ci-runner-retry` reran the failed shard. On e1a46b862, attempts 1, 2 and 3 all
failed, and 3 is `MAX_ATTEMPTS`, so the run stayed red.

Every Linux shard 1 job on main since 04:00 on 8 Dec (`gh api .../jobs/<id>/logs`):

| CI run | commit | attempt result | cloud |
|---|---|---|---|
| 47990498144 | 0b42420f2 (ov-1734, adds the test) | FAIL 10.283 s, then PASS 0.312 s | AWS, AWS |
| 48005604930 | 46a520d25 | PASS 0.296 s | AWS |
| 48006154293 | b1eaea17a | FAIL 10.288 s, then PASS 0.327 s | AWS, AWS |
| 48010791107 | a59b27324 | FAIL 10.301 s, then PASS 0.465 s | AWS, Azure |
| 48010924821 | 759a6744a | PASS 0.314 s | AWS |
| 48018739527 | 770b446d0 | PASS 0.505 s | Azure |
| 48052322318 | 57d449311 | PASS 0.553 s | Azure |
| 48055366590 | e1a46b862 (ov-1745) | FAIL 10.291 s, 10.300 s, 10.306 s | AWS, AWS, AWS |

All 6 failures were on AWS runners, and every Azure attempt passed. The "passed
in 0.55 s on 57d449311" result in the ticket came from an Azure runner.

## Why the CI build is not the cause

- ov-1745 changes only CI scripts, `ci-runner-retry.yml` and `ci_watch.rs`.
  Nothing in the hold or the native engine changed.
- I fetched run 48055366590's own `rust-tests` bundle (ov-1725's proven build)
  with `scripts/ci-test-bundle.py fetch` and ran it here with
  `--binaries-metadata`:
  - alone, it passed in 0.76 s;
  - in the whole of `--partition hash:1/4` (1929 tests, all at once), it passed
    in 1.3 s;
  - with `--stress-count 40`, all 40 passed.
- The setup steps of the failing and passing shard 1 jobs on e1a46b862 and
  57d449311 are the same, apart from the cloud: the same image (20261111.635),
  the same test set (1929) and the same tools.

## What waits

`kill` sends SIGKILL to the hold, then waits until `kill(pid, 0)` fails. A dead
but unreaped process (a zombie) still answers `kill(pid, 0)`. The hold's parent
is the pane's tmux server, so a 10 s wait means either the hold did not die or
tmux did not reap it. I could not reproduce this here, and the CI log does not
say which it is.

## What this commit does

It keeps the test's wait and its 10 s limit as they were (ov-1747 owns making
the test robust). When the wait runs out, the failure message now gives the
process's `/proc` state and its parent's name and state. The next CI failure
will then show whether the hold is a zombie (`Z`) and who should reap it, or
whether it is still alive.

## Reverting ov-1745

The ticket's fallback (revert ov-1745 if the cause isn't clear in about 45 min)
was not taken. The evidence shows ov-1745 is not the cause, so a revert would
only rerun the same flake. Main goes green on a CI run where shard 1 passes
within its retries. From the 7 runs above, about half of first attempts pass.
