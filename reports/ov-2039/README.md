# ov-2039: the Board's Needs you group matches the count

ov-1923's F9: a question answered left the Needs you count, but its ticket stayed in the Board's Needs you group.

**Why.** An answer is a note on the ticket. Its status stays `needs_decision` until whoever asked moves it. The runner's
Needs you list knows the question is answered; the Board went by the status alone.

**Now.** The core says where such a ticket is drawn once nothing is asked about it (`Ticket.calm`: In progress), as it
does for an agent's row (ov-1755). The shared Board screen uses that as soon as Needs you, the list the count is made
from, no longer has the ticket's question. If the question is asked again, the ticket goes back.

## Acceptance, walked

The built canary client and the workday runner, on `reports/ov-1923/src/flows-part.mjs --only needs`. Each device
answers one question while the other two have their Board open. The walk exits 1 unless the group equals the badge on
all three devices after each answer. "Before" is the same build with the old selectors.

| Answered on | Badge, all three | Board's group, before | Board's group, now |
|---|---|---|---|
| (start) | 10 | 10 | 10 |
| phone | 9 | 10 | 9 |
| tablet | 8 | 10 ([shot](shots/before.png)) | 8 ([shot](shots/after.png)) |
| laptop | 7 | 10 | 7 |

## Still different

The count also holds things that are no ticket in that group: a pull request to review, a Claude sign-in, a question
on another runner or workspace, and an agent's own prompt on a ticket that is In progress. The Board's group doesn't
list those, so with one waiting the two numbers differ by it.
