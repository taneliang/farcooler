# Critique of the v1 mockups, and what v2 changed · ov-1746

The owner's note on v1 was "It looks quite AI lol." That's fair. v1 had sensible tokens, but it read like a template: every element was decorated, every state was said three times, and nothing on the screen was more important than anything else. v2 starts from one question: **what is this screen for?** The answer is: see what needs you and answer it, with the board for context. Everything that doesn't serve that answer was removed, or toned down until it stopped competing.

The orchestrator's ten points come first (§1–§10), each with the flaws I found under it. §11 lists flaws neither of us named in the first pass. §12 gives the rules v2 follows, §13 the measurements behind them, and §14 what I'm still unsure of.

Glacier (A) was redone from scratch. Paper (B) and Console (C) share its markup and components (`src/app.html`, `src/base.css`), so every shared fix reaches them too. Each also has its own fixes, listed below.

---

## 1 · State was said three times

| v1 flaw | v2 |
|---|---|
| A board row showed its state as a coloured dot in the group head, a coloured pill badge ("Question", "Building", "Landed") and a coloured dot next to the agent's name. | **One glyph at the left, and nothing else.** Text stays neutral: the id is faint, the title is in the body colour, the age is faint. |
| The sidebar's agent rows had a status dot *and* a word ("talking", "idle", the ticket id). | The same glyph, then the label. The state in words lives in the tooltip. |
| The orchestrator showed "working" four ways: a pulsing dot, a "Working" badge in the head, a typing indicator, and a progress bar on the event card. | It says it once, as one faint line at the end of the thread ("Reading the gate log for ov-1731…"). Progress is drawn once, as the fill of the run glyph. |

The glyph set (`.st` in `base.css`, drawn on the components page) tells states apart by **shape**, so it still works in greyscale and for colour-blind readers:

- Up next: an empty ring.
- Building: a ring filling clockwise; the fill is the progress (`--p`).
- Needs you: an amber ring with a solid centre.
- Landed: a filled green disc with a tick.
- Failed: a filled red disc with a cross.

Only the two states that call for attention or report an outcome get colour.

## 2 · The stock tells

| v1 flaw | v2 |
|---|---|
| A 3 px inset accent bar on the question card, on the focused row, on the "Recommended" box of each direction page, and on the recommended index card. | All gone. The question stands out because it is the only filled card in the thread. The focused row is a neutral fill. "Recommended" is a plain line of faint text. |
| Pill badges on rows, in the pane head and in counts (`.badge`, `.count`, `.pill`). | No pills anywhere. Counts are faint numbers beside their label ("Needs you 2"). |
| A pulsing working dot, and a three-dot typing indicator. | Nothing on screen moves on its own. Motion is kept for responses to input: hover, the palette opening. |
| Typing dots, a Working badge and a progress bar, all for the same fact. | One line (§1). |
| Tracked-caps eyebrows on the report pages ("OV-1740 · DIRECTION A"), plus uppercase, letter-spaced group labels in Paper and Console. | Removed. Report pages lead with the title; every label in every direction is sentence case at the regular size. |
| A dashed-border "Reply…" choice, and kbd numerals on each answer. | A plain ghost button. Answers are ordinary buttons in a row, and keys live in the tooltip. |
| A filled accent square holding a letter for the workspace (the generic "SaaS logo" mark). | The workspace is its name in semibold, with an up-down chevron to say it switches. |
| An avatar with initials and an email address in the sidebar foot. | Replaced by what matters on a runner: the runner itself (studio), with settings beside it. |

## 3 · Too much chrome

Every element now answers one question: would anyone miss it?

