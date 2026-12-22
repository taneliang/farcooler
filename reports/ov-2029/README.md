# ov-2029: a ported-soon screen gets the light design review, and a re-scope can't be retried past

From ov-1982's product review (reports/ov-1982/report.md, ticket 5).

## Summary

- **A list of DOM screens due to be ported**, [`docs/dom-port-list.txt`](../../docs/dom-port-list.txt), with one glob per
  line and a reason for each. It covers Glacier's screens, frame, parts and stylesheets, the DOM host and links that
  mount them, and the old frame that ov-1760 retires. These are ov-1945's plan, phase 2 (items 9 to 15), under R-160.
  Four kinds of UI path are left off, so they still get the full review:
  - `tokens.css`, `ui/` and `components.css`: the native theme and every screen read them.
  - the Changes view and the terminal itself: both stay DOM components (plan items 13 and 16).
  - the sign-in, enrollment and device pages: the plan doesn't port them.
  - Glacier's words in `crates/client`: native shares them.
- **The `ui` route reads the list.** [`add-light-review.py`](add-light-review.py) pins each glob into `ui`'s rules as
  `light`, before the first `design` rule. It then adds a `light` review step right after `ui`, with
  [`light-brief.txt`](light-brief.txt). The light review checks three things: the change works, it is accessible, and
  nothing regressed against the base at 390 and 1280 px in both themes. It doesn't send work back for spacing values,
  wording, alignment to ov-1751 or taste on something the base already drew that way. It runs on Sonnet 5.6
  first, then Opus 5.6, by full ID. The route answers its most careful file's label (skip, light, design), so if a ticket also changes one UI file
  off the list, it gets the full design review. To change the list, edit it and run the script again: it replaces
  what it pinned before.
