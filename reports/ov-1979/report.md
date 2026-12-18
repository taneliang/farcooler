# ov-1979: Less code, a second audit of what landed since Dec 1

This is research only and no code was changed. Everything was read from git at `b2fb6869a` (origin/main, Dec 18). The board was read with `sqlite3 -readonly` on the canary runner's `farcooler.db`. "Lines" means physical lines (`wc -l`, or `git grep -c ''` for whole trees). These counts include comments and tests unless the text says otherwise.

## Short version

- **Code is growing about 36–40k lines a week.** That counts code files only, without vendored crates, `reports/` or `.claude/` (table below). The only shrinking week since Nov 1 was the app deletion. Rust tests: 7,803 on Dec 1, 8,052 on Dec 11, **8,306** today.
- **About 25k lines can go now, without a new owner decision** (A1, A2 and A4–A7). About 7.8k of them the owner already approved on Nov 21, but ov-1410 failed review and was cancelled, so they were never deleted. About 15.6k are three test fixtures that nothing loads.
- **About 36k more lines need one owner answer each:** 29k in group B's tickets, plus the 7k native Plan view model (A3), which can only go after the C ABI (B1) does. The three largest:
  - the C ABI that only the deleted apps called (11.4k)
  - the vendored rtc-sctp test files (8.6k)
  - the still-unwired neutral pipeline (6.3k)
- **The seven open Nov 21 questions (6, 12, 14, 15, 21, 23, 25):**
  - Four are moot because the apps they asked about are gone. Close them.
  - Three still apply: ticket panes outside the engine (remove), the `landing list/show` CLI (keep it and drop its pre-engine half), and the old directory "remove runner" route (remove).
- **No `.swift` file is still needed by the product.**
  - Three of the five are research leftovers. Delete them.
  - `scripts/sign-mac-runner-manifest.swift` is on the release signing path. Keep it, or fold it into the `.mjs` signer.
  - `services/native/.../FcDeviceModule.swift` belongs to the Expo app. Keep it.
- **Pre-Glacier web views:** ov-1760, on its branch, already removes about 8.2k of them (about −6.4k net). After that about 1–1.5k remain (W1–W3).
- **Engine, relay and rtc growth is mostly real product.** 8 of the top 15 files added to `crates/daemon` since Dec 1 are tests or test harness, which explains most of the rise in Rust tests.

## Growth since Nov 1

Code files are `.rs .ts .tsx .mjs .js .py .sh .swift .kt .css .proto`. The counts leave out `crates/rtc/vendor`, `reports/` and `.claude/`. Weeks end at 00:00 UTC on the date shown, measured on origin/main.

| Week ending | Added | Removed | Net | Vendored, net |
|---|---:|---:|---:|---:|
| Nov 9 | 49,932 | 9,235 | **+40,697** | 0 |
| Nov 16 | 61,447 | 12,797 | **+48,650** | 0 |
| Nov 23 | 16,567 | 5,052 | **+11,515** | 0 |
| Nov 30 | 59,244 | 29,269 | **+29,975** | +13,852 |
| Dec 7 (apps deleted) | 42,471 | 434,783 | **−392,312** | +20,601 |
| Dec 14 | 41,881 | 5,826 | **+36,055** | 0 |
| Dec 19 (to date) | 55,808 | 15,397 | **+40,411** | 0 |

Code lines on the same basis:

| Date | Commit | Code lines | Rust tests |
|---|---|---:|---:|
| Dec 1 | `9fcd492f2` | 767,712 | 7,803 |
| Dec 11 | `fdd9c29f2` | 581,045 | 8,052 |
| Dec 18 | `b2fb6869a` | 637,870 | 8,306 |

Today there are also 34,453 vendored lines, 354k lines in `reports/` and 134k in `.claude/`.

Where the growth since Dec 1 went, net:

