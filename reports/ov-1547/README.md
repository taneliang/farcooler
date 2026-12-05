# ov-1547: Delete the Mac app

The Mac app (`apps/macos`) and the shared Swift package (`apps/shared`) are deleted, along with every script, CI job, test fixture and engine path that only served them. The phone apps and `crates/android` had already gone in ov-1497. People now use the web client and install runners from the command line, as the owner decided on Nov 29 (A4: *"The web app has already been able to replace the Mac app."*).

This follows the approved plan in [ov-1489](../ov-1489/README.md) and the removal order in [ov-1472](../ov-1472/README.md).

**Landing is held.** ov-1606 (move this Mac to the standalone runner) was still in progress when this was built. The orchestrator holds this ticket at landing until that move is done on this Mac, because `~/.local/bin/farcooler-canary` still links into `Far Cooler Canary.app`.

## What was removed

| | Files | Lines removed | Lines added |
| --- | ---: | ---: | ---: |
| `apps/macos`, `apps/shared` | 1,150 deleted | 223,493 | 0 |
| `scripts/` (38 deleted, the rest edited) | 38 deleted, about 25 edited | 6,029 | 290 |
| `.github/workflows` | 7 edited | 1,559 | 72 |
| `test/fixtures` (Swift-only goldens) | 30 deleted | 11,377 | 0 |
| `crates/` (the `app` command, engine Swift floors, comments, product text) | 2 deleted, about 25 edited | 1,336 | 91 |
| Docs, READMEs, service comments | 1 deleted, about 12 edited | 1,085 | 429 |
| **Total** | **1,221 deleted, about 70 edited** | **about 244,900** | **about 900** |

Four of the deleted files are binary (images in `apps/`) and aren't in the line counts. The commit's `git show --shortstat` gives the exact total.

### Deleted scripts

These are the app's build, signing and update scripts, its capture and lint tools, and the Swift test guards: `appcast.py`, `appcast-test.sh`, `icon-label.swift`, `icon-test.sh`, `sparkle-key-test.sh`, `sparkle-public-key.swift`, `workos-client-id.sh`, `workos-test.sh`, `mac-capture.sh`, `mac-capture-stop-test.sh`, `capture-contrast-check.sh`, `capture-duplicates.sh`, `capture-duplicates-test.sh`, `capture-duplicates-allow.txt`, `capture-window-lint.py`, `capture-window-allow.txt`, `stage-demo.sh`, `stage-demo-transcript.py`, `macos-bundle-native-test.py`, `macos-entitlements-test.sh`, `macos-test-partitions.py`, `macos-test-wrapper-test.sh`, `swift-build-cache.py`, `swift-test-guard.sh`, `swift-test-guard-test.sh`, `test-floor-check.py`, `wait-for-unlock`, `wait-for-unlock-test.sh`, `runner-upgrade-e2e.py`, `charter-intercept-lint.py`, `fresh-script-lint.py`, `pixel-scale-lint.py`, `runloop-spin-lint.py`, `test-window-lint.py`, `swallow-lint.py`, `swallow-lint-allow.txt`, `visual-tokens-lint.py`, `capability-names.py`.

### CI jobs removed, and the job-minutes they cost

Measured from recent green runs on `main` (Dec 2 and 3), without queue time:

| Job | Where | Per | macOS job-minutes |
| --- | --- | --- | ---: |
| `swift` (app build and bundle checks) | CI | push that touches the app | 7.6 (386 to 499 s over the last 5 runs) |
| `swift-tests` (AgentKit and Mac tests) | CI | push that touches the app | 12.9 (632 to 882 s) |
| `macos` (signed disk image) | Canary | ship | 29.3 (1,758 s, run 47119770719) |
| `quiet` (wait for CI to go quiet) | Canary | ship | 0.1 Linux |
| `mac-perf` (Mac perf gates) | Nightly | night | 29.6 (1,773 s, run 47117349590) |
| `yield-perf` | Nightly | night | 0.2 Linux |
| `macos` and Sparkle publishing | Release | `v*` tag | not measured: no release runs to measure |

