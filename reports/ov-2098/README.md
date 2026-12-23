# ov-2098: the app fills iPhone Duo

**Nothing here has run on a Mac, a Simulator or an iPhone Duo.** No Xcode 27
build of this app exists yet. What is shown is the layout, in unit tests and in
the app's own React Native tree in Chromium at the Duo's sizes. The first live
build has to confirm the rest.

| Acceptance item | State |
|---|---|
| Builds use Xcode 27 with the iOS 27.1 SDK, with Expo 58 and React Native 0.88 building cleanly | Switched. **Not built yet.** No blocker found |
| Nothing sizes from the main screen; folding keeps the page, the place and typed words | Yes in our code. Keeping them is shown in Chromium, not on iOS |
| A layout for the inner display, both ways up, with uneven safe areas; unit tests name their source | Done |
| The screenshot tool covers iPhone Duo | Added and run on stand-ins. It may not be able to turn the Duo, and can't fold it |
| The security review passes | It is the engine's step and hasn't run. What it needs is below |

## The build

- `testflight.yml` (build, sign) and `native.yml` (Simulator, screenshots) now
  run on `xcode-27`. Its default is Xcode 27.1 with the iOS 27.1 SDK, and it has
  an "iPhone Duo" Simulator ([image list](https://github.com/actions/runner-images/blob/main/images/macos/xcode-27-arm64-Readme.md), Dec 16).
  `macos-latest` still stops at Xcode 26.6.
- `services/native/scripts/ios-sdk.sh` fails either build in its first seconds
  if the SDK is older than 27.1. Per [Apple](https://developer.apple.com/iphone-duo/prepare),
  an iOS 26 SDK app sits in the middle of the display, a 27.0 one stops short of
  the status bar, and a 27.1 one has all of it.
- An app built with the iOS 27 SDK must use UIKit scenes or it won't launch.
  `expo prebuild` on this branch writes them (`SceneDelegate.swift` and the scene
  manifest), and `UIRequiresFullScreen` is false.
- Expo's own SDK 58 build image is on Xcode 27.1. I found no reported build
  failure, but didn't read every issue. If the build does fail, the smallest way
  past is to put the two build jobs back on `macos-latest` and drop the SDK step;
  the layout still works, inside the smaller window.

## Sizes

| Display | Points | From |
|---|---|---|
| Inner | 669 × 951 | [App Store Connect's screenshot sizes](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/), 2007 × 2853 at 3x; [iosref.com](https://iosref.com/res) agrees |
| Outer | 466 × 678 | the same, 1398 × 2034 at 3x |

- The ticket's 626 × 890 is a third-party figure that these contradict.
- [Safari](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/) has 382
  of the outer display's 466 points, so the system keeps an 84-point column at one
  side. No page gives the inner display's, so the tests try none to 100, on
  either side.

## The layout

| Window | Navigation | Orchestrator |
|---|---|---|
| Open, upright | tabs at the foot | docked beside the page, 300 wide, or 280 beside a system column |
| Open, on its side | rail | docked, 340 wide |
| Folded, or half in Split View | tabs (a rail on its side) | full screen, one tap away |

- **Choice: side by side when upright, not stacked.** With the keyboard up, a
  stacked orchestrator would keep almost no height.
- **Choice: the app only.** The web at that size is unchanged. An Android tablet or
  an iPad split that is 620 to 743 wide and at least 744 tall also gets the
  upright layout.
- A column on one side is taken off the width before the layout is picked. Equal
  insets, as on a turned iPhone, are not, so no iPhone or full-screen iPad layout moved.
- Each box leaves only its own side's inset. Dialogs, menus and the tabs do too.
- On iOS the size comes from the app's root view together with its insets.
- Beside the rail, a page now also ends above the home indicator, on iPads too.
  Before, a ticket's message box could sit under it.

`shots/` has each of these, drawn in Chromium with an 84-point column.

## What was checked

- `services/native/test/layout.test.mjs`: every size and column above, and that
  iPhone and iPad layouts are the same as before.
- `shell-shots.mjs`, every size, light and dark. Its new Duo walk folds, opens, turns and
  halves the window: no words, field or button is under the column, and the ticket,
  both typed messages and the conversation stay. With the insets ignored it fails.
- The screenshot tool's stand-in test with Swift 6.2.3, now with a Duo, and with a
  Duo that won't turn. These stand-ins say nothing about iOS.
- The native tests and type checks, the web's shell tests, `ci-secrets-lint.py`,
  `ci-macos-capacity.py` and `proto-lint.py`. `actionlint` isn't on this machine.

## For the security review

In `testflight.yml` only the two Mac jobs' image changed, plus the SDK check in
the build job, which holds no secret. The sign job's steps, `release`
environment, owner-only condition and permissions are as they were. `xcode-27`
is GitHub's own hosted image, and `canary-mac.yml` already signs on it.

## For the first live build

1. Run Native by hand with `shell_shots` on. It is the first Xcode 27 build, and it
   holds no key. Then upload to TestFlight.
2. On the Duo, look at the page's header. Apple says bars become vertical with this
   SDK; whether that reaches a header that is only part of the window is unknown.
3. Fold it while typing to the orchestrator. The page shows, and the words are
   still under Home.

The Duo's Simulator is reported to ignore a test that turns it (forum thread
[854490](https://developer.apple.com/forums/thread/854490), read only through a
search summary). Then the tool takes 6 pictures and not 12, says so, and its turn
checks fail. I found no command that folds it.
