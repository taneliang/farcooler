# ov-1497 · Remove the native phone apps

## Status: the fold failure is fixed in fix round 3

The engine could not land this branch. Its fold makes a new tree at main and runs `spotlight::exclude_builds` there before cherry-picking. Main's `.gitignore` ignores `apps/ios/build`, `apps/android/build` and `apps/android/app/build`, so the runner creates each with a `.metadata_never_index` file. The cherry-picks then removed those ignore rules. The three markers became untracked files, and the fold stops when the tree isn't clean (`fold left the tree dirty`, `coding_verbs.rs`).

- **Evidence.** A landing tree the engine made from the previous candidate (`009e11c4d`, 17c126ca5 replayed onto 1cae4d1d0) showed exactly these three paths as untracked. A script that does the fold's steps in a scratch clone (tree at 1cae4d1d0, the markers, then the cherry-picks) listed the same three for 17c126ca5.
- **Fix.** The root `.gitignore` keeps the phone output rules, with a comment saying why. The same script then ends with a clean tree. This also keeps leftover output ignored in checkouts that built the apps, including `google-services.json`. No runner code changed.
- **Not established.** `farcooler workflow get` refused this step (`scope denied: known caller required`), so I haven't read the engine's own error. I also can't say this caused the earlier send-backs. The ones on Nov 28 and 29 that the ticket records were fold conflicts.
- **For stage 2.** The fold marks folders before it applies the commits. Removing the ignore rules for `apps/macos/build`, `apps/macos/.build` or `apps/shared/AgentKit/.build` would fail the same way. Either keep those rules, or have the engine mark folders after the cherry-picks.

