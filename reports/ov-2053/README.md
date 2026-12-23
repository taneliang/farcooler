# ov-2053: the iPhone app signs in with a passkey

**The code is done, but it has run on no iPhone or Mac.** The builder had neither. What each check below shows, and
what only a phone can show, is said beside it. No iPhone build can sign in until the owner's Apple team is listed.

## What changed

- **The passkey** (`services/native/modules/fc-device/ios/Passkeys.swift`) is made and used through
  `ASAuthorizationController`, in place of the two "not in the spike" errors.
  - iOS gives a new passkey's public key only inside its attestation object. `src/signin/webauthn.ts` reads it there,
    and refuses anything but an ES256 key for the ID iOS named.
  - Apple's errors reach the screens as the words Android's do: `declined`, `exists`, `no_provider`, `failed`.
- **The association file.** The app host serves `/.well-known/apple-app-site-association` from
  `services/web/src/apple-apps.json`, with `webcredentials` alone. The list starts empty, and then the file is a 404.
- **The app's side.** `app.json` asks for both app hosts. A test build asks for canary alone.
- **The runner needs no change.** iOS writes `https://<app host>` as the origin, the same as the web page's.
- **The session key follows N-6** (below).
- **A check that needs no computer.** An iPhone can't reach a computer's port 8787 as Android does over USB. So the test
  build has "Try a passkey with no runner": it makes a passkey, signs a made-up login, and shares the result.

## Checks

| What | How | Result |
|---|---|---|
| The runner accepts the app's sign-in | `crates/daemon`: `login_proof` and `client.enroll_session` read `ios-signin.json`, with nothing listed | Pass (57 sign-in, step-up and session-key tests) |
| fc-web takes the app's two signers | `crates/web`, `an_apps_sign_in_reads_as_the_browsers` | Pass (15, with the assertion checks) |
| The app's own code | `npm test` in `services/native`, and `tsc` | 110 pass, 5 skipped (no `.fc-web` or Java here) |
| The association file | `services/web`, `apple-association.test.ts` and the rest of the suite | Pass |
| The entitlement | `expo prebuild --platform ios`, both builds | Right hosts in each, and the normal one matches what `testflight.mjs` signs with |
| The Swift compiles | Swift 6.4 on Linux, against stand-ins I wrote for Apple's and Expo's headers | No errors, device and Simulator code |

- **`ios-signin.json` is not from an iPhone.** A fake module made it, answering in the shape iOS is documented to. The
  app's real code turned those answers into what the Rust reads.
- **The Swift check is weak evidence.** It catches mistakes in our code, but the stand-ins are only as right as my
  reading of Apple's docs. `native.yml`'s iOS job is the first real compile, and it runs on landing.
