# ov-1477 · A fold conflict sends back only its ticket

## What group 7079 did (Nov 26, SGT)

The fold sent back 5 of the 11 returned tickets, not all of them. The other 6
left through two later landing gate failures, with gate briefs.

| Time | Step | Receipt | Result |
| --- | --- | --- | --- |
| 10:58:51 | Fold of 12 on `ebc4b7867` | `wf1:5a5d7908…` | ov-1429, 1469, 1470, 1454, 1464 returned, each with the same 11 files |
| 10:59:29 | Fold of 7 | `wf1:a2fc1b14…` | passed |
| 10:59:51 | Landing gate | `wf1:10157f66…` | ov-1441, 1442, 1462, 1473 returned |
| 11:01:10 | Fold of 3 | `wf1:2c508a88…` | passed |
| 11:10:10 | Landing gate | `wf1:ee3d6b…` | ov-1458, 1466 returned |
| 11:15:12 | Fold of ov-1455 | `wf1:2f8b9939…` | passed, landed |

Of the 5 the fold returned, one conflicted with `ebc4b7867`:

| Ticket | Conflicted with | Evidence |
| --- | --- | --- |
| ov-1429 | `ebc4b7867` itself | It was first in the fold, so nothing else was under it: `first_conflict` is `e1f212216` in 4 files under `workflow_runtime`. Its builder's rebase stopped on the same commit, and later on `ed667dd05` and `0c763b65b` (build `wf1:80242c72…`). |
| ov-1454 | an earlier ticket only | Builder (`wf1:d4380961…`): "The three ticket commits rebased cleanly onto ebc4b7867." |
| ov-1464 | an earlier ticket only | Builder (`wf1:867a74cb…`): "All five ticket commits rebased cleanly onto ebc4b7867." |
| ov-1469 | an earlier ticket only | Builder (`wf1:3e686c46…`): replayed "on the requested base without conflicts". |
| ov-1470 | an earlier ticket only | Builder (`wf1:9cea2a1b…`): "replayed cleanly onto ebc4b7867 … none of the listed files needed a manual merge." |

The last four rows rest on the builders' rebases. The fold itself recorded only
the union of files, and the members' original commits are no longer in the
repository, so the picks can't be replayed. For the same reason the receipts
don't say which earlier ticket each one hit, or whether ov-1466 still had
anything that `2ed5cee1b` had not already put on main. ov-1466 was returned by
the gate, not by the fold.

## What changed

The fold makes one pass in order. A member that doesn't apply is rolled back
whole and the rest fold on. It records, for each returned member, its own
conflicting files and what it hit: main, or the earlier tickets that changed
those files. A member with nothing left to land passes its join at the fold, so
no later gate can blame it. The group then starts again without both kinds, so
what lands is a fold that applied cleanly and was gated as it lands.

A ticket that conflicts only with an earlier one is told so, with that ticket's
commit. In group 7079 four builders were told to resolve conflicts that did not
exist on their base.

Each conflict stops at the member's first commit that doesn't apply, so the
brief lists that commit's files. Later commits may conflict in others.

The restart spends none of the fold's back edges. The template publishes the
fold with none, so spending one failed the group and sent the healthy tickets
back too. Each restart has fewer members than the one before, which bounds it.

## The send-back limit

A fold return spends no send-back, back edge, iteration or review round. It
counts only toward the 10 fold returns in a row that fail a ticket. That was
already true, and the new test now holds it.

A review that rejects the rebuilt commit still counts, including for a rebase
that only touched conflicting hunks. The reviewer rejects a commit, and the
engine can't tell whether the finding sits in the resolution, in the original
work, or in how the two meet. Exempting those rounds would let a bad resolution
loop past the review limit.
