# ov-1598: the grown-pane respawn test on Mac CI

## The run

[Main CI run 46936437862](https://github.com/taneliang/farcooler/actions/runs/46936437862), attempt 2, commit 9b8c1c044
(ov-1586, site only). Job 143698171219, "Rust native tests (macOS 2/2)", tmux 3.8.
Test `a_grown_pane_is_announced_before_its_repaint_after_a_respawn_past_a_program_that_ignores_the_hangup`
failed after 0.593 s, 1915 of 1916 passing:

    the fanout hung up; so far: "\u{1b}P>farcooler-size;80;24\u{1b}\\"

Attempt 3 of the same run passed.

## Cause

A race in the test, not in the fanout, and before any respawn.

The test started the pane's shell script, piped the pane, read the first size
marker, and sent the shell SIGUSR1. Nothing waited for the shell to have run
`trap forge USR1`. Until it has, SIGUSR1 kills it. From tmux 3.8 a pane's pipe
ends when its program dies, so the fanout hung up having said only `80;24`:
no `forged-done`.

The CI log doesn't record the signal that ended the shell. The evidence is the
output, which stops before `forged-done`, and the reproduction: with `sleep 1`
ahead of the traps, all three respawn tests failed locally (tmux 3.8) with that
message byte for byte.

The same race was in the two `quiet` respawns, which got SIGUSR2 right after
`respawn-pane`.

## Fix

The script makes `<script>.armed.<pid>` after its last trap, and the test waits
for that file before any signal. A file, because a `quiet` program must write
nothing to the pane. The script also sleeps 0.2 s ahead of its traps, so a
missing wait fails every time.

## Checks (local Mac, 10 cores, tmux 3.8)

| Check | Result |
| --- | --- |
| Three respawn tests, `--stress-count 30`, 10 busy loops, load average 23 to 28 | 30/30 iterations, 90/90 tests |
| Wait before SIGUSR2 removed | both `quiet` tests fail, "the fanout hung up" |
| Fanout holds the size until the whole repaint is out | 3/3 fail, "the size came after the repaint" |
| Fanout sends the size after the repaint's first chunk | 3/3 fail, "the repaint wrapped" |
| `fanout::` unit tests | 22/22 |

The fanout mutations were reverted; only the test file changed.