- **After a gate's send-back limit, only a re-brief or a split restarts the run.** Before, a retry at the limit gave
  the gate a fresh allowance (`RestartReview`). That is how ov-1760 went round again after its design limit. Now
  reaching the limit stops the run in the same state as ov-1978's third round. Its line reads `Waiting for a re-scope:
  the review reached its send-back limit of N…`, with the open items and the two commands that restart it
  (`workflow rescope`, and the same with `--split`). Every plain restart is refused there with `RESCOPE_NOT_RETRY`, which
  names those two commands: Retry, `RestartReview`, `send-back`, `start` in its place, and a model move (`workflow
  model`). Cancelling the run first and starting over is still possible: that gives up the run, in the open.
  A run that an earlier engine stopped at its limit, with the old line, is held to the same rule. The card asks
  Re-scope, Split or Decline; it no longer offers "Stronger model". The model can still be moved once the rescoped
  build is running.

## Tests

| What | Where |
|---|---|
| The pinned `ui` rules are the list, in order, between the skip rules and the design rules. The light step pins the brief | `crates/daemon/src/workflow_runtime/coding/light_review_tests.rs`: `the_ui_route_pins_the_port_list_and_the_light_step_pins_its_brief` |
| Both routes, by path: 20 tickets (ported-soon only goes to light; a design-system, Changes, sign-in or core-words file goes to design; one off-list file is enough for design; non-UI goes to skip) | same file: `a_ported_soon_screen_takes_the_light_review_and_any_other_ui_file_the_full_one` |
| Both routes, run by the real runtime: gate-0 then `light` for a ported-soon screen, gate-0 then `design` for `tokens.css`, neither for a non-UI file, all reaching the join | same file: `the_runtime_sends_a_ported_soon_screen_to_light_and_another_ui_file_to_design` |
| At a gate's limit: the re-scope wait, Retry, RestartReview, a send-back, a start and a model move refused with the reason, and a re-brief or a split restarting the build with rounds from zero | `crates/workflow/tests/routes.rs`: `a_gates_send_back_limit_offers_only_a_rebrief_or_a_split_and_refuses_a_plain_retry` |
| At the third round, with send-backs left at the gate: the same plain restarts refused | same file: `the_third_changes_requested_stops_for_a_rescope_and_a_rescope_restarts_the_build` |
| At the limit through the daemon: a send-back and a start refused; once the run is cancelled, a start reuses its branch | `crates/daemon/src/workflow_runtime/landing/coding_remote_tests.rs`: `a_start_past_the_review_limit_is_refused_until_the_run_is_cancelled_then_reuses_its_branch_with_a_new_model` |
| A review with no route back to a build (schema 1 and 2): the third rejection waits for a re-scope, and the rescope is taken | `crates/workflow/tests/send_back.rs`: `a_review_with_no_route_back_is_rescoped_to_the_build_before_it` |
| A review with no build before it: it never waits for a re-scope, and a retry is taken | same file: `a_review_with_no_build_before_it_fails_plainly_and_can_be_retried` |
| The same through the daemon, and a split with no open items refused with the acceptance kept | `crates/daemon/src/workflow_runtime/coding/coding_tests.rs`: `a_review_with_no_route_back_is_rescoped_and_a_split_with_no_open_items_keeps_the_acceptance` |
| A rescope the engine refuses leaves the acceptance and the notes as they were | same file: `check_review_limit_rescope`, run by the four `review_limit_keeps_…` tests |
| A run an earlier engine stopped at its limit refuses a retry and takes a rescope | `crates/workflow/tests/routes.rs`: `a_run_stopped_at_its_limit_by_an_earlier_engine_refuses_a_retry_and_takes_a_rescope` |
| A model move out of review rounds is refused until the rescope, then allowed | `crates/workflow/tests/usage_limit.rs`: `a_run_out_of_review_rounds_takes_a_new_model_only_after_its_rescope` |

## For the manager: publishing it (R-156)

The runner must be on a build with this branch first. On an older one, the limit still lets a retry through. The route
rules themselves need no new engine: route labels exist since ov-1921.

```sh
farcooler-canary workflow bundle overnight > today.json
python3 reports/ov-2029/add-light-review.py today.json > draft.json
diff <(python3 -m json.tool today.json) <(python3 -m json.tool draft.json)   # ui's rules and routes, the light step, models.light
farcooler-canary workspace workflow-draft overnight --file draft.json
```

I couldn't export today's bundle. Engine agents are refused (`scope denied: known caller required`), as ov-1921
found. So [`workflow-main.json`](workflow-main.json) and [`workflow-main.diff`](workflow-main.diff) are made against
the newest bundle in the repository, `reports/ov-1971/workflow-main.json`, and the tests run that bundle's steps.
Record the publication on the board, with ov-2029 as the ticket.

## ov-1760: rounds before and after

I can't read the board from here (the same scope refusal), so the "before" comes from the two reports, and the
"after" is the manager's to record.

- **Before.** ov-1978's count was 16 review rounds from Dec 4 to Dec 18, the most on the board. ov-1982 adds the rest:
  1. ov-1760 reached the design send-back limit at Dec 19 05:11.
  2. It was retried by hand 11 minutes later.
  3. It drew two more design findings by 14:44, on wording and spacing.

  Read from its branch on Dec 22: the design fix rounds are `bc0d70816` (a gone terminal has a page) and `69e88dd00`
  (that sentence starts `var(--sp-3)` under the head). Two more commits follow: `72db08ce9` on Dec 19 (conflict
  markers left by a rebase) and, on Dec 22, `281986b0a` at 04:10 (a palette
  story's words) and `fdef3b3d4` at 04:35 (what a refused passkey's toast says). So it was still being worked on this
  morning, and had not landed.
- **Which route it takes under this rule.** The full `design` review, not the light one. Its diff changes
  `TerminalPage.tsx`, `glacier.css` and `shell/`, which are on the list. It also changes paths that are off it:
  `app.css`, `index.html`, `tokens.css` (31 lines removed), `ui/overlay.tsx`, `components.css` and the core's
  `glacier_shell.rs`, `glacier_thread.rs` and `glacier_ticket.rs`. So for ov-1760, the second rule is the one that
  ends the loop. Once the runner has this build, retrying it at its limit is refused.
- **What I recommend.** `farcooler-canary workflow rescope overnight ov-1760 --split`. That narrows its acceptance to
  the last review's open items, the two findings, so it lands on its current fix round. A re-brief instead would keep
  all of its old acceptance in play. If the review still asks for polish beyond those items after the split, the
  remaining work (the retirement, which is deletion) can be moved to a ticket of its own that touches only listed
  paths. Then report its rounds after on the board, against the 16 and 2 above.

## Choices

- **The list is pinned when the workflow is published, not read live from each candidate.** If it were read live, a
  ticket could add its own paths to the list and so choose its own review. Pinning keeps the list a published change,
  which the manager makes under R-156. A test fails if the checked-in list and the pinned rules drift apart.
- **The line for a stop at the limit says why it stopped**, "the review reached its send-back limit of N", instead
  of counting rounds. A run can reach its limit before its third round, so "requested changes 3 times" would be
  false. Both kinds of stop start with `Waiting for a re-scope:`, so the card, the decision note and `farcooler
  report` treat them the same way.
- **A model move is refused at the re-scope stop.** The acceptance item reads "offers only split or re-brief", and a
  model move on a failed run is a retry by another name. After a rescope, the model can still be moved while the build
  runs.
- **`send-back` and `start` are refused there too.** At the third round a gate can have send-backs left, so a plain
  `send-back` still sent the run round, and `start` replaced it with every round given back. `start` used to be allowed
  at the limit, and its test now cancels the run first.
- **A re-scope is only asked for where it can be taken.** The architecture review found a run that could only be
  cancelled: its review had no route back to a build, so its third rejection asked for a rescope that was then refused.
  A rescope there now goes to the nearest build before the review, the same one `send-back` picks. Lifting the refusal
  instead would have reopened the loop. Only a review with no build to go back to keeps its plain retry.
- **A refused rescope changes nothing on the card.** The daemon now asks the engine before it edits the acceptance. A
  split with no open items is refused too, because it would have emptied the acceptance.

## Seen on the way

`machine_limits::tests::a_build_step_runs_nextest_with_its_build_jobs` times out (300 s) in any engine agent's session,
and passes in 5 s with the session's `cargo` shim off PATH. The shim (ov-1925) runs the next `cargo` on PATH that isn't
itself; with two shims on PATH, the test's and the session's, each runs the other forever. This branch doesn't touch
it. It needs a ticket of its own.

`workflow_service_admitted_ci_recovers_original_bundle_after_reconfiguration` failed once in the full run (`scope
denied: known caller required` from the test's own daemon) and passed three times alone. This branch doesn't touch how
a caller is identified.