| v1 element | Fate in v2, and why |
|---|---|
| kbd hints on buttons ("New ticket C", "Start work S"), on answer choices (1, 2, R), on hovered sidebar rows (G B), on the search field (⌘K), and in the composer ("↵ send · ⇧↵ new line") | **Moved** into tooltips (`title`, drawn on the components page) and into the palette, which is where you learn shortcuts. Nothing on screen shows a key. |
| A toast for the landing that was already a card in the thread | **Removed.** Toasts are only for things that aren't on screen (a lost runner). |
| An agents strip at the top of the pane that repeated the sidebar's Agents list | **Removed** in A and B: the sidebar list is the one place. In C, agent tabs replace both the strip and the sidebar list. |
| The Chat / Terminal toggle and the ⋯ menu in a 400 px pane head | **Removed** from the pane. An agent's terminal opens from its sidebar row or from the palette. The head keeps the title and a hide-pane button. |
| Page title "Board" twice: as a breadcrumb in the title bar and as the h1 | **One.** The title bar is gone as a separate strip: traffic lights sit at the top of the sidebar, and each column's head is its own drag region. |
| A centred, browser-omnibox-style search field in the title bar | **A "Search" row in the sidebar** that opens the palette. The omnibox read as a web page, not a desktop app. |
| A runner chip with a green dot in the title bar | **The sidebar foot** names the runner. A healthy connection needs no green dot; a broken one raises a toast that carries its fix. |
| A "Tools" sidebar group (Workflow runs, Commands) | **Removed.** Commands is the palette. Runs are reachable from the palette and from Plan. "Landings" took the slot, because seeing a landing is one of the happy paths. |
| Two filled buttons in the page head (New ticket, Start work) | **One quiet ghost "New ticket".** The screen's one primary is the answer to the question. |
| The progress card for Builder's start (`bil-7`, 3 of 8 steps) | **Gone.** The run glyph on the board row carries progress. The thread keeps only events you would act on, such as a landing or a question. |

## 4 · No hierarchy or balance

v1 had three columns of equal weight: the sidebar, then two raised panels, each with a border, a shadow and a radius. They sat at 224 / 640 / 400 px, so the eye had nowhere to land.

v2 decides what the screen is for and builds the weight around it:

- **The sidebar recedes.** It sits on the window surface with no fill, no rule and faint icons.
- **The work is one surface.** The board and the orchestrator share a single white panel (in light), split by one hairline. That is the only line inside the panel.
- **The focal point is the question.** It is the only filled card in the thread and holds the only accent fill on screen (the recommended answer). It is what you see first in a squint test of the screenshot.
- **The pane is sized to its measure, not to fill space.** At 1280 the columns are 232 / 584 / 456. The thread's text column is 408 px, about 62 characters at 13 px, the comfortable 60–70 ch range. At 1440 the extra 160 px goes to the board, not the thread, so line length stays right. The board, a scanning task, gets the width.
- **The thread is anchored to the bottom**, as a real conversation is. In v1 it hung from the top and left a hole above the composer.
- **White space carries the grouping.** Board groups are 16 px apart with no rules. Thread items are 20 px apart. The sidebar's nav and Agents blocks are split by 16 px and a faint heading.

## 5 · Borders, shadows and radii stacked

| v1 | v2 |
|---|---|
| A 10 px window, with panels of radius 8 inset 8 px. Not concentric: the gap between the two curves bulged at the corners. | A 16 px window, an 8 px gutter and an 8 px panel: 16 − 8 = 8. The palette is 12 with items 8 px in at radius 4. The composer is 12 with controls 6 px in at radius 6. The dialog is 12 with its footer buttons 6 px in at radius 6. Every nest follows *inner = outer − inset*. |
| Panels had a border, a shadow and a radius. Cards inside them had another border, shadow and radius. | The panel has one edge: a hairline-strength shadow in light, a 4% white ring in dark. Thread cards are a fill with no edge. Only floating things (the palette, menus, dialogs, toasts) have a real shadow. |
| Buttons had a border and a shadow; the segmented control had a border, an inset well and a shadowed thumb; the composer had a border, a shadow and a glow on focus. | Secondary buttons are a translucent fill. Filters are text tabs, with the current one shown as a fill. The composer is a filled well, and on focus its edge becomes the focus ring. |
| Paper's current sidebar item: white, plus a shadow, plus a 1 px ring. | A fill, the same as A and C. |

## 6 · Alignment

Every left edge in A now sits on the 4 px grid. I measured this in headless Chrome rather than trusting the CSS; the table is in §13. The fixes:

- **Shared edges.** The traffic lights, the workspace name, the sidebar headings and the sidebar icons share x = 16; sidebar labels share x = 40. The board h1, the group heads and the row glyphs share x = 256. The pane title, the thread text, the question text, the composer text and the composer's first icon share x = 840.
- **The 2 px row edge.** v1's focus edge (`border-left: 2px`) pushed every row's content 2 px off its heading. It is gone.
- **The pane's 1 px border.** It pushed the whole pane 1 px right (a measured 841 in v2's first build). It is now drawn over the edge (`.orch::before`), so content stays at 840.
- **Hanging card.** The question card sits 12 px into the gutter (its padding), so its text keeps the thread's edge instead of stepping in.
- **Optical edges at the end of a row.** Ghost buttons and icon buttons there use `.flush-end`, so their glyph, not their hover box, meets the right content edge.
- **Mixed heights.** v1 had 22 / 24 / 26 / 28 / 30 / 36. v2 uses 28 for rows and controls and 36 for list rows; the palette rows are 36. The mixed paddings went too: 20 px on the page against 16 px in the pane became 24 and 24.
- **Baselines.** The board h1 (15 px) and its filter tabs (13 px) share a baseline (`align-items: baseline`), not a centre line.
- **Icon centring.** Icons are Lucide's, drawn on a 24 px grid and centred in a 16 px box. The glyphs are 14 px circles centred in the same 16 px box.

## 7 · Type

| v1 | v2 |
|---|---|
| Five sizes (11, 12, 13, 15, 20), plus 10 and 10.5 on the avatar and the phone bar. | **Three:** 12 (metadata, group heads), 13 (body, rows, buttons), 15 (page and pane titles). Mono 12 for ids. B uses 12 / 14 / 17; C uses 11.5 / 12.5 / 14. |
| Four weights: 400, 500, 600 and 700. 500 on sidebar items, buttons, badges, refs, the segmented control and the day label, so hierarchy came from weight. | **Two:** 400 for everything, 600 for headings and names (page titles, group heads, the workspace name, matched letters in the palette). |
| Proportional figures in times and counts, so the columns of ages jittered. | `tabular-nums` on times, counts and diff stats. |
| No tracking on headings. | −0.01em on the 15 px titles. |
| A thread measure of about 55 ch beside a 400 px pane with an agents strip on top. | About 62 ch (A), 60 ch (B) and 65 ch (C). |

## 8 · Colour

v1 used teal for refs in prose, the workspace mark, the progress bar, focus, the primary button, the working dot and badge, the current sidebar icon, the active palette icon, the pane-title icon, choice hover, composer focus, the send button and the phone bar's current tab. That is thirteen jobs.

v2 gives the accent three:

1. **The one primary action:** the recommended answer, the dialog's Start work, the checked checkbox.
2. **Focus:** the ring, and the composer's focus edge.
3. **Selection:** the text-selection highlight (`--accent-soft`).

Current items (the sidebar row, the board row, the filter tab, the palette item, the phone tab) are a neutral fill or the body colour. Refs are body text that underlines on hover. The send button is neutral until there is text to send. Diff counts (+212 −48) are neutral, not green and red. C's user bubble lost its accent left border, and B's lost its blue tint.

