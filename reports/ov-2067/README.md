# ov-2067: the iPhone app goes to TestFlight from GitHub

`.github/workflows/testflight.yml` ("TestFlight" under Actions) checks Apple's
side, then builds, signs and uploads the app. You start it by hand. **It has not
run yet**: no Mac and no secret is reachable from here, so its first run is
yours. "Not shown yet" lists what that run has to prove.

## Your steps, from the iPhone

Use Safari. If a page hides a button, choose Request Desktop Website.

**1. Check where the secrets are.** GitHub, the repository, Settings, Secrets and
variables, Actions.

- They should be under **Environment secrets**, `release`. The upload reads four:
  `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_P8`, `APPLE_TEAM_ID`.
- If any are still under **Repository secrets**, the upload works, but any branch
  could read them. GitHub never shows a secret again, so you can't move one: set
  it again under `release` (step 3 makes a new key), then delete the repository
  copy. ov-1942 lists the Mac and Cloudflare ones, which need the same.
- `IOS_CERTIFICATE` and `IOS_CERTIFICATE_PASSWORD` aren't needed. You can delete them.

**2. Run the check.** Actions, TestFlight, Run workflow, branch `main`, action
`check`. It takes about a minute and changes nothing. Open the run: the table
says how each thing stands. ❌ stops an upload, ⚠️ is worth doing, ℹ️ is only
information, ❔ could not be read. The run is green only when it says "Ready to
upload". If it says "It could not be told", nothing is known to be wrong: run it
again. If the same row stays ❔, make a new Admin key (step 3).

**3. Fix what it marks.** Only you can do these:

| The table says | Do this |
|---|---|
| An agreement has to be signed | developer.apple.com/account, sign in as the Account Holder, accept it |
| The key is refused, or isn't Admin | appstoreconnect.apple.com, Users and Access, Integrations, App Store Connect API, +, access **Admin**. Download the `.p8` (Apple gives it once). Set `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID` and `APP_STORE_KEY_P8` under `release`. The `.p8` may be pasted as text or as base64; in Shortcuts, Select File, Base64 Encode, Copy to Clipboard makes the base64. Then delete the file and revoke the old key |
| `APPLE_TEAM_ID` isn't set | developer.apple.com/account, Membership details |
| The bundle ID isn't registered | developer.apple.com/account, Identifiers, +, App IDs, App. Explicit, `com.farcooler.ios.canary`, with Push Notifications and Associated Domains ticked |
| Turn on a capability | The same page: open the bundle ID, tick it, Save |
| No app record | App Store Connect, Apps, +, New App: iOS, any free name, that bundle ID, any SKU. Apple has no other way to make one |
| No internal group | The app, TestFlight, + by Internal Testing. Tick **Enable automatic distribution**, then add yourself |

Run `check` again until it says "Ready to upload".

**4. Upload.** Run workflow again with action `upload`. It checks again, then
builds and signs. Allow 30 to 60 minutes, longer if Nightly or Canary has the
Mac first.

**5. Install.** The TestFlight app shows the build, usually within 15 minutes of
the upload. If the old Swift Far Cooler (Canary) is on the phone, delete it
first: this replaces it, and its old data is no use to the new app. A build stops
working after 90 days, so upload again before then.

Expect the spike: it opens on example data, and can't open a `farcooler web`
address, which is plain HTTP (ov-2049). Passkey sign-in on iPhone is ov-2053.

**Each new version is a new upload.** Until you make the update-signing key
(ov-2007), a build takes no over-the-air updates at all.

Also worth doing: Settings, Environments, `release`, and remove `v*` from its
branches and tags. No job that reads these secrets runs on a tag, and today
anyone who can push a tag could reach them.

## Bundle ID: `com.farcooler.ios.canary`

`app.json` now has it for iOS, in place of `dev.farcooler.spike`. Android keeps
`dev.farcooler.spike`, and the test build keeps `dev.farcooler.spike.test`.

- **It should need the fewest steps.** The old Swift canary shipped to internal
  TestFlight under it, with its own app record and tester group
  (`docs/releasing.md` and `canary.yml` before ov-1497). If those still exist,
  there is nothing for you to create. The check says whether they do.
- **It can last.** App Store Connect can't change a record's bundle ID after an
  upload. Passkeys, push and the phone's keys are all tied to it, so moving off a
  "spike" name later would mean a new app and signing in again.
- **It is the right channel.** The app belongs with canary, and
  `com.farcooler.ios` stays free for the stable app.

ov-2053's association file must therefore name `<team>.com.farcooler.ios.canary`.
The check reads that file on both app hosts and says whether it does.

If you'd rather use another, change `ios.bundleIdentifier` in
`services/native/app.json`. The workflow reads it from there.

## What I found about the old lane

