# ov-1497 · Remove the native phone apps

## Decision needed: the landing check rejects the lower AgentKit floor

`lane-gate --landing` fails one step on this branch:

```
FAIL apps/shared/AgentKit/test-floor.txt: floor 2047 fell below the landing base (2054)
```

- **The drop is the removal itself.** Seven AgentKit tests only read phone source files or the deleted iOS project generator. They were three `FocusLedgerWiringTests`, one `HarnessWorkflowFixturesTests`, the two phone task-write guards in `PhoneFollowUpTests`, and the phone VoiceOver check in `ShellIdentityTests`. AgentKit now runs exactly 2,047 tests, which is 2,054 minus 7.
- **The check has no way to allow it.** ov-1462 added `test-floor-check.py --no-drop`, so that settling a conflict can't lower a floor unnoticed. `lane-gate.py` runs it whenever a floor file changes. It fails first, so `swift-tests` stops there.
- **Left as it is on purpose.** Seven filler tests, or a looser check, would make this branch pass by defeating the guard. Neither is in this ticket.

The owner or orchestrator can land this one reviewed drop with owner authority, or file a ticket that lets the check accept a declared test removal. With the floor kept at 2,054, `swift-test-guard` would fail CI and the Mac tests, because only 2,047 tests exist.

The Mac floor stays at the base's 1,939. An earlier commit lowered it to 1,938 for one removed phone check, but the suite runs 1,959 tests, so the drop wasn't needed.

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

### Found after the first pass

These were added to the inventory before they were deleted, while the branch moved onto base 29c41d4de.

- **The review core's C ABI.** `crates/review/src/ffi.rs`, its header, the `staticlib` crate type and `diff_texts` (reachable only through that ABI). The iOS framework script was the one consumer. The daemon uses the crate as a Rust library and the Mac does not link it.
- **Android branches of the shared board view.** The `android` flag and everything behind it in `crates/client/src/task_board_view.rs`. AgentKit, the one remaining caller, never sends it.
- **Script leftovers.** `version.sh app-name-short` (the iOS home screen label), the Gradle parser and fixture in the CI flake tally, the landing check's Gradle CPU budget, and a visual-tokens self-test that could no longer fail.
- **New on the base.** The ov-1426 mobile board reorder: `BoardReorder.kt`, edits to the other phone files, a test that read the iOS project generator, and phone instructions in `docs/workflow-scheduling.md`.
- **New on base d9c0306c2.** ov-1509 added `AGENT_FILES` to Android's generated `Capability.kt`, which was the one conflict. The file stays deleted. The Swift and Rust halves of that change are kept, and it adds no other reference to a deleted path.
- **New on base edf1f42fa.** ov-1434 edited five deleted files: `PlanScreens.kt`, `WorkflowRuns.kt`, `WorkflowRunsView.kt`, `PhonePlanColumn.swift` and `PlanBoardSections.swift`. All five stay deleted. The edits added Try Again to the phones' unreadable plan and workflow views. ov-1434's Mac, AgentKit, web and runner changes are kept. Two new comments that named the phone apps were reworded. So were older ones in `deadlines.rs` and `ssh.rs` that named Android code, and one in the web sleep check.
- **New on landing base 33b4c71ef.** ov-1490 moved the browser's enrollment code from `app.ts` to a new `enrolling.ts`. The one conflict was this branch's reworded comment on `confirmJoin`. The base's `app.ts` is kept, and the new wording is in `enrolling.ts`. ov-1520 conflicted nowhere. Comments that cited iOS symbols by name, which the path searches can't see, now point at code that exists or are gone: three Mac ceremony files, the web's `copy.ts` and one in `crates/ceremony`.
- **New on landing base ee3ddac43.** ov-1491, ov-1516 and ov-1522 add no reference to the phone apps or a deleted path. The one conflict was in `scripts/landing_policy.py`: ov-1516 added the `dependency-seed.py` row beside the `demo-host.sh` row that this branch removes. The new row is kept, and the `demo-host.sh` row stays removed.
- **New on landing base 7890c43aa.** The one conflict was in `crates/client/src/web_board.rs`. ov-1487 removed the web ticket forms on lines next to this branch's `status.apple` to `status.title` rename. The resolution keeps ov-1487's removal, with no form, version or Start Ticket fields, and keeps the rename. ov-1487, ov-1495 and ov-1523 add no reference to the phone apps or a deleted file.
- **References to deleted files** in comments and live docs (AgentKit, a Mac sheet, `docs/workspaces.md`, `docs/releasing.md`, `docs/runners.md` and others). Only comment lines changed in Mac and AgentKit sources.
- **New on base 8d8a2f2b7.** ov-1412 retired the old landing rows and edited seven deleted Android tests: `PlanSectionsViewTest.kt`, `PlanViewSlotsViewTest.kt`, `SidebarListsViewTest.kt`, `PlanLandingTest.kt`, `PlanLandingsTest.kt`, `PlanTest.kt` and `PlanViewTest.kt`. These were the only conflicts, and all seven stay deleted. ov-1412's Mac, AgentKit, Rust, web and fixture changes are kept. The new commits add no reference to a deleted path.