**Dark surfaces, checked by eye.** In v1 the wells (`--bg-inset`, #111418) were *darker* than the panel (#15181C). In dark that reads as a hole, not a raised card. v2 steps up and only up: window #0E1012, panel #16181B, card #1D2024, popover #1F2226. Faint text was raised to #868C95 so it clears 4.5:1 on the card (4.83). Contrast for all three directions was rechecked; faint text is 4.6–5.5:1 on every surface it sits on.

## 9 · Icons

v1 drew its own: an orchestrator "sun", a runs glyph that used a zero-radius circle as a dot, an uneven paperclip, a gear made of eight loose strokes, a ⌘-like loop for Commands, and inconsistent optical weights.

v2 uses **Lucide** (ISC licence, open), inlined as a sprite so the pages make no fetch: search, inbox, kanban, route, git-merge, git-branch, square-terminal, message-square, server, settings-2, plus, chevron-down, chevrons-up-down, check, x, at-sign, paperclip, arrow-up, panel-left, panel-right, pencil, square and ellipsis. The licence and source are noted in `src/icons.svg`.

All of them draw at 16 px from Lucide's 24 px grid with its 2 px stroke (1.33 px on screen), round caps and joins. They are faint grey, take the body colour on the current row, and never take the accent. The status glyphs (§1) are drawn to the same 16 px box and stroke weight.

## 10 · Template content

v1's content was a billing app: "Billing", bil-3…bil-10, "Invoice PDF export", INV-204-C1, agents called Builder, Reviewer and Tester, and owner@example.com.

v2 uses Far Cooler's own world, taken from the real board on this runner on Dec 7:

- **The workspace:** Far Cooler. **The runner:** studio.
- **Ticket keys and titles:** ov-1740, ov-1736, ov-1731, ov-1746, ov-1744, ov-1745, ov-1739, ov-1738, ov-1732 and ov-1702, at their real lengths. Some titles truncate in B at 14 px, which is a real finding about B, not a mock artefact.
- **Agents named by their tickets**, because Far Cooler's agents are per ticket, not roles.
- **A conversation about the overnight line and the gate,** and a landing with commit, line and check counts.
- **The question is the real one:** which direction to build on.

---

## 11 · Flaws found beyond the ten

1. **The thread hung from the top.** A conversation anchors to its newest message; the empty band above the composer looked unfinished. It is now bottom-anchored.
2. **A web-only search field** sat centred in the title bar (§3). It is now a sidebar row and the palette.
3. **The user's bubble in Paper was accent-tinted**, and in Console it had an accent left bar: the accent was being used to mean "me". Both are now neutral.
4. **v1's inset wells were darker than the panel in dark** (§8).
5. **The focused row's 2 px border** shifted its content (§6).
6. **The phone repeated the agents strip** and used 10.5 px tab labels. The phone now shows the thread, and its bar labels are 12 px with 22 px icons.
7. **The phone mock clipped a message under its top bar.** On phone width the thread starts at the newest exchange.
8. **Console's status bar** showed ⌘K and repeated the sidebar's "2 need you" counts. It now holds only the runner connection and the branch, which appear nowhere else. In C the runner row leaves the sidebar foot, so it isn't said twice.
9. **The palette's input drew the page's focus ring** inside the palette. The palette is the focus, so the ring is gone there; group labels now have room above them.
10. **Two primaries per screen** (Start work in the head, send in the composer, the accent on hover of each choice). Now there is one.
11. **Report pages repeated the tells:** an eyebrow over every title, a pill "Recommended", bordered and shadowed cards around previews, and an accent "tag" line. The pages now use the same rules as the mockups: two weights, sentence case, no boxes around previews.
12. **The components page** taught v1's habits ("every button that has a key shows it", status badges). It now draws the v2 rules, adds the status glyph and the tooltip (where shortcuts went), and shows concentric radii in the dialog and the toast.
13. **The empty state had a circled icon over the title**, the most common empty-state template. It is now just the title, one sentence and the one action.
14. **The skeleton shimmer** ran forever. Skeletons are now static fills; the layout is what says "loading".

## 12 · Rules v2 follows (and asks the build tickets to keep)

1. One state encoding per row: the glyph. Text stays neutral.
2. One accent fill per screen. Beyond that, the accent is used only for focus and selection.
3. Three type sizes and two weights. Tabular figures for anything that lines up.
4. Shortcuts live in tooltips and the palette, never inline.
5. Lines only where spacing and one surface step can't do the job. Shadows only on things that float.
6. Nested radii are concentric: inner = outer − inset.
7. Left edges land on the 4 px grid and line up with what they belong to. Check by measuring, not by eye.
8. Nothing moves on its own.
9. Every element answers "would anyone miss it?"
10. Mock content is real content.

## 13 · Measurements (A · Glacier, 1280 × 800, headless Chrome)

| Element | Left x (px) |
|---|---|
| Traffic lights, sidebar icons, workspace name, sidebar heading text | 16 |
| Sidebar labels | 40 |
| Panel | 232 (top 8, height 784, radius 8 inside a 16 px window) |
| Board h1, group heads, row glyph box | 256 |
| Row id / row title | 284 / 352 |
| Orchestrator column | 816 |
| Pane title, thread text, question text, composer text, first composer icon | 840 |
| Question card edge (hangs by its padding) | 828 |

B: sidebar 16 / 40, page 264, thread 824. C: sidebar 16 / 40, page 224, thread and tab icons 856. All are multiples of 4.

## 14 · What I'm still not sure of

- **The composer has no 3:1 edge.** It is a filled well, found by its place and its placeholder; form fields elsewhere keep `--control-edge`. If the owner or an accessibility pass wants an edge, `--composer-edge` adds one without touching the layout (B and C already set it).
- **The icon paths were transcribed by hand** from Lucide for this static mock. The tokens-and-components ticket should import `lucide-static` (or `lucide-react`) so the paths are exact.
- **The run glyph's clock-fill** is a common convention for progress. It is drawn here from scratch with CSS, but if it reads as borrowed, a ring with a short arc is the alternative.
- **Is the board or the conversation the page?** v2 sizes the pane to its measure and gives the board the rest. If the owner lives in the conversation, the other answer is a wider pane with the board as a narrow list, and the tokens allow it (`--orch-w`).
