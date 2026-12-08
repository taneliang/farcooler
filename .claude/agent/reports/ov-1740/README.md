# A calm design system, shell and orchestrator pane · ov-1740

**Owner decision.** Pick one of three directions for the shell and the orchestrator pane. I recommend **A · Glacier**: cool neutral greys, one glacier-teal accent, the page and the orchestrator on two raised panels inset from the window, 13 px text and 28 px rows. Everything below (tokens, components, keyboard map, flows, build plan) assumes A. If you pick B or C, the token *names*, components, keys, flows and tickets stay the same; only the values in `tokens.css` and two layout rules change.

Open **[index.html](index.html)** in a browser. Each direction page has a Light/Dark toggle, a phone-width version, and a working command palette (⌘K / Ctrl+K). The mockups are static, self-contained HTML. On the owner's instruction they were not screenshots of the running app, and the app was not run. `python3 -I src/build.py` rebuilds every page offline from `src/`.

| File | What it is |
|---|---|
| [index.html](index.html) | The three directions side by side, with the pitch and the recommendation |
| [a-glacier.html](a-glacier.html) · [b-paper.html](b-paper.html) · [c-console.html](c-console.html) | One direction each: the shell and the orchestrator pane at 1280 × 800 and 390 px, light and dark, plus its palette, type, spacing, radius, elevation, motion, density and icons |
| [components.html](components.html) | The 11 recommended components and their states, in A's tokens |
| [tokens.css](tokens.css) | The recommended token set, ready to replace `services/web/src/client/tokens.css` |
| `src/` | The source: shared markup (`app.html`), components (`base.css`, `components.*`), token values (`directions.py`), the icon set (`icons.svg`) and `build.py` |

## 1 · Audit of today's web client

**Sources.** The screens are the ov-1510 captures in `reports/ov-1510/` (`shell/` and `views/`: Board, Needs You, Plan, Terminals with chat and raw terminal, Ticket detail, agent files, the orchestrator split; 1280, 768 and 320 px; light and dark; captured 2026-11-27). Since then `shell.css`, `chat.css` and `tokens.css` have not changed, and `shell.tsx` still has the same structure: sidebar, page head, page, side pane, footer. I checked that by reading the code. The stylesheet counts are exact, from a script over `tokens.css`, `app.css`, `chat.css` and `shell.css` at `0b42420f2`. The on-screen counts are by eye from the captures (±1).

### Whole client: the stylesheets

| What | Count today | Recommended system |
|---|---|---|
| Distinct font sizes written as literals (app.css, chat.css, shell.css) | **19** (11, 11.5, 12, 12.5, 13, 14, 15, 16, 17, 18, 20, 22, 24, 26, 28 px, 1.625 rem, 1, 1.15, 1.3 em) | 5 sizes plus mono |
| `font-size` declarations that ignore the type tokens | **105** of 105 (82 app.css, 22 chat.css, 1 shell.css) | 0 |
| Distinct literal corner radii | **15** (2, 4, 5, 6, 7, 8, 10, 12, 14, 16, 18, 22 px, 50%, 980 px, and one 18/18/6/18 bubble) | 4 and pill |
| Spacing declarations (padding, margin, gap) with literal lengths | **347** (277 app.css, 63 chat.css, 7 shell.css) | Token steps only |
| Distinct fixed heights and min-heights | **21** values; controls alone use 4 (32, 34, 36, 44 px) | 2 control heights (28, 24) and 44 at phone width |
| Bordered declarations (`border*`, not `none`) | **61** | Borders on panels, fields and cards only |
| Reads through the old alias names (`--bg`, `--card`, `--chip`, `--text-2`, …) | **172** | 0, after the alias map is removed |
| Button classes in `index.html` | 4 kinds, 47 uses (29 `quiet`, 12 `primary`, 4 `link`, 2 `prominent`), plus unclassed buttons | 3 kinds: primary, secondary, ghost, plus icon |
| Keyboard shortcuts | 5 defaults, all Alt+Shift+letter (Commands K, Orchestrator O, Split S, Focus Other F, Tickets J) | A full map (section 4) |
| Full page loads in normal use | 10 call sites: switching runner, two Reload buttons, sign-out, adding a browser, the relay redirect, two runner-mismatch reloads, the router's push and replace | 0 inside a session (section 5) |

### Screen by screen

