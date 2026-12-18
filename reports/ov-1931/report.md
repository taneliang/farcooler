# ov-1931: the phone's tab bar reaches every place (P4, P17, P16)

| Item | You saw | Fix |
| --- | --- | --- |
| P4 | Plan, the agents, the runner and Settings were only reachable through Search; the Needs you count was plain text | A fifth tab, More, opens a bottom sheet: Plan, the agents, the runner, Settings. The count is a badge on the Needs you icon. The workspace head already opens the workspace switcher, so the sheet hangs off the tab bar instead |
| P17 | The Board, Plan and Landings heads started at a different left edge from their lists | On a phone the heads share the list's edge (x = 24, glyph and heading text) |
| P16 | The selected touch tab grew to the 44 px hit area | The selected tab keeps the 28 px pill inside an invisible 44 px hit area. It is the shared `Tabs` component (`components.css`), so the Board's tabs and the ticket's Activity / Terminal / Brief / Changes tabs get it together |

## Screenshots

`shots/`, 390 wide, touch, light and dark, taken by the frame part:

- `phone-more-touch-{light,dark}-390.png`: the More sheet.
- `phone-plan-touch-{light,dark}-390.png`: Plan, reached from the sheet.
- `phone-board-touch-{light,dark}-390.png`: the Board with the 28 px pill and one left edge.

## Checks

- `layout-check.mjs page --part frame` (the walk part): by touch at 390, light and dark, it taps More, Plan, an agent and
  Settings; asserts the badge sits on the icon, the sheet's order is Plan first, then the runner ('studio'), then Settings
  last, every row is 44 px or more, the head and list share an edge, and the pill is 28 px. Passed (19 s).
  The runner row is now asserted by its real label; before, the line compared a value with itself.
- Earlier on this branch: shell, gallery, board-glacier, landings, plan, pane and needs parts, token lint, tsc and the
  glacier-shell vitest. Nothing in the code changed since.
- ticket-glacier was not run here: it needs a built wasm, and this machine has no `wasm-bindgen`. P16 on the ticket's
  tabs is carried by the shared `Tabs` rule that the frame part measures on the Board; ticket-glacier runs in CI, where
  it checks no sideways scroll on each tab at 390 and takes the ticket's Activity and Terminal shots. There are no
  touch shots of the ticket's tabs for that reason.
