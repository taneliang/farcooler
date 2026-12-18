# ov-1945: an Expo React Native app on Glacier

The spike's app is `services/native`: Expo SDK 58, React Native 0.88, the new
architecture, Hermes. It shows Glacier's Needs you twice (once as the web
screen in an Expo DOM component, once rewritten in React Native primitives
over Glacier's own store, sync and selectors) and the Board as a DOM component.
It also has a device screen that runs four checks: a hardware-backed session
key, a passkey sign-in to a stand-in runner, a local push, and a check for an
over-the-air update. Web Glacier is unchanged: the app imports
`services/web/src/client/glacier` by path, and no file under `services/web`
changed on this branch.

The migration plan, as one-review tickets, is [plan.md](plan.md).

## Verdict

@@VERDICT@@

## Android, on Carson

@@ANDROID@@

## iOS, on our macOS runners

`.github/workflows/native.yml`, job `ios-simulator`, does this: `npm ci`,
`expo prebuild --platform ios` with pods, then a Release `xcodebuild` for
`iphonesimulator` with `CODE_SIGNING_ALLOWED=NO`. It boots the newest iPhone
Simulator, installs the app, opens `farcooler-spike://device?run=1`, and
passes when the stand-in runner (`local/server.mjs` on the runner itself) logs
the app's session-key check. It writes each step's seconds to the job summary
and to `timing.json` (uploaded with the Simulator's screenshot), so **its first
run after landing is the measurement**. This branch has not run it: no landing
runs it and nothing here may push. The 75-minute timeout is set from Expo's
published figures for a cold build of this size (about 10 minutes of pods and
15 to 25 of Xcode).

The workflow waits in the repository's one `background-macos` queue, beside
Nightly and Canary, so it never takes one of a landing's four Macs.
`scripts/ci-macos-capacity.py` passes with it: 5 Macs and 19 of 20 jobs at the
peak. On the Simulator the session key is a software P-256 key: the Secure
Enclave exists only on devices, and the module says so in `securityLevel`.

**Signing and TestFlight, described, not run.** A release build needs: an Apple
Distribution certificate and an App Store provisioning profile for
`dev.farcooler.*`, held as owner-only secrets in a `release-ios` environment;
`xcodebuild archive` then `-exportArchive` with `method app-store-connect`; and
an upload with an App Store Connect API key (`xcrun altool --upload-app` or
`notarytool`'s sibling, the Transporter CLI). TestFlight's internal testers
see a build within about 15 minutes of upload with no review; external testers
need Beta App Review for the first build of each version. The fingerprint check
(below) decides whether a landing needs any of this. Most don't.

## macOS

**Not yet, and not on Carson.** react-native-macos is a Microsoft fork
that follows React Native's releases. On December 17 its `latest` is 0.83.2,
which needs `react-native` 0.83.10 as a peer. This app is on 0.88.2. The
fork's `next` tag (0.81.0) is older still. Running the same screens on macOS
would mean holding the whole app five minor versions back, or waiting until
the fork reaches 0.88. Expo adds a second gap. Expo SDK 58 has no macOS
template, and `expo prebuild` makes only `ios/` and `android/`. Some module
podspecs (`expo-modules-core`, `expo-updates`) declare `:osx => '13.4'`, but
`expo-notifications` declares iOS alone. Our own `fc-device` would need its
Swift built for AppKit too: `ASAuthorizationController` and the keychain are
the same on macOS, but the presentation anchor is an `NSWindow`.

There is no screenshot. No Mac is reachable from Carson, and our macOS runners
take work only from a pushed workflow, which this spike may not do. What a run
there would show is predictable from the versions above: the fork's 0.83
template doesn't resolve with 0.88's packages.

**The route to take instead, now: the iPad app on Apple silicon Macs.** The
iOS build (`supportsTablet: true`) runs unchanged on any Apple silicon Mac as
"Designed for iPad", with no extra target. It has a window, menus, the
keyboard and the pointer, but no native Mac chrome. Mac Catalyst (the iOS
target built with UIKit for Mac) is the next step up. React Native supports
it, and Expo modules build for it with a Podfile flag. Both use the iOS code
we already have, and both keep the plan's per-screen work the same. Plan
ticket 21 tries Catalyst on a macOS runner. react-native-macos is worth
another look only once it reaches the app's React Native version.

## Updates

**Self-hosted.** `local/server.mjs` speaks the expo-updates protocol (v1):
`GET /api/manifest` returns the newest update published for the runtime
version and platform the app sends, as multipart with a manifest part, and
`/store/...` serves its bundle and assets. `local/publish.mjs` runs
`expo export` and files the result under the fingerprint runtime version. The
app's `runtimeVersion` policy is `fingerprint`, so an update reaches only
builds whose native side matches it. Production would add code signing
(`expo-expect-signature` with a key the owner holds) and channels; that is
plan ticket 17.

@@OTA@@

**Native build needed?** `scripts/fingerprint-check.mjs` computes
`@expo/fingerprint` at HEAD and at the base, and prints which sources changed.
CI's `fingerprint` job (in `native.yml`) runs it on every pull request and push
that touches the app or Glacier. When the hashes match, a JavaScript-only
landing ships as an update. When they differ, the step summary names the native
sources that changed (a package with native code, `app.json`'s native fields,
a module under `modules/`) and says a store build is needed. A change to
`src/build-note.ts` alone keeps the hash.

**Expo's hosted Update and cloud Build, compared** (expo.dev/pricing and
docs.expo.dev/billing/usage-based-pricing, the latter dated November 3, 2026):

| | Self-hosted (this spike) | Expo hosted |
|---|---|---|
| Update serving | A Worker route and R2 beside the relay: pennies a month at our scale | Free: 1,000 monthly active users. Starter $19/month: 3,000 MAU, then $0.005 per MAU. Production $199/month: 50,000 MAU. 100 GiB to 1 TiB of bandwidth, then $0.10/GiB |
| Builds | Carson for Android, our Mac runners for iOS: no per-build price, but they queue with CI | Free: 15 Android and 15 iOS builds a month, low-priority queue, 45-minute limit, 1 macOS build at a time. Paid: $1 or $2 per Android build, $2 or $4 per iOS build (medium or large worker), after the plan's credit ($45 Starter, $225 Production) |
| Speed | Android Gradle on Carson: @@GRADLE_TIME@@ at 2 workers under the load limit. iOS: the first `native.yml` run measures it | Expo's large workers are faster per build. The free tier's queue is often tens of minutes at busy hours |
| Constraints | Ours to run, and code signing is ours to set up | Needs an Expo account (this ticket forbids one), and signing secrets live with Expo |

Recommendation: self-host both. The update server is about 200 lines and has
no per-user price. Our builds already run on our machines. Expo's offer is
worth it only if Mac capacity becomes the bottleneck, and then only cloud
Build, at $2 to $4 per iOS build.

## Native feel, against Glacier in the browser

@@FEEL@@

## The cost of a rewritten screen, from the Needs you port

Glacier's `screens/Needs.tsx` is 405 lines, plus its share of
`glacier.css`. The port is `screens/NativeNeeds.tsx` (203 lines) and
`ReplySheet.tsx` (50), plus `theme.ts` (21 lines, shared by every native
screen). **About 250 lines a screen, 60% of the web screen's size.** The port
reuses, unchanged, everything that isn't drawing: the store, sync, the
`needs` topic, `select/needs.ts` (107 lines: `needLines`, `nextOpen`,
`answersOf`, `ageIn`) and the actions. What it rewrote:

- markup to `View`, `Text`, `Pressable` and `FlatList`, and CSS classes to
  `StyleSheet` with theme tokens (most of the lines);
- Base UI's dialog to a native form-sheet route (`ReplySheet`);
- the web's keyboard map (J/K, 1 to 9, R) to taps. A hardware keyboard on
  iPad and Mac needs it back: plan ticket 9.

There is no git history to time the port by: the earlier session wrote it in
one commit with the rest of the app. Reading the diff, it is a one-review
ticket, about half a day of agent time: the selectors did the thinking. Screens
with more layout (a ticket's page, the orchestrator pane) will cost more per
screen. Screens built on a virtual list (Board) are about the same, because
`FlatList` replaces `VirtualList`.

## Windows: each native module's path

React Native for Windows (`react-native-windows`) is at 0.85.4, behind this
app's 0.88. Expo's module system has no Windows platform:
`expo-modules-core` and every `expo-*` module here list only `apple` and
`android`. So Windows means a bare react-native-windows app that shares the
JavaScript, not an Expo prebuild.

| Module | Used for | Windows path |
|---|---|---|
| `modules/fc-device` (ours) | session key, signing, passkeys | **An interface we own.** The same four functions as a react-native-windows Turbo Module: the session key through NCrypt with the Microsoft Platform Crypto Provider (TPM-backed), passkeys through `webauthn.h` (`WebAuthNAuthenticatorMakeCredential` / `GetAssertion`, Windows Hello) |
| `expo-notifications` | local push now, FCM/APNs later | **Ours.** Not on Windows. A small module over the Windows App SDK's `AppNotificationManager`, plus WNS for remote push, behind the same subscription call |
| `expo-updates` | over-the-air updates | **Ours.** Not on Windows. The same server and manifest. On Windows, a small native loader that fetches the bundle and points the Hermes host at it, or updates through the app's own MSIX/winget channel |
| `react-native-webview` (DOM components) | Glacier screens not yet ported | **react-native-windows module**: the package ships a `windows/` implementation on WebView2. Expo's `'use dom'` transform is Metro-side and would need its bridge reproduced: plan ticket 22 |
| `react-native-screens` / native-stack | navigation | **react-native-windows module**: the package ships `windows/`; otherwise `@react-navigation/stack` (JavaScript) |
| `react-native-safe-area-context` | insets | Not needed: no notches. Its JavaScript fallback returns zeros |

## Apple's rule on downloaded code

App Review Guideline **2.5.2** (guidelines page "Last Updated" October 16,
2026), verbatim:

> Apps should be self-contained in their bundles, and may not read or write
> data outside the designated container area, nor may they download, install,
> or execute code which introduces or changes features or functionality of the
> app, including other apps. Educational apps designed to teach, develop, or
> allow students to test executable code may, in limited circumstances,
> download code provided that such code is not used for other purposes. Such
> apps must make the source code provided by the app completely viewable and
> editable by the user.

Apple Developer Program License Agreement **3.3.1(B), Executable Code**, as
read from the agreement's page. This is close to the agreement's wording but
not checked word for word: the page is about 660,000 characters long.

> Interpreted code may be downloaded to an Application but only so long as
> such code: (a) does not change the primary purpose of the Application by
> providing features or functionality that are inconsistent with the intended
> and advertised purpose of the Application (b) does not bypass signing,
> sandbox, or other security features of the OS; and (c) for Applications
> distributed on the App Store, does not create a store or storefront for
> other Applications.

What it means for us: a Hermes bytecode or JavaScript update that fixes and
improves the app's existing screens is interpreted code within 3.3.1(B), and
it is what Expo's and Microsoft's CodePush users ship daily. A new screen or
feature belongs in a store build: by 2.5.2 an update must not introduce or
change features. Anything that needs a new native API needs a store build
anyway, and the fingerprint check catches it. Guideline 4.7.2 (an app may not
expose native APIs to downloaded software without Apple's permission) does
not apply. Our updates are our own app's code, not third-party mini apps.

## What's in the branch

- `services/native`: the app (`src/`), the device module (`modules/fc-device`,
  Kotlin and Swift), the local test setup (`local/server.mjs`, `publish.mjs`,
  with `test/server.test.mjs`), the Android walk (`scripts/android-walk.sh`) and
  the fingerprint check.
- `.github/workflows/native.yml`: the fingerprint and the iOS Simulator jobs.
- `scripts/rust-select.py`, `scripts/landing_policy.py`: `services/native` is
  read by neither suite, so changing it runs neither.
- `reports/ov-1945/`: this report, `plan.md`, and `shots/` with the
  screenshots and the local test setup's log.