Each cell is a count from the 1280 px light capture unless stated otherwise. *Edges* means distinct left text edges in the content column. *Colour fills* means areas tinted with accent, attention or danger.

| Screen | Type sizes | Weights | Bordered boxes | Rules | Colour fills | Edges | What makes it noisy |
|---|---|---|---|---|---|---|---|
| **Board** (`shell-board-light-1280`, `views/board-dark-1280`) | 5 (32, 18, 15, 14, 13) | 4 | 10: 2 pickers, Start Work, New Ticket, Refresh, 3 lane cards, Saved Copies, Sign Out | 5 | 4: selected view, selected terminal, attention pill, Start Work | Sidebar 3 (16, 20, 28 px); page 2 (256, 264) | A 32 px bold title over an almost empty page. Three outlined buttons near one filled one. Lane cards say "No tickets" three times. The sidebar has 5 separate groups (runner, workspace, views, tools, terminals) and its labels and items start at 3 different edges. |
| **Needs You** (`views/needs-light-1280`) | 5 (32, 15, 14, 13, 11 caps) | 4 | 7: 2 cards, 5 buttons in 2 styles (accent-outlined Allow/PDF, grey-outlined Deny/Details/CSV) | 4 + a 1 px accent frame around the whole page body | 3 | Page head 264; cards 396 (a 132 px jump) | Cards are centred at 720 px while the title is left-aligned. Uppercase eyebrows ("ASKS TO RUN", "DECISION"). The answer buttons don't say which one is the default. The page body's focus frame shows all the time. |
| **Plan** (`views/plan-dark-1280`) | 6 (32, 15, 14, 13, 12 mono, 11 caps) | 4 | 9, nested 2 deep: 2 need rows, the initiative card, the agents card with a row inside it, the pipeline card with a row inside it | 3 | 5: amber "2 need you", 2 amber dots, the selected view, the selected terminal | 4 (248, 256, 260, 274) | 5 uppercase section labels. Boxes inside boxes. The agent's status ("Builder Writing the PDF") is a third of the way down the page, not where the conversation is. |
| **Terminals, chat** (`views/chat-light-1280`) | 5 | 3 | 6: two stacked bars, Rename, Close Terminal, Chat/Raw switch, the error box, the composer | 4 | 4: the user bubble, Start Work, the red error outline, the selected item | Bars 244; bubbles and composer centred (380–1140) | The agent's name shows 3 times (sidebar, bar 1, bar 2). Two header bars (48 + 40 px) before the first message. The page is titled "Terminals" while you are reading a conversation. |
| **Raw terminal** (`views/terminal-light-1280`) | 4 | 3 | 5 | 4 | 3 | 3 | A black terminal inside a beige page inside a blue focus frame: three frames around one surface. |
| **Ticket detail** (`views/detail-light-1280`) | 6 | 4 | 7: Close, the waiting box, PDF, CSV, the note card, the note field, Add Note | 3 | 3: the amber box, PDF filled, the checkbox | 3 | The page heading says "Board" while the page shows one ticket. The answer box is amber-bordered *and* has a filled button. Close is outlined at the same weight as the answers. |
| **Orchestrator split** (`views/board-dark-1280`, right pane) | 4 | 3 | 4: Chat/Raw switch, Close Split, user bubble, composer | 2 | 2 | Pane 1630 vs page 1210 | Nothing in the pane says what the agents are doing or whether the orchestrator is working. "Close Split" is the only action. Questions and landings never show up here. |
| **Phone, 320 px** (`views/*-320`) | 5 | 4 | 6–9 before any content: 2 pickers, a 2 × 2 grid of view buttons, Start Work | 3 | 2–3 | — | **49–63% of the first screen is chrome** before any content: brand + runner (56 px), workspace (56), 4 view buttons (92), crumb + 26 px title + Start Work (88) = about 300 px of 640. |

### What the counts say

1. **Type has no scale in practice.** The tokens name 6 roles, but the views use 19 other sizes, so neighbouring text differs by 1 px (12, 12.5, 13; 14, 15, 16, 17, 18). That reads as accidental, not as hierarchy.
2. **Too many frames.** 61 border declarations and nested cards mean almost everything is a box: boxes in boxes on Plan, three frames around the terminal, and a permanent focus outline around the page body.
3. **Colour is spent on chrome.** Selected nav, selected terminal, attention pill and accent links all compete with the one thing that needs you.
4. **The chrome is tall and the content is sparse.** A 100 px page head with a 32 px title sits above half-empty pages. On a phone, about half the first screen is navigation.
5. **The orchestrator pane is a terminal with a chat skin.** It doesn't show agent status, questions or landings, so the happy paths go through other pages.

