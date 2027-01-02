# ov-2367: which kinds of app bug the code's structure still allows

**Most of what you met has one root: screens work out their own heights and edges.** Nothing in the code stops two
screens from answering differently, and the browser checks that measure whole pages are only run by hand.

- **Of the six tickets you met of that kind, five have a fix and a check of their own already.** But no check on
  an iPhone Duo's Simulator runs unless asked for. The sixth, ov-2362, is fixed too, and only ticket 3 below would catch
  the next one like it.
- **The dead end you reported is closed.** Since ov-2366, a kind of screen with no way out doesn't compile. One gap is left:
  a hidden list, which the model doesn't know of (kind 4).
- **Parts of five kinds are still open.** The six tickets below close some. Each finding says which change or check is
  its own, or that it has none. Nothing would catch two small ones of kind 1: a header of another height than we guess, and
  a line behind the message box for one frame.
- **Two new faults, neither met by you.** In the app, three sheets stay up over the chat when a tapped notification leads
  there (kind 4). On the web, a message can be on its way and "not sent" at once (kind 5).

Nothing here ran on a device, and no product code changed. Where it says **Run**, small scripts ran the app's own code in
Node or Chrome, with stand-ins for iOS. The rest is from reading main at `5770b2dd8`, and every line number is of that
commit.

## The kinds, by what you met most

"You met" is from the board since Dec 29. Looks and wording are left out.

| | Kind | You met | After this |
|---|---|---|---|
| 1 | Heights and edges worked out by each screen | 6 tickets | The mixed window size and the forgotten header impossible. Pages at rest checked in a browser. On the Duo, and for a single frame, little or nothing |
| 2 | Timers standing in for events | 2, and part of 1 | Two tickets, and a check or a reason for each other |
| 3 | Screens choosing what the model should say | 1, the dead end | Impossible for the buttons since ov-2366, for the drawing with ov-2370 |
| 4 | The same thing kept in two places | none yet | Sheets impossible, the hidden list with ov-2370 |
| 5 | Flags that can contradict | none | A change or a check for each, no ticket |

- **1:** ov-2240 and ov-2284 (scroll bar mid-column, twice), ov-2256 (a flash at each tab), ov-2313 (one-line box),
  ov-2314 (box behind the keyboard), ov-2362 (40-point scroll area, covered heading).
- **2:** ov-2239 and ov-2365 (connection lost). The keyboard's late box, in kind 1, was a timing fault too.
- **3:** ov-2366, the sidebar that was gone.
- **Places lost in a ticket** (ov-2335, 2341, 2348, 2351) are kind 2. The ticket says you found these. The board says Mac
  and GitHub runs did, and that two fixes missed the cause.
- **Not of these kinds, with their roots:**
  - **ov-2235**, your messages refused because of words left in the agent's box. You and the runner share that one box, and
    the runner pasted into it and pressed Enter as two steps, with no note of whose words they were. Its own leftover looked
    like your draft. Since the fix it notes each paste before making it (`crates/store/src/box_pastes.rs`).
  - **ov-2316**, a crash in a turn. The list of screens on the app's root was changed while iOS was going through it. iOS
    and our drawing both change that list. What did it then is **not proven**. The one lead is
    `services/native/src/screens/behind.tsx:61`: the chat's head is drawn as another tree when the keyboard leaves little
    room, so the workspace menu in it is made anew in a turn. Nothing would catch it again, except its crash report.

## 1. Heights and edges worked out by each screen

**Root:** a page has no single owner of "what covers me, and how much room is left". Paths are under
`services/native/src`.

| Where | State that breaks |
|---|---|
| `screens/ticket-page.tsx:35`, `reveal.tsx:41`, `message-field.tsx:114`, `sheet-page.tsx:17`, `ticket-kit.tsx:135`, `keyboard-closed.ts:26`, `wiring/chat.tsx:91` | Turning an iPhone. They read React Native's window size. `room.ts:16` says that on iOS it comes apart from the app's real frame. For a moment the chat has the new width and the old height |
| `screens/header.tsx:58`, used at `App.tsx:169` | A new page that scrolls, left out of `SCROLLS`. It is a plain set of names, so nothing complains, and the page is laid out as one that doesn't scroll |
| `header.tsx:51` and `TicketScreen.tsx:82` | Both decide if a ticket's title is large. The comment says "the two must agree". If one changes, the title changes size as the page opens |
| `ticket-page.tsx:39` | `BOTH = 306` is four heights added by hand, and says when the tabs give way to the keyboard. With a taller tab row, a Duo open on its side can keep its tabs and cut off the message box. A phone on its side always has less than 306 left, so its tabs always go |
| `header.tsx:54` | `HEAD` is 64, 54 or 44, a guess at the system's bar. The chat's head and the workspace menu under it use the one number, so they agree. If iOS's bar is another height, the chat's head isn't level with the list's where the two are side by side |
| `NativeOrchestrator.tsx:186-192` | Measured heights added up, each heard after it is drawn. As the message box grows, the newest line can be behind it for a frame |

