# ov-2362: a ticket's question and its Activity are one page

**Not seen on a device or a Mac yet.** This was written on Linux. It was measured in the app's web export, in Chromium, with
a question as long as ov-2332's (9,700 characters) and the connection lost. iOS's own keyboard move, sticky header and
pull back at the ends are for a device.

![The open Duo on its side: opened, all of it read, and the Activity](shots/01-duo-side.jpg)
![Folded, and Needs you with one group](shots/02-duo-folded-and-one-group.jpg)

## What changed

- **One page:** the question, the state line, the tabs and the Activity scroll together. The tabs stay at the top.
- **Newest 20 lines first**, oldest at the top, then *Show earlier activity*. Loading older ones by itself would push the
  question away from whoever scrolls up to it. A ticket with nothing over its tabs is as it was.
- **Answers:** while their own place is further down, they are at the page's foot too, off and with the reason while the
  connection is lost. They leave once passed, and where they would leave too little to read (the largest text).
- **Long questions** show about ten lines, then *Read all*. Questions with no ticket do too.
- **Needs you:** the workspace's name was covered only where the rows are all of one group, which has no heading.

## The Activity's height, scrolled to, with the connection's card shown

| | Page | Activity | |
|---|---|---|---|
| Duo open, on its side | 568 | 452 | 80% |
| Duo open, upright | 769 | 653 | 85% |
| Duo folded | 458 | 268 | 59% |
| iPhone | 579 | 389 | 67% |
| iPad, upright / on its side | 1056 / 696 | 940 / 580 | 89% / 83% |
| Mac, 1440 / 760 wide | 820 / 620 | 704 / 504 | 86% / 81% |

`node scripts/question-page.mjs DIR --out SHOTS`, in `services/native`, checks all of this again on an export.

## Look at on a device

- Replying in a question on a phone: the page gets shorter for the keyboard here, where elsewhere UIKit moves it.
- At the largest text on a phone, the connection's card alone fills the page. It did before, and is not changed here.
