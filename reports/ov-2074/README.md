# ov-2074: the Plan is one React Native screen

## The switch to the Plan, DOM screen and React Native screen

`plan-paint.mjs` (headless Chromium, the web harness, 400 tickets in Next, main-thread CPU, 15 fresh pages a side,
interleaved, on a shared Linux host at load 6):

| ms | DOM (before) | React Native (after) | ov-1754's limit |
|---|---|---|---|
| first switch | 14.3 | 16.5 | 50 |
| switched back | 9.9 | 10.5 (most 11.7) | 16 |

These are web numbers. They say nothing about a phone.

## What only a phone can show

- The native list scrolling a long Next, and keeping its place across a reorder.
- The Move buttons under a thumb, and whether their haptic and pressed states read right.
- The keyboard coming up over an initiative's Next field, and the field staying in view.
- VoiceOver and TalkBack: the Move buttons' names, and where focus goes after a move.
- The largest text sizes, and the navigation bar's large title over this list.

No Mac or phone run was made.