| Area | Net lines |
|---|---:|
| services/web | +33.8k |
| crates/daemon | +23.2k |
| crates/rtc | +22.6k, almost all vendored |
| crates/client | +4.4k |
| crates/cli | +4.0k |
| crates/store | +3.4k |
| services/glacier-core | +3.2k |
| services/relay | +3.0k |
| crates/workflow | +2.0k |
| scripts/*.py | about +9k, mostly landing and gate tooling |

## Deletion candidates

They are ranked by lines inside each group. Risk is the chance that removal breaks something live. "No caller" means a repo-wide `git grep`, outside `reports/` and `.claude/`, finds no production or CI reader except the candidate's own tests and bookkeeping. Bookkeeping means the path tables in `scripts/landing_policy.py` and `scripts/rust-select.py`, which the same change should edit.

### A. No owner decision needed

A3 is the exception: its evidence holds only once B1's C ABI is gone, so it waits on the owner's B1 answer and is counted with group B in the totals.

| # | Candidate | Paths and lines | Evidence | Risk |
|---|---|---|---|---|
| A1 | Unloaded plan fixtures | `test/fixtures/plan-runs.json` (7,158), `plan-runs-before.json` (7,137), `plan-android-long.json` (1,263): **15,558** | No caller. The first two are ov-1040 (Nov 10) captures "for each app". The third's `_doc` names `plan-harness.ts` and `plan-capture.mjs` as readers, and both are gone (ov-1547). | Low |
| A2 | Nov 21 retirements the owner approved, never deleted (ov-1410 cancelled Dec 15) | See the ov-1410 table below: **about 7.8k** | Owner, Nov 21: "remove these" (ov-1410 intent). It failed review 4 times. The first finding was an engine review-range fault, not the deletion itself (ov-1410 decision, Nov 24). | Low |
| A3 | Pre-Glacier Plan view model in `crates/client/src/plan_view/` (**depends on B1**) | `build.rs` (1,043), `column.rs` (564), `input.rs` (255), `landing_queue.rs` (159), tests about 986, goldens `test/fixtures/plan-view-apple.json` and `plan-view-material.json` (2,018 each): **about 7k** | Probably superseded. The web calls `planView` only with `{conversation}` (`app.ts:1402`, `chat-copy.ts:25`) and `{answer_refusal}` (`needs-present.ts:12`). Only the C ABI (B1) sent `{plan, context}` to `view()`. The goldens are the native "apple" and "material" styles. Keep `words.rs` (`glacier_thread.rs:38`) and `input::AgentHolds` (`cli/src/plan.rs:363`). | Low–med |
| A4 | Old Needs You fleet and board in the web | `services/web/src/client/needs.ts` (321), `fleet.ts` (157), `needs-present.ts` (49), the `drawNeeds` bridge in `app.ts`, tests `needs.test.ts` (313) and `fleet.test.ts` (226), and probably `crates/web/tests/needs_you_in_the_browser.rs` (277): **about −0.5 to −0.9k net** | `needs.ts:12`: "Glacier draws Needs you now (ov-1755); this is what the old fleet still reads". `Board.refresh()` still polls `needs_you.list`. Keep Fleet's unreachable-runner notes, `answerRefusal` and `age`. Glacier's `screens/Needs.tsx` replaces the rest. | Med |
| A5 | Legacy slot bridge, after ov-1760 | `LegacyPage` and `LegacyPane` in `shell/shell.tsx` and `shell/store.ts`, the old tab set in `app.ts:1111-1118`: **about 300** | ov-1760 already rewrites these files. Queue this after it lands. | Med |
| A6 | Hand-run probes of closed tickets, and dead wasm exports | `test/browser/real-refusals-hold.mjs` (122), `real-refusals-fingerprint-check.mjs` (79), `stun-probe.mjs` (67), `needsAttention` (`crates/web/src/js.rs:1089-1092`, `wasm.d.ts:163`) and `WebRunner.workspaces()` (`js.rs:876-879`): **about 280** | No caller. The probes appear only in `docs/browser-walks.md:88-91`, which lists them as "run by hand", for ov-1657 and ov-1558, both closed. `-w` grep finds no `needsAttention` call. | Low |
| A7 | Research `.swift` files and stale ignores | `reports/ov-1008/CollectionTranscript.swift` (104), `TranscriptSpikeUITests.swift` (24), `.claude/agent/reports/ov-1584/starved-probe.swift` (60), the `apps/macos|ios|android` lines in `.gitignore:10-23` (14), apps paths in `scripts/file-size-budget.py:219-220`, and the swift-testing parser branch in `scripts/ci-flake-tally.py:89-124` with its Swift log fixtures: **about 260** | No caller. The apps went in ov-1547 (Dec 5). | Low |
| A8 | `agentFile` and `agentImage` wasm exports | `crates/web/src/js.rs:925-940`, `agent.rs:51-58`, the test at `crates/web/tests/an_agents_chat_is_followed_sent_to_and_stopped.rs:150-158`: **about 30** | The only JS caller is `chat.ts:360`, which ov-1760 deletes. This is a finding for ov-1760's review, not a new ticket. | Low |

The ov-1410 set (A2), as it stands today:

| Path | Lines | Now |
|---|---:|---|
| `.github/workflows/ov1186-cache.yml` and `reports/ov-1186/` | 55 + 4,592 | Branch-only trigger. Also listed in `ci-macos-capacity.py:313`. |
| `scripts/manager-skill-pressure/` and the `#[ignore]` renderer test in `crates/daemon/src/skill_install.rs:1293` | 1,690 | No CI caller. Remove the `ci-changes.py:320` entry. |
| `scripts/engine-gate.py`, `engine-gate-test.py`, `docs/ci/engine-gate-reuse.md` | 543 | `ci.yml:220` runs the test. `engine-gate-operational.md` cites the doc. |
| `scripts/landing-benchmark.py` and its test | 408 | `gate_self_tests.py:155` runs the test. Last touched Dec 15. |
| `scripts/reap-orphan-daemons.py`, `reap-stale-tmux.sh` | 291 | No caller. Last touched Aug 12. |
| `scripts/workflow-review-timing*.py` | 114 | No caller. |
| `scripts/fold-check.sh` | 49 | No caller. Its helper `test-floor-check.py` already went with ov-1547. |
| `TODOS.md:154-186`, the PR-review bridge entry | 33 | Still there. |
| `test/fixtures/ios-fix/` | 0 | Already gone (ov-1497). |

### B. Owner decision needed

| # | Candidate | Paths and lines | Evidence | Decision | Risk |
|---|---|---|---|---|---|
| B1 | The C ABI the deleted apps called | `crates/client/src/ffi.rs` (2,821), `crates/client/src/ffi/` (4,578, about 3k of them tests), `crates/client/include/farcooler_client.h` (724), the five `crates/client/tests/it/*_over_the_ffi.rs` (1,193), `crates/ffi-guard` (444), `crates/vt/src/ffi.rs` (1,261) and `crates/vt/include/farcooler_vt.h` (352), the `staticlib` crate types: **about 11.4k** | No caller. `farcooler_client_*` appears only under `crates/client`. The Expo module links no Rust. The native plan (ov-1945 `plan.md` item 5) reaches the core through **uniffi**, not this hand-written ABI. 12 commits since Dec 6 still had to maintain it. Some tests borrow `ffi::phone_path_tests::a_runner`, so move that helper first. | Will a native app ever use the hand-written C ABI? *Recommend no:* delete it, and let uniffi generate what React Native needs when phase 1 gets there. | Med |
| B2 | Vendored rtc-sctp test files | `crates/rtc/vendor/rtc-sctp-0.21.1/src/**/*_test.rs`: **8,557** | Our builds never compile them. The vendoring itself is needed: `[patch.crates-io]` at `Cargo.toml:109-111` carries the TURN flush fix (ov-1535, ov-1543) and the T3-rtx fixes (ov-1653), and the README says the copy goes once upstream has them. | Break the "pristine copy" rule? *Recommend yes,* and also send both patches upstream so the whole 34k copy can go. | Low |
| B3 | Neutral pipeline (schema 3) | `crates/workflow/src/{pipeline,adapters,migrate}/` (3,241) and its tests and support (3,031): **about 6.3k** | No caller outside `crates/workflow`. The live engine uses `reducer.rs`. 12 commits since Dec 1 had to keep it in step, the newest being ov-1955 today. ov-1413 recommended finishing it (15–25 days), and no ruling followed. | Finish it or delete it? *Recommend delete.* Goal 1 already runs on `reducer.rs`, and a month of upkeep with no wiring answers the question. Git keeps it if it's ever wanted. | Low |
| B4 | Ticket panes outside the engine (Nov 21 Q12) | `crates/cli/src/tasks.rs:1940-2703` (763) and its dispatch tests, `plan_agent_dispatch.rs` (223) and tests (529), the pane half of `plan_agent_start.rs` (about 327), `crates/daemon/src/agent_panes.rs` (207) and its call at `service.rs:3628-3662`, `by_hand.rs` (75), `crates/store/src/agent_panes.rs` (121) and tests (63): **about 2.1k** | The manager skill forbids it: `SKILL.md:96` "never `agent dispatch`, `task dispatch`, `plan ticket set --stage`". A workspace without a workflow waits on the board (`:97`). It can still be reached only in such workspaces. | See Q12. | Med |
| B5 | Pre-engine landing history (Nov 21 Q14) | `crates/store/src/landings.rs` (245), `landing_phase.rs` (62), `landing_closures.rs` (147), `plan_read.rs:248-297`, `rpc_plan.rs:164-166` and `:759-765`, the numbered-landing branches of `crates/cli/src/plan_landing.rs`, the guard at `workspaces.rs:437-440`, tests `landings_tests.rs` (73) and `landing_history_over_the_socket.rs` (182): **about 900** | Nothing writes these rows: the only `INSERT INTO landings` is in `testing.rs`. ov-1891 (Dec 16) still added code to close old rows. | See Q14. | Med |
| B6 | Workflow Runs tool in the web | `workflow-view.ts` (140), `workflow-session.ts` (169), `workflow.ts` (107), the `#workflow-runs` dialog, tests (426): **about 840** | Glacier's Landings and Ticket screens cover runs and groups. ov-1760 keeps the tool on purpose (`ShellTool = 'workflow' \| 'shortcuts'`). | Retire it once Landings shows a run's steps? *Recommend yes*, after ov-1760. | Med |
| B7 | Runner move tool | `crates/daemon/src/runner_move.rs` (391), `tests/it/a_runner_moves_to_a_new_machine.rs` (420), `scripts/mac-runner-first-move-rehearsal.py` (641): **about 1.45k** | ov-1679 and ov-1674. `landing_policy.py:178` calls the rehearsal script a "manual real-launchd rehearsal; no gate job executes it". | Has the move served its purpose? If no other move is planned, delete the rehearsal script. Keep `runner_move` while Mac runners exist. | Med |
| B8 | Evidence kept in git | `reports/` (354k lines, 1,725 files, 199 of 331 dirs from before Dec 1, about 50 MB of images) and `.claude/agent/reports` (134k, about 26 MB of images) | Only `ov1186-cache.yml` (A2) and one test include read them. The include is `crates/client/src/plan_view/tests.rs:403` → `.claude/agent/reports/ov-1071/workflow-main.json`, so move that file into `test/fixtures` first. | Keep evidence in git? *Recommend* archiving dirs older than 30 days to an `archive/reports` tag, keeping each dir's README. This is not code, so it's outside Goal 2's measure, but it is 488k lines in every checkout. | Low |