## Site pages: waiting for the owner

The public docs and the marketing page still describe the phone apps. `.github/workflows/site.yml` deploys `services/site` to www.farcooler.com on a push to main, and says the owner reviews the page before it lands. So this branch leaves `services/site` as it is on the base.

[The removal patch](site-removal.patch) deletes the Phones page and the four Android screenshots, removes the "Coming soon: Far Cooler for iPhone and Android" section, and drops the phone instructions from the other docs pages. To apply it after review:

```sh
git apply reports/ov-1497/site-removal.patch
```

The first pass ran the Site tests with these edits in place and 341 passed. Check the wording about pushes and team access when you review it.

## Kept for stage 2

- macOS app, AgentKit and the shared Swift sources and generator output. The desktop app builds and tests against them. Stage 2 waits on ov-1488.
- Mac CI, Nightly tests and performance checks, Canary and release signing, notarization, Sparkle/appcast generation and publishing. The Mac app still ships.
- Rust native client, terminal renderer and shared FFI contracts and tests where used by Mac, plus the tunnel archive targets for Mac and Linux. The runner, CLI and browser remain supported. Runner cleanup recognizes older build paths and Android output manifests in existing worktrees, and its fixtures pin that persisted behavior.
- Relay APNs and FCM delivery and registration contracts. They are outside this stage's behavior change. FCM also serves Web Push in ov-1470. Keep relay registration fixtures and the long-plan fixture consumed by the browser.
- Shared protocol, presentation contracts, Mac capture tooling and TypeScript wire generation. They serve retained clients.
- Phone-only code inside AgentKit, which now has no app that draws it: the `Shell*`, `Phone*`, `Glance*`, `Pad*` and `Watch*` sources, `AgentCardRows.swift` and `AnswerPermissionIntent.swift`, with their tests. The ticket keeps `apps/shared` for stage 2. Some of these names may also hold types the Mac uses, so check each file before removing it. Its `task_start_lines.json` fixture still carries `android` strings.
- `Style::Material` in the shared client. It was Android's casing, but the core also uses it for sentence case in output that retained clients read (`workflow_presentation.rs`, `workflow_presentation/page.rs`). The label fixture and the `copy-lint` rule that check it stay with it.
- `farcooler_client_mint_node_key` and `farcooler_client_ceremony_seal`: see above. `farcooler_client_stream_start` and `stream_stop`: the Rust diagnostic example. `farcooler_vt_sync_pending`: no app source called it before this change either.
- `crates/daemon/src/workflow_runtime/spotlight.rs` and `crates/workflow/src/cleanup.rs` still name the old phone build folders. Older worktrees have them, and the runner's behavior must not change. `docs/workspaces.md` documents that default list.
- Phone names in test data and in tools that read any repository's files: captured CI runs, synthetic paths in diff and cleanup tests, project detection for `build.gradle`, Kotlin support in the doc-comment and file-size checks, and Android job names in `ci-job-time-check`'s self-test. `device-keys-readiness.py` and the Mac's device list still name the platforms the relay records.

## For the owner

ov-1470, now on the base, supplies browser enrollment from a runner's terminal with `farcooler enroll-browser`, and Web Push for Needs You. ov-1490, also on the base, adds `farcooler join`, and lets a browser approve another browser and remove devices. See [its matrix](../ov-1490/README.md).

**Adding a teammate has no browser path yet, and ov-1490 says this blocks removing the phone app for teams.** A Member's browser can't approve even their own second browser or remove a device, and no browser can approve a teammate's. Don't use `farcooler join` for a teammate: it enrolls their browser as one of yours. The Mac app can still add a teammate's device, but I didn't test whether that covers a teammate who only has a browser. The browser's teammate comparison screen still says "phone". It waits on the ov-778 decision. Weigh this before landing.

No replacement was identified for Apple Watch permissions and complications, Home Screen widgets, Live Activities, lock-screen and notification actions without opening the browser, Android notification channels, or the native device lock, Secure Enclave/Keystore identity, pairing between native apps, a phone's approval of Mac admin actions, and platform-specific background reconnect experience. Native task-completion, agent-status and device-security pushes and the watch’s dictation and handoff are also distinct from Web Push for Needs You. Browser enrollment replaces onboarding for the browser. Phone-only biometric and notification features disappear. Installing Far Cooler on a Mac still needs the Mac app (ov-1490).

No credentials or store settings are changed by this patch. Retire the phone bundle IDs, provisioning profiles, App Groups, TestFlight groups, Play internal track and Android upload key when appropriate. Review `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_P8`, `CANARY_TESTFLIGHT`, `CANARY_PLAY`, `ANDROID_UPLOAD_KEYSTORE_B64`, `ANDROID_UPLOAD_STORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON` and `GOOGLE_SERVICES_JSON_CANARY` for retirement. The Mac still uses `APPLE_TEAM_ID` and its notarization credentials. Relay push credentials need a separate dependency review.

