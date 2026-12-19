# ov-2005: Needs you is one React Native screen, on the web through react-native-web

**Answer to the ticket's question: yes, react-native-web can carry a screen.**
Needs you on the web is now `services/native/src/shared/Needs.tsx`, the screen the
Android and iOS app draws. It runs through react-native-web, is within ov-1754's
budget, passes the Needs you walk unchanged (38 of 38), and is pixel-identical to the
DOM screen it replaces. Its accessibility tree is identical too. The DOM screen and the
app's separate port are deleted.

Two costs to know before porting 7 more screens:

- **CPU.** Each react-native-web element costs more than a plain element. The first
  switch to Needs you takes 52% more main-thread CPU (27 ms, against a line of 50). A
  switch back takes 30% more (15 ms, against a line of 16). That leaves 1.1 ms of
  headroom on the warm line, so a heavier screen ported the same way could cross it.
- **Lines.** Sharing didn't shrink Needs you. The one screen holds both looks and the
  web's mouse and key handling. Two screens of 691 lines became one of 579, plus 144
  lines of kits, the style sheet, types and resolution (47 + 40 + 27 + 17 + 13).

## What changed

| | Before | After |
|---|---|---|
| Web | `glacier/screens/Needs.tsx`, 407 lines of DOM | `services/native/src/shared/Needs.tsx` through react-native-web, with the web's kit `glacier/screens/needs-kit.tsx` (47): `VirtualList`, the sprite's status glyph, the skeleton |
| Android, iOS | `screens/NativeNeeds.tsx` (203), `ReplySheet.tsx` (50), and the web screen again in a DOM component (`dom/GlacierNeeds.tsx`, 31) | The same shared screen, with the app's kit `screens/needs-kit.tsx` (40): a `FlatList`, a dot, a spinner. A reply is written inline, as on the web, not in a form sheet |

How it is built (also in `services/web/src/client/ARCHITECTURE.md`, "Screens shared with the native app"):

- **One tree.** Store, selectors, actions, words, the held open item, refusals, and the
  keys (J / K, 1–9, R, Enter, Esc) are written once. On the web each element carries
  the classes `glacier.css` already draws (through react-native-web's `$$css` style)
  and its `data-` attributes. So the page is drawn by the web's stylesheets, and the
  walk's selectors still match. Natively each element takes the theme (`theme.ts`,
  generated from `tokens.css`, now at `src/shared/theme.ts`).
- **The kit.** What can't be one component is the platform's, handed in as props: the
  list, the status glyph and the loading state. The web keeps `VirtualList`, because
  `FlatList` has no `listbox`, no `aria-activedescendant`, and none of its J / K model.
- **The strict style policy.** react-native-web writes its CSS into a `<style>`
  element. The page's `style-src` names only the build's stylesheet and refuses it.
  Measured first: none of its rules applied, and the page logged a CSP violation.
  `glacier/components/rnw/sheet.ts` hands it a constructed stylesheet instead, which
  `style-src` doesn't govern, with every rule in `@layer rnw`. So the app's CSS always
  wins, and the policy is unchanged. `glacier.css` then reverts react-native-web's
  element resets (flex column, the system font in black) inside `.g-rn`.
- **Resolution.** The web imports the screen as `@farcooler/screens/<file>`. Every web
  bundler is mapped:
  - tsconfig `paths` for tsc and esbuild;
  - `scripts/glacier-core.mjs` for Vite and vitest;
  - `src/shared/tsconfig.json`, so that esbuild resolves the screen's own `react` and
    `react-native` from `services/web`.
  
  Workerd's vitest pool pre-bundles react-native-web, whose helpers are CommonJS.
  `glacier-lint` lets only the screens layer import it. The landing gate's walk, test
  and reach lists, and `web.yml` / `perf.yml`, now count `services/native/src/shared/`
  as web.

## Bundle size and first paint, against ov-1754's budget

**Bundle.** `scripts/build.mjs`, canary, built from HEAD and from this change. Both
builds used the same stub `fc-web` glue, so the wasm and its glue are equal and the
delta is exact.

| | Before | After | Delta |
|---|---|---|---|
| `app.js`, minified | 1,487,867 B | 1,572,108 B | +84,241 B (+5.7%) |
| `app.js`, brotli | 377,418 B | 400,754 B | **+23,336 B (+6.2%)** |
| `app.css`, brotli | 25,296 B | 25,441 B | +145 B |
| size gate (plan-763, 5.5 MB brotli for all of dist/) | 465,681 B | 489,160 B | within |

ov-1754's budget has no bytes line for code. Its 64 KB is a screen's first page of
data.

**ov-1754's own check.** `budget-check.mjs --runs 5`, every timing judged, on both trees:
all 39 lines within budget on both, and no line moved beyond run-to-run noise (heap
11.6 → 12.1 MB, DOM nodes 544 → 545). Its harness draws the Board and the thread, not
Needs you, so it can't see this screen.

