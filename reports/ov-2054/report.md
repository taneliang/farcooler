# ov-2054: a ticket's reviewers all report before it goes back

## What changed

When an agent review asks for changes, the ticket no longer goes straight back to its build. The engine keeps the
finding and runs the other reviews the ticket's files call for on the same commit, one after another as before. Then
the ticket goes back once.

- **One list.** The rebuild is told every finding, under the name of the review that wrote it. One reviewer's finding
  is passed on as written. The list shares 4,096 bytes, so long findings may be cut; each is on the ticket in full.
- **One round.** However many reviews reject a commit, it spends one round towards the limit of three, and one of the
  first rejecting review's send-backs. Landings and `farcooler report` count it as one too.
- **The third round** still stops the ticket for a re-scope, now after the other reviews have reported, so the open
  items come from all of them. Each one names its reviewer.
- **A change that doesn't work at all** goes back at once: the reviewer adds `--broken true` to its rejection.
- **A review that ends without a verdict** after its retries no longer stops the ticket if another review has already
  rejected the commit. The ticket goes back with what was found, and the build is told which step didn't answer.
- **Files a rejecting reviewer leaves uncommitted** don't stop the reviews after it. The engine clears them from its own
  worktree. In a named worktree they may be a person's, so they stay, and the later reviewers are told to judge the
  commit alone.
- **A workflow published during the round** no longer loses the findings. The run carries on and goes back once, even if
  a review changed while it was in flight. If the run has to start over, because the step it was at was removed for
  example, its build is told every finding so far and the round counts.
- **A review stopped at a usage limit** (ov-2052) keeps the round open. It starts again when the limit lifts, on the same
  commit, with the earlier findings kept.
- **The card** says who has asked for changes while the others are still to report.

A rejected commit can't get past its reviews. While a finding is kept, the run can only enter another agent review
that rejects to the same step, or a route that can still lead to one. A check, a person's review or the landing ends
the round.

It needs no new workflow: it applies to the published one as soon as the runner is updated.

## Choices to check

- **It didn't need a design note.** Reviews still run in line, so the change is one rule in the reducer
  (`crates/workflow/src/review_round.rs`), not parallel steps.
- **Any agent review can use `--broken true`, not only the code review.** A definition doesn't say which review is the
  code review. All reviewers are told to keep it for a change that doesn't build, or fails at what the ticket asks for.
- **Old events replay as they happened.** Rejections recorded before this have no `broken` value and go back at once.
- **The build's prompt now carries the whole list.** It used to cut a reason at 1,500 bytes, which would have dropped
  the later reviewers. That limit dates from when the prompt travelled on the command line; it is a file now.

## Rounds and cost: the 10 tickets before

The last 10 tickets that closed after an agent review, read from the canary board on Dec 22, 2026 at 18:23 PST:

| Ticket | Rounds | Rejections | Verdicts | More | Review cost | Build cost |
|---|---|---|---|---|---|---|
| ov-2042 | 0 | 0 | 2 | 0 | $2.12 | $0.82 |
| ov-2027 | 0 | 0 | 3 | 0 | $7.12 | $20.06 |
| ov-2043 | 0 | 0 | 2 | 0 | $2.31 | $7.78 |
| ov-1760 | 31 | 31 | 110 | 78 | $179.48 | $58.91 |
| ov-2046 | 4 | 4 | 6 | 4 | $8.47 | $10.40 |
| ov-2035 | 1 | 1 | 10 | 0 | $23.92 | $11.17 |
| ov-2047 | 0 | 0 | 2 | 0 | $1.57 | $2.01 |
| ov-2049 | 0 | 0 | 4 | 0 | $3.14 | $2.49 |
| ov-2067 | 1 | 1 | 7 | 1 | $8.33 | $6.72 |
| ov-2052 | 1 | 1 | 5 | 1 | $10.60 | $14.11 |
| **Median** | 0.5 | 0.5 | 4.5 | 0.0 | $7.73 | $9.09 |
| **Mean** | 3.8 | 3.8 | 15.1 | 8.4 | $24.71 | $13.45 |

- **Verdicts** are reviews that passed or rejected a commit.
- **More** is the most reviews the new rule could have added: for each rejection, the later reviews the ticket's files
  called for in the end. It doesn't count the rounds the rule would have saved.
- **Cost** is list price, from the Claude transcripts still on disk.