That's about **20.5 macOS minutes per app-touching push, 29.3 per Canary ship and 29.6 per night**. The local landing gate loses the same two Swift jobs, which were its longest (`lane-gate.py` now runs `wire, doc-comments, relay, site, rust, web`). The CI macOS slot budget (`ci-macos-capacity.py`) now peaks at 3 Macs during a landing.

Release now publishes only the Linux runner archives on a `v*` tag. The Mac runner ships from Canary alone (D4).

**Canary's Run workflow button (review round 1).** `canary-plan.py` decided two things: `build` (did the app change?) and `runner` (is this the newest green commit?). With the app gone, `build` only ever started a Linux build that published nothing, and a hand dispatch set `build=true, runner=false`, so the button spent Linux minutes and shipped nothing. The `build` decision is removed: the plan emits `sha` and `runner`, `linux` runs and cancels on `runner`, and a dispatch publishes the runner when the dispatched commit is on main (a dispatch from a branch publishes nothing). The self-test proves both dispatch cases and fails when a dispatch on main publishes nothing; `proto-lint.py`'s gate checks follow the new condition.

## Acceptance

### 1. `apps/` and everything that only served it are gone

`git grep -nE 'apps/(macos|shared|ios|android)'` outside `reports/`, `docs/superpowers/` and `.claude/` finds only these, each kept on purpose:

- **`.gitignore`**: the `apps/` build and output rules stay. Older checkouts still hold those folders, and the engine's fold writes `.metadata_never_index` markers into them (`spotlight::exclude_builds`). ov-1497 showed that dropping an ignore rule turns those markers into untracked files, and the fold then fails with "fold left the tree dirty". The comment above them says why they stay.
- **The engine's cleanup lists** (`crates/daemon/src/workflow_runtime/{build_cleanup,spotlight}.rs`, `crates/workflow/src/cleanup.rs`) and their tests: they clean build folders out of worktrees made at older commits, which still exist.
- **Test inputs that use `apps/...` as example paths**: the PR risk and capture classifiers (`crates/cli/src/plan_pr_*_tests.rs`), reviewer globs (`crates/core/src/reviewers_tests.rs`, `crates/daemon/src/review_agent.rs`), gate and fold fixtures (`gate_tests.rs`, `fold_trees_tests.rs`, `owned_directories/tests.rs`, `builder_resources/tests.rs`, `coding_verbs_tests.rs`, `coding_native.rs`), the `scripts/file-size-budget.py` and `scripts/heavy_lock.py` self-tests, a command list in `crates/daemon/src/workflow_summary.rs`'s tests, `crates/client/src/testdata/workflow-change-question.txt`, and `test/fixtures/pr-body/review-first.md`. None reads the path; each is a string a test feeds in.
- **Recorded output**: `test/fixtures/landing-gate/nov14-group1781.output` and `scripts/fixtures/landing-timing/*` are replays of real gate runs from November, `crates/daemon/src/workflow_runtime/fixtures/codex-usage-limit.bin` is a recorded Codex session, and `scripts/ov-1324-report.md` is a finished ticket's report.
- **The full-review glob `apps/**`** (`crates/daemon/src/review_agent.rs`, `docs/light-review.md`): a security rule. Keeping it costs nothing and means a native tree that comes back gets full review.
- **`proto/baseline/canary.proto`**: the frozen canary baseline, which only `canary-baseline.yml` rewrites. `proto/farcooler.proto`'s copy of the comment is reworded.

Every comment that pointed a reader at a deleted Swift file now says what that file did instead.

**Shared fixtures (review round 1).** Fixtures the apps shared with the runner, relay and web now name their remaining readers:

- `test/fixtures/contracts/README.md`: the `pulse/` and `live-activity/` consumers are installed phones only; `activity/` and `registration/` lost their producer and are kept by hand; the AgentKit regeneration command and the macOS-only exclusion are gone.
- `fleet-composition.json`, `device-labels.json`, `task-usage.json`, `plan-sections-cases.json` and `plan-android-long.json`: each `_about`/`_doc` names its Rust, relay or web readers. `plan-sections-cases.json`'s `expect` is now edited by hand, since its regenerator was the Android test.
- The matching comments in `crates/core/src/usage_words{,_tests}.rs` and `services/relay/src/index.ts` (`composeFleet`).
- `test/fixtures/crash-report/metrickit-crash.json` is deleted: only `CrashSignatureTests.swift` read it. `signature.json` stays, read by `crash_report.rs` and the daemon's `crash_reports_tests.rs`, whose comments no longer point at the Swift test.

