# ov-2025: one frame, with the orchestrator docked from 744 px

The frame is now one React Native component,
`services/native/src/shared/Frame.tsx`. The app draws it natively and the web
client draws it through react-native-web. Both take their widths from one table,
`services/glacier-core/src/select/layout.ts`.

**One part of the acceptance is not met: the iOS Simulator screenshots.** This
machine has no macOS, no Mac was online, and there was no GitHub login to start
CI's. The script and an opt-in CI step are here but have never run on a Mac (see
"Not shown").

## The bands

| Window | Navigation | Orchestrator |
|---|---|---|
| under 744 px | tabs at the foot | full screen, from Home |
| 560 px and wider, under 480 tall (a phone on its side) | 72 px rail, with Home in it | full screen; docked from 744 |
| 744 to 951 | rail | docked, 340 px |
| 952 to 1099 | rail | docked, 360 px |
| 1100 to 1279 | rail | docked, 400 px |
| 1280 and up | the full 232 px sidebar | docked, 456 px |

Rows are 48 px where the page itself is under 560 px, 44 under a finger, and 36
with a mouse. On a tablet the web's Board rows used to be 44 px in 36 px slots,
so they overlapped; they no longer do.

## Acceptance

| Item | State |
|---|---|
| 1. Bands, height rule and 44 px rows in one component | Met |
| 2. Docked from 744 on every screen, full screen under it; rotation keeps the conversation and its scroll | Met on the web and in the app's React Native tree in Chromium. Not seen on a device |
| 3. Captures at 390, 744, 1024 and 1280, light and dark | Web: met. App: taken through react-native-web. **iOS Simulator: not taken** |
| 3. The visual review passes | I looked at the captures and fixed what I found (below). The project's own visual review has not run |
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
  applies to phones narrower than 380 px.
- The app's web export drew Needs you half in the web's style, without its
  stylesheet. It now draws as the app does.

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

- **iOS Simulator.** On a Mac:
  `services/native/scripts/ios-shell-shots.sh <test build's .app> <folder>`. Or
  run the Native workflow by hand with `shell_shots` on, about 10 more minutes.
  It covers an iPhone, an iPad mini (744) and a 13-inch iPad, upright, light and
  dark. It doesn't turn them.
- **Android,** and the pane on a device: ov-2031.

## Captures

| | Light | Dark |
|---|---|---|
| Web 390 | ![](shots/web-390-light.png) | ![](shots/web-390-dark.png) |
| Web 744 | ![](shots/web-744-light.png) | ![](shots/web-744-dark.png) |
| Web 1024 | ![](shots/web-1024-light.png) | ![](shots/web-1024-dark.png) |
| Web 1280 | ![](shots/web-1280-light.png) | ![](shots/web-1280-dark.png) |
| App 390 | ![](shots/app-390-needs-light.png) | ![](shots/app-390-needs-dark.png) |
| App 390, orchestrator | ![](shots/app-390-orchestrator-light.png) | ![](shots/app-390-orchestrator-dark.png) |
| App 744 | ![](shots/app-744-needs-light.png) | ![](shots/app-744-needs-dark.png) |
| App 1024 | ![](shots/app-1024-needs-light.png) | ![](shots/app-1024-needs-dark.png) |
| App 1280 | ![](shots/app-1280-needs-light.png) | ![](shots/app-1280-needs-dark.png) |

"App" is the app's React Native tree through react-native-web in Chromium, not a
device.

| A phone on its side, web | The app on a real runner |
|---|---|
| ![](shots/web-594-needs.png) | ![](shots/runner-744-upright.png) |
| ![](shots/web-594-landings.png) | ![](shots/runner-1133-landscape.png) |
