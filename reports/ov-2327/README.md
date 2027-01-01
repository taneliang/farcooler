# ov-2327: the chat and a tap, on Android

**The fix has not run on an emulator or a phone.** This computer has no Android SDK. The causes come from the logs of Native runs
53085040581 and 53095801718, and from react-native-screens' source. The next Native run has to show that the walk passes.

## Causes

| What the walk said | Cause | Whose |
|---|---|---|
| A tap gives 0 frames | `android-emulator.sh` turns the phone's animations off. The app then has the chat simply there, as it should | The walk's |
| The phone's chat never opens by a tap, and `parts: tabs` is lost | The strip was behind the system's tab bar, so the walk's tap went to Android's Home button. Both logs have the launcher in front | **The app's** |
| On the tablet, "back from the Board, the thread moved" (first run) | The walk compared the words of the page behind the chat too: first Needs you, then the Board | The walk's |
| `adb: device 'emulator-5560' not found` (second run, tablet) | The emulator was gone at the walk's last step, which threw and took every result with it | The emulator's |

**The strip is the one that matters.** On an Android phone nobody could see it or press it. react-native-screens draws Android's tab bar
over the page, and the strip, at the page's foot, left it no room. iOS before 26 had that room already. The tablet's bar is ours, at the
side, so there the strip worked and its slides passed. The end of each list was behind the bar in the same way.

## What changed

- **App, Android only:** the strip keeps clear of the system's tab bar (`src/wiring/strip.tsx`). iPhone and Mac are as they were.
- **Walk:** the phone's animations are on for the slide's two checks. A tap that gives no frame now fails.
- **Walk:** a strip behind the tab bar fails at once and says so, where it took two minutes to say something else.
- **Walk:** only what is in the chat is compared.
- **Walk:** a check that adb loses is tried once more from its start and named, in the log, `parts-<form>.json` (`lost`) and the run's
  summary. Lost twice, it fails and says that it was the emulator. A tap that does nothing is never put down to the emulator.

## What the emulator can't show

Its dropped frames say nothing about a phone's. It draws with the computer's processor and has no display to be on time for: 16 to 18
missed of about 20 is what that costs, and the Board's lists were 82 to 99% late in the same runs. So missed frames are still printed and
judge nothing. There was no limit on them, and none was added or raised. Whether the slide is smooth on Android needs a real phone.