Comments that name an AgentKit or Android type without a path (for example "the phones read this with AgentKit's `X`") remain in the Rust core. They name no file, so a reader is not sent anywhere; they go with the C interface ticket below.

**Kept for a later ticket, as both plans say:** the C interface in `crates/client` (`ffi*`, `include/farcooler_client.h`) and its `staticlib` output, `crates/vt`, `crates/review`'s static library, and `crates/ffi-guard`. With the app gone they only serve their own tests, and some daemon tests. Their comments still mention the Mac app. That ticket should be filed ("Core: drop the app-only C interface").

**CI and the landing check.** Each check below passed on this tree:

- `HEAVY_LOCK_HELD=1 ./scripts/lane-gate.py --self-test` (all four suites: 11, 26, 29 and 9 tests)
- `proto-lint.py --self-test` (102 passed) and `--channel canary`
- `canary-shipped.py --self-test` (21 passed)
- `ci-changes.py`, `canary-plan.py`, `nightly-report.py`, `heavy_lock.py`, `ci-job-time-check.py` and `ci-macos-capacity.py` self-tests
- `ci-concurrency-test.py`, `rust-select-test.py`, `gate-evidence-test.py`, `gate-evidence-mutation-test.py`
- `copy-lint.py`, `shared-core-lint.py`, `file-size-budget.py` (each with `--self-test`), `test-leak-check.py --self-test`, `migration-lint.py`, `gh-download-test.sh` and `doc-comment-check.py`
- `scripts/actionlint.sh` on every workflow
- `macos-rust-tests.py --check`
- `gen-wire-types.sh --check` with typeshare 1.13.4: the TypeScript output is byte-identical without the Swift config
- `cargo clippy --workspace --all-targets -- -D warnings`: clean
- `cargo test -p farcooler-cli --bins`: 617 passed. `farcooler-core --lib`: 779 passed. `farcooler-client --lib`: 453 passed. The daemon's cutover, skill-install and fold tests: 86 passed. That includes `test/fixtures/conversation-words.json`, regenerated for the new `in_pane` wording.
- Not passing here, and not caused by this change:
  - Four tests in `crates/cli/tests/a_hook_is_never_in_the_way.rs` fail the same way on an untouched checkout of `HEAD` on this Mac.
  - `ffi::rows_phone_tests` and the daemon's native-build tests need a built `farcoolerd`, which the landing gate builds.
  - The web tests weren't run here, because this Mac's `node` won't execute ("Bad CPU type"). The web change is comments only, plus the regenerated words fixture that its tests read. The Web CI job covers it.

Every rewritten check was made to fail once to show it can. I swapped `ci-changes.py`'s CLI mapping, pointed `canary-shipped.py` at the upload step instead of the publish step, and made `resolve_baselines` drop the layer table. Each went red, and each was restored.

### 2. The CLI still updates itself and its runner

- `farcooler runner update [--wait]` updates the standalone runner and the CLI that it installs. It was already the command the manager skill tells the orchestrator to run after each green `main`.
- `farcooler runner version` is new. It does what `app version` did on a standalone Mac: it shows the installed build and the newest build in the feed.
- `farcooler app` is gone (`crates/cli/src/app_update.rs` and its tests). It talked to the app's socket and Sparkle.
- Proof:
  - `runner_cmd::update_tests::the_runner_commands_replace_the_app_ones` shows the orchestrator's update and the version command parse, and `app update` / `app version` no longer do.
  - `tasks_skill_tests` holds the manager skill's `runner update --wait` to the CLI's command tree.
  - `scripts/mac-runner-handoff-test.py`, the manual real-launchd fixture, now drives `runner version` and `runner update --wait`.
- Linux runners still update by running `farcooler runner install` again, as before.

