# A calm design system, shell and orchestrator pane · ov-1740

**Owner decision.** Pick one of three directions for the shell and the orchestrator pane. I recommend **A · Glacier**: cool neutral greys; the board and the orchestrator on one white panel inset from the window; one status glyph per row; teal only on the one primary action and on focus; 13 px text and 36 px rows. Everything below (tokens, components, keyboard map, flows, build plan) assumes A. If you pick B or C, the token *names*, components, keys, flows and tickets stay the same; only the values in `tokens.css` and a few layout rules change.

**v2 (ov-1746).** The owner found v1 "quite AI". [critique.md](critique.md) lists every flaw found in v1, including the orchestrator's ten points, with what changed and why. The pages, `tokens.css` and the sections of this report that described v1's chrome (inline key hints, badges, the agents strip, the title-bar search, toasts for landings) are updated to match. The audit (section 1) is unchanged.

Open **[index.html](index.html)** in a browser. Each direction page has a Light/Dark toggle, a phone-width version, and a working command palette (⌘K / Ctrl+K). The mockups are static, self-contained HTML. On the owner's instruction they were not screenshots of the running app, and the app was not run. `python3 -I src/build.py` rebuilds every page offline from `src/`.

| File | What it is |
|---|---|
| [index.html](index.html) | The three directions side by side, with the pitch and the recommendation |
| [a-glacier.html](a-glacier.html) · [b-paper.html](b-paper.html) · [c-console.html](c-console.html) | One direction each: the shell and the orchestrator pane at 1280 × 800 and 390 px, light and dark, plus its palette, type, spacing, radius, elevation, motion, density and icons |
| [components.html](components.html) | The recommended components and their states, in A's tokens |
| [critique.md](critique.md) | v2: every flaw found in v1, what changed and why, and the measured alignment grid |
| [tokens.css](tokens.css) | The recommended token set, ready to replace `services/web/src/client/tokens.css` |
| `src/` | The source: shared markup (`app.html`), components (`base.css`, `components.*`), token values (`directions.py`), the icons (`icons.svg`, a Lucide subset, ISC) and `build.py` |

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

Each page draws the same window. The sidebar holds the traffic lights, the workspace switcher, search (which opens the palette), the views, the agents and the runner. The Board shows status glyphs, ids, titles and ages. The orchestrator pane shows a conversation, a landing, a question with answer buttons, and the composer. Each direction is shown at 1280 × 800 and at 390 px, light and dark.

| | A · Glacier (recommended) | B · Paper | C · Console |
|---|---|---|---|
| Mood | A quiet instrument panel | A warm desk | A tiled workbench |
| Type sizes / body / rows | 12 · 13 · 15, body 13/20, rows 28 (lists 36) | 12 · 14 · 17, body 14/22, rows 32 (lists 40) | 11.5 · 12.5 · 14, body 12.5/18, rows 24 (lists 28) |
| List rows that fit in an 800 px window | about 20 | about 18 | about 26 |
| Radius | 6 · 8 · 12, window 16, panel 8 (concentric with its 8 px gutter) | 6 · 8 · 12, window 12, flush panes | 4 · 6 · 8, window 10, flush tiles |
| Accent (one primary, focus, selection) | Glacier teal `#0E7480` / `#3DB0B9` | Ink blue `#3552B0` / `#9CB0F0` | Ember `#B8501A` / `#FF8A4C` |
| Elevation | One white panel on a tinted window, one hairline inside it | Flat panes and warm rules; only popovers float | Flat tiles and 1 px lines; status bar |
| Columns at 1280 | 232 / 584 / 456 | 240 / 560 / 480 | 208 / 632 / 440 |
| Agents | Sidebar list | Sidebar list | Tabs in the pane (the sidebar drops its list) |
| Cost | Needs a distinct dark surface step | Fewest rows; long titles truncate; closest to today | Reads as an IDE; small type for long replies; phone diverges |

**Why A.** It has the clearest hierarchy of the three: one panel, one filled card, one accent fill, so the eye lands on the question first. It is the densest direction that still reads well in a long conversation: the thread is set to about 62 characters a line. A panel inset on a tinted window is how current macOS and Windows 11 apps are built, so it feels native in Electron without fake chrome. Teal sits far from the state colours (amber means it needs you, green that it landed, red that it failed), and it appears only on the action you're asked to take.

