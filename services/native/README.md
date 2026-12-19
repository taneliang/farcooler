# Far Cooler native app

The Expo React Native app (ov-1945 spike; plan and walk in `reports/ov-1945/`).

    npm ci && npm test       the Node tests (test/*.test.mjs)
    npm run updates:serve    the local test setup: update server and stand-in runner
    npm run updates:publish  export the JavaScript and publish it as an update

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
