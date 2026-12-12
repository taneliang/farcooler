# Drawing a thread is back inside its speed budget · ov-1824

**Both the product and the harness changed.** ov-1781 made the thread slower to draw, and its harness also began timing the composer along with the thread. The product is fixed and is now faster than before ov-1781. The harness times the thread on its own again. No baseline moved.

All numbers are medians of 5 fresh pages of `budget-check.mjs` on Carson (12 cores, load 0.4 to 2.5), in ms of main-thread CPU. Carson read b26427961 at 7.0 and 14, close to the stored baselines of 7.2 and 13.

## Product or harness

ov-1781's two halves, measured apart:

| Product | Harness | First row, cold | Paging, per 1,000 rows |
|---|---|---|---|
| before (b26427961) | before | 7.0 | 14 |
| ov-1781 (bf31a96d8) | before | 9.3 | 20 |
| ov-1781 | ov-1781's | 13.0 | 22 |
| ov-1824 | before | 6.1 | 7 |
| ov-1824 | ov-1781's | 9.5 | 7 |
| ov-1781 | ov-1824's | 12.1 | 25 |
| **ov-1824** | **ov-1824's** | **6.7** | **7** |
| Perf's limit | | 10.8 | 19.5 |

- **Paging** was the product: 6 of the 8 ms.
- **The first row** was both: about 2.3 ms the product, 3.7 ms the harness drawing the whole pane.

`perf-compare.mjs` passes all 25 budget measurements against the unchanged `perf-baseline.json`.

## What cost the CPU

Self time on the main thread while 9,800 rows page in (49 pages), and for the first row, from a Chrome trace with the CPU profiler on, averaged over 5 pages. Tracing inflates every number, so compare the columns only with each other. Both columns use ov-1824's harness.

| Paging in 9,800 rows | Before | After | Why |
|---|---|---|---|
| Layout and style | 69 ms, 98 passes | 5 ms, 49 passes | The list drew each page twice: at the old scroll position, then at the new one |
| `VirtualList`'s layout effect (includes the layouts it forces) | 68 ms | 2 ms | The same |
| Rows put in the DOM | 3,381 | 0 | The same |
| `Extent.remap` | 18 ms | 2 ms | It mapped all 10,000 keys by name on each page |
| `rowLines` | 16 ms | 5 ms | The pane and its thread each sorted the rows |

| First row, cold | Before | After | Why |
|---|---|---|---|
| Layout and style | 3.0 ms, 6 passes | 2.0 ms, 3 passes | Rows were measured after their first frame, so a second frame placed them again |
| Paint and layerize | 1.3 ms, 2 frames | 0.6 ms, 1 frame | The same |
| `boardLines` | 0.8 ms | under 0.1 ms | Each store write sorted the Board's 1,500 tickets again |

The double draw is older than ov-1781. Its richer rows made each wasted draw cost more.

## What changed

- **`VirtualList`** draws for the position it is about to scroll to, and measures new rows in the same commit.
- **`Extent.remap`** looks up only the rows between the parts that didn't move.
- **`threadView`** is shared by the pane and its thread, and keeps its view until something the thread draws changes. `boardView` does the same for the Board's lines.
- **The harness** mounts the pane first, as the app's frame does, and then times the thread opening in it. The pane's mount (4.4 ms) has its own line and a 10 ms limit in `budget.json`.
- **The landing gate** now fails when rows are drawn again while history pages in (`budget-check.mjs --counts`). Load can't move that count, and ov-1781 would have failed it.

Raising the first row's baseline to about 10 ms was the alternative. Its limit of 15 would have passed the regression this ticket is about.

## Scrolling is steadier too

Scrolling up through history in a script, 80 steps at each size, comparing how far the row being read moved with how far the list scrolled:

| Step | Jumps before (worst) | Jumps after (worst) | Frames with overlapping rows, before and after |
|---|---|---|---|
| 60 px | 39 (343 px) | 0 | 8, 0 |
| 100 px | 46 (371 px) | 0 | 12, 0 |
| 350 px | 66 (548 px) | 0 | 30, 0 |
| 900 px | 45 (785 px) | 42 (266 px) | 38, 0 |

A 900 px step goes past the 400 px drawn beyond the view, so it lands on rows nobody has measured.

## Worth watching

**"Longest task while sweeping" is about 1 ms higher than before, and close to its limit.** Perf stores a baseline of 3 ms and fails above 5. Measuring and placing rows now happen in the same task as drawing them, so that the first frame is right. The sweep's CPU per frame is no worse.

Three later rounds on Carson, taking turns between the builds (load 4 to 27):

| Build | Longest task, per round |
|---|---|
| b26427961 | 4, 4 ms |
| ov-1781 (bf31a96d8) | 5, 4 ms |
| ov-1824 | 6, 6, 5 ms |

The CI runner read 3 ms at bf31a96d8, so I expect about 4 there. That is a guess: only a Perf run can show it. Pushing this branch to `perf/ov-1824` would run one before landing.

## Checks

Run at 577d6171d, one at a time, with this session's `FARCOOLER_*` variables cleared, over a canary bundle built from it. All pass:

- pane, frame, budget `--counts`, gallery, board, chat, chat-files, passkey-keep, pins, plan-render, real-refusals-fingerprint, shell, split, ticket, work, connect-capture, engine, review
- csp (with the echo budget), sleep, rtc-walk in three browsers, join walk, workday walk, local-workday, idle
- `npm test` (584 and 53), both tsc configs, the Glacier, token, copy, shared-core and plan-layer lints, file size budget, web gate inputs, client tree check, size gate

Run again at 12c13843d, which has the same code: npm test, both tsc configs, the token lint, pane, frame, budget `--counts`, and the timed budget with `perf-compare.mjs`. All pass. The first row read 7.7 ms and paging 9, at load 5 to 18.

The Perf workflow runs on main after landing, so its result there isn't known yet. Its run on c78bd23c3, which is on main without this branch, failed on the same two thread lines (22 and 14.4 ms).
