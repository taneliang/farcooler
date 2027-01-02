# ov-2351: a ticket waits for its rows before its place is given up

**Changed, and measured in Chrome. Not run on a Mac.** Before this lands, the Mac check has to read the same note at 760, 700, 1280 and 600:

```
gh workflow run native.yml --ref ov-2351-wait-for-rows -f mac=true
```

## The cause, in Mac run 53183716963

A list made again was held at its place by a clock: 0.6 s after the last row it heard of, then 2 s more. At 700 wide the rest of its rows came 3.0 s after the
first few. The hold had ended, so nothing put the list at its note, and the next step took the newest note for the person's place.

At 1280 and 600 the wait was 1.4 and 1.9 s, and the list was put where it was told. By then that was the wrong note, from 700.

## Why the rows take 1.4 to 3 s

| | |
|---|---|
| **The Mac's main thread is busy** (from the log and React Native's code) | The hold's timers ran out during the wait, so JavaScript was running. Sizes reach it only when the main thread is free. The scrolls and "the system made its columns one" came in the same burst as the rows |
| **The app's own rows are the likely work** (inferred, not profiled) | On a Mac each note is a text view, so that part of it can be selected (`selectable.tsx`). The same wait, 1.35 s, is there as the ticket is first opened, with no columns changing |
| **It made far more rows than it needed** (from React Native's code) | While no sizes arrive, React Native keeps adding ten rows at a time, to the end of the list. All 55 or so were made, where the place needs about 20 |

What is left of the 3.0 s at 700 is probably UIKit folding its columns, which isn't the app's.

## What changed (`kept-list.tsx`)

- A list that is given a place keeps it until the rows up to it are drawn and it has been put there, with no time limit. A finger's scroll, the app sending it elsewhere,
  or the row being gone ends that.
- It is out of sight until then. On a Mac as slow as that run, the Activity is blank for that long, where it used to show the newest notes.
- Until then a ticket's Activity and the chat make only the rows up to the place. That should shorten the wait; the next Mac run says by how much.
  Where the row that was read has moved or gone, they make all of them: the row that stands for it is further on, and the list would have stayed out of sight for good.
- If its height changes while it is being put back, it is put back again at once, and not 0.6 s later.

| Earlier change | Now |
|---|---|
| ov-2335: out of sight for at most 0.6 s | Replaced by the above |
| ov-2341: a scroll that no finger made in the last second is undone | Kept. The Mac run has no such scroll, but each workspace's own place relies on it since ov-2246 |
| ov-2341: a note with little on show keeps its points | Kept. It fixed 760 wide, which that run reads right |
| ov-2341: the list's log | Kept, with two lines added |

## Checks

`nav-walk.mjs` has the Mac's pattern: the first rows at once, and the others 3 s later.

| | Without the change | With it |
|---|---|---|
| The 9 sizes whose turn makes the list again | All 9 go to the newest notes | All 9 read from the same note |
| `iphone` and `iphone-turned` | Pass | Pass |

Those two have one column both ways, so the list is never made again and there is nothing to lose: they can't fail for this.

## What the next Mac run's log says

| Lines after `given` | What it means |
|---|---|
| `its rows`, `put`, then `no longer due, how it is there` | It works. From `made` to there is the wait |
| `rows made, so 20` soon, and `its rows` long after | The main thread is the slow part, as said above |
| `rows made` itself is late | JavaScript is the slow part, and the cause above is wrong |
| `no longer due` with another `how` | The place was given up, and that says why |
| No `no longer due` | The rows never came, and the list is still out of sight |

## After the rebase onto ov-2246

- ov-2246's places for each workspace and this ticket's waiting are both in the list. A place kept over a switch of workspace isn't waited for: its first row shows at once, as ov-2246 has it.
- Undoing the system's scroll in lists had been taken out here, and is back: ov-2246's test in Chrome (`spaces.tsx`) fails without it. So is that case in `nav-walk.mjs`.
- "A ticket read half-way" passes at all 11 sizes on the split view's stand-in and on our own columns. With main's `kept-list.tsx` the 9 sizes above fail, each at the late rows.

| Still failing | The same without this change |
|---|---|
| That walk in Android's look, on an iPhone on its side: no numbered line shows | Recorded on main by ov-2246 |
| "The strip swiped sideways and held" on the split view's stand-in, 6 sizes | Yes, run with main's list |
| The 19 tests of `sign.test.mjs` and `sign-proof.test.mjs`, on this computer | Recorded on main by ov-2246 |