- The origin `https://<app host>` comes from
  [Corbado](https://www.corbado.com/blog/webauthn-origin-validation-native-apps) and an iOS log on
  [Apple's forum](https://developer.apple.com/forums/thread/772217). Apple's own docs don't state it.
- **Android's walk on an emulator hasn't been run.** A check's result now keeps the bare word (`no_provider`) apart from
  the platform's reason. A Node test runs the app's result through the code `signin-walk.sh` now decides with
  (`scripts/signin-verdict.mjs`).
- The iOS job now also asks for a passkey in the Simulator. The build is unsigned, so iOS should refuse it. The answer is
  logged and doesn't decide the job.

## The owner's steps

There are two builds. **The app** goes to TestFlight from GitHub, from your phone (ov-2067). It has nowhere to use a
passkey until ov-2022. **The test build** can try one today, but needs a Mac. I recommend step 1 now, and step 2 only
if you want to see a passkey work before ov-2022.

### 1. The app, from the phone, now

1. On developer.apple.com, open Certificates, Identifiers & Profiles, then Identifiers, then `com.farcooler.ios.canary`.
   Turn on **Associated Domains** and save. The app now asks for it, so **an upload stops until this is on**.
2. Follow `reports/ov-2067/README.md`: run TestFlight's `check` in GitHub Actions, then `upload`, then install.
3. Under Account, then Membership details, note the **Team ID** (10 characters) and send it to the orchestrator. It isn't
   secret. An agent then sets it as `TEAM` in `services/web/src/apple-association.ts`, adds `com.farcooler.ios.canary` to
   `apple-apps.json` beside it, under `app.canary.farcooler.com`, and lands both. This can wait for ov-2022.
4. Once canary's web is deployed, run `check` again. Its "Associated domain" row should say the host "names this app".
   Apple's own copy can take up to 24 hours more.

### 2. The test build, on a Mac signed in to your Apple account in Xcode (optional)

**This needs a Mac, so it waits until Jan 6.** ov-2067's workflow refuses a test build on purpose, and I left that alone.

First, from a browser: add an App ID, explicit, `dev.farcooler.spike.test`, with **Associated Domains** and **Push
Notifications** on. In App Store Connect, add a new iOS app with that bundle ID, and in its TestFlight tab an internal
testing group with only yourself in it. An agent adds `dev.farcooler.spike.test` to `apple-apps.json`, as in step 1.3.
Wait until `https://app.canary.farcooler.com/.well-known/apple-app-site-association` shows it before you install.

Then on the Mac. The certificate and its key are made in its keychain and stay there. In `services/native`, with your
Team ID:

    export FC_TEST_BUILD=1 TEAM=<Team ID>
    npm ci
    ../../crates/web/test-module.sh /tmp/fcweb && node scripts/core-module.mjs --from /tmp/fcweb
    npx expo prebuild --platform ios --clean
    # Each upload needs a new build number; prebuild writes 1.
    plutil -replace CFBundleVersion -string $(date +%s) ios/FarCoolerTest/Info.plist
    xcodebuild -workspace ios/FarCoolerTest.xcworkspace -scheme FarCoolerTest -configuration Release \
      -destination 'generic/platform=iOS' -archivePath /tmp/fc.xcarchive -allowProvisioningUpdates \
      DEVELOPMENT_TEAM=$TEAM CODE_SIGN_STYLE=Automatic archive
    plutil -create xml1 /tmp/fc.plist
    plutil -insert method -string app-store-connect /tmp/fc.plist
    plutil -insert destination -string upload /tmp/fc.plist
    plutil -insert teamID -string $TEAM /tmp/fc.plist
    xcodebuild -exportArchive -archivePath /tmp/fc.xcarchive -exportOptionsPlist /tmp/fc.plist -allowProvisioningUpdates

These commands haven't been run.

### 3. The test build, on the iPhone

1. When App Store Connect asks about encryption, answer for standard encryption only. Add the build to your group.
2. Install **TestFlight** from the App Store, then the app from inside it.
3. Open **This device** and tap **Try a passkey with no runner**. Accept both sheets.
4. It should say `a passkey signed a made-up login from https://app.canary.farcooler.com`. Tap **Send the result** and
   send it to the orchestrator. An agent puts it in `ios-signin.json`, where the runner's own Rust checks a real
   iPhone's answers. It holds public keys and signatures, and nothing it holds can sign in.
5. If it says `failed (… 1004 …)`, iOS doesn't have the association yet. Wait for Apple's copy, then reinstall.
6. Afterwards, delete the "Far Cooler" passkey named "owner" in the Passwords app. Check that it's this one: your web
   passkey is for the same site. Then delete the app, expire the
   build in TestFlight, and have it taken off the list.

### Where the signing keys are

This ticket adds no key, secret or signing job. For the app, Apple holds the certificate, and the App Store Connect key
is the one you put in GitHub's `release` environment (ov-2067). For the test build, everything stays on your Mac.

## Security

### N-6 on iPhone

| Rule | Now |
|---|---|
| Signs only while unlocked | The key is made `WhenUnlockedThisDeviceOnly`. A locked phone's signature fails, so ov-2022's reconnect must wait |
| No software key | A phone with no Secure Enclave gets an error and uses the passkey each time. The software key compiles for the Simulator only |
| One way to sign | `sign` is gone from the iOS module and the shared interface. Android's Kotlin still has it, unused, for N-6's own ticket |

### What a reviewer should know

- **The association list is the only gate on iPhone.** Android has a second one: the runner checks the app's
  certificate. An iPhone app looks like the web page to the runner. So the owner's Team
  ID is fixed in the code, apart from the list. The list takes only `com.farcooler.` and `dev.farcooler.` bundle IDs, with no
  wildcard, and one bad entry serves nothing. An entry covers every build under its ID, so `com.farcooler.ios.canary`
  would also cover the old Swift canary. **The owner should review any change to either file.**
- **Taking an app off the list is slow.** Apple's copy refreshes within 24 hours, and a phone checks about weekly. To
  stop a passkey at once, remove it on the runner.
- **`signBytes` still signs any bytes** the app hands it. ov-2026's C-5 covers that in ov-2022.
- **The enclave key's sealed blob is in the app's defaults**, so it is in backups. Only the enclave that made it can
  open it.

### Independent review

It read the change before the rebase onto ov-2067. Since then the list also takes `com.farcooler.` IDs, which it did not see.

An agent that hadn't written the code read the change. It found no Critical or High problem, and no way for anyone to
gain a signature, key or login while the list is empty. This doesn't replace the ticket's own security gate.

| Severity | Finding | What happened |
|---|---|---|
| Medium | The list accepted any Apple team's app | **Fixed.** One team, fixed in the code. A test lists another team's app and gets nothing |
| Low | On a real iPhone, the test build trusted whatever app answered on `127.0.0.1:8787`. That app could have had the owner replace their real passkey | **Fixed.** A real iPhone never asks it, and hides the two checks that did |
| Low | Taking an app off the list isn't prompt | **Documented**, here and in `services/native/README.md` |
| Info | One of our errors contained "already", so it read as `exists` | **Fixed** |
| Info | The iPhone's answers are made up until a phone gives real ones | Said above. Step 3 gets them |
