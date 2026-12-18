# ov-1978: tickets with 3+ review rounds, before and after

A review round is a "changes requested" the runner recorded on a ticket: a
`finding` note by `runner` that carries the review's receipt. Landings shows
each ticket's count, and `farcooler report` lists every ticket with three or
more in its period ("Reviews requested changes 3+ times").

## Before (read Dec 18, 2026, from the canary board, read-only)

| 14 days | Tickets with 3+ rounds | Most rounds |
|---|---|---|
| Nov 20 to Dec 4 | 27 | ov-1417 12, ov-1412 10, ov-1428 10, ov-1434 10, ov-1558 9 |
| Dec 4 to Dec 18 | 27 | ov-1760 16, ov-1947 12, ov-1742 8, ov-1744 7, ov-1784 7, ov-1932 7 |

Before this change a person's or orchestrator's rejection was only written as a
finding when it hit the gate's limit, so these counts are low for tickets
reviewed by a person. From ov-1978 on every reasoned rejection is a finding.

## After

Once this has run 14 days (from Jan 1, 2027):

```sh
farcooler report --since 14d                 # after
farcooler report --since 28d --until 14d     # the 14 days before it
```

What should move: no ticket past 3 rounds in one run. A run stops at its third
"changes requested" and waits for a re-scope (`workflow rescope`, `--split`) or
a stronger model (`workflow model`); a ticket only goes past 3 when a rescope
or a new model gave it another three, so each one past 3 is one a manager chose
to give another go. Runs already in progress when this lands count their rounds
from zero.

## Landing gate, second pass

The gate's `walk-device runner` failed at the expired-key step ("the touch
didn't replace the expired key"). This change doesn't touch sign-in or the
walk; the step is a login sshd refuses from 127.0.0.1, which is what OpenSSH
9.8+'s PerSourcePenalties counts against the address. ov-1984 (9f84c2649) turned
that off in the walks' sshd on main. Rebased onto c9b38db0f to pick it up. The
walk passed twice on the old base locally and once after the rebase.
