# ov-1964: a real runner for the native screens

This is item 4 of ov-1945's plan. The native screens now read a real runner
through Glacier's own `PushTransport`. The connection lives in the hidden DOM
component from ov-1963. The fixture runner is still the default, so the tests
and device checks didn't change. Web Glacier is unchanged: nothing under
`services/web`, `services/glacier-core` or `crates/` changed on this branch.

In short: in the walk below, a question asked at a real runner reached the
native Needs you 316 ms after `farcooler task ask`. Answering it from the
native side took it off the list, and the runner's own Needs you let it go.

## How it fits together

- **In the WebView** (`src/dom/GlacierCore.tsx`), the hidden page that already
  runs fc-web now also holds runner sessions, the way a browser tab does:
  - The session is fc-web's `connectLocal`, inside the web client's own
    `runnerLink` (`services/web/src/client/glacier-link.ts`, imported and not
    copied), with fc-web's projections.
  - So Needs you is `needs_you.list` through `glacierNeeds`, the Board is
    `BoardLink`, and an answer is `answer` or `answerDecision`, all exactly as
    on the web.
  - The link's calls are new bridge calls (`linkDial`, `linkRead`,
    `linkFollow`, `linkOlder`, `linkWrite`, `linkClose`) on ov-1963's id-and-
    answer bridge. The session's events come out through an `event` native
    action.
- **In Hermes**:
  - `src/runner/link.ts` is a `PushLink` over those calls. Glacier's
    `PushTransport` (glacier-core, unchanged) runs over it, so the transport
    decides what to read and when, as it does on the web.
  - The connection dials again when the session is lost: after 1 s, then 2,
    4, up to 30. The transport resets every open topic on the new link.
  - `src/runner/source.ts` puts these together, with no React Native imports,
    so the Node walk runs this same code.
- **The sockets are native** (`src/runner/wire.ts`). Each channel the session
  asks for is a React Native WebSocket, and its bytes cross the bridge as
  base64. Here is why:
  - `farcooler web` takes a WebSocket or a POST only from its own origin,
    `http://127.0.0.1:<port>`, and a release DOM page is a `file://` URL.
  - React Native's WebSocket and fetch send the origin they are given.
  - I kept the bridge's origin check as it is rather than widen it for the
    app, because that check is the bridge's whole defence against other pages
    on the machine.
- **Opening it**:
  - Start `farcooler web --no-open`.
  - On Android, run `adb reverse tcp:<port> tcp:<port>`, so that
    127.0.0.1 in the guest is the host's.
  - Open `farcooler-spike://runner?at=<the printed address, URL-encoded>`.
  - The launch token is traded at once for the bridge run's session token,
    which every later channel and redial offers.
  - The native Needs you and Board read that runner. A new "The runner"
    screen says how the connection stands.
  - The DOM screens stay on the fixture: each is its own JavaScript world.
  - Whenever Needs you moves, the app logs `runner: needs` to the local test
    setup, so a device walk can wait on it.

### What this ticket doesn't do

- **A remote runner over WebRTC and SSH.** The plan puts the data channel and
  SSH in this same component, and the session code takes them as it takes a
  local channel: a dial would be an `RTCPeerConnection` in the page, and
  fc-web's `connect` in place of `connectLocal`. But that path signs in with
  a passkey or an enrolled session key, and the app has neither until
  device sign-in (plan items 6 and 7). Until then there is nothing to dial
  with, so a local runner through `farcooler web` is the runner here.
- **A message with files.** `say` with files is refused across the bridge,
  because JSON doesn't carry bytes and no native screen sends files yet.
- **Bundle size.** `runnerLink` brings the web's Board, Landings and Plan
  links, and with them `glacier/app`. That grew the hidden page's bundle
  from 6.8 MB to 7.8 MB. The Hermes bundle is unchanged at 2.2 MB.

## The test proof: `npm run walk:runner`

`scripts/runner-walk.mjs` was run once at the end. Its output is in
[runner-walk.json](runner-walk.json).

The setup:

- The runner is the disposable workday core
  (`crates/daemon/examples/web_workday_runner.rs`) behind the real
  `farcooler web`.
- The WebView is the hidden component's real exported page in headless
  Chrome, driven the way react-native-webview drives it.
- Hermes's place is taken by Node, running the app's own bridge, channels,
  source and Glacier store and sync. Node's WebSocket stands in for React
  Native's, with the same origin header.

All 14 checks passed:

- The launch token was traded, and a session opened in the page. That took
  317 ms from loading the page, with the wasm ready in 33 ms.
- Needs you went live with the runner's item ("Run the deployment checks?").
  The Board's first tab for the runner's workspace went live too.
- `farcooler task ask … --option "Ship it" --option "Not yet"` reached the
  native Needs you 316 ms later:
  - `needs_you_changed` told it.
  - Only Needs you and the Board's first tab were read again: two `task_changed`
    events and one `needs_you_changed`.
  - It is one of the lines NativeNeeds draws.
- Answering "Ship it" from the native side:
  - The answer was taken, and the item left at once.
  - It stayed gone after the runner's own read.
  - `farcooler needs-you` no longer lists it, and the answer is on the
    ticket.
  - The JSON's `answerMs` of 3014 includes the walk's deliberate 3 s wait,
    so it is not a latency figure.
- The page threw no errors.

The cost per call, median then 95th percentile in ms, over the CDP bridge on
desktop:

- `linkRead` (9 calls, about 0.8 KB out): 4.4 / 7.7.
- `linkWrite` (1 call): 4.7.
- `linkDial` (1 call): 21.

The whole session was 4.8 KB in and 1.7 KB out over the channels.

The tests also cover the Hermes half. With no device, what the walk leaves out
is Android's own crossing (`evaluateJavascript` in, `onMessage` out) and
OkHttp's WebSocket.

**No emulator.** The engine's user isn't in the `kvm` group, so a guest would
run in software. ov-1963's software guest was starved on Carson and never
stayed up long enough to install the app. As that report says, the durable
fix is KVM for the engine's user or a real phone, not more retries. Nothing
was left running: the walk stops the core, the bridge and Chrome.

## Tests

- `npm test` in services/native now loads TypeScript through
  `test/ts-resolve.mjs` with `--experimental-transform-types`, so Node runs
  glacier-core as Metro does. `test/runner.test.mjs` checks:
  - the launch address and the token trade, with its origin header;
  - the channels' base64 both ways, and a channel the bridge refused;
  - the connection's redial with backoff, and that an event of an old
    session says nothing;
  - the native Needs you over Glacier's real store, sync and push transport:
    the list read, an event that moves it, an event of another kind that
    reads nothing, an answer that takes its item off, and a lost session
    read again whole on the next one;
  - a refused token, which dials nothing.

  ov-1963's core tests and the local server's tests still pass: 16 in all.
- `npx tsc --noEmit` in services/native.
- `npx expo export --platform android` bundles both the Hermes bundle and the
  three DOM pages.
- `npm run walk:runner`: the proof above.
