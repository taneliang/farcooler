# ov-2283: every screen looked at, and what to polish first

**The ten faults that matter most fit in four tickets, [drafted below](#the-four-tickets).** Most of the app already reads as one Apple-like app.
What breaks that is Changes, which still looks like a web page, the chat's head and its wall of questions, and the Mac's bars and rows.

**Not met: "from CI's pictures", for iPhone and iPad.** This session couldn't sign in to GitHub, so I used the CI pictures already on this machine:

| | From CI | The rest, from the app's web export |
|---|---|---|
| Mac | Main's run 53136250492, Jan 1 (4e96725fa): every list, a ticket and the chat, in light | Dark, sheets, empty, loading and failed |
| iPhone Duo | Run 53108043571, Jan 1, on a branch (7384812d0): Board, ticket, chat, in light. And 24 pictures of Dec 30, light and dark, of an older frame | The rest |
| iPhone | "This device" only | Everything else |
| iPad | **None of the app as it is now.** The last ones are of Dec 23, before the redesign, and no run since has got as far as a picture | Everything |

The web export is the app's own components in Chrome. Its title bars, tab bar, menus, glass and type are stand-ins, so I list no fault in those
unless a CI picture shows it. To close the gap, run native.yml with `split_view` set to `phone`, then `ipad-13`. Its pictures are of the Board, a ticket and the chat only.

**Held against:** Apple's Human Interface Guidelines, read today and linked where they decide something. What I say of Mail, Messages and Reminders
is from knowledge of them, not from pictures taken beside ours. A still picture can't show motion, and I judged none.

## The list, ranked

By how much it is seen, and how far it is from an Apple app.

| | What is wrong | Where | Fix | Seen in | Ticket |
|---|---|---|---|---|---|
| 1 | [Changes looks like a web page](#1-changes) | Ticket, every device | The app's own buttons, segments and rows | Web export | C |
| 2 | [Rows show between the chat head's two buttons](#2-the-chats-head) | Chat: Duo and Mac | Make the system's edge effect show there | CI | A |
| 3 | [28 questions bury the conversation](#3-questions-in-the-chat) | Chat, every device | One card with the newest three | CI | B |
| 4 | [Titles and search are off the page's edge](#4-edges) | Mac and Duo | One edge for title, search and rows | CI | A |
| 5 | [The Mac's lists are a phone's cards](#5-the-macs-rows) | Mac, every list | Rows 24 high on one plain surface | CI | B |
| 6 | [The Mac's title and search change with the width](#6-the-macs-bars), and the sidebar is loud | Mac | One small title, one field, a quiet selection | CI | A |
| 7 | [Buttons are capitalized two ways](#7-words-on-buttons) | Ticket, Landings | Title case, in the core's words | Web export, and the source | C |
| 8 | [Nothing here, nothing opened and failed are three looks](#8-a-place-with-nothing-in-it) | Every list and column | One part: symbol, title, a line, a button | CI and web export | D |
| 9 | [Board rows are 60 high, other lists' 52](#9-the-boards-rows) | iPhone, iPad, Duo | One height for one line | CI, and measured | B |
| 10 | [A lost connection is a card, but a slab in the chat](#10-a-lost-connection), and said twice | Chat; two columns | One card, once in a window | Web export | D |
| 11 | This device is bare text, where Account and Runner are grouped lists | Home | `rows.tsx`'s rows | Both | |
| 12 | Reorder has a line of its own over the Plan | Plan | In the header, as Edit is in Reminders | Web export | |
| 13 | Stop is loose words beside two lines, level with neither | Ticket | In the header's buttons, by ⋯ | CI | |
| 14 | A landing's steps wrap and leave "CI" alone on a line | Landings, 390 and 402 wide, and 320 columns | Closer together, or only the step it is at | CI and web export | |
| 15 | The strip always cuts its sentence: "Nothing new since the…" | Every list | The core gives it a short line | CI | |
| 16 | A ticket with one note has it at the foot, under an empty page | Ticket | Start at the top until it fills the page | CI | |
| 17 | "Reading what is waiting…" on one list, "Loading tickets" on the next | Loading | "Loading…" for all | Web export | |

Loading itself is sound: every list has a spinner and a line in the middle, and never says it is empty before it has read.

![Smaller ones: This device beside Account, the Plan's Reorder, a landing and its steps](shots/11-smaller.jpg)

### 1. Changes

![Changes, light and dark, beside the same ticket's Brief](shots/01-changes.jpg)

Measured at 402 wide, its buttons are 36 high with 13-point words and 6-point corners. The app's are 44, 17 and round-ended. Apple asks for
[at least 44 × 44](https://developer.apple.com/design/human-interface-guidelines/buttons). Files and Changes are a choice of two drawn as two buttons,
a file is a button inside a table, and there are four rows of controls before the first line of code. In the app's rules
one filled button is tinted, but here Approve is solid.

**Fix:** keep the diff as it is. Draw what is round it with the app's parts: two segments, files as rows in a card, and Approve and
Request Changes as a question's two buttons are. Refresh goes in ⋯.

### 2. The chat's head

![The chat's head: Duo folded, Duo open, Mac](shots/02-chat-head.jpg)

A row is read through the gap: "Orchestrator … sks: Approve t… On". That the conversation runs behind the head is as wanted (ov-2255), and Messages does
it too, but there it fades out under the bar. Ours asks for the system's effect (`ScrollEdge.swift`), and none is seen in these pictures.

**Fix:** find out why, first on a real iPhone, as a Simulator may not draw it. If the system's soft edge is this weak, use its hard one.

### 3. Questions in the chat

![The chat on a phone, on the Mac, and in its column on an iPad](shots/03-questions.jpg)

On opening it, all there is to see is "ov-1890 asks: Approve the …" again and again. On a phone each is cut before what it asks, to make room for "On the ticket".

**Fix:** one card: "28 waiting on you", the newest three with their words on up to two lines, and a row to Needs you. This is ticket 3 of
[ov-2318](../ov-2318/README.md#the-tickets), made for every width and not only wide ones. Build it once.

### 4. Edges

![The Mac's list and ticket, then the Duo's](shots/04-edges.jpg)

In points from the column's edge. The cards, and the segments over them, are at 16:

| | Title | Search field |
|---|---|---|
| Mac, list | 17, which is right | **0**, and it ends 8 past the cards |
| Mac, ticket | **4 further in** than the line under it | |
| Duo, list | **21** | **19** |
| Duo, ticket | **6 further in** than the line under it | |

About one of those points is the letter's own side. **Fix:** in `TitleEdge.swift`, which already sets the bar's margins, for every bar and its field.

### 5. The Mac's rows

![The Mac's Board and Needs you at 1280](shots/05-mac-rows.jpg)

White cards on gray, with titles on two lines in a 320 column, are a phone's list. Mail and Reminders on a Mac have rows on one plain surface, with
the card's look only for the selected one. **Fix:** rows 24 high and no cards, in `theme-apple.ts`'s `mac` and `shared/group.ts`. ov-2318 left this one to here.

### 6. The Mac's bars

![The Board at 600 wide, and at 900](shots/06-mac-bars.jpg)

- At 600 the title is a phone's large one and search is gray. At 900 the title is small and search is white.
- There is a line under the list's bar and none under the ticket's beside it.
- The chosen tab is a solid block of our accent, the strongest thing in the window, over Allow. Mail's is a quiet tint with the symbol in color. This is taste, not a rule.

**Fix:** never a large title on a Mac (`headerOf` in `header.tsx`), and one field. Then try the sidebar's own selection without our color.

### 7. Words on buttons

![A menu, the sheet it opens, a landing's sheet, and Start agent](shots/07-words.jpg)

| Now | Should be |
|---|---|
| Rename terminal…, Close terminal… (their sheets say Rename Terminal, Close Terminal) | Rename Terminal…, Close Terminal… |
| Browse files, Start agent, Open changes, Request changes | Browse Files, Start Agent, Open Changes, Request Changes |
| Don't do it | Cancel, as every other sheet has |
| Retry in some places, Try Again in others | Try Again |

Apple's menus use [title case](https://developer.apple.com/design/human-interface-guidelines/menus), and its advice for all else is to
[choose one style for each kind of control](https://developer.apple.com/design/human-interface-guidelines/writing). Ours already say Sign In and Close Landing.
**Fix:** in `crates/client/src` (`glacier_ticket.rs`, `glacier_landings.rs`, `web_review.rs`), with a test that reads every button's words. An answer's words, such
as "Keep it", are the agent's and stay. The web client says the same words, so it changes too.

### 8. A place with nothing in it

![An empty list, a failed one, an iPad with nothing opened, and no agent at work](shots/08-nothing.jpg)

One has a symbol and bold words, one plain words and buttons, one small gray words. Only the failed one says what to do next, where Apple asks for
[clear next steps on any blank screen](https://developer.apple.com/design/human-interface-guidelines/writing).

**Fix:** one part in the shape of iOS's own: symbol, title, one line, and a button if there is something to do. It replaces `EmptyMark`, `columns.tsx`'s "Nothing opened" and
`Held.tsx`'s. ov-2318's table would do away with "Nothing opened" on the Board and Landings, so do this after it or leave those two out.

### 9. The Board's rows

![The Duo's Board, and its Needs you](shots/09-board-rows.jpg)

One line of title takes 60 points on the Board and 52 on Needs you, Landings and the Plan. The Board gives every row room for two lines, so that it knows each
height before drawing (`Board.tsx`, `useNativeHeights`), and a Mac already doesn't. **Fix:** as on the Mac. The cost is that a far jump in a long list may land a little off,
so keep `test/board-list.test.mjs` and `kept-list.test.mjs` green. If they can't be, leave it: 8 points aren't worth a list that jumps.

### 10. A lost connection

![Needs you, the chat, and an iPad's two columns, each with the connection lost](shots/10-lost.jpg)

In the chat it is as wide as the window, square and ruled, under a head that rows show through. With two columns both say it.
**Fix:** the same card in the chat (`ConnectionLine` in `Connection.tsx`), and with two columns only the list's.

## The four tickets

By the part they change. Each is one review. A and B are seen most, and C can go beside either.

**A. One head: titles, search and the chat's buttons (2, 4, 6).** `TitleEdge.swift`, `ScrollEdge.swift`, `header.tsx`
- Title, search field and rows start within a point of one edge, on iPhone, Duo, iPad and Mac. The Mac and Duo walks measure it
- No row's words can be read between the chat's two buttons, light and dark
- A Mac has a small title and the same field at every width
- Before and after from a Mac run and a Duo run

**B. One row (3, 5, 9).** `shared/group.ts`, `theme-apple.ts`, `Board.tsx`, `thread-parts.tsx`
- On a Mac, rows are 24 high with no cards, and the selected one is marked
- A one-line row is the same height in every list, and every kept-place test passes
- The chat folds its questions into one card of three and a way to the rest. This takes the place of ov-2318's ticket 3
- If it grows past one review, the chat's card goes first

**C. One button: its look and its words (1, 7).** `GlacierChanges.tsx`, `changes-text.css`, and the words in `crates/client/src`
- Everything pressed in Changes is at least 44 high on a phone, and looks as the app's does. The diff doesn't change
- Every button and menu item is in title case, held by a test
- The website's own review keeps its look

**D. One way to say there is nothing to show (8, 10).** `needs-kit.tsx`, `columns.tsx`, `Held.tsx`, `Connection.tsx`
- Empty, nothing opened and failed are one part, with a next step where there is one
- A lost connection is the same card everywhere, and is said once in a window

Left for later: 11 to 17. Each is small, and none shares a part with the ten.

## Every screen

From the web export at d2bc0f781, 30 screens and states each:
iPhone [light](shots/every/phone-light.jpg), [dark](shots/every/phone-dark.jpg) ·
Duo folded [light](shots/every/duo-folded-light.jpg), [dark](shots/every/duo-folded-dark.jpg) ·
Duo open [light](shots/every/duo-open-light.jpg), [dark](shots/every/duo-open-dark.jpg) ·
iPad 11-inch [light](shots/every/ipad-11-light.jpg), [dark](shots/every/ipad-11-dark.jpg) ·
iPad 13-inch on its side [light](shots/every/ipad-13-light.jpg), [dark](shots/every/ipad-13-dark.jpg) ·
Mac's size [light](shots/every/mac-light.jpg), [dark](shots/every/mac-dark.jpg)

From CI: [Mac, Jan 1](shots/ci/mac.jpg) · [Duo, Jan 1](shots/ci/duo-jan-1.jpg) · [Duo, Dec 30](shots/ci/duo-dec-30.jpg)

- "Mac's size" has a phone's type and controls. For how the Mac looks, use CI's.
- Seven states never come with sample data, such as loading. `src/shots.mjs` gets them by changing the served bundle, not the app. In `board-waits` the Connect button is missing for that reason.
- The sheets for renaming and closing, the agent picker and a landing's menu were looked at on a phone's width only, from `shell-shots.mjs`. An iPhone has the system's own alerts and menus there.
- Not pictured: the ⌘K palette, adding files, the picture viewer, and a signed-in Account with its runners and devices.

To make them again: the top of [`src/shots.mjs`](src/shots.mjs), then `python3 reports/ov-2283/src/sheets.py SHOTS OUT`. The first takes about two minutes, and `--only` takes a part, such as `--only ^phone`.

## Found on the way

`scripts/shell-shots.mjs` has 15 failures at d2bc0f781. Five that I ran again alone failed again. This ticket changes no code, so they are for another one:

- **A failed Stop, 8 of them.** The walk fails Stop with the word `unreachable`, which `chat-copy.ts` doesn't count as unreached. So the app says the agent didn't stop and may
  be showing a dialog. If the link can say that word, it is the app's fault, and a misleading sentence. If it can't, it is the walk's
- **The conversation, 6**, each `1 !== 0`, and **the open Duo's message box under the system's column, 1.** I didn't look for their causes
