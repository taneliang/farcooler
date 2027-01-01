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

- 406 is the start of the line that was being read, which is as it was.
- The two bold rows at 1.5 s are what runs 53153364664 and 53169641246 said: `ticket-top` and `item-page` at 0, and 400 before. That those runs' machine was over a
  second late is inferred. Their logs hold no times, and could not be read here.
- A processor slowed 12 times did not show it, so more runs or a slower one would not have been a sure check.

## The change (`left-at.ts`)

- A given place waits for the page's first size with no limit.
- A scroll that no finger made, in the last second before the page changes width or is taken down, doesn't move the place. It is the same second as a list's.

**What the second costs:** someone who scrolls by wheel or key and resizes within a second goes back to where that scroll began, unless it began at the page's start.
A finger's scroll always counts.

## Checks

- `nav-walk.mjs`, the walk of a ticket read half-way: all 11 sizes, on our own columns and on the stand-in for the system's (193 actions each). It now has the system's
  scroll in a ticket's Brief too. That is a weak check of the Brief: the old code fails it at one size of 11 (line 1, where it was 4), likely as the Brief there is
  short and the walk allows a line. The Brief uses the same hook as the two pages above. The other walks were not run.
- `tab-frame.test.mjs` has both causes at every turn and fold, on `item-page` and `ticket-top`, one column to two and two to two. Its waits are as they were.
- The types, and 16 other test files that this can affect: 186 pass and 5 are skipped on this computer.
