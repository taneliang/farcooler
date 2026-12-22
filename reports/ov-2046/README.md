# ov-2046: DOM pages are locked down (N-4)

Script in one of the app's DOM pages can no longer load anything, leave its page, or have another page's messages acted
on. **None of this has run on a device or an emulator yet.** `native.yml`'s Page lock step tries it on an Android
emulator, and has only been shown against a stand-in phone. ov-2065 reads its first live run on main, and ov-2022 waits
for that.

| # | Acceptance | State |
|---|---|---|
| 1 | One wrapper, and a test for any way round it | Done, tested |
| 2 | Navigation refused | Built, compiled into a release APK. Not run on a device |
| 3 | Other pages' messages dropped | Done. The rule is tested with the origin Android documents; no device has sent one yet |
| 4 | CSP | Done, tested in Chrome on the exported pages |
| 5 | File reads off, or narrowed on iOS | Built, the options are tested. What couldn't be turned off is below |
| 6 | The Page lock step tries it on Android | Done: the step fails if a try gets out, shown with a stand-in. **Not run live** |

## How it works

`services/native/src/dom/lock.ts` holds the rules. Three files apply them:

- **`locked-page.tsx`** is the wrapper. `pages.tsx` exports each component through it, and a caller can set only a style.
- **`web-view.tsx`** is the only web view in the bundle. Metro gives it to whatever imports `react-native-webview`,
  Expo's own wrapper included, and leaves `@expo/dom-webview` out. So a DOM component that skips our wrapper still gets
  these locks, and one that asks for Expo's web view doesn't draw.
- **`page.tsx`** runs first in every page and sets the policy, before React or any package. Expo's page template takes
  no `<meta>` of ours, so script adds it.

Choices the ticket left open:

- **The policy names no source at all**, not even the page's own scripts. They have loaded by the time it is set, and
  nothing loads after them. That is stricter than `'self'`, which for a `file://` page is unclear.
- **Android also blocks the network natively** (`PageFrame.kt`). react-native-webview lets a navigation through when
  JavaScript takes over 250 ms to refuse it. With the block, that navigation loads nothing, and the component then gets
  a new web view on its own page.
- **Props are packed as plain text.** react-native-webview writes a page's first props into a script between
  backquotes, unescaped. A ticket title holding `${...}` would have run as code. The finding didn't list this one.

- **On Android a message is judged by the page its web view last reported.** WebView gives the origin of any `file:`
  page as `null`, so a message can't name its page. `null` counts only while the component's own page is showing, and a
  web view that has left its page is never listened to again.

## What couldn't be turned off

- **Android, after an over-the-air update: file access stays on.** The page is then itself a file in the app's data
  folder, and Android can't open one folder only. The policy and the navigation lock are what stop a read there. An
  installed build's own pages come from its assets, so file access is off for them.
- **iOS: the page's folder stays readable.** For an installed build that is `www.bundle`. After an update it is Expo's
  updates folder, which holds every stored update's files.
- **WebRTC still works from every page.** ov-2022's dial needs it, and neither the policy nor Android's network block
  covers it. So hostile script could still send data out that way. Closing it for pages other than the core is worth a
  look in ov-2022.
- **A slow refusal of a file navigation, on Android after an update.** If JavaScript stalls past 250 ms, another file
  can show for a moment, because the native block covers only the network. The page is then replaced, and messages are
  dropped once the web view reports the change. One that overtakes that report would still be acted on, since its origin
  is `null` too. Only a file in the app's own update folder could send it.
- **In development** Metro serves pages over the network, so the policy and the network block are off.

## What ran

- `test/dom-lock.test.mjs`, 13 tests. The exported hostile page in Chrome, with file reads allowed, makes ten tries to
  fetch, frame, load and read the file beside it. All ten are refused and nothing reaches the test server. The same page
  without the policy does get out, so the tries are real. The core's wasm loads under the policy.