**What ends each row:**

| | What makes it impossible, or the one check | Cost |
|---|---|---|
| The window's size | Impossible with ticket 1 | Small |
| `SCROLLS`, and the large title | Impossible with ticket 2: a page that doesn't say doesn't compile | Small |
| `BOTH` | Check, in ticket 3's walk: a ticket on the Duo's side, told of a keyboard, has its whole message box. `scripts/shell-shots.mjs:499` does this for a phone's side, by hand | About 15 lines and a few seconds. The Duo's real keyboard height isn't known here |
| `HEAD` | **Nothing catches it today, and no ticket here does.** The check would be in `testPictures`: on the open Duo, an opened ticket's bar is as tall as `HEAD` says | About 5 lines in Swift. Runs only when the Duo's pictures are asked for. Not worth a ticket: it covers nothing up |
| The added heights | **Nothing catches the frame, and I propose nothing for it.** It puts itself right at the next draw. Ticket 3 sees only where they end up at rest | To end it, the box would be laid out under the list and not over it, which undoes the look of ov-2255 |

**The six you met, and what holds each now:**

"Each Native run" is after a landing or on a pull request that touches the app. It holds up no landing.

| | What was changed at its root | The check, when it runs, and what it can't see |
|---|---|---|
| ov-2240, ov-2284: scroll bar | iOS gives a column the whole window's edges. One native rule takes them off every column (`modules/fc-device/ios/TitleEdge.swift:46`) | `column-insets.test.mjs`: the rule alone, each Native run, seconds. The bar itself: `testPictures` on the Duo's Board, **only when asked for**, up to half an hour of a Mac. I found no run on record that shows iOS obeys the rule |
| ov-2256: a flash at each tab | The shell never uses a room that reaches past the window's own edges (`shell.tsx`) | `shell-room.test.mjs`, each Native run, seconds. **Nothing looks at the frames on a screen**, and a report with the window's edges but not yet the tab bar's would pass |
| ov-2313: one-line box | The text is measured by its words, no longer inside a box of one line (`message-field.tsx`) | `message-field.test.mjs`, in React Native's own layout code at the Duo's sizes too, and `testTheBoxGrows` on a phone's Simulator. Both each Native run, at no added cost. On a Duo's Simulator only by hand: no workflow runs it |
| ov-2314: behind the keyboard | iOS moves the box with its own keyboard, and we add no height (`follows.tsx`) | `testTheBoxRises`, on a phone upright, each Native run, at no added cost: it reads every frame. **Nothing checks it on the Duo**, or for a reply on Needs you |
| ov-2362: 40-point Activity | One page that scrolls, in place of boxes that share what is left (`ticket-page.tsx`). Another page can still be built the old way | `question-page.mjs`, **only by hand**. Ticket 3 runs it after each landing |
| ov-2362: covered heading | The first row was drawn up over the heading, which only happened with one group. It now knows if a group's head is there (`needs-kit.tsx`) | The same script looks at that heading at eight sizes, **only by hand**. Ticket 3 |

So tickets 1 and 2 close gaps I found by reading, and you haven't reported either. Of the tickets below, only
ticket 3 adds to what you met here. For the Duo, the cheapest gain isn't a ticket: ask for its pictures after a change to the columns.

## 2. Timers standing in for events

**Root:** the app waits a set time because nothing tells it that the thing has happened. A slow moment breaks it.

I went through every timer in `services/native/src` and in glacier-core's `select` and `store`, which have none.

**These can leave something wrong until you act:**

