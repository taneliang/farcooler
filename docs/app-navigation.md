# The app's navigation

A **workspace** is a chat with its orchestrator, and its lists are behind the chat.
You have several, as you have several chats, and they never mix.

- **Workspaces** lists the chats: each one's name, what its orchestrator does or
  last said, when, whether that is unread, and how many things need you there.
- **Chat** is the conversation with one workspace's orchestrator.
- **The lists** are that workspace's four: Needs you, Board, Landings and Home. Each says whose it is.
- **The chat's button** leads to them. It shows a list's symbol. While something needs you, that is
  Needs you's, in orange, with how many beside it, and it opens Needs you. Else it is the symbol of
  the list last open, and opens that as you left it. To a screen reader it says which: "3 need you",
  or "Board". On iPhone, iPad and Mac it is the system's glass button. On Android it says the same
  in words.

A workspace has tickets, landings, agents and questions. Each **thing** has one
page and is a row of one list. A ticket's page has its questions, activity, agent,
changes and landing, so an agent, a landing of one ticket, or a question on a
ticket opens that ticket's page.

## Rules

1. Only counts cross workspaces. No list does.
2. With room for two columns, Workspaces is beside the chat, and a list is
   beside what was opened from it. With one column, one of them shows.
3. The second column holds an item of the list at its left: in Needs you the first
   one, if you opened none. The Board with nothing opened is a table over both columns (ov-2357): a dot, the key, the title, what
   happens now, the agent and the age, as far as there is room. A ticket opens over its right-hand columns. No row moves up or
   down, the names of the columns stay, and a row has one height: 24 on a Mac, 44 on iPad and iPhone Duo, 48 on Android.
   Closed, by the button at the ticket's start, Esc or ⌘[, the table is back at the same place. Only on a display that is partly folded, where nothing may lie on
   the fold, do the Board's columns stay apart. Landings and Home say "Nothing opened", and what to choose in the list. The orchestrator never
   takes that column, and is no tab. With room for three, [it has the last column](#the-chats-own-column) to itself.
   Empty, nothing opened and failed are one part (`shared/Nothing.tsx`). A lost connection is one card, said once in a
   window (ov-2345): by the list, where one is beside what was opened or the chat. With the list hidden, by the chat in
   its own column, and with none, by what is beside the list's place. Workspaces says it only where no chat is beside it.
4. On every list, at every size, a strip has one line of what the orchestrator does or last said.
   Only beside the chat there is none.
5. A workspace keeps its level, place, item, scroll and typed words. A list has at
   most one item open.
6. A ticket's question is asked on its page. The chat has only a line that opens it.
   The orchestrator's own question is asked in the chat.
7. Back goes up: item, list, chat, Workspaces. A back arrow, and the edge swipe, only undo a
   step: from an item to its list, or from a page to the one before. The chat's arrow goes up, to Workspaces. A list has neither, folded or
   open, as the strip is the way to the chat. Android's own Back still goes from a list to the chat.
   A keyboard's ⌘[ and a Mac's swipe close what is open beside a list before they go up from the list, and Esc only closes it.
8. Folding, opening and turning change how many columns show, and nothing else.
9. From everywhere, buttons in sight lead to Workspaces, to the lists and to the chat, in [two presses at most](#the-ways-out).
   A gesture or a long press is never the only way.

The first column, a list or Workspaces, has a list's own width, and the second has
the rest. The Board with nothing opened has both. Only a display that is partly folded moves that edge: the columns then
part at the fold, or stack one over the other as a laptop does. An iPad and an
Android foldable always have the list's own width.

## The chat's own column

In a large window the chat is beside the list and the item, always last and with nothing else in its column. The
rule is the room, not the device: what the navigation takes, a list of 320, an item of at least 480 and
a chat of at least 360 all have to fit. The chat grows to 380. The list is 400 where the item keeps its 480 beside it, and the item has
the rest.

| Window | Navigation | The chat |
| --- | --- | --- |
| Mac, 1440 and up, with its sidebar | 232 | Its own column |
| 13-inch iPad on its side (1376, or 1366) | Folded to icons, 72 | Its own column |
| Android tablet on its side, 1280 and up | Icons, 72 | Its own column |
| 13-inch iPad upright, or sharing its screen | | Over the lists |
| 11-inch iPad, either way up | | Over the lists |
| iPhone Duo, open or folded | | Over the lists |

- **⇧⌘J, or the button in the chat's head,** hides the column and shows it. Each device keeps its own choice. Hidden,
  the strip is back and the chat opens over everything.
- **While it shows** there is no strip, and no button to the lists. Ask is in the chat's head while a ticket
  is open. It puts the ticket in the message box and moves nothing. Before the workspace's name is a button that
  lists the workspaces, as the strip's long press does elsewhere. One chosen shows its lists, with its chat beside them.
- **Nothing takes the other's column.** A link in the chat opens in the list and the item beside it.
- **Back stops at the list,** as the chat is on show already.
- **Resizing, turning and hiding** keep the typed words, the line being read and the opened item: it is the same
  conversation, not made again. With room for only one, the one you used last shows, by touch or by
  key. Hiding always shows the lists.
- **Partly folded,** a display keeps the chat over the lists, as the fold parts the columns.

## The ways out

| On show | To Workspaces | To the lists | To the chat |
| --- | --- | --- | --- |
| Workspaces, one column | On show | A workspace, then the chat's button if its chat shows | A workspace, then the strip if its lists show |
| Workspaces and the chat | On show | The chat's button | On show |
| The chat, one column or full screen | The arrow in its head | The chat's button | On show |
| The chat over the lists | The arrow in its head | The chat's button, or a swipe down | On show |
| The lists | The strip, then the chat's arrow | On show | The strip |
| The chat in its own column | The button before its name | On show | On show |
| The menu of the workspaces | On show | A workspace | A workspace, then the strip |

With no workspaces yet, there are no lists and no chat to go to. A sheet and a picture have their own button to close them first.

The model has this table too (`WAYS` in `navigation.ts`, ov-2366). A kind of screen without its three doesn't compile. Nor does a
chat's head or a list's foot that leaves out the button the model says (`services/native/src/wiring/ways.ts`).
`services/native/test/ways.test.mjs` goes through the model by every action, at one, two and three columns, and presses each way.

## Every action

Where the chat has its own column, the two-column side holds, but for what is said above.

| Action | One column | Two columns |
| --- | --- | --- |
| **The app opens** | The chat of the workspace you were last on. With none, Workspaces | The same chat, with Workspaces beside it unless you chose full screen |
| **A workspace** | It, as you left it: its chat, or its lists | The same |
| **Full screen** (button or swipe) | There is none | The chat alone, from now on. Again, or Back: Workspaces is beside it |
| **The chat's arrow** (none beside Workspaces or the lists) | Workspaces. From the chat over the lists too | Workspaces beside the same chat, and full screen is off |
| **The chat's button** | With something needing you, the Needs you list. Else the list or item you left; at first, Needs you | Needs you or that list, and its item beside it |
| **A row** | Its page, over the list | Its page, beside the list. On the Board, over the table's right-hand columns |
| **A tab** | That list, or the item you left open in it | That list and its item |
| **The same tab** | The list, at its top | The list goes to its top. The item stays |
| **A link** (in a chat or on a page) | The thing's page in its workspace, over its own list. An orchestrator's opens that chat | Its own list, with the page beside it. An orchestrator's opens that chat |
| **A notification** | As a link. One about several things opens their list. One about the account or the runner opens its page in Home | The same, with the list beside it |
| **The strip's tap** | The chat, over the lists | The same, over both columns |
| **Its swipe sideways** | The next workspace's lists, as you left them. After the last comes the first | The same |
| **Its long press** | The workspaces, in a menu. One chosen shows its lists, as a swipe does | The same |
| **Ask** | On a ticket: the chat over the lists, with the message starting with that ticket. Elsewhere: the strip's tap | The same |
| **Swipe down** (in the chat over the lists) | The lists, exactly as they were | The same |
| **Back** | A menu or the chat over the lists closes. Else item, list, chat, Workspaces. An arrow from an item; none on a list or on Workspaces | The same, but a list and its item are one step with no arrow, and there is no button once Workspaces is beside the chat |
| **An answer** | The next question's page. After the last, the list. On a ticket opened from elsewhere, nothing moves | The next beside the list. After the last, "Nothing opened". The same elsewhere |
| **Fold** | Already folded | What you were on: the item if you opened it, else the list; the chat, not Workspaces beside it, unless you opened the display on Workspaces and haven't used the chat since |
| **Open** | The other column joins what shows. On Workspaces that is the chat you came from, even with full screen on | Already open |
| **Turn** | As Open, if there is now room | As Fold, if there is no longer room |
| **A workspace that is gone** | Workspaces, if it was on show or a link names it | The same, with "Nothing opened" beside it |
| **A thing that is gone** | Its page stays and says so, until you go to another list, the chat or another workspace. Then it closes, and Needs you has its next question. A ticket's page opened from an agent, landing or question that is gone just stays until then. If it goes while you are elsewhere, it closes | The same |
| **Sign out** | Workspaces, empty, offering to sign in. Nothing of the account is kept | The same, with "Nothing opened" beside it |

## Names

Every repository's first workspace is called Main, so that one goes by its
**repository's name**. Any other goes by its own. Only where two would read the same
does a second line tell them apart: by repository, else by runner, else (two clones
on one runner) by ticket prefix. So Main of `farcooler` on two runners is "farcooler"
twice, with "mini" under one and "studio" under the other.

## Choices

Where the model left a case open, the simplest rule was taken.

- **The chat over the lists has the arrow to Workspaces, and not Workspaces beside it** (ov-2366), in two columns too. It is a quick
  look: it covers the lists, and a swipe down or its button has them again. With Workspaces beside it, it would look the
  same as the chat you get by going up, and where a swipe down led would be a guess. The arrow is the one it has
  everywhere else, so one rule holds at every size. Its lists are kept behind it, and the chat's button opens them.
- **Back goes up, not back in time.** A ticket opened from a landing goes back to the
  Board. The landing is still open under its tab.
- **A workspace opens as you left it,** even if that is its lists. Each launch starts
  every workspace at its chat, with its lists kept behind it.
- **The number on the chat's button** is the badge on Needs you, so the orchestrator's own question,
  asked in the chat already, isn't in it. With one column it closes an item left open in Needs you,
  to show the list.
- **The first question, shown unasked, isn't opened by you.** Folded, you see the
  list. It counts as opened once you tap it or type in it.
- **Using the chat beside Workspaces** (typing, scrolling) makes it what you are on, so a
  fold keeps it. If you had come back to Workspaces from a full screen, opened the
  display, and use the chat there, full screen is off until you choose it again.
- **The orchestrator's own question** counts in Workspaces and is no row of Needs you.
  One with nothing to answer here, such as a prompt in its terminal or a turn that failed, is a
  row like any other, as the chat has no line for it.
  A question an agent asked with no ticket may be the orchestrator's, and the app only knows
  once it has read that workspace's agents. Until then it is no row, and doesn't open by itself.
  A notification may open it before that. Once known, the chat shows instead, but only
  if you opened it and are still on it.
- **A workspace newer than the connection.** When a link or a question names a workspace the
  runner hasn't named, the runner is asked for its workspaces again. Only then is it gone.
- **A question of the runner's,** such as a sign-in, is in Needs you of each of its
  workspaces. One answer clears them all.
- **A question answered on another device** doesn't bring up the next, which would
  come under your finger.
- **The chat over the lists, the menu and a fold don't leave a page,** so one that says
  its thing is gone is still there after them. Opening the app again does leave it.
- **A question newer than the list as last read** isn't gone, only not known yet. It is
  asked, and can be answered. Only a read begun after you opened it can say it is gone.
- **A notification about several workspaces** opens Workspaces, since no list has them all.
- **The runner, the account and this device** are the same pages in every Home.
- **With no workspaces there is no Home,** so a notification about the account or the
  runner leaves you on Workspaces.
- **Only the chat has a full screen.** A ticket's changes and terminal have their column.

## The web

The web keeps its own frame for now. It has the same things and pages. It differs in this:

- Browser Back goes back in time, by address.
- A picker changes the workspace. There is no Workspaces, strip, swipe or menu.
- The orchestrator is docked beside the page in a wide window, by rules and widths of its own, and is the Home tab in a narrow one.
- Needs you is one list for every workspace and runner.
- Plan is a screen of its own, and agents are in the sidebar. The app has both in Home.

The code is `services/glacier-core/src/select/navigation.ts` and `workspace-names.ts`.
`services/native/test/navigation.test.mjs` has a test for each row above. The app moves by
it (ov-2243, ov-2246), and `services/native/scripts/nav-walk.mjs` walks the rows in the app itself, at
each size, and compares what shows with the model. [The report](../reports/ov-2246/README.md) has
Workspaces, and what no device has shown yet.
