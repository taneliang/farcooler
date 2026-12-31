# ov-2305: the Mac's Board and Landings open scrolled, and the Board's rows are far apart

**Nothing here has run on a Mac.** Agents can't start Mac runs. The next `mac` run of native.yml is the proof.

## Scroll: the cause, and how sure it is

The pictures show each list at its top at 900, the first size taken, and scrolled at 1280 and 1920, after the window
grew. `kept-list.tsx` held a scrolled list by its row through a resize, but left a list at rest alone. So whatever moved
it while the system laid the header out again stayed, and was taken for the person's own scroll.

What moves it is inferred, not seen: the system's own scroll as the header's inset changes. The Board and Landings ask
for a scroll event every 100 ms and Needs you, which stayed at its top, every 16, so the correction may also be dropped.

The fix doesn't depend on which it is: a list at rest under a header is held through a resize as a row is, and is put
back under the header at the end whatever it heard. A drag ends the hold at once.

## Rows

The Board gave every row room for two lines of a title: 48 points on a Mac, where the other lists' rows are 28. On a Mac
a row is now as tall as its title, one line or two, and a group's head is as the other lists'. The list measures the
rows, as Landings does. Phones and iPads keep fixed heights.

## What the next run must show

- `mac-board-*` and `mac-landings-*`: at the top at all three widths, with Active, Backlog, Done in view.
- The Board's rows as close as Landings'.
- By hand: scroll with a mouse wheel just after resizing the window. If Mac Catalyst reports no drag for a wheel, the
  scroll is undone for about three seconds after a resize, if the list was at its top.

## Tests

`test/kept-list-page.test.mjs` (a list at rest, made wider and taller) and `test/board-rows.test.mjs` (the Mac's and a
phone's row heights). Each fails without its fix. In this sandbox `sign.test.mjs` and `sign-proof.test.mjs` fail, as
bwrap can't make a namespace; the rest of the app's tests pass.
