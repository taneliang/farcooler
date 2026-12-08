# The key screens and the orchestrator, in Glacier · ov-1751

The owner picked Glacier on Dec 8 and asked for the layout of the app and the orchestrator: "Not every page, just the key ones." ov-1746's v2 drew one screen, the Board with the orchestrator beside it. This report settles where things live on each key screen and how the orchestrator sits beside each one. ov-1742 (the shell) and ov-1743 (the pane) can then copy these layouts rather than invent their own.

Open **[index.html](index.html)** in a browser. Every page has a Light / Dark switch. Each screen is drawn at 1280 × 800 and at phone width (390 px). The pages are static and self-contained: system fonts, inline icons, no fetches. `python3 -I src/build.py` rebuilds them offline from `src/`. It reads ov-1746's tokens, components and icons straight from `../ov-1740/src/`, so the two reports can't drift apart. It also adds three things of its own: `layouts.css`, three icons, and the tokens listed in §6.

| File | What it is |
|---|---|
| [index.html](index.html) | The screens, and the shell at 1280 |
| [needs.html](needs.html) · [board.html](board.html) · [ticket.html](ticket.html) · [plan.html](plan.html) · [landings.html](landings.html) | One key screen each, with its spec (what it's for, where the eye lands, what's left off, the orchestrator beside it, what changes from today's client) |
| [orchestrator.html](orchestrator.html) | The pane in five states (talking, an agent working, a question, a landing, first run), taking over at first run, and the phone home screen |
| [window.html](window.html) | Widths from 1100 to 1600 px, the pane collapsed and overlaid, a ticket opened beside the orchestrator, and keyboard focus |
| `src/` | `build.py`, `markup.py` (the windows), `specs.py` (the words on each page and in §3 below), `content.py` (the board), `layouts.css`, `icons-extra.svg` |

Adding `?frame=N` to any page URL shows only its Nth window at 1 : 1. Adding `&measure` as well prints the left edges used in §7.

## 1 · Which screens, and why these

A screen is **key** if one of ov-1740's five happy paths runs through it, or if an owner opens it every day. The test was the web client as it is today: what it shows, and where those paths actually go.

| Screen | Why it is key |
|---|---|
| **Needs you** | "Answer a question" is the reason the app exists. Six places in today's client show Needs You items. Needs you is the one place that lists them all. |
| **Board** | The workspace's state at a glance, and the way into every ticket. ov-1746 sized the pane against it. |
| **A ticket open** | Where you follow one agent. Today that takes four screens: the board's ticket page, the detail sheet, the Terminals page's chat, and its raw terminal. One page replaces them. |
| **Plan** | Order and waiting: what runs next and why. Today Plan also carries landings, needs, agents and a pipeline. Those move out, so Plan has to be redrawn around what stays. |
| **Landings** | "See a landing" is a happy path, but today there is no landings page. Landings are spread across the Plan, its pipeline and the Engine. |
| **The orchestrator pane** | Sits beside all of the above. It is where questions, agent starts and landings arrive. |

**Not drawn, and why.** None of these is on a happy path, and each one keeps today's layout inside the new shell (through the token mapping, as ov-1746's plan says):

- Changes and review. It becomes the ticket's Changes tab and keeps today's two columns.
- Workflow runs. They move to the ticket's ⋯ menu and to the palette.
- Settings, Account, Devices, Saved copies. These are dialogs.
- Sign-in, enrolment and Add runner. You see them once.
- The Engine and Terminals views. They go away (§5).

## 2 · The shell, on every screen

- **Columns at 1280:** sidebar 232 | page 584 | pane 456. These are ov-1746's widths. The page gets every pixel above 1280. The pane never grows, so its thread stays at about 62 characters.
- **Sidebar:** the workspace switcher, then Search, Needs you (with its count), Board, Plan and Landings. Then **Agents**: the orchestrator, every agent with its status glyph, and any plain shells. The runner and Settings sit at the foot. The Agents list is today's terminal list, restyled, so the Terminals view is no longer needed.
- **One primary in the window.** The accent goes to the thing in focus. That is the page's open item if the page has one (Needs you), and otherwise the pane's newest question. A question that the page has open shrinks to one line in the thread, so it isn't drawn twice.
- **The pane's four modes:** docked (default from 1100 px), collapsed to a 48 px rail, overlaid as a sheet, and taking over the panel (first run, phone). §3 says which mode each screen uses, and window.html draws them all.

