# ov-1918: polish audit of Glacier, ranked

**33 issues.** Of those, 4 are ov-1909's or ov-1910's and are marked; none duplicate ov-1908. The rest group into
**10 proposed tickets**, each about one review. Ranked by how often the owner would hit it, the worst are:

- Inputs that zoom on the iPhone (ov-1909).
- An accent ring drawn around the whole page after a G-key jump or opening a terminal.
- A misaligned sidebar rail from 768 to 1099 px (ov-1909).
- Needs you counting 3 while the Board's Needs you group says 2.
- A running agent missing from the Agents list. Its terminal is the old two-header layout ov-1751 removed.
- On a phone, Plan, Settings, Agents and terminals can only be reached through Search.

Audit only: no product code changed. Screenshots are in `shots/`, and the walk that took them is in `src/`.

## How it was walked

- **The build and the runner.** The built canary client (`dist/` with the real wasm) under production's CSP, through
  `app-host.mjs`, in front of a real `sshd`. Behind that, the disposable workday runner (`web_workday_runner`,
  a real `farcoolerd` with tmux). Its board was filled through the real `farcooler` CLI with 15 tickets in every
  status, including a question and a long unbroken title. A landing was opened at the runner, and a Codex terminal was
  started from New Terminal.
- **Sign-in.** A new browser made its passkey, was approved from the runner CLI, compared its code and connected.
- **Sizes and input.** 37 states, by mouse, at 390, 768, 1024 and 1280 px in light and dark. The collapsed pane was
  taken only at 1024 and 1280, where it exists. 26 of the states were also taken by touch, in light only, at 390 and
  768: Chrome's touch emulation, a coarse pointer and mobile metrics. Seven screens were walked by keyboard (Tab ×8 to
  18 from the top) at 1280. Two moments too brief to resize, connecting and reconnecting, were taken at 1280 and 390.
  That made 365 screenshots.
- **Measured on every screenshot** (`src/probes.mjs`, results in `probes.jsonl.gz`):
  - sideways scroll, and text clipped with no ellipsis;
  - targets under 44 px by touch and under 24 px by mouse, and inputs under 16 px by touch;
  - filled buttons;
  - every type size, weight, radius, spacing, icon size, motion value and button height that isn't one of ov-1741's
    tokens.
- Each shot in `shots/` is scaled to at most 720 px and cut to 128 colours, as ov-1741's were. The `crop-*` images are
  enlarged parts of one.
- To rerun it, build as CI's `web-workday` job does, then run from `services/web`:
  `node ../../reports/ov-1918/src/audit-part.mjs --shots OUT --workday-runner … --workday-cli …`. Under an agent
  session, unset `FARCOOLER_*` first. Then run `python3 -I src/pick-shots.py OUT`.

**Not reached, and why:**
- **A ticket's Changes and Files tabs.** The ticket page has no such tabs: see P14.
- **The orchestrator's thread with real messages,** and so ov-1909's huge text. The fixture runner has no orchestrator,
  so every pane shot is the no-orchestrator state (P5).
- **The lost terminal's view.** Its sidebar line vanished in the tmux outage (P11).
- **Offline inside a session.** Going offline after a reload left the page on "Checking your account…" (P25).

What held up: nothing scrolls sideways at any size, even with a long title that has no spaces, and no off-token
motion values are in use.

## Punch list

**When the owner hits it.** A: every session, on every screen. B: every day, on a screen they use daily. C: now and
then. Within a tier, phone first, because that is where the owner reported from today. **Size.** S is under half a
day. M is one review's worth. **Dup** marks an issue an open ticket already covers: fix it there, not again.

### A: every session

