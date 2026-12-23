# ov-2025: one frame, with the orchestrator docked from 744 px

The frame is now one React Native component,
`services/native/src/shared/Frame.tsx`. The app draws it natively and the web
client draws it through react-native-web. Both take their widths from one table,
`services/glacier-core/src/select/layout.ts`.

**iOS is unproven.** Nothing here has been seen on an iOS Simulator or a device:
every "app" picture and check is the app's React Native tree in Chromium. The
manager moved the Simulator captures to ov-2060 (Dec 22), so this ticket can
land without them. The project's visual review has not run; it is the design
step that follows the code review.

## The bands

| Window | Navigation | Orchestrator |
|---|---|---|
| under 744 px | tabs at the foot | full screen, from Home |
| 560 px and wider, under 480 tall (a phone on its side) | 72 px rail, with Home in it | full screen; docked from 744 |
| 744 to 951 | rail | docked, 340 px |
| 952 to 1099 | rail | docked, 360 px |
| 1100 to 1279 | rail | docked, 400 px |
| 1280 and up | the full 232 px sidebar, in the app too | docked, 456 px |

Rows are 48 px where the page itself is under 560 px, 44 under a finger, and 36
with a mouse. On a tablet the web's Board rows used to be 44 px in 36 px slots,
so they overlapped; they no longer do.

## Acceptance

| Item | State |
|---|---|
| 1. Bands, height rule and 44 px rows in one component | Met |
| 2. Docked from 744 on every screen, full screen under it; rotation keeps the conversation and its scroll | Met on the web and in the app's React Native tree in Chromium. Turning has not been seen on iOS, only in Chromium |
| 3. Captures at 390, 744, 1024 and 1280, light and dark | Web: met. App: taken through react-native-web. **iOS Simulator: not taken; moved to ov-2060** |
| 3. The visual review passes | **Not yet run.** The engine's `design` step runs after the code review passes, so it has not run. A separate reviewer used its brief on these captures: the web passed, the app failed on one point, since fixed (below). The fix was not reviewed again |
| 4. ov-1959 and ov-1976 closed as replaced | The manager had closed both, and ov-2038, before this work |

## What was checked

- **Rotation, web** (`frame-part.mjs`): 744 × 1133 to landscape and back, to a
  phone and back. The same list element, the same line at its top, the draft
  kept.
- **Rotation, app** (`shell-shots.mjs`): the same on the native list. With the
  place-keeping switched off, this check fails.
- **ov-2038** (`frame-part.mjs`): at 834 × 1194 by touch, with the orchestrator
  open over the page, tapping Board opens it, and tapping a ticket opens that
  ticket. The orchestrator is out of the way each time.
  The same flow, by mouse, passes on the built client against the workday runner
  (`workday-steps.mjs`, `sheetGivesWay`).
- **The app on a real runner** (`pane-shots.mjs`, the workday core): docked at
  744, 1133, 1280 and 1376, full screen at 390, and a message's refusal kept
  across the turns.
- **Speed:** switching back to Needs you costs 14.4 ms of main-thread CPU, 13.9
  before (median of 9 each), under ov-1754's 16. The Board's is 8.9. The whole
  performance budget passes.

- **Other walks:** the web's page, daemon and runner walks for chat, tickets and
  Needs you, joining a runner, and reconnecting as CI runs it (Chromium). Not
  run: reconnect's `engines` and `runner` stages, join's `daemon` and `runner`,
  and device's `daemon` and `runner`. I also ran reconnect's sleep part in
  WebKit, which CI doesn't: it failed on WebKit console errors from
  `/api/relay/rtc/open`. I didn't check whether main does the same.

## Found while looking at the captures

- At 594 × 368 the rail was taller than the window, so Settings could not be
  reached. It scrolls now.
- Beside the pane at 744, a failed landing's reason squeezed its title to 60 px.
  In a list under 380 px the reason now waits until the row is opened. This also
  applies to phones narrower than 380 px. The fifth round widened this.
- The app's web export drew Needs you half in the web's style, without its
  stylesheet. It now draws as the app does.

## The second round

The review sent this back because the app drew the rail at 1280 px. It now draws
the 232 px sidebar, and `shell-shots.mjs` asserts it. Also fixed:

- "Needs you" in bold filled the rail from edge to edge. The lit item is no
  longer bold, and larger text wraps.
- The orchestrator's head was 8 px shorter than the page's. It now takes the
  height the platform's header reports.
- The page's header was off the palette in dark.
- `ios-shell-shots.sh` would have failed on its first line on a Mac. It now runs
  through with stand-ins for `xcrun`, `sips` and `PlistBuddy`, which shows its
  logic but not that a Simulator does what it asks.

A separate reviewer then worked from `reports/ov-1921/design-brief.txt`:

