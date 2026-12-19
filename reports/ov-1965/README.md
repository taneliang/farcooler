# ov-1965: Android sign-in with a Credential Manager passkey and a Keystore session key

This is item 6 of ov-1945's plan. Web Glacier doesn't change for the owner:
the list of Android builds starts empty, so the app host serves no new file
and every runner accepts what it accepted before.

## What changed

**One list of Android builds, with three readers.** `proto/android-apps.json`
lists, per app host, each Android build's package and the SHA-256 of its
signing certificate. It is empty.

- **The runner** (`crates/daemon/src/step_up.rs`) accepts an assertion from
  `https://<app host>`, as before, or from `android:apk-key-hash:<that
  hash>` for a listed certificate. This covers both places it checks an
  origin: a step-up's signature (which enrolls a session key) and the login
  proof from ov-1968. The origins come from
  `farcooler_protocol::android_apps`.
- **The client's own check** (`crates/web/src/passkey.rs`), made before a
  signature leaves it, uses the same origins.
- **The app host** (`services/web/src/assetlinks.ts`) serves
  `/.well-known/assetlinks.json` from the list, with
  `delegate_permission/common.get_login_creds` alone. When the list has
  nothing for the host, or any entry is malformed, it serves a 404 as
  today. `/.well-known/webauthn` is still never served.
- **sshd** checks no origin. It does check that the client data starts with
  `{"type":"webauthn.get","challenge":"…","origin":"…"`. A real-sshd test
  now signs in with an assertion in Play services' shape (its
  `androidPackageName` after the origin) and passes.

Only release certificates the owner holds go in the list. A test refuses
React Native's public debug keystore by name.

**The app** (`services/native`):

- **`src/signin`** turns Credential Manager's JSON into the two signers
  fc-web takes from a browser: `assert`, which answers
  `{authenticatorData, clientDataJSON, signature}`, and a session key's
  `sign`, which answers r then s. It also writes the fence's lines for the
  passkey and the session key.
  - The requests are the web client's (`device.ts`): ES256 only, a
    discoverable credential, no attestation.
  - Verification is asked for only where enrolling a key needs it.
  - Credential Manager's refusals become the words the screens read:
    `declined`, `exists`, `no_provider` and `failed`.
- **fc-device** gains `signBytes`, which signs raw bytes the way an SSH login
  does, and `forgetSessionKey`. Both are on Android and iOS.
- **R8:**
  - fc-device ships `consumer-rules.pro` with androidx's keep rule for
    `androidx.credentials.playservices.**`, so every release build that
    includes the module keeps the provider.
  - `app.json` turns R8 on explicitly (`enableMinifyInReleaseBuilds`).
- **The stand-in runner** (`local/server.mjs`) now follows the runner's
  rules:
  - origins from the list, plus `--android-cert` for a local build's own key;
  - the fence's passkey line;
  - sshd's client-data prefix;
  - a session key enrolled only by a login that verified the person, and
    only once;
  - reconnects signed by that key.
- **The device checks**:
  - "Sign in with a passkey" runs the whole flow: make the passkey, sign in
    with the person verified, enroll the Keystore key with that login, then
    reconnect twice with the key and no prompt.
  - "Make the session key" signs a runner challenge with the Keystore key
    alone. An emulator can run this one.
  - Both reach the computer at `127.0.0.1:8787` through `adb reverse`, so a
    phone works the same way an emulator does.

## Tests

- **Rust:**
  - `farcooler-protocol`: the list reads and holds no debug key, an origin is
    the certificate's hash in base64url, and a malformed entry makes the
    whole list unreadable.
  - `farcooler-daemon`:
    - `verify` accepts a listed app's verified assertion and refuses an
      unlisted, unverified or other-certificate one;
    - a real sshd admits the Android-shaped login;
    - `login_proof` reads that login only when the app is listed.
  - The whole `crates/web` suite, including its new Android case.

  76 passkey, step-up and session-key tests pass in the daemon and protocol
  crates, and clippy is clean (`-D warnings`). The web crate also compiles
  for wasm32.
- **Web Worker:** `test/assetlinks.test.ts` (no file while the list is empty,
  the statement a listed app gets, nothing for a malformed list), with
  `headers.test.ts` and the related suite.
