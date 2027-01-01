# ov-2348: an opened page keeps its place over a turn, however late it is laid out

**The app was wrong, not the test. Fixed, and shown in Chrome by forcing each cause. No phone or Mac has run it.**

## The cause

A page that is turned into the other column is taken down and made again, and given the place it was read from. It held that place for one second. On a machine
so busy that the new page's first size came later than that, the place had run out, the size was ignored, and the page stayed at its start. A person on a slow phone
would lose their place the same way.

The same hook also took a scroll that the system makes just before a turn for the person's own, which ov-2341 suspected and fixed for lists only.

| Forced in the same test page, 400 points down | The question's page, before | The ticket's top, before | Both, now |
|---|---|---|---|
| Nothing | 400 | 406 | the same |
| Every size withheld for 0.8 s from the turn | 400 | 406 | the same |
| Every size withheld for 1.5 s | **0** | **0** | 400, 406 |
| The system scrolls it to its start right before, or 150 ms before | **0** | **0** | 400, 406 |
| That scroll right before, and every size withheld for 1.5 s | **0** | **0** | 400, 406 |
| That scroll 150 ms before, 1.2 s to draw the turned window, and every size withheld for 2.7 s | **0** | **0** | 400, 406 |

- 406 is the start of the line that was being read, which is as it was.
- The two bold rows at 1.5 s are what runs 53153364664 and 53169641246 said: `ticket-top` and `item-page` at 0, and 400 before. That those runs' machine was over a
  second late is inferred. Their logs hold no times, and could not be read here.
- The last two rows are the busy machine whole. This ticket's first change passed each cause by itself and failed them together: two columns turned to two kept the
  page, and a size more than a second late had outlived the place from before the scroll. The second was counted back from that size.
- A processor slowed 12 times did not show it, so more runs or a slower one would not have been a sure check.

## The change (`left-at.ts`)

- A given place waits for the page's first size with no limit.
- A scroll that no finger made, in the last second before the page changes width or is taken down, doesn't move the place. It is as long as a list's.
- That second ends as the app hears of the window's new width, and not as the page's own new size comes. It is a timer's and not read off a clock, as a timer can't
  run out while the app is busy drawing the turned window: by the clock, the last row above is still 0 at every turn.

**What the second costs:** someone who scrolls by wheel or key and resizes within a second goes back to where that scroll began, unless it began at the page's start.
A finger's scroll always counts.

**Not covered:** a list (`kept-list.tsx`, so a ticket's Activity too) still counts its second back from its own new size, by the clock. By its code it can lose its
place where the system's scroll and a late size come together. It was not forced here, and needs a ticket of its own: a list beside an opened page may keep its width in a turn,
so this change can't be copied to it as it is.

## Checks

- `nav-walk.mjs`, the walk of a ticket read half-way: all 11 sizes, on our own columns and on the stand-in for the system's (with the walk of the chat's own column, 231 actions each). It now has the system's
  scroll in a ticket's Brief too. That is a weak check of the Brief: the old code fails it at one size of 11 (line 1, where it was 4), likely as the Brief there is
  short and the walk allows a line. The Brief uses the same hook as the two pages above. The other walks were not run.
- `tab-frame.test.mjs` has each cause, and both together, at every turn and fold, on `item-page` and `ticket-top`, one column to two and two to two. Its waits are as they were.
  The combined case fails at 800 by 1280 on this ticket's first change.
- The types, and 25 other test files that this can affect: 250 pass and 1 is skipped on this computer.
