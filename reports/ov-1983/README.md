# ov-1983: main's CI after ov-1966

## Result: not under 8 minutes

- **Newest five green runs (what `--runs 5` picks): median 12.4 min, mean 12.1, range 9.4 to 13.8.**
- The five green runs from ov-1966's landing on: median 17.5, mean 17.5, range 9.8 to 23.7. The two slowest
  were the first under the rust job's new cache key (Clippy took 841 and 689 s; 157 to 223 s in seven of the next eight runs).
- Before ov-1966 it was 15.0 (ov-1966's report). The forecast was 7.9. No run met 8.

Follow-ups: **ov-2015** (Web tests), **ov-2016** (Rust test shards), **ov-2017** (Linux runner and Dependency
advisories).

## How it was read

Read on Dec 19 from the public Actions API with no token, one fetch per run. `scripts/ci-job-table.py` calls
`gh`, which has no valid token in an agent session (ov-1943), so a stand-in `gh` served it the fetched
responses. The script is unchanged. Each run is its first attempt. Nothing was run on carson or in CI.

ov-1966 landed as 349c68267. CI has one run for that commit, main's push (50387253746), so it stands for the
"landing candidate's run".

## Newest five green runs

| run | commit | wall min | critical path (run min → ends at min) |
|--|--|--|--|
| 50461273470 | 0f947fe50 | 12.1 | Web tests (11.2 → 11.7) → Web (0.1 → 12.0) → Web deploy request (0.1 → 12.1) |
| 50435384536 | 455955ecb | 9.4 | Rust test archive (3.9 → 4.2) → Rust tests (1/4) (4.5 → 8.7) → Dependency advisories (0.6 → 9.4) |
| 50424608025 | b50765471 | 12.7 | Web tests (11.7 → 12.3) → Web (0.0 → 12.5) → Web deploy request (0.1 → 12.7) |
| 50420947317 | 70836a6ab | 12.4 | Web tests (11.5 → 11.8) → Web (0.1 → 12.1) → Web deploy request (0.1 → 12.4) |
| 50411819489 | 440b66aff | 13.8 | Rust test archive (3.3 → 3.6) → Rust tests (2/4) (9.3 → 13.0) → Dependency advisories (0.6 → 13.8) |

| job | runs | queue min | run min | ends at min |
|--|--|--|--|--|
| (whole run) | 5 | 0.0 | 12.1 | 12.1 |
| Web deploy request | 5 | 0.1 | 0.1 | 11.0 |
| Web | 5 | 0.1 | 0.1 | 10.8 |
| Dependency advisories | 5 | 0.2 | 0.5 | 10.7 |
| Web tests | 5 | 0.1 | 10.2 | 10.6 |
| Rust tests (2/4) | 5 | 0.1 | 4.7 | 9.1 |
| Rust tests (1/4) | 5 | 0.0 | 4.5 | 8.9 |
| Linux runner (systemd) | 5 | 0.1 | 2.3 | 8.6 |
| Rust tests (3/4) | 5 | 0.0 | 4.0 | 8.4 |
| Rust tests (4/4) | 5 | 0.1 | 3.5 | 7.9 |
| Web browser checks | 5 | 0.2 | 4.1 | 7.2 |
| Web workday walks | 5 | 0.1 | 6.3 | 6.8 |
| Rust (ubuntu-24.04) | 5 | 0.1 | 5.9 | 6.3 |
| Web walks on a fake daemon (paths-chat) | 5 | 0.1 | 5.7 | 6.2 |
| Site | 5 | 0.1 | 0.5 | 5.7 |
| Web walks on a fake daemon (device-sleep) | 5 | 0.3 | 4.9 | 5.5 |
| Relay | 5 | 0.2 | 1.0 | 5.0 |
| Rust test archive | 5 | 0.1 | 4.0 | 4.3 |
| Wire compatibility | 5 | 0.1 | 3.4 | 3.9 |
| Web bundles | 5 | 0.2 | 2.4 | 2.8 |
| Web stable bundle | 5 | 0.2 | 2.2 | 2.7 |
| Changes | 5 | 0.0 | 0.3 | 0.3 |

Critical path of the newest run: Changes -> Web tests -> Web -> Web deploy request
Job time per run: 70.6 min over 11 jobs at once (the limit scripts/ci-macos-capacity.py holds ci.yml to): no schedule ends a run before 6.4 min.

## From ov-1966's landing

| run | commit | wall min | critical path (run min → ends at min) |
|--|--|--|--|
| 50387253746 | 349c68267 | 23.2 | Rust (ubuntu-24.04) (20.2 → 20.5) → Linux runner (systemd) (2.7 → 23.2) |
| 50389379713 | 7ee3012aa | 23.7 | Rust (ubuntu-24.04) (16.1 → 16.5) → Linux runner (systemd) (2.1 → 23.7) |
| 50399533835 | 95b262b9a | 9.8 | Web tests (8.8 → 9.3) → Web (0.1 → 9.6) → Web deploy request (0.1 → 9.8) |
| 50403712816 | da2081e6a | 13.2 | Web tests (12.4 → 12.8) → Web (0.0 → 12.9) → Web deploy request (0.1 → 13.2) |
| 50409001277 | 385d45d0c | 17.5 | Web tests (16.7 → 17.1) → Web (0.0 → 17.3) → Web deploy request (0.1 → 17.5) |

| job | runs | queue min | run min | ends at min |
|--|--|--|--|--|
| (whole run) | 5 | 0.0 | 17.5 | 17.5 |
| Linux runner (systemd) | 5 | 1.1 | 2.3 | 16.1 |
| Web deploy request | 5 | 0.4 | 0.1 | 13.3 |
| Web | 5 | 0.5 | 0.1 | 12.8 |
| Rust (ubuntu-24.04) | 5 | 0.1 | 12.4 | 12.8 |
| Web tests | 5 | 0.1 | 11.8 | 12.2 |
| Dependency advisories | 1 | 0.2 | 0.6 | 11.8 |
| Rust tests (1/4) | 5 | 1.5 | 4.1 | 9.9 |
| Rust tests (2/4) | 5 | 1.0 | 4.4 | 9.7 |
| Rust tests (3/4) | 5 | 1.0 | 4.1 | 9.5 |
| Rust tests (4/4) | 5 | 1.0 | 3.9 | 9.2 |
| Web browser checks | 5 | 1.0 | 4.8 | 8.8 |
| Site | 5 | 0.2 | 0.6 | 8.2 |
| Relay | 5 | 1.2 | 1.1 | 7.4 |
| Web workday walks | 5 | 0.3 | 6.5 | 7.1 |
| Web walks on a fake daemon (device-sleep) | 5 | 0.5 | 5.2 | 6.0 |
| Web walks on a fake daemon (paths-chat) | 5 | 0.1 | 5.4 | 5.8 |
| Wire compatibility | 5 | 0.1 | 4.7 | 5.1 |
| Rust test archive | 5 | 0.1 | 3.9 | 4.3 |
| Web stable bundle | 5 | 0.2 | 2.5 | 2.9 |
| Web bundles | 5 | 0.1 | 2.5 | 2.9 |
| Changes | 5 | 0.0 | 0.3 | 0.3 |

Critical path of the newest run: Changes -> Rust (ubuntu-24.04) -> Linux runner (systemd)
Job time per run: 81.2 min over 11 jobs at once (the limit scripts/ci-macos-capacity.py holds ci.yml to): no schedule ends a run before 7.4 min.

The ticket names the landing run and main's next four. Those four are not all green:

| run | commit | wall min | critical path (run min → ends at min) |
|--|--|--|--|
| 50387460745 | 1f6afc8ec (cancelled: Relay) | 19.1 | Rust test archive (9.2 → 11.8) → Rust tests (1/4) (4.5 → 19.1) |
| 50391172202 | cc11e6a1b (failed: Rust tests 2/4) | 14.8 | Rust test archive (3.4 → 4.8) → Rust tests (3/4) (6.1 → 14.8) |
| 50391707719 | ed96610ae (failed: Rust tests 2/4) | 14.8 | Web stable bundle (2.5 → 5.6) → Web browser checks (4.7 → 14.4) → Web (0.0 → 14.6) → Web deploy request (0.1 → 14.8) |

The fourth is 7ee3012aa, in the green table. A cancelled or failed run's wall time is not comparable, so the
green table above takes the next green runs in their place.

## What is over 8, from the step times

| what | measured, newest five | forecast | follow-up |
|--|--|--|--|
| Web tests | ends 8.4-12.3, mean 10.6; `npm test` 199 s and crates/web `cargo test` 179 s in 0f947fe50 | 7.4 (those steps took 72 s and 42 s before ov-1966) | ov-2015 |
| Rust test shards | the slowest ends 8.7-13.0; its tests take 245-268 s | 7.4-8.7 | ov-2016 |
| Linux runner (systemd) | ends 8.0-9.4; the systemd test takes 113-134 s | 6.5-7.1; 99 s | ov-2017 |
| Dependency advisories | ends 9.4-13.8, after the slowest shard | not in ov-1966's forecast (ov-1951 added it) | ov-2017 |

The 13.0 shard run (440b66aff) includes one checkout that took 322 s; the others took under 10 s.

Under 8 in these runs, by mean end: the walks (5.5 and 6.2), the workday walks (6.8), Web browser checks (7.2),
Relay and Site (5.0 and 5.7), Wire (3.9) and Rust (ubuntu) (6.3). ov-1966's cuts to those held. Queueing was
0.3 min or less per job on average in the newest five, so what is left is run time and job order, not waiting
for runners.