### 3. Every loss is accepted or ticketed

The ov-1489 plan's None and Lost rows that this stage removes:

| Lost with the Mac app | Covered by |
| --- | --- |
| Touch ID for admin actions, and the cutover grant to the orchestrator | A1 (*"accept the cutover thing through terminal instead"*). The refusal now says the owner runs a cutover from their own terminal, and the manager skill no longer tells the orchestrator to ask for an `Allow cutover once` answer. |
| Open in editor, reveal in Finder, managed SSH config | A1 ("Losses are fine for now") |
| Tiled panes, saved layouts, native shortcuts, window restore, themes and fonts | A1 |
| General file browser beyond a worktree | A1. `farcooler files` remains. |
| Member Claude sign-in from a browser | A1 |
| Direct SSH by address | A1 |
| Adding a teammate | A2 (*"teams can't add people for now"*), ov-778 |
| Finished and failed notices, per-kind switches, replying from the lock screen | A2 (*"Accept web push and browser approval"*). The owner waived ov-1607 on Dec 3. |
| `app version` / `app update` | Replaced, line 2 above |

The phone rows went with ov-1497 under the same answers.

**Not yet answered:** ov-1472 found five smaller Mac features with no web or CLI equivalent, and marked them *Drop proposed*. A1 doesn't name them, and the owner hasn't answered them:

1. The one-tree outline and its jump bar that searches everything (row 3)
2. Hovering a ticket key in terminal output to jump to the ticket (row 8)
3. Board filters and the History page for long Done lists (row 19)
4. Stepping through a candidate one commit at a time (row 22)
5. Go to Line in Files (row 23)

These need either a yes from the owner or a ticket each. They go on the board with this report.

## Choices made without asking

- **`--wait-for-unlock` became `--wait-for-load`** in `lane-gate.py` and `scripts/landing-gate`. The unlock wait only existed for the Mac app's display-link tests, and the load wait it wrapped is still needed for heavy jobs.
- **`crates/cli` changes select the `rust` job only.** It used to select the Swift jobs too, because the Mac app shelled out to the CLI.
- **Release publishes Linux only.** The Mac runner is canary only (D4), so there's nothing for Release to sign or notarize. Release no longer needs a signing identity or Sparkle keys.
- **`test/fixtures/plan-view-material.json` stays.** `crates/client/src/plan_view/tests.rs` reads it as its golden. The other 15 plan, glance and theme fixtures had only Swift readers.
- **`test/fixtures/task-key-links.json` stays too.** It was Swift and Android only when this work began, but ov-1613 (landed while this lane waited) made `crates/client/src/ticket_keys_tests.rs` read it, so the rebase onto `a9b81ce3d` brought it back and its comment now names the Rust reader.
- **The Rust test that compared agent presets with `Composer.swift` is gone**, because its other half is.
- **The engine fold no longer preserves Swift test floors.** `SWIFT_FLOORS`, `FloorPick`, `restore_collapsed_floors` and the `--after-pick` and `--skipped-pick` modes of `scripts/fold-baselines.py` are removed. Their one integration test now proves the same group-gate path with a `daemon-layers.json` conflict.
- **`file-size-budget.txt` wasn't lowered.** The two rows with room belong to files this ticket barely touched, so another lane can ratchet them without conflict.

## For the owner

- **Secrets you can delete** once this lands: `PREVIEW_SPARKLE_KEY`, `STABLE_SPARKLE_KEY`, `SPARKLE_PUBLISH`, and the WorkOS client IDs. Keep `CANARY_SPARKLE_KEY`: despite its name, it signs the standalone runner's manifest (`docs/releasing.md`).
- **The marketing site still offers the Mac app**:
  - `services/site`'s download route reads the canary appcast, which nothing writes any more.
  - `/app/runners` says "Sign in to Claude from the Far Cooler app on your Mac."
  - `scripts/version.sh` still names the appcast URLs.

  These wait for your say-so, as site changes do.
- **`docs/images/hero.png`** still shows the Mac app.
- **Revoke the Mac app's device key** on each runner, since its trusted key otherwise stays trusted (ov-1489, D3).
