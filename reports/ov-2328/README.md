# The Mac's workspace keys, and Back from a ticket (ov-2328)

**Both are fixed, and no Mac has run the changes yet.** The next `mac` run of native.yml decides.

## Why Back went to the chat

The app did it, not macOS. The walk's "one column" window is 700 × 832, and the app has two columns in any window at least 620 wide and
744 tall (`appLayoutOf` in layout.ts, a rule meant for the open iPhone Duo). With two columns:

- **⌘[** calls `back` in navigation.ts. It closed an open ticket only with one column. With two, "the list and what is open are one step",
  so it went straight to the chat.
- **Escape** was offered only with one column (`canClose` in key-actions.ts), so the app was given no command.

How sure: the code does this every time, and a test shows it. Run 53101244585 agrees: as Escape failed, the Board's list *and* the ticket's
message box were both on show. So ov-2323's two guesses, a page the system had closed and an Escape the words kept, were not the cause.
What the run didn't log is the number of columns. The next one does.

## What changed

| | Now |
| --- | --- |
| ⌘[, and the two-finger swipe | A ticket beside its list is closed and the list stays. Pressed again on the list, it goes to the chat, as before |
| Escape | Closes the ticket, and never leaves the list. In the Board's search field it is still the field's own |
| Needs you with its first question open by itself | Neither does anything, as the question would only open again. ⌘J goes to the chat |
| Next and previous workspace | ⌃⌘] and ⌃⌘[. ⌃⌘↓ and ⌃⌘↑ are the system's |
| ov-2323's code for getting before the tab bar (KeysAhead.swift), and ov-2311's (`beside`) | Gone. It did not work for the tab bar, ⌘[ reached the app without it, and Escape's fault was the one above |

Android's own Back is as it was. An iPad's keyboard has the same keys, so it changes as the Mac does.

**Not proven:** with KeysAhead.swift gone, Escape, Return and the arrows after a click on read-only text come by the menu bar alone. The walk
has checks for these.

## The walk

- **Every check is tried.** The chat's come first with 300 seconds, and the lists' have 480 of their own. They shared 240. With a made-up clock
  set by that run, the old walk leaves the chat's checks untried, and the new one tries all even if every key and click fails (about 9 minutes).
- **A launch that goes wrong is tried twice** before the checks after it are given up.
- **Each key is logged** with the command the app was given, and the page, what is opened and the columns before and after:
  `⌘[ gave back: board, ticket t-1960 opened, 2 columns → board, nothing opened, 2 columns`. A failure says its last five.
- **Four new checks** close a ticket beside its list, by each key, with and without a click on its words. The one-column checks are now at 600 wide, which has one column.

## Seen failing first, on Linux

Back and Escape: `navigation`, `mac-place` and `keys`. The workspace keys: `keys`, and `mac-chain`, which runs the app's own Keys.swift. The log and the walk: `mac-place` and `mac-hands`.

## With ov-2285

The fix is in the navigation and the keys, not in columns.tsx, so it works with either kind of column. ov-2285 also makes a Mac's window under 760 one column,
as docs/mac-app.md says. Until it lands, one of 620 to 743 wide and at least 744 tall has two.

A trial merge with it (7384812d0) conflicts in five files, and not in columns.tsx, place.ts or shell.tsx. The last three below conflict with main already.

| File | Keep |
| --- | --- |
| keys-plugin.js | ov-2285's `validate`, without the `keyCommands` line |
| test/keys.test.mjs | The same: `override func validate` in the list, no `override var keyCommands`, and this ticket's assertion |
| scripts/mac-hands.mjs | `rowMenus = async (step, where)`, with ov-2285's `two` in it |
| scripts/mac-shoot.mjs | `SECONDS` with `columns`, `note`, `chat` and `hands: 480` |
| test/mac-hands.test.mjs | Both comments |