All three keep Far Cooler's own identity: its own name, accent and content (its real tickets, runner and agents). Icons are a subset of Lucide (ISC licence), an open set not tied to any product, inlined so the pages make no fetch. No logos, names, brand colours, icons or copy come from Linear or Zed, and no screen is laid out after one of theirs.

## 3 · Recommended tokens and components

### Tokens

`tokens.css` is the whole set with values, generated from `src/directions.py`. It is grouped as follows (light / dark):

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg-app` | `#EDEFF2` | `#0E1012` | Window and sidebar |
| `--bg-panel` | `#FFFFFF` | `#16181B` | The one panel: page and orchestrator |
| `--bg-card` | `#F4F5F7` | `#1D2024` | Filled cards in the thread (the question), the composer, the user's bubble family |
| `--bg-raised` | `#FFFFFF` | `#1F2226` | Popovers, the palette, dialogs, toasts |
| `--bg-hover` / `--bg-selected` / `--bg-pressed` | ink 4.5% / 7% / 10% | white 5% / 8% / 11% | Translucent, so they work on any surface; selected is also the secondary button fill |
| `--border` / `--border-strong` | `#E5E7EB` / `#D3D7DC` | `#24272B` / `#30343A` | The pane hairline, separators / the window edge |
| `--control-edge` | `#8A919C` | `#646C78` | Form field edges, 3:1 against the panel |
| `--text` / `--text-muted` / `--text-faint` | `#15181C` / `#545B65` / `#656C76` | `#E5E7EA` / `#A2A8B0` / `#868C95` | Faint is at least 4.6:1 on every surface it sits on |
| `--accent` / `--accent-hover` / `--accent-soft` / `--on-accent` | `#0E7480` / `#0A5F69` / teal 16% / `#FFF` | `#3DB0B9` / `#5AC2CA` / teal 24% / `#04282B` | The one primary action; text selection |
| `--focus` | `#0E7480` | `#5AC2CA` | 2 px ring, 2 px offset |
| `--ok` / `--warn` / `--danger` (+ `-text`) | `#23895A` / `#C47D12` / `#C93A2F` | `#3DBE7C` / `#E0A23F` / `#EE7A6D` | Status glyphs only: landed, needs you, failed |
| `--panel-edge`, `--shadow-1/2/3` | hairline / menus / palette and dialogs | 4% white ring / darker | Only floating things get a real shadow |
| `--font-ui` / `--font-mono` | system UI (SF Pro, Segoe UI Variable, Roboto) / ui-monospace, SF Mono, Cascadia Mono | | Native text in Electron; mono only for ids |
| `--fs-sm/body/lg`, `--fs-mono`, `--lh-body` | 12 / 13 / 15 px; mono 12; line 20 | | Three sizes |
| `--w-regular/strong` | 400 / 600 | | Two weights: 600 only for headings and names |
| `--head-tracking` | −0.01em | | On 15 px titles |
| `--sp-1…8` | 4 / 8 / 12 / 16 / 20 / 24 / 32 px | | Spacing |
| `--r-sm/md/lg/xl`, `--row-r`, `--panel-radius`, `--win-radius` | 4 / 6 / 8 / 12, rows 6, panel 8, window 16 | | Nested radii: inner = outer − inset |
| `--row-h` / `--row-h-list` / `--control-h` | 28 / 36 / 28 px (40–44 px targets at phone width) | | Density |
| `--page-head-h` / `--sidebar-w` / `--orch-w` / `--frame-gap` | 48 / 232 / 456 / 8 px | | Layout |
| `--page-pad` / `--list-inset` / `--thread-pad` / `--thread-gap` / `--composer-inset` / `--id-w` | 24 / 8 / 24 / 20 / 12 / 56 px | | Edges that keep the 4 px grid (critique.md §13) |
| `--dur-1/2/3`, `--ease-out` | 90 / 150 / 220 ms, `cubic-bezier(.2,.8,.2,1)` | | Motion; nothing moves on its own; all off under reduced motion |

**Contrast.** Every text pair is at least 4.5:1 in both themes, and the focus ring and field edges are at least 3:1. Computed for all three directions; the pairs `scripts/contrast.mjs` checks today keep their roles.

