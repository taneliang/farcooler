# ov-1808: why the workday walk's exited-shell step flaked, and the second flake behind it

## The exit step: the walk's wait

`restarted a shell whose process exited, in place` typed `printf 'leaving-%d\n' 6; exit` and polled the runner's
screen for `leaving-6`. The output does leave the screen, for good:

1. The shell exits, and tmux writes "Pane is dead" on the pane's bottom row (row 48).
2. The page hears of the exit, lets the pane go and gives it back its size from before the page fitted it
   (`giveBack` in `services/web/src/client/terminal.ts`, ov-853): 40 rows.
3. tmux keeps the bottom rows, so the output at the top goes into history.

The old step passed only if one of its polls, 200 ms apart, landed between the output and step 3.

CI run 48995957371 ran the old step 20 times with the screen reads, the page's state and tmux's resizes logged.
One round failed (round 7, build-box), in ms after the step began:

| ms | |
| --- | --- |
| 79 | screen read: no output yet |
| 177 | the page says Exited and the terminal's host is hidden |
| 186 | `resize-window -x 120 -y 40` |
| 289 | screen read: "Pane is dead", no `leaving-6`; the same on every later read |

Afterwards `terminal read`, which includes history, still had `leaving-6`. In two passing rounds the same resize came
after the read that found it, at 518 and 1150 ms. Shrinking a dead pane from 48 rows to 42 in tmux 3.6 by hand does
the same.

The other two suspects:

- **The pane-death report** was right in the rounds logged: status 0, state `exited`.
- **ov-1770's hold change** has no part in it: the walk's shells run in tmux with no hold. Main's failures with this
  message start at `c763d37f2`, right after ov-1770, but that timing is all that links them.

The step now waits for `worktree list` to say `exited`, then finds the output in `terminal read`.

## The second flake: Start Terminal could leave you where you were

One of the first 20 rounds with the new step failed elsewhere: `opened a shell in a chosen worktree and typed in it:
timed out: the new terminal was selected`. Main had failed the same way on `b462d033a` and `bf31a96d8`.

A bug in the page fits it. Start Terminal reads the runner's work again, and that read opens the new terminal. If the
page's 5-second poll began the same read meanwhile, the start's answer was dropped and the terminal never opened.
`work-check.mjs` now holds the reads to force that order: it failed before the fix in `work-screen.ts` and passes
after. The failing CI rounds weren't traced, so for them this is the likely cause, not a proven one.

## Going elsewhere

The first version of that fix kept the start's move until some read answered. In the app, going to the Board, Needs you
or the Plan in the same workspace told the work screen nothing, so a late read pulled you off that page. After a failed
read it could do that at any later time. Review found this by running the app.

- The app now tells the work screen of every route change and every move of the frame. A command started before the
  move opens nothing, whether its read or the command itself is the slow part.
- The newest read settles the move, answered or failed. A failed read is not retried into a move.

`late-read-walk.mjs`, run by `local-workday.mjs`, checks this in the real app. It holds reads through one edit to the
served app bundle. Against the old `app.ts` and `work-screen.ts` its stays-put case fails, and so does the Board case
when that one is skipped. With only the failed read's drop removed, the stays-put case fails. Nothing checks the case
where the command itself is still out when you leave.

## CI rounds

Each round is the two-runner walk. The "new step" rounds also run the local-core walk when the first one passes.

| Run | Walk | Passed |
| --- | --- | --- |
| 48995957371 | old step, with logging | 19/20 |
| 48995957371 | a first draft of the new step, which also wanted exit code 0 | 0/20 |
| 48998144111 | new step | 19/20 (the second flake) |
| 49000238210 | new step and the first page fix | 40/40 |
| 49013503056 | the drop on going elsewhere, both walks, at `bfa0080fd` | 20/20 |

The first draft failed every round because `worktree list --json` gives `exitCode: null` for a shell that exited with
0. Nothing in the daemon seems to store a terminal's exit code. That isn't fixed here.

The rounds ran from a throwaway branch, `ov-1808-soak`, since deleted. Every round of 49013503056 ran the two-runner
walk and then the local-core walk, with the new check.

## Checks on the branch

Run on Carson, on Dec 12, on the code of `bfa0080fd`. All passed:

- Both TypeScript checks, `npm test` (582 and 53 tests) and the Canary build with its size gate.
- `work-check`, `board-check`, `shell-check` and `split-check`.
- The two-runner workday walk and the local-core workday walk.
- `copy-lint.py`, `file-size-budget.py`, `doc-comment-check.py` and `web-gate-inputs.py`.

`review-check` was last run at `c247d0266`; the change since touches nothing it loads.

The 20/20 is CI's: run 49013503056 passed all 20 rounds on GitHub's `ubuntu-latest` runners. Its commit differs from
`bfa0080fd` only by the throwaway workflow.
