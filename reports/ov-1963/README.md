# ov-1963: the core on Hermes, through the wasm in a hidden DOM component

ov-1945's plan, item 3. Hermes has no WebAssembly. So the app now has a DOM
component that draws nothing (`services/native/src/dom/GlacierCore.tsx`). It
loads fc-web, the web client's own wasm (crates/web over crates/client), and
answers `glacierWords`, `glacierNeeds`, `glacierBoard` and `glacierBoardWords`
for the native screens. Web Glacier is unchanged: nothing under `services/web`
or `crates/` changed on this branch.

In short: each call costs 0.5 to 3.6 ms (median) in the WebView, of which
the wasm is at most 1.5 ms. The device's own crossing is not measured: the
one emulator run couldn't install the app, because the starved software
guest's system_server kept being killed by its Watchdog (below).

## What changed in the app

- **The core comes first.** The app waits for the hidden core's first four
  answers, then draws. Needs you's words and the screens' titles are
  `glacierWords`, the Board's are `glacierBoardWords`. The items are what
  `glacierNeeds` and `glacierBoard` make of the stand-in runner's
  `needs_you.list` and Board read (`src/fixture.ts`). Those are now in the
  runner's shapes, not copies of the core's output, and the copied words are
  gone.
- **Native screens on the core's answers.** Needs you, as before, now on the
  core's items and words. A new native Board shows the first tab only,
  through Glacier's own Board selectors. Its tabs, paging and sticky heads are
  plan ticket 10. The two DOM screens get the same answers as JSON-text props,
  so all four screens draw the same items.
- **The bridge** (`src/core/bridge.ts`). An Expo DOM component's imperative
  handle is fire-and-forget: the native side injects
  `window._domRefProxy.ask(...)` and gets nothing back. So each call carries
  an id, and the component answers through a native-action prop with the
  wasm's own time. Calls made while the wasm loads wait for it. A call that
  gets no answer is refused after 15 s, and every waiting call is refused if
  the component fails to load.
- **The wasm goes in the bundle** (`npm run core`, `scripts/core-module.mjs`).
  The script runs the module through `wasm-opt -Oz` and stores it as base64
  in a generated module under `.fc-web/` (ignored by git). It isn't an asset
  file for two reasons. A release DOM page is a `file://` URL, which fetch
  can't read. And this way an over-the-air update carries the core along
  with the JavaScript that calls it.
- **"The core" screen** (`farcooler-spike://core?run=1`) makes each call 50
  times in a row. It shows the median and the 95th percentile, and logs them
  to the local test setup as `core: cost`. `scripts/core-walk.sh` is the
  emulator walk.

## Size

The module is the whole of fc-web: SSH, the protocol, the ceremony and the
views. It is 4.8 MB after `wasm-opt -Oz`, so the hidden page's bundle is
6.8 MB of JavaScript, most of it base64. The release APK grew from 27.5 MB
(the spike) to 29.9 MB. The Hermes bundle didn't change: 2.2 MB. A wasm build
of crates/client alone, without crates/web's transport, would be much
smaller. That's not worth doing, because uniffi (plan item 5) replaces this
whole path for the view models.

## The cost per call

Each call was made 50 times in a row with the fixture's inputs: 28 Needs you
items, and a Board of the same size. Figures are the median, then the 95th
percentile, in milliseconds.

**The WebView's half, in headless Chrome** (`scripts/webview-cost.mjs` over
`expo export`'s real page,
[shots/webview-cost.json](shots/webview-cost.json)). The page loaded in
182 ms, and the wasm was ready 37 ms later. Each call is timed from the
injected `ask(...)` to the page's `postMessage` answer.

- `glacierWords` (6.2 KB out): 1.5 / 2.8 per call, of which the wasm is
  0.4 / 0.8.
- `glacierNeeds` (10.7 KB in, 20.8 KB out): 3.6 / 5.8, wasm 1.5 / 2.2.
- `glacierBoard` (8.3 KB in, 13.0 KB out): 3.2 / 11.2, wasm 1.0 / 1.6.
- `glacierBoardWords` (0.2 KB out): 0.5 / 1.4, wasm under 0.1.

**The wasm alone, in Node** (`npm test`): `glacierWords` 0.18 / 0.33,
`glacierNeeds` 1.41 / 1.76, `glacierBoard` 1.05 / 1.12, `glacierBoardWords`
0.006 / 0.007.

So the core's own work is about 1.5 ms for the largest call. The bridge
(JSON, the page's message, the action-result round trip) adds 1 to 2 ms on
desktop. A screen's first draw makes all four calls, about 9 ms in Chrome.
What these figures leave out is Android's own crossing: `evaluateJavascript`
in, then `onMessage` into Hermes. Only a device measures that, and the
emulator run below did not get that far. On a phone, expect the same split
with every figure several times larger. That is still well under a frame
budget per call. It is not a figure for scrolling, though: a screen should
call once per change of input, not per frame.

## The emulator run (the test proof): not reached on Carson

`scripts/core-walk.sh` was run once, on one headless emulator (Android 30
AOSP image, x86_64, TCG in software since the engine's user has no
`/dev/kvm`, 4 cores, 540x1200, at the engine's nice 10). It booted in 743 s.
It never stayed up long enough to install the APK. Its system_server's
Watchdog killed it about every 3 to 5 minutes ("Blocked in handler on main
thread"), starting before anything was installed. Host load was 10 to 25
throughout, from other tickets' `rustc` and `clippy` at nice 0. The
emulator itself took less than half a core, so the guest was starved,
not busy. Four installs failed, each one partway through a restart. Things
tried, none enough:

- the walk now waits for the package service and retries the install
  (committed);
- install-time dex2oat cut to `extract`;
- disabling the guest's own apps between restarts (system_server died
  before the list got through);
- holding a JDWP handshake on system_server, since its Watchdog spares a
  process with a debugger attached (the connection kept dropping, and it
  was killed anyway).

ov-1945 got the same image up at the same priority when the host was
quieter. The durable fix is to run this walk where the guest isn't starved:
KVM for the engine's user, or a real phone. It isn't more retries on
Carson. Native screens on the core's answers are therefore shown by the
tests, not by device screenshots. Those tests are the real fc-web over the
fixture (Node), the bridge on a fake clock, and the hidden component's real
exported page in Chrome. The emulator was stopped; nothing of it is left
running.

## Tests

- `npm test` in services/native (`test/core.test.mjs`) checks the bridge on
  a fake clock: calls queue until the wasm is ready, answers find their
  calls, the cost is split into the wasm's part and the bridge's, and a
  refusal, an unknown call, a lost component or silence each rejects the
  call. It also runs the fixture through the real fc-web (`.fc-web/`, so
  `npm run core` must have run first), checking Needs you's 28 items, their
  presses, groups and order, the Board's groups, and the words. Last, it
  times the wasm alone in Node.
- `npx tsc --noEmit` in services/native.
- `npx expo export --platform android` bundles both the Hermes bundle and the
  three DOM pages.
- `node scripts/webview-cost.mjs <export dir>`: the WebView's half, above.
- The emulator walk, once, at the end: not reached (above).