## 2 · Three directions

Each page draws the same window: a title bar with the workspace switcher and the command palette, the sidebar (views, agents, tools), the Board, and the orchestrator pane. The pane shows the agents strip, a conversation, an agent's progress card, a question with keyed answers, a landing card and the composer. Each direction is shown at 1280 × 800 and at 390 px, light and dark.

| | A · Glacier (recommended) | B · Paper | C · Console |
|---|---|---|---|
| Mood | A quiet instrument panel | A warm desk | A tiled workbench |
| Body / rows | 13/20 · 28 (lists 36) | 14/21 · 32 (lists 40) | 12.5/18 · 24 (lists 30) |
| List rows that fit in an 800 px window | 19 | 17 | 22 |
| Radius | 4 · 6 · 8 · 12 | 5 · 8 · 10 · 14 | 3 · 4 · 5 · 8 |
| Accent | Glacier teal `#0E7680` / `#3AB3BC` | Ink blue `#3552B0` / `#9CB0F0` | Ember `#B8501A` / `#FF8A4C` |
| Elevation | Panels inset on a tinted window, hairline shadows | Flat panes and warm rules; only popovers float | Flat tiles and 1 px lines; status bar |
| Pane | Agents strip, then the conversation | Same, roomier | Agent tabs, then the strip and conversation |
| Cost | Needs three distinct dark surfaces | Fewest rows; closest to today | Reads as an IDE; small type for long replies; phone diverges |

**Why A.** It is the densest direction that still reads well in a long conversation. Inset panels on a tinted window are how current macOS and Windows 11 apps look, so it feels native in Electron without fake chrome. Teal is far from both today's blue and the state colours (amber means it needs you, green means it landed, red means it failed), so "working" never reads as "warning". It also borrows C's monospace ids and the idea that agent status lives in the pane.

All three keep Far Cooler's own identity: its own name, app icon, accent and icon set (16 px line icons drawn for this report, `src/icons.svg`). Their layouts are built from Far Cooler's own objects: runner, workspace, agents, tickets, landings. No logos, names, brand colours, icons or copy come from Linear or Zed, and no screen is laid out after one of theirs.

## 3 · Recommended tokens and components

### Tokens

`tokens.css` is the whole set with values, generated from `src/directions.py`. It is grouped as follows (light / dark):

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg-app` | `#ECEEF1` | `#0C0E11` | Window, title bar, sidebar |
| `--bg-panel` | `#FFFFFF` | `#15181C` | Page and orchestrator panels |
| `--bg-raised` | `#FFFFFF` | `#1B1F24` | Cards, buttons, popovers, dialogs |
| `--bg-inset` | `#F5F6F8` | `#111418` | Wells: agents strip, search field, segmented track, keys |
| `--bg-hover` / `--bg-selected` | ink 5.5% / 8.5% | white 6% / 9.5% | Translucent, so they work on any surface |
| `--border` / `--border-strong` | `#E2E5E9` / `#CDD1D7` | `#23282E` / `#323840` | Dividers / popovers and outlined buttons |
| `--control-edge` | `#8A919C` | `#646C78` | Field edges, 3:1 against the panel |
| `--text` / `--text-muted` / `--text-faint` | `#15181D` / `#535A66` / `#646B77` | `#E4E7EB` / `#A0A7B2` / `#828995` | 17.8 / 7.0 / 5.4 : 1 on the panel in light |
| `--accent` / `--accent-hover` / `--accent-text` / `--accent-soft` / `--on-accent` | `#0E7680` / `#0A6169` / `#0B6B74` / `#E0F0F1` / `#FFF` | `#3AB3BC` / `#5CC6CE` / `#5CC6CE` / teal 14% / `#04282B` | Primary action, working, current item, links |
| `--ok` / `-text` / `-soft` | `#1F8A55` / `#16703F` / `#E1F2E8` | `#3DBE7C` / `#62D497` / green 13% | Landed, passed |
| `--warn` / `-text` / `-soft` / `-edge` | `#C27A0E` / `#8A5000` / `#FBEED8` / `#EBD1A4` | `#E2A33E` / `#EDB55A` / amber 14% / 35% | Needs you, questions |
| `--danger` | `#C4372C` | `#F0786B` | Failed, destructive |
| `--focus` | `= accent` | `= accent-text` | 2 px ring, 1 px offset |
| `--shadow-1/2/3` | hairline / popover / dialog | darker, plus a 3–4% white edge | Elevation |
| `--font-ui` | system UI: SF Pro, Segoe UI Variable, Roboto | | Native text in Electron |
| `--font-mono` | ui-monospace, SF Mono, Cascadia Mono, Menlo | | Ids, branches, diffs |
| `--fs-xs/sm/body/lg/title` | 11 / 12 / 13 / 15 / 20 px; `--fs-mono` 12; `--lh-body` 20 | | Type scale |
| `--w-regular/medium/strong` | 400 / 500 / 600 | | No 700 except the workspace mark |
| `--sp-1…8` | 4 / 8 / 12 / 16 / 20 / 24 / 32 px | | Spacing |
| `--r-sm/md/lg/xl/pill` | 4 / 6 / 8 / 12 / 999 px | | Radius |
| `--row-h` / `--row-h-list` / `--control-h` / `--control-h-sm` | 28 / 36 / 28 / 24 px (44 px targets at phone width) | | Density |
| `--titlebar-h` / `--page-head-h` / `--sidebar-w` / `--orch-w` | 40 / 44 / 224 / 400 px | | Layout |
| `--dur-1/2/3`, `--ease-out` | 90 / 150 / 220 ms, `cubic-bezier(.2,.8,.2,1)` | | Motion; all off under reduced motion except state changes |

