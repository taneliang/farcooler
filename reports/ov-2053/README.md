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
| The app's own code | `npm test` in `services/native`, and `tsc` | 99 pass, 5 skipped (no `.fc-web` or Java here) |
| The association file | `services/web`, `apple-association.test.ts` and the rest of the suite | Pass |
| The entitlement | `expo prebuild --platform ios`, both builds | Right hosts in each `.entitlements` |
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

This installs the **test build**. The normal app has nowhere to use a passkey until ov-2022.

### 1. From the phone's browser, now

1. On developer.apple.com, open Account, then Membership details. Note the **Team ID** (10 characters).
2. Under Certificates, Identifiers & Profiles, open Identifiers and add an **App ID**: explicit,
   `dev.farcooler.spike.test`. Turn on **Associated Domains** and **Push Notifications**.
3. On appstoreconnect.apple.com, add a **new app** for iOS with that bundle ID. Any free name and SKU will do.
4. In that app's TestFlight tab, make an **internal testing** group with only yourself in it.
5. Send the orchestrator the Team ID. It isn't secret. An agent then sets it as `TEAM` in
   `services/web/src/apple-association.ts`, adds `dev.farcooler.spike.test` to `apple-apps.json` beside it, under
   `app.canary.farcooler.com`, and lands both.
6. Once canary's web is deployed, open `https://app.canary.farcooler.com/.well-known/apple-app-site-association`. It
   should show `<Team ID>.dev.farcooler.spike.test`. Apple's own copy can take up to 24 hours, so do this before installing.

### 2. On a Mac signed in to your Apple account in Xcode

**This step needs a Mac, so it waits until Jan 6 unless you choose otherwise** (below). The certificate and its key
are made in that Mac's keychain and stay there. In `services/native`, with your Team ID:

    export FC_TEST_BUILD=1 TEAM=<Team ID>
    npm ci
    ../../crates/web/test-module.sh /tmp/fcweb && node scripts/core-module.mjs --from /tmp/fcweb
    # Only if certs/certificate.pem isn't committed yet: a throwaway for this build.
    npx expo-updates codesigning:generate --key-output-directory /tmp/fc-throwaway \
      --certificate-output-directory certs --certificate-validity-duration-years 1 --certificate-common-name throwaway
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

Don't commit the throwaway certificate. These commands haven't been run.

### 3. On the iPhone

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

### The choice, if you don't want to wait for a Mac

A GitHub macOS job could build and upload from here. It needs an App Store Connect API key stored in GitHub, so a
signing credential would leave your hands. The ticket rules that out, so I built none. I recommend waiting for the Mac.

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
  ID is fixed in the code, apart from the list. The list takes only `dev.farcooler.` bundle IDs, with no wildcard, and
  one bad entry serves nothing. **The owner should review any change to either file.**
- **Taking an app off the list is slow.** Apple's copy refreshes within 24 hours, and a phone checks about weekly. To
  stop a passkey at once, remove it on the runner.
- **`signBytes` still signs any bytes** the app hands it. ov-2026's C-5 covers that in ov-2022.
- **The enclave key's sealed blob is in the app's defaults**, so it is in backups. Only the enclave that made it can
  open it.

### Independent review

An agent that hadn't written the code read the change. It found no Critical or High problem, and no way for anyone to
gain a signature, key or login while the list is empty. This doesn't replace the ticket's own security gate.

| Severity | Finding | What happened |
|---|---|---|
| Medium | The list accepted any Apple team's app | **Fixed.** One team, fixed in the code. A test lists another team's app and gets nothing |
| Low | On a real iPhone, the test build trusted whatever app answered on `127.0.0.1:8787`. That app could have had the owner replace their real passkey | **Fixed.** A real iPhone never asks it, and hides the two checks that did |
| Low | Taking an app off the list isn't prompt | **Documented**, here and in `services/native/README.md` |
| Info | One of our errors contained "already", so it read as `exists` | **Fixed** |
| Info | The iPhone's answers are made up until a phone gives real ones | Said above. Step 3 gets them |
