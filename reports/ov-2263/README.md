# The Mac's window, pointer and trackpad (ov-2263)

**Nothing Swift here has been compiled or run.** There is no Mac and no Swift compiler on the build machine, so the next
`mac` run of native.yml is the first proof that it builds, and no run clicks, drags or drops anything.

## What it does

| Acceptance | How |
| --- | --- |
| One window, any size, remembers its place | 480 × 500 and up (docs/mac-app.md's least width, which covers 700 × 500). 1280 × 800 at first, then as left. |
| Closing and reopening loses nothing | It writes down the workspace, the list, the row open in it (so a question keeps its ask), the tab, and what is behind a chat. Drafts were kept already. Scroll positions, and what other lists and workspaces had open, are not kept. |
| No second window | The app declares no support for several, so ⌘N opens none. |
| Hover and right-click | Rows of every list: Open, a ticket's Terminal, Changes and Brief, Copy Key and Title. |
| Two-finger swipe back | Not over anything that can still scroll that way, nor over a web page (terminal, changes). |
| Mac scroll bars | Catalyst's own; the app hides none. |
| Drop and paste | Files and pictures, on any message box that takes attachments. HEIC and TIFF go as JPEG. |
| Selectable text | Messages, replies, tables, questions' words and blocks, tool output, notes and diff lines are read-only text views. Words with a link in them stay text. |
| Sizes | List rows are 28 at least, with 4 above and below. |

## Taken out, for later tickets

- Windows of their own, and more than one main window. A link from outside, a tapped notification and the choice of
  runner reach every window that is open, so they have to be sent to one first.
- Dragging the line between the columns. It comes with the system's split view (ov-2285).
- Answering and starting work from a menu: the menu opens the page that does.

## To try on a Mac

1. It builds. `requestGeometryUpdate` puts the window where it was, after a close and after a quit.
2. ⌘W and then the Dock icon bring the window back where it was, and ⌘N does nothing.
3. A right-click opens the menu and doesn't also press the row.
4. A two-finger swipe goes back, and doesn't over a wide table.
5. Read-only text views take their words' size in bubbles and tables.
6. After clicking or selecting words, the arrows, J and K, 1 to 9, R, G and a letter, Esc and Return still act, and ⌘C
   copies what is selected. The words keep the keyboard; Keys.swift counts only a text view that can be edited as typing.
7. A file copied in Finder pastes with ⌘V. A file dropped on the box is attached and not written in as its name, and
   selected words still drag into it.

The iPhone and iPad app has new native files too, so they need a new build before they take updates.