### Kept, and why

- **`landing list/show`:** the skill uses it to inspect engine groups (`SKILL.md:195`).
- **`RETIRED_METHODS` and the Pages proto shells (about 120 lines):** they keep wire tags reserved, which is cheap. The comment saying older apps send `board_pages` is now stale.
- **The `test/fixtures/contracts/*` push fixtures (833):** still loaded by `push/contracts.rs` and the relay tests.
- **Fake-runner harnesses** (`pane_runner/fake.rs`, `tmux_runner/contract.rs`, `scripted_agent.rs`): they replaced `interactive.py`, and no fixture is left over.
- **`crates/rtc/vendor` itself:** see B2.
- **All of glacier-core**, which is reachable and shared with `services/native`.

## The seven open Nov 21 prune questions

**How the numbers were recovered.** The Nov 21 `prune-summary.md` lives on the old Mac, not in the repo. It numbered every owner question from the four audits (ov-1395 to ov-1398) by line count, largest first. The board confirms this order:

- ov-1411 names questions 7 and 11 (theme editing, 421 and 329 lines).
- ov-1412 names 17 and 19 (old landing rows 131, import-landing 78).
- ov-1410 names 18, 20 and 24 (review timing 116, ios-fix 75, TODOS 33).

The one tie (293 lines) is resolved by ov-1410: it took the reap scripts, so 12 is the workflow question.

