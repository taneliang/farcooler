# ov-2124: an engine change's landing check runs the engine tests that use it

**A replay of ov-1787 now selects the test it broke.** Over the last 30 landings that changed `workflow_runtime`, the
median check goes from 142 to 672 daemon tests. The added test time is about 75 s for a typical one and 80 s at most,
at the usual 16 threads. At the slowest rate in the logs it would be 115 s. No tests were run for these numbers: they
come from the times in the landing logs.

The rule, and what it can still miss: docs/landing-check.md, "An engine change runs the engine tests that use it".

## ov-1787

`replay.py` gives both versions of the selector ov-1787's changed files, on the tree it landed as. Before: 132 tests,
without `workflow_owner_can_resolve_a_lost_review_cancellation_then_reopen`. After: 681, with it. On this branch,
nextest given the new filter for the 7 files lists 590 of the daemon's unit tests, that one among them.

`test_ov_1787s_change_runs_the_test_it_broke` in `scripts/landing-policy-test.py` holds the module choice, with one
recorded time.

## Why not every engine test

The engine's 860 tests take about 4,100 s one after another: about 280 s at the usual rate, so over two minutes.

## The last 30 landings

"s" is test time one after another, by each test's newest recorded time. "Added" divides the difference by the tests that
really ran at once in the logs. 48 landing runs in the last 14 days had at least 500 s of tests: the median was 14.7 at once,
the lowest 10.3. Tests with no recorded time are not counted. "Lost review" is whether the test ov-1787 broke would
have run.

| Landing | Tests before | s before | Tests after | s after | Added, usual (s) | Added, slowest (s) | Lost review |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ov-1787 | 132 | 119 | 681 | 1165 | 71 | 101 | yes |
| ov-1703 | 125 | 39 | 796 | 1218 | 80 | 115 | yes |
| ov-2085 | 258 | 117 | 261 | 144 | 2 | 3 | no |
| ov-2083 | 222 | 117 | 803 | 1220 | 75 | 107 | yes |
| ov-2058 | 118 | 118 | 617 | 1165 | 71 | 102 | yes |
| ov-2054 | 152 | 119 | 492 | 1164 | 71 | 102 | no |
| ov-2070 | 410 | 120 | 956 | 1220 | 75 | 107 | yes |
| ov-2056 | 113 | 110 | 114 | 118 | 1 | 1 | no |
| ov-2068 | 315 | 116 | 857 | 1218 | 75 | 107 | yes |
| ov-2052 | 319 | 65 | 953 | 1220 | 79 | 112 | yes |
| ov-1760 | 380 | 117 | 934 | 1219 | 75 | 107 | yes |
| ov-2027 | 551 | 117 | 1084 | 1220 | 75 | 107 | yes |
| ov-1749 | 124 | 120 | 706 | 1219 | 75 | 107 | yes |
| ov-2028 | 140 | 117 | 700 | 1209 | 74 | 106 | yes |
| ov-2029 | 419 | 120 | 926 | 1220 | 75 | 107 | yes |
| ov-2023 | 115 | 108 | 548 | 1165 | 72 | 103 | yes |
| ov-2000 | 121 | 118 | 656 | 1165 | 71 | 102 | yes |
| ov-1996 | 312 | 74 | 797 | 1219 | 78 | 111 | yes |
| ov-2002 | 94 | 107 | 94 | 107 | 0 | 0 | no |
| ov-1999 | 125 | 119 | 135 | 149 | 2 | 3 | no |
| ov-1978 | 427 | 120 | 786 | 1220 | 75 | 107 | yes |
| ov-2012 | 154 | 118 | 662 | 1197 | 73 | 105 | yes |
| ov-1994 | 143 | 59 | 398 | 1165 | 75 | 107 | no |
| ov-2010 | 127 | 105 | 543 | 1165 | 72 | 103 | no |
| ov-1971 | 84 | 44 | 625 | 1163 | 76 | 109 | yes |
| ov-1951 | 121 | 109 | 561 | 1167 | 72 | 103 | yes |
| ov-1987 | 113 | 110 | 562 | 1165 | 72 | 102 | no |
| ov-1977 | 376 | 80 | 935 | 1220 | 78 | 111 | yes |
| ov-1985 | 113 | 114 | 620 | 1163 | 71 | 102 | yes |
| ov-1947 | 384 | 83 | 784 | 1220 | 77 | 110 | no |

- Four barely move (ov-2085, ov-2056, ov-2002 and ov-1999): the only engine file each changed is one test file.
- The test runs for 21 of the 30. Four of the other nine are those test-only changes. In the other five the time went to
  other tests first. An edit to `coding_verbs.rs` alone would also miss it.

## Two things the replay turned up

- **Old names used up the time.** The logs still name tests from before the engine's modules moved on Dec 19
  (ov-1996). They counted against the limit, and with them ov-1787's change still missed its test. A test now
  counts only where its file has it.
- **One slow run decided it.** With the shortest tests first, that test was in at its 2.5 s time and out at the 4.8 s
  logged later. Equal shares per module replaced that: its module needs 20.5 s, and gets up to about 25.

## Repeat it

    git show 1b7cfdec1:scripts/landing_area.py > /some/folder/before.py
    reports/ov-2124/replay.py <runner folder>/workflow /some/folder/before.py

It takes about a minute. The numbers shift as new landings are logged.