| Where | State that breaks | What ends it, and its cost |
|---|---|---|
| `screens/Connection.tsx:76`, `connection.ts:38` | Each page has its own 3-second clock. **Run:** with the connection 60 s gone, a ticket opened then says nothing until 63 s, and then its rows move down. Its answers are off from the start (`Connection.tsx:42`) | Ticket 5. Small |
| `screens/kept-list.tsx:153`, `:337` | The app is busy for over a second as a window turns. The list counts that second by the clock, so it takes the system's scroll for yours and loses the place. `left-at.ts:68` fixed this for pages, not for lists | Ticket 6. Medium |
| `screens/left-at.ts:22` | A page made again over 1 s after the old one went gets no place, and starts as new | Ticket 6 |
| `screens/ticket-page.tsx:45` | A ticket is sent to its newest line, and its rows are still being laid out over 1 s later. It stops short of the newest | Ticket 6: it follows until a finger scrolls |
| `wiring/settled.ts:8`, `:21`, used at `tabs.tsx:69` | The bars are measured again 700 ms after the window changes, and then no more. **Run:** with the bars 1 s late, a Duo opened in the work has its list 67 points too narrow, and still has 5 s later | See below the tables |
| `screens/kept-list.tsx:200-214` | After a turn, a list is held for 600 ms after its last row was laid out, and checked for 2 s more. A row first laid out later than that pushes the one you read. A scroll by VoiceOver in those 2 s is undone | Check: ov-2368's Duo walk, which fails when a turn reads another note. No added cost. Change: hold until the rows are there, as ov-2351 does for a list made again. Medium |
| `screens/kept-list.tsx:261-268` | The header's new height is heard, and the list's new size over 600 ms after it. The place is read in the old shape, a row off (as in ov-2300) | The same check |
| `screens/left-at.ts:52`, `:122` | A page's words are laid out again over 600 ms after the last time, with no change of width. It is no longer held, and moves | The same check, on a Brief: one more step, about a minute of a Duo run |
| `screens/landings-kit.tsx:66` | A landing is opened from the chat. The list tries 5 times, 50 ms apart. If its row isn't laid out by then, it gives up, and the landing is out of sight | Change: try again as the row says it is laid out (`:82`), with no clock. Small: about 10 lines and a Node test |
| `screens/message-field.tsx:82` | iPhone: long words are deleted fast, and the app is busy for over 100 ms after the last key. The box is measured with the old words and stays tall until the next key | Check: `testTheBoxGrows` (`FrameTests.swift:246`) already deletes and times it, on a phone's Simulator in each Native run. No added cost |
| `wiring/keys.tsx:90`, `:91` | ⌘F or ⌘J on a slow start: the box is focused after 350 ms. If it isn't there yet, nothing is | Change: note which box is wanted, and focus it as it says it is there (`keys-here.ts`). Small: about 15 lines and a case in `keys.test.mjs` |

**These put themselves right, or nearly:**

| Where | State that breaks | The check, and its cost |
|---|---|---|
| `wiring/spaces-menu.tsx:37` | The menu is open as the window turns, and the lists move after 400 ms. It is off its strip until you close it | One step in `duo-bars.test.mjs`: hold the strip, turn, compare the two. About 20 lines and a few seconds |
| `screens/reveal.tsx:50` | Android: the page is still moving 350 ms after it last changed for the keyboard. The reply is measured half-way, and part of it stays behind until the next line. On an iPhone UIKit moves it | A page in Chrome that moves slowly. About 30 lines and a few seconds |
| `wiring/shell.tsx:78` | The bar's width rests half-way for 700 ms. The chat's column goes there first, and moves again when the real width comes | The list's width in `duo-bars.test.mjs`, below |
| `screens/keyboard-closed.ts:28`, `:40` | Where UIKit doesn't move the box (Android and older builds), a keyboard takes over 500 ms to leave. The box goes down before it | `duo-bars.test.mjs` runs a keyboard that goes unsaid. Add one that leaves late: about 10 lines and a few seconds |

**`settled.ts` changes neither the order nor the tickets.** It was written for the message box 200 points over the tabs
(ov-2234), which our Simulator pictures found, not you. That box no longer hangs on it:

- **Run:** the test for that fault passes with the bars 1 s late. The chat isn't inside a tab since ov-2243.
- On an iPhone, the box behind the keyboard (ov-2314) is UIKit's to move now, and our own room for it is off
  (`NativeOrchestrator.tsx:200`).

What is left is the list's width. The late bar is our model of iOS, and no device has shown it.

- **Check:** `duo-bars.test.mjs` also runs with the bars 1 s late, and compares the list's width with a fresh start's.
  About 10 lines, and 40 s in the app's tests. It fails until the change below is made, so the two land together.