## Verification

On the branch rebased onto landing base 7890c43aa, on this Mac. The checks ran without this build session's `FARCOOLER_*` variables, except `FARCOOLER_BASE`. With them set, the gate applies engine rules inside `landing-policy-test.py`, and some held-permission tests in `farcooler-client` fail. The real-daemon tests need `farcooler-daemon` built first; in an empty target directory they fail at once until it is.

| Check | Result |
| --- | --- |
| Landing families `wire` and `doc-comments` | Pass. `wire` includes the gate's own tests and the workflow lint |
| `landing-policy-test.py`, run directly | Pass |
| Landing family `web`, with Node 24 | Pass. The Linux x86 wasm steps are left to CI, including the CSP and sleep browser walks |
| `cargo clippy --workspace --all-targets -- -D warnings` | Pass |
| Rust: `farcooler-client`, `farcooler-review`, `farcooler-ffi-guard`, `farcooler-ceremony`, `farcooler-tailcat` | Pass: 672 tests, 3 skipped |
| `test-floor-check.py --no-drop --base 7890c43aa` | **Fails** at the AgentKit floor, see the top. The Mac floor passes at 1,939 |
| The saved site patch | Still applies |

Run on the earlier landing base ee3ddac43 and not repeated. The commits from there to 7890c43aa change nothing under `apps/`.

| Check | Result |
| --- | --- |
| Mac tests (`apps/macos/test.sh`) | Pass: 1,953 in the main bundle (floor 1,939), and the smaller bundles. No leftover processes |
| AgentKit tests, under `swift-test-guard.sh` | Pass: 2,047 tests, the old floor of 2,054 minus the seven |
| The CLI test that parses `Enrollment.swift`'s comment | Pass: 8 tests |

Not run on this base:

- The rest of the Rust workspace tests, including the daemon's, the tailcat feature builds and tests, and doc tests. In Rust files outside the crates tested above, this branch's changes since the last full run are comments. That run, on base edf1f42fa, had 7,615 tests run and 45 skipped, all passing, nine of them only on a rerun. The daemon and CLI changes on the later bases are their own.
- The `relay`, `site` and `tunnel` families. The commits since ee3ddac43 change nothing under them. The `relay` steps passed on base 33b4c71ef (849 tests). The branch leaves `services/site` as it is on the base.
- The Mac release bundle and its smoke tests, and the Linux x86 wasm asset, size and browser steps. The landing check leaves them to CI.
- Hosted Actions and a single full landing verdict. The AgentKit floor would stop that verdict.

### Change size and CI time

Against the base, leaving out this report folder, the branch deletes **856 tracked files** (15 binary), removes **198,501 lines** and adds 686.

| Directory | Files deleted | Lines removed |
| --- | ---: | ---: |
| `apps/ios` | 256 | 74,646 |
| `apps/android` | 552 | 107,853 |
| `crates/android` | 3 | 1,439 |
| `scripts` | 18 | 6,797 |
| `.github` | 2 | 1,491 |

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

git grep -nIE 'apps/(ios|android)|crates/android|farcooler-jni|actions/ios-ui|scripts/(android-ndk|build-android-libs|build-ios-frameworks|ios-ui-|import-ios-certificate|demo-host|portal-app-groups|generator-test|ios-agentkit-subset-lint|nightly-dispatch-test)|src/ffi/watch\.rs|workflow_presentation/ffi\.rs|ios-needs-you-bridge|fixtures/ios-fix' \
  -- . ':!reports' ':!.claude/agent/reports' ':!docs/superpowers' \
  ':!test/fixtures/landing*' ':!scripts/fixtures' ':!scripts/ov-132*-report.md' \
  ':!scripts/rust-select-landings.json'
```

The excluded paths are old reports, design specs, captured logs and replay data. They describe the revisions where they were written. Every remaining match is one of these, and none opens a deleted file:

| Matches in | Why it stays |
| --- | --- |
| `build_cleanup.rs`, `spotlight.rs`, `crates/workflow/src/cleanup.rs`, `docs/workspaces.md` | The runner still handles build folders in older worktrees |
| `build_cleanup_tests.rs`, `builder_resources/tests.rs`, `owned_directories/tests.rs`, `fold_trees_tests.rs`, `coding_verbs_tests.rs` | Tests of that cleanup, which create the folders themselves |
| `gate_tests.rs`, `coding_native.rs` | The ov-1082 regression: its test creates the folder, and a comment tells the story |
| `workflow_starter.rs` (test module), `crates/workflow/tests/ci_setup_failures.rs` and `groups.rs` | Step names from captured CI runs |
| `crates/cli/src/plan_pr_diff_tests.rs`, `plan_pr_captures_tests.rs`, `review_agent.rs` (test) | Made-up paths fed to the diff classifiers |

A second search looked for the bare name of every deleted file that no longer exists anywhere. After the fixes, its matches are test data (including `Store.swift` as part of a made-up Mac path), Gradle project detection in `survey.rs`, and `action.yml` for a made-up action. `services/site` has no match in either search.
