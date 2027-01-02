# ov-2367: which kinds of app bug the code's structure still allows

**Most of what you met has one root: screens work out their own heights and edges.** Nothing in the code stops two
screens from answering differently, and the browser checks that measure whole pages are only run by hand.

- **The dead end you reported is closed.** Since ov-2366, a kind of screen with no way out doesn't compile. One gap is left:
  a hidden list, which the model doesn't know of (kind 4).
- **Parts of five kinds are still open.** Six tickets, below, close or check the parts you meet.
- **One new fault, found by reading:** with a sheet open, a tapped notification that leads to the chat leaves the sheet up.

Nothing here ran on a device, and no product code changed. Two small scripts ran the app's own navigation and
connection code in Node. The rest is from reading main at `5770b2dd8`, and every line number is of that commit.

## The kinds, by what you met most

"You met" is from the board since Dec 29. Looks and wording are left out.

| | Kind | You met | After this |
|---|---|---|---|
| 1 | Heights and edges worked out by each screen | 6 tickets | Part impossible, the rest checked |
| 2 | Timers standing in for events | 2, and part of 1 | Two fixed, the rest listed |
| 3 | Screens choosing what the model should say | 1, the dead end | The buttons since ov-2366, the drawing with ov-2370 |
| 4 | The same thing kept in two places | none yet | One made impossible |
| 5 | Flags that can contradict | none known | Left alone, see why |

- **1:** ov-2240 and ov-2284 (scroll bar mid-column, twice), ov-2256 (a flash at each tab), ov-2313 (one-line box),
  ov-2314 (box behind the keyboard), ov-2362 (40-point scroll area, covered heading).
- **2:** ov-2239 and ov-2365 (connection lost). The keyboard's late box, in kind 1, was a timing fault too.
- **3:** ov-2366, the sidebar that was gone.
- **Places lost in a ticket** (ov-2335, 2341, 2348, 2351) are kind 2. The ticket says you found these. The board says Mac
  and GitHub runs did, and that two fixes missed the cause.