| # | Screen · size | What's wrong | What good looks like (ov-1751 / ov-1741) | Size | Dup | Shot |
|---|---|---|---|---|---|---|
| P1 | Search, ticket note, terminal message, New Terminal · 390, 768 touch | Inputs are under 16 px, so iOS zooms on focus: the palette at 15 px, the note composer and terminal box at 13 px, New Terminal's selects at 13 px | Every input 16 px or more on a coarse pointer, with pinch zoom left on | S | **ov-1909** (acc. 1) | [search](shots/search-empty-touch-light-390.png), [note](shots/ticket-activity-touch-light-390.png) |
| P2 | Board, a terminal · all sizes | A 2 px accent ring is drawn around the whole page after a G-key jump (G then B) or opening a terminal. | Focus lands on the list's current row, and the ring is on that row. A region gets no ring of its own when focus is moved there by script | S | | [390 dark](shots/board-mouse-dark-390.png), [terminal](shots/terminal-agent-mouse-light-1280.png) |
| P3 | Sidebar rail · 768, 1024 | Search, the lost-terminals line, the runner and Settings sit about 14 px left of the nav icons. The Needs you count spills out of its item to the right. "Agents" is clipped to nothing, so the agents under it have no head | One column of centred 16 px icons in the 72 px rail. The count is a badge on the icon, and Agents is a divider in the rail (ov-1751 §4) | M | **ov-1909** (acc. 4) | [crop](shots/crop-rail-768.png), [foot](shots/crop-rail-foot-768.png), [1024](shots/needs-mouse-light-1024.png) |
| P4 | Tab bar · 390 | The Needs you count is a bare "3" touching its icon. Plan, Settings, the runner, Agents and terminals have no touch path except Search | The count as a badge, as in the sidebar. A fifth "More" item, or the workspace name opening a sheet, holding Plan, Agents, the runner and Settings | M | | [tab bar](shots/crop-tabbar-390.png), [plan](shots/plan-touch-light-390.png) |
| P5 | Orchestrator pane · 1280; Home on a phone | With no orchestrator, "This workspace has no orchestrator." is a boxed line between the questions and the composer, with a native select for the agent. The composer stays live, with nothing to send to | ov-1751's first-run state: say what the orchestrator does, offer three asks and Start, and let the pane take the panel. Hide the composer until there is an orchestrator | M | | [seat](shots/crop-pane-seat-1280.png), [board](shots/board-mouse-light-1280.png) |

### B: every day

