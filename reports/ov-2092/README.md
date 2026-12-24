# ov-2092: lists, rows, buttons and controls on Needs you and the Board

The rule is the owner's, of Dec 24: "I actually just want it to look native on all the platforms". The parts are the ones
[ov-2088's table](../ov-2088/README.md) chose, laid out from [Floe](../ov-2081/README.md).

**In short**

- **iPhone and iPad:** each group is one inset card with lines between its rows.
- **Android:** each group is Material's cards, close together, with a ripple under a finger.
- **Web:** dense rows, as before, with hover and the keyboard's ring.
- **A long title has two lines** on all three. A question's title is whole once it is open.
- **Answers are full-size buttons:** 50 pt on iPhone, 56 dp on Android, 36 px on the web and 44 on a phone's browser.
- **The Board's tabs are the system's own segmented control** on a phone.
- **The owner's real board is within both limits:** 8.2 ms to switch back (limit 16) and 3.1 ms for each scroll frame (limit 8).

**None of this has run on a phone, a Simulator or an emulator.** This computer has none. Neither app was built here. Both apps' JavaScript was bundled.

![Needs you and the Board in iOS's look](ios.png)

![The same in Material's look](android.png)

![The same on the web](web.png)

The first two are the app's web export in Chrome. The colors, sizes and layout are right. The typeface, the header, the bars and the Board's tabs are not a phone's.

## Speed, on the owner's real board

2,167 tickets, read from the runner with `task list --json` on Dec 24 and not kept. `budget-check.mjs`, in Chrome on Carson, median of 5 fresh pages, main-thread CPU.

| | Limit | Before | Now |
|---|---|---|---|
| Switch back to the Board | 16 ms | 8.0 | 8.2 |
| A scroll frame | 8 ms | 3.2 | 3.1 |
| First switch to the Board | 50 ms | 27.3 | 24.8 |
| Rows in the page | 120 | 34 | 31 |

These are the web's numbers. In the app, the list makes at most 98 rows at once at any height tried (limit 120), counted in Chrome with 600 made-up tickets.

## Choices the ticket left open

- **Every Board row is one height, with room for two lines:** 60 pt on iPhone, 64 dp on Android, 40 px on the web (it was 36). All heights are then known before a row is drawn, so
  nothing is measured as it scrolls. The cost is that a short title has space around it. Rows grow with the person's text size.
- **Needs you's rows take the height of their own title.** They were already measured on the web.
- **The open question is a card of its own**, clear of the rows around it.
- **Two short answers share a line.** If any is longer than 12 letters, or the text is large, each has its own line. None is cut. On a tablet they stop at 480 wide.
- **Android's second button is Material's tonal one**, in the wallpaper's color. An answer that ends something keeps the system's red words.
- **The group heads still stick on iPhone**, which Apple's own inset lists don't do. ov-2071 asked for it, and it says which group a long list is in.
- **The state dot stays.** Floe draws an icon for each state. The acceptance doesn't ask for it, and the Board's data would need more states for it.
- **An empty list has a symbol over its words** on a phone. The table also asks for a sentence, which the core has no words for.
- **Android's loading spinner is Material's current one** on these two screens and Landings, which shares it.
- **Questions in the orchestrator and on a ticket keep their smaller buttons.** Those are ov-2094's and ov-2093's.

## What was checked

| Check | Result |
|---|---|
| The app's tests, with new ones for the cards and the answers | 397 pass, 6 skipped |
| `shell-shots.mjs`, every case, in iOS's look and Android's | Pass. It now measures the answers, the gap after the open card and a title's two lines |
| The app's JavaScript, bundled for iOS and Android | Both build, with the system's controls in them |
| Web: Needs you, Board, ticket, Plan, Landings and frame walks | Pass. New: two-line titles, hover, and a phone's answers across the card |
| Web: unit tests, 1,272 story checks | Pass |

## What only a device can show

1. **The Board's tabs, first.** On iPhone: the segmented control is as wide as the page, scrolls away with the list, and isn't pushed down by the header. On Android: three segments, whole words.
2. That pressing a tab changes the list, and VoiceOver and TalkBack keep their place on it.
3. Android's ripple, and that it stops at the round corners of a row and a button.
4. The corners and row heights beside Apple's own lists, on iOS 26 and on 18.
5. The largest text sizes: two whole lines in each Board row, and each answer on a line of its own.
6. A hard scroll down a long Board: whether blank rows show. Rows have rounded, clipped corners now, which cost the phone more to draw.

If the system's tabs are wrong on a phone, the drawn ones are still in `src/screens/segments.tsx`. Removing the `.ios` or `.android` file beside it brings them back.
