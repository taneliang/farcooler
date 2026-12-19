# ov-2016: Rust test shards to 7.5 min

## Status: the change is in; the CI numbers are not measured yet

The four Linux shards now run 8 tests at a time, not 4. **The acceptance median is over main's next five green
runs, which only exist after landing.** This session has no GitHub token and cannot start a run. The forecast is
6.9 to 7.5 min (median of the newest five green runs before: 9.2).

## Why threads

The tests mostly wait. Shard 1 (2,016 tests), once per setting on carson, pinned to 4 CPUs (`taskset -c 0-3`),
`ci` profile:

| threads | wall s | CPU used, cores | summed test seconds | load before | failed |
|--|--|--|--|--|--|
| 4 | 532 | 1.4 | 2104 | 10 | 0 |
| 6 | 345 | 2.0 | 2027 | 22 | 0 |
| 8 | 210 | 2.6 | 1630 | 13 | 0 |

Summed test time did not grow with threads, so wall time is that sum over the thread count. Carson was busy with
other work, by different amounts each time, so read the ratios loosely.

**8, not the 6 the ticket named.** The longest shard's tests took a median 260 s in the newest five green runs.
The archive ends at about 4.4 and a shard spends 0.33 before its tests, so 7.5 needs about 165 s. At 6, perfect
scaling gives 173 s: no margin at all. At 8 it gives 130 s; 130 to 170 s allows for a 4-CPU runner that runs out
of CPU first. The cost is more contention, so more chance of a timing flake. If main shows one, `"6"` in ci.yml is
the step back, and 7.5 would then likely be missed.

## What else changed

- `a_large_sync_keeps_the_remote_link` takes 5 of the 8 places. Its Plan load has a 5 s limit; at 8 it missed it
  once (44 s for the test; alone, 17 s). With the override it passed (23 s).
- The local gate drops the shard step's thread count and keeps its own (`scripts/lane-gate.py`, with a
  self-test). Without that, carson's full suite would have dropped from 16 threads to 8.
- No test is dropped or moved. The Ubuntu-defaults step and the Mac job keep their counts.

## Test failures at 8 on carson

One run of each shard at 8 (shard 3 twice), 8,322 tests. Six tests failed there that also fail alone at
`--test-threads 1` from an agent session, so the count is not their cause; they pass on main's CI:
`git_guard::apply_strips_inherited_git_variables_and_sets_the_pins`,
`machine_limits::a_build_step_runs_nextest_with_its_build_jobs`,
`people::a_caller_detached_under_a_claude_neither_removes_nor_assigns`,
`build_cap::a_target_in_use_with_its_lock_free_is_not_cleared`,
`a_cutover_survives_every_crash::a_person_takes_a_real_runner_from_prepare_to_ordinary_service`,
`seat_tests::outside_the_runner_an_agent_is_still_an_agent`.
The seventh was the sync test above. Shards 2 and 4 ran before the override.

## Before: every main run since ov-1966 (first attempts)

Read with `reports/ov-2016/shard-runs.py`. The 6 failed steps are in shard 2 (three runs in a row, its
Ubuntu-defaults step failing too) and shard 3 (three in a row); runs of failures like that look like broken
commits, not flakes, but the logs need a token.

| run | commit | 1/4 s | 2/4 s | 3/4 s | 4/4 s | last shard ends, min | failed |
|--|--|--|--|--|--|--|--|
| 50387253746 | 349c68267 | 208 | 209 | 194 | 235 | 12.7 | none |
| 50387460745 | 1f6afc8ec | 249 | 214 | 193 | 172 | 19.3 | none |
| 50389379713 | 7ee3012aa | 247 | 276 | 242 | 238 | 12.4 | none |
| 50391172202 | cc11e6a1b | 205 | 192 | 344 | 219 | 15.1 | 2: Full Rust workspace shard; 2: The tests that failed on Ubuntu 26.04's defaults, under them |
| 50391707719 | ed96610ae | 273 | 202 | 198 | 175 | 14.0 | 2: Full Rust workspace shard; 2: The tests that failed on Ubuntu 26.04's defaults, under them |
| 50394206098 | 88ad02cf0 | 241 | 221 | 268 | 248 | 8.6 | 2: Full Rust workspace shard; 2: The tests that failed on Ubuntu 26.04's defaults, under them |
| 50399533835 | 95b262b9a | 234 | 219 | 190 | 171 | 8.0 | none |
| 50402168646 | 5de875b40 | 196 | 166 | 260 | 238 | 9.2 | none |
| 50403712816 | da2081e6a | 221 | 169 | 188 | 175 | 8.5 | none |
| 50409001277 | 385d45d0c | 207 | 231 | 304 | 242 | 11.1 | none |
| 50411819489 | 440b66aff | 245 | 210 | 188 | 174 | 13.2 | none |
| 50420947317 | 70836a6ab | 232 | 215 | 260 | 192 | 9.2 | none |
| 50424608025 | b50765471 | 263 | 167 | 206 | 179 | 10.4 | none |
| 50435384536 | 455955ecb | 245 | 166 | 230 | 213 | 8.9 | none |
| 50442621356 | 51d6906d7 | 191 | 177 | 249 | 168 | 11.6 | 3: Full Rust workspace shard |
| 50442926684 | 00f10b5a4 | 316 | 200 | 279 | 169 | 11.8 | 3: Full Rust workspace shard |
| 50443764945 | 5c09f792e | 233 | 163 | 231 | 219 | 9.1 | 3: Full Rust workspace shard |
| 50461273470 | 0f947fe50 | 268 | 173 | 204 | 173 | 9.1 | none |
| 50463420951 | f2d125f8f | 204 | 177 | 194 | 175 | 8.1 | none |

Full-shard test steps: 76, failed: 6.

## After: to fill in from main

Run `reports/ov-2016/shard-runs.py` with the next five green runs' ids. Pass if the median of "last shard ends"
is 7.5 or less. For flake cost, list every main run after landing, red ones too, and compare failed steps with
6 of 76 above; open each failure's log for a timeout or a missed time limit.