**The certificate is not what signs the app.** `IOS_CERTIFICATE` holds an Apple
*Development* certificate, which can't sign for TestFlight. The old lane used it
only to build the archive, and Apple's cloud signing did the rest, with a
certificate Apple holds. That needs an **Admin** API key. So the new lane uses
the key alone. An expired certificate can't stop you, and nothing here creates
certificates, which the account can run out of. The check still reports on it, as
the ticket asks.

## How it works

| Job | Runs on | Holds secrets | Does |
|---|---|---|---|
| `check` | Linux | yes (`release`) | GET requests to Apple's API, and nothing else |
| `core` | Linux | no | The core's wasm |
| `archive` | Mac | no | `npm ci`, prebuild, pods, an unsigned archive |
| `sign` | Mac | yes (`release`) | Checks the archive, exports it signed, uploads it |

- **The build number** is `<commits on main>.<run>.<attempt>`. A later commit is
  higher, and so is a second run on the same commit. The old app used the commit
  count alone, so this carries on above it. Before signing, the job asks Apple
  for the highest build uploaded and refuses one that isn't above it.
- **The version** is the workspace's (`scripts/version.sh`, 0.1.0), not the
  spike's 0.0.1, which would sort below the old app's.
- **Never the test build.** The archive job stops if `FC_TEST_BUILD` is set. The
  sign job refuses an app with another bundle ID or a test build's strings in it,
  before signing and again after.
- **Success is what Apple's tool says.** If it says neither that it took the build
  nor that it failed, the run fails and asks you to look in TestFlight first.
- **Internal only.** The export sets `testFlightInternalTestingOnly`, so the build
  can't go to outside testers or the App Store.
- **App icon.** The spike had none, and Apple refuses an upload without one. It
  uses the web client's.
- **Export compliance.** `usesNonExemptEncryption` is `false`, as in the old app:
  only standard encryption, for connections and sign-in. This is your declaration
  to Apple, so check that you agree. Without it, every build would wait for you
  to answer in App Store Connect.

## Security

| Risk | What stops it |
|---|---|
| A branch or pull request changes the workflow to print the secrets | GitHub gives the `release` environment to `main` and `v*` tags only (read from GitHub's public API on December 22). This holds only if there are no repository-level copies: step 1 |
| Something else starts it | `workflow_dispatch` is its only trigger. Each job also asks for `main` and for a run started by the repository's owner, so another workflow's token starts a run that does nothing |
| Something else reruns it | A rerun keeps the owner's commit and inputs. Only you or the repository's own token can start one: `ci-runner-retry.yml` does when a job never got a machine (ov-2084). Another workflow with `actions: write` could rerun an upload of yours too, which could at worst send the same commit to your testers again |
| A later edit loosens that | `ci-secrets-lint.py` fails CI if a workflow reading `APP_STORE_*` or `IOS_CERTIFICATE*` has another trigger, or a job without that condition |
| A package or pod steals the key | The build job has no secret. The jobs with secrets install nothing, use the scrubbed shell (`ci-lock-check.py` now requires it for these secrets too), and run this checkout's files and Apple's tools |
| The build job hands over something else | The signer checks the bundle ID, build number and test-build marks, refuses extensions and links out of the archive, and writes the entitlements itself from `app.json`. A malicious package could still change the app's own code, as in any build: the lockfiles are the guard |
| The public log leaks something | The jobs that hold a secret print fixed words and Apple's error numbers. Apple's own error lines, certificate names, tester groups and users are never printed. Tests put a person's name in Apple's errors and look for it. The cost: a failure the script doesn't recognise says only that |
| The key stays on the runner | It is written once, mode 600, and removed on exit, whether or not the run worked |

**What this doesn't stop:** anyone holding your GitHub login can start it as you.
The landing engine holds that login; agents don't (ov-1943).

## Checked here

- `npm test` in `services/native`: 97 pass, 5 skipped (four need the core's wasm
  built, one needs Java). The new `testflight.test.mjs` runs the check against a
  stand-in for Apple's API, and the whole signing script against stand-ins for
  Apple's tools: good uploads, eleven refusals that upload nothing, and an
  upload tool that fails four ways, two of them ending with 0, and once says
  neither that it worked nor that it failed.
- A real `expo prebuild` for iOS: the bundle ID, icon, encryption answer,
  entitlements, and updates off. ov-2049's release checks pass on it: no
  cleartext, and an https update address. `release-profile.test.mjs` repeats
  this with no certificate committed, as TestFlight will get it.
- `tsc`, `actionlint`, and the secrets, lock, capacity, concurrency and landing
  policy checks with their self-tests.
- The API paths, filters and values, against Apple's reference.

## Not shown yet

- **Exporting an archive that was built unsigned.** The old lane signed its
  archive with the Development certificate first. This one gives it a keyless
  signature that carries the entitlements, so the build job needs no secret. I
  expect Apple's export to take it, but only the first run can show it. If it
  doesn't, the run stops before uploading anything.
- **That an iPhone build compiles.** `native.yml` builds for the Simulator only.
- **Whether the key, record and group still work.** `check` answers that.
