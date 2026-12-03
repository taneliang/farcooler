# ov-1472 · Remaining web parity before the Mac app goes

Step 6 of the [web parity order](../ov-1439/parity.md#proposed-ticket-order). This ticket walks the inventory again against `main` at `757f59d78` (Dec 3), takes the owner's own reports from using the web app as their main UI as the trial's findings, and writes the removal plan for what is left. No native code is deleted here.

## The short version

- **Parity:** of the inventory's 35 rows, 25 are done on the web, 8 are covered by a named substitute (mostly a `farcooler` command or asking the orchestrator), and 2 are dropped. Inside the rows, **5 smaller Mac features have no web or CLI equivalent and the owner hasn't agreed to drop them yet.** They're listed under [For the owner](#for-the-owner). The owner's own Nov 29 answers cover every other drop.
- **Trial blockers:** the owner moved to the web on Nov 27 and reported 11 problems. All 11 are fixed on `main`. On Nov 29 they said: *"The web app has already been able to replace the Mac app."* Seven conditions still hold up the deletion ticket (ov-1547). Each one has a ticket. I filed the two that had none: **ov-1606** (this Mac still runs its runner from inside the app) and **ov-1607** (canary's relay has no Web Push keys, so it sends no notifications).
- **Removal:** one change (the owner chose a single deletion, D1). It deletes `apps/macos` (691 files, 136,414 lines) and `apps/shared` (459 files, 92,228 lines), CI jobs `swift` and `swift-tests`, Canary `macos` and `quiet`, Release `macos`, and Nightly `mac-perf` and `yield-perf`, along with the `apple` landing family. The Rust core, the CLI with its update command, the standalone Mac runner, the Linux runners, the relay, the web client, and every Rust job (Mac jobs included) all stay.

## How each row was judged

**Done** means a person can do it in the web app on `main`, and a landed ticket shows it. **Substituted** names what replaces the Mac feature. The substitute already exists, and I checked each `farcooler` subcommand against `farcooler-canary --help` on this Mac. **Dropped** means the owner accepted losing the feature. The owner's agreement comes from these answers:

| Ref | The owner's words, and where they are |
| --- | --- |
| **A1** | Nov 29, on the [removal plan](../ov-1489/README.md): *"Yeah let's accept the cutover thing through terminal instead. Terminals are easy can just SSH in … Losses are fine for now."* This covers every row that plan marks None or Lost, and admin from a terminal on the runner (D3). Recorded on ov-1489 and ov-1547. |
| **A2** | Nov 29: *"Accept web push and browser approval. Accept teams can't add people for now."* (D2) |
| **A3** | Nov 27, on ov-1487: *"We probably shouldn't support a New Ticket flow as well."* People ask the orchestrator to make tickets. |
| **A4** | Nov 29, on ov-1547: *"The web app has already been able to replace the Mac app."* |

I didn't treat A4 as agreement to drop anything A1 doesn't name. Those features are the **Drop proposed** lines.

## Screens and actions

The rows and their order match the [inventory's table](../ov-1439/parity.md#screens-and-actions). The first column gives each row's subject in a few words.

| # | Mac screen or action | Mark | On the web, or instead | Evidence |
| ---: | --- | --- | --- | --- |
| 1 | Welcome and local setup | **Substituted** | **Add a Runner** is the web app's first screen. It shows one `farcooler join` command, or the runner prints a link and code (ov-1587). A Mac runner installs with `scripts/install-mac-runner.sh`, and a Linux one with `farcooler runner install`. Repositories are registered with `farcooler repo register` or by asking the orchestrator. | ov-1490, ov-1587, ov-1488, ov-1544; A1 ("Add a repository … CLI") |
| 2 | Fleet and workspace switcher | **Done** | Runner switcher with connection and daemon health. The workspace picker shows each workspace's repository. | ov-871, ov-1470, ov-1484 |
| 3 | Workspace navigator | **Done** | Sidebar sections (Terminals, Needs You, Board, Plan), command palette, back and forward, and stable URLs for workspaces and terminals. **Drop proposed:** the Mac's one-tree outline and its jump bar that searches everything. | ov-1444, ov-1445, ov-1485 |
| 4 | Repositories and workspaces: add, create, rename, archive | **Substituted** | `farcooler repo register`, `farcooler workspace create / rename / set / set-prefix / delete`, or ask the orchestrator. | A1 (row "Add a repository; create, rename or archive a workspace …") |
| 5 | Worktrees | **Done** for create, resume a branch, start work in one, and its Changes. **Substituted** for rename, hide, move to another workspace and remove: `farcooler worktree hide / unhide / assign / remove`, or ask the orchestrator. **Dropped:** open in editor (A1, "Lost"). | | ov-1444, ov-1458, ov-1470; A1 |
| 6 | An existing terminal: attach, type, paste, scrollback, reconnect, writer | **Done** | One writer per terminal is enforced, and a viewer sees why it can't type. Another device can take a terminal over explicitly. | ov-774, ov-1454, ov-1470, ov-1513 |
| 7 | Terminal creation and management | **Done** | New shell or agent (Claude Code, Codex, Cursor, with a model) in a chosen worktree. Rename, close, restart an exited one, recover a lost one, restart the orchestrator. Needs You lists terminals that need attention. | ov-1444, ov-1491 |
| 8 | Terminal navigation and rendering | **Done** for the writer and read-only states, takeover and replay. **Dropped:** configurable terminal font and colors (A1, themes). **Drop proposed:** hovering a ticket key in terminal output to jump to the ticket. | | ov-1454, ov-1470; A1 (row "Tiled panes … themes") |
| 9 | Canvas and layouts | **Done** for one split with focus by pointer and keyboard, restored after a reload. **Substituted** for more panes, zoom and presets: `farcooler layout` and tmux. | | ov-1445; A1 (same row) |
| 10 | Embedded web pane | **Substituted** | Browser tabs. | A1 (same row) |
| 11 | Orchestrator: raw or chat view, transcript, send text and images, interrupt | **Done** | It's in reach from every workspace page, with a raw and chat switch. Drafts survive a reload. Markdown and tables render, and images and files an agent sends show. When a send fails, the page says why. | ov-1445, ov-1493, ov-1495, ov-1499, ov-1509 |
| 12 | Orchestrator and agents: start, restart, step down, charter, harness, Claude sign-in | **Done** for restarting the orchestrator and choosing the agent and model at start. **Substituted:** `farcooler workspace start-orchestrator` starts one where none exists, and `farcooler workspace charter / set-charter / write-charter` reads or edits the charter. A member's Claude sign-in is `farcooler member claude-sign-in`. The owner signs in to Claude in a shell terminal opened from the web. | | ov-1491; A1 ("Member Claude sign-in from a browser: none verified") |
| 13 | Agent view: older rows, following, copy, images, questions, permissions | **Done** | Paging and following come from Rust. Images and files show. Questions and Allow or Deny are answered in Needs You. | ov-776, ov-773, ov-1509, ov-1493 |
| 14 | Plan overview | **Done** | | ov-775, ov-875, ov-860 |
| 15 | Plan actions: edit Next, keep rulings | **Done** | | ov-775 |
| 16 | Plan pages: stages, landings, links | **Done** | Plan opens in the main area with the orchestrator beside it in the split. Stage and landing phases show, and rows link to tickets and terminals. The scripted browser test from ticket creation to landing is still owed, in **ov-1459**. | ov-1445, ov-1470, ov-1485 |
| 17 | Engine stations and inspector | **Done** | Cancel, resolve and settle a run, and approve or decline a draft. An agent's session is refused these. | ov-1486, ov-1532 |
| 18 | Workflow Runs | **Done** | | ov-1439 (already Yes) |
| 19 | Board | **Done** | Columns, Unread with Mark Board Read, reordering, and links to a ticket's agent and worktree. It stays readable beside the orchestrator. **Drop proposed:** the Mac's board filters and the History page for long Done lists. | ov-1446, ov-1485 |
| 20 | Ticket Overview | **Done** | Key, title, status, intent, acceptance, activity, comments and decisions, with a stable link. | ov-1446 |
| 21 | Ticket changes: create, edit, start, usage | **Dropped** for create and edit: the owner's rule is to ask the orchestrator, and the forms were removed (A3, ov-1487). **Done:** Start Work. **Substituted:** usage is `farcooler task usage`. | | ov-1487, ov-1470 |
| 22 | Ticket Agent and Changes tabs | **Done** | Changed files and diffs, inline comments, approval, and the same review position after a reload. Anchors and the reviewed-state rules live in Rust. **Drop proposed:** stepping through a candidate one commit at a time (`farcooler changes` shows a range). | ov-1458 |
| 23 | Files | **Done** for browsing a worktree's files. **Substituted:** extra read-only folders are `farcooler files folder-ls / folder-cat`, and the runner's log is the log file ([runners.md](../../docs/runners.md#troubleshooting)). **Dropped:** editor and Finder (A1, "Lost"). **Drop proposed:** Go to Line. | | ov-1458; A1 |
| 24 | Needs You | **Done** | | ov-773, ov-861 |
| 25 | Needs You: next attention, notification click | **Substituted** | Web Push opens Needs You, not the item (A2 accepted that). The Needs You list is ordered by urgency, which replaces a next-attention shortcut. | ov-1470, ov-1545; A2 |
| 26 | General Settings and About | **Substituted** | The page follows the system's light or dark appearance. Shortcuts are remapped from the command palette. The version comes from `farcooler status`. The standalone runner's LaunchAgent replaces login startup, and its installer puts the CLI in place. **Dropped:** themes and font choice (A1). | ov-1445, ov-1488, ov-1510 |
| 27 | Editors settings | **Dropped** | Open in editor, reveal in Finder and managed SSH config for editors. | A1 (row "Open in editor … Lost") |
| 28 | Devices and pairing | **Done** | Join from the runner's terminal, approve from another browser, a synced passkey opens runners anywhere, and sign-in alone confirms a device. | ov-1490, ov-1589, ov-1601 |
| 29 | Pairing and admin: approve, grant, revoke, teammates, direct SSH | **Done** for approving a browser, removing a device, and the account's devices and runners. Cross-account proof is in review as **ov-1561**. **Dropped:** adding a teammate (A2, with ov-778 waiting), and direct SSH by address (A1). | | ov-1490, ov-1549, ov-1573 |
| 30 | Runners Settings | **Done** for adding a runner, runner health and reconnecting. **Substituted:** install and update are `farcooler runner install` (Linux), `scripts/install-mac-runner.sh` and `farcooler runner update` (Mac), and logs are the log file. | | ov-1470, ov-1490, ov-1488, ov-1571 |
| 31 | Runner configuration: defaults, prefixes, check-ins, people, roles | **Substituted** | `farcooler settings`, `farcooler workspace set / set-prefix / check-in`, and `farcooler member` and `farcooler people` in a terminal on the runner. | A1 (D3: admin from a terminal) |
| 32 | Updates | **Substituted** | The web app reloads itself when a new build ships. Runners update with `farcooler runner update` (Mac) or by running `runner install` again (Linux). The CLI keeps an update command (the owner's D5, ov-1547 line 2). | ov-1488, ov-1571 |
| 33 | Notifications | **Substituted** | Web Push for Needs You, held for 24 hours. **Dropped:** finished and failed notices, per-kind switches, and replying from the lock screen (A1, A2). Canary can't send a push yet: **ov-1607**. | ov-1470, ov-1545 |
| 34 | Drag, drop and clipboard | **Done** for image paste, drop and picker in chat, and text paste in terminals. **Dropped:** dragging panes and dividers (A1, layouts row). | | ov-1509, ov-774 |
| 35 | Commands, menus and shortcuts | **Done** | A command palette with remappable in-page shortcuts that never take a key a focused terminal needs. **Dropped:** the full native menu and shortcut set (A1, "native shortcuts"). | ov-1445 |

Counted by each row's main mark: **25 Done** (rows 2, 3, 5 to 9, 11 to 20, 22 to 24, 28 to 30, 34, 35), **8 Substituted** (1, 4, 10, 25, 26, 31 to 33) and **2 Dropped** (21, 27). Twelve rows mix marks: 3, 5, 8, 9, 12, 19, 21 to 23, 29, 30 and 34. Each sub-item in those rows carries its own mark.

## The trial's blockers

Step 4 had two parts. ov-1470's automated workday walk landed on Nov 27 and is now in the Web CI check (ov-1527). The owner worked on the web as their main UI from Nov 27, then said on Nov 29 that it had replaced the Mac app (A4). Below is everything they reported, and every condition ov-1547 still waits on. The owner's list comes first, as the ticket asks.

### What the owner reported, Nov 27

| What they said | Fix |
| --- | --- |
| "the UI could use a lot of polish … Typography is ass right now. The layout is also weird." | ov-1483 (design system), ov-1510 (React shell). Landed. |
| "the workspace dropdown are all just Main"; "so many orchestrator terminals" | ov-1484. Landed. |
| The board shows only 3 columns with the orchestrator open; the section control truncates; too many primary buttons | ov-1485. Landed. |
| "I'm not able to see the engine view on the website." | ov-1486. Landed. |
| A New Ticket form shouldn't exist | ov-1487. Landed. |
| No way to create or restart terminals | ov-1491. Landed. |
| Tables don't render in chat | ov-1493. Landed. |
| "please do a review of the performance … the engine seems to not always respond" | ov-1494 (measured), ov-1499 (says why a message didn't send). Landed. |
| The message box is garbled after closing and reopening a split | ov-1495. Landed. |
| "the web app keeps disconnecting frequently … very annoying" | ov-1513 (fix). Landed. The two-hour proof on the owner's Mac is **ov-1518** (backlog). |

### What ov-1547 (delete the Mac app) still waits on

| Condition | State on Dec 3 | Ticket |
| --- | --- | --- |
| The standalone runner publishes from Canary | Landed | ov-1544 |
| **This Mac runs the standalone runner** | **Not yet.** `~/Library/LaunchAgents` has no standalone runner agent, and `~/.local/bin/farcooler-canary` links into `Far Cooler Canary.app`. | **ov-1606**, filed by this ticket |
| Web Push delivers for real | The code landed in ov-1545, and a real push reached desktop Chrome from a local relay. **Canary's relay has neither Web Push key** (per ov-1545's report; neither name is in `wrangler.toml` or a workflow). I couldn't list the secrets here. | **ov-1607**, filed by this ticket |
| The WebRTC cutover is on main and proven | ov-1536 and ov-1543 landed. A real browser hasn't yet reached the real runner over the canary relay. | ov-1602 (backlog). ov-1538 (delete Tailcat) waits on it, but ov-1547 doesn't. |
| The account's devices on the web | ov-1549 landed. The cross-account test and the width captures are in review. | ov-1561 |
| D3 answered | Yes, Nov 29 (A1) | — |
| A full day on the web with the Mac app closed | Met on the owner's word, Nov 29 (A4) | — |

## Removal plan

The owner chose one deletion at the end (D1, Nov 29), and ov-1547 carries it out. [ov-1489's plan](../ov-1489/README.md#what-gets-deleted) lists every file. This is the order that plan doesn't give, updated for what happened since: the phones are gone (ov-1497), native CI was cut down (ov-1440), and the standalone runner ships (ov-1544).

### 0 · Before starting

1. The open conditions above are met: ov-1606 and ov-1607 landed or waived by the owner, and ov-1561 landed.
2. The owner agrees to drop the five **Drop proposed** features, or tickets are filed for the ones they want kept.
3. Check whether ov-1538 (delete Tailcat and Go) landed first. If it did, the `tunnel` CI job and `scripts/build-tailcat.sh` are already gone. If not, keep both: the standalone Mac runner links that archive.

### 1 · Landing checks and CI first

Make these edits in the same commit as step 2, so no job is left pointing at a deleted path.

| Where | Delete | Edit |
| --- | --- | --- |
| `.github/workflows/ci.yml` | Jobs `swift` (bundle, 383 s) and `swift-tests` (631 s) | Drop the `apple` output of `changes`. Rename the `tunnel` job's "cgo, which is what the apps link" step, if it still exists. |
| `.github/workflows/canary.yml` | Jobs `macos` (signed image, 1,407 s) and `quiet` (it only gates `macos`) | `mac-runner` drops `macos` from `needs:`. Its `if:` already ignores the result. |
| `scripts/canary-shipped.py` | The `"macOS (signed disk image)"` entry | Add the Linux publish step next to `"Standalone Mac runner"`. Prove the self-test fails when the step name drifts. Otherwise the wire baseline stops recording when the Mac job goes. |
| `.github/workflows/release.yml` | Job `macos`, and `publish`'s disk image and appcast steps | `publish` needs `[linux]` only. Check `promote.yml` against the smaller release. |
| `.github/workflows/nightly.yml` | Jobs `mac-perf` and `yield-perf` | `report` drops them from `needs:`. |
| `scripts/ci-changes.py` | The `apple` family and its `apps/` patterns | `crates/cli/` maps to `rust` only. Fix the self-test cases. |
| `scripts/lane-gate.py` | `"apple": {"swift", "swift-tests"}` in `FAMILY_JOBS` | Remove the call to `wait-for-unlock`. |
| `scripts/landing_policy.py` | `SCRIPT_USERS` rows for the deleted scripts, the `swift-tests` and `swift` script sets, and the Swift bundle substitution | Its tests: `landing-gate-test.py`, `landing-policy-test.py`. |
| `scripts/landing-gate`, `gate_evidence.py`, `fold-baselines.py`, `coding_verbs.rs` `SWIFT_FLOORS` | The Apple family, Swift test floors and unlock wait | Break each rewritten check once and watch its test fail. |
| `scripts/ci-macos-capacity.py` | — | Recount the macOS reservation without the Swift jobs. |

### 2 · Directories

| Path | Files | Lines |
| --- | ---: | ---: |
| `apps/macos` | 691 | 136,414 |
| `apps/shared` (AgentKit and the asset catalog) | 459 | 92,228 |
| `test/fixtures/` files whose only reader is under `apps/` | — | about 22,800 |

Counted with `git ls-files` at `757f59d78`. Before each fixture goes, check it has no other reader ([ov-1489's list](../ov-1489/README.md#directories-and-files)).

### 3 · Scripts

Delete the ones in [ov-1489's stage 2 list](../ov-1489/README.md#scripts-54-files-9705-lines): release, captures, Mac and Swift tests, and app source lints. Trim the shared lints (`copy-lint.py`, `shared-core-lint.py`, `swallow-lint.py`, `file-size-budget.py`, `test-leak-check.py`) to drop their `apps/` roots.

**These stay, because the standalone Mac runner uses them:** `build-mac-runner.sh`, `package-mac-runner.sh`, `install-mac-runner.sh`, `sign-mac-runner-manifest.swift`, `mac-runner-public-keys.txt`, `mac-runner-package-test.py`, `notarytool-retry.sh` and `version.sh`. `sign-mac-runner-manifest.swift` is the one Swift file that stays.

### 4 · Rust and the CLI

- Delete `farcooler app version` and `app update` (`crates/cli/src/app_update.rs`). The orchestrator's skill uses `runner update` (ov-1571). The CLI keeps that update command (D5, ov-1547 line 2).
- Change the Rust tests that read files under `apps/`: `crates/client/src/work_view/tests.rs` (`Composer.swift`) and `crates/daemon/src/review_agent.rs` (AgentKit paths in a fixture). Comments that name Swift files can stay or be reworded. Run `git grep -n 'apps/(macos|shared)'` outside `reports/` and `docs/superpowers/`, and explain every hit left.
- Rewrite the product text that says "from the app" ([ov-1489's table](../ov-1489/README.md#product-text-that-sends-people-to-an-app)).

### 5 · Docs, then the site

Rewrite `README.md`, `CONTRIBUTING.md`, `docs/releasing.md`, `docs/runners.md` and `docs/workspaces.md` around the web app and the runners. The site's Mac download pages and appcast route ship only when the owner says so. Until then the live button keeps serving the last disk image.

### What stays, for the shared core and transport

| Kept | Why |
| --- | --- |
| `crates/core`, `daemon`, `store`, `tmux`, `workflow`, `protocol`, `daemon-contracts`, `agent-core`, `agent-hooks`, `fence`, `review`, `ceremony`, `transport` | The runner. |
| `crates/cli` without `app_update.rs` | Setup, join, admin (D3) and updates. |
| `crates/web`, `services/web` | The web client. |
| `crates/rtc`, and `crates/tailcat` until ov-1538 | The browser's path to a runner. Tailcat goes only after ov-1602 proves WebRTC on the real runner. |
| `crates/client` | The web client's view models (`work_view`, `web_board`, `web_review`, `workspace_layout`, Plan, Engine, Needs You). Its `ffi*` modules and `staticlib` output only serve the Mac and go in a later ticket. Until then the tests that use them stay ([ov-1489 Kept](../ov-1489/README.md#kept-and-follow-ups)). |
| `crates/vt`, `crates/ffi-guard` | Daemon tests use `farcooler-vt`, and `crates/core` uses `ffi-guard`. Shrink them later. |
| `services/relay` | Sign-in, device ceremony, Web Push and WebRTC signaling. Old app installs keep using it until they're revoked (ov-1573). |
| CI `wire` (TypeScript generation and the protocol lint), `rust`, `rust-build`, `rust-tests`, `rust-macos-build`, `rust-macos-tests`, `tunnel` and `tunnel-helper` until ov-1538, `relay`, `site`, `web-tests`, `web-bundles`, `web` | The core, the transport and the web. Rust on macOS stays because the standalone Mac runner is a supported host. |
| Canary `plan`, `wire`, `linux`, `mac-runner`; Release `linux` and its publish; `linux-binaries.yml`, `canary-baseline.yml` (repointed in step 1), `tunnel-e2e.yml` until ov-1538 replaces it, `web.yml`, `relay.yml`, `site.yml`, `macos-rust-soak*.yml` | The runners and hosted services keep shipping. |
| Nightly `rust-macos`, `yield-rust`, `daemon-production-timing`, `claude-rewake`, `report` | Core coverage. |
| Secrets `CANARY_SPARKLE_KEY` and every `MACOS_*` and `APPLE_*` signing value | They sign and notarize the standalone Mac runner. |

### How the deletion is checked

ov-1489's [six checks](../ov-1489/README.md#how-the-deletion-will-be-checked) still apply, adjusted for one stage. After the deletion is on main, the last two prove it end to end: a green CI, and a green Canary that publishes the Mac runner and the Linux archives and records the wire baseline. Then `farcooler runner update` runs on this Mac.

## For the owner

Five Mac features have no web or CLI replacement, and your Nov 29 answers don't cover them. I suggest dropping all five, since none has come up since you moved to the web on Nov 27:

1. The one-tree outline and the jump bar that searches everything (row 3). The palette and sidebar replace most of it.
2. Hovering a ticket key in terminal output to jump to the ticket (row 8).
3. Board filters, and the History page for long Done lists (row 19).
4. Stepping through a review one commit at a time (row 22). The web reviews the whole branch or the uncommitted changes.
5. Go to Line in a file (row 23).

Say which of these you want kept, and each one gets a ticket. Until you answer, acceptance line 1 is met for every row except these five sub-items.

## How this was made

I read the inventory, the ov-1489, ov-1497, ov-1470, ov-1490, ov-1545 and ov-1572 reports, and every board ticket they name. I checked what the web app can do from the browser's Rust API (`crates/web/src/js.rs`), the web intents in `crates/client` (`work_view.rs`, `web_board.rs`, `web_review.rs`, `workspace_layout.rs`), and the job lists in the workflows. I didn't walk the deployed web app or run a native build. This ticket changes no code, so no test can be affected. Node won't run in this lane (`Bad CPU type`), so I couldn't list canary's relay secrets, and ov-1607 starts by checking them.