| Finding | State |
|---|---|
| App: Needs you had no count in the navigation (the one failure) | Fixed, asserted at every width |
| App: the rail's label had 3 px each side | Fixed: 5 px |
| App: a two-line title sat close to its card's top | Fixed: 8 px |
| App: the page's title and "Orchestrator" are in different fonts, 2 px apart | Open. It may be the web export only; look on the Simulator, and at whether iOS centers the page's title |
| Web: the frame check's page has a bare text box, not the real composer | Not a product fault; the web captures don't show the composer |
| Web: "Landed today" checks are teal in some captures, green in others | Not traced; perhaps caught mid-fade |

It did not open the `web-594` and `runner` captures.

## The third round

The review found that Plan had lost its Reorder button from 744 to 999 px with
the orchestrator docked, which is how it now starts. The frame told each page
only that it was narrow, and Plan read that as being on a phone. The frame now
says the two apart (`PageAt` in `Shell.tsx`): `narrow` gives a phone's rows,
`phone` takes Reorder away.

- Reorder is there from 744 px, docked or folded, and 44 px tall under a finger.
- `plan-part.mjs` checks it by touch at 744 and 834. Both checks fail with the
  old behavior put back.
- **From 681 to 743 px Reorder is gone,** where it was there before this ticket.
  Those widths are now a phone's layout, with tabs and a full-screen
  orchestrator.
- An open ticket beside the pane at 744 to 999 px has a phone's head: a Back
  arrow in place of the "Board" link. That is deliberate, since the page is as
  narrow as 324 px, and Back still leads out of the ticket.

The review's other point, the iOS Simulator captures, is now ov-2060's.

## The fourth round

The third round renamed the Board's `phone` prop to `narrow` and missed the app's
"Board (Glacier)" screen, which draws the web's Board in a DOM component. The
native type check failed, and that screen lost its phone rows.

- The app now passes `narrow` from the page's real width, by `narrowPage`. The
  screen used to draw phone rows at every width; at 1000 px and up it now draws
  a tablet's, as the web does.
- Turning the window redraws that Board instead of starting it again, so it
  keeps its tab.
- `shell-shots.mjs` checks both at 390, 744, 1024 and 1133 px, in Chromium.
- The type checks of `services/native` and `services/web` both pass, as do all
  47 native tests.

## The fifth round

The design review found two places on the web where the docked orchestrator cut
off text a person needs.

- **Needs you:** the open item's title now wraps and its line grows, as in the
  app, also with Reply open. Closed rows keep one line. `needs-part.mjs` checks
  this at 390, 744, 768 (light and dark) and 1024 px.
- **Landings:** a Failed row's reason now waits until the row is opened wherever
  the page has a phone's rows beside the orchestrator, not only under 380 px.
  `landings-part.mjs` checks 744, 820, 834 and 951 px. The title still ends in
  an ellipsis at 820 and 834, beside Retry and the menu.
- A phone of 380 px or more still shows the reason in the closed row (ov-2018),
  so the rule goes by the docked orchestrator, not by a larger width.

| Needs you, 768 | Reply open, 768 | Landings, 820 |
|---|---|---|
| ![](shots/web-768-needs-light.png) | ![](shots/web-768-reply-dark.png) | ![](shots/web-820-landings-light.png) |

## The sixth round

The fifth round's wrap made the open item's title line 16 px too tall when the
title fits on one line: 52 px with a mouse and 64 on a phone, which pushed every
row under it down. That was a change to the desktop web client at 1280, and this
report didn't say so.

- The line's padding now counts inside its height. One line of title is as tall
  as a closed row again: 36 px, 44 under a finger, 48 on a phone's rows. Only a
  wrapped title grows it.
- `needs-part.mjs` checks this at 390, 1024 and 1280 px, light and dark, and at
  1024 by touch, also with Reply open. It failed before the fix.
- The two 768 px Needs you captures above were taken again.

## The seventh round

When the open item's title wrapped, its glyph, ticket id and age were centered
on the whole title, 10 px below its first line for a two-line title.

- They now sit on the first line, as does the note (`+1,140 −612`). A one-line
  title looks as it did, at 36, 44 and 48 px.
- `needs-part.mjs` checks each part against the title's first line at 390, 768,
  1024 and 1280 px, light and dark, at 744 in light, and at 1024 by touch, also
  with Reply open. It failed before the fix, by 10 px. ov-1760 takes no
  reply, so the Reply check gives ov-1747 a longer title.
- The 768 px captures above were taken again.
- The app centers these parts the same way in its own styles
  (`services/native/src/shared/Needs.tsx`, `line`). The review was about the web
  and found no problem in the app, so that is unchanged.

| ov-1760, 1024 | Reply open on a long title, 390 |
|---|---|
| ![](shots/web-1024-needs-wrapped-light.png) | ![](shots/web-390-reply-wrapped-dark.png) |

## The eighth round

On a ticket's Changes tab, the file list and the diff stayed side by side beside
the docked orchestrator, which left the diff 120 px at 768. The rule that stacks
them went by the window's width (680 px), not the page's.

- The files now sit above the diff wherever the page has a phone's rows: under
  744 px, and from 744 to 999 with the orchestrator docked. The diff then has
  the page's full width, 316 px at 768. With the orchestrator folded, the two
  columns stay.
