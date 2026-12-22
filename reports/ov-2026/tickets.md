# ov-2026: fix tickets for the manager to file

Each is one review. Finding IDs refer to [report.md](report.md). Suggested theme: Native apps.

| Order | Ticket | Fixes | Must land before |
|---|---|---|---|
| 1 | The test setup leaves the release build | N-1 (High), N-2 | **The theme's next landing** |
| 2 | A link can't switch runners silently | N-3 | Any build for another person |
| 3 | DOM pages are locked down | N-4 | ov-2022 |
| 4 | Signing a release shows what it signs | N-5 | The owner making the update key |
| 5 | The session key's rules | N-6 | Any build for another person |
| 6 | A release profile for real builds | N-7, N-8 | Any build for another person |
| 7 | Update staleness and the stand-in server | N-9, N-10 | Any build for another person |

Also amend **ov-2022** with conditions C-1 to C-7 from the report.

---

## 1. The native test setup leaves the release build (N-1, N-2): High

**Intent:** no app on the phone can get a signature or screen content from Far Cooler through a loopback port.

**Acceptance:**
1. The device checks, `note` and the 8787 address are compiled in only for a test build, chosen by a build-time flag
   that is off by default. A test exports the normal bundle and fails if it contains `127.0.0.1:8787` or
   `/session/options`.
2. A link never starts a check in a normal build. `device?run=1` does nothing there.
3. In a test build, the checks use their own key alias, never one a runner enrolls. The test build has its own
   package name, so it shares no Keystore with the real app.
4. The walks and the iOS smoke test in `native.yml` build with the flag and still pass.

## 2. A link can't switch the app to another runner silently (N-3): Medium

**Intent:** the owner always knows which runner they are reading and typing to.

**Acceptance:**
1. Opening `runner?at=` asks first, naming the address, before the launch token is used. Cancel keeps the current
   runner. The walks may skip the question in ticket 1's test build only.
2. While connected through a launch address, the orchestrator pane says it is a local runner.
3. Tests: a link while connected changes nothing until confirmed; a cancelled one sends no request.

## 3. DOM pages are locked down (N-4): Medium

**Intent:** script in a DOM page can't leave the page, call out, or read the app's files.

**Acceptance:**
1. Every DOM component goes through one wrapper that sets its WebView options. A test fails on a DOM component used
   without it, and on `unstable_useExpoModulesBridge`.
2. Navigation away from the component's own page is refused. One route: `useExpoDOMWebView: false`, which uses the
   installed react-native-webview and its `onShouldStartLoadWithRequest`.
3. Messages from any other page are dropped before an action runs.
4. Pages carry a CSP: own scripts, `'wasm-unsafe-eval'` for the core, and no network but what the page needs.
   (WebRTC isn't covered by `connect-src`, so ov-2022's dial still works.)
5. File reads from a page are off where the bundle still loads without them, and narrowed to the bundle's folder on
   iOS. Say in the report what couldn't be turned off.
6. Shown on an Android device or emulator: a page that tries to navigate, fetch a website and read a sibling file
   fails at each.

## 4. Signing a release shows the owner what it signs (N-5): Medium

**Intent:** the owner signs a known commit, and a stolen file isn't a stolen key.

**Acceptance:**
1. `sign.mjs` exports from a clean checkout of a named commit itself, or refuses an export whose hashes differ from
   its own. It includes the core's wasm.
2. It prints the commit, runtime, bundle hash and date, and asks before signing.
3. It refuses a `createdAt` in the future, or older than the last release signed for that runtime.
4. The key must be passphrase-encrypted; a plaintext one is refused. The passphrase is asked for at signing, never
   read from the environment.
5. Exporting and signing are separate processes, and the export's environment never names the key. Drop the one-step
   form from the README.
6. The README says to sign on a machine where no agents run, and gives the setup commands for an encrypted key.

**Owner:** wait for this before running the README's one-time setup.

## 5. The session key's rules (N-6): Low

**Acceptance:**
1. Android: `setUnlockedDeviceRequired(true)` on API 28 and up. Reconnecting with the screen locked waits.
2. A software key is refused with its own words outside a test build. Sign-in then uses the passkey each time.
3. iOS: the `UserDefaults` software key is compiled for the Simulator only.
4. `sign` is removed from the module on both platforms.

**Owner question, not a blocker:** should opening the app ask for a fingerprint or face? I recommend an optional
setting, off by default, to match the web.

## 6. A release profile for real builds (N-7, N-8): Low

**Acceptance:**
1. A normal build has no cleartext traffic and an `https://` update URL. Prebuild fails otherwise. The emulator's
   values live in ticket 1's test build.
2. `android.allowBackup` is false.
3. A release script checks the APK's certificate against `proto/android-apps.json` and refuses one that isn't listed.

## 7. Update staleness and the stand-in server (N-9, N-10): Low

**Acceptance:**
1. The stand-in server listens on `127.0.0.1` only. The emulator (`10.0.2.2`) and `adb reverse` walks still pass.
2. "This device" shows the running update's date, and warns when no check has succeeded for 14 days.
3. A test holds `metadata` empty in signed manifests, with the reason beside it: a key there would let the server's
   unsigned filter header force a downgrade.
4. `README.md` and `verifyManifest` say what the device does with another algorithm name: it logs it and verifies
   with RSA and SHA-256.
