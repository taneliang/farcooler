# ov-2170: the conversation jumped to its questions after a tab switch

Native run 51714338837 on d4eeffb2b was red on Android's phone and tablet: "back from the Board, the thread moved".

**In short**

- **The phone's was a real fault, from ov-2169.** iPhone had it too, by the same code. Fixed.
- **The tablet's was mostly the check.** Its conversation hadn't moved by a pixel. The questions in view under it had changed from a line to a card, as they should beside the Board.
- **A docked conversation could still move**, in code older than ov-2169. Fixed as well.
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

Beside this, a docked list is never hidden, so nothing in our code held it as its questions grew. In the browser the conversation moved there, on e333accf6 and d4eeffb2b alike.

## What changed

- **`kept-list.tsx`**: the place is where the person left the list, and isn't read again as it hides.
- **It is also held on show**, when a row before the one being read comes, goes or changes height. Not under a finger, and not at the list's start, where what is new is seen.
- **A row being read that itself moves isn't followed.** A ticket that changes group or rank took the whole Board with it in this change's first version, from 900 to 2990 on an Android phone.
  Now the list stays with the rows round it that are still in place, on show and on a return. A row that has gone is treated the same way, so the list doesn't scroll at all.
- **After a return it is held until 0.6 s after the last new row is laid out**, not 0.6 s after the return. A slow phone makes 28 cards a few at a time.
- **`tab-frame.test.mjs`**: the stand-in makes a tab's page when it is first shown, and doesn't hold a list still by itself, as a browser does. New runs on an Android phone and tablet, an iPhone
  and an iPhone Duo have 28 questions, with more arriving while the conversation is hidden and while it is read. Every line has to stay where it was.
  On an Android phone and an iPhone, the Board's ticket at the top of the view also changes rank and group, on show and behind another tab, and the Board has to stay at its offset.
- **`parts-walk.mjs`** scrolls on until no question is in view, then compares every line exactly, as before. It fails if it can't get past them.

## What to look for in the next Native run

"Native tab bar and list" green on phone and tablet. If the tablet's is red with `nine swipes`, the walk didn't get past the questions, which says nothing about the app.
