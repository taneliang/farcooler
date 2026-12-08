# ov-1741: the design system's tokens and components

## What is where

| Piece | Where |
|---|---|
| Tokens, light and dark | `services/web/src/client/tokens.css` |
| Token lint (part of `npm test`) | `services/web/scripts/token-lint.mjs` |
| Components | `services/web/src/client/ui/`, `components.css` |
| Icon sprite | `services/web/scripts/sprite.mjs` writes `src/client/icons/sprite.svg` |
| Gallery page and its checks (in CI) | `services/web/test/browser/gallery-check.mjs` |

On screens today: the sidebar and header use `Button`, `Select`, `SidebarItem`
and `Icon`. Views built as plain DOM get the same button and field looks from
`components.css`. `Menu`, `Tabs`, `Dialog`, `Toast`, `CommandPalette` and
`Tooltip` are in the gallery only; no screen uses them yet.

## Screenshots

- `gallery/`: the gallery at 1280 and 390 px, light and dark, plus the open
  menu, dialog, palette, tooltip and toast.
- `before-after/<group>/`: one image per screen state, before (`6e7f20a86`) on
  the left and after on the right. Each has the widest light and dark shots and
  the narrowest light one, where the check draws them.

| Group | Screens |
|---|---|
| `screens` | dialogs and states: add runner, banners, changes, commands, compare, connect, devices, enroll, join, saved copies, sign out, start work, status |
| `shell` | Terminals, Board, Needs You, Plan |
| `work`, `board`, `ticket`, `split` | terminals, new terminal, restart, board, ticket card and list, split panes |
| `chat`, `needs`, `plan`, `workflow`, `engine` | those views |
| `connect`, `account` | connecting a runner, account |
| `review` | files and changes |
| `pages` | the Worker's own pages: sign in, not available, sign-in failed, unreachable |

The images are drawn from fixtures in headless Chromium on Linux, then scaled to
720 px a side and cut to 128 colors. Safari and real phones were not checked.

`capture.sh OUT LOGS` (run in `services/web`) redraws most groups. It needs the
wasm module and the `*_view_bin` examples built under `$FARCOOLER_SCRATCH`.
`review` needs `review-check.mjs` and the `web_review_browser_bridge` test.

## Contrast changes from ov-1740's values

`shell-audit.mjs` measures these.

| Token | Was | Now |
|---|---|---|
| light `--text-faint` | `#5F6670` | `#5A616B` (4.38:1 on a selected row) |
| light `--control-edge` | `#848B96` | `#818893` (2.98:1) |
| dark `--text-faint` | `#868C95` | `#8F959E` (ov-1751's finding) |