**Needs you, held to the budget's screen-switch lines.** Probe:
[`needs-paint.mjs`](needs-paint.mjs). It runs the walk's frame harness and reads
main-thread CPU (CDP `ThreadTime`, as `budget-check` does). Each timing comes after a
GC, as `budget-check` times a switch. Medians of 15 fresh pages per side, interleaved,
over two runs (Carson, load 12 to 14):

| | Before | After | Delta | Budget line |
|---|---|---|---|---|
| Page boot to ready (CPU) | 121.2 / 121.5 ms | 129.5 / 135.6 ms | **+8.3 / +14.1 ms** | none (not a screen switch) |
| First switch to Needs you, cold (CPU) | 18.0 / 17.8 ms | 27.4 / 27.1 ms | **+9.4 / +9.3 ms (+52%)** | ≤ 50 ms: within |
| The same, wall clock | 51 / 50 ms | 60 / 63 ms | +9 / +13 ms | ≤ 250 ms: within |
| Switch back, data held (CPU) | 11.4 / 11.1 ms | 14.8 / 14.9 ms | **+3.4 / +3.8 ms (+30%)** | ≤ 16 ms: within, 1.1 ms to spare |
| JS heap after GC | 6.3 MB | 7.0 MB | +0.7 MB | ≤ 60 MB: within |
| DOM nodes | 1,291 | 1,294 | +3 | ≤ 5,000: within |

Timed without a GC first, the switch back read 17.0 and 17.5 ms in two earlier runs. A
CPU profile put 3.2 ms of that in a collection of garbage left by the steps before.
`budget-check` collects first for exactly that reason (ov-1842), so the table follows
its method.

**Where the time goes.** This is a sampled profile of the switch, unminified, 7 pages,
JS only. On the first switch, react-native-web's own code takes 4.9 ms. react-dom takes
2.6 ms more than before, because every element is now a component with its own hooks.
On a switch back, react-native-web takes 1.2 ms. No tuning was tried. Ways to tune, if
a later screen needs it:

- draw a hot row's leaves as plain elements on the web;
- hand react-native-web a sheet that drops the rules the reset reverts anyway.

## Keyboard and screen reader

- **The walk, unchanged:** `walk-needs-you.mjs page --part needs`, 38 of 38. That covers
  J / K, 1–9, R, Enter and Esc, a held key, the list taking the focus on load and from
  G I, the sidebar or the palette, the double-click guard, refusals, arrivals, and
  the phone's 48 px rows. Also `walk-needs-you.mjs count`, `layout-check.mjs page`
  `--part frame` and `--part shell` (focus order, pickers, contrast, both themes), and
  `walk-chat.mjs page --part pane`: all pass.
- **The accessibility tree**, as Playwright's ARIA snapshot of the section: identical
  before and after. That held with an item open and with a reply being written, and
  the focus was the same in both: the `listbox`, then the reply's textbox.
  Some elements carry explicit roles their tag already has (`<section role="region">`,
  `<h1 role="heading">`, `<p role="paragraph">`, `<button role="button">`). A button's
  label is a `<div>` where it was a `<span>`. Neither changes what a screen reader hears.
- **Tooltips** (the number on each answer, the list's keys) are set on the element,
  since react-native-web has no `title` prop.

## The design review

Screenshots from the walk (`--shots`), before and after, compared pixel by pixel at
1280 px and on a phone, light and dark: **0 pixels differ** in all four.

## Checks run

| Check | Result |
|---|---|
| `walk-needs-you.mjs page --part needs` and `count` | 38 of 38; 3 of 3 |
| `layout-check.mjs page --part frame`, `--part shell`; `walk-chat.mjs page --part pane` | pass |
| `budget-check.mjs --runs 5`, both trees | within budget on all lines |
| web vitest, workerd: all of it | 67 files, 780 tests pass |
| web vitest, host (`vitest.needs.config.ts`) | 5 files, 76 tests pass |
| `tsc -p tsconfig.client.json`, `tsc -p tsconfig.json` (web) | clean |
| `npm run typecheck` (native, against React Native 0.88's types) | clean |
| `npm test` (native) | 13 pass, 3 skipped (as before) |
| `lint:tokens`, `glacier-lint` and its self-test, `copy-lint.py` | pass |
| `landing-policy-test.py`, `ci-changes.py --self-test` | pass |

## Not verified here

- **app.canary.farcooler.com.** It shows the new screen once this lands and `web.yml`
  deploys. The canary build was made and measured here, but not served: the wasm
  module was a stub.
- **The walks on a fake daemon or a real runner** (`runners`, `tabs`, `idle`). They
  need the wasm build; CI runs them.
- **The app on a device or emulator.** The native screen is type-checked against React
  Native's types and its unit tests pass, but it wasn't drawn on Android or iOS here.
  `android-walk.sh` and `core-walk.sh` no longer open the removed `web-needs` route.

## Follow-ups

- **Lint the shared folder.** `glacier-lint` doesn't read `services/native/src/shared`.
  It should hold the shared screens to the screens layer's rules (imports, no
  module-level state), with `react-native` allowed.
- **Keys on a hardware keyboard.** iPad and Mac keys for the native list: the web's
  key map is web-only for now.
