# ov-1497 · Remove the native phone apps

## Inventory before deletion

Inventory taken against 7a08f9c10, before the first removal.

| Area | Phone-only inventory |
| --- | --- |
| Source and assets | The Android Gradle project and wrapper, Compose app, resources, bundled assets, JVM/Robolectric and instrumentation tests. The Apple phone Xcode project and generator, iPhone/iPad app, notification service, widget and Live Activity, Apple Watch app and complications, UI tests and capture assets, NativeRowsFixture and WorkflowFixture. The entire Android JNI crate, including its workflow JNI module and linked-tunnel feature. |
| CI | CI's iOS build, UI plan and smoke jobs, Android build (two parts), UI (two shards) and summary. Remove their disabled definitions, changes output and dependencies from the retained Linux jobs. Wire loses the iOS subset, lease and retry steps and its Kotlin generated-output check. The local composite build and shard actions are phone-only. |
| Nightly | iOS build, UI matrix, capture matrix, shard budget, three yield jobs, dispatch shard options and the dispatch test. The report job also covers retained Nightly jobs and needs its mobile handling trimmed. |
| Shipping | Canary's iOS internal TestFlight and Android Play internal-testing jobs. Release's iOS TestFlight job. Within them are iOS certificate import, Xcode archive/export/automatic provisioning and App Store Connect upload, and Android NDK/Gradle bundle build, upload-keystore signing, Firebase JSON installation and Play upload. The portal App Groups script uses Fastlane Spaceship for the phone targets. There is no standalone phone-only workflow under the workflow directory. |
| Landing | Local iOS and Android job families, CI name mappings, Android plan and JDK/SDK/NDK setup, iOS composite action replay, evidence inputs and mobile-only test cases. Remove Android change classification and its side effects on relay selection. Keep the Mac Swift/Apple family. |
| Scripts | Phone framework and Android library builds, Android NDK helper, simulator demo host, iOS project generator regression test, certificate import and test, AgentKit subset lint, simulator plan/picker, lease and retry tests, UI shard budget/list/runner, and portal App Groups helper. Shared scripts need their mobile targets, checks, fixture rows and exceptions removed. |
| Rust, Go and generated bindings | JNI workspace member, Android-only lock dependencies, Kotlin wire output and configuration, iOS XCFramework packaging, phone targets in the shared tunnel build, and Android Go platform glue. Audit C exports and phone-named tests against Mac and shared Swift consumers, runner/CLI callers and the native ABI before removing them. |
| Docs and fixtures | Native setup and test sections in the README and contributor guide, phone-only engineering specs, the public Phones page and Android screenshots, iOS bridge and iOS visual regression fixtures. Shared docs need their current native-phone instructions removed. Existing reports and captured CI logs describe the revisions where they were written. |

### Paths and check families

- **App trees.** `apps/ios` (256 tracked files), `apps/android` (551), and `crates/android` (3). The iOS target directories were `FarCooler`, `FarCoolerActivity`, `FarCoolerNotify`, `FarCoolerWatch`, `FarCoolerWatchWidgets`, `FarCoolerUITests`, `FarCooler.xcodeproj`, `NativeRowsFixture`, and `WorkflowFixture`. Android's app module and Gradle wrapper lived in `app` and `gradle` under its app root.
- **Composite actions.** `.github/actions/ios-ui-build` and `.github/actions/ios-ui-shard`.
- **CI IDs.** `ios`, `ios-ui-plan`, `ios-ui`, `android-build`, `android-ui`, `android`. Nightly IDs: `ios`, `ios-ui`, `captures`, `budget`, `yield-ios`, `yield-ui`, `yield-captures`. Canary IDs: `ios`, `android`. Release ID: `ios`. Local families: `ios` and `android`. The Nightly reporter keeps its existing issue label for the retained jobs.
- **Scripts under `scripts/`.** `android-ndk.sh`, `build-android-libs.sh`, `build-ios-frameworks.sh`, `demo-host.sh`, `generator-test.sh`, `import-ios-certificate.sh`, `import-ios-certificate-test.sh`, `ios-agentkit-subset-lint.py`, `ios-ui-lease-test.sh`, `ios-ui-pick-simulator.py`, `ios-ui-plan.py`, `ios-ui-retry-test.sh`, `ios-ui-shard-budget.py`, `ios-ui-shards.py`, `ios-ui-tests.sh`, `nightly-dispatch-test.py`, and `portal-app-groups.rb`.
- **Phone checks in retained suites.** Swift source scans for the focus ledger, task start/write guards, VoiceOver text, harness fixture membership, and the app half of the watch input guard. Rust scanned both phone trees and the deleted Xcode generator for routes. The shared Rust route/dispatch tests and Swift model coverage still run.
- **C exports removed from `crates/client`.** Built-in themes, event-channel liveness, key fingerprint, file paste, agent watch start, native rekey proof, native workflow presentation, sealed reply opening, signed teammate seal, and relay conflict copy. The Rust session, browser workflow projection and enrollment protocol stay. Terminal stream start and stop serve the Rust diagnostic example. The normal seal and its browser round-trip test stay. Automatic approval review blocked removal of the plain seal and native node-key mint ABI exports due to potential Mac enrollment dependencies. Both exports remain.
- **Go and wire generation.** `crates/tailcat/go/platform_android.go`, the iOS and Android cases in `scripts/build-tailcat.sh`, and Kotlin outputs in `scripts/gen-wire-types.sh`, `typeshare.toml` and `scripts/capability-names.py`.
- **Docs and fixtures.** the iOS worktree actions, mobile reconnect, watch handoff, Watch That Unblocks, and glance surfaces specs and plan. The Site phone guide and four Android screenshots. The iOS test bridge in `test/ios-needs-you-bridge` and the visual regression fixtures in `test/fixtures/ios-fix`.

