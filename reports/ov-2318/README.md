# ov-2318: a denser Mac app, and what the iPad and the open Duo take from it

**Recommended: the list is a table. With nothing opened it fills the window. Opening a row covers the table's right-hand columns with
the ticket, and no row moves up or down.** The same rule works on the Mac, the iPad and the open Duo. The narrow iPhone doesn't change.

On the Mac at 1280 wide, with the same sample data:

| | Now | Proposed |
|---|---|---|
| Facts in view on the Board | 41 | 153 |
| Tickets in view on the Board | 18 | 26 |
| What a Board row says | Title, age | Key, title, what it does or waits for, agent and model, age |
| Half the window, with nothing opened | Blank | The rest of the table |
| Chat | 17 lines of "ov-1887 asks…", with the conversation scrolled away above them | The conversation, with the 28 questions beside it |

![The Board on the Mac, now and proposed](shots/mac-1280-board.jpg)

**To decide:** the first four tickets [below](#the-tickets) fit before Jan 6 only if they are built on the columns the app has today, with
ov-2285 (Apple's split view) after them on the Mac. I recommend that. ov-2285 isn't merged, and whether its split view can show one list
full width and then beside a ticket hasn't been tried.

## The design

### What a row shows at each width

One row is one line on the Mac. The width of the list decides its columns, whatever the device. Columns join in this order:

| The list is | Where | Board | Needs you | Landings |
|---|---|---|---|---|
| 320 | Duo, ticket open | Dot, title on up to two lines, age | The same, with the question | The same |
| 400 to 440 | Mac, ticket open | Dot, **key**, title, age | Dot, key, question, age | Dot, key, title, time |
| 400 | iPad, ticket open | As the Mac, on two lines: title, then key and **what it does now** | Question, then key and ticket | Title, then key and state |
| 867 | Duo, nothing open | Dot, key, title, **now**, age | Dot, key, question, ticket, age | Dot, key, title, state, reviews, time |
| 1060 and up | Mac and iPad, nothing open | All of those, and **agent and model** | All, and who asks | All, and the commit |

- **"Now"** is one short line in the words the Plan already uses: "Builder · step 2 of 4, writing tests", "Waits on you: allow a command",
  "Starts when ov-1955 lands", "Failed: conflicts with main".
- The dot fills as the steps go, as on Needs you today.
- The **branch** isn't a column. It is long and mostly repeats the key and title. It is under the ticket's title, and in the tooltip on the Mac.
- A draft's row says the ticket it is for, "Draft: Board: a menu on each row". Now 24 rows say "Approve the draft for ticket 1900?" with only the number changing.
- On the Mac rows are 24 high, not 28, on one plain surface. The cards go. Group heads stay, with their counts.

### What keeps the rows in place

The row you press is still under the pointer or finger when its ticket opens, and the next one is where you saw it. That takes this:

- **The names of the columns stay** over the list, for the columns still in view. They cost one row beside a ticket: 24 on the Mac, 44 on the iPad and Duo.
- **A row has one height, open or not:** 24 on the Mac, 44 on the iPad and Duo. There the second line fits in the same 44. By [Apple's line
  heights](https://developer.apple.com/design/human-interface-guidelines/typography) at the usual text size, the iPad's title and small line are 22 and 18, and the Duo's two lines of title are 20 each, at 15 points instead of 17.
- **With larger text** two lines need more than 44. The table's rows then take that height too, and have room to spare.

What does change is across the row: the right-hand columns are covered, and on the iPad and Duo the title moves left, to where the key was.
`src/shots.mjs` compares the drawn table with the drawn list beside a ticket, at all four sizes, and fails if a row is higher, lower or taller in one.
None is, of the Board's 34 rows and the 28 of Needs you. Landings uses the same list, but no opened landing is drawn.

### What fills the detail before anything is opened

Nothing has to: the table is there. "Nothing opened" goes from the Board and Landings.

**Needs you keeps opening its first question**, as now, because answering is what that screen is for. Closing the question gives the table.

Pressing a column's name sorts by it, a second press turns it round, and a third goes back to the groups. Sorted, the table is one list
without groups ([picture](shots/mac-1280-board-proposed-sorted.jpg)).

### The sidebar

| From the top | Holds |
|---|---|
| The workspace on show | Its name, and what its orchestrator does now. Under it: Chat, Needs you, Board, Landings and Home, with counts |
| Other workspaces | Name, what is going on there, and how many things need you. A press goes there |

Only counts cross workspaces, as `docs/app-navigation.md` says. Lists never combine.

**While the sidebar shows, the strip goes**, as in `docs/mac-app.md`'s sketches: the sidebar already says what the orchestrator does. It comes back when the sidebar is hidden. The Duo keeps its strip.

### The toolbar

| Where | Holds |
|---|---|
| Over the sidebar | Hide the sidebar |
| Over the list | Title with its counts under it. On the Board: Active, Backlog, Done. Search at the right, when the list has the room |
| Over the ticket | Title, with key, agent, model, branch and start under it. Stop, ⋯, and Chat |

### What you can do without opening

| | How | Where |
|---|---|---|
| Answer 24 drafts at once | Select them with ⇧-click, ⌘-click or ⇧↓, then **Approve 24**. Only an answer they all share is offered, and each goes to the runner by itself, so one that fails stays and says why | Mac. iPad and Duo through Select |
| Act on one row | Point at it: its age gives way to one button, such as Approve, Start Agent or Retry. Only where the row already says the whole question, so never for a permission | Mac |
| See the rest of a ticket | Hold the pointer on a row: branch, step, and for how long | Mac |
| Everything else | Right-click, and the keys in `docs/mac-app.md`. Both are there already and don't change | Mac |

![Several drafts selected](shots/mac-1280-needs-proposed-several.jpg)
![The table on Needs you, with the pointer on a draft](shots/mac-1280-needs-proposed-closed.jpg)
![The pointer held on a Board row](shots/mac-1280-board-proposed-hover.jpg)

### The chat

- **1440 and wider:** it is a column beside the ticket (ov-2273), and Chat in the sidebar puts the cursor in its box.
- **Mac at 1280, and iPad:** it has the window beside the sidebar, which stays. The questions have a column of their own.
- **Duo, and the 380 column:** the questions fold into one card with the three newest. A question is still answered on its ticket.

### What each device takes

| | Mac | iPad | Duo open | Narrow iPhone |
|---|---|---|---|---|
| Table with nothing opened | Yes | Yes | Yes, with fewer columns | No |
| Row height, with a ticket open or not | 24 | 44 | 44 | As now |
| Smallest touch target | Pointer | 44 | 44 | 44 |
| Sidebar with workspaces | Yes | Yes | No. Its bar stays the system's | No |
| Several rows at once | ⇧, ⌘ and keys | Select | Select | No |
| Hover button, tooltip, toolbar, right-click | Yes | No | No | No |
| Questions folded in the chat | Column or card | Column | Card | No |

### No alternative is close enough to draw

The other way is Mail's usual one: a list of fixed width, with the first item always open. It fills the window too. But on the Board and
Landings it opens something you didn't ask for, and its narrow list still has no room for what a ticket is waiting for. Mail itself
offers the table as [Use Column Layout](https://support.apple.com/guide/mail/mlhlc18e666f/mac).

## Measured

One script counts both sides by the same rule ([`src/shots.mjs`](src/shots.mjs)). Only what is in view counts.

- A **fact** is one thing said of a ticket, question, landing, agent or workspace. Names of controls, groups and columns don't count.
- A **row** is a line of a list or of a ticket's activity.
- An **action** is anything else you can press. A column's name is one, as it sorts.
- **At 1728 the chat's own column isn't counted.** It is in every proposed picture of that width, but it is ov-2273's, planned before this. The
  density is still over the whole window, so it comes out a little low. The Chat row there is that column alone.

| Screen | | Facts | Rows | Actions | Facts per 100,000 square points |
|---|---|---|---|---|---|
| Mac, 1280 × 800 | Needs you | 74 → **140** | 25 → **41** | 16 → **25** | 7.2 → **13.7** |
| Mac, 1280 × 800 | Board | 41 → **153** | 18 → **26** | 10 → **19** | 4.0 → **14.9** |
| Mac, 1280 × 800 | Landings | 44 → **156** | 16 → **24** | 6 → **17** | 4.3 → **15.2** |
| Mac, 1280 × 800 | A ticket | 69 → **136** | 23 → **39** | 20 → **27** | 6.7 → **13.3** |
| Mac, 1280 × 800 | Chat | 18 → **82** | 17 → **28** | 3 → **14** | 1.8 → **8.0** |
| Mac, 1728 × 1050 | Needs you | 103 → **156** | 37 → **48** | 16 → **24** | 5.7 → **8.6** |
| Mac, 1728 × 1050 | Board | 57 → **185** | 26 → **34** | 10 → **18** | 3.1 → **10.2** |
| Mac, 1728 × 1050 | Landings | 60 → **179** | 24 → **28** | 6 → **16** | 3.3 → **9.9** |
| Mac, 1728 × 1050 | A ticket | 100 → **176** | 36 → **54** | 20 → **26** | 5.5 → **9.7** |
| Mac, 1728 × 1050 | Chat, its column alone | 24 → **23** | 23 → **4** | 3 → **5** | 1.3 → **1.3** |
| iPad 13-inch on its side | Needs you | 62 → **125** | 19 → **29** | 16 → **24** | 4.4 → **8.8** |
| iPad 13-inch on its side | Board | 28 → **120** | 12 → **18** | 10 → **19** | 2.0 → **8.5** |
| iPad 13-inch on its side | Landings | 35 → **110** | 12 → **16** | 6 → **17** | 2.5 → **7.7** |
| iPad 13-inch on its side | A ticket | 56 → **130** | 17 → **28** | 20 → **26** | 3.9 → **9.2** |
| iPad 13-inch on its side | Chat | 17 → **106** | 16 → **20** | 3 → **14** | 1.2 → **7.5** |
| Duo open, on its side | Needs you | 33 → **48** | 7 → **15** | 16 → **19** | 5.2 → **7.5** |
| Duo open, on its side | Board | 17 → **54** | 6 → **10** | 10 → **14** | 2.7 → **8.5** |
| Duo open, on its side | Landings | 22 → **48** | 5 → **8** | 6 → **12** | 3.5 → **7.5** |
| Duo open, on its side | A ticket | 32 → **47** | 6 → **15** | 20 → **20** | 5.0 → **7.4** |
| Duo open, on its side | Chat | 11 → **21** | 10 → **4** | 3 → **5** | 1.7 → **3.3** |

Beside two real Mac apps, which I counted by hand from Apple's own pictures, by the same rule:

| | Window | Facts | Rows | Actions | Facts per 100,000 square points |
|---|---|---|---|---|---|
| Mail, a message open ([picture](https://support.apple.com/guide/mail/welcome/mac)) | 814 × 529 | 50 | 8 | 20 | 11.6 |
| Xcode, a file open ([picture](https://developer.apple.com/xcode/)) | About 1436 × 827 | 69 | 26 | 46 | 5.8 |
| This app now, a ticket open | 1280 × 800 | 69 | 23 | 20 | 6.7 |
| **Proposed, a ticket open** | 1280 × 800 | 136 | 39 | 27 | 13.3 |
| **Proposed, the Board's table** | 1280 × 800 | 153 | 26 | 19 | 14.9 |

- **We end a little denser than Mail, so this is the limit.** I left out a branch column and a second line on the Mac for that reason. Titles are black, everything else is gray, and each kind of fact has its own column.
- We still show fewer controls than Xcode, on purpose.
- **The chat gains nothing at 1728 by these numbers**, 23 facts for 24. What changes is what they are: the conversation and one card, where now it is 23 questions. Its column adds 23 facts, 4 rows and 5 actions to every other screen of that width, and that gain is ov-2273's.
- The Duo's chat shows fewer rows than now, 4 for 10, as those rows were the questions.
- Xcode's window size is worked out from its picture, taking the screen for a 14-inch MacBook Pro's 1512 points. Its count leaves out the iPhone in its preview. Read it as rough.

## How it can be built

| Part | With | Checked |
|---|---|---|
| The table | The list the app has (`KeptList`), with more columns and a row of names over it | `reports/ov-2088` chose it over the system's list. `@expo/ui` has no table. A [developer's report](https://developer.apple.com/forums/thread/764624) says SwiftUI's own loses ⇧-click on Catalyst |
| The sidebar's workspaces | The system's sidebar, whose [header and footer](https://developer.apple.com/documentation/uikit/uitabbarcontroller/sidebar-swift.class) an app can fill | react-native-screens doesn't offer either, so it takes a small Swift part. Not tried |
| The toolbar | The system's. On the Mac it takes a navigation bar into the window's toolbar by itself, and the app turned that off | `TitleEdge.swift` sets [`.pad`](https://developer.apple.com/documentation/uikit/uibehavioralstyle) because titles had vanished (ov-2288). Each bar has to be let back in with its title showing. Not tried |
| ⇧-click and ⌘-click | `MacHand.swift` has to pass on which keys were held | React Native's ordinary touches don't say. Its pointer events do, but are behind a switch |
| The hover button | `MacHand.swift` has to say when the pointer is over a row | It shades the row by itself now, and the row isn't told |
| The tooltip | [`UIToolTipInteraction`](https://developer.apple.com/documentation/uikit/uitooltipinteraction), on Mac Catalyst since 15 | Documented. Not tried |

## The data

**The first five tickets need nothing new from the runner.**

| What is shown | From | State |
|---|---|---|
| Key, title, age, group | The Board's own read | There. The app leaves the key out |
| "Now", and the dot's fill | The Plan's rows, `plan:<workspace>` | There, in the core's words. The Board has to ask for the Plan too, one more read for the runner. Far-off tickets come a page at a time, so their "now" can be empty |
| Agent | `agents:<workspace>` | There |
| Model | The runner sends it with the agents | **The core drops it.** A small change to the core, not the runner |
| Needs you counts for every workspace | `needs`, which covers all of them | There |
| Landings: reviews, commit, steps | The landings' read | There |
| What is going on in other workspaces | `agents:<workspace>` for each | There, at one read for each workspace. **A short line for every workspace in one read would be new from the runner.** Not needed for the first version |
| A draft's own title | The question's `ticketTitle` | There. The row's words change in the core |
| Branch in the tooltip | The ticket's page | There once a ticket is opened. **For every row it would be new from the runner**, so the tooltip leaves it out until then |
| Several answers at once | The answer each question takes now, sent once for each | There |

## The tickets

In order of use to the owner, each one review. The order and the date are my judgment.

| | Ticket | Fits | By Jan 5 |
|---|---|---|---|
| 1 | **The Board is a table when nothing is opened**, with key and "now", on Mac, iPad and Duo. Opening a ticket moves no row: the column names stay and a row has one height, with a test that compares the two | `docs/mac-app.md`'s three columns. Replaces "Nothing opened" | Yes |
| 2 | **The same table for Needs you and Landings**, and a draft's row says its title | After 1 | Yes |
| 3 | **The chat folds its waiting questions into one card** in wide windows | Goes into ov-2273's column as it is | Yes |
| 4 | **The Mac's sidebar has every workspace**, with counts and what its orchestrator does. The strip goes while it shows | `docs/mac-app.md`, "After", item 3 | Yes, if the Swift part works first time. It is the riskiest of the four |
| 5 | **Select several questions and answer them together** | After 2 | If there is time |
| 6 | **ov-2273**, the chat's own column from 1440 | Unchanged by this. After 3 | Its own plan |
| 7 | **Mac rows 24 high, without cards**, in the table and beside a ticket alike | ov-2283 should take this, as it is its kind of polish | After |
| 8 | **The Mac's own toolbar**: title and counts, Active/Backlog/Done, search, Stop, Chat | After ov-2285, which decides which bars there are | After |
| 9 | **Hover button and tooltip** | After 1 | After |
| 10 | **Sort by a column's name** | After 1 | After |
| 11 | **The model beside the agent**: the core passes it on | Alone. Until then the column says only "Claude" | After |
| 12 | **The chat's questions in a column of their own**, and the sidebar stays by the chat | After 3 | After |

**ov-2285** should get one more thing to show before it merges on the Mac: the list full width with nothing opened, then beside the ticket, with the same
row still under the pointer and the place kept. So both need the same bar height, column names and row height, and the same scroll position. UIKit can show [only the second column](https://developer.apple.com/documentation/uikit/uisplitviewcontroller/displaymode-swift.enum/secondaryonly),
but that puts the table and the list in different columns. If it can't be done well, the Mac keeps the app's own columns with an edge that
drags, as ov-2274's report recommended.

### What changes in the docs, with the ticket that does it

| Doc | Says now | Would say | With |
|---|---|---|---|
| `docs/app-navigation.md`, rule 3 | With nothing opened, the second column says "Nothing opened" | On a list with two columns, the table has both | 1 |
| `docs/app-navigation.md`, rule 4 | A strip on every list, at every size | Except on a Mac or iPad while the sidebar says the same | 4 |
| `docs/mac-app.md`, list | 320 wide | 400 with a ticket opened, the full width without | 1 |

## The pictures

**Left: the app's own components**, from its web export. **Right: drawn** in HTML with the app's colors and sizes, and none of its
components. Both have the same sample data: the app's own, with its repeated titles made different ([`src/sample.mjs`](src/sample.mjs)).

What the left side isn't:

- It is a browser, so the system's own parts are stand-ins: sidebar, title bars, search, and on the Duo the bar on the left, which is on the right on a real one. The type is Chrome's.
- I checked it against the real Mac app's pictures from Dec 31. The screens match, but the real Board has 16 tickets in view where this has 18. Its strip crosses both columns and its search has a line of its own. So "now" is slightly flattered here.
- The chat's sample conversation is in the app too, scrolled away above the questions. The drawn one is four short exchanges of its own.
- Nothing proposed has run on a device.

### Mac, 1280 wide

**Needs you**

![Needs you, Mac, 1280 wide: now on the left, proposed on the right](shots/mac-1280-needs.jpg)

**Board**

![Board, Mac, 1280 wide: now on the left, proposed on the right](shots/mac-1280-board.jpg)

**Landings**

![Landings, Mac, 1280 wide: now on the left, proposed on the right](shots/mac-1280-landings.jpg)

**A ticket**

![A ticket, Mac, 1280 wide: now on the left, proposed on the right](shots/mac-1280-ticket.jpg)

**Chat**

![Chat, Mac, 1280 wide: now on the left, proposed on the right](shots/mac-1280-chat.jpg)

### Mac, 1728 wide

The chat column at the right of each proposed picture is ov-2273's.

**Needs you**

![Needs you, Mac, 1728 wide: now on the left, proposed on the right](shots/mac-1728-needs.jpg)

**Board**

![Board, Mac, 1728 wide: now on the left, proposed on the right](shots/mac-1728-board.jpg)

**Landings**

![Landings, Mac, 1728 wide: now on the left, proposed on the right](shots/mac-1728-landings.jpg)

**A ticket**

![A ticket, Mac, 1728 wide: now on the left, proposed on the right](shots/mac-1728-ticket.jpg)

**Chat**

![Chat, Mac, 1728 wide: now on the left, proposed on the right](shots/mac-1728-chat.jpg)

### iPad 13-inch, on its side

**Needs you**

![Needs you, iPad 13-inch, on its side: now on the left, proposed on the right](shots/ipad-13-needs.jpg)

**Board**

![Board, iPad 13-inch, on its side: now on the left, proposed on the right](shots/ipad-13-board.jpg)

**Landings**

![Landings, iPad 13-inch, on its side: now on the left, proposed on the right](shots/ipad-13-landings.jpg)

**A ticket**

![A ticket, iPad 13-inch, on its side: now on the left, proposed on the right](shots/ipad-13-ticket.jpg)

**Chat**

![Chat, iPad 13-inch, on its side: now on the left, proposed on the right](shots/ipad-13-chat.jpg)

### iPhone Duo, open, on its side

**Needs you**

![Needs you, iPhone Duo, open, on its side: now on the left, proposed on the right](shots/duo-open-needs.jpg)

**Board**

![Board, iPhone Duo, open, on its side: now on the left, proposed on the right](shots/duo-open-board.jpg)

**Landings**

![Landings, iPhone Duo, open, on its side: now on the left, proposed on the right](shots/duo-open-landings.jpg)

**A ticket**

![A ticket, iPhone Duo, open, on its side: now on the left, proposed on the right](shots/duo-open-ticket.jpg)

**Chat**

![Chat, iPhone Duo, open, on its side: now on the left, proposed on the right](shots/duo-open-chat.jpg)

### Mac, 1280 wide, dark

**Needs you**

![Needs you, Mac, 1280 wide, dark: now on the left, proposed on the right](shots/mac-1280-dark-needs.jpg)

**Board**

![Board, Mac, 1280 wide, dark: now on the left, proposed on the right](shots/mac-1280-dark-board.jpg)

**Landings**

![Landings, Mac, 1280 wide, dark: now on the left, proposed on the right](shots/mac-1280-dark-landings.jpg)

**A ticket**

![A ticket, Mac, 1280 wide, dark: now on the left, proposed on the right](shots/mac-1280-dark-ticket.jpg)

**Chat**

![Chat, Mac, 1280 wide, dark: now on the left, proposed on the right](shots/mac-1280-dark-chat.jpg)

## To make them again

```
cd services/native && npm ci && npm run core && cd ../..
node reports/ov-2318/src/now-build.mjs BUILD      # edits two files of the app, exports, and puts them back
node reports/ov-2318/src/shots.mjs BUILD SHOTS    # every picture, facts.json, and that no row moves, in about a minute
node reports/ov-2318/src/pairs.mjs SHOTS reports/ov-2318/shots
```