**Contrast.** Every text pair is at least 4.5:1 in both themes, and the focus ring and field edges are at least 3:1. Computed for all three directions; the pairs `scripts/contrast.mjs` checks today keep their roles.

**Migration from today's names.** `--canvas → --bg-app`, `--surface → --bg-panel`, `--rail → --bg-app`, `--muted → --text-muted`, `--rule → --border`, `--control-edge` stays, `--selected → --bg-selected`, `--selected-text → --text`, `--good → --ok-text`, `--good-bg → --ok-soft`, `--attention → --warn-text`, `--attention-bg → --warn-soft`, `--radius-small/control/panel → --r-sm/md/lg`, `--s1…s12 → --sp-*`, `--type-* → --fs-*`. The terminal stays dark in both themes (`--terminal*` unchanged). The old alias block (`--bg`, `--card`, `--chip`, …) keeps working until the views that read it are rewritten. Every other screen is restyled only through this mapping, as the constraint asks.

### Components

Drawn with their states in [components.html](components.html):

| Component | Rules |
|---|---|
| **Button** | Primary (one per view), secondary (default), ghost (toolbars, cards), icon. 28 px, 24 px small. Shows its key. Busy keeps its width. Disabled is 50% with no hover. |
| **Input** | Label above, hint or error below (the error names the fix). 28 px, `--control-edge` border, accent ring on focus. Select uses the same box. |
| **Menu** | Opens on click or Enter/Space, never on hover. 30 px items, shortcut right-aligned, checked items with a tick, destructive items last after a separator. Type-ahead. |
| **List row** | 36 px: id (mono, faint), title, badge, agent, age. Hover is `--bg-hover`. Keyboard focus is `--bg-selected` plus a 2 px accent edge, and it stays put when the pointer moves. |
| **Tabs** | Segmented for 2–4 views of one thing (Chat/Terminal, Active/Backlog/Landed). Underlined for peers (agents). Arrows move inside the strip. |
| **Dialog** | 480 px, one primary at the bottom right, ⌘↵ submits, Esc and the scrim close it. Focus goes to the first field and returns to the opener. |
| **Toast** | Bottom right of the page panel, one at a time. Success leaves after 5 s unless hovered. Errors stay and carry their fix. |
| **Command palette** | 560 px, fuzzy over commands, tickets, agents and workspaces. Needs-you items rank first. Recent commands show before typing. |
| **Sidebar item** | 28 px: icon or status dot, label, count or key hint (the hint shows on hover and when the sidebar has focus). Collapsed shows icons and dots, with the label as a tooltip. |
| **Status badge** | Working (teal, the dot breathes), Needs you (amber), Landed (green), Queued (outline), Failed (red), Offline (faint outline). Always a word as well as a colour. |
| **Empty state** | Says what will appear and offers the one action that fills it, with its key. Loading uses skeleton rows for lists and a quiet "Connecting…" line in the pane; no full-page spinners. |