- **Not of these kinds:** ov-2235 (words left in the runner's box) and ov-2316 (a crash in a turn).

## 1. Heights and edges worked out by each screen

**Root:** a page has no single owner of "what covers me, and how much room is left". Paths are under
`services/native/src`.

| Where | State that breaks |
|---|---|
| `screens/ticket-page.tsx:35`, `reveal.tsx:41`, `message-field.tsx:114`, `sheet-page.tsx:17`, `ticket-kit.tsx:135`, `keyboard-closed.ts:26`, `wiring/chat.tsx:91` | Turning an iPhone. They read React Native's window size. `room.ts:16` says that on iOS it comes apart from the app's real frame. For a moment the chat has the new width and the old height |
| `screens/header.tsx:58`, used at `App.tsx:169` | A new page that scrolls, left out of `SCROLLS`. It is a plain set of names, so nothing complains, and the page is laid out as one that doesn't scroll |
| `header.tsx:51` and `TicketScreen.tsx:82` | Both decide if a ticket's title is large. The comment says "the two must agree". If one changes, the title changes size as the page opens |
| `ticket-page.tsx:39` | `BOTH = 306` is four heights added by hand. A taller tab row makes it wrong, and the message box is cut off |
| `header.tsx:54` | `HEAD` is 64, 54 or 44, a guess at the system's bar. The chat, the workspace menu and our drawn Workspaces sit by it |
| `NativeOrchestrator.tsx:186-192` | Four measured heights added up. Each comes a layout after the last, so for a frame a banner can cover the line under it |

**What makes it impossible:** one source for the window's size (ticket 1), and one table where every page must say how it
sits under the header, or it doesn't compile (ticket 2).

**What can only be checked:** whether what is left is enough to use. `scripts/question-page.mjs` and `every-screen.mjs`
already measure a page in a browser. No workflow runs either (ticket 3).

## 2. Timers standing in for events

**Root:** the app waits a set time because nothing tells it that the thing has happened. A slow moment breaks it.

| Where | State that breaks |
|---|---|
| `screens/Connection.tsx:76`, `connection.ts:38` | Each page has its own 3-second clock. **Run:** with the connection 60 s gone, a ticket opened then says nothing until 63 s, and then its rows move down. Its answers are off from the start (`Connection.tsx:42`) |
| `screens/kept-list.tsx:153`, `:337` | The app is busy for over a second as a window turns. The list counts that second by the clock, so it takes the system's scroll for yours and loses the place. `left-at.ts:68` fixed this for pages, not for lists. ov-2348 said it needs a ticket, and there is none |
| `screens/left-at.ts:22` | A page made again over 1 s after the old one went gets no place, and starts as new |
| `wiring/keys.tsx:90`, `:91` | ⌘F on a slow start: the search box is focused after 350 ms. If it isn't there yet, nothing is |
| `wiring/spaces-menu.tsx:37`, `screens/reveal.tsx:50`, `wiring/shell.tsx:78` | Measured again after 50, 350, 400 or 700 ms. A move that takes longer is measured half-way |

**What makes it impossible:** the connection's clock kept once, outside the pages (ticket 5). A place that waits for its
page, with no time limit (ticket 6). The last two rows wait on UIKit, which doesn't say when it is done: leave them.

## 3. Screens choosing what the model should say

**Root:** the screens read five values (`chat`, `over`, `aside`, `front`, `listing`), and each puts them together itself.

ov-2366 added one answer, `screenOf`. The buttons out use it. The drawing doesn't yet: `shell.tsx:58-60`, `:101`,
`front.tsx:60-64` and `place.ts:269-274` still use the five.

**Run:** I compared the two over 53,158 states, which is not all of them. They disagree in one kind of state: a wide window with no
workspace open. `front` says two columns are on show, `screenOf` says only Workspaces. Nothing is wrong on the screen,
because `workspaces.tsx:14` and `front.tsx:103` each remember to ask. The next one to forget would be a bug.

**What makes it impossible:** `place` gives only `screen`, and the five go. That rewrites `front.tsx`, which ov-2370 is
about to replace, so it belongs there and not in a ticket of its own.

## 4. The same thing kept in two places

**Root:** the model says where the app is, and the system's own parts hold a copy.

| Where | State that breaks |
|---|---|
| `wiring/routes.ts:5`, `screens/on-show.ts:29`, `screens/sheet.tsx:61` | **New fault.** A sheet is open on a ticket, and a tapped notification leads to the chat. The model shows the chat. **Run:** the navigator is told of no change, so the sheet stays on top. By reading, nothing else closes it |
| `wiring/place.ts:290` | By reading, the same state on Android: Back closes the chat, and the sheet is still there |
| `wiring/columns.tsx:66`, `wiring/shell.tsx:103` | Whether the list is hidden is kept per tab and again by the window, both from what the system last said. The model doesn't know, so `ways.ts` can't promise a way back. A button is drawn by hand |
| `place.ts:133` | The workspace on show is the model's and the connection's, matched after each draw. No fault found |

**What makes it impossible:** a sheet asks the model whether its page is what shows (ticket 4). For the hidden list, do it
inside ov-2370, which changes those columns anyway.

## 5. Flags that can contradict each other

| Where | What I found |
|---|---|
| `glacier-core/src/select/navigation.ts:104` | **Run:** over 112,194 states, none with a menu or list but no workspace. Some hold two at once, as Workspaces showing with "full display" kept. `screenOf` gives one answer for each |
| `screens/kept-list.tsx:123` | About a dozen flags on one list. If the system never says that a fling ended, `moving` stays on, and a press of the tab doesn't go to the top (`:238`). Not seen, only possible |
| `glacier-core/src/store/store.ts`, a draft and a sent message | Several yes/no flags each, such as sending, waiting and not sent. I found no wrong mix, and didn't test for one |

**Why no ticket:** the list's flags hold four fixes for lost places. Rewriting them now risks those, for faults nobody has
met. Do it after ov-2368's walk can measure a place on the Duo.

## Tickets to file, in order

Each is one review, lands by itself and leaves the app working. I checked them against the open tickets.

| | Ticket | Ends | Cost |
|---|---|---|---|
| 1 | **The window's size comes from one place.** `room.ts` gives it. A Node test fails on `useWindowDimensions` used for a width or height elsewhere. Text size stays allowed | The mixed size in a turn | Small: about 9 files. `left-at.ts` reads both on purpose, and the web's theme needs its own, so both are named exceptions |
| 2 | **Every page says how it sits under the header.** `SCROLLS` and the large titles become one table over all of `Screens`, and `TicketScreen` reads it | A page under the header because someone forgot | Small: types do the work. The look must not change |
| 3 | **A browser walk measures every page.** At the Duo, iPhone, iPad and Mac sizes, with the connection lost: the scroll area keeps a set share, no row is covered, answers are in sight | Most of ov-2362's kind, before you see it | Medium. Needs a web export and Chromium on each run, so after landing, not before. Can't see iOS's own header or keyboard |
| 4 | **A sheet closes when its page stops showing, the chat included.** It asks the model, and a test walks sheet, then notification, then Back | The new fault above | Small. First show it on a Simulator |
| 5 | **One clock for a lost connection.** Kept where the connection is, read by every page | Pages that say it at different times, and rows that move late | Small. After ov-2365, which changes the same lines |
| 6 | **A kept place has no time limit.** Lists count their second as pages do, and a place waits until its page takes it or is closed | The last known way to lose a place by the clock | Medium. Before ov-2339, which builds on it. Needs a Mac run to prove |

**If you only do two:** 1 and 3. They cover the kind you meet most.

## Not filed, as open tickets have it

- **ov-2365:** the connection said lost at each reopening. **ov-2368:** the Duo's place, measured. It also has the fault of a ticket folded
  at note 60 that opened at 53 to 56, whose cause I didn't find.
- **ov-2339:** places for the other pages. **ov-2370:** Workspaces in Apple's split view. Add to it: the hidden list
  goes in the model (kind 4), and the drawing reads `screenOf` (kind 3).