- **The app's real output, read by the runner's own Rust.** The tests
  above check the app against `local/server.mjs`, a JS copy of the runner's
  rules. To keep that copy honest, `test/signin-fixture.test.mjs` drives
  `src/signin` over the fake module and records, for both app hosts:
  - what the module answered (Credential Manager's JSON, the Keystore's DER);
  - what the app made of it: the passkey's line, a verified assertion over an
    SSH login for that passkey, the session key's line, and its r‖s over a
    reconnect.

  These go in `test/fixtures/android-signin.json`. The test replays the
  recorded answers through the app's code and must get the same output. So
  a change to `src/signin` fails until the fixture is remade
  (`FC_WRITE_FIXTURE=1`), and then the Rust reads the new one:
  - `crates/web` `an_android_sign_in_reads_as_the_browsers`: fc-web's
    `public_line_for` and `session_key::public_line` give the app's lines.
    `signature_blob_from` takes the assertion from the listed build's
    origin only, and its r and s verify. The session key's `signature_blob`
    verifies against the app's line through `ssh-key`.
  - `crates/daemon` `the_android_apps_login_enrolls_its_keystore_key`:
    `login_proof` reads the app's assertion as an SSH login and gives its
    session id. Then `client.enroll_session`, with that as ov-1968's login
    proof, writes the app's key beside the passkey's line. It is refused
    while the list names no build, and enrolls only once. The written key
    verifies the app's reconnect. A test-only list
    (`step_up::tests::listing`) stands in for a listed build.
  - A landing that edits the fixture runs both. `crates/web` is a workspace
    of its own, so the landing check never saw the files its tests
    `include_str!`. It does now, and that also covers the relay's passkey
    proof.
- **The app** (`npm test`: 28 pass. The 3 that skipped for want of `.fc-web` ran too, since the APK build made it here):
  - `test/signin.test.mjs` walks the device check through the app's own code
    over a fake module that answers as Play services and the Keystore do:
    - a listed build signs in, then reconnects with no prompt, with two
      prompts in all;
    - an unlisted build, or another certificate, is refused;
    - a login that verified nobody enrolls nothing, and a login enrolls only
      once;
    - client data in another key order is refused, as sshd would refuse it;
    - the emulator's session-key check passes;
    - the refusal words come out right;
    - the requests' shapes, base64, and DER to r‖s are checked (300
      signatures);
    - OpenSSH's own `ssh-keygen -l` reads both lines;
    - the R8 rule is in place.
  - `npx tsc --noEmit` passes.

### The release APK, built and checked on Carson

- **Built:** `expo prebuild --platform android`, then `assembleRelease`
  for x86_64 with R8 on (`--max-workers 2`, lowest priority). The APK is
  30 MB. fc-device's new Kotlin (`signBytes`, `forgetSessionKey`) compiled,
  with the consumer rules and `enableMinifyInReleaseBuilds` in place.
  - The toolchain (JDK 21, platform 37.0, build-tools 37, NDK 27.1) went
    into the step's build folder.
  - The cold Gradle build took 35 minutes and then failed: the bundle needs
    fc-web's wasm in `.fc-web`, so the owner's steps below now build it.
    With the wasm in place, the second build took 5 minutes.
- **`scripts/signin-walk.sh --apk-only`** (new: the APK checks alone, with
  no device) passes on that APK:
  - `R8 kept CredentialProviderPlayServicesImpl`. `signBytes` and
    `forgetSessionKey` are in the dex as the module's function names.
  - It reads the signing certificate. This build is signed with React
    Native's public debug key (`FA:C6:17:…`), which the protocol test keeps
    out of the list, so it can never be listed.
- **Two bugs in the walk, found by running it, now fixed:**
  - Under `pipefail`, `grep -q` exits at its first match, so dexdump died of
    SIGPIPE and a kept provider read as "R8 stripped". The dump now goes to
    a file first.
  - build-tools 37's apksigner writes `V2 Signer: certificate SHA-256
    digest`. The script only read `Signer #1 certificate`, so it got an
    empty certificate and carried on. It now reads both forms, and stops
    when it finds none.

### The emulator walk: run, and the guest starved again

One headless emulator ran in software: the AOSP Android 30 image, 2 cores,
lowest priority.

