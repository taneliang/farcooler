# ov-2341: crossing from two columns to one keeps the note being read

**The second cause below was not the Mac's: run 53183716963 shows none of it. [ov-2351](../ov-2351/README.md) has the cause, and replaces the table of log lines. The change for the second cause stays.**

**Changed, and measured in Chrome. Not run on a Mac, so the cause of the jump to note 55 is not proven.** The next Mac run names it: its walk now prints
what the ticket's list heard and did at each step. Agents have no GitHub login that works, so that run is the manager's to start, from this commit:

```
gh workflow run native.yml --ref ov-2341-keep-place-collapse -f mac=true
```

## Two faults in run 53157145850

| | 37 became 36, at 760 wide | 36 became 55, at 700 wide |
|---|---|---|
| Cause | **Found.** A note has 35 points of room and its time under its words. With only that at the top of the view, the list kept the same *share* of the note. Narrower, the note is taller, so its words came back into view | **Likely, not proven.** UIKit resizes its views before the app hears of the new width. If it scrolls the list as it does, the app took that for the person's scroll, and that was the place it kept |
| Seen in Chrome before | 5 of 64 readings at the walk's four widths were one note off | With a scroll to the start put in just before the resize, the ticket is at its newest for good, at all 11 sizes of `nav-walk`. That is the Mac's pattern |
| Now | 0 of 64 | It reads on from the same note at all 11 sizes, on the system's columns' stand-in and on ours |
| The change | A row in an upside-down list (the Activity and the chat) with under 48 points on show keeps those points (`kept-place.ts`) | A scroll that no finger made, in the second before the list changes width or is taken down, doesn't move the place (`kept-list.tsx`) |

**What the second change costs:** someone who scrolls by wheel or key and resizes within a second is put back to where they were a second before. A finger's scroll always counts.

## What the next Mac run says

After each step that reads the ticket, the walk prints `columns: 700 wide, the ticket's list:` and its lines in order, with the app's own time.

| Lines at `700 wide` | What it means |
|---|---|
| `scrolled, y 0 (or so), by the system or a wheel`, then `undone`, `taken down, line <the note>`, `given` | **The likely cause is the cause**, and the change handles it |
| The same scroll, no `undone`, and `taken down, line rest` or a newer note | It is the cause, but came more than a second before. The times say by how much: `STOOD_MS` is too short |
| `scrolled, by a finger`, then `taken down` at the newest | UIKit reports its own scroll as a drag. The change doesn't cover that |
| `taken down, line <the note>`, and no `given` | The place was kept and not picked up: the page that came is another one, or came over a second later (`left-at.ts`) |
| `given`, then `put` with the right `line`, and later `scrolled` stays near 0 | The new list doesn't go where it is put. `last` is how far it could go |
| `given`, then `sent` | The app itself sent the list to its newest line (`useNewest`) |
| `the system made its columns one` before `window, columns 1` | UIKit folded the columns before the app asked it to. After it is the order we expect |

`into` and `of` on a `put` are the points of that note on show, and its height. If 760 wide is still a note off, those two say whether it is the first fault.

## What ov-2335 added

| | |
|---|---|
| Taken out | The log of a press of the tab on show, and the walk's line about it. It never came |
| Kept: the ticket doesn't hear that press | It was a fault of its own: a person's press of the tab took the open ticket to its newest note, and `docs/app-navigation.md` says "The item stays" |
| Kept: a list made again is out of sight until it is at its place | Without it, it was drawn at its newest for about 100 ms and then jumped |
| Kept: the walk's steps at 760 wide, with the sidebar, and with the list dragged | They are this ticket's checks |

## Checks here

- `nav-walk.mjs`: all 1298 actions on the stand-in for the system's split view, and 671 on our own columns (the walks that read, turn or fold). It now has the system's scroll before each new
  shape, and fails at every size without the change.
- At 1280, 760, 700, 1280 and 600 wide, from 16 places in a long ticket, by the Mac walk's own rule for the first note: 64 of 64 the same, with and without that scroll.
- These tests pass, and so do the types: `kept-list`, `kept-list-page`, `tab-frame`, `mac`, `mac-hands`, `split-view` (one skipped here), `page-place`, `mac-place`, `list-place`,
  `board-list`, `system-bars`, `system-split`, `navigation` and `test-build`. The rest of the native tests were not run.
- No Swift changed. The list's log is in test builds only.
- Not covered: a ticket's Brief keeps its place by other code (`useLeftScroll`), which the same scroll could move. The Mac's walk reads only the Activity.