**Migration from today's names.** (v2 drops `--bg-inset`, `--w-medium`, `--fs-xs` and `--fs-title`, and adds `--bg-card`.) `--canvas → --bg-app`, `--surface → --bg-panel`, `--rail → --bg-app`, `--muted → --text-muted`, `--rule → --border`, `--control-edge` stays, `--selected → --bg-selected`, `--selected-text → --text`, `--good → --ok-text`, `--good-bg → --ok-soft`, `--attention → --warn-text`, `--attention-bg → --warn-soft`, `--radius-small/control/panel → --r-sm/md/lg`, `--s1…s12 → --sp-*`, `--type-* → --fs-*`. The terminal stays dark in both themes (`--terminal*` unchanged). The old alias block (`--bg`, `--card`, `--chip`, …) keeps working until the views that read it are rewritten. Every other screen is restyled only through this mapping, as the constraint asks.

### Components

Drawn with their states in [components.html](components.html):

| Component | Rules |
|---|---|
| **Button** | Primary (one per screen, the only accent fill), secondary (a quiet translucent fill, no border or shadow), ghost (heads and toolbars), icon. 28 px. Shortcuts in the tooltip, never on the button. Busy keeps its width. Disabled is 45%. |
| **Input** | Label above, hint or error below (the error names the fix). 28 px, `--control-edge` border, focus ring. Select uses the same box. The composer is a filled well instead. |
| **Menu** | Opens on click or Enter, never on hover. 28 px items, radius concentric with the menu, shortcut right-aligned as faint text, destructive items last after a separator. Type-ahead. |
| **List row** | 36 px: status glyph, id (mono, faint), title, age (tabular). The glyph is the only state. Hover is `--bg-hover`; the current row is `--bg-selected` and stays put when the pointer moves. |
| **Tabs** | Text tabs for 2–4 views of one thing (Active / Backlog / Done): the current one is a fill. Console's agent tabs join the surface below. |
| **Dialog** | 480 px, one primary at the bottom right, ⌘↵ submits, Esc and the scrim close it. Focus goes to the first field and returns to the opener. |
| **Toast** | Only for what isn't on screen (a lost runner, a failed action). One at a time; errors stay and carry their fix. Landings don't toast: they're in the thread. |
| **Command palette** | 560 px, fuzzy over commands, tickets, agents and workspaces. Needs-you items rank first. Shows each command's shortcut: this is where keys are taught. |
| **Sidebar item** | 28 px: icon or status glyph, label, optional faint count. Current is a neutral fill. Collapsed shows icons and glyphs, with the label as a tooltip. |
| **Status glyph** | Replaces v1's status badge and dots. Up next (ring), building (ring filling with progress), needs you (amber ring with a centre), landed (green disc and tick), failed (red disc and cross). Shape first, colour second; the word is in the tooltip. Nothing pulses. |
| **Tooltip** | After 500 ms of hover, or at once on keyboard focus. Name, then keys in faint text. |
| **Empty state** | Says what will appear and offers the one action that fills it. Loading uses static skeleton rows for lists and one faint "Connecting…" line in the pane; no spinners, no shimmer. |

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

