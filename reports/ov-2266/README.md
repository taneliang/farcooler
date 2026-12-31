# ov-2266: Android builds to Play's internal testing

**Android to Play** (`.github/workflows/android-play.yml`) builds
`services/native` as `com.farcooler.android.canary` and uploads it to internal
testing. It is started by hand, from `main`. It has not been run: it isn't on
`main` yet, and the first upload is the manager's to start. The strip fix
(ov-2265) is already in this branch's history.

## How it runs

| Job | Secrets | Does |
| --- | --- | --- |
| Number the build | `PLAY_SERVICE_ACCOUNT_JSON`, on its one step | versionCode: the commit count, or Play's highest + 1 |
| The core's wasm | none | as `native.yml` |
| Build the bundle | none | prebuild, `bundleRelease`, arm64 |
| Sign and upload | the four `ANDROID_UPLOAD_*` on the signing step; the service account on the upload step | `jarsigner`, then `r0adkll/upload-google-play` at the old job's commit |

All on Linux, in the `android-play` queue. No secret was made, changed or copied.

**Unlike the old job**, Gradle doesn't sign. Hundreds of packages' code runs in
the build, so it runs with no secret, as TestFlight's does (ov-2146). No cache
either (ov-2149).

## Time

Measured here, on a 12-core Linux machine, from nothing (Gradle's downloads
included):

| Step | Time |
| --- | --- |
| The core's wasm | 1 min 22 s |
| `bundleRelease` | 9 min 28 s |
| Signing | 7 s |

The two builds run one after the other. GitHub's runner has fewer cores, so
expect longer; the first run gives the real figure. If it is too slow, the only
large saving is caching Gradle's downloads, which ov-2149 rules out for a build
that gets signed.

## Checked here

- The real bundle built, with every Gradle download matching
  `gradle-verification.xml`. Its manifest has the new package and the versionCode
  given.
- `play-sign.sh`, with a throwaway key, replaced the debug signature, and the
  bundle verified with that one signer.
- Not checked, as it needs the secrets: that Play still takes the upload key and
  the service account, and that the upload goes through. A refused service
  account fails the first job.

## What is left

### Passkeys: the app can't reach a runner until this is done

The package is right in the app, and `app.canary.farcooler.com` is the host it
asks for. But `proto/android-apps.json` lists no certificate, so the host serves
no `assetlinks.json` and a runner refuses the assertion.

**Owner:** in Play Console, open Far Cooler Canary, then the app signing page
(under Test and release, App integrity), and copy the SHA-256 of the **app
signing key** certificate. Not the upload key's: Play signs what phones install
with its own. It is public.

Then one change adds it, and the canary web host and the runners take it when
they are next deployed:

```json
"app.canary.farcooler.com": [{ "package": "com.farcooler.android.canary", "sha256_cert_fingerprints": ["AB:CD:…"] }]
```

### Notifications: none on Android

This isn't the package or the certificate. Nothing is built, on three sides:

- The app asks only Apple for a token (`src/notices/native.ts`).
- The build has no `google-services.json`. **Owner:** in the canary Firebase
  project, check there is an Android app for `com.farcooler.android.canary`. The
  old job's `GOOGLE_SERVICES_JSON_CANARY` secret was optional and isn't one of
  the five.
- The relay records an `fcm` device and sends it nothing.

That needs a ticket of its own.

### Also

- The launcher icon is Expo's placeholder: `app.json` sets one for iOS alone.
- The signed over-the-air updates are off on Android as on iOS until a
  certificate is committed.
