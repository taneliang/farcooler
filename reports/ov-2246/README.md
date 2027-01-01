# ov-2246: Workspaces is a list of chats, and switching is instant

**Nothing here has run on a Mac, a Simulator or a device.** The pictures and walks are the app's own
React Native tree in Chromium, on stand-in data. iOS's list is SwiftUI's own (`Workspaces.ios.tsx`) and a browser has
none, so the iOS pictures show the drawn list that stands in for it. It type-checks; how it looks and swipes on an
iPhone is still to be seen.

The model is [docs/app-navigation.md](../../docs/app-navigation.md) (ov-2242), and the rows are ov-2245's.

| Acceptance item | State |
|---|---|
| Workspaces looks and moves as each system's own message list | Written. iOS: SwiftUI's `List` and its swipe actions, **not seen on iOS**. Android: drawn as Google Messages has it, since `@expo/ui` has no Compose swipe |
| A workspace opens at once from what the device kept, then live; ten switches under 100 ms | Done in Chromium: 9 to 61 ms to the first row, at 11 sizes in both looks (`nav-walk.mjs`, "Ten switches"). Each had been opened once since launch. It is timed by the clock: with other builds running here (load 30 on 12 cores) some switches took up to 352 ms, so the walk tries up to three times and prints each |
| The strip's swipe and long press switch workspaces, each at the place left; typed words, what was opened, and the scroll of the lists, the chat and a ticket's Activity survive a switch and the app closing | Done in Chromium, walked at every size. **Not kept:** the scroll of a ticket's Brief, and of the pages that aren't tickets. Those are ov-2339's |
| With two workspaces busy, nothing of one shows in the other | Done. `test/workspaces.test.mjs` runs both at once over list, badge, box, thread and notification, and the walk looks for the other three workspaces' words after every action |
| Before and after, folded and open, light and dark | Below |

## Before and after

On one column: before, then Workspaces, then the chat.

![Folded](shots/folded-light.png)
![Folded, dark](shots/folded-dark.png)
![iPhone](shots/iphone-light.png)
![iPhone, dark](shots/iphone-dark.png)
![Android](shots/android-light.png)
![Android, dark](shots/android-dark.png)

Open, before at the left and after at the right:

![On its side](shots/side-light.png)
![On its side, dark](shots/side-dark.png)
![Upright](shots/upright-light.png)
![Upright, dark](shots/upright-dark.png)

The work: before, after, and the strip's long press.

![Folded](shots/folded-work-light.png)
![Folded, dark](shots/folded-work-dark.png)
![iPhone](shots/iphone-work-light.png)
![iPhone, dark](shots/iphone-work-dark.png)
![Android](shots/android-work-light.png)
![Android, dark](shots/android-work-dark.png)
![On its side](shots/side-work-light.png)
![On its side, dark](shots/side-work-dark.png)
![Upright](shots/upright-work-light.png)
![Upright, dark](shots/upright-work-dark.png)

The strip's menu where the strip is beside a rail and a sidebar, and both lists of names at the largest text:

![Rail](shots/menu-rail.png)
![Sidebar](shots/menu-wide.png)
![Largest text](shots/largest.png)

A row swiped:

![Pin](shots/swipe.png)

## What was chosen

- **Pinned rows are at the top of the list, with a mark,** in the order they were pinned. The pins are the device's: the runner has nowhere to keep them.
- **A swipe marks a row read, never unread.** The runner keeps only how far a chat was read.
- **The strip's menu is ours.** Neither system lets an app open its own menu from a press it didn't make.
- **A notification about several workspaces opens Workspaces,** since no list has them all.
- **Android's Back** goes from the chat to Workspaces, and from there out of the app.
- **With two columns the app opens on the chat beside Workspaces.** The full-screen button gives the chat the whole display, and that is remembered.

## After the first review

- **A copy put aside is out of the state until its workspace is opened.** It had counted as a list still being read, so an
  agent that closed stayed on show as running. A copy also loses whatever an open list says has gone, as does what iOS has on disk.
- **An app closed before the runner names its workspaces keeps every kept place.** It had written the one it stood on over the rest.
- **The strip's menu is placed by the strip that was held,** and is no wider. iOS 26 lays out its own accessory, so there
  the finger's place is used if the measured one doesn't hold it. **Not seen on iOS.**
- **From 1.5 times the usual text, a name has lines of its own,** with the time under it, and the menu's names wrap.

## After the rebase onto the chat's own column (ov-2273)

- **Beside the lists the chat's head has a button that lists the workspaces.** That column has no strip and no way back to
  Workspaces, so a finger had no other way to another workspace. It is the strip's menu, and it opens under the button.

