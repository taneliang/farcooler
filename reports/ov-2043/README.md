# ov-2043: the Android app's device checks on a KVM emulator in CI

`native.yml` has a new job, "Android emulator walk". **It has not run yet.**
Carson has no KVM and agents hold no GitHub token (ov-1943), so the first live
run is the one after landing. What was checked here without a device is under
"Checked on Carson"; what to read in the first run is under "Reading the first
run".

## What the job does

On `ubuntu-24.04` with `/dev/kvm` opened to the runner's user:

1. Takes fc-web's wasm from the `core` job, builds the disposable workday
   runner and `farcooler`, then the release APK (R8 on, x86_64). It is a **test
   build** (`FC_TEST_BUILD=1`, ov-2044), since no other build has the device
   checks. It signs the APK with a key made in the job and deleted after
   signing. The update-signing certificate is also a
   throwaway one, as in the Simulator job, until the owner commits theirs.
2. Boots a phone emulator: AOSP Android 16, 1080 x 2400 at 420 dpi.
   `-accel on` makes it fail rather than fall back to software.
3. **Sign-in walk** (`scripts/signin-walk.sh`): R8 kept the provider, the
   Keystore session key is made and the stand-in runner checks its signature,
   and Credential Manager answers `no_provider`.
4. **Orchestrator pane, phone**, upright and landscape.
5. **Passkey through a test provider** (below).
6. Boots a tablet (1600 x 2560 at 320 dpi, 800 x 1280 dp) and shoots the
   **pane docked**, upright and landscape.

The `android-emulator` artifact holds the screenshots, the device's log lines
and the logs. The job summary has the results and each step's time. A failed
walk doesn't stop the ones after it.

**Which runner the pane uses: a real one.** It is the disposable workday core
behind `farcooler web` (as in ov-1981), reached through `adb reverse`. Its
orchestrator is a stub (a sleep, not claude), so it refuses the message the
pane sends, and the pane shows that refusal. The local stand-in serves only the
sign-in checks and the app's log.

A phone turned landscape is 914 dp wide, so the pane docks there too: that is
the existing 744 dp rule, not a mistake in the shot.

## The passkey with a test provider

`services/native/test/passkey-provider` is a small Android app that acts as a
passkey provider. The walk installs it, turns it on, and taps Continue on
Credential Manager's own sheets. The app then makes a passkey, signs in, enrolls
the Keystore key and reconnects twice, all checked by the stand-in runner.

From reading the image, it should work: Android 16's AOSP image has Credential
Manager, its sheet and the feature flag, and with one provider and one passkey
both sheets offer a button labelled "Continue". Whether the taps land is known
only from the first run. If that step fails, its screenshots of each sheet and
`logcat.txt` say why.

What it can't show, by design:

- It isn't Google's provider.
- It doesn't check the site's `assetlinks.json`; Google's does.
- It says the person was verified without asking anyone.

## What still needs the Pixel

1. **Google's own passkey**: Play services' real sheet, a real fingerprint or
   screen lock, and whether its client data starts as sshd needs.
2. **The real assetlinks entry**: the package and certificate listed in
   `proto/android-apps.json`, served by `app.canary.farcooler.com` and accepted
   by Google. The list is empty today.
3. **A hardware-backed key**: `tee` or `strongbox`. The emulator's Keystore is
   software, whatever level it reports.

The steps are in reports/ov-1965, "On a phone", with one change since ov-2044:
the checks are only in a test build. So in step 3 list
`dev.farcooler.spike.test` with a key made for it, only while you walk it, and
in step 5 set `FC_TEST_BUILD=1` and prebuild with `--clean`
(`services/native/README.md`, "The test build").

## Time and CI capacity

- It runs only when the paths `native.yml` already lists change. A change to
  the runner's Rust alone doesn't start it.
- It isn't part of `ci.yml`, and no landing waits for it. It waits for the
  fingerprint and `core` jobs, so the workflow is still at most two jobs wide, and
  `scripts/ci-macos-capacity.py` still counts 20 of 20 jobs at worst.
- It saves no Gradle or Cargo cache. Those are gigabytes, and could push main
  CI's caches out. So each run builds cold; I haven't measured it, and the
  limit is 100 minutes.
- **One cost:** the workflow holds the background Mac queue until all its jobs
  end. If this job outlasts the Simulator's, Nightly and Canary's Mac build
  wait for the difference. Moving the queue to the Simulator job alone would
  put this job outside the 20-job count, so I left it.

## Two bugs found on the way

The app recognised "you closed the sheet" and "no provider" from the
exception's class name, and R8 renames those classes in a release build.
`fc-device` now sends the exception's own type string, and `src/signin/device.ts`
reads it. The mapping file of the APK built here shows the renames:
`NoCredentialException` is `xa2`, and the two cancellation exceptions are `j30`
and `h61`.

`signin-walk.sh` also couldn't read the certificate of an APK signed the way
this job signs it: build-tools 37 then prints `V3.0 Signer:`, and the script
only knew `V3 Signer:`. It would have failed the first run.

## Checked on Carson

No emulator ran here, so nothing below is a device's answer.

| Checked | Result |
|---|---|
| Release APK, as a test build, with R8, x86_64 | builds: 30 MB, 14 min 30 s on a busy machine with 3 workers |
| The workflow's own signing step on it | one signer, the throwaway key; still aligned |
| R8 kept Play services' provider; the certificate is read | yes, by `signin-walk.sh` on that APK |
| The test provider's APK | builds |
| The test provider's WebAuthn answers | the stand-in runner accepts them (`npm test`) |
| `signin-walk.sh`, without and with `--provider` | passes on a stand-in `adb`, with the app's own sign-in code in Node answering; two sheets tapped |
| `android-emulator.sh pane`, phone and tablet | passes on the stand-in `adb` with the real runner; seven screenshots taken, no launch token left in the artifacts |
| `runner-walk.mjs` and `pane-shots.mjs`, which now share `workday.mjs` | both pass in headless Chrome |
| `npm test` (48 tests), `tsc`, actionlint, the Mac capacity and secrets checks | pass |

Not checked here: booting the emulator (the script stops without KVM, as it
should), and `cargo build -p farcooler-cli`, which waited on the machine's load
limit. The walks above used the installed canary build of `farcooler` from the
same day, with `farcoolerd` and the workday runner from this branch.
The CI build's larger Gradle memory (4 GB heap, 1 GB metaspace) is also untried:
the build above used the template's limits and ended with a metaspace warning.

## Reading the first run

- **Turn KVM on** fails: the runner has no KVM, and nothing else ran.
- **Sign-in walk**: look for `session key: {… "made now in … the runner checked
  its signature"}` and `passkey: {… "no_provider"}`, then `walked`.
- **Passkey through a test provider**: `tapped Continue …` once per sheet, then
  `signed in from android:apk-key-hash:…`, then `walked`.
- **Orchestrator pane**: seven screenshots, `android-phone-*` and
  `android-tablet-*`. Look at them: the walk checks the app's log lines, not
  the pictures.
