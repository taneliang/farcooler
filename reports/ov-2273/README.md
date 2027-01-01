# ov-2273: the chat has a column of its own in a large window

**Built, and seen in Chrome only.** No Mac or iPad has run it yet, so what is under [Not seen](#not-seen-yet) is for the next run on
Apple systems. The rule is in [the navigation's page](../../docs/app-navigation.md#the-chats-own-column).

| Window | Navigation | List | Item | Chat |
| --- | --- | --- | --- | --- |
| Mac, 1440 × 900 | 232 | 320 | 508 | **380** |
| 13-inch iPad on its side, 1376 × 1032 | 72 | 320 | 604 | **380** |
| The older 13-inch on its side, 1366 × 1024 | 72 | 320 | 594 | **380** |
| 13-inch upright or sharing, 11-inch either way, iPhone Duo | | | | over the lists |

![A Mac-sized window, light and dark](shots/mac-1440.png)
![A 13-inch iPad on its side, light and dark](shots/ipad-13-side.png)
![The older 13-inch on its side](shots/ipad-13-side-older.png)

Hidden, the strip is back, and the chat opens over everything:

![Hidden, and the chat opened over the lists](shots/mac-1440-hidden.png)

With no room, as before. At the left a ticket, and at the right the chat over the lists:

![13-inch iPad upright](shots/ipad-13-upright.png)
![13-inch iPad sharing its screen](shots/ipad-13-sharing.png)
![11-inch iPad on its side](shots/ipad-11.png)
![11-inch iPad upright](shots/ipad-11-upright.png)
![iPhone Duo on its side](shots/duo-side.png)
![iPhone Duo upright](shots/duo-upright.png)

## What was chosen

- **The rule goes by what the navigation really takes.** A Mac's sidebar made wider can take the column away, and a
  hidden one can give it. On an iPad the system's bar at the top counts as the icons would, so 1376 and not less has the room.
  Opening the iPad's sidebar puts the chat back over the lists.
- **With room for only one, the one you used last shows,** by touch or by key. Hiding always shows the lists, by the button and by ⇧⌘J alike.
- **Ask is in the chat's head** while a ticket is open, since the strip that had it is gone.
- **The choice is kept with the app's other small things on the device,** and not with the account. Until you choose, it shows.
- **The command is in the Go menu,** as the app has no View items of its own yet.

## Checks

| What | Result |
| --- | --- |
| `layout`, `navigation`, `keys`, `slide` and `shell-room` tests | Pass. Each size above is in `layout.test.mjs`, and an Android tablet's |
| `shell-shots.mjs`, "the chat's own column": 9 sizes, light and dark, in both looks | Pass: the widths above, Ask, and the typed words, the line being read and the ticket kept over turning, hiding and a restart |
| `nav-walk.mjs`: every action against the model | Pass, 1,211 actions |
| The rest of `shell-shots.mjs` | 13 fail: a failed Stop, the conversation, and the Duo's typed words. Each of the three groups fails on the commit before this one too |
| The app's whole Node suite | Only the signing tests fail, as before: this machine refuses `bwrap` a namespace |

## Not seen yet

- On a Mac: ⇧⌘J from the menu bar, a sidebar dragged wider or hidden, and resizing with the split view's columns.
- On an Android tablet: a press on the lists beside the chat. The layer's width is tested, but no tablet or emulator has run it.
- On an iPad: turning a 13-inch with the keyboard up, and the system's sidebar opened and closed.