| Q | Nov 21 question (source) | Lines then | Now | Recommendation |
|---|---|---:|---|---|
| 6 | Should iPhone and iPad give manual checkout creation back to the desk? (ov-1396 B1) | 519 | **Moot.** The iOS app was deleted (ov-1497, Nov 27; ov-1547, Dec 5). | Close, no action. |
| 12 | Require a workflow for all ticket execution, including unconfigured workspaces? (ov-1395 B1) | 293 | **Still applies, and bigger.** About 2.1k lines with tests (B4). The skill already forbids the verbs, and only workspaces without a published workflow can reach them. | **Yes.** Delete `task dispatch`, the pane branch of `agent dispatch`, `plan ticket set --stage` and agent panes. A workspace without a workflow waits for its draft to be approved, as the skill says. Plain terminals are untouched. |
| 14 | Fold the `landing list/show` CLI into workflow inspection? (ov-1395 B3) | 292 | **Changed.** It is now how the manager inspects engine groups (`SKILL.md:195`), and it is 310 lines. What's dead is its pre-engine half. | **Keep the CLI and delete the old history** (B5, about 900). `show` takes engine-group UUIDs only. If the owner wants the old outcomes kept, export them once to a report first. |
| 15 | Do the standalone Plan widgets earn a place alongside Fleet? (ov-1396 B4) | 216 | **Moot.** The Apple apps are gone. | Close. Native widgets, if wanted, are a Native apps card. |
| 21 | Can Android retire launching agent presets from New Terminal? (ov-1397 B2) | 49 | **Moot.** The Android app is gone. | Close. Q12's answer should set the rule for the Expo app too: panes are for shells, the engine starts agents. |
| 23 | Should phone Changes keep offering to open a manual GitHub PR? (ov-1396 B5) | 34 | **Moot.** The phone apps are gone. The web Changes view has no manual-PR button (`git grep` for `pr.create` in `services/web/src` finds nothing). | Close. |
| 25 | Is there still a supported caller for `POST /v1/directory/runners/remove`? (ov-1398 relay inventory) | 24 | **Still applies.** The web removes a runner through `account/web/runners/remove`, which checks the passkey (`account-web.ts:90`, ov-1549) and calls `removeRunnerAs`. The old directory route (`directory/index.ts:38`, `runners.ts:478-484`) needs only a session. It isn't in the web's `ROUTES` allowlist (`services/web/src/api.ts:95`), and no client calls it. | **Delete the old route** (about 8 lines and its tests) and keep `removeRunnerAs`. This also closes a way to remove a runner without a passkey. `docs/releasing.md` asks that v1 routes stay until analytics show them unused, so check the relay's route counts for 7 days first. `runners/roles/remove` has the same shape and could go in the same change. |

