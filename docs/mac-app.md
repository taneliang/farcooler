# The Mac app

The app on a Mac is the iPhone and iPad app with more on show at once, and a key for
everything. It moves by [the app's navigation](app-navigation.md): the same workspaces,
chat, lists and pages, by the same names. This page says what a Mac adds. None of it is built yet.

- **One app.** A screen is written once, for every platform. The Mac's own parts are the
  sidebar, the menu bar, the keys, right-click menus and windows.
- **The pointer is never needed,** and neither is the keyboard. Every action has a key or a
  place in the palette (⌘K), and a place to click.
- **Building it never slows a landing.** Mac builds have a queue of their own, and no landing
  or required check waits for one.

## Two choices that are yours

1. **Does the chat stand beside the list and detail in a large window?** You found the
   orchestrator confusing where it took turns with details in one column. *Recommended: yes, from
   1440 points wide, in a column that holds nothing else. ⇧⌘J hides it, and it stays hidden until you press that again.* The other way is
   as on iPad: it only ever opens over them.
2. **May the app be offered to Macs in App Store Connect?** That is a setting on your account, and
   January 6 needs it. The native build after that also needs a Mac added to the app's signing. *Recommended: yes to both.*

Everything else below is decided as recommended, and is yours to change.

## The window

It opens at 1280 × 800, or as you left it. The sidebar has every workspace, with what its orchestrator
is doing and how many things need you there. Only the one you are in is unfolded, to its chat and its four lists.

**Large, from 1440 points wide.** Four columns: sidebar 220, list 320, detail, chat 380.

```text
┌───────────────────┬───────────────────────┬──────────────────────────────┬──────────────────────┐
│ ● ● ●             │ Needs you             │ ov-31 Sign-in fails   Stop ⋯ │ farcooler · Chat     │
│ farcooler       3 │───────────────────────│──────────────────────────────│──────────────────────│
│   Building ov-31  │▌ov-31 Which key?   2m │ Activity Terminal Brief      │ You: what is left?   │
│   Chat            │ ov-28 Approve      9m │ Changes                      │                      │
│ ▌ Needs you     3 │ ov-19 Review      40m │                              │ Two tickets. ov-31   │
│   Board           │                       │ Which key should it use?     │ waits for you.       │
│   Landings      1 │                       │  1  The passkey              │                      │
│   Home            │                       │  2  A new one                │ ov-31 asks you  ›    │
│ verdela         1 │                       │  R  Reply…                   │                      │
│   Idle            │                       │                              │                      │
│                   │                       │ [ Message the agent        ] │ [ Message          ] │
└───────────────────┴───────────────────────┴──────────────────────────────┴──────────────────────┘
```

**Medium, 1100 to 1439.** Three columns. The chat opens over the list and detail, and closes to them as they were.

```text
┌───────────────────┬───────────────────────┬──────────────────────────────┐
│ ● ● ●             │ Board                 │ ov-31 Sign-in fails   Stop ⋯ │
│ farcooler       3 │───────────────────────│──────────────────────────────│
│   Building ov-31  │ In progress           │ Activity Terminal Brief      │
│   Chat            │▌ov-31 Sign-in fails   │ Changes                      │
│   Needs you     3 │ ov-33 Slow list       │                              │
│ ▌ Board           │ To do                 │ $ cargo test                 │
│   Landings      1 │ ov-40 Dark icons      │ running 41 tests…            │
│   Home            │                       │                              │
│ verdela         1 │                       │ [ Message the agent        ] │
└───────────────────┴───────────────────────┴──────────────────────────────┘
```

**Small, 760 to 1099.** Two columns, as on an iPad. The sidebar slides over them (⌃⌘S), so the
strip is at the list's foot, saying what the orchestrator does. Narrower still it has one column, as on an iPhone. The least is 480.

```text
┌───────────────────────┬──────────────────────────────┐
│ ● ● ●  ▥  Board       │ ov-31 Sign-in fails   Stop ⋯ │
│───────────────────────│──────────────────────────────│
│ In progress           │ Activity Terminal Brief      │
│▌ov-31 Sign-in fails   │ Changes                      │
│ ov-33 Slow list       │                              │
│───────────────────────│                              │
│ farcooler: building › │ [ Message the agent        ] │
└───────────────────────┴──────────────────────────────┘
```

**On the chat itself** (a workspace's Chat, or as the app opens) the list and detail are gone, and the
chat has the room beside the sidebar, its lines no wider than is comfortable to read. Hide the sidebar and it
is the navigation page's Full screen.

What this changes in [the rules](app-navigation.md#rules): rule 3 says that the orchestrator is never a
column beside the lists. In a large window it is one, and that is the first choice above. It is the same chat that the strip
opens *over* them, drawn beside them where there is room. So making the window narrower changes how much shows, and nothing else.

## Several windows

- **⌘N opens another main window.** Each has its own workspace, list, item and scroll. What you
  typed is shared, so a message begun in one is in the other.
- **A ticket, a terminal or a chat can have a window of its own:** double-click its row, or
  ⇧⌘O. It has no sidebar and no list. The window it came from stays as it was.
- **Opening one that already has its own window brings that window forward,** with ⇧⌘O or a double-click.
  A plain click still shows it in the main window.
- **A link in a small window** opens in the main window last used. In a chat's window, so does
  the line of a ticket's question.
- **Two windows on one terminal** both show it. The one you last typed in has the keyboard, as with two devices today.
- **Closing a window ends nothing.** Agents run on the runner. Quitting and opening again brings back
  the windows and their places.
- **When its thing is gone,** a window says so and stays until you close it.

Tiling is the Mac's own: two windows side by side. The old app's panes and saved layouts don't come back.

## The menu bar

Every command is in it with its key, so Help's search finds it. What can't be done now is dimmed, not hidden.

| Menu | What it holds |
| --- | --- |
| **Far Cooler** | About, Check for Updates…, Settings… (runners, devices, notifications, account), Sign Out…, Quit |
| **File** | New Window, New Terminal…, Open in New Window, Save As…, Close Window |
| **Edit** | Undo, Cut, Copy, Paste, Select All, Copy Link, Find… |
| **View** | Show Sidebar, Show Chat Beside, Next and Previous Tab, Next and Previous Column, text size, Enter Full Screen |
| **Go** | Go to Anything…, Back, Chat, Needs You, Board, Landings, Home, Plan, Next Question |
| **Workspace** | Open Workspace…, Next and Previous, each workspace by name (⌘1 to ⌘9), Restart Orchestrator…, the plan's order and decisions, Runner (each one, Add a Runner…) |
| **Ticket** | Answer (each answer by its words), Reply…, Start Agent…, Retry, Approve, Request Changes…, Landing (its repairs), Changes (next file, next hunk, comment, mark as reviewed), Browse Files |
| **Message** | Send, Attach Files…, Ask About This Ticket, Stop, and for one not sent: Send Again, Take Back, Remove |
| **Terminal** | Tickets on Screen, Rename…, Recover, Use Option as Meta, Close Terminal… |
| **Window**, **Help** | The Mac's own, with the open windows; Keyboard Shortcuts |

## Every action

An iPad with a keyboard has the same keys, from the same list. **°** marks an iPhone or iPad way that isn't in the app
today: it is built with the Mac's. "Right-click" is also a two-finger click, and Control-click.

| # | Action | Key | Menu | Trackpad | iPhone and iPad |
| --- | --- | --- | --- | --- | --- |
| | **Getting about** | | | | |
| 1 | Open a workspace | ⌘1 to ⌘9 | Workspace, its name | Click it in the sidebar | Tap it in Workspaces ° (today, a menu) |
| 2 | Find one by name | ⌘O | Workspace › Open Workspace… | Workspace menu | Long press the strip ° |
| 3 | Next or previous workspace | ⌃⌘↓, ⌃⌘↑ | Workspace › Next, Previous | Swipe the strip sideways | Swipe the strip ° |
| 4 | The chat, and back to where you were | ⌘J | Go › Chat | Click Chat, or the strip | Tap the strip; swipe down |
| 5 | Keep the chat beside, or hide it | ⇧⌘J | View › Show Chat Beside | Button over the chat | No room for it: 4 |
| 6 | Needs you, Board, Landings, Home | G then I, B, L, H; or ⌃⌘1 to ⌃⌘4 | Go, its name | Click it in the sidebar | Its tab |
| 7 | The Plan | G then P; or ⌃⌘5 | Go › Plan | Its row in Home | Its row in Home |
| 8 | Go to anything, run anything | ⌘K | Go › Go to Anything… | Search in the toolbar | Search button ° |
| 9 | Back (up, as in the app) | ⌘[ | Go › Back | Swipe right, or the button | Back, or swipe from the edge |
| 10 | Next or previous column | Tab, ⇧Tab; or ⌥⌘→, ⌥⌘← | View › Next, Previous Column | Click in it | Tap in it |
| 11 | Close what is on top | Esc | None | Click outside it | Swipe it down |
| 12 | Follow a link | Tab to it, then Return | None | Click it | Tap it |
| 13 | Copy a link to a ticket | ⇧⌘C | Edit › Copy Link | Right-click | ⋯ ° |
| 14 | A window of its own | ⇧⌘O | File › Open in New Window | Double-click the row | iPad: long press °. iPhone: a page has the whole screen |
| 15 | Another main window | ⌘N | File › New Window | File menu | iPad: the system's °. iPhone has one |
| 16 | Show or hide the sidebar | ⌃⌘S or ⌘\ | View › Show Sidebar | Button in the toolbar | Workspaces; the chat's full-screen button ° |
| | **In a list** | | | | |
| 17 | Move, and show what you are on beside | ↑ ↓ or J K; Home, End, Page keys | None | Click a row | Tap a row |
| 18 | Go into it | Return | None | Click in the detail | Tap a row |
| 19 | Find in this list | ⌘F | Edit › Find… | Its search field | Board's field; the others ° |
| 20 | Next or previous tab (the Board's, a ticket's) | ⇧⌘], ⇧⌘[ | View › Next, Previous Tab | Click it | Tap it |
| | **Answering** | | | | |
| 21 | Give an answer, or open what it asks about | 1 to 9 | Ticket › Answer | Click it | Tap it |
| 22 | Reply in your own words | R | Ticket › Reply… | Click Reply | Tap Reply |
| 23 | The next question | ⌃⌘N; also comes by itself | Go › Next Question | Click its row | It comes by itself |
| | **Messages** | | | | |
| 24 | Send. A new line | Return. ⇧Return or ⌥Return | Message › Send | Click Send | Tap Send. Return |
| 25 | Attach files, or a picture | ⇧⌘A; ⌘V pastes one | Message › Attach Files… | Drag it onto the box | + |
| 26 | Ask the orchestrator about this ticket | ⌥⌘J | Message › Ask About This Ticket | Right-click the ticket | Ask, in the strip |
| 27 | Stop the agent or orchestrator | ⌘. | Message › Stop | Click Stop | Tap Stop |
| 28 | Send again, take back or remove one not sent | ⌘K | Message, its name | Under the message | Under the message |
| 29 | Open a picture | Return on its line | None | Click it | Tap it |
| 30 | Save a file | ⌘S | File › Save As… | Right-click, or drag it out | Share sheet ° |
| | **A ticket's work** | | | | |
| 31 | Start an agent on it | ⌥⌘S | Ticket › Start Agent… | Start, in Terminal | Start, in Terminal |
| 32 | Retry it, or restart its agent | ⌥⌘R | Ticket › Retry | Its button | Its button |
| 33 | Approve what is in review | ⌥⌘Return | Ticket › Approve | Approve, in Changes | Approve, in Changes |
| 34 | Send it back, saying why | ⌥⌘B, then ⌘Return | Ticket › Request Changes… | Its button, in Changes | Its button, in Changes |
| 35 | Next or previous file, and hunk | ⌥⌘], ⌥⌘[ and ⌥⌘↓, ⌥⌘↑ | Ticket › Changes | Click a file; scroll | Tap a file; scroll |
| 36 | Comment on a line; mark as reviewed | C; M | Ticket › Changes | Click the line; its button | Tap the line; its button |
| 37 | Browse its files | ⌥⌘F | Ticket › Browse Files | ⋯ | ⋯ |
| 38 | Repair or retry a landing | ⌘K; ⌥⌘R | Ticket › Landing | ⋯ or right-click | ⋯ |
| 39 | Move a ticket up or down in the plan | ⌥↑, ⌥↓ | Workspace › Move Up, Down | Reorder, then its arrows | Reorder, then its arrows |
| 40 | Keep a decision; edit what's next | Tab to it, then Return | Workspace › Keep This Decision, Edit What's Next… | Its button | Its button |
| | **Terminals** | | | | |
| 41 | New terminal, or one in a ticket's worktree | ⌘T | File › New Terminal… | Right-click the ticket | Home °; ⋯ ° |
| 42 | One with no ticket, or the orchestrator's | ⌘K, its name | Go › Go to Anything… | Its row in Home | Its row in Home ° |
| 43 | Rename; close | ⌘K; ⌃⌘W | Terminal | Right-click, or ⋯ | ⋯ |
| 44 | Bring back a lost one | ⌘K | Terminal › Recover | Its row in Home | Its row in Home ° |
| 45 | The tickets named on its screen | ⇧⌘K | Terminal › Tickets on Screen | Rest on a key | ⋯ ° |
| 46 | Copy; paste | ⌘C; ⌘V | Edit | Drag to select; right-click | Long press ° |
| | **The app** | | | | |
| 47 | Settings, notifications, account | ⌘, | Far Cooler › Settings… | Home | Home › Account |
| 48 | Change runner | ⌘K, its name | Workspace › Runner | Home › Account | Home › Account |
| 49 | Add a runner; accept an invitation | ⌘K | Workspace › Runner › Add a Runner… | Home › Runner | Home › Runner ° |
| 50 | See devices and saved copies; end one | ⌘, | Far Cooler › Settings… | Its button | Home › Account (saved copies °) |
| 51 | Let in a new device | ⌘K | Far Cooler › Settings… | Paste its code | Scan its code ° |
| 52 | Restart the orchestrator | ⌘K | Workspace › Restart Orchestrator… | ⋯ over the chat | ⋯ over the chat ° (today, only when it has stopped) |
| 53 | Larger or smaller text | ⌘+, ⌘−, ⌘0 | View | View menu | The system's text size |
| 54 | See the keys | ? or ⌘/ | Help › Keyboard Shortcuts | Help menu | iPad: hold ⌘ ° |
| 55 | Change a key | ⌘K | Help › Keyboard Shortcuts | System Settings › Keyboard | iPad: in Settings ° |
| 56 | Update; sign out | ⌘K | Far Cooler | Far Cooler menu | Home › This device; Account |

## Without the pointer

- **The palette (⌘K)** finds workspaces, lists, tickets by key or title, agents, terminals and every menu command,
  each with its key beside it. With nothing typed it has what you last opened. ↑ ↓ choose, Return goes, ⇧⌘Return
  opens in a new window, and Esc leaves everything as it was. Tickets are the open workspace's: no list crosses workspaces, here either.
- **Lists.** The arrows show each item beside the list as you pass it. It counts as read once you rest on it for a second.
  Return moves into the item and ⌥⌘← comes back.
- **A round of questions** is G I, then 1, 2 or R for each. The next comes after each answer. A held
  key answers only once, and no number answers while you type.
- **Starting and sending back.** ⌥⌘S offers the agents, with the usual one chosen, and Return starts it. In Changes,
  ⌥⌘] walks the files. ⌥⌘Return approves, or ⌥⌘B opens the box for why not, and ⌘Return sends it back.
- **Terminals.** While one has the keyboard, the app takes only keys with ⌘. Every other one is the
  terminal's: Esc, Tab, F6, all of ⌃ and all of ⌥. So bare keys such as G, J, 1 and ? do nothing there, and ⌥⌘← is the way out. ⌥
  types characters, as in Terminal, unless Use Option as Meta is on.
- **Focus is always visible,** and never lost: when a menu, the palette or the chat closes, it goes back to where it was.

## Where keys conflict

| Key | The conflict | Decided |
| --- | --- | --- |
| ⌘[ | On a Mac and on the web, back in time. In the app, up | Up, as in the app. There is no Forward, so ⌘] does nothing |
| ⌘O | On a Mac, open a file. In Mail, open in a window | Open a workspace, as on the web. ⇧⌘O is the window |
| ⌘\ | The web's sidebar key, and often a password manager's | The menu shows the Mac's ⌃⌘S. ⌘\ works where it is free |
| ⌘K | In Terminal, clear | The palette, everywhere. ⌃L still clears |
| ⌘N, ⌘T | In the old app, a new worktree and a new terminal | ⌘N is a window, as on every Mac. ⌘T stays |
| ⌘1 to ⌘9 | In a browser, tabs. In the old app, workspaces | Workspaces |
| ⇧⌘], ⇧⌘[ | In the old app, layouts, and a ticket's tabs were ⌃⌘], ⌃⌘[ | Tabs, as in Safari and Terminal, now that layouts are gone |
| Letters | On a Mac, typing in a list finds a row by name | The web's: letters are commands, and ⌘F finds |
| F6 | The web's next region. A Mac's own Focus key | Works with Fn, outside terminals. Tab and ⌥⌘→ are the ones shown |
| ⌥⇧K, ⌥⇧O, ⌥⇧J | The web's way out of a terminal. On a Mac they type characters | Not used. ⌘K, ⌘J and ⇧⌘K work in terminals |
| Return | On iPhone, a new line. On the web and in Messages on a Mac, send | Sends on a Mac. On an iPad's own keyboard, a new line, as now |

## What the web can do and the app can't

The numbers are the table's. All but the last three come to iPhone and iPad with the Mac.

- Search and run anything from one place (8). The app searches only the Board.
- Every key: moving in lists (17), answers by number and R (21, 22), G and a letter (6, 7), Return to send (24), the key map and changing keys (54, 55).
- Paste a picture into a message (25), and save a file from one (30).
- Copy a link to a ticket (13).
- Start a terminal in any worktree, or a ticket's (41).
- Open an agent or shell that is on no ticket, or the orchestrator's own terminal (42), and bring back lost terminals (44).
- See the tickets named in a terminal, and open them (45).
- Add a runner and accept an invitation to one (49), let in a device (51), and restart a running orchestrator (52).
- See the saved copies of the account's keys (50).
- *Stays the web's:* one Needs you for every runner and workspace. [Rule 1](app-navigation.md#rules) has only counts cross.
- *Stays the web's:* the Brief beside the Activity in a wide window. The Mac's width goes to the chat.
- *Stays the web's:* Back in time.

## From the old Mac app

| It had | Now |
| --- | --- |
| The jump bar | The palette. You dropped the bar on December 3 |
| Tiled panes and saved layouts | Windows |
| Changes from the keyboard | Kept, with the same keys for files and hunks (35) |
| Reading a branch commit by commit, Go to Line | Not planned. You dropped both on December 3 |
| Files | Browse Files (37), read only |
| Menus that dim what can't be done, and Next Item That Needs You | Kept, the second as Next Question (23) |
| Open in Editor, Show in Finder | Not planned: a worktree is on the runner, which is seldom this Mac |

## By January 6: a day's work

The iPad app, on a Mac with Apple silicon, from TestFlight. It is the same build as the iPhone's, so it
adds no build and no queue. It has a window, a menu bar and two columns. It won't yet look like a Mac app.

**What isn't known:** nobody has run it on a Mac, and there is none to try it on before you are back. An iPad Simulator can
prove the keys, but not TestFlight's install, the passkey or notifications on a Mac. If one fails on the day, the
web client in Safari (File › Add to Dock) already does a full day's work with its own keys.

Each is one review. The first six are the day's work. The last three come out as they are ready.

1. **It is offered to Macs.** The setting (your second choice), the oldest macOS it accepts, and the steps to install it, readable on a phone.
2. **Nothing assumes a phone.** On a Mac, the camera, haptics, app settings and photo picker each work or aren't offered. A passkey or notification that fails says so.
3. **One list of commands.** `keys.ts` becomes a list in `glacier-core`: each command's words, key, menu and where it works. The web uses it, unchanged to its users.
4. **The menu bar and keys, from that list,** by a small part of the native device module. An iPad's keyboard gets them too.
5. **Places, lists and answers by key:** 1, 3, 6, 7, 9 to 11, 17, 18, 20 to 23.
6. **Typing.** Return sends and ⇧Return is a new line on a Mac, ⌘J goes to the chat and back, and a terminal gets every key without ⌘, tried one by one on an iPad Simulator.
7. **The palette,** with workspaces, lists, tickets, agents and commands. Its button on iPhone is part of it.
8. **The sidebar** from 1100 wide. It needs Workspaces, the app's first level, which is still to come from ov-2243.
9. **Pasting and dropping** pictures and files into a message.

Until the next part the trackpad does what has no key yet, such as Start and Approve, and the web
has new terminals, agents on no ticket, and adding a runner.

## After: a real Mac app

In this order, each one review. The native build is Mac Catalyst: the iPad's code built for the Mac.
react-native-macos was five versions behind the app's React Native when last checked, [on December 17](../reports/ov-1945/README.md#macos).

1. **Does Catalyst build?** On GitHub's Mac, by hand, with pictures of each screen. It says which parts of the app don't build for it, before more is spent.
2. **The Catalyst app in TestFlight,** signed, from a queue of its own. This replaces the iPad build on your Mac, keeping your sign-in or saying that it can't.
3. **The Mac's look:** toolbar, sidebar material, pointer shapes, hover, and text and rows at a Mac's size, with its larger and smaller (53).
4. **The chat beside** from 1440 wide (5), as your first choice has it.
5. **Right-click menus and trackpad swipes,** from the list of commands. A long press on iPhone and iPad opens the same menus.
6. **A place for each window:** the navigation's state is kept by window, with New Window and coming back after a quit (15).
7. **A ticket, terminal or chat in its own window,** on iPad too (14).
8. **Terminals on no ticket:** their page, the orchestrator's, rename, close and lost ones (42 to 44).
9. **New Terminal** (41).
10. **Changes by key:** files, hunks, comments, approve and send back (33 to 37).
11. **A ticket's other commands by key:** start, retry, repairs, the plan, links (12, 31, 32, 38 to 40).
12. **Tickets on Screen,** copy and paste, and Option as Meta, in terminals (45, 46).
13. **Saving files, and links to tickets** that open the app at the right workspace (13, 30).
14. **Find in every list** (19).
15. **Runners:** add one, accept an invitation, restart the orchestrator (49, 52).
16. **Settings,** in a window on a Mac: devices, letting one in, saved copies, changing keys (47, 50, 51, 55).
17. **A walk of the table with no pointer,** by script and with VoiceOver, as `nav-walk.mjs` walks the navigation.
