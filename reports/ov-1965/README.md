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
- **The app** (`npm test`, 23 pass, 3 skip as before for want of `.fc-web`):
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

### The emulator walk: written, not run

`scripts/signin-walk.sh <release apk> <out> [--play]` does three things:

- Checks the release APK's dex for
  `CredentialProviderPlayServicesImpl`, which proves R8 kept the provider.
- Reads the APK's signing certificate and starts the stand-in with it.
- Installs the app, runs the device checks, and checks what the device
  answered:
  - the session key was checked;
  - with `--play`, a sign-in from this APK's origin with two reconnects;
  - without Play services, `no_provider`.

I did not run it on Carson:

- The engine's user is not in the `kvm` group, so a guest runs in software.
- ov-1945 and ov-1963 each tried that on the only image that stays up, and
  its system_server was starved until installs failed. Nothing about the
  machine has changed since.
- Even up, that AOSP image has no Play services. And a debug-signed build is
  in no `assetlinks.json`. So an emulator can show the Keystore half and
  that Credential Manager is reached, never a passkey.

The fix that lasts is KVM for the engine's user (`sudo usermod -aG kvm
<user>`, then a new login). With it, the walk above is one command against
`system-images;android-36;google_apis_playstore;x86_64`. No toolchain or
APK was built here for the same reason: the walk is the only thing that
would use them.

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
   - `npm ci && npx expo prebuild --platform android`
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

- **A real remote runner.** The app has both signers now. Signing in to a
  real remote runner is ov-1964's deferred dial: an `RTCPeerConnection` and
  fc-web's `connect` in the hidden component. That dial should hand fc-web
  `passkeyAssert` and `sessionKey(...).sign` across the DOM bridge, where a
  browser hands it `navigator.credentials.get` and WebCrypto.
- **The stable host's entry** in the list waits for a stable release build.
- **The package name** is still the spike's `dev.farcooler.spike`. If the
  store build takes another, it is one edit in `app.json` and one in the
  list.