## Kept for stage 2

- macOS app, AgentKit and the shared Swift sources and generator output. The desktop app builds and tests against them. Stage 2 waits on ov-1488.
- Mac CI, Nightly tests and performance checks, Canary and release signing, notarization, Sparkle/appcast generation and publishing. The Mac app still ships.
- Rust native client, terminal renderer and shared FFI contracts and tests where used by Mac, plus the tunnel archive targets for Mac and Linux. The runner, CLI and browser remain supported. Runner cleanup recognizes older build paths and Android output manifests in existing worktrees, and its fixtures pin that persisted behavior.
- Relay APNs and FCM delivery and registration contracts. They are outside this stage's behavior change. FCM also serves Web Push in ov-1470. Keep relay registration fixtures and the long-plan fixture consumed by the browser.
- Shared protocol, presentation contracts, Mac capture tooling and TypeScript wire generation. They serve retained clients.

## For the owner

ov-1470 supplies terminal-based browser enrollment with `farcooler enroll-browser` and Web Push for Needs You. This checkout predates that landing.

No replacement was identified for Apple Watch permissions and complications, Home Screen widgets, Live Activities, lock-screen and notification actions without opening the browser, Android notification channels, or the native device lock, Secure Enclave/Keystore identity, QR pairing, secondary-device approval of Mac admin actions, and platform-specific background reconnect experience. Native task-completion, agent-status and device-security pushes and the watch’s dictation and handoff are also distinct from Web Push for Needs You. Browser enrollment replaces onboarding for the browser, while native-to-native phone pairing and phone-only biometric and notification affordances disappear.

No credentials or store settings are changed by this patch. Retire the phone bundle IDs, provisioning profiles, App Groups, TestFlight groups, Play internal track and Android upload key when appropriate. Review `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_P8`, `CANARY_TESTFLIGHT`, `CANARY_PLAY`, `ANDROID_UPLOAD_KEYSTORE_B64`, `ANDROID_UPLOAD_STORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON` and `GOOGLE_SERVICES_JSON_CANARY` for retirement. The Mac still uses `APPLE_TEAM_ID` and its notarization credentials. Relay push credentials need a separate dependency review.

## Verification

- The retained Mac release bundle built with Xcode 27.2 in a scratch checkout. AgentKit passed 2,047 Swift Testing cases and 16 XCTest cases. The full Mac app test sweep was stopped after runner-read and view-layout tests hit their 120-second limits under host load above 60. The changed Mac tests and the timed-out suites passed all 16 tests on a serial rerun. The full Mac suite therefore has no green result from this run.
- Rust client and ABI coverage passed 434 tests with two pre-existing ignored tests. The runner’s Spotlight build-folder test passed. Tunnel Go vet and tests passed with cgo enabled and disabled.
- Relay passed 841 tests and Site passed 341. Both passed TypeScript checks and the Wrangler bundle dry run. Wire generation reproduced the checked-in Swift and TypeScript files.
- Workflow lint, CI change classification and concurrency, Canary planning and baseline checks, Nightly reporting, landing policy, and evidence integrity tests passed. The landing dry run selected the nine retained jobs. The staged patch passed all 73 build-free landing checks.
- Hosted Actions and the full landing verdict remain unverified for the local branch.

### Change size and CI time

The patch deletes **857 tracked files**, including **19 binary files**, and removes **197,387 text lines** across deleted and edited files. Counts come from `git diff --diff-filter=D --name-only` and `git diff --numstat` against the ticket base.

| CI measurement | Runner-minutes removed |
| --- | ---: |
| Last fully enabled sample, CI run 44467578753 | 43.5 |
| iOS plan, build and smoke in that sample | 16.6 |
| Android build, UI shards and summary in that sample | 26.9 |
| Direct savings from the six CI job definitions and seven Nightly definitions relative to the ticket base | 0.0 |

ov-1440 already disabled those jobs in the ticket base. Removing the Wire steps and JNI checks also reduces work in retained jobs. Their savings and the Canary and Release shipping savings have no same-base measurements. The removed publishing jobs ran when their store settings allowed them. The CI sample sums the job run column with its original precision, excluding time in queue. It is separate from the 29.2-minute CI wall time. [Recorded CI baseline](../ov-1387/main-ci-baseline.md) · [Mobile pause evidence](../ov-1440/README.md)

### Path checks

```sh
git ls-files -- apps/ios apps/android crates/android
# No output.

git grep -lIE 'apps/(ios|android)|crates/android|farcooler-jni|\.github/actions/ios-ui|scripts/(android-ndk|build-android-libs|build-ios-frameworks|ios-ui-|import-ios-certificate|demo-host|portal-app-groups)|/docs/phones|src/ffi/watch\.rs|workflow_presentation/ffi\.rs' \
  -- .github scripts Cargo.toml Cargo.lock apps/macos apps/shared services crates/client crates/tailcat \
  ':!scripts/fixtures' ':!scripts/ov-1324-report.md' ':!scripts/ov-1326-report.md' \
  ':!scripts/rust-select-landings.json'
# No matches. Git grep exit 1.
```

Historical reports, mixed design specs and saved check logs retain old paths for their original revisions. The runner's backward-compatible cleanup policy and synthetic regression fixtures retain examples of old paths. The Mac and AgentKit source-reading tests no longer open the deleted app trees.