- **Change that makes it impossible:** a native view says its room each time UIKit lays it out, as `FoldView.swift:37`
  does for the fold. Medium: it needs a new iPhone build and a Duo run. File it if ov-2368's Duo run shows a narrow list.

**Timers that don't stand in for an event:**

- **Time is the point:** double taps and flicks (`viewer.tsx:45`, `Needs.tsx:69`, `strip.tsx:80`, `slide.tsx:27`),
  animations, retries and limits on the network and the disk (`runner/`, `core/bridge.ts:117`, `wiring/kept.ts:41`), and a
  new key's dates (`account/`).
- **Saving a moment later:** `kept/lists.ts:162`, `drafts/keep.ts:244`, `GlacierChanges.tsx:105`, `wiring/places.ts:34`. All
  but the third also save as the app leaves the front. A crash can lose the last 2 s.
- **Zero wait, only for order:** `sheet.tsx:98`, `message-field.tsx:56` and `:133`, `Plan.tsx:377`.
- **Looked up at rest:** `left-at.ts:103` waits 100 ms after a scroll, and a page that goes sooner looks at once (`:84`).

## 3. Screens choosing what the model should say

**Root:** the screens read five values (`chat`, `over`, `aside`, `front`, `listing`), and each puts them together itself.

ov-2366 added one answer, `screenOf`. The buttons out use it. The drawing doesn't yet: `shell.tsx:58-60`, `:101`,
`front.tsx:60-64` and `place.ts:269-274` still use the five.

**Run:** I compared the two over 53,158 states, which is not all of them. They disagree in one kind of state: a
wide window with no workspace open. `front` says two columns are on show, `screenOf` says only Workspaces. Nothing is
wrong on the screen, because `workspaces.tsx:14` and `front.tsx:103` each remember to ask. The next one to forget would be
a bug.

**What makes it impossible:** `place` gives only `screen`, and the five go. That rewrites `front.tsx`, which ov-2370 is
about to replace, so it belongs there and not in a ticket of its own.

**Its cost:** small inside ov-2370, as those three files read the five in few places. Alone it would be medium, and mostly
thrown away. Until then the check is my comparison as a test in `navigation.test.mjs`: about 40 lines and a few seconds.

## 4. The same thing kept in two places

**Root:** the model says where the app is, and the system's own parts hold a copy.

| Where | State that breaks |
|---|---|
| `screens/sheet.tsx:61`, `wiring/routes.ts:5` | **New fault.** One of the three sheets below is open on a page, and a tapped notification leads to the chat. **Run:** the sheet's route stays. By reading, the system draws it over the chat, and nothing else closes it |
| `wiring/place.ts:290` | By reading, the same sheets on Android: Back closes the chat, and the sheet is still there |
| `wiring/columns.tsx:66`, `wiring/shell.tsx:103` | Whether the list is hidden is kept per tab and again by the window, both from what the system last said. The model doesn't know, so `ways.ts` can't promise a way back. A button is drawn by hand |
| `place.ts:133` | The workspace on show is the model's and the connection's, matched after each draw. No fault found |

**Which sheets stay up:** those drawn with a bare `<Sheet open>`.

- `ticket-kit.tsx:105`, the new name for a terminal.
- `landings-kit.tsx:112`, the reason for a landing's repair.
- `outgoing.tsx:92`, the question about words left in the agent's box, on a ticket. In the chat it is a Modal, and by
  reading it stays over the page when a notification leads away from the chat.

**Which don't:** a menu's sheet closes, as `choices.tsx:82` asks `useOnShow`, which is false under the chat
(`on-show.ts:39`). Android's dialogs ask too (`ask.android.tsx:24`). `ask.tsx:10` is a bare sheet as well, but only in the
web export. iOS's alerts stay until answered, as React Native can't take one away (`alert.tsx:4`).

**What makes it impossible:** `Sheet` asks `useOnShow` itself, so no caller can forget (ticket 4). **Run:** with that, the
sheet goes as the chat comes, and is there again after it. Small.

**The hidden list:** the model keeps it, per tab, and is told when the system hides or shows it. Then `ways.ts` can promise
a way back. Medium: `columns.tsx`, `shell.tsx`, the model and its tests, and a Duo and a Mac run. Do it with ov-2370, which
brings Workspaces the same hiding and needs those runs anyway.

## 5. Flags that can contradict each other

