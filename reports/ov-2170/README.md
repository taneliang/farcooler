# ov-2170: the conversation jumped to its questions after a tab switch

Native run 51714338837 on d4eeffb2b was red on Android's phone and tablet: "back from the Board, the thread moved".

**In short**

- **The phone's was a real fault, from ov-2169.** iPhone had it too, by the same code. Fixed.
- **The tablet's was mostly the check.** Its conversation hadn't moved by a pixel. The questions in view under it had changed from a line to a card, as they should beside the Board.
- **A list on show isn't held**, as before. That is a ticket of its own, below.
- **Not run on an emulator, a phone or a Simulator.** The next Native run is the proof.

## The cause on a phone

Three things meet:

1. **The Board brings the questions.** In the test build nothing on a phone asks the runner for them until the Board or Needs you is first opened. So 28 cards join the
   conversation's foot just as it is hidden.
2. **Android's rule for a hidden list:** React Native lays out nothing under `display: none`, and the view keeps its old scroll offset. The new rows are in the list, and have no
   height yet. iOS lays out nothing either.
3. **ov-2169 read the place again as the list hid**, from that old offset and the new rows. It took for granted that rows it knows of are laid out. With
   guessed heights, the old offset was the middle of the questions, and that is where the list was put back.

ov-2168 kept the place from the last scroll, so e333accf6 passed. On today's test, e333accf6's app holds the phone's conversation there and d4eeffb2b's doesn't.

**Why no test said so:** the stand-in for the system's tabs made every tab's page at the start, so the questions were always there. React Navigation makes a page when its tab is first shown.

## The tablet

In the run's log every line of the conversation is at the same place before and after. Three questions were in view under it, `Open on Needs you` before and cards after.
The check compares all the text, so it would fail wherever the list was.

**Not explained:** the ticket says the tablet passed on e333accf6. That run's log wasn't available here. By the code, those questions changed there too.

## What changed

- **`kept-list.tsx`**: the place is where the person left the list, and isn't read again as it hides.
- **As the page shows again the list is put back by its row, then let go** 0.6 s after the last new row is laid out, not 0.6 s after the return. A slow phone makes 28 cards a few at a time.
- **On show nothing holds it**, as on 26702b49c. Rows that change there move another row to the top of the view, so the place is read again once they are laid out, and a return goes to that one.
- **A row that grew or closed behind another tab did so under its title.** The distance from the row's top is kept, and the share of the row only where it wraps to a new width. In a thread too, whose rows count from their foot.
- **A row that itself moved isn't followed.** A ticket that changes group behind another tab doesn't take the Board with it: the list comes back to the rows round it that are still in place.
- **`tab-frame.test.mjs`**: the stand-in makes a tab's page when it is first shown, and doesn't hold a list still by itself, as a browser does. It now has:
  - 28 questions on an Android phone and an iPhone, with more while the conversation is hidden and while it is read. With 26702b49c's two list files Android's comes back in its questions.
  - Needs you, the Board, Landings and a ticket on an Android tablet, as on the phones, with rows arriving meanwhile.
  - From the reviews: the Board's top ticket changing rank and group, on show and behind another tab, and a landing opened where the top of the view cuts it. The offset stays.
  - A thread's messages written on behind another tab, one of them cut by the top of the view.
- **`parts-walk.mjs`** scrolls on until no question is in view, then compares every line exactly, as before. It fails if it can't get past them.

## A ticket of its own: a list that is being read

This change held a list on show too, until the manager took that out. Without it, as before ov-2170:

- Rows that arrive or grow over the row being read move it. In the browser, docked, the conversation moves as its questions turn from lines to cards beside the Board. On the emulator's tablet it didn't, and why isn't known.
- In Needs you, opening an item closes the one open before it. When that one is above, the item just pressed moves up by what closed: 164 px in the test, which takes its title off the screen.

Whoever holds it has to leave the list alone when the row being read moves or opens. The first two tries here didn't, and the tests above now say so.

## What to look for in the next Native run

"Native tab bar and list" green on phone and tablet. If the tablet's is red with `nine swipes`, the walk didn't get past the questions, which says nothing about the app.
