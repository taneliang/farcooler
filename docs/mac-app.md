# The Mac app

The iPhone and iPad app with more on show at once, and a key for everything. It has
[the app's navigation](app-navigation.md), by the same names. This page says what a Mac adds. Built so far: the
⌘K palette, ⌘J, ⌘O, ⌘[, ⌘F for the Board's search, ⌘1 to ⌘9, ⌃⌘] and ⌃⌘[, ⌃⌘1 to ⌃⌘5, the arrows, Return and Esc in
lists and on a Mac's message box (ov-2262); and the window's least size and place, rows' hover and right-click menus,
the two-finger swipe back, dropping and pasting files, and selecting text
([ov-2263](../reports/ov-2263/README.md)). What a Mac has shown of these is in [ov-2311's report](../reports/ov-2311/README.md), [ov-2323's](../reports/ov-2323/README.md) and [ov-2328's](../reports/ov-2328/README.md). Windows of their own, more than one main window and dragging a column are
not built.
[Every action](#every-action), with its key, is the table at the end, for looking things up.

- **One app.** A screen is written once, for every platform. The Mac's own parts are the
  sidebar, menu bar, keys, right-click menus and windows.
- **Building it never slows a landing.** Mac builds have their own queue.

## Your choices

1. **Does the chat stand beside the list and detail in a large window?** *You said yes on December 30, and on larger
   iPads too.* It has a column that holds nothing else, and ⇧⌘J hides it (ov-2273).
2. **May the app be offered to Macs in App Store Connect?** That is a setting on your account, and
   January 6 needs it. The native build later needs a Mac added to the app's signing. *Recommended: yes to both.*

Everything else is decided as recommended, and is yours to change.

## The window

It opens at 1280 × 800, or as you left it. The sidebar has every workspace, with what its orchestrator
is doing and how much needs you there. The one you are in is unfolded.

**Large, such as 1440 points wide.** Four columns: sidebar, list 320 (400 in a larger window), detail, chat 380. The rule is the room and not the
window's width: the chat is there when the sidebar, the list, a detail of 480 and a chat of 360 fit. With the sidebar at 232 that is
from 1392. With a wider sidebar it takes a wider window, and with the sidebar hidden a narrower one will do. [The navigation's page](app-navigation.md#the-chats-own-column) has the whole rule.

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

**Medium, from 1100 until the chat fits.** Three columns. The chat opens over the list and detail, and closes to them as they were.

**The Board with nothing opened** is a table in the room of both list and detail (ov-2357), at any of these sizes: dot, key, title, now, agent and
age from 790 wide, without the agent from 670, and without "now" under that. A row is 24 high. A ticket opens over the right-hand columns: the list is
then 320 to 400 wide with dot, title and age, and with the key too at 400. No row moves up or down, and the names of the columns stay over them
however far the list has scrolled, as do Active, Backlog and Done.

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
strip at the list's foot says what the orchestrator does. Narrower still it has one column, as on an iPhone. The least is 480.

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

**On the chat itself** the list and detail are gone, and the chat has the room beside the sidebar.

The chat beside the lists is [the navigation's own rule](app-navigation.md#the-chats-own-column), and a 13-inch iPad on its side has it
too. It is the same chat the strip opens *over* them.

## Several windows

Not built yet: there is one window, and ⌘N opens no other. Links, tapped notifications and the choice of runner have to
reach one window before there can be more, so this comes after January 6.

- **⌘N opens another main window,** with its own workspace, list, item and scroll. What you typed is shared by all.
- **A ticket, terminal or chat can have its own window:** double-click its row, or
  ⇧⌘O. It has no sidebar or list. A link in it opens in the main window last used.
- **Two windows on one terminal** both show it. The one you last typed in has the keyboard.
- **Closing a window (⌘W) ends nothing.** Agents run on the runner. Opening the app again brings its windows back.

## The menu bar

Every command is in it with its key, so Help's search finds it. What can't be done now is dimmed, not hidden.

| Menu | What it holds |
| --- | --- |
| **Far Cooler** | About, Check for Updates…, Settings… (devices, notifications, account), Sign In…, Use Your Passkey…, Sign Out…, End Every Session…, Quit |
| **File** | New Window, New Terminal…, Open in New Window, Save As…, Close Window |
| **Edit** | Undo, Cut, Copy, Paste, Select All, Copy Link, Find… |
| **View** | Show Sidebar, Next and Previous Tab and Column, text size, Full Screen |
| **Go** | Go to Anything…, Back, Chat, Show Chat Beside, Needs You, Board, Landings, Home, Plan, Next Question |
| **Workspace** | Open Workspace…, Next and Previous, each by name, Start Orchestrator…, Restart Orchestrator…, the plan's order and decisions, Runner (each one, with Rename… and Invitations…; Connect, Renew This Device's Key…, Add a Runner…) |
| **Ticket** | Answer (each answer by its words), Reply…, Start Agent…, Retry, Approve, Request Changes…, Landing (its repairs), Changes (files, hunks, comment, reviewed), Browse Files |
| **Message** | Send, Attach Files…, Ask About This Ticket, Stop, Send Again, Take Back, Remove |
| **Terminal** | Tickets on Screen, Rename…, Recover, Use Option as Meta, Close Terminal… |
| **Window**, **Help** | The Mac's own, with the open windows; Keyboard Shortcuts |

## Without the pointer

- **The first day.** Signed out, the app opens on Sign In with the focus on it, so Return presses it. Use Your
  Passkey has the focus next. Your runners appear, and Return opens the first. Nothing else is drawn until then.
  Look Around With Sample Data, under the button, opens the app over made-up lists, labelled as sample data at the top
  of the window until you sign in; signing out afterwards opens on Sign In, not the sample (ov-2302).
- **The palette (⌘K)** finds workspaces, lists, the open workspace's tickets, agents, terminals and every menu command,
  each with its key. ↑ ↓ choose, Return goes, and ⇧⌘Return opens a new window.
- **Lists.** The arrows show each item beside the list as you pass it. On the Board the first one opens over the table's right-hand
  columns, and Esc, ⌘[ or the ticket's close button gives the table back where it was.
  Return moves into the item, and ⌥⌘← comes back.
- **In a page,** Tab goes to the next link or button, starting from what is on show. The Page keys
  (Fn ↑ and Fn ↓) scroll by a screen, also while you type in a message box. ↑ ↓ scroll a little.
- **In Changes,** ↑ ↓ move a marked line instead, and the page scrolls with it. It starts at the first
  change, and ⌥⌘] and ⌥⌘↓ take it to the next file and hunk. C comments on it. ⌥⌘Return
  approves; ⌥⌘B opens the box for why not, and ⌘Return sends it back.
- **A round of questions** is G I, then 1, 2 or R for each. The next comes after each answer. A held
  key answers only once.
- **Starting work.** ⌥⌘S offers the agents, and Return starts the usual one. Start Orchestrator… in the palette does the same.
- **Terminals** get every key without ⌘: Esc, Tab, F6, all of ⌃ and all of ⌥. ⌥⌘← is the way out. ⌥
  types characters, as in Terminal, unless Use Option as Meta is on.
- **In a text box** letters and numbers only type. When a menu, the palette or the chat closes, focus goes back to where it was.

## Where keys conflict

| Key | The conflict | Decided |
| --- | --- | --- |
| Tab | Next column, or next link and button? | Next link or button, as on the web. Columns are ⌥⌘→ and ⌥⌘←, or the web's F6 |
| ⌘W | In the old app, closed a terminal | Closes the window, as on every Mac. ⌃⌘W closes a terminal, and asks first |
| ⌥⌘S | In Finder, Show Sidebar | Start Agent. The sidebar is ⌃⌘S |
| ⌘[ | On a Mac and the web, back in time. In the app, up | Up. There is no Forward. A ticket open beside its list is closed first, and the list stays. Esc does that too, but goes no further ([ov-2328](../reports/ov-2328/README.md)) |
| ⌘O | On a Mac, open a file | Open a workspace, as on the web |
| ⌘\ | The web's sidebar key, and often a password manager's | Works where it is free. The menu shows ⌃⌘S |
| ⌘K | In Terminal, clear | The palette, everywhere. ⌃L still clears |
| ⌘N | In the old app, a new worktree | A new window |
| ⌃⌘↓, ⌃⌘↑ | In the old app, the next and the previous workspace. The system's tab bar has them, and goes to the next list | The system's. It had them first in every run on a Mac, whatever the app did, so the workspaces are ⌃⌘] and ⌃⌘[ ([ov-2328](../reports/ov-2328/README.md)). ⌘1 to ⌘9 and ⌘O do the same |
| ⌘1 to ⌘9 | In a browser, tabs | Workspaces, as in the old app |
| ⇧⌘], ⇧⌘[ | In the old app, layouts | Tabs, as in Safari |
| Letters | On a Mac, typing in a list finds a row | Commands, as on the web. ⌘F finds |
| ⌥⇧K, ⌥⇧O | The web's way out of a terminal. On a Mac they type characters | Not used. ⌘K and ⌘J work there |
| Return | On iPhone, a new line. On the web, send | Sends on a Mac. On an iPad's keyboard, a new line, as now |

## What the web can do and the app can't

The numbers are [the table's](#every-action). All but the last line come to iPhone and iPad with the Mac.

- Search and run anything from one place (8).
- Use keys: lists (19), answers (23, 24), G and a letter (6, 7), Return to send (26), seeing and changing keys (59, 60).
- Paste a picture into a message (27), save a file from one (32), copy a link to a ticket (14).
- Start a terminal in any worktree (44), open one on no ticket or the orchestrator's (45), bring back lost ones (47), and see the tickets one names (48).
- Add a runner, and accept or decline an invitation (52).
- Rename a runner, invite a teammate to it, and take that back (53).
- Remove a device, app install, runner or pairing from the account (55). The app only ends keys on the runner in use.
- Sign out everywhere (62). The app signs out only itself.
- See saved copies of the account's keys (54), and let in a device (56).
- Restart a running orchestrator (57).
- Choose which agent a new orchestrator is (65). The app always starts the first one offered.
- *Stay the web's:* one Needs you for every workspace, the Brief beside the Activity, and Back in time.

**From the old Mac app,** the palette replaces the jump bar, and windows replace tiled panes. Changes by
key, files (read only) and its menus are kept. Reading by commit, Go to Line, Open in Editor and Show in Finder are not planned.

## By January 6: a day's work

The iPad app, on a Mac with Apple silicon, from TestFlight. It is the iPhone's build, so it
adds no queue. It has a window, a menu bar and two columns, but won't yet look like a Mac app.

**What isn't known:** nobody has run it on a Mac, and there is none to try before you are back. An iPad Simulator can
prove the keys, but not the install, the passkey or notifications. If one fails on the day, the
web client in Safari already does a full day's work with its own keys.

Each ticket is one review, and does its rows of the table, in brackets, on every platform. Every row is in one ticket, here or in the next part.
The first eight are the day's work. Until the rest come, the trackpad or the web does what has no key.

1. **It is offered to Macs:** the setting, the oldest macOS, and steps to install it, readable on a phone.
2. **Nothing assumes a phone.** The camera, haptics, app settings and photo picker work on a Mac or aren't offered. A passkey or notification that fails says so.
3. **One list of commands,** from the web's key map, for both clients: words, key, menu and where each works.
4. **The menu bar and keys, from that list** (17, 50, 59, 61).
5. **Signing in** (63, 64, 66): the focus on each next step, and their menu items. iPhone and iPad have the buttons today.
6. **Places by key** (1, 3, 6, 7, 9 to 11, 13, 22).
7. **Lists, pages and answers by key** (12, 19, 20, 23 to 25).
8. **Typing** (4, 26, 49), and a terminal's keys, tried one by one.
9. **The palette** (8, 51), with each command whose key is ⌘K as it is built.
10. **The sidebar and Workspaces** (2, 18), with the strip's swipe and long press. It needs the Workspaces level still to come from ov-2243.
11. **Attaching, pasting and dropping** (27).
12. **Commands on messages** (28 to 31).

## After: a real Mac app

In this order. The native build is Mac Catalyst: the iPad's code built for the Mac.
react-native-macos was five versions behind the app's React Native [on December 17](../reports/ov-1945/README.md#macos).

1. **Does Catalyst build?** On GitHub's Mac, by hand, with pictures of each screen, before more is spent.
2. **The Catalyst app, signed,** from its own queue: as a download first ([ov-2264](../reports/ov-2264/README.md)), or in TestFlight. It replaces the iPad build on your Mac, keeping your sign-in or saying that it can't.
3. **The Mac's look:** toolbar, sidebar, hover, and a Mac's sizes (58).
4. **The chat beside** (5). Built (ov-2273).
5. **Right-click menus and trackpad swipes,** from the list of commands, and the same menus by long press.
6. **A place for each window,** kept after a quit (16).
7. **A ticket, terminal or chat in its own window** (15).
8. **Terminals on no ticket** (45 to 47).
9. **New Terminal** (44).
10. **Reading changes by key** (37 to 40).
11. **Starting and deciding by key** (33 to 36).
12. **Landings and the plan by key** (41 to 43).
13. **Tickets on Screen,** and Option as Meta (48, 67).
14. **Saving files, and links to tickets** (14, 32).
15. **Find in every list** (21).
16. **Adding a runner** (52).
17. **Starting the orchestrator with the agent you choose, and restarting it** (57, 65).
18. **Settings in a window,** with a runner's devices (54, 56).
19. **Removing from the account, and signing out everywhere** (55, 62). Each asks for your passkey, as on the web.
20. **A runner's name and invitations** (53).
21. **Changing keys** (60).
22. **A walk of the table with no pointer,** by script and with VoiceOver.

## Every action

An iPad with a keyboard has the same keys. **°** marks an iPhone or iPad way that isn't in the app
today: it is built with the Mac's. Account actions are in Settings.

| # | Action | Key | Menu | Trackpad | iPhone and iPad |
| --- | --- | --- | --- | --- | --- |
| | **Getting about** | | | | |
| 1 | Open a workspace | ⌘1 to ⌘9 | Workspace, its name | Click | Tap it in Workspaces ° |
| 2 | Find one by name | ⌘O | Workspace › Open Workspace… | Workspace menu | Long press the strip ° |
| 3 | Next or previous workspace | ⌃⌘], ⌃⌘[ | Workspace › Next, Previous | Swipe the strip | Swipe the strip ° |
| 4 | The chat, and back to where you were | ⌘J | Go › Chat | Click it | Tap the strip; swipe down |
| 5 | Keep the chat beside, or hide it | ⇧⌘J | Go › Show Chat Beside | Button over the chat | The same button, on a 13-inch iPad on its side. Else no room: 4 |
| 6 | Needs you, Board, Landings, Home | G then I, B, L, H; or ⌃⌘1 to ⌃⌘4 | Go, its name | Click | Its tab |
| 7 | The Plan | G then P; or ⌃⌘5 | Go › Plan | Its row in Home | The same |
| 8 | Go to anything, run anything | ⌘K | Go › Go to Anything… | Search in the toolbar | Search button ° |
| 9 | Back (up, as in the app; from a ticket beside its list, to the list) | ⌘[ | Go › Back | Swipe, or the button | The same |
| 10 | Next or previous column | ⌥⌘→, ⌥⌘← | View › Next, Previous Column | Click in it | Tap in it |
| 11 | Next or previous link or button; use it | Tab, ⇧Tab; Return | None | Click | Tap |
| 12 | Scroll a page or chat | Page Up, Page Down, Home, End. In a terminal, with ⌘ | None | Scroll | Swipe |
| 13 | Close what is on top | Esc | None | Click outside it | Swipe it down |
| 14 | Copy a link to a ticket | ⇧⌘C | Edit › Copy Link | Right-click | ⋯ ° |
| 15 | A window of its own | ⇧⌘O | File › Open in New Window | Double-click the row | iPad: long press °. iPhone: always |
| 16 | Another main window | ⌘N | File › New Window | File menu | iPad: the system's ° |
| 17 | Close the window | ⌘W | File › Close Window | Its red button | iPad: the system's |
| 18 | Show or hide the sidebar | ⌃⌘S or ⌘\ | View › Show Sidebar | Button in the toolbar | Full-screen button ° |
| | **In a list** | | | | |
| 19 | Move, showing each beside | ↑ ↓ or J K | None | Click a row | Tap a row |
| 20 | Go into it | Return | None | Click in the detail | Tap a row |
| 21 | Find in this list | ⌘F | Edit › Find… | Its search field | Search field (Board only today) ° |
| 22 | Next or previous tab | ⇧⌘], ⇧⌘[ | View › Next, Previous Tab | Click | Tap |
| | **Answering** | | | | |
| 23 | Give an answer | 1 to 9 | Ticket › Answer | Click | Tap |
| 24 | Reply, or message the agent | R | Ticket › Reply… | Click the box | Tap the box |
| 25 | The next question | ⌃⌘N | Go › Next Question | Click its row | It comes by itself |
| | **Messages** | | | | |
| 26 | Send. A new line | Return. ⇧Return or ⌥Return | Message › Send | Click | Tap. Return |
| 27 | Attach a file or picture | ⇧⌘A; ⌘V pastes one | Message › Attach Files… | Drag it onto the box | + |
| 28 | Ask the orchestrator about this ticket | ⌥⌘J | Message › Ask About This Ticket | Right-click the ticket | Ask, in the strip |
| 29 | Stop the agent or orchestrator | ⌘. | Message › Stop | Click | Tap |
| 30 | Send again, take back or remove an unsent one | ⌘K | Message, its name | Under it | Under it |
| 31 | Open a picture | Tab, Return | None | Click | Tap |
| 32 | Save a file | ⌘S | File › Save As… | Right-click, or drag it out | Share sheet ° |
| | **A ticket's work** | | | | |
| 33 | Start an agent on it | ⌥⌘S | Ticket › Start Agent… | Its button | Its button |
| 34 | Retry it, or restart its agent | ⌥⌘R | Ticket › Retry | Its button | Its button |
| 35 | Approve what is in review | ⌥⌘Return | Ticket › Approve | Its button | Its button |
| 36 | Send it back, saying why | ⌥⌘B, then ⌘Return | Ticket › Request Changes… | Its button | Its button |
| 37 | Next or previous file, and hunk | ⌥⌘], ⌥⌘[ and ⌥⌘↓, ⌥⌘↑ | Ticket › Changes | Click; scroll | Tap; scroll |
| 38 | Next or previous line of a change | ↑ ↓ or J K | None | Click the line | Tap the line |
| 39 | Comment on that line; mark the file as reviewed | C; M | Ticket › Changes | Click the line; button | Tap the line; button |
| 40 | Browse its files | ⌥⌘F | Ticket › Browse Files | ⋯ | ⋯ |
| 41 | Repair or retry a landing | ⌘K; ⌥⌘R | Ticket › Landing | ⋯ or right-click | ⋯ |
| 42 | Move a ticket up or down in the plan | ⌥↑, ⌥↓ | Workspace › Move Up, Down | Reorder | Reorder |
| 43 | Keep a decision; edit what's next | Tab, Return | Workspace › Keep This Decision, Edit What's Next… | Its button | Its button |
| | **Terminals** | | | | |
| 44 | New terminal, or a ticket's | ⌘T | File › New Terminal… | Right-click the ticket | Home °; ⋯ ° |
| 45 | One with no ticket, or the orchestrator's | ⌘K, its name | Go › Go to Anything… | Its row in Home | The same ° |
| 46 | Rename; close | ⌘K; ⌃⌘W | Terminal | Right-click, or ⋯ | ⋯ |
| 47 | Bring back a lost one | ⌘K | Terminal › Recover | Its row in Home | The same ° |
| 48 | The tickets named on its screen | ⇧⌘K | Terminal › Tickets on Screen | Rest on a key | ⋯ ° |
| 49 | Copy; paste | ⌘C; ⌘V | Edit | Drag to select; right-click | Long press ° |
| | **The app** | | | | |
| 50 | Settings, notifications, account | ⌘, | Far Cooler › Settings… | Home | Home › Account |
| 51 | Change runner | ⌘K, its name | Workspace › Runner | Home › Account | The same |
| 52 | Add a runner; accept or decline an invitation | ⌘K | Workspace › Runner › Add a Runner… | Home › Runner | Home › Runner ° |
| 53 | Rename a runner; invite a teammate, or take that back | ⌘K | Workspace › Runner › Rename…, Invitations… | Its buttons | Home › Account ° |
| 54 | See a runner's devices and saved copies; end one | ⌘, | Far Cooler › Settings… | Its button | Home › Account (saved copies °) |
| 55 | Remove a device, app install, runner or pairing from the account | ⌘, then Tab, Return | Far Cooler › Settings… | Its button | Home › Account ° |
| 56 | Let in a new device | ⌘K | Far Cooler › Settings… | Paste its code | Scan its code ° |
| 57 | Restart the orchestrator | ⌘K | Workspace › Restart Orchestrator… | ⋯ over the chat | The same ° (today, only if stopped) |
| 58 | Larger or smaller text | ⌘+, ⌘−, ⌘0 | View | View menu | The system's text size |
| 59 | See the keys | ? or ⌘/ | Help › Keyboard Shortcuts | Help menu | iPad: hold ⌘ ° |
| 60 | Change a key | ⌘K | Help › Keyboard Shortcuts | System Settings › Keyboard | iPad: in Settings ° |
| 61 | Update; sign out | ⌘K | Far Cooler | Far Cooler menu | Home › This device; Account |
| 62 | Sign out everywhere | ⌘K | Far Cooler › End Every Session… | Its button | Home › Account ° |
| 63 | Sign in | Return, when signed out | Far Cooler › Sign In… | Its button | Home › Account |
| 64 | Use your passkey, to find your runners or find them again | Return, when there are none; else ⌘K | Far Cooler › Use Your Passkey… | Its button | Home › Account |
| 65 | Start an orchestrator, choosing its agent | ⌘K, then ↑ ↓, Return | Workspace › Start Orchestrator… | Its button in the chat, with the agents beside it | Its button; the agents beside it ° |
| 66 | Connect again; renew this device's key | Tab, Return; or ⌘K | Workspace › Runner › Connect, Renew This Device's Key… | Its button | Its button |
| 67 | Have ⌥ work as Meta in terminals | ⌘K | Terminal › Use Option as Meta | Terminal menu | In Settings, for its keyboard ° |