**What it may cost.** Five of the 10 had no rejection, so nothing would change for them. Leaving out ov-1760, the rule
would have added at most 6 reviews to 41. ov-1760 is an outlier: 31 rounds since Dec 8, over several scopes, and at
most 78 more reviews on 110. The rule pays for itself when a later review's finding saves a round, since a round is a
rebuild and another set of reviews. This table can't show how often that happens.

## The 10 after: not measured yet

There are none until this lands and the runner is updated. Once 10 tickets that started building after that have
closed, run this with the update's time in milliseconds, and compare the two tables:

```sh
python3 reports/ov-2054/rounds.py --since <ms>
```

Rounds and Verdicts per ticket should fall, and Rejections should be higher than Rounds. If Review cost per ticket rises
and Rounds doesn't fall, the extra reviews aren't worth it.

The table above is `rounds.py --until 1797992600000`. It can shift slightly later, as transcripts are cleaned up.

## Tests

- `crates/workflow/tests/review_round.rs`: every set of reviewers rejecting, from none to all four, for four sets of
  reviews the files call for. Also `--broken true`, the third round, a review with no verdict, a usage limit, retry and
  send-back during a round, where a round ends, and long findings.
- `arch_security_review_tests.rs`: the real runtime with scripted agents. gate-0 and security reject one commit, all
  four reviews run on it, and the one rebuild is told both findings. Then a broken rebuild goes back at once. Another
  test has gate-0 leave a new file and an edit behind: all four reviews still run, in a private and a named worktree,
  with routes between the reviews and without.
- `publication_classes_tests.rs`: a workflow published while each review is in flight, which then rejects or passes, with
  a review's work changed or a review removed. The findings and the round survive each time, and a run
  that can carry on goes back once.
- `crates/store/src/workflow/tests.rs`: two reviews of one commit leave two findings and count as one round.

**Results on Dec 22**, run from this ticket's build step:

- `farcooler-workflow` and `farcooler-store`: all 877 passed. Clippy is clean for the four crates changed.
- `farcooler-daemon` and `farcooler-cli`: 5,086 of 5,099 passed. Of the 13 that failed, nine passed when rerun with the
  agent session's variables unset. Eight of those had run while the engine paused builders for a landing.
- The other four also fail on the base commit in the same session, so this change didn't cause them:
  `a_caller_detached_under_a_claude_neither_removes_nor_assigns`, `outside_the_runner_an_agent_is_still_an_agent`,
  `a_build_step_runs_nextest_with_its_build_jobs` and `a_moved_runner_starts_reads_its_board_and_lands_a_ticket`. They
  haven't been seen to pass here; CI or the landing gate, which run outside an agent's session, should show them.

**Rerun on Dec 23** at df328e702, which handles files a rejecting reviewer leaves behind:

- `farcooler-workflow` (271) and `farcooler-store` (607): all passed. Clippy is clean for both and for `farcooler-daemon`.
- `farcooler-daemon`'s `workflow_runtime` tests: 805 of 813 passed. Seven of the eight that failed had run without the
  `farcooler` CLI built, and passed once it was. The other is `a_build_step_runs_nextest_with_its_build_jobs`, listed
  above as failing on the base commit too.

**Rerun later on Dec 23**, with the change that keeps the findings when a workflow is published during a round:

- `farcooler-workflow` and `farcooler-store`: all 879 passed. Clippy is clean for both, `farcooler-daemon` and
  `farcooler-cli`.
- `farcooler-daemon`'s `workflow_runtime` tests: 813 of 814 passed. The one that failed is
  `a_build_step_runs_nextest_with_its_build_jobs` again. `farcooler-cli`'s tests weren't rerun, as nothing in it changed.

**Rebased on Dec 23** onto 8ffcfcf77, all four crates in full:

- `farcooler-workflow` and `farcooler-store`: all 887 passed. Clippy is clean for the four crates changed.
- `farcooler-daemon` and `farcooler-cli`: every test passed but three, counting reruns. The three are
  `a_caller_detached_under_a_claude_neither_removes_nor_assigns`, `outside_the_runner_an_agent_is_still_an_agent` and
  `a_build_step_runs_nextest_with_its_build_jobs`, listed above as failing on the earlier base too. They weren't run on
  this base without the change.
- Six more failed at first and passed when rerun. One had an agent session's git variable set, and one had been started
  at the lowest priority, which it can't be told apart at. The other four are timing or native-pane tests, run on a busy
  machine.
