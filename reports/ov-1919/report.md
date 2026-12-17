# ov-1919: every Glacier component alone, at each size and theme

**The runner sheet in the owner's screenshot was cut off in Safari alone.** Opening the Switch Runner select made
WebKit scroll the sheet sideways by 97 to 353 px. Chromium, where every browser check ran, laid it out right, so no
check saw it. Its story fails before the fix and passes after. The stories found eight more defects: seven are fixed
here and one is filed (ov-1928).

## What was built

- **`services/web/test/stories/`**: 17 story files, 122 stories. There is one file for each ov-1741 component and
  each Glacier sheet and dialog. Each export is one state: empty, long text, many items, loading, error, disabled,
  focus, or open. The files are in Component Story Format 3, the format Storybook reads.
- **`services/web/test/browser/stories-check.mjs`**: draws every story at 390, 768, 1024 and 1280 px, light and dark,
  in Chromium under the shell's own CSP (`shellCsp`). Each view must:
  - match its checked-in picture;
  - pass axe with nothing serious or critical;
  - have nothing cut off;
  - log no error and no policy violation.

  A story drawn over the window (dialogs, sheets, popups, toasts) is laid out in WebKit too, at each width. A story
  with `keys` gets a keyboard walk at 390 and 1280 px: Enter, then Tab, then Escape, with focus checked at each step.
- **CI** runs every story in the Web tests job. When pictures differ, CI keeps them as the `stories-pictures`
  artifact. **The landing check** passes the change (`FARCOOLER_WEB_TESTS`) to the stories check, as it already does
  for vitest. The check then runs only the story files whose bundle reads a changed path. A stylesheet, `index.html`
  or the stories' own setup runs them all. `landing-policy-test.py` covers the hand-off.
- **Accepting a change**: rerun with `--update` (and `--only` for some files), look at the pictures, and commit them.
  `services/web/README.md`, "Stories", has the commands.

## Why not Storybook (measured Dec 17)

| | Storybook 11 | This check |
| --- | --- | --- |
| New dev dependencies | `storybook`, `@storybook/react-vite`, `@storybook/addon-a11y`: 92 MB of node_modules | `axe-core`: 548 KB |
| Runs under the shell's CSP | No. Its preview page (`builder-vite/input/iframe.html`) has two inline `<script>`s, refused by `script-src` naming one file and `require-trusted-types-for 'script'` | Yes, `shellCsp` itself |
| Test runner | `@storybook/addon-vitest` wants vitest 4 or 5. `@cloudflare/vitest-pool-workers` holds this package to vitest 3. `@storybook/test-runner` has no release for 11 (its peers stop at 10) | playwright-core and esbuild, both already here |
| WebKit | Through the vitest browser provider, after the vitest move | playwright-core's WebKit, which CI already installs |

Because the stories are CSF 3, Storybook can still load these files if it is ever taken on.

## The runner sheet (the owner's screenshot)

