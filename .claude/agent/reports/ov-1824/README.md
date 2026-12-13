# Drawing a thread is back inside its speed budget · ov-1824

**Both the product and the harness changed.** ov-1781 made the thread slower to draw, and its harness also began timing the composer along with the thread. The product is fixed and is now faster than before ov-1781. The harness times the thread on its own again. No baseline moved.

The tables down to "What changed" were taken at 577d6171d, before the sweep's fix. All numbers are medians of 5 fresh pages of `budget-check.mjs` on Carson (12 cores, load 0.4 to 2.5), in ms of main-thread CPU. Carson read b26427961 at 7.0 and 14, close to the stored baselines of 7.2 and 13.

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

- **`VirtualList`** draws for the position it is about to scroll to, and measures new rows in the same commit. It puts them in place itself, with no second render, and draws a scroll for where the list is by then.
- **`Extent.remap`** looks up only the rows between the parts that didn't move.
- **`threadView`** is shared by the pane and its thread, and keeps its view until something the thread draws changes. `boardView` does the same for the Board's lines (ov-1784 landed the same idea first, so the merge keeps main's).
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

The same script run on the final list gives the same result: no jumps at 60, 100 or 350 px, and no frame with overlapping rows or a gap at any size.

## The sweep's longest task

The first version of this branch made "thread: longest task while sweeping" about 1 ms longer than at bf31a96d8, against a limit of 5 ms. A trace showed each scroll step drawn twice in one task:

- **The position was out of date.** React runs a scroll's render in a later task, and by then the list had scrolled on. It drew for the old position, then its layout effect saw the new one and drew everything again.
- **Rows were placed by a second render** once they had been measured.

Both are gone. A scroll is drawn for the position read as it renders, and the list writes row positions itself. Overscan that is still missing, when rows are shorter than their estimate, is drawn in the next task.

Medians of 5 fresh pages, unrounded, the builds taking turns on Carson, in ms of main-thread CPU (784095b93, load 0.7 to 2.3):

| Build | Longest task, per round | CPU per frame |
|---|---|---|
| ov-1781 (bf31a96d8) | 3.25, 3.21 | 2.25, 2.21 |
| This branch before (59cce4754) | 3.71, 4.38 | 2.08, 2.04 |
| **This branch now** | **2.67, 2.56** | **1.78, 1.74** |

Four more rounds against bf31a96d8 under load (4 to 35) read lower in three and 0.4 ms higher in one (5.06 against 4.65).

## The Perf workflow, before landing

Run on `perf/ov-1824`. All three pass, with no baseline moved:

| Perf run | First row, cold | Paging | Longest sweep task | Board's first row |
|---|---|---|---|---|
| Limit | 10.8 | 19.5 | 5 | 24.9 |
| main at bf31a96d8 (48988082282) | 13.6 | 21 | 3 | 17.1 |
| main with ov-1784 (49041411349) | **16.1** | **27** | 5 | **30.7** |
| This branch, 784095b93 (49041402801) | 6.9 | 7 | 3 | 17.1 |
| The same, run again | 6.5 | 6 | 4 | 16.1 |
| **Merged with main, 07ad8a7b4 (49045274155)** | **6.8** | **9** | **4** | **24.2** |

Perf records whole milliseconds for the sweep.

## Worth watching

**The Board's first row may fail Perf on main, and this branch isn't the cause.** ov-1784's Board takes about 8 ms more CPU to show its first row than the old one (26 against 18 on Carson). Merged with this branch it reads 24.2 ms, just under the limit of 24.9, so a slower CI runner could fail it. The extra is spread over the tab strip, a status glyph and a live age on each row, with no single cost to remove. It needs its own ticket: make that Board cheaper, or decide its baseline.

Since then main has read 31.9 ms twice (49049624009 and 49052225099), and Carson read 28 and 27.7 ms on this branch after its rebase, over the limit, with the load at 4 to 7. So Perf on main can stay red after this lands, on that one line. The same two runs read main's thread at 15.8 and 16.7 ms for the first row, and 26 and 29 for paging: those two are what this branch fixes.

## Checks

Run at 07ad8a7b4, which has main merged in, with this session's `FARCOOLER_*` variables cleared, over a canary bundle built from it. All pass:

- pane, frame, Glacier's Board, budget `--counts`, gallery, shell, board, split, ticket, work, chat, chat-files, pins, plan-render, passkey-keep
- csp (with the echo budget), sleep, join walk, workday walk, local-workday, idle, rtc-walk in three browsers
- real-refusals-fingerprint, connect-capture, engine, review
- `npm test` (620 and 53), both tsc configs, the Glacier, token, copy, shared-core and plan-layer lints, file size budget

Two `budget --counts` runs timed out on Carson, and so did one of bf31a96d8's beside them, while this session's processes were being paused (a 70-second limit took 548 seconds of wall clock). The check has passed every other time, in about 21 s.

## Rebased on 01d5365c2

Landing replays commits and drops a merge, so the branch is now a straight line on 01d5365c2 and the merge 07ad8a7b4 is gone. The code is the same, byte for byte, as at 07ad8a7b4, so the numbers and checks above stand. They name commits by their ids from before the rebase:

| Before | Now |
|---|---|
| 577d6171d | 61f9af53c |
| 59cce4754 | a5ab00b32 |
| 784095b93, and the merge 07ad8a7b4 | 504b17735 |

Run again on the rebased branch, all passing: both tsc configs and the list, pane and store tests at every commit, then `npm test` (620 and 53), glacier-lint, budget `--counts`, pane, frame and Glacier's Board at the tip. The checks that need a canary bundle weren't run again.

Timings on Carson against the unchanged baselines: the thread's first row 8.3 ms (limit 10.8), paging 10 (limit 19.5), and the longest sweep task 5, at its limit of 5. 24 of 25 pass; the Board's first row is the other.

## Sent back: two bugs in a list with no height

Review of 01d5365c2..70d800fb7 found two bugs in VirtualList.tsx that the base commit doesn't have. Both are fixed, and each has a pane check that fails on 70d800fb7 and passes now.

1. **Rows stayed drawn over each other after the thread was squeezed to 0 px.** A long draft takes the thread's whole height, and replies arrive meanwhile. At `clientHeight` 0 the layout effect dropped the new rows unmeasured, and the row ResizeObserver returned early. A list squeezed to 0 px still lays its rows out, so their size never changes again and nothing reported them: when the draft was cleared, each reply was drawn 160 px over the next. Now a row is skipped only when it measures 0 px itself (every row of a display:none list does, and reports again when it shows). Check: "a thread squeezed to nothing by the draft…", the reviewer's steps at 1280×260 with 300 rows. On 70d800fb7 it finds the 160 px overlaps.
2. **A bottom-anchored list that was display:none and at its bottom crashed on any render** with React error 185 (maximum update depth). The render draws a stuck list for `total - height`, but a hidden list reads `scrollTop` as 0, so `look` found the rows drawn for the wrong place, called the view short, and redrew forever. Now a list of no height keeps the position it had and counts as filled. The ResizeObserver on the list draws it when it gets a height. Check: "a hidden thread at its bottom takes a new row…" (300 rows, three rows added while hidden). On 70d800fb7 the pane unmounts.

Both changes touch only the no-height paths, so the timings stand. On Carson, timed budget run: the thread's first row 7.8 ms (limit 10.8), paging 10 per 1,000 rows (limit 19.5), longest sweep task 4.

Run at the fix, all passing: pane (now 18 checks), frame, Glacier's Board, budget `--counts` and a timed budget run, `npm test` (620 and 53), both tsc configs, glacier-lint.