**One answer for the owner:** "Close 6, 15, 21 and 23. Yes to 12, keep-but-trim for 14, and yes to 25 after a week of route counts."

## Deletion tickets for the manager to file

Each one fits a single review. Theme: **Less code**. Every ticket below has these items, which aren't repeated in each:

- a repo-wide search finds no remaining caller, doc link or path-table entry (`landing_policy.py`, `rust-select.py`, `ci-changes.py`)
- the affected crates' and packages' tests pass, with nextest at `--test-threads 4` on carson
- the commit message gives the net lines removed

Tickets 1 and 2 split ov-1410, so a failed review on one half doesn't hold up the other.

1. **Scripts: remove the Nov 21-approved experiments with no CI caller** (A2, about 6.8k)
   - *Intent:* The owner approved these on Nov 21 (ov-1410). ov-1410 was cancelled after the engine measured its review from the wrong base, so they were never deleted.
   - *Acceptance:*
     - delete `ov1186-cache.yml` and `reports/ov-1186/`
     - delete `scripts/manager-skill-pressure/` and the ignored renderer test
     - delete both reap scripts, `fold-check.sh`, `workflow-review-timing*.py`, and `TODOS.md:154-186`
     - drop the `ci-macos-capacity.py:313` and `ci-changes.py:320` entries
     - the `ci-changes` self-test and copy-lint pass