**Focus order.** Sidebar (sidebar toggle, workspace switcher, then the items as one tab stop; arrows move inside it) → page head (filters, then actions) → page content (one tab stop for a list; J/K inside) → orchestrator pane (pane toggle, or Console's agent tabs; the thread as one stop with arrows between cards; then the composer). F6 and ⇧F6 cycle the three regions (sidebar, page, pane), as native apps do. A skip link to the page is the first stop. On load, focus starts in the page. When a dialog closes, focus goes back to the control that opened it.

### Hover and focus

- Hover changes only the background (`--bg-hover`) or a border, over 90 ms. It never shows a control that the keyboard can't reach, and never one that is the only way to act. Shortcuts are never drawn inline: they are in each control's tooltip (shown on hover after 500 ms and at once on keyboard focus) and in the palette.
- Focus is a 2 px `--focus` ring with a 2 px offset, and only for `:focus-visible`. List focus is the selected fill, so it shows without a ring and moves no content. Clicking a row does not draw a ring.
- Pressed is `--bg-pressed`. There is no scale or translate on press, which keeps it native-feeling.

### Loading and empty

| Place | Loading | Empty |
|---|---|---|
| App start | The window frame and sidebar draw at once; the page shows skeleton rows; the pane says "Connecting to studio… direct" | — |
| Lists (Board, Needs you) | Skeleton rows at real row height, never a spinner | One line on what appears here, and the one action that fills it ("Nothing needs you · Ask the orchestrator") |
| Orchestrator pane | One faint line at the end of the thread saying what it is doing ("Reading the gate log for ov-1731…"); sidebar glyphs keep the last known state, dimmed while stale | First run: three suggested asks ("Plan this week", "Start the next ticket", "What landed today?") |
| Lost runner | The runner row in the sidebar foot (C: the status bar) turns amber, an error toast with **Retry now** appears, and the page stays readable (marked stale) | — |

### Happy paths, step counts before and after

A *step* is one click, one key chord or one submitted message. Each count starts from the Board with the app already signed in. *Before* is counted on today's shell (the code and the ov-1510 captures), mouse only, since today has almost no keys. *After* is counted on direction A as drawn, by mouse and by keyboard.

| Flow | Before | After (mouse) | After (keys) | What changes |
|---|---|---|---|---|
| **Open a workspace** | **3**: open the workspace picker, choose, then pick a terminal in the sidebar to see work (switching runner also reloads the page) | **2**: the workspace switcher at the top of the sidebar, then choose | **2**: ⌘O, type and ↵ | The switcher sits at the top of the sidebar, so it is in the same place on every page. The last workspace reopens on launch (0 steps). No reloads. |
| **Talk to the orchestrator** | **4**: Orchestrator (opens the split), switch to Chat if Raw Terminal shows, click the message box, send | **2**: click the composer, send | **2**: ⌘J, type and ↵ | The pane is always there at 1100 px and wider, and opens in Chat. |
| **See what agents are doing** | **3+**: go to Plan, scroll to Agents, then open each agent's terminal from the sidebar to see its state (+1 per agent) | **0**: the sidebar's agent glyphs (C: the pane's tabs) are always visible; **1** to open an agent | **1**: ⌘2… for an agent's tab | Status moves to where you already look. |
| **Answer a question** | **3**: notice the footer count, go to Needs You, click an answer; **+2** to read Details and come back | **1**: click the answer in the question card in the pane | **2**: ⌘K, "ans" and ↵ (or J/K to the card, then 1) | Questions arrive in the conversation that caused them, with answer buttons; the recommended one is the screen's primary. Needs you stays as the list of all of them. |
| **See a landing** | **4**: Board, scroll the lanes to Done, open the ticket, open the review | **1**: the landing line in the thread, which opens its changes | **1**: E on the focused landing line | Landings post to the pane. No toast: it would repeat the thread. |

Total for the five: **17+ before → 6 by mouse, 8 by keys**, with no page reloads.

## 5 · Desktop-native notes for an Electron shell

- **Title bar.** Use `titleBarStyle: 'hiddenInset'` on macOS (traffic lights at the top of the sidebar, centred on the 48 px column heads, with 76 px reserved) and `titleBarOverlay` on Windows and Linux (native caption buttons on the right, coloured from `--bg-app`, with the overlay height set to `--page-head-h` plus `--frame-gap`). The sidebar's top row and each column head are `-webkit-app-region: drag`. Every control in them (toggles, filters, buttons) is `no-drag`, and double-clicking an empty head zooms, as in other native apps. On the web the same heads are plain headers. The mockups already reserve the traffic-light space.
- **Window and vibrancy.** The tinted `--bg-app` stands in for the window material. Optionally `vibrancy: 'sidebar'` on macOS and `backgroundMaterial: 'mica'` on Windows 11, with `--bg-app` made transparent in the desktop build only. `backgroundColor` is set to `--bg-app` so there is no white flash on open. Remember the window's size and position.
- **Scrolling.** Each region scrolls on its own (sidebar, list, thread); the window never scrolls. Use `overscroll-behavior: contain` on each, so nothing rubber-bands the whole page. Thin overlay scrollbars that show only while scrolling. The thread stays pinned to the bottom unless you scroll up, and then a "Latest ↓" pill appears (today's Latest button, restyled). Avoid `scroll-behavior: smooth` for keyboard moves, so J/K feel instant.
- **Selection.** Chrome is `user-select: none`: sidebar, headers, buttons, glyphs, tabs. Content stays selectable: messages, ticket text, ids, diffs, terminal. Today nothing sets `user-select` except one command block, so labels like "Needs You (2)" select on drag. The I-beam shows only over selectable text; chrome keeps the default arrow cursor, as native apps do, so there are no pointer hands on sidebar rows.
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

- **1100 px and wider:** sidebar (232) | one panel: page | orchestrator (456, sized to a 60–70 ch thread; resizable 360–560, remembered). Extra width goes to the page.
- **760–1099 px:** sidebar collapses to icons (48). The orchestrator becomes an overlay sheet from the right, opened with ⌘J or the pane toggle; the page keeps its width.
- **Under 760 px (phone):** the orchestrator is the home screen, as in the phone mock. A bottom bar holds Needs you / Board / Orchestrator / Terminals. The workspace switcher and search sit in the top bar. Targets are 44 px. Today's 300 px header becomes a 52 px top bar and a 64 px bottom bar.

## 7 · Build plan

Each ticket lands on its own and leaves every screen working. Only the design system, the shell and the orchestrator pane change. Every other screen gets the new look through the token mapping alone, until the owner says otherwise.

1. **Tokens and components** (`services/web/src/client`)
   - Replace `tokens.css` with this report's `tokens.css`, keeping the alias block mapped (section 3), and update `scripts/contrast.mjs` pairs to the new names.
   - Add the components as React + Base UI parts with our CSS: `Button`, `IconButton`, `Field`/`Select`, `Menu`, `ListRow`, `Tabs`, `Dialog`, `Toast`, `CommandPalette` (empty, wired to the existing commands list), `SidebarItem`, `StatusGlyph`, `Tooltip`, `EmptyState`, `Skeleton`. Icons from `lucide-static` (ISC), the subset in `src/icons.svg`.
   - Done when `shell-check.mjs` passes in both themes at 320, 768 and 1280 px, contrast passes, and the bundle stays within the asset gate.
2. **Layout shell**
   - Sidebar: traffic-light row and drag region, workspace switcher, Search (opens the palette), views, agents with status glyphs, the runner in the footer; one tab stop.
   - One panel for the page and the pane; page head at 48 px with no more than one primary on screen.
   - The three breakpoints from section 6, and a resizable pane.
   - The keyboard map from section 4: the palette at ⌘K with Alt+Shift+K kept, G-sequences, J/K lists, F6 regions, `?` help. The new bindings go in the core's `workspace_layout.rs` table so they stay rebindable.
   - Remove the in-session page reloads.
   - Done when the browser checks cover focus order, the palette, and each breakpoint in both themes; the old screens still mount through `LegacyView`; and the step counts for "Open a workspace" match section 4.
3. **Orchestrator pane**
   - Pane head with the title and the pane toggle.
   - Thread anchored to the newest message, with two new items made by the core: a question with answer buttons (the recommended one primary), and a landing line with its commit, line and check counts. Agent progress shows as the run glyph, not a card.
   - Composer with @ticket mentions and attachments; the empty and connecting states. No toasts for anything already in the thread.
   - Done when the five flows in section 4 run at the "after" step counts in a browser check, and the core tests cover the card models.
4. **Desktop shell (follow-up, after 1–3):** Electron wrapper with the title bar, menu, window state, updater and link handling from section 5. This is separate from the refresh; listed so nothing in 1–3 blocks it.

## Decisions taken without asking

- **The directions are HTML mockups, not screenshots of the running app,** per the owner's change on this ticket. The audit uses the existing ov-1510 captures instead of new ones. They are ten days old, and I checked the shell's structure and the stylesheets they show against today's code.
- **v2 keeps the owner's three directions and the recommendation,** and redoes A in full. B and C get the shared fixes plus their own (critique.md). Lucide was chosen as the open-licence icon set because it is ISC licensed, has the 2 px round-stroke style the tokens assume, and is not tied to any product's brand.
- **A is recommended** for the reasons in section 2. If the owner picks B or C, only `tokens.css` values and two layout rules change; the plan stands.
- **System fonts, not a bundled typeface,** because the brief asks for a native feel in Electron and the CSP stays simple. If the owner wants one face on every OS, a bundled open-licence variable face is a drop-in change to `--font-ui`.
- **Ctrl+K, Ctrl+J and Ctrl+O are not taken inside terminals.** The Alt+Shift layer stays as the way out of a terminal, as it is today.
- **No product code changed.** Everything is under `.claude/agent/reports/ov-1740/`.