The branch is on 5eb958c98. Main has since gained five ov-1529 commits. The replay onto them is clean. No landing family ran with them. After this fix, which changes only `.gitignore`, the quick checks (`--quick-only`) passed. The full runs under [Verification](#verification) are from the commit before it. Hosted CI hasn't run on this branch.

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
- **New on base 77d5ec65d.** ov-1533, ov-1535 and ov-1489 add no reference to the phone apps, a deleted path or a deleted file's name. The one conflict was `Cargo.lock`: the base's file is kept, and Cargo then dropped only the JNI crate and the dependencies nothing else uses.
- **Four fixtures that lost their last reader:** `plan-phones-ov317-themed.json`, `plan-phones-sheet.json`, `plan-rulings-long.json` and `plan-seeded-pane.json` under `test/fixtures`. Only phone tests read them. ov-1489's list prompted a sweep of every file under `test/` that the phone apps mentioned. `plan-view-material.json` stays, because `plan_view/tests.rs` pins `Style::Material` against it.
- **Comments and fixture notes that still named Kotlin tests or Android code** in the CLI, client and core tests, `needs_you_json.rs`, two fixtures and the contracts README, including its Gradle command. Only comments and prose changed.
- **New on landing base d48528f94.** ov-1488 added the standalone Mac runner. The landing step reported cherry-pick conflicts in `Cargo.lock`, `scripts/landing_policy.py` and `scripts/proto-lint.py`. All of ov-1488 is kept. Compared with the candidate on fc43d18c5, the removal's changes to `Cargo.lock` and `landing_policy.py` are identical. In `proto-lint.py`, ov-1488's `mac-runner` gate and its two self-test cases are kept, and the `macos` job's needs still drop `ios`. A later commit also rewords phone comments in `proto-lint.py`, `canary.yml` and `docs/releasing.md`, and updates the first-key section of `docs/runners.md`. The path search and the search for deleted file names add no new match.
- **New on base 10327971d.** ov-1544 publishes the standalone runners from Canary. The one conflict was in `scripts/proto-lint.py`. ov-1544's new Linux requirement for the Mac runner job is kept, and the Mac app job still doesn't need `ios`. ov-1544 adds no reference to the phone apps.
- **New on base 0960992e3.** ov-1543 and ov-1536 move the browser to WebRTC and drop Tailcat from the web bundle. The one conflict was in `scripts/landing_policy.py`. The rows for `demo-host.sh` (deleted here) and `derp-hosts-check.py` (deleted by ov-1536) are both gone. Lines these tickets add name no deleted file.

- **New on base 245bd176f.** This takes in ov-1545 (Web Push delivery), ov-1537 (the CLI drops the Tailcat pipe), ov-1553 (the Linux WebKit walk) and ov-1532 (the Engine view's browser check in CI and the landing check). Lines they add outside `reports/` name no phone app or deleted path. What ov-1537 changes for the Mac app's tunneled runners is its own; see [its report](../ov-1537/report.md).
- **New on base 5eb958c98.** ov-1549 adds the web Account sheet (relay, web and the shared Rust client). It conflicted nowhere. Lines it adds outside `reports/` name no deleted path or deleted file. Its comments about the phone apps' session-only relay routes stay, because the relay keeps those routes. It changes two rows under [For the owner](#for-the-owner).
- **Quarantine.** The branch doesn't change `.config/quarantine.txt`. ov-1544 landed the same renewal of two expired entries, and the orchestrator said to take main's file. ov-1539 owns fixing the two tests.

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
- The client's linked-tunnel path: `farcooler-client`'s `tailcat` feature, the in-process tunnel dial behind it and the C export that mints a node key. The iOS and Android builds were the ones that linked the Go archive into the client. The Mac build turns on only the daemon's feature. It stays because it's Rust core code that the Mac app also compiles, CI still lints it, and ov-1537 leaves deleting Tailcat to a later ticket.
- Relay APNs and FCM delivery and registration contracts. They are outside this stage's behavior change. FCM also serves Web Push in ov-1470. Keep relay registration fixtures and the long-plan fixture consumed by the browser.
- Shared protocol, presentation contracts, Mac capture tooling and TypeScript wire generation. They serve retained clients.
- Phone-only code inside AgentKit, which now has no app that draws it: the `Shell*`, `Phone*`, `Glance*`, `Pad*` and `Watch*` sources, `AgentCardRows.swift` and `AnswerPermissionIntent.swift`, with their tests. The ticket keeps `apps/shared` for stage 2. Some of these names may also hold types the Mac uses, so check each file before removing it. Its `task_start_lines.json` fixture still carries `android` strings.
- `Style::Material` in the shared client. It was Android's casing, but the core also uses it for sentence case in output that retained clients read (`workflow_presentation.rs`, `workflow_presentation/page.rs`). The label fixture and the `copy-lint` rule that check it stay with it.
- `farcooler_client_mint_node_key` and `farcooler_client_ceremony_seal`: see above. `farcooler_client_stream_start` and `stream_stop`: the Rust diagnostic example. `farcooler_vt_sync_pending`: no app source called it before this change either.
- `crates/daemon/src/workflow_runtime/spotlight.rs` and `crates/workflow/src/cleanup.rs` still name the old phone build folders. Older worktrees have them, and the runner's behavior must not change. `docs/workspaces.md` documents that default list.
- Some comments in kept code, mostly AgentKit, still describe how the phone apps behaved, and a few speak of the iOS target as if it exists (`CeremonyReach.swift`, `ShellIdentity.swift`, `TerminalScreenAsk.swift`). The path search below doesn't flag them. Review them when stage 2 removes or keeps their code.
- Design comments in Rust and the C headers that give "Swift or Kotlin" as the reason logic lives in the shared core. They name no file, test or type, and the core still serves Swift. Comments in `proto/baseline` are records of what shipped.
- `plan-view-material.json` and its Rust golden test, for the reason `Style::Material` stays.
- Phone names in test data and in tools that read any repository's files: captured CI runs, synthetic paths in diff and cleanup tests, project detection for `build.gradle`, Kotlin support in the doc-comment and file-size checks, and Android job names in `ci-job-time-check`'s self-test. `device-keys-readiness.py` and the Mac's device list still name the platforms the relay records.

## For the owner

**What ov-1489 puts first.** Its [removal plan](../ov-1489/README.md) puts four things ahead of removing the phone apps: proof that Web Push delivers (its P6), a web screen for the account's devices, and your answers on push and teams (D2) and on actions only an app can sign (D3). This branch builds none of those. ov-1545 has since addressed P6 in part (see the push row below), and ov-1549, in this base, adds the devices screen.

**The go-ahead.** The ticket records that the owner chose on Nov 29 to do all deletions together, and the landing was held. Asked again, the owner answered, "Oh yeah then just land the phones now."

ov-1470 supplies browser enrollment from a runner's terminal with `farcooler enroll-browser`, and Web Push for Needs You. ov-1490 adds `farcooler join`, and lets a browser approve another browser and remove devices. See [its matrix](../ov-1490/README.md). No credentials or store settings are changed.

ov-1549 adds an **Account** sheet to the web app. It lists the account's devices, app installs and runners, removes one, and signs out everywhere. Each change needs a passkey check from a trusted or certified device on the account. Only a team admin removes a team runner. It also stops pushes to an old app install, though its own wording says an app that's still signed in registers again when next opened. I didn't check whether a deployed relay has it or its migration (0035).

### No replacement yet

| What a phone app did | What's left |
| --- | --- |
| **Add a teammate, or join as one** | No verified path. ov-1490 says this blocks removing the phone app for teams. `farcooler join` would enroll a teammate's browser as one of yours. The Mac app can still add a teammate's device, but I didn't test a teammate who only has a browser. The browser's teammate screen still says "phone", pending ov-778 |
| A Member adds their own second browser, or removes a device from a runner | Per ov-1490, a Member's browser can't do either (`not_admin`), and the owner or an Admin does it. Since ov-1549, a Member can remove a device from their own account in the Account sheet |
| **Enter a runner's first-key code** | Nothing. `farcooler runner install` still prints it. It allowed admin actions on a runner when no other trusted device could, such as on Linux. The Mac app doesn't offer it. AgentKit keeps the entry view, which no app shows. `docs/runners.md` says this |
| Sign the owner's cutover grant from the phone (a `device` answer, ov-974) | Only the Mac app's signed answer still grants. It goes in stage 2 |
| Approve a Mac's admin action, or sign member changes remotely, from the phone (ov-858) | The Mac app, or `farcooler member` and `farcooler people` on the runner. I didn't try them |
| Native push: finished and failed agents, task completion, device security, per-kind switches | Web Push covers Needs You only. Every push reads "Something needs your attention." and opens Needs You rather than the item. ov-1545, in this base, found that a deployed relay could never send one. It fixes that and holds a push for 24 hours. [Its report](../ov-1545/README.md) records delivery to desktop Chrome from a local relay. It shows nothing on a phone or through Apple, and says canary still lacks both Web Push keys |
| Allow or Deny from a lock-screen notification | Open Needs You in the browser |
| Apple Watch app, permissions, dictation, handoff and complications; Home Screen widgets; Live Activities; Android notification channels | Nothing |
| Scan a browser's code with the camera | A signed-in browser approves it, or `farcooler join` in a runner's terminal |
| Connect to a runner by SSH address | Nothing. The browser dials runners over WebRTC (ov-1536), not by address |
| Native device lock, Secure Enclave or Keystore identity, pairing between apps, background reconnect | Nothing. The browser uses passkeys |

The phones' crash reports, which the runner files as cards, stop arriving along with the apps. Installing Far Cooler on a Mac still needs the Mac app (ov-1490).

The first-key code needs a decision: give the browser or CLI a way to enter it, or stop printing it. This branch changes neither, because the runner and CLI must behave as before.

### To retire outside the repository

Nothing here was deleted or changed.

- **Store and signing:** the phone bundle IDs, provisioning profiles, App Groups, TestFlight groups, Play internal track and Android upload key.
- **Secrets and variables to review:** `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_P8`, `CANARY_TESTFLIGHT`, `CANARY_PLAY`, `ANDROID_UPLOAD_KEYSTORE_B64`, `ANDROID_UPLOAD_STORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON` and `GOOGLE_SERVICES_JSON_CANARY`.
- **Keep:** `APPLE_TEAM_ID` and the notarization credentials, which the Mac still uses. Relay push credentials need a separate dependency review.
- **Old devices:** installed apps stay trusted until you remove their devices from each runner and the account. The web Account sheet covers the account half.

## Verification

On this Mac, on Nov 30, with `scripts/lane-gate.py --base 5eb958c98 --only <families>` (the full commit ID). Node 24.21.0 (arm64) was first on `PATH`. The step's `FARCOOLER_*` variables were unset, except `FARCOOLER_SCRATCH`, and `FARCOOLER_BASE` was set to the base. The check reported that it had no fold context and used that base. After these runs, this report changed, and fix round 3 added the `.gitignore` rules.

| Families | Run | What they covered | Result |
| --- | --- | --- | --- |
| `wire`, `doc-comments`, `relay`, `site`, `tunnel` | `--landing`, one call | Lints (including quarantine), the landing check's own tests, generated wire types, `actionlint`, type checks, tests, dry-run deploys, Go checks | Pass |
| `swift-tests` | `--landing` | `apps/macos/test.sh`: 4,064 Swift Testing and 16 XCTest tests | Pass |
| `rust`, `swift`, `web` | `--landing`, one call, in parallel | Rust (full selection): Clippy, feature checks, binaries, the workspace tests (7,713 passed, 59 skipped, 1 slow) and doctests. Web: tests, canary build and dry-run deploy, browser walks, CSP, sleep and Engine view checks | Pass, in 29 minutes |
| `swift` | without `--landing` | `build-app.sh`, the bundled daemon's tunnel smoke test, entitlements and icon checks | Pass. The app wasn't launched |

The quick checks (`--quick-only`) also passed. The check waited in the machine-wide queue behind another ticket's gate before `swift-tests`.

**Flaky tests.** None in these runs. The previous round saw one, `a_native_pause_freezes_processes_and_the_steps_deadline_then_resumes_the_same_pane` in `native_control.rs`, which this branch doesn't edit. It passed this time.

**Not run:** the steps the local check leaves to CI (among them the Linux x86 wasm toolchain, the stable web asset build and size gate, and CI's toolchain installs), and hosted Actions. No simulator or emulator was started.

**Leftover processes.** After the runs, a search found no process from this worktree or this step's scratch directory.

**Setup traps for whoever runs this next.** Inside an engine step the check refuses a `--base` other than `FARCOOLER_BASE`. An Intel `node` first on `PATH` fails `web`. With `CARGO_TARGET_DIR` moved elsewhere, the Swift families fail to link `farcooler_client`.

### Change size and CI time

Against the base, leaving out this report folder, the branch deletes **860 tracked files** (15 binary), removes **207,884 lines** and adds 845. The directory rows count all removed lines, including edits to files that stay.

| Directory | Files deleted | Lines removed |
| --- | ---: | ---: |
| `apps/ios` | 256 | 74,646 |
| `apps/android` | 552 | 107,853 |
| `crates/android` | 3 | 1,439 |
| `scripts` | 18 | 6,797 |
| `.github` | 2 | 1,494 |
| `test` | 17 | 9,459 |

| CI measurement | Runner-minutes removed |
| --- | ---: |
| Last fully enabled sample, CI run 44467578753 | 43.5 |
| iOS plan, build and smoke in that sample | 16.6 |
| Android build, UI shards and summary in that sample | 26.9 |
| Direct savings from the six CI job definitions and seven Nightly definitions relative to the ticket base | 0.0 |

ov-1440 already disabled those jobs in the ticket base. Removing the Wire steps and JNI checks also reduces work in retained jobs. Their savings and the Canary and Release shipping savings have no same-base measurements. The removed publishing jobs ran when their store settings allowed them. The CI sample sums the job run column with its original precision, excluding time in queue. It is separate from the 29.2-minute CI wall time. [Recorded CI baseline](https://github.com/taneliang/farcooler/blob/8ffcfcf771fd70e302885a2d9e9c8f09205af6d7/reports/ov-1387/main-ci-baseline.md) · [Mobile pause evidence](../ov-1440/README.md)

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
| `.gitignore` | Leftover phone output stays ignored, and the fold needs the three build-folder rules (see [Status](#status-the-fold-failure-is-fixed-in-fix-round-3)) |
| `build_cleanup_tests.rs`, `builder_resources/tests.rs`, `owned_directories/tests.rs`, `fold_trees_tests.rs`, `coding_verbs_tests.rs` | Tests of that cleanup, which create the folders themselves |
| `gate_tests.rs`, `coding_native.rs` | The ov-1082 regression: its test creates the folder, and a comment tells the story |
| `workflow_starter.rs` (test module), `crates/workflow/tests/ci_setup_failures.rs` and `groups.rs` | Step names from captured CI runs |
| `crates/cli/src/plan_pr_diff_tests.rs`, `plan_pr_captures_tests.rs`, `review_agent.rs` (test) | Made-up paths fed to the diff classifiers |

A second search looked for the bare name of every deleted file that no longer exists anywhere. After the fixes, its matches are test data (including `Store.swift` as part of a made-up Mac path), Gradle project detection in `survey.rs`, and `action.yml` for a made-up action. `services/site` has no match in either search.