The cause was the select's list. It is portaled into the sheet, a modal `<dialog>` that scrolls, and placed
`absolute`. WebKit counted the list into the dialog's scrollable overflow, so the dialog's `scrollWidth` grew from
518 to 619–875 px. Showing the chosen row then scrolled the dialog sideways. The fix: a select given a container
places its list `position: fixed` (Base UI's `positionMethod`), which takes it out of the dialog's flow and scroll.
`src/client/ui/field.tsx`.

`runner-sheet/SwitchOpen`, without the fix (`--only runner-sheet/SwitchOpen`):

```
FAIL runner-sheet/SwitchOpen light 768 webkit:
    cut off: dialog#runner-sheet is scrolled sideways by 97 px
    cut off: dialog#runner-sheet scrolls sideways: 619 px in 518
    cut off: header.devices-bar runs past dialog#runner-sheet's side: 52 to 522, in 124 to 644
    cut off: div#runner-picker-list[role=listbox] is drawn outside dialog#runner-sheet, which cuts it off
FAIL runner-sheet/SwitchOpen light 1024 webkit: ... scrolled sideways by 225 px
FAIL runner-sheet/SwitchOpen light 1280 webkit: ... scrolled sideways by 353 px
stories-check: 3 of 12 failed
```

With the fix, all 12 views pass.

## Everything else the stories found

| Found | Where | Done |
| --- | --- | --- |
| A button with a long label grows past its container: the page scrolled sideways to 845 px at 390 | `button/LongText`, `states/EmptyLongText` | Fixed: a button is at most its container's width, and its label ends in an ellipsis |
| A dialog's footer can't wrap, so a long primary label pushed both buttons off the dialog's left edge (−505 px) | `dialog/LongText` | Fixed: the footer wraps |
| An empty state's text runs out of its box with one long word | `states/EmptyLongText` | Fixed: `overflow-wrap: anywhere` |
| The palette with no matches is a `listbox` with no options (axe `aria-required-children`, critical) | `palette/Empty` | Fixed: no listbox role when nothing shows; "No command matches" is a status |
| A long menu opened by a click has no tab stop, so it can't be scrolled from the keyboard (axe `scrollable-region-focusable`, serious) | `menu/ManyItems` | Fixed: the menu's popup is a tab stop |
| A long tab label wraps inside the fixed-height tab row and spills out of it | `tabs/LongText` | Fixed: labels end in an ellipsis at 11rem, and tabs that still don't fit go to a second line |
| A long error toast squeezes its title to a sliver beside its action | `toast/LongText` | Fixed: the actions wrap below the title |
| The orchestrator pane's head lets a long title wrap past its fixed height | `pane/SheetLongText` | Fixed: one line with an ellipsis |
| An error toast's Retry and Dismiss are inside a box Base UI hides from screen readers until it has focus (axe `aria-hidden-focus`, serious) | `toast/Failed`, `toast/LongText` | Filed as **ov-1928**: how an error is announced is a choice, not a CSS line. The check lists it in `KNOWN` and prints it on every run |
| Glacier's own Palette (the tickets found as you type) needs Glacier's store behind its story | — | Filed as **ov-1929**. Its body, `CommandPalette`, has six stories here |

axe flags Base UI's focus guards, which are 1 px `aria-hidden` spans that pass focus on as soon as they get it. They
are excluded from axe by their attribute, and the reason is in the check's source. Everything else in the page is
checked.

## Budget and the policy

- Nothing ships: the check fails if a file under `src/` imports a story. The client's bundle has no new code, only a
  few CSS lines and three components exported for their stories (`TerminalDialog`, `RepairQuestion`, `KeyMap`). The
  Glacier budget's `--counts` check passes.
- Each story runs under `shellCsp`, with the one script and stylesheet it loads named in it, and with Trusted Types
  required. A policy violation would be logged and fail the view.
- No source file is over 1,500 lines (`scripts/file-size-budget.py`). The check itself is about 450 lines.
- The pictures: 976 PNGs, 19 MB. Most of that is the window-sized pictures of sheets and dialogs. Lossless
  recompression saved 1%, so they are kept as Chromium writes them.
- CI time: the full check took 3 min 15 s here with 4 pages at a time, and 218 s under load. The Web tests job's slowest run in the last
  five was 15.2 of its 30 minutes; three or four more minutes keeps it under the 85% rule
  (`scripts/ci-job-time-check.py`).

## The proof

One full run of the finished branch, at load average 18 to 23 on carson (other work was running too):

```
$ node test/browser/stories-check.mjs
stories-check: known: toast/Failed: axe aria-hidden-focus, filed as ov-1928
stories-check: known: toast/LongText: axe aria-hidden-focus, filed as ov-1928
stories-check: 1232 views of 122 stories in 17 files (256 of them in WebKit), and 16 keyboard walks, passed
EXIT 0 after 218 s
```

Nothing timed out, so nothing was tried twice. An earlier run, beside a second copy of itself at load average 26,
had two page loads time out at 20 s. Since then a view that times out is tried once more in a fresh window, and
each retry is printed. A defect times out both times.

Also run on the branch:

- `node test/browser/layout-check.mjs page`: frame, shell and gallery pass.
- `node test/browser/budget-check.mjs --counts`: within budget.
- vitest, narrowed to the changed components as a landing check narrows it: 11 files, 150 tests pass.
- `tsc` for both configs (the client's now includes the stories); token-lint and glacier-lint, with their
  self-tests; actionlint; `file-size-budget.py`.
- `landing-policy-test.py` (104 tests), `landing-gate-test.py`, `gate-evidence-test.py`, `rust-select-test.py`
  and `ci-concurrency-test.py`.
- The landing narrowing, given a changed `ui/viewer.tsx`: 2 of 17 files ran (viewer, and glacier-dialogs, which
  pulls in the whole `ui` index). Given `components.css`: all 17. Given `needs.ts`: runner-sheet alone.