- It booted in 30.5 minutes (1,830 s).
- Carson's load stayed at 7–17 while it ran.
- Both install attempts failed with `Failure calling service package:
  Broken pipe`. The guest's system_server died during the install
  (`DeadSystemException`; the guest's own load was 13.6 on 2 cores), and
  the second try, after a full restart, failed the same way.
- I stopped the emulator after the second failure. So the device half, the
  Keystore key signing on ART and `no_provider` from Credential Manager,
  ran on no device here.
- ov-1945 got this image to install once, with 4 cores. I didn't try 4,
  to stay under the load limit.

What covers that half now:

- The Kotlin compiled into the release build.
- The app's JS over the fake module is checked against the stand-in, and
  its output against the runner's real Rust (above).
- The phone test below is the one run on a real device.

The fix that lasts is KVM for the engine's user (`sudo usermod -aG kvm
<user>`, then a new login). With it, the walk is one command against
`system-images;android-36;google_apis_playstore;x86_64`.

## On a phone: the owner's steps (the one test that needs one)

You need: an Android phone with Google Play services, a Google account signed
in, a screen lock set, USB debugging on, and a computer with this branch, the
Android SDK's `platform-tools` and `build-tools`, and Node.

1. **Make the release signing key** (it stays yours; never commit it):
   `keytool -genkeypair -keystore farcooler-release.p12 -storetype PKCS12 -alias farcooler -keyalg RSA -keysize 4096 -validity 10000`
2. **Read its fingerprint:**
   `keytool -list -v -keystore farcooler-release.p12 -alias farcooler | grep SHA256:`
   gives `AA:BB:…` (32 pairs).
3. **List it for canary.** In `proto/android-apps.json`, under
   `app.canary.farcooler.com`, add
   `{"package": "dev.farcooler.spike", "sha256_cert_fingerprints": ["AA:BB:…"]}`.
   Land it. The canary web deploy then serves it, and canary runners
   built from it take its origin.
4. **Check Google sees it:**
   `curl https://app.canary.farcooler.com/.well-known/assetlinks.json`
   shows the statement. Then
   `curl 'https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://app.canary.farcooler.com&relation=delegate_permission/common.get_login_creds'`
   lists `dev.farcooler.spike`. Play services caches this, so allow a few
   minutes.
5. **Build and sign the release APK**, in `services/native`:
   - `npm ci`
   - fc-web's wasm, which the bundle carries:
     `../../crates/web/test-module.sh /tmp/fcweb && node scripts/core-module.mjs --from /tmp/fcweb`
     (without it Metro fails with "Failed to get the SHA-1 for
     .fc-web/farcooler_web.js")
   - `npx expo prebuild --platform android`
   - `cd android && ./gradlew assembleRelease --max-workers 2`
   - With `B` as the newest `$ANDROID_HOME/build-tools` directory:
     `$B/zipalign -p -f 4 app/build/outputs/apk/release/app-release.apk aligned.apk && $B/apksigner sign --ks ../farcooler-release.p12 --out signed.apk aligned.apk`
6. **Run it:** plug the phone in, then from `services/native` run
   `scripts/signin-walk.sh android/signed.apk out --play`. It does three
   things:
   - checks that R8 kept the provider;
   - starts the stand-in on the computer (its RP ID is
     `app.canary.farcooler.com`, and your certificate is now listed);
   - installs the app and runs the device checks.

   When the sheets appear:
   - **First sheet** (create a passkey): accept it with your fingerprint or
     screen lock.
   - **Second sheet** (sign in): accept it the same way.

   The walk ends with `walked`. The device shows:
   - **Sign in with a passkey:** `signed in from android:apk-key-hash:…;
     session key tee enrolled, 2 reconnects with no prompt` (or `strongbox`).
   - **Make the session key:** `tee (hardware)` or `strongbox (hardware)`,
     with a longer attestation chain than the emulator's software root.
7. **Send back** the `out/` directory: `local-log.json`, `android-signin.png`
   and `cert.json`.

What the phone shows that nothing here can:

- Play services' real client data passes sshd's prefix rule. The stand-in
  refuses any other key order, so a pass means a real sshd would take it.
- The real RP ID works through `assetlinks.json`.
- The Keystore key is hardware-backed.
- The release build's R8 kept the provider.

## What's left

- **A real remote runner: ov-2022.** The app has both signers now. The dial
  is the rest of plan item 4, which ov-1964 left until the app could sign:
  an `RTCPeerConnection` and fc-web's `connect` in the hidden component,
  handed `passkeyAssert` and `sessionKey(...).sign` across the DOM bridge,
  where a browser hands it `navigator.credentials.get` and WebCrypto.
  ov-2022 is filed for it, and its acceptance keeps the app's signed output
  matching this ticket's fixture.
- **The stable host's entry** in the list waits for a stable release build.
- **The package name** is still the spike's `dev.farcooler.spike`. If the
  store build takes another, it is one edit in `app.json` and one in the
  list.