| Where | State that breaks | What ends it, and its cost |
|---|---|---|
| `glacier-core/src/select/compose.ts:109` | **New fault, web only.** A message was refused because of words in the agent's box, and you choose to send those first. **Run:** `sending` and `notSent` are then both true, so the page still says it wasn't sent while it goes. `:72` clears `notSent`, and `:109` forgets to. The app sends another way (`usePosting`) | Now: one line and a Node test. Impossible: one value for idle, sending or refused, in place of `store.ts:57` and `:62`. Medium: 6 files read or set them, in the app, the web and the core |
| `screens/kept-list.tsx:123` | About a dozen flags on one list. If the system never says that a fling ended, `moving` stays on, and a press of the tab doesn't go to the top (`:238`). Not seen, only possible | Check: a case in `kept-list-page.test.mjs` with a fling that never ends. About 30 lines and a few seconds. By reading it fails today, so it lands with the fix: the press ends the fling. Small, with a look on a device |

**Looked at, and not findings:**

- **The app's sent messages**, `glacier-core/src/store/store.ts:91-114`. One value says sending, sent or failed (`:97`), and
  `sync/actions.ts:300-302` clears `waiting` with each end. By reading, I found no state that breaks.
- **The rest of a draft**, `store.ts:53-87`. I found no other wrong mix by reading, and didn't run every one.
- **Where the app is**, `glacier-core/src/select/navigation.ts:104`. **Run:** over 112,194 states, none with a menu or list
  but no workspace. Some hold two at once, as Workspaces showing with "full display" kept, and `screenOf` gives one answer
  for each. `navigation.test.mjs:627` already walks random actions. This rule can join it: a few lines, no added time.

**Why no ticket:** you have met none of these, and the six below are worth more. The one line goes with the next change to
`compose.ts`. One value for a whole list's state would be large. It would risk the four fixes for lost places that those
flags hold, so not before ov-2368's walk can measure a place on the Duo.

## Tickets to file, in order

Each is one review, lands by itself and leaves the app working. I checked them against the open tickets.

| | Ticket | Ends | Cost |
|---|---|---|---|
| 1 | **The window's size comes from one place.** `room.ts` gives it. A Node test fails on `useWindowDimensions` used for a width or height elsewhere. Text size stays allowed | The mixed size in a turn | Small: about 9 files. `left-at.ts` reads both on purpose, and the web's theme needs its own, so both are named exceptions |
| 2 | **Every page says how it sits under the header.** `SCROLLS` and the large titles become one table over all of `Screens`, and `TicketScreen` reads it | A page under the header because someone forgot | Small: types do the work. The look must not change |
| 3 | **A browser walk measures every page.** It starts from `question-page.mjs`. At the Duo, iPhone, iPad and Mac sizes, with the connection lost: the scroll area keeps a set share, no row or heading is covered, answers are in sight. On the Duo's side, told of a keyboard, a ticket's message box is whole | ov-2362's two faults, and `BOTH` | Medium. Needs a web export and Chromium on each run, so after landing, not before. Can't see iOS's own header, its real keyboard, its scroll bars, or what lasts a frame |
| 4 | **A sheet closes when its page stops showing, the chat included.** `Sheet` asks `useOnShow` itself, and the menu stops asking for it. A test walks each of the three sheets, then the notification, then Back | The new fault in the app | Small: `sheet.tsx`, `choices.tsx` and a test. What was typed has to be there when it comes back. First show it on a Simulator |
| 5 | **One clock for a lost connection.** Kept where the connection is, read by every page | Pages that say it at different times, and rows that move late | Small. After ov-2365, which changes the same lines |
| 6 | **A kept place has no time limit.** Lists count their second as pages do, a place waits until its page takes it or is closed, and a ticket sent to its newest line follows until a finger scrolls | Three of the ways to lose a place by the clock. The holds after a turn stay, with ov-2368's walk as their check | Medium. Before ov-2339, which builds on it. Needs a Mac run to prove |

**If you only do two:** 3 and 5. They follow faults you met: ov-2362, and the lost connection of ov-2239 and ov-2365. 1 and 2
are first in order because they are small and change what 3 would measure.

## Not filed, as open tickets have it

- **ov-2365:** the connection said lost at each reopening. **ov-2368:** the Duo's place, measured. It also has the fault of a
  ticket folded at note 60 that opened at 53 to 56, whose cause I didn't find. Add to it: the list is as wide after opening
  as at a fresh start (kind 2).
- **ov-2339:** places for the other pages. **ov-2370:** Workspaces in Apple's split view. Add to it: the hidden list
  goes in the model (kind 4), and the drawing reads `screenOf` (kind 3).