2. **CI: remove the engine-gate reuse adapter and the landing benchmark** (A2, about 950)
   - *Intent:* The owner approved these too (ov-1410). They're split out because they touch `ci.yml:220` and `gate_self_tests.py:155`.
   - *Acceptance:*
     - both scripts and their tests are gone
     - `docs/ci/engine-gate-reuse.md` is gone, and `engine-gate-operational.md` no longer cites it
     - `CI=true ./scripts/lane-gate.py --self-test` passes
3. **Fixtures: delete the unloaded plan captures and Apple leftovers** (A1 + A7, about 15.8k)
   - *Acceptance:*
     - delete the three plan fixtures, the three research `.swift` files, the stale `.gitignore` and `file-size-budget.py` entries, and the Swift branch of `ci-flake-tally.py` with its fixtures
     - its self-test passes
4. **Client: delete the hand-written C ABI** (B1, about 11.4k)
   - *Wait on:* the owner's answer.
   - *Acceptance:*
     - move `phone_path_tests::a_runner` to a test-support module first
     - delete `ffi.rs`, `ffi/`, the headers, `ffi-guard`, the `vt` ffi and the `staticlib` crate types
     - `cargo build --workspace` and the web wasm build pass
5. **Client: delete the native-style Plan view model** (A3, about 7k)
   - *Wait on:* ticket 4, and so on the owner's B1 answer.
   - *Acceptance:*
     - delete `build.rs`, `column.rs`, `landing_queue.rs` and the rest of `input.rs`, plus their tests and the apple and material goldens
     - `words.rs` and `AgentHolds` stay
     - web `planView` calls still pass their tests
6. **Workflow: delete the unwired neutral pipeline** (B3, about 6.3k)
   - *Wait on:* the owner's answer.
   - *Acceptance:*
     - delete `pipeline/`, `adapters/` and `migrate/` with their tests, support and fixtures
     - mark `docs/engine-pipeline.md` historical or delete it
     - `reducer.rs` is untouched
7. **CLI: tickets start only through the engine** (B4 / Q12, about 2.1k)
   - *Wait on:* the owner's answer.
   - *Acceptance:*
     - `task dispatch`, the pane branch of `agent dispatch`, `plan ticket set --stage` and the agent-pane store and daemon code are gone
     - the old verbs fail with one line pointing to `workflow start`
     - the skill drops the prohibition, since there's nothing left to prohibit
8. **Store: drop pre-engine landing history** (B5 / Q14, about 900)
   - *Wait on:* the owner's answer.
   - *Acceptance:*
     - the history reads and old-row closing are gone, along with the delete guard at `workspaces.rs:437-440` and the numbered branch of `landing show`
     - the tables stay, so there is no migration
     - the engine-group list and show tests pass