| # | Screen · size | What's wrong | What good looks like | Size | Dup | Shot |
|---|---|---|---|---|---|---|
| P6 | Needs you vs Board · all | Needs you counts 3 (in the sidebar and tab bar), and the Board's Needs you group says 2. The ticket ready for review (wo-4) is on Needs you but sits under In progress on the Board | One number in both places: a ticket waiting for review sits in the Board's Needs you group (ov-1751 Board: "Needs you group at the top") | S | | [needs](shots/needs-open-item-mouse-light-1280.png), [board](shots/board-mouse-light-1280.png) |
| P7 | Needs you, open item · all | The open item says its question twice: in the row ("Run the deployment checks?") and again as the body | The row keeps the question. The open body is the faint context line and the answers (ov-1751 Needs you) | S | | [390](shots/needs-open-item-touch-light-390.png) |
| P8 | Sidebar Agents · 1280 | With a Codex terminal running (started from New Terminal), Agents is empty and nothing there is lit. The only way back to that terminal is the address | The agent as a row under Agents with its status glyph, lit while its terminal is open (ov-1751 §4, revised). The cause wasn't traced: check whether an agent terminal with no ticket is filtered out | M | | [terminal](shots/terminal-agent-mouse-light-1280.png) |
| P9 | A terminal · all | The old Terminals layout: two header bars ("Codex Running" with Rename and Close Terminal, then "Codex" with a Chat / Raw Terminal pill), a "Writer" strip, and a 760 px composer of its own style. On a phone, Home is lit in the tab bar | ov-1751's ticket head: crumb, Stop, ⋯ (Rename, Close terminal), and Activity / Terminal tabs. On a phone, the tab you came from stays lit | M | | [1280](shots/terminal-agent-mouse-light-1280.png), [390](shots/terminal-agent-touch-light-390.png) |
| P10 | Reconnecting · all | A large amber banner pushes the page down about 130 px at 390. It says "The terminal comes back as you left it" while the Board is open | A quiet spinner in the header or sidebar foot, and a banner only once reconnecting has failed | S | **ov-1909** (acc. 3) | [390](shots/reconnecting-mouse-light-390.png), [1280](shots/reconnecting-mouse-light-1280.png) |
| P11 | Runner degraded (tmux unreadable) · all | Nothing on screen says so: no toast and no mark on the runner. The "1 lost terminals" line just disappears. Only the runner sheet's hidden health line changes | ov-1751 §5: "Lost health raises a toast that carries the fix". Also a warning glyph on the runner at the sidebar foot | M | | [degraded](shots/error-runner-degraded-mouse-light-1280.png) |
| P12 | Ticket Activity · all | Rows show stored words ("moved from backlog to in_progress"). A progress note gets the green done check. Rows mix two formats ("Created · you: …" on one line, a note's words over "Note · progress · you") | Status names as the Board says them ("In progress"). A note's own glyph, not the done check. One row form: the line, then faint "who · kind" | S | | [crop](shots/crop-activity-rows-1280.png) |
| P13 | Board, Plan, ticket head · all | In progress and Up next use the same empty circle. Only the group head tells them apart | ov-1751: the glyph's fill is the progress, so In progress is partly filled | S | | [board](shots/board-mouse-light-1280.png) |
| P14 | Ticket tabs · all | There is no Changes tab: ov-1751 has four, and the page has three. With no agent, the Terminal tab is a bold dead end ("No agent is working on this ticket, so it has no terminal.") with no action | Activity, Terminal, Brief, Changes. Terminal with no agent offers Start agent, or is left out | M | | [terminal tab](shots/ticket-terminal-mouse-dark-1280.png) |
| P15 | Collapsed pane rail · 768–1280 | Two questions wait, and the rail shows only its plain chat icon | ov-1751 critique #8: a 14 px question glyph under the icon, with the question as its tooltip | S | | [rail](shots/crop-pane-rail-1280.png) |
| P16 | Touch tabs (Board, ticket) · 390, 768 touch | The selected tab's fill grows to the full 44 px hit area, a tall grey block touching the header | The 28 px pill as by mouse, inside an invisible 44 px hit area | S | | [crop](shots/crop-touch-tabs-390.png), [ticket](shots/ticket-activity-touch-light-390.png) |
| P17 | Page head · 390 | "Board", "Plan" and "Landings" start at x = 16, and the list under them starts at x = 24 | One left edge for the head and the list, as at 1280 (both at 256) | S | | [crop](shots/crop-phone-head-390.png) |
| P18 | Board · 768–1280 | The keyboard cursor's row fill (J / K) stays on the first row after mouse use and with focus elsewhere, so it reads as a selection | The fill only while the list has keyboard focus, as for a hovered row | S | | [collapsed](shots/pane-collapsed-mouse-light-1280.png) |
| P19 | Pane questions · all | "wo-1's agent asks" when no agent was ever on wo-1 (the question came from the CLI) | "wo-1 asks", or name who asked: you, the manager or an agent | S | | [board](shots/board-mouse-light-1280.png) |
| P20 | Loading on every reload · all | The whole app gives way to a bare "Checking your account…" heading, then comes back | The frame (sidebar, head, tab bar) with skeleton rows (`Skeleton` exists in `ui/`), and the words only after about 2 s | M | | [loading](shots/loading-boot-mouse-light-1280.png) |
| P21 | Empty states · all | Three looks: bold text in a grey card (Landings, the Terminal tab), a plain muted line (Plan's "Nothing is running."), and centred muted text (the chat's "No messages yet") | One `EmptyState`: muted text, not bold, with at most one action | S | | [landings](shots/landings-empty-touch-light-390.png), [plan](shots/plan-mouse-light-1280.png) |

### C: now and then

| # | Screen · size | What's wrong | What good looks like | Size | Dup | Shot |
|---|---|---|---|---|---|---|
| P22 | Landings · all | The gate row has a blank id column and the title "Landing", with no ticket. Its steps are 8 px dots, and only two are shown (ov-1751 draws five). Opening the row adds nothing | ov-1751 Landings: the gate card names the ticket, shows the steps as 16 px glyphs with the current one marked, and opens to its commits and Open changes | M | | [row](shots/crop-landing-row-1280.png), [dark](shots/landings-gate-mouse-dark-1280.png) |
| P23 | Settings · all | The old sheet: a 20 px heading, a text Close, and Account, Saved Copies and Sign Out as three equal buttons. Sign Out has the same weight as the rest. Tab leaves the dialog for the page | A `ui` Dialog (15 px title, × close, focus kept inside), with sections as rows and Sign Out last and set apart | M | | [1280](shots/settings-mouse-light-1280.png), [390 dark](shots/settings-mouse-dark-390.png) |
| P24 | Keyboard map (?) · 1280 | A read-only map has three ways to close it: ×, Cancel and Done | × only, or Done only | S | | [map](shots/help-keys-mouse-light-1280.png) |
| P25 | Runner sheet · 390 touch | A centred card in mid-screen. Add Runner and Devices are bare words. Two status lines ("Connected directly", "Runner healthy") say one thing | A bottom sheet on a phone. Actions as rows, and one health line | S | | [390](shots/runner-sheet-touch-light-390.png) |
| P26 | Search palette · 390 touch | Shows key hints (G I, G B) to a touch user. Lists Engine, which ov-1751 §5 splits up and removes as a place. Go to items have icons, and Workspace items don't. Two heads read "Workspaces" and "Workspace" | No key hints on a coarse pointer, icons on every row or none, and the Engine gone (ov-1751 §5) | S | | [390](shots/search-empty-touch-light-390.png) |
| P27 | New Terminal · all | The old dialog: Review Changes sits in the title row beside Done, the selects are native, and the buttons are Title Case. Opened from a ticket, it doesn't preselect that ticket's worktree | A `ui` Dialog with Cancel and Start. Review Changes goes to the ticket's Changes tab, and the ticket's worktree is preselected | M | | [dialog](shots/new-terminal-dialog-mouse-dark-1280.png) |
| P28 | Sign-in, connect and status screens · all | No brand mark. The content sits in the top third. A lone "Settings" link in the bottom-right corner. At 1280 the body wraps, leaving "runner." alone on its last line | The app icon above the heading, the block centred on the page, Settings in the block's foot, and a body measure of about 60 characters | S | | [dark 1280](shots/signin-make-passkey-mouse-dark-1280.png), [390](shots/signin-make-passkey-mouse-light-390.png) |
| P29 | Add a Runner · 1280 | Step 2's command box is a blank grey bar beside a disabled Copy Command, with no word that it's being made. The divider runs 228 px past the text column. The page is left-aligned, and the other status screens are centred | "Making the command…" in the box. Rules as wide as the text, and one alignment for every status screen | S | | [1280](shots/signin-add-runner-mouse-light-1280.png) |
| P30 | Offline at start · all | With the browser offline, it says "Checking your account… 37 s so far … Your connection may be slow" | "You're offline. Far Cooler will connect when you're back," and a retry on the `online` event | S | | [390](shots/offline-later-mouse-light-390.png) |
| P31 | Runner status words · connect, Add a Runner | The same runner is "Answering" (green) on Connect, "Online now" on Add a Runner, and "Connected directly" in the sheet | One word for "the runner is reachable", in the sheet's style | S | | [connect](shots/connect-ask-mouse-dark-390.png), [add](shots/signin-add-runner-mouse-light-1280.png) |
| P32 | Huge text in the pane | Not reproduced: the fixture runner has no orchestrator, so the pane drew no thread | — | — | **ov-1909** (acc. 2) | — |
| P33 | Rotating, tablet widths · 768 ↔ 1024 ↔ 1280 | Crossing 1100 px, as an iPad does when it rotates, folds the sidebar to its rail and the pane to its rail in the same step, so every column moves at once. This is the "layout jumping on rotate" | — | — | **ov-1910** | [768](shots/board-mouse-light-768.png) |

No issue here is ov-1908's: the pane had no orchestrator to send to.

## Proposed tickets

Each is about one review. They are listed in the order to file them. Each fixes its punch-list items, and says how to
show it.

1. **Glacier: the phone's tab bar reaches every place** (P4, P17, P16). The count is a badge. A fifth item, or
   the workspace head, opens a sheet with Plan, Agents, the runner and Settings. The head and list share a left edge,
   and the selected touch tab keeps the 28 px pill. *Acceptance:* every screen ov-1751 lists is reachable by touch at
   390 without Search. Screenshots at 390 by touch, light and dark. A walk part (ov-1890) taps to Plan and Settings.
2. **Glacier: focus rings on rows, not regions** (P2, P18). *Acceptance:* after G then B, opening a terminal, or
   clicking a row, no ring wraps a whole region. The ring is on the current row only while the list has keyboard focus,
   and the cursor fill only then too. `frame-part` holds both at 390 and 1280.
3. **Glacier: one Needs-you count, and one question at a time** (P6, P7, P19). *Acceptance:* the sidebar, tab bar
   and Board group agree on a runner with a review-ready ticket. The open item says its question once. The asker is
   named rightly. Tested in `glacier-needs.test.ts`, with screenshots.
4. **Glacier: running agents in the sidebar, and the terminal in ov-1751's ticket head** (P8, P9). *Acceptance:* an
   agent started from New Terminal appears under Agents with its glyph and is lit while open. Its page has one head
   (crumb, Stop, ⋯) and Activity / Terminal tabs, with no Writer strip. On a phone, the tab you came from stays lit. The
   workday walk checks the row.
5. **Glacier: runner trouble said once, quietly** (P11, P30, P31; with ov-1909's spinner, P10). *Acceptance:* a
   degraded runner raises one toast with its fix and marks the runner at the sidebar foot. Offline at start says so and
   retries on `online`. One word for "reachable" on every screen. The reconnect walk checks the toast.
6. **Glacier: the pane with no orchestrator is ov-1751's first run** (P5, P15). *Acceptance:* no orchestrator shows
   what it does, three asks and Start, with the pane taking the panel and no composer. The collapsed rail shows a
   question glyph while one waits. `pane-part` has screenshots of both.
7. **Glacier: the ticket page's tabs and Activity rows** (P12, P13, P14, P21). *Acceptance:* the tabs are Activity,
   Terminal, Brief and Changes. Terminal with no agent offers Start agent. Activity uses the Board's status words and
   one row form. The In progress glyph is partly filled. One `EmptyState` look across Landings, Plan, the Terminal tab
   and the chat. `ticket-glacier` part.
8. **Glacier: Landings' gate row names its ticket and steps** (P22). *Acceptance:* the gate row shows the key and
   title, five 16 px step glyphs with the current one marked, and opens to its commits. `landings` part with screenshots.
9. **Glacier: Settings, the runner sheet, the key map and New Terminal on `ui` Dialog** (P23, P24, P25, P27).
   *Acceptance:* each uses `ui` Dialog (15 px title, × close, focus kept inside) and is a bottom sheet at 390. Sign Out
   is set apart. The key map has one close. New Terminal preselects the ticket's worktree. `shell-part` checks the Tab
   order inside each.
10. **Glacier: the start, sign-in and loading screens** (P20, P28, P29). *Acceptance:* a reload draws the frame with
    skeleton rows rather than a bare heading. The status screens carry the app icon, are centred, keep Settings in their
    foot and have a 60-character measure. Add a Runner says its command is being made. Screenshots at 390 and 1280, light
    and dark.

P1, P3 and P10 go to **ov-1909**. P33 goes to **ov-1910**, and P32 stays with ov-1909 until it can be reproduced with an
orchestrator. P3's rail at 768 to 1099 is also ov-1910's question of tablet widths. Fix it in ov-1909 now, since the
owner sees it on every screen.

## Inconsistencies with ov-1741's tokens and components

Measured by `src/probes.mjs` over every screenshot, and read off the shots. Counts are elements, summed over every
state in light.

**Type**
- **Weight 700 is in use, and the tokens have only 400 and 600.** That is 203 elements on 29 states: every page title
  (`.g-head h1` sets no weight, so it takes the browser's bold), the pane's "Orchestrator", and `strong` in the old
  screens. Set `--w-strong` on `.g-head h1`, on the pane head and on `strong`.
- **Heading sizes split by era.** Status screens and the old dialogs (Settings, Runner) use 20 px (`--fs-xl`). Glacier's
  page titles, the key map and New Terminal use 15 px (`--fs-lg`). ov-1751 puts every page head at 15 px.
- **Bare `monospace`.** The enrolment screen's `code` (`farcooler enroll-browser`, `#offer-account`) is the browser's
  `monospace`, not `--font-mono`.

**Spacing**
- Off the 4 px scale: the composers' textarea padding (6.6 px, all states), the pane rail's 10 px and 6 px, and the old
  screens' paragraph margins at 13 px (the browser's 1em, never reset). Also the compare code's 11 px padding and the
  Landings gate steps' 112 px inset.

**Icons**
- The Landings step dots are 8 × 8. Every other icon is `--icon` (16) or `--icon-lg` (18).
- The sidebar's "show" and the pane's "fold" are the same panel glyph, mirrored, at opposite corners.

**Buttons**
- **Heights:** 28 px (`ui` Button), 30 and 36 px (the old `.primary` and `.quiet` on status screens and dialogs),
  32 px (send and attach), and 40 and 44 px by touch.
- **Radii:** 6 (`--r-md`, the standard), 8 (the key map's Cancel and Done), 999 (the Chat / Raw Terminal pill) and 50%
  (the old chat's attach and send).
- **Three looks for a secondary action:** grey filled (`ui` Button), outlined accent (`.prominent`, "Enter a Code") and
  bare text (`.quiet`, Add Runner and Devices).

**Components**
- **Two dialog systems:** `ui` Dialog (the key map) and the old `<dialog class="sheet">` (Settings, Runner, New
  Terminal).
- **Two switchers:** `ui` Tabs, and the Chat / Raw Terminal pill.
- **Three empty-state looks** (P21).
- **Two composers:** the pane's `.g-composer`, and the old `.chat-input`, which is centred, 760 px wide and accent
  edged.

**Wording**
- **Title Case in the old screens:** Make Passkey, Add a Runner, Not Set Up in This Browser, Approve This Browser From
  Another Device, Start Orchestrator, Close Terminal, Raw Terminal, Saved Copies, Sign Out, Review Changes, New
  Worktree, Start Terminal, Your Runners.
- **Sentence case in Glacier:** Needs you, Run checks, Fold the orchestrator, Reply…. ov-1751 writes sentence case.
- **Other wording:** "1 lost terminals". "Answering", "Online now" and "Connected directly" for one state. "Writer" as
  a label. "Workspaces" and "Workspace" as adjacent palette heads.

**Motion:** no off-token durations were found. Every transition and animation in use is a `--dur-*`.

## Files

- `shots/`: the 42 screenshots and 10 crops the list cites.
- `probes.jsonl.gz`: every capture's measurements, one JSON line each.
- `states.json`: the states walked.
- `src/audit-part.mjs`: the walk. `src/probes.mjs`: the in-page measurements. `src/pick-shots.py`: the selection and
  compression.
