# ov-1489 · Plan to remove the Mac, iOS and Android apps

**Status: waiting for the owner's approval. Nothing has been deleted.**

This covers the first acceptance line. The second one (delete, green CI, final counts) starts after approval.

Inventory taken at `d48528f94`, 29 November 2026.

## The short version

- **The deletion:** 1,957 tracked files and 406,348 lines of text under `apps/`, plus about 36,000 lines of scripts, fixtures, CI and bindings that only serve them.
- **CI saved:** a push that runs every native job spends 30.7 macOS and 29.1 Linux job-minutes on them. Each Canary ship spends another 45.5 macOS and 12.5 Linux minutes.
- **It isn't safe to delete yet.** The standalone Mac runner has never been published, and Linux runner binaries only ship inside the Mac app. See [Fix first](#fix-first).
- **One loss is bigger than screens.** Some access-control actions only accept a signature from a native app. See [D3](#d3--admin-actions-that-only-an-app-can-sign).

## Fix first

| # | Problem | Evidence | Needed before |
| --- | --- | --- | --- |
| P1 | **The standalone Mac runner isn't published.** Its first run on main failed at **Sign and package**. | [Canary run 46191376543](https://github.com/taneliang/farcooler/actions/runs/46191376543). `codesign` printed `anchor apple generic and …: No such file or directory`, then `invalid requirement specification`. `https://updates.farcooler.com/canary/runner/arm64/latest` returned 404. Cause: `scripts/package-mac-runner.sh:22` passes `--test-requirement` text without the leading `=`, so `codesign` takes it for a file path. On this Mac, `--test-requirement 'anchor apple' /bin/ls` printed the same two errors, and `'=anchor apple'` passed. I haven't changed the script (it's ov-1488's work), and haven't run the packaging with the fix. Run 46195458636's runner job was still in progress when this was written, and no commit on main (through ov-1535) is named for a fix. | Mac |
| P2 | **The runner's packaging reads a file inside `apps/macos`.** `package-mac-runner.sh:11` and `mac-runner-package-test.py:41` read `apps/macos/sparkle-public-keys.txt`. | Move it to `scripts/mac-runner-public-keys.txt` in the deleting change. | Mac |
| P3 | **The owner's Mac still needs to move to the standalone runner.** I found no standalone runner LaunchAgent in `~/Library/LaunchAgents`. | After P1: `scripts/install-mac-runner.sh --wait --migrate-app "/Applications/Far Cooler Canary.app"`. Keep the bundle until no pane or hook names it ([runners.md](../../docs/runners.md#move-the-mac-apps-canary-runner-to-standalone)). | Mac |
| P4 | **ov-1488 has an open check:** a signed install on a fresh macOS user, through logout and reboot. | [ov-1488 report](../ov-1488/report.md#split-acceptance-item) | Mac |
| P5 | **Linux binaries have no download of their own.** `linux-binaries.yml` uploads workflow artifacts, and only the Mac app's build picks them up and publishes them. The standalone Mac runner archive doesn't include them. | Publish both Linux archives to R2 from Canary, next to the Mac runner, with the same signed manifest. Document how `farcooler runner install --from` uses them. | Mac |
| P6 | **Web Push hasn't been shown to deliver for real.** Tests use a fake push service. `WEB_PUSH_PUBLIC_KEY` isn't in `services/relay/wrangler.toml` or any workflow. I didn't read the deployed relay's secrets. | Set up the VAPID key pair if it's missing. Check delivery to the owner's phone with the tab closed ([ov-1470](../ov-1470/README.md#web-push-configuration)). | Phones |

## What replaces what

"None" means the feature is lost unless a ticket builds it. Approving this plan accepts those losses.

### What only the phone apps do

| Today | Replacement | What's lost or unproven |
| --- | --- | --- |
| Push for Needs You (APNs, FCM) | **Web Push** (`services/relay/src/web-push.ts`). It fires for decisions, blocked and review task notices, asks, and blocked agents. | The text is always "Something needs your attention." A tap opens Needs You, not the item. One tag, so notices replace each other. **The push expires after 5 minutes** (`ttl: '300'`), so a phone offline for longer never gets it. No finished or failed notices, and no per-kind switches. On iPhone, Web Push needs the page added to the Home Screen. I haven't tested that, or whether the Home Screen app needs its own enrollment. |
| Allow and Deny from a notification | Open Needs You in the browser, where **Allow** and **Deny** work. | Answering from the lock screen: none. |
| Enroll a browser from the phone (scan its code) | **Devices** in any enrolled browser, a phone's included: **Approve** with a verified passkey. With no enrolled browser: `farcooler join <code>` in a terminal on the runner ([ov-1490](../ov-1490/README.md)). | Camera scanning in the browser is untested. A runner needs OpenSSH 8.4 or newer. |
| First device, and recovery with every device lost | `farcooler join` | Needs a terminal on the runner. |
| Add a teammate, or a teammate joins | **None verified.** `farcooler join` would enroll the teammate's browser as one of yours. `farcooler member add` only names devices that are already enrolled. | Blocks teams until ov-778 is decided. |
| A Member adds their own second browser or removes a device | None (`not_admin`). | The owner or an Admin does it. |
| See the account's devices and runners, remove one, stop its notifications, sign out everywhere | None in the web app. Its relay routes don't include `account`, `devices/revoke`, `daemons/revoke` or `signout-all`. The browser's **Devices** removes a device from runners, and turning off Web Push stops that browser's notices. | **Needs a ticket before the apps go.** It's also how you stop pushes to old app installs. |
| Home Screen widgets, Live Activity, Apple Watch app and complication | None | All lost. |
| App crash reports that the runner files as cards | None needed once there are no apps. | — |
| Direct SSH to a runner by address | None. The browser connects only through Tailcat with a passkey. | A runner without a working tunnel can't be reached from a browser. |

### What only the Mac app does

| Today | Replacement | What's lost or unproven |
| --- | --- | --- |
| Run, start and update the Mac's own runner | The standalone runner and `farcooler runner update` (ov-1488) | P1 to P4. Canary and Apple silicon only. |
| Carry the Linux binaries and install them over SSH | `farcooler runner install --from <dir>` | P5 |
| Pair a runner with the account, for push | `farcooler join` saves the pairing. | — |
| Create and restart terminals; start an agent | Web (ov-1491, ov-1470) | — |
| Needs You, Plan, board, Changes review, Engine view, agent chat with images | Web (ov-1458, ov-1470, ov-1486, ov-1509) | The [Nov 23 parity inventory](../ov-1439/parity.md) is older than much of this work. I didn't re-walk each row. |
| Tiled panes and saved layouts, command palette, native shortcuts, window restore, embedded web pane, themes | `farcooler layout`, tmux, the web's split view, browser tabs | Parity is partial. The owner's rule (Nov 23) is that the cutover bar is the web orchestrator pane working well. |
| Files browser | `farcooler files`; Changes in the web | No general file browser in the web as of the inventory. |
| Add a repository; create, rename or archive a workspace or worktree; runner settings, check-ins, people, member Claude sign-in | CLI (`repo`, `workspace`, `worktree`, `settings`, `member`, `people`), or ask the orchestrator | Member Claude sign-in from a browser: none verified. |
| Open in editor, reveal in Finder, managed SSH config for Zed and git | Plain SSH set up by hand | Lost. |
| Show the runner log | Read the log file ([runners.md](../../docs/runners.md#troubleshooting)) | — |
| `farcooler app version` and `app update` | `farcooler runner update` | Linux still updates by running `runner install` again. |
| Touch ID for admin actions and the cutover grant | See D3. | — |

## Decisions for the owner

### D1 · Go ahead, and in what order?

**Recommended: two stages.**

1. **Phones** (`apps/ios` with the watch app and extensions, and `apps/android`): after P6, the account-devices ticket, D2 and D3.
2. **Mac** (`apps/macos` and `apps/shared`): after P1 to P5, and a full workday on the web with the Mac app closed.

`apps/shared` stays until stage 2 because the Mac app builds on AgentKit. The other choice is one deletion once everything above is done. It's less CI editing, but the phone jobs keep running while the Mac work finishes.

D3 matters in both stages: stage 1 removes the phone's signature, and stage 2 removes the Mac's.

### D2 · What replaces the phone's push and browser enrollment?

**Recommended:** Web Push and ov-1490's browser approval, with the losses above. First, raise the 5-minute expiry (I suggest 24 hours) and make a tap open the item. The second needs the push to identify the item, and today's pushes are deliberately empty, so it needs its own design.

Teams: choose either "build teammate join on the web before stage 1" or "teams can't add people until it's built".

### D3 · Admin actions that only an app can sign

The runner's rules (`crates/daemon/src/step_up.rs`, `step_up_rpc.rs`, `cutover_grant.rs`) stay, because this ticket doesn't remove the runner. With no apps:

| Action | After removal |
| --- | --- |
| Approve a browser; remove a device | Works from the owner's or an Admin's browser. `member.remove` is also on the browser's allowed list, though the web page has no screen for it. |
| Add or change a member, set a role, from a remote device | A browser can't sign these. On the runner, use `farcooler member` or `farcooler people` in your own terminal. I read the rules and didn't run these commands. |
| Approve a new step-up key | Impossible on a runner's own socket (`presence_needed`). It stops mattering, since a browser can't hold a step-up key. |
| **The owner's cutover grant to the orchestrator** (ov-974) | **Stops working.** Only an answer signed by the Mac app (`app`) or the owner's phone (`device`) grants. A browser or CLI answer counts as neither. |
| The first-key code (ov-988) and phone approval for a Mac (ov-858) | Nothing is left to use them. |

**Recommended:** accept this. Do member administration in a terminal on the runner, and run any future cutover yourself from there (I haven't checked that path end to end). Revoke the app devices on each runner, since their trusted keys otherwise stay trusted. If the orchestrator must keep running cutovers, file a security ticket for a browser grant **before stage 2**. It would change the owner's rule that a browser's passkey only takes access away (plus ov-1490's one exception), so it needs a security review.

### D4 · Stable and preview

Stable has the web client off (`WEB_CLIENT = ""`), the web Worker has no preview environment, and the standalone runner is canary only. After removal, stable and preview have nothing a person can use. GitHub lists no releases.

**Recommended:** be canary only for now. Remove the app release path, and file a ticket to publish stable runners and turn on the stable web client when a stable is wanted. Keep the relay and site halves of **Promote**.

### D5 · Rust that only serves the apps

**Recommended:** delete `crates/android` (the JNI bridge, about 1,400 lines) and `farcooler app version` and `app update` (`crates/cli/src/app_update.rs`). Keep everything else in Rust for now, and file a follow-up for the candidates in [Kept](#kept-and-follow-ups).

## What gets deleted

Stage numbers follow D1.

### Directories and files

| Path | Files | Text lines | Stage |
| --- | ---: | ---: | --- |
| `apps/ios` (app, watch app, watch widgets, Live Activity and notification extensions, UI tests, fixtures, fonts, Xcode project and generator) | 256 | 74,646 | 1 |
| `apps/android` | 552 | 107,853 | 1 |
| `apps/macos` | 691 | 135,660 | 2 |
| `apps/shared` (AgentKit and the asset catalog) | 458 | 88,192 | 2 |
| `crates/android`, and its entry in `Cargo.toml` and `Cargo.lock` | 3 | about 1,400 | 1 |
| `test/ios-needs-you-bridge`, `test/fixtures/ios-fix` | — | — | 1 |
| `.github/actions/ios-ui-build`, `.github/actions/ios-ui-shard` | 2 | 283 | 1 |

`test/fixtures/` files whose only readers I found are under `apps/` (about 22,800 lines): `destinations`, `files-lines`, `glance-in-app`, `lost-pane`, `needs-you-shown`, `one-tree-cases`, `plan-cost-seeded`, `plan-phones-ov317`, `plan-phones-ov317-themed`, `plan-phones-ov503`, `plan-phones-sheet`, `plan-rulings-long`, `plan-rulings-seeded`, `plan-seeded`, `plan-seeded-pane`, `plan-ticket-show`, `plan-view-material`, `running-agents-cases`, `task-key-links`, `task-prose-breaks`, `theme-catalog` (all `.json`), `ssh-refusals/` and `task-key-cards/`. I matched them by file name, so each one gets a second check, and the full test run, before it goes. They go with their last reader.

### Scripts (54 files, 9,705 lines)

**Stage 1, phones:**

- iOS tests and builds: `ios-agentkit-subset-lint.py`, `ios-ui-lease-test.sh`, `ios-ui-pick-simulator.py`, `ios-ui-plan.py`, `ios-ui-retry-test.sh`, `ios-ui-shard-budget.py`, `ios-ui-shards.py`, `ios-ui-tests.sh`, `generator-test.sh`, `build-ios-frameworks.sh`, `demo-host.sh`
- iOS signing: `import-ios-certificate.sh`, `import-ios-certificate-test.sh`, `portal-app-groups.rb`
- Android: `android-ndk.sh`, `build-android-libs.sh`

**Stage 2, Mac:**

- Release: `appcast.py`, `appcast-test.sh`, `icon-label.swift`, `icon-test.sh`, `sparkle-key-test.sh`, `sparkle-public-key.swift`, `workos-client-id.sh`, `workos-test.sh`
- Captures: `mac-capture.sh`, `mac-capture-stop-test.sh`, `capture-contrast-check.sh`, `capture-duplicates.sh`, `capture-duplicates-test.sh`, `capture-duplicates-allow.txt`, `capture-window-lint.py`, `capture-window-allow.txt`, `stage-demo.sh`, `stage-demo-transcript.py`
- Mac and Swift tests: `macos-bundle-native-test.py`, `macos-entitlements-test.sh`, `macos-test-partitions.py`, `macos-test-wrapper-test.sh`, `swift-build-cache.py`, `swift-test-guard.sh`, `swift-test-guard-test.sh`, `test-floor-check.py`, `wait-for-unlock`, `wait-for-unlock-test.sh`, `runner-upgrade-e2e.py`
- App source lints: `charter-intercept-lint.py`, `fresh-script-lint.py`, `pixel-scale-lint.py`, `runloop-spin-lint.py`, `test-window-lint.py`, `swallow-lint.py`, `swallow-lint-allow.txt`, `visual-tokens-lint.py`, `capability-names.py`

The shared lints in that last list also scan phone code. Stage 1 trims their iOS and Android roots and allow lists.

Before removing `wait-for-unlock`, check that `landing-gate` and `lane-gate.py` no longer call it. Before removing `process_guard.py` (not listed), note that kept tests import it.

### CI jobs and workflows

No workflow file is deleted outright.

| Workflow | Remove | Edit | Stage |
| --- | --- | --- | --- |
| `ci.yml` | `ios`, `ios-ui-plan`, `ios-ui`, `android-build`, `android-ui`, `android` | **`relay` and `site` have `needs: android`.** Remove it, or they'd be skipped or fail. Drop the `farcooler-jni` Clippy step and the `ios` and `android` outputs of `changes`. | 1 |
| `ci.yml` | `swift`, `swift-tests` | Rename the `tunnel` job's "cgo, which is what the apps link" step. The Mac runner still links that archive, so the test stays. | 2 |
| `ci.yml`, `wire` job | Steps for the deleted scripts | **The generated wire types are current:** keep TypeScript only. | 1 and 2 |
| `canary.yml` | `ios`, `android` | `macos` no longer needs `ios`. | 1 |
| `canary.yml` | `macos`, `quiet` | `mac-runner` no longer needs `macos`. Update the `linux` job to publish (P5). | 2 |
| `canary-baseline.yml` | — | **`canary-shipped.py` decides what shipped from the names of the iOS and Mac app jobs.** Point it at **Publish the standalone Mac runner** and the Linux publish step. If this is missed, the wire baseline stops being recorded after stage 2 and later protocol breaks pass the lint. Prove the new rule fails when broken. | 1 and 2 |
| `release.yml` | `ios` | — | 1 |
| `release.yml` | `macos`, and `publish`'s disk image and appcast steps | Keep the `linux` job and the GitHub release of Linux archives (D4). | 2 |
| `promote.yml` | — | `build` still calls `release.yml`. Check it against the smaller release. | 2 |
| `nightly.yml` | `ios`, `ios-ui`, `captures`, `yield-ios`, `yield-ui`, `yield-captures` | `budget` keeps the CI job-time check. `report` drops these needs. | 1 |
| `nightly.yml` | `mac-perf`, `yield-perf` | — | 2 |

`main` has no branch protection and I listed no rulesets, so there are no required checks to update.

### Kept scripts and gate code to edit

- **Gate and CI planning:** `ci-changes.py` (drop the `apple` and `android` families, keeping Rust-on-macOS coverage), `lane-gate.py`, `landing_policy.py` (the `SCRIPT_USERS` rows and job families), `gate_evidence.py`, `landing-gate`, `landing-gate-test.py`, `landing-policy-test.py`, `gate-evidence-test.py`, `gate-evidence-mutation-test.py`, `rust-select.py`, `rust-select-test.py`, `rust-select-landings.json`, `canary-plan.py`, `ci-macos-capacity.py` (recount the Mac reservation), `ci-concurrency-test.py`, `ci-job-time-check.py`, `nightly-report.py`, `ci-flake-tally.py`, `heavy`, `heavy_lock.py`, `fold-check.sh`, `fold-baselines.py` (Swift test floors)
- **Shared lints:** `copy-lint.py`, `shared-core-lint.py` and `shared-core-baseline.json` (keep the web part), `file-size-budget.py` and `.txt`, `test-leak-check.py`
- **Builds:** `gen-wire-types.sh` with `typeshare.toml` (TypeScript only), `build-tailcat.sh` (**keep:** the Mac runner links it; drop the iOS and Android targets), `package-mac-runner.sh` and its test (P2), comments in `install-mac-runner.sh`, `version.sh`, `build-linux.sh` and `tunnel-smoke.sh`

### Code outside `apps/` that reads it

These break the build or tests unless they change in the same commit.

| File | What it reads | Change | Stage |
| --- | --- | --- | --- |
| `crates/client/src/ffi/phone_path_tests.rs` | Scans `apps/`, and `include_str!` on `generate-project.py` | Delete the module. | 1 |
| `services/relay/test/relay.test.ts:12` | Imports `Notifier.kt` | Remove the Android channel assertions. | 1 |
| `crates/client/src/work_view/tests.rs:164` | `include_str!` on `Composer.swift` | Remove that assertion. | 2 |
| 13 test files in `apps/macos/Tests` and `apps/shared/AgentKit/Tests` | They mention phone paths, and several open iOS source files: `FocusMemoryTests`, `HarnessWorkflowFixturesTests`, `ShellIdentityTests`, `AgentWatchTests`, `PhoneFollowUpTests`, `TaskStartRemovedTests`. The others to check: `NativePolishTests`, `PlanStripWordsTests`, `EnrolledDevicesTests`, `FirstRunTests`, `GeneratedFilesTests`, `RunnerRefusalTests`, `TestRepositoryTests`. | With two stages, remove or trim the phone assertions, run the Mac suite, and lower the test floors to match. | 1 |

Other mentions in Rust tests are made-up paths in strings and keep working. Engine cleanup lists that name `apps/*/build` stay, because older worktrees still have those folders. `SWIFT_FLOORS` in `coding_verbs.rs` goes with the floor files, along with its tests.

### Product text that sends people to an app

| Where | Change |
| --- | --- |
| `crates/daemon/assets/manager/SKILL.md:183` | `app update --wait` becomes `runner update --wait`. |
| `crates/core/src/error.rs` (`adopt_unlisted`, `in_pane`) | Say what to do in the web app or a terminal. |
| `crates/daemon/src/cutover_grant.rs:107` | Follow D3. |
| `crates/cli/src/{message,tell,tasks,people,main}.rs` | Remove "from the app" advice. |
| `crates/client/src/conversation_words.rs:107` | "Send it from the app." |
| `services/web/src/client` teammate join text and comments | Drop "phone" wording and links to Swift and Kotlin files. |
| `.gitignore` | Remove the `apps/` entries. |

### Docs

| Doc | Change |
| --- | --- |
| `README.md` | Rewrite the pitch, **What's in the box**, **Requirements**, **Get started** and the font license note. |
| `CONTRIBUTING.md` | Remove the Mac, iPhone, Watch and Android build sections and app test commands. |
| `docs/releasing.md` | Rewrite around the runner, Linux, relay and web. Remove Sparkle, TestFlight, Play, app identity and the related setup. |
| `docs/runners.md` | Add the Linux download (P5). Remove first-key phone steps and app wording. Remove the app migration once the owner has moved. |
| `docs/workspaces.md` | Replace the Mac and phone sections with the web. |
| `docs/farcooler-design.md` | Remove or mark the native client design. |
| `docs/jobs-to-be-done.md` | Delete. It audits the native surfaces. |
| `docs/images/hero.png` | Replace with a web capture. |
| `services/relay/README.md`, `services/web/README.md`, `docs/ci/gate-evidence-v2.md` | Remove app-only text. |

`docs/superpowers/` and `reports/` stay as history. Their links into `apps/` will break.

### Website (ships only on the owner's say-so)

- `services/site`: the `/download/canary` route, `src/download.ts`, `src/appcast.ts`, `APPCAST_URL` and their tests
- The three **Download Canary for Mac** buttons or links in `public/index.html` and `public/docs/getting-started.html`, the app copy and screenshots around them
- `scripts/site-proof-milestones.json`, if a milestone describes an app as current

Prepare this with stage 2 and deploy it when the owner says. Until then the live button keeps serving the last disk image.

### Outside the repository (the owner's, after each stage is on main)

Nothing here is deleted by the code change.

- **Secrets and variables used only by removed jobs.**
  - Stage 1: `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_ID`, `APP_STORE_KEY_P8`, `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `ANDROID_UPLOAD_KEYSTORE_B64`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`, `ANDROID_UPLOAD_STORE_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON`, `GOOGLE_SERVICES_JSON_CANARY`, `CANARY_TESTFLIGHT`, `CANARY_PLAY`.
  - Stage 2: `PREVIEW_SPARKLE_KEY`, `STABLE_SPARKLE_KEY`, `SPARKLE_PUBLISH`, the `*_WORKOS_CLIENT_ID` values these jobs read. The Workers' own WorkOS settings stay.
  - **Keep** `CANARY_SPARKLE_KEY` (it signs the Mac runner manifest), every `MACOS_*` and `APPLE_*` signing value, and the Cloudflare ones.
  - Retiring a stable Sparkle key can't be undone for installed stable apps. Keep a copy.
- **Installed apps** keep running until a protocol or relay change stops them. Don't delete the appcast or disk images in R2 during this work. TestFlight builds expire on their own. Retire the Play and App Store Connect listings when convenient.
- **Old devices:** remove each app's device from each runner and from the account.

## Kept, and follow-ups

**Kept:** the Rust core, CLI, runner and relay; `crates/web` and `services/web`; `services/site`; `linux-binaries.yml`, `tunnel-e2e.yml`, `web.yml`, `site.yml`, `relay.yml`; every Rust job on Linux and macOS; Go tunnel jobs; protocol baselines and the compatibility lint.

**Candidates for later tickets, not deleted here:**

- The C interface in `crates/client` (`ffi*`) and its `staticlib` outputs, `crates/vt`, the static library output of `crates/review`, and `crates/ffi-guard`. The daemon uses `farcooler-vt` in its tests, and `crates/core` uses `ffi-guard`.
- CLI helpers written for the Mac app: the node-key commands and `runner pipe` for its SSH config.
- Runner code for app trust: the Mac app's step-up key, `own_app`, phone approval, first-key codes, app migration in the standalone installer (after P3).
- Relay: APNs and FCM delivery, Live Activities, device push registration, app pulse routes, `device-keys-readiness.py`. **The relay must keep serving installed apps until they're retired.**

## Numbers

### Lines

Projected. The final report will give the real diff.

| | Lines |
| --- | ---: |
| `apps/` (text; 14 binary files aren't counted) | 406,348 |
| Scripts deleted outright | 9,705 |
| Composite actions | 283 |
| App-only test fixtures | about 22,800 |
| `crates/android` | about 1,400 |
| CI job blocks (`ci`, `canary`, `release`, `nightly`) | about 2,300 |
| **Total, before edits to kept files and docs** | **about 443,000** |

### CI job-minutes

Measured job durations without queue time. These are job-minutes, not time saved waiting, because jobs run in parallel. Jobs skip when their files haven't changed, so a typical push saves less.

| Run | macOS | Linux | Source |
| --- | ---: | ---: | --- |
| One CI run with every native job | 30.7 | 29.1 | [run 45108228509](https://github.com/taneliang/farcooler/actions/runs/45108228509): Swift 383 and 631 s, iOS 303 and 526 s; iOS plan 19 s, Android 382, 522, 250, 573 and 2 s |
| A recent push where only the Mac jobs ran | 17.6 | 0 | [run 46193195831](https://github.com/taneliang/farcooler/actions/runs/46193195831): 309 and 749 s |
| One Canary ship of all three apps | 45.5 | 12.5 | [run 45110566319](https://github.com/taneliang/farcooler/actions/runs/45110566319): Mac 1,407 s, iOS 1,322 s, Android 751 s |
| One Nightly with every Apple job | about 443 | not counted | [Parity inventory](../ov-1439/parity.md#native-only-landing-and-ci-checks), runs 45055903165 and 43374015223. Includes failed and cancelled shards, and mixes two runs. |

The standalone Mac runner job and the Linux builds stay. Release minutes weren't measured, because GitHub listed no release runs in the Nov 23 audit. I'll measure again after each stage and report that.

## How the deletion will be checked

1. One commit series per stage. Each deletion lands with the edits that keep it building.
2. `cargo clippy --workspace --all-targets -- -D warnings` and the full Rust tests; relay, web and site type checks and tests.
3. Every remaining `wire` step, each script's self-test, and actionlint on the changed workflows.
4. `git grep -nE 'apps/(ios|android|macos|shared)'` outside `docs/superpowers` and `reports`: every hit left is explained.
5. For rewritten checks (`canary-shipped.py`, `ci-changes.py`, `landing_policy.py`): break each one and watch its test fail.
6. The Mac runner package test after P2. After stage 2 is on main: a green CI, a green Canary that publishes the Mac runner and Linux archives, a recorded wire baseline, and `farcooler runner update` on the owner's Mac.

## How this plan was made

I read the repository, the workflows, the ov-1439, ov-1470, ov-1488 and ov-1490 reports, and recent GitHub Actions runs. I didn't build or run any app, walk the web app, open a deployed relay's secrets, or try any CLI replacement. Script and fixture use comes from text search, so the deleting change must confirm it with the checks above.

## Approval

To approve, answer:

1. **D1:** two stages, or one?
2. **D2:** accept Web Push and browser approval, with the losses listed? Teams: build first, or accept the gap?
3. **D3:** accept losing app-signed admin actions and the cutover grant, or build a browser grant first?
4. **D4:** canary only for now?
5. **D5:** delete `crates/android` and the `app` commands too?
6. Do you accept every row marked "None" or "Lost"?

P1, P5, the account-devices screen and the Web Push expiry each deserve a ticket now. P1 blocks ov-1488's delivery whether or not the apps go.
