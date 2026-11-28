# ov-1497 · Remove the native phone apps

## The test floor: fixed in fix round 1

Earlier rounds left the landing check failing. Removing seven phone tests had lowered AgentKit's floor from 2,054 to 2,047, and the check rejects any drop. The floor is back at 2,054. The check itself is unchanged.

- **Two tests shouldn't have been deleted.** The task-write guard read AgentKit as well as the iOS app, and AgentKit stays. The guard and its planted-write check are back in `TaskWriteGuardTests.swift`. The old guard read only the files the phone targets compiled. The new one reads every AgentKit source.
- **Five tests only read phone files** (three focus-ledger wiring checks, the iOS harness fixture check and the iPhone VoiceOver scan). Five new tests take their place. They cover code the Mac app runs: the changed-host-key check, the FYI that isn't counted, the plan strip's VoiceOver words, and two cases of reading a Rust core answer from a buffer. This follows ov-1412, which met the same check by adding real tests. They don't replace the phone behavior the old five covered.
- **Each can fail.** With the host-key, FYI-count, VoiceOver and buffer code broken, and a task write planted in a source, each new or restored test that reads that code failed. Dropping a method from the guard's list failed the planted-write test. The buffer break also failed two older phone-board tests. All breaks were reverted.

The ticket's constraint limits edits under `apps/shared` to removing references to deleted phone code. Restoring the guard fits that. **The five new tests go beyond it.** They add tests only, with no change to product code, and were the way to get a green landing check without weakening it. Drop them only if the lower floor is landed with owner authority instead.

The Mac floor stays at the base's 1,939.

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
- **Phone checks in retained suites.** Swift source scans for the focus ledger, the iOS halves of the task start and task write guards (the AgentKit half of the write guard stays), VoiceOver text, harness fixture membership, and the app half of the watch input guard. Rust scanned both phone trees and the deleted Xcode generator for routes. The shared Rust route/dispatch tests and Swift model coverage still run.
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
- **New on landing base 5960d575a.** ov-1519, ov-1524 and ov-1505 conflicted nowhere and add no reference to the phone apps or a deleted path.
- **New on landing base 45a6fa704.** The one conflict was in `scripts/lane-gate.py`: ov-1508 added the gate's browser walks on lines next to the removed iOS gate code. All of ov-1508 is kept. A follow-up commit uses the job context for web steps, since only the removed Android jobs had per-shard contexts. ov-1508 and ov-1525 add no reference to the phone apps or a deleted path.
- **New on base 064d45cba.** ov-1515 conflicted nowhere and adds no reference to the phone apps or a deleted path.
- **New on base 8d8a2f2b7.** ov-1412 retired the old landing rows and edited seven deleted Android tests: `PlanSectionsViewTest.kt`, `PlanViewSlotsViewTest.kt`, `SidebarListsViewTest.kt`, `PlanLandingTest.kt`, `PlanLandingsTest.kt`, `PlanTest.kt` and `PlanViewTest.kt`. These were the only conflicts, and all seven stay deleted. ov-1412's Mac, AgentKit, Rust, web and fixture changes are kept. The new commits add no reference to a deleted path.
- **New on landing base eb8c51b0e.** The one conflict was in `scripts/lane-gate.py`. ov-1530 made the landing check run the web sleep check, on lines next to the removed iOS gate code. All of ov-1530 is kept: the sleep check runs in the landing check, and the docstring no longer says it's left to CI. ov-1530, ov-1531 and ov-1534 add no reference to the phone apps, a deleted path or a deleted file's name.
- **New on base fc43d18c5.** ov-1541 changed the relay and `ci.yml`. It conflicted nowhere and adds no reference to the phone apps or a deleted path.
- **New on landing base d48528f94.** ov-1488 added the standalone Mac runner. The landing step reported cherry-pick conflicts in `Cargo.lock`, `scripts/landing_policy.py` and `scripts/proto-lint.py`. All of ov-1488 is kept. Compared with the candidate on fc43d18c5, the removal's changes to `Cargo.lock` and `landing_policy.py` are identical. In `proto-lint.py`, ov-1488's `mac-runner` gate and its two self-test cases are kept, and the `macos` job's needs still drop `ios`. A later commit also rewords phone comments in `proto-lint.py`, `canary.yml` and `docs/releasing.md`, and updates the first-key section of `docs/runners.md`. The path search and the search for deleted file names add no new match.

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
- Some comments in kept code, mostly AgentKit, still describe how the phone apps behaved, and a few speak of the iOS target as if it exists (`CeremonyReach.swift`, `ShellIdentity.swift`, `TerminalScreenAsk.swift`). The path search below doesn't flag them. Review them when stage 2 removes or keeps their code.
- Phone names in test data and in tools that read any repository's files: captured CI runs, synthetic paths in diff and cleanup tests, project detection for `build.gradle`, Kotlin support in the doc-comment and file-size checks, and Android job names in `ci-job-time-check`'s self-test. `device-keys-readiness.py` and the Mac's device list still name the platforms the relay records.

## For the owner

ov-1470, now on the base, supplies browser enrollment from a runner's terminal with `farcooler enroll-browser`, and Web Push for Needs You. ov-1490, also on the base, adds `farcooler join`, and lets a browser approve another browser and remove devices. See [its matrix](../ov-1490/README.md).