## 3 · The screens

Generated from `src/specs.py`, the same words as on each page.

<!-- screens:start -->

### Needs you · [needs.html](needs.html)

**For:** Answering what blocks the agents, oldest first, one after another, without opening anything.

**The eye lands on:** The open item's recommended answer: the window's one accent fill, inside the page's one filled card.

**Left off:**
- The kind as an eyebrow on every card (“ASKS TO RUN”, “DECISION”). Rows say it in their own words (“Asks to run npm …”, “Ready for review: …”); the open item names its kind once, in faint text.
- The “where” line (workspace · key · title): the row's id says it, and the open item's faint line gives the title.
- A Details button on every card: Enter opens the ticket, and the open item's faint line links to it.
- The runner's name on each item while there is only one runner. Items that belong to the runner, not a ticket (Claude sign-in), group under Runner.
- A border and a frame around every card. Only the open item is filled.

**The orchestrator:** **Shown.** A question also sits in the thread where it was asked. While the page has it open, the thread's copy shrinks to one line (“… · Open on Needs you”), so the window has one card and one primary. Answering in either place clears both.

**From today's client:**
- **Moves:** cards become 36 px rows with one open at a time (J / K move it, 1–9 answer it, R replies). “Yours”, “Everyone else” and “On other runners” stay as group heads, shown only when the list splits.
- **Merges in:** the Engine's “Drafts waiting for approval” (they need you, so they belong here, with Approve as the primary); the detail sheet's “Waiting on you” row (now the ticket's own question, drawn inline in its Activity).
- **Goes:** the Plan's Needs You section and its two counts (“N need you”, “N tickets need you”), which quoted an item to the orchestrator instead of answering it; the footer's count button. The count stays on the sidebar item and in the tab title.

**Phone:** The same list; rows grow to 48 px and drop the id, and the open item's buttons are 40 px.

### Board · [board.html](board.html)

**For:** Scanning the state of every ticket at a glance, and opening one.

**The eye lands on:** The Needs you group at the top, by its amber glyphs. Nothing on the page is filled, so the window's accent stays on the pane's question.

**Left off:**
- Seven fixed lanes. Five of them usually say “No tickets”. Four groups in the order you act on them: Needs you, In progress, Up next, Landed today. Backlog and Done (with Canceled) are tabs.
- The Unread tag and Mark Board Read. What changed while you were away is in the thread and the Needs you group; if the owner misses it, a semibold title brings it back without a token.
- Refresh. The board updates by itself (today it polls every 5 s; keep that, just don't show it).
- Agent names on rows. The glyph's fill is the agent's progress; its name is in the tooltip and in the sidebar.

**The orchestrator:** **Shown.** The Board is the screen the pane was sized against: the list takes the width, the pane keeps its measure.

**From today's client:**
- **Moves:** lanes become groups in one list; cards become rows with a glyph, id, title and age. “New Terminal” leaves the page head (palette, and Start work on a ticket); “New ticket” is a ghost button.
- **Merges in:** the Plan's four-stage pipeline (Needs You, Building, Reviewing, Landing). It said the same states again; the Board's groups say them once.
- **Goes:** the empty-lane cards, the 32 px title, the crumb (runner · repository: the sidebar says both).

**Phone:** One list; rows are 48 px without the id. Backlog and Done stay as tabs at the top.

### A ticket open · [ticket.html](ticket.html)

**For:** Following one ticket's agent closely: reading what it did, answering it, typing into its terminal, reviewing its changes.

**The eye lands on:** The state line under the title (the glyph and “Building · step 3 of 8”), then the newest line of activity at the bottom, which is where the conversation is anchored.

**Left off:**
- Two header bars and the agent's name three times. One head: the crumb (Board / ov-1743), Stop, and a ⋯ menu (Open worktree, Browse files, Workflow runs, Rename, Close terminal, Copy link).
- The status pill. The glyph and one sentence say it.
- Five buttons along the top (Activity and Notes, Open Agent, Open Worktree, Files, Changes). They become four tabs: Activity, Terminal, Brief, Changes; the rest go in ⋯.
- Tool calls in full, and “Thought for N s” rows. Each tool call is one line (Read, Edited, Ran) with its output only when it failed or you open it; the terminal has the rest.
- Labels. They are in the Brief beside the intent, not in the head.

**The orchestrator:** **Shown** on Activity, Brief and Changes. **Collapsed** to its rail on the Terminal tab, because a terminal wants 110 columns and your typing is going to the agent, not the orchestrator; ⌘J opens it over the terminal and leaving the tab docks it again. Above 1440 px the Brief sits beside the Activity (window page).

**From today's client:**
- **Merges:** the board's ticket page and the detail sheet (two layouts with different names for the same sections: “Acceptance criteria” and “Done When”) become one page. The agent's chat and its raw terminal, which lived on the Terminals page behind a Chat / Raw switch, become this page's Activity and Terminal tabs. Notes join the Activity as their own lines (“Note · progress”).
- **Moves:** the Review screen becomes the Changes tab (its diff layout is not redrawn here; it keeps today's two columns). Workflow runs for this ticket move to ⋯. Add Note becomes the composer: with an agent running it messages the agent, with none it adds a note, and its placeholder says which.
- **Goes:** “Back to Board” as a link row (the crumb and ⌘[ do it), the management bar's Rename and Close Terminal (into ⋯), the read-only badge (the composer is absent instead).

**Phone:** Full screen with a back arrow; the tabs scroll sideways. The terminal fits 50 columns, so Activity is the default there.

### Plan · [plan.html](plan.html)

**For:** Seeing and changing the order of work: what runs now, what runs next, and why each thing is waiting.

**The eye lands on:** Running now, at the top: the agent slots in use and the step each is on.

**Left off:**
- Landing cards and groups: they have their own page now.
- The Needs You section and the facts line: the sidebar count and Needs you say it once.
- The Agents roster as a separate block. An agent is a slot in Running now; its role is the first word of its line.
- The pipeline's four stages: the Board says state, and the Plan says order.
- The three footer lists (Waiting for a builder, Not started, Done). The Board's tabs and Next, in order show them.
- Role glyphs and per-agent cards.

**The orchestrator:** **Shown.** Order is easiest to change by saying it (“put ov-1738 ahead of ov-1739”), so the pane is the Plan's editor. Reorder opens today's drag dialog for doing it by hand.

**From today's client:**
- **Merges in:** the Engine's capacity line (“3 of 4 agent slots”) and its Stations (now the Running now rows); the Agents roster.
- **Moves:** Initiatives keep their progress and “Next:” line, without the meter: the count says it. Decided for you stays last, two at a time, with Keep all.
- **Goes:** landings (to Landings), the Needs You list and facts (to Needs you), the pipeline (to the Board).

**Phone:** The same list. It's for reading the line on the go; Reorder is desktop only.

### Landings · [landings.html](landings.html)

**For:** Seeing a landing: what's in the gate and how far it is, what's queued, what failed and how to retry it, and what reached main.

**The eye lands on:** The gate card at the top, the page's one filled card: ov-1744, step CI of five.

**Left off:**
- Phase words and “N min in this step” as separate lines: the row's time is time in step, and the steps are one line of small glyphs.
- The Engine's Cancel landing, Close landing, Settle as landed / not landed and Resolve step. They're rare repairs, so they go in a row's ⋯ menu; Retry stays on the failed row, because it's the common one.
- Diff counts in colour. They're neutral, as in ov-1746.
- The “Earlier landings” fold: days are groups, and the list scrolls.

**The orchestrator:** **Shown.** Each landing and failed gate also posts one line to the thread; clicking it opens this page at that row, expanded.

**From today's client:**
- **New page.** It merges four places that showed landings: the Plan's landing cards and groups, the Plan's Landing pipeline stage, the Engine's Landing groups and its Earlier landings fold.
- **Moves:** “Split after a gate failed” and “Failed job” become the failed row's one reason; GitHub CI's status becomes the gate's CI step.
- **Goes:** nothing that isn't somewhere here or in ⋯.

**Phone:** The gate card, then the groups; an opened landing shows its commits and Open changes.

### The orchestrator pane · [orchestrator.html](orchestrator.html)

**For:** Talking to the orchestrator, and the one place where questions, agent starts and landings arrive as they happen.

**The eye lands on:** The question card when there is one: the only filled card in the thread, with the window's one accent button. Otherwise the newest message, at the bottom.

**Left off:**
- Chat / Raw Terminal and Close Split in the head. The orchestrator's raw terminal opens from its sidebar row; the head holds only its title and the collapse button.
- The Working strip with Stop. The faint last line says what it is doing, and the send button becomes Stop while it works.
- A list of agents at the top of the pane: the sidebar has it.
- Toasts for anything that is already a line in the thread.

**The orchestrator:** **Docked** at 456 px beside every key screen from 1100 px up. **Collapsed** to a 48 px rail when you choose (⌘⇧J, remembered) and on a ticket's Terminal tab. **Overlaid** as a sheet when opened from the rail. **Takes over** the panel on a workspace's first run and on the phone, where it is home.

**From today's client:**
- **Moves:** the side pane (titled “Orchestrator” or “Split Pane”) becomes the pane, open by default from 1100 px. Split Pane for other terminals goes: a ticket's terminal is its Terminal tab.
- **Merges in:** the chat's ask cards (now question cards with answer buttons; today they say to answer from Needs You or the terminal), and the landings and agent starts that today are only on the Plan and the Engine.
- **Goes:** “No orchestrator is available for this workspace yet.” becomes the first-run state, which says what the orchestrator does and offers three asks.

**Phone:** Home screen: the thread from the newest exchange, the composer above the tab bar.

<!-- screens:end -->

## 4 · Window behaviour and focus

Drawn in [window.html](window.html). Two of these rules revise ov-1746's §6 (layout rules). Both are layout changes only; no token value changes.

- **1280 px and up:** sidebar 232 | page | pane 456. Above 1440 px, a ticket puts its Brief beside its Activity, and the Brief tab goes away.
- **1100 to 1279 px:** *revised.* ov-1746 kept the full sidebar down to 1100. At 1100 that leaves the page 404 px, and Board titles cut off at about 33 characters. Instead, the sidebar folds to a **72 px rail**: icons, agent glyphs and the Needs you count. That gives the page 564 px, close to its 584 at 1280. The rail is 72 px, not ov-1746's 44 px components-page sketch, because the macOS traffic lights need 52 px. In the rail they move to x = 10 so they sit centred (Electron's `setWindowButtonPosition`). ⌘\ opens the full sidebar over the page.
- **Below 1100 px:** ov-1746's rule stands. The pane starts collapsed and opens as the overlay.
- **Pane collapsed** (⌘⇧J; remembered; automatic on a Terminal tab): a 48 px rail holding the pane's icon and one glyph for its most urgent state. ⌘J or a click opens the pane as a **sheet over the page**. The sheet keeps the pane's width and gets `--shadow-3`, because it floats. The page behind it is dimmed but can still be clicked. Esc or a click on the page closes the sheet, and the dock button pins it.
- **A ticket opened from the thread** replaces the page, never the pane. The pane keeps its scroll position and marks the reference you came from. *Revised:* when a ticket is open, the sidebar highlights the ticket's agent rather than Board. On phone, which has a tab bar and no agent rows, the Board tab stays lit under an open ticket, as the tab you came from.
- **Focus:** three F6 regions: sidebar, page, pane. Inside them, Tab goes:
  1. the sidebar (one stop; arrows move inside it);
  2. the page head's controls;
  3. the list or the activity (one stop; J / K move inside it);
  4. the thread (one stop; J / K move between cards);
  5. the composer.

  ⌘J moves between the composer and wherever you were. Focus starts in the page on load. This is ov-1746's keyboard map with the stops drawn in. The new keys are ⌘[ (back), G then L (Landings), and Needs you moving from G then N to G then I, as ov-1746's map already had it.

## 5 · What moves, merges or goes, across the client

The per-screen lists are in §3. Here is the whole client, from the inventory of `services/web/src/client` (`shell/shell.tsx`, `index.html`, `needs*.ts`, `board-screen.ts`, `detail*.ts`, `review-screen.ts`, `plan*.ts`, `engine-view.ts`, `work-screen.ts`, `chat*.ts`). `crates/web` holds the wasm bridge and the crypto; it draws nothing.

| Today | Becomes | Why |
|---|---|---|
| Sidebar Runner group: picker, health, runtime, Add Runner, Devices, unenrolled list | The runner in the sidebar foot. Switching runner, adding one and Devices go in its menu. Lost health raises a toast that carries the fix. | A healthy runner needs one word. |
| Sidebar Workspace picker | The switcher at the top of the sidebar (⌘O) | Always in the same place |
| Views: Terminals, Needs You, Board, Plan | Needs you, Board, Plan, **Landings** | Terminals goes: each agent's terminal is its ticket's Terminal tab, and plain shells are rows under Agents |
| Tools: Orchestrator, Engine, Workflow Runs, Commands | The pane; Engine is split (below); runs go to the ticket's ⋯ menu and the palette; Commands is the palette (⌘K) | None of them is a place you go |
| Sidebar terminal list, with badges and Restart for lost terminals | **Agents**, with status glyphs. A lost agent shows the failed glyph, and Restart moves to its menu. | The same list, saying state once |
| Footer: count, who, Web Push, Account, Saved Copies, Sign Out | Settings (⌘,) | Rare |
| Banners: update, notifications invite, copy note | One toast at a time. The update becomes "Restart to update" (ov-1740 §5). | Only for what isn't on screen |
| Page head: crumb, 32 px title, New Terminal | 48 px head with the title and at most one ghost action. New terminal moves to the palette. | ov-1746 |
| Engine sheet | Capacity and Stations go to Plan's Running now. Drafts go to Needs you. Landing groups and Earlier landings go to Landings. | It was four screens in one sheet |
| Board ticket page plus the detail sheet | One ticket page | Two layouts named the same things differently |
| Terminals page: management bar, recovery row, Chat / Raw switch, xterm | The ticket's head, ⋯ menu, and Activity / Terminal tabs. Recovery shows inline in Activity with its one action. | Agent name was said three times, and there were two header bars |
| Plan: landings, facts, Needs You, Initiatives, Agents, Pipeline, footer lists, Decided For You | Running now, Next in order, Initiatives, Decided for you. The rest moves to Landings, Needs you and the Board. | Plan says order; other screens say state |
| Side / split pane: Chat / Raw, Close Split | The orchestrator pane. Split Pane for other terminals goes. | A ticket's terminal has its own place now |
| Keyboard Shortcuts dialog and rebinding | Kept, at ? | — |

## 6 · Tokens this needed

Glacier's tokens are used as they are, with no values changed. Three screens needed tokens that don't exist yet:

| Token | Value | Which screen shows it is missing |
|---|---|---|
| `--sidebar-rail-w` | 72px | The window at 1100–1279 px. ov-1746's README mentions a collapsed sidebar but gives it no width, and its components-page sketch (44 px) can't hold the traffic lights. |
| `--pane-rail-w` | 48px | The pane collapsed, and the ticket's Terminal tab |
| `--terminal`, `--terminal-text`, `--terminal-positive` | today's `#151b1c`, `#e1e9e3`, `#98dfb0` | The ticket's Terminal tab. ov-1746 says the terminal tokens stay "unchanged", but its `tokens.css` doesn't carry them, so ov-1741 should copy today's values across rather than drop them. |

One finding for ov-1741, **not changed here**: `--text-faint` in dark is **4.31 : 1 on `--bg-selected`** (for example, the id on a selected row). ov-1746 checked faint text against surfaces but not against the selected fill. The open landing here uses muted text instead. If ov-1741 raises dark faint to `#8C929B`, that pair reaches 4.65 and the faint-on-card pair 5.09.

## 7 · Critique pass

The same bar as ov-1746's critique.md: **would anyone miss it?** Also: does the screen say one thing first, and does anything say the same thing twice? I screenshotted every window at 1 : 1 in headless Chrome (each key screen in light and dark, the window and pane-state frames in one theme each), read each one, and fixed what failed. Fixed:

| # | Flaw in the first pass | Fix |
|---|---|---|
| 1 | **Needs you drew the same question twice, side by side:** the open item on the page and the question card in the pane, each with a full set of buttons. | While the page has a question open, the thread's copy shrinks to one line ("ov-1747's agent asks: … · Open on Needs you"). The window has one card and one primary. |
| 2 | **Two composers on a ticket**, the agent's and the orchestrator's, the same size and style. It was hard to tell where you were typing. | The ticket's composer is one line, with the agent named in its placeholder. The orchestrator's stays the larger one. |
| 3 | **"Open ticket" sat in the row of answers** on Needs you, so it read as a fifth answer. | Removed. The faint kind line links to the ticket, and Enter opens it. |
| 4 | **Stop had a square icon** that read as a checkbox. | Stop is now a ghost button with just the word. |
| 5 | **The ticket's state line named the harness and model** (Claude Code · Opus 5.5). Nobody acts on that. | Moved to the tooltip. The line is the state, the branch and the age. |
| 6 | **Plan's initiatives put "4 of 9" in the id column,** in mono, where it read as an id. | The count moved to the right column. |
| 7 | **Retry on a failed landing was a word in faint text.** It is the common action on that row. | Retry is a ghost button with an icon. The rare repairs stay in ⋯. |
| 8 | **The collapsed pane's question was a 10 px dot** on the corner of an icon, the one signal that a question is waiting. | It is now a full 14 px glyph under the icon, with the question as its tooltip. |
| 9 | **The rail showed the workspace switcher as a bare chevron.** Nobody would recognise it or miss it. | Removed from the rail. ⌘O still works, and the full sidebar has it. |
| 10 | **First run had a "Far Cooler" heading** that repeated the workspace name right above "I'm the orchestrator for this workspace". | Removed. |
| 11 | **The Board mixed clock times (05:08) with ages (6m)** in one column. | The Board uses ages throughout. Landings, where every row is a time, uses clock times. |
| 12 | **At 1600, the Activity column started at x = 709,** off the 4 px grid, because of its 1 px border. | The rule is drawn over the edge (ov-1746's own fix for the pane). It now measures 708. |
| 13 | **The open landing's faint text** was 4.31 : 1 in dark. | Muted inside the open landing (§6). |
| 14 | **A double fill on Needs you:** the open row's selected fill sat on top of its card. | The open row inside the card has no fill of its own. |
| 15 | **First run highlighted Board** in the sidebar while the pane covered the page, and kept the pane's head (title and a collapse button with nothing to collapse to) at the page's edge, far from the centred thread. | No current item on first run, and no head while the pane has the whole panel. |

**Looked at and kept:**

- **The Orchestrator row in Agents, while the pane is open.** It is the only way to reach the orchestrator's raw terminal, and in the rail it is the pane's place in the list.
- **Board rows stretch to 992 px when the pane is collapsed.** The ages are right-aligned tabular numbers that line up down the column. A row-width cap would need a new token for one case.
- **Reorder on Plan.** The pane can reorder the line, but dragging is today's way to do it, and some owners will want it.
- **Diff counts on Needs you's review row** (+1,140 −612). The size of a review helps decide when to do it.
- **The ticket at 584 px with the pane docked.** The Activity reads well at that width. Only the terminal needs more, and the Terminal tab collapses the pane.

**Measured** (headless Chrome, `?frame=N&measure`, 1280 unless stated). Every left edge is a multiple of 4. They match ov-1746's grid: page 256, pane 840, row id 284, row title 352. The new edges are:

- open-question body 284;
- ticket title, meta, tabs, activity and composer 256; the agent's prose 284;
- terminal text 256;
- Plan and Landings rows 256 / 352; gate steps and commits 352;
- 1100: page 96, pane 660;
- 1600: Brief 256, Activity 708, pane 1160.

The glyphs sit at 257, 1 px inside their 16 px box, as in ov-1746.

## 8 · Decisions taken without asking

- **Key screens:** the five the ticket names plus the pane. I added none. Changes and review is the one I'd draw next. It is not key by the happy-path test, and its diff layout needs its own pass.
- **Terminals stops being a view.** Every terminal is either an agent's, and lives on its ticket, or a shell, and lives under Agents. Keeping a page that lists them would repeat the sidebar.
- **The Engine sheet is split up** among Plan, Landings and Needs you, not redrawn. Each of its parts belongs to one of those questions.
- **The Plan keeps "Decided for you"**, last on the page. It is about order (what the orchestrator decided on your behalf), and it is the one place to reverse those decisions.
- **The pane collapses on a ticket's Terminal tab, automatically.** That is the one mode change you don't ask for, and it reverses when you leave the tab. A terminal at 584 px is 74 columns. Most tools assume 80 or more, and while you are on that tab your typing goes to the agent.
- **The rail is 72 px, and below 1280** (§4), because of the traffic lights and the Board's title length at 1100.
- **The content is Far Cooler's own,** from main on Dec 8: ticket ids and titles, landing times, and commit, file and line counts for the landed tickets (`git log`), including ov-1748's real explanation of main's red. The numbers for tickets that haven't landed, the step counts, and the conversation are written for the mock in the agents' voice. The question is a real one that ov-1747 would ask.
- **No app code changed.** Everything is under `.claude/agent/reports/ov-1751/`.
