# ov-2233: faults in the first real iPhone Duo pictures

**Nothing here has run on a Mac, a Simulator or an iPhone Duo.** The checks and pictures are the app's own React Native
tree in Chrome, on stand-in data. The new Swift (`TitleEdge.swift`) hasn't been compiled, and needs a new iPhone build.

The Simulator pictures were taken at fd68798ee, before ov-2228. Each fault, checked against main's code:

| Fault | On main | Why, and what changed |
|---|---|---|
| 1. The Board's title is over Active, Backlog and Done | Left, folded and on phones that turn | The header gets 52 points shorter or taller as the window turns, and the list hears of it 100 ms later. In between, a list at rest looked scrolled by 52 points, and was put back there, under the title. ov-2228 hid this when open, by using small titles. Now a list at rest stays at rest (`kept-list.tsx`) |
| 2. On its side, the list fills 3/4 of its column | Ended by ov-2228 | Each column leaves only the side it reaches. `duo-shots.mjs` now checks the margins |
| 3. Allow and Deny stop short of the card's right edge | Left | Answers were at most 480 wide. The limit is gone from Needs you, the conversation, tickets and forms |
| 4. A title and its cards start on different edges | Left, folded | iOS puts a title at its own margin: 20 points, or none beside the Duo's column. Cards are at 16. A small native view gives the bar the cards' margin |
| 5. Home's title is small when open, large when folded | Left, folded | Titles are now small on every tab, however the Duo is held |
| 6. "ago" is alone on a line | Left | The last word is held to the one before it. This covers a ticket's agent line, row titles and the lines under them, and questions. iOS is asked for the same in all other text |
| 7. A list is cut hard under a ticket's tabs | Ended by ov-2228 | It fades over 20 points |

## Pictures (this change)

![Needs you, folded](shots/folded-needs-light.png)
![Needs you, folded, dark](shots/folded-needs-dark.png)
![Board, folded](shots/folded-board-light.png)
![Needs you, open on its side](shots/side-needs-light.png)
![A ticket beside the Board](shots/side-board-open-light.png)

The web export's header is React Navigation's, not iOS's, so faults 1, 4 and 5 can't be judged from these.

## Choices

- **Small titles on the Duo at every size.** Folded, its header is as tall with a small title as with a large one, so a
  large one gains no room, and folding would change the style. Other iPhones, and iPads with one column, keep large titles.
- **A pair of long words isn't held together**, nor are two words alone: on a narrow line it would be cut, or gain nothing.
  So a long command can still end alone: "client?" of "farcooler-client?" does in the open conversation's picture.
- **The web client is unchanged.** It shares these screens, but its words and widths are its stylesheets'.
- **The ticket page's title is as ov-2224 has it**: small in one of two columns, else large at rest. So on a folded Duo a
  ticket's title is still large, though every tab's is small. To make it small there too, `TicketScreen.tsx` and
  `headerOf` would both have to follow the new `small`.

## Look at first in the next pictures

- The Board folded, then opened, then folded again: the tabs are under the title each time.
- Every title starts where its cards do, folded on its side above all. The bar's buttons move by the same few points.
- Open upright, the small title is centered by iOS, so it has no edge to share.

## Checks

- `test/title-apart.test.mjs` (new): the app's Board in Chrome, under a stand-in for iOS's header, at the Duo's sizes and a
  phone's: turned both ways, scrolled and back to the top, and left for another tab and come back to. With main's
  `kept-list.tsx` it fails, with the tabs at 78 to 126 and the title at 82 to 134.
- `duo-shots.mjs` also fails if Deny doesn't end where its card's words do, or a list's margins differ. It passes in both
  looks, as do `shell-shots.mjs` and, at the largest text, `every-screen.mjs` (iOS's look). `shell-shots.mjs` in Android's
  look had one page-load timeout (the conversation, 844 x 390) beside other browser checks; that part passed alone.
- The app's typecheck and tests, and the web client's typecheck and Glacier tests. `sign.test.mjs` and
  `sign-proof.test.mjs` fail on this machine, which refuses `bwrap` its namespaces. Nothing here touches signing.