9. **Relay: remove the passkey-less directory runner removal** (Q25, about 60 with tests)
   - *Wait on:* 7 days of route counts.
   - *Acceptance:*
     - the `directory/runners/remove` route and handler wrapper are gone, and `removeRunnerAs` and the web route stay
     - the relay tests pass, and `additive.ts` and the migration manifest are unchanged
10. **Web: Fleet keeps only its notes; the old Needs You list goes** (A4, about −0.7k)
    - *Wait on:* ov-1760.
    - *Acceptance:*
      - Board and the `needs_you.list` polling are gone
      - runner-unreachable notes, `answerRefusal` and `age` still work
      - Glacier's Needs walk passes
11. **Web: remove the legacy slot bridge and old tabs** (A5, about 300)
    - *Wait on:* ov-1760.
12. **Web: remove hand-run probes of closed tickets and dead wasm exports** (A6, about 280)
    - *Acceptance:* `docs/browser-walks.md` is updated.
13. **Vendor: drop the rtc-sctp test files and send our patches upstream** (B2, 8.6k)
    - *Wait on:* the owner's answer.
    - *Acceptance:*
      - the `*_test.rs` files are gone, and the README records the exception
      - upstream issues or PRs are filed for the TURN flush and T3-rtx fixes, and linked from the README
14. **Measure: net lines per week on Less code** (see below)

For ov-1760's reviewer (no new ticket): also remove `agentFile` and `agentImage` (A8).

**Expected effect if all of these land:** about −25k with no new decision (tickets 1–3 and 10–12: 6.8 + 0.95 + 15.8 + 0.7 + 0.3 + 0.28), and about −36k more with the owner's answers (tickets 4, 6–9 and 13 for 29k, plus ticket 5's 7k, which follows ticket 4). That is about −61k in all, roughly 1.5 weeks of today's growth. The no-decision part alone is about 0.6 of a week. Only about 5k of it will show in the weekly code-files measure, because A1's JSON and A2's `reports/ov-1186/` are outside it (see Method and limits).

## Proposal: net lines per week on Landings

**The measure.** Each week, origin/main's net change in code files, by top-level area. Use the same extensions and exclusions as the table above: no `crates/rtc/vendor`, `reports/`, `.claude/` or generated files. Report the Rust test count beside it. A week ends Sunday 00:00 UTC.

**Phase 1 (no product code, one small ticket).**
- Add `scripts/net-lines.py --weeks N`, which prints the table above from `git rev-list -1 --before` and `git diff --numstat`, with a self-test on a scratch repo.
- The manager's Monday heartbeat writes the last week's line into the **Less code** Next line. For example: "Week to Dec 19: +55.8k / −15.4k = **+40.4k** (web +17k, daemon +16k); Rust tests 8,306 (+254)".
- No hard limit. This follows the ov-1922 recommendation, question 3(a).

**Phase 2 (one web ticket, if phase 1 proves useful).**
- Landings already groups landed rows day by day and lists each row's commits (`glacier/screens/Landings.tsx`).
- The runner adds `added`/`removed` to each landed row, taken from `git diff --numstat` of that landing's range with the same exclusions, computed once when the row lands and stored.
- Each day header then shows "+a −b", and the first day of each week shows the week's net.
- Each ticket's net lines become visible where its landing is read, which is where a growth budget (question 3(b)) would later be enforced if the owner chooses one.

## Method and limits

- **Who read what.** Three read-only explorers covered web, the Rust crates, and scripts, fixtures and vendor. I spot-checked their key claims: no caller outside the crate for the pipeline, the ABI's callers, the `.claude` include, `ci.yml:220`, and `needsAttention`. Line counts for items I didn't re-run are theirs.
- **"Probably superseded"** items (A3, A4, B4–B6) can still be reached. Each ticket must confirm reachability again before deleting.
- **The Q-number mapping** is reconstructed, not read from `prune-summary.md`. It agrees with every question number the board quotes.
- **The weekly table** counts code files only. Large JSON fixtures, such as A1, are outside it, so deleting them won't show in the table. They still count toward "lines in the repo".
- No build, test or load run was needed, because this is research only and changes no code.
