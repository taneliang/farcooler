# ov-1945: the migration plan, as one-review tickets

Each ticket is about one review. Order is the order to land them; a ticket
names what it waits for. "Native" is services/native; "Glacier" is
services/web/src/client/glacier.

## Phase 1: make the spike a real app (no owner-visible change on the web)

1. **Glacier's model as a package.** Move `protocol/`, `store/`, `sync/` and
   `select/` to `services/glacier-core` (no DOM, no react-dom), imported by
   services/web and services/native alike. `glacier-lint` keeps its layer rules
   there. Today native imports them by relative path into services/web.
2. **Tokens from tokens.css.** A build step writes `theme.ts` (light and dark)
   from `tokens.css`, so a native screen and the web screen can't drift; the
   token lint covers it.
3. **The core on Hermes, first step: words over the DOM bridge.** Hermes has no
   WebAssembly. Until (5), a hidden DOM component loads `fc-web` (the existing
   wasm) and answers the core's pure functions (`glacierWords`, `glacierNeeds`,
   `glacierBoard`) over the DOM component's async-function bridge. Measured
   cost per call is the acceptance item.
4. **A transport for native.** `PushTransport` over the runner's event stream,
   with the connection (WebRTC data channel and its SSH) living in the same
   hidden DOM component as (3). Native screens get a real runner; the fixture
   runner stays for tests.
5. **The core natively: uniffi.** `crates/client` (the view models: no I/O)
   through `uniffi-bindgen-react-native` as a Turbo Module, for Android
   (cargo-ndk) and iOS (xcframework). Replaces (3) for the view models. Each
   platform's build gets a Rust step; the fingerprint check already sees it.
6. **Device sign-in, Android.** The passkey through Credential Manager against
   the runner's real enrollment, with `assetlinks.json` on the app host (an
   HTTPS domain Google can fetch) and the runner accepting the
   `android:apk-key-hash:` origin. The Keystore session key is enrolled beside
   the passkey and signs the reconnects. Needs a physical device for the test:
   the spike's emulator had no Play services, so Credential Manager found no
   provider (below Android 14, Play services is the only passkey provider).
   Check too that R8 keeps `androidx.credentials.playservices.**` in the
   release build.
7. **Device sign-in, iOS.** ASAuthorization passkeys with an
   `apple-app-site-association` `webcredentials` entry; the session key in the
   Secure Enclave (the spike's module already makes it).
8. **Push for real.** The relay sends FCM (Android) and APNs (iOS) beside Web
   Push for Needs you items, behind the same subscription the web uses. Needs
   release secrets: owner-held, never in a landing.

## Phase 2: screens, one per ticket

9. **Needs you, native** (the spike's port, finished: keyboard map on iPad and
   Mac, the pane's card, refusals, notes for runners). Measured at about 260
   lines beside the web screen's 405.
10. **Board, native** (in the spike's DOM component its age column clips at
    360 CSS pixels; VirtualList to FlatList with sticky group heads; tabs as
    a segmented control).
11. **Plan, native.**
12. **Landings, native.**
13. **A ticket's page, native** (Activity list; the composer with
    KeyboardAvoidingView; Terminal stays a DOM component with xterm).
14. **The orchestrator pane, native** (thread rows, composer).
15. **The frame on phone and tablet**: a native tab bar on the phone, a
    split view (sidebar, page, pane) on iPad and Mac.
16. **Changes (review) stays a DOM component**: the diff viewer is a web view
    on every platform until there's a reason to port it.

## Phase 3: ship it

17. **Self-hosted updates in production.** The spike's `local/server.mjs` as a
    Worker route beside the relay (manifests from R2), with code signing
    (`expo-expect-signature`, a key the owner holds) and channels (canary,
    stable). Promotion follows the runners' canary-to-stable flow.
18. **CI builds the stores' binaries.** Android AAB on Carson (Gradle, one ABI
    set per job, `--max-workers` within the load limit); iOS archive on the Mac
    runner. Signing secrets are the owner's and only in the release workflow.
19. **TestFlight and Play internal testing** for native builds only; the
    fingerprint check decides per landing whether one is needed.
20. **Web on react-native-web**, screen by screen: once a screen is native,
    its web version is the same component through react-native-web, and the
    Glacier DOM screen is retired. Web Glacier stays as it is until then.

## Phase 4: desktop

21. **macOS, through the iOS build.** Turn on "Designed for iPad" on Mac,
    then a Mac Catalyst target (Podfile flag, the device module's anchor as
    the window), built on a macOS runner with
    one screenshot. react-native-macos comes back only when its release
    reaches the app's React Native: it is at 0.83 against our 0.88, and
    Expo has no macOS template.
22. **Windows (later)**: react-native-windows, with the device module's three
    functions implemented on webauthn.h, NCrypt's Platform Crypto Provider and
    App Notifications; updates through our own server and a small native
    client, since expo-updates has no Windows support.