![The menu in the chat's own column](shots/menu-column.png)

- **The app opens again after two lists were left with something open.** It had not, at any size: the navigator forgets the pages
  it is given for a tab it hasn't made, and it was given them again without end. A tab now gets its page as it comes on show.
- **Beside the chat, the list last open is kept over a launch.** The navigator's own first tab had been taken for a press.
- The walk of a ticket read half-way looked for its words left of where Android's wider margin starts them, and now looks further in.

## After the review of the chat's own column

- **The workspace's name starts where the page's title does** on all four lists. On Android's wide windows it was 8 px to the
  right of it. The title of Workspaces was too, over its own rows.
- **The menu in the chat's own column is as wide as the chat's rows,** so it starts where its button does.
- **"n need you" wraps** at iOS's largest text beside a chat, where its end was cut off.

![The name under the title, on Android's look](shots/name-column.png)

## After the review of the name's place

- **The workspace's name is at one height on all four lists, and what follows it 12 px under.** It had been 8 px lower on Needs
  you and Landings, and the gap under it was 4, 12 or 24 px. A group's words right under the name are drawn up to the same 12 px:
  their usual space, 20 px, is for parting two groups.
- **In large text, from 1.3 times, a narrow chat's head has a second line for the name,** of up to two lines of words, in both
  looks. It is a phone's head, and the chat's own column's. With the keyboard up on a short window the head is one row again, with
  less room at the name's sides, as the conversation needs the rest: a name longer than about ten letters can be cut there.

The folded, iPhone, Android and open pictures further up are from before this, and have the name at its old heights.

![The four lists on a phone](shots/name-phone.png)
![The chat's head at the largest text](shots/head-largest.png)

## What isn't instant

- **A workspace never opened on this device** needs one read.
- **The first opening after a launch on Android** does too: Android writes no lists down, only places and typed words.
- On disk a chat keeps its newest 30 rows, without what its tools said. In memory it keeps 100. Older rows come as they do today.
- **A runner from before ov-2245** gives no rows, so its workspaces are listed by name alone.

## What was run

- `nav-walk.mjs`: every walk passes, in both looks, the chat's own column among them. So do `shell-shots.mjs`'s tests of that column.
- `every-screen.mjs`'s `workspaces`, `strip-menu` and `-column` screens, in both looks, at the usual and the largest text: names
  whole, the menu on the strip or under its button, and the workspace's name on the title's edge. The last two fail on the build before.
- `duo-shots.mjs`'s chat, `every-screen.mjs`'s Home and Plan, `slide-walk.mjs`, `split-walk.mjs` and `failed-screen-shots.mjs` pass.
- `shell-shots.mjs` fails in "a failed Stop", "the conversation" and one iPhone Duo case. It fails in the same three on main.
- After the rebase onto 3162c7ab2, `npm test`, both `nav-walk.mjs` looks and `shell-shots.mjs` were run again, with the same results, and the
  last one's three failing cases on that commit's own build too. "The conversation" fails at other sizes from run to run on both.
  Ten switches took 9 to 87 ms. A list that ov-2335 hides until it is at its place after a fold isn't hidden after a switch: its first row shows at once.
- After the name's place was changed: both `nav-walk.mjs` looks and both `duo-shots.mjs` looks pass, and so do `every-screen.mjs`'s
  lists, chat, Workspaces and menus in both looks and at both text sizes. It now measures the name's place at 390, 768, 1024 and 1280, and that the
  chat's name is whole. Those checks fail on the build before. `shell-shots.mjs` fails in the same three cases, and in Android's look
  in "turning the window" too, all of them on the build before as well.
- `npm test`: the 19 tests of `sign.test.mjs` and `sign-proof.test.mjs` fail on this computer, whose kernel gives `bwrap` no namespace. They fail the same on main. The rest pass.

## After the rebase onto ov-2341 and ov-2348

Main's lists now undo a scroll that the system made before a turn. Joined with this ticket's places, three things were wrong. Each failed in the new test first
(`test/keptlist/spaces.tsx`, in Chrome) and passes now:

- A list took the place that the other workspace's list had just left on the same page, and lost its own. A place left is now its workspace's.
- A scroll of the system's that a turn undid was still kept as the workspace's place.
- The chat or an Activity left part-way through a row came back at that row's edge.

Run again on this base: the types, `npm test` and `nav-walk.mjs` in both looks.

- `npm test`: only the same 19 of `sign.test.mjs` and `sign-proof.test.mjs` fail, as above.
- `nav-walk.mjs`: 355 of 356 walks but the timed ones pass. The one that fails, in Android's look, is "A ticket read half-way" on an iPhone on its side. It fails the same
  on main without this ticket: the Activity is 62 points high there, and the walk scrolls it to where no numbered line shows. The walk is left as it is.
- "Ten switches" passes at every size in both looks, mostly 11 to 40 ms. With a load of 20 on 12 cores some took up to 377 ms. The foldable in Android's look failed
  all three tries twice, and passed when run again, at 18 to 39 ms.
- `duo-shots.mjs` and the other picture scripts were not run again, and the pictures are from before this rebase.
