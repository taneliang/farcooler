# Far Cooler native app

The Expo React Native app (ov-1945 spike; plan and walk in `reports/ov-1945/`).

    npm ci && npm test       the Node tests (test/*.test.mjs)
    npm run updates:serve    the local test setup: update server and stand-in runner
    npm run updates:publish  export the JavaScript and publish it as an update

## The test build (ov-2044)

The device checks, the core's cost screen and the log the walks wait on talk to
`http://127.0.0.1:8787`, which on a phone is whatever app holds that port. So
they are only in a **test build**, made with `FC_TEST_BUILD=1`. The flag is off
by default, and a normal build has none of that code
(`test/test-build.test.mjs` exports the app and looks).

    export FC_TEST_BUILD=1                    # for every step below
    npx expo prebuild --platform android --clean
    (cd android && ./gradlew assembleRelease --max-workers 2)

- It is another app: package `dev.farcooler.spike.test`, links
  `farcooler-spike-test://`, its own Keystore and its own update runtime. Its
  checks sign with the key `fc-test-session`, which no runner enrolls.
- The walks (`scripts/android-walk.sh`, `core-walk.sh`, `lock-walk.sh`,
  `signin-walk.sh`, `pane-device-shots.sh`), and `native.yml`'s iOS smoke test
  and Android emulator walk (ov-2043), need one.
- **Always prebuild with `--clean` when switching** between the two. Gradle
  doesn't know about the flag and could reuse the other build's JavaScript.
  Bundling with the flag stops if `android/` or `ios/` was prebuilt without it.
- Never distribute one. For `signin-walk.sh --play`, sign it with a key of its
  own and list `dev.farcooler.spike.test` with that certificate for canary
  (`proto/android-apps.json`) only while you walk it.

## DOM pages are locked (ov-2046)

Script in a DOM component's page can't leave the page, call out, or read the
app's files. `src/dom/lock.ts` holds the rules and says which file applies each.

- **To add a DOM component:** write it in `src/dom/`, then export
  `lockedPage(YourComponent)` from `src/dom/pages.tsx` and draw that. It takes
  the component's own props and a `style`; web view options aren't the caller's.
  `test/dom-lock.test.mjs` fails on a component drawn any other way.
- **A page has no network.** It gets data from its props and asks the native
  side for the rest through an action. Only WebRTC works from a page.
- **In development** (`expo start`) Metro serves the page over the network, so
  the policy and the network block are off. The navigation lock stays on.
- **To see it hold on a device:** `scripts/lock-walk.sh <apk> <shots dir>`, on
  a test build.

## Over-the-air updates are signed (ov-2007)

The app downloads only updates signed by the owner's key. `app.json` pins
the certificate (`updates.codeSigningCertificate: ./certs/certificate.pem`,
keyid `main`, `rsa-v1_5-sha256`), and the build compiles it in. On every check,
expo-updates refuses a manifest that has no `expo-signature`, names a
different keyid or algorithm, or doesn't verify against that certificate. The
manifest lists the SHA-256 of the bundle and of each asset, and expo-updates
checks those too, so the one signature covers everything the update ships.
`test/signing.test.mjs` shows a good update being taken and these updates
being refused: unsigned, signed by another key, changed after signing,
garbled, and a certificate not issued for code signing.

### Where the key lives

- **The private key** (`private-key.pem`) stays on the owner's own machine,
  outside any git checkout: `~/.config/farcooler/update-signing/`, mode 600,
  with an offline copy in the owner's password manager. `local/sign.mjs`
  refuses a key inside a checkout, and `.gitignore` keeps out `keys/` and
  `*private-key*.pem`.
- **Never on the update host.** The host (`local/server.mjs` today, a Worker
  and R2 bucket later) holds signed manifests and assets, nothing else. It
  builds no manifest and signs nothing. It serves `manifest-<platform>.json`
  as stored and puts its `manifest-<platform>.sig` in the `expo-signature`
  header. Someone who controls the host can stop updates or serve old ones,
  but can't make the app run code the owner didn't sign. A test checks the
  server imports no signing code.
- **Not in CI secrets** either. A key CI could read would be as easy to
  reach as the deploy itself (S-1, ov-1922 question 4). Releases are signed
  by hand, on the owner's machine.
- **The certificate** (`certs/certificate.pem`) is public and committed. Each
  build pins the certificate it was built with. Until the owner commits theirs,
  CI's never-distributed Simulator build generates a throwaway one.

### How a release signs

1. Export the update on any machine:
   `npm run updates:publish -- --platform android --origin https://<update host>`.
   Without a key this writes an unsigned manifest, which the app refuses.
2. On the owner's machine, sign that update's directory (the asset URLs under
   `--origin` are part of what's signed):

       node local/sign.mjs local/store/<runtime>/<update> \
         --key ~/.config/farcooler/update-signing/private-key.pem \
         --origin https://<update host>

   On the owner's machine, steps 1 and 2 can be one step:
   `FC_UPDATE_SIGNING_KEY=<key> npm run updates:publish -- ...`.
3. Upload the directory unchanged. Its `manifest-*.json` and `manifest-*.sig`
   go with it, and the host only serves them.

### The owner's one-time setup

Run these on your own machine, from `services/native`:

    mkdir -p ~/.config/farcooler/update-signing && chmod 700 ~/.config/farcooler/update-signing
    npx expo-updates codesigning:generate \
      --key-output-directory ~/.config/farcooler/update-signing \
      --certificate-output-directory certs \
      --certificate-validity-duration-years 10 \
      --certificate-common-name 'Far Cooler updates'
    chmod 600 ~/.config/farcooler/update-signing/private-key.pem
    git add certs/certificate.pem    # the public half only

Store a copy of `private-key.pem` in your password manager, then commit
`certs/certificate.pem`. Builds made after that commit pin your certificate.

**Changing the key needs a new native build.** The certificate is compiled
into each build, and expo-updates has no revocation. If the key is lost, no
update reaches the installed builds until they install a new build. If the
key leaks, ship a build that pins a new certificate. The old builds keep
trusting the leaked key until they're replaced.
