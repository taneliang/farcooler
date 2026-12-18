# ov-1910: Far Cooler at its best on a tablet and an iPhone Duo

**For the owner:** pick option 1, 2 or 3. I recommend **option 1, Two-up**.
Open [options.html](options.html) to see every screen at every size, light and dark (a Light / Dark button is at the top).
This is research only. No product code changed.

## Short answer

- **"iPhone Duo" is a real phone, and Safari can see its fold, but only with two switches on.** Apple shipped it on Oct 23, 2026, with Safari 27.1. Its open screen is one panel that folds, not two screens with a hinge gap. Safari 27.1 offers the fold as a developer preview behind two feature flags that are off by default ([WebKit](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/)). So the layout has to work from width alone, and the fold can only be an extra.
- **Design for five bands of width, not for devices.** iPadOS 26 windows can be any width, and the Duo has six sizes already. The bands are under 560, 560–759, 760–1023, 1024–1279 and 1280 and up.
- **Today Glacier wastes the middle.** From 744 to 1210 wide the page is 600–820 px wide with a collapsed orchestrator or a 456 px one docked, and under 680 it draws the phone layout stretched ([§4](#4-what-today-does-at-those-widths)).
- **Option 1 puts a list and what it opened side by side** (Needs you, Board and its ticket, two terminals), and makes the orchestrator a sheet until there is room to dock it. It works from width alone, matches how the Board and ticket already live in the URL, and builds in about five review-sized tickets. Option 2 is cheaper and leaves a gap on iPads. Option 3 shows the most and changes how a URL names a page.
- **The "text appears huge" and the zoom on every input are one bug, and it is in today's CSS.** The orchestrator's message box is 13 px, and iOS zooms into any field under 16 px ([§3](#3-what-ios-safari-supports)). It is not layout work, but it decides how the layouts must be built, so it is in every option's base.

## 1. What "iPhone Duo sized" means

There is no Surface Duo here. [WebKit's Safari 27.1 post](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/) (Oct 23, 2026) says "Today iPhone Duo arrives, and with it, Safari 27.1", and lists its viewports. Xcode 27.1 has an iPhone Duo simulator in Device Hub. It runs "the same WebKit engine and the same web technologies as every other iPhone". Earlier reporting calls it the foldable iPhone: about $1,999, wider than tall when open ([9to5Mac](https://9to5mac.com/2025/12/16/iphone-fold-will-be-more-wide-than-tall-when-unfolded-per-report/), [AppleInsider](https://appleinsider.com/articles/26/04/24/iphone-fold-or-iphone-ultra-what-to-expect-from-the-folding-iphone)). I treat "iPhone Duo sized" as these sizes and postures. The owner's screenshot shows the phone layout (tab bar) with the orchestrator's box focused and a long message in it, which fits the zoom bug in §3, but a screenshot can't prove that.

## 2. Device classes and CSS widths

CSS px, upright × sideways. Safari's own window is a little shorter than the screen (its bars), so heights are the most you get.

| Class | Upright | Sideways | Source |
|---|---|---|---|
| **iPhone Duo, folded (outer screen)** | 382 × 580 (SVH; 618 large) | 594 × 368 | [WebKit 27.1](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/) table |
| **iPhone Duo, open (inner screen), one tab** | 669 × 867 | 951 × 585 | same table |
| **iPhone Duo, open, two windows side by side** | 385 × 571 each | | same table; the post doesn't say the split's proportions, and 2 × 385 is less than 951 |
| Other iPhones | 393 (16), 402 (17, 16 Pro), 420 (Air), 440 (Pro Max) | | [ios-resolution.com](https://www.ios-resolution.com/) |
| iPad mini | 744 × 1133 | 1133 × 744 | same |
| iPad 11″ (and Air 11″) | 820 × 1180 | 1180 × 820 | same |
| iPad Pro 11″ | 834 × 1210 | 1210 × 834 | same |
| iPad Air 13″ | 1024 × 1366 | 1366 × 1024 | same |
| iPad Pro 13″ | 1032 × 1376 | 1376 × 1032 | same |
| iPad split view, Slide Over, Stage Manager | any width from 320 up | | See below |

**Split view and Stage Manager: no exact numbers.** I found no authoritative table. iPadOS 26 replaced Split View and Slide Over with a redesigned windowing system, so older figures (an 11″ iPad sideways at about 590 per half, or 320–375 in Slide Over) may not hold ([Wikipedia, iPadOS 26](https://en.wikipedia.org/wiki/IPadOS_26)). Treat the width as continuous from 320. Measure on the owner's iPad with `innerWidth` before trusting any band edge to the pixel. The iPad's "More Space" and "Display Zoom" modes move the numbers too (13″: 1192 or 768 upright, per ios-resolution.com).

**Not found:** Surface Duo and Galaxy Z Fold CSS widths (Microsoft's docs give the API, not the sizes; Chrome's docs page was a 404). They aren't the owner's device, so I left them out.

### The five bands

| Band (CSS px) | What lives here | Today's name (`select/layout.ts`) |
|---|---|---|
| **A · under 560** | iPhones, the Duo folded upright (382), a third of an iPad | phone (to 680) |
| **B · 560–759** | Duo folded sideways (594 × **368**), **Duo open upright (669 × 867)**, iPad mini upright (744), half an iPad sideways | phone (to 680), then compact |
| **C · 760–1023** | iPad 11″ upright (820, 834), **Duo open sideways (951 × 585)**, a window on a 13″ iPad | compact |
| **D · 1024–1279** | iPads sideways (1133, 1180, 1210), a 13″ iPad upright (1024, 1032) | compact to 1099, rail to 1279 |
| **E · 1280 and up** | 13″ iPad sideways (1366, 1376), Stage Manager windows | full |

Two postures add to the bands, not replace them: **book** (the Duo open and half-folded, a vertical fold in the middle of the sideways screen, at about 475 of 951) and **laptop** (a horizontal fold across the middle of the upright screen, at about 433 of 867). I put the fold at the middle because that is where a screen folds; WebKit's post doesn't give the position. Both are drawn as the dashed red line in options.html.

**One more rule that isn't a width: height.** At 368 tall the phone layout's top bar and tab bar take about 100 px (48 for the bar, about 52 for the tabs). Under about 480 tall the tab bar should become the 72 px rail, as at 594 × 368 in every option.

## 3. What iOS Safari supports

Versions are what I could read. I note where I could not confirm.

| Thing | What Safari does | Source |
|---|---|---|
| **The fold, as CSS** | Media features `horizontal-viewport-segments` and `vertical-viewport-segments` (`2` when the phone is half open, `1` otherwise), and six variables `env(viewport-segment-width x y)`, `-height`, `-top`, `-left`, `-bottom`, `-right`. The two numbers are the segment's column then row, from 0 at the top left. **Developer preview in Safari 27.1, behind a feature flag**, in *Settings > Apps > Safari > Advanced > Feature Flags*, "Viewport Segments API". | [WebKit 27.1](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/), [MDN media feature](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/horizontal-viewport-segments), [MDN env()](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/env) |
| **The fold, as script** | `window.viewport.segments` (an array of `DOMRect`). Note MDN names it `Window.viewport`; Microsoft's older docs say `window.visualViewport.segments`. Use the first, and feature-test it. | WebKit 27.1, [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Viewport_Segments_API), [Microsoft](https://learn.microsoft.com/en-us/dual-screen/web/javascript-viewport-segments) |
| **Posture** | CSS `@media (device-posture: folded)` and `navigator.devicePosture.type` (`continuous`: flat, fully open or fully shut; `folded`: book or laptop) with a `change` event. **Developer preview, behind its own flag**, "Device Posture API". | WebKit 27.1, [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Device_Posture_API) |
| **Who else has it** | Edge 97 and newer on dual-screen Windows and Android devices. MDN marks both APIs "Limited availability, Experimental". I could not read the compatibility table for Chrome or Firefox. | [Microsoft](https://learn.microsoft.com/en-us/dual-screen/web/javascript-viewport-segments), MDN |
| **A hinge gap** | Not stated for the iPhone Duo. On a dual-screen device the gap is `env(viewport-segment-left 1 0) - env(viewport-segment-right 0 0)`. Read it from the variables; never hard-code it. | [Microsoft](https://learn.microsoft.com/en-us/dual-screen/web/css-viewport-segments) |
| **Content behind the outer screen's controls** | Not shipped. WebKit is "investigating", and mentions `viewport-fit="cover"` as one possibility. | WebKit 27.1 |
| **Field zoom** | Safari zooms the page into any field whose text is under 16 px, and stays zoomed. `maximum-scale=1` and `user-scalable=no` are ignored by iOS 10 and up, and MDN warns that blocking zoom harms low-vision readers (WCAG wants at least 2×). So the fix is 16 px text, not a meta tag. | [MDN viewport meta](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport); the 16 px rule is from long experience and Far Cooler's own `tokens.css`, which says "iOS zooms the page for anything under 16px" |
| **The keyboard over the page** | `interactive-widget` in the viewport meta (`resizes-visual` default, `resizes-content`, `overlays-content`), **from Safari 27.3** (Dec 14, 2026). Before that the keyboard overlays the page and `visualViewport` is the way to know. | [WebKit 27.3](https://webkit.org/blog/18661/webkit-features-for-safari-27-3/), MDN viewport meta |
| **Safe areas** | `viewport-fit=cover` plus `env(safe-area-inset-*)`. Far Cooler already uses the insets (`shell.css` tab bar and top bar) but its meta has no `viewport-fit`. I did not confirm in this run what Safari does with the insets without it. | [MDN env()](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/env), `src/client/index.html:5` |
| **Dynamic viewport units** | `dvh`, `svh`, `lvh` exist. Glacier's shell already uses `100dvh`. `dvh` isn't stable while the bars move. | [MDN length](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/length) |
| **Text inflation** | `text-size-adjust` is "Limited availability" on MDN and I could not read which browsers. `-webkit-text-size-adjust: 100%` is a cheap guard against another cause of "huge text", the page being enlarged on rotation. | [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/text-size-adjust) |

**What this means.** The fold APIs are off by default, so a person has to switch two flags on in Settings. **No layout may need them.** Use them for one thing: when `horizontal-viewport-segments: 2` is true, put the seam between two columns on the fold. Everything else follows from width and height, which are always there.

## 4. What today does at those widths

Rendered from this branch's code (base 51f3083) with ov-1751's mock content: the real frame, the real stylesheets, and the Needs you, Board, Landings and Home screens, at nine sizes, light and dark. Files are `today/<screen>-<size>-<light|dark>.png`; [options.html](options.html#today) lays them out at true scale. `src/capture-today.mjs` redraws them. The ticket page and the terminals weren't redrawn: they need the wasm core, which can't be built here (no `wasm-bindgen`). I describe them from the code, and ov-1757's captures at 1280 and phone are in [.claude/agent/reports/ov-1757](../../.claude/agent/reports/ov-1757/README.md).

| Size | Frame | Page gets | What you see |
|---|---|---|---|
| 382, 594, 669 | phone: tab bar, no sidebar, pane is the Home tab | 382 / 594 / 669 | The phone layout, stretched. At 669 the Needs you list and its open item are one column 669 wide. At 594 × 368 the bars take about 100 px of 368. |
| 744 (mini upright) | rail 72, pane **collapsed** to 48 | 616 | One column. The orchestrator is a 48 px icon. |
| 834 (iPad 11″ upright) | rail, pane collapsed | 706 | One column; items open in place; much empty width. |
| 951 (Duo sideways) | rail, pane collapsed | 823 | One 823 px column. |
| 1133 (mini sideways) | rail, pane **docked** at 456 | **597** | The page is the narrow column: 53% of the window. |
| 1210 (iPad 11″ sideways) | rail, pane docked | **674** | Same. |
| 1376 (iPad 13″ sideways) | **full sidebar** 232, pane docked | **680** | The 13″ iPad's extra width goes to the sidebar, so the page is no wider than on the 11″. |

(Measured by the script as the page's width; no screen scrolled sideways at any size.)

Findings, from the code and the pictures:

1. **The step from 951 to 1133 is a cliff.** At 951 the page has 823 px; at 1133 the pane docks and the page falls to 597. Nothing between the two uses the width well.
2. **Nothing is side by side on a tablet except page and pane.** Needs you is a list that opens an item in place. The Board and a ticket replace each other: the route holds one screen with a ticket "on top of" it (`route/route.ts`). A ticket's Brief goes beside its Activity only at **1441 and up** (`BRIEF_BESIDE_MIN`), wider than any iPad.
3. **The widths are in script, not in CSS.** `glacier/shell.css` and `glacier.css` have no `@media` rules; `select/layout.ts` picks the band from `window.innerWidth` and `Shell.tsx` and `screens/Ticket.tsx` read it. A fold-aware rule would be the first `@media` in Glacier.
4. **Terminals.** A ticket shows one terminal in its Terminal tab. Two panes side by side exist only in the old Terminals page. One login carries at most **7 live panes**, and tickets' Terminal tabs take a hidden pane's place (`panes.ts`). That cap, not width, limits "terminals side by side".
5. **Text size.** `--fs-input` becomes 16 px only under `pointer: coarse` (`tokens.css:197`), and the components that use it (`.ui-input`, `components.css`) get that. **The orchestrator's and a ticket's message box doesn't use it**: `glacier/pane.css:126` sets `font: var(--fs-body)…`, 13 px. On an iPad or the Duo, focusing it makes Safari zoom in, and it stays zoomed. That is the likeliest cause of "sometimes the text is huge" and of the zoom on every input.
6. **Touch rows.** List rows are `--row-h-list: 36px`; the touch target token is 44 px (`--touch-h`). The phone draws 48 px rows; tablets get 36.

## 5. The options

All three share one **base** that costs about one small ticket and is needed whatever you pick (see [§6](#6-what-each-option-costs-on-glacier)): the 16 px message boxes, 44 px rows under `pointer: coarse`, the height rule (rail instead of tab bar under about 480 tall), `-webkit-text-size-adjust`, and moving the band edges to the five above. Phone (A) and the Duo folded sideways (594 × 368) are the same in all three.

What shows at once:

| Band | Option 1 · Two-up | Option 2 · Orchestrator beside | Option 3 · Panels |
|---|---|---|---|
| **A** (382) | Phone, as today | same | same |
| **B** (594 × 368, 669 × 867, 744) | 594: rail + one page. **669 upright: list over item** (stacked; the laptop-posture fold at 433 falls between them). | 669: phone, stretched wider | 669: phone with a 36 px peek of the next panel and dots |
| **C** (834, 951) | rail + **list \| item**; orchestrator a sheet. At 951 the seam can sit on the fold. | rail + one column + **orchestrator docked** (340–360) | rail + list \| item, the orchestrator peeking at the edge |
| **D** (1133, 1210) | rail + list \| item + **orchestrator docked** (380) | rail + one column + orchestrator (400) | rail + list \| item \| orchestrator; a fourth panel peeks |
| **E** (1376) | rail + list \| item + orchestrator (456) | same as option 1 | same, with a terminal panel peeking |
| **Terminals** | stacked on 669 and 834, side by side from 951, two + orchestrator at 1376 | one at a time; two from 1210 | one on 834, two from 951, **three at 1376** |

### Option 1 · Two-up (recommended)

A list and the thing it opened, side by side. Needs you: the list, and the open item beside it (or under it on a tall narrow screen). Board: the list stays, and the ticket opens beside it instead of replacing it. The orchestrator is a sheet over the right-hand pane under 1180 and docks from there. Terminals: two panes, stacked or side by side by room.

- **By touch:** tap a row to open it in the item pane. Answer buttons are 40 px. The orchestrator opens from its icon in the rail (or a floating button on a phone) and closes from its ✕ or a tap on the dimmed list. I use no sideways swipe for moving between panes, because Safari keeps the left-edge swipe for Back; the two panes are both visible, so none is needed.
- **By keyboard:** every existing key stays (⌘K, G then I / B / P / L, J / K and 1–9 on Needs you, ⌘J the orchestrator, ⌘[ back, F6). F6 and ⇧F6 add two regions: list and item. Esc closes the sheet.
- **Good for the owner's day:** answer Needs you with the item in view and without opening anything; read a ticket without losing the Board.
- **Weak at:** three things at once on an 11″ iPad upright; only a sheet there.

### Option 2 · Orchestrator beside

One column of page, and the orchestrator docked beside it on every screen from 744 up, with a narrower 340–400 pane. A list opens a page by drilling in (Back to return), as today.

- **By touch:** tap to drill in; Back at the top left; the orchestrator is always there and needs no gesture.
- **By keyboard:** today's keys; F6 cycles sidebar, page, pane as it does.
- **Good for:** talking to the orchestrator while reading; the cheapest change.
- **Weak at:** an 11″ iPad upright gets a 402 px page and a 340 px pane, both cramped; no list and item together until 1376; terminals are one at a time.

### Option 3 · Panels

Each of Needs you, the item, a ticket, the orchestrator, a terminal is a panel with a minimum width (list 300, item 460, orchestrator 380, terminal 480). As many panels show as fit. The rest sit in a strip that scroll-snaps, with a peek at the edge and dots on a phone. The fold can snap the strip.

- **By touch:** swipe the strip, or tap a peek. The peeks are a visible handle.
- **By keyboard:** Alt + ← and Alt + → move the strip; F6 moves between visible panels. (I avoid ⌘1–9: Safari uses them for tabs, which I know from using it but did not look up.)
- **Good for:** a 13″ iPad with three terminals; the most for a person who lives in terminals.
- **Weak at:** the most to build, and "where am I?" is harder when some panels are off screen.

## 6. What each option costs on Glacier

In review-sized tickets (my estimate; each is one reviewable change with its walks). Glacier's widths are in `select/layout.ts` and four more files, and `test/glacier-shell.test.ts` already unit-tests the bands.

**The base (all options), about 1 ticket.** `tokens.css` (rows 44 px, `-webkit-text-size-adjust`), `pane.css:126` (16 px), `layout.ts` (the five bands and the height rule; `glacier-shell.test.ts` updated), `index.html` (no change unless `viewport-fit` is wanted). Walks `frame`, `shell` and `board-glacier` at 594 × 368, 669, 834, 951 and 1210.

| | Option 1 · Two-up | Option 2 · Beside | Option 3 · Panels |
|---|---|---|---|
| **Tickets** | **5 more**: (1) Needs you's item pane and `F6` regions; (2) Board plus ticket in one page (the route already holds both; the Board needs to stay drawn); (3) the stacked variant and the 1180 dock threshold; (4) a second terminal beside a ticket's (a `beside=` URL parameter, within the 7-pane cap); (5, optional) snap the seam to the fold with `@media (horizontal-viewport-segments: 2)`. | **2 more**: pane docked from 744 at 340–400 (`paneMode` in `layout.ts`, `Pane.tsx`), and its Home tab on a phone. | **8 to 10**: a panel strip, a route that holds an ordered list of panels, scroll-snap and focus handling, every screen as a panel, terminals as panels, the keys. |
| **Files touched** | `layout.ts`, `Shell.tsx`, `Board.tsx`, `Needs.tsx`, `Ticket.tsx`, `glacier.css`, `shell.css`, `store.ts`; the five walks above | `layout.ts`, `Shell.tsx`, `Pane.tsx`, `shell.css`, `glacier-shell.test.ts` | the shell and the route module, every screen |
| **Risk** | The Board and ticket route today shows one at a time; holding both needs care with J / K focus. | Low. | **Changes the rule that the URL holds screen, ticket, tab and agent** (`route.ts`, ARCHITECTURE.md "Where state lives"). Needs its own design review first. |
| **Needs a Safari flag?** | No (only ticket 5) | No | Optional |
| **Terminals** | 2 | 1–2 | as many as fit; the 7-pane cap still applies |

**What I'd build first under option 1:** the base, then Needs you's item pane (ticket 1), since Needs you is the first thing opened each day, then the Board and ticket (2). The terminals (4) come last because they need the most (a second pane's channel, resize handling in `terminal.ts`'s `ResizeObserver`, and the 7-pane budget).

## 7. Decisions for the owner

1. **Option 1, 2 or 3.** I recommend 1.
2. **Terminals first or last?** The owner asked for terminals side by side. Under option 1 they come last because they cost most; if they matter first, say so and I'll file them second.
3. **Will you turn on the two Safari flags on the Duo?** Only the seam-on-the-fold ticket needs them. If not, drop that ticket.
4. **Outside this ticket, from the same message:** the reconnecting banner (a quiet spinner instead) and the zoom on inputs. The zoom is in the base above; the banner is a separate ticket (its text is in `chat-copy.ts`, "Lost touch with … Reconnecting…").

## Files

| File | What |
|---|---|
| [options.html](options.html) | Today and the three options at seven sizes, light and dark |
| `today/` | Today's Needs you, Board, Plan, Landings and Home at nine sizes, light and dark; `facts.json` has each size's frame and page width |
| `options/` | Every option drawing as PNG; `manifest.json` names each |
| `src/capture-today.mjs` | Redraws `today/` from the real client (run from `services/web`) |
| `src/mock.mjs`, `src/layouts.mjs`, `src/capture-options.mjs`, `src/build.mjs` | The mock screens, each option as data, the renderer and the HTML |

Redraw: `cd services/web && npm ci && node ../../reports/ov-1910/src/capture-today.mjs --out ../../reports/ov-1910/today && node ../../reports/ov-1910/src/capture-options.mjs --out ../../reports/ov-1910/options && node ../../reports/ov-1910/src/build.mjs`.

**What wasn't checked.** No real iPhone Duo or iPad was available, so the Safari flags, the fold position and the split-view widths come from WebKit's and MDN's pages, not a device. The drawings are mocks in Glacier's tokens, not the built screens; only `today/` is the real client. The ticket page and terminals weren't rendered today (see §4).
