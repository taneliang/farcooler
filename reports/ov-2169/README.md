# ov-2169: every list keeps its place

Native run 51703244261 was red on 3756daeea: back from the orchestrator, Needs you was at its first row on iOS's rules.

**In short**

- **Every list in the app is now one shared piece**, `KeptList`. It finds out when it shows again and goes back to its row.
- **A list that isn't that piece fails a test.**
- **The landing check now runs the test** for any change to the app's source.
- **Not run on a phone, a Simulator or an emulator.** The next Native run's UI test covers the conversation on a Simulator. No device test switches tabs with Needs you, the Board or Landings scrolled.

## The cause

ov-2168 gave the orchestrator's conversation and a ticket's Activity code that puts them back. Needs you, the Board and
Landings had none. The browser the test runs in put those three back by itself, so nothing showed that.

What moved Needs you was the test's own stand-in for iOS. To take the hidden conversation's scroll, it showed that pane for
a moment, beside the page. The page was then 0 wide. ov-2092's rows are cards that clip what is in them, so at that width
they had no height, and the browser cut the list's scroll to 0.

So the red run is not proof that an iPhone lost Needs you's place. It is proof that nothing in the app would have put it back.

## What changed

- **`src/screens/kept-list.tsx`** has what ov-2168 wrote for two lists, for all five. It names the row at the top of the view when the
  list is hidden, and scrolls to that row when it shows. Rows that arrived over it don't move it. If the row has gone, the
  next one stands for it. A list at its start stays there, so what is new is seen.
- **`test/kept-list.test.mjs`** reads the app's source. It fails for React Native's lists, the system's and the common packages', however they
  are imported, and for a scroll view in a file that isn't named there as a page or a sheet.
- **The stand-in is harsher.** On iOS every hidden list now comes back at its start, not only the conversation. It no longer squeezes the page.
- **The test is stricter.** Its old steps and expected rows are unchanged. New steps put rows over the ones being read on Needs you, the Board and
  Landings, then visit each twice.
- **Two fixes to the test's timing**, since landings now wait on it. It waits for the Rename dialog, which came late in one
  run here, and four browsers share the runs. It takes 42 s, where it took 72 to 82.

With the put-back switched off, the test sees all five lists lose their place on iOS's rules, and all but the ticket on Android's.

## Why the landing check didn't stop ov-2092

**It ran none of the app's tests.** Only Native did, after landing.

| Dec 24 | |
|---|---|
| 15:05 | ov-2092 is built and its tests pass, on a base without ov-2168 |
| 15:48 | ov-2168 lands, with the test that scrolls these lists |
| 17:31 | ov-2092 lands on top of it. The two meet for the first time, and no check runs that test |

Now `scripts/landing_policy.py` adds `tab-frame.test.mjs` and `kept-list.test.mjs` for any change under `services/native/src` or
`services/glacier-core/src`, and to the tests' own files. `landing-policy-test.py` replays ov-2092's files through it.

- **All of the source counts, not a list of screens:** a new file is what this has to catch.
- **It costs about a minute**, with the install, beside the builds. It doesn't run before a review.
- **A machine without Chrome fails it.** It isn't skipped there.
- **The app's other tests still run only after landing.** One of those can turn main red the same way.