## 4 · Interaction design

### Keyboard map

⌘ is Ctrl on Windows and Linux. **Inside a focused terminal** every key goes to the terminal except the Alt+Shift layer, which stays the universal escape hatch: Ctrl+K, Ctrl+J and Ctrl+O are shell keys there, so they must not be taken. Single-letter keys and G-sequences only work when focus is not in a text field or terminal, which is today's rule (`workspace_layout.rs`).

| Key | Action | Today |
|---|---|---|
| ⌘K | Command palette | Alt+Shift+K opens a Commands dialog (kept as the in-terminal fallback) |
| ⌘J | Focus the orchestrator composer; pressed again, back to the page | Alt+Shift+O opens the pane |
| ⌘O | Switch workspace (palette filtered to workspaces) | Mouse only |
| ⌘\ | Collapse or expand the sidebar | — |
| ⌘⇧J | Show or hide the orchestrator pane | Alt+Shift+S (split) |
| ⌘1…⌘9 | Agent tabs in the pane (1 = orchestrator) | — |
| G then I / B / P / T | Go to Needs you / Board / Plan / Terminals | Mouse only |
| J / K or ↓ / ↑ | Move the row focus in a list; inside the thread, move between cards | — |
| Enter | Open the focused row or card | Mouse only |
| 1…9 on a focused question | Pick that answer; R replies in words | Mouse only |
| S | Start work (from Board or a ticket) | Mouse only |
| C | New ticket | Mouse only |
| E | Open the focused landing's changes | — |
| Esc | Close the palette, menu or dialog; otherwise leave the composer | Closes dialogs |
| ⌘↵ | Submit a dialog; in the palette, run in the other pane | — |
| Alt+Shift+F, Alt+Shift+J | Focus the other pane; tickets on screen | Same (kept) |
| ? | Keyboard map | A Keyboard Shortcuts command with no default key |

Today's rebinding stays: the core's bindings table holds both layers, and the palette shows the current key next to each command.

**Focus order.** Title bar (sidebar toggle, workspace switcher, search, pane toggle) → sidebar (one tab stop; arrows move inside it) → page head (filters, then actions) → page content (one tab stop for a list; J/K inside) → orchestrator pane (agent tabs, the Chat/Terminal switch, the thread as one stop with arrows between cards, then the composer). F6 and ⇧F6 cycle the four regions (title bar, sidebar, page, pane), as native apps do. A skip link to the page is the first stop. On load, focus starts in the page. When a dialog closes, focus goes back to the control that opened it.

### Hover and focus

- Hover changes only the background (`--bg-hover`) or a border, over 90 ms. It never shows a control that the keyboard can't reach, and never one that is the only way to act. Key hints in the sidebar show on hover *and* while the sidebar has focus.
- Focus is a 2 px `--focus` ring with a 1 px offset, and only for `:focus-visible`. List focus is the selected fill plus the accent edge, so it shows without a ring. Clicking a row does not draw a ring.
- Pressed is `--bg-selected`. There is no scale or translate on press, which keeps it native-feeling.

### Loading and empty

| Place | Loading | Empty |
|---|---|---|
| App start | The window frame and sidebar draw at once; the page shows skeleton rows; the pane says "Connecting to studio… direct" | — |
| Lists (Board, Needs you) | Skeleton rows at real row height, never a spinner | One line on what appears here, and the one action with its key ("Nothing needs you · Ask the orchestrator ⌘J") |
| Orchestrator pane | The typing dots under the last message; the agents strip keeps the last known state, dimmed while stale | First run: three suggested asks ("Plan this week", "Start the next ticket", "What landed today?") |
| Lost runner | The status dot in the title bar turns amber, an error toast with **Retry now** appears, and the page stays readable (marked stale) | — |

### Happy paths, step counts before and after

A *step* is one click, one key chord or one submitted message. Each count starts from the Board with the app already signed in. *Before* is counted on today's shell (the code and the ov-1510 captures), mouse only, since today has almost no keys. *After* is counted on direction A as drawn, by mouse and by keyboard.

