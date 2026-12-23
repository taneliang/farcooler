# ov-2026: security review of the native client's trust surface

Read-only review on `ov-2026-native-security-review`, at main `d179648eb`. It covers Android passkeys and the
Keystore session key (ov-1965), the core in a hidden DOM component (ov-1963, ov-1964), signed updates (ov-2007), and
the dial to a remote runner (ov-2022). It extends [ov-1927's threat model](../ov-1927/threat-model.md); asset and
attacker names there (A1, T2) mean the same here. Fix tickets are in [tickets.md](tickets.md).

## Verdict

- **No Critical. One High (N-1), four Medium, five Low.**
- **N-1 blocks the Native apps theme's next landing** under this ticket's rule, until it is fixed or the owner waives
  it. Nothing can be attacked through it today, because no real runner has enrolled the app's session key. ov-2022
  is what would enroll one.
- **ov-2022 has no code yet** on any branch in this repository. Its part of this report is a review of what it will
  reuse, plus seven conditions for its acceptance ([below](#conditions-for-ov-2022)). They need checking on its diff.
- **The core controls hold.** Someone who controls the update server can't run code in the app. An unlisted
  Android build can't sign in to a runner. The relay can't pose as a runner. The gaps are around them: test code that
  ships in the release build, an open WebView, and how a release gets signed.

| ID | Severity | Attacker | Finding | Exploitable today |
|---|---|---|---|---|
| N-1 | **High** | Another app on the phone | The device check signs any bytes that port 8787 hands it, with the session key and no prompt | No: needs ov-2022's enrolled key |
| N-2 | Medium | Another app on the phone | The app posts Needs you titles and thread text to port 8787, in release builds too | Yes, with a real runner open |
| N-3 | Medium | Another app, or a link | A link moves the app to another "runner" with no question asked | Yes |
| N-4 | Medium | Script in a DOM page | DOM pages have no CSP, no navigation lock, and can read the app's files | No: no hostile content reaches one |
| N-5 | Medium | The export machine, a dependency, an agent | Releases are signed blind, with a plaintext key | No: no key or certificate exists yet |
| N-6 | Low | Stolen phone | The session key works with no lock-state rule, and a software key is accepted silently | No: no enrolled key |
| N-7 | Low | Network | Cleartext HTTP is allowed everywhere, and the update URL is a private `http://` address | Metadata only |
| N-8 | Low | Another app, a backup | Nothing stops a debug-signed release; app data is backed up by default | Test installs only |
| N-9 | Low | Update server | It can withhold updates, or serve an old signed one, and the app doesn't say so | No: no server yet |
| N-10 | Low | Same network as a dev machine | The stand-in server listens on every interface and serves its log to anyone | Yes, while it runs |

## Threat model

### Assets

| # | Asset | Where it is | Reaches |
|---|---|---|---|
| NA1 | The Keystore or Secure Enclave session key. It signs reconnects for seven days with no prompt (`crates/fence/src/session_key.rs:33`) | `FcDeviceModule.kt:122-131`, `FcDeviceModule.swift:13-28` | A1: a shell on the runner |
| NA2 | The passkey for the app host's RP ID | Google Password Manager, through `FcDeviceModule.kt:100-119` | A1, and enrolling new keys |
| NA3 | The update-signing private key | The owner's machine (`services/native/README.md:24-28`). Not made yet | Code in every installed app, so NA1 |
| NA4 | The APK signing key | The owner's machine. Its certificate goes in `proto/android-apps.json`, now empty | Asking for NA2 as the app |
| NA5 | Each runner's host-key pin and its floor | Not in the app yet. The web keeps them in site storage (`services/web/src/client/pins.ts:21-30`) | Which machine receives what the owner types |
| NA6 | What the screens show: titles, agent replies, questions | Hermes memory | Private work, secrets in threads |
| NA7 | The local bridge's launch and session tokens | Hermes only (`src/runner/wire.ts:32-36,64`) | A1 on that runner while the bridge runs |

Paths starting `src/`, `local/` or `test/` are under `services/native`.

### Boundaries

```mermaid
flowchart LR
  OTHER["Other apps on the phone<br/>links, loopback ports"]
  subgraph APP["The app (one Android UID)"]
    RN["Hermes: screens, bridge, sockets"]
    DOM["Hidden WebView, file://<br/>fc-web: SSH and protocol"]
    KS["Keystore session key"]
    RN <-->|"NB2 injected JS, postMessage"| DOM
    RN -->|"NB3 signBytes"| KS
  end
  GMS["Credential Manager<br/>Play services"]
  UPD["Update server"]
  RELAY["Relay, TURN"]
  RUN["Runner: sshd, daemon"]
  OWNER["Owner's machine<br/>update and APK keys"]
  OTHER -->|"NB1 links, port 8787"| RN
  RN -->|"NB4 passkey JSON"| GMS
  UPD -->|"NB5 signed manifest"| RN
  OWNER -->|"NB6 sign, upload"| UPD
  DOM -.->|"NB7 WebRTC, SSH inside (ov-2022)"| RELAY
  RELAY -.-> RUN
```

| Boundary | What should hold it | Result |
|---|---|---|
| NB1 other apps to the app | Links do nothing sensitive; no trusted loopback port | **Fails**: N-1, N-2, N-3 |
| NB2 Hermes to WebView | A fixed list of calls; the page picks no address and sees no token | Holds for what crosses it. The page itself is open: N-4 |
| NB3 app to Keystore | The private key can't leave | Holds. Who may *ask* for a signature doesn't: N-1, N-6 |
| NB4 app to Credential Manager | `assetlinks.json`, and the runner's own origin list | Holds |
| NB5 update server to app | The pinned certificate | Holds. Staleness: N-9 |
| NB6 owner to update server | A person signs what they meant to | **Weak**: N-5 |
| NB7 app to runner through the relay | The host-key pin, then the device's key | Holds on the web. Not built in the app |

### Attacker positions

**A malicious update server**
- *Can't* run its own code. A missing signature is an error, not a fallback, because unsigned manifests are off by
  default [E1]. A wrong key ID or signature is refused too [E1]. `app.json:16-20` pins the certificate and turns
  neither exception on.
- *Can't* swap a bundle. Its SHA-256 is inside what is signed (`local/signing.mjs:35-54`) and is checked on
  download [E2].
- *Can't* forge a roll-back order. Directives go through the same signature check [E2].
- *Can't* use unsigned response headers to force a downgrade. `expo-manifest-filters` isn't signed, and a launched
  update that fails a filter loses its newest-wins protection [E3]. A filter only bites on a metadata key the update
  has, and our manifests ship `metadata: {}` (`local/signing.mjs:54`). **Keep it empty.** Adding a channel or
  branch there would open a downgrade.
- *Can't* build an app with no pin by leaving the certificate out: prebuild throws when the file is missing [E4].
- *Can* withhold updates, or give a fresh install an old signed one (N-9).
- Reading files off the host through headers was fixed in `d179648eb` (`local/server.mjs:56-68`), and its test passes.

**A hostile web view** (script running in one of the app's DOM pages)
- *What origin it runs in:* `file://`. That is `android_asset/www.bundle` for the embedded build, and the app's
  `.expo-internal` folder after an update [E5].
- *What it can reach natively:* only the props the component was given. For the core these are `answer`, `ready`,
  `failed`, `wireOpen`, `wireSend`, `wireClose` and `event` (`src/core/CoreProvider.tsx:68`). Expo's bridge to every
  native module exists but is off by default [E6], and nothing here turns it on. So a page **can't call
  `FcDevice.signBytes` today**.
- *Sockets:* `wireOpen` takes only an ID. The address and token come from Hermes (`src/runner/wire.ts:60-64`), so the
  page can't pick a target or read the token. It can use the runner session, because that session lives in the page.
- *What React Native can inject:* arguments go through `JSON.stringify` into `evaluateJavascript` [E7], so runner text
  can't break out into code. Both ends refuse unlisted calls (`src/core/bridge.ts:105`,
  `src/dom/GlacierCore.tsx:242-254`).
- *What it can reach otherwise:* any website, and the app's own files (N-4).
- *How script would get in:* the hidden core draws nothing (`GlacierCore.tsx:270`). The Board page draws only fixture
  data (`src/App.tsx:270`). That leaves a compromised package in the bundle, which would already be in Hermes.

**A stolen phone**
- *Locked:* the key can't be copied out (`FcDeviceModule.kt:122-131`). It has no rule tying it to an unlocked screen
  (N-6).
- *Unlocked:* once ov-2022 lands, the thief has the runner for up to seven days with no prompt. A session key can't
  renew itself or enroll another (`crates/daemon/src/enrollment/session_keys.rs:130-133`). Removing the device removes
  its session keys in the same write (`session_keys.rs:24-25`). This matches a stolen browser (T2). A thief who also
  knows the PIN has the passkey too.

**The relay** (or a TURN server)
- *Today:* the app never talks to it.
- *With ov-2022:* the runner's host key is compared with the pin before any login signature is made, and an empty pin
  is refused (`crates/web/src/ssh.rs:48-64,82-83,114-116`). So a relay that connects the app to the wrong machine gets
  no signature. TURN sees only DTLS (`services/web/src/client/tunnel.ts:9-11`).
- It can refuse service, and it learns who connects when. Rolling back a pin is stopped only by a kept floor
  (`pins.ts:88-91`), which the app doesn't have yet (C-2).

**Another app on the phone.** The ticket didn't list this one. It is the position that matters most here: it needs
only the ordinary network permission, and it reaches N-1, N-2 and N-3.

## Shipped controls

| Control | Holds? | Evidence |
|---|---|---|
| Session key is made in StrongBox or the TEE, and can't be exported | Yes on Android; iOS uses the Secure Enclave | `FcDeviceModule.kt:36-43,122-131`; `FcDeviceModule.swift:15-28` |
| A passkey assertion from an app counts only for a listed certificate | Yes. The list is empty, and any malformed entry refuses the whole list | `crates/protocol/src/android_apps.rs:45-64,100-102`; `crates/daemon/src/step_up.rs:319-322,367-374`; `services/web/src/assetlinks.ts:29-33` |
| React Native's public debug certificate can never be listed | Yes, by a test on that one hash | `android_apps.rs:136-137` |
| The client checks the assertion before sending it | Yes: RP ID, touch, exact challenge, origin, not framed | `crates/web/src/passkey.rs:149-175` |
| A session key needs a login that verified the person, used once | Yes | `step_up.rs:584-608,625-628`; `crates/store/src/step_up.rs:217` |
| Every new session key is pushed to the owner's phones | Yes | `session_keys.rs:28-30`; `crates/daemon/src/rpc/enroll.rs:13` |
| Updates are signed, and the key is not on the server | Yes | `app.json:16-20`; `local/server.mjs:58-74`; `test/signing.test.mjs` |
| The signing key can't sit in a git checkout or CI | Yes for the checkout. CI makes a throwaway | `local/sign.mjs:21-32`; `.github/workflows/native.yml:89-96` |
| Links from runner content are limited | Yes: agent links to http(s), pull request links to github.com | `src/screens/NativeOrchestrator.tsx:277-280`; `crates/client/src/glacier_shell.rs:549-556,653-654` |
| WebView debugging is off in release | Yes | `webview-wrapper.tsx:117` [E7] |
| npm packages are pinned by hash | Yes: every `resolved` URL is registry.npmjs.org | `package-lock.json` |

## Findings

### N-1 (High): the device check signs whatever port 8787 hands it

**What happens.** `farcooler-spike://device?run=1` opens the device checks and runs them with no tap
(`src/App.tsx:65,275`, `src/screens/Device.tsx:93-97`). The first check asks `http://127.0.0.1:8787/session/options`
for a challenge, signs it with the Keystore key `fc-session`, and posts the signature back (`Device.tsx:23-24,44-49`).
`signBytes` signs any bytes of any length (`FcDeviceModule.kt:81-90`). This code is in the release build: nothing
gates it on a development build.

**The attack.** On the phone, `127.0.0.1` belongs to whichever app binds the port first.
1. A hostile app listens on 8787 and connects to the runner's sshd, wherever it can reach it.
2. It opens the link. The app asks it for a challenge.
3. It answers with that connection's SSH login request for the app's key.
4. The app signs. The hostile app is logged in as the owner, at the scope of the owner's line: a shell (A1).

There is no prompt. The Far Cooler window does come to the front.

**Proof.** [evidence/proof.mjs](evidence/proof.mjs) runs the check's own steps, through the app's `sessionKey`, against
a hostile listener. The listener ends up with a valid signature over a 209-byte SSH login request it wrote. The
Keystore is faked there; no phone or real sshd was used.

**Why High when it can't be used today.** `fc-session` is enrolled only with the stand-in runner. But the key's own
documentation says it signs real reconnects (`src/signin/device.ts:12-15`), and ov-2022 is the change that makes that
true. The passkey check is also harmful then: it deletes the session key and makes a new one (`src/signin/walk.ts:42`).

**Fix:** ticket 1.

### N-2 (Medium): screen content goes to port 8787 in release builds

`note` posts to `http://127.0.0.1:8787/note` and ignores failures (`src/screens/Device.tsx:36`). With a real runner
open, the app sends the title of every Needs you item (`src/App.tsx:201-212`) and up to 80 characters of the newest
thread row (`App.tsx:214-227`), each time they change. Launch and connection events go too (`App.tsx:169,192,234`).
Any app holding the port reads them. The logging is there for the device walks, but nothing limits it to them.

**Fix:** ticket 1, with N-1. They have one cause: the test setup ships in the product.

### N-3 (Medium): a link changes which runner the app talks to, without asking

`farcooler-spike://runner?at=<address>` is taken at launch and at any time after (`src/App.tsx:144-156`). It replaces
the current runner and remounts every screen (`App.tsx:176,189-195`). The address must be loopback
(`src/runner/wire.ts:118-121`), which I confirmed refuses other hosts. On a phone, though, loopback is any other app.
This path authenticates the app to the bridge but never the bridge to the app: `connectLocal` takes no host key
(`crates/web/src/js.rs:495`, against `:461-463` for a remote runner).

So a hostile app can show its own questions and replies as the owner's, and collect what the owner types to the
orchestrator. The Home screen shows the address (`App.tsx:87`); the orchestrator pane doesn't.

**Fix:** ticket 2.

### N-4 (Medium): the DOM pages are open in ways the web client isn't

- **No CSP.** Expo's page template sets none [E8]. The web client ships a strict one
  (`services/web/src/headers.ts:85`). Script in a DOM page can send data anywhere.
- **No navigation lock.** On Android the WebView's client overrides no URL loading, and it adds its bridge to every
  page it shows [E6]. A page that navigates to a website hands that site the component's native actions. The
  handler doesn't check which page sent a message [E7].
- **File access.** Pages may read other `file://` URLs [E6]. After an update they run inside the app's data folder
  [E5]. On iOS, read access is granted to `/`, so everything in the app's sandbox [E9].

Nothing hostile reaches a DOM page today. ov-2022's plan is to hand this page the passkey and session-key signers
(`reports/ov-1965/README.md`, "What's left"). Script in it would then have a signer, as page script does on the web,
without the web's CSP to keep it out.

**Fix:** ticket 3, before ov-2022.

### N-5 (Medium): a release is signed blind, with a plaintext key

- **Signs what it is given.** The README has step 1 run on "any machine" and step 2 sign that folder
  (`services/native/README.md:45-53`). `signUpdate` hashes whatever is there, and takes `id`, `createdAt` and app
  config from the unsigned `published.json` (`local/signing.mjs:35-55,98-107`). It shows the owner nothing to compare.
  So the guarantee is only as good as the export machine.
- **A bad date can't be undone.** The app takes only updates newer than the running one [E3]. I signed a tampered
  export dated 2099 and nothing objected ([proof](evidence/proof.mjs)). Installed apps would then refuse every later
  update until they got a new native build. A wrong clock does the same by accident.
- **The key is plaintext** (`README.md:24-28,65-70`). Mode 600 doesn't stop other programs run by the same user, which
  includes every agent and npm script there. The one-step form also runs the whole Expo export with
  `FC_UPDATE_SIGNING_KEY` naming the key file (`local/publish.mjs:27,34,43-45`; `README.md:55-56`).

The impact is code in every installed app. It is Medium because there is no key, certificate or update server yet.
**Treat it as a blocker for the first signed release.**

**Fix:** ticket 4, before the owner makes the key.

### N-6 (Low): the session key has no lock-state rule, and software keys pass silently

- The key is built without `setUnlockedDeviceRequired` (`FcDeviceModule.kt:123-129`), so it can sign while the phone is
  locked.
- Any StrongBox failure falls back, to software if that is all there is (`FcDeviceModule.kt:37-43`). The app reports
  `securityLevel` but never acts on it (`src/signin/device.ts:71-80`). The runner doesn't check it either. The
  attestation challenge is the key's name (`FcDeviceModule.kt:127`), so the chain wouldn't prove freshness.
- On iOS without a Secure Enclave, the raw private key goes in `UserDefaults` (`FcDeviceModule.swift:29-37`). That is
  the Simulator only, but the code is in device builds.
- `sign` (`FcDeviceModule.kt:69-77`) has no caller left in the app. It is a second way to ask for signatures.

**Fix:** ticket 5.

### N-7 (Low): cleartext is allowed everywhere

`usesCleartextTraffic` is on for the whole app (`app.json:37`), and updates come from `http://10.0.2.2:8787`
(`app.json:13`). That address means the computer only inside an emulator. On a real phone it is a private address on
whatever network the phone is on. The signature still stops a hostile server there, but it sees the runtime version
and update ID, and can withhold updates.

**Fix:** ticket 6, before any build for another person.

### N-8 (Low): nothing stops a debug-signed release

- A local release build is signed with React Native's public debug key (`reports/ov-1965/README.md`, "The release
  APK"). Anyone can sign an APK with it, and Android accepts that as an update to the same app, with its data and
  Keystore entries. Runners refuse its passkeys, but it could use an enrolled session key. `scripts/signin-walk.sh`
  prints the certificate and carries on.
- `android.allowBackup` isn't set, and Expo's default is true [E10]. The Keystore key isn't in a backup. Pins and
  account data would be, once ov-2022 stores them.

**Fix:** ticket 6.

### N-9 (Low): the app can't tell that updates are being withheld

A server can answer "nothing new" forever, or offer a fresh install an old signed update that is newer than its
embedded one but has a known hole. The README accepts this (`services/native/README.md:33-34`). It matters once an
update carries a security fix. Manifests have no expiry and the app shows no "last updated" warning.

**Fix:** ticket 7.

### N-10 (Low): the stand-in server is open to the network

`server.listen(port)` binds every interface (`local/server.mjs:296`), and `/log` needs no credential
(`server.mjs:289`). I read a logged row through the machine's non-loopback address ([proof](evidence/proof.mjs)). With
N-2, that log holds titles and thread text from a real runner. The emulator and `adb reverse` both reach loopback, so
nothing needs the wider bind.

**Fix:** ticket 7.

### Noted, no severity

- `README.md:13-16` and `local/signing.mjs:88` say the app refuses a manifest naming another algorithm. expo-updates
  logs that and carries on [E1]. It always verifies RSA with SHA-256, so this opens nothing, but our test's stand-in
  for the device check is stricter than the device. Ticket 7 corrects it.
  **Corrected by ov-2050:** the app does refuse it. `SignatureHeaderInfo` reads the name first, through
  `CodeSigningAlgorithm.parseFromString`, which throws on any but `rsa-v1_5-sha256`, on Android and iOS. The code that
  only logs is never reached.
- Runners check an Android app's certificate, not its package name (`android_apps.rs:88-96`). Any app the owner signs
  with a listed certificate counts. Use that key for nothing else.
- The list is compiled into runners (`android_apps.rs:26`). Taking out a leaked certificate needs a runner update,
  though removing it from `assetlinks.json` stops Play services sooner.

## Conditions for ov-2022

Proposed additions to its acceptance. Each needs a test.

| # | Condition | Why |
|---|---|---|
| C-1 | N-1 and N-4 are fixed first (tickets 1 and 3) | They turn an enrolled key into a signer for others |
| C-2 | Pins and the pin floor are stored by the native side and passed to `connect` on each dial. No pin means no dial. A pin is never taken from the relay or learned on first use | `file://` page storage is not a safe home for NA5. `ssh.rs:114` already refuses an empty pin; keep it |
| C-3 | Accepting signed pins from an Android assertion uses the certificate list, never a looser rule | `pins.ts:305` takes only `https://<app host>`, so the app's own assertion fails there and invites a shortcut |
| C-4 | The relay login is held natively and never enters the WebView. The web Worker's origin and `x-fc` checks stay as they are; the app gets its own route | `services/web/src/api.ts:111` and the `HttpOnly` cookie (`services/common/session.ts:101`) both assume a browser |
| C-5 | The native signer takes only an SSH login request for its own key and the expected user, and refuses other bytes | Stops the bridge from becoming a general signer, as N-1 is. It can't tell whose SSH session it is; C-1 covers that |
| C-6 | One session key per runner, deleted on sign-out and when the runner refuses it | The web does this (`session-key.ts:1-2,174-177`). `forgetSessionKey` has only a test caller |
| C-7 | Nothing in the app turns on `unstable_useExpoModulesBridge`, held by a test | It would give the page `signBytes` directly [E6] |

## What I did and didn't check

- **Read:** all of `services/native`'s app, module, signing and server code; the runner, client, relay and web code it
  depends on; and the published source of the locked Expo packages.
- **Ran:** `evidence/proof.mjs`, and the signing, server, sign-in, runner and core tests: 33 passed, 0 failed, 3
  skipped (they need a built `.fc-web`).
- **Not run on a device.** Play services, the Keystore, link handling, and the WebView's file and navigation behavior
  are from source, not observed. N-1 and N-4 deserve a check on a phone when they are fixed.
- **iOS is lighter.** Passkeys aren't built there (`FcDeviceModule.swift:76-82`).
- **ov-2022** was not reviewed as code; there is none.

## Expo source references

From the versions in `services/native/package-lock.json`. Android paths are under `expo/modules/…` in each package.

- **[E1]** expo-updates 58.0.24, `updates/codesigning/CodeSigningConfiguration.kt:46-54` (unsigned), `:70-72` (key ID),
  `:76-81` (algorithm only logged), `:93-96` (the check); `updates/UpdatesConfiguration.kt:129-134` (both exceptions
  default to false).
- **[E2]** expo-updates, `updates/loader/FileDownloader.kt:643-683` (directives), `:801` (asset hash), `:923-965`
  (manifest).
- **[E3]** expo-updates, `updates/selectionpolicy/LoaderSelectionPolicyFilterAware.kt:31-35,57`;
  `SelectionPolicies.kt:15-46`.
- **[E4]** @expo/config-plugins 58.0.14, `build/utils/Updates.js:320-328`.
- **[E5]** expo 58.1.4, `src/dom/base.ts`, `getBaseURL` and `getUpdatesBaseURL`.
- **[E6]** @expo/dom-webview 58.0.2, `webview/DomWebView.kt:149-152` (module bridge gate), `:194-206` (file access,
  bridge), `:208-250` (no URL override); expo `src/dom/webview-wrapper.tsx:38-39` (off by default).
- **[E7]** expo, `src/dom/webview-wrapper.tsx:55-59` (injection), `:117` (debugging), `:168-199` (messages).
- **[E8]** @expo/cli 58.1.26, `build/src/start/server/middleware/DomComponentsMiddleware.js:119-153`.
- **[E9]** @expo/dom-webview, `ios/DomWebView.swift:182-186`.
- **[E10]** @expo/config-plugins, `build/android/AllowBackup.js:37`.
