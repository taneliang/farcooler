# ov-1890: one walk for each user journey

Test plan item 12 (docs/research/test-architecture.md, section 7). The map from every older script to its journey is
[`docs/browser-walks.md`](../../docs/browser-walks.md).

The browser scripts CI ran are now six walks, the relay's `connect-walk.mjs` (the seventh journey, unchanged), and one
layout check. `csp-check.mjs` (2,095 lines) walked five journeys and is split between them.

## Landing check

A change to shared web setup, which makes every browser check run. carson, three runs a side after one to warm the
caches, 1-minute load 7 to 10.

| | Before | After |
| --- | --- | --- |
| Wall time, whole check | 108, 109, 107 s | 83, 85, 85 s |
| Last browser check ends at | 107, 108, 106 s | 83, 84, 84 s |

- The "after" check also runs the needs-you page, about 9 s, which no landing check ran before.
- After-run 1 (83 s) **failed**, on that new page. See "What the walks found".
- What ends last is now `budget-check.mjs` and the two steps behind it in the same lane, not the ticket pages.

## CI's web jobs

Seconds for each job, from `ci-web.py`. Before is the three latest green runs, the first on this branch's base.

| Job | Before | After |
| --- | --- | --- |
| Web tests | 460, 407, 389 | 407, 415 |
| Web bundles | 251, 245, 212 | 219, 218 |
| Web browser checks | 339, 367, 337 | 263 (and 387, failed) |
| Web walks on a fake daemon | 635, 783, 613 | 553, 565 |
| Web workday walks | 560, 578, 589 | 512, 495 |
| **Browser steps in all of them** | 1384, 1398, 1372 | 1186 (and 1193, with the failure) |

Before: runs 49913213853, 49883027848, 49863336092. After: 49924601933, then 49927332151 with the fix it led to. The
branch has no CI of its own, so both ran on a draft pull request, #22, now closed and its branch deleted. In the second
run every web job passed and one Rust test failed:
`build_cleanup_tests::pane_echo_stays_under_100ms_during_cleanup`, a daemon timing test. This branch changes no daemon
code, and the test passed in the first run.

## Five in a row

Every walk passed five times in a row on carson, with two streams side by side and at most 4 browser workers between
them (3 and 1). Seconds, fastest to slowest:

| Walk | Stages |
| --- | --- |
| `walk-join` | page 12–13, daemon 27–28, runner 10–12 |
| `walk-ticket` | page 27–29, engine 6–7, runner 111–112 |
| `walk-needs-you` | page 10–11, daemon 31–32 |
| `walk-chat` | page 10–11, daemon 70 |
| `walk-device` | dist 5–13, daemon 73–103, runner 26–28 |
| `walk-reconnect` | daemon 100–101, engines 107–116, runner 83–84 |
| `connect-walk` | 34–35 |
| `layout-check` | page 13–14 |

`walk-device dist` was run five more times after its fix, and those are the times shown.

## What was dropped, and who makes the check now

The scripts on the base hold 1,291 lines that assert or wait. Each was looked for in the new parts. These are the ones
that went:

| Check | Was in | Now made by |
| --- | --- | --- |
| The served CSP is exactly the expected policy, each directive once | csp-check | `headers.test.ts`. It missed a directive given twice, so it now checks that too |
| Shells and agents started, exited and restarted, on the local core | local-workday | `workday`, on each of its two runners, with the same `terminals-walk.mjs` |
| The Plan tab shows the runner's theme, straight after enrolling | csp-check | `runners`, when it opens the Plan of the same runner |

Nothing else went. Both workdays still take the steps they share, from one copy (`workday-steps.mjs`).

The frame's checks overlap `glacier-shell.test.ts` in subject, not in what they prove: vitest holds the rules, the
browser holds a real page to them. None was an exact repeat, so none was deleted.

## What the walks found

Both are faults in tests, so no product code changed.

- **needs-check never ran in CI.** Its "two quick clicks" check read the page one frame before the list had placed the
  next row. It failed 1 landing check in 3 and 2 of 12 runs alone. It now waits for the row, and passed 30 of 30.
- **A part must not block the process.** `pins` ran `cargo` with `execFileSync`. The walk's own process serves the
  pages, so in CI, where that build takes a minute, `passkey-keep` beside it timed out (run 49924601933). It now builds
  without blocking, and `journey.mjs` states the rule.

## Store and core tables (section 3.3)

| Table | Was |
| --- | --- |
| `migrations_an_older_build_can_open_are_welcome` | 14 tests: the ten `the_migration_is_welcome`, and 0055, 0063, 0064 and 0065, the same shape under other names |
| `a_note_cannot_be_updated_deleted_or_replaced` | 3 tests |
| `engine_cutover_storage_preflight_quarantines_a_lossy_effect_until_it_settles` | 2 tests |
| `each_rung_narrows_the_one_below_it` | 7 tests. Headlines are now matched whole, where they were matched by their endings |
| `an_at_sign_ends_userinfo_only_before_the_host` | 5 tests |

Each table compares or collects every row, so a failure shows all that are wrong. One test is deleted:
`engine_cutover_storage_reconcile_refuses_outside_leaf_before_readback`. The unsafe-leaves table already has
`reconcile` refuse a symlink there, and `reconcile` keeps no state between calls.

1,465 store and core unit tests pass.

## Gate

The landing check and CI run a walk by stage. `landing_reach.py` and `web-gate-inputs.py` read a stage's parts from the
walk, so a change wakes only the stages that load it. Each has a new test for that. A change to one page part now runs
its whole stage, 10 to 33 s, where it ran one script.

## Proof

**Holds**: [run 49930332453](https://github.com/taneliang/farcooler/actions/runs/49930332453), base `1baf87de6`, over
every store and core unit test. Table: [`proof-49930332453.md`](proof-49930332453.md). No covered line is lost, and there
are no mutants, since no production Rust changed. Five patches in `replay/`, one for each table and one for the deleted
test, each take a rule out, and each turns the tests red.

It is the second run. The first (49924669945) had every replay red and no line lost, but counted lower coverage in
three files: the tables collected failures in a branch that no passing test runs. They now compare whole lists.

The proof covers Rust only. For the browser scripts, the evidence is the line-by-line comparison above and the runs.

`bench.sh` and `five.sh` are the scripts behind the timings. They use paths of this ticket's build folder.