| Flow | Before | After (mouse) | After (keys) | What changes |
|---|---|---|---|---|
| **Open a workspace** | **3**: open the workspace picker, choose, then pick a terminal in the sidebar to see work (switching runner also reloads the page) | **2**: the title bar switcher, then choose | **2**: ⌘O, type and ↵ | The switcher lives in the title bar, so it is in the same place on every page. The last workspace reopens on launch (0 steps). No reloads. |
| **Talk to the orchestrator** | **4**: Orchestrator (opens the split), switch to Chat if Raw Terminal shows, click the message box, send | **2**: click the composer, send | **2**: ⌘J, type and ↵ | The pane is always there at 1100 px and wider, and opens in Chat. |
| **See what agents are doing** | **3+**: go to Plan, scroll to Agents, then open each agent's terminal from the sidebar to see its state (+1 per agent) | **0**: the agents strip and the sidebar dots are always visible; **1** to open an agent | **1**: ⌘2… for an agent's tab | Status moves to where you already look. |
| **Answer a question** | **3**: notice the footer count, go to Needs You, click an answer; **+2** to read Details and come back | **1**: click the answer in the question card in the pane | **2**: ⌘K, "ans" and ↵ (or J/K to the card, then 1) | Questions arrive in the conversation that caused them, with numbered answers. Needs you stays as the list of all of them. |
| **See a landing** | **4**: Board, scroll the lanes to Done, open the ticket, open the review | **1**: "View changes" on the landing card or the toast | **1**: E on the focused landing card | Landings post to the pane and show a toast. |

Total for the five: **17+ before → 6 by mouse, 8 by keys**, with no page reloads.

## 5 · Desktop-native notes for an Electron shell