**Adding a teammate has no browser path yet, and ov-1490 says this blocks removing the phone app for teams.** A Member's browser can't approve even their own second browser or remove a device, and no browser can approve a teammate's. Don't use `farcooler join` for a teammate: it enrolls their browser as one of yours. The Mac app can still add a teammate's device, but I didn't test whether that covers a teammate who only has a browser. The browser's teammate comparison screen still says "phone". It waits on the ov-778 decision. Weigh this before landing.

**A runner's first-key code can't be entered any more.** `farcooler runner install` still prints the code. Only the phone apps could enter it: it's how a device allows admin actions on a runner when no other trusted device can approve it, such as on a Linux runner. The Mac app doesn't offer it. AgentKit keeps the entry view, which no app shows now. `docs/runners.md` says this. Decide whether the browser or CLI needs a way to enter it, or whether the installer should stop printing it. This branch changes neither, because the runner and CLI must behave as before.

No replacement was identified for Apple Watch permissions and complications, Home Screen widgets, Live Activities, lock-screen and notification actions without opening the browser, Android notification channels, or the native device lock, Secure Enclave/Keystore identity, pairing between native apps, a phone's approval of Mac admin actions, and platform-specific background reconnect experience. Native task-completion, agent-status and device-security pushes and the watch’s dictation and handoff are also distinct from Web Push for Needs You. Browser enrollment replaces onboarding for the browser. Phone-only biometric and notification features disappear. Installing Far Cooler on a Mac still needs the Mac app (ov-1490).

No credentials or store settings are changed by this patch. Retire the phone bundle IDs, provisioning profiles, App Groups, TestFlight groups, Play internal track and Android upload key when appropriate. Review `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_P8`, `CANARY_TESTFLIGHT`, `CANARY_PLAY`, `ANDROID_UPLOAD_KEYSTORE_B64`, `ANDROID_UPLOAD_STORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON` and `GOOGLE_SERVICES_JSON_CANARY` for retirement. The Mac still uses `APPLE_TEAM_ID` and its notarization credentials. Relay push credentials need a separate dependency review.

## Verification

On this Mac. The latest base is d48528f94, the landing base, which adds ov-1488 to fc43d18c5. `origin/main` has since gained one commit, ov-1533. A trial merge with it has no conflicts, but no check ran on that merge.

**Run on base d48528f94.** The quick checks, the `wire`, `doc-comments`, `tunnel` and `rust` families and the test floor check pass. `wire` includes `actionlint`, `gen-wire-types` and the landing check's own tests. `lane-gate.py` ran with `--only`, so each verdict is partial. `rust` ran with `--full-rust`, including all Clippy runs, feature builds and doctests. 7,707 of 7,708 tests passed on the first run and 47 were skipped. The other one, `service::launch_prompt_tests::tmux_refuses_a_long_prompt_inline_and_takes_it_through_the_file`, failed once and passed when rerun alone. This branch doesn't change that test. The `FLAKY 2/3` and leftover lines in the logs come from the self-tests, which plant them.

**Carried over from earlier bases.** ov-1488 changes nothing under `apps/`, `services/web` or `services/site`, and no Swift test opens a file it changed, so those families weren't run again.

| Families | Last run on | Result |
| --- | --- | --- |
| `wire`, `doc-comments`, `tunnel`, `rust` (`--full-rust`) | d48528f94 | Pass, with the one flaky test above |
| `relay` | fc43d18c5 | Pass, including ov-1541's signaling tests and a dry run of each relay environment. ov-1488 doesn't change the relay |
| `site` | eb8c51b0e | Pass |
| `web` | eb8c51b0e | Pass, including the canary build, the `csp-check` walks and ov-1530's sleep check. The gate leaves the Linux x86 wasm steps to CI |
| `swift-tests`, `swift` | eb8c51b0e | Pass: 4,066 Swift Testing tests and 16 XCTest tests. The gate leaves the release bundle and its checks to CI |
| `test-floor-check.py --no-drop` | d48528f94 | Pass: AgentKit 2,054 and Mac 1,939, both at the base's floor |

ov-1488's `mac-runner-handoff-test.py` is a manual test that drives the real `launchd`, and `mac-runner-package-test.py` checks a signed release package. Neither is a landing check, and neither was run.

The checks ran with the repository's Node 24 (arm64) first on `PATH`, and without this build session's `FARCOOLER_*` variables, except `FARCOOLER_SCRATCH` and `FARCOOLER_BASE`.

**An Intel `node` also fails the check.** In fix round 1, the first `node` on the shell's `PATH` was an Intel Node 20, and this Mac has no Rosetta. With it, `--quick-only` stopped in the `web` family with `Bad CPU type in executable`. The same cause failed the quarantined npm Codex launcher test in `rust`. With Node 24 first, both passed. A landing step that inherits that `PATH` would fail on any branch that reaches `web`.

Not run: the release bundle and its smoke tests, the Linux x86 wasm steps and hosted Actions. CI has not run on this branch.

### Change size and CI time

Against the base, leaving out this report folder, the branch deletes **856 tracked files** (15 binary), removes **198,507 lines** and adds 809.

| Directory | Files deleted | Lines removed |
| --- | ---: | ---: |
| `apps/ios` | 256 | 74,646 |
| `apps/android` | 552 | 107,853 |
| `crates/android` | 3 | 1,439 |
| `scripts` | 18 | 6,797 |
| `.github` | 2 | 1,493 |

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