- The rest of `npm test`, and `tsc`.
- `scripts/runner-walk.mjs`: the locked core page on a real runner, live, through to an answered question.
- A release test build for x86_64, with the new Kotlin in it.
- `test/lock-walk.test.mjs`, 10 tests: the Page lock step's own commands from `native.yml`, against a stand-in for `adb`
  and the phone. This shows what the step does with a phone's answers, and nothing about the lock.

  | The stand-in phone | The step |
  |---|---|
  | stops all 14 tries | passes |
  | lets the page navigate to a website | fails: `reached the computer: /lock/navigate` |
  | lets it navigate to the file beside it | fails: `10 tries of 14`, as the page was gone before its last four |
  | lets it fetch a website | fails: `got out: fetch a website` |
  | lets a request arrive | fails: `reached the computer: /lock/fetch` |
  | lets it read the file beside it | fails: `got out: fetch the file beside it` |
  | lets that read happen only from an update's page (a signed update, really published) | fails on its second go |
  | is only slow to answer a try | fails: `only slow, not refused` |
  | never replaces the page the last try cost | fails: `no 'lock: page' #2 in time` |

Not run: anything on a device, and anything on iOS.

## The live run

The push to main that lands this starts it, and ov-2065 reads it. It isn't needed to land. It couldn't be done from this
worktree: no emulator runs on Carson, no phone is attached, and agents hold no GitHub token.

**Reading it.** The job summary has two "Page lock" lines, one for the installed build's pages and one for an update's.
Both should say "14 of 14 tries stopped" and nothing more. The `android-emulator` artifact's `walk/lock` folder holds
the evidence to copy here: `lock-embedded` and `lock-updated`, each as `.txt` (every try), `.png` and `.log.json` (the
server's log). A go that failed also has `.logcat.txt`.

The least certain part is the last try, made while the app is too busy to refuse. It relies on the web view reporting
the lost page so that it is replaced. If that doesn't happen, the walk stops at `no 'lock: page' #2 in time`.

## Changed since the fourth review

**The lock would have dropped every message from our own pages on a current Android WebView**, so the core and Board
would never have started. It expected the origin of a file page to be `file://`. It is the text `null`: AndroidX's
`WebMessageListener` reference says so, and Chromium's `GetOriginString` does it whatever the file-access settings. The
test had the same wrong value written in.

- `null` is now accepted on Android for a file page of ours, only while that page is showing. It is refused while any
  other page shows, on iOS, and in development. `file://` is refused everywhere.
- **A second hole, found on the way:** when a web view lost its page, its replacement reset what was "showing", so a late
  `null` from the old one would have counted. Each web view now has its own record (`watchPage`), which stays closed.
- The tests use the documented value, and check that the installed react-native-webview still passes it on unchanged.
  They don't run Android's WebView. The Page lock step does, and fails at `no 'lock: page'` if messages are dropped.

## Changed since the third review

Item 6 was rewritten: the live run moved to ov-2065, and what is asked here is the step, shown with a stand-in. That had
only been done by hand, so it is now `test/lock-walk.test.mjs`. `lock-walk.sh` takes a port and a longest wait for it.
The lock itself is unchanged.

## Changed since the second review

The Chrome test of the hostile page failed at random. The lock had no hole; the test had three races, all fixed in
`test/`:

- **The page went on to navigate** before Chrome was closed, and `/lock/navigate` reached the server. The policy doesn't
  cover navigation. The test now leaves the page waiting once it has reported its loads, and keeps what had arrived by
  then.
- **Chrome's child processes still wrote to the profile** while it was being removed. Chrome is now asked to close, which
  ends them first, and a folder that still can't be removed is a warning.
- **The page sometimes started without its bridge** and said nothing for 60 seconds. The review didn't list this one. The
  helper told Chrome to open the page before Chrome had confirmed the bridge. It now waits. This was 8 of 119 opens on a
  busy machine.

One page opened again and again against one export: before, 3 of 30 opens failed (two navigations arrived, one silent
page). After, 60 of 60 passed at a load of about 30, half of them with `--no-sandbox`. The profile race never showed
here before the fix, so its fix rests on the review's finding and on no folder being left in those 60.

## Changed since the first review

- Rebased on ov-2043. The "Page lock" step is in `native.yml`, after the phone's other walks, and the job summary
  reports it.
- **A bug in the walk:** it waited for a log line that only the device screen writes, but opened Needs you. The update
  half would have timed out on a real device.
- The walk now fails unless exactly two pages reported, saves each try's result, and takes its update away afterwards so
  that later walks don't download it.