- **Title bar.** Use `titleBarStyle: 'hiddenInset'` on macOS (traffic lights over our 40 px bar, with 76 px left padding reserved) and `titleBarOverlay` on Windows and Linux (native caption buttons on the right, coloured from `--bg-app`, with the overlay height set to `--titlebar-h`). The bar is `-webkit-app-region: drag`. Every control in it (switcher, search, toggles, runner chip) is `no-drag`, and double-clicking the empty bar zooms, as in other native apps. On the web the same bar is a plain header. The mockups already reserve the traffic-light space.
- **Window and vibrancy.** The tinted `--bg-app` stands in for the window material. Optionally `vibrancy: 'sidebar'` on macOS and `backgroundMaterial: 'mica'` on Windows 11, with `--bg-app` made transparent in the desktop build only. `backgroundColor` is set to `--bg-app` so there is no white flash on open. Remember the window's size and position.
- **Scrolling.** Each region scrolls on its own (sidebar, list, thread); the window never scrolls. Use `overscroll-behavior: contain` on each, so nothing rubber-bands the whole page. Thin overlay scrollbars that show only while scrolling. The thread stays pinned to the bottom unless you scroll up, and then a "Latest ↓" pill appears (today's Latest button, restyled). Avoid `scroll-behavior: smooth` for keyboard moves, so J/K feel instant.
- **Selection.** Chrome is `user-select: none`: title bar, sidebar, headers, buttons, badges, tabs. Content stays selectable: messages, ticket text, ids, diffs, terminal. Today nothing sets `user-select` except one command block, so labels like "Needs You (2)" select on drag. The I-beam shows only over selectable text; chrome keeps the default arrow cursor, as native apps do, so there are no pointer hands on sidebar rows.
- **No web-only affordances.**
  - No hover-only controls (none ship today; keep it that way).
  - No underline-on-hover links in chrome (3 rules today: `.need-link`, `.plan-count-link`, board cards).
  - No page reloads: the 10 `location.reload/assign/replace` call sites become in-app state changes (switching runner re-dials and rebuilds the store; update becomes "Restart to update" through the app's updater; sign-out returns to the sign-in view).
  - Real `<a href>` links in the shell keep "open in new window" on the web, but in Electron they open in-app, or in the system browser for external URLs (`setWindowOpenHandler`).
  - Context menus come from the native menu (`Menu.buildFromTemplate`) for rows and tabs, using the same commands as the palette.
  - Disable pinch zoom; ⌘+/⌘− change the zoom level as an app setting.
  - Drag-and-drop of files onto the composer goes through the native drop.
- **Menus and keys.** An application menu mirrors the palette (File: New ticket, Start work; View: Toggle sidebar ⌘\, Toggle orchestrator ⌘⇧J, Go to…; Window). Accelerators live in the menu so they work like native shortcuts. ⌘W closes the focused tab or pane, not the window, while more than one is open.
- **Type and rendering.** System UI fonts render exactly as the OS does. Leave font smoothing at the platform default in Electron (antialiased only on macOS web). Use tabular figures for counts and ages.
- **CSP.** Nothing in the design needs inline styles or remote fonts. The icons are an inline SVG sprite, and today's strict `style-src 'self'` holds.

## 6 · Layout rules for the shell

- **1100 px and wider:** title bar / sidebar (224) | page | orchestrator (400, resizable 320–560, remembered).
- **760–1099 px:** sidebar collapses to icons (48). The orchestrator becomes an overlay sheet from the right, opened with ⌘J or the title bar toggle; the page keeps its width.
- **Under 760 px (phone):** the orchestrator is the home screen, as in the phone mock. A bottom bar holds Needs you / Board / Orchestrator / Agents. The workspace switcher and search sit in the top bar. Targets are 44 px. Today's 300 px header becomes a 52 px top bar and a 64 px bottom bar.

## 7 · Build plan

Each ticket lands on its own and leaves every screen working. Only the design system, the shell and the orchestrator pane change. Every other screen gets the new look through the token mapping alone, until the owner says otherwise.

1. **Tokens and components** (`services/web/src/client`)
   - Replace `tokens.css` with this report's `tokens.css`, keeping the alias block mapped (section 3), and update `scripts/contrast.mjs` pairs to the new names.
   - Add the components as React + Base UI parts with our CSS: `Button`, `IconButton`, `Field`/`Select`, `Menu`, `ListRow`, `Tabs`/`Segmented`, `Dialog`, `Toast`, `CommandPalette` (empty, wired to the existing commands list), `SidebarItem`, `StatusBadge`/`Dot`, `EmptyState`, `Skeleton`. Add the icon sprite from `src/icons.svg`.
   - Done when `shell-check.mjs` passes in both themes at 320, 768 and 1280 px, contrast passes, and the bundle stays within the asset gate.
2. **Layout shell**
   - Title bar (workspace switcher, search trigger, runner chip, pane toggle, drag region).
   - Sidebar: views, agents with status dots, tools, account in the footer; one tab stop.
   - Page head at 44 px, with one primary.
   - The three breakpoints from section 6, and a resizable pane.
   - The keyboard map from section 4: the palette at ⌘K with Alt+Shift+K kept, G-sequences, J/K lists, F6 regions, `?` help. The new bindings go in the core's `workspace_layout.rs` table so they stay rebindable.
   - Remove the in-session page reloads.
   - Done when the browser checks cover focus order, the palette, and each breakpoint in both themes; the old screens still mount through `LegacyView`; and the step counts for "Open a workspace" match section 4.
3. **Orchestrator pane**
   - Pane header with the agent tabs and the Chat/Terminal switch.
   - Agents strip from the runner's workflow read (who, what, ticket, age).
   - Thread with three new cards made by the core: agent progress, a question with numbered answers, and a landing with "View changes".
   - Composer with @ticket mentions and attachments; toasts for landings; the empty and connecting states.
   - Done when the five flows in section 4 run at the "after" step counts in a browser check, and the core tests cover the card models.
4. **Desktop shell (follow-up, after 1–3):** Electron wrapper with the title bar, menu, window state, updater and link handling from section 5. This is separate from the refresh; listed so nothing in 1–3 blocks it.

## Decisions taken without asking

- **The directions are HTML mockups, not screenshots of the running app,** per the owner's change on this ticket. The audit uses the existing ov-1510 captures instead of new ones. They are ten days old, and I checked the shell's structure and the stylesheets they show against today's code.
- **A is recommended** for the reasons in section 2. If the owner picks B or C, only `tokens.css` values and two layout rules change; the plan stands.
- **System fonts, not a bundled typeface,** because the brief asks for a native feel in Electron and the CSP stays simple. If the owner wants one face on every OS, a bundled open-licence variable face is a drop-in change to `--font-ui`.
- **Ctrl+K, Ctrl+J and Ctrl+O are not taken inside terminals.** The Alt+Shift layer stays as the way out of a terminal, as it is today.
- **No product code changed.** Everything is under `.claude/agent/reports/ov-1740/`.
