# ov-1963: the core on Hermes, through the wasm in a hidden DOM component

ov-1945's plan, item 3. Hermes has no WebAssembly. So the app now has a DOM
component that draws nothing (`services/native/src/dom/GlacierCore.tsx`). It
loads fc-web, the web client's own wasm (crates/web over crates/client), and
answers `glacierWords`, `glacierNeeds`, `glacierBoard` and `glacierBoardWords`
for the native screens. Web Glacier is unchanged: nothing under `services/web`
or `crates/` changed on this branch.

RESULTS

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
- The emulator walk above, once, at the end.
