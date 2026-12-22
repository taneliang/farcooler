# ov-2046: DOM pages are locked down (N-4)

Script in one of the app's DOM pages can no longer load anything, leave its page, or have another page's messages acted
on. **The device run (item 6) hasn't happened yet.** The manager ruled out an emulator on Carson (Dec 22, decision
b462e563) and pointed to ov-2043's CI job. The walk for it is ready, and adding it is one step (below).

| # | Acceptance | State |
|---|---|---|
| 1 | One wrapper, and a test for any way round it | Done, tested |
| 2 | Navigation refused | Built, compiled into a release APK. Not run on a device |
| 3 | Other pages' messages dropped | Done. The rule is tested; the event it reads is a device's |
| 4 | CSP | Done, tested in Chrome on the exported pages |
| 5 | File reads off, or narrowed on iOS | Built, the options are tested. What couldn't be turned off is below |
| 6 | Shown on Android | **Open:** `scripts/lock-walk.sh`, in CI |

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
  dropped once the web view reports the change.
- **In development** Metro serves pages over the network, so the policy and the network block are off.

## What ran

- `test/dom-lock.test.mjs`, 11 tests. The exported hostile page in Chrome, with file reads allowed, makes ten tries to
  fetch, frame, load and read the file beside it. All ten are refused and nothing reaches the test server. The same page
  without the policy does get out, so the tries are real. The core's wasm loads under the policy.
- The rest of `npm test`, and `tsc`.
- `scripts/runner-walk.mjs`: the locked core page on a real runner, live, through to an answered question.
- A release test build for x86_64, with the new Kotlin in it.
- `lock-walk.sh` against a stand-in `adb`: it passes a good run, and fails one where a request got out and one that was
  only slow.

Not run: anything on a device, and anything on iOS. I started an emulator on Carson and stopped it within two minutes,
when the manager's ruling arrived, before it had booted.

## The step for CI

ov-2043's Android job isn't on this branch. Once both have landed, add this after "Sign-in walk" in `native.yml`:

```yaml
      - name: Page lock
        if: ${{ !cancelled() && steps.phone.outcome == 'success' }}
        run: |
          key=$RUNNER_TEMP/throwaway-update-key/private-key.pem
          if [ -f "$key" ]; then export FC_UPDATE_SIGNING_KEY=$key; fi
          scripts/lock-walk.sh "$RUNNER_TEMP/app.apk" "$RUNNER_TEMP/walk/lock"
          node scripts/lap.mjs lock
```

With the key it also walks an updated build's pages, the case where file access stays on.