- **From 681 to 743 px the files are now above the diff too,** where they were
  beside it before. Those widths are a phone's layout since this ticket.
- `ticket-glacier-part.mjs` checks 390, 744, 768, 834, 951, 1024 and 1280 px,
  light and dark, and that a short line of code stays on one line. It failed
  before the fix, at 744. It doesn't check the folded case.

| Changes, 768 | Changes, 768, dark |
|---|---|
| ![](shots/web-768-changes-light.png) | ![](shots/web-768-changes-dark.png) |

## The ninth round: rebased onto main

Main had retired the old Terminals view (ov-1760), given a terminal its own page
and locked the app's DOM pages (ov-2046).

- A terminal's page beside the docked orchestrator takes a phone's head from the
  page's width, as an open ticket's does.
- The eighth commit also kept a hidden question card from holding the window's
  one filled button. Main removed the button that gave way to it, so that part
  and its test are gone. A hidden orchestrator still doesn't take down its
  notification.
- In the app's web export, "Board (Glacier)" was blank: the lock packs a DOM
  component's props for a page inside a web view, and the export has none. The
  component now gets its props as they are there. On devices the lock is
  unchanged. `shell-shots.mjs` failed on this before the fix.

## The tenth round: rebased again, onto ov-2045 and ov-2032

- The app keeps both the frame and ov-2045's question before it connects to a
  runner. The pane says "Local runner at ..." above its thread.
- On a phone launched by an orchestrator link, saying yes to a runner would have
  opened the orchestrator over that runner's screen again. The launch link now
  counts only until a runner is connected. No check covers this.
- The design review's alignment point is the seventh round's fix; its checks
  pass on the new base.
- The wasm core could be built this time, so the ticket's page walks ran, beside
  the docked orchestrator too, and so did the workday on real runners.

## Choices

- **456 px starts at 1280, not 1376,** so the desktop web client is unchanged
  there: page 584, pane 456.
- **From 744 to 1099 px the pane now starts docked.** It used to start folded.
  A person who folded it keeps it folded.
- **The conversation inside the web's pane is still the web's own.** It has file
  attachments, keyboard control and writer state that the native pane lacks. The
  frame around it is shared.
- **The app has a tab bar or rail in words, without icons.** Icons need a native
  module; without one, this ships as an over-the-air update. Changing tab starts
  that page afresh.
- **The orchestrator is no longer a screen of the app's stack.** It is the
  frame's pane, so turning the device can't rebuild it. Its link still opens it.
- **The stand-in runner has an orchestrator with 48 lines,** so the pane can be
  drawn and turned without a real runner.

## Not shown

- **iOS Simulator (ov-2060).** Once this branch is on GitHub, with a login that can start
  workflows: `gh workflow run native.yml --ref <branch> -f shell_shots=true`,
  then take `shell-shots` from the run's `ios-simulator` artifact. Or on a Mac:
  `services/native/scripts/ios-shell-shots.sh <test build's .app> <folder>`.
  It takes 24 pictures, light and dark: an iPhone, an iPad mini (744), and a
  13-inch iPad upright (1024) and on its side (1366 or 1376, the sidebar's band).
  `simctl` can't turn a device, so the last is a copy of the app that allows only
  landscape. That trick is untried: check those pictures show the sidebar.
- **Android,** and the pane on a device: ov-2031.

## Captures

| | Light | Dark |
|---|---|---|
| Web 390 | ![](shots/web-390-light.png) | ![](shots/web-390-dark.png) |
| Web 744 | ![](shots/web-744-light.png) | ![](shots/web-744-dark.png) |
| Web 744, Plan | ![](shots/web-744-plan-light.png) | ![](shots/web-744-plan-dark.png) |
| Web 1024 | ![](shots/web-1024-light.png) | ![](shots/web-1024-dark.png) |
| Web 1280 | ![](shots/web-1280-light.png) | ![](shots/web-1280-dark.png) |
| App 390 | ![](shots/app-390-needs-light.png) | ![](shots/app-390-needs-dark.png) |
| App 390, orchestrator | ![](shots/app-390-orchestrator-light.png) | ![](shots/app-390-orchestrator-dark.png) |
| App 744 | ![](shots/app-744-needs-light.png) | ![](shots/app-744-needs-dark.png) |
| App 1024 | ![](shots/app-1024-needs-light.png) | ![](shots/app-1024-needs-dark.png) |
| App 1280 | ![](shots/app-1280-needs-light.png) | ![](shots/app-1280-needs-dark.png) |
| App 1280, Board | ![](shots/app-1280-board-light.png) | ![](shots/app-1280-board-dark.png) |

"App" is the app's React Native tree through react-native-web in Chromium, not a
device.

| A phone on its side, web | The app on a real runner |
|---|---|
| ![](shots/web-594-needs.png) | ![](shots/runner-744-upright.png) |
| ![](shots/web-594-landings.png) | ![](shots/runner-1133-landscape.png) |
