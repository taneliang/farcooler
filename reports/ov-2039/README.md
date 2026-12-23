# ov-2039: the Board's Needs you group matches the count

ov-1923's F9: a question answered left the Needs you count, but its ticket stayed in the Board's Needs you group.

**Why.** An answer is a note on the ticket. Its status stays `needs_decision` until whoever asked moves it. The runner's
Needs you list knows the question is answered; the Board went by the status alone.

**Now.** The runner says on each Board row whether a person has answered its question (`TaskSummary.answered`), by the
rule Needs you goes by. The core then says where that ticket is drawn (`Ticket.calm`: In progress), and the shared Board
screen draws it there unless Needs you still lists something about it. If the question is asked again, the ticket goes
back.

**A run that stops twice in a row.** An accepted review can lead straight to an approval, and an uncertain step can be
settled as failed. The ticket's status never changes, so the runner used to tell nobody, and open Boards kept it under In
progress with a new question waiting. The runner now tells open Boards and Needs you whenever a run asks a new question.

**Not listed isn't answered.** A run stopped at a provider's usage limit has no Needs you item of its own: the
provider's one item speaks for every ticket it stopped. Nobody has answered it, so its ticket stays in Needs you, and
the group then counts more than the badge does.

A runner older than this says nothing about answers, so its answered tickets stay in Needs you until they move, as
before.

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
